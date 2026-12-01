import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import express from 'express';
import compression from 'compression';
import { WebSocketServer } from 'ws';
import { Room } from './room.js';
import { RateLimiter, ANTICHEAT } from './anticheat.js';
import { FriendStore } from './friends.js';
import { ChatStore } from './chat.js';
import { createDb } from './db.js';
import { getOnlineCount, broadcastOnlineCount } from './online.js';

const friendStore = new FriendStore();
const chatStore = new ChatStore(friendStore);
setInterval(() => friendStore.sweepStalePresence(), 15000);

const PORT = Number(process.env.PORT || 3000);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const log = (...a) => console.log(new Date().toISOString(), ...a);
let storageMode = 'json';
let dbReady = false;

const app = express();
// /health: the cheapest possible ping target for uptime pingers (cron-job.org
// etc.) — no room iteration, no I/O, just proof the process is up. /healthz
// below is the fuller status endpoint (room/player counts).
app.get('/health', (_req, res) => res.json({ ok: true, storage: storageMode, db: dbReady, region: process.env.REGION || 'singapore', uptime: Math.round(process.uptime()) }));
app.get('/healthz', (_req, res) => res.json({
  ok: true,
  rooms: rooms.size,
  players: [...rooms.values()].reduce((n, r) => n + r.activeCount(), 0),
  online: getOnlineCount(wss),
}));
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
    const hex = crypto.createHash('sha256').update(String(info.sub)).digest('hex').slice(0, 6).toUpperCase();
    const pid = 'DH-' + hex;
    const oldAlias = 'G-' + hex;
    const name = String(info.name || info.given_name || 'Player').trim().slice(0, 16);
    const user = friendStore.findOrCreateGoogleUser(String(info.sub), name, pid, oldAlias);
    res.json({ ok: true, pid: user.id, name: user.displayName, picture: info.picture || '' });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Google auth verification failed' });
  }
});
app.delete('/api/me', express.json({ limit: '4kb' }), (req, res) => {
  const pid = String(req.body?.pid || req.query?.pid || '').trim();
  if (!pid) return res.status(400).json({ ok: false, error: 'Missing pid' });
  const ok = friendStore.deleteUser(pid);
  res.json({ ok });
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
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024, perMessageDeflate: false });
const elMonitor = monitorEventLoopDelay({ resolution: 20 });
elMonitor.enable();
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
  const room = new Room(code, isPublic, r => {
    rooms.delete(r.code);
    friendStore.cancelRoomInvites(r.code);
    log(`room ${r.code} closed`);
  }, log);
  room.onMatchStart = rc => friendStore.cancelRoomInvites(rc);
  room.onPresence = p => {
    if (!p?.pid) return;
    if (p.removed || !p.connected) {
      friendStore.setPresence(p.pid, { state: 'online', roomCode: null, joinable: false });
    } else {
      friendStore.setPresence(p.pid, {
        state: room.state === 'playing' ? 'playing' : 'lobby',
        roomCode: room.code,
        joinable: room.canJoin(),
      });
    }
  };
  rooms.set(code, room);
  log(`room ${code} created (${isPublic ? 'public' : 'private'})`);
  return room;
}

const sendJson = (ws, obj) => { if (ws.readyState === 1) try { ws.send(JSON.stringify(obj)); } catch {} };

