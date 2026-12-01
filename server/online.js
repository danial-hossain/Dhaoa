// Authoritative in-memory online socket counter and broadcaster.
// Counts distinct connected users/guests (deduplicating lobby + room sockets
// for the same player ID) and excludes server-side bots.

export function getOnlineCount(wss) {
  if (!wss || !wss.clients) return 0;
  const seenPids = new Set();
  let anon = 0;
  for (const ws of wss.clients) {
    if (ws.readyState !== 1) continue;
    if (ws._pid) seenPids.add(ws._pid);
    else anon++;
  }
  return seenPids.size + anon;
}

export function broadcastOnlineCount(wss) {
  const count = getOnlineCount(wss);
  const payload = JSON.stringify({ t: 'online:count', count });
  for (const ws of wss.clients) {
    if (ws.readyState === 1) {
      try { ws.send(payload); } catch {}
    }
  }
  return count;
}
