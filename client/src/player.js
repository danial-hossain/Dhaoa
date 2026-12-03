// Local player: keyboard/mouse input, movement with stamina and proximity slowdown, third-person camera.
export class Controller {
  constructor(canvas, world, cfg) {
    this.canvas = canvas; this.world = world; this.cfg = cfg;
    this.x = 0; this.y = 0; this.z = 0; this.vy = 0;
    this.yaw = 0; this.pitch = 0.18; this.camDist = 3.2;
    this.camCurDist = 3.2; this.camSideSign = 1; this.camActualDist = 3.2;
    this.vx = 0; this.vz = 0; this.camSnap = true;
    this.face = 0; // body facing (turns toward the direction of movement); yaw is the camera
    this.keys = {}; this.crouch = false; this.walk = false;
    this.stamina = cfg.stamina.max; this.staminaAt = 0; this.sprinting = false;
    this.pf = 1; this.frozen = false; this.mode = 'play'; // play | spectate
    this.spectateMode = 'follow'; // follow | free
    this.spectateTarget = null;
    this.shake = 0; // panic camera shake, 0..1 (set every frame from the heartbeat level)
    this.catchShake = 0; // catch-moment shake, 0..1 (one-shot, decays over ~0.5 s)
    this.speed = 0; this.enabled = false;
    addEventListener('keydown', e => this.#key(e, true));
    addEventListener('keyup', e => this.#key(e, false));
    addEventListener('blur', () => { this.keys = {}; });
    this.sens = 0.0028;
    this.touch = { x: 0, y: 0, sprint: false, jump: false };
    this.touchSens = 0.0065;
    this.dragging = false;
    canvas.addEventListener('mousedown', e => {
      if (!this.enabled) return;
      this.dragging = true;
      if (e.button === 0) this.lock();
    });
    addEventListener('mouseup', () => { this.dragging = false; });
    addEventListener('mousemove', e => {
      try {
        if (!this.enabled || this.lookPaused) return;
        const locked = document.pointerLockElement === canvas;
        if (!locked) return;
        this.yaw += e.movementX * this.sens;
        this.pitch = Math.max(-1.047, Math.min(1.047, this.pitch + e.movementY * this.sens));
      } catch (err) { console.error('[input mousemove]', err); }
    });
    canvas.addEventListener('wheel', e => { this.camDist = Math.max(1.2, Math.min(4.0, this.camDist + e.deltaY * 0.004)); }, { passive: true });
  }

  lock() {
    const c = this.canvas;
    try { c.focus({ preventScroll: true }); } catch {}
    if (document.pointerLockElement === c) return;
    const onFail = () => { if (this.onLockFail) this.onLockFail(); };
    try {
      const p = c.requestPointerLock({ unadjustedMovement: true });
      if (p && p.catch) p.catch(() => { try { const q = c.requestPointerLock(); q && q.catch && q.catch(onFail); } catch { onFail(); } });
    } catch { try { c.requestPointerLock(); } catch { onFail(); } }
  }

  #key(e, down) {
    try {
      if (!this.enabled) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      this.keys[e.code] = down;
      if (down && !e.repeat) {
        if (e.code === 'KeyC' || e.code === 'ControlLeft') this.crouch = !this.crouch;
        if (e.code === 'KeyV') this.walk = !this.walk;
      }
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
    } catch (err) { console.error('[input key]', err); }
  }

  place(x, z, yaw) { this.x = x; this.z = z; this.y = 0; this.vy = 0; this.vx = this.vz = 0; this.camSnap = true; if (yaw != null) { this.yaw = yaw; this.face = yaw; } }

  // catch moment (see main.js catchFeel): a short shake for the Hunter and
  // the caught Hider only. It is a separate channel from the panic shake so
  // the frame loop's per-frame panic assignment never overwrites it.
  catchHit() { this.catchShake = 1; }

  update(dt) {
    // catch shake decays on its own (~0.5 s), in play and spectate modes
    if (this.catchShake > 0) this.catchShake = Math.max(0, this.catchShake - dt / 0.5);
    const K = this.keys, S = this.cfg.speed;
    const T = this.touch;
    const kf = (K.KeyW || K.ArrowUp ? 1 : 0) - (K.KeyS || K.ArrowDown ? 1 : 0);
    const ks = (K.KeyD || K.ArrowRight ? 1 : 0) - (K.KeyA || K.ArrowLeft ? 1 : 0);
    const f = Math.max(-1, Math.min(1, kf + T.y)), s = Math.max(-1, Math.min(1, ks + T.x));
    const stick = !kf && !ks ? Math.min(1, Math.hypot(T.x, T.y)) : 1; // analog stick: light push walks
    const moving = (f || s) && !this.frozen;
    if (this.mode === 'spectate') {
      if (this.spectateMode === 'follow' && this.spectateTarget) {
        this.x = this.spectateTarget.x;
        this.y = this.spectateTarget.y;
        this.z = this.spectateTarget.z;
        this.crouch = !!this.spectateTarget.crouch;
        return this.#camera(dt);
      }
      return this.#fly(dt, f, s);
    }

    const wantSprint = (K.ShiftLeft || K.ShiftRight || T.sprint) && moving && !this.crouch && f >= -0.2;
    this.sprinting = wantSprint && this.stamina > 1;
    let base = this.crouch ? S.crouch : this.sprinting ? S.sprint : (this.walk || stick < 0.55) ? S.walk : S.run;
    const eff = this.sprinting ? 1 - (1 - this.pf) * this.cfg.sprintPenaltyScale : this.pf;
    let speed = moving ? base * eff : 0;
    const now = performance.now();
    if (this.sprinting) { this.stamina = Math.max(0, this.stamina - this.cfg.stamina.drain * dt); this.staminaAt = now; }
    else if (now - this.staminaAt > this.cfg.stamina.regenDelay * 1000) this.stamina = Math.min(this.cfg.stamina.max, this.stamina + this.cfg.stamina.regen * dt);

    // accelerate toward the wanted velocity (smooth starts, stops and turns)
    let wx = 0, wz = 0;
    if (moving) {
      const L = Math.hypot(f, s) || 1, sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
      wx = (sy * f + cy * s) / L * speed; wz = (cy * f - sy * s) / L * speed;
      const want = Math.atan2(wx, wz);
      const diff = Math.atan2(Math.sin(want - this.face), Math.cos(want - this.face));
      this.face += diff * Math.min(1, dt * 10);
    }
    const acc = Math.min(1, dt * (moving ? 9 : 12));
    this.vx += (wx - this.vx) * acc; this.vz += (wz - this.vz) * acc;
    const prevX = this.x, prevZ = this.z;
    this.#move(this.vx * dt, this.vz * dt);
    const actualSpeed = dt > 0.001 ? Math.hypot(this.x - prevX, this.z - prevZ) / dt : 0;
    speed = Math.min(Math.hypot(this.vx, this.vz), actualSpeed);
    if (!moving && speed < 0.05) { this.vx = 0; this.vz = 0; speed = 0; }
    this.speed = speed;
    // jump & floor height (ground, staircase ramp, or 2nd floor)
    const floorY = this.world.floorHeight ? this.world.floorHeight(this.x, this.z, this.y) : 0;
    if (!this.frozen && (K.Space || T.jump) && this.y <= floorY + 0.05 && !this.crouch) this.vy = 5.2;
    T.jump = false;
    this.vy -= 16 * dt; this.y = Math.max(floorY, this.y + this.vy * dt);
    if (this.y <= floorY) { this.y = floorY; this.vy = Math.max(0, this.vy); }
    this.#camera(dt);
  }

  // Collision circle for the visible body: shoulders are ~0.25 m half-width
  // and a sprint stride puts a foot ~0.4 m ahead of the pelvis, so the
  // circle is 0.45 m. The World's clear() only samples 8 points on the
  // circle, which lets a building corner poke up to ~0.18 m through the gap
  // between two samples — so the player tests the circle itself, with 16
  // samples (worst-case corner reach ~0.35 m, still outside the body).
  #clearAt(x, z) {
    const W = this.world;
    if (!W.isLoaded(x, z)) { W.focus(x, z, 1); return true; }
    if (W.blocked(x, z, this.y)) return false;
    for (const r of [0.25, 0.45]) {
      for (let i = 0; i < 16; i++) {
        const a = i / 16 * 6.283185307;
        if (W.blocked(x + Math.cos(a) * r, z + Math.sin(a) * r, this.y)) return false;
      }
    }
    return true;
  }

