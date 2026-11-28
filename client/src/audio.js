// Synthesised audio: heartbeat for hiders, short cues for game events. No audio files needed.
export class Sound {
  constructor() { this.ctx = null; this.nextBeat = 0; this.level = 0; this.onBeat = null; }

  unlock() {
    if (!this.ctx) {
      try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { this.ctx = null; }
      if (this.ctx) { this.master = this.ctx.createGain(); this.master.gain.value = 0.9; this.master.connect(this.ctx.destination); }
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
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
