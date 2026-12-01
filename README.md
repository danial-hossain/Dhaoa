# ধাওয়া · Dhaoa

Multiplayer **infection hide & seek** on a real 3D map of Dhaka, in the browser.

### ▶ Play now: **https://dhaoa.onrender.com/**

Create a room, press **লিংক কপি** and send the link to friends. They land straight in your room, for example `https://dhaoa.onrender.com/?room=ABCD`. The server runs on Render's free plan, so the first visit after a quiet period can take about a minute to wake it up — the game shows a friendly **"সার্ভার জাগছে…"** screen with progress while it wakes, and the connection retries automatically.

One player starts as the **Hunter**. Everyone else hides. A Hunter catches a Hider by touching them, and the Hider becomes a Hunter. When a catch happens, the Hunter gives the caught player a playful kick to the backside — a short (~0.9 s) animation, visual only; the rules do not change. The catch also has a "moment": the Hunter and the caught Hider feel a short camera shake, a ~0.4 s slow-motion on the character animations, a hit sound and a small screen flash — again visual/audio only, never slowing the server. Other players see the kick and the ring burst but get no shake or flash. On the low or ultra-low graphics level (or with prefers-reduced-motion) the shake, slow-mo and flash are skipped; the hit sound still plays. Once Hunters reach 25% of the starting players, anyone caught after that is eliminated instead. A PUBG-style safe zone shrinks four times. When a Hunter is within 30 m, a Hider hears a heartbeat and slows down. The closer the Hunter, the faster the heartbeat — very close, the camera shakes, the Hider's character trembles, and a "শিকারি খুব কাছে!" warning appears.

**Background music:** a slow synthesised ambient pad loop (A minor, Am–F–C–G) plays from the first click — calm in the lobby, tenser in a match, and it tightens a little more as the Hunter closes in (following the heartbeat level). It is always quiet under the heartbeat, hit and capture cues. Browsers block audio before any interaction, so the music only starts after the first click/tap. The **সাউন্ড** button (lobby footer, and the 🔊/🔇 icon in the HUD side column during a match) mutes everything — music, heartbeat and cues — and the choice is remembered in the browser. The **♪ মিউজিক** slider (lobby footer, and in the volume pop-up below the side icon column during a match) lowers just the music — 0% silences the music while heartbeat, cues, voice and footsteps keep playing — and its setting is remembered too. Audio pauses while the tab is hidden, and the music stops when the match ends.

- Hunters win the moment no Hider is left.
- Hiders win if at least one of them is alive when the clock hits zero. Every survivor counts as a winner.

## Play

Open **https://dhaoa.onrender.com/** in a desktop browser (Chrome, Edge or Firefox). Enter a name, then pick one:

- **দ্রুত খেলুন (Quick play):** joins an open public room. The match starts by itself after 15 seconds, or right away with **এখনই শুরু করুন**. Empty places are filled with bots up to 6 players, so you can always play, even alone.
- **নতুন রুম বানান:** creates a private room. Share its 4-letter code or the copied link. The host chooses the mode, can add 0–10 bots, and presses **ম্যাচ শুরু করুন**.

A match needs at least 2 players, humans and bots together, and allows up to 24.

**Leaving mid-match:** the **✕ বের হন** button at the top left (under your role) asks once, then takes you back to the lobby. The others see you left; if you were the hunter, another hider is picked up as hunter so the match goes on.

### Bots

Bots run on the server and follow exactly the same rules as people: the same speeds, stamina, heartbeat slowdown, zone damage and touch capture. They move along the real street network using A* pathfinding over the OpenStreetMap roads.

- **Hider bots** pick hiding spots inside the safe zone (cover plus real escape routes), crouch, flee earlier on the heartbeat and break line of sight behind buildings, and move when the zone shrinks. In open areas with little cover they still spread out instead of standing in the road next to another player, and they move on sooner from a spot that turns out to be open ground.
- **Hunter bots** chase hiders they can see (line of sight, up to 55 m), predict where a fleeing hider is heading and re-aim twice as often while chasing, flank and ambush, and otherwise search the zone — pulled toward where hiders were last seen instead of wandering cold ground. They sprint between search points when they have stamina to spare, and they only ever head for streets on the main connected network, so they cannot get stuck in a dead-end lane.
- **Getting out of the zone** always comes first for both.
- **No two players stand inside each other:** the server gently pushes overlapping players apart (about 2 m/s, sliding around buildings, never a teleport), so characters never merge into one body on screen.

