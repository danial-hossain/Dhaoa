import { World } from './world.js';
import { Controller } from './player.js';
import { PlayerAvatar, burst } from './avatars.js';
import { CharacterLib, CharacterInstance } from './characters.js';
import { TouchControls, isTouch } from './touch.js';
import { Creator, describeLook } from './creator.js';
import { randomLook, sanitizeLook, defaultLook, isOldDefaultLook, isPrevDefaultLook } from './lookdata.js';
import { ZoneView } from './zone.js';
import { Sound } from './audio.js';
import { VoiceChat } from './voice.js';
import { ZoneSampler } from './ambience.js';
import { PlacesManager } from './places.js';
import { FriendsUI } from './friends.js';
import { ChatUI } from './chat.js';
import { computeZoneHudState } from './zoneHud.js';

const places = new PlacesManager();

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mmss = s => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const bn = n => String(n).replace(/\d/g, d => '০১২৩৪৫৬৭৮৯'[d]); // Bangla digits for status lines
const store = { get: (k, s = localStorage) => { try { return s.getItem(k); } catch { return null; } }, set: (k, v, s = localStorage) => { try { s.setItem(k, v); } catch { } }, del: (k, s = localStorage) => { try { s.removeItem(k); } catch { } } };
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 2600); }

const DEFAULT_CFG = { speed: { walk: 4.0, run: 7.2, sprint: 10.0, crouch: 2.4 }, stamina: { max: 100, drain: 20, regen: 15, regenDelay: 1 }, sprintPenaltyScale: 0.5, maxHp: 100 };

function showRuntimeBanner(showReload = false) {
  const b = $('errbanner'); if (!b) return;
  b.hidden = false;
  if ($('berrreload')) $('berrreload').hidden = !showReload;
  if (!showReload) setTimeout(() => { if ($('berrreload')?.hidden) b.hidden = true; }, 4000);
}
if ($('berrreload')) $('berrreload').onclick = () => location.reload();
let _firstErr = '';
function recordFirstErr(err) {
  if (_firstErr) return;
  const msg = err?.stack ? String(err.stack).split('\n').slice(0, 2).join(' | ') : String(err?.message || err || 'unknown');
  _firstErr = msg.slice(0, 140);
}
window.addEventListener('error', e => { recordFirstErr(e.error || e.message); console.error('[global error]', e.error || e.message); showRuntimeBanner(false); });
window.addEventListener('unhandledrejection', e => { recordFirstErr(e.reason); console.error('[unhandledrejection]', e.reason); showRuntimeBanner(false); });

// 3s render-loop watchdog during active match
let _loopWatchRecovered = false;
setInterval(() => {
  if (!G.match || document.hidden || ($('matchload') && !$('matchload').hidden)) return;
  const stalledMs = performance.now() - (world.lastFrameAt || 0);
  if (stalledMs > 3000) {
    console.warn(`[watchdog] no rendered frame for ${Math.round(stalledMs)}ms`, { frameCount: world.frameCount, enabled: ctl.enabled });
    if (!_loopWatchRecovered) {
      _loopWatchRecovered = true;
      ctl.enabled = true;
      world.restartRenderLoop();
      world.focus(ctl.x, ctl.z, 1);
      updateLockHint();
      showRuntimeBanner(false);
    } else {
      showRuntimeBanner(true);
    }
  } else {
    _loopWatchRecovered = false;
  }
}, 1000);

// ---------------------------------------------------------------- boot
// The map overview is the first server contact after the page loads. On a
// cold start it can fail while the server is still waking, so retry it with
// backoff (~30 s total) instead of failing straight to the boot-fail screen.
async function fetchOverview() {
  const delays = [1500, 2500, 4000, 6000, 8000];
  for (let i = 0; ; i++) {
    try {
      const r = await fetch('map/overview.json');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) {
      if (i >= delays.length) {
        const wk = document.getElementById('waking'); if (wk) wk.hidden = true;
        document.getElementById('bootfail').hidden = false; throw e;
      }
      const st = document.getElementById('waking-status');
      if (st) st.textContent = 'ম্যাপের তথ্য আসছে… আবার চেষ্টা করা হচ্ছে';
      await new Promise(r => setTimeout(r, delays[i]));
    }
  }
}
const OV = await fetchOverview();
const MH = OV.h, MS = 8;
const world = new World($('c'), OV);
const sound = new Sound();
const zones = new ZoneSampler(OV, world);
// proximity voice chat (WebRTC mesh, signalling over the game socket).
// `send` is defined below; the closure only runs when a signal is sent.
const voice = new VoiceChat(sound, m => send(m));
const zoneView = new ZoneView(world.scene);
const ctl = new Controller($('c'), world, DEFAULT_CFG);
const TOUCH = isTouch();
const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)').matches; // no shake/tremble then
let tc = null;
if (TOUCH) { document.documentElement.classList.add('touch'); ctl.camDist = 2.6; ctl.camCurDist = 2.6; ctl.camActualDist = 2.6; } // phones: close third-person view (4.8 m left the character tiny)
const chars = new CharacterLib(world.scene);
world.setQuality(store.get('dhaoa.q') || 'auto');
$('gq').value = store.get('dhaoa.q') || 'auto';
$('gq').onchange = () => { store.set('dhaoa.q', $('gq').value); world.setQuality($('gq').value); toast('গ্রাফিক্স: ' + $('gq').selectedOptions[0].textContent); };

// ---- background music + mute (the game's first sound control)
// Music starts only after the user's first interaction (browsers block
// audio before that), in lobby mode; startMatch switches it to the tenser
// match mode, endMatchView stops it. The mute button silences everything
// (music + heartbeat + cues) and the choice persists in localStorage.
function ensureMusic() {
  if (store.get('dhaoa.muted') === '1') return;
  sound.unlock();
  sound.musicStart(G.match ? 'match' : 'lobby');
}
document.addEventListener('pointerdown', ensureMusic);
document.addEventListener('keydown', ensureMusic);
function updateMuteUI() {
  const m = store.get('dhaoa.muted') === '1';
  const a = $('bmute'); if (a) a.textContent = m ? '🔇 সাউন্ড: বন্ধ' : '🔊 সাউন্ড: চালু';
  // the HUD speaker IS the one sound button (tap = mute / unmute): the
  // speaker / speaker-x SVGs swap via the .muted class, no emoji, and the
  // label says what a tap will do — there is no second master toggle
  // anywhere (the old #volpop + #bmaster pop-up was the duplicate).
  const b = $('bmute2'); if (b) { b.classList.toggle('muted', m); b.setAttribute('aria-label', m ? 'সাউন্ড বন্ধ — চালু করতে ট্যাপ করুন' : 'সাউন্ড চালু — বন্ধ করতে ট্যাপ করুন'); }
}
function toggleMute() {
  const m = store.get('dhaoa.muted') !== '1';
  store.set('dhaoa.muted', m ? '1' : '0');
  sound.setMuted(m);
  updateMuteUI();
  if (!m) ensureMusic();
  toast(m ? 'সাউন্ড বন্ধ' : 'সাউন্ড চালু');
}
$('bmute').onclick = toggleMute;
// the HUD speaker is the ONE sound button: tap = master mute / unmute.
// Music + others'-voices volumes are set-once sliders in the lobby.
$('bmute2').onclick = toggleMute;
sound.setMuted(store.get('dhaoa.muted') === '1');
updateMuteUI();

// ---- music volume (music bus only; heartbeat/cues/voice/steps unaffected)
// 0–100 in localStorage as dhaoa.musicVol, default 100 (= the original
// loudness). The lobby slider writes the value. 0% = music silent,
// everything else audible.
function readMusicVol() {
  const v = parseInt(store.get('dhaoa.musicVol') || '100', 10);
  return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 100;
}
function applyMusicVol(v, save) {
  v = Math.max(0, Math.min(100, v | 0));
  if (save) store.set('dhaoa.musicVol', String(v));
  sound.setMusicVol(v / 100);
  const el = $('bmusvol'); if (el) el.value = String(v);
  const t = $('bmusvoltxt'); if (t) t.textContent = v + '%';
}
const _mv1 = $('bmusvol');
if (_mv1) _mv1.addEventListener('input', () => applyMusicVol(parseInt(_mv1.value, 10) || 0, true));
applyMusicVol(readMusicVol(), false);
// pause all audio while the tab is hidden (music, heartbeat, cues)
document.addEventListener('visibilitychange', () => {
  if (!sound.ctx) return;
  if (document.hidden) sound.ctx.suspend().catch(() => { });
  else sound.ctx.resume().catch(() => { });
});
// UI click: one quiet blip on any button tap (delegated, so it covers every
// button without touching each handler). cue() is a no-op before unlock.
document.addEventListener('click', e => { if (e.target && e.target.closest && e.target.closest('button')) sound.cue('click'); });

// ---- install as an app (PWA): service worker + install prompt
// The service worker caches the app shell and the map packs so repeat
// loads are fast and the lobby still opens offline; index.html is always
// fetched fresh first, so updates still arrive. The install button only
// shows when the browser offers an install prompt (Chrome/Android);
// on iOS there is no prompt, so the button stays hidden.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => { });
  });
}
let deferredInstall = null;
const binstall = $('binstall');
function updateInstallUI() {
  if (!binstall) return;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  binstall.hidden = standalone || !deferredInstall;
}
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  deferredInstall = e;
  updateInstallUI();
});
window.addEventListener('appinstalled', () => { deferredInstall = null; updateInstallUI(); });
if (binstall) binstall.onclick = async () => {
  if (!deferredInstall) return;
  const p = deferredInstall;
  deferredInstall = null;
  updateInstallUI();
  const choice = await p.prompt().catch(() => null);
  if (choice && choice.outcome === 'accepted') toast('ইনস্টল হচ্ছে…');
};
updateInstallUI();

// ---- voice chat mic: ONE small 🎙 icon in the top bar (no big PTT button).
// Tap the icon = open mic on/off: while on, the mic stays live without
// holding anything; while off, nothing is sent. The icon shows the state —
// dim when muted, green when live, gold pulsing while speaking (own mic
// level, checked 4x/s). Desktop T-key PTT still works exactly as before:
// it only ever transmitted while the mic was unmuted, and it still does
// (holding T with the mic off sends nothing). The mic is only requested on
// a user gesture; denial just leaves voice off (toast in Bangla) and the
// game plays on. The choice persists.
voice.setMicMuted(store.get('dhaoa.micmuted') === '1');
voice.setOpenMic(!voice.micMuted);
function updateMicUI() {
  const b = $('bmic'); if (!b) return;
  const live = voice.live;
  const speaking = live && (voice.talking || voice.amSpeaking);
  b.classList.toggle('muted', !live);
  b.classList.toggle('on', live && !speaking);
  b.classList.toggle('speaking', !!speaking);
  b.setAttribute('aria-label', live ? (speaking ? 'মাইক চালু — কথা বলছেন' : 'মাইক চালু') : 'মাইক বন্ধ');
  const rb = $('broommic');
  if (rb) {
    rb.textContent = live ? (speaking ? '🎙 কথা বলছেন…' : '🎙 মাইক: চালু') : '🎙 মাইক: বন্ধ';
    rb.classList.toggle('ready', live);
  }
}
async function ensureMic() {
  if (voice.mic) return true;
  const ok = await voice.enableMic();
  if (!ok) { toast('মাইকের অনুমতি দেওয়া হয়নি — ভয়েস বন্ধ থাকবে, খেলা চলবে'); return false; }
  return true;
}
$('bmic').onclick = async () => {
  if (voice.live) { voice.setOpenMic(false); voice.setMicMuted(true); store.set('dhaoa.micmuted', '1'); }
  else if (await ensureMic()) { voice.setMicMuted(false); voice.setOpenMic(true); store.set('dhaoa.micmuted', '0'); }
  updateMicUI();
};
if ($('broommic')) $('broommic').onclick = () => $('bmic').click();
updateMicUI();
voice.onSelfSpeaking = () => updateMicUI();
voice.onSpeaking = list => {
  const el = $('speaking');
  const rs = $('roomspeak');
  const names = list.map(p => p.name).slice(0, 3).join(', ');
  if (el) { el.hidden = !list.length; if (list.length) $('speaknames').textContent = names; }
  if (rs) { rs.hidden = !list.length; if (list.length) rs.textContent = `🎙 ${names}`; }
};
async function setPTT(on) {
  if (!G.inRoom && !G.match) return;
  G.pttHeld = on;
  if (!on) { voice.setTalking(false); updateMicUI(); return; }
  if (!voice.mic && !(await ensureMic())) { updateMicUI(); return; }
  if (!G.pttHeld) return; // released while the mic permission prompt was open
  voice.setTalking(true);
  updateMicUI();
}
addEventListener('keydown', e => { if (e.code === 'KeyT' && (G.inRoom || G.match) && !e.repeat && !(e.target && e.target.tagName === 'INPUT')) setPTT(true); });
addEventListener('keyup', e => { if (e.code === 'KeyT') setPTT(false); });

// ---- others' voices: how loud nearby players sound (set in the lobby,
// next to the music slider). The small toggle stops / starts hearing
// other players (persisted as dhaoa.othersMuted) and the slider sets
// their loudness (0% = silent, same as muted, persisted as
// dhaoa.voiceVol). Only remote voices go through this gain — your own mic,
// heartbeat and cues are untouched. Master mute still silences everything.
function readVoiceVol() {
  const v = parseInt(store.get('dhaoa.voiceVol') || '100', 10);
  return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 100;
}
function updateVoiceUI() {
  const b = $('bvoicetoggle'); if (!b) return;
  const audible = !voice.othersMuted && voice.othersVol > 0;
  // the toggle dims when others are off
  b.classList.toggle('off', !audible);
  b.textContent = audible ? 'শুনছি' : 'বন্ধ';
  b.setAttribute('aria-label', audible ? 'অন্যদের কথা শোনা যাচ্ছে' : 'অন্যদের কথা বন্ধ');
}
function applyVoiceVol(v, save) {
  v = Math.max(0, Math.min(100, v | 0));
  if (save) {
    store.set('dhaoa.voiceVol', String(v));
    // dragging the slider is the volume control: 0 silences others, >0 hears them
    voice.setOthersMuted(v === 0);
    store.set('dhaoa.othersMuted', v === 0 ? '1' : '0');
  }
  voice.setOthersVol(v / 100);
  const el = $('bvoicevol'); if (el) el.value = String(v);
  const t = $('bvoicevoltxt'); if (t) t.textContent = v + '%';
  updateVoiceUI();
}
voice.setOthersVol(readVoiceVol() / 100);
voice.setOthersMuted(store.get('dhaoa.othersMuted') === '1');
const _vv = $('bvoicevol');
if (_vv) _vv.addEventListener('input', () => applyVoiceVol(parseInt(_vv.value, 10) || 0, true));
const _vt = $('bvoicetoggle');
if (_vt) _vt.onclick = () => {
  const muted = !voice.othersMuted;
  voice.setOthersMuted(muted);
  store.set('dhaoa.othersMuted', muted ? '1' : '0');
  if (!muted && voice.othersVol <= 0) applyVoiceVol(100, true); // unmuting from 0 restores full volume
  updateVoiceUI();
};
applyVoiceVol(readVoiceVol(), false);
// Exit mid-match: confirm first, so a stray tap can't throw anyone out of a
// match. On confirm, tell the server (it removes the player at once with
// outcome 'left'); the 200 ms pause lets that message reach the server
// before the socket closes. If it is lost, the disconnect path still removes
// the player, just 20 s later.
$('bexit').onclick = () => { if (G.match) $('leaveconfirm').hidden = false; };
$('bexitno').onclick = () => { $('leaveconfirm').hidden = true; };
$('bexityes').onclick = () => {
  $('leaveconfirm').hidden = true;
  if (!G.match) { leaveToStart(); return; }
  send({ t: 'leave' });
  setTimeout(leaveToStart, 200);
};
let CHARS = [];
// the player's own custom look (character creator), remembered in this browser
let myLook = (() => { try { return sanitizeLook(JSON.parse(localStorage.getItem('dhaoa.look'))); } catch { return null; } })();
// Round-4 one-time migration: a look saved before the PUBG default (the old
// auto-saved full dress — female, grey টি-শার্ট + green সালোয়ার) kept
// overriding the new default, so the character still wore a full dress.
// Retire it once: start from the PUBG default. Round 7 retires the
// round-5 vest default the same way (lookV '3'): the PUBG default is now
// bra + underwear (female) / bare chest + shorts (male). The version flag
// makes the migration run only once, so a look the user picks afterwards
// is never touched.
try { if (myLook && (isOldDefaultLook(myLook) || isPrevDefaultLook(myLook)) && localStorage.getItem('dhaoa.lookV') !== '3') myLook = defaultLook(); } catch { }
if (!myLook) { myLook = defaultLook(); try { localStorage.setItem('dhaoa.look', JSON.stringify(myLook)); } catch { } }
try { localStorage.setItem('dhaoa.lookV', '3'); } catch { }
const mirpur = { x: (90.3687 - OV.origin[0]) * OV.kx, z: (23.8069 - OV.origin[1]) * OV.ky };

const G = {
  ws: null, id: null, token: null, code: null, lobby: null, inRoom: false,
  match: null,           // set while a match is shown
  avatars: new Map(), me: null, snapAt: 0, snap: null, offset: null, lastSend: 0,
  role: null, alive: false, outsideCueAt: 0, reconnecting: 0,
};

if (world.isSoftwareGpu) {
  setTimeout(() => toast('গ্রাফিক্স অ্যাক্সিলারেশন বন্ধ আছে, Chrome সেটিংসে চালু করুন', 5000), 1500);
}
const off = document.createElement('canvas');
(function drawOverview() {
  const w = Math.ceil(OV.w / MS), h = Math.ceil(MH / MS); off.width = w; off.height = h;
  const g = off.getContext('2d'), X = x => x / MS, Y = y => (MH - y) / MS;
  g.fillStyle = '#ebe7de'; g.fillRect(0, 0, w, h);
  const poly = (a, f) => { g.beginPath(); for (let i = 0; i < a.length; i += 2) i ? g.lineTo(X(a[i]), Y(a[i + 1])) : g.moveTo(X(a[i]), Y(a[i + 1])); g.closePath(); g.fillStyle = f; g.fill(); };
  for (const a of OV.green) poly(a, '#cfe0b4');
  for (const a of OV.water) poly(a, '#9fc6e0');
  const RW = [3.4, 3, 2.6, 2, 1.4, 1, 1, 1, 4.5], RC = ['#e8603c', '#f08a4b', '#f6b55a', '#f2cf6e', '#fff', '#fff', '#fff', '#fff', '#b9b4aa'];
  g.lineCap = 'round'; g.lineJoin = 'round';
  for (let pass = 0; pass < 2; pass++) for (const cls of [8, 4, 3, 2, 1, 0]) for (const r of OV.roads) {
    if (r[0] !== cls) continue; const a = r[1]; g.beginPath();
    for (let i = 0; i < a.length; i += 2) i ? g.lineTo(X(a[i]), Y(a[i + 1])) : g.moveTo(X(a[i]), Y(a[i + 1]));
    if (pass === 0) { g.strokeStyle = 'rgba(0,0,0,.18)'; g.lineWidth = RW[cls] + 1.2; } else { g.strokeStyle = RC[cls]; g.lineWidth = RW[cls]; }
    g.stroke();
  }
  for (const r of OV.rail) { const a = r[1]; g.beginPath(); for (let i = 0; i < a.length; i += 2) i ? g.lineTo(X(a[i]), Y(a[i + 1])) : g.moveTo(X(a[i]), Y(a[i + 1])); g.strokeStyle = r[0] ? '#d0332b' : '#555'; g.lineWidth = r[0] ? 2.6 : 1.6; g.setLineDash(r[0] ? [] : [4, 3]); g.stroke(); g.setLineDash([]); }
})();

