// Server-side bot players. They move along the street graph at the same speeds and under the
// same rules as humans (proximity slowdown, stamina, zone). Captures are handled by the room
// exactly as for humans.
import { CFG } from './config.js';

const NAMES = ['রাফি', 'তানিয়া', 'সাকিব', 'নুসরাত', 'ইমরান', 'মিম', 'রাকিব', 'সুমাইয়া', 'আরিফ', 'জান্নাত', 'ফাহিম', 'লামিয়া', 'শাওন', 'তাসনিম', 'রিফাত', 'নাদিয়া'];

export function botName(used) {
  const free = NAMES.filter(n => !used.has(n + ' (বট)'));
  const n = free.length ? free[Math.floor(Math.random() * free.length)] : 'বট ' + Math.floor(Math.random() * 100);
  return n + ' (বট)';
}

const rnd = Math.random;

export class BotBrain {
  constructor(p, room) {
    this.p = p; this.room = room;
    this.path = []; this.goal = null; this.mode = 'idle';
    this.think = 0; this.waitUntil = 0; this.lastSeen = null;
    this.style = rnd(); // personality: 0 = cautious, 1 = bold
  }

  get g() { return this.room.match.graph; }
  get w() { return this.room.match.world; }

  goTo(node) {
    const g = this.g, p = this.p;
    const start = g.nearest(p.x, p.z);
    const path = g.path(start, node);
    this.path = path ? path.map(i => [g.x[i], g.z[i]]) : [[g.x[node], g.z[node]]];
    // walk to the first graph node first if we are off the street
    if (start >= 0 && Math.hypot(g.x[start] - p.x, g.z[start] - p.z) > 1) this.path.unshift([g.x[start], g.z[start]]);
    this.goal = node;
  }

  goalInside(safe) {
    if (this.goal == null || this.goal < 0 || !this.path.length) return false;
    return Math.hypot(this.g.x[this.goal] - safe.x, this.g.z[this.goal] - safe.z) < safe.r * 0.8;
  }

  toZone(safe) {
    if (this.mode === 'zone' && this.goalInside(safe)) return;
    // pick the reachable street point inside the safe circle closest to us (shortest trip)
    const p = this.p, g = this.g;
    let best = -1, bd = 1e18;
    for (let i = 0; i < 16; i++) {
      const n = g.randomIn(safe.x, safe.z, safe.r * 0.6, rnd);
      if (n < 0) continue;
      const d = Math.hypot(g.x[n] - p.x, g.z[n] - p.z);
      if (d < bd) { bd = d; best = n; }
    }
    if (best >= 0) this.goTo(best);
    this.mode = 'zone';
  }

  // the zone the bot should be heading for
  safeTarget() {
    const r = this.room, z = r.currentZone(), n = r.nextZone();
    return n ? n : z;
  }

