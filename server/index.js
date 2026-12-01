import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import express from 'express';
import compression from 'compression';
import { WebSocketServer } from 'ws';
import { Room } from './room.js';
import { RateLimiter, ANTICHEAT } from './anticheat.js';

const PORT = Number(process.env.PORT || 3000);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIST = path.join(ROOT, 'dist');
const log = (...a) => console.log(new Date().toISOString(), ...a);

const app = express();
// /health: the cheapest possible ping target for uptime pingers (cron-job.org
// etc.) — no room iteration, no I/O, just proof the process is up. /healthz
// below is the fuller status endpoint (room/player counts).
app.get('/health', (_req, res) => res.json({ ok: true, uptime: Math.round(process.uptime()) }));
app.get('/healthz', (_req, res) => res.json({ ok: true, rooms: rooms.size, players: [...rooms.values()].reduce((n, r) => n + r.activeCount(), 0) }));
app.get('/api/rooms', (_req, res) => res.json([...rooms.values()].filter(r => r.isPublic).map(r => ({ code: r.code, players: r.activeCount(), state: r.state, mode: r.mode }))));
app.get('/api/auth/config', (_req, res) => res.json({
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  iceServers: process.env.TURN_URLS ? [{
    urls: process.env.TURN_URLS.split(',').map(s => s.trim()).filter(Boolean),
    username: process.env.TURN_USER || '',
    credential: process.env.TURN_CRED || '',
  }] : [],
}));
app.post('/api/auth/google', express.json({ limit: '16kb' }), async (req, res) => {
  const token = String(req.body?.credential || '').trim();
  if (!token) return res.status(400).json({ ok: false, error: 'Missing credential' });
  try {
    const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token));
    if (!r.ok) return res.status(401).json({ ok: false, error: 'Invalid Google token' });
    const info = await r.json();
    const clientId = process.env.GOOGLE_CLIENT_ID || '';
    if (clientId && info.aud !== clientId) return res.status(401).json({ ok: false, error: 'Audience mismatch' });
    const pid = 'G-' + crypto.createHash('sha256').update(String(info.sub)).digest('hex').slice(0, 6).toUpperCase();
    const name = String(info.name || info.given_name || 'Player').trim().slice(0, 16);
    res.json({ ok: true, pid, name, email: info.email || '', picture: info.picture || '' });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Google auth verification failed' });
  }
});
app.use(compression({ filter: (req, res) => !/\.(glb|vrm|bin)$/i.test(req.path) && compression.filter(req, res) }));
app.get('/favicon.ico', (_req, res) => res.redirect(301, '/icons/icon.svg'));
if (fs.existsSync(DIST)) {
  // map packs and hashed bundles never change under the same URL; index.html must always be revalidated
  app.use('/characters', express.static(path.join(DIST, 'characters'), {
    maxAge: '7d',
    setHeaders: (res, fp) => { if (/\.glb$/i.test(fp)) res.setHeader('Content-Type', 'model/gltf-binary'); },
  }));
  app.use('/places', express.static(path.join(DIST, 'places'), { maxAge: '7d' }));
  app.use('/map', express.static(path.join(DIST, 'map'), { maxAge: '1d' }));
  app.use('/assets', express.static(path.join(DIST, 'assets'), { maxAge: '30d', immutable: true }));
  app.use(express.static(DIST, { maxAge: 0, setHeaders: res => res.setHeader('Cache-Control', 'no-cache') }));
} else {
  log('dist/ not found: run "npm run build" first (or use "npm run dev")');
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });
const rooms = new Map();

const LETTERS = 'ABCDEFGHJKLMNPQRSTWXYZ';
function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += LETTERS[Math.floor(Math.random() * LETTERS.length)];
    if (!rooms.has(c)) return c;
  }
}
function createRoom(isPublic) {
  const code = newCode();
  const room = new Room(code, isPublic, r => { rooms.delete(r.code); log(`room ${r.code} closed`); }, log);
  rooms.set(code, room);
  log(`room ${code} created (${isPublic ? 'public' : 'private'})`);
  return room;
}

