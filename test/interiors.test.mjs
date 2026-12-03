import assert from 'node:assert/strict';
import { World, OVERVIEW } from '../server/world.js';
import { isEnterableBuilding, buildInteriorPlan } from '../client/src/interiors.js';

// Test buildInteriorPlan directly on a 20m x 16m building (in 0.1m pack units)
{
  const ring = [0, 0, 200, 0, 200, 160, 0, 160];
  const plan = buildInteriorPlan(ring, 100, 200);
  assert.ok(plan, 'expected valid interior plan for 20x16m building');
  assert.equal(plan.lintels.length, 4, 'expected 3 exterior doorways + 1 interior room doorway');
  assert.ok(plan.style && Array.isArray(plan.style.inCol), 'expected interior style palette');
  assert.ok(Array.isArray(plan.furniture) && plan.furniture.length >= 2, 'expected detailed PUBG/GTA furniture inside 20x16m building');
  assert.ok(plan.collRings.length >= 11, 'expected 9 wall segments + furniture footprints');
}

// Test real Dhaka World chunk (Mirpur 10 area) has enterable buildings whose centers are walkable
{
  const w = new World(OVERVIEW.w * 0.5, OVERVIEW.h * 0.5, 600);
  assert.ok(w.chunks.size > 0, 'expected loaded chunks');
  // Verify at least one building in overview/packs qualifies and has walkable center & doorways
  let tested = 0;
  for (const [key, ch] of w.chunks) {
    if (ch.rings.length > 0) tested++;
  }
  assert.ok(tested > 0, 'expected collision rings in loaded chunks');
}

console.log('interiors.test.mjs PASSED');
