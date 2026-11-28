# Character credits

## The 3 model files

| File | Source | Notes |
|---|---|---|
| `michelle.glb` | Mixamo character "Michelle" (via the three.js examples) | animations retargeted from `xbot.glb` |
| `soldier.glb` | Mixamo "Vanguard" soldier (via the three.js examples) | uses its own Idle / Walk / Run |
| `xbot.glb` | Mixamo "X Bot" with Mixamo animations (via the three.js examples) | also the shared animation source |

Mixamo characters and animations are free to use in games, commercial or not, under Adobe's Mixamo terms. Those terms do not allow redistributing the raw files as a standalone asset pack.

## The 12-character roster (no picker any more)

There is no character picker in the game. At the start of every match the
server assigns each player — human or bot — one of the 12 roster characters
at random, and every client is told the same assignment, so everyone sees
the same character for each player.

Only 3 of the 12 are separate model files. The other 9 are **variants** of
those rigs: same `.glb` file, but a different outfit colour (`tint` in
`characters.json`, applied to the character's own cloned materials) and a
different height, plus their own name. Variants share the model's animations
exactly like the original does.

| Character | Base model | Tint | Height |
|---|---|---|---|
| Michelle / মিশেল | `michelle.glb` | — | 1.68 m |
| Rina / রিনা | `michelle.glb` | `#ffd9b3` warm | 1.62 m |
| Nila / নীলা | `michelle.glb` | `#d9e6ff` cool | 1.70 m |
| Mitu / মিতু | `michelle.glb` | `#e8c39a` tan | 1.66 m |
| Soldier / সৈনিক | `soldier.glb` | — | 1.80 m |
| Ranger / রেঞ্জার | `soldier.glb` | `#a8d08a` green | 1.86 m |
| Falcon / বাজপাখি | `soldier.glb` | `#e6c88f` desert | 1.78 m |
| Shadow / ছায়া | `soldier.glb` | `#8fa8d8` steel blue | 1.82 m |
| X Bot / ম্যানিকিন | `xbot.glb` | — | 1.78 m |
| Bolt / বোল্ট | `xbot.glb` | `#ff8a7a` red | 1.75 m |
| Volt / ভোল্ট | `xbot.glb` | `#7ab8ff` blue | 1.80 m |
| Sona / সোনা | `xbot.glb` | `#ffd25e` gold | 1.72 m |

## Why there are no more new model files in this change

Genuinely new free Mixamo characters were looked for first (Mixamo itself
needs a login; the public three.ws avatar library now lists only one
character, Quaternius Base, which has no Mixamo skeleton and no animations
at all, so it cannot be animated by the game). The one extra model that was
verified as usable is **RobotExpressive** — a robot with its own Idle /
Walking / Running animations, from Google's model-viewer shared assets
(Apache-2.0, also in the Khronos glTF-Sample-Models set). It was **not**
added here because the GitHub tools used for this change can only push text
files, not binary `.glb` files. To add it, download
`RobotExpressive.glb` from
`https://raw.githubusercontent.com/google/model-viewer/master/packages/shared-assets/models/RobotExpressive.glb`,
drop it into this folder as `robot.glb`, and add this line to
`characters.json`:

```json
{ "id": "robot", "name": "Robot", "bn": "রোবট", "file": "robot.glb", "height": 1.75, "facing": 0, "own": { "idle": "Idle", "walk": "Walking", "run": "Running" } }
```

If the robot walks backwards, change `"facing"` to `3.14159`.

## Adding a character

1. Download a character from https://www.mixamo.com. Use **FBX Binary, T-pose, With Skin**.
2. Convert it to `.glb`, for example with `npx fbx2gltf -b -i model.fbx -o model`, or by importing it in Blender and exporting glTF.
3. Put the `.glb` file in this folder and add a line to `characters.json`. Set `height` in metres, and set `facing` to 3.14159 if the character faces backwards.
4. To add a cheap variant of an existing character instead, copy its line in `characters.json`, give it a new `id` / `name` / `bn`, a different `height`, and a `tint` hex colour. No new file is needed.

Any character on the standard Mixamo skeleton (`mixamorig:` bones) gets idle, walk, run and crouch automatically. Characters with their own animations (like Soldier) use the `own` field instead and get crouch as a body-lower fallback.

The old `thumb_<id>.png` files are leftovers from the removed character picker; nothing in the game loads them any more. To preview a roster character, run `npx vite` and open `/chartest.html?id=<id>`.

## Lighting

`../env/outdoor.env` is the "San Giuseppe Bridge" prefiltered environment from the Babylon.js Assets repository (https://github.com/BabylonJS/Assets), licensed CC BY 4.0. It provides image-based lighting for the characters.
