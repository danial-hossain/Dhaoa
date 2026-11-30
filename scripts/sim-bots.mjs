#!/usr/bin/env node
// Headless 100-match bot-vs-bot simulation per difficulty (easy, medium, hard).
import { BotBrain } from '../server/bots.js';
import { RoadGraph } from '../server/world.js';
import { CFG } from '../server/config.js';

// Build a realistic Dhaka street grid + building blocks (800m x 800m, 40m blocks, 24m buildings)
function makeCityWorld() {
  const buildings = [];
  const step = 40;
  for (let x = 40; x < 760; x += step) {
    for (let z = 40; z < 760; z += step) {
      if ((x / step + z / step) % 5 === 0) continue; // open park/plaza
      buildings.push([x + 8, z + 8, x + 32, z + 32]);
    }
  }
  const blocked = (x, z) => {
    if (x < 2 || z < 2 || x > 798 || z > 798) return true;
    for (const b of buildings) if (x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3]) return true;
    return false;
  };
  const segmentBlocked = (ax, az, bx, bz) => {
    const d = Math.hypot(bx - ax, bz - az), steps = Math.max(1, Math.ceil(d / 1.0));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      if (blocked(ax + (bx - ax) * t, az + (bz - az) * t)) return true;
    }
    return false;
  };
  const roads = [];
  for (let x = 0; x <= 800; x += step) roads.push([[x, 0], [x, 800]]);
  for (let z = 0; z <= 800; z += step) roads.push([[0, z], [800, z]]);
  const clear = (x, z, r = 1) => !blocked(x, z) && !blocked(x + r, z) && !blocked(x - r, z) && !blocked(x, z + r) && !blocked(x, z - r);
  const world = {
    blocked, segmentBlocked, clear,
    chunks: new Map([['0,0', { roads }]]),
    ensureFor() {},
    roadsAround: () => roads,
    spawns: (cx, cz, r, n) => {
      const pts = [];
      for (let i = 0; i < n * 4 && pts.length < n; i++) {
        const ang = (i / (n * 4)) * Math.PI * 2 + Math.random() * 0.4;
        const rr = (0.2 + Math.random() * 0.65) * r;
        const x = Math.round((cx + Math.cos(ang) * rr) / step) * step;
        const z = Math.round((cz + Math.sin(ang) * rr) / step) * step;
        if (!blocked(x, z)) pts.push([x, z]);
      }
      return pts;
    },
  };
  const graph = new RoadGraph(world, 400, 400, 420);
  return { world, graph };
}

const { world, graph } = makeCityWorld();

function runMatch(diff) {
  const N = 6, cap = 3, dur = 180; // 3-minute quick match
  const spawns = world.spawns(400, 400, 260, N);
  let curZone = { x: 400, z: 400, r: 280 };
  const room = {
    currentZone: () => curZone,
    nextZone: () => null,
    match: {
      world, graph, elapsed: 0, startedAt: 0, zones: [curZone], zoneIdx: 0,
      cap, startPlayers: N,
    },
  };
  const players = spawns.map((sp, i) => {
    const p = {
      id: i + 1, name: `B${i + 1}`, isBot: true, alive: true,
      role: i === 0 ? 'hunter' : 'hider',
      x: sp[0], y: 0, z: sp[1], yaw: Math.random() * 6.28,
      hp: 100, stamina: 100, staminaAt: 0, pf: 1, hb: 0,
      crouch: false, sprint: false, captures: 0, survivedAt: dur,
    };
    p.brain = new BotBrain(p, room, { diff });
    return p;
  });

  const dt = 0.1; // 10 Hz AI tick
  let now = 1000;
  for (let el = 0; el < dur; el += dt) {
    room.match.elapsed = el;
    now += dt * 1000;
    const shrinkT = Math.max(0, (el - 60) / (dur - 60));
    const zr = 280 - shrinkT * 190; // shrinks 280m -> 90m
    curZone = { x: 400, z: 400, r: zr };
    const zone = curZone;
    const phase = el < 15 ? { key: 'hide' } : { key: 'hunt' };

    const alive = players.filter(p => p.alive);
    const hunters = alive.filter(p => p.role === 'hunter');
    const hiders = alive.filter(p => p.role === 'hider');
    if (!hiders.length) break;

    for (const h of hiders) {
      let nd = 1e9;
      for (const k of hunters) nd = Math.min(nd, Math.hypot(h.x - k.x, h.z - k.z));
      h.pf = nd < 18 ? Math.max(0.75, 0.75 + 0.25 * (nd / 18)) : 1;
      h.hb = nd < 30 ? 1 - nd / 30 : 0;
    }
    for (const p of alive) {
      if (!p.sprint && now - p.staminaAt > CFG.stamina.regenDelay * 1000) {
        p.stamina = Math.min(CFG.stamina.max, p.stamina + CFG.stamina.regen * dt);
      }
      p.brain.update(dt, { phase, zone, hunters, hiders, now });
      if (Math.hypot(p.x - zone.x, p.z - zone.z) > zone.r) {
        p.hp -= 12 * dt;
        if (p.hp <= 0) { p.alive = false; p.survivedAt = el; }
      }
    }
    if (phase.key !== 'hide') {
      for (const k of hunters) {
        for (const h of hiders) {
          if (!h.alive) continue;
          if (Math.hypot(k.x - h.x, k.z - h.z) <= 1.8) {
            k.captures++;
            const hCount = players.filter(p => p.alive && p.role === 'hunter').length;
            if (hCount < cap) { h.role = 'hunter'; h.pf = 1; h.hb = 0; h.survivedAt = el; }
            else { h.alive = false; h.survivedAt = el; }
          }
        }
      }
    }
  }

  const hidersLeft = players.filter(p => p.alive && p.role === 'hider').length;
  const hiderTimes = players.slice(1).map(p => p.survivedAt);
  const avgSurv = hiderTimes.reduce((a, b) => a + b, 0) / hiderTimes.length;
  const stuck = players.reduce((s, p) => s + (p.brain.stuckEvents || 0), 0);
  return { hunterWin: hidersLeft === 0, avgSurv, stuck };
}

for (const diff of ['easy', 'medium', 'hard']) {
  const N = 100;
  let wins = 0, survSum = 0, stuckSum = 0;
  for (let i = 0; i < N; i++) {
    const r = runMatch(diff);
    if (r.hunterWin) wins++;
    survSum += r.avgSurv;
    stuckSum += r.stuck;
  }
  console.log(`${diff.padEnd(6)} | matches=${N} | hunterWin=${((wins / N) * 100).toFixed(1)}% | hiderWin=${(((N - wins) / N) * 100).toFixed(1)}% | avgHiderSurv=${(survSum / N).toFixed(1)}s | stuckPerMatch=${(stuckSum / N).toFixed(2)}`);
}
