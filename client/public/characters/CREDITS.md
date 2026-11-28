# Character credits

## The model files

| File | Source | Notes |
|---|---|---|
| `michelle.glb` | Mixamo character "Michelle" (via the three.js examples) | animations retargeted from `xbot.glb`; the female creator base |
| `jimmy.glb` | 100 Avatars "Jimmy" (Polygonal Mind, CC-BY 4.0 — see below) | **not in the repo yet, upload it manually** (see "Why no new .glb files were committed"); the male creator base |
| `soldier.glb` | Mixamo "Vanguard" soldier (via the three.js examples) | uses its own Idle / Walk / Run |
| `xbot.glb` | Mixamo "X Bot" with Mixamo animations (via the three.js examples) | only the shared animation source now — no longer a visible body |
| `RobotExpressive.glb` (URL, not in the repo) | Google's model-viewer shared assets (Apache-2.0, also in the Khronos glTF-Sample-Models set) | loaded at runtime from `https://raw.githubusercontent.com/google/model-viewer/master/packages/shared-assets/models/RobotExpressive.glb`; uses its own Idle / Walking / Running; crouch is the procedural body-lower fallback |

Mixamo characters and animations are free to use in games, commercial or not, under Adobe's Mixamo terms. Those terms do not allow redistributing the raw files as a standalone asset pack.

## The 21-character roster (no picker any more)

There is no character picker in the game. At the start of every match the
server assigns each player — human or bot — one of the 21 roster characters
at random, and every client is told the same assignment, so everyone sees
the same character for each player.

Only 4 of the 21 are separate models. The other 17 are **variants** of
those rigs: same `.glb` file (or, for Robot, same URL), but a different outfit
colour (`tint` in `characters.json`, applied to the character's own cloned
materials) and a different height, plus their own name. Variants share the
model's animations exactly like the original does. Eight of the variants are
Bangladeshi-style characters — Bangladeshi names, South Asian skin tones and
traditional outfit colours (white panjabi, green lungi, red and mustard saris,
sky-blue panjabi) with realistic heights. The X Bot mannequin is gone as a
body: its old roster slot is Jimmy now, and `xbot.glb` survives only as the
shared animation source.

| Character | Base model | Tint | Height |
|---|---|---|---|
| Michelle / মিশেল | `michelle.glb` | — | 1.68 m |
| Rina / রিনা | `michelle.glb` | `#ffd9b3` warm | 1.62 m |
| Nila / নীলা | `michelle.glb` | `#d9e6ff` cool | 1.70 m |
| Mitu / মিতু | `michelle.glb` | `#e8c39a` tan | 1.66 m |
| Salma / সালমা | `michelle.glb` | `#c0392b` red sari | 1.58 m |
| Nasrin / নাসরিন | `michelle.glb` | `#d9a441` mustard sari | 1.55 m |
| Farhana / ফারহানা | `michelle.glb` | `#16a085` teal sari | 1.60 m |
| Soldier / সৈনিক | `soldier.glb` | — | 1.80 m |
| Ranger / রেঞ্জার | `soldier.glb` | `#a8d08a` green | 1.86 m |
| Falcon / বাজপাখি | `soldier.glb` | `#e6c88f` desert | 1.78 m |
| Shadow / ছায়া | `soldier.glb` | `#8fa8d8` steel blue | 1.82 m |
| Rahim / রহিম | `soldier.glb` | `#f5f1e8` white panjabi | 1.70 m |
| Karim / করিম | `soldier.glb` | `#3d7a4d` green | 1.74 m |
| Tanvir / তানভীর | `soldier.glb` | `#b07a52` brown | 1.76 m |
| X Bot / ম্যানিকিন → Jimmy / জিমি | `jimmy.glb` | — | 1.75 m |
| Bolt / বোল্ট | `jimmy.glb` | `#ff8a7a` red | 1.75 m |
| Volt / ভোল্ট | `jimmy.glb` | `#7ab8ff` blue | 1.80 m |
| Sona / সোনা | `jimmy.glb` | `#ffd25e` gold | 1.72 m |
| Arif / আরিফ | `jimmy.glb` | `#7fb3d5` sky blue | 1.68 m |
| Shanto / শান্ত | `jimmy.glb` | `#e67e22` marigold | 1.66 m |
| Robot / রোবট | `RobotExpressive.glb` (URL) | — | 1.75 m |

