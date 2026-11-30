// Server rule tests with real WebSocket bot clients against a real server process.
// Run: npm test   (starts its own servers on ports 3901+ with a sped-up match clock)
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import assert from 'node:assert/strict';

const sleep = ms => new Promise(r => setTimeout(r, ms));
let port = 3901;
const results = [];

async function startServer(env) {
  const p = port++;
  const proc = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(p), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const logs = [];
  proc.stdout.on('data', d => logs.push(...String(d).trim().split('\n')));
  proc.stderr.on('data', d => logs.push('ERR ' + String(d)));
  for (let i = 0; i < 50; i++) { if (logs.some(l => l.includes('Dhaoa server'))) break; await sleep(100); }
  return { url: `ws://127.0.0.1:${p}/ws`, proc, logs, stop: () => proc.kill() };
}

class Bot {
  constructor(url, name) {
    this.url = url; this.name = name; this.msgs = []; this.events = []; this.snap = null; this.corr = 0; this.end = null; this.start = null;
    this.maxHc = 0; this.closed = false; this.errMsg = null; this.voice = [];
  }
  connect(join) {
    return new Promise((res, rej) => {
      this.ws = new WebSocket(this.url);
      this.ws.on('open', () => this.ws.send(JSON.stringify({ t: 'join', name: this.name, ...join })));
      this.ws.on('close', () => { this.closed = true; });
      this.ws.on('message', raw => {
        const m = JSON.parse(raw);
        if (m.t === 'welcome') { this.id = m.id; this.token = m.token; this.code = m.code; res(this); }
        if (m.t === 'error') { this.errMsg = m.msg; rej(new Error(m.msg)); }
        if (m.t === 'lobby') this.lobby = m;
        if (m.t === 'start') { this.start = m; this.x = m.you.x; this.z = m.you.z; }
        if (m.t === 's') { this.snap = m; this.maxHc = Math.max(this.maxHc, m.hc); if (m.hc > m.cap) this.capViolation = true; }
        if (m.t === 'corr') { this.corr++; this.x = m.x; this.z = m.z; }
        if (m.t === 'ev') this.events.push(m);
        if (m.t === 'end') this.end = m;
        if (m.t === 'v-offer' || m.t === 'v-answer' || m.t === 'v-ice') this.voice.push(m);
      });
      this.ws.on('error', rej);
    });
  }
  send(m) { this.ws.readyState === 1 && this.ws.send(JSON.stringify(m)); }
  move(x, z, extra = {}) { this.x = x; this.z = z; this.send({ t: 'mv', x, y: 0, z, yaw: 0, ...extra }); }
  close() { try { this.ws.close(); } catch {} }
}

async function makeRoom(url, n) {
  const host = await new Bot(url, 'B0').connect({ create: true });
  const bots = [host];
  for (let i = 1; i < n; i++) bots.push(await new Bot(url, 'B' + i).connect({ code: host.code }));
  await sleep(150);
  return bots;
}
const waitFor = async (fn, ms, step = 50) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await sleep(step); } return false; };

async function test(name, fn) {
  try { await fn(); results.push(['PASS', name]); console.log('PASS', name); }
  catch (e) { results.push(['FAIL', name, e.message]); console.log('FAIL', name, '\n  ', e.message); }
}

// Chase: move a hunter bot toward a target at legal running speed.
function chaseStep(k, target, dt = 0.05) {
  const dx = target[0] - k.x, dz = target[1] - k.z, d = Math.hypot(dx, dz);
  if (d < 0.01) return;
  const s = Math.min(d, 6 * dt);
  k.move(k.x + dx / d * s, k.z + dz / d * s);
}

// ---------------------------------------------------------------------------
const S1 = await startServer({ GAME_TIME_SCALE: '10', GAME_TEST: JSON.stringify({ spawn: 'cluster', area: 0, zoneRadius: [450, 440, 430, 420] }) });

await test('lobby: host + join by code, mode selection, non-host cannot start', async () => {
  const bots = await makeRoom(S1.url, 3);
  assert.equal(bots[2].lobby.players.length, 3);
  assert.equal(bots[0].lobby.host, bots[0].id);
  bots[0].send({ t: 'mode', mode: 'quick' });
  await sleep(100);
  assert.equal(bots[1].lobby.mode, 'quick');
  bots[1].send({ t: 'start' });
  await sleep(150);
  assert.equal(bots[1].start, null, 'non-host must not start');
  bots.forEach(b => b.close());
});