function arrow(g, x, y, a, r, col, withCone = false) {
  g.save(); g.translate(x, y); g.rotate(a);
  if (withCone) {
    g.beginPath(); g.moveTo(0, -r * 0.4); g.arc(0, -r * 0.4, r * 2.1, -Math.PI / 2 - 0.42, -Math.PI / 2 + 0.42); g.closePath();
    const grad = g.createRadialGradient(0, -r * 0.4, 2, 0, -r * 0.4, r * 2.1);
    grad.addColorStop(0, 'rgba(255,255,255,0.34)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad; g.fill();
  }
  g.beginPath(); g.moveTo(0, -r); g.lineTo(r * 0.72, r * 0.75); g.lineTo(0, r * 0.35); g.lineTo(-r * 0.72, r * 0.75); g.closePath();
  g.strokeStyle = 'rgba(0,0,0,0.65)'; g.lineWidth = 4.5; g.stroke();
  g.strokeStyle = '#fff'; g.lineWidth = 2.2; g.stroke();
  g.fillStyle = col; g.fill(); g.restore();
}
function drawZones(g, toS, pxPerM) {
  const s = G.snap; if (!s || !s.zone) return;
  const TAU = Math.PI * 2;
  const zp = toS(s.zone.x, s.zone.z), zr = Math.max(1, s.zone.r * pxPerM);
  const W = g.canvas.width, H = g.canvas.height;
  // Semi-transparent blue/purple tint outside current zone via evenodd mask
  g.save();
  g.beginPath();
  g.rect(-W * 2, -H * 2, W * 4, H * 4);
  g.arc(zp[0], zp[1], zr, 0, TAU);
  g.fillStyle = 'rgba(47, 107, 255, 0.35)';
  g.fill('evenodd');
  // Current (blue-zone) boundary: solid 2.5px #2F6BFF
  g.beginPath(); g.arc(zp[0], zp[1], zr, 0, TAU);
  g.strokeStyle = '#2F6BFF'; g.lineWidth = 2.5; g.stroke();
  // Next (safe) zone: dashed 2px #FFFFFF with subtle glow + animated center guide line
  if (s.next) {
    const np = toS(s.next.x, s.next.z), nr = Math.max(1, s.next.r * pxPerM);
    if (s.next.sh || Math.hypot(np[0] - zp[0], np[1] - zp[1]) > 2) {
      g.save();
      g.beginPath(); g.moveTo(zp[0], zp[1]); g.lineTo(np[0], np[1]);
      g.strokeStyle = 'rgba(255,255,255,0.65)';
      g.lineWidth = 1.5;
      g.setLineDash([5, 5]);
      if (!REDUCED_MOTION) g.lineDashOffset = -(performance.now() * 0.02) % 20;
      g.stroke();
      g.restore();
    }
    g.save();
    g.shadowColor = 'rgba(255,255,255,0.75)'; g.shadowBlur = 6;
    g.beginPath(); g.arc(np[0], np[1], nr, 0, TAU);
    g.strokeStyle = '#FFFFFF'; g.lineWidth = 2; g.setLineDash([6, 4]); g.stroke();
    g.restore();
  }
  g.restore();
}
function teammates() {
  const out = []; const s = G.snap; if (!s || !G.alive) return out;
  const myTeam = G.role === 'hunter' ? 1 : 0;
  for (const r of s.pl) if (r[0] !== G.id && r[5] === myTeam) out.push(r);
  return out;
}

// ---------------------------------------------------------------- pack detail for the maps
// The overview (320 KB) only carries the main roads, so in fringe areas it
// has no streets at all — although the 3D world, built from the 26 MB
// chunk packs, has streets and buildings there. That is why the fullscreen
// map could look blank where the player was standing on a street. The
// maps draw the packs covering the visible area on top of the overview:
// streets and building blocks, PUBG-style. Packs are fetched on demand
// (the browser cache already holds the ones the 3D worker fetched) and
// the detail appears on the next redraw — the big map redraws while open
// and the minimap every few ticks — so opening the map never waits on it.
// Packs are cached whole: dropping a pack (when the player moves far
// away) also forgets it, so it can be fetched again if they come back.
const CK = OV.chunk; // chunk size in metres (500)
const detailPacks = new Map(); // pack key -> 'pending' | Map(chunk key -> { roads: [{ w, pts }], blds: [[x, z, ...]] })
function detailChunkCount() { let n = 0; for (const v of detailPacks.values()) if (v instanceof Map) n += v.size; return n; }
function detailEnsure(x0, z0, x1, z1) {
  const cx0 = Math.max(0, Math.floor(x0 / CK)), cx1 = Math.min(OV.ncx - 1, Math.floor(x1 / CK));
  const cz0 = Math.max(0, Math.floor(z0 / CK)), cz1 = Math.min(OV.ncy - 1, Math.floor(z1 / CK));
  for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) {
    const pk = Math.floor(cx / OV.pack) + '_' + Math.floor(cz / OV.pack);
    if (detailPacks.has(pk)) continue;
    detailPacks.set(pk, 'pending');
    fetch('map/packs/p_' + pk + '.json').then(r => {
      if (!r.ok) { console.warn('[detailEnsure] pack HTTP', r.status, pk); return {}; }
      return r.json();
    }).catch(e => { console.warn('[detailEnsure] pack fetch failed', pk, e); return {}; })
      .then(pack => {
        const chunks = new Map();
        for (const [ck, cv] of Object.entries(pack)) {
          // pack keys are GLOBAL chunk indices (e.g. p_0_1 holds 0_4..3_7)
          const [gx, gz] = ck.split('_').map(Number), ox = gx * CK, oz = gz * CK;
          const roads = [];
          for (const r of cv.r || []) {
            const a = r[3]; if (!a || a.length < 4) continue;
            const pts = [];
            for (let i = 0; i < a.length; i += 2) pts.push(ox + a[i] / 10, oz + a[i + 1] / 10);
            roads.push({ w: r[1] / 10, pts });
          }
          const blds = [];
          for (const b of cv.b || []) {
            const a = b[2]; if (!a || a.length < 6) continue;
            const pts = [];
            for (let i = 0; i < a.length; i += 2) pts.push(ox + a[i] / 10, oz + a[i + 1] / 10);
            blds.push(pts);
          }
          chunks.set(gx + '_' + gz, { roads, blds });
        }
        detailPacks.set(pk, chunks);
        if (detailChunkCount() > 96) { // prune packs far from the player once they move on
          const ds = [];
          for (const [k, v] of detailPacks) {
            if (!(v instanceof Map)) continue;
            const [px, py] = k.split('_').map(Number);
            ds.push([((px + 0.5) * OV.pack * CK - ctl.x) ** 2 + ((py + 0.5) * OV.pack * CK - ctl.z) ** 2, k, v.size]);
          }
          ds.sort((a, b) => a[0] - b[0]);
          let n = detailChunkCount();
          for (let i = ds.length - 1; i >= 0 && n > 64; i--) { detailPacks.delete(ds[i][1]); n -= ds[i][2]; }
        }
      });
  }
}
function detailGet(cx, cz) {
  const pk = detailPacks.get(Math.floor(cx / OV.pack) + '_' + Math.floor(cz / OV.pack));
  return pk instanceof Map ? pk.get(cx + '_' + cz) : undefined;
}
function drawDetail(g, toS, scale, x0, z0, x1, z1) {
  const cx0 = Math.floor(x0 / CK), cx1 = Math.floor(x1 / CK), cz0 = Math.floor(z0 / CK), cz1 = Math.floor(z1 / CK);
  g.lineCap = 'round'; g.lineJoin = 'round';
  for (let pass = 0; pass < 2; pass++) {
    for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) {
      const ch = detailGet(cx, cz); if (!ch) continue;
      for (const r of ch.roads) {
        const w = Math.max(1, r.w / MS * scale);
        g.beginPath();
        for (let i = 0; i < r.pts.length; i += 2) { const p = toS(r.pts[i], r.pts[i + 1]); i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]); }
        if (pass === 0) { g.strokeStyle = 'rgba(0,0,0,.20)'; g.lineWidth = w + 1; }
        else { g.strokeStyle = r.w >= 8 ? '#f6b55a' : r.w >= 5 ? '#f2cf6e' : '#fff'; g.lineWidth = w; }
        g.stroke();
      }
    }
  }
  g.fillStyle = '#cfc8b8';
  for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) {
    const ch = detailGet(cx, cz); if (!ch) continue;
    for (const b of ch.blds) {
      g.beginPath();
      for (let i = 0; i < b.length; i += 2) { const p = toS(b[i], b[i + 1]); i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]); }
      g.closePath(); g.fill();
    }
  }
}
const mc = $('mc'), mctx = mc.getContext('2d');
let miniSpan = 340; // metres diameter (180–1400 m)
let miniAuto = true;
let miniPanX = 0, miniPanZ = 0, miniDrag = null, miniMoved = false;
const setMiniSpan = v => { miniSpan = Math.max(180, Math.min(1400, v)); };
function syncMiniAutoBtn() {
  const b = $('mzauto'); if (!b) return;
  b.textContent = miniAuto ? 'মাঝে' : 'আমি';
  b.classList.toggle('active', miniAuto);
}
syncMiniAutoBtn();
if ($('mzauto')) $('mzauto').onclick = e => {
  e.stopPropagation(); miniAuto = !miniAuto; miniPanX = 0; miniPanZ = 0; syncMiniAutoBtn(); drawMini();
};
if ($('mzin')) $('mzin').onclick = e => { e.stopPropagation(); miniAuto = false; syncMiniAutoBtn(); setMiniSpan(miniSpan - (miniSpan > 500 ? 150 : 60)); drawMini(); };
if ($('mzout')) $('mzout').onclick = e => { e.stopPropagation(); miniAuto = false; syncMiniAutoBtn(); setMiniSpan(miniSpan + (miniSpan >= 500 ? 150 : 60)); drawMini(); };
if ($('mini')) {
  $('mini').addEventListener('wheel', e => { e.preventDefault(); miniAuto = false; syncMiniAutoBtn(); setMiniSpan(miniSpan + (e.deltaY > 0 ? 80 : -80)); drawMini(); }, { passive: false });
  $('mini').addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return;
    e.stopPropagation();
    miniMoved = false;
    miniDrag = { x: e.clientX, y: e.clientY, px: miniPanX, pz: miniPanZ };
    $('mini').setPointerCapture && $('mini').setPointerCapture(e.pointerId);
  });
  $('mini').addEventListener('pointermove', e => {
    if (!miniDrag) return;
    const dx = e.clientX - miniDrag.x, dy = e.clientY - miniDrag.y;
    if (Math.hypot(dx, dy) > 5) miniMoved = true;
    const mPerPx = miniSpan / (mc.clientWidth || 180);
    const cy = Math.cos(ctl.yaw), sy = Math.sin(ctl.yaw);
    miniPanX = Math.max(-800, Math.min(800, miniDrag.px - (dx * cy + dy * sy) * mPerPx));
    miniPanZ = Math.max(-800, Math.min(800, miniDrag.pz - (-dx * sy + dy * cy) * mPerPx));
    drawMini();
  });
  const endMiniDrag = () => {
    if (miniDrag && !miniMoved && G.match) toggleBig(true);
    miniDrag = null;
  };
  $('mini').addEventListener('pointerup', endMiniDrag);
  $('mini').addEventListener('pointercancel', () => { miniDrag = null; });
  $('mini').addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && G.match) { e.preventDefault(); toggleBig(true); } });
}

