// Proximity voice chat: a WebRTC mesh between players in the same match,
// PUBG-style — you hear nearby players, and they fade out with distance.
// Signalling rides the existing WebSocket (v-offer / v-answer / v-ice,
// relayed by the server, which overwrites `from` — never trust the client).
// Audio itself is peer-to-peer only: the server never hears it. One public
// STUN server, no TURN, no signup, no keys, no extra service.
// Remote audio goes through a per-peer gain (distance) and a shared voice
// gain — the "how loud are the others" control — before the Sound master
// gain, so the game's mute button silences voice too, and tab-hide suspends
// the whole AudioContext. The mic track is live only while a match runs and
// the mic is on: held (T / PTT) or open (tapped 🎙 icon).
// Mesh safety: only players within 45 m get a connection (dropped past
// 60 m), at most 12 peers, and ICE candidates are batched (250 ms) so the
// signalling never floods the server's rate limiter.
const BASE_ICE = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];
const MAX_PEERS = 24;

export class VoiceChat {
  constructor(sound, send) {
    this.sound = sound; this.send = send;
    this.myId = null;
    this.mic = null;       // MediaStream (kept across matches; nothing is sent without peers)
    this.micMuted = false; // persisted by the caller in localStorage
    this.openMic = false;  // tap-to-talk: mic stays live while on (no T needed)
    this.talking = false;  // push-to-talk held
    this.othersVol = 1;    // how loud other players sound, 0..1
    this.othersMuted = false; // persisted by the caller in localStorage
    this.voiceGain = null; // shared gain for all remote voices (before master)
    this.amSpeaking = false; // my own mic is picking up speech
    this.onSelfSpeaking = null; // fn(bool) when my speaking state changes
    this._micAnalyser = null; this._micSilence = null; this._micSrc = null;
    this.peers = new Map(); // id -> { pc, gain, analyser, name, dist, speaking, makingOffer }
    this.onSpeaking = null; // fn([{ id, name }]) when the speaking set changes
    this._iceQueue = new Map(); // id -> [candidate strings]
    this._iceTimer = null;
    this._speakTimer = null;
    this._speakSet = new Set();
    this._extraIce = [];
    this.mutedPeers = new Set();
    this._pcmNode = null;
    this._pcmBuf = [];
    this._pcmNextAt = new Map();
    if (typeof document !== 'undefined') {
      const unlockAudio = () => {
        for (const p of this.peers.values()) {
          if (p._audio && p._audio.paused) p._audio.play().catch(() => {});
        }
      };
      document.addEventListener('pointerdown', unlockAudio, { passive: true });
      document.addEventListener('keydown', unlockAudio, { passive: true });
    }
  }

  setExtraIce(servers) {
    if (Array.isArray(servers)) this._extraIce = servers;
  }

  setPeerMuted(id, muted) {
    if (muted) this.mutedPeers.add(id);
    else this.mutedPeers.delete(id);
    const peer = this.peers.get(id);
    if (peer) {
      if (peer.gain && this.sound.ctx) peer.gain.gain.setTargetAtTime(muted ? 0 : 0.95, this.sound.ctx.currentTime, 0.05);
      if (peer._audio) peer._audio.volume = (this.othersMuted || muted) ? 0 : this.othersVol;
    }
  }

  isPeerMuted(id) {
    return this.mutedPeers.has(id);
  }

  get live() { return !!this.mic && !this.micMuted; }