**On a phone or tablet**, hold it sideways (landscape). Pressing play switches to fullscreen where the browser allows it.

- **Move:** put your thumb anywhere on the left side and slide. A light push walks, a full push runs.
- **Look:** drag on the right side.
- **Buttons:** লাফ (jump), বসা (crouch), দৌড় (sprint on/off) and ম্যাপ (map). When you are spectating, লাফ and বসা move the camera up and down.
- **Vibration:** on phones that support it, the phone pulses with the heartbeat and on captures.

| Key | Action |
|---|---|
| W A S D | move (run by default) |
| Shift | sprint (uses stamina) |
| V | toggle walk / run |
| C | crouch (toggle) |
| Space | jump |
| T (hold, mic on) | push-to-talk voice chat (nearby players hear you) |
| Mouse | look (click the game to lock the mouse, Esc to release) |
| Mouse wheel | camera distance |
| M | full map with the current and next zone |

### Voice chat, ambient sounds & footsteps

All sound is synthesised in the browser (WebAudio) — no audio files. The **সাউন্ড** button silences everything (music, heartbeat, cues, voice, ambience, footsteps) and the choice is remembered.

- **Voice chat (PUBG-style, proximity):** inside a match, tap the small 🎙 icon in the side column by the minimap to switch the mic on (open mic — it stays live without holding anything; the icon is green when live and gold while you speak) or off; on desktop, hold **T** to talk while the mic is on. Only players within ~30 m hear you, louder when close. The 👥 icon in the same column stops/starts hearing other players, and its slider sets how loud they sound (0% = silent); both choices are remembered. The browser asks for microphone permission once — if you refuse, voice stays off and the game plays on. Voice is peer-to-peer (WebRTC mesh, one public STUN server, no TURN, no extra service); the game server only relays the connection setup messages, never the audio. The speaking player's name shows in the HUD. Bots have no voice. Eliminated players cannot talk to the living (no ghosting).
- **Zone timer pill:** directly under the minimap (PUBG-style), a dark pill (⚠ + white mm:ss, like the reference) counts down to the next safe-zone shrink — and while the zone is shrinking it shows the remaining shrink time — plus how many metres are left to reach the safe zone (0 মি when you are inside). It turns red while shrinking. The teams pill in the top bar shows only the counts (শিকারি N · লুকানো N); the map, mic, others' voices, sound and music controls live in one small icon row left of the minimap (below the zone pill on portrait phones), and the two volume sliders open in a pop-up below that row, never over the minimap.
- **Area-wise ambience:** the map sounds different as you move — traffic hum near main roads, market murmur near bazaars and tea stalls, birdsong near parks and trees, water shimmer near ponds and rivers, and a faint wind bed everywhere. Crossfades smoothly between areas; skipped on low or ultra-low graphics.
- **Footsteps:** your own steps follow your real movement (walk / run / sprint / crouch, quieter when crouched, softer on grass). Other players' steps are computed from the snapshots already streaming at 15 Hz — no extra network traffic — and fade out past ~20 m. A Hunter's steps are louder and heavier, so a nearby Hunter is scary.

## Graphics

The lobby has a quality setting. **Auto** starts on High on desktop (Medium on phones, Ultra-low on weak devices with 2 GB RAM or fewer, or 2 CPU cores or fewer) and steps down if the frame rate drops — a struggling device drops straight to Ultra-low after the first second. A manual pick always sticks.

| Level | What you get |
|---|---|
| High | 1.5× resolution, 4× MSAA, bloom, sharpening, tone mapping, colour grading |
| Medium | 1.25× resolution, FXAA, sharpening, tone mapping, colour grading |
| Low | native resolution, no post-processing, shorter view distance |
| Ultra-low | 0.75× resolution, no post-processing, shortest view distance, no decoration |