function drawMini() {
  try {
  const W = mc.width, H = mc.height, cx = W / 2, cy = H / 2;
  const s = G.snap;
  const tgt = s?.next || s?.zone;
  let span = miniSpan;
  let ox = ctl.x + miniPanX, oz = ctl.z + miniPanZ;
  if (miniAuto && tgt) {
    const dCenter = Math.hypot(tgt.x - ctl.x, tgt.z - ctl.z);
    span = Math.max(180, Math.min(1400, (dCenter + tgt.r * 2) * 1.18));
    ox = (ctl.x + tgt.x) * 0.5 + miniPanX;
    oz = (ctl.z + tgt.z) * 0.5 + miniPanZ;
  }
  const pxPerM = W / span;
  const sc = pxPerM * MS;
  const vw = W / sc, vh = H / sc;
  const px = ox / MS, py = (MH - oz) / MS;
  mctx.fillStyle = '#ebe7de'; mctx.fillRect(0, 0, W, H);
  mctx.save();
  mctx.translate(cx, cy);
  mctx.rotate(-ctl.yaw);
  mctx.drawImage(off, px - vw * 0.75, py - vh * 0.75, vw * 1.5, vh * 1.5, -W * 0.75, -H * 0.75, W * 1.5, H * 1.5);
  const toS = (x, z) => [(x - ox) * pxPerM, (oz - z) * pxPerM];
  const hw = span * 0.75 + 100;
  detailEnsure(ox - hw, oz - hw, ox + hw, oz + hw);
  drawDetail(mctx, toS, sc, ox - hw, oz - hw, ox + hw, oz + hw);
  drawZones(mctx, toS, pxPerM);
  const matePlaced = [];
  for (const r of teammates()) {
    const p = toS(r[1], r[3]);
    mctx.beginPath(); mctx.arc(p[0], p[1], 5.5, 0, 7);
    mctx.fillStyle = '#22e568'; mctx.fill();
    mctx.strokeStyle = '#0b1410'; mctx.lineWidth = 3; mctx.stroke();
    mctx.strokeStyle = '#fff'; mctx.lineWidth = 1.2; mctx.stroke();
    const nm = (G.roster?.get(r[0]) || '').slice(0, 8);
    if (nm && Math.hypot(p[0], p[1]) < W * 0.44) {
      mctx.save(); mctx.translate(p[0], p[1]); mctx.rotate(ctl.yaw);
      mctx.font = '700 11px "Hind Siliguri", sans-serif';
      const tw = mctx.measureText(nm).width + 6, th = 13;
      const oy = matePlaced.some(b => Math.abs(b[0] - p[0]) < tw && Math.abs(b[1] - (p[1] - 12)) < th) ? 14 : -11;
      matePlaced.push([p[0], p[1] + oy]);
      mctx.textAlign = 'center'; mctx.lineWidth = 2.5; mctx.strokeStyle = 'rgba(0,0,0,0.85)'; mctx.strokeText(nm, 0, oy);
      mctx.fillStyle = '#a7f3d0'; mctx.fillText(nm, 0, oy);
      mctx.restore();
    }
  }
  if (G.role === 'hunter' && G.pings?.length) {
    const nowP = performance.now();
    G.pings = G.pings.filter(p => p.until > nowP);
    for (const pg of G.pings) {
      const sp = toS(pg.x, pg.z), prog = (nowP - pg.at) / (pg.until - pg.at);
      mctx.beginPath(); mctx.arc(sp[0], sp[1], 5 + prog * 18, 0, Math.PI * 2);
      mctx.strokeStyle = pg.kind === 'radar' ? `rgba(226,69,60,${1 - prog})` : `rgba(255,214,51,${1 - prog})`;
      mctx.lineWidth = 2.5; mctx.stroke();
    }
  }
  // High-priority Dhaka place & road labels on minimap (collision-checked, rotated upright)
  const miniHits = places.query(ox, oz, hw, s?.zone).filter(p => p.priority >= 65).slice(0, 12);
  if (miniHits.length) {
    const mPlaced = [];
    mctx.font = '600 11px "Hind Siliguri", sans-serif'; mctx.textAlign = 'center';
    for (const p of miniHits) {
      const sp = toS(p.x, p.z);
      if (Math.hypot(sp[0], sp[1]) > W * 0.42) continue;
      const lbl = p.nameBn || p.nameEn; if (!lbl) continue;
      mctx.save(); mctx.translate(sp[0], sp[1]); mctx.rotate(ctl.yaw);
      const tw = mctx.measureText(lbl).width + 8, th = 14;
      const rx = sp[0] - tw / 2, ry = sp[1] - th / 2;
      if (mPlaced.some(b => rx < b[2] && rx + tw > b[0] && ry < b[3] && ry + th > b[1])) { mctx.restore(); continue; }
      mPlaced.push([rx, ry, rx + tw, ry + th]);
      mctx.lineWidth = 2.5; mctx.strokeStyle = 'rgba(255,255,255,.9)'; mctx.strokeText(lbl, 0, 3);
      mctx.fillStyle = p.type === 'road' ? '#3b4a5a' : '#1d232a'; mctx.fillText(lbl, 0, 3);
      mctx.restore();
      if (mPlaced.length >= 6) break;
    }
  }
  mctx.restore();
  // Player arrow (white-ringed, 16px, with facing cone; red when outside zone)
  const out = !!(s?.zone && Math.hypot(ctl.x - s.zone.x, ctl.z - s.zone.z) > s.zone.r);
  if ($('mini')) $('mini').classList.toggle('out', out);
  const rad = -ctl.yaw;
  const apx = (ctl.x - ox) * pxPerM, apy = (oz - ctl.z) * pxPerM;
  const rx = apx * Math.cos(rad) - apy * Math.sin(rad), ry = apx * Math.sin(rad) + apy * Math.cos(rad);
  arrow(mctx, cx + rx, cy + ry, 0, 16, out ? '#ff4742' : (G.role === 'hunter' ? '#e2453c' : '#2F6BFF'), true);
  // Edge direction arrow + distance when safe zone is outside minimap frame or player is outside zone
  if (tgt) {
    const tdx = (tgt.x - ox) * pxPerM, tdz = (oz - tgt.z) * pxPerM;
    const trx = tdx * Math.cos(rad) - tdz * Math.sin(rad);
    const try_ = tdx * Math.sin(rad) + tdz * Math.cos(rad);
    const distPx = Math.hypot(trx, try_);
    const edgeDistM = Math.max(0, Math.hypot(tgt.x - ctl.x, tgt.z - ctl.z) - tgt.r);
    if (distPx > W * 0.42 || out) {
      const ang = Math.atan2(try_, trx);
      const er = W * 0.43;
      const ex = cx + Math.cos(ang) * er, ey = cy + Math.sin(ang) * er;
      arrow(mctx, ex, ey, ang + Math.PI / 2, 10, out ? '#ff4742' : '#ffffff', false);
      if (edgeDistM > 0) {
        const lbl = `${bn(Math.round(edgeDistM))} মি`;
        mctx.save();
        mctx.font = '700 13px "Hind Siliguri", sans-serif';
        const lx = cx + Math.cos(ang) * (W * 0.31), ly = cy + Math.sin(ang) * (W * 0.31);
        const tw = mctx.measureText(lbl).width + 12;
        mctx.fillStyle = out ? 'rgba(170,22,18,0.92)' : 'rgba(12,16,24,0.88)';
        mctx.beginPath(); mctx.roundRect(lx - tw / 2, ly - 10, tw, 20, 10); mctx.fill();
        mctx.fillStyle = '#fff'; mctx.textAlign = 'center'; mctx.textBaseline = 'middle';
        mctx.fillText(lbl, lx, ly + 1);
        mctx.restore();
      }
    }
  }
  } catch (e) {
    recordFirstErr(e);
    console.error('[drawMini]', e);
    const W = mc.width, H = mc.height;
    mctx.fillStyle = '#ebe7de'; mctx.fillRect(0, 0, W, H);
    arrow(mctx, W / 2, H / 2, 0, 14, '#2F6BFF', true);
  }
}
const bc = $('bc'), bctx = bc.getContext('2d');
function drawBig() {
  const dpr = Math.min(devicePixelRatio || 1, 2), W = bc.clientWidth, H = bc.clientHeight;
  bc.width = W * dpr; bc.height = H * dpr; bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const z = G.snap ? G.snap.zone : { x: ctl.x, z: ctl.z, r: 500 };
  const scale = Math.min(W, H) / (z.r * 2.6 / MS);
  const cx = z.x / MS, cy = (MH - z.z) / MS;
  bctx.fillStyle = '#e9e5dc'; bctx.fillRect(0, 0, W, H);
  bctx.save(); bctx.translate(W / 2 - cx * scale, H / 2 - cy * scale); bctx.scale(scale, scale); bctx.drawImage(off, 0, 0); bctx.restore();
  const toS = (x, zz) => [W / 2 + (x / MS - cx) * scale, H / 2 + ((MH - zz) / MS - cy) * scale];
  const hw = W / scale / 2 * MS + 100, hh = H / scale / 2 * MS + 100;
  detailEnsure(z.x - hw, z.z - hh, z.x + hw, z.z + hh);
  drawDetail(bctx, toS, scale, z.x - hw, z.z - hh, z.x + hw, z.z + hh);
  drawZones(bctx, toS, scale / MS);
  // Merge overview places + tiled Dhaka places (zone-boosted) with 2D bounding-box collision check
  const bigItems = places.query(z.x, z.z, hw * 1.2, z).map(p => ({
    label: p.nameBn || p.nameEn, x: p.x, z: p.z, geom: p.geom, prio: p._prio ?? p.priority, type: p.type,
  }));
  for (const p of OV.places) {
    if (p[0] === 2 && scale < 2) continue;
    bigItems.push({ label: p[2], x: p[3], z: p[4], geom: null, prio: p[0] === 2 ? 56 : 74, type: 'place' });
  }
  bigItems.sort((a, b) => b.prio - a.prio);
  const placed = [];
  const tryPlaceLabel = (lbl, sx, sy, ang, prio, isRoad) => {
    if (sx < 16 || sy < 16 || sx > W - 16 || sy > H - 16) return false;
    bctx.font = prio >= 80 ? '700 14px "Hind Siliguri", sans-serif' : '600 12px "Hind Siliguri", sans-serif';
    const tw = bctx.measureText(lbl).width + 10, th = 16;
    const bx = sx - tw / 2, by = sy - th / 2;
    if (placed.some(b => bx < b[2] && bx + tw > b[0] && by < b[3] && by + th > b[1])) return false;
    placed.push([bx, by, bx + tw, by + th]);
    bctx.save(); bctx.translate(sx, sy); if (ang) bctx.rotate(ang);
    bctx.textAlign = 'center'; bctx.textBaseline = 'middle';
    bctx.lineWidth = 3.5; bctx.strokeStyle = 'rgba(255,255,255,.92)'; bctx.strokeText(lbl, 0, 0);
    bctx.fillStyle = isRoad ? '#2c4a6e' : '#1d232a'; bctx.fillText(lbl, 0, 0);
    bctx.restore();
    return true;
  };
  for (const p of bigItems) {
    if (!p.label) continue;
    if (p.prio < 60 && scale < 1.8) continue;
    if (Array.isArray(p.geom) && p.geom.length >= 2) {
      // Repeat text-on-path labels along merged road polyline every ~220px
      let acc = 110;
      for (let i = 1; i < p.geom.length; i++) {
        const a = toS(p.geom[i - 1][0], p.geom[i - 1][1]), b = toS(p.geom[i][0], p.geom[i][1]);
        const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (segLen < 1) continue;
        acc += segLen;
        if (acc >= 220) {
          acc = 0;
          const mx = (a[0] + b[0]) * 0.5, my = (a[1] + b[1]) * 0.5;
          let ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
          if (ang > Math.PI / 2 || ang < -Math.PI / 2) ang += Math.PI;
          tryPlaceLabel(p.label, mx, my, ang, p.prio, true);
          if (placed.length >= 60) break;
        }
      }
    } else {
      const s = toS(p.x, p.z);
      tryPlaceLabel(p.label, s[0], s[1], 0, p.prio, p.type === 'road');
    }
    if (placed.length >= 60) break;
  }
  const bigMatePlaced = [];
  for (const r of teammates()) {
    const p = toS(r[1], r[3]);
    bctx.beginPath(); bctx.arc(p[0], p[1], 6.5, 0, 7);
    bctx.fillStyle = '#22e568'; bctx.fill();
    bctx.strokeStyle = '#0b1410'; bctx.lineWidth = 3; bctx.stroke();
    bctx.strokeStyle = '#fff'; bctx.lineWidth = 1.2; bctx.stroke();
    const nm = (G.roster?.get(r[0]) || '').slice(0, 10);
    if (nm) {
      bctx.font = '700 12px "Hind Siliguri", sans-serif';
      const tw = bctx.measureText(nm).width + 8, th = 14;
      const oy = bigMatePlaced.some(b => Math.abs(b[0] - p[0]) < tw && Math.abs(b[1] - (p[1] - 14)) < th) ? 16 : -12;
      bigMatePlaced.push([p[0], p[1] + oy]);
      bctx.textAlign = 'center'; bctx.lineWidth = 3; bctx.strokeStyle = 'rgba(0,0,0,0.85)'; bctx.strokeText(nm, p[0], p[1] + oy);
      bctx.fillStyle = '#a7f3d0'; bctx.fillText(nm, p[0], p[1] + oy);
    }
  }
  if (G.role === 'hunter' && G.pings?.length) {
    const nowP = performance.now();
    for (const pg of G.pings) {
      if (pg.until <= nowP) continue;
      const s = toS(pg.x, pg.z), prog = (nowP - pg.at) / (pg.until - pg.at);
      bctx.beginPath(); bctx.arc(s[0], s[1], 8 + prog * 28, 0, Math.PI * 2);
      bctx.strokeStyle = pg.kind === 'radar' ? `rgba(226,69,60,${1 - prog})` : `rgba(255,214,51,${1 - prog})`;
      bctx.lineWidth = 3; bctx.stroke();
    }
  }
  if (SHOW_DBG && G.snap?.botsDbg) {
    for (const b of G.snap.botsDbg) {
      const bp = toS(b.x, b.z), col = b.role === 'hunter' ? 'rgba(226,69,60,0.45)' : 'rgba(47,155,214,0.45)';
      // Vision cone
      const a0 = -b.yaw - Math.PI / 2 - (b.fov * Math.PI / 360), a1 = -b.yaw - Math.PI / 2 + (b.fov * Math.PI / 360);
      bctx.beginPath(); bctx.moveTo(bp[0], bp[1]); bctx.arc(bp[0], bp[1], b.vr * pxPerM, a0, a1); bctx.closePath();
      bctx.fillStyle = b.role === 'hunter' ? 'rgba(226,69,60,0.12)' : 'rgba(47,155,214,0.12)'; bctx.fill();
      // Hearing radius
      bctx.beginPath(); bctx.arc(bp[0], bp[1], b.hr * pxPerM, 0, Math.PI * 2);
      bctx.strokeStyle = col; bctx.lineWidth = 1; bctx.setLineDash([4, 4]); bctx.stroke(); bctx.setLineDash([]);
      // Path
      if (b.path?.length) {
        bctx.beginPath(); bctx.moveTo(bp[0], bp[1]);
        for (const pt of b.path) { const sp = toS(pt[0], pt[1]); bctx.lineTo(sp[0], sp[1]); }
        bctx.strokeStyle = col; bctx.lineWidth = 2; bctx.stroke();
      }
      bctx.font = '600 11px monospace'; bctx.fillStyle = '#111'; bctx.textAlign = 'center';
      bctx.fillText(`${b.mode} (${b.personality})`, bp[0], bp[1] + 14);
    }
  }
  const me = toS(ctl.x, ctl.z);
  const pulseR = 16 + Math.sin(performance.now() * 0.006) * 4;
  bctx.beginPath(); bctx.arc(me[0], me[1], pulseR, 0, Math.PI * 2); bctx.strokeStyle = 'rgba(255, 197, 61, 0.85)'; bctx.lineWidth = 2.5; bctx.stroke();
  arrow(bctx, me[0], me[1], ctl.yaw, 16, G.role === 'hunter' ? '#e2453c' : '#2F6BFF', true);
  bctx.font = '700 13px "Hind Siliguri", sans-serif'; bctx.fillStyle = '#fff'; bctx.strokeStyle = 'rgba(0,0,0,.85)'; bctx.lineWidth = 3;
  bctx.strokeText('আপনি', me[0], me[1] - 20); bctx.fillText('আপনি', me[0], me[1] - 20);
  const hasNext = !!(G.snap && G.snap.next);
  if ($('legnext')) $('legnext').hidden = !hasNext;
  const pl = G.snap ? Math.max(0, G.snap.pleft - (Date.now() - G.snapAt) / 1000) : 0;
  if ($('maptip')) $('maptip').textContent = hasNext ? 'নীল = বর্তমান জোন · সাদা = পরের জোন · M বা ট্যাপ করে বন্ধ' : `নীল = বর্তমান জোন · পরের জোন: ${mmss(pl)} · M বা ট্যাপ করে বন্ধ`;
  const pxPerM = scale / MS;
  const sline = document.querySelector('.mapscale .sline');
  if (sline && pxPerM > 0) sline.style.width = Math.max(24, Math.min(180, Math.round(100 * pxPerM))) + 'px';
}
let bigOpen = false, bigOpenedAt = 0;
function toggleBig(v) {
  bigOpen = v; $('bigmap').hidden = !v; bigOpenedAt = performance.now();
  ctl.lookPaused = v || ($('scoreboard') && !$('scoreboard').hidden);
  if (tc) tc.show(!v && !!G.match);
  if (v) drawBig();
  else if (!TOUCH && G.match && document.pointerLockElement !== $('c')) ctl.lock();
  updateLockHint();
}
$('bmapclose').onclick = () => toggleBig(false);
// the map button lives in the side icon column now (not in the touch
// cluster), so on desktop — where TouchControls is never built — it needs
// its own click binding; on touch the tap() binding in touch.js handles it.
if (!TOUCH) { const tm = $('tmap'); if (tm) tm.onclick = () => toggleBig(!bigOpen); }
// tap the map to close it (ignore the tap that opened it)
$('bc').addEventListener('click', () => { if (TOUCH && performance.now() - bigOpenedAt > 450) toggleBig(false); });
addEventListener('keydown', e => { if (e.code === 'KeyM' && G.match && !(e.target && e.target.tagName === 'INPUT')) toggleBig(!bigOpen); }, true);

// ---------------------------------------------------------------- networking
function connect(join) {
  return new Promise((resolve, reject) => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    G.ws = ws;
    let welcomed = false;
    ws.onopen = () => ws.send(JSON.stringify({ t: 'join', pid: myPid, ...join }));
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.t === 'welcome') { welcomed = true; resolve(m); }
      if (m.t === 'error' && !welcomed) { reject(new Error(m.msg)); ws.close(); return; }
      onMessage(m);
    };
    ws.onerror = () => { if (!welcomed) reject(new Error('সার্ভারের সাথে সংযোগ হয়নি।')); };
    ws.onclose = () => { if (G.ws === ws && welcomed) onDrop(); };
  });
}
const send = m => { if (G.ws && G.ws.readyState === 1) G.ws.send(JSON.stringify(m)); };

async function onDrop() {
  if (!G.inRoom || G.reconnecting) return;
  G.reconnecting = 1;
  const rc = $('reconn'), rct = $('reconntxt');
  for (let i = 0; i < 20 && G.inRoom; i++) {
    if (rc) { rc.hidden = false; rc.classList.remove('err'); }
    if (rct) rct.textContent = 'সংযোগ বিচ্ছিন্ন! আবার যুক্ত হচ্ছে…';
    await new Promise(r => setTimeout(r, i === 0 ? 250 : Math.min(2500, i * 600)));
    if (!G.inRoom) break;
    try {
      await connect({ code: G.code, token: G.token, name: myName(), look: null });
      if (rc) rc.hidden = true;
      toast('আবার যুক্ত হয়েছে'); G.reconnecting = 0; return;
    } catch { }
  }
  G.reconnecting = 0;
  if (rc && G.inRoom) { rc.classList.add('err'); if (rct) rct.textContent = 'সংযোগ ফেরানো যায়নি'; setTimeout(() => { rc.hidden = true; }, 2000); }
  if (G.inRoom) leaveToStart();
}

function onMessage(m) {
  switch (m.t) {
    case 'welcome':
      G.id = m.id; G.token = m.token; G.code = m.code; G.inRoom = true;
      store.set('dhaoa.session', JSON.stringify({ code: m.code, token: m.token }), sessionStorage);
      voice.startMatch(G.id);
      showRoom();
      break;
    case 'lobby': G.lobby = m; renderLobby(); break;
    case 'error':
      G._startingAt = 0; clearInterval(G._startTickTimer);
      if (m.kicked) {
        G.inRoom = false; G.reconnecting = 0;
        const rc = $('reconn'); if (rc) rc.hidden = true;
        leaveToStart();
        $('jerr').textContent = m.msg;
      } else {
        $('rerr').textContent = m.msg;
      }
      toast(m.msg);
      break;
    case 'start': startMatch(m, false); break;
    case 'spectate': startMatch(m, true); break;
    case 's': onSnap(m); break;
    case 'zone_sync': {
      if (!G.match) break;
      const prev = G.snap || { pl: [], ml: G.match.total };
      G.snap = { ...prev, pi: m.pi, pleft: m.pleft, zone: m.zone, next: m.next, st: m.st ?? prev.st };
      G.snapAt = Date.now();
      G._zoneResyncAt = 0;
      updateZonePill(G.snap);
      drawMini();
      if (bigOpen) drawBig();
      break;
    }
    case 'pong': {
      if (typeof m.ts === 'number') {
        const rtt = Math.max(1, performance.now() - m.ts);
        G.rttSamples = G.rttSamples || [];
        G.rttSamples.push(rtt);
        if (G.rttSamples.length > 20) G.rttSamples.shift();
        const sorted = G.rttSamples.slice().sort((a, b) => a - b);
        G.rttMed = sorted[Math.floor(sorted.length * 0.5)];
        G.rttP95 = sorted[Math.floor(sorted.length * 0.95)];
        if (typeof m.el === 'number') G.srvElLag = m.el;
      }
      break;
    }
    case 'corr':
      G.corrCount = (G.corrCount || 0) + 1;
      if (dbgOpen) console.warn('[corr]', m.x, m.z, 'from', ctl.x.toFixed(2), ctl.z.toFixed(2));
      ctl.applyCorrection(m.x, m.z);
      break;
    case 'ev': onEvent(m); break;
    case 'pings':
      if (G.role === 'hunter' && Array.isArray(m.pings)) {
        const nowP = performance.now();
        G.pings = (G.pings || []).filter(p => p.until > nowP);
        let hasRadar = false;
        for (const p of m.pings) {
          if (p.kind === 'radar') hasRadar = true;
          G.pings.push({ x: p.x, z: p.z, kind: p.kind, at: nowP, until: nowP + (p.kind === 'radar' ? 4500 : 3500) });
        }
        if (hasRadar) { sound.cue('zone'); center('রাডার পালস!', 'লুকানোদের আনুমানিক অবস্থান ম্যাপে দেখা যাচ্ছে', 2000); }
      }
      break;
    case 'radarWarn':
      if (G.role === 'hider') feed('রাডার পালস! শিকারিরা আপনার আনুমানিক দিক পেয়েছে', 'yel');
      break;
    case 'end': onEnd(m); break;
    case 'v-offer': case 'v-answer': case 'v-ice': case 'v-pcm': voice.handleSignal(m); break;
    case 'qchat':
      if (G.match) feed(`${m.name}: ${m.body}`, 'yel');
      break;
    default:
      if (m.t && (m.t.startsWith('friend:') || m.t.startsWith('invite:') || m.t === 'online:count')) friendsUI.onMessage(m);
      else if (m.t && (m.t.startsWith('dm:') || m.t === 'rchat')) chatUI.onMessage(m);
      break;
  }
}

// ---------------------------------------------------------------- lobby
const myName = () => ($('name').value.trim() || 'Player').slice(0, 16);
$('name').value = store.get('dhaoa.name') || '';
$('name').addEventListener('input', () => {
  const v = $('name').value.slice(0, 16);
  if ($('name').value !== v) $('name').value = v;
  store.set('dhaoa.name', v.trim());
  if (v.trim() && $('jerr').textContent === 'নাম দিন') $('jerr').textContent = '';
});
let serverReady = false;
const extractRoomCode = raw => {
  const s = String(raw || '').trim();
  const m = /[?&]room=([A-Za-z0-9]{1,6})/i.exec(s);
  return (m ? m[1] : s).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
};
const urlRoom = new URLSearchParams(location.search).get('room') || store.get('dhaoa.pendingRoom', sessionStorage);
if (urlRoom) {
  const rc = extractRoomCode(urlRoom);
  if (rc) { $('code').value = rc; store.set('dhaoa.pendingRoom', rc, sessionStorage); }
} else {
  $('code').value = '';
}
const syncJoinBtn = () => {
  const c = extractRoomCode($('code').value);
  if ($('code').value !== c) $('code').value = c;
  const valid = c.length === 4;
  const canJoin = serverReady && valid;
  $('bjoin').disabled = !canJoin;
  $('bjoin').setAttribute('aria-disabled', String(!canJoin));
  if (c.length > 0 && c.length < 4 && $('jerr').textContent === '') $('jerr').textContent = 'রুম কোড ৪ অক্ষরের হতে হবে';
  else if ((c.length === 0 || valid) && $('jerr').textContent === 'রুম কোড ৪ অক্ষরের হতে হবে') $('jerr').textContent = '';
};
$('code').addEventListener('paste', e => {
  const txt = e.clipboardData?.getData('text');
  if (!txt) return;
  const extracted = extractRoomCode(txt);
  if (extracted) { e.preventDefault(); $('code').value = extracted; syncJoinBtn(); }
});
$('code').addEventListener('input', syncJoinBtn);
syncJoinBtn();

