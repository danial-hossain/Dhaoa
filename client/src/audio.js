// Synthesised audio: heartbeat for hiders, short cues for game events, and a
// looping ambient music pad. No audio files needed.
// ---------------------------------------------------------------- music
// A slow pad loop in A minor (Am – F – C – G), scheduled ahead with a timer
// so it costs nothing per frame. Lobby is calm (5 s chords, dark filter);
// in a match the chords move faster (3.2 s) and the filter opens a little
// with the heartbeat level (tension), so the music tightens as the Hunter
// closes in — but it always stays quiet under the game cues.
const CHORDS = [
  { n: [110, 130.81, 164.81], b: 55 },     // Am
  { n: [87.31, 110, 130.81], b: 43.65 },  // F
  { n: [130.81, 164.81, 196], b: 65.41 }, // C
  { n: [98, 123.47, 146.83], b: 49 },     // G
];

export class Sound {
  constructor() {
    this.ctx = null; this.nextBeat = 0; this.level = 0; this.onBeat = null;
    this.muted = false;
    this.musicVol = 1; // 0..1, music-bus volume only (heartbeat/cues/voice/steps unaffected)
    this.musicTimer = null; this.musicMode_ = null; this.musicChord = 0;
    this.musicNext = 0; this.musicTension_ = 0; this.musicFilter = null; this.musicGain = null;
    this.tension_ = null; // tense drone nodes (created lazily, killed by musicStop)
    // area ambience + footsteps (all synthesised, no files)
    this.amb = null; this.noiseBuf = null; this.stepAlt = 0;
  }

