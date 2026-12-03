// One lobby + match. Everything that decides the game happens here, on the server.
import crypto from 'node:crypto';
import { MODES, DEFAULT_MODE, CFG, AREAS, TEST, maxHunters, proximityFactor, rollZoneRadii, jitterPhases } from './config.js';
import { World, RoadGraph, lonLatToXZ, xzToLonLat, OVERVIEW } from './world.js';
import { BotBrain, botName } from './bots.js';
import { randomLook, sanitizeLook } from '../client/src/lookdata.js';
import { RateLimiter, ViolationTracker, validateMove, validatePing, validateVoiceSignal, ANTICHEAT } from './anticheat.js';
import fs from 'node:fs';

// Characters: nobody picks one any more. Every player (human or bot) joins
// as 'random'; at match start resolveChar() assigns one of the 21 roster
// characters at random, and matchInfo() sends that assignment to every
// client so all players see the same character for each other.
const CHAR_IDS = JSON.parse(fs.readFileSync(new URL('../client/public/characters/characters.json', import.meta.url), 'utf8')).characters.map(c => c.id);
const pickChar = c => (CHAR_IDS.includes(c) ? c : 'random');
const resolveChar = c => (c === 'random' || !CHAR_IDS.includes(c) ? CHAR_IDS[Math.floor(Math.random() * CHAR_IDS.length)] : c);

const TIME_SCALE = Number(process.env.GAME_TIME_SCALE || 1); // tests only: >1 speeds the match clock
const now = () => Date.now();
const rnd = Math.random;
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// Pick a match centre anywhere on the big map: sample a random point inside
// the overview bounds (with margin so the whole first zone fits on the
// map), and accept it only when the streets there can actually host a
// match — enough street spawn points for every player. A few bad draws
// (river, fields, a sparse corner) are retried; after that we fall back to
// a random named area so a match always starts. Returns the label, the
// centre, and the World built for validation (reused by the match).
function pickRandomCentre(nPlayers, r0) {
  const margin = r0 + 150, need = Math.max(80, nPlayers * 3);
  let best = null, bestPts = -1;
  for (let tries = 0; tries < 8; tries++) {
    const x = margin + rnd() * (OVERVIEW.w - margin * 2);
    const z = margin + rnd() * (OVERVIEW.h - margin * 2);
    const world = new World(x, z, r0 + 50);
    const pts = world.spawnPoints(x, z, r0 * 0.8, rnd);
    if (pts.length >= need && pts.length > bestPts) { best = { area: labelFor(x, z), c: { x, z }, world }; bestPts = pts.length; }
  }
  if (best) return best;
  const area = AREAS[Math.floor(rnd() * AREAS.length)];
  return { area, c: lonLatToXZ(area.lon, area.lat), world: null };
}

// Label a random spot by the nearest named place on the map (the overview
// carries 661 of them), falling back to the nearest named area. The
// "এলোমেলো" marker tells players this was not one of the fixed areas.
function labelFor(x, z) {
  let best = null, bd = 1500 * 1500;
  for (const pl of OVERVIEW.places || []) {
    const d = (pl[3] - x) * (pl[3] - x) + (pl[4] - z) * (pl[4] - z);
    if (d < bd) { bd = d; best = pl; }
  }
  if (best) {
    const { lon, lat } = xzToLonLat(x, z);
    return { name: `${best[1]} · এলোমেলো`, bn: `${best[2]} এলোমেলো`, lat, lon };
  }
  let ba = AREAS[0], bad = Infinity;
  const { lon, lat } = xzToLonLat(x, z);
  for (const a of AREAS) {
    const ac = lonLatToXZ(a.lon, a.lat), d = (ac.x - x) ** 2 + (ac.z - z) ** 2;
    if (d < bad) { bad = d; ba = a; }
  }
  return { name: `${ba.name} · এলোমেলো`, bn: `${ba.bn} এলোমেলো`, lat, lon };
}

export class Room {
  constructor(code, isPublic, onEmpty, log) {
    this.code = code;
    this.isPublic = isPublic;
    this.onEmpty = onEmpty;
    this.log = log;
    this.players = new Map();
    this.hostId = null;
    this.mode = isPublic ? 'quick' : DEFAULT_MODE;
    this.botCount = 0;          // private rooms: bots the host adds
    this.botDiff = 'medium';    // Easy / Medium / Hard / Adaptive (default Medium)
    this.humanHistory = [];     // last 5 human win outcomes (1/0) for adaptive mode
    this.aiDebug = false;       // dev-only bot AI debug overlay toggle
    this.autoAt = null;         // public rooms: auto-start time
    this.publicFill = 6;        // public rooms: fill with bots up to this many players
    this.state = 'lobby';
    this.match = null;
    this.nextId = 1;
    this.timer = setInterval(() => this.tick(), 1000 / CFG.tickHz);
    this.snapEvery = Math.round(CFG.tickHz / CFG.snapshotHz) || 1;
    this.tickN = 0;
    this.snapSeq = 0;
    this.lastTickMs = 0;
  }

  // ---------- connection management ----------
  canJoin() { return this.state === 'lobby' && this.activeCount() < CFG.maxPlayers; }
  activeCount() { let n = 0; for (const p of this.players.values()) if (!p.removed) n++; return n; }

  addPlayer(ws, name, char, look, pid = null) {
    const id = this.nextId++;
    const p = {
      id, pid, name: String(name || 'Player').slice(0, 16), ws, token: crypto.randomBytes(12).toString('hex'), char: pickChar(char), look: null,
      ready: false, connected: true, discAt: 0, inMatch: false, removed: false,
      // anti-cheat: per-player rate limiter + violation tracker (bots never get one; they have no socket)
      limiter: new RateLimiter(), violations: new ViolationTracker(),
    };
    this.players.set(id, p);
    if (!this.hostId || !this.players.get(this.hostId)?.connected) this.hostId = id;
    this.send(p, { t: 'welcome', id, token: p.token, code: this.code });
    this.broadcastLobby();
    if (this.state === 'playing') this.send(p, { t: 'spectate', ...this.matchInfo(p) });
    return p;
  }

  reconnect(ws, token) {
    for (const p of this.players.values()) {
      if (p.token === token && !p.removed) {
        try { p.ws && p.ws !== ws && p.ws.close(); } catch {}
        p.ws = ws; p.connected = true; p.discAt = 0;
        this.send(p, { t: 'welcome', id: p.id, token: p.token, code: this.code, resumed: true });
        this.broadcastLobby();
        if (this.state === 'playing') this.send(p, { t: p.inMatch ? 'start' : 'spectate', ...this.matchInfo(p), resumed: true });
        this.log(`room ${this.code}: ${p.name} reconnected`);
        return p;
      }
    }
    return null;
  }