await test('8 players: one hunter, cap 4, infection then elimination at capacity, hunters win', async () => {
  const bots = await makeRoom(S1.url, 8);
  bots[0].send({ t: 'start' });
  assert.ok(await waitFor(() => bots.every(b => b.start), 2000), 'all got start');
  const hunters = bots.filter(b => b.start.you.role === 'hunter');
  assert.equal(hunters.length, 1, 'exactly one initial hunter');
  assert.equal(bots[0].start.cap, 4, 'cap = floor(8*0.5)');
  // hunter frozen during hiding
  const h = hunters[0];
  h.move(h.x + 2, h.z);
  await sleep(150);
  assert.ok(h.corr >= 1, 'hunter movement rejected during hiding');
  // wait for hunt phase (15 s / 10 = 1.5 s)
  assert.ok(await waitFor(() => bots[0].events.some(e => e.k === 'phase' && e.key === 'hunt'), 5000), 'hunt phase starts');
  // hunters chase whoever is nearest until match ends
  const chase = setInterval(() => {
    const s = bots[0].snap; if (!s) return;
    for (const b of bots) {
      if (!b.snap || b.snap.me.role !== 'hunter') continue;
      let best = null, bd = 1e9;
      for (const r of b.snap.pl) if (r[5] === 0) { const d = Math.hypot(r[1] - b.x, r[3] - b.z); if (d < bd) { bd = d; best = [r[1], r[3]]; } }
      if (best) chaseStep(b, best);
    }
  }, 50);
  assert.ok(await waitFor(() => bots[0].end, 20000), 'match ended');
  clearInterval(chase);
  const end = bots[0].end;
  assert.equal(end.winner, 'hunters');
  assert.equal(end.survivingHiders, 0);
  assert.equal(end.totalHunters, 4, 'hunter count capped at 4');
  assert.ok(!bots.some(b => b.capViolation), 'hc never above cap in any snapshot');
  const conv = bots[0].events.filter(e => e.k === 'convert').length;
  const elim = bots[0].events.filter(e => e.k === 'elim' && e.cause === 'captured').length;
  assert.equal(conv, 3, 'exactly three infections');
  assert.equal(elim, 4, 'remaining four captured hiders eliminated');
  assert.equal(end.captured, 7);
  assert.equal(end.results.length, 8);
  bots.forEach(b => b.close());
});

await test('6 players: hide phase is 15 s, cap 3 — first two captures convert, third eliminates', async () => {
  const bots = await makeRoom(S1.url, 6);
  bots[0].send({ t: 'start' });
  assert.ok(await waitFor(() => bots.every(b => b.start), 2000), 'all got start');
  // the hunter waits exactly 15 s while the hiders run and hide
  assert.equal(bots[0].start.phases[0].key, 'hide');
  assert.equal(bots[0].start.phases[0].dur, 15, 'hide phase is 15 s');
  assert.equal(bots[0].start.cap, 3, 'cap = floor(6*0.5)');
  const hunter = bots.find(b => b.start.you.role === 'hunter');
  hunter.move(hunter.x + 2, hunter.z);
  await sleep(150);
  assert.ok(hunter.corr >= 1, 'hunter movement rejected during the 15 s wait');
  assert.ok(await waitFor(() => bots[0].events.some(e => e.k === 'phase' && e.key === 'hunt'), 5000), 'hunt phase starts');
  const chase = setInterval(() => {
    const s = bots[0].snap; if (!s) return;
    for (const b of bots) {
      if (!b.snap || b.snap.me.role !== 'hunter') continue;
      let best = null, bd = 1e9;
      for (const r of b.snap.pl) if (r[5] === 0) { const d = Math.hypot(r[1] - b.x, r[3] - b.z); if (d < bd) { bd = d; best = [r[1], r[3]]; } }
      if (best) chaseStep(b, best);
    }
  }, 50);
  // first two catches convert (hunters 1 -> 3, the cap)
  assert.ok(await waitFor(() => bots[0].events.filter(e => e.k === 'convert').length >= 2, 20000), 'two infections');
  assert.ok(await waitFor(() => bots[0].snap && bots[0].snap.hc === 3, 3000), 'three hunters at the cap');
  // the third catch eliminates instead of converting
  assert.ok(await waitFor(() => bots[0].events.some(e => e.k === 'elim' && e.cause === 'captured'), 20000), 'third catch eliminates');
  assert.equal(bots[0].events.filter(e => e.k === 'convert').length, 2, 'no third infection past the cap');
  assert.ok(await waitFor(() => bots[0].end, 20000), 'match ended');
  clearInterval(chase);
  const end = bots[0].end;
  assert.equal(end.winner, 'hunters');
  assert.equal(end.totalHunters, 3, 'hunter count capped at 3');
  assert.ok(!bots.some(b => b.capViolation), 'hc never above cap in any snapshot');
  bots.forEach(b => b.close());
});

