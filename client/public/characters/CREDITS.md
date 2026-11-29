# Character credits

## The model files

| File | Source | Notes |
|---|---|---|
| `michelle.glb` | Mixamo character "Michelle" (via the three.js examples) | animations retargeted from `xbot.glb`; the female creator base |
| `jimmy.glb` | 100 Avatars "Jimmy" (Polygonal Mind, CC-BY 4.0 — see below) | **no longer needed** — see the `.vrm` row below; the converted file is not in the repo |
| `100Avatars_003_Jimmy.vrm` (URL, not in the repo) | 100 Avatars "Jimmy" (Polygonal Mind, CC-BY 4.0 — see below) | loaded at runtime from `https://raw.githubusercontent.com/PolygonalMind/100Avatars/master/100Avatars_003/100Avatars_003_Jimmy.vrm` (plain glTF 2.0, exact `mixamorig:` skeleton, 1.5 MB, no `extensionsRequired`); the male creator base. The loader is told to use the glTF plugin for `.vrm` files (see `characters.js` `#loadFile`). Jimmy's `"facing"` is `3.14159` on all 9 Jimmy entries (his toes point −Z, so he ran facing the camera before this was set). If the host is ever unreachable, Jimmy entries fall back to the X Bot body. |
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
those rigs: same `.glb` file (or, for Robot and Jimmy, same URL), but a
different realistic skin tone and outfit colours (`skin` / `top` / `bot`
in `characters.json`, painted per body region from the skin weights — skin
on the head, hands and arms, top on the torso, bottom on the hips and legs)
and a different height, plus their own name. Variants share the model's
animations exactly like the original does. Eight of the variants are
Bangladeshi-style characters — Bangladeshi names, South Asian skin tones
and traditional outfit colours (white panjabi, green lungi, red and
mustard saris, sky-blue panjabi) with realistic heights. The old
whole-body `tint` (one flat colour over the entire body, face included)
survives only for the three armoured Soldier variants, where the whole
body really is one uniform. The X Bot mannequin is gone as a body: its
old roster slot is Jimmy now, and `xbot.glb` survives only as the shared
animation source. The three Bangladeshi men who used to be armoured
soldiers (Rahim, Karim, Tanvir) are now built on Jimmy, so they read as
men in panjabi instead of soldiers in coloured armour.

| Character | Base model | Skin / Top / Bottom | Height |
|---|---|---|---|
| Michelle / মিশেল | `michelle.glb` | own texture | 1.68 m |
| Rina / রিনা | `michelle.glb` | `#e2b088` / `#e27aa6` pink / `#1f3a6b` navy | 1.62 m |
| Nila / নীলা | `michelle.glb` | `#c98f63` / `#5aa3d6` sky / `#f4f2ec` white | 1.70 m |
| Mitu / মিতু | `michelle.glb` | `#ab744d` / `#d8a72e` mustard / `#1b1d22` black | 1.66 m |
| Salma / সালমা | `michelle.glb` | `#ab744d` / `#b3261e` red sari / `#b3261e` | 1.58 m |
| Nasrin / নাসরিন | `michelle.glb` | `#c98f63` / `#d8a72e` mustard sari / `#d8a72e` | 1.55 m |
| Farhana / ফারহানা | `michelle.glb` | `#8c5838` / `#16a085` teal sari / `#16a085` | 1.60 m |
| Soldier / সৈনিক | `soldier.glb` | own armour | 1.80 m |
| Ranger / রেঞ্জার | `soldier.glb` | whole-body tint `#a8d08a` green | 1.86 m |
| Falcon / বাজপাখি | `soldier.glb` | whole-body tint `#e6c88f` desert | 1.78 m |
| Shadow / ছায়া | `soldier.glb` | whole-body tint `#8fa8d8` steel blue | 1.82 m |
| Jimmy / জিমি | Jimmy `.vrm` (URL) | own texture | 1.75 m |
| Bolt / বোল্ট | Jimmy `.vrm` (URL) | `#e2b088` / `#b3261e` red / `#1b1d22` black | 1.75 m |
| Volt / ভোল্ট | Jimmy `.vrm` (URL) | `#c98f63` / `#1f3a6b` navy / `#7d8088` grey | 1.80 m |
| Sona / সোনা | Jimmy `.vrm` (URL) | `#ab744d` / `#d8a72e` mustard / `#1b1d22` black | 1.72 m |
| Arif / আরিফ | Jimmy `.vrm` (URL) | `#c98f63` / `#5aa3d6` sky blue / `#1f3a6b` navy | 1.68 m |
| Shanto / শান্ত | Jimmy `.vrm` (URL) | `#8c5838` / `#e67e22` marigold / `#1b1d22` black | 1.66 m |
| Rahim / রহিম | Jimmy `.vrm` (URL) | `#ab744d` / `#f4f2ec` white panjabi / `#f4f2ec` | 1.70 m |
| Karim / করিম | Jimmy `.vrm` (URL) | `#8c5838` / `#2e6b3c` green / `#f4f2ec` white | 1.74 m |
| Tanvir / তানভীর | Jimmy `.vrm` (URL) | `#c98f63` / `#b07a52` brown / `#1b1d22` black | 1.76 m |
| Robot / রোবট | `RobotExpressive.glb` (URL) | — | 1.75 m |