Map packs for the chunks nearest to you are fetched first, so the ground and buildings around you appear quickly instead of waiting for the whole area.

On every level the city uses one custom shader. It draws:

- weathered walls and per-building colour variation
- windows that reflect the sky, with sun glints
- roof parapets, worn asphalt edges and distance haze

- ground-floor shops on every street wall: shutters, lit open shops with shelves, glass fronts, and colourful signboards with Bangla-style lettering
- sunshades, window grills, AC units and brick-faced buildings

Buildings are solid: you cannot walk into them.

### Street obstacles

Every road gets deterministic street props, generated from the same map data on the client and the server: parked cars, CNGs, rickshaws, buses and decorated trucks along the kerb, plus electric poles with transformers and sagging wires on bigger roads. They are real obstacles, so the server's collision blocks you exactly where you see them, and you can hide behind them.

The streets are dressed further, all generated deterministically from the same map data:

- **Trees** — rain-trees with broad canopies and tall coconut palms, in parks and along footpaths. They are thin-instanced (one rain-tree mesh, one palm mesh) so they cost almost no FPS, and their trunks block movement on both the client and the server.
- **Tea stalls / tong shops** — a counter, bench, posts, a colourful awning and a sign board on wider roads. You can bump into them and hide behind them (collision on both sides).
- **Dustbins** — green/blue bins along the kerb and next to stalls, also solid.
- **Water tanks** — black or white plastic tanks on the roofs of taller buildings.
- **Banners and cables** — cloth banners strung across streets on sagging cables, plus small banners hanging from electric poles.

On the **low** and **ultra-low** graphics levels the decoration is thinned out (no banners, cross-street cables or roof tanks) to save draw time — but trees, stalls and bins are never removed, because the server still blocks those spots and an invisible obstacle would be unfair. The quality setting applies to chunks streamed after it is changed.

There is also a sky dome with a sun glow. The characters are lit by an outdoor environment map and have soft contact shadows.

## Install as an app (PWA)

The game installs like a native app — no app store, no download.

- **Install:** the lobby footer has an **ইনস্টল করুন** button (Chrome/Android, when the browser offers it). Once installed it opens standalone, full-screen, in landscape, with the ধাওয়া icon on the home screen. On iOS there is no install prompt, so the button stays hidden — use Safari's Share → "Add to Home Screen" instead.
- **Offline / repeat loads:** a service worker (`client/public/sw.js`) caches the app shell and the map packs, so the lobby opens fast on the second visit and still opens with no connection. The main page is always fetched fresh first (network-first), so new versions still arrive. Matches still need the server (WebSocket), so offline means the lobby opens, not a full match.
- **Icons:** the manifest (`client/public/manifest.webmanifest`, Bangla name ধাওয়া, theme colour `#0d1016`) lists `icons/icon.svg` plus `icons/icon-192.png` and `icons/icon-512.png` (gold ধ on dark). The PNGs are generated locally (see below) — they are binary files, so they cannot be pushed with the usual snapshot push and must be added through the GitHub web UI: upload `client/public/icons/icon-192.png` and `client/public/icons/icon-512.png` into `client/public/icons/` (the SVG icon ships in the repo and works until then).

## Characters

Press **চরিত্র সাজান** in the lobby or the room to open the PUBG-style character creator. A live 3D preview turns as you drag, and you choose:

The creator warms up in the background a few seconds after the lobby loads (preview engine + animation source + base models pre-fetched), so opening it later is fast instead of waiting on every download at once.

- gender (male / female)
- skin tone
- hair style and colour (women: long, ponytail, bun, bob, braid or hijab)
- beard or moustache (men)
- cap or tupi (men)
- top: t-shirt, shirt, panjabi, vest / kameez, tops; plus a colour
- bottom: jeans, trousers, lungi, shorts / salwar, skirts; plus a colour
- shoes

Your look is saved in the browser and sent to the server, which validates it. Every player sees your character. Bots get random looks.