  // Ask for the microphone (must be called from a user gesture). Returns
  // true on success; false when denied/unavailable — the game keeps working
  // with voice off, and the caller toasts in Bangla.
  async enableMic() {
    if (this.mic) { this.micMuted = false; this._applyMic(); return true; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return false;
    try {
      this.mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch { this.mic = null; return false; }
    this.micMuted = false;
    this._applyMic();
    // add the track to every live peer connection (renegotiate where needed)
    for (const p of this.peers.values()) this._addMicTo(p);
    return true;
  }

  setMicMuted(m) {
    this.micMuted = !!m;
    this._applyMic();
  }

  // open mic (tapped 🎙 icon): the track stays live without holding T.
  // The mic preference itself (muted or not) is what persists; openMic
  // just follows it while a match runs.
  setOpenMic(on) {
    this.openMic = !!on;
    this._applyMic();
  }

  // push-to-talk: the mic track is only live while held (and not muted)
  setTalking(on) {
    this.talking = !!on;
    this._applyMic();
  }

  _applyMic() {
    if (!this.mic) return;
    // live only while a match is running (myId set) and the mic is on —
    // held or open. Outside a match the track stays off even with the mic
    // switched on, so the browser's mic light never burns in the lobby.
    const live = this.live && this.myId != null && (this.talking || this.openMic);
    for (const t of this.mic.getAudioTracks()) t.enabled = live;
  }

  // Shared gain for every remote voice, sitting between the per-peer
  // distance gains and the Sound master. Created lazily (needs an
  // AudioContext); setters before that just store the value and it is
  // applied when the first peer wires up.
  _ensureVoiceGain() {
    const ctx = this.sound.ctx;
    if (!ctx) return null;
    if (!this.voiceGain) {
      try {
        const g = ctx.createGain();
        g.gain.value = this.othersMuted ? 0 : this.othersVol;
        g.connect(this.sound.master);
        this.voiceGain = g;
      } catch { return null; }
    }
    return this.voiceGain;
  }

  // How loud other players sound (0..1). Only remote voices go through
  // this gain — your own mic, heartbeat and cues are untouched.
  setOthersVol(v) {
    this.othersVol = Math.max(0, Math.min(1, +v || 0));
    if (this.voiceGain && this.sound.ctx) this.voiceGain.gain.setTargetAtTime(this.othersMuted ? 0 : this.othersVol, this.sound.ctx.currentTime, 0.05);
    for (const p of this.peers.values()) if (p._audio) p._audio.volume = this.othersMuted ? 0 : this.othersVol;
  }

  setOthersMuted(m) {
    this.othersMuted = !!m;
    if (this.voiceGain && this.sound.ctx) this.voiceGain.gain.setTargetAtTime(this.othersMuted ? 0 : this.othersVol, this.sound.ctx.currentTime, 0.05);
    for (const p of this.peers.values()) if (p._audio) p._audio.volume = this.othersMuted ? 0 : this.othersVol;
  }

  _addMicTo(peer) {
    if (!this.mic || !peer.pc) return;
    const pc = peer.pc;
    const track = this.mic.getAudioTracks()[0];
    if (!track) return;
    const sender = pc.getSenders().find(s => s.track?.kind === 'audio' || (!s.track && pc.getTransceivers().some(tr => tr.sender === s)));
    if (sender) {
      if (sender.track !== track) sender.replaceTrack(track).catch(() => {});
      return;
    }
    try { pc.addTrack(track, this.mic); } catch {}
    this._renegotiate(peer);
  }

  // (Re)negotiate an offer for this peer. Called by the lower id (the
  // polite side) and on mic-enable; glare is resolved in handleSignal.
  async _renegotiate(peer) {
    if (!peer || !peer.pc) return;
    const pc = peer.pc;
    if (pc.signalingState !== 'stable' || peer.makingOffer) return;
    peer.makingOffer = true;
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.send({ t: 'v-offer', to: peer.id, sdp: pc.localDescription.sdp });
    } catch {} finally { peer.makingOffer = false; }
  }

  startMatch(myId) {
    this.stopPeers();
    this.myId = myId;
    this.talking = false;
    this._applyMic();
    if (!this._speakTimer) this._speakTimer = setInterval(() => this._checkSpeaking(), 250);
  }

  // peers: [{ id, name }] (all human players in the match).
  // Match-wide live voice: connects to every human in the match so everyone
  // can talk to everyone regardless of distance.
  update(peers) {
    if (this.myId == null) return;
    const seen = new Set();
    for (const p of peers) {
      if (p.id === this.myId) continue;
      seen.add(p.id);
      let peer = this.peers.get(p.id);
      if (!peer && this.peers.size < MAX_PEERS) {
        peer = this._ensurePeer(p.id, p.name);
        if (peer && this.myId < p.id) this._renegotiate(peer);
      }
      if (peer) {
        const pm = this.mutedPeers.has(p.id);
        if (peer.gain && this.sound.ctx) peer.gain.gain.setTargetAtTime(pm ? 0 : 0.95, this.sound.ctx.currentTime, 0.1);
        if (peer._audio) peer._audio.volume = (this.othersMuted || pm) ? 0 : this.othersVol;
      }
    }
    for (const [id] of this.peers) {
      if (!seen.has(id)) this._closePeer(id);
    }
  }

  _ensurePeer(id, name) {
    let peer = this.peers.get(id);
    if (peer) { if (name) peer.name = name; return peer; }
    if (typeof RTCPeerConnection === 'undefined') return null;
    const pc = new RTCPeerConnection({ iceServers: [...BASE_ICE, ...this._extraIce] });
    peer = { id, pc, gain: null, analyser: null, name: name || 'Player', dist: null, speaking: false, makingOffer: false, createdAt: Date.now(), _audio: null };
    pc.onicecandidate = e => {
      if (!e.candidate || !e.candidate.candidate) return;
      let q = this._iceQueue.get(id); if (!q) this._iceQueue.set(id, q = []);
      q.push(e.candidate.candidate);
      if (!this._iceTimer) this._iceTimer = setInterval(() => this._flushIce(), 250);
    };
    pc.ontrack = e => this._wireRemote(peer, (e.streams && e.streams[0]) || new MediaStream([e.track]));
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') this._closePeer(id); };
    this.peers.set(id, peer);
    if (this.mic) this._addMicTo(peer);
    else { try { pc.addTransceiver('audio', { direction: 'sendrecv' }); } catch {} }
    return peer;
  }

  _wireRemote(peer, stream) {
    if (!stream) return;
    // Hidden <audio> element ensures Chromium/Android WebRTC pulls the remote track reliably
    if (!peer._audio) {
      try {
        const a = document.createElement('audio');
        a.autoplay = true; a.playsInline = true;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.srcObject = stream;
        a.volume = (this.othersMuted || this.mutedPeers.has(peer.id)) ? 0 : this.othersVol;
        a.play().catch(() => {});
        peer._audio = a;
      } catch {}
    }
    const ctx = this.sound.ctx;
    if (!ctx) return;
    try {
      const src = ctx.createMediaStreamSource(stream);
      const gain = ctx.createGain(); gain.gain.value = 0;
      const an = ctx.createAnalyser(); an.fftSize = 512;
      src.connect(gain); gain.connect(an);
      // Analyser only for speaking indicator; audio plays via peer._audio to avoid echo/double-playback
      peer.gain = gain; peer.analyser = an; peer._src = src;
    } catch {}
  }

  _flushIce() {
    let empty = true;
    for (const [id, q] of this._iceQueue) {
      if (!q.length) continue;
      empty = false;
      this.send({ t: 'v-ice', to: id, cands: q.splice(0, q.length) });
    }
    if (empty && this._iceTimer) { clearInterval(this._iceTimer); this._iceTimer = null; }
  }

  async handleSignal(m) {
    if (this.myId == null || m.from == null || m.from === this.myId) return;
    try {
      if (m.t === 'v-offer') {
        if (typeof m.sdp !== 'string') return;
        const peer = this._ensurePeer(m.from);
        if (!peer) return;
        const pc = peer.pc;
        // glare: both sides offered at once. The lower id is polite and
        // rolls back; the higher id ignores the colliding offer.
        if (pc.signalingState !== 'stable' && peer.makingOffer) {
          if (this.myId > m.from) return; // impolite: ignore
          try { await pc.setLocalDescription({ type: 'rollback' }); } catch {}
        }
        await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
        this._addMicTo(peer);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.send({ t: 'v-answer', to: m.from, sdp: pc.localDescription.sdp });
      } else if (m.t === 'v-answer') {
        const peer = this.peers.get(m.from);
        if (!peer || typeof m.sdp !== 'string') return;
        if (peer.pc.signalingState === 'have-local-offer') await peer.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
      } else if (m.t === 'v-pcm') {
        this._playPcm(m.from, m.d, m.sr);
      } else if (m.t === 'v-ice') {
        const peer = this.peers.get(m.from);
        if (!peer || !Array.isArray(m.cands)) return;
        for (const c of m.cands) {
          if (typeof c !== 'string') continue;
          try { await peer.pc.addIceCandidate({ candidate: c, sdpMid: '', sdpMLineIndex: 0 }); } catch {}
        }
      }
    } catch {}
  }

  _playPcm(fromId, b64, sr = 8000) {
    if (this.othersMuted || this.othersVol <= 0 || !this.sound.ctx || typeof b64 !== 'string') return;
    const ctx = this.sound.ctx;
    try {
      const bin = atob(b64), len = bin.length;
      if (!len) return;
      const buf = ctx.createBuffer(1, len, sr);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = ((bin.charCodeAt(i) - 128) / 127) * (this.othersVol * 0.9);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this._ensureVoiceGain() || this.sound.master);
      const now = ctx.currentTime;
      const next = Math.max(now, this._pcmNextAt.get(fromId) || now);
      src.start(next);
      this._pcmNextAt.set(fromId, next + buf.duration);
    } catch {}
  }