  disconnect(p) {
    if (!p || !p.connected) return;
    p.connected = false; p.discAt = now();
    this.log(`room ${this.code}: ${p.name} disconnected`);
    if (this.hostId === p.id) this.pickHost();
    this.broadcastLobby();
  }

  pickHost() {
    const c = [...this.players.values()].find(q => q.connected && !q.removed);
    this.hostId = c ? c.id : null;
  }

  removePlayer(p, reason) {
    p.removed = true;
    if (this.state === 'playing' && p.inMatch) {
      if (p.alive) this.eliminate(p, 'left', null);
      this.event({ k: 'left', id: p.id, name: p.name });
      this.ensureHunterExists();
      this.checkVictory();
    }
    if (this.state !== 'playing') this.players.delete(p.id);
    if (this.hostId === p.id) this.pickHost();
    this.log(`room ${this.code}: ${p.name} removed (${reason})`);
    this.broadcastLobby();
    if (![...this.players.values()].some(q => !q.removed && !q.isBot)) this.destroy();
  }

  destroy() {
    clearInterval(this.timer);
    this.onEmpty(this);
  }

  send(p, msg) {
    if (p.connected && p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(msg));
  }
  broadcast(msg) {
    const s = JSON.stringify(msg);
    for (const p of this.players.values()) if (p.connected && p.ws && p.ws.readyState === 1) p.ws.send(s);
  }
  event(e) { this.broadcast({ t: 'ev', ...e }); }

  broadcastLobby() {
    this.broadcast({
      t: 'lobby', code: this.code, host: this.hostId, mode: this.mode, state: this.state, public: this.isPublic,
      modes: Object.fromEntries(Object.entries(MODES).map(([k, m]) => [k, { name: m.name, total: m.total }])),
      players: [...this.players.values()].filter(p => !p.removed)
        .map(p => ({ id: p.id, pid: p.pid || null, name: p.name, char: p.char, ready: p.ready, connected: p.connected, inMatch: p.inMatch })),
      minPlayers: CFG.minPlayers, maxPlayers: CFG.maxPlayers, bots: this.botCount, botDiff: this.botDiff,
      autoIn: this.autoAt ? Math.max(0, Math.ceil((this.autoAt - now()) / 1000)) : null, publicFill: this.publicFill,
    });
  }