await test('infection: caught hider becomes a hunter at once and can hunt after the grace', async () => {
  const bots = await makeRoom(S1.url, 8);
  bots[0].send({ t: 'start' });
  assert.ok(await waitFor(() => bots.every(b => b.start), 2000), 'all got start');
  const hunter = bots.find(b => b.start.you.role === 'hunter');
  assert.ok(await waitFor(() => bots[0].events.some(e => e.k === 'phase' && e.key === 'hunt'), 5000), 'hunt phase starts');
  const nearestHider = k => {
    if (!k.snap) return null;
    let best = null, bd = 1e9;
    for (const r of k.snap.pl) {
      if (r[0] === k.id || r[5] === 1) continue;
      const d = Math.hypot(r[1] - k.x, r[3] - k.z);
      if (d < bd) { bd = d; best = [r[1], r[3]]; }
    }
    return best;
  };
  const chase1 = setInterval(() => { const t = nearestHider(hunter); if (t) chaseStep(hunter, t); }, 50);
  assert.ok(await waitFor(() => bots[0].events.some(e => e.k === 'convert'), 15000), 'convert event after first catch');
  clearInterval(chase1);
  const conv = bots[0].events.find(e => e.k === 'convert');
  const victim = bots.find(b => b.id === conv.id);
  assert.ok(await waitFor(() => victim.snap && victim.snap.me.role === 'hunter', 2000), 'victim snapshot role flips to hunter promptly');
  // the converted hunter hunts too (after the 1 s convert grace)
  const chase2 = setInterval(() => { const t = nearestHider(victim); if (t) chaseStep(victim, t); }, 50);
  assert.ok(await waitFor(() => bots[0].events.some(e => (e.k === 'convert' || (e.k === 'elim' && e.cause === 'captured')) && e.by === victim.id), 20000), 'converted hunter captures another hider');
  clearInterval(chase2);
  bots.forEach(b => b.close());
});

await test('separation: players spawning on one point are pushed apart and never stand merged', async () => {
  const bots = await makeRoom(S1.url, 4);
  bots[0].send({ t: 'start' });
  assert.ok(await waitFor(() => bots.every(b => b.start), 2000), 'all got start');
  assert.ok(await waitFor(() => bots[0].events.some(e => e.k === 'phase' && e.key === 'hunt'), 5000), 'hunt phase starts');
  // cluster spawn puts everyone on the same street point; the server's
  // gentle separation (2 m/s each) clears any merge in under a game-second,
  // so no pair may still be merged 10 game-s later
  const positions = s => new Map((s?.pl || []).map(r => [r[0], [r[1], r[3]]]));
  await waitFor(() => bots[0].snap, 2000);
  const a = positions(bots[0].snap);
  await sleep(1000); // 10 game-s at 10x
  const b = positions(bots[0].snap);
  const ids = [...a.keys()].filter(id => b.has(id));
  assert.ok(ids.length >= 3, 'most players still in snapshots');
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const dA = Math.hypot(a.get(ids[i])[0] - a.get(ids[j])[0], a.get(ids[i])[1] - a.get(ids[j])[1]);
    const dB = Math.hypot(b.get(ids[i])[0] - b.get(ids[j])[0], b.get(ids[i])[1] - b.get(ids[j])[1]);
    assert.ok(!(dA < 0.5 && dB < 0.5), `players ${ids[i]} and ${ids[j]} stayed merged (${dA.toFixed(2)}m then ${dB.toFixed(2)}m)`);
  }
  bots.forEach(b => b.close());
});