// Battery saver FPS cap toggle (30 fps vs 60 fps)
function updateFpsUI() {
  const b = $('bfps'); if (!b) return;
  b.textContent = world.maxFps === 30 ? '৩০ fps (ব্যাটারি সেভার)' : '৬০ fps (স্মুথ)';
}
if ($('bfps')) {
  const savedFps = store.get('dhaoa.fps');
  if (savedFps === '60') world.maxFps = TOUCH ? 60 : 0;
  else if (savedFps === '30') world.maxFps = 30;
  updateFpsUI();
  $('bfps').onclick = () => {
    world.maxFps = world.maxFps === 30 ? (TOUCH ? 60 : 0) : 30;
    store.set('dhaoa.fps', world.maxFps === 30 ? '30' : '60');
    updateFpsUI();
  };
}
let thermalWarned = false;
setInterval(() => {
  if (thermalWarned || !G.match) return;
  if (world.quality === 'ultralow' && world.engine.getFps() < 20) {
    world.lowFpsStreak = (world.lowFpsStreak || 0) + 1;
    if (world.lowFpsStreak >= 5) {
      thermalWarned = true;
      toast('ফোন গরম হলে গ্রাফিক্স "অতি হালকা" রাখুন ও ৩০ fps ব্যবহার করুন');
    }
  } else world.lowFpsStreak = 0;
}, 2000);
if ($('bsettings')) $('bsettings').onclick = () => { $('settingsmodal').hidden = false; };
if ($('bsettingsclose')) $('bsettingsclose').onclick = () => { $('settingsmodal').hidden = true; };
if ($('settingsmodal')) $('settingsmodal').addEventListener('click', e => { if (e.target === $('settingsmodal')) $('settingsmodal').hidden = true; });
function setPlayEnabled(ok) {
  serverReady = ok;
  for (const id of ['bquick', 'bcreate']) {
    const el = $(id); if (!el) continue;
    el.disabled = !ok;
    el.setAttribute('aria-disabled', String(!ok));
    el.title = ok ? '' : 'সার্ভার সংযুক্ত হচ্ছে…';
  }
  syncJoinBtn();
}

let wakeRunId = 0, wakeTimer = null;
async function wakeServer() {
  const myRun = ++wakeRunId;
  clearInterval(wakeTimer);
  const st = $('srvstatus'), txt = $('srvtxt'), elap = $('srvelapsed'), retry = $('bretry');
  const t0 = Date.now();
  setPlayEnabled(false);
  if (st) st.className = 'srvstatus waking';
  if (txt) txt.textContent = 'সার্ভার জেগে উঠছে… সাধারণত ৩০-৬০ সেকেন্ড লাগে';
  if (retry) retry.hidden = true;
  wakeTimer = setInterval(() => {
    if (elap) elap.textContent = `${bn(Math.floor((Date.now() - t0) / 1000))} সে.`;
  }, 500);

  const delays = [2000, 4000, 8000, 10000, 10000, 10000, 10000, 10000, 10000, 10000];
  for (let i = 0; i <= delays.length; i++) {
    if (myRun !== wakeRunId) return;
    try {
      const r = await fetch('/healthz', { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        clearInterval(wakeTimer);
        const onlineVal = typeof d.online === 'number' ? d.online : d.players;
        if (typeof onlineVal === 'number' && $('onlinebadge')?.classList.contains('is-loading')) {
          updateOnlineBadge(onlineVal);
        }
        if (st) st.className = 'srvstatus ok';
        if (txt) txt.textContent = 'সংযুক্ত ✓';
        if (retry) retry.hidden = true;
        setPlayEnabled(true);
        const pend = pendingJoinRoom || store.get('dhaoa.pendingRoom', sessionStorage);
        if (pend && !G.inRoom) {
          const rc = extractRoomCode(pend);
          pendingJoinRoom = null;
          store.del('dhaoa.pendingRoom', sessionStorage);
          if (rc.length === 4) joinRoom(rc);
        }
        return;
      }
    } catch { }
    if (i === delays.length || Date.now() - t0 >= 90000) break;
    await new Promise(res => setTimeout(res, delays[i]));
  }
  if (myRun !== wakeRunId) return;
  clearInterval(wakeTimer);
  if (st) st.className = 'srvstatus err';
  if (txt) txt.textContent = 'সার্ভারের সাথে সংযোগ হয়নি।';
  if (retry) retry.hidden = false;
}
if ($('bretry')) $('bretry').onclick = () => wakeServer();

function updateOnlineBadge(count) {
  const badge = $('onlinebadge'), el = $('onlinecount');
  if (!badge || !el || typeof count !== 'number') return;
  const connected = (friendsUI?.ws?.readyState === 1) || (G.ws?.readyState === 1);
  const shown = connected ? Math.max(1, count) : count;
  if (connected && shown <= 0) return;
  badge.classList.remove('is-loading');
  badge.hidden = false;
  el.textContent = `${bn(shown)} জন অনলাইন (আপনি সহ)`;
}

async function pollOnline() {
  if ($('lobby').hidden || !serverReady) return;
  try {
    const r = await fetch('/healthz', { cache: 'no-store' });
    if (r.ok) {
      const d = await r.json();
      const onlineVal = typeof d.online === 'number' ? d.online : d.players;
      if (typeof onlineVal === 'number') updateOnlineBadge(onlineVal);
    }
  } catch { }
}
wakeServer();
setInterval(pollOnline, 30000);
{
  const cl = $('cityload'), cb = $('citybar');
  if (cl && cb) {
    cl.hidden = false;
    let pct = 20;
    const it = setInterval(() => {
      const pending = typeof world.streamingPending === 'function' ? world.streamingPending() : 0;
      if (!pending && pct >= 85) {
        cb.style.width = '100%';
        setTimeout(() => { cl.hidden = true; }, 300);
        clearInterval(it);
      } else {
        pct = Math.min(92, pct + (pending ? 6 : 20));
        cb.style.width = pct + '%';
      }
    }, 250);
  }
}

let pendingJoinRoom = null;
async function joinRoom(rawCode) {
  const code = extractRoomCode(rawCode);
  if (code.length < 4) { toast('সঠিক রুম কোড দিন'); return; }
  if (G.inRoom && G.code === code) { showRoom(); $('lobby').hidden = false; return; }
  if (G.inRoom) {
    if (G.match && !confirm('আপনি এখন ম্যাচে আছেন। ছেড়ে নতুন রুমে যোগ দেবেন?')) return;
    // Leave old room synchronously (never use setTimeout(leaveToStart, 200) which would kill the new socket!)
    send({ t: 'leave' });
    store.del('dhaoa.session', sessionStorage);
    G.inRoom = false; G.code = null; G.lobby = null;
    try { G.ws && G.ws.close(); } catch {}
    voice.stop();
    endMatchView();
  }
  if (!serverReady) {
    pendingJoinRoom = code;
    toast('সার্ভারের সাথে সংযোগ হচ্ছে… যুক্ত হলেই রুমে ঢোকানো হবে');
    return;
  }
  if (!$('name').value.trim()) {
    const gFirst = googleUser?.name ? String(googleUser.name).trim().split(/\s+/)[0] : '';
    const fallbackName = gFirst || store.get('dhaoa.name') || 'খেলোয়াড়';
    $('name').value = fallbackName.slice(0, 16);
  }
  if ($('code')) { $('code').value = code; syncJoinBtn(); }
  await doJoin({ code });
}

async function doJoin(join) {
  const nm = $('name').value.trim();
  if (nm.length < 2) { $('jerr').textContent = nm ? 'নাম কমপক্ষে ২ অক্ষরের হতে হবে' : 'নাম দিন (২-১৬ অক্ষর)'; $('name').focus(); return; }
  sound.unlock();
  ensureMusic();
  goFullscreen();
  store.set('dhaoa.name', myName());
  $('jerr').textContent = '';
  $('jerr').classList.remove('warn');
  for (const b of ['bquick', 'bcreate', 'bjoin']) $(b).disabled = true;
  // The server may still be waking (or just restarted): retry the WebSocket
  // join with backoff instead of failing on the first refused connection.
  // 6 attempts over ~30 s, with a clear Bangla status the whole time — never
  // a silent spin, and a plain failure message if every attempt fails.
  const delays = [1000, 2000, 4000, 8000, 8000];
  let lastErr = null;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      await connect({ name: myName(), look: null, ...join });
      $('jerr').textContent = ''; $('jerr').classList.remove('warn');
      lastErr = null; break;
    } catch (e) {
      lastErr = e;
      if (attempt === delays.length) break;
      $('jerr').textContent = `সার্ভার জাগছে… আবার চেষ্টা করা হচ্ছে (${bn(attempt + 1)}/${bn(delays.length + 1)})`;
      $('jerr').classList.add('warn');
      await new Promise(r => setTimeout(r, delays[attempt]));
    }
  }
  if (lastErr) {
    $('jerr').classList.remove('warn');
    $('jerr').textContent = 'সার্ভারের সাথে সংযোগ হয়নি। সার্ভার হয়তো ঘুমিয়ে আছে — একটু পরে আবার চেষ্টা করুন।';
  } else if ($('code')) {
    $('code').value = '';
  }
  for (const b of ['bquick', 'bcreate']) $(b).disabled = false;
  syncJoinBtn();
}
const creator = new Creator({
  onSave: look => {
    myLook = look; try { localStorage.setItem('dhaoa.look', JSON.stringify(look)); } catch { }
    send({ t: 'look', look }); showLook(); toast('চরিত্র সেভ হয়েছে');
  }
});
function showLook() { $('lookdesc').textContent = describeLook(myLook); $('lookdesc2').textContent = describeLook(myLook); }
showLook();
$('bcreator').onclick = () => creator.open(myLook);
$('bcreator2').onclick = () => creator.open(myLook);
// Warm the creator up in the background once the lobby is up, so opening
// it later is fast (first open used to wait on the engine + manifest +
// animation source + base model, all at once). Skipped on data-saver
// connections; never blocks the lobby.
if (!navigator.connection?.saveData) {
  // Customizer disabled: players get random ready-made characters from characters.json.
  const warm = () => { };
  if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 8000 }); else warm();
}
$('bquick').onclick = () => doJoin({ quick: true });
$('bcreate').onclick = () => doJoin({ create: true });
$('bjoin').onclick = () => joinRoom($('code').value);
$('code').addEventListener('keydown', e => { if (e.key === 'Enter' && !$('bjoin').disabled) $('bjoin').click(); });
$('bready').onclick = () => { const me = G.lobby && G.lobby.players.find(p => p.id === G.id); send({ t: 'ready', v: !(me && me.ready) }); };
$('bstart').onclick = () => {
  $('rerr').textContent = '';
  G._startingAt = Date.now();
  clearInterval(G._startTickTimer);
  const upd = () => {
    if (!G._startingAt) return;
    const s = Math.floor((Date.now() - G._startingAt) / 1000) + 1;
    if ($('bstart')) { $('bstart').disabled = true; $('bstart').textContent = `শুরু হচ্ছে… ${bn(s)}`; }
    if (G.lobby?.public && $('pubinfo')) {
      $('pubinfo').innerHTML = `<b>ম্যাচ শুরু হচ্ছে… ${bn(s)}</b>মানচিত্র ও খেলোয়াড় প্রস্তুত হচ্ছে<span class="pub-bar"><i style="width:${Math.min(100, s * 20)}%"></i></span>`;
    }
  };
  upd();
  G._startTickTimer = setInterval(upd, 1000);
  send({ t: 'start' });
};
$('mode').onchange = () => send({ t: 'mode', mode: $('mode').value });
$('nbots').innerHTML = Array.from({ length: 11 }, (_, i) => `<option value="${i}">${i === 0 ? 'কোনো বট নয়' : bn(i) + ' টা বট'}</option>`).join('');
$('nbots').onchange = () => send({ t: 'bots', n: Number($('nbots').value) });
if ($('botdiff')) $('botdiff').onchange = () => send({ t: 'botdiff', diff: $('botdiff').value });
$('bcopy').onclick = async () => {
  const link = `${location.origin}/?room=${G.code}`;
  const sp = $('bcopy').querySelector('span');
  try {
    await navigator.clipboard.writeText(link);
    if (sp) sp.textContent = 'কপি হয়েছে ✓';
    setTimeout(() => { if (sp) sp.textContent = 'লিংক কপি'; }, 1500);
  } catch { toast(link); }
};
if ($('binvitefriends')) $('binvitefriends').onclick = () => {
  const p = $('roomfriendpicker'); if (!p) return;
  p.hidden = !p.hidden;
  $('binvitefriends').setAttribute('aria-expanded', String(!p.hidden));
  if (!p.hidden) { friendsUI.send({ t: 'friend:list' }); friendsUI.renderRoomPicker(); }
};
if ($('bshare')) $('bshare').onclick = async () => {
  const link = `${location.origin}/?room=${G.code}`;
  if (navigator.share) { try { await navigator.share({ title: 'ধাওয়া', text: `রুম ${G.code}-এ খেলতে আসো!`, url: link }); return; } catch {} }
  try { await navigator.clipboard.writeText(link); toast('রুমের লিংক কপি হয়েছে ✓'); } catch { toast(link); }
};
// How-to-play modal (? button) & Privacy modal
if ($('bhowbtn')) $('bhowbtn').onclick = () => { if ($('howmodal')) $('howmodal').hidden = false; };
if ($('bhowclose')) $('bhowclose').onclick = () => { if ($('howmodal')) $('howmodal').hidden = true; };
if ($('howmodal')) $('howmodal').addEventListener('click', e => { if (e.target === $('howmodal')) $('howmodal').hidden = true; });
if ($('bprivacy')) $('bprivacy').onclick = () => { if ($('privacymodal')) $('privacymodal').hidden = false; };
if ($('bprivclose')) $('bprivclose').onclick = () => { if ($('privacymodal')) $('privacymodal').hidden = true; };
if ($('privacymodal')) $('privacymodal').addEventListener('click', e => { if (e.target === $('privacymodal')) $('privacymodal').hidden = true; });
if ($('bdelaccount')) $('bdelaccount').onclick = async () => {
  if (!confirm('আপনার অ্যাকাউন্ট, বন্ধু তালিকা এবং মেসেজ স্থায়ীভাবে মুছে ফেলতে চান?')) return;
  try {
    await fetch('/api/me', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pid: myPid }) });
    localStorage.clear();
    location.reload();
  } catch { toast('অ্যাকাউন্ট মুছতে সমস্যা হয়েছে'); }
};
addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('howmodal') && !$('howmodal').hidden) $('howmodal').hidden = true;
  if (e.key === 'Escape' && $('privacymodal') && !$('privacymodal').hidden) $('privacymodal').hidden = true;
});

// Room Lobby segmented tabs (খেলোয়াড় | সেটিংস | চ্যাট)
const RTABS = ['players', 'settings', 'chat'];
let activeRoomTab = 'players';
function setRoomTab(tab) {
  if (!RTABS.includes(tab)) return;
  activeRoomTab = tab;
  for (const t of RTABS) {
    const btn = $(`rtab-${t}`), pnl = $(`rp-${t}`);
    const on = t === tab;
    if (btn) { btn.classList.toggle('active', on); btn.setAttribute('aria-selected', String(on)); }
    if (pnl) pnl.hidden = !on;
  }
  if (tab === 'chat' && $('rchat-badge')) $('rchat-badge').hidden = true;
}
for (const t of RTABS) {
  $(`rtab-${t}`)?.addEventListener('click', () => setRoomTab(t));
  $(`rtab-${t}`)?.addEventListener('keydown', e => {
    const i = RTABS.indexOf(t);
    if (e.key === 'ArrowRight') { const nxt = RTABS[(i + 1) % RTABS.length]; setRoomTab(nxt); $(`rtab-${nxt}`)?.focus(); }
    else if (e.key === 'ArrowLeft') { const prv = RTABS[(i - 1 + RTABS.length) % RTABS.length]; setRoomTab(prv); $(`rtab-${prv}`)?.focus(); }
  });
}
document.querySelectorAll('[data-rquick]').forEach(b => b.addEventListener('click', () => {
  if (!G.inRoom) return;
  const txt = b.getAttribute('data-rquick');
  if (txt) send({ t: 'rchat:send', body: txt });
}));

// Auto-fit safety net + visualViewport keyboard height
function checkLobbyFit() {
  const lob = $('lobby'); if (!lob || lob.hidden) return;
  lob.removeAttribute('data-compact');
  const over = lob.scrollHeight > window.innerHeight + 2 || ($('join') && !$('join').hidden && $('join').scrollHeight > $('join').clientHeight + 2);
  if (over) {
    lob.setAttribute('data-compact', '1');
    if (lob.scrollHeight > window.innerHeight + 2 && location.hostname === 'localhost') {
      console.warn('[lobby] overflow detected even in compact mode', lob.scrollHeight, window.innerHeight);
    }
  }
}
window.addEventListener('resize', checkLobbyFit);
// Anchor the HUD / touch layers to the visual viewport on phones: iOS Safari's
// layout viewport is taller than the visible area while the URL bar shows,
// which cut the bottom-anchored action buttons off-screen. --vvh/--vvo place
// #hud and #touch on the visible area; --vvb is the hidden bottom strip the
// fixed action cluster / joystick / hint must clear. No-op on desktop and in
// headless Chrome, where the visual viewport equals the layout viewport.
function syncViewportVars() {
  const vv = window.visualViewport; if (!vv) return;
  const root = document.documentElement.style;
  root.setProperty('--vvw', `${Math.round(vv.width)}px`);
  root.setProperty('--vvh', `${Math.round(vv.height)}px`);
  root.setProperty('--vvl', `${Math.round(vv.offsetLeft)}px`);
  root.setProperty('--vvo', `${Math.round(vv.offsetTop)}px`);
  root.setProperty('--vvb', `${Math.max(0, Math.round(window.innerHeight - vv.offsetTop - vv.height))}px`);
}
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', () => {
    const lob = $('lobby');
    if (lob) lob.style.height = `${window.visualViewport.height}px`;
    checkLobbyFit();
    syncViewportVars();
  });
  window.visualViewport.addEventListener('scroll', syncViewportVars);
  syncViewportVars();
}
$('rcode').onclick = async () => {
  if (!G.code) return;
  try { await navigator.clipboard.writeText(G.code); toast('রুম কোড কপি হয়েছে ✓'); } catch { toast(G.code); }
};
$('rcode').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('rcode').click(); } });
// ---- Player ID, Google Sign-In & Friend System ----
const genPid = () => 'DH-' + Math.random().toString(36).slice(2, 8).toUpperCase();
const normalizePid = id => String(id || '').replace(/^G-/, 'DH-');
let googleUser = (() => { try { return JSON.parse(store.get('dhaoa.google') || 'null'); } catch { return null; } })();
let myPid = (() => {
  if (googleUser?.pid) { googleUser.pid = normalizePid(googleUser.pid); return googleUser.pid; }
  let id = normalizePid(store.get('dhaoa.pid'));
  if (!id || !/^DH-[A-Z0-9]{4,8}$/.test(id)) { id = genPid(); store.set('dhaoa.pid', id); }
  return id;
})();
function syncPidUI() {
  if ($('mypid')) $('mypid').textContent = myPid;
  if ($('mypid2')) $('mypid2').textContent = myPid;
  if ($('bgsignout')) $('bgsignout').hidden = !googleUser;
  if ($('gbtn')) $('gbtn').hidden = !!googleUser;
}
syncPidUI();
let gClientId = '';
if ($('bgsignin')) $('bgsignin').onclick = () => {
  if (gClientId) {
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const params = new URLSearchParams({
      client_id: gClientId,
      redirect_uri: location.origin + '/',
      response_type: 'id_token',
      scope: 'openid profile email',
      nonce,
      prompt: 'select_account',
    });
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + params.toString();
    return;
  }
  toast('Google লগইন চালু করতে Render-এ GOOGLE_CLIENT_ID সেট করুন', 4500);
};
async function verifyGoogleToken(credential) {
  try {
    const vr = await fetch('/api/auth/google', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential }),
    });
    const d = await vr.json();
    if (!d.ok) { toast('Google সাইন-ইন ব্যর্থ হয়েছে'); return; }
    googleUser = d;
    store.set('dhaoa.google', JSON.stringify(d));
    myPid = d.pid;
    const curName = $('name').value.trim();
    const firstName = String(d.name || '').trim().split(/\s+/)[0] || 'খেলোয়াড়';
    if ((!curName || curName === 'Player' || curName === 'খেলোয়াড়') && firstName) {
      const nm = firstName.slice(0, 16);
      $('name').value = nm;
      store.set('dhaoa.name', nm);
    }
    syncPidUI();
    friendsUI.ident(G.ws && G.ws.readyState === 1 ? G.ws : friendsUI.ws);
    toast(`স্বাগতম, ${d.name} (${d.pid})`);
  } catch { toast('Google সাইন-ইন ব্যর্থ হয়েছে'); }
}
if (location.hash.includes('id_token=')) {
  const hp = new URLSearchParams(location.hash.slice(1));
  const tok = hp.get('id_token');
  if (tok) {
    history.replaceState(null, '', location.pathname + location.search);
    verifyGoogleToken(tok);
  }
}
async function initGoogleAuth() {
  try {
    const r = await fetch('/api/auth/config');
    if (!r.ok) return;
    const { googleClientId, iceServers } = await r.json();
    gClientId = googleClientId || '';
    if (Array.isArray(iceServers) && iceServers.length) voice.setExtraIce(iceServers);
  } catch {}
}
initGoogleAuth();
if ($('bgsignout')) $('bgsignout').onclick = () => {
  if (!confirm('আপনি কি সাইন আউট করতে চান?')) return;
  googleUser = null;
  store.del('dhaoa.google');
  myPid = normalizePid(store.get('dhaoa.pid')) || genPid();
  store.set('dhaoa.pid', myPid);
  syncPidUI();
  friendsUI.ident(G.ws && G.ws.readyState === 1 ? G.ws : friendsUI.ws);
  toast('সাইন আউট হয়েছে');
};
const copyPid = async () => { try { await navigator.clipboard.writeText(myPid); toast('আইডি কপি হয়েছে ✓'); } catch { toast(myPid); } };
if ($('bpidcopy')) $('bpidcopy').onclick = copyPid;
if ($('bpidcopy2')) $('bpidcopy2').onclick = copyPid;

