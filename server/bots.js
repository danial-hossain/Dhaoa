// Server-side bot players. They move along the street graph at the same speeds and under the
// same rules as humans (proximity slowdown, stamina, zone). Captures are handled by the room
// exactly as for humans.
//
// The brains are tactical, not omniscient. A hunter only "sees" a hider it has line of sight
// to (or that is very close), and a hider reads danger from its own heartbeat level plus line
// of sight — the same signals a skilled human has. What makes them strong is what they DO
// with those signals:
//   - Hunters share sightings through team intel, claim different targets so the pack splits
//     instead of piling onto one hider, predict where a fleeing hider is heading (smoothed
//     velocity, up to ~2 s lead) and re-aim twice as often while chasing, flank (one hunter
//     cuts around the far side while the other chases), guard the shrinking zone rim, ambush
//     the last-known spot when a trail goes cold, and sweep the zone in sectors — pulled
//     toward where hiders were last seen instead of wandering cold ground. They sprint only
//     when close, so they still have stamina for the final chase.
//   - Hiders score hiding spots by cover (buildings nearby), escape routes (street junctions,
//     not dead ends — escape routes now count double), zone margin and distance from other
//     hiders; they flee earlier on the heartbeat, break line of sight deliberately (a
//     building between them and every hunter they can see), crouch in cover when a
//     hunter is near but unseen, and pre-move to the next zone instead of taking zone damage.
//   - Both sides repath with A* when stuck and never walk straight through a building: a
//     direct chase line is only used while the line of sight is clear.
import { CFG } from './config.js';

const NAMES_M = ['রাফি', 'সাকিব', 'ইমরান', 'রাকিব', 'আরিফ', 'ফাহিম', 'শাওন', 'রিফাত'];
const NAMES_F = ['তানিয়া', 'নুসরাত', 'মিম', 'সুমাইয়া', 'জান্নাত', 'লামিয়া', 'তাসনিম', 'নাদিয়া'];

// Bot names match the bot's look gender: a name and a look are both picked at
// random, so picking them independently put beards on 'লামিয়া' and hijabs on
// 'রাফি'. Pass the look's g (0 man, 1 woman); without it the old combined
// list is used.
export function botName(used, g) {
  const list = g === 1 ? NAMES_F : g === 0 ? NAMES_M : [...NAMES_M, ...NAMES_F];
  const free = list.filter(n => !used.has(n + ' (বট)'));
  const n = free.length ? free[Math.floor(Math.random() * free.length)] : 'বট ' + Math.floor(Math.random() * 100);
  return n + ' (বট)';
}

export const DIFFICULTIES = {
  easy:   { reactionMs: 450, visionRange: 30, fovDeg: 105, hearMult: 0.85, speedMult: 0.88, aimAcc: 0.80, replanSec: 1.1,  errProb: 0.16, sightDecayMs: 6000,  rayBudget: 5 },
  medium: { reactionMs: 180, visionRange: 48, fovDeg: 120, hearMult: 1.15, speedMult: 0.98, aimAcc: 0.94, replanSec: 0.55, errProb: 0.04, sightDecayMs: 9000,  rayBudget: 10 },
  hard:   { reactionMs: 80,  visionRange: 65, fovDeg: 130, hearMult: 1.30, speedMult: 1.00, aimAcc: 0.99, replanSec: 0.35, errProb: 0.01, sightDecayMs: 12000, rayBudget: 14 },
};

export const PERSONALITIES = [
  { name: 'aggressive', style: 0.9,  sprintMin: 12, hideMult: 0.6, errMult: 1.0 },
  { name: 'cautious',   style: 0.15, sprintMin: 35, hideMult: 1.4, errMult: 0.7 },
  { name: 'sneaky',     style: 0.25, sprintMin: 28, hideMult: 1.3, errMult: 0.6 },
  { name: 'reckless',   style: 1.0,  sprintMin: 5,  hideMult: 0.5, errMult: 1.4 },
  { name: 'camper',     style: 0.1,  sprintMin: 40, hideMult: 1.8, errMult: 0.8 },
];

export function resolveDifficulty(mode = 'medium', adaptiveWinRate = 0.5) {
  if (mode === 'adaptive') {
    if (adaptiveWinRate > 0.65) return DIFFICULTIES.hard;
    if (adaptiveWinRate < 0.35) return DIFFICULTIES.easy;
    return DIFFICULTIES.medium;
  }
  return DIFFICULTIES[mode] || DIFFICULTIES.medium;
}

const rnd = Math.random;
const D = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);

export class BotBrain {
  constructor(p, room, opts = {}) {
    this.p = p; this.room = room;
    this.diffName = opts.diff || 'medium';
    this.cfg = resolveDifficulty(this.diffName, opts.adaptiveRate ?? 0.5);
    this.personality = PERSONALITIES[Math.floor(rnd() * PERSONALITIES.length)];
    this.style = this.personality.style;
    this.path = []; this.goal = null; this.mode = 'idle';
    this.think = 0; this.waitUntil = 0; this.lastSeen = null;
    this.aiAccum = rnd() * 0.1; // stagger 10 Hz AI decision ticks across bots
    this.lastRole = p.role;
    this.reactUntil = 0; this.pendingPrey = null;
    this.idleLookAt = 0;
    this.stuckEvents = 0;
    this.direct = false;   // path[0] is a straight-line chase point, not a graph node
    this.preyId = null;    // hider id currently being chased
    this.preyD = 1e9;
    this.fleeAngle = null; // flee direction when the threat is heard, not seen
    this.fleeThreatX = null; this.fleeThreatZ = null;
    this.stuckChecked = 0; this.odometer = 0; this.stuckOdometer = 0;
    this.sweepSeen = [];
    this.hideSpot = null;
    this.steer = null;
    this.steerStuckX = 0; this.steerStuckZ = 0; this.steerStuckAtEl = 0;
    this.steerZone = false;
    this.steerCooldownUntilEl = 0;
  }

  get g() { return this.room.match.graph; }
  get w() { return this.room.match.world; }

  // Shared team intel, kept on the room so every bot brain can read/write it
  // without touching room.js. Entries are timestamped and expire; sightings
  // from a previous match are ignored.
  intel() {
    const r = this.room;
    if (!r._botIntel) r._botIntel = { sight: new Map(), claim: new Map(), spot: new Map() };
    return r._botIntel;
  }

  // Route from the bot to a node: a straight beeline when the line is
  // clear (humans walk straight across open ground — there is no reason
  // to follow streets around a park or a field), else A* avoiding
  // blocked streets, falling back to plain A* when asked. Returns an
  // array of [x, z] waypoints, or null when no route exists at all.
  routeTo(node, allowBlocked = false) {
    const g = this.g, p = this.p;
    if (node == null || node < 0) return null;
    // already standing on the target: that is not a route. A 1-point path
    // to our own position is consumed instantly by #move and re-created
    // every tick — the rim freeze (a hunter that stood at 0.9r for 50
    // game-s and died to the zone while "routing" to the node under its
    // own feet, because the rim route deterministically re-picked it).
    if (D(p.x, p.z, g.x[node], g.z[node]) < 2) return null;
    // never target a spot inside a building — no human could stand there.
    // But the nearest node to a target point can sit inside a footprint (a
    // road through a building): slide to the nearest FREE node instead of
    // giving up and freezing on the spot.
    if (this.w.blocked(g.x[node], g.z[node])) {
      node = this.nearestFree(g.x[node], g.z[node], 60);
      if (node < 0) return null;
    }
    // beeline across open ground when the straight line is clear of
    // buildings and props (the same test the server applies to humans)
    if (!this.w.segmentBlocked(p.x, p.z, g.x[node], g.z[node])) {
      return [[g.x[node], g.z[node]]];
    }
    let start = g.nearest(p.x, p.z);
    if (start >= 0 && this.w.blocked(g.x[start], g.z[start])) {
      // standing on a blocked node (e.g. a road through a building): get out
      // via the nearest FREE node instead of routing from inside the footprint
      let free = -1, bd = 1e18;
      for (const R of [30, 80]) {
        for (let i = 0; i < 12; i++) {
          const n = g.randomIn(p.x, p.z, R, rnd);
          if (n < 0 || this.w.blocked(g.x[n], g.z[n])) continue;
          const d = D(g.x[n], g.z[n], p.x, p.z);
          if (d < bd) { bd = d; free = n; }
        }
        if (free >= 0) break;
      }
      if (free >= 0) start = free;
    }
    // route around road edges that cross a building footprint (a few OSM roads
    // pass through buildings; humans cannot walk those, so neither should a bot).
    // Only must-reach moves (zone escape, closing on prey, escaping a stuck
    // spot) may fall back to the plain graph path.
    let path = this.graphPath(start, node);
    if (!path && allowBlocked) path = g.path(start, node);
    if (!path) return null;
    const out = path.map(i => [g.x[i], g.z[i]]);
    // walk to the first graph node first if we are off the street
    if (start >= 0 && D(g.x[start], g.z[start], p.x, p.z) > 1) out.unshift([g.x[start], g.z[start]]);
    return out;
  }