  #move(dx, dz) {
    const W = this.world;
    const stuck = W.isLoaded(this.x, this.z) && W.blocked(this.x, this.z, this.y);
    // If somehow inside an obstacle, only allow steps that move to a non-blocked point (or out of it), never deeper through buildings
    const ok = stuck
      ? (x, z) => W.isLoaded(x, z) && !W.blocked(x, z, this.y)
      : (x, z) => this.#clearAt(x, z);
    let rx = dx, rz = dz;
    const step = 0.12;
    while (rx !== 0 || rz !== 0) {
      if (rx !== 0) {
        const sx = Math.max(-step, Math.min(step, rx));
        if (ok(this.x + sx, this.z)) { this.x += sx; rx -= sx; }
        else { this.vx = 0; rx = 0; }
      }
      if (rz !== 0) {
        const sz = Math.max(-step, Math.min(step, rz));
        if (ok(this.x, this.z + sz)) { this.z += sz; rz -= sz; }
        else { this.vz = 0; rz = 0; }
      }
    }
    // Safety push-out if still overlapping a wall edge
    if (W.isLoaded(this.x, this.z) && W.blocked(this.x, this.z, this.y)) {
      for (let rad = 0.3; rad <= 2.4; rad += 0.3) {
        let freed = false;
        for (let i = 0; i < 12; i++) {
          const a = i / 12 * 6.283185307;
          const nx = this.x + Math.cos(a) * rad, nz = this.z + Math.sin(a) * rad;
          if (this.#clearAt(nx, nz)) { this.x = nx; this.z = nz; freed = true; break; }
        }
        if (freed) break;
      }
    }
  }

