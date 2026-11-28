# Character credits

## The model files

| File | Source | Notes |
|---|---|---|
| `michelle.glb` | Mixamo character "Michelle" (via the three.js examples) | animations retargeted from `xbot.glb` |
| `soldier.glb` | Mixamo "Vanguard" soldier (via the three.js examples) | uses its own Idle / Walk / Run |
| `xbot.glb` | Mixamo "X Bot" with Mixamo animations (via the three.js examples) | also the shared animation source |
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
sky-blue panjabi) with realistic heights.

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
| X Bot / ম্যানিকিন | `xbot.glb` | — | 1.78 m |
| Bolt / বোল্ট | `xbot.glb` | `#ff8a7a` red | 1.75 m |
| Volt / ভোল্ট | `xbot.glb` | `#7ab8ff` blue | 1.80 m |
| Sona / সোনা | `xbot.glb` | `#ffd25e` gold | 1.72 m |
| Arif / আরিফ | `xbot.glb` | `#7fb3d5` sky blue | 1.68 m |
| Shanto / শান্ত | `xbot.glb` | `#e67e22` marigold | 1.66 m |
| Robot / রোবট | `RobotExpressive.glb` (URL) | — | 1.75 m |

## Why no new `.glb` files were committed

Genuinely new free characters were looked for first, but none could be
committed: Mixamo itself needs a login; the public three.ws avatar library
now lists only Quaternius Base, which has no Mixamo skeleton and no
animations at all; Kira (three.js examples) has no animations and no Mixamo
skeleton; CesiumMan (Khronos samples) has one unnamed animation and a
non-Mixamo skeleton; and the GitHub tools used for this change can only push
text files, not binary `.glb` files.

The one exception is **RobotExpressive**, which is not in the repo at all:
`characters.json` points at its public URL instead, and `characters.js`
loads any `file` starting with `https://` straight from that URL at runtime
(the host sends `Access-Control-Allow-Origin: *`, so the browser is allowed
to fetch it). If that host is ever unreachable, only Robot-assigned players
are affected; every other character loads from the repo as before. If the
robot walks backwards, change its `"facing"` to `3.14159`.

## Adding a character

1. Download a character from https://www.mixamo.com. Use **FBX Binary, T-pose, With Skin**.
2. Convert it to `.glb`, for example with `npx fbx2gltf -b -i model.fbx -o model`, or by importing it in Blender and exporting glTF.
3. Put the `.glb` file in this folder and add a line to `characters.json`. Set `height` in metres, and set `facing` to 3.14159 if the character faces backwards.
4. To add a cheap variant of an existing character instead, copy its line in `characters.json`, give it a new `id` / `name` / `bn`, a different `height`, and a `tint` hex colour. No new file is needed.

Any character on the standard Mixamo skeleton (`mixamorig:` bones) gets idle, walk, run and crouch automatically. Characters with their own animations (like Soldier) use the `own` field instead and get crouch as a body-lower fallback.

The old `thumb_<id>.png` files are leftovers from the removed character picker; nothing in the game loads them any more. To preview a roster character, run `npx vite` and open `/chartest.html?id=<id>`.

## Lighting

`../env/outdoor.env` is the "San Giuseppe Bridge" prefiltered environment from the Babylon.js Assets repository (https://github.com/BabylonJS/Assets), licensed CC BY 4.0. It provides image-based lighting for the characters.