  // ---------- messages ----------
  onMessage(p, m) {
    if (!m || typeof m !== 'object' || p.removed) return;
    const t = now();
    // Rate-limit every message type. A dropped flood message counts as a
    // violation; repeated flooding kicks the player (see kickPlayer).
    if (!p.limiter.allow(m.t, t)) {
      p.violations.record('flood', t);
      if (p.violations.shouldKick(t)) this.kickPlayer(p, 'flood');
      return;
    }
    switch (m.t) {
      case 'ready':
        if (this.state === 'lobby') { p.ready = !!m.v; this.broadcastLobby(); }
        break;
      // No 'char' message any more: nobody picks a character. The server
      // assigns one of the 21 roster characters at random at match start
      // (see resolveChar in startMatch), so every client agrees.
      case 'look': {
        const l = sanitizeLook(m.look);
        if (l && (this.state === 'lobby' || !p.inMatch)) { p.look = l; this.broadcastLobby(); }
        break;
      }
      case 'mode':
        if (this.state === 'lobby' && p.id === this.hostId && MODES[m.mode]) { this.mode = m.mode; this.broadcastLobby(); }
        break;
      case 'start': {
        if (this.state !== 'lobby') return;
        const humans = [...this.players.values()].filter(q => !q.removed && !q.isBot && q.connected);
        if (this.isPublic) {
          if (humans.some(q => !q.ready)) return this.send(p, { t: 'error', msg: 'শুরু করতে আগে "প্রস্তুত" বাটনে ক্লিক করুন।' });
          this.startMatch();
          return;
        }
        if (p.id !== this.hostId) return this.send(p, { t: 'error', msg: 'শুধু হোস্ট ম্যাচ শুরু করতে পারে।' });
        if (this.connectedCount() + this.botCount < CFG.minPlayers) return this.send(p, { t: 'error', msg: 'কমপক্ষে ২ জন লাগবে। একটা বট যোগ করুন বা বন্ধুকে ডাকুন।' });
        if (humans.some(q => !q.ready)) return this.send(p, { t: 'error', msg: 'সবাই প্রস্তুত না হওয়া পর্যন্ত ম্যাচ শুরু করা যাবে না।' });
        this.startMatch();
        break;
      }
      case 'bots':
        if (this.state === 'lobby' && !this.isPublic && p.id === this.hostId) {
          this.botCount = Math.max(0, Math.min(CFG.maxPlayers - this.connectedCount(), Math.floor(Number(m.n) || 0)));
          this.broadcastLobby();
        }
        break;
      case 'botdiff':
        if (this.state === 'lobby' && !this.isPublic && p.id === this.hostId) {
          const d = String(m.diff || '').toLowerCase();
          if (['easy', 'medium', 'hard', 'adaptive'].includes(d)) {
            this.botDiff = d;
            this.broadcastLobby();
          }
        }
        break;
      case 'aidebug':
        this.aiDebug = !!m.v;
        break;
      case 'leave':
        // Deliberate exit mid-match: remove the player at once with outcome
        // 'left' — the same path a kick or a timed-out disconnect takes —
        // instead of waiting out the 20 s reconnect grace. removePlayer
        // handles hunter promotion, victory checks and room teardown; a
        // spectator (not inMatch) is just dropped from the roster.
        this.removePlayer(p, 'leave');
        break;
      case 'mv':
        this.onMove(p, m);
        break;
      case 'v-offer': case 'v-answer': case 'v-ice': case 'v-pcm':
        this.relayVoice(p, m);
        break;
      case 'rchat': {
        if (this.state !== 'lobby' || p.removed) return;
        const txt = String(m.body || '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 200);
        if (!txt) return;
        this.broadcast({ t: 'rchat', from: p.id, name: p.name, body: txt, at: now() });
        break;
      }
      case 'qchat': {
        if (this.state !== 'playing' || !p.inMatch || !p.alive) return;
        const ALLOWED = ['এদিকে!', 'সাবধান!', 'সাহায্য করো!'];
        const txt = ALLOWED[Number(m.idx)];
        if (!txt) return;
        for (const q of this.players.values()) {
          if (!q.isBot && q.connected && q.inMatch && q.alive && q.role === p.role) {
            this.send(q, { t: 'qchat', from: p.id, name: p.name, body: txt });
          }
        }
        break;
      }
      case 'ping': {
        // echo only a validated value; a client cannot make us bounce back a big payload
        const c = validatePing(m.c);
        this.send(p, { t: 'pong', c: c === null ? null : c, s: now() });
        break;
      }
      case 'zone_resync': {
        if (this.state !== 'playing' || !this.match) break;
        const cur = this.phaseAt(this.match.elapsed);
        const zone = this.currentZone();
        const nz = this.nextZone();
        this.send(p, {
          t: 'zone_sync',
          st: now(),
          el: +this.match.elapsed.toFixed(2),
          pi: cur.i,
          pleft: +cur.left.toFixed(2),
          zone: { x: +zone.x.toFixed(1), z: +zone.z.toFixed(1), r: +zone.r.toFixed(1) },
          next: nz ? { x: +nz.x.toFixed(1), z: +nz.z.toFixed(1), r: nz.r, sh: !!nz.shrinking } : null,
        });
        break;
      }
      default:
        // Unknown message types are dropped (and rate-limited above). There
        // is deliberately no client-reported capture: capture is decided by
        // the server alone, by distance, in tick().
        break;
    }
  }

  // Remove a repeat offender: tell them why (Bangla), close the socket and
  // take them out of the match/lobby. Temporary, not a ban — they can join
  // again with a fresh connection. A kicked player cannot resume with the
  // old token (reconnect rejects removed players).
  kickPlayer(p, reason) {
    if (!p || p.removed) return;
    this.log(`room ${this.code}: ${p.name} kicked (${reason})`);
    this.send(p, { t: 'error', msg: ANTICHEAT.kickMsg, kicked: true });
    try { p.ws && p.ws.close(); } catch {}
    this.removePlayer(p, 'kick:' + reason);
  }

  // One illegal move = one strike. Strikes decay after 30 s and a kick needs
  // 15 in that window, so a laggy player is never kicked for one bad packet.
  recordMoveViolation(p, t) {
    p.violations.record('move', t);
    if (p.violations.shouldKick(t)) this.kickPlayer(p, 'move');
  }

  // Voice signalling relay (WebRTC offers/answers/ICE): the server only
  // passes the envelope to the intended player — audio itself is
  // peer-to-peer and never touches the server. Both sides must be alive
  // in the same match (so an eliminated player cannot ghost for the living,
  // and bots never get signalling), the payload is size-checked, and `from`
  // is always overwritten with the sender's real id.
  relayVoice(p, m) {
    if (p.removed || p.isBot || !p.connected) return;
    if (this.state !== 'lobby' && (this.state !== 'playing' || !p.inMatch || !p.alive)) return;
    const to = Number(m.to);
    if (!Number.isInteger(to) || to === p.id) return;
    const q = this.players.get(to);
    if (!q || q.removed || q.isBot || !q.connected) return;
    if (this.state === 'playing' && (!q.inMatch || !q.alive || p.role !== q.role)) return;
    if (m.t === 'v-pcm') {
      if (typeof m.d === 'string' && m.d.length <= 8192) {
        this.send(q, { t: 'v-pcm', from: p.id, d: m.d, sr: Number(m.sr) || 8000 });
      }
      return;
    }
    const payload = validateVoiceSignal(m);
    if (!payload) return;
    this.send(q, { t: m.t, from: p.id, ...payload });
  }

  connectedCount() { let n = 0; for (const p of this.players.values()) if (p.connected && !p.removed && !p.isBot) n++; return n; }

  addBots(n) {
    const used = new Set([...this.players.values()].map(p => p.name));
    for (let i = 0; i < n; i++) {
      const id = this.nextId++;
      // the look is picked first so the name matches its gender (see botName)
      const name = botName(used, Math.random() < 0.5 ? 0 : 1); used.add(name);
      this.players.set(id, { id, name, isBot: true, ws: null, token: '', char: 'random', look: null, ready: true, connected: true, discAt: 0, inMatch: false, removed: false });
    }
  }

  // ---------- match setup ----------
  startMatch() {
    const mode = MODES[this.mode];
    const humans = this.connectedCount();
    const nBots = this.isPublic ? Math.max(0, Math.min(CFG.maxPlayers, Math.max(this.publicFill, humans)) - humans) : Math.min(this.botCount, CFG.maxPlayers - humans);
    this.addBots(nBots);
    this.autoAt = null;
    const parts = [...this.players.values()].filter(p => p.connected && !p.removed);
    const N = parts.length;
    const cap = maxHunters(N);
    // Per-match zone: fresh radii and fresh phase lengths every match, so
    // no two matches play the same. Tests that set zoneRadius keep the
    // fixed values (and the fixed phase list) for determinism.
    const zoneRadius = TEST.zoneRadius ? CFG.zoneRadius : rollZoneRadii(rnd, this.mode);
    const def = { ...mode, phases: TEST.zoneRadius ? mode.phases : jitterPhases(mode.phases, mode.total, rnd) };
    // Match centre: any playable spot on the big Dhaka map, not just the
    // 10 named areas. Tests keep the fixed area override.
    const picked = TEST.area != null
      ? { area: AREAS[TEST.area], c: lonLatToXZ(AREAS[TEST.area].lon, AREAS[TEST.area].lat), world: null }
      : pickRandomCentre(N, zoneRadius[0]);
    const area = picked.area;
    const c = picked.c;
    const world = picked.world || new World(c.x, c.z, zoneRadius[0] + 50);

    // Zones: each next circle lies fully inside the previous one. The
    // centre offset uses the full allowed range — sometimes pushing right
    // up to the rim — so the next circle is never where players expect it.
    const zones = [{ x: c.x + (TEST.zoneOffset || 0), z: c.z, r: zoneRadius[0] }];
    for (let i = 1; i < zoneRadius.length; i++) {
      zones.push(this.#computeZoneFrom(zones[i - 1], zoneRadius[i], world, rnd));
    }

    // Spawn points on streets inside the first zone.
    let pts = world.spawnPoints(c.x, c.z, zones[0].r * 0.8, rnd);
    const streetPts = pts.length;
    while (pts.length < N * 3) {
      const a = rnd() * 6.28, d = Math.sqrt(rnd()) * zones[0].r * 0.8;
      const x = c.x + Math.cos(a) * d, z = c.z + Math.sin(a) * d;
      if (world.clear(x, z, 1.2)) pts.push([x, z]);
    }
    const hunter = parts[Math.floor(rnd() * N)];
    const hiders = parts.filter(p => p !== hunter);
    const used = [];
    const spread = (cands, others) => {
      let best = cands[0], bd = -1;
      for (const q of cands) {
        let md = 1e9;
        for (const o of others) md = Math.min(md, Math.hypot(q[0] - o[0], q[1] - o[1]));
        if (others.length === 0) md = rnd();
        if (md > bd) { bd = md; best = q; }
      }
      return best;
    };
    for (const h of hiders) {
      const cands = [];
      for (let i = 0; i < 40; i++) cands.push(pts[Math.floor(rnd() * pts.length)]);
      // keep hiders spread out but not across the whole zone
      const s = spread(cands.filter(q => Math.hypot(q[0] - c.x, q[1] - c.z) < zones[0].r * 0.6).concat(cands.slice(0, 3)), used);
      used.push(s);
      h.spawn = s;
    }
    {
      let best = pts[0], bd = -1;
      for (const q of pts.slice(0, 400)) {
        let md = 1e9;
        for (const o of used) md = Math.min(md, Math.hypot(q[0] - o[0], q[1] - o[1]));
        const score = Math.min(md, CFG.hunterMinSpawnDistance * 1.5);
        if (score > bd) { bd = score; best = q; }
      }
      hunter.spawn = best;
    }

    if (TEST.spawn === 'cluster') { // tests: everyone starts on the street point nearest the centre
      pts.sort((a, b) => Math.hypot(a[0] - c.x, a[1] - c.z) - Math.hypot(b[0] - c.x, b[1] - c.z));
      for (const p of parts) p.spawn = pts[0];
    }
    const t = now();
    for (const p of this.players.values()) {
      p.inMatch = false; p.alive = false; p.role = 'spectator';
    }
    for (const p of parts) {
      Object.assign(p, {
        inMatch: true, alive: true, role: p === hunter ? 'hunter' : 'hider', wasHunter: p === hunter,
        hp: CFG.maxHp, stamina: CFG.stamina.max, staminaAt: 0, pf: 1, hb: 0,
        x: p.spawn[0], y: 0, z: p.spawn[1], yaw: rnd() * 6.28, crouch: false, sprint: false,
        lastMoveAt: t, capReadyAt: 0, captures: 0, outcome: null, by: null, endedAt: null, convertedAt: null,
      });
    }
    this.match = {
      mode: this.mode, def, startedAt: t, elapsed: 0, lastTick: t, phaseIdx: -1,
      area, zones, zoneRadius, world, rnd, startPlayers: N, cap, initialHunter: hunter.id, captured: 0, ended: false,
      graph: new RoadGraph(world, c.x, c.z, zones[0].r + 60),
    };
    const adaptiveRate = this.humanHistory.length
      ? this.humanHistory.reduce((a, b) => a + b, 0) / this.humanHistory.length
      : 0.5;
    for (const p of parts) { if (p.isBot) p.brain = new BotBrain(p, this, { diff: this.botDiff, adaptiveRate }); p.mchar = resolveChar(p.char); }
    this.state = 'playing';
    this.onMatchStart?.(this.code);
    for (const p of parts) if (!p.isBot) this.onPresence?.(p);
    this.log(`room ${this.code}: match start mode=${this.mode} players=${N} cap=${cap} area=${area.name} hunter=${hunter.name} radii=[${zoneRadius.join(',')}] street=${streetPts} phases=[${def.phases.map(p => p.dur).join(',')}]`);
    for (const p of this.players.values()) this.send(p, { t: p.inMatch ? 'start' : 'spectate', ...this.matchInfo(p) });
    this.broadcastLobby();
    this.updatePhase();
  }

  matchInfo(p) {
    const m = this.match;
    const cur = this.phaseAt(m.elapsed);
    const nz = this.nextZone();
    return {
      mode: m.mode, modeName: m.def.name, total: m.def.total,
      phases: m.def.phases.map(ph => ({ key: ph.key, n: ph.n || 0, dur: ph.dur, final: !!ph.final })),
      area: { name: m.area.name, bn: m.area.bn },
      pi: cur.i, pleft: +cur.left.toFixed(2),
      zone: this.currentZone(),
      next: nz ? { x: +nz.x.toFixed(1), z: +nz.z.toFixed(1), r: nz.r, sh: !!nz.shrinking } : null,
      cap: m.cap, startPlayers: m.startPlayers,
      you: { id: p.id, char: p.mchar || resolveChar(p.char), look: p.look || null, role: p.inMatch ? p.role : 'spectator', x: p.x ?? m.zones[0].x, z: p.z ?? m.zones[0].z, yaw: p.yaw || 0, alive: !!p.alive },
      roster: [...this.players.values()].filter(q => q.inMatch).map(q => ({ id: q.id, pid: q.pid || null, name: q.name, char: q.mchar || resolveChar(q.char), look: q.look || null, bot: !!q.isBot })),
      cfg: { speed: CFG.speed, stamina: CFG.stamina, proximity: CFG.proximity, heartbeatRange: CFG.heartbeatRange, sprintPenaltyScale: CFG.sprintPenaltyScale, maxHp: CFG.maxHp },
      elapsed: m.elapsed, map: { origin: OVERVIEW.origin },
    };
  }

  #computeZoneFrom(prev, r, world, rnd = Math.random) {
    const reach = (0.7 + rnd() * 0.3) * Math.max(0, prev.r - r);
    let best = null;
    for (let tries = 0; tries < 30; tries++) {
      const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * reach;
      const cand = { x: prev.x + Math.cos(a) * d, z: prev.z + Math.sin(a) * d, r };
      if (!world || !world.blocked(cand.x, cand.z)) { best = cand; break; }
      best = cand;
    }
    return best;
  }

  // ---------- timeline ----------
  phaseAt(elapsed) {
    const ph = this.match.def.phases;
    let acc = 0;
    for (let i = 0; i < ph.length; i++) {
      if (elapsed < acc + ph[i].dur) return { i, ph: ph[i], start: acc, left: acc + ph[i].dur - elapsed };
      acc += ph[i].dur;
    }
    return { i: ph.length, ph: null, start: acc, left: 0 };
  }

  currentZone() {
    const m = this.match;
    const { ph, start } = this.phaseAt(m.elapsed);
    if (!ph) return { ...m.zones[m.zones.length - 1] };
    if (ph.key === 'shrink') {
      const a = m.zones[ph.from], b = m.zones[ph.to];
      const k = Math.min(1, Math.max(0, (m.elapsed - start) / ph.dur));
      return { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k, r: a.r + (b.r - a.r) * k };
    }
    return { ...m.zones[ph.zone] };
  }

  nextZone() {
    const m = this.match;
    if (!m) return null;
    const { ph, left } = this.phaseAt(m.elapsed);
    // Only the FINAL zone phase (hunt 4 / final) may have nextZone == null.
    if (!ph || (ph.key === 'hunt' && (ph.final || ph.n > 3))) return null;
    let idx = 1;
    if (ph.key === 'shrink') idx = ph.to;
    else if (ph.key === 'hide') idx = 1;
    else if (ph.key === 'hunt' && ph.n <= 3) idx = ph.n;
    let z = m.zones[idx];
    if (!z) {
      const prev = m.zones[idx - 1] || m.zones[m.zones.length - 1] || { x: 0, z: 0, r: CFG.zoneRadius[0] };
      const r = (m.zoneRadius && m.zoneRadius[idx]) ?? CFG.zoneRadius[idx] ?? Math.max(30, prev.r * 0.5);
      const errState = {
        code: this.code,
        elapsed: +m.elapsed.toFixed(2),
        phase: ph,
        idx,
        zonesLen: m.zones.length,
        currentZone: this.currentZone(),
      };
      console.error('[zone-invariant] nextZone was null during non-final phase; computing immediately', errState);
      this.log(`ERROR [zone-invariant] nextZone null at phase=${ph.key}${ph.n || ''} idx=${idx} elapsed=${m.elapsed.toFixed(1)}`);
      z = this.#computeZoneFrom(prev, r, m.world, m.rnd || Math.random);
      m.zones[idx] = z;
    }
    if (ph.key === 'shrink') return { ...z, shrinking: true };
    if (ph.key === 'hide') return { ...z, inS: left + (m.def.phases[1]?.dur || 0) };
    return { ...z, inS: left };
  }

  zoneDps() {
    const { ph } = this.phaseAt(this.match.elapsed);
    if (!ph) return CFG.zoneDps[CFG.zoneDps.length - 1];
    return CFG.zoneDps[ph.key === 'shrink' ? ph.from : ph.zone];
  }

  updatePhase() {
    const m = this.match;
    const cur = this.phaseAt(m.elapsed);
    if (cur.i !== m.phaseIdx) {
      const prev = m.phaseIdx;
      m.phaseIdx = cur.i;
      if (cur.ph) {
        this.event({ k: 'phase', key: cur.ph.key, n: cur.ph.n || 0, dur: cur.ph.dur, final: !!cur.ph.final, first: prev < 0 });
        this.log(`room ${this.code}: phase ${cur.ph.key}${cur.ph.n || ''} at ${m.elapsed.toFixed(1)}s`);
      }
    }
    const nz = this.nextZone();
    const key = nz ? `${Math.round(nz.x)},${Math.round(nz.z)},${nz.r}` : null;
    if (nz && key !== m.announced) {
      m.announced = key;
      if (!nz.shrinking) this.event({ k: 'zone', next: nz });
    }
  }

  // ---------- per-tick rules ----------
  tick() {
    const tickStart = performance.now();
    this.tickN++;
    const t = now();
    for (const p of [...this.players.values()]) {
      if (!p.connected && !p.removed && t - p.discAt > CFG.reconnectGrace * 1000) this.removePlayer(p, 'timeout');
    }
    if (this.state === 'lobby' && this.isPublic && TEST.publicCountdown) {
      const humans = [...this.players.values()].filter(q => !q.removed && !q.isBot && q.connected);
      const allReady = humans.length > 0 && humans.every(q => q.ready);
      if (allReady) {
        if (!this.autoAt) { this.autoAt = t + CFG.publicCountdown * 1000; this.broadcastLobby(); }
        else if (t >= this.autoAt) { this.startMatch(); return; }
        else if (this.tickN % CFG.tickHz === 0) this.broadcastLobby();
      } else if (this.autoAt) { this.autoAt = null; this.broadcastLobby(); }
    }
    if (this.state !== 'playing') return;
    const m = this.match;
    const dtReal = Math.min(0.25, (t - m.lastTick) / 1000);
    m.lastTick = t;
    const dt = dtReal * TIME_SCALE;
    m.elapsed += dt;
    this.updatePhase();
    if (m.elapsed >= m.def.total) { this.endMatch('timer'); return; }
    const phase = this.phaseAt(m.elapsed).ph;
    const zone = this.currentZone();
    const dps = this.zoneDps();
    const alive = [...this.players.values()].filter(p => p.inMatch && p.alive);
    const hunters = alive.filter(p => p.role === 'hunter');
    const hiders = alive.filter(p => p.role === 'hider');

    // proximity slowdown + heartbeat (hiders only), nearest active hunter
    for (const h of hiders) {
      let nd = 1e9;
      for (const k of hunters) nd = Math.min(nd, dist(h, k));
      const target = proximityFactor(nd);
      const a = Math.min(1, CFG.proximitySmoothing * dtReal);
      h.pf += (target - h.pf) * a;
      const hbT = nd < CFG.heartbeatRange ? 1 - nd / CFG.heartbeatRange : 0;
      h.hb += (hbT - h.hb) * a;
    }
    for (const k of hunters) { k.pf = 1; k.hb = 0; }

    // stamina regeneration when not sprinting (hunters recover 1.25x faster to sustain chases)
    for (const p of alive) {
      const regen = p.role === 'hunter' ? CFG.stamina.regen * 1.25 : CFG.stamina.regen;
      if (!p.sprint && t - p.staminaAt > CFG.stamina.regenDelay * 1000) p.stamina = Math.min(CFG.stamina.max, p.stamina + regen * dtReal);
    }

    // bots move under the same rules (their speed already includes slowdown and stamina)
    if (phase) {
      const ctx = { phase, zone, hunters, hiders, now: t };
      for (const b of alive) if (b.isBot && b.alive && b.brain) {
        try { b.brain.update(dt, ctx); } catch (e) { this.log(`bot ${b.name} error: ${e.message}`); }
      }
    }

    // gentle player separation: two bodies must never stand inside each
    // other (bots used to walk onto the exact same spot and merge into one
    // character on screen). Runs before the capture check, so a hunter
    // pushed into range still catches that tick.
    if (phase) this.separate(alive, phase, dt);

    // touch capture (never during the hiding phase)
    if (phase && phase.key !== 'hide') {
      for (const k of hunters) {
        if (!k.alive || k.role !== 'hunter' || t < k.capReadyAt) continue;
        for (const h of hiders) {
          if (!h.alive || h.role !== 'hider') continue;
          if (dist(k, h) <= CFG.captureDistance && Math.abs((k.y || 0) - (h.y || 0)) <= CFG.captureHeight) {
            this.capture(k, h, t);
            break;
          }
        }
      }
      // Hunter helpers: (1) Noise Ping when a hider sprints; (2) Final-60s Radar Pulse
      const pings = [];
      for (const h of hiders) {
        if (h.alive && h.sprint && t - (h.lastNoiseAt || 0) >= 2500) {
          h.lastNoiseAt = t;
          pings.push({ x: Math.round(h.x + (rnd() - 0.5) * 14), z: Math.round(h.z + (rnd() - 0.5) * 14), kind: 'noise' });
        }
      }
      const radarInterval = (m.def.total - m.elapsed <= 60) ? 18000 : 35000;
      if (hiders.length && t - (m.lastRadarAt || 0) >= radarInterval) {
        m.lastRadarAt = t;
        for (const h of hiders) {
          pings.push({ x: Math.round(h.x + (rnd() - 0.5) * 24), z: Math.round(h.z + (rnd() - 0.5) * 24), kind: 'radar' });
          if (!h.isBot && h.connected) this.send(h, { t: 'radarWarn' });
        }
      }
      if (pings.length) {
        for (const k of hunters) if (!k.isBot && k.connected) this.send(k, { t: 'pings', pings });
      }
    }

    // zone damage, same for both teams
    for (const p of alive) {
      if (!p.alive) continue;
      if (Math.hypot(p.x - zone.x, p.z - zone.z) > zone.r) {
        p.hp -= dps * dt;
        if (p.hp <= 0) {
          p.hp = 0;
          if (p.isBot && process.env.BOT_DEBUG) { const n = this.nextZone(); this.log(`DEBUG zone death ${p.name} mode=${p.brain.mode} path=${p.brain.path.length} d=${Math.hypot(p.x - zone.x, p.z - zone.z).toFixed(0)} r=${zone.r.toFixed(0)} next=${n ? Math.hypot(p.x - n.x, p.z - n.z).toFixed(0) + '/' + n.r : '-'} node=${m.graph.nearest(p.x, p.z)}`); }
          this.eliminate(p, 'zone', null);
        }
      } else if (p.hp < CFG.maxHp) {
        p.hp = Math.min(CFG.maxHp, p.hp); // no regeneration; keeps value bounded
      }
    }
    if (this.checkVictory()) return;
    this.lastTickMs = +(performance.now() - tickStart).toFixed(2);
    if (this.tickN % this.snapEvery === 0) this.sendSnapshots(zone);
  }

  // Push overlapping players apart slowly (max ~2 m/s per player) along
  // the line between them, sliding around buildings instead of into
  // them — a soft nudge, never a teleport. Server-side only, so the
  // anti-cheat never sees it as a player move; humans get a 'corr' so
  // their client follows. A hunter is never moved during the hiding phase
  // (the hunter is frozen there) — the other player moves instead.
  separate(alive, phase, dt) {
    const m = this.match;
    const R = 0.9; // two 0.45 m bodies
    const maxPush = 2 * dt;
    const before = new Map(alive.map(p => [p.id, [p.x, p.z]]));
    for (let i = 0; i < alive.length; i++) {
      for (let j = i + 1; j < alive.length; j++) {
        const a = alive[i], b = alive[j];
        let dx = b.x - a.x, dz = b.z - a.z;
        const d = Math.hypot(dx, dz);
        if (d >= R) continue;
        // exactly on top of each other: pick an axis (d itself stays 0
        // for the push math below — reassigning it here once made the
        // push negative and exact overlaps never separated)
        if (d < 1e-6) { dx = 1; dz = 0; }
        else { dx /= d; dz /= d; }
        // a hunter is frozen during the hiding phase: never move them,
        // but still push the OTHER player away (at twice the rate, so the
        // gap still closes) — otherwise a hider can stand inside the
        // frozen hunter for the whole hide phase
        const frozenA = phase.key === 'hide' && a.role === 'hunter';
        const frozenB = phase.key === 'hide' && b.role === 'hunter';
        let pushA = frozenA ? 0 : Math.min((R - d) / 2, maxPush);
        let pushB = frozenB ? 0 : Math.min((R - d) / 2, maxPush);
        if (frozenA && !frozenB) pushB = Math.min(R - d, maxPush * 2);
        if (frozenB && !frozenA) pushA = Math.min(R - d, maxPush * 2);
        if (pushA > 0) this.#pushApart(a, -dx, -dz, pushA);
        if (pushB > 0) this.#pushApart(b, dx, dz, pushB);
      }
    }
    for (const p of alive) {
      if (p.isBot) continue;
      const [bx, bz] = before.get(p.id);
      if (Math.hypot(p.x - bx, p.z - bz) > 0.02) this.send(p, { t: 'corr', x: p.x, y: 0, z: p.z });
    }
  }

  // Move one player by `push` metres along (ux, uz) unless a building is
  // in the way — then slide along the free axis only, then sideways
  // (a pair boxed into a diagonal gap can be stuck on every axis-aligned
  // step while a sideways slide is open). Never leaves the map.
  #bodyBlocked(world, x, z, r = 0.35, y = 0) {
    return world.blocked(x, z, y) || world.blocked(x + r, z, y) || world.blocked(x - r, z, y) || world.blocked(x, z + r, y) || world.blocked(x, z - r, y);
  }

