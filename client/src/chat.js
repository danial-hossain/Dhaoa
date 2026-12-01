// Direct Messaging (DMs), Room Lobby Chat, and In-Match Quick Chat UI for Dhaoa.
const bnFmt = new Intl.NumberFormat('bn-BD');
const bn = n => bnFmt.format(Number(n) || 0);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function fmtTimeBn(ts) {
  const d = new Date(ts);
  const h = d.getHours(), m = d.getMinutes();
  const ap = h < 12 ? 'সকাল' : h < 17 ? 'দুপুর' : h < 20 ? 'সন্ধ্যা' : 'রাত';
  const h12 = h % 12 || 12;
  return `${ap} ${bn(h12)}:${String(m).padStart(2, '0').replace(/\d/g, c => '০১২৩৪৫৬৭৮৯'[c])}`;
}

function dateSepBn(ts) {
  const d = new Date(ts), now = new Date();
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return 'আজ';
  if (diff === 1) return 'গতকাল';
  return `${bn(d.getDate())}/${bn(d.getMonth() + 1)}/${bn(d.getFullYear())}`;
}

export class ChatUI {
  constructor({ getPid, getRoomCode, send, isInMatch, onJoinRoom, onToast, onUnreadChange }) {
    this.getPid = getPid;
    this.getRoomCode = getRoomCode;
    this.send = send;
    this.isInMatch = isInMatch;
    this.onJoinRoom = onJoinRoom;
    this.toast = onToast;
    this.onUnreadChange = onUnreadChange;

    this.activeFriend = null; // { id, name, state }
    this.convos = new Map();  // friendId -> { messages: [], hasMore: false, loading: false }
    this.unreads = {};
    this.totalUnread = 0;
    this.muted = new Set((() => { try { return JSON.parse(localStorage.getItem('dhaoa.chatMuted') || '[]'); } catch { return []; } })());
    this.profanityFilter = localStorage.getItem('dhaoa.profanity') !== '0';
    this.typingTimer = null;
    this.peerTyping = false;
    this.roomMsgs = [];
    this.$ = id => document.getElementById(id);
  }