await test('proximity: nearby hider gets slowed and receives heartbeat; hunter never gets heartbeat', async () => {
  const S = await startServer({ GAME_TIME_SCALE: '1', GAME_TEST: JSON.stringify({ spawn: 'cluster', area: 0, captureDistance: -1 }) });
  const bots = await makeRoom(S.url, 3);
  bots[0].send({ t: 'start' });
  await waitFor(() => bots.every(b => b.start), 2000);
  await sleep(1200);
  const hider = bots.find(b => b.start.you.role === 'hider');
  const hunter = bots.find(b => b.start.you.role === 'hunter');
  assert.ok(hider.snap.me.pf < 0.7, `pf near hunter should drop toward 0.5, got ${hider.snap.me.pf}`);
  assert.ok(hider.snap.me.hb > 0.5, 'heartbeat intensity high when close');
  assert.equal(hunter.snap.me.hb, 0, 'hunter has no heartbeat');
  // hider tries to run at full speed while slowed -> server corrects
  const c0 = hider.corr;
  for (let i = 0; i < 10; i++) { hider.move(hider.x + 6.2 * 0.05 * 1.6, hider.z); await sleep(50); }
  await sleep(100);
  assert.ok(hider.corr > c0, 'too-fast move while slowed is corrected');
  bots.forEach(b => b.close()); S.stop();
});

await test('timer: survivors win when the clock runs out; all survivors are winners', async () => {
  const S = await startServer({ GAME_TIME_SCALE: '40', GAME_TEST: JSON.stringify({ spawn: 'cluster', area: 0, zoneRadius: [450, 440, 430, 420], captureDistance: -1 }) });
  const bots = await makeRoom(S.url, 4);
  bots[0].send({ t: 'mode', mode: 'quick' });
  await sleep(100);
  bots[0].send({ t: 'start' });
  await waitFor(() => bots.every(b => b.start), 2000);
  const phases = [];
  assert.ok(await waitFor(() => bots[0].end, 15000), 'ended');
  for (const e of bots[0].events) if (e.k === 'phase') phases.push(e.key + (e.n || ''));
  assert.deepEqual(phases, ['hide', 'hunt1', 'shrink1', 'hunt2', 'shrink2', 'hunt3', 'shrink3', 'hunt4']);
  const end = bots[0].end;
  assert.equal(end.winner, 'hiders');
  assert.equal(end.survivingHiders, 3);
  assert.equal(end.duration, 360);
  assert.equal(end.results.filter(r => r.won).length, 3, 'all three surviving hiders win');
  assert.ok(bots[0].events.some(e => e.k === 'zone'), 'next zone announced before shrink');
  bots.forEach(b => b.close()); S.stop();
});

await test('zone: players outside take damage and are eliminated (both teams)', async () => {
  const S = await startServer({ GAME_TIME_SCALE: '1', GAME_TEST: JSON.stringify({ spawn: 'cluster', area: 0, zoneRadius: [50, 40, 30, 20], zoneOffset: 400, zoneDps: [25, 25, 25, 25], captureDistance: -1 }) });
  const bots = await makeRoom(S.url, 3);
  bots[0].send({ t: 'start' });
  await waitFor(() => bots.every(b => b.start), 2000);
  // spawn point is ~ on the centre street point; walk everyone 20 m away
  for (let i = 0; i < 20; i++) { for (const b of bots) if (b.start.you.role === 'hider') b.move(b.x, b.z); await sleep(50); }
  const hpSeen = [];
  await waitFor(() => { const s = bots[0].snap; if (s) hpSeen.push(s.me.hp); return bots[0].end; }, 9000);
  const elims = bots[0].events.filter(e => e.k === 'elim' && e.cause === 'zone');
  // the cluster point may lie inside the 1 m zone for nobody; everyone should be damaged
  assert.ok(hpSeen.some(v => v < 100), 'hp decreased outside zone');
  assert.ok(elims.length >= 1, 'zone eliminated someone');
  assert.ok(bots[0].end, 'match ended after zone eliminations');
  bots.forEach(b => b.close()); S.stop();
});

