// Real-time Friend System & Modal Controller for Dhaoa.
// Reuses the active room WebSocket when in a room, or maintains a lightweight
// lobby WebSocket for live presence, friend requests, and 60s room invites.

const bnFmt = new Intl.NumberFormat('bn-BD');
const bn = n => bnFmt.format(Number(n) || 0);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function relTimeBn(ts, nowMs = Date.now()) {
  if (!ts) return 'অফলাইন';
  const ms = typeof ts === 'number' ? ts : Date.parse(ts);
  if (!Number.isFinite(ms)) return 'অফলাইন';
  const sec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (sec < 60) return 'এইমাত্র';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${bn(min)} মিনিট আগে`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${bn(hr)} ঘণ্টা আগে`;
  const days = Math.floor(hr / 24);
  if (days === 1) return 'গতকাল';
  return `${bn(days)} দিন আগে`;
}

export class FriendsUI {
  constructor({ getPid, getName, getRoomCode, getRoomWs, onJoinRoom, onRestorePid, onOpenChat, onChatMessage, onOnlineCount, onToast }) {
    this.getPid = getPid;
    this.getName = getName;
    this.getRoomCode = getRoomCode;
    this.getRoomWs = getRoomWs;
    this.onJoinRoom = onJoinRoom;
    this.onRestorePid = onRestorePid;
    this.onOpenChat = onOpenChat;
    this.onChatMessage = onChatMessage;
    this.onOnlineCount = onOnlineCount;
    this.toast = onToast;
    this.unreads = {};
    this.totalUnread = 0;

    this.state = { friends: [], incoming: [], outgoing: [], blocked: [], invisible: false };
    this.tab = 'friends';
    this.filter = '';
    this.ws = null;
    this.hbTimer = null;
    this.invTimer = null;
    this.activeInvite = null;
    this.openMenuId = null;
    this._portalMenu = null;
    this._portalTrigger = null;
    this._loaded = false;
    this._snapshot = null;
    this.serverOffsetMs = 0;
    this._refreshTimer = null;
    this.invitedUntil = new Map();
    this.$ = id => document.getElementById(id);
  }

