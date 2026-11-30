// PUBG-style character creator: option chips and colour swatches on one side, a live 3D preview
// (its own small Babylon engine, drag to turn) on the other. Saves the look and hands it back.
import { Engine, Scene, ArcRotateCamera, HemisphericLight, DirectionalLight, Vector3, Color3, Color4, MeshBuilder, StandardMaterial, CubeTexture } from '@babylonjs/core';
import { CharacterLib } from './characters.js';
import { OPTIONS, randomLook, defaultLook, sanitizeLook, isOldDefaultLook, isPrevDefaultLook } from './lookdata.js';

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class Creator {
  constructor({ onSave }) {
    this.onSave = onSave;
    this.el = document.getElementById('creator');
    this.optsEl = document.getElementById('cropts');
    this.canvas = document.getElementById('crc');
    this.look = defaultLook();
    this.engine = null;
    document.getElementById('crrnd').onclick = () => { this.look = randomLook(); this.#render(); this.#rebuild(); };
    document.getElementById('crcancel').onclick = () => this.close();
    document.getElementById('crsave').onclick = () => { this.onSave(sanitizeLook(this.look)); this.close(); };
    this.optsEl.addEventListener('click', e => {
      const b = e.target.closest('[data-k]'); if (!b) return;
      const k = b.dataset.k;
      // "ডিফল্ট" (PUBG) chips: reset just this row to the PUBG default
      // (small fitted top / short fitted bottoms) without touching the rest
      // of the look — the user asked for an explicit default option in both
      // clothing rows, not just the hidden migration.
      if (k === 'topdef') { this.look.top = defaultLook(this.look.g).top; this.#render(); this.#rebuild(); return; }
      if (k === 'botdef') { this.look.bot = defaultLook(this.look.g).bot; this.#render(); this.#rebuild(); return; }
      const v = Number(b.dataset.v);
      this.look[k] = v;
      if (k === 'g') { this.look.hair = 0; if (v === 1) { this.look.beard = 0; this.look.hat = 0; } else if (this.look.bot >= OPTIONS.bot.m.length) this.look.bot = 1; }
      this.#render();
      // colour-only changes (round 5, lag fix): re-paint in place instead
      // of a full rebuild — the body paint is ~4 ms and the garment /
      // hair colours update directly, so a swatch tap feels instant
      // instead of blocking the preview for ~50–120 ms. Anything else
      // (garment / hair / face / gender) changes the meshes, so rebuild.
      if (k === 'tc' || k === 'bc' || k === 'skin' || k === 'hc' || k === 'shoe') {
        if (this.inst && this.inst.repaint && this.inst.repaint({ ...this.look })) return;
        this.#rebuild(); return;
      }
      this.#rebuild();
    });
    addEventListener('keydown', e => { if (e.key === 'Escape' && !this.el.hidden) this.close(); });
  }

  // Background warm-up, called once after the lobby shows: build the
  // preview engine and load the animation source (characters.json + xbot,
  // ~3 MB) now, so opening the creator later only waits for the male/female
  // base model instead of everything at once. Also fetches the two creator
  // base models so the browser cache is warm. Never throws, never blocks.
  async warmup() {
    if (this._warmed) return;
    this._warmed = true;
    try {
      this.#ensureEngine();
      await this.lib.load();
      const cr = this.lib.manifest?.creator || {};
      const files = [...new Set([cr.f, cr.m].map(id => this.lib.manifest.characters.find(c => c.id === id)?.file).filter(Boolean))];
      for (const f of files) {
        const url = /^https?:\/\//.test(f) ? f : 'characters/' + f;
        fetch(url, { mode: 'cors' }).catch(() => {});
      }
    } catch {}
  }

  open(look) {
    let l = sanitizeLook(look) || defaultLook();
    // Safety net for the round-4 migration: if the creator is ever opened
    // with the retired pre-PUBG full dress (female, grey টি-শার্ট + green
    // সালোয়ার), open on the PUBG default instead. Round 7 retires the
    // round-5 vest default the same way (lookV '3'): a saved vest+shorts
    // look becomes bra + underwear (female) / bare chest + shorts (male).
    try { if ((isOldDefaultLook(l) || isPrevDefaultLook(l)) && localStorage.getItem('dhaoa.lookV') !== '3') l = defaultLook(); } catch {}
    this.look = { ...l };
    this.el.hidden = false;
    this.#render();
    this.#ensureEngine();
    this.engine.resize();
    this.engine.runRenderLoop(() => this.scene.render());
    this.#rebuild();
  }

  close() {
    this.el.hidden = true;
    if (this.engine) this.engine.stopRenderLoop();
  }

  #ensureEngine() {
    if (this.engine) return;
    const engine = this.engine = new Engine(this.canvas, true, { alpha: true }, true);
    engine.setHardwareScalingLevel(1 / Math.min(devicePixelRatio || 1, 2));
    const scene = this.scene = new Scene(engine);
    scene.clearColor = new Color4(0, 0, 0, 0);
    try { scene.environmentTexture = CubeTexture.CreateFromPrefilteredData('env/outdoor.env', scene); scene.environmentIntensity = 0.6; } catch {}
    const cam = new ArcRotateCamera("cc", Math.PI / 2, 1.47, 3.3, new Vector3(0, 0.98, 0), scene);
    cam.lowerRadiusLimit = 1.4; cam.upperRadiusLimit = 4.5; cam.lowerBetaLimit = 0.9; cam.upperBetaLimit = 1.65;
    cam.wheelPrecision = 60; cam.pinchPrecision = 120; cam.panningSensibility = 0;
    cam.attachControl(this.canvas, true);
    cam.useAutoRotationBehavior = true; cam.autoRotationBehavior.idleRotationSpeed = 0.35; cam.autoRotationBehavior.idleRotationWaitTime = 2500;
    const h = new HemisphericLight('h', new Vector3(0, 1, 0), scene); h.intensity = 0.55; h.groundColor = new Color3(0.3, 0.28, 0.26);
    const d = new DirectionalLight('d', new Vector3(-0.4, -0.7, -0.6), scene); d.intensity = 1.1; d.diffuse = new Color3(1, 0.93, 0.82);
    // fill from the camera side: without it the side facing away from the key
    // light falls into shadow and the picked colours read grey/olive as the
    // preview auto-rotates (that is how the beige kameez photographed grey).
    const f2 = new DirectionalLight('f', new Vector3(0.5, -0.2, 0.8), scene); f2.intensity = 0.55; f2.diffuse = new Color3(0.95, 0.97, 1);
    const disc = MeshBuilder.CreateDisc('pad', { radius: 0.75, tessellation: 48 }, scene);
    disc.rotation.x = Math.PI / 2; disc.position.y = 0.1;
    const dm = new StandardMaterial('padm', scene); dm.diffuseColor = new Color3(0.9, 0.75, 0.3); dm.emissiveColor = new Color3(0.25, 0.18, 0.05); dm.alpha = 0.55; disc.material = dm;
    this.lib = new CharacterLib(scene);
    scene.onBeforeRenderObservable.add(() => { if (this.inst) this.inst.animate(0, false, engine.getDeltaTime() / 1000); });
    addEventListener('resize', () => { if (!this.el.hidden) engine.resize(); });
  }

  #rebuild() {
    clearTimeout(this.t);
    this.t = setTimeout(async () => {
      const gen = (this.gen = (this.gen || 0) + 1);
      document.getElementById('crload').hidden = false;
      document.getElementById('crerr').hidden = true;
      try {
        // preview mode: only the idle clip is retargeted (see characters.js
        // create) — a rebuild is ~30 ms instead of ~90 ms, so clicks feel instant.
        // isStale (round 5): a newer tap bails the superseded create out
        // before the expensive work, instead of queueing several ~100 ms
        // creates back-to-back while the user taps through the chips.
        const inst = await this.lib.create('xbot', 'preview' + gen, { ...this.look }, { preview: true, isStale: () => gen !== this.gen });
        if (!inst) return; // superseded — the newer rebuild owns the preview now
        if (gen !== this.gen) { inst.dispose(); return; }
        if (this.inst) this.inst.dispose();
        for (const n of this.scene.transformNodes.slice()) {
          if (n !== inst.root && n.name.startsWith('char_preview')) try { n.dispose(false, true); } catch {}
        }
        this.inst = inst;
      } catch (e) {
        // never leave a blank disc with no explanation: show the error and
        // keep any previous figure (if one was built before) on screen.
        console.warn('preview failed', e);
        document.getElementById('crerr').hidden = false;
      }
      document.getElementById('crload').hidden = true;
    }, 90);
  }

  #render() {
    const L = this.look, g = L.g ? 'f' : 'm', def = defaultLook(L.g);
    const chips = (k, labels) => `<div class="chips">${labels.map((t, i) => `<button type="button" class="chip" data-k="${k}" data-v="${i}" aria-pressed="${L[k] === i}">${esc(t)}</button>`).join('')}</div>`;
    const sw = (k, cols) => `<div class="sw">${cols.map((c, i) => `<button type="button" class="swatch" data-k="${k}" data-v="${i}" aria-pressed="${L[k] === i}" style="--c:${c}" aria-label="রং ${i + 1}"></button>`).join('')}</div>`;
    // the explicit PUBG "ডিফল্ট" option for each clothing row: tapping it
    // restores just that row to the PUBG default (vest / shorts), so the
    // user can always get back to the default look with one tap.
    // (round 8) it is an ACTION, not a state, so it never shows pressed:
    // when the current selection already is the default, the option chip
    // itself is pressed, and the old aria-pressed="cur === dflt" lit up
    // BOTH chips in gold at once, which read as a UI state bug.
    const defChip = (k, cur, dflt) => `<button type="button" class="chip" data-k="${k}" data-v="0" aria-pressed="false">ডিফল্ট</button>`;
    const hijab = L.g === 1 && L.hair === 5;
    const rows = [
      ['লিঙ্গ', chips('g', OPTIONS.g)],
      ['মুখের গড়ন', chips('face', OPTIONS.face)],
      ['গায়ের রং', sw('skin', OPTIONS.skin)],
      [L.g ? 'চুল / হিজাব' : 'চুল', chips('hair', OPTIONS.hair[g])],
      hijab ? null : ['চুলের রং', sw('hc', OPTIONS.hc)],
      L.g ? null : ['দাড়ি-গোঁফ', chips('beard', OPTIONS.beard)],
      L.g ? null : ['টুপি', chips('hat', OPTIONS.hat)],
      ['উপরের পোশাক', chips('top', OPTIONS.top[g]) + defChip('topdef', L.top, def.top) + sw('tc', OPTIONS.cloth)],
      ['নিচের পোশাক', chips('bot', OPTIONS.bot[g]) + defChip('botdef', L.bot, def.bot) + sw('bc', OPTIONS.cloth)],
      ['জুতা', sw('shoe', OPTIONS.shoe)],
    ].filter(Boolean);
    this.optsEl.innerHTML = rows.map(([t, h]) => `<div class="crrow"><span class="lbl">${t}</span>${h}</div>`).join('');
  }
}

// short Bangla description of a look, e.g. "পুরুষ · পাঞ্জাবি · লুঙ্গি"
export function describeLook(l) {
  if (!l) return '';
  const g = l.g ? 'f' : 'm';
  return [OPTIONS.g[l.g], OPTIONS.top[g][l.top], OPTIONS.bot[g][l.bot]].filter(Boolean).join(' · ');
}