const chatUI = new ChatUI({
  getPid: () => myPid,
  getRoomCode: () => G.code,
  send: msg => friendsUI.send(msg),
  isInMatch: () => !!G.match,
  onJoinRoom: code => joinRoom(code),
  onToast: toast,
  onUnreadChange: (counts, total) => friendsUI.setUnreads(counts, total),
});
const friendsUI = new FriendsUI({
  getPid: () => myPid,
  getName: myName,
  getRoomCode: () => G.code,
  getRoomWs: () => G.ws,
  onJoinRoom: code => joinRoom(code),
  onRestorePid: pid => {
    myPid = normalizePid(pid);
    store.set('dhaoa.pid', myPid);
    syncPidUI();
    toast(`আইডি ফিরিয়ে আনা হয়েছে: ${myPid}`);
  },
  onOpenChat: f => chatUI.open(f),
  onChatMessage: m => chatUI.onMessage(m),
  onOnlineCount: updateOnlineBadge,
  onToast: toast,
});
friendsUI.init();
chatUI.init();
const friendBtnHtml = (pid, name) => friendsUI.friendBtnHtml(pid, name);
document.addEventListener('click', e => {
  const b = e.target.closest('button[data-fpid]');
  if (!b) return;
  if (friendsUI.sendRequest(b.dataset.fpid)) {
    const chip = document.createElement('span');
    chip.className = 'rchip'; chip.textContent = 'অপেক্ষমাণ';
    b.replaceWith(chip);
  }
});

$('bback').onclick = () => {
  $('results').hidden = true;
  if (G.lobby && G.inRoom) { voice.startMatch(G.id); showRoom(); renderLobby(); $('lobby').hidden = false; }
  else { leaveToStart(); }
};
$('bleave2').onclick = () => { $('results').hidden = true; leaveRoom(); };
$('bleave').onclick = () => { if (confirm('আপনি কি রুম ছেড়ে যেতে চান?')) leaveRoom(); };

// ---- characters are random now: there is no picker any more. The server
// assigns one of the 21 roster characters at the start of every match, so
// all clients agree. We only load the manifest here to show the assigned
// character's name in the HUD.
async function initChars() {
  try { CHARS = await chars.load(); } catch { CHARS = []; }
}
initChars();
const charName = id => { const c = CHARS.find(x => x.id === id); return c ? `${c.bn} (${c.name})` : id; };

function showRoom() {
  $('join').hidden = true; $('room').hidden = false;
  $('lobby')?.classList.add('in-room');
  $('rcode').textContent = G.code;
  setRoomTab('players');
  checkLobbyFit();
}
const MODE_BN = { quick: 'দ্রুত ম্যাচ', classic: 'ক্লাসিক ম্যাচ', extended: 'বড় ম্যাচ' };
function renderLobby() {
  const L = G.lobby; if (!L) return;
  $('rcode').textContent = L.code;
  const sel = $('mode');
  if (sel.options.length !== Object.keys(L.modes).length) sel.innerHTML = Object.entries(L.modes).map(([k, m]) => `<option value="${esc(k)}">${esc(MODE_BN[k] || m.name)} · ${bn(m.total / 60)} মিনিট</option>`).join('');
  sel.value = L.mode;
  const host = L.host === G.id;
  sel.disabled = !host || L.state !== 'lobby';
  if ($('botdiff')) { $('botdiff').value = L.botDiff || 'medium'; $('botdiff').disabled = !host || L.state !== 'lobby'; }
  if ($('set-lock')) $('set-lock').hidden = host;
  if ($('set-area') && L.area) $('set-area').textContent = L.area;
  const maxP = L.maxPlayers || 24;
  const rows = L.players.map(p => {
    const init = esc((p.name || '?')[0].toUpperCase());
    const dotCls = p.connected ? '' : 'off';
    const roleTag = p.id === L.host ? '<span class="tag host">হোস্ট</span>' : '';
    const stTag = !p.connected ? '<span class="tag">অফলাইন</span>' : p.inMatch ? '<span class="tag">খেলছে</span>' : p.ready ? '<span class="tag ok">প্রস্তুত</span>' : '<span class="tag">অপেক্ষা</span>';
    return `<li class="pcard${p.id === G.id ? ' me' : ''}">` +
      `<div class="pcard-av" aria-hidden="true">${init}<i class="${dotCls}"></i></div>` +
      `<div class="pcard-info"><b class="pcard-name">${esc(p.name)}${p.id === G.id ? ' (আপনি)' : ''}</b><div class="pcard-tags">${roleTag}${stTag}${friendBtnHtml(p.pid, p.name)}</div></div>` +
      `</li>`;
  });
  const freeSlots = Math.max(0, maxP - L.players.length);
  if (freeSlots > 0) rows.push(`<li class="pcard-empty">+${bn(freeSlots)} খালি স্লট</li>`);
  $('plist').innerHTML = rows.join('');
  const n = L.players.filter(p => p.connected).length;
  if ($('rtab-players')) $('rtab-players').textContent = `খেলোয়াড় (${bn(n)}/${bn(maxP)})`;
  const total = L.public ? Math.max(n, L.publicFill || 6) : n + (L.bots || 0);
  $('pcount').textContent = `খেলোয়াড়: ${bn(n)}/${bn(maxP)}${!L.public && L.bots ? ` (+${bn(L.bots)} বট)` : ''}`;
  $('hcount').textContent = `শিকারি: ${bn(Math.max(1, Math.floor(total * 0.5)))} জন`;
  const humans = L.players.filter(p => p.connected).length;
  $('privopts').hidden = false;
  const nbRow = $('nbots')?.parentElement;
  if (nbRow) nbRow.hidden = L.public;
  $('pubinfo').hidden = !L.public;
  $('nbots').value = String(L.bots || 0); $('nbots').disabled = !host || L.state !== 'lobby';
  checkLobbyFit();
  const me = L.players.find(p => p.id === G.id);
  const allReady = L.players.filter(p => p.connected).every(p => p.ready);
  if (L.public) {
    const fill = Math.max(0, (L.publicFill || 6) - humans);
    const pct = L.autoIn != null ? Math.max(0, Math.min(100, (1 - L.autoIn / 15) * 100)) : 0;
    const mMin = bn(((L.modes && L.modes[L.mode]?.total) || 180) / 60);
    const mName = esc(MODE_BN[L.mode] || 'দ্রুত ম্যাচ');
    if (G._startingAt) {
      const s = Math.floor((Date.now() - G._startingAt) / 1000) + 1;
      $('bstart').hidden = false; $('bstart').disabled = true; $('bstart').textContent = `শুরু হচ্ছে… ${bn(s)}`;
      $('pubinfo').innerHTML = `<b>ম্যাচ শুরু হচ্ছে… ${bn(s)}</b>মানচিত্র ও খেলোয়াড় প্রস্তুত হচ্ছে<span class="pub-bar"><i style="width:${Math.min(100, s * 20)}%"></i></span>`;
    } else {
      $('pubinfo').innerHTML = L.state === 'playing' ? '<b>ম্যাচ চলছে</b>পরের ম্যাচে আপনি খেলবেন।'
        : !allReady ? `<b>প্রস্তুত হোন</b>সবাই "প্রস্তুত" চাপলে "এখনই শুরু করুন" চালু হবে (${bn(humans)} জন অনলাইন${fill ? ` + ${bn(fill)} বট` : ''})`
        : `<b>সবাই প্রস্তুত ✓</b>এখন নিচের "এখনই শুরু করুন" বাটনে চাপুন (${bn(humans)} জন অনলাইন${fill ? ` + ${bn(fill)} টা বট` : ''}) · ${mName} (${mMin} মিনিট)`;
      $('bstart').hidden = L.state !== 'lobby'; $('bstart').disabled = !allReady; $('bstart').textContent = 'এখনই শুরু করুন';
    }
    $('startreason').textContent = !allReady ? 'শুরু করতে আগে "প্রস্তুত" বাটনে ক্লিক করুন' : '';
    $('bready').hidden = L.state !== 'lobby';
    $('waitmsg').textContent = 'অন্য খেলোয়াড় এলে তারা এই রুমে যোগ দেবে। খালি জায়গা বট দিয়ে ভরা হবে।';
    $('waitmsg').hidden = false;
  } else {
    $('bstart').hidden = !host; $('bready').hidden = false;
    const lackPlayers = humans + (L.bots || 0) < L.minPlayers;
    if (G._startingAt) {
      const s = Math.floor((Date.now() - G._startingAt) / 1000) + 1;
      $('bstart').disabled = true; $('bstart').textContent = `শুরু হচ্ছে… ${bn(s)}`;
    } else {
      $('bstart').textContent = 'ম্যাচ শুরু করুন';
      $('bstart').disabled = lackPlayers || !allReady || L.state !== 'lobby';
    }
    $('startreason').textContent = !host ? '' : L.state !== 'lobby' ? 'ম্যাচ চলছে' : lackPlayers ? `কমপক্ষে ${bn(L.minPlayers)} জন লাগবে` : !allReady ? 'সবাই প্রস্তুত না হলে শুরু করা যাবে না' : '';
    const hasBots = (L.bots || 0) > 0;
    $('waitmsg').hidden = hasBots && L.state === 'lobby' && !lackPlayers;
    $('waitmsg').textContent = L.state === 'playing' ? 'একটা ম্যাচ চলছে। আপনি দর্শক হিসেবে দেখছেন, পরের ম্যাচে খেলবেন।'
      : host ? (lackPlayers ? 'একা খেলতে বট যোগ করুন, অথবা লিংক কপি করে বন্ধুদের পাঠান।' : 'সবাই এলে ম্যাচ শুরু করুন।') : 'হোস্ট ম্যাচ শুরু করবে।';
  }
  const isReady = !!(me && me.ready);
  $('bready').textContent = isReady ? 'প্রস্তুত ✓' : 'প্রস্তুত';
  $('bready').classList.toggle('ready', isReady);
  if (!G.match && G.inRoom && L.state === 'lobby') {
    voice.update(L.players.filter(p => p.connected && p.id !== G.id).map(p => ({ id: p.id, name: p.name })));
  }
}
function leaveToStart() {
  G._startingAt = 0; clearInterval(G._startTickTimer);
  // the saved session would auto-rejoin this same room on the next page
  // load — leaving must clear it, or a quick-match room (which auto-starts
  // the next match 15 s after the last one) drags the player straight back in
  store.del('dhaoa.session', sessionStorage);
  G.inRoom = false; try { G.ws && G.ws.close(); } catch { }
  voice.stop();
  endMatchView(); $('room').hidden = true; $('join').hidden = false; $('lobby').hidden = false; $('lobby').classList.remove('in-room'); checkLobbyFit();
}

// Leave the room entirely (the server drops us from the roster at once)
// and go back to the start screen. Used by the results screen and the room
// lobby — the only exits from a quick-match room, whose next match
// auto-starts 15 s after the previous one ends.
function leaveRoom() { send({ t: 'leave' }); setTimeout(leaveToStart, 200); }

setInterval(() => {
  if (G.ws && G.ws.readyState === 1 && G.inRoom) {
    try { G.ws.send(JSON.stringify({ t: 'ping', ts: performance.now() })); } catch {}
  }
}, 2000);
const PHASE = (k, n, final) => k === 'hide' ? 'লুকানোর সময়' : k === 'shrink' ? (final ? 'শেষ জোন ছোট হচ্ছে' : `জোন ছোট হচ্ছে (${n})`) : final ? 'শেষ শিকার' : `শিকার ${n}`;

function startMatch(m, spectate) {
  G._startingAt = 0; clearInterval(G._startTickTimer);
  G.match = m;
  G._lastSeq = null; G._lostPkts = 0; G._recvPkts = 0; G.lossPct = 0;
  G._lastSnapPerf = 0; G.jitterMs = 0; G._badNetSince = 0; G._badNetAt = 0; G.offset = null;
  if (m.zone && m.pi != null) {
    G.snap = { pi: m.pi, pleft: m.pleft || 0, zone: m.zone, next: m.next ?? null, pl: [], ml: m.total, hc: 0, hd: 0 };
    G.snapAt = Date.now();
  }
  ctl.cfg = { ...DEFAULT_CFG, ...m.cfg };
  G.roster = new Map(m.roster.map(r => [r.id, r.name]));
  G.rosterPid = new Map(m.roster.map(r => [r.id, r.pid || null]));
  G.rosterBot = new Map(m.roster.map(r => [r.id, !!r.bot]));
  G.rosterCaps = new Map(m.roster.map(r => [r.id, 0]));
  G.rosterState = new Map(m.roster.map(r => [r.id, r.id === G.id && !spectate ? (m.you.role === 'hunter' ? 'hunter' : 'hider') : 'alive']));
  G.rosterChar = new Map(m.roster.map(r => [r.id, r.char]));
  G.rosterLook = new Map(m.roster.map(r => [r.id, r.look]));
  for (const c of new Set(m.roster.map(r => r.char))) chars.template(c).catch(() => { });
  G.role = spectate ? 'spectator' : m.you.role;
  G.alive = !spectate && m.you.alive;
  for (const a of G.avatars.values()) a.dispose();
  G.avatars.clear();
  G.me = new PlayerAvatar(world.scene, chars, G.id, '', m.you.look || m.you.char || 'xbot');
  G.myChar = m.you.char || 'xbot';
  G.me.setRole(G.role === 'hunter' ? 'hunter' : 'hider');
  const charLd = $('charloading');
  if (charLd && G.alive) {
    charLd.hidden = false;
    const hideCharLd = () => { if (charLd) charLd.hidden = true; };
    const charLdTimer = setTimeout(hideCharLd, 8000);
    G.me.ready.then(inst => {
      clearTimeout(charLdTimer);
      hideCharLd();
      if (!inst && G.match) toast('চরিত্র লোড ব্যর্থ হয়েছে — পুনরায় চেষ্টা করুন');
    });
  }
  ctl.place(m.you.x, m.you.z, m.you.yaw);
  places.ensureAround(m.you.x, m.you.z, 700);
  ctl.pitch = 0.18; ctl.camSnap = true;
  ctl.stamina = ctl.cfg.stamina.max; ctl.pf = 1; ctl.crouch = false;
  ctl.mode = G.alive ? 'play' : 'spectate';
  ctl.spectateMode = 'follow';
  ctl.spectateTarget = null;
  G.specId = null;
  if (!G.alive) { ctl.y = 90; ctl.pitch = 0.7; G.me.setVisible(false); }
  ctl.enabled = true;
  world.setFog(...world.fogBase);
  $('lobby').hidden = true; $('results').hidden = true;
  $('spec').hidden = G.alive;
  // Match-start loading screen + 5s watchdog so we never show an empty scene with HUD only
  const ml = $('matchload'), mlTitle = $('mltitle'), mlStage = $('mlstage'), mlBar = $('mlbar'), mlActs = $('mlactions');
  let charDone = !G.alive;
  if (G.alive && G.me?.ready) G.me.ready.then(() => { charDone = true; }).catch(() => { charDone = true; });
  world.focus(m.you.x, m.you.z, 1);
  if (ml) {
    $('hud').hidden = true;
    ml.hidden = false;
    if (mlActs) mlActs.hidden = true;
    if (mlTitle) mlTitle.textContent = 'ম্যাচ প্রস্তুত হচ্ছে…';
    if (mlStage) mlStage.textContent = 'মানচিত্রের তথ্য লোড হচ্ছে…';
    if (mlBar) mlBar.style.width = '25%';
    const tStart = performance.now();
    let retriedOnce = false;
    if (G._mlTimer) clearInterval(G._mlTimer);
    G._mlTimer = setInterval(() => {
      if (!G.match) { clearInterval(G._mlTimer); ml.hidden = true; return; }
      const chunkOk = world.isLoaded(m.you.x, m.you.z);
      const pct = chunkOk ? (charDone ? 100 : 75) : (world.inflight.size > 0 ? 45 : 25);
      if (mlBar) mlBar.style.width = pct + '%';
      if (mlStage) mlStage.textContent = !chunkOk ? 'ভবন ও রাস্তা তৈরি হচ্ছে…' : !charDone ? 'চরিত্র লোড হচ্ছে…' : 'প্রস্তুত!';
      if (chunkOk && charDone) {
        clearInterval(G._mlTimer); G._mlTimer = null;
        ml.hidden = true;
        $('hud').hidden = false;
        if (tc) tc.show(true);
        updateLockHint();
        return;
      }
      const elapsed = performance.now() - tStart;
      if (elapsed > 5000 && !retriedOnce && !chunkOk) {
        retriedOnce = true;
        console.warn('[watchdog] scene has 0 loaded chunks after 5s — retrying assets', { packErrors: world.packErrors, inflight: world.inflight.size });
        world.retryFailedChunks(m.you.x, m.you.z, 1);
      }
      if (elapsed > 10000 && !chunkOk) {
        clearInterval(G._mlTimer); G._mlTimer = null;
        if (mlTitle) mlTitle.textContent = 'ম্যাপ লোড হয়নি';
        if (mlStage) mlStage.textContent = 'সার্ভার থেকে শহরের ডেটা আসতে দেরি হচ্ছে। আবার চেষ্টা করুন।';
        if (mlActs) mlActs.hidden = false;
      }
    }, 100);
  } else {
    $('hud').hidden = false;
    if (tc) tc.show(true);
  }
  updateRotate();
  $('role').className = 'pill ' + (G.role === 'hunter' ? 'hunter' : G.role === 'hider' ? 'hider' : '');
  updateRoleBadge();
  if (!m.resumed && !spectate) center(G.role === 'hunter' ? 'আপনি শিকারি' : 'আপনি লুকানো খেলোয়াড়', G.role === 'hunter' ? 'লুকানোর সময় শেষ হলে সবাইকে খুঁজে ছুঁয়ে দিন' : `${mmss(m.phases[0].dur)} সময়ের মধ্যে ${m.area.bn}-এ লুকিয়ে পড়ুন`, 3500);
  sound.cue('phase');
  sound.musicMode('match'); // background music gets tenser in a match
  voice.startMatch(G.id); // proximity voice chat opens with the match
  acquireWakeLock();
  if (SHOW_DBG) send({ t: 'aidebug', v: true });
  $('c').focus();
}