## Why no new `.glb` files were committed

The GitHub tools used for this change can only push text files, not binary
`.glb` files, and local git has no credentials. So no new model file was
committed — instead, **Jimmy now loads at runtime from his public URL**
(see the `.vrm` row above), the same way RobotExpressive already did.
`characters.js` loads any `file` starting with `https://` straight from
that URL (the host sends `Access-Control-Allow-Origin: *`, so the browser
is allowed to fetch it). The old manual `jimmy.glb` upload is **no longer
needed**: the converted `jimmy.glb` file was never uploaded, and nothing
in the code points at it any more. If the host is ever unreachable, Jimmy
entries fall back to the X Bot body (see `characters.js` `#loadFile`) —
the game never breaks.

A genuinely photoreal male was looked for first, and honestly not found as
a free file on a stable public URL: Mixamo itself needs a login; the public
three.js repo holds only Michelle, Xbot and Soldier (Soldier is armoured
with a visor and no face, so it cannot be a creator base); CesiumMan
(Khronos samples) has a custom 19-joint rig and no animations; "Kira"
(three.js examples) is a whole room scene on a Blender rig, not a
character; the Babylon "Dude" has generic `bone0…bone57` names, so Mixamo
clips cannot retarget onto it; the VALID avatar library (MIT) is FBX-only
with a Unity humanoid rig; 1DesignTool models are 8–19 MB under a custom
licence, not CC0/CC-BY; Quaternius is no longer CC0 and its models are not
Mixamo-compatible; Kenney is blocky cartoon; Ready Player Me is shutting
down and non-commercial; Poly Pizza needs an API key. Jimmy is the honest
compromise: a real human face and civilian body on the exact Mixamo rig,
stylised flat colours rather than photoreal, CC-BY 4.0 (credit Polygonal
Mind — this file). What makes him (and every other character) read as a
real person now is the region painting: realistic skin tones on the skin
regions and outfit colours on the clothes, instead of one flat colour over
the whole body — plus the creator no longer pastes primitive doll-eyes on
top of the models' own textured faces.

## Round 2: making the same models read more human

The models did not change, but the way they are finished did (see
`look.js` `paintRegions` / `buildHead` / `buildHips`):
- **Skin is no longer one flat colour.** Skin regions get a smooth
  low-frequency mottle from the vertex position, so the face, hands and
  arms vary like real skin instead of reading as painted plastic. Cloth
  keeps only a faint weave jitter; shoes stay uniform.
- **Soft sheen instead of dead matte.** The body material went from
  roughness 0.75 to 0.62, and hair/beard accessories now carry a real
  specular highlight (0.32) so hair reads as hair, not a matte plastic
  ball. Cloth accessories stay dull.
- **Finished garments.** Panjabi, kameez, lungi and skirts now end in a
  thin darker hem band instead of a cut cone edge.
