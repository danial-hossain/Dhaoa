// Local player: keyboard/mouse input, movement with stamina and proximity slowdown, third-person camera.
export class Controller {
  constructor(canvas, world, cfg) {
    this.canvas = canvas; this.world = world; this.cfg = cfg;
    this.x = 0; this.y = 0; this.z = 0; this.vy = 0;
    this.yaw = 0; this.pitch = 0.18; this.camDist = 4.2;
    this.face = 0; // body facing (turns toward the direction of movement); yaw is the camera
    this.keys = {}; this.crouch = false; this.walk = false;
    this.stamina = cfg.stamina.max; this.staminaAt = 0; this.sprinting = false;
    this.pf = 1; this.frozen = false; this.mode = 'play'; // play | spectate
    this.speed = 0; this.enabled = false;
    addEventListener('keydown', e => this.#key(e, true));
    addEventListener('keyup', e => this.#key(e, false));
    addEventListener('blur', () => { this.keys = {}; });
    canvas.addEventListener('mousedown', () => {
      if (!this.enabled) return;
      if (document.pointerLockElement !== canvas) { try { const p = canvas.requestPointerLock(); p && p.catch && p.catch(() => {}); } catch {} }
    });
    addEventListener('mousemove', e => {
      if (!this.enabled || document.pointerLockElement !== canvas) return;
      this.yaw += e.movementX * 0.0028;
      this.pitch = Math.max(-0.5, Math.min(1.2, this.pitch + e.movementY * 0.0028));
    });
    canvas.addEventListener('wheel', e => { this.camDist = Math.max(1.8, Math.min(9, this.camDist + e.deltaY * 0.004)); }, { passive: true });
  }

  #key(e, down) {
    if (!this.enabled) return;
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    this.keys[e.code] = down;
    if (down && !e.repeat) {
      if (e.code === 'KeyC' || e.code === 'ControlLeft') this.crouch = !this.crouch;
      if (e.code === 'KeyV') this.walk = !this.walk;
    }
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  }

  place(x, z, yaw) { this.x = x; this.z = z; this.y = 0; this.vy = 0; if (yaw != null) { this.yaw = yaw; this.face = yaw; } }

  update(dt) {
    const K = this.keys, S = this.cfg.speed;
    const f = (K.KeyW || K.ArrowUp ? 1 : 0) - (K.KeyS || K.ArrowDown ? 1 : 0);
    const s = (K.KeyD || K.ArrowRight ? 1 : 0) - (K.KeyA || K.ArrowLeft ? 1 : 0);
    const moving = (f || s) && !this.frozen;
    if (this.mode === 'spectate') return this.#fly(dt, f, s);

    const wantSprint = (K.ShiftLeft || K.ShiftRight) && moving && !this.crouch && f >= 0;
    this.sprinting = wantSprint && this.stamina > 1;
    let base = this.crouch ? S.crouch : this.sprinting ? S.sprint : this.walk ? S.walk : S.run;
    const eff = this.sprinting ? 1 - (1 - this.pf) * this.cfg.sprintPenaltyScale : this.pf;
    const speed = moving ? base * eff : 0;
    const now = performance.now();
    if (this.sprinting) { this.stamina = Math.max(0, this.stamina - this.cfg.stamina.drain * dt); this.staminaAt = now; }
    else if (now - this.staminaAt > this.cfg.stamina.regenDelay * 1000) this.stamina = Math.min(this.cfg.stamina.max, this.stamina + this.cfg.stamina.regen * dt);

    if (moving) {
      const L = Math.hypot(f, s) || 1, sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
      const dx = (sy * f + cy * s) / L * speed * dt, dz = (cy * f - sy * s) / L * speed * dt;
      // turn the body smoothly toward the movement direction (A/D/S turn the character)
      const want = Math.atan2(dx, dz);
      let diff = Math.atan2(Math.sin(want - this.face), Math.cos(want - this.face));
      const turn = Math.min(1, dt * 12);
      this.face += diff * turn;
      const r = 0.4, W = this.world;
      if (W.clear(this.x + dx, this.z, r)) this.x += dx;
      if (W.clear(this.x, this.z + dz, r)) this.z += dz;
    }
    this.speed = speed;
    // jump
    if (!this.frozen && (K.Space) && this.y <= 0.001 && !this.crouch) this.vy = 5.2;
    this.vy -= 16 * dt; this.y = Math.max(0, this.y + this.vy * dt); if (this.y === 0) this.vy = Math.max(0, this.vy);
    this.#camera();
  }

  #fly(dt, f, s) {
    const K = this.keys, sp = (K.ShiftLeft || K.ShiftRight) ? 90 : 30;
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw), cp = Math.cos(this.pitch), sp2 = Math.sin(this.pitch);
    this.x += (sy * cp * f + cy * s) * sp * dt; this.z += (cy * cp * f - sy * s) * sp * dt;
    this.y = Math.max(3, Math.min(600, this.y - sp2 * f * sp * dt + ((K.Space ? 1 : 0) - (K.KeyC ? 1 : 0)) * sp * dt));
    const cam = this.world.camera;
    cam.position.set(this.x, this.y, this.z); cam.rotation.set(this.pitch, this.yaw, 0);
  }

  #camera() {
    const cam = this.world.camera;
    const tx = this.x, ty = this.y + (this.crouch ? 1.15 : 1.6), tz = this.z;
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const bx = -Math.sin(this.yaw) * cp, bz = -Math.cos(this.yaw) * cp;
    let d = this.camDist;
    // pull the camera in front of walls between it and the player
    for (let t = 0.6; t <= this.camDist; t += 0.25) {
      if (this.world.blocked(tx + bx * t, tz + bz * t)) { d = Math.max(0.5, t - 0.35); break; }
    }
    const sideX = Math.cos(this.yaw) * 0.45, sideZ = -Math.sin(this.yaw) * 0.45;
    cam.position.set(tx + bx * d + sideX * Math.min(1, d / 3), Math.max(0.4, ty + sp * d + 0.25), tz + bz * d + sideZ * Math.min(1, d / 3));
    cam.rotation.set(this.pitch, this.yaw, 0);
  }
}