const MODE_NAME_BN = { 'Quick Match': 'কুইক ম্যাচ', 'Classic Match': 'ক্লাসিক ম্যাচ', 'Extended Match': 'বড় ম্যাচ' };
function updateRoleBadge() {
  const m = G.match; if (!m) return;
  const label = G.role === 'hunter' ? 'HUNTER · শিকারি' : G.role === 'hider' ? 'HIDER · লুকানো' : G.role === 'eliminated' ? 'বাদ পড়েছেন' : 'দর্শক';
  const road = places.nearestRoad(ctl.x, ctl.z);
  const loc = road ? `আপনি আছেন: ${m.area.bn}, ${road}` : `আপনি আছেন: ${m.area.bn}`;
  $('role').innerHTML = `${label}<small>${esc(loc)} · ${esc(MODE_NAME_BN[m.modeName] || m.modeName)}</small>`;
  $('role').className = 'pill ' + (G.role === 'hunter' ? 'hunter' : G.role === 'hider' ? 'hider' : '');
}

function center(big, small = '', ms = 2500) {
  $('center').innerHTML = `${esc(big)}${small ? `<small>${esc(small)}</small>` : ''}`;
  clearTimeout(center.h); center.h = setTimeout(() => { $('center').innerHTML = ''; }, ms);
}
function feed(text, cls) {
  const d = document.createElement('div'); d.className = cls || ''; d.textContent = text;
  $('feed').prepend(d); while ($('feed').children.length > 5) $('feed').lastChild.remove();
  setTimeout(() => d.classList.add('fade'), 4600);
  setTimeout(() => d.remove(), 5100);
}

// catch moment (Task C): hit sound + camera shake + a white-red flash +
// ~0.4 s slow-motion, for the Hunter and the caught Hider only. The kick
// animation (added earlier) keeps playing underneath — this complements it.
// Everything here is visual/audio only: the server tick, roles, speeds and
// rules never change, and the slow-mo only stretches character animations
// on this client (see CharacterInstance.timeScale). On low quality, or with
// prefers-reduced-motion, the visuals are skipped; the hit sound still
// plays (it costs nothing and goes through the same master gain as the
// other cues).
function catchFeel(involved) {
  sound.cue('hit');
  if (!involved) return;
  if (world.quality === 'low' || world.quality === 'ultralow' || REDUCED_MOTION) return;
  ctl.catchHit();
  const f = $('catchflash');
  f.style.transition = 'none'; f.style.opacity = '0.55';
  requestAnimationFrame(() => { f.style.transition = 'opacity .45s ease-out'; f.style.opacity = '0'; });
  G.slowmoUntil = performance.now() + 400;
}

function onSnap(s) {
  const t = Date.now();
  const pNow = performance.now();
  // Measure snapshot jitter, rate, and packet loss
  if (G._lastSnapPerf) {
    const interval = pNow - G._lastSnapPerf;
    const j = Math.min(120, Math.abs(interval - 50));
    G.jitterMs = G.jitterMs == null ? j : G.jitterMs * 0.88 + j * 0.12;
    G.snapRate = G.snapRate == null ? (1000 / Math.max(1, interval)) : G.snapRate * 0.85 + (1000 / Math.max(1, interval)) * 0.15;
  }
  G._lastSnapPerf = pNow;
  if (typeof s.seq === 'number') {
    let lost = 0;
    if (G._lastSeq != null && s.seq > G._lastSeq + 1) {
      lost = s.seq - G._lastSeq - 1;
    }
    G._lostPkts = (G._lostPkts || 0) * 0.96 + lost;
    G._recvPkts = (G._recvPkts || 0) * 0.96 + 1;
    G._lastSeq = s.seq;
    const tot = G._recvPkts + G._lostPkts;
    G.lossPct = tot > 0 ? (G._lostPkts / tot) * 100 : 0;
  }
  const badNet = (G.rttP95 > 1200) || ((G.lossPct || 0) > 20);
  if (badNet) {
    if (!G._badNetSince) G._badNetSince = pNow;
    if (pNow - G._badNetSince >= 8000 && pNow - (G._badNetAt || 0) > 60000) {
      G._badNetAt = pNow;
      toast('সংযোগ দুর্বল — নেটওয়ার্ক স্থিতিশীল নয়');
    }
  } else {
    G._badNetSince = 0;
  }
  const off = s.st - t;
  G.offset = G.offset == null ? off : (off > G.offset ? G.offset * 0.7 + off * 0.3 : G.offset * 0.98 + off * 0.02);
  G.snap = s; G.snapAt = t;
  // Instant next-zone reveal + banner when a new nextZone appears
  const nk = s.next ? `${Math.round(s.next.x)},${Math.round(s.next.z)},${s.next.r}` : '';
  if (nk && nk !== G._lastNextKey) {
    G._lastNextKey = nk;
    if (!s.next.sh && G.match) {
      const zb = $('zonebanner');
      if (zb) {
        const dn = Math.max(0, Math.hypot(s.next.x - ctl.x, s.next.z - ctl.z) - s.next.r);
        zb.textContent = dn > 0
          ? `নতুন জোন চিহ্নিত! ${bn(Math.round(dn))} মি ${bnDir(s.next.x - ctl.x, s.next.z - ctl.z)}`
          : 'নতুন জোন চিহ্নিত! (আপনি ভেতরে আছেন ✓)';
        zb.hidden = false;
        clearTimeout(G._zbTimer);
        G._zbTimer = setTimeout(() => { zb.hidden = true; }, 4000);
      }
      drawMini();
      if (bigOpen) drawBig();
    }
  } else if (!nk) {
    G._lastNextKey = '';
  }
  const me = s.me;
  if (G.match && me.role !== 'spectator') {
    const was = G.role;
    G.role = me.role;
    if (was === 'hider' && me.role === 'hunter') {
      G.me.setRole('hunter'); burst(world.scene, ctl.x, ctl.z, '#e2453c');
      center('আপনাকে ধরা হয়েছে!', 'আপনি এখন শিকারি। বাকিদের ধরুন।', 3200); sound.cue('infect'); vibrate([120, 60, 200]);
    }
    if (was !== 'eliminated' && me.role === 'eliminated' && G.alive) {
      G.alive = false; ctl.mode = 'spectate'; ctl.spectateMode = 'follow'; ctl.spectateTarget = null; G.specId = null;
      G.me.setVisible(false);
      $('spec').hidden = false; center('আপনি বাদ পড়েছেন', 'অন্য খেলোয়াড়ের POV দেখুন (Q/E পরিবর্তন · F ফ্রি ক্যামেরা)', 4000); sound.cue('lose'); vibrate([250]);
      sound.heartbeat(0);
      updateSpecUI();
    }
    if (was !== G.role) updateRoleBadge();
    ctl.pf = me.pf;
    if (Math.abs(ctl.stamina - me.st) > 12) ctl.stamina = me.st;
  }
  // remote players
  const seen = new Set();
  for (const r of s.pl) {
    const [id, x, y, z, yaw, hunter, crouch] = r;
    if (id === G.id) continue;
    seen.add(id);
    let a = G.avatars.get(id);
    if (!a) { a = new PlayerAvatar(world.scene, chars, id, (G.roster && G.roster.get(id)) || 'Player', (G.rosterLook && G.rosterLook.get(id)) || (G.rosterChar && G.rosterChar.get(id)) || 'xbot'); G.avatars.set(id, a); }
    a.setRole(hunter ? 'hunter' : 'hider');
    a.buf.push({ t: s.st, x, y, z, yaw, crouch });
    if (a.buf.length > 20) a.buf.shift();
    a.lastSeen = t;
  }
  for (const [id, a] of G.avatars) if (!seen.has(id)) { a.setVisible(false); if (t - (a.lastSeen || 0) > 5000) { a.dispose(); G.avatars.delete(id); } }
}

function onEvent(e) {
  const mine = e.id === G.id;
  const avatarOf = id => (id === G.id ? G.me : G.avatars.get(id));
  switch (e.k) {
    case 'phase':
      if (e.first) break;
      if (e.key === 'hunt' && e.n === 1) { center('শিকার শুরু!', G.role === 'hunter' ? 'খুঁজে ছুঁয়ে দিন' : 'লুকিয়ে থাকুন, হার্টবিট শুনুন', 2600); sound.cue('countdown'); }
      else if (e.key === 'shrink') {
        const zb = $('zonebanner');
        if (zb) {
          zb.textContent = e.final ? 'শেষ জোন ছোট হচ্ছে — সাদা বৃত্তের ভেতরে চলে যান' : 'জোন ছোট হচ্ছে — সাদা বৃত্তের ভেতরে চলে যান';
          zb.hidden = false;
          clearTimeout(G._zbTimer);
          G._zbTimer = setTimeout(() => { zb.hidden = true; }, 4000);
        }
        sound.cue('alarm');
      }
      else if (e.key === 'hunt' && e.final) center('শেষ শিকার', 'সময় শেষ পর্যন্ত টিকে থাকুন', 2600);
      sound.cue('phase');
      break;
    case 'zone': feed('পরের জোন ঘোষণা হয়েছে (সাদা বৃত্ত)', 'yel'); sound.cue('zone'); break;
    case 'convert': {
      G.rosterState?.set(e.id, 'infected');
      if (e.by) G.rosterCaps?.set(e.by, (G.rosterCaps.get(e.by) || 0) + 1);
      feed(`${e.byName} ধরেছে ${e.name}-কে → এখন শিকারি (${e.hunters}/${e.cap})`, 'red');
      if (!$('scoreboard').hidden) renderScoreboard();
      const a = G.avatars.get(e.id); if (a) burst(world.scene, a.root.position.x, a.root.position.z, '#e2453c');
      // the catch kick: Hunter kicks, caught player stumbles (visual only, ~0.9s)
      const hunter = avatarOf(e.by); if (hunter) hunter.kick();
      const victim = avatarOf(e.id); if (victim) victim.stumble();
      catchFeel(e.by === G.id || mine); // shake + flash + slow-mo for the two involved
      sound.cue('sting'); // convert sting for everyone watching
      if (e.by === G.id) { center('ধরেছেন!', `${e.name} এখন আপনার দলে`, 1800); sound.cue('capture'); }
      // a bystander only got a feed line before — make the infection
      // impossible to miss: a centre banner as well (the victim's own
      // banner comes from the role flip in onSnap)
      else if (!mine) { center(`${e.name} এখন শিকারি!`, `${e.byName} ধরেছে · শিকারি ${e.hunters}/${e.cap}`, 2200); sound.cue('infect'); }
      break;
    }
    case 'elim': {
      G.rosterState?.set(e.id, e.cause === 'captured' ? 'captured' : e.cause === 'zone' ? 'zone' : 'left');
      if (e.by) G.rosterCaps?.set(e.by, (G.rosterCaps.get(e.by) || 0) + 1);
      const txt = e.cause === 'captured' ? `${e.byName} ধরেছে ${e.name}-কে · শিকারি পূর্ণ, তাই বাদ` : e.cause === 'zone' ? `${e.name} জোনের বাইরে বাদ পড়েছে` : `${e.name} চলে গেছে`;
      if (!$('scoreboard').hidden) renderScoreboard();
      feed(txt, e.cause === 'zone' ? 'blue' : 'red');
      const a = avatarOf(e.id);
      if (a) {
        burst(world.scene, a.root.position.x, a.root.position.z, '#ffffff');
        if (e.cause === 'captured' && e.by) {
          // caught by a Hunter: play the kick first, hide the victim after it
          const hunter = avatarOf(e.by); if (hunter) hunter.kick();
          a.stumble();
          catchFeel(e.by === G.id || mine); // shake + flash + slow-mo for the two involved
          setTimeout(() => { const cur = avatarOf(e.id); if (cur === a) cur.setVisible(false); }, 900);
        } else {
          a.setVisible(false);
        }
      }
      if (e.by === G.id) { center('ধরেছেন!', `${e.name} বাদ পড়েছে`, 1800); sound.cue('capture'); } else if (!mine) sound.cue('elim');
      break;
    }
    case 'promote': feed(`${e.name} এখন শিকারি (আগের শিকারি চলে গেছে)`, 'red'); if (mine) center('আপনি এখন শিকারি', 'শিকারি চলে যাওয়ায় আপনাকে বাছাই করা হয়েছে', 3000); break;
    case 'left': G.rosterState?.set(e.id, 'left'); feed(`${e.name} খেলা ছেড়ে গেছে`); if (!$('scoreboard').hidden) renderScoreboard(); break;
  }
}

function renderScoreboard() {
  if (!G.match || !$('sbtbody')) return;
  const plMap = new Map((G.snap?.pl || []).map(r => [r[0], r]));
  const STATE_LBL = {
    hunter: '<span class="rchip win">🔍 শিকারি</span>',
    infected: '<span class="rchip win">🔍 সংক্রমিত</span>',
    hider: '<span class="rchip">🙈 লুকানো</span>',
    alive: '<span class="rchip">জীবিত</span>',
    captured: '<span class="rchip out">✕ ধরা পড়ে বাদ</span>',
    zone: '<span class="rchip out">✕ জোনে বাদ</span>',
    left: '<span class="rchip out">✕ চলে গেছে</span>',
  };
  const rows = [...G.roster.entries()].map(([id, name]) => {
    const live = plMap.get(id);
    let st = G.rosterState?.get(id) || 'alive';
    if (live) st = live[5] ? (st === 'infected' ? 'infected' : 'hunter') : (id === G.id ? 'hider' : 'alive');
    const caps = G.rosterCaps?.get(id) || 0;
    const pid = G.rosterPid?.get(id);
    const bot = G.rosterBot?.get(id);
    return { id, name, st, caps, pid, bot };
  }).sort((a, b) => (b.caps - a.caps) || a.name.localeCompare(b.name));
  $('sbtbody').innerHTML = rows.map((r, i) => `<tr class="${r.id === G.id ? 'me' : ''}">` +
    `<td class="num">${bn(i + 1)}</td>` +
    `<td><span class="res-pname"><span>${esc(r.name)}${r.id === G.id ? ' (আপনি)' : ''}</span>${!r.bot ? friendBtnHtml(r.pid, r.name) : ''}</span></td>` +
    `<td>${STATE_LBL[r.st] || r.st}</td>` +
    `<td class="num">${bn(r.caps)}</td>` +
    `</tr>`).join('');
}
function toggleScoreboard(v) {
  if (!$('scoreboard')) return;
  $('scoreboard').hidden = !v;
  ctl.lookPaused = v || bigOpen;
  if (v) renderScoreboard();
  else if (!TOUCH && G.match && document.pointerLockElement !== $('c')) ctl.lock();
  updateLockHint();
}
if ($('btab')) $('btab').onclick = () => toggleScoreboard($('scoreboard').hidden);
if ($('bsbclose')) $('bsbclose').onclick = () => toggleScoreboard(false);
document.addEventListener('keydown', e => {
  if (e.code === 'Tab' && G.match && !(e.target && e.target.tagName === 'INPUT')) {
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) toggleScoreboard($('scoreboard').hidden);
  } else if (e.code === 'Escape' && G.match && !$('scoreboard').hidden) {
    toggleScoreboard(false);
  }
}, true);

const bnFmt = new Intl.NumberFormat('bn-BD');
const bnNum = n => bnFmt.format(Number(n) || 0);
const bnTime = s => bn(mmss(s));
const RES_MODE_BN = { 'Quick Match': 'দ্রুত ম্যাচ', 'Classic Match': 'ক্লাসিক ম্যাচ', 'Extended Match': 'বড় ম্যাচ' };

function onEnd(m) {
  const areaBn = G.match?.area?.bn || OV.places.find(p => p[1] === m.area)?.[2] || m.area;
  const me = m.results.find(r => r.id === G.id);
  endMatchView();
  $('results').hidden = false;

  const h = $('rwin');
  h.className = m.winner;
  h.textContent = m.winner === 'hunters' ? 'শিকারিরা জিতেছে' : 'লুকানোরা জিতেছে';

  // Outcome derived strictly from player's FINAL side (me.won / final role)
  const badge = $('rbadge');
  const card = $('rescard');
  card.classList.toggle('is-win', !!(me && me.won));
  if (me) {
    badge.hidden = false;
    badge.className = 'res-badge ' + (me.won ? 'win' : 'lose');
    badge.textContent = me.won ? 'আপনি বিজয়ী দলে ✓' : 'আপনি হেরেছেন';
    sound.cue(me.won ? 'win' : 'lose');
  } else {
    badge.hidden = false;
    badge.className = 'res-badge spec';
    badge.textContent = 'দর্শক · ম্যাচ শেষ';
  }

  const EXPLAIN = {
    infected: 'আপনি লুকানো হিসেবে শুরু করে সংক্রমিত হয়ে শিকারি দলে যোগ দিয়েছেন',
    hunter: 'আপনি শুরু থেকেই শিকারি দলে ছিলেন',
    survived: 'আপনি শেষ পর্যন্ত লুকিয়ে টিকে ছিলেন',
    captured: 'ধরা পড়ে বাদ',
    zone: 'জোনের বাইরে বাদ',
    left: 'ম্যাচ ছেড়ে গেছেন',
  };
  $('rsub').textContent = me
    ? (EXPLAIN[me.status] || '')
    : (m.winner === 'hiders' ? `${bnNum(m.survivingHiders)} জন লুকানো শেষ পর্যন্ত টিকে ছিল` : 'সব লুকানো ধরা পড়েছে');

  const stats = [
    [m.winner === 'hunters' ? 'শিকারি' : 'লুকানো', 'বিজয়ী দল'],
    [bnNum(m.survivingHiders), 'টিকে থাকা লুকানো'],
    [bnNum(m.totalHunters), 'মোট শিকারি'],
    [bnNum(m.captured), 'ধরা পড়েছে'],
    [bnTime(m.duration), 'ম্যাচের সময়'],
  ];
  $('rstats').innerHTML = stats.map(s => `<div><b>${esc(s[0])}</b><span>${esc(s[1])}</span></div>`).join('');

  const modeBn = RES_MODE_BN[m.modeName] || MODE_NAME_BN[m.modeName] || m.modeName;
  $('rinfo').textContent = `📍 ${areaBn} · ${modeBn} · সীমা ${bnNum(m.cap)}/${bnNum(m.startPlayers)} · ${bnTime(m.duration)}`;

  const ST = { survived: 'বেঁচে ছিল', hunter: 'শিকারি', infected: 'সংক্রমিত → শিকারি', captured: 'ধরা পড়ে বাদ', zone: 'জোনে বাদ', left: 'চলে গেছে' };
  const rows = [...m.results].sort((a, b) => (b.won - a.won) || (b.captures - a.captures) || (b.time - a.time));
  const mvpId = rows.reduce((best, r) => {
    if (!best) return r;
    const sA = r.captures * 1000 + r.time, sB = best.captures * 1000 + best.time;
    return sA > sB ? r : best;
  }, null)?.id;

  $('rtable').tBodies[0].innerHTML = rows.map((r, i) => {
    const startTxt = r.startRole === 'hunter' ? '🔍 শিকারি' : '🙈 লুকানো';
    const resChip = r.won ? '<span class="rchip win">✓ বিজয়ী</span>' : '<span class="rchip out">✕ বাদ</span>';
    const conv = r.convertedAt != null && r.status !== 'hunter' ? ` (${bnTime(r.convertedAt)})` : '';
    const meChip = r.id === G.id ? '<span class="rchip me">আপনি</span>' : '';
    const mvpChip = r.id === mvpId ? '<span class="rchip mvp">🏆 MVP</span>' : '';
    const fChip = !r.bot ? friendBtnHtml(r.pid, r.name) : '';
    return `<tr class="${r.won ? 'won' : ''} ${r.id === G.id ? 'me' : ''}">` +
      `<td class="num">${bnNum(i + 1)}</td>` +
      `<td><span class="res-pname"><span>${esc(r.name)}</span>${meChip}${mvpChip}${fChip}</span></td>` +
      `<td>${startTxt}</td>` +
      `<td>${resChip} ${esc(ST[r.status] || r.status)}${conv}</td>` +
      `<td class="num">${bnNum(r.captures)}</td>` +
      `<td class="num">${bnTime(r.time)}</td>` +
      `</tr>`;
  }).join('');
}