- Jimmy's facing is fixed: all 9 Jimmy entries now use `"facing":
  3.14159` (his toes point −Z, so he used to run facing the camera).

**Legs and arms — the upside-down fix, corrected.** The first fix
(`mirrorFlippedKeys` in `characters.js`) mirrored any bone whose child
joint pointed opposite to the Mixamo source. That was too eager, and
two different bugs hid in it:
- Michelle's thighs point opposite, but their rest frames are rotated
  ~176° — a rotation, not a reflection — so mirroring them bent her
  knees backwards through the whole walk/run cycle and flipped her
  feet up (ankle 1.14 m high).
- Jimmy's arms point opposite in their local frames, but his 180°
  facing (applied before the retarget) already accounts for that:
  AnimatorAvatar folds the facing into the keys, which is what makes
  his legs bend forward. Mirroring on top of it put his arms straight
  back up (idle hands 1.76 m instead of 0.70 m).
The test is now done in the **world frame**: each child direction is
rotated by its bone's rest-pose world orientation plus the body's
facing rotation, and a bone is mirrored only if the children still
point opposite (dot < −0.9) *and* the rest frames agree (under 10°).
For the current roster that mirrors nothing — the raw retarget is
correct for every model — and the function stays as the safety net for
a future model with a genuine reflection. Verified headlessly through
the real `CharacterLib` path: Jimmy idle hands 0.70–0.71 m (head
1.39 m), walk/run knees forward, feet on the ground; Michelle and
Soldier (the Hunter) likewise clean in idle/walk/run.

Honest limits that remain: each body is a single mesh with a single
material, so skin and cloth share one roughness; Jimmy is low-poly
(3,017 verts vs Michelle's 16,340) with a stylised painted face; the face
texture itself cannot be changed without a new model file. Still not
photoreal — but no longer flat, matte and doll-like at game distance.

One real next step was investigated and **not** taken yet: Microsoft
Rocketbox (MIT licence, 115 professionally-modelled textured humans,
also as GLB on Hugging Face via `codepawl/rocketbox-avatars-glb`).
Rocketbox would be a genuine step up in realism — but its rig is the
3ds Max **Bip01** skeleton, not Mixamo's `mixamorig:` bones, so the game
would need a bone-name remap layer (`Bip01 Pelvis` → `Hips`, etc.) in
`characters.js`/`look.js` plus a retarget check before any roster entry
could use it. That is a bigger job than a polish pass; it is left for a
separate decision.

If a photoreal male is wanted later, the realistic path is Mixamo itself:
download a character (e.g. "Adam" or "Malcolm") from https://www.mixamo.com
(free with an Adobe login, FBX Binary, T-pose, With Skin), convert it to
`.glb` (e.g. `npx fbx2gltf -b -i model.fbx -o model`, or Blender), upload
the `.glb` to this folder via the GitHub web UI, and point the `"creator"`
mapping's `"m"` and the Jimmy roster entries at it — the Mixamo animations
retarget automatically.

## Adding a character

1. Download a character from https://www.mixamo.com. Use **FBX Binary, T-pose, With Skin**.
2. Convert it to `.glb`, for example with `npx fbx2gltf -b -i model.fbx -o model`, or by importing it in Blender and exporting glTF.
3. Put the `.glb` file in this folder and add a line to `characters.json` — or, if the model lives on a stable CORS-open public URL, point `"file"` at that URL instead (a `.vrm` URL works too: it is plain glTF 2.0, loaded with the glTF plugin — see `characters.js` `#loadFile`). Set `height` in metres, and set `facing` to 3.14159 if the character faces backwards.
4. To add a cheap variant of an existing character instead, copy its line in `characters.json`, give it a new `id` / `name` / `bn`, a different `height`, and different `skin` / `top` / `bot` hex colours (realistic skin tone + outfit colours — never a whole-body `tint` on a human). No new file is needed.

Any character on the standard Mixamo skeleton (`mixamorig:` bones) gets idle, walk, run and crouch automatically. Characters with their own animations (like Soldier) use the `own` field instead and get crouch as a body-lower fallback.

The character creator builds looks on the two base bodies wired in the
top-level `"creator"` mapping of `characters.json` (`"m"` for men, `"f"` for
women) — change those two ids to switch the base bodies. If a base file is
missing from the repo, the creator falls back to the old X Bot mannequin body
automatically (see `#loadFile` in `characters.js`), so the game never breaks.

The old `thumb_<id>.png` files are leftovers from the removed character picker; nothing in the game loads them any more. To preview a roster character, run `npx vite` and open `/chartest.html?id=<id>`.

## Lighting

`../env/outdoor.env` is the "San Giuseppe Bridge" prefiltered environment from the Babylon.js Assets repository (https://github.com/BabylonJS/Assets), licensed CC BY 4.0. It provides image-based lighting for the characters.