  goTo(node, allowBlocked = false) {
    const g = this.g, p = this.p;
    const pts = this.routeTo(node, allowBlocked);
    if (pts) {
      this.path = pts;
      this.goal = node;
      this.steer = null;
      // a one-point path is either a verified-clear beeline or a single
      // nearby node: either way #move may drop it if the line turns out
      // to cross a building, and the caller re-decides next tick
      this.direct = pts.length === 1;
      return true;
    }
    // No road route exists at all — usually the bot is in a disconnected
    // pocket (a dead-end lane cut off from the main street network), or
    // the target is. Work down the escape ladder: plain A* (it ignores
    // the block list, so it can start from a blocked nearest node), then
    // a beeline — but ONLY if the line is actually clear — then steering
    // cross-country with wall sliding. The old code set an unchecked
    // beeline here, which #move dropped every tick because a building
    // blocked the line: the bot froze in place and died to the zone.
    // If even steering recently stalled, return false (no path) so the
    // caller re-decides instead of freezing in a beeline loop.
    const start = g.nearest(p.x, p.z);
    const hop = this.escapeHop(start);
    const dest = hop >= 0 ? hop : node;
    // already standing on the destination: nothing to walk. (A 1-point
    // path to our own position is consumed instantly by #move and
    // re-created every tick — the rim freeze. Report success with an
    // empty path; the caller re-decides next tick.)
    if (D(p.x, p.z, g.x[dest], g.z[dest]) < 2) {
      this.path = []; this.goal = dest; this.direct = false; this.steer = null;
      return true;
    }
    if (start >= 0) {
      const plain = g.path(start, dest);
      if (plain) {
        this.path = plain.map(i => [g.x[i], g.z[i]]);
        if (D(g.x[start], g.z[start], p.x, p.z) > 1) this.path.unshift([g.x[start], g.z[start]]);
        this.goal = dest; this.direct = false; this.steer = null;
        return true;
      }
    }
    if (!this.w.segmentBlocked(p.x, p.z, g.x[dest], g.z[dest])) {
      this.path = [[g.x[dest], g.z[dest]]];
      this.goal = dest; this.direct = true; this.steer = null;
      return true;
    }
    if (this.room.match.elapsed >= this.steerCooldownUntilEl) {
      this.setSteer(g.x[dest], g.z[dest]);
      this.goal = dest;
      return true;
    }
    this.path = []; this.goal = null; this.direct = false; this.steer = null;
    return false;
  }

  // Nearest free road node outside the bot's current graph component whose
  // straight line from the bot is clear of buildings (or -1). Used to walk
  // out of a disconnected pocket of the road graph.
  escapeHop(start) {
    const g = this.g, p = this.p;
    if (start < 0) return -1;
    const comp = new Set([start]); const q = [start];
    while (q.length) { const c = q.pop(); for (const [n] of g.adj[c]) if (!comp.has(n)) { comp.add(n); q.push(n); } }
    const cands = [];
    for (let i = 0; i < g.x.length; i++) {
      if (comp.has(i) || this.w.blocked(g.x[i], g.z[i])) continue;
      cands.push([(g.x[i] - p.x) * (g.x[i] - p.x) + (g.z[i] - p.z) * (g.z[i] - p.z), i]);
    }
    cands.sort((a, b) => a[0] - b[0]);
    for (let k = 0; k < Math.min(40, cands.length); k++) {
      const i = cands[k][1];
      if (!this.w.segmentBlocked(p.x, p.z, g.x[i], g.z[i])) return i;
    }
    return -1;
  }

