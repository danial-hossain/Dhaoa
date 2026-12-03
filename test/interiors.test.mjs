import assert from 'node:assert/strict';
import { World, OVERVIEW } from '../server/world.js';
import { buildInteriorPlan, INTERIOR_STYLES, evalFloorHeight, GF_H } from '../client/src/interiors.js';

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

  // Staircase & walkable 2nd floor on tall buildings (bHeight >= GF_H * 2)
  assert.ok(pA.stair, 'expected staircase on 20x16m 2-story building');
  assert.ok(pA.floorSurface, 'expected 2nd-floor surface');
  assert.ok(pA.furniture.some(f => f.y === GF_H), 'expected 2nd-floor furniture');
  const st = pA.stair;
  const hBot = evalFloorHeight([pA.floorSurface], st.x0 + st.ux * 0.2, st.z0 + st.uz * 0.2, 0);
  const hMid = evalFloorHeight([pA.floorSurface], st.cx, st.cz, hBot);
  const hTop = evalFloorHeight([pA.floorSurface], st.x1 - st.ux * 0.2, st.z1 - st.uz * 0.2, hMid);
  assert.ok(hBot >= 0 && hBot < 0.6, `expected stair bottom near 0, got ${hBot}`);
  assert.ok(hMid > GF_H * 0.35 && hMid < GF_H * 0.65, `expected stair mid near GF_H/2, got ${hMid}`);
  assert.ok(hTop > GF_H * 0.75, `expected stair top near GF_H, got ${hTop}`);
  assert.equal(evalFloorHeight([pA.floorSurface], pA.cx, pA.cz, 0), 0, 'ground floor stays at y=0');
  assert.equal(evalFloorHeight([pA.floorSurface], st.x1 + st.ux * 0.8, st.z1 + st.uz * 0.8, GF_H), GF_H, '2nd floor slab supports y=GF_H');
}

// 2. Verify real Dhaka World chunk loads with interior collision rings & walkable 2nd floors
{
  const w = new World(OVERVIEW.w * 0.5, OVERVIEW.h * 0.5, 600);
  assert.ok(w.chunks.size > 0, 'expected loaded chunks');
  let rings = 0, floorCount = 0, sampleFloor = null;
  for (const ch of w.chunks.values()) {
    rings += ch.rings.length;
    floorCount += (ch.floors || []).length;
    if (!sampleFloor && ch.floors && ch.floors.length) sampleFloor = ch.floors[0];
  }
  assert.ok(rings > 0, 'expected collision rings in loaded chunks');
  assert.ok(floorCount > 0, 'expected walkable 2nd-floor surfaces in loaded chunks');
  const midY = w.floorHeight(sampleFloor.stair.cx, sampleFloor.stair.cz, 1.0);
  assert.ok(midY > GF_H * 0.3 && midY < GF_H * 0.7, `expected World.floorHeight on stair mid, got ${midY}`);
}

console.log('interiors.test.mjs PASSED');
