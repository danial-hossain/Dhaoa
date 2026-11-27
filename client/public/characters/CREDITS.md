# Character credits

| File | Source | Notes |
|---|---|---|
| `michelle.glb` | Mixamo character "Michelle" (via the three.js examples) | animations retargeted from `xbot.glb` |
| `soldier.glb` | Mixamo "Vanguard" soldier (via the three.js examples) | uses its own Idle / Walk / Run |
| `xbot.glb` | Mixamo "X Bot" with Mixamo animations (via the three.js examples) | also the shared animation source |

Mixamo characters and animations are free to use in games, commercial or not, under Adobe's Mixamo terms. Those terms do not allow redistributing the raw files as a standalone asset pack.

## Adding a character

1. Download a character from https://www.mixamo.com. Use **FBX Binary, T-pose, With Skin**.
2. Convert it to `.glb`, for example with `npx fbx2gltf -b -i model.fbx -o model`, or by importing it in Blender and exporting glTF.
3. Put the `.glb` file in this folder and add a line to `characters.json`. Set `height` in metres, and set `facing` to 3.14159 if the character faces backwards.
4. Render a thumbnail: run `npx vite`, open `/chartest.html?id=<id>` and save it as `thumb_<id>.png`.

Any character on the standard Mixamo skeleton (`mixamorig:` bones) gets idle, walk, run and crouch automatically.

## Lighting

`../env/outdoor.env` is the "San Giuseppe Bridge" prefiltered environment from the Babylon.js Assets repository (https://github.com/BabylonJS/Assets), licensed CC BY 4.0. It provides image-based lighting for the characters.
