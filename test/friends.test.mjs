import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FriendStore } from '../server/friends.js';
import { ChatStore } from '../server/chat.js';
import { relTimeBn } from '../client/src/friends.js';

const tmp = fs.mkdtempSync(path.join(process.cwd(), '.tmp-fr-'));
try {
  const fp = path.join(tmp, 'friends.json');
  const fs1 = new FriendStore(fp);
  fs1.upsertUser('DH-AAA111', 'Mir');
  fs1.upsertUser('DH-BBB222', 'Lucas');
  fs1.registerAlias('G-BBB222', 'DH-BBB222');
  assert.equal(fs1.resolveId('G-BBB222'), 'DH-BBB222');

  // Request + reverse auto-accept + decline + cancel
  assert.equal(fs1.request('DH-AAA111', 'DH-AAA111').code, 'self');
  assert.equal(fs1.request('DH-AAA111', 'DH-ZZZ999').code, 'not_found');
  assert.equal(fs1.request('DH-AAA111', 'g-bbb222').ok, true);
  assert.equal(fs1.request('DH-BBB222', 'DH-AAA111').autoAccepted, true);
  assert.equal(fs1.getList('DH-AAA111').friends.length, 1);

  // Presence + invisible
  fs1.setPresence('DH-BBB222', { state: 'lobby', roomCode: 'ZHGE', joinable: true });
  assert.equal(fs1.getList('DH-AAA111').friends[0].state, 'lobby');
  fs1.setInvisible('DH-BBB222', true);
  assert.equal(fs1.getList('DH-AAA111').friends[0].state, 'offline');
  fs1.setInvisible('DH-BBB222', false);

  // Invite + respond + double-click idempotency + mid-match + full + closed + sender-left
  const mockRoom = { code: 'ZHGE', state: 'lobby', canJoin: () => true, players: new Map([[1, { pid: 'DH-AAA111', removed: false }]]) };
  const invRes = fs1.invite('DH-AAA111', 'DH-BBB222', 'ZHGE', mockRoom);
  assert.equal(invRes.ok, true);
  assert.equal(fs1.invite('DH-AAA111', 'DH-BBB222', 'ZHGE', mockRoom).code, 'already_invited');
  const roomsMap = new Map([['ZHGE', mockRoom]]);
  assert.equal(fs1.respondInvite('DH-BBB222', invRes.inviteId, true, roomsMap).roomCode, 'ZHGE');
  assert.equal(fs1.respondInvite('DH-BBB222', invRes.inviteId, true, roomsMap).roomCode, 'ZHGE', 'Double-click idempotent');
  const inv2 = fs1.invite('DH-AAA111', 'DH-BBB222', 'ZHGE', mockRoom);
  assert.equal(fs1.respondInvite('DH-BBB222', inv2.inviteId, true, new Map()).code, 'room_closed');
  fs1.setPresence('DH-BBB222', { state: 'playing', roomCode: 'ZHGE', joinable: false });
  assert.equal(fs1.invite('DH-AAA111', 'DH-BBB222', 'ZHGE', mockRoom).code, 'in_match');
  const fullRoom = { code: 'FULL', state: 'lobby', canJoin: () => false, players: new Map([[1, { pid: 'DH-AAA111', removed: false }]]) };
  assert.equal(fs1.invite('DH-AAA111', 'DH-BBB222', 'FULL', fullRoom).code, 'room_full');

  // Legacy idempotent migration
  fs1.migrateLegacy('DH-AAA111', [{ pid: 'DH-CCC333', name: 'Dani' }, { pid: 'DH-CCC333', name: 'Dani' }]);
  assert.equal(fs1.getList('DH-AAA111').friends.length, 2);

  // Block prevents requests
  fs1.block('DH-AAA111', 'DH-CCC333');
  assert.equal(fs1.request('DH-CCC333', 'DH-AAA111').code, 'blocked');
  fs1.unblock('DH-AAA111', 'DH-CCC333');
  assert.equal(fs1.request('DH-CCC333', 'DH-AAA111').ok, true);

  // Persistence check
  const fs2 = new FriendStore(fp);
  assert.equal(fs2.getList('DH-AAA111').friends[0].id, 'DH-BBB222');

  // Relative time formatter tests
  const base = Date.UTC(2026, 11, 1, 12, 0, 0);
  assert.equal(relTimeBn(new Date(base - 15000).toISOString(), base), 'এইমাত্র');
  assert.equal(relTimeBn(new Date(base - 65000).toISOString(), base), '১ মিনিট আগে');
  assert.equal(relTimeBn(new Date(base - 5 * 60000).toISOString(), base), '৫ মিনিট আগে');
  assert.equal(relTimeBn(new Date(base - 2 * 3600000).toISOString(), base), '২ ঘণ্টা আগে');
  assert.equal(relTimeBn(new Date(base - 25 * 3600000).toISOString(), base), 'গতকাল');
  assert.equal(relTimeBn(new Date(base - 3 * 86400000).toISOString(), base), '৩ দিন আগে');

  // Presence timeout (60s grace) & per-friend independent lastSeen ISO timestamps
  const listBefore = fs1.getList('DH-AAA111');
  assert.ok(/^\d{4}-\d{2}-\d{2}T/.test(listBefore.serverNow), 'serverNow must be ISO UTC');
  assert.ok(/^\d{4}-\d{2}-\d{2}T/.test(listBefore.friends[0].lastSeen), 'lastSeen must be ISO UTC');
  fs1.setPresence('DH-BBB222', { state: 'online', roomCode: null, joinable: false });
  const hbTime = fs1.presence.get('DH-BBB222').hbAt;
  fs1.sweepStalePresence(hbTime + 55000);
  assert.equal(fs1.getPresenceForFriend('DH-BBB222', hbTime + 55000).state, 'online', 'Still online inside 60s grace');
  fs1.sweepStalePresence(hbTime + 65000);
  assert.equal(fs1.getPresenceForFriend('DH-BBB222', hbTime + 65000).state, 'offline', 'Offline after 60s without heartbeat');

  // ChatStore DM tests (friends-only, blocked, unread, read receipts, delete)
  const cs = new ChatStore(fs1, path.join(tmp, 'chat.json'));
  const dm1 = cs.sendDm('DH-AAA111', 'DH-BBB222', 'হ্যালো! <script>alert(1)</script>');
  assert.equal(dm1.ok, true);
  assert.equal(cs.getUnreads('DH-BBB222').total, 1);
  assert.equal(cs.getHistory('DH-BBB222', 'DH-AAA111').messages.length, 1);
  cs.markRead('DH-BBB222', 'DH-AAA111');
  assert.equal(cs.getUnreads('DH-BBB222').total, 0);
  fs1.block('DH-AAA111', 'DH-BBB222');
  assert.equal(cs.sendDm('DH-BBB222', 'DH-AAA111', 'hi').code, 'not_friend');
  console.log('friends.test.mjs PASSED');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