  // Server correction (main.js 'corr'): the server is authoritative, so take
  // its position — but never leave the centre inside a wall the client can
  // see. If the corrected centre is inside a loaded building, step back
  // toward where we were until it is clear; if no step back is clear, take
  // the server position anyway (it wins) and the stuck-escape in #move lets
  // the player walk out next frame. The camera snaps with the player so it
  // doesn't lerp through the wall on the way. main.js should call this
  // instead of assigning ctl.x / ctl.z directly.
  applyCorrection(x, z) {
    const W = this.world;
    if (W.isLoaded(x, z) && !this.#clearAt(x, z)) {
      for (let t = 0.9; t >= 0; t -= 0.1) {
        const px = this.x + (x - this.x) * t, pz = this.z + (z - this.z) * t;
        if (this.#clearAt(px, pz)) { x = px; z = pz; break; }
      }
    }
    const cd = Math.hypot(x - this.x, z - this.z);
    if (cd < 0.25) return;
    if (cd < 2.5) {
      this.x += (x - this.x) * 0.45;
      this.z += (z - this.z) * 0.45;
      this.vx *= 0.5; this.vz *= 0.5;
    } else {
      this.x = x; this.z = z; this.vx = 0; this.vz = 0; this.camSnap = true;
    }
  }

  #fly(dt, f, s) {
    const K = this.keys, sp = (K.ShiftLeft || K.ShiftRight) ? 90 : 30;
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw), cp = Math.cos(this.pitch), sp2 = Math.sin(this.pitch);
    this.x += (sy * cp * f + cy * s) * sp * dt; this.z += (cy * cp * f - sy * s) * sp * dt;
    this.y = Math.max(3, Math.min(600, this.y - sp2 * f * sp * dt + ((K.Space ? 1 : 0) - (K.KeyC ? 1 : 0)) * sp * dt));
    const cam = this.world.camera;
    if (cam.rotationQuaternion) cam.rotationQuaternion = null;
    cam.upVector.set(0, 1, 0);
    cam.position.set(this.x, this.y, this.z); cam.rotation.set(this.pitch, this.yaw, 0);
    // catch shake also applies to the spectator (bird's-eye) camera, so an
    // eliminated victim still feels the catch moment briefly.
    if (this.catchShake > 0.01) {
      const t = performance.now() / 1000;
      cam.position.x += Math.sin(t * 47.3) * this.catchShake * 0.6;
      cam.position.y += Math.sin(t * 39.7 + 1.3) * this.catchShake * 0.4;
    }
  }

  #camBlocked(x, z) {
    const W = this.world, r = 0.30, cy = this.y + 0.5;
    if (W.blocked(x, z, cy)) return true;
    for (let i = 0; i < 8; i++) {
      const a = i / 8 * 6.283185307;
      if (W.blocked(x + Math.cos(a) * r, z + Math.sin(a) * r, cy)) return true;
    }
    return false;
  }

  #camera(dt) {
    const cam = this.world.camera;
    const baseDist = Math.max(1.2, Math.min(4.0, this.camDist));
    const tx = this.x, ty = this.y + (this.crouch ? 1.1 : 1.72), tz = this.z;
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const bx = -Math.sin(this.yaw) * cp, bz = -Math.cos(this.yaw) * cp;
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    // Flip shoulder offset smoothly if a wall is close on the right side
    const rightBlocked = this.#camBlocked(tx + rx * 0.55, tz + rz * 0.55);
    const leftBlocked = this.#camBlocked(tx - rx * 0.55, tz - rz * 0.55);
    const wantSide = rightBlocked && !leftBlocked ? -1 : 1;
    this.camSideSign += (wantSide - this.camSideSign) * Math.min(1, dt * 10);
    const sideX = rx * 0.42 * this.camSideSign, sideZ = rz * 0.42 * this.camSideSign;

    let targetDist = baseDist, hitAt = null;
    for (let t = 0.35; t <= baseDist; t += 0.15) {
      const s = Math.min(1, t / 3);
      if (this.#camBlocked(tx + bx * t + sideX * s, tz + bz * t + sideZ * s)) {
        hitAt = t;
        targetDist = Math.max(0.35, t - 0.30);
        break;
      }
    }
    // Smoothly pull in / ease out (faster pull-in to avoid wall clip, smooth ease-out)
    const rate = targetDist < this.camCurDist ? 22 : 10;
    this.camCurDist = this.camSnap ? targetDist : this.camCurDist + (targetDist - this.camCurDist) * Math.min(1, dt * rate);
    const d = this.camCurDist;
    const s = Math.min(1, d / 3);
    let px = tx + bx * d + sideX * s, pz = tz + bz * d + sideZ * s;
    if (this.#camBlocked(px, pz)) { px = tx + bx * d; pz = tz + bz * d; }
    if (this.#camBlocked(px, pz)) {
      // Try stepping sideways into the open alley/street before collapsing onto head pivot
      if (!this.#camBlocked(tx + sideX, tz + sideZ)) { px = tx + sideX; pz = tz + sideZ; }
      else if (!this.#camBlocked(tx - sideX, tz - sideZ)) { px = tx - sideX; pz = tz - sideZ; }
      else { px = tx; pz = tz; }
    }
    const py = Math.max(0.35, ty + sp * d + (d < 0.6 ? 0.25 : 0.08));
    this.camActualDist = Math.hypot(px - tx, py - ty, pz - tz);
    this.camDbg = { tx, ty, tz, px, py, pz, hitAt, d: +d.toFixed(2), side: +(this.camSideSign.toFixed(2)) };

    const k = this.camSnap || hitAt !== null ? 1 : 1 - Math.exp(-dt * 18);
    this.camSnap = false;
    if (cam.rotationQuaternion) cam.rotationQuaternion = null;
    cam.upVector.set(0, 1, 0);
    cam.position.set(cam.position.x + (px - cam.position.x) * k, cam.position.y + (py - cam.position.y) * k, cam.position.z + (pz - cam.position.z) * k);
    cam.rotation.set(this.pitch, this.yaw, 0);
    const sh = Math.max(this.shake, this.catchShake);
    if (sh > 0.01) {
      const t = performance.now() / 1000, a = sh * 0.09;
      cam.position.x += Math.sin(t * 47.3) * a;
      cam.position.y += Math.sin(t * 39.7 + 1.3) * a * 0.7;
      cam.position.z += Math.cos(t * 43.1 + 2.1) * a;
    }
  }
}
