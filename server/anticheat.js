// Anti-cheat helpers: per-connection rate limits, strict field validation and
// violation tracking with decay. Pure logic, no I/O, so the rules tests can
// exercise it directly without a server.
//
// What already existed (kept, not duplicated here): the movement budget in
// Room.onMove (speed/teleport clamp), wall/segment collision checks, and
// server-only capture in Room.tick. This module adds the missing layers:
// flooding, malformed input, and repeat-offender handling.

export const ANTICHEAT = {
  // Per-message-type token buckets: { rate (messages/second), burst (max burst) }.
  // 'mv' is sent by the client at 20/s; 'ping' is rare; the rest are clicks.
  // '*' is the combined budget for every message on one socket.
  limits: {
    mv: { rate: 45, burst: 120 },
    ping: { rate: 2, burst: 5 },
    zone_resync: { rate: 3, burst: 6 },
    ready: { rate: 5, burst: 10 },
    look: { rate: 5, burst: 10 },
    mode: { rate: 5, burst: 10 },
    start: { rate: 5, burst: 10 },
    bots: { rate: 5, burst: 10 },
    botdiff: { rate: 3, burst: 6 },
    aidebug: { rate: 2, burst: 5 },
    leave: { rate: 2, burst: 4 },
    join: { rate: 2, burst: 4 },
    // voice signalling (relayed, never stored): offers/answers are rare
    // (one per peer pair); ICE candidates are batched by the client, so
    // 8/s with a 30 burst is plenty even while a mesh is forming.
    'v-offer': { rate: 2, burst: 8 },
    'v-answer': { rate: 2, burst: 8 },
    'v-ice': { rate: 8, burst: 30 },
    'v-pcm': { rate: 16, burst: 32 },
    rchat: { rate: 4, burst: 8 },
    qchat: { rate: 3, burst: 6 },
    unknown: { rate: 5, burst: 10 },
    '*': { rate: 120, burst: 300 },
  },
  // Strikes decay after this long; a kick needs this many strikes inside it.
  strikeWindowMs: 30000,
  floodKickAt: 25, // dropped (rate-limited) messages
  moveKickAt: 40,  // corrected / illegal moves — tolerates lag bursts without kicking real players
  kickMsg: 'সন্দেহজনক আচরণ ধরা পড়েছে, তাই ম্যাচ থেকে বের করা হয়েছে। আবার জয়েন করতে পারো।',
  joinFloodMsg: 'অনেকবার চেষ্টা করা হয়েছে। একটু পরে আবার চেষ্টা করো।',
};

// Token-bucket rate limiter, one instance per connection (or per player).
export class RateLimiter {
  constructor(limits = ANTICHEAT.limits) {
    this.limits = limits;
    this.buckets = new Map(); // type -> { tokens, last }
  }

  allow(type, nowMs = Date.now()) {
    const lim = this.limits[type] || this.limits.unknown;
    let b = this.buckets.get(type);
    if (!b) { b = { tokens: lim.burst, last: nowMs }; this.buckets.set(type, b); }
    const dt = Math.max(0, (nowMs - b.last) / 1000);
    b.last = nowMs;
    b.tokens = Math.min(lim.burst, b.tokens + dt * lim.rate);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
}

// Strike counter with decay. A single laggy packet never kicks anyone:
// strikes expire after strikeWindowMs, and a kick needs repeated offences.
export class ViolationTracker {
  constructor({ windowMs = ANTICHEAT.strikeWindowMs, floodKickAt = ANTICHEAT.floodKickAt, moveKickAt = ANTICHEAT.moveKickAt } = {}) {
    this.windowMs = windowMs;
    this.floodKickAt = floodKickAt;
    this.moveKickAt = moveKickAt;
    this.strikes = []; // { kind: 'flood' | 'move', at }
  }

  #prune(nowMs) {
    const cut = nowMs - this.windowMs;
    while (this.strikes.length && this.strikes[0].at < cut) this.strikes.shift();
  }

  record(kind, nowMs = Date.now()) {
    this.#prune(nowMs);
    this.strikes.push({ kind, at: nowMs });
    return this.count(kind, nowMs);
  }

  count(kind, nowMs = Date.now()) {
    this.#prune(nowMs);
    let n = 0;
    for (const s of this.strikes) if (s.kind === kind) n++;
    return n;
  }

  shouldKick(nowMs = Date.now()) {
    return this.count('flood', nowMs) >= this.floodKickAt || this.count('move', nowMs) >= this.moveKickAt;
  }
}

// Strict movement-message validation. Returns a sanitised move or null.
// The client always sends numbers; strings, null, NaN, Infinity or absurd
// coordinates are rejected outright (Room.onMove used to coerce them).
export function validateMove(m, bounds) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const { x, y, z, yaw } = m;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return null;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  if (yaw !== undefined && (typeof yaw !== 'number' || !Number.isFinite(yaw))) return null;
  if (bounds) {
    // generous margin outside the map; onMove clamps to the map anyway
    const mgn = 1000;
    if (x < -mgn || x > bounds.w + mgn || z < -mgn || z > bounds.h + mgn) return null;
    if (y < -1 || y > 10) return null;
  }
  return { x, y, z, yaw: typeof yaw === 'number' ? yaw : 0, crouch: !!m.c, sprint: !!m.s };
}

// Ping echo value: only a finite number or a short string is echoed back,
// so a client cannot make the server bounce back a large payload.
export function validatePing(c) {
  if (typeof c === 'number' && Number.isFinite(c)) return c;
  if (typeof c === 'string' && c.length <= 32) return c;
  return null;
}

// Voice-signalling payload validation: SDP must be a short string, ICE
// candidates a short array of short strings — a client cannot make the
// server relay a large payload to another player.
export function validateVoiceSignal(m) {
  if (!m || typeof m !== 'object') return null;
  if (m.t === 'v-offer' || m.t === 'v-answer') {
    if (typeof m.sdp !== 'string' || !m.sdp.length || m.sdp.length > 8000) return null;
    return { sdp: m.sdp };
  }
  if (m.t === 'v-ice') {
    if (!Array.isArray(m.cands) || !m.cands.length || m.cands.length > 10) return null;
    if (!m.cands.every(c => typeof c === 'string' && c.length <= 1000)) return null;
    return { cands: m.cands };
  }
  return null;
}