All looks are built on realistic rigged bodies instead of the old Mixamo X Bot mannequin: **Michelle** (Mixamo, already in the repo) for women and **Jimmy** (100 Avatars, CC-BY 4.0 — see below) for men. The body is vertex-painted by bone region — realistic skin tones on the skin, outfit colours on the clothes — and the hair, beard, hats and cloth pieces are attached to the head and hip bones. The face is the base model's own textured face, not pasted-on doll eyes. The same Mixamo animations (idle, walk, run, crouch, kick) drive every look, retargeted onto each body. The X Bot file is still in the repo, but only as the shared animation source — it is no longer a visible body. The ready-made roster works the same way: every human variant gets a realistic skin tone and outfit colours instead of one flat colour over the whole body (the three armoured Soldier variants keep a single uniform colour, and the three Bangladeshi men who used to be soldiers are now built on Jimmy, so they read as men in panjabi).

> **Jimmy loads from his public URL:** the male base (100 Avatars "Jimmy", CC-BY 4.0) is fetched at runtime from the Polygonal Mind repo, so there is no file to upload — the old manual `jimmy.glb` upload is no longer needed. If that host is ever down, male looks fall back to the old mannequin body. Jimmy is stylised flat colours rather than photoreal; a truly photoreal male would need a Mixamo character downloaded and uploaded by hand — see [`client/public/characters/CREDITS.md`](client/public/characters/CREDITS.md).

Far-away players (> 40 m, or > 25 m on low quality and > 20 m on ultra-low) lose their creator accessories (hair, beard, hats, cloth pieces) until they come closer, which keeps mid-range Android phones smooth.

The older ready-made roster (Michelle, Jimmy, Soldier, Robot and the colour variants) is still in the code as a fallback. To add models, see [`client/public/characters/CREDITS.md`](client/public/characters/CREDITS.md).

## Modes

All three modes have the same eight phases: hide, hunt 1, shrink 1, hunt 2, shrink 2, hunt 3, final shrink, final hunt. The phase lengths in each row add up exactly to the match length.

| Mode | Length | Phases (seconds) |
|---|---|---|
| Quick | 6 min | 30 · 75 · 20 · 75 · 20 · 60 · 20 · 60 |
| Classic (default) | 10 min | 30 · 120 · 30 · 120 · 30 · 120 · 30 · 120 |
| Extended | 15 min | 45 · 180 · 45 · 195 · 45 · 180 · 45 · 165 |

The table shows the base lengths: **every match rolls its own** — each phase varies by up to ±25% (the total never changes), so the shrink never comes exactly when you expect it.

The next zone is shown (white ring) 20/30/45 s before each shrink.

- **Zone radii:** rolled fresh every match — 380–500 → 220–320 → 120–200 → 50–90 m (classic base: 450 → 280 → 160 → 70 m). Each next circle still lies fully inside the previous one, and the centre offset sometimes pushes right up to the rim.
- **Damage outside the zone:** 2 / 4 / 6 / 10 HP per second, out of 100 HP. Both teams take the same damage. Damage is never randomised.

**Every match starts somewhere new:** the match centre is picked at random from anywhere on the big Dhaka map — not just the 10 fixed areas — as long as the streets there can host a match (enough street spawn points; a river or empty field is skipped and re-rolled). The spot is labelled by the nearest named place, e.g. `ধানমন্ডি এলোমেলো`.

All balance values are in [`server/config.js`](server/config.js).

## Architecture

