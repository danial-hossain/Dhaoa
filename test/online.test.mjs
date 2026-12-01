import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getOnlineCount, broadcastOnlineCount } from '../server/online.js';
import { FriendStore } from '../server/friends.js';

function makeMockSocket(pid = null) {
  const sent = [];
  return {
    readyState: 1,
    _pid: pid,
    sent,
    send(msg) { sent.push(JSON.parse(msg)); },
  };
}

// 1. Online count: two sockets -> 2; one disconnects -> 1
{
  const ws1 = makeMockSocket('DH-AAAAAA');
  const ws2 = makeMockSocket('DH-BBBBBB');
  const wss = { clients: new Set([ws1, ws2]) };

  assert.equal(getOnlineCount(wss), 2, 'Two distinct connected sockets -> count 2');
  const n1 = broadcastOnlineCount(wss);
  assert.equal(n1, 2);
  assert.deepEqual(ws1.sent.at(-1), { t: 'online:count', count: 2 });
  assert.deepEqual(ws2.sent.at(-1), { t: 'online:count', count: 2 });

  // Same user opening a second socket (e.g. lobby + room) is still counted once
  const ws1Room = makeMockSocket('DH-AAAAAA');
  wss.clients.add(ws1Room);
  assert.equal(getOnlineCount(wss), 2, 'Duplicate pid socket is deduplicated');
  wss.clients.delete(ws1Room);

  // One disconnects -> count 1
  ws2.readyState = 3; // CLOSED
  wss.clients.delete(ws2);
  assert.equal(getOnlineCount(wss), 1, 'After one disconnects -> count 1');
  const n2 = broadcastOnlineCount(wss);
  assert.equal(n2, 1);
  assert.deepEqual(ws1.sent.at(-1), { t: 'online:count', count: 1 });
}

// 2. Google account maps to one user row via googleSub and restores display name
{
  const tmpFile = path.join(os.tmpdir(), `dhaoa-online-test-${Date.now()}.json`);
  const store = new FriendStore(tmpFile);
  const u1 = store.findOrCreateGoogleUser('sub-12345', 'Mir Junior', 'DH-022565', 'G-022565');
  assert.equal(u1.id, 'DH-022565');
  assert.equal(u1.displayName, 'Mir Junior');
  assert.equal(u1.googleSub, 'sub-12345');

  // Second login with same google_sub but fallback 'Player' name must keep 'Mir Junior' and same row
  const u2 = store.findOrCreateGoogleUser('sub-12345', 'Player', 'DH-022565', 'G-022565');
  assert.equal(u2.id, 'DH-022565');
  assert.equal(u2.displayName, 'Mir Junior');
  assert.equal(store.users.size, 1, 'No duplicate user rows created for same google_sub');
  try { fs.unlinkSync(tmpFile); } catch {}
}

console.log('online.test.mjs PASSED');