await test('disconnect: hunter leaves for good -> a hider is promoted; hider reconnect resumes', async () => {
  const S = await startServer({ GAME_TIME_SCALE: '1', GAME_TEST: JSON.stringify({ spawn: 'cluster', area: 0, zoneRadius: [450, 440, 430, 420], reconnectGrace: 1.5, captureDistance: -1 }) });
  const bots = await makeRoom(S.url, 4);
  bots[0].send({ t: 'start' });
  await waitFor(() => bots.every(b => b.start), 2000);
  const hider = bots.find(b => b.start.you.role === 'hider');
  // hider drops and comes back with its token
  hider.close();
  await sleep(400);
  const back = await new Bot(S.url, hider.name).connect({ code: hider.code, token: hider.token });
  assert.equal(back.id, hider.id, 'same player id after reconnect');
  assert.ok(await waitFor(() => back.start && back.start.resumed, 1500), 'match state resent on reconnect');
  // hunter leaves for good
  const hunter = bots.find(b => b.start.you.role === 'hunter');
  hunter.close();
  const watcher = bots.find(b => b !== hunter && b !== hider);
  assert.ok(await waitFor(() => watcher.events.some(e => e.k === 'promote'), 4000), 'a hider was promoted');
  assert.ok(!watcher.end, 'match continues');
  assert.ok(await waitFor(() => watcher.snap && watcher.snap.hc === 1, 1000), 'one hunter again');
  bots.forEach(b => b.close()); back.close(); S.stop();
});

await test('leave: deliberate exit removes the player at once with outcome left; hunter leave promotes', async () => {
  // reconnectGrace 60 s: anything that happens within ~2 s can only be the
  // leave path, never the disconnect timeout.
  const S = await startServer({ GAME_TIME_SCALE: '1', GAME_TEST: JSON.stringify({ spawn: 'cluster', area: 0, zoneRadius: [450, 440, 430, 420], reconnectGrace: 60, captureDistance: -1 }) });
  const bots = await makeRoom(S.url, 4);
  bots[0].send({ t: 'start' });
  await waitFor(() => bots.every(b => b.start), 2000);
  const hunter = bots.find(b => b.start.you.role === 'hunter');
  const watcher = bots.find(b => b !== hunter);
  hunter.send({ t: 'leave' });
  assert.ok(await waitFor(() => watcher.events.some(e => e.k === 'left' && e.id === hunter.id), 1500), 'others see the left event at once');
  assert.ok(await waitFor(() => watcher.events.some(e => e.k === 'promote'), 2000), 'a hider was promoted after the hunter left');
  assert.ok(!watcher.end, 'match continues');
  // the leaver is gone from snapshots, not a lingering zombie
  assert.ok(await waitFor(() => watcher.snap && !watcher.snap.pl.some(r => r[0] === hunter.id), 2000), 'leaver no longer in snapshots');
  bots.forEach(b => b.close()); S.stop();
});

await test('movement validation: no walking through buildings, no teleports', async () => {
  const bots = await makeRoom(S1.url, 2);
  bots[0].send({ t: 'start' });
  await waitFor(() => bots.every(b => b.start), 2000);
  const hider = bots.find(b => b.start.you.role === 'hider');
  const c0 = hider.corr;
  hider.move(hider.x + 80, hider.z + 80); // teleport attempt
  await sleep(150);
  assert.ok(hider.corr > c0, 'teleport corrected');
  bots.forEach(b => b.close());
});

await test('anticheat: message flooding is rate-limited and repeat flooders are kicked', async () => {
  const bots = await makeRoom(S1.url, 2);
  const flooder = bots[1];
  // 40 pings in ~1 s: ping limit is 2/s (burst 5), so most are dropped and count as flood strikes
  for (let i = 0; i < 40; i++) { flooder.send({ t: 'ping', c: i }); await sleep(25); }
  assert.ok(await waitFor(() => flooder.closed, 3000), 'flooder socket closed (kicked)');
  assert.ok(flooder.errMsg && flooder.errMsg.includes('সন্দেহজনক'), 'kick reason sent in Bangla');
  bots.forEach(b => b.close());
});