  #pushApart(p, ux, uz, push) {
    const m = this.match, py = p.y || 0;
    const nx = p.x + ux * push, nz = p.z + uz * push;
    if (!this.#bodyBlocked(m.world, nx, nz, 0.35, py)) { p.x = nx; p.z = nz; }
    else if (!this.#bodyBlocked(m.world, p.x + ux * push, p.z, 0.35, py)) p.x += ux * push;
    else if (!this.#bodyBlocked(m.world, p.x, p.z + uz * push, 0.35, py)) p.z += uz * push;
    else if (!this.#bodyBlocked(m.world, p.x - uz * push, p.z + ux * push, 0.35, py)) { p.x += -uz * push; p.z += ux * push; }
    else if (!this.#bodyBlocked(m.world, p.x + uz * push, p.z - ux * push, 0.35, py)) { p.x += uz * push; p.z -= ux * push; }
    // else boxed in on every side: stay put, the other player still moves away
    p.x = Math.max(1, Math.min(OVERVIEW.w - 1, p.x));
    p.z = Math.max(1, Math.min(OVERVIEW.h - 1, p.z));
  }

  capture(k, h, t) {
    const m = this.match;
    k.capReadyAt = t + CFG.captureCooldown * 1000;
    k.captures++;
    m.captured++;
    const huntersAlive = [...this.players.values()].filter(p => p.inMatch && p.alive && p.role === 'hunter').length;
    if (huntersAlive < m.cap) {
      h.role = 'hunter'; h.wasHunter = true; h.convertedAt = m.elapsed; h.by = k.id;
      h.capReadyAt = t + CFG.convertGrace * 1000; h.pf = 1; h.hb = 0;
      this.event({ k: 'convert', id: h.id, name: h.name, by: k.id, byName: k.name, hunters: huntersAlive + 1, cap: m.cap });
      this.log(`room ${this.code}: ${k.name} infected ${h.name} (${huntersAlive + 1}/${m.cap})`);
    } else {
      this.eliminate(h, 'captured', k);
      this.log(`room ${this.code}: ${k.name} eliminated ${h.name} (capacity full)`);
    }
  }

  eliminate(p, cause, by) {
    if (!p.alive) return;
    p.alive = false;
    p.outcome = cause;
    p.by = by ? by.id : p.by;
    p.endedAt = this.match.elapsed;
    p.lastRole = p.role;
    p.role = 'eliminated';
    this.event({ k: 'elim', id: p.id, name: p.name, cause, by: by ? by.id : null, byName: by ? by.name : null, wasRole: p.lastRole });
  }

  // If every hunter disconnected for good, hand the role to a random hider so the match can continue.
  ensureHunterExists() {
    const m = this.match;
    if (!m || m.ended) return;
    const alive = [...this.players.values()].filter(p => p.inMatch && p.alive && !p.removed);
    if (alive.some(p => p.role === 'hunter')) return;
    const hiders = alive.filter(p => p.role === 'hider' && p.connected);
    if (hiders.length >= 2) {
      const n = hiders[Math.floor(rnd() * hiders.length)];
      n.role = 'hunter'; n.wasHunter = true; n.convertedAt = m.elapsed; n.capReadyAt = now() + 3000; n.pf = 1; n.hb = 0;
      this.event({ k: 'promote', id: n.id, name: n.name });
      this.log(`room ${this.code}: ${n.name} promoted to hunter (no hunters left)`);
    }
  }

  checkVictory() {
    const m = this.match;
    if (!m || m.ended) return true;
    const alive = [...this.players.values()].filter(p => p.inMatch && p.alive);
    const hiders = alive.filter(p => p.role === 'hider');
    const hunters = alive.filter(p => p.role === 'hunter');
    if (hiders.length === 0) { this.endMatch('hunters'); return true; }
    if (hunters.length === 0) { this.endMatch('no-hunters'); return true; }
    return false;
  }

  endMatch(reason) {
    const m = this.match;
    if (m.ended) return;
    m.ended = true;
    const alive = [...this.players.values()].filter(p => p.inMatch && p.alive);
    const hidersAlive = alive.filter(p => p.role === 'hider');
    let winner;
    if (reason === 'hunters') winner = 'hunters';
    else if (reason === 'no-hunters') winner = 'hiders';
    else winner = hidersAlive.length > 0 ? 'hiders' : 'hunters';
    const roster = [...this.players.values()].filter(p => p.inMatch);
    const results = roster.map(p => {
      const finalRole = p.alive ? p.role : p.lastRole;
      let status;
      if (p.alive && p.role === 'hider') status = 'survived';
      else if (p.alive && p.role === 'hunter') status = p.id === m.initialHunter ? 'hunter' : 'infected';
      else status = p.outcome; // captured | zone | left
      const won = winner === 'hiders' ? (p.alive && p.role === 'hider') : (finalRole === 'hunter' || (p.alive && p.role === 'hunter'));
      return {
        id: p.id, pid: p.pid || null, name: p.name, bot: !!p.isBot, startRole: p.id === m.initialHunter ? 'hunter' : 'hider', finalRole, status, won,
        captures: p.captures || 0, time: Math.round(p.alive ? m.elapsed : (p.endedAt ?? m.elapsed)),
        convertedAt: p.convertedAt != null ? Math.round(p.convertedAt) : null,
      };
    });
    const summary = {
      t: 'end', winner, reason,
      survivingHiders: hidersAlive.length,
      totalHunters: roster.filter(p => p.wasHunter).length,
      captured: m.captured,
      duration: Math.round(Math.min(m.elapsed, m.def.total)),
      modeName: m.def.name, area: m.area.name, cap: m.cap, startPlayers: m.startPlayers, results,
    };
    this.log(`room ${this.code}: match end winner=${winner} reason=${reason} survivors=${hidersAlive.length} t=${summary.duration}s`);
    // Track human win rate over the last 5 matches for Adaptive difficulty
    const humanRes = results.filter(r => !r.bot);
    if (humanRes.length) {
      const anyWon = humanRes.some(r => r.won) ? 1 : 0;
      this.humanHistory.push(anyWon);
      if (this.humanHistory.length > 5) this.humanHistory.shift();
    }
    this.broadcast(summary);
    this.state = 'lobby';
    this.match = null;
    for (const p of [...this.players.values()]) {
      p.inMatch = false; p.ready = false; p.alive = false; p.brain = null; p.mchar = null;
      if (!p.isBot) this.onPresence?.(p);
      if (p.removed || p.isBot) this.players.delete(p.id);
    }
    if (!this.players.get(this.hostId)) this.pickHost();
    this.broadcastLobby();
  }

  // ---------- movement validation ----------
  onMove(p, m) {
    if (this.state !== 'playing' || !p.inMatch || !p.alive) return;
    const t = now();
    // malformed moves (strings, null, NaN, absurd coordinates) are dropped
    // outright instead of being coerced; each one is a strike
    const mv = validateMove(m, OVERVIEW);
    if (!mv) { this.recordMoveViolation(p, t); return; }
    const { x, y, z } = mv;
    const mt = this.match;
    const phase = this.phaseAt(mt.elapsed).ph;
    p.yaw = mv.yaw;
    p.crouch = mv.crouch;
    if (phase && phase.key === 'hide' && p.role === 'hunter') {
      p.lastMoveAt = t;
      const hd = Math.hypot(x - p.x, z - p.z);
      if (hd > 0.05) {
        this.send(p, { t: 'corr', x: p.x, y: 0, z: p.z });
        if (hd > 0.5) this.recordMoveViolation(p, t);
      }
      return;
    }
    const dt = Math.min(2.5, Math.max(0.03, (t - p.lastMoveAt) / 1000));
    p.lastMoveAt = t;
    const wantsSprint = mv.sprint && !p.crouch;
    const canSprint = wantsSprint && p.stamina > 1;
    let base = p.crouch ? CFG.speed.crouch : canSprint ? CFG.speed.sprint : CFG.speed.run;
    let eff = 1;
    if (p.role === 'hider') eff = canSprint ? 1 - (1 - p.pf) * CFG.sprintPenaltyScale : p.pf;
    // movement budget: refills at the allowed speed, with jitter tolerance so minor
    // client/server pf or frame-timing differences don't rubber-band the player
    p.budget = Math.min(CFG.moveSlack + base * CFG.moveTolerance * 1.5, (p.budget ?? CFG.moveSlack) + base * eff * CFG.moveTolerance * dt);
    const maxD = p.budget;
    const dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz);
    let nx = x, nz = z, corrected = false, strike = false;
    if (d > maxD) {
      nx = p.x + dx / d * maxD; nz = p.z + dz / d * maxD;
      if (d - maxD > 0.6) corrected = true;
      if (d - maxD > 1.5) strike = true;
    }
    nx = Math.max(1, Math.min(OVERVIEW.w - 1, nx)); nz = Math.max(1, Math.min(OVERVIEW.h - 1, nz));
    // Only block if destination is inside a wall (and player isn't escaping one), or a large jump (>1.5m) crosses a building
    const py = p.y || 0;
    const wasBlocked = this.#bodyBlocked(mt.world, p.x, p.z, 0.35, py);
    if ((!wasBlocked && this.#bodyBlocked(mt.world, nx, nz, 0.35, py)) || (d > 1.5 && mt.world.segmentBlocked(p.x, p.z, nx, nz, py))) {
      // Allow axis-aligned sliding along walls instead of pinning both axes
      if (!wasBlocked && d <= 1.5 && !this.#bodyBlocked(mt.world, nx, p.z, 0.35, py)) { nz = p.z; }
      else if (!wasBlocked && d <= 1.5 && !this.#bodyBlocked(mt.world, p.x, nz, 0.35, py)) { nx = p.x; }
      else {
        nx = p.x; nz = p.z; corrected = true;
        if (d > 1.5) strike = true;
      }
    }
    const moved = Math.hypot(nx - p.x, nz - p.z);
    p.budget = Math.max(0, p.budget - moved);
    const speed = moved / dt;
    p.sprint = canSprint && speed > CFG.speed.run * 1.02;
    if (p.sprint) { p.stamina = Math.max(0, p.stamina - CFG.stamina.drain * dt); p.staminaAt = t; }
    const floorH = mt.world.floorHeight ? mt.world.floorHeight(nx, nz, py) : 0;
    p.x = nx; p.z = nz; p.y = Math.max(0, Math.min(Math.min(8.0, floorH + 1.6), y));
    if (corrected) {
      this.send(p, { t: 'corr', x: p.x, y: p.y, z: p.z });
      if (strike) this.recordMoveViolation(p, t);
    }
  }

  sendSnapshots(zone) {
    const m = this.match;
    const cur = this.phaseAt(m.elapsed);
    const hiding = cur.ph && cur.ph.key === 'hide';
    const list = [...this.players.values()].filter(p => p.inMatch && p.alive);
    const all = list.map(p => [p.id, +p.x.toFixed(2), +(p.y || 0).toFixed(2), +p.z.toFixed(2), +p.yaw.toFixed(2), p.role === 'hunter' ? 1 : 0, p.crouch ? 1 : 0, p.connected ? 1 : 0]);
    const noHiders = all.filter(r => r[5] === 1);
    const hc = list.filter(p => p.role === 'hunter').length;
    const hd = list.length - hc;
    const nz = this.nextZone();
    const base = {
      t: 's', seq: ++this.snapSeq, st: now(), tm: this.lastTickMs, el: +m.elapsed.toFixed(2), pi: cur.i, pleft: +cur.left.toFixed(2), ml: +(m.def.total - m.elapsed).toFixed(2),
      zone: { x: +zone.x.toFixed(1), z: +zone.z.toFixed(1), r: +zone.r.toFixed(1) },
      next: nz ? { x: +nz.x.toFixed(1), z: +nz.z.toFixed(1), r: nz.r, sh: !!nz.shrinking } : null,
      dps: this.zoneDps(), hc, hd, cap: m.cap,
    };
    for (const p of this.players.values()) {
      if (!p.connected) continue;
      // Fairness: during hiding, hunters never see hider positions; during play,
      // only send same-team positions globally and enemy positions within 110 m (3D render range).
      let pl = all;
      if (p.inMatch && p.alive) {
        if (hiding && p.role === 'hunter') pl = noHiders;
        else {
          const isH = p.role === 'hunter' ? 1 : 0;
          pl = all.filter(r => r[5] === isH || Math.hypot(r[1] - p.x, r[3] - p.z) <= 110);
        }
      }
      const me = p.inMatch ? { role: p.alive ? p.role : 'eliminated', hp: +(p.hp || 0).toFixed(1), st: +(p.stamina || 0).toFixed(1),
        pf: p.role === 'hider' ? +p.pf.toFixed(3) : 1, hb: p.role === 'hider' ? +p.hb.toFixed(3) : 0, x: p.x, z: p.z } : { role: 'spectator' };
      const botsDbg = this.aiDebug ? list.filter(b => b.isBot && b.brain).map(b => b.brain.getDebugState()) : undefined;
      this.send(p, { ...base, pl, me, ...(botsDbg ? { botsDbg } : {}) });
    }
  }
}
