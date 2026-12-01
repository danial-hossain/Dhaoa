import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FriendStore } from '../server/friends.js';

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

  // Invite + respond + mid-match block
  assert.equal(fs1.invite('DH-AAA111', 'DH-BBB222', 'ZHGE').ok, true);
  assert.equal(fs1.respondInvite('DH-BBB222', 'DH-AAA111', true).code, 'ZHGE');
  fs1.setPresence('DH-BBB222', { state: 'playing', roomCode: 'ZHGE', joinable: false });
  assert.equal(fs1.invite('DH-AAA111', 'DH-BBB222', 'ZHGE').ok, false);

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
  console.log('friends.test.mjs PASSED');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