  init() {
    const p = this.$('dmpanel'), inp = this.$('dminput'), list = this.$('dmlist');
    this.$('dmclose')?.addEventListener('click', () => this.close());
    this.$('dmsend')?.addEventListener('click', () => this.sendCurrent());
    this.$('dminvite')?.addEventListener('click', () => this.sendRoomInvite());
    this.$('dmmute')?.addEventListener('click', () => {
      if (!this.activeFriend) return;
      const id = this.activeFriend.id;
      if (this.muted.has(id)) this.muted.delete(id); else this.muted.add(id);
      try { localStorage.setItem('dhaoa.chatMuted', JSON.stringify([...this.muted])); } catch {}
      this._renderHeader();
    });
    inp?.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.sendCurrent(); }
    });
    inp?.addEventListener('input', () => {
      if (!this.activeFriend) return;
      clearTimeout(this.typingTimer);
      this.send({ t: 'dm:typing', toId: this.activeFriend.id, typing: true });
      this.typingTimer = setTimeout(() => {
        if (this.activeFriend) this.send({ t: 'dm:typing', toId: this.activeFriend.id, typing: false });
      }, 1500);
    });
    list?.addEventListener('scroll', () => {
      if (!this.activeFriend || list.scrollTop > 40) return;
      const c = this.convos.get(this.activeFriend.id);
      if (!c || !c.hasMore || c.loading || !c.messages.length) return;
      c.loading = true;
      this.send({ t: 'dm:history', friendId: this.activeFriend.id, beforeId: c.messages[0].id, limit: 50 });
    });
    document.addEventListener('keydown', e => {
      if (p && !p.hidden && e.key === 'Escape') { e.preventDefault(); this.close(); }
    });
    if (window.visualViewport && p) {
      window.visualViewport.addEventListener('resize', () => {
        if (!p.hidden) p.style.maxHeight = `${Math.round(window.visualViewport.height * 0.92)}px`;
      });
    }

    // Room lobby chat
    const rsend = () => {
      const ri = this.$('rchatinput'); if (!ri) return;
      const body = ri.value.trim(); if (!body) return;
      ri.value = '';
      this.send({ t: 'rchat', body });
    };
    this.$('rchatsend')?.addEventListener('click', rsend);
    this.$('rchatinput')?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); rsend(); } });

    // In-match quick chat (collapsed by default)
    this.$('bqchat')?.addEventListener('click', () => {
      const bar = this.$('qchatbar'); if (!bar) return;
      bar.hidden = !bar.hidden;
    });
    this.$('qchatbar')?.querySelectorAll('[data-qi]').forEach(b => b.addEventListener('click', () => {
      this.send({ t: 'qchat', idx: Number(b.dataset.qi) });
      this.$('qchatbar').hidden = true;
    }));
  }

  open(friend) {
    this.activeFriend = friend;
    this.peerTyping = false;
    const p = this.$('dmpanel'); if (!p) return;
    p.hidden = false;
    this._renderHeader();
    this.send({ t: 'dm:history', friendId: friend.id, limit: 50 });
    this.send({ t: 'dm:read', friendId: friend.id });
    this._renderList();
    setTimeout(() => this.$('dminput')?.focus(), 30);
  }

  close() {
    const p = this.$('dmpanel');
    if (p) {
      if (document.activeElement && p.contains(document.activeElement)) document.activeElement.blur();
      p.hidden = true;
    }
    this.activeFriend = null;
  }

  _renderHeader() {
    if (!this.activeFriend) return;
    const f = this.activeFriend;
    if (this.$('dmname')) this.$('dmname').textContent = f.name;
    const dot = this.$('dmdot');
    if (dot) dot.className = 'sdot ' + (f.state === 'playing' ? 'play' : (f.state === 'online' || f.state === 'lobby') ? 'on' : 'off');
    const mb = this.$('dmmute');
    if (mb) mb.textContent = this.muted.has(f.id) ? '🔇' : '🔔';
    const ib = this.$('dminvite');
    if (ib) ib.disabled = !this.getRoomCode?.();
  }

  sendCurrent() {
    if (!this.activeFriend) return;
    const inp = this.$('dminput'); if (!inp) return;
    const body = inp.value.trim(); if (!body) return;
    inp.value = '';
    const tmpId = 'tmp_' + Date.now();
    this._appendMsg(this.activeFriend.id, {
      id: tmpId, fromId: this.getPid(), toId: this.activeFriend.id,
      body, kind: 'text', createdAt: Date.now(), deliveredAt: null, readAt: null,
    }, true);
    this.send({ t: 'dm:send', toId: this.activeFriend.id, body, tmpId, filter: this.profanityFilter });
  }

  sendRoomInvite() {
    const code = this.getRoomCode?.();
    if (!this.activeFriend || !code) return;
    this.send({ t: 'dm:send', toId: this.activeFriend.id, body: `রুম ${code}-এ আসো!`, kind: 'invite', roomCode: code });
  }

  _ensureConvo(fid) {
    if (!this.convos.has(fid)) this.convos.set(fid, { messages: [], hasMore: false, loading: false });
    return this.convos.get(fid);
  }

  _appendMsg(fid, msg, scrollBottom = false) {
    const c = this._ensureConvo(fid);
    if (!c.messages.some(m => m.id === msg.id)) c.messages.push(msg);
    if (this.activeFriend?.id === fid) this._renderList(scrollBottom);
  }

  onMessage(m) {
    switch (m.t) {
      case 'dm:unreads':
        this.unreads = m.counts || {};
        this.totalUnread = m.total || 0;
        this.onUnreadChange?.(this.unreads, this.totalUnread);
        break;
      case 'dm:history': {
        const c = this._ensureConvo(m.friendId);
        const list = this.$('dmlist');
        const prevH = list?.scrollHeight || 0;
        c.loading = false;
        c.hasMore = !!m.hasMore;
        const ids = new Set(c.messages.map(x => x.id));
        const older = (m.messages || []).filter(x => !ids.has(x.id));
        c.messages = [...older, ...c.messages].sort((a, b) => a.createdAt - b.createdAt);
        if (this.activeFriend?.id === m.friendId) {
          this._renderList(prevH === 0);
          if (prevH > 0 && list) list.scrollTop = list.scrollHeight - prevH;
        }
        break;
      }
      case 'dm:ack': {
        if (!m.ok) { if (m.msg) this.toast(m.msg); return; }
        if (m.msg) {
          const c = this._ensureConvo(m.msg.toId);
          const idx = m.clientTmpId ? c.messages.findIndex(x => x.id === m.clientTmpId) : -1;
          if (idx >= 0) c.messages[idx] = m.msg;
          else if (!c.messages.some(x => x.id === m.msg.id)) c.messages.push(m.msg);
          if (this.activeFriend?.id === m.msg.toId) this._renderList(true);
        } else if (m.action === 'delete' && m.id) {
          const c = this._ensureConvo(m.toId);
          c.messages = c.messages.filter(x => x.id !== m.id);
          if (this.activeFriend?.id === m.toId) this._renderList(false);
        }
        break;
      }
      case 'dm:new': {
        const msg = m.msg; if (!msg) return;
        const isOpen = this.activeFriend?.id === msg.fromId && !this.$('dmpanel')?.hidden;
        this._appendMsg(msg.fromId, msg, isOpen);
        if (isOpen) {
          this.send({ t: 'dm:read', friendId: msg.fromId });
        } else {
          this.unreads[msg.fromId] = (this.unreads[msg.fromId] || 0) + 1;
          this.totalUnread++;
          this.onUnreadChange?.(this.unreads, this.totalUnread);
          if (!this.isInMatch?.() && !this.muted.has(msg.fromId)) {
            this.toast(`${m.fromName || msg.fromId}: ${msg.body.slice(0, 40)}`);
          }
        }
        break;
      }
      case 'dm:delivered': {
        const c = this._ensureConvo(m.by);
        const set = new Set(m.ids || []);
        for (const x of c.messages) if (set.has(x.id)) x.deliveredAt = m.deliveredAt;
        if (this.activeFriend?.id === m.by) this._renderList(false);
        break;
      }
      case 'dm:read': {
        const c = this._ensureConvo(m.by);
        const set = new Set(m.ids || []);
        for (const x of c.messages) if (set.has(x.id)) x.readAt = m.readAt;
        if (this.activeFriend?.id === m.by) this._renderList(false);
        break;
      }
      case 'dm:deleted': {
        const c = this._ensureConvo(m.fromId);
        c.messages = c.messages.filter(x => x.id !== m.id);
        if (this.activeFriend?.id === m.fromId) this._renderList(false);
        break;
      }
      case 'dm:typing':
        if (this.activeFriend?.id === m.fromId && this.$('dmtyping')) {
          this.$('dmtyping').textContent = m.typing ? `${this.activeFriend.name} টাইপ করছেন…` : '';
        }
        break;
      case 'rchat': {
        this.roomMsgs.push(m);
        if (this.roomMsgs.length > 50) this.roomMsgs.shift();
        const log = this.$('rchatlog');
        if (log) {
          log.innerHTML = this.roomMsgs.map(x => `<div><b>${esc(x.name)}:</b> ${esc(x.body)}</div>`).join('');
          log.scrollTop = log.scrollHeight;
        }
        break;
      }
    }
  }

  _renderList(scrollBottom = false) {
    const list = this.$('dmlist'); if (!list || !this.activeFriend) return;
    const me = this.getPid(), c = this._ensureConvo(this.activeFriend.id);
    if (!c.messages.length) {
      list.innerHTML = '<p class="muted fempty-sm" style="text-align:center;margin-top:24px">কথোপকথন শুরু করুন…</p>';
      return;
    }
    let lastDay = '';
    const html = [];
    for (const m of c.messages) {
      const day = dateSepBn(m.createdAt);
      if (day !== lastDay) { lastDay = day; html.push(`<div class="dm-date">${day}</div>`); }
      const mine = m.fromId === me;
      const st = !mine ? '' : m.readAt ? ' · দেখেছে' : m.deliveredAt ? ' · পৌঁছেছে' : ' · পাঠানো হয়েছে';
      const invBtn = m.kind === 'invite' && m.roomCode ? `<button class="cta fbtn dm-join" type="button" data-dmjoin="${esc(m.roomCode)}">রুমে যোগ দিন (${esc(m.roomCode)})</button>` : '';
      const act = mine
        ? `<button class="dm-act" type="button" data-dmdel="${esc(m.id)}">মুছুন</button>`
        : `<button class="dm-act" type="button" data-dmrep="${esc(m.id)}">রিপোর্ট</button>`;
      html.push(`<div class="dmbub ${mine ? 'mine' : 'theirs'}">
        <div class="dmtext">${esc(m.body)}</div>
        ${invBtn}
        <div class="dmmeta">${fmtTimeBn(m.createdAt)}${st} ${act}</div>
      </div>`);
    }
    list.innerHTML = html.join('');
    list.querySelectorAll('[data-dmjoin]').forEach(b => b.onclick = () => { this.close(); this.onJoinRoom?.(b.dataset.dmjoin); });
    list.querySelectorAll('[data-dmdel]').forEach(b => b.onclick = () => this.send({ t: 'dm:delete', id: b.dataset.dmdel }));
    list.querySelectorAll('[data-dmrep]').forEach(b => b.onclick = () => {
      const reason = prompt('রিপোর্টের কারণ:') || 'spam';
      this.send({ t: 'dm:report', id: b.dataset.dmrep, reason });
    });
    if (scrollBottom) list.scrollTop = list.scrollHeight;
  }
}