  init() {
    this._bindModal();
    this.connectLobbyWs();
    this.hbTimer = setInterval(() => this.send({ t: 'friend:ping' }), 20000);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => { if (!document.hidden) this.send({ t: 'friend:ping' }); });
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => { this.send({ t: 'friend:ping' }); this.send({ t: 'friend:list' }); });
    }
  }

  send(msg) {
    const rws = this.getRoomWs?.();
    const sock = (rws && rws.readyState === 1) ? rws : this.ws;
    if (sock && sock.readyState === 1) {
      try { sock.send(JSON.stringify(msg)); return true; } catch {}
    }
    return false;
  }

  ident(sock) {
    const pid = this.getPid();
    let legacy = [];
    try { legacy = JSON.parse(localStorage.getItem('dhaoa.friends') || '[]'); } catch {}
    try {
      sock.send(JSON.stringify({ t: 'ident', pid, name: this.getName(), legacy }));
      if (legacy.length) localStorage.removeItem('dhaoa.friends');
    } catch {}
  }

  connectLobbyWs() {
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => this.ident(ws);
    ws.onmessage = e => {
      try { this.onMessage(JSON.parse(e.data)); } catch {}
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      setTimeout(() => this.connectLobbyWs(), 3500);
    };
    ws.onerror = () => {};
  }

  onMessage(m) {
    switch (m.t) {
      case 'online:count':
        this.onOnlineCount?.(m.count);
        break;
      case 'friend:list':
        this._loaded = true;
        if (m.serverNow) {
          const sn = Date.parse(m.serverNow);
          if (Number.isFinite(sn)) this.serverOffsetMs = sn - Date.now();
        }
        this.state = {
          friends: m.friends || [],
          incoming: m.incoming || [],
          outgoing: m.outgoing || [],
          blocked: m.blocked || [],
          invisible: !!m.invisible,
        };
        this.render();
        break;
      case 'friend:incoming':
        if (!this.state.incoming.some(r => r.id === m.id)) {
          this.state.incoming.unshift({ id: m.id, name: m.name, createdAt: m.createdAt });
        }
        this.toast(`${m.name} আপনাকে বন্ধুর অনুরোধ পাঠিয়েছে`);
        this.render();
        break;
      case 'friend:accepted':
        this.toast(`${m.name} আপনার অনুরোধ গ্রহণ করেছেন!`);
        this.send({ t: 'friend:list' });
        break;
      case 'friend:presence': {
        if (m.serverNow) {
          const sn = Date.parse(m.serverNow);
          if (Number.isFinite(sn)) this.serverOffsetMs = sn - Date.now();
        }
        const f = this.state.friends.find(x => x.id === m.id);
        if (f) {
          f.state = m.state; f.roomCode = m.roomCode; f.joinable = m.joinable; f.lastSeen = m.lastSeen;
          if (m.name) f.name = m.name;
          this.render();
        }
        break;
      }
      case 'invite:received':
      case 'friend:invite_received':
        this._showInviteToast(m);
        break;
      case 'invite:ack':
        if (m.action === 'respond') {
          const accBtn = this.$('binvacc');
          if (accBtn) { accBtn.disabled = false; accBtn.textContent = 'যোগ দিন'; }
          this.$('invtoast') && (this.$('invtoast').hidden = true);
          clearInterval(this.invTimer);
          if (!m.ok && m.msg) this.toast(m.msg);
          else if (m.ok && m.accept && m.roomCode) this.onJoinRoom?.(m.roomCode);
          break;
        }
        if (m.ok) {
          if (m.friendId) this.invitedUntil.set(m.friendId, m.expiresAt || (Date.now() + 60000));
          this.toast(m.offlineQueued ? `${m.name}-কে আমন্ত্রণ রাখা হয়েছে (অনলাইনে এলে পাবে)` : `${m.name}-কে আমন্ত্রণ পাঠানো হয়েছে ✓`);
          this.renderBody(); this.renderRoomPicker();
        } else {
          this.toast(m.msg || 'আমন্ত্রণ পাঠানো যায়নি');
        }
        break;
      case 'invite:accepted':
        this.toast(`${m.name} আপনার আমন্ত্রণ গ্রহণ করে রুমে আসছে ✓`);
        break;
      case 'invite:declined':
      case 'friend:invite_declined':
        if (m.id) this.invitedUntil.delete(m.id);
        this.toast(`${m.name} এখন ব্যস্ত আছেন`);
        this.renderBody(); this.renderRoomPicker();
        break;
      case 'invite:expired':
        if (m.id) this.invitedUntil.delete(m.id);
        this.renderBody(); this.renderRoomPicker();
        break;
      default:
        if (m.t && (m.t.startsWith('dm:') || m.t === 'rchat')) this.onChatMessage?.(m);
        break;
      case 'friend:res':
        if (!m.ok && m.msg) {
          if (this._snapshot) { this.state = this._snapshot; this._snapshot = null; this.render(); }
          const errEl = this.$('fadderr');
          if (m.action === 'request' && errEl) errEl.textContent = m.msg;
          else this.toast(m.msg);
        } else {
          this._snapshot = null;
          if (m.action === 'request') {
            if (this.$('fadderr')) this.$('fadderr').textContent = '';
            this.toast(m.autoAccepted ? `${m.name} ইতিমধ্যে অনুরোধ পাঠিয়েছিলেন — বন্ধু হয়েছেন ✓` : 'বন্ধুর অনুরোধ পাঠানো হয়েছে ✓');
          } else if (m.action === 'invite') {
            this.toast(`${m.name}-কে রুমে আমন্ত্রণ পাঠানো হয়েছে`);
          } else if (m.action === 'report') {
            this.toast('রিপোর্ট জমা হয়েছে');
          }
        }
        break;
    }
  }

  _showInviteToast(inv) {
    this.activeInvite = inv;
    clearInterval(this.invTimer);
    const box = this.$('invtoast'), txt = this.$('invtxt');
    if (!box || !txt) return;
    const tick = () => {
      const left = Math.max(0, Math.ceil((inv.expiresAt - Date.now()) / 1000));
      if (left <= 0) { box.hidden = true; clearInterval(this.invTimer); return; }
      const rc = inv.roomCode || inv.code || '';
      txt.textContent = `${inv.name} আপনাকে রুমে ডাকছে (রুম ${rc}) — (${bn(left)} সে.)`;
    };
    box.hidden = false;
    tick();
    this.invTimer = setInterval(tick, 1000);
  }

  sendRequest(rawCode, inlineEl = null) {
    const code = String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
    if (!/^(DH|G)-[A-Z0-9]{4,8}$/.test(code)) {
      const msg = 'সঠিক আইডি দিন (যেমন DH-ABC123)';
      if (inlineEl) inlineEl.textContent = msg; else this.toast(msg);
      return false;
    }
    if (inlineEl) inlineEl.textContent = '';
    this._snapshot = structuredClone(this.state);
    this.send({ t: 'friend:request', code });
    return true;
  }

  friendBtnHtml(pid, name) {
    const me = this.getPid();
    if (!pid || pid === me) return '';
    if (this.state.friends.some(f => f.id === pid)) return '<span class="rchip win">বন্ধু ✓</span>';
    if (this.state.outgoing.some(f => f.id === pid)) return '<span class="rchip">অপেক্ষমাণ</span>';
    return `<button class="ghost fbtn" type="button" data-fpid="${esc(pid)}" data-fname="${esc(name)}">+ বন্ধু</button>`;
  }

  open(tab = null) {
    if (tab) this.tab = tab;
    const m = this.$('friendsmodal'); if (!m) return;
    this._prevFocus = document.activeElement;
    m.hidden = false;
    this.send({ t: 'friend:list' });
    this.render();
    clearInterval(this._refreshTimer);
    this._refreshTimer = setInterval(() => { if (!m.hidden) this.renderBody(); }, 30000);
    setTimeout(() => this.$('bfriendsclose')?.focus(), 20);
  }

  close() {
    const m = this.$('friendsmodal'); if (!m || m.hidden) return;
    m.hidden = true;
    clearInterval(this._refreshTimer);
    this._closePortalMenu(false);
    this._prevFocus?.focus?.();
  }

  _closePortalMenu(restoreFocus = true) {
    if (this._portalMenu) {
      this._portalMenu.remove();
      this._portalMenu = null;
    }
    this.openMenuId = null;
    if (restoreFocus) this._portalTrigger?.focus?.();
    this._portalTrigger = null;
  }

  _openPortalMenu(friend, trigger) {
    if (this.openMenuId === friend.id) { this._closePortalMenu(true); return; }
    this._closePortalMenu(false);
    this.openMenuId = friend.id;
    this._portalTrigger = trigger;

    const menu = document.createElement('div');
    menu.className = 'fmenu-portal';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = `
      <button type="button" role="menuitem" data-act="copy">কোড কপি</button>
      <div class="fmenu-div"></div>
      <button type="button" role="menuitem" class="danger" data-act="remove">বন্ধুত্ব শেষ</button>
      <button type="button" role="menuitem" class="danger" data-act="block">ব্লক করুন</button>
      <button type="button" role="menuitem" data-act="report">রিপোর্ট</button>
    `;
    document.body.appendChild(menu);
    this._portalMenu = menu;

    const rect = trigger.getBoundingClientRect();
    const mw = Math.max(200, menu.offsetWidth), mh = menu.offsetHeight;
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const top = spaceBelow >= mh ? rect.bottom + 6 : Math.max(12, rect.top - mh - 6);
    const left = Math.max(12, Math.min(window.innerWidth - mw - 12, rect.right - mw));
    menu.style.top = `${top}px`;
    menu.style.left = `${left}px`;

    const items = [...menu.querySelectorAll('button[role="menuitem"]')];
    items[0]?.focus();
    menu.addEventListener('keydown', e => {
      const idx = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this._closePortalMenu(true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); items[(idx + 1) % items.length]?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); items[(idx - 1 + items.length) % items.length]?.focus(); }
    });
    menu.querySelector('[data-act="copy"]').onclick = async () => {
      try { await navigator.clipboard.writeText(friend.id); this.toast('কোড কপি হয়েছে ✓'); } catch {}
      this._closePortalMenu(true);
    };
    menu.querySelector('[data-act="remove"]').onclick = () => {
      this._closePortalMenu(false);
      if (!confirm(`${friend.name}-কে বন্ধু তালিকা থেকে সরাতে চান?`)) return;
      this.state.friends = this.state.friends.filter(x => x.id !== friend.id);
      this.send({ t: 'friend:remove', id: friend.id });
      this.render();
    };
    menu.querySelector('[data-act="block"]').onclick = () => {
      this._closePortalMenu(false);
      if (!confirm(`${friend.name}-কে ব্লক করতে চান?`)) return;
      this.state.friends = this.state.friends.filter(x => x.id !== friend.id);
      this.send({ t: 'friend:block', id: friend.id });
      this.render();
    };
    menu.querySelector('[data-act="report"]').onclick = () => {
      this._closePortalMenu(false);
      const reason = prompt('রিপোর্টের কারণ লিখুন (যেমন: স্প্যাম / অসদাচরণ):') || 'spam';
      this.send({ t: 'friend:report', id: friend.id, reason });
    };
  }

  _bindModal() {
    const m = this.$('friendsmodal');
    this.$('bfriends')?.addEventListener('click', () => this.open());
    this.$('bfriendsclose')?.addEventListener('click', () => this.close());
    m?.addEventListener('click', e => {
      if (e.target === m) this.close();
      if (!e.target.closest('[data-fmenu]') && !e.target.closest('.fmenu-portal')) this._closePortalMenu(false);
    });
    document.addEventListener('click', e => {
      if (this._portalMenu && !e.target.closest('[data-fmenu]') && !e.target.closest('.fmenu-portal')) this._closePortalMenu(false);
    });
    this.$('fbody')?.addEventListener('scroll', () => this._closePortalMenu(false), { passive: true });
    window.addEventListener('resize', () => this._closePortalMenu(false), { passive: true });
    document.addEventListener('keydown', e => {
      if (!m || m.hidden) return;
      if (e.key === 'Escape') { e.preventDefault(); this.close(); return; }
      if (e.key === 'Tab') {
        const focusables = [...m.querySelectorAll('button:not([disabled]):not([hidden]), input:not([disabled]), summary')].filter(el => el.offsetParent !== null);
        if (!focusables.length) return;
        const first = focusables[0], last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });

    for (const t of ['friends', 'requests', 'add']) {
      this.$(`ftab-${t}`)?.addEventListener('click', () => { this.tab = t; this.openMenuId = null; this.render(); });
    }
    this.$('fsearch')?.addEventListener('input', e => { this.filter = e.target.value.trim().toLowerCase(); this.renderBody(); });
    this.$('bfadd')?.addEventListener('click', () => {
      const inp = this.$('faddid');
      if (this.sendRequest(inp?.value, this.$('fadderr'))) inp.value = '';
    });
    this.$('faddid')?.addEventListener('input', e => {
      e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '');
      if (this.$('fadderr')) this.$('fadderr').textContent = '';
    });
    this.$('bshareid')?.addEventListener('click', async () => {
      const pid = this.getPid(), text = `ধাওয়া গেমে আমার বন্ধু আইডি: ${pid} — ${location.origin}`;
      if (navigator.share) { try { await navigator.share({ title: 'ধাওয়া', text }); return; } catch {} }
      try { await navigator.clipboard.writeText(pid); this.toast('আইডি কপি হয়েছে ✓'); } catch { this.toast(pid); }
    });
    this.$('finvisible')?.addEventListener('change', e => {
      this.state.invisible = e.target.checked;
      this.send({ t: 'friend:invisible', v: e.target.checked });
    });
    this.$('bfrestore')?.addEventListener('click', () => {
      const pid = (this.$('frestoreid')?.value || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
      if (!/^(DH|G)-[A-Z0-9]{4,8}$/.test(pid)) { this.toast('সঠিক আইডি দিন'); return; }
      this.$('frestoreid').value = '';
      this.onRestorePid?.(pid);
      this.ident(this.getRoomWs?.() || this.ws);
      this.send({ t: 'friend:list' });
    });
    this.$('binvacc')?.addEventListener('click', () => {
      const inv = this.activeInvite; if (!inv) return;
      const btn = this.$('binvacc');
      if (btn) { btn.disabled = true; btn.textContent = 'যোগ দিচ্ছে…'; }
      if (!this.send({ t: 'invite:respond', inviteId: inv.inviteId || inv.from, from: inv.from, accept: true })) {
        if (btn) { btn.disabled = false; btn.textContent = 'যোগ দিন'; }
        this.toast('সংযোগ সমস্যা, আবার চেষ্টা করুন');
      }
    });
    this.$('binvdec')?.addEventListener('click', () => {
      const inv = this.activeInvite;
      this.$('invtoast').hidden = true; clearInterval(this.invTimer);
      if (inv) this.send({ t: 'invite:respond', inviteId: inv.inviteId || inv.from, from: inv.from, accept: false });
    });
  }

  setUnreads(counts, total) {
    this.unreads = counts || {};
    this.totalUnread = total || 0;
    this.render();
  }

  render() {
    const fc = this.state.friends.length, rc = this.state.incoming.length, uc = this.totalUnread || 0;
    const fcTxt = this._loaded ? bn(fc) : '…';
    const badge = this.$('bfriends');
    if (badge) {
      badge.innerHTML = `<svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg><span>বন্ধু (${fcTxt})</span>${(rc + uc) > 0 ? '<span class="fdot-badge" aria-label="নতুন বার্তা বা অনুরোধ"></span>' : ''}`;
    }
    if (this.$('ftab-friends')) this.$('ftab-friends').textContent = `বন্ধু (${fcTxt})`;
    if (this.$('ftab-requests')) {
      this.$('ftab-requests').innerHTML = `অনুরোধ (${bn(rc)})${rc > 0 ? '<span class="ftab-dot" aria-label="নতুন অনুরোধ"></span>' : ''}`;
    }
    for (const t of ['friends', 'requests', 'add']) {
      this.$(`ftab-${t}`)?.classList.toggle('active', this.tab === t);
      this.$(`ftab-${t}`)?.setAttribute('aria-selected', String(this.tab === t));
    }
    if (this.$('fsearchwrap')) this.$('fsearchwrap').hidden = !(this.tab === 'friends' && fc > 8);
    if (this.$('finvisible')) this.$('finvisible').checked = !!this.state.invisible;
    if (this.$('mypid2')) this.$('mypid2').textContent = this.getPid();
    this.renderBody();
    this.renderRoomPicker();
  }

  sendInvite(friendId) {
    const code = this.getRoomCode?.();
    if (!code) { this.toast('আগে একটি রুমে ঢুকুন'); return; }
    this.send({ t: 'invite:send', friendId, roomCode: code });
  }

  renderRoomPicker() {
    const box = this.$('roomfriendpicker'); if (!box || box.hidden) return;
    const code = this.getRoomCode?.();
    if (!this.state.friends.length) {
      box.innerHTML = '<div class="fempty-sm muted" style="padding:6px">কোনো বন্ধু নেই — লবির "বন্ধু" বাটন থেকে যোগ করুন।</div>';
      return;
    }
    const now = Date.now();
    box.innerHTML = this.state.friends.map(f => {
      const dotCls = f.state === 'playing' ? 'play' : (f.state === 'online' || f.state === 'lobby') ? 'on' : 'off';
      const sent = (this.invitedUntil.get(f.id) || 0) > now;
      const dis = !code || f.state === 'playing' || f.state === 'offline' || sent;
      const cls = sent ? 'sent' : (f.state === 'playing' || f.state === 'offline') ? 'off' : '';
      const lbl = sent ? 'পাঠানো হয়েছে ✓' : f.state === 'playing' ? 'ম্যাচে' : f.state === 'offline' ? 'অফলাইন' : 'আমন্ত্রণ';
      return `<div class="rfrow ${f.state === 'offline' ? 'off' : ''}">
        <div class="fav" style="width:34px;height:34px;font-size:14px">${esc((f.name || '?')[0].toUpperCase())}<i class="sdot ${dotCls}"></i></div>
        <div class="fmeta"><b class="fname">${esc(f.name)}</b></div>
        <button class="fact ${cls}" type="button" data-rfinv="${esc(f.id)}" ${dis ? 'disabled' : ''}>${lbl}</button>
      </div>`;
    }).join('');
    box.querySelectorAll('[data-rfinv]').forEach(b => b.onclick = () => this.sendInvite(b.dataset.rfinv));
  }

  renderBody() {
    const body = this.$('fbody'); if (!body) return;
    const myRoom = this.getRoomCode?.();

    if (this.tab === 'friends') {
      const list = this.state.friends.filter(f => !this.filter || f.name.toLowerCase().includes(this.filter) || f.id.toLowerCase().includes(this.filter));
      if (!list.length) {
        body.innerHTML = `<div class="fempty"><p>${this.filter ? 'কোনো বন্ধু মেলেনি।' : 'আপনার বন্ধু তালিকা এখনো খালি।'}</p><button class="cta sm" type="button" id="fgoAdd">বন্ধু যোগ করুন</button></div>`;
        this.$('fgoAdd')?.addEventListener('click', () => { this.tab = 'add'; this.render(); });
        return;
      }
      body.innerHTML = `<ul class="flist">${list.map(f => {
        const dotCls = f.state === 'playing' ? 'play' : (f.state === 'online' || f.state === 'lobby') ? 'on' : 'off';
        const srvNow = Date.now() + this.serverOffsetMs;
        const stHtml = f.state === 'playing'
          ? 'ম্যাচে খেলছে'
          : f.state === 'lobby'
            ? 'লবিতে'
            : f.state === 'online'
              ? '<span class="fstatus-on"><i class="sdot-inline"></i> অনলাইন</span>'
              : `শেষ দেখা: ${esc(relTimeBn(f.lastSeen, srvNow))}`;
        let actionBtn = '';
        const sent = (this.invitedUntil.get(f.id) || 0) > Date.now();
        if (f.joinable && f.roomCode && f.roomCode !== myRoom) {
          actionBtn = `<button class="ghost fact" type="button" data-fjoin="${esc(f.roomCode)}">রুমে আসুন</button>`;
        } else if (!myRoom) {
          actionBtn = `<button class="cta fact" type="button" disabled title="আগে একটি রুমে ঢুকুন">আমন্ত্রণ</button>`;
        } else if (sent) {
          actionBtn = `<button class="ghost fact" type="button" disabled>পাঠানো হয়েছে ✓</button>`;
        } else if (f.state === 'playing') {
          actionBtn = `<button class="ghost fact" type="button" disabled title="বন্ধু ম্যাচে খেলছে">ম্যাচে</button>`;
        } else if (f.state === 'offline') {
          actionBtn = `<button class="ghost fact" type="button" disabled title="বন্ধু এখন অফলাইন">অফলাইন</button>`;
        } else {
          actionBtn = `<button class="cta fact" type="button" data-finv="${esc(f.id)}">আমন্ত্রণ</button>`;
        }
        const uCount = this.unreads[f.id] || 0;
        const msgBtn = `<button class="ghost fact" type="button" data-fmsg="${esc(f.id)}">মেসেজ${uCount ? ` (${bn(uCount)})` : ''}</button>`;
        return `<li class="frow">
          <div class="fav" aria-hidden="true">${esc((f.name || '?')[0].toUpperCase())}<i class="sdot ${dotCls}"></i></div>
          <div class="fmeta"><b class="fname">${esc(f.name)}</b><span class="fsub">${esc(f.id)} · ${stHtml}</span></div>
          <div class="factions">
            ${msgBtn}
            ${actionBtn}
          </div>
          <button class="ghost fmore" type="button" aria-haspopup="menu" aria-expanded="${this.openMenuId === f.id}" aria-label="আরও অপশন" data-fmenu="${esc(f.id)}">⋯</button>
        </li>`;
      }).join('')}</ul>`;
    } else if (this.tab === 'requests') {
      const inc = this.state.incoming, out = this.state.outgoing;
      body.innerHTML = `
        <span class="lbl">পাওয়া অনুরোধ (${bn(inc.length)})</span>
        ${inc.length ? `<ul class="flist">${inc.map(r => `<li class="frow">
          <div class="fav">${esc((r.name || '?')[0].toUpperCase())}</div>
          <div class="fmeta"><b class="fname">${esc(r.name)}</b><span class="fsub">${esc(r.id)}</span></div>
          <div class="factions">
            <button class="cta freqbtn ok" type="button" aria-label="গ্রহণ করুন" data-facc="${esc(r.id)}" data-fname="${esc(r.name)}">✓</button>
            <button class="ghost freqbtn" type="button" aria-label="বাতিল করুন" data-fdec="${esc(r.id)}">✕</button>
          </div>
        </li>`).join('')}</ul>` : '<p class="muted fempty-sm">নতুন কোনো অনুরোধ নেই।</p>'}
        <span class="lbl" style="margin-top:16px">পাঠানো অনুরোধ (${bn(out.length)})</span>
        ${out.length ? `<ul class="flist">${out.map(r => `<li class="frow">
          <div class="fav">${esc((r.name || '?')[0].toUpperCase())}</div>
          <div class="fmeta"><b class="fname">${esc(r.name)}</b><span class="fsub">${esc(r.id)} · অপেক্ষমাণ</span></div>
          <div class="factions"><button class="ghost sm" type="button" data-fcan="${esc(r.id)}">বাতিল</button></div>
        </li>`).join('')}</ul>` : '<p class="muted fempty-sm">কোনো পাঠানো অনুরোধ অপেক্ষমাণ নেই।</p>'}
      `;
    }

    if (this.$('faddpanel')) this.$('faddpanel').hidden = this.tab !== 'add';
    body.hidden = this.tab === 'add';

    // Bind dynamic row buttons
    body.querySelectorAll('[data-fmsg]').forEach(b => b.onclick = () => {
      const f = this.state.friends.find(x => x.id === b.dataset.fmsg);
      if (f) { this.close(); this.onOpenChat?.(f); }
    });
    body.querySelectorAll('[data-finv]').forEach(b => b.onclick = () => this.sendInvite(b.dataset.finv));
    body.querySelectorAll('[data-fjoin]').forEach(b => b.onclick = () => { this.close(); this.onJoinRoom?.(b.dataset.fjoin); });
    body.querySelectorAll('[data-fmenu]').forEach(b => b.onclick = e => {
      e.stopPropagation();
      const f = this.state.friends.find(x => x.id === b.dataset.fmenu);
      if (f) this._openPortalMenu(f, b);
    });
    body.querySelectorAll('[data-facc]').forEach(b => b.onclick = () => {
      this.state.incoming = this.state.incoming.filter(x => x.id !== b.dataset.facc);
      this.send({ t: 'friend:accept', id: b.dataset.facc });
      this.render();
    });
    body.querySelectorAll('[data-fdec]').forEach(b => b.onclick = () => {
      this.state.incoming = this.state.incoming.filter(x => x.id !== b.dataset.fdec);
      this.send({ t: 'friend:decline', id: b.dataset.fdec });
      this.render();
    });
    body.querySelectorAll('[data-fcan]').forEach(b => b.onclick = () => {
      this.state.outgoing = this.state.outgoing.filter(x => x.id !== b.dataset.fcan);
      this.send({ t: 'friend:cancel', id: b.dataset.fcan });
      this.render();
    });
  }
}