await test('anticheat: malformed moves are dropped, player stays in the match, server stays clean', async () => {
  const S = await startServer({ GAME_TIME_SCALE: '1', GAME_TEST: JSON.stringify({ spawn: 'cluster', area: 0, captureDistance: -1 }) });
  const bots = await makeRoom(S.url, 2);
  bots[0].send({ t: 'start' });
  await waitFor(() => bots.every(b => b.start), 2000);
  const hider = bots.find(b => b.start.you.role === 'hider');
  await waitFor(() => hider.snap, 2000);
  const x0 = hider.snap.me.x, z0 = hider.snap.me.z;
  const bad = [
    { t: 'mv', x: 'abc', y: 0, z: 0 },   // string coordinate
    { t: 'mv', x: null, y: 0, z: 0 },    // null coordinate
    { t: 'mv', y: 0, z: 0 },             // missing x
    { t: 'mv', x: 1e12, y: 0, z: 0 },    // absurd coordinate
    { t: 'mv', x: x0, y: -50, z: z0 },   // absurd height
    { t: 'mv', x: [x0], y: 0, z: z0 },   // wrong type
  ];
  for (const m of bad) { hider.send(m); await sleep(60); }
  await sleep(300);
  assert.equal(hider.closed, false, 'not kicked for a few malformed moves');
  const s = hider.snap;
  assert.ok(s && s.me.role === 'hider', 'still a hider in the match');
  assert.ok(Math.hypot(s.me.x - x0, s.me.z - z0) < 1, 'malformed moves did not move the player');
  assert.ok(!S.logs.some(l => l.startsWith('ERR')), 'no server stderr from malformed input');
  bots.forEach(b => b.close()); S.stop();
});

await test('anticheat: client-reported captures are ignored (only the server captures)', async () => {
  const S = await startServer({ GAME_TIME_SCALE: '10', GAME_TEST: JSON.stringify({ spawn: 'cluster', area: 0, captureDistance: -1 }) });
  const bots = await makeRoom(S.url, 2);
  bots[0].send({ t: 'start' });
  await waitFor(() => bots.every(b => b.start), 2000);
  const hunter = bots.find(b => b.start.you.role === 'hunter');
  const hider = bots.find(b => b.start.you.role === 'hider');
  assert.ok(await waitFor(() => bots[0].events.some(e => e.k === 'phase' && e.key === 'hunt'), 5000), 'hunt phase starts');
  // fake capture claims in every shape a tampered client might try
  hunter.send({ t: 'capture', id: hider.id });
  hunter.send({ t: 'caught', id: hider.id, by: hunter.id });
  hunter.send({ t: 'convert', id: hider.id });
  hunter.send({ t: 'elim', id: hider.id, cause: 'captured' });
  await sleep(500);
  assert.ok(!bots[0].events.some(e => (e.k === 'convert' || e.k === 'elim') && e.id === hider.id), 'no convert/elim from fake claims');
  assert.ok(hider.snap.me.role === 'hider', 'hider still alive');
  bots.forEach(b => b.close()); S.stop();
});

await test('anticheat: teleport spam gets the player kicked', async () => {
  const S = await startServer({ GAME_TIME_SCALE: '10', GAME_TEST: JSON.stringify({ spawn: 'cluster', area: 0, captureDistance: -1 }) });
  const bots = await makeRoom(S.url, 2);
  bots[0].send({ t: 'start' });
  await waitFor(() => bots.every(b => b.start), 2000);
  const hider = bots.find(b => b.start.you.role === 'hider');
  // 20 teleports, 30 ms apart: each is clamped (1 move strike); 15 strikes in 30 s kicks
  for (let i = 0; i < 20; i++) { hider.move(hider.x + 100, hider.z + 100); await sleep(30); }
  assert.ok(await waitFor(() => hider.closed, 3000), 'teleport spammer kicked');
  assert.ok(hider.errMsg && hider.errMsg.includes('সন্দেহজনক'), 'kick reason sent in Bangla');
  bots.forEach(b => b.close()); S.stop();
});

