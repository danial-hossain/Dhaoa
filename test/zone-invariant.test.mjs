import assert from 'node:assert/strict';
import { Room } from '../server/room.js';
import { MODES } from '../server/config.js';
import { computeZoneHudState, isFinalZonePhase } from '../client/src/zoneHud.js';

function makeRoom(modeName) {
  const sent = [];
  const logs = [];
  const room = new Room(`Z_${modeName}`, false, () => {}, m => logs.push(m));
  const ws = { readyState: 1, send(raw) { sent.push(JSON.parse(raw)); }, close() {} };
  const p = room.addPlayer(ws, 'Tester', 'xbot', null, 'DH-ZINV1');
  room.mode = modeName;
  room.botCount = 2;
  p.ready = true;
  room.startMatch();
  return { room, p, sent, logs };
}

// 1. Assert invariant across EVERY phase transition for quick, classic, and extended modes
for (const modeName of Object.keys(MODES)) {
  const { room, sent, logs } = makeRoom(modeName);
  const phases = room.match.def.phases;
  let acc = 0;

  for (let pi = 0; pi < phases.length; pi++) {
    const ph = phases[pi];
    // Test start, middle, and just-before-end of each phase
    const offsets = [0.05, ph.dur * 0.5, Math.max(0.05, ph.dur - 0.05)];
    for (const off of offsets) {
      room.match.elapsed = acc + off;
      room.updatePhase();
      sent.length = 0;
      room.sendSnapshots(room.currentZone());
      const snap = sent.find(m => m.t === 's');
      assert.ok(snap, `${modeName} phase ${pi} (${ph.key}${ph.n || ''}): expected snapshot`);

      const nz = room.nextZone();
      const hud = computeZoneHudState(snap, phases, 1000, 1000);
      assert.ok(hud, `${modeName} phase ${pi}: expected HUD state`);

      const isFinal = isFinalZonePhase(ph);
      if (isFinal) {
        assert.equal(nz, null, `${modeName} final phase must have server nextZone == null`);
        assert.equal(snap.next, null, `${modeName} final phase must have snapshot next == null`);
        assert.equal(hud.ztimeText, 'শেষ জোন', `${modeName} final phase HUD must say "শেষ জোন"`);
        assert.equal(hud.invariantViolation, false);
      } else {
        assert.ok(nz && typeof nz.x === 'number' && typeof nz.z === 'number' && typeof nz.r === 'number',
          `${modeName} non-final phase ${ph.key}${ph.n || ''} must have non-null server nextZone`);
        assert.ok(snap.next && typeof snap.next.r === 'number',
          `${modeName} non-final phase ${ph.key}${ph.n || ''} must have non-null snapshot next`);
        assert.ok(
          hud.ztimeText.startsWith('জোন ছোট হবে ') || hud.ztimeText.startsWith('জোন ছোট হচ্ছে '),
          `${modeName} non-final phase ${ph.key}${ph.n || ''} HUD must show shrink countdown, got: ${hud.ztimeText}`
        );
        assert.equal(hud.invariantViolation, false,
          `${modeName} non-final phase ${ph.key}${ph.n || ''} must not violate invariant`);
      }
    }
    acc += ph.dur;
  }

  assert.ok(!logs.some(l => l.includes('ERROR [zone-invariant]')), `${modeName}: unexpected zone-invariant error in normal run`);
  clearInterval(room.timer);
}

// 2. Server self-healing: if nextZone slot is missing during a non-final phase,
//    log an error with zone state and compute nextZone immediately + serve zone_resync
{
  const { room, p, sent, logs } = makeRoom('classic');
  const origErr = console.error;
  const errCalls = [];
  console.error = (...args) => errCalls.push(args);
  try {
    // Move to hunt 2 (index 3 -> needs zones[2]) and wipe zones[2]
    const phases = room.match.def.phases;
    room.match.elapsed = phases[0].dur + phases[1].dur + phases[2].dur + 1;
    room.match.zones[2] = undefined;

    sent.length = 0;
    room.onMessage(p, { t: 'zone_resync' });
    const syncMsg = sent.find(m => m.t === 'zone_sync');
    assert.ok(syncMsg, 'zone_resync must reply with zone_sync');
    assert.ok(syncMsg.next && typeof syncMsg.next.r === 'number', 'zone_sync must compute and return non-null next');
    assert.ok(errCalls.some(c => String(c[0]).includes('[zone-invariant]')), 'server must log error with zone state');
    assert.ok(logs.some(l => l.includes('ERROR [zone-invariant]')), 'room log must record zone-invariant error');
  } finally {
    console.error = origErr;
  }
  clearInterval(room.timer);
}

// 3. Client HUD invariant check: detects missing nextZone on non-final phases, allows null only on final phase
{
  const phases = MODES.classic.phases.map(ph => ({ key: ph.key, n: ph.n || 0, dur: ph.dur, final: !!ph.final }));
  for (let pi = 0; pi < phases.length; pi++) {
    const hudNull = computeZoneHudState({ pi, pleft: 10, zone: { x: 0, z: 0, r: 100 }, next: null }, phases, 1000, 1000);
    if (isFinalZonePhase(phases[pi])) {
      assert.equal(hudNull.invariantViolation, false, 'final phase allows next == null');
      assert.equal(hudNull.ztimeText, 'শেষ জোন');
    } else {
      assert.equal(hudNull.invariantViolation, true, `non-final phase ${pi} (${phases[pi].key}) with next == null must flag invariantViolation`);
    }
  }
}

console.log('zone-invariant.test.mjs PASSED');
