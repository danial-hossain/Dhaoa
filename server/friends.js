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
    this.invites = new Map();     // `${from}|${to}` -> { from, to, code, expiresAt }
    this._lastSaveAt = 0;
    this._load();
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

  attachSocket(pid, ws, displayName) {
    const id = this.resolveId(pid);
    if (!id) return null;
    this.upsertUser(id, displayName);
    let set = this.sockets.get(id);
    if (!set) this.sockets.set(id, set = new Set());
    set.add(ws);
    this.setPresence(id, { state: 'online', roomCode: null, joinable: false });
    return id;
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

  invite(fromPid, rawTo, roomCode) {
    this.touchActivity(fromPid);
    const from = this.resolveId(fromPid), to = this.resolveId(rawTo);
    const code = String(roomCode || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    if (!from || !to || !code) return { ok: false, msg: 'অবৈধ আমন্ত্রণ।' };
    const f = this.friendships.get(pairKey(from, to));
    if (!f || f.status !== 'accepted') return { ok: false, msg: 'শুধু বন্ধুদের আমন্ত্রণ জানানো যাবে।' };
    const pres = this.getPresenceForFriend(to);
    if (pres.state === 'playing') return { ok: false, msg: 'বন্ধু এখন ম্যাচে খেলছেন।' };
    if (pres.state === 'offline') return { ok: false, msg: 'বন্ধু এখন অফলাইনে আছেন।' };
    const expiresAt = Date.now() + INVITE_TTL_MS;
    this.invites.set(`${from}|${to}`, { from, to, code, expiresAt });
    const fromUser = this.users.get(from);
    this.sendTo(to, { t: 'friend:invite_received', from, name: fromUser?.displayName || from, code, expiresAt });
    return { ok: true, name: this.users.get(to)?.displayName || to };
  }

  respondInvite(toPid, rawFrom, accept) {
    const to = this.resolveId(toPid), from = this.resolveId(rawFrom);
    if (!to || !from) return { ok: false };
    const k = `${from}|${to}`, inv = this.invites.get(k);
    this.invites.delete(k);
    if (!inv || Date.now() > inv.expiresAt) return { ok: false, msg: 'আমন্ত্রণের মেয়াদ শেষ হয়ে গেছে।' };
    if (!accept) {
      const toU = this.users.get(to);
      this.sendTo(from, { t: 'friend:invite_declined', id: to, name: toU?.displayName || to });
      return { ok: true, accept: false };
    }
    return { ok: true, accept: true, code: inv.code };
  }
}