function endMatchView() {
  G.match = null; G.snap = null; G.alive = false; G.role = null; G.pings = [];
  G.slowmoUntil = 0; CharacterInstance.timeScale = 1; // never leave slow-mo stuck on
  ctl.enabled = false; ctl.shake = 0; ctl.catchShake = 0; document.exitPointerLock && document.exitPointerLock();
  for (const a of G.avatars.values()) a.dispose(); G.avatars.clear();
  if (G.me) { G.me.dispose(); G.me = null; }
  zoneView.hide(); toggleBig(false);
  if (G._mlTimer) { clearInterval(G._mlTimer); G._mlTimer = null; }
  if ($('matchload')) $('matchload').hidden = true;
  if ($('charloading')) $('charloading').hidden = true;
  $('hud').hidden = true; $('zonepill').hidden = true; $('leaveconfirm').hidden = true; if ($('scoreboard')) $('scoreboard').hidden = true; sound.heartbeat(0); sound.musicStop();
  releaseWakeLock();
  voice.stop(); sound.ambientStop(); // voice mesh + ambient beds close with the match
  if (tc) tc.show(false);
  $('rotate').hidden = true;
  $('vignette').style.opacity = 0; $('outside').style.opacity = 0;
}

if ($('mlretry')) $('mlretry').onclick = () => {
  if (!G.match) return;
  if ($('mlactions')) $('mlactions').hidden = true;
  if ($('mltitle')) $('mltitle').textContent = 'আবার চেষ্টা করা হচ্ছে…';
  if ($('mlstage')) $('mlstage').textContent = 'ভবন ও রাস্তা লোড হচ্ছে…';
  world.retryFailedChunks(ctl.x, ctl.z, 1);
  setTimeout(() => {
    if (G.match && world.isLoaded(ctl.x, ctl.z)) {
      if ($('matchload')) $('matchload').hidden = true;
      $('hud').hidden = false;
    } else if (G.match && $('mlactions')) {
      $('mlactions').hidden = false;
    }
  }, 4000);
};
if ($('mlleave')) $('mlleave').onclick = () => leaveRoom();
world.onContextLost = () => toast('গ্রাফিক্স পুনর্গঠন হচ্ছে…');
world.onContextRestored = () => { if (G.match) world.focus(ctl.x, ctl.z, 1); else world.focus(mirpur.x, mirpur.z, 2); };

