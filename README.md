# ধাওয়া · Dhaoa

Multiplayer **infection hide & seek** on a real 3D map of Dhaka, in the browser.

### ▶ Play now: **https://dhaoa.onrender.com/**

Create a room, press **লিংক কপি** and send the link to friends. They land straight in your room, for example `https://dhaoa.onrender.com/?room=ABCD`. The server runs on Render's free plan, so the first visit after a quiet period can take about a minute to wake it up.

One player starts as the **Hunter**. Everyone else hides. A Hunter catches a Hider by touching them, and the Hider becomes a Hunter. When a catch happens, the Hunter gives the caught player a playful kick to the backside — a short (~0.9 s) animation, visual only; the rules do not change. Once Hunters reach 25% of the starting players, anyone caught after that is eliminated instead. A PUBG-style safe zone shrinks four times. When a Hunter is within 30 m, a Hider hears a heartbeat and slows down.

- Hunters win the moment no Hider is left.
- Hiders win if at least one of them is alive when the clock hits zero. Every survivor counts as a winner.

## Play

Open **https://dhaoa.onrender.com/** in a desktop browser (Chrome, Edge or Firefox). Enter a name, then pick one:

- **দ্রুত খেলুন (Quick play):** joins an open public room. The match starts by itself after 15 seconds, or right away with **এখনই শুরু করুন**. Empty places are filled with bots up to 6 players, so you can always play, even alone.
- **নতুন রুম বানান:** creates a private room. Share its 4-letter code or the copied link. The host chooses the mode, can add 0–10 bots, and presses **ম্যাচ শুরু করুন**.

A match needs at least 2 players, humans and bots together, and allows up to 24.

### Bots

Bots run on the server and follow exactly the same rules as people: the same speeds, stamina, heartbeat slowdown, zone damage and touch capture. They move along the real street network using A* pathfinding over the OpenStreetMap roads.

- **Hider bots** pick hiding spots inside the safe zone, crouch, run away from any hunter they can see, and move when the zone shrinks.
- **Hunter bots** chase hiders they can see (line of sight, up to 55 m) and otherwise search the zone.
- **Getting out of the zone** always comes first for both.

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
| Mouse | look (click the game to lock the mouse, Esc to release) |
| Mouse wheel | camera distance |
| M | full map with the current and next zone |

## Graphics

The lobby has a quality setting. **Auto** starts on High on desktop and steps down if the frame rate drops.

| Level | What you get |
|---|---|
| High | 1.5× resolution, 4× MSAA, bloom, sharpening, tone mapping, colour grading |
| Medium | 1.25× resolution, FXAA, sharpening, tone mapping, colour grading |
| Low | native resolution, no post-processing, shorter view distance |

On every level the city uses one custom shader. It draws:

- weathered walls and per-building colour variation
- windows that reflect the sky, with sun glints
- roof parapets, worn asphalt edges and distance haze

There is also a sky dome with a sun glow. The characters are lit by an outdoor environment map and have soft contact shadows.

## Characters

There is no character picker any more. At the start of every match the server assigns each player a random character from **21** — 4 real models (Michelle, Soldier and X Bot, plus Robot, which is loaded at runtime from its public Apache-2.0 URL) and 17 outfit variants of those rigs (different colours and heights), including 8 Bangladeshi-style characters: Rahim, Karim, Salma, Nasrin, Arif, Tanvir, Shanto and Farhana. Bots get a random character too, and every client sees the same character for each player. Your assigned character's name shows in the HUD under your role badge.

The 3 base Mixamo models are rigged models. A single Mixamo animation set (idle, walk, run, crouch) is retargeted onto each character with Babylon's `AnimatorAvatar`. The playback speed follows how fast the player is moving. Hunters get a red tint and a red ring under their feet. The variants are honest variants: same rig, different outfit colour and height — no new `.glb` files were committed, because new model files cannot be pushed through this project's GitHub tooling; Robot is the one exception, loaded from its public URL instead of from the repo.

To add more characters, see [`client/public/characters/CREDITS.md`](client/public/characters/CREDITS.md).

## Modes

All three modes have the same eight phases: hide, hunt 1, shrink 1, hunt 2, shrink 2, hunt 3, final shrink, final hunt. The phase lengths in each row add up exactly to the match length.

| Mode | Length | Phases (seconds) |
|---|---|---|
| Quick | 6 min | 30 · 75 · 20 · 75 · 20 · 60 · 20 · 60 |
| Classic (default) | 10 min | 30 · 120 · 30 · 120 · 30 · 120 · 30 · 120 |
| Extended | 15 min | 45 · 180 · 45 · 195 · 45 · 180 · 45 · 165 |

The next zone is shown (white ring) 20/30/45 s before each shrink.

- **Zone radii:** 450 → 280 → 160 → 70 m.
- **Damage outside the zone:** 2 / 4 / 6 / 10 HP per second, out of 100 HP. Both teams take the same damage.

All balance values are in [`server/config.js`](server/config.js).

## Architecture

```
client/            Vite + Babylon.js browser client
  src/world.js       Dhaka city: chunk streaming (500 m chunks), custom shader, building collision
  src/chunkWorker.js builds chunk meshes off the main thread
  src/player.js      movement, stamina, proximity slowdown, third-person camera
  src/characters.js  glTF characters + Mixamo animation retargeting (AnimatorAvatar)
  src/avatars.js     player avatars, team name tags, capture bursts
  public/characters/ character models, characters.json (12-character roster)
  src/zone.js        blue zone wall, white next-zone ring
  src/audio.js       synthesised heartbeat and event sounds (WebAudio)
  src/main.js        lobby, HUD, minimap/big map, networking, results
  public/map/        Dhaka map data (OpenStreetMap, 462k buildings), 80 packs + overview
server/            Node.js (express + ws), single process
  index.js           HTTP + WebSocket, rooms, quick play, reconnect
  room.js            server-authoritative rules: phases, roles, 25% cap, capture, zone, victory, quick-play auto start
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
| Health check | https://dhaoa.onrender.com/healthz |
| Public rooms (JSON) | https://dhaoa.onrender.com/api/rooms |
| Hosting | Render web service (free plan, Singapore), one service for the game page, the map files and the WebSocket server |
| Auto deploy | every push to `main` |

### Deploy your own copy (Render, free)

1. Sign in at https://render.com with GitHub.
2. Go to **New → Blueprint**, pick this repository and click **Apply**.

The included `render.yaml` sets up one web service that serves the game and the WebSocket server on the same URL.

On the free plan the service sleeps after 15 minutes without traffic. The first visit after that takes about a minute.

## Map data

The map data is © OpenStreetMap contributors, under the ODbL. It covers the area 23.70–23.88 N, 90.33–90.47 E.

To rebuild it:

```bash
python3 tools/build_chunks.py dhaka.osm.pbf client/public/map
```