wss.on('connection', ws => {
  try { ws._socket?.setNoDelay?.(true); } catch {}
  let room = null, player = null, myPid = null, myName = 'Player';
  const limiter = new RateLimiter();
  ws.missedPongs = 0;
  broadcastOnlineCount(wss);
  ws.on('pong', () => { ws.missedPongs = 0; if (myPid) friendStore.heartbeat(myPid); });
  ws.on('message', raw => {
    ws.missedPongs = 0;
    const t = Date.now();
    if (!limiter.allow('*', t)) { try { ws.terminate(); } catch {} return; }
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;

    if (m.t === 'ping') {
      sendJson(ws, { t: 'pong', ts: m.ts, el: +(elMonitor.percentile(99) / 1e6).toFixed(1) });
      return;
    }
    if (m.t === 'ident') {
      const pid = friendStore.attachSocket(m.pid, ws, m.name);
      if (pid) {
        myPid = pid;
        ws._pid = pid;
        myName = String(m.name || '').trim().slice(0, 16) || 'Player';
        if (Array.isArray(m.legacy)) friendStore.migrateLegacy(pid, m.legacy);
        chatStore.markDeliveredOnConnect(pid);
        sendJson(ws, { t: 'friend:list', myId: pid, ...friendStore.getList(pid) });
        sendJson(ws, { t: 'dm:unreads', ...chatStore.getUnreads(pid) });
        broadcastOnlineCount(wss);
      }
      return;
    }
    if (m.t.startsWith('dm:')) {
      if (!myPid) return;
      if (m.t === 'dm:send') {
        const res = chatStore.sendDm(myPid, m.toId, m.body, {
          kind: m.kind, roomCode: m.roomCode || room?.code, profanityFilter: m.filter !== false,
        });
        sendJson(ws, { t: 'dm:ack', clientTmpId: m.tmpId, ...res });
      } else if (m.t === 'dm:history') {
        const h = chatStore.getHistory(myPid, m.friendId, m.beforeId, m.limit);
        sendJson(ws, { t: 'dm:history', friendId: friendStore.resolveId(m.friendId), ...h });
      } else if (m.t === 'dm:read') {
        chatStore.markRead(myPid, m.friendId);
        sendJson(ws, { t: 'dm:unreads', ...chatStore.getUnreads(myPid) });
      } else if (m.t === 'dm:unreads') {
        sendJson(ws, { t: 'dm:unreads', ...chatStore.getUnreads(myPid) });
      } else if (m.t === 'dm:typing') {
        const toId = friendStore.resolveId(m.toId);
        if (toId && chatStore._canDm(myPid, toId)) {
          friendStore.sendTo(toId, { t: 'dm:typing', fromId: myPid, typing: !!m.typing });
        }
      } else if (m.t === 'dm:delete') {
        const res = chatStore.deleteOwn(myPid, m.id);
        sendJson(ws, { t: 'dm:ack', action: 'delete', ...res });
      } else if (m.t === 'dm:report') {
        const res = chatStore.reportMessage(myPid, m.id, m.reason);
        sendJson(ws, { t: 'dm:ack', action: 'report', ...res });
      }
      return;
    }
    if (m.t === 'friend:ping') {
      if (myPid) friendStore.heartbeat(myPid);
      return;
    }
    if (m.t.startsWith('friend:') || m.t.startsWith('invite:')) {
      if (!myPid) return;
      if (m.t === 'friend:list') {
        sendJson(ws, { t: 'friend:list', myId: myPid, ...friendStore.getList(myPid) });
      } else if (m.t === 'friend:request') {
        const res = friendStore.request(myPid, m.code);
        sendJson(ws, { t: 'friend:res', action: 'request', ...res });
        sendJson(ws, { t: 'friend:list', myId: myPid, ...friendStore.getList(myPid) });
      } else if (m.t === 'friend:accept') {
        const res = friendStore.accept(myPid, m.id);
        sendJson(ws, { t: 'friend:res', action: 'accept', ...res });
        sendJson(ws, { t: 'friend:list', myId: myPid, ...friendStore.getList(myPid) });
      } else if (m.t === 'friend:decline') {
        friendStore.decline(myPid, m.id);
        sendJson(ws, { t: 'friend:list', myId: myPid, ...friendStore.getList(myPid) });
      } else if (m.t === 'friend:cancel') {
        friendStore.cancel(myPid, m.id);
        sendJson(ws, { t: 'friend:list', myId: myPid, ...friendStore.getList(myPid) });
      } else if (m.t === 'friend:remove') {
        friendStore.remove(myPid, m.id);
        sendJson(ws, { t: 'friend:list', myId: myPid, ...friendStore.getList(myPid) });
      } else if (m.t === 'friend:block') {
        friendStore.block(myPid, m.id);
        sendJson(ws, { t: 'friend:list', myId: myPid, ...friendStore.getList(myPid) });
      } else if (m.t === 'friend:unblock') {
        friendStore.unblock(myPid, m.id);
        sendJson(ws, { t: 'friend:list', myId: myPid, ...friendStore.getList(myPid) });
      } else if (m.t === 'friend:report') {
        friendStore.report(myPid, m.id, m.reason);
        sendJson(ws, { t: 'friend:res', action: 'report', ok: true });
      } else if (m.t === 'friend:invisible') {
        const res = friendStore.setInvisible(myPid, m.v);
        sendJson(ws, { t: 'friend:list', myId: myPid, ...friendStore.getList(myPid), ...res });
      } else if (m.t === 'invite:send' || m.t === 'friend:invite') {
        const targetId = m.friendId || m.id;
        const res = friendStore.invite(myPid, targetId, m.roomCode || room?.code, room);
        sendJson(ws, { t: 'invite:ack', friendId: targetId, ...res });
      } else if (m.t === 'invite:respond') {
        const res = friendStore.respondInvite(myPid, m.inviteId || m.from, !!m.accept, rooms);
        log(`[invite] respond pid=${myPid} accept=${!!m.accept} ok=${res.ok} code=${res.code || res.roomCode || ''}`);
        if (res.ok && res.accept && room && player && room.code !== res.roomCode) {
          room.removePlayer(player, 'leave');
          room = null; player = null;
        }
        sendJson(ws, { t: 'invite:ack', action: 'respond', ...res });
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
      const pid = friendStore.attachSocket(m.pid, ws, name);
      if (pid) {
        myPid = pid; myName = name; ws._pid = pid;
        if (Array.isArray(m.legacy)) friendStore.migrateLegacy(pid, m.legacy);
        broadcastOnlineCount(wss);
      }
      const code = String(m.code || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
      if (m.token && code && rooms.has(code)) {
        const r = rooms.get(code), p = r.reconnect(ws, String(m.token));
        if (p) { room = r; player = p; room.onPresence?.(p); sendJson(ws, { t: 'friend:list', myId: myPid, ...friendStore.getList(myPid) }); return; }
      }
      if (m.create) room = createRoom(false);
      else if (m.quick) room = [...rooms.values()].find(r => r.isPublic && r.canJoin()) || createRoom(true);
      else if (code) {
        room = rooms.get(code);
        if (!room) { ws.send(JSON.stringify({ t: 'error', msg: `Room ${code} was not found.` })); room = null; return; }
        if (!room.canJoin()) {
          if (room.state === 'playing' && room.activeCount() < 24) {
            player = room.addPlayer(ws, name, m.char, m.look, pid);
            room.onPresence?.(player);
            if (myPid) sendJson(ws, { t: 'friend:list', myId: myPid, ...friendStore.getList(myPid) });
            return;
          }
          ws.send(JSON.stringify({ t: 'error', msg: 'That room is full.' })); room = null; return;
        }
      } else return;
      player = room.addPlayer(ws, name, m.char, m.look, pid);
      room.onPresence?.(player);
      if (myPid) sendJson(ws, { t: 'friend:list', myId: myPid, ...friendStore.getList(myPid) });
      log(`room ${room.code}: ${player.name} joined`);
      return;
    }
    if (room && player) room.onMessage(player, m);
  });
  ws.on('close', () => {
    if (myPid) friendStore.detachSocket(myPid, ws);
    if (room && player && player.ws === ws) room.disconnect(player);
    broadcastOnlineCount(wss);
  });
  ws.on('error', () => {});
});

setInterval(() => broadcastOnlineCount(wss), 10000);

// drop dead sockets (4 missed pongs = 60 s, 15s heartbeat keeps Render WS alive)
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.missedPongs >= 4) { ws.terminate(); continue; }
    ws.missedPongs = (ws.missedPongs || 0) + 1;
    try { ws.ping(); } catch {}
  }
}, 15000);

async function start() {
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER);
  try {
    const pool = await createDb(log);
    if (pool) {
      await friendStore.attachDb(pool);
      await chatStore.attachDb(pool);
      storageMode = 'postgres';
      dbReady = true;
    } else if (isProd) {
      throw new Error('Database pool unavailable in production.');
    }
  } catch (e) {
    console.error('FATAL:', e.message || e);
    if (isProd) process.exit(1);
  }
  log(`storage: ${storageMode} | users=${friendStore.users.size} friendships=${friendStore.friendships.size} messages=${chatStore.messages.length}`);
  server.listen(PORT, () => log(`Dhaoa server on :${PORT}`));
}

start();