// touch controls (phones / tablets)
if (TOUCH) tc = new TouchControls(ctl, { onMap: () => toggleBig(!bigOpen), onCatch: () => triggerHunterCatch() });
if (TOUCH && $('tfull')) { $('tfull').hidden = false; $('tfull').onclick = () => goFullscreen(); }
if (TOUCH && $('btab')) $('btab').textContent = '👥 তালিকা';
let wakeLock = null;
async function acquireWakeLock() { try { if ('wakeLock' in navigator && !wakeLock) wakeLock = await navigator.wakeLock.request('screen'); } catch { } }
function releaseWakeLock() { try { wakeLock && wakeLock.release(); wakeLock = null; } catch { } }
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && G.match) acquireWakeLock();
  if (!document.hidden && G.inRoom && (!G.ws || G.ws.readyState > 1)) onDrop();
});
const SHOW_DBG = new URLSearchParams(location.search).get('debug') === '1';
const vibrate = p => { if (TOUCH && navigator.vibrate) try { navigator.vibrate(p); } catch { } };
let rotateDismissed = false;
function updateRotate() { $('rotate').hidden = !(TOUCH && G.match && !rotateDismissed && innerHeight > innerWidth); }
$('brotate').onclick = () => { rotateDismissed = true; updateRotate(); };
addEventListener('resize', updateRotate);
function goFullscreen() {
  if (!TOUCH || document.fullscreenElement) return;
  const el = document.documentElement;
  try {
    const p = el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : null;
    if (p && p.then) p.then(() => { try { screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape').catch(() => { }); } catch { } }).catch(() => { });
  } catch { }
}

// mouse-look prompt: desktop only; shown whenever unlocked during match (unless map/confirm open)
let lockErrAt = 0;
ctl.onLockFail = () => { lockErrAt = performance.now(); updateLockHint(); };
$('lockhint').onclick = () => { sound.unlock(); ctl.lock(); };
function updateLockHint() {
  if (TOUCH) { $('lockhint').hidden = true; return; }
  const locked = document.pointerLockElement === $('c');
  document.body.classList.toggle('locked', locked);
  const modalOpen = bigOpen || !$('leaveconfirm').hidden || ($('scoreboard') && !$('scoreboard').hidden);
  const show = !!G.match && !$('hud').hidden && !locked && !modalOpen;
  const h = $('lockhint');
  h.hidden = !show;
  if (show) {
    const cooling = performance.now() - lockErrAt < 1800;
    h.querySelector('b').textContent = 'ক্লিক করে খেলা চালু করুন';
    h.querySelector('span').textContent = cooling ? 'এক সেকেন্ড পরে আবার ক্লিক করুন' : 'Esc চাপলে মাউস ছাড়া পাবে';
  }
}
document.addEventListener('pointerlockchange', updateLockHint);
document.addEventListener('pointerlockerror', () => { lockErrAt = performance.now(); updateLockHint(); });
addEventListener('focus', updateLockHint);
let dbgOpen = SHOW_DBG;
addEventListener('keydown', e => {
  if (e.code === 'F3' && G.match) {
    e.preventDefault();
    dbgOpen = !dbgOpen;
    if ($('dbg')) $('dbg').hidden = !dbgOpen;
    if (dbgOpen) console.info('[input/dbg] enabled', { pointerLock: document.pointerLockElement === $('c'), activeEl: document.activeElement?.tagName });
  }
});

// Compass bar (N, NE, E, SE, S, SW, W, NW)
const COMP_MARKS = [[0, 'N'], [45, 'NE'], [90, 'E'], [135, 'SE'], [180, 'S'], [225, 'SW'], [270, 'W'], [315, 'NW']];
function updateCompass() {
  const tr = $('compasstrack'); if (!tr) return;
  const deg = ((ctl.yaw * 180 / Math.PI) % 360 + 360) % 360;
  const w = tr.parentElement.clientWidth || 320, pxPerDeg = w / 140;
  let html = '';
  for (const [d, lbl] of COMP_MARKS) {
    let diff = ((d - deg + 540) % 360) - 180;
    if (Math.abs(diff) <= 75) html += `<span class="${lbl.length === 1 ? 'card' : ''}" style="left:${(w / 2 + diff * pxPerDeg).toFixed(1)}px">${lbl}</span>`;
  }
  if (G.snap?.zone) {
    const ztgt = G.snap.next || G.snap.zone;
    const zbear = ((Math.atan2(ztgt.x - ctl.x, ztgt.z - ctl.z) * 180 / Math.PI) % 360 + 360) % 360;
    const zdiff = ((zbear - deg + 540) % 360) - 180;
    if (Math.abs(zdiff) <= 75) {
      html += `<span class="czone" style="left:${(w / 2 + zdiff * pxPerDeg).toFixed(1)}px" title="সেফ জোন">◎</span>`;
    }
  }
  if (G.role === 'hunter' && G.pings?.length) {
    const nowP = performance.now();
    const alivePings = G.pings.filter(p => p.until > nowP);
    if (alivePings.length) {
      let best = alivePings[0], bd = Infinity;
      for (const pg of alivePings) { const dd = Math.hypot(pg.x - ctl.x, pg.z - ctl.z); if (dd < bd) { bd = dd; best = pg; } }
      const bear = ((Math.atan2(best.x - ctl.x, best.z - ctl.z) * 180 / Math.PI) % 360 + 360) % 360;
      const diff = ((bear - deg + 540) % 360) - 180;
      if (Math.abs(diff) <= 75) {
        const col = best.kind === 'radar' ? '#ff5a52' : '#ffc53d';
        html += `<span style="left:${(w / 2 + diff * pxPerDeg).toFixed(1)}px;color:${col};font-weight:800">●</span>`;
      }
    }
  }
  tr.innerHTML = html;
}

// Hunter catch prompt (E / Click) when a hider is within catch range
function triggerHunterCatch() {
  if (!G.alive || G.role !== 'hunter' || $('catchprompt').hidden) return;
  catchFeel(true);
  feed('একজন ধরা পড়েছে!', 'red');
}
addEventListener('keydown', e => { if (e.code === 'KeyE' && G.match && !e.repeat) triggerHunterCatch(); });
$('c').addEventListener('mousedown', e => { if (e.button === 0 && G.match && document.pointerLockElement === $('c')) triggerHunterCatch(); });

function spectateTargets() {
  const now = Date.now(), out = [];
  for (const [id, a] of G.avatars) {
    if (now - (a.lastSeen || 0) < 1500 && a.curX != null) out.push([id, a]);
  }
  return out;
}
function updateSpecUI() {
  const lbl = $('speclabel'), modeBtn = $('bspecmode'), prev = $('bspecprev'), next = $('bspecnext');
  if (!lbl || !modeBtn) return;
  const free = ctl.spectateMode === 'free';
  modeBtn.textContent = free ? 'প্লেয়ার POV' : 'ফ্রি ক্যামেরা';
  if (prev) prev.hidden = free;
  if (next) next.hidden = free;
  if (free) { lbl.textContent = 'ফ্রি ক্যামেরা · উড়ে উড়ে দেখুন'; return; }
  const list = spectateTargets();
  const idx = list.findIndex(([id]) => id === G.specId);
  if (idx < 0) { lbl.textContent = 'খেলোয়াড় খোঁজা হচ্ছে...'; return; }
  const [id, a] = list[idx];
  const name = (G.roster && G.roster.get(id)) || a.name || 'Player';
  const roleBn = a.role === 'hunter' ? 'শিকারি' : 'লুকানো';
  lbl.textContent = `${name} · ${roleBn} (${idx + 1}/${list.length})`;
}
function setSpectateTarget(id, snapYaw = true) {
  G.specId = id;
  ctl.spectateMode = 'follow';
  const a = G.avatars.get(id);
  if (a && a.curX != null) {
    ctl.spectateTarget = { x: a.curX, y: a.curY, z: a.curZ, yaw: a.curYaw, crouch: a.curCrouch };
    if (snapYaw) { ctl.yaw = a.curYaw || 0; ctl.pitch = 0.16; ctl.camSnap = true; }
  }
  updateSpecUI();
}
function cycleSpectate(dir) {
  const list = spectateTargets();
  if (!list.length) return;
  const cur = list.findIndex(([id]) => id === G.specId);
  const nextIdx = cur < 0 ? 0 : (cur + dir + list.length) % list.length;
  setSpectateTarget(list[nextIdx][0], true);
}
function toggleSpectateMode() {
  if (ctl.spectateMode === 'follow') {
    ctl.spectateMode = 'free';
    ctl.spectateTarget = null;
    ctl.y = Math.max(ctl.y, 35);
    ctl.pitch = 0.55;
  } else {
    ctl.spectateMode = 'follow';
    const list = spectateTargets();
    if (list.length) setSpectateTarget(G.specId && G.avatars.has(G.specId) ? G.specId : list[0][0], true);
  }
  updateSpecUI();
}
$('bspecprev')?.addEventListener('click', () => cycleSpectate(-1));
$('bspecnext')?.addEventListener('click', () => cycleSpectate(1));
$('bspecmode')?.addEventListener('click', () => toggleSpectateMode());
addEventListener('keydown', e => {
  if (!G.match || ctl.mode !== 'spectate' || e.repeat) return;
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
  if (e.code === 'KeyQ' || e.code === 'BracketLeft') cycleSpectate(-1);
  else if (e.code === 'KeyE' || e.code === 'BracketRight') cycleSpectate(1);
  else if (e.code === 'KeyF') toggleSpectateMode();
});

// heartbeat visual pulse
sound.onBeat = lvl => {
  const v = $('vignette');
  v.style.transition = 'none'; v.style.opacity = String(0.18 + 0.72 * lvl);
  requestAnimationFrame(() => { v.style.transition = 'opacity .35s ease-out'; v.style.opacity = String(lvl * 0.3); });
  const h = document.querySelector('.heart'); if (h) { h.style.transform = 'scale(1.35)'; setTimeout(() => { h.style.transform = ''; }, 120); }
  if (lvl > 0.15) vibrate(lvl > 0.6 ? [35, 90, 25] : [20]);
};

// Zone timer pill (reference style: dark pill, ⚠, white mm:ss): countdown to
// the next shrink, remaining shrink time while shrinking, and metres left to
// reach the safe zone (0 when inside). All of it comes from the snapshot —
// phase index / time left / zone circles — so no server change was needed.
const BN_DIRS = ['উত্তরে', 'উত্তর-পূর্বে', 'পূর্বে', 'দক্ষিণ-পূর্বে', 'দক্ষিণে', 'দক্ষিণ-পশ্চিমে', 'পশ্চিমে', 'উত্তর-পশ্চিমে'];
function bnDir(dx, dz) {
  const deg = ((Math.atan2(dx, dz) * 180 / Math.PI) % 360 + 360) % 360;
  return BN_DIRS[Math.round(deg / 45) % 8];
}
function mmssBn(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const m = Math.floor(s / 60), r = s % 60;
  return `${bn(m)}:${r < 10 ? '০' : ''}${bn(r)}`;
}
function updateZonePill(s) {
  const pill = $('zonepill'); if (!pill || !G.match) return;
  const phases = G.match.phases || [];
  const hud = computeZoneHudState(s, phases, Date.now(), G.snapAt);
  if (!hud) { pill.hidden = true; return; }
  const { ph, pl, t, mode, ztimeText, invariantViolation } = hud;
  if (invariantViolation) {
    const nowMs = Date.now();
    if (nowMs - (G._zoneBugLogAt || 0) >= 1000) {
      G._zoneBugLogAt = nowMs;
      console.error('[zone-invariant] nextZone is null while shrink countdown is displayed', {
        pi: s.pi, ph, pleft: s.pleft, zone: s.zone, next: s.next, mode, t, ztimeText,
      });
    }
    if (nowMs - (G._zoneResyncAt || 0) >= 500) {
      G._zoneResyncAt = nowMs;
      send({ t: 'zone_resync' });
    }
  }
  const tgt = s.next || s.zone;
  const d = Math.max(0, Math.hypot(ctl.x - tgt.x, ctl.z - tgt.z) - tgt.r);
  const out = Math.hypot(ctl.x - s.zone.x, ctl.z - s.zone.z) > s.zone.r;
  const outDist = Math.max(0, Math.hypot(ctl.x - s.zone.x, ctl.z - s.zone.z) - s.zone.r);
  setTxt($('ztime'), ztimeText);
  if (out) {
    setTxt($('zdist'), `সেফ জোনে যেতে ${bn(Math.round(outDist || d))} মি ${bnDir(s.zone.x - ctl.x, s.zone.z - ctl.z)}`);
  } else {
    setTxt($('zdist'), 'জোনের ভেতরে আছেন ✓');
  }
  const znext = $('znext');
  if (znext) {
    if (s.next) {
      const dn = Math.max(0, Math.hypot(ctl.x - s.next.x, ctl.z - s.next.z) - s.next.r);
      znext.hidden = false;
      setTxt(znext, dn > 0 ? `পরের জোন: ${bn(Math.round(dn))} মি ${bnDir(s.next.x - ctl.x, s.next.z - ctl.z)}` : 'পরের জোনের ভেতরে ✓');
    } else {
      znext.hidden = true;
    }
  }
  if ($('zpbar')) {
    const pct = ph.dur > 0 ? Math.max(0, Math.min(100, (1 - pl / ph.dur) * 100)) : 0;
    setW($('zpbar'), pct);
  }
  const isDanger = out || (t != null && t <= 10);
  const isWarn = !isDanger && (t != null && t <= 30);
  pill.classList.toggle('shrinking', mode === 'shrinking');
  pill.classList.toggle('out', out);
  pill.classList.toggle('danger', isDanger);
  pill.classList.toggle('warn', isWarn);
  pill.classList.toggle('final', mode === 'final');
  pill.hidden = false;
}

// HUD writes, cached: the frame loop runs ~60x/s, and a textContent or
// style write costs layout work even when the value is unchanged, so every
// per-frame HUD write goes through these and only touches the DOM when the
// value actually changes (the timer text only changes once a second).
const hudCache = {};
function setTxt(el, v) { if (hudCache[el.id] !== v) { hudCache[el.id] = v; el.textContent = v; } }
function setW(el, pct) { const v = Math.round(pct * 2) / 2; if (hudCache[el.id + ':w'] !== v) { hudCache[el.id + ':w'] = v; el.style.width = v + '%'; } }
function setCls(el, c) { if (hudCache[el.id + ':c'] !== c) { hudCache[el.id + ':c'] = c; el.className = c; } }

// ---------------------------------------------------------------- frame loop
let lobbyAng = 0, tick = 0, lowFpsSec = 0, lastDbgSec = 0;
world.scene.onBeforeRenderObservable.add(() => {
  try {
  const dt = Math.min(world.renderDt || (world.engine.getDeltaTime() / 1000), 0.2);
  // catch slow-mo: character animations run at ~0.35x for ~0.4 s after a
  // catch the local player is involved in (see catchFeel). Set here, before
  // the lobby early return, so the window is checked every frame. Movement,
  // snapshots and the server tick all run at real time — only the character
  // animation timers/blends are stretched.
  CharacterInstance.timeScale = (G.slowmoUntil && performance.now() < G.slowmoUntil) ? 0.35 : 1;
  tick++;
  // finished chunks build at most one mesh per frame (see world.pumpChunks)
  world.pumpChunks(1);
  if (!G.match) {
    lobbyAng += dt * 0.04;
    const cam = world.camera;
    cam.position.set(mirpur.x + Math.sin(lobbyAng) * 260, 120, mirpur.z + Math.cos(lobbyAng) * 260);
    cam.setTarget && cam.setTarget(new cam.position.constructor(mirpur.x, 0, mirpur.z));
    if (tick % 10 === 0) { world.focus(mirpur.x, mirpur.z, 2); world.setFog(500, 1900); }
    return;
  }
  const s = G.snap;
  const elapsedSince = (Date.now() - G.snapAt) / 1000;
  const phase = s ? G.match.phases[s.pi] : G.match.phases[0];
  const hunterWaiting = G.alive && G.role === 'hunter' && phase && phase.key === 'hide';
  ctl.frozen = hunterWaiting || bigOpen;
  ctl.update(dt);
  // jump / land sounds (own player only): y is height above the ground
  if (G.alive && ctl.mode === 'play') {
    if (G.prevY !== undefined) {
      if (G.prevY <= 0.001 && ctl.y > 0.08) sound.cue('jump');
      else if (G.prevY > 0.15 && ctl.y <= 0.001) sound.cue('land');
    }
    G.prevY = ctl.y;
  }
  // own footsteps: distance-based cadence (walk / run / sprint / crouch),
  // quieter when crouched. Only while actually moving in play mode.
  if (G.alive && ctl.mode === 'play' && ctl.speed > 0.5) {
    const stepLen = ctl.crouch ? 0.55 : ctl.sprinting ? 1.05 : (ctl.walk || ctl.speed < 4.2) ? 0.7 : 0.85;
    G.stepAcc = (G.stepAcc || 0) + ctl.speed * dt;
    if (G.stepAcc >= stepLen) {
      G.stepAcc -= stepLen;
      const kind = ctl.crouch ? 'crouch' : ctl.sprinting ? 'run' : 'walk';
      const vol = ctl.crouch ? 0.22 : ctl.sprinting ? 0.85 : (ctl.walk || ctl.speed < 4.2) ? 0.45 : 0.65;
      sound.step(kind, G.surface || 'road', vol);
    }
  } else G.stepAcc = 0;
  if (G.me) {
    const camClose = (ctl.camActualDist ?? 3) < 0.45;
    G.me.setVisible(G.alive && !camClose);
    if (G.alive) G.me.pose(ctl.x, ctl.y, ctl.z, ctl.face, ctl.crouch, ctl.speed, dt, true);
  }
  // send my state at 20 Hz
  const now = performance.now();
  if (G.alive && now - G.lastSend >= 48) { G.lastSend = now; send({ t: 'mv', x: +ctl.x.toFixed(2), y: +ctl.y.toFixed(2), z: +ctl.z.toFixed(2), yaw: +ctl.face.toFixed(2), c: ctl.crouch ? 1 : 0, s: ctl.sprinting ? 1 : 0 }); }
  // map streaming
  if (tick % 8 === 0) {
    const freeSpec = ctl.mode === 'spectate' && ctl.spectateMode === 'free';
    const R = freeSpec && ctl.y > 60 ? 2 : 1;
    const pending = world.focus(ctl.x, ctl.z, R);
    $('loading').hidden = !pending;
    if (freeSpec) world.setFog(300, 1400); else world.setFog(...world.fogBase);
  }
  // remote players: adaptive interpolation delay (85-180 ms) + max 200 ms extrapolation
  const interpDelay = Math.max(85, Math.min(180, Math.round(85 + (G.jitterMs || 0) * 1.3)));
  G.interpDelay = interpDelay;
  const renderT = Date.now() + (G.offset || 0) - interpDelay;
  const myTeam = G.role === 'hunter' ? 1 : 0;
  for (const [id, a] of G.avatars) {
    const b = a.buf; if (!b.length || Date.now() - (a.lastSeen || 0) > 600) continue;
    let p0 = b[0], p1 = b[b.length - 1];
    for (let i = b.length - 1; i > 0; i--) if (b[i - 1].t <= renderT) { p0 = b[i - 1]; p1 = b[i]; break; }
    let k = 1;
    if (p1.t > p0.t) {
      const span = p1.t - p0.t;
      const maxK = 1 + Math.min(200, span) / span; // max 200ms extrapolation
      k = Math.max(0, Math.min(maxK, (renderT - p0.t) / span));
    }
    let x = p0.x + (p1.x - p0.x) * k, z = p0.z + (p1.z - p0.z) * k, y = p0.y + (p1.y - p0.y) * k;
    if (world.isLoaded(x, z) && world.blocked(x, z, y)) { x = p1.x; z = p1.z; }
    let dyaw = p1.yaw - p0.yaw; dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
    const yaw = p0.yaw + dyaw * k;
    a.curX = x; a.curY = y; a.curZ = z; a.curYaw = yaw; a.curCrouch = p1.crouch;
    const rawSp = p1.t > p0.t ? Math.hypot(p1.x - p0.x, p1.z - p0.z) / ((p1.t - p0.t) / 1000) : 0;
    const sp = (a.smoothSp = (a.smoothSp ?? rawSp) + (rawSp - (a.smoothSp ?? rawSp)) * Math.min(1, dt * 10));
    const specHide = ctl.mode === 'spectate' && ctl.spectateMode === 'follow' && id === G.specId && (ctl.camActualDist ?? 3) < 0.45;
    a.setVisible(!specHide);
    a.pose(x, y, z, yaw, p1.crouch, sp, dt);
    // other players' footsteps, from snapshot motion (no extra network
    // traffic): gain falls off with distance, silent past ~20 m. A Hunter's
    // steps are louder and heavier, so a nearby Hunter is scary.
    if (sp > 0.5) {
      const d = Math.hypot(x - ctl.x, z - ctl.z);
      if (d < 20) {
        a.stepAcc = (a.stepAcc || 0) + sp * dt;
        const sl = p1.crouch ? 0.55 : sp > 7 ? 1.05 : 0.85;
        if (a.stepAcc >= sl) {
          a.stepAcc -= sl;
          const g = (1 - d / 20) * 0.75 * (a.role === 'hunter' ? 1.35 : 1);
          sound.step(a.role === 'hunter' ? 'hunter' : (p1.crouch ? 'crouch' : 'walk'), G.surface || 'road', g);
        }
      } else a.stepAcc = 0;
    } else a.stepAcc = 0;
    a.showTag(G.alive ? (a.role === 'hunter' ? 1 : 0) === myTeam : true);
  }
  if (ctl.mode === 'spectate' && ctl.spectateMode === 'follow') {
    const nowMs = Date.now();
    let sa = G.specId ? G.avatars.get(G.specId) : null;
    if (!sa || nowMs - (sa.lastSeen || 0) >= 1500 || sa.curX == null) {
      const list = spectateTargets();
      if (list.length) {
        setSpectateTarget(list[0][0], true);
        sa = list[0][1];
      } else {
        ctl.spectateTarget = null;
        if (G.specId) { G.specId = null; updateSpecUI(); }
        sa = null;
      }
    }
    if (sa && sa.curX != null) {
      ctl.spectateTarget = { x: sa.curX, y: sa.curY, z: sa.curZ, yaw: sa.curYaw, crouch: sa.curCrouch };
    }
  }
  // HUD (writes cached via setTxt/setW/setCls — see above)
  if (s) {
    zoneView.update(s.zone, s.next);
    const ml = s.ml - elapsedSince, pl = s.pleft - elapsedSince;
    setTxt($('mtime'), mmss(ml));
    setTxt($('phase'), phase ? `${PHASE(phase.key, phase.n, phase.final)} · ${mmss(pl)}` : '');
    setW($('pbar'), phase ? Math.max(0, Math.min(100, (1 - pl / phase.dur) * 100)) : 0);
    const zi = $('zinfo');
    if (s.next && s.next.sh) { setTxt(zi, `ব্যাস ${Math.round(s.zone.r * 2)} মি → ${Math.round(s.next.r * 2)} মি`); setCls(zi, 'warn'); }
    else { setTxt(zi, `ব্যাস ${Math.round(s.zone.r * 2)} মি`); setCls(zi, ''); }
    updateZonePill(s);
    setTxt($('nh'), s.hc); setTxt($('cap'), `/ ${s.cap}`); setTxt($('nd'), s.hd);
    const shownPing = G.rttMed != null ? Math.round(G.rttMed) : Math.max(12, Math.min(250, Math.round(Math.abs(Date.now() - G.snapAt))));
    if ($('ping')) setTxt($('ping'), `${shownPing}ms${(G.jitterMs || 0) > 20 ? ` ±${Math.round(G.jitterMs)}` : ''}`);
    $('blind').hidden = !hunterWaiting;
    if (hunterWaiting) setTxt($('blindt'), mmss(pl));
    const me = s.me;
    const hpVal = Math.max(0, Math.round(me.hp || 0));
    setW($('hp'), hpVal);
    setTxt($('hpnum'), `${hpVal}/100`);
    $('hpbar').classList.toggle('low', hpVal < 25);
    const stPct = Math.max(0, ctl.stamina) / ctl.cfg.stamina.max * 100;
    setW($('st'), stPct);
    setTxt($('stnum'), `${Math.round(stPct)}/100`);
    $('stbar').classList.toggle('low', stPct < 25);
    // Hunter crosshair + catch prompt + near-hider pulse
    $('crosshair').hidden = !(G.alive && G.role === 'hunter' && !bigOpen);
    let nearHider = 999;
    if (G.alive && G.role === 'hunter' && s.pl) {
      for (const r of s.pl) if (r[5] === 0) nearHider = Math.min(nearHider, Math.hypot(r[1] - ctl.x, r[3] - ctl.z));
    }
    $('catchprompt').hidden = !(G.alive && G.role === 'hunter' && nearHider <= 1.8);
    // Hider crouch prompt when hunter very close
    const hb = G.alive && G.role === 'hider' && Date.now() - G.snapAt < 2000 ? me.hb || 0 : 0;
    $('crouchhint').hidden = !(G.alive && G.role === 'hider' && hb > 0.65 && !ctl.crouch);
    sound.heartbeat(hb);
    const shrinking = s.next && s.next.sh;
    const shrinkSoon = s.next && !s.next.sh && pl > 0 && pl < 15;
    const zt = shrinking ? 0.7 : (phase && phase.key === 'shrink') ? 0.55 : shrinkSoon ? 0.35 : 0;
    sound.musicTension(Math.max(hb, zt));
    // Red vignette when outside safe zone OR hider with hunter close
    const out = G.alive && Math.hypot(ctl.x - s.zone.x, ctl.z - s.zone.z) > s.zone.r;
    if (out) $('vignette').style.opacity = '0.72';
    else if (!(hb > 0.02)) $('vignette').style.opacity = 0;
    $('hbeat').hidden = !(G.alive && (G.role === 'hider' || (G.role === 'hunter' && nearHider < 20)));
    if (G.alive && G.role === 'hider') {
      const eff = ctl.sprinting ? 1 - (1 - ctl.pf) * ctl.cfg.sprintPenaltyScale : ctl.pf;
      setTxt($('hbtxt'), hb > 0.02 ? `হৃদস্পন্দন ${Math.round(58 + 112 * hb)} · গতি ${Math.round(eff * 100)}%` : 'শান্ত · গতি ১০০%');
    } else if (G.alive && G.role === 'hunter' && nearHider < 20) {
      setTxt($('hbtxt'), 'কাছেই লুকানো কেউ আছে!');
    }
    // panic: camera shake + character tremble, only when the Hunter is close
    // (hb > 0.45 ≈ within 16 m; hb itself is 0 at 30 m, 1 at 0 m). Both are
    // set every frame from hb, so they stop the moment the Hunter moves
    // away, the Hider is caught (role switch), or the match ends.
    const panic = REDUCED_MOTION ? 0 : Math.max(0, (hb - 0.45) / 0.55);
    ctl.shake = G.alive && G.role === 'hider' ? panic : 0;
    if (G.me) G.me.tremble(G.alive && G.role === 'hider' && !REDUCED_MOTION ? hb : 0);
    if (hb > 0.75) {
      setTxt($('hbtxt'), `শিকারি খুব কাছে! · হৃদস্পন্দন ${Math.round(58 + 112 * hb)}`);
      if (now - (G.warnAt || 0) > 5000) { G.warnAt = now; center('শিকারি খুব কাছে!', 'লুকিয়ে থাকুন · দৌড়াবেন না', 1800); vibrate([60, 80, 60]); }
    }
    const stEl = $('stance');
    const stTxt = !G.alive ? '' : ctl.crouch ? '[C] বসে আছেন' : ctl.sprinting ? '[Shift] Sprint চালু' : ctl.walk ? '[V] হাঁটার মোড' : '[V] দৌড়ের মোড';
    setTxt(stEl, stTxt);
    stEl.classList.toggle('active', G.alive && ctl.sprinting);
    // outside zone cue
    if (out && now - G.outsideCueAt > 1000) { G.outsideCueAt = now; sound.cue('hurt'); center('জোনের বাইরে!', `প্রতি সেকেন্ডে −${s.dps} HP · নীল দেয়ালের ভেতরে যান`, 1100); }
  }
  if (tick % 3 === 0) updateCompass();
  if (tick % 3 === 0) {
    const moved = Math.hypot(ctl.x - (G.miniX ?? -999), ctl.z - (G.miniZ ?? -999));
    const turned = Math.abs(ctl.yaw - (G.miniYaw ?? -999));
    const nowMs = performance.now();
    if (nowMs - (G.miniAt || 0) >= 100 && (moved > 1.2 || turned > 0.06 || s?.next?.sh || tick % 30 === 0)) {
      G.miniX = ctl.x; G.miniZ = ctl.z; G.miniYaw = ctl.yaw; G.miniAt = nowMs;
      try { drawMini(); } catch (e) { console.error('[minimap]', e); }
    }
  }
  if (tick % 6 === 0) {
    if (tick % 60 === 0 && G.match) {
      places.ensureAround(ctl.x, ctl.z, 700);
      updateRoleBadge();
    }
    updateLockHint();
    if (tc) tc.sync(G.alive && G.role === 'hunter');
  }
  if (tick % 15 === 0 && $('dbg')) {
    const st = world.getStats(), cp = world.camera.position;
    const camD = Math.hypot(cp.x - ctl.x, cp.y - ctl.y, cp.z - ctl.z);
    const vis = G.me ? G.me.root.isEnabled() : false;
    const locked = document.pointerLockElement === $('c') ? 'Y' : 'N';
    const pingMs = Math.max(12, Math.min(250, Math.round(Math.abs(Date.now() - G.snapAt))));
    if (dbgOpen) {
      $('dbg').hidden = false;
      const rttStr = G.rttMed != null ? `${Math.round(G.rttMed)}/${Math.round(G.rttP95)}` : `${pingMs}`;
      setTxt($('dbg'), `FPS:${st.fps} FT:${st.ms}/${st.ftP95}/${st.ftMax}ms DC:${st.draws} CORR:${G.corrCount || 0} RTT:${rttStr}ms JIT:${Math.round(G.jitterMs || 0)}ms CAM:${ctl.camDbg ? `${ctl.camDbg.d}m(hit:${ctl.camDbg.hitAt ?? '-'},s:${ctl.camDbg.side})` : '-'} Q:${st.q} LOCK:${locked} SP:${ctl.speed.toFixed(1)}${_firstErr ? ' ERR:' + _firstErr : ''}`);
    }
    const nowSec = Math.floor(performance.now() / 1000);
    if (nowSec !== lastDbgSec) {
      lastDbgSec = nowSec;
      if (dbgOpen) console.info('[pos/input]', { x: +ctl.x.toFixed(2), z: +ctl.z.toFixed(2), sp: +ctl.speed.toFixed(2), keys: Object.keys(ctl.keys).filter(k => ctl.keys[k]), lock: locked });
      if (st.fps > 0 && st.fps < 20) {
        lowFpsSec++;
        if (lowFpsSec === 3) {
          console.warn(`[perf] Low FPS (${st.fps}) for 3s — lowering quality`);
          const tiers = ['high', 'medium', 'low', 'ultralow'];
          const idx = tiers.indexOf(world.quality);
          if (idx >= 0 && idx < tiers.length - 1) world.setQuality(tiers[idx + 1]);
        }
      } else {
        lowFpsSec = 0;
      }
    }
  }
  // Team-separated match-wide voice (~4x/s): hunters talk with hunters, hiders with hiders.
  // s.pl always includes all same-team alive players globally across the map.
  if (tick % 15 === 0 && s && G.alive && (G.role === 'hunter' || G.role === 'hider')) {
    const myIsHunter = G.role === 'hunter' ? 1 : 0;
    const peers = [];
    for (const r of s.pl) {
      if (r[0] === G.id || r[5] !== myIsHunter || (G.rosterBot && G.rosterBot.get(r[0]))) continue;
      peers.push({ id: r[0], name: (G.roster && G.roster.get(r[0])) || 'Player' });
    }
    voice.update(peers);
  } else if (tick % 15 === 0 && !G.alive) {
    voice.update([]);
  }
  // area ambience (~2x/s): sample the zone under the player and crossfade
  // the beds. Skipped on low and ultra-low quality (a few nodes + one timer saved).
  if (tick % 30 === 0) {
    if (world.quality === 'low' || world.quality === 'ultralow') sound.ambientStop();
    else { sound.ambientStart(); const zm = zones.sample(ctl.x, ctl.z); G.surface = zm.surface; sound.ambientSet(zm); }
  }
  // character LOD: remote players further than ~40 m (25 m on low, 20 m on
  // ultra-low quality) lose their creator accessories until they come closer.
  if (tick % 30 === 0 && G.match) {
    const lodD = world.quality === 'ultralow' ? 20 : world.quality === 'low' ? 25 : 40, cam = world.camera.position;
    for (const a of G.avatars.values()) {
      const dx = a.root.position.x - cam.x, dz = a.root.position.z - cam.z;
      a.setDetail(dx * dx + dz * dz > lodD * lodD);
    }
  }
  if (bigOpen && tick % 15 === 0) { try { drawBig(); } catch (e) { console.error('[bigmap]', e); } }
  } catch (err) {
    console.error('[frame error]', err);
  }
});

window.__booted = true;
{ const wk = document.getElementById('waking'); if (wk) wk.hidden = true; }
window.__dhaoa = { ctl }; // read-only handle for automated tests

// resume a session after a page reload (same tab)
try {
  const sess = JSON.parse(store.get('dhaoa.session', sessionStorage) || 'null');
  if (sess && sess.code && sess.token) connect({ code: sess.code, token: sess.token, name: myName() }).catch(() => { });
} catch { }
