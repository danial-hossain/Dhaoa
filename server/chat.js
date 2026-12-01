// Persistent Direct Message Store (data/chat.json) for Dhaoa.
// Enforces accepted-friendship checks, block checks, 20 msgs/min rate limit,
// 500-char max length, 30-day retention, delivery/read receipts, and unread counts.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHAT_PATH = path.join(ROOT, 'data/chat.json');
const RETENTION_MS = 30 * 86400000; // 30 days
const MAX_LEN = 500;
const RATE_PER_MIN = 20;
const BAD_WORDS = /\b(fuck|shit|bitch|asshole|bastard)\b/gi;

export function cleanMessageBody(raw, profanityFilter = true) {
  let s = String(raw || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (s.length > MAX_LEN) s = s.slice(0, MAX_LEN);
  if (profanityFilter) s = s.replace(BAD_WORDS, m => '*'.repeat(m.length));
  return s;
}

export class ChatStore {
  constructor(friendStore, filePath = CHAT_PATH) {
    this.fs = friendStore;
    this.filePath = filePath;
    this.messages = []; // { id, fromId, toId, body, kind, roomCode, createdAt, deliveredAt, readAt, deleted }
    this.rateLog = new Map(); // pid -> [timestamps]
    this.reports = [];
    this.db = null;
    this._load();
  }

  async attachDb(pool) {
    this.db = pool;
    const cutoff = Date.now() - RETENTION_MS;
    await pool.query('DELETE FROM messages WHERE created_at < $1', [cutoff]).catch(() => {});
    const res = await pool.query(
      'SELECT id, from_id, to_id, body, kind, room_code, created_at, delivered_at, read_at, deleted FROM messages WHERE created_at >= $1 ORDER BY created_at ASC',
      [cutoff]
    );
    if (!res.rows.length && this.messages.length) {
      for (const m of this.messages) this._upsertMessage(m);
      return;
    }
    const existingIds = new Set(this.messages.map(m => m.id));
    const merged = [];
    for (const r of res.rows) {
      if (!existingIds.has(r.id)) {
        merged.push({
          id: r.id,
          fromId: r.from_id,
          toId: r.to_id,
          body: r.body,
          kind: r.kind || 'text',
          roomCode: r.room_code || null,
          createdAt: Number(r.created_at),
          deliveredAt: r.delivered_at != null ? Number(r.delivered_at) : null,
          readAt: r.read_at != null ? Number(r.read_at) : null,
          deleted: !!r.deleted,
        });
      }
    }
    if (merged.length) {
      this.messages = merged.concat(this.messages).sort((a, b) => a.createdAt - b.createdAt);
    }
  }

  _upsertMessage(m) {
    if (!this.db) return;
    this.db.query(
      `INSERT INTO messages (id, from_id, to_id, body, kind, room_code, created_at, delivered_at, read_at, deleted)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE SET
         delivered_at = COALESCE(EXCLUDED.delivered_at, messages.delivered_at),
         read_at = COALESCE(EXCLUDED.read_at, messages.read_at),
         deleted = EXCLUDED.deleted`,
      [
        m.id, m.fromId, m.toId, m.body, m.kind || 'text', m.roomCode || null,
        Math.floor(m.createdAt),
        m.deliveredAt != null ? Math.floor(m.deliveredAt) : null,
        m.readAt != null ? Math.floor(m.readAt) : null,
        !!m.deleted,
      ]
    ).catch(() => {});
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const d = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      const cutoff = Date.now() - RETENTION_MS;
      this.messages = (d.messages || []).filter(m => m.createdAt >= cutoff);
      this.reports = d.reports || [];
    } catch {}
  }

  _save() {
    try {
      const cutoff = Date.now() - RETENTION_MS;
      if (this.messages.length && this.messages[0].createdAt < cutoff) {
        this.messages = this.messages.filter(m => m.createdAt >= cutoff);
      }
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = this.filePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ messages: this.messages, reports: this.reports }));
      fs.renameSync(tmp, this.filePath);
    } catch {}
  }

  _canDm(a, b) {
    const k = a < b ? `${a}|${b}` : `${b}|${a}`;
    const f = this.fs.friendships.get(k);
    return !!(f && f.status === 'accepted');
  }

  sendDm(fromPid, rawTo, rawBody, { kind = 'text', roomCode = null, profanityFilter = true } = {}) {
    const fromId = this.fs.resolveId(fromPid), toId = this.fs.resolveId(rawTo);
    if (!fromId || !toId || fromId === toId) return { ok: false, code: 'invalid', msg: 'অবৈধ প্রাপক।' };
    if (!this._canDm(fromId, toId)) return { ok: false, code: 'not_friend', msg: 'শুধু বন্ধুদের মেসেজ পাঠানো যাবে।' };

    const now = Date.now();
    const recent = (this.rateLog.get(fromId) || []).filter(t => now - t < 60000);
    if (recent.length >= RATE_PER_MIN) return { ok: false, code: 'rate_limited', msg: 'অপেক্ষা করুন — প্রতি মিনিটে সর্বোচ্চ ২০টি মেসেজ।' };

    const body = cleanMessageBody(rawBody, profanityFilter);
    if (!body && kind !== 'invite') return { ok: false, code: 'empty', msg: 'মেসেজ খালি হতে পারে না।' };

    recent.push(now);
    this.rateLog.set(fromId, recent);
    this.fs.touchActivity(fromId);

    const msg = {
      id: `m_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      fromId, toId, body: body || `রুম ${roomCode}-এ আমন্ত্রণ`,
      kind: kind === 'invite' ? 'invite' : 'text',
      roomCode: kind === 'invite' ? String(roomCode || '').slice(0, 4) : null,
      createdAt: now, deliveredAt: null, readAt: null, deleted: false,
    };
    this.messages.push(msg);

    const delivered = this.fs.sendTo(toId, {
      t: 'dm:new',
      msg: { ...msg, deliveredAt: now },
      fromName: this.fs.users.get(fromId)?.displayName || fromId,
    });
    if (delivered) msg.deliveredAt = now;
    this._save();
    this._upsertMessage(msg);
    return { ok: true, msg };
  }

  markDeliveredOnConnect(pid) {
    const id = this.fs.resolveId(pid);
    if (!id) return;
    const now = Date.now();
    const notifySenders = new Map();
    let changed = false;
    for (const m of this.messages) {
      if (m.toId === id && !m.deliveredAt && !m.deleted) {
        m.deliveredAt = now;
        changed = true;
        this._upsertMessage(m);
        if (!notifySenders.has(m.fromId)) notifySenders.set(m.fromId, []);
        notifySenders.get(m.fromId).push(m.id);
      }
    }
    if (changed) {
      this._save();
      for (const [senderId, ids] of notifySenders) {
        this.fs.sendTo(senderId, { t: 'dm:delivered', by: id, ids, deliveredAt: now });
      }
    }
  }

  getHistory(mePid, rawFriend, beforeId = null, limit = 50) {
    const me = this.fs.resolveId(mePid), fid = this.fs.resolveId(rawFriend);
    if (!me || !fid) return { messages: [], hasMore: false };
    let convo = this.messages.filter(m => !m.deleted && ((m.fromId === me && m.toId === fid) || (m.fromId === fid && m.toId === me)));
    if (beforeId) {
      const idx = convo.findIndex(m => m.id === beforeId);
      if (idx >= 0) convo = convo.slice(0, idx);
    }
    const lim = Math.max(1, Math.min(50, Number(limit) || 50));
    const hasMore = convo.length > lim;
    const slice = convo.slice(-lim);
    return { messages: slice, hasMore };
  }

  markRead(mePid, rawFriend) {
    const me = this.fs.resolveId(mePid), fid = this.fs.resolveId(rawFriend);
    if (!me || !fid) return [];
    const now = Date.now();
    const ids = [];
    for (const m of this.messages) {
      if (m.fromId === fid && m.toId === me && !m.readAt && !m.deleted) {
        m.readAt = now;
        if (!m.deliveredAt) m.deliveredAt = now;
        this._upsertMessage(m);
        ids.push(m.id);
      }
    }
    if (ids.length) {
      this._save();
      this.fs.sendTo(fid, { t: 'dm:read', by: me, ids, readAt: now });
    }
    return ids;
  }

  getUnreads(mePid) {
    const me = this.fs.resolveId(mePid);
    const counts = {};
    let total = 0;
    if (!me) return { counts, total };
    for (const m of this.messages) {
      if (m.toId === me && !m.readAt && !m.deleted) {
        counts[m.fromId] = (counts[m.fromId] || 0) + 1;
        total++;
      }
    }
    return { counts, total };
  }

  deleteOwn(mePid, msgId) {
    const me = this.fs.resolveId(mePid);
    const m = this.messages.find(x => x.id === msgId && x.fromId === me);
    if (!m) return { ok: false };
    m.deleted = true;
    this._save();
    this._upsertMessage(m);
    this.fs.sendTo(m.toId, { t: 'dm:deleted', id: m.id, fromId: me });
    return { ok: true, id: m.id, toId: m.toId };
  }

  reportMessage(mePid, msgId, reason) {
    const me = this.fs.resolveId(mePid);
    const m = this.messages.find(x => x.id === msgId && (x.toId === me || x.fromId === me));
    if (!m) return { ok: false };
    this.reports.push({ msgId: m.id, by: me, target: m.fromId, reason: String(reason || 'spam').slice(0, 64), at: Date.now() });
    this._save();
    return { ok: true };
  }
}
