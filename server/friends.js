// Persistent server-side Friend & Presence Store (zero external DB dependencies).
// Stores users, unique-pair friendships (pending | accepted | blocked), and aliases
// in data/friends.json, with in-memory real-time presence & 60s invite tracking.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_PATH = path.join(ROOT, 'data/friends.json');
const CODE_RE = /^(DH|G)-[A-Z0-9]{4,8}$/;
const MAX_FRIENDS = 100;
const REQ_PER_HOUR = 20;
const INVITE_TTL_MS = 60000;
const PRESENCE_TIMEOUT_MS = 60000; // 60s grace for background tabs
const SAVE_THROTTLE_MS = 60000;  // persist online lastSeen at most every 60s

export function normCode(raw) {
  const s = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  return CODE_RE.test(s) ? s : null;
}

function pairKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export class FriendStore {
  constructor(filePath = DATA_PATH) {
    this.filePath = filePath;
    this.users = new Map();       // pid -> { id, displayName, invisible, lastSeen, reports }
    this.friendships = new Map(); // pairKey -> { userA, userB, status, requestedBy, createdAt, acceptedAt }
    this.aliases = new Map();     // oldGId -> unifiedDhId
    this.sockets = new Map();     // pid -> Set<ws>
    this.presence = new Map();    // pid -> { state, roomCode, joinable, hbAt }
    this.reqLog = new Map();      // pid -> [timestamps]
    this.invLog = new Map();      // pid -> [timestamps] (10/min rate limit)
    this.invites = new Map();     // inviteId -> { id, from, to, roomCode, expiresAt }
    this.recentAccepted = new Map(); // `${to}|${inviteId}` -> { roomCode, at }
    this._lastSaveAt = 0;
    this.db = null;
    this._syncTimer = null;
    this._syncing = false;
    this._syncPending = false;
    this._load();
  }

  async attachDb(pool) {
    this.db = pool;
    const [uRes, aRes, fRes] = await Promise.all([
      pool.query('SELECT id, display_name, invisible, last_seen, reports, google_sub FROM users'),
      pool.query('SELECT old_id, new_id FROM aliases'),
      pool.query('SELECT user_a, user_b, status, requested_by, created_at, accepted_at FROM friendships'),
    ]);
    if (!uRes.rows.length && !aRes.rows.length && !fRes.rows.length && (this.users.size || this.friendships.size || this.aliases.size)) {
      await this._syncDbNow();
      return;
    }
    for (const r of uRes.rows) {
      if (!this.users.has(r.id)) {
        this.users.set(r.id, {
          id: r.id,
          displayName: r.display_name,
          invisible: !!r.invisible,
          lastSeen: Number(r.last_seen) || Date.now(),
          reports: Array.isArray(r.reports) ? r.reports : [],
          googleSub: r.google_sub || null,
        });
      }
    }
    for (const r of aRes.rows) {
      if (!this.aliases.has(r.old_id)) this.aliases.set(r.old_id, r.new_id);
    }
    for (const r of fRes.rows) {
      const k = pairKey(r.user_a, r.user_b);
      if (!this.friendships.has(k)) {
        this.friendships.set(k, {
          userA: r.user_a,
          userB: r.user_b,
          status: r.status,
          requestedBy: r.requested_by,
          createdAt: Number(r.created_at) || Date.now(),
          acceptedAt: r.accepted_at != null ? Number(r.accepted_at) : null,
        });
      }
    }
  }

  _scheduleDbSync() {
    if (!this.db || this._syncTimer) return;
    this._syncTimer = setTimeout(() => {
      this._syncTimer = null;
      this._syncDbNow().catch(() => {});
    }, 50);
  }

  async _syncDbNow() {
    if (!this.db) return;
    if (this._syncing) { this._syncPending = true; return; }
    this._syncing = true;
    try {
      const users = [...this.users.values()];
      const aliases = [...this.aliases.entries()];
      const friendships = [...this.friendships.values()];
      const client = await this.db.connect();
      try {
        await client.query('BEGIN');
        for (const u of users) {
          await client.query(
            `INSERT INTO users (id, display_name, invisible, last_seen, reports, google_sub)
             VALUES ($1, $2, $3, $4, $5::jsonb, $6)
             ON CONFLICT (id) DO UPDATE SET
               display_name = EXCLUDED.display_name,
               invisible = EXCLUDED.invisible,
               last_seen = GREATEST(users.last_seen, EXCLUDED.last_seen),
               reports = EXCLUDED.reports,
               google_sub = COALESCE(EXCLUDED.google_sub, users.google_sub)`,
            [u.id, u.displayName || u.id, !!u.invisible, Math.floor(u.lastSeen || Date.now()), JSON.stringify(u.reports || []), u.googleSub || null]
          );
        }
        for (const [oldId, newId] of aliases) {
          await client.query(
            `INSERT INTO aliases (old_id, new_id) VALUES ($1, $2)
             ON CONFLICT (old_id) DO UPDATE SET new_id = EXCLUDED.new_id`,
            [oldId, newId]
          );
        }
        const keys = [];
        for (const f of friendships) {
          keys.push(pairKey(f.userA, f.userB));
          await client.query(
            `INSERT INTO friendships (user_a, user_b, status, requested_by, created_at, accepted_at)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (user_a, user_b) DO UPDATE SET
               status = EXCLUDED.status,
               requested_by = EXCLUDED.requested_by,
               created_at = EXCLUDED.created_at,
               accepted_at = EXCLUDED.accepted_at`,
            [f.userA, f.userB, f.status, f.requestedBy, Math.floor(f.createdAt || Date.now()), f.acceptedAt != null ? Math.floor(f.acceptedAt) : null]
          );
        }
        if (keys.length) {
          await client.query(
            `DELETE FROM friendships WHERE (LEAST(user_a, user_b) || '|' || GREATEST(user_a, user_b)) <> ALL($1::text[])`,
            [keys]
          );
        } else {
          await client.query('DELETE FROM friendships');
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    } finally {
      this._syncing = false;
      if (this._syncPending) {
        this._syncPending = false;
        this._scheduleDbSync();
      }
    }
  }

  _saveThrottled() {
    if (Date.now() - this._lastSaveAt >= SAVE_THROTTLE_MS) {
      this._lastSaveAt = Date.now();
      this._save();
    }
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const d = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      for (const u of d.users || []) this.users.set(u.id, u);
      for (const f of d.friendships || []) this.friendships.set(pairKey(f.userA, f.userB), f);
      for (const [k, v] of Object.entries(d.aliases || {})) this.aliases.set(k, v);
    } catch {}
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = this.filePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({
        users: [...this.users.values()],
        friendships: [...this.friendships.values()],
        aliases: Object.fromEntries(this.aliases),
      }));
      fs.renameSync(tmp, this.filePath);
    } catch {}
    this._scheduleDbSync();
  }

  resolveId(raw) {
    const c = normCode(raw);
    if (!c) return null;
    return this.aliases.get(c) || c;
  }

  registerAlias(oldId, newId) {
    const o = normCode(oldId), n = normCode(newId);
    if (!o || !n || o === n) return;
    if (this.aliases.get(o) !== n) {
      this.aliases.set(o, n);
      // Migrate any friendships referencing oldId
      for (const [k, f] of [...this.friendships.entries()]) {
        if (f.userA === o || f.userB === o) {
          this.friendships.delete(k);
          const a = f.userA === o ? n : f.userA;
          const b = f.userB === o ? n : f.userB;
          if (a !== b) {
            const [userA, userB] = a < b ? [a, b] : [b, a];
            const nk = pairKey(userA, userB);
            if (!this.friendships.has(nk)) {
              this.friendships.set(nk, {
                ...f, userA, userB,
                requestedBy: f.requestedBy === o ? n : f.requestedBy,
              });
            }
          }
        }
      }
      this._save();
    }
  }

  upsertUser(pid, displayName) {
    const id = this.resolveId(pid);
    if (!id) return null;
    const name = String(displayName || 'Player').trim().slice(0, 16) || 'Player';
    let u = this.users.get(id);
    if (!u) {
      u = { id, displayName: name, invisible: false, lastSeen: Date.now(), reports: [] };
      this.users.set(id, u);
    } else if (name && name !== 'Player') {
      u.displayName = name;
    }
    u.lastSeen = Date.now();
    this._save();
    return u;
  }

  findOrCreateGoogleUser(sub, googleName, fallbackPid, oldAlias) {
    const cleanSub = String(sub || '').trim();
    const cleanName = String(googleName || 'Player').trim().slice(0, 16) || 'Player';
    let u = cleanSub ? [...this.users.values()].find(x => x.googleSub === cleanSub) : null;
    if (!u && fallbackPid) u = this.users.get(this.resolveId(fallbackPid));
    if (!u) {
      const id = normCode(fallbackPid) || fallbackPid;
      u = { id, displayName: cleanName, invisible: false, lastSeen: Date.now(), reports: [], googleSub: cleanSub || null };
      this.users.set(id, u);
    } else {
      if (cleanSub && !u.googleSub) u.googleSub = cleanSub;
      if ((!u.displayName || u.displayName === 'Player') && cleanName !== 'Player') {
        u.displayName = cleanName;
      }
      u.lastSeen = Date.now();
    }
    if (oldAlias && oldAlias !== u.id) this.registerAlias(oldAlias, u.id);
    this._save();
    return u;
  }

  deleteUser(pid) {
    const id = this.resolveId(pid);
    if (!id) return false;
    this.users.delete(id);
    for (const [k, f] of [...this.friendships.entries()]) {
      if (f.userA === id || f.userB === id) this.friendships.delete(k);
    }
    for (const [oldId, newId] of [...this.aliases.entries()]) {
      if (oldId === id || newId === id) this.aliases.delete(oldId);
    }
    this._save();
    if (this.db) {
      this.db.query('DELETE FROM users WHERE id = $1', [id]).catch(() => {});
      this.db.query('DELETE FROM messages WHERE from_id = $1 OR to_id = $1', [id]).catch(() => {});
    }
    return true;
  }

  attachSocket(pid, ws, displayName) {
    const id = this.resolveId(pid);
    if (!id) return null;
    this.upsertUser(id, displayName);
    let set = this.sockets.get(id);
    if (!set) this.sockets.set(id, set = new Set());
    set.add(ws);
    this.setPresence(id, { state: 'online', roomCode: null, joinable: false });
    this.deliverPendingInvites(id);
    return id;
  }

  deliverPendingInvites(pid) {
    const id = this.resolveId(pid);
    if (!id) return;
    const now = Date.now();
    for (const [k, inv] of [...this.invites.entries()]) {
      if (now > inv.expiresAt) { this.invites.delete(k); continue; }
      if (inv.to === id) {
        const fromUser = this.users.get(inv.from);
        this.sendTo(id, {
          t: 'invite:received', inviteId: inv.id, from: inv.from,
          name: fromUser?.displayName || inv.from, roomCode: inv.roomCode, expiresAt: inv.expiresAt,
        });
      }
    }
  }

  cancelRoomInvites(roomCode) {
    const code = String(roomCode || '').toUpperCase();
    for (const [k, inv] of [...this.invites.entries()]) {
      if (inv.roomCode === code) this.invites.delete(k);
    }
  }

  detachSocket(pid, ws) {
    const id = this.resolveId(pid);
    if (!id) return;
    const set = this.sockets.get(id);
    if (set) {
      set.delete(ws);
      if (!set.size) {
        this.sockets.delete(id);
        this.presence.delete(id);
        const u = this.users.get(id);
        if (u) { u.lastSeen = Date.now(); this._save(); }
        this.pushPresenceToFriends(id);
      }
    }
  }

  setPresence(pid, patch) {
    const id = this.resolveId(pid);
    if (!id) return;
    const prev = this.presence.get(id) || { state: 'online', roomCode: null, joinable: false, hbAt: Date.now() };
    const next = { ...prev, ...patch, hbAt: Date.now() };
    this.presence.set(id, next);
    const u = this.users.get(id);
    if (u) u.lastSeen = Date.now();
    if (prev.state !== next.state || prev.roomCode !== next.roomCode || prev.joinable !== next.joinable) {
      this.pushPresenceToFriends(id);
    }
  }

  touchActivity(pid) {
    const id = this.resolveId(pid);
    if (!id) return;
    const now = Date.now();
    const u = this.users.get(id);
    if (u) u.lastSeen = now;
    const p = this.presence.get(id);
    if (p) p.hbAt = now;
    this._saveThrottled();
  }

  heartbeat(pid) {
    this.touchActivity(pid);
  }

  sweepStalePresence(now = Date.now()) {
    let changed = false;
    for (const [id, p] of [...this.presence.entries()]) {
      if (now - p.hbAt > PRESENCE_TIMEOUT_MS) {
        this.presence.delete(id);
        const u = this.users.get(id);
        if (u) u.lastSeen = p.hbAt;
        changed = true;
        this.pushPresenceToFriends(id);
      }
    }
    if (changed) this._save();
    for (const [k, inv] of [...this.invites.entries()]) {
      if (now > inv.expiresAt) this.invites.delete(k);
    }
  }

  getPresenceForFriend(friendId, now = Date.now()) {
    const u = this.users.get(friendId);
    const p = this.presence.get(friendId);
    const iso = ts => new Date(ts || now).toISOString();
    if (!u) return { state: 'offline', roomCode: null, joinable: false, lastSeen: iso(now) };
    if (u.invisible || !p || now - p.hbAt > PRESENCE_TIMEOUT_MS) {
      return { state: 'offline', roomCode: null, joinable: false, lastSeen: iso(u.lastSeen || now) };
    }
    return { state: p.state, roomCode: p.roomCode || null, joinable: !!p.joinable, lastSeen: iso(u.lastSeen || now) };
  }

  sendTo(pid, msg) {
    const set = this.sockets.get(this.resolveId(pid));
    if (!set) return false;
    const raw = JSON.stringify(msg);
    let sent = false;
    for (const ws of set) {
      if (ws.readyState === 1) { try { ws.send(raw); sent = true; } catch {} }
    }
    return sent;
  }

  pushPresenceToFriends(pid) {
    const id = this.resolveId(pid);
    if (!id) return;
    const u = this.users.get(id);
    const pres = this.getPresenceForFriend(id);
    for (const f of this.friendships.values()) {
      if (f.status !== 'accepted') continue;
      const other = f.userA === id ? f.userB : f.userB === id ? f.userA : null;
      if (other) this.sendTo(other, { t: 'friend:presence', id, name: u?.displayName || id, serverNow: new Date().toISOString(), ...pres });
    }
  }

  acceptedCount(pid) {
    let n = 0;
    for (const f of this.friendships.values()) {
      if (f.status === 'accepted' && (f.userA === pid || f.userB === pid)) n++;
    }
    return n;
  }

  getList(pid) {
    const id = this.resolveId(pid);
    const serverNow = new Date().toISOString();
    if (!id) return { serverNow, friends: [], incoming: [], outgoing: [], blocked: [], invisible: false };
    const me = this.users.get(id);
    const friends = [], incoming = [], outgoing = [], blocked = [];
    for (const f of this.friendships.values()) {
      if (f.userA !== id && f.userB !== id) continue;
      const otherId = f.userA === id ? f.userB : f.userA;
      const other = this.users.get(otherId);
      const name = other?.displayName || otherId;
      if (f.status === 'accepted') {
        friends.push({ id: otherId, name, ...this.getPresenceForFriend(otherId) });
      } else if (f.status === 'pending') {
        const item = { id: otherId, name, createdAt: f.createdAt };
        if (f.requestedBy === id) outgoing.push(item);
        else incoming.push(item);
      } else if (f.status === 'blocked' && f.requestedBy === id) {
        blocked.push({ id: otherId, name });
      }
    }
    const rank = s => s === 'online' ? 0 : s === 'lobby' ? 1 : s === 'playing' ? 2 : 3;
    friends.sort((a, b) => (rank(a.state) - rank(b.state)) || (Date.parse(b.lastSeen || 0) - Date.parse(a.lastSeen || 0)));
    return { serverNow, friends, incoming, outgoing, blocked, invisible: !!me?.invisible };
  }

  migrateLegacy(pid, legacyList) {
    const id = this.resolveId(pid);
    if (!id || !Array.isArray(legacyList)) return;
    let changed = false;
    for (const item of legacyList) {
      const fid = this.resolveId(item?.pid || item?.id);
      if (!fid || fid === id) continue;
      if (this.acceptedCount(id) >= MAX_FRIENDS) break;
      if (!this.users.has(fid)) {
        this.users.set(fid, { id: fid, displayName: String(item.name || fid).slice(0, 16), invisible: false, lastSeen: Date.now(), reports: [] });
      }
      const k = pairKey(id, fid);
      if (!this.friendships.has(k)) {
        const [userA, userB] = id < fid ? [id, fid] : [fid, id];
        this.friendships.set(k, { userA, userB, status: 'accepted', requestedBy: id, createdAt: Date.now(), acceptedAt: Date.now() });
        changed = true;
      }
    }
    if (changed) this._save();
  }

  request(fromPid, rawTo) {
    this.touchActivity(fromPid);
    const from = this.resolveId(fromPid);
    const to = this.resolveId(rawTo);
    if (!from) return { ok: false, code: 'no_auth', msg: 'প্রথমে লগইন বা নাম সেট করুন।' };
    if (!to) return { ok: false, code: 'invalid_code', msg: 'সঠিক আইডি দিন (যেমন DH-ABC123)।' };
    if (from === to) return { ok: false, code: 'self', msg: 'নিজেকে বন্ধু অনুরোধ পাঠানো যাবে না।' };
    if (!this.users.has(to)) return { ok: false, code: 'not_found', msg: 'এই আইডির কোনো খেলোয়াড় পাওয়া যায়নি।' };
    if (this.acceptedCount(from) >= MAX_FRIENDS) return { ok: false, code: 'limit', msg: 'সর্বোচ্চ ১০০ জন বন্ধু রাখা যাবে।' };

    const now = Date.now();
    const recent = (this.reqLog.get(from) || []).filter(t => now - t < 3600000);
    if (recent.length >= REQ_PER_HOUR) return { ok: false, code: 'rate', msg: 'এক ঘণ্টায় সর্বোচ্চ ২০টি অনুরোধ পাঠানো যাবে।' };

    const k = pairKey(from, to);
    const cur = this.friendships.get(k);
    if (cur) {
      if (cur.status === 'blocked') return { ok: false, code: 'blocked', msg: 'এই খেলোয়াড়কে অনুরোধ পাঠানো যাবে না।' };
      if (cur.status === 'accepted') return { ok: false, code: 'already_friends', msg: 'ইতিমধ্যে বন্ধু তালিকায় আছেন।' };
      if (cur.status === 'pending') {
        if (cur.requestedBy === from) return { ok: false, code: 'already_requested', msg: 'অনুরোধ ইতিমধ্যে পাঠানো হয়েছে।' };
        // Reverse pending request -> auto-accept!
        cur.status = 'accepted'; cur.acceptedAt = now;
        this._save();
        const fromUser = this.users.get(from), toUser = this.users.get(to);
        this.sendTo(to, { t: 'friend:accepted', id: from, name: fromUser?.displayName || from, ...this.getPresenceForFriend(from) });
        return { ok: true, autoAccepted: true, id: to, name: toUser?.displayName || to };
      }
    }

    recent.push(now);
    this.reqLog.set(from, recent);
    const [userA, userB] = from < to ? [from, to] : [to, from];
    this.friendships.set(k, { userA, userB, status: 'pending', requestedBy: from, createdAt: now, acceptedAt: null });
    this._save();
    const fromUser = this.users.get(from), toUser = this.users.get(to);
    this.sendTo(to, { t: 'friend:incoming', id: from, name: fromUser?.displayName || from, createdAt: now });
    return { ok: true, id: to, name: toUser?.displayName || to };
  }

  accept(pid, rawOther) {
    const me = this.resolveId(pid), other = this.resolveId(rawOther);
    if (!me || !other) return { ok: false, msg: 'অবৈধ অনুরোধ।' };
    const f = this.friendships.get(pairKey(me, other));
    if (!f || f.status !== 'pending' || f.requestedBy === me) return { ok: false, msg: 'কোনো মুলতুবি অনুরোধ নেই।' };
    if (this.acceptedCount(me) >= MAX_FRIENDS) return { ok: false, msg: 'সর্বোচ্চ ১০০ জন বন্ধু রাখা যাবে।' };
    f.status = 'accepted'; f.acceptedAt = Date.now();
    this._save();
    const meU = this.users.get(me);
    this.sendTo(other, { t: 'friend:accepted', id: me, name: meU?.displayName || me, ...this.getPresenceForFriend(me) });
    return { ok: true };
  }

  decline(pid, rawOther) {
    const me = this.resolveId(pid), other = this.resolveId(rawOther);
    if (!me || !other) return { ok: false };
    const k = pairKey(me, other), f = this.friendships.get(k);
    if (!f || f.status !== 'pending' || f.requestedBy === me) return { ok: false };
    this.friendships.delete(k);
    this._save();
    return { ok: true };
  }

  cancel(pid, rawOther) {
    const me = this.resolveId(pid), other = this.resolveId(rawOther);
    if (!me || !other) return { ok: false };
    const k = pairKey(me, other), f = this.friendships.get(k);
    if (!f || f.status !== 'pending' || f.requestedBy !== me) return { ok: false };
    this.friendships.delete(k);
    this._save();
    this.sendTo(other, { t: 'friend:list', ...this.getList(other) });
    return { ok: true };
  }

  remove(pid, rawOther) {
    const me = this.resolveId(pid), other = this.resolveId(rawOther);
    if (!me || !other) return { ok: false };
    const k = pairKey(me, other), f = this.friendships.get(k);
    if (!f || f.status !== 'accepted') return { ok: false };
    this.friendships.delete(k);
    this._save();
    this.sendTo(other, { t: 'friend:list', ...this.getList(other) });
    return { ok: true };
  }

  block(pid, rawOther) {
    const me = this.resolveId(pid), other = this.resolveId(rawOther);
    if (!me || !other || me === other) return { ok: false };
    const k = pairKey(me, other);
    const [userA, userB] = me < other ? [me, other] : [other, me];
    this.friendships.set(k, { userA, userB, status: 'blocked', requestedBy: me, createdAt: Date.now(), acceptedAt: null });
    this._save();
    this.sendTo(other, { t: 'friend:list', ...this.getList(other) });
    return { ok: true };
  }

  unblock(pid, rawOther) {
    const me = this.resolveId(pid), other = this.resolveId(rawOther);
    if (!me || !other) return { ok: false };
    const k = pairKey(me, other), f = this.friendships.get(k);
    if (!f || f.status !== 'blocked' || f.requestedBy !== me) return { ok: false };
    this.friendships.delete(k);
    this._save();
    return { ok: true };
  }

  report(pid, rawOther, reason) {
    const me = this.resolveId(pid), other = this.resolveId(rawOther);
    if (!me || !other) return { ok: false };
    const u = this.users.get(other);
    if (u) {
      if (!u.reports) u.reports = [];
      u.reports.push({ by: me, reason: String(reason || '').slice(0, 64), at: Date.now() });
      this._save();
    }
    return { ok: true };
  }

  setInvisible(pid, inv) {
    const id = this.resolveId(pid);
    const u = this.users.get(id);
    if (!u) return { ok: false };
    u.invisible = !!inv;
    this._save();
    this.pushPresenceToFriends(id);
    return { ok: true, invisible: u.invisible };
  }

  invite(fromPid, rawTo, roomCode, roomObj = null) {
    this.touchActivity(fromPid);
    const from = this.resolveId(fromPid), to = this.resolveId(rawTo);
    const code = String(roomCode || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    if (!from || !to || !code) return { ok: false, code: 'invalid', msg: 'অবৈধ আমন্ত্রণ।' };
    if (roomObj) {
      if (roomObj.code !== code) return { ok: false, code: 'not_in_room', msg: 'আগে একটি রুমে ঢুকুন।' };
      if (roomObj.state !== 'lobby') return { ok: false, code: 'in_match', msg: 'ম্যাচ ইতিমধ্যে শুরু হয়েছে।' };
      if (!roomObj.canJoin()) return { ok: false, code: 'room_full', msg: 'রুম পূর্ণ।' };
    }
    const f = this.friendships.get(pairKey(from, to));
    if (!f) return { ok: false, code: 'not_friend', msg: 'শুধু বন্ধুদের আমন্ত্রণ জানানো যাবে।' };
    if (f.status === 'blocked') return { ok: false, code: 'blocked', msg: 'এই খেলোয়াড়কে আমন্ত্রণ পাঠানো যাবে না।' };
    if (f.status !== 'accepted') return { ok: false, code: 'not_friend', msg: 'শুধু বন্ধুদের আমন্ত্রণ জানানো যাবে।' };

    const pres = this.getPresenceForFriend(to);
    if (pres.state === 'playing') return { ok: false, code: 'in_match', msg: 'বন্ধু এখন ম্যাচে খেলছে।' };

    const now = Date.now();
    const recent = (this.invLog.get(from) || []).filter(t => now - t < 60000);
    if (recent.length >= 10) return { ok: false, code: 'rate_limited', msg: 'অপেক্ষা করুন — প্রতি মিনিটে সর্বোচ্চ ১০টি আমন্ত্রণ।' };

    for (const inv of this.invites.values()) {
      if (inv.from === from && inv.to === to && inv.roomCode === code && now <= inv.expiresAt) {
        return { ok: false, code: 'already_invited', msg: 'ইতিমধ্যে আমন্ত্রণ পাঠানো হয়েছে।' };
      }
    }

    recent.push(now);
    this.invLog.set(from, recent);
    const inviteId = `inv_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const expiresAt = now + INVITE_TTL_MS;
    const inv = { id: inviteId, from, to, roomCode: code, expiresAt };
    this.invites.set(inviteId, inv);

    const fromUser = this.users.get(from);
    const pushed = this.sendTo(to, {
      t: 'invite:received', inviteId, from,
      name: fromUser?.displayName || from, roomCode: code, expiresAt,
    });
    return {
      ok: true, inviteId, delivered: pushed,
      offlineQueued: !pushed, expiresAt,
      name: this.users.get(to)?.displayName || to,
    };
  }

  respondInvite(toPid, inviteIdOrFrom, accept, roomsMap = null) {
    const to = this.resolveId(toPid);
    if (!to || !inviteIdOrFrom) return { ok: false, code: 'invalid', msg: 'অবৈধ আমন্ত্রণ।' };
    const idemp = this.recentAccepted.get(`${to}|${inviteIdOrFrom}`);
    if (accept && idemp && Date.now() - idemp.at < 5000) {
      return { ok: true, accept: true, roomCode: idemp.roomCode };
    }
    let inv = this.invites.get(inviteIdOrFrom);
    if (!inv) {
      const from = this.resolveId(inviteIdOrFrom);
      for (const v of this.invites.values()) {
        if (v.to === to && v.from === from) { inv = v; break; }
      }
    }
    if (!inv) return { ok: false, code: 'invite_expired', msg: 'আমন্ত্রণের সময় শেষ' };
    this.invites.delete(inv.id);
    if (Date.now() > inv.expiresAt) {
      this.sendTo(inv.from, { t: 'invite:expired', inviteId: inv.id, id: to });
      return { ok: false, code: 'invite_expired', msg: 'আমন্ত্রণের সময় শেষ' };
    }
    const toU = this.users.get(to);
    if (!accept) {
      this.sendTo(inv.from, { t: 'invite:declined', inviteId: inv.id, id: to, name: toU?.displayName || to });
      return { ok: true, accept: false };
    }
    if (roomsMap) {
      const r = roomsMap.get(inv.roomCode);
      if (!r) return { ok: false, code: 'room_closed', msg: 'রুমটি আর নেই' };
      if (r.state !== 'lobby') return { ok: false, code: 'in_match', msg: 'ম্যাচ শুরু হয়ে গেছে' };
      if (!r.canJoin()) return { ok: false, code: 'room_full', msg: 'রুমটি পূর্ণ' };
      const senderInRoom = [...r.players.values()].some(q => !q.removed && q.pid === inv.from);
      if (!senderInRoom) return { ok: false, code: 'sender_left', msg: 'আমন্ত্রণকারী রুম ছেড়ে গেছেন' };
    }
    this.recentAccepted.set(`${to}|${inv.id}`, { roomCode: inv.roomCode, at: Date.now() });
    this.sendTo(inv.from, { t: 'invite:accepted', inviteId: inv.id, id: to, name: toU?.displayName || to, roomCode: inv.roomCode });
    return { ok: true, accept: true, roomCode: inv.roomCode };
  }
}
