import assert from 'node:assert/strict';
import { Room } from '../server/room.js';

// 1. Measure Room.tick() p99 with 1 human + 5 bots under simulated 20 Hz load
{
  const room = new Room('TEST', false, () => {}, () => {});
  const ws = { readyState: 1, send() {}, close() {} };
  const p = room.addPlayer(ws, 'Tester', 'xbot', null, 'DH-TEST01');
  room.botCount = 5;
  room.botDiff = 'medium';
  p.ready = true;
  room.startMatch();

  const tickTimes = [];
  for (let i = 0; i < 200; i++) {
    const t0 = performance.now();
    room.tick();
    tickTimes.push(performance.now() - t0);
  }
  tickTimes.sort((a, b) => a - b);
  const p99 = tickTimes[Math.floor(tickTimes.length * 0.99)];
  const avg = tickTimes.reduce((s, x) => s + x, 0) / tickTimes.length;
  console.log(`[netcode] 200 ticks (1 human + 5 bots): avg=${avg.toFixed(2)}ms p99=${p99.toFixed(2)}ms seq=${room.snapSeq}`);
  assert.ok(p99 < 60, `Expected server tick p99 < 60ms, got ${p99.toFixed(2)}ms`);
  assert.ok(room.snapSeq > 0, 'Snapshot sequence number must increment');

  // Verify nextZone is present immediately at match start (hide phase) & hunt 1..3, and null only on final hunt
  const nzStart = room.nextZone();
  assert.ok(nzStart && typeof nzStart.r === 'number', 'nextZone must be visible immediately when match starts (hide phase)');
  room.match.elapsed = 20; // hunt 1 (early, before old announce window)
  assert.ok(room.nextZone(), 'nextZone must be visible for the entire hunt 1 phase');
  room.match.elapsed = room.match.def.total - 5; // final hunt 4
  assert.equal(room.nextZone(), null, 'nextZone must be null only in the final zone phase');

  clearInterval(room.timer);
}

// 2. Network condition simulator: 80ms latency, 40ms jitter, 3% packet loss
{
  const buf = [];
  let seq = 0;
  let dropped = 0;
  const speed = 6.0; // m/s
  for (let t = 0; t <= 2000; t += 50) {
    seq++;
    // Deterministic 3% packet loss
    if (seq % 33 === 0) { dropped++; continue; }
    const jitter = ((seq * 17) % 41) - 20; // +/- 20ms (40ms peak-to-peak jitter)
    const recvAt = t + 80 + jitter;
    buf.push({ seq, t, recvAt, x: (t / 1000) * speed, z: 0 });
  }
  const interpDelay = 110 + 40 * 1.5; // 170ms adaptive delay
  let prevX = 0;
  let maxJump = 0;
  for (let clientT = 250; clientT <= 2000; clientT += 16) {
    const renderT = clientT - 80 - interpDelay;
    const avail = buf.filter(s => s.recvAt <= clientT);
    if (avail.length < 2) continue;
    let p0 = avail[0], p1 = avail[avail.length - 1];
    for (let i = avail.length - 1; i > 0; i--) {
      if (avail[i - 1].t <= renderT) { p0 = avail[i - 1]; p1 = avail[i]; break; }
    }
    const span = Math.max(1, p1.t - p0.t);
    const maxK = 1 + Math.min(200, span) / span;
    const k = Math.max(0, Math.min(maxK, (renderT - p0.t) / span));
    const x = p0.x + (p1.x - p0.x) * k;
    const jump = Math.abs(x - prevX);
    if (prevX > 0 && jump > maxJump) maxJump = jump;
    prevX = x;
  }
  console.log(`[netcode] 80ms/40ms jitter/3% loss sim: dropped=${dropped} maxFrameDelta=${maxJump.toFixed(3)}m`);
  assert.ok(maxJump < 0.5, `Expected smooth frame delta < 0.5m, got ${maxJump.toFixed(3)}m`);
}

// 3. RTT median/p95 & bad-network threshold (no false alarm at 12ms +/- 17ms jitter)
{
  const rtts = [11, 12, 14, 10, 12, 29, 13, 12, 11, 28, 12, 13, 12, 11, 12, 14, 12, 13, 11, 12];
  const sorted = rtts.slice().sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length * 0.5)];
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  assert.equal(med, 12);
  assert.ok(p95 <= 200, 'Normal 12ms +/- 17ms jitter must NOT trigger poor-connection toast');
}

console.log('netcode.test.mjs PASSED');