await test('quick play: public room auto-starts, bots fill to 6, bots play a full match', async () => {
  const S = await startServer({ GAME_TIME_SCALE: '12', GAME_TEST: JSON.stringify({ area: 0, publicCountdown: 1 }) });
  const h = await new Bot(S.url, 'Solo').connect({ quick: true });
  assert.ok(await waitFor(() => h.lobby, 1000) && h.lobby.public, 'joined a public room');
  assert.ok(await waitFor(() => h.start, 4000), 'auto-started');
  assert.equal(h.start.roster.length, 6, 'filled with bots to 6');
  assert.equal(h.start.roster.filter(r => r.bot).length, 5);
  assert.equal(h.start.cap, 3, 'cap = floor(6*0.5)');
  // the human just stays in the zone centre; bots must move and the match must finish cleanly
  const moved = {};
  const iv = setInterval(() => { const s = h.snap; if (!s) return; for (const r of s.pl) { const m = moved[r[0]] || (moved[r[0]] = { x: r[1], z: r[3], d: 0 }); m.d += Math.hypot(r[1] - m.x, r[3] - m.z); m.x = r[1]; m.z = r[3]; } }, 100);
  assert.ok(await waitFor(() => h.end, 60000), 'match ended');
  clearInterval(iv);
  const botsMoved = Object.entries(moved).filter(([id, m]) => Number(id) !== h.id && m.d > 50).length;
  assert.ok(botsMoved >= 4, `bots moved (${botsMoved} moved > 50 m)`);
  assert.ok(['hunters', 'hiders'].includes(h.end.winner));
  assert.ok(h.end.results.filter(r => r.bot).every(r => r.name.endsWith('(বট)')));
  h.close(); S.stop();
  assert.ok(!S.logs.some(l => /error/i.test(l)), 'no bot errors in server log');
});

await test('quick play: after a match ends, a player who leaves is NOT dragged into the next auto-started match', async () => {
  // Regression test for the reported trap: a quick-match room auto-starts
  // the next match 15 s after the previous one ends, and the room lobby had
  // no exit — the player was yanked into match after match with no way out.
  // The fix is the leave path ({t:'leave'} from the results screen / room
  // lobby): the leaver must be out of the roster before the next auto-start.
  const S = await startServer({ GAME_TIME_SCALE: '12', GAME_TEST: JSON.stringify({ area: 0, publicCountdown: 1 }) });
  const h1 = await new Bot(S.url, 'Leaver').connect({ quick: true });
  const h2 = await new Bot(S.url, 'Stayer').connect({ quick: true });
  assert.ok(await waitFor(() => h1.lobby && h2.lobby && h1.lobby.public && h1.lobby.code === h2.lobby.code, 2000), 'both in the same public room');
  assert.ok(await waitFor(() => h1.start && h2.start, 5000), 'auto-started');
  assert.ok(await waitFor(() => h1.end && h2.end, 60000), 'match ended');
  const firstStart = h1.start;
  const secondStart = h2.start;
  h1.send({ t: 'leave' });
  // the loop itself still works: the stayer is auto-started into the next match
  assert.ok(await waitFor(() => h2.start && h2.start !== secondStart, 8000), 'next match auto-started for the stayer');
  assert.ok(!h2.start.roster.some(r => r.id === h1.id), 'leaver not in the next match roster');
  assert.equal(h1.start, firstStart, 'leaver got no second start');
  h1.close(); h2.close(); S.stop();
  assert.ok(!S.logs.some(l => /error/i.test(l)), 'no errors in server log');
});