const onlineByPid = new Map(); // pid -> { ws, name, getCode }

wss.on('connection', ws => {
  let room = null, player = null, myPid = null, myName = 'Player';
  // anti-cheat: one limiter per socket. '*' counts every message, even
  // garbage that never parses; 'join' caps room-join attempts.
  const limiter = new RateLimiter();
  ws.missedPongs = 0;
  ws.on('pong', () => { ws.missedPongs = 0; });
  ws.on('message', raw => {
    const t = Date.now();
    if (!limiter.allow('*', t)) { try { ws.terminate(); } catch {} return; }
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'ident') {
      const pid = String(m.pid || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12);
      const nm = String(m.name || '').trim().slice(0, 16) || 'Player';
      if (pid) { myPid = pid; myName = nm; onlineByPid.set(pid, { ws, name: nm, getCode: () => room?.code || null }); }
      return;
    }
    if (m.t === 'friend-req' || m.t === 'friend-acc' || m.t === 'friend-inv') {
      const toPid = String(m.toPid || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12);
      if (!myPid || !toPid || toPid === myPid) return;
      const target = onlineByPid.get(toPid);
      if (target && target.ws.readyState === 1) {
        const fromName = player?.name || myName;
        const payload = { t: m.t, fromPid: myPid, fromName, code: m.t === 'friend-inv' ? (room?.code || String(m.code || '').slice(0, 4)) : undefined };
        try { target.ws.send(JSON.stringify(payload)); } catch {}
        try { ws.send(JSON.stringify({ t: 'friend-ack', kind: m.t, toPid, toName: target.name, online: true })); } catch {}
      } else {
        try { ws.send(JSON.stringify({ t: 'friend-ack', kind: m.t, toPid, online: false })); } catch {}
      }
      return;
    }
    if (m.t === 'join') {
      if (player) return;
      if (!limiter.allow('join', t)) {
        try { ws.send(JSON.stringify({ t: 'error', msg: ANTICHEAT.joinFloodMsg })); } catch {}
        try { ws.close(); } catch {}
        return;
      }
      const name = String(m.name || '').trim().slice(0, 16) || 'Player';
      const pid = String(m.pid || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12) || null;
      if (pid) { myPid = pid; myName = name; onlineByPid.set(pid, { ws, name, getCode: () => room?.code || null }); }
      const code = String(m.code || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
      if (m.token && code && rooms.has(code)) {
        const r = rooms.get(code), p = r.reconnect(ws, String(m.token));
        if (p) { room = r; player = p; return; }
      }
      if (m.create) room = createRoom(false);
      else if (m.quick) room = [...rooms.values()].find(r => r.isPublic && r.canJoin()) || createRoom(true);
      else if (code) {
        room = rooms.get(code);
        if (!room) { ws.send(JSON.stringify({ t: 'error', msg: `Room ${code} was not found.` })); room = null; return; }
        if (!room.canJoin()) {
          if (room.state === 'playing' && room.activeCount() < 24) { player = room.addPlayer(ws, name, m.char, m.look, pid); return; }
          ws.send(JSON.stringify({ t: 'error', msg: 'That room is full.' })); room = null; return;
        }
      } else return;
      player = room.addPlayer(ws, name, m.char, m.look, pid);
      log(`room ${room.code}: ${player.name} joined`);
      return;
    }
    if (room && player) room.onMessage(player, m);
  });
  ws.on('close', () => {
    if (myPid && onlineByPid.get(myPid)?.ws === ws) onlineByPid.delete(myPid);
    if (room && player && player.ws === ws) room.disconnect(player);
  });
  ws.on('error', () => {});
});

// drop dead sockets (2 missed pongs = 40 s)
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.missedPongs >= 2) { ws.terminate(); continue; }
    ws.missedPongs = (ws.missedPongs || 0) + 1;
    try { ws.ping(); } catch {}
  }
}, 20000);

server.listen(PORT, () => log(`Dhaoa server on :${PORT}`));