## Why no new `.glb` files were committed

**Jimmy is converted and ready, but it is not in the repo yet** — and the
reason is the tooling, not the model. The GitHub tools used for this change
can only push text files, not binary `.glb` files, and local git has no
credentials. So `jimmy.glb` (1.5 MB, converted from the 100 Avatars "Jimmy"
`.vrm` — the VRM is plain glTF 2.0 with an exact `mixamorig:` skeleton, so the
conversion only stripped the VRM extension block) has to be uploaded by hand:

1. On GitHub, open the repo → `client/public/characters/` → **Add file → Upload files**.
2. Upload `jimmy.glb` and commit directly to `main`.
3. No code change is needed after that: `characters.json` already points at
   `jimmy.glb`, and the game loads it on the next deploy. Until the file is
   there, male looks and the six Jimmy roster entries automatically fall back
   to the old X Bot mannequin body (see `characters.js` `#loadFile`) — the
   game never breaks, men just look like before until the upload.

Other genuinely new free characters were looked for first. No realistic
plain-civilian male with a Mixamo skeleton exists as a `.glb` on a stable
CORS-open URL: Mixamo itself needs a login; the public three.js repo holds
only Michelle, Xbot and Soldier (Soldier is armoured with a visor and no
face, so it cannot be a creator base); Quaternius is no longer CC0 and its
models are not Mixamo-compatible; Kenney is blocky cartoon; Ready Player Me
is shutting down and non-commercial; Poly Pizza needs an API key. Jimmy is
the honest compromise: a real human face and civilian body on the exact
Mixamo rig, stylised flat colours rather than photoreal, CC-BY 4.0 (credit
Polygonal Mind — this file).

The one exception to the binary rule is **RobotExpressive**, which is not in
the repo at all:
`characters.json` points at its public URL instead, and `characters.js`
loads any `file` starting with `https://` straight from that URL at runtime
(the host sends `Access-Control-Allow-Origin: *`, so the browser is allowed
to fetch it). If that host is ever unreachable, only Robot-assigned players
are affected; every other character loads from the repo as before. If the
robot walks backwards, change its `"facing"` to `3.14159`. The same applies
to Jimmy: if he walks backwards, change his `"facing"` to `3.14159`.

## Adding a character

1. Download a character from https://www.mixamo.com. Use **FBX Binary, T-pose, With Skin**.
2. Convert it to `.glb`, for example with `npx fbx2gltf -b -i model.fbx -o model`, or by importing it in Blender and exporting glTF.
3. Put the `.glb` file in this folder and add a line to `characters.json`. Set `height` in metres, and set `facing` to 3.14159 if the character faces backwards.
4. To add a cheap variant of an existing character instead, copy its line in `characters.json`, give it a new `id` / `name` / `bn`, a different `height`, and a `tint` hex colour. No new file is needed.

Any character on the standard Mixamo skeleton (`mixamorig:` bones) gets idle, walk, run and crouch automatically. Characters with their own animations (like Soldier) use the `own` field instead and get crouch as a body-lower fallback.

The character creator builds looks on the two base bodies wired in the
top-level `"creator"` mapping of `characters.json` (`"m"` for men, `"f"` for
women) — change those two ids to switch the base bodies. If a base file is
missing from the repo, the creator falls back to the old X Bot mannequin body
automatically (see `#loadFile` in `characters.js`), so the game never breaks.

The old `thumb_<id>.png` files are leftovers from the removed character picker; nothing in the game loads them any more. To preview a roster character, run `npx vite` and open `/chartest.html?id=<id>`.

## Lighting

`../env/outdoor.env` is the "San Giuseppe Bridge" prefiltered environment from the Babylon.js Assets repository (https://github.com/BabylonJS/Assets), licensed CC BY 4.0. It provides image-based lighting for the characters.