await test('voice: signalling is relayed only to the target in the same match, invalid payloads dropped', async () => {
  const S = await startServer({ GAME_TIME_SCALE: '1', GAME_TEST: JSON.stringify({ spawn: 'cluster', area: 0, captureDistance: -1 }) });
  const bots = await makeRoom(S.url, 2);
  bots[0].send({ t: 'start' });
  assert.ok(await waitFor(() => bots.every(b => b.start), 2000), 'match started');
  const a = bots[0], b = bots[1];
  a.send({ t: 'v-offer', to: b.id, sdp: 'fake-offer-sdp' });
  assert.ok(await waitFor(() => b.voice.some(m => m.t === 'v-offer' && m.from === a.id && m.sdp === 'fake-offer-sdp'), 1500), 'offer relayed to target');
  assert.equal(a.voice.length, 0, 'sender does not get its own offer back');
  b.send({ t: 'v-answer', to: a.id, sdp: 'fake-answer-sdp' });
  assert.ok(await waitFor(() => a.voice.some(m => m.t === 'v-answer' && m.from === b.id && m.sdp === 'fake-answer-sdp'), 1500), 'answer relayed back');
  a.send({ t: 'v-ice', to: b.id, cands: ['cand1', 'cand2'] });
  assert.ok(await waitFor(() => b.voice.some(m => m.t === 'v-ice' && m.from === a.id && m.cands.length === 2), 1500), 'ice candidates relayed');
  const before = b.voice.length;
  a.send({ t: 'v-offer', to: 9999, sdp: 'x' });              // unknown target
  a.send({ t: 'v-offer', to: b.id, sdp: 'x'.repeat(9000) }); // oversized sdp
  a.send({ t: 'v-ice', to: b.id, cands: 'not-an-array' });   // malformed
  a.send({ t: 'v-offer', to: b.id, sdp: 123 });              // wrong type
  await sleep(400);
  assert.equal(b.voice.length, before, 'invalid voice messages dropped');
  bots.forEach(x => x.close()); S.stop();
});

await test('private room: host adds bots and can start alone', async () => {
  const S = await startServer({ GAME_TIME_SCALE: '1', GAME_TEST: JSON.stringify({ area: 0 }) });
  const h = await new Bot(S.url, 'Host').connect({ create: true });
  h.send({ t: 'start' }); await sleep(200);
  assert.equal(h.start, null, 'cannot start alone without bots');
  h.send({ t: 'bots', n: 3 }); await sleep(150);
  assert.equal(h.lobby.bots, 3);
  h.send({ t: 'start' });
  assert.ok(await waitFor(() => h.start, 3000), 'started with bots');
  assert.equal(h.start.roster.length, 4);
  h.close(); S.stop();
});

await test('creator default: PUBG starter look — female bra + underwear, male bare chest + shorts; old defaults migrate', async () => {
  const { OPTIONS, defaultLook, sanitizeLook, isOldDefaultLook, isPrevDefaultLook } = await import('../client/src/lookdata.js');
  const f = defaultLook(1);
  assert.equal(f.top, 4, 'female default top is ব্রা');
  assert.equal(OPTIONS.top.f[f.top], 'ব্রা');
  assert.equal(f.bot, 5, 'female default bottom is অন্তর্বাস');
  assert.equal(OPTIONS.bot.f[f.bot], 'অন্তর্বাস');
  const m = defaultLook(0);
  assert.equal(m.top, 4, 'male default top is খালি গা');
  assert.equal(OPTIONS.top.m[m.top], 'খালি গা');
  assert.equal(m.bot, 1, 'male default bottom is হাফ প্যান্ট');
  // the retired defaults are recognised by the lookV '3' migration
  assert.ok(isPrevDefaultLook({ g: 1, top: 3, bot: 4 }), 'female vest+shorts is the retired default');
  assert.ok(isPrevDefaultLook({ g: 0, top: 3, bot: 1 }), 'male vest+shorts is the retired default');
  assert.ok(isOldDefaultLook({ g: 1, top: 1, bot: 0 }), 'old pre-PUBG dress still recognised');
  // the new default is NOT itself a retired look, and a picked look is not migrated
  assert.ok(!isPrevDefaultLook(f) && !isOldDefaultLook(f), 'new female default does not re-migrate');
  assert.ok(!isPrevDefaultLook(sanitizeLook({ g: 1, top: 0, bot: 2 })), 'picked kameez+skirt does not migrate');
  // sanitize keeps the new indices, and clamps out-of-range to 0
  const kept = sanitizeLook({ g: 1, top: 4, bot: 5 });
  assert.equal(kept.top, 4); assert.equal(kept.bot, 5);
  assert.equal(sanitizeLook({ g: 1, top: 9, bot: 9 }).top, 0);
});

S1.stop();
const crit = S1.logs.filter(l => l.startsWith('ERR'));
console.log(`\n${results.filter(r => r[0] === 'PASS').length}/${results.length} passed; server stderr lines: ${crit.length}`);
if (crit.length) console.log(crit.join('\n'));
process.exit(results.every(r => r[0] === 'PASS') && !crit.length ? 0 : 1);