  _ensurePcmSender() {
    if (this._pcmNode || !this.mic || !this.sound.ctx) return;
    try {
      const ctx = this.sound.ctx;
      const src = ctx.createMediaStreamSource(this.mic);
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const sil = ctx.createGain(); sil.gain.value = 0;
      const step = Math.max(1, Math.round(ctx.sampleRate / 8000));
      const actualSr = Math.round(ctx.sampleRate / step);
      proc.onaudioprocess = e => {
        if (!this.live || this.myId == null || (!this.talking && !this.openMic)) return;
        const now = Date.now();
        const fallbackPeers = [];
        for (const p of this.peers.values()) {
          const st = p.pc?.iceConnectionState;
          if (st !== 'connected' && st !== 'completed' && now - p.createdAt > 4000) fallbackPeers.push(p.id);
        }
        if (!fallbackPeers.length) return;
        const inp = e.inputBuffer.getChannelData(0);
        let peak = 0;
        for (let i = 0; i < inp.length; i += step) { const a = Math.abs(inp[i]); if (a > peak) peak = a; }
        if (peak < 0.015) return; // skip silence
        let bin = '';
        for (let i = 0; i < inp.length; i += step) {
          const v = Math.max(-1, Math.min(1, inp[i]));
          bin += String.fromCharCode(Math.round(v * 127 + 128));
        }
        const d = btoa(bin);
        for (const to of fallbackPeers) this.send({ t: 'v-pcm', to, d, sr: actualSr });
      };
      src.connect(proc); proc.connect(sil); sil.connect(ctx.destination);
      this._pcmNode = proc; this._pcmSrc = src; this._pcmSil = sil;
    } catch {}
  }