  // nearest road-graph node to (x, z) that is not inside a building
  // (or -1). A plain scan is cheap — the graph is ~1300 nodes.
  nearestFree(x, z, maxR) {
    const g = this.g;
    let best = -1, bd = maxR * maxR;
    for (let i = 0; i < g.x.length; i++) {
      if (this.w.blocked(g.x[i], g.z[i])) continue;
      const d = (g.x[i] - x) * (g.x[i] - x) + (g.z[i] - z) * (g.z[i] - z);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  // Nodes inside buildings and road edges that cross a building footprint,
  // computed once per match (the map is static) and shared by all brains.
  blockedNodeSet() {
    const intel = this.intel();
    if (intel.graph !== this.g) {
      intel.graph = this.g;
      intel.mainComp = null; // the component cache belongs to the old graph
      intel.blockedNodes = new Set();
      intel.blockedEdges = new Set();
      const g = this.g, w = this.w;
      for (let i = 0; i < g.x.length; i++) if (w.blocked(g.x[i], g.z[i])) intel.blockedNodes.add(i);
      for (let i = 0; i < g.x.length; i++) for (const [j] of g.adj[i]) {
        if (j <= i) continue;
        const mx = (g.x[i] + g.x[j]) / 2, mz = (g.z[i] + g.z[j]) / 2;
        const q1x = g.x[i] + (g.x[j] - g.x[i]) * 0.25, q1z = g.z[i] + (g.z[j] - g.z[i]) * 0.25;
        const q3x = g.x[i] + (g.x[j] - g.x[i]) * 0.75, q3z = g.z[i] + (g.z[j] - g.z[i]) * 0.75;
        if (w.blocked(mx, mz) || w.blocked(q1x, q1z) || w.blocked(q3x, q3z)) {
          intel.blockedEdges.add(i + '>' + j);
          intel.blockedEdges.add(j + '>' + i);
        }
      }
    }
    return intel;
  }

  // Largest connected component of the road graph (unblocked nodes,
  // unblocked edges) — the streets everyone can actually use. The map has
  // small pockets (a dead-end lane, a cul-de-sac cut off by buildings)
  // that are NOT in it: a bot that walks into one can never route out,
  // and the old fallback beeline was dropped every tick by #move, so the
  // bot froze in place until the zone killed it (measured: a hunter that
  // moved 12 m in a whole match, then died to the zone). Brains only ever
  // TARGET main-component nodes, so they never walk into a pocket.
  mainComp() {
    const intel = this.blockedNodeSet();
    if (intel.mainComp) return intel.mainComp;
    const g = this.g;
    const seen = new Set();
    let best = new Set();
    for (let i = 0; i < g.x.length; i++) {
      if (intel.blockedNodes.has(i) || seen.has(i)) continue;
      const comp = new Set([i]); const q = [i]; seen.add(i);
      while (q.length) {
        const c = q.pop();
        for (const [n] of g.adj[c]) {
          if (intel.blockedNodes.has(n) || intel.blockedEdges.has(c + '>' + n) || seen.has(n)) continue;
          seen.add(n); comp.add(n); q.push(n);
        }
      }
      if (comp.size > best.size) best = comp;
    }
    intel.mainComp = best;
    return best;
  }
  inMain(node) { return node >= 0 && this.mainComp().has(node); }

  // Steer cross-country toward (x, z) with wall sliding (see #steerMove).
  // `zone` marks a zone-escape steer, which update() drops once the bot is
  // safely inside; an escape steer (a pocket exit, a chase beeline) survives
  // until it arrives. Anchors only reset when the target actually changes,
  // or the stall detector could never fire (it watches net displacement).
  setSteer(x, z, zone = false) {
    const same = this.steer && Math.hypot(this.steer.x - x, this.steer.z - z) < 1;
    this.steer = { x, z };
    this.steerZone = zone;
    if (!same) {
      this.steerStuckX = this.p.x; this.steerStuckZ = this.p.z;
      this.steerStuckAtEl = this.room.match.elapsed;
    }
    this.path = []; this.goal = null; this.direct = false;
  }

  // A* over the road graph, skipping blocked nodes and building-crossing
  // edges. Returns node indices (start excluded) or null.
  graphPath(a, b) {
    const g = this.g, intel = this.blockedNodeSet();
    if (a < 0 || b < 0 || intel.blockedNodes.has(a) || intel.blockedNodes.has(b)) return null;
    if (a === b) return [b];
    const h = (i) => D(g.x[i], g.z[i], g.x[b], g.z[b]);
    const score = new Map([[a, 0]]), from = new Map(), open = new Heap(), closed = new Set();
    open.push(h(a), a);
    while (open.size && closed.size < 6000) {
      const cur = open.pop();
      if (cur === b) {
        const out = [b]; let c = b;
        while (from.get(c) !== a) { c = from.get(c); out.push(c); }
        return out.reverse();
      }
      if (closed.has(cur)) continue;
      closed.add(cur);
      for (const [n, d] of g.adj[cur]) {
        if (intel.blockedNodes.has(n) || intel.blockedEdges.has(cur + '>' + n)) continue;
        const ng = score.get(cur) + d;
        if (ng < (score.get(n) ?? Infinity)) { score.set(n, ng); from.set(n, cur); open.push(ng + h(n), n); }
      }
    }
    return null;
  }

  goalInside(safe) {
    // the route still leads somewhere inside safety: check where the
    // path ENDS, not a stored goal node — a beeline or a re-routed path
    // has no goal node, and re-aiming every tick with fresh random
    // samples flips the goal around so the bot ping-pongs in place
    // instead of ever getting there. Any endpoint inside the circle
    // counts: an emergency edge route ends at the rim (0.9r) on purpose,
    // and once the bot arrives there the next toZone call routes it
    // deeper, so the rim is a doorway, not a destination.
    if (!this.path.length) return false;
    const last = this.path[this.path.length - 1];
    return D(last[0], last[1], safe.x, safe.z) < safe.r;
  }

  // Road distance along a waypoint list until it first enters the safe
  // circle (when the bot stops taking damage), or the whole trip if it
  // never enters.
  roadToSafe(pts, safe) {
    const p = this.p;
    let road = 0, px = p.x, pz = p.z;
    for (const [tx, tz] of pts) {
      const seg = D(px, pz, tx, tz);
      const d0 = D(px, pz, safe.x, safe.z), d1 = D(tx, tz, safe.x, safe.z);
      if (d1 <= safe.r) return road + seg * (d0 > d1 ? Math.min(1, Math.max(0, (d0 - safe.r) / (d0 - d1))) : 0);
      road += seg; px = tx; pz = tz;
    }
    return road;
  }

  // The nearest point inside the safe circle (with margin) from the bot:
  // the point on the 0.85r circle along the bot->centre line. The target
  // for direct steering when no road reaches safety in time.
  steerPoint(safe) {
    const p = this.p;
    const dx = p.x - safe.x, dz = p.z - safe.z, d = Math.hypot(dx, dz) || 1;
    const r = safe.r * 0.85;
    if (d <= r) return { x: safe.x, z: safe.z };
    return { x: safe.x + dx / d * r, z: safe.z + dz / d * r };
  }

  // Shortest road into the safe circle: try the nearest point on the rim
  // on the bot's side, fanned along the near arc, and keep the route that
  // first crosses into the circle soonest. Returns waypoints or null when
  // no rim point is reachable by road (disconnected pocket / blocked rim).
  // The rim point sits at 0.8r, not the rim itself: the zone gate fires
  // outside 0.85r, so a route ending at 0.9r leaves the bot "outside" and
  // toZone re-routes to the same spot every tick — the rim freeze.
  edgeRoute(safe) {
    const p = this.p, g = this.g;
    const ang = Math.atan2(p.z - safe.z, p.x - safe.x);
    let bestPts = null, bestSafe = Infinity;
    for (let k = -2; k <= 2; k++) {
      const a = ang + k * 0.35;
      const node = g.nearest(safe.x + Math.cos(a) * safe.r * 0.8, safe.z + Math.sin(a) * safe.r * 0.8);
      if (node < 0) continue;
      const pts = this.routeTo(node, true);
      if (!pts) continue;
      const rs = this.roadToSafe(pts, safe);
      if (rs < bestSafe) { bestSafe = rs; bestPts = pts; }
    }
    return bestPts;
  }

  // Clamp a point inside the safe circle (with margin): a chase or
  // intercept target outside the zone is a trap — the bot would run out
  // of safety after prey that is dying there anyway. The margin is 0.6r,
  // not the rim: a chase to 0.85r leaves the hunter a 200 m trip when
  // the next zone is announced, and the next circle can be a whole
  // radius away from the rim.
  clampSafe(x, z, safe, frac = 0.6) {
    const dx = x - safe.x, dz = z - safe.z, d = Math.hypot(dx, dz), lim = safe.r * frac;
    if (d <= lim) return { x, z };
    const k = lim / (d || 1);
    return { x: safe.x + dx * k, z: safe.z + dz * k };
  }

  // Head for the next (or current) safe zone. The goal is chosen by ROAD
  // time-to-safety, not by straight-line distance: the nearest goal on the
  // map can sit behind a maze of blocked streets and take 5x longer to
  // reach than a slightly further goal on an open street, and that detour
  // is what kills bots. Several candidates are routed and the one whose
  // path first crosses into the safe circle soonest wins. Never returns
  // with an empty path — a bot with nowhere to walk is a bot standing in
  // the zone taking damage.
  toZone(safe) {
    const p = this.p, g = this.g;
    // keep the current route — or the current steering — while it still
    // leads to a point inside safety. Re-aiming every tick with fresh
    // random samples flips the goal around so the bot ping-pongs in place
    // instead of ever getting there.
    if (this.mode === 'zone' && (this.goalInside(safe) || this.steer)) return;
    const dBot = D(p.x, p.z, safe.x, safe.z);
    const straight = Math.max(0, dBot - safe.r);
    // best ROAD route: the rim first when outside (shortest trip in), a
    // deep goal once inside (pulls the bot away from the rim)
    let bestPts = null, bestSafe = Infinity;
    if (dBot > safe.r) {
      const edge = this.edgeRoute(safe);
      if (edge) { bestPts = edge; bestSafe = this.roadToSafe(edge, safe); }
    }
    if (!bestPts) {
      const cands = [];
      for (let i = 0; i < 16; i++) {
        const n = g.randomIn(safe.x, safe.z, safe.r * 0.6, rnd);
        if (n < 0) continue;
        if (this.w.blocked(g.x[n], g.z[n])) continue;
        // randomIn returns the nearest node to the sampled point, which can
        // sit well outside the circle — only accept points actually inside safety
        if (D(g.x[n], g.z[n], safe.x, safe.z) > safe.r * 0.8) continue;
        cands.push(n);
      }
      // nearest candidates first — most of the time the nearest goal is
      // also the quickest, so we stop as soon as one is near-straight
      cands.sort((a, b) => D(g.x[a], g.z[a], p.x, p.z) - D(g.x[b], g.z[b], p.x, p.z));
      for (const n of cands.slice(0, 4)) {
        const pts = this.routeTo(n, true);
        if (!pts) continue;
        const rs = this.roadToSafe(pts, safe);
        if (rs < bestSafe) { bestSafe = rs; bestPts = pts; }
        // a near-straight route is good enough — no need to price the rest
        if (bestSafe < D(g.x[n], g.z[n], p.x, p.z) * 1.3) break;
      }
    }
    if (!bestPts) {
      // no road route at all: fall back to the plain goTo (which may
      // escapeHop out of a disconnected pocket), and price what it gives
      this.path = [];
      const fallback = g.nearest(safe.x, safe.z);
      if (fallback >= 0) this.goTo(fallback, true);
      if (this.path.length) { bestPts = this.path; bestSafe = this.roadToSafe(bestPts, safe); }
    }
    // ROAD OR STEER? A road route that winds 4-20x the straight line — a
    // maze of lanes, or two street networks that never meet — kills the
    // bot just as surely as no route: it walks away from safety for a
    // minute while the zone closes (measured in Badda: 470-775 m of road
    // for 23-173 m straight). Steer straight at safety instead, sliding
    // along buildings like a human would: same speed, same stamina, never
    // inside a footprint. A TIRED bot steers sooner (a road only 1.2x the
    // straight line already costs too much when there is no sprint left
    // in the tank). If steering stalled recently (a concave trap),
    // take the road for a while instead.
    const tired = p.stamina < 25;
    if ((!bestPts || bestSafe > straight * (tired ? 1.2 : 1.6) + 40) && this.room.match.elapsed >= this.steerCooldownUntilEl) {
      const sp = this.steerPoint(safe);
      this.setSteer(sp.x, sp.z, true);
      this.mode = 'zone';
      return;
    }
    if (bestPts) {
      this.path = bestPts;
      this.goal = null;
      this.direct = bestPts.length === 1;
      this.steer = null;
      this.mode = 'zone';
      return;
    }
    // no road and steering on cooldown: beeline at the centre ONLY if the
    // line is clear — a blocked beeline is dropped by #move every tick and
    // the bot freezes in place until the zone kills it. Otherwise stand
    // and re-decide next tick (the cooldown expires and steering resumes).
    if (!this.w.segmentBlocked(p.x, p.z, safe.x, safe.z)) {
      this.path = [[safe.x, safe.z]];
      this.goal = null;
      this.direct = true;
      this.steer = null;
      this.mode = 'zone';
      return;
    }
    this.path = [];
    this.goal = null;
    this.direct = false;
    this.steer = null;
    this.mode = 'zone';
  }

  // the zone the bot should be heading for
  safeTarget() {
    const r = this.room, z = r.currentZone(), n = r.nextZone();
    return n ? n : z;
  }

  // How much cover is there at (x, z)? Fraction of sampled points around it
  // (3 m and 7 m out, 8 directions) that fall inside a building. A good
  // hiding spot has buildings close by on several sides. A point inside a
  // building scores 0 — that is not cover, it is a trap (and a spot no human
  // could ever reach, so hiding there would be cheating).
  coverAt(x, z) {
    if (this.w.blocked(x, z)) return 0;
    let blocked = 0, total = 0;
    for (let a = 0; a < 8; a++) {
      const dx = Math.cos(a * Math.PI / 4), dz = Math.sin(a * Math.PI / 4);
      for (const r of [3, 7]) {
        total++;
        if (this.w.blocked(x + dx * r, z + dz * r)) blocked++;
      }
    }
    return blocked / total;
  }

  // How long to stay crouched in a hiding spot (game seconds): a spot
  // that is really covered earns a long wait; open ground earns almost
  // none — a bot crouched in the middle of a road for 50 s is not hiding,
  // it is a statue (measured: 28.7 s standing still in the open with the
  // hunter far away). Cover 0.25 means only ~4 of 16 sampled points are
  // inside a building — still exposed from most angles.
  hideWait() {
    const c = this.coverAt(this.p.x, this.p.z);
    if (c < 0.25) return 6 + rnd() * 6;      // open ground: re-pick soon
    if (c < 0.5) return 12 + rnd() * 8;      // partial cover
    return 20 + rnd() * 20;                  // genuinely covered
  }

  // Escape routes from a graph node: street degree + nearby nodes within 25 m.
  // A dead end (degree 1, nothing nearby) is a trap, not a hiding spot.
  escapeAt(node) {
    const g = this.g;
    const deg = g.adj[node] ? g.adj[node].length : 0;
    let near = 0;
    const x = g.x[node], z = g.z[node];
    const gx = Math.floor(x / 30), gz = Math.floor(z / 30);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      for (const i of g.grid.get((gx + dx) + ',' + (gz + dz)) || []) {
        if (i !== node && D(g.x[i], g.z[i], x, z) < 25) near++;
      }
    }
    return { deg, near };
  }

  // ---------- hunter senses ----------
  // Vision cone (~110 deg FOV, range by difficulty) + hearing radius (25m sprint, 8m walk, 0 stand)
  // with a per-tick raycast budget.
  inVisionCone(tx, tz, range) {
    const p = this.p;
    const dx = tx - p.x, dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    if (d > range) return false;
    if (d < 5) return true; // peripheral close-quarters awareness
    const ang = Math.atan2(dx, dz);
    let diff = ang - (p.yaw || 0);
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    const halfFov = ((this.cfg.fovDeg || 110) * 0.5) * (Math.PI / 180);
    return Math.abs(diff) <= halfFov;
  }

  heardRadius(target) {
    if (!target) return 0;
    if (target.sprint) return 25 * this.cfg.hearMult;
    const moving = target.vx || target.vz || target.brain?.odometerDiff > 0.05 || target.moving;
    if (moving && !target.crouch) return 8 * this.cfg.hearMult;
    return 0;
  }

  visibleHiders(ctx, zone) {
    const p = this.p, out = [], range = this.cfg.visionRange;
    let rays = 0;
    for (const h of ctx.hiders) {
      if (D(h.x, h.z, zone.x, zone.z) > zone.r - 3) continue;
      const d = D(h.x, h.z, p.x, p.z);
      const hr = this.heardRadius(h);
      if (d <= hr) { out.push({ h, d, heard: true }); continue; }
      if (!this.inVisionCone(h.x, h.z, range)) continue;
      if (rays >= this.cfg.rayBudget) continue;
      rays++;
      if (d < 6 || !this.w.segmentBlocked(p.x, p.z, h.x, h.z)) out.push({ h, d, heard: false });
    }
    out.sort((a, b) => a.d - b.d);
    return out;
  }

  // Hunters this hider can actually see (same cone + LOS rule, capped raycasts).
  visibleHunters(ctx) {
    const p = this.p, out = [], range = Math.max(30, this.cfg.visionRange * 0.9);
    let rays = 0;
    for (const k of ctx.hunters) {
      const d = D(k.x, k.z, p.x, p.z);
      const hr = this.heardRadius(k);
      if (d <= hr) { out.push({ k, d }); continue; }
      if (d > range) continue;
      if (d > 8 && !this.inVisionCone(k.x, k.z, range)) continue;
      if (rays >= this.cfg.rayBudget) continue;
      rays++;
      if (d < 8 || !this.w.segmentBlocked(p.x, p.z, k.x, k.z)) out.push({ k, d });
    }
    out.sort((a, b) => a.d - b.d);
    return out;
  }

  // Share a sighting with the team, with a velocity estimate from the previous
  // sighting so others can predict where the hider is heading.
  recordSight(h, t) {
    const intel = this.intel();
    const prev = intel.sight.get(h.id);
    let vx = 0, vz = 0;
    if (prev && t - prev.t > 0 && t - prev.t < 3000) {
      const dt = (t - prev.t) / 1000;
      let nx = (h.x - prev.x) / dt, nz = (h.z - prev.z) / dt;
      const sp = Math.hypot(nx, nz);
      if (sp > CFG.speed.sprint) { nx *= CFG.speed.sprint / sp; nz *= CFG.speed.sprint / sp; }
      // smooth: positions update 20x/s, so one raw sample is jittery — blend
      // it with the previous estimate instead of letting a single noisy tick
      // swing the intercept point
      vx = (prev.vx || 0) * 0.5 + nx * 0.5;
      vz = (prev.vz || 0) * 0.5 + nz * 0.5;
    } else if (prev) { vx = prev.vx || 0; vz = prev.vz || 0; }
    intel.sight.set(h.id, { x: h.x, z: h.z, t, vx, vz });
    this.lastSeen = { x: h.x, z: h.z, t };
  }

  // Where will a sighted hider be in a moment? Lead by up to ~2.5 s of travel.
  predict(s, t) {
    const age = Math.min(2.5, Math.max(0, (t - s.t) / 1000));
    return { x: s.x + (s.vx || 0) * age, z: s.z + (s.vz || 0) * age };
  }

  claimOwner(hid, t) {
    const c = this.intel().claim.get(hid);
    return c && t - c.t < 6000 ? c.hunterId : null;
  }

  // ---------- hider tactics ----------
  // Pick a genuinely good hiding spot: covered, escapable, inside the zone with
  // margin, away from other hiders and from hunters' last-known positions.
  // Claims the spot in shared intel so hiders spread out instead of clustering.
  // Best-effort scoring, not hard rejection: in a sparse area (few buildings)
  // no spot has real cover, and the old code then fell back to a RANDOM point
  // with no spread penalty at all — which is how a bot ended up standing in
  // the open road on top of the player. A low-cover spot that is far from
  // everyone still beats a random one.
  pickHideSpot(safe, ctx, t) {
    let best = null, bs = -1e9;       // best spot with real cover
    let bestAny = null, bsAny = -1e9; // best spot, cover or not
    for (let i = 0; i < 14; i++) {
      const node = this.g.randomIn(safe.x, safe.z, safe.r * 0.55, rnd);
      if (node < 0) continue;
      const x = this.g.x[node], z = this.g.z[node];
      // never hide in a disconnected pocket: no route out when the zone moves
      if (!this.inMain(node)) continue;
      // stay well inside the zone, not on the rim: a spot at 0.8r can be
      // 200+ m from the next zone's edge when it is announced, and no
      // route — however short — covers that in the 40 s window
      if (D(x, z, safe.x, safe.z) > safe.r * 0.6) continue;
      if (!this.w.clear(x, z, 1)) continue; // must be a free spot with room, not inside a wall
      const key = Math.round(x / 10) + ',' + Math.round(z / 10);
      const claimed = this.intel().spot.get(key);
      if (claimed && claimed.hiderId !== this.p.id && t - claimed.t < 60000) continue;
      const cover = this.coverAt(x, z);
      const esc = this.escapeAt(node);
      if (esc.deg < 2 && esc.near < 4) continue; // dead end: a trap
      let s = cover * 100 + Math.min(esc.deg, 4) * 16 + Math.min(esc.near, 12) * 4;
      for (const h of ctx.hiders) if (h.id !== this.p.id) s -= Math.max(0, 45 - D(x, z, h.x, h.z)) * 1.5;
      for (const k of ctx.hunters) s -= Math.max(0, 60 - D(x, z, k.x, k.z)) * 1.2;
      // mild pull toward the centre: a spot on the rim maximises the trip
      // to the next zone when it is announced, and the next circle can be
      // up to a whole radius away from the rim
      s -= D(x, z, safe.x, safe.z) * 0.05;
      s += rnd() * 15;
      if (s > bsAny) { bsAny = s; bestAny = { node, x, z, key }; }
      if (cover < 0.12) continue; // open ground is a bad spot — but not a disqualifier any more (see bestAny)
      if (s > bs) { bs = s; best = { node, x, z, key }; }
    }
    best = best || bestAny;
    if (best) {
      this.intel().spot.set(best.key, { hiderId: this.p.id, t });
      this.hideSpot = best;
      this.goTo(best.node);
      return true;
    }
    return false;
  }

  // Last-resort point away from other hiders, for when even the best-effort
  // hide-spot search finds nothing: pick the sampled street point farthest
  // from every other player instead of a random one (a random one can land
  // on top of someone).
  pickSpreadPoint(safe, ctx) {
    let best = -1, bs = -1;
    for (let i = 0; i < 8; i++) {
      const node = this.g.randomIn(safe.x, safe.z, safe.r * 0.5, rnd);
      if (node < 0 || this.w.blocked(this.g.x[node], this.g.z[node])) continue;
      let md = 1e9;
      for (const h of ctx.hiders) if (h.id !== this.p.id) md = Math.min(md, D(this.g.x[node], this.g.z[node], h.x, h.z));
      for (const k of ctx.hunters) md = Math.min(md, D(this.g.x[node], this.g.z[node], k.x, k.z));
      if (md > bs) { bs = md; best = node; }
    }
    if (best >= 0) return this.goTo(best);
    return false;
  }

  // Flee to a street point away from the threat, still inside the safe area.
  // Prefers destinations with cover, a building between the hider and the
  // hunter (breaks their line of approach), and distance from other hiders.
  // Two-pass scoring: the line-of-sight check is the expensive part, so it
  // only runs on the three best cheap candidates.
  pickFleeTarget(threat, safe, ctx, t) {
    const p = this.p;
    let angle;
    if (threat) {
      const ax = p.x - threat.x, az = p.z - threat.z, L = Math.hypot(ax, az) || 1;
      angle = Math.atan2(az, ax);
      this.fleeAngle = angle;
      // remember where the hunter was last seen: the angle is recomputed
      // from here when the hunter slips out of sight, so the escape
      // direction stays "away" as the bot moves
      this.fleeThreatX = threat.x; this.fleeThreatZ = threat.z;
    } else if (this.fleeThreatX != null) {
      // heartbeat only, no eyes on the hunter: run away from where it was
      // last seen, recomputed from where we are NOW. A stored compass
      // angle goes stale as the bot moves — the old code ran 70 m on it
      // and could loop back past the hunter it was fleeing.
      const ax = p.x - this.fleeThreatX, az = p.z - this.fleeThreatZ, L = Math.hypot(ax, az) || 1;
      angle = Math.atan2(az, ax);
      this.fleeAngle = angle;
    } else if (this.fleeAngle == null) {
      angle = rnd() * Math.PI * 2;
      this.fleeAngle = angle;
    } else {
      angle = this.fleeAngle;
    }
    // no eyes on the hunter: a shorter hop, so the bot re-checks sooner
    // instead of committing to a 70 m run in a guessed direction
    const hop = threat ? 70 : 30;
    const cands = [];
    for (let i = 0; i < 12; i++) {
      const jitter = (rnd() - 0.5) * 0.9; // fan out around the flee direction
      const tx = p.x + Math.cos(angle + jitter) * hop, tz = p.z + Math.sin(angle + jitter) * hop;
      const node = this.g.randomIn(tx, tz, 40, rnd);
      if (node < 0 || !this.inMain(node)) continue;
      const x = this.g.x[node], z = this.g.z[node];
      // keep flee targets well inside the zone (0.6r): fleeing to the rim
      // leaves the bot a 200 m trip when the next zone is announced, and
      // a target past the zone-supremacy margin (0.85r) would yo-yo the
      // bot between fleeing and running for the zone
      if (D(x, z, safe.x, safe.z) > safe.r * 0.6) continue;
      if (this.w.blocked(x, z)) continue; // never flee into a building
      let s = 0;
      if (threat) s += D(x, z, threat.x, threat.z);
      s += this.coverAt(x, z) * 55;
      for (const h of ctx.hiders) if (h.id !== p.id) s -= Math.max(0, 40 - D(x, z, h.x, h.z));
      s += rnd() * 10;
      cands.push({ node, s });
    }
    if (!cands.length) {
      // nowhere to flee to inside safety: run for the zone instead of
      // standing still in flee mode while the zone closes (a death loop
      // the old code fell into — flee re-aimed every second, found
      // nothing, and never moved)
      this.toZone(safe);
      return true;
    }
    cands.sort((a, b) => b.s - a.s);
    // break line of sight deliberately: a destination the hunters cannot
    // see into from where they stand is worth a lot, and it counts per
    // hunter — a building between the hider and each of them
    const seenHunters = this.visibleHunters(ctx);
    for (const c of cands.slice(0, 3)) {
      for (const { k } of seenHunters) {
        if (this.w.segmentBlocked(k.x, k.z, this.g.x[c.node], this.g.z[c.node])) c.s += 15;
      }
    }
    cands.sort((a, b) => b.s - a.s);
    return this.goTo(cands[0].node);
  }

  // A covered street point very close by, for creeping to cover when a hunter
  // is near but unseen (heartbeat only).
  pickCreepCover(t) {
    let best = -1, bs = -1;
    for (let i = 0; i < 10; i++) {
      const n = this.g.randomIn(this.p.x, this.p.z, 18, rnd);
      if (n < 0 || !this.inMain(n)) continue;
      if (this.w.blocked(this.g.x[n], this.g.z[n])) continue;
      const c = this.coverAt(this.g.x[n], this.g.z[n]);
      if (c > bs) { bs = c; best = n; }
    }
    if (best >= 0 && bs > 0.1) return this.goTo(best);
    this.path = []; // nowhere covered nearby: just stay still
    return false;
  }

  // ---------- hunter tactics ----------
  // Sweep our sector of the safe zone. The pack splits the zone by angle
  // around its centre (one sector per bot hunter) and works its sector
  // instead of everyone wandering the same streets. Two hunting instincts
  // sharpen the sweep: a hunch (sometimes search where a hider probably is —
  // something was heard over there) and a preference for covered ground,
  // because that is where hiders hide.
  sweepTarget(safe, ctx, t) {
    // hunch: search near where a hider was LAST SEEN (shared team intel),
    // not where one happens to be right now — the brain only knows what
    // the pack has actually seen, so a cold trail is a guess, not
    // omniscience. No recent sighting, no hunch: fall through to the
    // sector sweep.
    const mStart = this.room.match.startedAt || 0;
    let sx = 0, sz = 0, ns = 0;
    for (const s of this.intel().sight.values()) {
      if (s.t < mStart || t - s.t > 30000) continue;
      sx += s.x; sz += s.z; ns++;
    }
    const hx = ns ? sx / ns : 0, hz = ns ? sz / ns : 0;
    if (ns && rnd() < 0.5) {
      let best = -1, bs = -1e9;
      for (let i = 0; i < 8; i++) {
        const node = this.g.randomIn(hx, hz, 50, rnd);
        if (node < 0 || !this.inMain(node) || this.w.blocked(this.g.x[node], this.g.z[node])) continue;
        const x = this.g.x[node], z = this.g.z[node];
        if (D(x, z, safe.x, safe.z) > safe.r * 0.6) continue;
        const s = this.coverAt(x, z) * 40 - D(x, z, this.p.x, this.p.z) * 0.1 + rnd() * 15;
        if (s > bs) { bs = s; best = node; }
      }
      if (best >= 0) { this.goTo(best); return true; }
      // the hunch found nothing usable: fall through to the sector sweep
    }
    const hunters = ctx.hunters.filter(k => k.brain).sort((a, b) => a.id - b.id);
    const idx = Math.max(0, hunters.findIndex(k => k.id === this.p.id));
    const n = Math.max(1, hunters.length);
    const a0 = (idx / n) * Math.PI * 2, a1 = ((idx + 1) / n) * Math.PI * 2;
    let best = -1, bs = -1e9;
    for (let i = 0; i < 10; i++) {
      const a = a0 + rnd() * (a1 - a0);
      const rr = Math.sqrt(rnd()) * safe.r * 0.6;
      const node = this.g.nearest(safe.x + Math.cos(a) * rr, safe.z + Math.sin(a) * rr);
      if (node < 0 || !this.inMain(node) || this.sweepSeen.includes(node)) continue;
      const x = this.g.x[node], z = this.g.z[node];
      // sweep the inner zone, not the rim: a hunter at 0.8r is a 200 m
      // trip from the next zone's edge when it is announced
      if (D(x, z, safe.x, safe.z) > safe.r * 0.6) continue;
      if (this.w.blocked(x, z)) continue;
      // cover the sector: a mild bonus for travelling (capped), never a
      // preference for staying put — a hunter that only picks nearby nodes
      // random-walks in one spot and never actually sweeps the zone
      let s = rnd() * 30 + Math.min(D(x, z, this.p.x, this.p.z), 150) * 0.1 + this.coverAt(x, z) * 45;
      // ...and a pull toward where hiders were last seen: sweeping cold
      // ground while the trail is warm is wasted time
      if (ns && D(x, z, hx, hz) < 80) s += 25;
      for (const k of ctx.hunters) if (k.id !== this.p.id) s -= Math.max(0, 60 - D(x, z, k.x, k.z));
      s += rnd() * 20;
      if (s > bs) { bs = s; best = node; }
    }
    if (best >= 0) {
      this.sweepSeen.push(best);
      if (this.sweepSeen.length > 4) this.sweepSeen.shift();
      this.goTo(best);
      return true;
    }
    return false;
  }

  // Guard the shrinking rim: stand on the next zone's edge on the side the
  // hiders were last seen, so nobody slips out as the circle closes. Only
  // used when the team actually has a recent sighting to guard against.
  guardTarget(safe, t) {
    let sx = 0, sz = 0, n = 0;
    const mStart = this.room.match.startedAt || 0;
    for (const s of this.intel().sight.values()) {
      if (s.t < mStart || t - s.t > 12000) continue;
      sx += s.x; sz += s.z; n++;
    }
    if (!n) return false;
    const cx = sx / n, cz = sz / n;
    const dx = cx - safe.x, dz = cz - safe.z, L = Math.hypot(dx, dz) || 1;
    // guard from well inside the rim, not on it: a guard standing at 0.75r
    // is one bad step from the zone edge when the circle moves, and a long
    // trip from the next zone when it is announced
    const node = this.g.nearest(safe.x + dx / L * safe.r * 0.6, safe.z + dz / L * safe.r * 0.6);
    if (node < 0 || !this.inMain(node)) return false;
    return this.goTo(node);
  }

  update(dt, ctx) {
    const p = this.p, r = this.room, m = r.match;
    if (!p.alive || !m) return;
    const phase = ctx.phase;
    this.think -= dt;
    const t = ctx.now;
    let speed = 0, sprint = false;
    p.crouch = false;

    // Infected hider -> immediate switch to hunter AI (clear hide/flee state)
    if (this.lastRole !== p.role) {
      this.lastRole = p.role;
      this.path = []; this.goal = null; this.steer = null; this.direct = false;
      this.mode = 'search'; this.think = 0; this.preyId = null; this.hideSpot = null;
      this.fleeAngle = null;
    }

    if (p.role === 'hunter' && phase.key === 'hide') { p.sprint = false; return; }

    const zone = ctx.zone, safe = this.safeTarget();
    const insideSafe = D(p.x, p.z, safe.x, safe.z) < safe.r * 0.85;
    // the safe zone moved (new next zone announced / shrink started): drop a
    // stale sweep/guard path so we re-target inside the new circle instead
    // of walking to a point that is now outside it
    const safeKey = Math.round(safe.x / 10) + ',' + Math.round(safe.z / 10) + ',' + Math.round(safe.r);
    if (this.safeKey !== safeKey) {
      this.safeKey = safeKey;
      if (this.mode === 'search' || this.mode === 'guard' || this.mode === 'zone') { this.path = []; this.steer = null; this.think = 0; }
    }
    // ZONE FIRST, ALWAYS. A bot outside the safe circle — the next zone
    // once announced, else the current one — is a dead bot, whatever else
    // is going on. Chasing, fleeing, hiding and ambushing all wait; the
    // zone does not. This replaces the old hp<80 emergency gate: a bot at
    // full hp outside the zone was allowed to keep hunting/hiding for
    // 5-10 s while taking damage, and the announce (20 s) + shrink (20 s)
    // window is already barely long enough for the worst-case road trip
    // to the next circle — any delay there is a zone death.
    const dSafe = D(p.x, p.z, safe.x, safe.z);
    const dNow = D(p.x, p.z, zone.x, zone.z);
    if (dSafe > safe.r * 0.85 || dNow > zone.r - 2) {
      this.toZone(safe);
      return this.#move(dt, CFG.speed.sprint, p.stamina > 5, t);
    }
    // safely inside: a ZONE-escape steer is done, the role branches use
    // road paths. An escape steer (out of a road pocket, toward a chase
    // target) survives until it arrives — clearing it every tick would
    // re-freeze the bot it was rescuing.
    if (this.steerZone) this.steer = null;

    if (p.role === 'hider') {
      const hb = p.hb || 0;
      // nearest hunter that the hider can actually see
      const seen = this.visibleHunters(ctx);
      const threat = seen.length ? seen[0].k : null;
      const td = seen.length ? seen[0].d : 1e9;
      // FLEE COMMITMENT: a bot already running an escape route keeps
      // running it even if the hunter flickers out of sight for a tick.
      // visibleHunters only sees 40 m, so a hunter at ~40 m flips in and
      // out of sight as the bot takes single steps — and every flip
      // replaced the path (flee beeline one tick, hide-spot route the
      // next), so the bot took one step west, one step east, and netted
      // ~0 m for seconds while standing in the open road in front of the
      // hunter (measured: 0.3 m in 3.5 s, mode flipping flee/relocate,
      // pickFleeTarget called every ~0.1 s). The route is only abandoned
      // when it ends, or when the threat closes to <6 m (re-aim below).
      if (threat || hb > 0.25 || (this.mode === 'flee' && (this.path.length || this.steer))) {
        // FLEE — but COMMIT to one escape route. Re-aiming every 0.7 s
        // with a fresh random node made the bot shuffle between waypoints
        // and never get anywhere (measured: 0.4 m in 40 s in flee mode
        // with the hunter 4 m behind it, path 3-11 waypoints the whole
        // time — it looked idle while "fleeing"). Re-aim only when the
        // route is gone. (The old extra trigger — re-aim when the threat
        // closed to <6 m — was removed: a winding street route can bring
        // the bot within 6 m of the hunter mid-escape, and re-aiming then
        // reset the route before it was finished, trapping the bot in a
        // ~6 m pocket. A close threat makes the bot sprint along its
        // current route instead — see `close` below — and the odometer
        // stuck check still rescues a bot that truly stops moving.)
        if (this.mode !== 'flee' || (!this.path.length && !this.steer)) {
          this.pickFleeTarget(threat, safe, ctx, t);
          this.mode = 'flee'; this.think = 2.0;
        }
        const close = (threat && td < 12) || hb > 0.55;
        // sprint threshold is 5, not 20: at >20 the bot chattered on the
        // boundary (sprint one tick, drain to 19, no regen for a second
        // because staminaAt kept refreshing) and its stamina pinned at
        // ~19-20 for the whole chase, so it could never actually sprint.
        sprint = close && p.stamina > 5;
        speed = sprint ? CFG.speed.sprint : CFG.speed.run;
      } else if (hb > 0.15) {
        // hunter close but unseen — the heartbeat is the warning: freeze in
        // cover, or creep to nearby cover if standing in the open
        if (this.coverAt(p.x, p.z) > 0.25) {
          p.crouch = true; speed = 0; this.mode = 'hidden'; this.path = [];
          this.waitUntil = m.elapsed + this.hideWait();
        } else {
          if (this.mode !== 'creep' || this.think <= 0) {
            this.pickCreepCover(t);
            this.mode = 'creep'; this.think = 1.5;
          }
          p.crouch = true; speed = CFG.speed.crouch;
        }
      } else if (!insideSafe) {
        this.toZone(safe);
        // zone travel is long: spend stamina on it, not on the next chase
        speed = p.stamina > 5 ? CFG.speed.sprint : CFG.speed.run; sprint = p.stamina > 5;
      } else if (this.mode === 'idle' || this.mode === 'flee' || this.mode === 'creep' ||
                 (this.mode === 'hidden' && m.elapsed > this.waitUntil)) {
        // pick a genuinely good hiding spot (cover + escape routes, away from others)
        this.fleeAngle = null;
        this.fleeThreatX = null; this.fleeThreatZ = null;
        this.pickHideSpot(safe, ctx, t) || this.pickSpreadPoint(safe, ctx);
        if (!this.path.length && !this.steer) {
          // no route anywhere (pocket, or every sampled spot failed): nudge
          // to a nearby node with the escape ladder instead of claiming to
          // relocate with an empty path — the old code set mode='relocate'
          // with no path, the relocate branch sent it straight back to
          // 'hidden' with a fresh 6-40 s wait, and the bot stood in the
          // open re-picking the same failed spots for a whole match
          const n = this.g.randomIn(p.x, p.z, 30, rnd);
          if (n >= 0) this.goTo(n, true);
        }
        if (this.path.length || this.steer) {
          this.mode = 'relocate';
          speed = phase.key === 'hide' ? CFG.speed.run : CFG.speed.walk + 1;
        } else {
          // still nowhere to go: stay hidden but retry soon, not in 40 s
          this.mode = 'hidden'; this.path = [];
          this.waitUntil = m.elapsed + 2 + rnd() * 2;
          p.crouch = true; speed = 0;
        }
      } else if (this.mode === 'relocate' || this.mode === 'zone') {
        // keep walking to the chosen point instead of freezing mid-path:
        // a bot that stops wherever it happens to be may be standing on a
        // road that cuts through a building footprint (or in the open)
        // (an active steer counts as still travelling — dropping to hidden
        // here would strand the escape steer the bot is riding)
        if (!this.path.length && !this.steer) {
          if (this.mode === 'zone') this.mode = 'idle'; // arrived in the zone: pick a hiding spot next
          // waits are GAME time, not wall time: at 20x harness speed a
          // 20 s wall wait is 400 game-s and the bot never wakes, while
          // at 1x live play the two are identical
          // a bot that arrived in the OPEN re-picks soon: standing in the
          // middle of a road for a minute is not hiding
          else { this.mode = 'hidden'; this.waitUntil = m.elapsed + this.hideWait(); }
        }
        speed = phase.key === 'hide' ? CFG.speed.run : CFG.speed.walk + 1;
      } else {
        // hidden: stay crouched and still (game-time wait — see above)
        // ...unless the spot turned out to be open ground: re-pick soon
        if (this.mode !== 'hidden') { this.mode = 'hidden'; this.path = []; this.waitUntil = m.elapsed + this.hideWait(); }
        p.crouch = true; speed = 0;
      }
    } else {
      // hunter: see what is actually visible, and share the sighting
      const seen = this.visibleHiders(ctx, zone);
      for (const { h } of seen) this.recordSight(h, t);
      // a chased hider that got caught or converted is no longer prey
      if (this.preyId != null && !ctx.hiders.some(h => h.id === this.preyId)) {
        this.preyId = null; this.think = 0;
        if (this.mode === 'chase' || this.mode === 'intercept') this.mode = 'search';
      }
      // staying inside the next zone beats hunting: a hunter outside the safe
      // circle is a dead hunter. Chase only prey that is itself inside safe;
      // otherwise get inside first, then hunt.
      const preyInSafe = seen.find(({ h }) => D(h.x, h.z, safe.x, safe.z) < safe.r * 0.6);
      if (!insideSafe && !preyInSafe) {
        this.preyId = null;
        this.toZone(safe);
        speed = p.stamina > 5 ? CFG.speed.sprint : CFG.speed.run; sprint = p.stamina > 5;
      } else if (seen.length) {
        // chase — claim a target so the pack splits instead of piling on one hider
        let best = null;
        for (const { h, d } of seen) {
          const owner = this.claimOwner(h.id, t);
          const byMe = owner === p.id;
          const byOther = owner !== null && !byMe;
          // prey outside the safe circle is dying anyway — not worth leaving it
          const outSafe = D(h.x, h.z, safe.x, safe.z) > safe.r * 0.6 ? 80 : 0;
          const s = -d + (byMe ? 30 : 0) - (byOther ? (d < 12 ? 5 : 60) : 0) - outSafe;
          if (!best || s > best.s) best = { h, d, s };
        }
        const prey = best.h;
        if (this.preyId !== prey.id) {
          // Reaction delay by difficulty (600/300/120 ms) before committing to new prey
          if (this.pendingPrey !== prey.id) {
            this.pendingPrey = prey.id;
            this.reactUntil = t + this.cfg.reactionMs;
          }
          if (t < this.reactUntil) {
            // Brief human-like reaction pause/scan before sprinting after new sighting
            p.yaw = Math.atan2(prey.x - p.x, prey.z - p.z);
            this.#move(dt, CFG.speed.run * 0.5, false, t);
            return;
          }
          this.pendingPrey = null;
          this.think = 0;
        }
        // Human-like mistake (errProb): occasional brief hesitation / wrong turn on Easy & Medium
        if (this.think <= 0 && rnd() < this.cfg.errProb * this.personality.errMult) {
          this.think = this.cfg.replanSec;
          const wrong = this.g.randomIn(p.x, p.z, 25, rnd);
          if (wrong >= 0) this.goTo(wrong, true);
        }
        this.preyId = prey.id; this.preyD = best.d;
        this.intel().claim.set(prey.id, { hunterId: p.id, t });
        if (this.mode !== 'chase') { this.mode = 'chase'; this.think = 0; }
        // intercept: aim where the hider is heading, not where they were.
        // Lead by up to ~2 s of travel at the smoothed velocity — the
        // faster repath below corrects the prediction as it ages.
        const sight = this.intel().sight.get(prey.id);
        const lead = best.d < 14 ? 0 : Math.min(best.d / CFG.speed.sprint, 1.8);
        // never chase out of the zone: clamp the predicted point inside
        // safety (the prey out there is dying anyway)
        const cl = this.clampSafe(prey.x + (sight?.vx || 0) * lead, prey.z + (sight?.vz || 0) * lead, safe);
        const px = cl.x, pz = cl.z;
        // pincer: a packmate is already chasing this hider and is closer —
        // cut around the far side instead of following the same trail
        const partner = ctx.hunters.find(k => k.id !== p.id && k.brain &&
          k.brain.mode === 'chase' && k.brain.preyId === prey.id &&
          D(k.x, k.z, prey.x, prey.z) < best.d);
        if (partner) {
          const od = D(prey.x, prey.z, partner.x, partner.z) || 1;
          const fc = this.clampSafe(prey.x + (prey.x - partner.x) / od * 20, prey.z + (prey.z - partner.z) / od * 20, safe);
          const fn = this.g.nearest(fc.x, fc.z);
          if (fn >= 0) this.goTo(fn, true);
          else this.goTo(this.g.nearest(px, pz), true);
        } else if (best.d < 12 && !this.w.segmentBlocked(p.x, p.z, px, pz)) {
          // close with a clear line: run straight at the predicted point
          this.path = [[px, pz]]; this.direct = true; this.goal = null; this.steer = null;
        } else if (this.think <= 0 || !this.path.length) {
          this.goTo(this.g.nearest(px, pz), true);
          this.think = 0.4; // repath twice as often while chasing: a fleeing hider turns, and a stale route is a lost hider
        }
        // sprint when the chase is on — a visible chase is the moment to
        // spend stamina, not save it
        sprint = best.d < 55 && p.stamina > (best.d < 18 ? 5 : 15);
        speed = sprint ? CFG.speed.sprint : CFG.speed.run;
      } else if (this.mode === 'ambush' && m.elapsed < this.waitUntil) {
        // waiting at the last-known spot for the hider to reappear
        speed = 0;
      } else if (this.think <= 0 || !this.path.length) {
        // no eyes on anyone: work from shared intel, guard the rim, or sweep
        const mStart = m.startedAt || 0;
        // fresh sighting (<12 s): the closest bot hunter takes the intercept.
        // 12 s is old intel — the predicted point has drifted by then — so
        // this is still a guess from what the pack actually saw, not a radar.
        let fresh = null;
        for (const [id, s] of this.intel().sight) {
          if (s.t < mStart || t - s.t > 12000) continue;
          if (!ctx.hiders.some(q => q.id === id)) continue;
          if (!fresh || s.t > fresh.s.t) fresh = { id, s };
        }
        let acted = false;
        if (fresh) {
          const pred = this.predict(fresh.s, t);
          const myD = D(pred.x, pred.z, p.x, p.z);
          let closest = true;
          for (const k of ctx.hunters) {
            if (k.id === p.id || !k.brain) continue;
            if (D(pred.x, pred.z, k.x, k.z) < myD - 5) { closest = false; break; }
          }
          if (closest) {
            this.preyId = fresh.id;
            this.mode = 'intercept';
            this.interceptD = myD;
            const cp = this.clampSafe(pred.x, pred.z, safe);
            this.goTo(this.g.nearest(cp.x, cp.z), true);
            this.think = 1.5;
            acted = true;
          }
        }
        if (!acted) {
          if (this.mode === 'intercept' && !this.path.length) {
            // arrived at the intercept point and nobody is here: wait in
            // ambush (game time) — bolder hunters hold the spot longer
            this.mode = 'ambush'; this.waitUntil = m.elapsed + 6 + this.style * 3; this.think = 0.3;
          } else if (phase.key === 'shrink') {
            // one hunter guards the rim while the others sweep
            const idle = ctx.hunters.filter(k => k.brain && k.brain.mode !== 'chase' && k.brain.mode !== 'intercept')
              .sort((a, b) => a.id - b.id);
            if (idle.length && idle[0].id === p.id && this.guardTarget(safe, t)) {
              this.mode = 'guard'; this.think = 5;
            } else {
              this.sweepTarget(safe, ctx, t);
              this.mode = 'search'; this.think = 7 + rnd() * 4; // re-evaluate the sweep sooner: an empty sector is wasted time
            }
          } else {
            this.sweepTarget(safe, ctx, t);
            this.mode = 'search'; this.think = 7 + rnd() * 4;
          }
        }
        speed = CFG.speed.run;
        // closing on a far intercept point is worth sprinting for, and so
        // is travelling to a far sweep/guard point: the hunter covers ~40%
        // more ground, which is what finds hiders sooner. Keep a 60
        // stamina reserve so the chase itself is never run dry.
        sprint = (this.mode === 'intercept' && (this.interceptD || 0) > 60 || this.mode === 'search' || this.mode === 'guard') && p.stamina > 60;
        if (sprint) speed = CFG.speed.sprint;
      } else {
        // mid-plan: keep following the current path
        speed = CFG.speed.run;
        sprint = this.mode === 'chase' && this.preyD < 45 && p.stamina > 20;
        if (sprint) speed = CFG.speed.sprint;
      }
    }

    // stuck detection: moving with a path but making no progress -> repath
    // (walls and corners no longer trap a bot for the rest of the match).
    // Game time, like the waits above: a 2.5 s wall check is 50 game-s
    // at 20x, during which a stuck bot takes fatal zone damage.
    // "Progress" is TOTAL metres walked (odometer), not net displacement:
    // a bot faithfully following a winding street route can double back
    // and net <1 m in 2.5 s while walking 10 m of road — the old net-
    // displacement check called that "stuck", cleared the path, and the
    // flee branch re-aimed a fresh route, so the bot re-aimed every ~2 s
    // and oscillated in a ~6 m pocket in front of the hunter (measured:
    // 7.1 m in 40 s in flee mode, path 17-23 waypoints the whole time).
    // Only a bot that is truly not moving at all is stuck.
    // Idle look-around when hidden or ambushing so bots don't look frozen
    if ((this.mode === 'hidden' || this.mode === 'ambush') && speed === 0 && t > this.idleLookAt) {
      this.idleLookAt = t + 1400 + rnd() * 2200;
      p.yaw += (rnd() - 0.5) * 1.4;
    }

    // Stuck detection: check both odometer AND net displacement (< 1.2m in 2.0s while trying to move)
    if (speed > 0 && (this.path.length || this.steer) && this.mode !== 'ambush' && this.mode !== 'hidden') {
      if (this.stuckAnchorX == null) { this.stuckAnchorX = p.x; this.stuckAnchorZ = p.z; }
      if (m.elapsed - this.stuckChecked > 1.8) {
        const netD = Math.hypot(p.x - this.stuckAnchorX, p.z - this.stuckAnchorZ);
        if ((this.odometer || 0) - (this.stuckOdometer || 0) < 0.5 || netD < 1.2) {
          this.stuckEvents++;
          this.path = [];
          this.steer = null;
          this.direct = false;
          if (this.mode !== 'flee') {
            const n = this.g.randomIn(p.x, p.z, 26, rnd);
            if (n >= 0) this.goTo(n, true);
          }
          this.think = 0;
        }
        this.stuckAnchorX = p.x; this.stuckAnchorZ = p.z;
        this.stuckOdometer = this.odometer || 0; this.stuckChecked = m.elapsed;
      }
    } else if (m.elapsed - this.stuckChecked > 1.8) {
      this.stuckAnchorX = p.x; this.stuckAnchorZ = p.z;
      this.stuckOdometer = this.odometer || 0; this.stuckChecked = m.elapsed;
    }

    this.#move(dt, speed, sprint, t);
  }

  getDebugState() {
    const p = this.p;
    return {
      id: p.id, name: p.name, role: p.role, mode: this.mode,
      personality: this.personality.name, diff: this.diffName,
      x: +p.x.toFixed(1), z: +p.z.toFixed(1), yaw: +(p.yaw || 0).toFixed(2),
      vr: this.cfg.visionRange, fov: this.cfg.fovDeg,
      hr: p.sprint ? 25 * this.cfg.hearMult : 8 * this.cfg.hearMult,
      target: this.path[0] ? [Math.round(this.path[0][0]), Math.round(this.path[0][1])] : (this.steer ? [Math.round(this.steer.x), Math.round(this.steer.z)] : null),
      path: this.path.slice(0, 8).map(([x, z]) => [Math.round(x), Math.round(z)]),
    };
  }

  // follow the path at the rule speed (same slowdown and stamina as humans)
  #move(dt, speed, sprint, t) {
    const p = this.p;
    if (sprint && p.stamina <= 1) sprint = false;
    if (!sprint) speed = Math.min(speed, CFG.speed.run);
    if (p.crouch) speed = Math.min(speed, CFG.speed.crouch);
    speed *= Math.min(1.0, this.cfg.speedMult || 1.0); // never exceed human max speed
    if (p.role === 'hider') speed *= sprint ? 1 - (1 - p.pf) * CFG.sprintPenaltyScale : p.pf;
    // direct steering (zone escape when the road is useless): walk
    // straight at the steer point, sliding along buildings — see toZone
    if (this.steer) { this.#steerMove(dt, speed, sprint, t); return; }
    // a direct chase line is only safe while the line of sight stays clear:
    // if the prey slipped behind a building, drop it and repath via streets
    if (this.direct && this.path.length) {
      const [tx, tz] = this.path[0];
      if (!Number.isFinite(tx) || !Number.isFinite(tz) || this.w.segmentBlocked(p.x, p.z, tx, tz)) {
        this.path = []; this.direct = false; this.think = 0;
      }
    }
    let budget = speed * dt, moved = 0;
    while (budget > 0 && this.path.length) {
      const [tx, tz] = this.path[0];
      if (!Number.isFinite(tx) || !Number.isFinite(tz)) { this.path.shift(); continue; }
      const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
      if (d <= budget) {
        p.x = tx; p.z = tz; budget -= d; moved += d; this.path.shift();
        // shortcut: the street route winds around block corners, but a
        // human would cut across the corner when the line is clear — skip
        // the next waypoint whenever the straight line past it is open
        while (this.path.length > 1 && !this.w.segmentBlocked(p.x, p.z, this.path[1][0], this.path[1][1])) this.path.shift();
      }
      else { p.x += dx / d * budget; p.z += dz / d * budget; moved += budget; p.yaw = Math.atan2(dx, dz); budget = 0; }
    }
    if (moved > 0.01 && this.path.length) { const [tx, tz] = this.path[0]; p.yaw = Math.atan2(tx - p.x, tz - p.z); }
    this.odometer = (this.odometer || 0) + moved;
    p.sprint = sprint && moved > 0;
    if (p.sprint) { p.stamina = Math.max(0, p.stamina - CFG.stamina.drain * dt); p.staminaAt = t; }
    p.y = 0;
  }

  // Walk straight at the steer point in small steps, trying the direct
  // heading first and sidestepping up to +-90 deg when a building is in
  // the way — the same wall sliding a human player gets from the client
  // collision ring, at the same speed and stamina. The bot's centre never
  // enters a building footprint, so this is not wall-clipping: it is the
  // route a human would walk across open ground instead of following
  // streets around the block. If no direction is open the bot stalls this
  // tick; a sustained stall means a concave trap, so steering is dropped
  // and the road is used for a while instead.
  #steerMove(dt, speed, sprint, t) {
    const p = this.p;
    const tx = this.steer.x, tz = this.steer.z;
    let budget = speed * dt, moved = 0;
    const STEP = 0.4;
    while (budget > 0.01) {
      const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
      if (d < 0.05) { this.steer = null; break; } // arrived inside safety
      const base = Math.atan2(dx, dz);
      let stepped = false;
      // forward first, then sidesteps, then backing out: a dead-end alley
      // only opens behind the bot, and without a backward step it would
      // stand in the corner until the stall fallback fires
      for (const off of [0, 0.5, -0.5, 1.0, -1.0, 1.57, -1.57, 2.5, -2.5, 3.14]) {
        const a = base + off;
        const s = Math.min(budget, STEP, d);
        const nx = p.x + Math.sin(a) * s, nz = p.z + Math.cos(a) * s;
        if (this.w.blocked(nx, nz)) continue;
        p.x = nx; p.z = nz; p.yaw = a; moved += s; budget -= s; stepped = true;
        break;
      }
      if (!stepped) break; // boxed in on every side this tick
    }
    p.sprint = sprint && moved > 0;
    if (p.sprint) { p.stamina = Math.max(0, p.stamina - CFG.stamina.drain * dt); p.staminaAt = t; }
    p.y = 0;
    this.odometer = (this.odometer || 0) + moved;
    if (D(p.x, p.z, this.steerStuckX, this.steerStuckZ) > 2) {
      // making real progress: reset the stall anchor (a bot shuffling
      // back and forth in a corner moves every tick but goes nowhere —
      // per-tick movement must not reset this, net displacement must)
      this.steerStuckX = p.x; this.steerStuckZ = p.z; this.steerStuckAtEl = this.room.match.elapsed;
    } else if (this.room.match.elapsed - this.steerStuckAtEl > 2.5) {
      // net displacement under 2 m in 2.5 game-s: a concave trap — stop
      // steering and take the road for a while instead. Game time, not
      // wall time: at 20x harness speed a wall-clock stall would be 50
      // game-s, half the match, and the bot would die on the road.
      this.steer = null;
      this.steerCooldownUntilEl = this.room.match.elapsed + 5;
      this.think = 0;
    }
  }
}

// Minimal binary heap for the bot A* (keys = f-score, values = node ids).
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v, top = v[0], lk = k.pop(), lv = v.pop(), n = k.length;
    if (n) {
      let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= lk) break; k[i] = k[c]; v[i] = v[c]; i = c; }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}
