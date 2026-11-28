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
    this.musicTimer = null; this.musicMode_ = null; this.musicChord = 0;
    this.musicNext = 0; this.musicTension_ = 0; this.musicFilter = null; this.musicGain = null;
  }

  unlock() {
    if (!this.ctx) {
      try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { this.ctx = null; }
      if (this.ctx) {
        this.master = this.ctx.createGain(); this.master.gain.value = this.muted ? 0 : 0.9; this.master.connect(this.ctx.destination);
        // music bus: pad notes -> lowpass filter -> music gain -> master
        this.musicFilter = this.ctx.createBiquadFilter(); this.musicFilter.type = 'lowpass'; this.musicFilter.frequency.value = 420; this.musicFilter.Q.value = 0.6;
        this.musicGain = this.ctx.createGain(); this.musicGain.gain.value = 0.55;
        this.musicFilter.connect(this.musicGain); this.musicGain.connect(this.master);
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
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

  // 0..1 (the heartbeat level). Opens the pad filter a little as the
  // Hunter closes in. Cheap: only touches the filter when it moved.
  musicTension(level) {
    if (!this.musicFilter || !this.ctx) return;
    level = Math.max(0, Math.min(1, level || 0));
    if (Math.abs(level - this.musicTension_) < 0.03) return;
    this.musicTension_ = level;
    this.musicFilter.frequency.setTargetAtTime(380 + 1400 * level, this.ctx.currentTime, 0.5);
  }

  musicStop() {
    if (this.musicTimer) { clearInterval(this.musicTimer); this.musicTimer = null; }
    this.musicMode_ = null;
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

  thump(t, freq, gain) {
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

  cue(kind) {
    switch (kind) {
      case 'infect': return this.tone([220, 165, 110], 0.18, 'sawtooth', 0.2);
      case 'elim': return this.tone([330, 196], 0.2, 'square', 0.15);
      case 'capture': return this.tone([523, 784], 0.1, 'triangle', 0.25);
      case 'zone': return this.tone([880, 0, 880, 0, 880], 0.09, 'square', 0.12);
      case 'phase': return this.tone([392, 523, 659], 0.12, 'triangle', 0.2);
      case 'win': return this.tone([523, 659, 784, 1046], 0.16, 'triangle', 0.25);
      case 'lose': return this.tone([392, 330, 262], 0.22, 'triangle', 0.22);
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