  unlock() {
    if (!this.ctx) {
      try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { this.ctx = null; }
      if (this.ctx) {
        this.master = this.ctx.createGain(); this.master.gain.value = this.muted ? 0 : 0.9; this.master.connect(this.ctx.destination);
        // music bus: pad notes -> lowpass filter -> music gain -> master
        this.musicFilter = this.ctx.createBiquadFilter(); this.musicFilter.type = 'lowpass'; this.musicFilter.frequency.value = 420; this.musicFilter.Q.value = 0.6;
        this.musicGain = this.ctx.createGain(); this.musicGain.gain.value = 0.55 * this.musicVol;
        this.musicFilter.connect(this.musicGain); this.musicGain.connect(this.master);
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  // Music volume only, 0..1 (100% = the original 0.55 bus level). Applies
  // live while music is playing; 0 silences the music but heartbeat, cues,
  // voice, ambience and footsteps keep going (unlike mute, which silences
  // everything). Safe to call before unlock() — the value is applied then.
  setMusicVol(v) {
    v = Math.max(0, Math.min(1, +v || 0));
    this.musicVol = v;
    if (this.ctx && this.musicGain) this.musicGain.gain.setTargetAtTime(0.55 * v, this.ctx.currentTime, 0.05);
  }

  // Mute everything (music + heartbeat + cues). Persists via the caller's
  // localStorage flag; the music scheduler is stopped while muted.
  setMuted(m) {
    this.muted = !!m;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.9, this.ctx.currentTime, 0.05);
    if (this.muted) this.musicStop();
  }

  musicStart(mode) {
    if (!this.ctx) return;
    this.musicMode_ = mode || 'lobby';
    if (this.musicTimer) return;
    this.musicChord = 0;
    this.musicNext = this.ctx.currentTime + 0.1;
    this.musicTimer = setInterval(() => this._musicTick(), 400);
    this._musicTick();
  }

  musicMode(mode) {
    if (!this.ctx || this.musicMode_ === mode) return;
    this.musicMode_ = mode;
  }

  // 0..1 (the heartbeat level, or zone tension from the caller). Opens the
  // pad filter a little as the Hunter closes in, and fades in a low tense
  // drone under the pad — the drone lives on the music bus (through the
  // same filter/gain), so the music slider and mute control it, and it
  // stops with musicStop(). Cheap: only touches nodes when it moved.
  musicTension(level) {
    if (!this.musicFilter || !this.ctx) return;
    level = Math.max(0, Math.min(1, level || 0));
    if (Math.abs(level - this.musicTension_) < 0.03) return;
    this.musicTension_ = level;
    this.musicFilter.frequency.setTargetAtTime(380 + 1400 * level, this.ctx.currentTime, 0.5);
    // tense drone: two detuned low saws through a dark lowpass, gain follows
    // tension. Only in a match; created lazily, killed by musicStop().
    if (this.musicMode_ === 'match') {
      if (level > 0.02 && !this.tension_) {
        const c = this.ctx;
        const g = c.createGain(); g.gain.value = 0;
        const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 160; f.Q.value = 0.8;
        const o1 = c.createOscillator(), o2 = c.createOscillator();
        o1.type = 'sawtooth'; o1.frequency.value = 55; o2.type = 'sawtooth'; o2.frequency.value = 55.7;
        // slow breathing swell on the drone gain
        const lfo = c.createOscillator(), lg = c.createGain();
        lfo.type = 'sine'; lfo.frequency.value = 0.45; lg.gain.value = 0.02;
        lfo.connect(lg); lg.connect(g.gain);
        o1.connect(f); o2.connect(f); f.connect(g); g.connect(this.musicFilter);
        o1.start(); o2.start(); lfo.start();
        this.tension_ = { o1, o2, lfo, g };
      }
      if (this.tension_) this.tension_.g.gain.setTargetAtTime(0.085 * level, this.ctx.currentTime, 0.6);
    } else if (this.tension_) this._tensionStop();
  }

  _tensionStop() {
    if (!this.tension_) return;
    for (const o of [this.tension_.o1, this.tension_.o2, this.tension_.lfo]) { try { o.stop(); o.disconnect(); } catch {} }
    try { this.tension_.g.disconnect(); } catch {}
    this.tension_ = null;
  }

  musicStop() {
    if (this.musicTimer) { clearInterval(this.musicTimer); this.musicTimer = null; }
    this.musicMode_ = null;
    this._tensionStop();
  }

  _musicTick() {
    if (!this.ctx || !this.musicMode_) return;
    const dur = this.musicMode_ === 'match' ? 3.2 : 5;
    const atk = this.musicMode_ === 'match' ? 0.7 : 1.4;
    while (this.musicNext < this.ctx.currentTime + 1.5) {
      const c = CHORDS[this.musicChord % CHORDS.length];
      for (const f of c.n) this._padNote(this.musicNext, f, 'triangle', 0.055, dur, atk);
      this._padNote(this.musicNext, c.b, 'sine', 0.06, dur, atk);
      this.musicNext += dur;
      this.musicChord++;
    }
  }

  _padNote(t, freq, type, vol, dur, atk) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + atk);
    g.gain.setValueAtTime(vol, t + Math.max(atk, dur - 0.6));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 1.2);
    o.connect(g); g.connect(this.musicFilter);
    o.start(t); o.stop(t + dur + 1.4);
  }

  // ------------------------------------------------------------ ambience
  // Area-wise ambient beds: traffic hum near main roads, market murmur
  // near bazaars/tea stalls, water shimmer near ponds/rivers, birdsong
  // near trees/parks, plus a faint wind bed everywhere. All synthesised
  // from looped noise through filters — no audio files. Gains crossfade
  // smoothly via ambientSet(); the whole bus goes through the master
  // gain, so the mute button silences it. Skipped on low quality by the
  // caller (it costs a few nodes + one 700 ms timer).
  _noiseBuf() {
    if (!this.noiseBuf) {
      const len = this.ctx.sampleRate * 2, buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.noiseBuf = buf;
    }
    return this.noiseBuf;
  }

  _noiseSrc() { const s = this.ctx.createBufferSource(); s.buffer = this._noiseBuf(); s.loop = true; return s; }

  // slow random swell on a gain param (passing vehicles, crowd waves)
  _swell(param, depth, rateHz) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sine'; o.frequency.value = rateHz; g.gain.value = depth;
    o.connect(g); g.connect(param); o.start();
    return o;
  }

  ambientStart() {
    if (!this.ctx || this.amb) return;
    const c = this.ctx;
    const bed = (type, freq, q, vol) => {
      const s = this._noiseSrc(), f = c.createBiquadFilter(), g = c.createGain();
      f.type = type; f.frequency.value = freq; f.Q.value = q; g.gain.value = 0;
      s.connect(f); f.connect(g); g.connect(this.master); s.start();
      return { s, g, vol };
    };
    const traffic = bed('lowpass', 320, 0.7, 0.16);
    const wind = bed('bandpass', 480, 0.4, 0.05);
    const market = bed('bandpass', 700, 0.7, 0.10);
    const water = bed('bandpass', 1400, 0.5, 0.08);
    const lfos = [
      this._swell(traffic.g.gain, 0.04, 0.07),
      this._swell(market.g.gain, 0.03, 0.11),
      this._swell(water.g.gain, 0.02, 0.05),
    ];
    wind.g.gain.value = wind.vol * 0.5; // wind bed is always faintly there
    this.amb = { traffic, wind, market, water, birds: 0, lfos, timer: setInterval(() => this._ambTick(), 700) };
  }

  // zone mix, every value 0..1 (see ZoneSampler.sample). Called ~2x/s;
  // setTargetAtTime crossfades so moving between areas never clicks.
  ambientSet(m) {
    if (!this.amb || !this.ctx) return;
    const t = this.ctx.currentTime;
    const set = (bed, v) => bed.g.gain.setTargetAtTime(Math.max(0, v) * bed.vol, t, 0.8);
    set(this.amb.traffic, m.traffic || 0);
    set(this.amb.market, m.market || 0);
    set(this.amb.water, m.water || 0);
    set(this.amb.wind, 0.5 + 0.5 * (1 - Math.max(m.traffic || 0, m.market || 0, m.water || 0, m.birds || 0)));
    this.amb.birds = m.birds || 0;
  }

  _ambTick() {
    if (!this.amb) return;
    if (this.amb.birds > 0.05 && Math.random() < 0.55) this._chirp(0.04 + 0.09 * this.amb.birds);
  }

  // one birdsong phrase: 2-4 quick descending sine blips at random pitch
  _chirp(vol) {
    const c = this.ctx;
    let t = c.currentTime + 0.05;
    const n = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const o = c.createOscillator(), g = c.createGain();
      const f0 = 2200 + Math.random() * 1400;
      o.type = 'sine'; o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(f0 * 0.7, t + 0.09);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
      o.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.12);
      t += 0.11 + Math.random() * 0.05;
    }
  }

  ambientStop() {
    if (!this.amb) return;
    clearInterval(this.amb.timer);
    for (const b of [this.amb.traffic, this.amb.wind, this.amb.market, this.amb.water]) { try { b.s.stop(); b.s.disconnect(); b.g.disconnect(); } catch {} }
    for (const o of this.amb.lfos) { try { o.stop(); o.disconnect(); } catch {} }
    this.amb = null;
  }

  // ------------------------------------------------------------ footsteps
  // One footstep: a soft low body thud + a dull lowpassed scuff — never a
  // bright tap or click. kind: 'walk' | 'run' | 'sprint' | 'crouch' |
  // 'hunter' (heavier + lower). vol is the caller's distance/cadence gain
  // (0 = silent). Feet alternate and every step varies a little in pitch,
  // weight and scuff, so it never sounds mechanical. Grass is softer and
  // duller than road. Peaks stay well under the heartbeat/music so steps
  // sit in the mix instead of shouting over it.
  step(kind, surface, vol) {
    if (!this.ctx || !vol || vol <= 0.01) return;
    const c = this.ctx, t = c.currentTime;
    this.stepAlt = (this.stepAlt + 1) % 2;
    const hunter = kind === 'hunter', crouch = kind === 'crouch';
    const run = kind === 'run' || kind === 'sprint';
    const grass = surface === 'grass';
    const j = () => 1 + (Math.random() * 2 - 1) * 0.07; // ±7% per-step wobble
    // body: low sine falling in pitch, gentle (linear) attack so there is no click
    const f0 = (hunter ? 55 : crouch ? 60 : run ? 74 : 68) * j();
    const atk = run ? 0.012 : 0.018, dur = crouch ? 0.19 : run ? 0.12 : 0.15;
    const bodyPeak = vol * (hunter ? 0.6 : crouch ? 0.3 : run ? 0.55 : 0.5) * (grass ? 0.8 : 1) * (0.9 + Math.random() * 0.2);
    const o = c.createOscillator(), g = c.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(30, f0 * 0.62), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(bodyPeak, t + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur + 0.02);
    // scuff: noise through a LOWPASS (a dull shuffle, not a tap)
    const s = c.createBufferSource(); s.buffer = this._noiseBuf();
    const f = c.createBiquadFilter(); f.type = 'lowpass';
    f.frequency.value = (grass ? 260 : 380) * j() * (this.stepAlt ? 1.08 : 0.94);
    f.Q.value = 0.4;
    const g2 = c.createGain();
    const scuffPeak = vol * (crouch ? 0.06 : grass ? 0.09 : run ? 0.2 : 0.16) * (0.9 + Math.random() * 0.2);
    g2.gain.setValueAtTime(0.0001, t);
    g2.gain.linearRampToValueAtTime(scuffPeak, t + 0.01);
    g2.gain.exponentialRampToValueAtTime(0.0001, t + dur * 0.85);
    s.connect(f); f.connect(g2); g2.connect(this.master);
    s.start(t); s.stop(t + dur);
  }

  thump(t, freq, gain) {
    if (!this.ctx) return;
    const c = this.ctx, o = c.createOscillator(), g = c.createGain(), f = c.createBiquadFilter();
    o.type = 'sine'; o.frequency.setValueAtTime(freq * 1.6, t); o.frequency.exponentialRampToValueAtTime(freq, t + 0.08);
    f.type = 'lowpass'; f.frequency.value = 180;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    o.connect(f); f.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.25);
  }

  // level 0..1 (0 = silent). Call every frame.
  heartbeat(level) {
    this.level = level;
    if (!this.ctx || level < 0.02) { this.nextBeat = 0; return; }
    const t = this.ctx.currentTime;
    if (this.nextBeat < t) this.nextBeat = t + 0.05;
    if (this.nextBeat - t < 0.1) {
      const bpm = 58 + 112 * level, period = 60 / bpm, vol = 0.12 + 0.88 * level;
      this.thump(this.nextBeat, 52, vol);
      this.thump(this.nextBeat + period * 0.3, 46, vol * 0.7);
      const at = this.nextBeat;
      setTimeout(() => this.onBeat && this.onBeat(this.level), Math.max(0, (at - t) * 1000));
      this.nextBeat += period;
    }
  }

  tone(freqs, dur = 0.12, type = 'triangle', vol = 0.25) {
    if (!this.ctx) return;
    let t = this.ctx.currentTime;
    for (const f of freqs) {
      const o = this.ctx.createOscillator(), g = this.ctx.createGain();
      o.type = type; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur + 0.02);
      t += dur * 0.8;
    }
  }

  // schedule a short sequence of notes: steps = [[freq, dur, vol, type, gap]]
  // gap = silence after this note before the next starts (default 0). All
  // through the master gain (SFX path): master mute silences them, the
  // music slider does not touch them.
  _seq(steps) {
    if (!this.ctx) return;
    let t = this.ctx.currentTime;
    for (const [f, d, v, type, gap] of steps) {
      const o = this.ctx.createOscillator(), g = this.ctx.createGain();
      o.type = type || 'triangle'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g); g.connect(this.master); o.start(t); o.stop(t + d + 0.02);
      t += d + (gap || 0);
    }
  }

  cue(kind) {
    switch (kind) {
      case 'infect': return this.tone([220, 165, 110], 0.18, 'sawtooth', 0.2);
      case 'elim': return this.tone([330, 196], 0.2, 'square', 0.15);
      case 'capture': return this.tone([523, 784], 0.1, 'triangle', 0.25);
      case 'zone': return this.tone([880, 0, 880, 0, 880], 0.09, 'square', 0.12);
      case 'phase': return this.tone([392, 523, 659], 0.12, 'triangle', 0.2);
      case 'win': return this.tone([523, 659, 784, 1046, 1318], 0.16, 'triangle', 0.25);
      case 'lose': return this.tone([392, 330, 262, 196], 0.22, 'triangle', 0.22);
      case 'countdown': // hunt starts: 3 short beeps + a higher go beep
        return this._seq([[880, 0.09, 0.2, 'triangle', 0.13], [880, 0.09, 0.2, 'triangle', 0.13], [880, 0.09, 0.2, 'triangle', 0.13], [1318, 0.28, 0.25, 'triangle', 0]]);
      case 'alarm': // zone starts shrinking: two-tone siren, quiet
        return this._seq([[660, 0.16, 0.1, 'square', 0.05], [520, 0.16, 0.1, 'square', 0.05], [660, 0.16, 0.1, 'square', 0.05], [520, 0.16, 0.1, 'square', 0]]);
      case 'sting': { // capture/convert sting: rising arpeggio + low punch
        if (!this.ctx) return;
        this.thump(this.ctx.currentTime, 75, 0.7);
        return this._seq([[392, 0.1, 0.2, 'triangle', 0], [523, 0.1, 0.2, 'triangle', 0], [659, 0.1, 0.2, 'triangle', 0], [784, 0.18, 0.22, 'triangle', 0]]);
      }
      case 'click': // UI button tap: one very short, very quiet blip
        return this._seq([[1400, 0.035, 0.06, 'triangle', 0]]);
      case 'jump': { // soft whoosh up: noise through a rising bandpass
        if (!this.ctx) return;
        const c = this.ctx, t = c.currentTime;
        const s = c.createBufferSource(); s.buffer = this._noiseBuf();
        const f = c.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 0.8;
        f.frequency.setValueAtTime(380, t); f.frequency.exponentialRampToValueAtTime(950, t + 0.16);
        const g = c.createGain();
        g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.09, t + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
        s.connect(f); f.connect(g); g.connect(this.master); s.start(t); s.stop(t + 0.2);
        return;
      }
      case 'land': { if (!this.ctx) return; this.thump(this.ctx.currentTime, 58, 0.55); return; }
      case 'hurt': return this.tone([140], 0.08, 'square', 0.12);
      case 'hit': { // catch impact: a low punch thump + a short click (synthesised, no file)
        if (!this.ctx) return;
        const t = this.ctx.currentTime;
        this.thump(t, 75, 0.9); this.thump(t + 0.06, 52, 0.6);
        return this.tone([190], 0.06, 'square', 0.15);
      }
    }
  }
}
