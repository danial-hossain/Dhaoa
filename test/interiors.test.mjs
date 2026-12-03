import assert from 'node:assert/strict';
import { World, OVERVIEW } from '../server/world.js';
import { buildInteriorPlan, INTERIOR_STYLES } from '../client/src/interiors.js';

// 1. Verify all 6 interior styles, windows, doors, lights, and doorway clearance
{
  const ring = [0, 0, 200, 0, 200, 160, 0, 160]; // 20m x 16m
  const seenStyles = new Set();
  for (let s = 0; s < INTERIOR_STYLES.length; s++) {
    const plan = buildInteriorPlan(ring, 100, 200, s);
    assert.ok(plan, `expected valid interior plan for style ${s}`);
    seenStyles.add(plan.style.name);
    assert.equal(plan.lintels.length, 4, 'expected 3 exterior doorways + 1 interior room doorway');
    assert.ok(plan.windows.length >= 1, 'expected at least 1 window opening');
    assert.equal(plan.doors.length, 1, 'expected open interior door leaf');
    assert.ok(plan.lights.length >= 1, 'expected ceiling lights');
    assert.ok(plan.furniture.length >= 2, 'expected room-specific furniture');

    // Props must never block any doorway
    for (const ln of plan.lintels) {
      const dx = (ln.x0 + ln.x1) * 0.5, dz = (ln.z0 + ln.z1) * 0.5;
      for (const f of plan.furniture) {
        assert.ok(Math.hypot(f.x - dx, f.z - dz) >= 2.1, `prop ${f.kind} too close to doorway`);
      }
    }
  }
  assert.equal(seenStyles.size, INTERIOR_STYLES.length, 'expected all 6 interior styles');

  // Determinism: same seed gives identical plan
  const pA = buildInteriorPlan(ring, 100, 200, 42);
  const pB = buildInteriorPlan(ring, 100, 200, 42);
  assert.deepEqual(pA.furniture, pB.furniture);
  assert.equal(pA.lightsOn, pB.lightsOn);
}

// 2. Verify real Dhaka World chunk loads with interior collision rings
{
  const w = new World(OVERVIEW.w * 0.5, OVERVIEW.h * 0.5, 600);
  assert.ok(w.chunks.size > 0, 'expected loaded chunks');
  let rings = 0;
  for (const ch of w.chunks.values()) rings += ch.rings.length;
  assert.ok(rings > 0, 'expected collision rings in loaded chunks');
}

console.log('interiors.test.mjs PASSED');
