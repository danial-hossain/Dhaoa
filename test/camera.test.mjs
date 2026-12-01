import assert from 'node:assert/strict';

// Mock global addEventListener for Controller in Node
globalThis.addEventListener = () => {};
globalThis.performance = globalThis.performance || { now: () => Date.now() };

const { Controller } = await import('../client/src/player.js');

function makeMockWorld(blockedFn) {
  const pos = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
  const rot = { set() {} };
  return {
    isLoaded: () => true,
    blocked: blockedFn,
    camera: {
      position: pos,
      rotation: rot,
      upVector: { set() {} },
      rotationQuaternion: null,
    },
  };
}

const mockCanvas = { addEventListener() {} };
const cfg = { speed: { walk: 3.5, run: 6, sprint: 8.5, crouch: 2 }, stamina: { max: 100, drain: 20, regen: 15, regenDelay: 1 }, sprintPenaltyScale: 0.5 };

// 1. Wall behind player while crouching: camera must NEVER be inside the wall
{
  // Wall occupies z <= -0.6
  const world = makeMockWorld((_x, z) => z <= -0.6);
  const ctl = new Controller(mockCanvas, world, cfg);
  ctl.place(0, 0, 0); // facing +Z, so camera is behind at -Z
  ctl.crouch = true;
  ctl.camSnap = false;
  for (let i = 0; i < 30; i++) ctl.update(0.016);
  assert.ok(!world.blocked(world.camera.position.x, world.camera.position.z), 'Camera must not clip inside wall while crouching');
  assert.ok(world.camera.position.z > -0.6, `Camera z=${world.camera.position.z} must stay in front of wall z=-0.6`);
}

// 2. Narrow alley (walls at x <= -0.6 and x >= 0.6) while sprinting & cornering
{
  const world = makeMockWorld((x, z) => x <= -0.6 || x >= 0.6 || z <= -0.7);
  const ctl = new Controller(mockCanvas, world, cfg);
  ctl.place(0, 0, 0);
  ctl.keys.KeyW = true;
  ctl.keys.ShiftLeft = true;
  for (let i = 0; i < 30; i++) ctl.update(0.016);
  assert.ok(!world.blocked(world.camera.position.x, world.camera.position.z), 'Camera must not clip in narrow alley/corner');
}

// 3. Wall on right side flips shoulder offset left
{
  const world = makeMockWorld((x, _z) => x >= 0.45);
  const ctl = new Controller(mockCanvas, world, cfg);
  ctl.place(0, 0, 0);
  for (let i = 0; i < 30; i++) ctl.update(0.016);
  assert.ok(ctl.camSideSign < 0, `Expected shoulder flip to left (<0), got ${ctl.camSideSign}`);
  assert.ok(!world.blocked(world.camera.position.x, world.camera.position.z));
}

console.log('camera.test.mjs PASSED');