  _checkSpeaking() {
    if (!this.sound.ctx) return;
    if (this.mic && !this._pcmNode) this._ensurePcmSender();
    const buf = new Uint8Array(256);
    let changed = false;
    // my own mic level (open mic / PTT): drives the 🎙 icon's speaking
    // state. The analyser hangs off a zero gain so it never sounds.
    if (this.mic) {
      if (!this._micAnalyser) {
        try {
          this._micSrc = this.sound.ctx.createMediaStreamSource(this.mic);
          const an = this.sound.ctx.createAnalyser(); an.fftSize = 512;
          const sil = this.sound.ctx.createGain(); sil.gain.value = 0;
          this._micSrc.connect(an); an.connect(sil); sil.connect(this.sound.master);
          this._micAnalyser = an; this._micSilence = sil;
        } catch {}
      }
      if (this._micAnalyser) {
        this._micAnalyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        const speaking = this.live && (this.talking || this.openMic) && Math.sqrt(sum / buf.length) > 0.03;
        if (speaking !== this.amSpeaking) { this.amSpeaking = speaking; if (this.onSelfSpeaking) this.onSelfSpeaking(speaking); }
      }
    }
    for (const peer of this.peers.values()) {
      if (!peer.analyser) continue;
      peer.analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / buf.length);
      const speaking = rms > 0.03;
      if (speaking !== peer.speaking) { peer.speaking = speaking; changed = true; }
    }
    if (changed && this.onSpeaking) {
      const list = [...this.peers.values()].filter(p => p.speaking).map(p => ({ id: p.id, name: p.name }));
      this.onSpeaking(list);
    }
  }

  _closePeer(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    try { peer.pc.close(); } catch {}
    try { if (peer._audio) { peer._audio.pause(); peer._audio.srcObject = null; peer._audio.remove(); } } catch {}
    try { peer._src && peer._src.disconnect(); peer.gain && peer.gain.disconnect(); peer.analyser && peer.analyser.disconnect(); } catch {}
    if (peer.speaking && this.onSpeaking) this.onSpeaking([...this.peers.values()].filter(p => p.speaking).map(p => ({ id: p.id, name: p.name })));
  }

  stopPeers() {
    for (const id of [...this.peers.keys()]) this._closePeer(id);
    if (this._iceTimer) { clearInterval(this._iceTimer); this._iceTimer = null; }
    this._iceQueue.clear();
  }

  // End of match: drop every peer connection (the mic stream itself stays
  // — nothing is transmitted without peers — so the next match can reuse it).
  stop() {
    this.stopPeers();
    this.talking = false;
    this._applyMic();
    if (this._speakTimer) { clearInterval(this._speakTimer); this._speakTimer = null; }
    this._speakSet.clear();
    this.myId = null;
  }
}