  update(dt, ctx) {
    const p = this.p, r = this.room, m = r.match;
    if (!p.alive) return;
    const phase = ctx.phase;
    this.think -= dt;
    const t = ctx.now;
    let speed = 0, sprint = false;
    p.crouch = false;

    if (p.role === 'hunter' && phase.key === 'hide') { p.sprint = false; return; }

    const zone = ctx.zone, safe = this.safeTarget();
    const insideSafe = Math.hypot(p.x - safe.x, p.z - safe.z) < safe.r * 0.85;
    const outsideNow = Math.hypot(p.x - zone.x, p.z - zone.z) > zone.r - 2;
    const inZone = q => Math.hypot(q.x - zone.x, q.z - zone.z) < zone.r - 3;
    // getting hurt by the zone beats everything else
    if (outsideNow && p.hp < 80) {
      this.toZone(safe);
      return this.#move(dt, CFG.speed.sprint, p.stamina > 5, t);
    }

    if (p.role === 'hider') {
      // nearest hunter that the hider can actually see
      let threat = null, td = 1e9;
      for (const k of ctx.hunters) {
        const d = Math.hypot(k.x - p.x, k.z - p.z);
        if (d < td && d < 40 && (d < 8 || !this.w.segmentBlocked(p.x, p.z, k.x, k.z))) { td = d; threat = k; }
      }
      if (threat) {
        if (this.mode !== 'flee' || this.think <= 0) {
          // run to a street point away from the hunter, still inside the safe area
          const ax = p.x - threat.x, az = p.z - threat.z, L = Math.hypot(ax, az) || 1;
          const tx = p.x + ax / L * 70, tz = p.z + az / L * 70;
          let best = -1, bs = -1e9;
          for (let i = 0; i < 12; i++) {
            const n = this.g.randomIn(tx, tz, 45, rnd);
            if (n < 0) continue;
            const nx = this.g.x[n], nz = this.g.z[n];
            const s = Math.hypot(nx - threat.x, nz - threat.z) - (Math.hypot(nx - safe.x, nz - safe.z) > safe.r * 0.9 ? 200 : 0);
            if (s > bs) { bs = s; best = n; }
          }
          if (best >= 0) this.goTo(best);
          this.mode = 'flee'; this.think = 1.2;
        }
        speed = CFG.speed.sprint; sprint = p.stamina > 5;
        if (!sprint) speed = CFG.speed.run;
      } else if (!insideSafe) {
        this.toZone(safe);
        speed = p.stamina > 30 ? CFG.speed.sprint : CFG.speed.run; sprint = p.stamina > 30;
      } else if (this.mode === 'idle' || this.mode === 'relocate') {
        // walk to a new hiding spot inside the safe area
        if (this.mode === 'idle') { this.goTo(this.g.randomIn(safe.x, safe.z, safe.r * 0.5, rnd)); this.mode = 'relocate'; }
        else if (!this.path.length) { this.mode = 'hidden'; this.waitUntil = t + (20 + rnd() * 40) * 1000; }
        speed = phase.key === 'hide' ? CFG.speed.run : CFG.speed.walk + 1;
      } else {
        // hidden: stay crouched; move to a new spot after a while
        if (this.mode !== 'hidden') { this.mode = 'hidden'; this.path = []; this.waitUntil = t + (15 + rnd() * 40) * 1000; }
        p.crouch = true;
        if (t > this.waitUntil) this.mode = 'idle';
      }
    } else {
      // hunter: chase a visible hider, otherwise search the safe area
      let prey = null, pd = 1e9;
      for (const h of ctx.hiders) {
        const d = Math.hypot(h.x - p.x, h.z - p.z);
        const sees = inZone(h) && (d < 7 || (d < 55 && !this.w.segmentBlocked(p.x, p.z, h.x, h.z)));
        if (sees && d < pd) { pd = d; prey = h; }
      }
      if (prey) {
        this.lastSeen = { x: prey.x, z: prey.z, t };
        if (pd < 9 && !this.w.segmentBlocked(p.x, p.z, prey.x, prey.z)) { this.path = [[prey.x, prey.z]]; this.mode = 'chase'; }
        else if (this.mode !== 'chase' || this.think <= 0 || !this.path.length) { this.goTo(this.g.nearest(prey.x, prey.z)); this.mode = 'chase'; this.think = 0.8; }
        speed = p.stamina > 5 ? CFG.speed.sprint : CFG.speed.run; sprint = p.stamina > 5;
      } else if (!insideSafe) {
        this.toZone(safe);
        speed = p.stamina > 30 ? CFG.speed.sprint : CFG.speed.run; sprint = p.stamina > 30;
      } else {
        if (this.mode !== 'search' || !this.path.length || this.think <= 0) {
          let target;
          if (this.lastSeen && t - this.lastSeen.t < 8000) target = this.g.nearest(this.lastSeen.x, this.lastSeen.z);
          else if (ctx.hiders.length && rnd() < 0.35 + 0.3 * this.style) {
            // a rough hunch about where someone is (60 m uncertainty), like hearing footsteps
            const pool = ctx.hiders.filter(inZone), h = pool.length ? pool[Math.floor(rnd() * pool.length)] : ctx.hiders[0];
            target = this.g.randomIn(h.x, h.z, 60, rnd, i => Math.hypot(this.g.x[i] - safe.x, this.g.z[i] - safe.z) < safe.r);
          } else target = this.g.randomIn(safe.x, safe.z, safe.r * 0.8, rnd);
          this.goTo(target); this.mode = 'search'; this.think = 12 + rnd() * 8;
        }
        speed = CFG.speed.run;
      }
    }

    this.#move(dt, speed, sprint, t);
  }

  // follow the path at the rule speed (same slowdown and stamina as humans)
  #move(dt, speed, sprint, t) {
    const p = this.p;
    if (sprint && p.stamina <= 1) sprint = false;
    if (!sprint) speed = Math.min(speed, CFG.speed.run);
    if (p.crouch) speed = Math.min(speed, CFG.speed.crouch);
    if (p.role === 'hider') speed *= sprint ? 1 - (1 - p.pf) * CFG.sprintPenaltyScale : p.pf;
    let budget = speed * dt, moved = 0;
    while (budget > 0 && this.path.length) {
      const [tx, tz] = this.path[0];
      const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
      if (d <= budget) { p.x = tx; p.z = tz; budget -= d; moved += d; this.path.shift(); }
      else { p.x += dx / d * budget; p.z += dz / d * budget; moved += budget; p.yaw = Math.atan2(dx, dz); budget = 0; }
    }
    if (moved > 0.01 && this.path.length) { const [tx, tz] = this.path[0]; p.yaw = Math.atan2(tx - p.x, tz - p.z); }
    p.sprint = sprint && moved > 0;
    if (p.sprint) { p.stamina = Math.max(0, p.stamina - CFG.stamina.drain * dt); p.staminaAt = t; }
    p.y = 0;
  }
}