```
client/            Vite + Babylon.js browser client
  src/world.js       Dhaka city: chunk streaming (500 m chunks), custom shader, building collision
  src/chunkWorker.js builds chunk meshes off the main thread
  src/player.js      movement, stamina, proximity slowdown, third-person camera
  src/characters.js  glTF characters + Mixamo animation retargeting (AnimatorAvatar)
  src/avatars.js     player avatars, team name tags, capture bursts
  public/characters/ character models, characters.json (21-character roster)
  src/zone.js        blue zone wall, white next-zone ring
  src/audio.js       synthesised heartbeat, event sounds, background music, ambience + footsteps (WebAudio, no audio files)
  src/voice.js       proximity voice chat (WebRTC mesh, signalling over the game socket)
  src/ambience.js    area-wise sound zones sampled from the overview + loaded chunks
  src/main.js        lobby, HUD, minimap/big map, networking, results
  public/map/        Dhaka map data (OpenStreetMap, 462k buildings), 80 packs + overview
server/            Node.js (express + ws), single process
  index.js           HTTP + WebSocket, rooms, quick play, reconnect
  room.js            server-authoritative rules: phases, roles, 25% cap, capture, zone, victory, quick-play auto start, voice-signal relay
  anticheat.js       per-type rate limits, move validation, violation tracking, voice-signal validation
  bots.js            bot players (street-graph navigation, hider / hunter behaviour)
  world.js           server-side building collision, street spawn points, street graph + A*
  config.js          modes, timelines and balance values
tools/build_chunks.py   regenerate map data from an OSM .pbf
test/rules.test.mjs     bot-client rule tests (npm test)
test/browser.test.py    multi-browser end-to-end test (Playwright)
```

The server decides everything that matters:

- hunter selection, roles and the hunter cap
- captures (touch distance 1.3 m, checked 20× per second, 1.5 s cooldown)
- zones and zone damage
- timers, phases and victory

Clients send their position 20× per second. The server checks each update against the speed rules, including the hider slowdown and stamina, and against building collision. If a move breaks the rules, the server sends a correction.

During the hiding phase, Hunters are blindfolded and their client does not receive Hider positions. Each Hider's heartbeat is sent only to that Hider.

## Run locally

```bash
npm install
npm run build
npm start          # http://localhost:3000
npm test           # server rule tests with bot clients
```

For development, run `npm run dev`. It starts the server, and Vite on :5173 with /ws proxied to the server.

## Deployment

| | |
|---|---|
| Live game | https://dhaoa.onrender.com/ |
| Health check | https://dhaoa.onrender.com/health (lightweight ping target, includes `region`) · /healthz (status with room/player counts) |
| Region | Deploy in **Singapore** (`region: singapore` in `render.yaml`, `REGION=singapore` env var) for lowest RTT to Bangladesh (~35–60 ms vs ~200 ms US) |
| Voice TURN (optional) | Set `TURN_URLS` (comma-separated `turn:...` URLs), `TURN_USER`, `TURN_CRED` in Render env vars for strict NATs |
| Public rooms (JSON) | https://dhaoa.onrender.com/api/rooms |
| Hosting | Render web service (free plan, Singapore), one service for the game page, the map files and the WebSocket server |
| Auto deploy | every push to `main` |

### Keeping it awake (free)

On the free plan the service sleeps after 15 minutes without traffic. The first visit after that takes about a minute — the game shows a "সার্ভার জাগছে…" screen and retries automatically, but you can avoid the wait entirely with a free uptime pinger:

1. Create a free account at https://cron-job.org (no card needed).
2. Create a monitor (e.g. UptimeRobot or cron-job.org): URL `https://dhaoa.onrender.com/health`, every 5 minutes.
3. That is all — the tiny `/health` endpoint answers instantly and keeps the service warm. It does not wake the game or create rooms; it only proves the server is up.

Paid option: Render's paid plans (Starter, from about $7/month) never sleep, so the first load is always fast and no pinger is needed.

### Deploy your own copy (Render, free)

1. Sign in at https://render.com with GitHub.
2. Go to **New → Blueprint**, pick this repository and click **Apply**.

The included `render.yaml` sets up one web service that serves the game and the WebSocket server on the same URL.

On the free plan the service sleeps after 15 minutes without traffic. The first visit after that takes about a minute — see "Keeping it awake" above to avoid it.

## Map data

The map data is © OpenStreetMap contributors, under the ODbL. It covers the area 23.70–23.88 N, 90.33–90.47 E.

To rebuild it:

```bash
python3 tools/build_chunks.py dhaka.osm.pbf client/public/map
```
