// Touch controls for phones and tablets: floating joystick on the left, drag-to-look on the right,
// and action buttons (jump, crouch, sprint, map). Uses Pointer Events so several fingers work at once.
export const isTouch = () => matchMedia('(pointer: coarse)').matches || (matchMedia('(hover: none)').matches && ('ontouchstart' in window || navigator.maxTouchPoints > 0));

export class TouchControls {
  constructor(ctl, { onMap, onCatch }) {
    this.ctl = ctl; this.onMap = onMap; this.onCatch = onCatch;
    this.root = document.getElementById('touch');
    this.look = document.getElementById('tlook');
    this.joyZone = document.getElementById('tjoyzone');
    this.base = document.getElementById('tjoy');
    this.knob = this.base.firstElementChild;
    this.joyId = null; this.lookId = null; this.lx = 0; this.ly = 0;
    this.R = 52;

    this.joyZone.addEventListener('pointerdown', e => this.#joyStart(e));
    this.look.addEventListener('pointerdown', e => this.#lookStart(e));
    addEventListener('pointermove', e => this.#move(e), { passive: false });
    addEventListener('pointerup', e => this.#end(e));
    addEventListener('pointercancel', e => this.#end(e));
    addEventListener('blur', () => { this.#resetJoy(); this.lookId = null; });
    document.addEventListener('visibilitychange', () => { if (document.hidden) { this.#resetJoy(); this.lookId = null; } });

    const tap = (id, fn) => {
      const b = document.getElementById(id);
      b.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); fn(b); navigator.vibrate && navigator.vibrate(8); });
    };
    tap('tjump', () => { if (ctl.mode === 'spectate') ctl.y = Math.min(600, ctl.y + 20); else ctl.touch.jump = true; });
    tap('tcrouch', b => { if (ctl.mode === 'spectate') { ctl.y = Math.max(3, ctl.y - 20); return; } ctl.crouch = !ctl.crouch; b.classList.toggle('on', ctl.crouch); });
    tap('tsprint', b => { ctl.touch.sprint = !ctl.touch.sprint; b.classList.toggle('on', ctl.touch.sprint); });
    tap('tmap', () => onMap());
    tap('tcatch', () => onCatch && onCatch());
    // block browser gestures (pinch zoom, pull to refresh) while playing
    for (const el of [this.root, document.getElementById('c')]) el.addEventListener('touchmove', e => e.preventDefault(), { passive: false });
  }

  show(on) {
    this.root.hidden = !on;
    if (!on) this.#resetJoy();
  }

  // keep button states in step with the controller (stamina can switch sprint off)
  sync(isHunter) {
    document.getElementById('tcrouch').classList.toggle('on', this.ctl.crouch);
    if (this.ctl.touch.sprint && this.ctl.stamina <= 1) { this.ctl.touch.sprint = false; }
    document.getElementById('tsprint').classList.toggle('on', this.ctl.touch.sprint);
    const spec = this.ctl.mode === 'spectate';
    const freeSpec = spec && this.ctl.spectateMode === 'free';
    document.getElementById('tjump').hidden = spec && !freeSpec;
    document.getElementById('tcrouch').hidden = spec && !freeSpec;
    document.getElementById('tjump').textContent = freeSpec ? 'উপরে' : 'লাফ';
    document.getElementById('tcrouch').textContent = freeSpec ? 'নিচে' : 'বসা';
    const tc = document.getElementById('tcatch');
    if (tc) tc.hidden = spec || !isHunter;
  }

  #joyStart(e) {
    if (this.joyId !== null) return;
    e.preventDefault();
    try { this.joyZone.setPointerCapture(e.pointerId); } catch {}
    this.joyId = e.pointerId;
    const jx = Math.max(66, Math.min(window.innerWidth * 0.42, e.clientX));
    const jy = Math.max(110, Math.min(window.innerHeight - 74, e.clientY));
    this.jx = jx; this.jy = jy;
    this.base.style.left = `${jx}px`; this.base.style.top = `${jy}px`;
    this.base.classList.add('on');
  }

  #lookStart(e) {
    if (this.lookId !== null) return;
    e.preventDefault();
    try { this.look.setPointerCapture(e.pointerId); } catch {}
    this.lookId = e.pointerId; this.lx = e.clientX; this.ly = e.clientY;
  }

  #move(e) {
    if (e.pointerId === this.joyId) {
      e.preventDefault();
      let dx = e.clientX - this.jx, dy = e.clientY - this.jy;
      const L = Math.hypot(dx, dy);
      if (L > this.R) { dx *= this.R / L; dy *= this.R / L; }
      this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
      const m = Math.min(1, L / this.R);
      // small dead zone so a resting thumb does not drift
      const live = m < 0.12 ? 0 : 1;
      this.ctl.touch.x = (dx / this.R) * live;
      this.ctl.touch.y = (-dy / this.R) * live;
    } else if (e.pointerId === this.lookId) {
      e.preventDefault();
      const dx = e.clientX - this.lx, dy = e.clientY - this.ly;
      this.lx = e.clientX; this.ly = e.clientY;
      const s = this.ctl.touchSens;
      this.ctl.yaw += dx * s;
      this.ctl.pitch = Math.max(-0.5, Math.min(1.2, this.ctl.pitch + dy * s));
    }
  }

  #end(e) {
    if (e.pointerId === this.joyId) this.#resetJoy();
    if (e.pointerId === this.lookId) this.lookId = null;
  }

  #resetJoy() {
    this.joyId = null; this.ctl.touch.x = 0; this.ctl.touch.y = 0;
    this.knob.style.transform = ''; this.base.classList.remove('on');
  }
}
