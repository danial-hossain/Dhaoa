// PUBG-style character looks: a realistic rigged base body — Michelle for
// women, Jimmy for men — turned into a person by painting skin / clothes /
// shoes per body part (vertex colours from the skin weights) and adding
// hair, beard, hats, hijab, lungi, skirt and panjabi as separate meshes that follow the
// head and hips bones every frame. The face itself is the base model's own
// textured face — no primitive doll-eyes are pasted on top of it any more.
// The look is a small object of option indices, validated on the server
// and sent to every player.
import { MeshBuilder, StandardMaterial, Color3, TransformNode, Vector3, Matrix, Quaternion, VertexBuffer, Mesh } from '@babylonjs/core';

import { OPTIONS } from './lookdata.js';
export { OPTIONS, randomLook, sanitizeLook } from './lookdata.js';

const C = hex => Color3.FromHexString(hex);
const mix = (a, b, t) => new Color3(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t);

// ---- body paint from skin weights ----
function region(name) {
  const n = name.replace(/^.*:/, '');
  if (/Head|Neck|Eye/.test(n)) return 'head';
  if (/Hand|Thumb|Index|Middle|Ring|Pinky/.test(n)) return 'hand';
  if (/ForeArm/.test(n)) return 'forearm';
  if (/Arm|Shoulder/.test(n)) return 'upperarm';
  if (/Spine/.test(n)) return 'torso';
  if (/Hips/.test(n)) return 'hips';
  if (/UpLeg/.test(n)) return 'thigh';
  if (/Leg/.test(n)) return 'shin';
  if (/Foot|Toe/.test(n)) return 'foot';
  return 'torso';
}

// shared vertex-colour paint: each vertex takes the colour of the body
// region its strongest skin-weight bone belongs to. Vertex colours
// multiply the model's own texture, so the face and fabric detail stay
// visible under the new colours; albedo is set to white so the paint is
// not double-tinted. `colors` maps region names (see region()) to Color3.
// Skin is not painted flat: a smooth low-frequency mottle from the vertex
// position breaks the uniform plastic look (real skin varies across the
// face, hands and arms). Cloth keeps a small hash jitter; shoes stay
// uniform. One material covers the whole body (single-mesh models), so the
// roughness is a compromise — 0.62, soft sheen instead of dead matte.
//
// texLevel lifts the baked diffuse texture: the vertex paint multiplies
// the texture, and the textures are far from white — Michelle's is dark
// (median texel ~0.3, so picked colours rendered muddy and dark, white
// rendered grey) while Jimmy's is a light tan (~0.8). The level scales
// the texture toward neutral so the painted outfit shows as picked; the
// face keeps its features because its dark lines (eyes, mouth) stay dark
// relative to the lifted skin. Values were measured from the model files
// (per-region texture averages); tune them in characters.js if the live
// render is still off — the real fix for Michelle is a lighter baked
// texture, which needs a new .glb upload.
function paintRegions(meshes, skeleton, colors, texLevel = 1) {
  const names = skeleton.bones.map(b => region(b.name));
  for (const m of meshes) {
    m.makeGeometryUnique();
    const idx = m.getVerticesData(VertexBuffer.MatricesIndicesKind), w = m.getVerticesData(VertexBuffer.MatricesWeightsKind);
    const pos = m.getVerticesData(VertexBuffer.PositionKind);
    if (!idx || !w) continue;
    const n = m.getTotalVertices(), cols = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      let best = 0, bw = -1;
      for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
      const c = colors[names[best]] || colors.torso;
      let jitter;
      if (c === colors.head) { // skin: smooth mottling, not flat plastic
        const px = pos ? pos[i * 3] : 0, py = pos ? pos[i * 3 + 1] : 0, pz = pos ? pos[i * 3 + 2] : 0;
        jitter = 0.94 + 0.06 * (0.5 + 0.5 * Math.sin(px * 43 + py * 29 + pz * 37 + (i % 5) * 0.9));
      } else if (names[best] === 'foot') jitter = 1; // shoes: uniform
      else jitter = 0.94 + 0.06 * ((i * 2654435761) % 997) / 997; // cloth: faint weave
      cols[i * 4] = c.r * jitter; cols[i * 4 + 1] = c.g * jitter; cols[i * 4 + 2] = c.b * jitter; cols[i * 4 + 3] = 1;
    }
    m.setVerticesData(VertexBuffer.ColorKind, cols, false, 4);
    m.useVertexColors = true;
    const mat = m.material;
    if (mat) {
      if (mat.albedoColor !== undefined) { mat.albedoColor = Color3.White(); mat.metallic = 0; mat.roughness = 0.62; if (mat.albedoTexture) mat.albedoTexture.level = texLevel; }
      else if (mat.diffuseColor !== undefined) { mat.diffuseColor = Color3.White(); mat.specularColor = new Color3(0.25, 0.25, 0.25); if (mat.diffuseTexture) mat.diffuseTexture.level = texLevel; }
    }
  }
}

export function paintBody(meshes, skeleton, look, texLevel = 1) {
  const skin = C(OPTIONS.skin[look.skin]), top = C(OPTIONS.cloth[look.tc]), bot = C(OPTIONS.cloth[look.bc]), shoe = C(OPTIONS.shoe[look.shoe]);
  const f = look.g === 1;
  const sleeveLong = f ? look.top !== 1 && look.top !== 3 : look.top === 1 || look.top === 2;
  const sleeveless = !f && look.top === 3;
  const shorts = !f && look.bot === 1;
  const bare = { head: skin, hand: skin, forearm: sleeveLong ? top : skin, upperarm: sleeveless ? skin : top, torso: top, hips: bot, thigh: bot, shin: shorts ? skin : bot, foot: shoe };
  if (f && look.bot >= 2) bare.shin = skin; // skirts: bare legs under the skirt mesh
  paintRegions(meshes, skeleton, bare, texLevel);
}

// Roster variants (no creator look): the same region paint, but the colours
// come from the manifest entry (skin / top / bot / shoe) instead of a look.
// Both bases wear short sleeves / bare arms, so arms stay skin — a variant
// reads as a real person in different clothes, instead of one flat colour
// over the whole body (the old whole-body "tint" turned faces red, blue,
// gold… like a plastic doll).
export function paintVariant(meshes, skeleton, def, texLevel = 1) {
  const skin = C(def.skin || '#c98f63'), top = C(def.top || '#f4f2ec'), bot = C(def.bot || '#1b1d22'), shoe = C(def.shoe || '#141414');
  paintRegions(meshes, skeleton, { head: skin, hand: skin, forearm: skin, upperarm: skin, torso: top, hips: bot, thigh: bot, shin: bot, foot: shoe }, texLevel);
}

// ---- accessories ----
// spec: specular highlight strength. Hair and beard get a real sheen (0.32)
// so they read as hair instead of a matte plastic ball; cloth stays dull (0.1).
function mat(scene, col, rough = 0.85, spec = 0.1) {
  const m = new StandardMaterial('acc', scene);
  m.diffuseColor = col; m.specularColor = new Color3(spec, spec * 0.95, spec * 0.9);
  return m;
}
function sphere(scene, parent, d, pos, scale, col, opts = {}) {
  const s = MeshBuilder.CreateSphere('s', { diameter: d, segments: opts.seg || 12, slice: opts.slice, sideOrientation: opts.double ? Mesh.DOUBLESIDE : undefined }, scene);
  s.parent = parent; s.position.copyFrom(pos); if (scale) s.scaling.copyFrom(scale); if (opts.rot) s.rotation.copyFrom(opts.rot);
  s.material = mat(scene, col, opts.rough, opts.spec); s.isPickable = false; return s;
}
function box(scene, parent, size, pos, col, rot, spec = 0.32) {
  const b = MeshBuilder.CreateBox('b', { width: size.x, height: size.y, depth: size.z }, scene);
  b.parent = parent; b.position.copyFrom(pos); if (rot) b.rotation.copyFrom(rot); b.material = mat(scene, col, 0.85, spec); b.isPickable = false; return b;
}
function tube(scene, parent, rTop, rBot, h, y, col) {
  const t = MeshBuilder.CreateCylinder('t', { diameterTop: rTop * 2, diameterBottom: rBot * 2, height: h, tessellation: 28, cap: Mesh.NO_CAP }, scene);
  t.parent = parent; t.position.y = y - h / 2; t.material = mat(scene, col); t.isPickable = false; return t;
}
const V = (x, y, z) => new Vector3(x, y, z);

// head frame: origin at the Head bone, +Y up, +Z forward, metres. Numbers below were measured
// from the X Bot head (top +0.20, chin -0.055, face plane +0.13 forward, half width 0.085) and
// scale with the head height H.
export function buildHead(scene, frame, look, H) {
  const skin = C(OPTIONS.skin[look.skin]), hair = C(OPTIONS.hc[look.hc]);
  const k = H / 0.21, P = (x, y, z) => V(x * k, y * k, z * k), S = (x, y, z) => V(x * k, y * k, z * k);
  const f = look.g === 1;
  const ball = (d, pos, scale, col, opts) => sphere(scene, frame, d * k, pos, scale, col, opts);
  // No primitive eyes / brows / nose / lips are added any more: the base
  // models have their own textured faces (Michelle's real eyes, Jimmy's
  // painted face), and pasted-on spheres on top of that read as a doll.
  // Hair, beard and hats below are still separate meshes, as before.

  // hair: a cap over the skull, tilted back so the forehead shows
  const cap = (scale = 1, slice = 0.55, tilt = -0.4) => ball(0.29 * scale, P(0, 0.086, -0.004), V(0.76, 0.9, 0.93), hair, { slice, rot: V(tilt, 0, 0), seg: 22, spec: 0.32 });
  if (!f) {
    switch (look.hair) {
      case 0: cap(); break;
      case 1: cap(); box(scene, frame, S(0.11, 0.022, 0.05), P(0.02, 0.17, 0.085), hair, V(0.35, 0, 0.22)); break;
      case 2: cap(0.97, 0.55, -0.5); break;
      case 3: cap(1.02); for (let i = 0; i < 14; i++) { const a = i / 14 * Math.PI * 2; ball(0.05, P(Math.cos(a) * 0.075, 0.17 + (i % 2) * 0.012, Math.sin(a) * 0.08 - 0.01), null, hair, { seg: 6, spec: 0.32 }); } break;
      case 4: cap(1.03); box(scene, frame, S(0.16, 0.17, 0.035), P(0, 0.05, -0.085), hair); break;
      default: break; // bald
    }
    // beard: masses around the chin and jaw that poke out of the face
    const bc = mix(hair, skin, 0.08);
    if (look.beard === 1) ball(0.15, P(0, 0.005, 0.066), V(1.0, 0.62, 0.8), mix(skin, hair, 0.5), { seg: 14, spec: 0.32 });
    if (look.beard === 2) ball(0.155, P(0, 0.0, 0.07), V(1.02, 0.7, 0.86), bc, { seg: 14, spec: 0.32 });
    if (look.beard === 3) { ball(0.17, P(0, -0.012, 0.07), V(1.04, 0.82, 0.9), bc, { seg: 14, spec: 0.32 }); ball(0.07, P(0, -0.05, 0.11), V(1.1, 1, 0.8), bc, { seg: 10, spec: 0.32 }); }
    if (look.beard >= 2 && look.beard <= 4) box(scene, frame, S(0.056, 0.011, 0.014), P(0, 0.032, 0.133), bc);
    if (look.beard >= 2 && look.beard <= 3) for (const sx of [-1, 1]) box(scene, frame, S(0.012, 0.06, 0.03), P(sx * 0.078, 0.05, 0.04), bc);
  } else {
    switch (look.hair) {
      case 0: cap(1.04); box(scene, frame, S(0.18, 0.3, 0.04), P(0, 0.0, -0.08), hair); for (const sx of [-1, 1]) box(scene, frame, S(0.03, 0.2, 0.08), P(sx * 0.085, 0.04, -0.02), hair); break;
      case 1: cap(1.02); ball(0.07, P(0, 0.05, -0.12), V(0.8, 2.4, 0.8), hair, { seg: 8, spec: 0.32 }); break;
      case 2: cap(1.02); ball(0.09, P(0, 0.16, -0.09), null, hair, { seg: 10, spec: 0.32 }); break;
      case 3: cap(1.06); ball(0.25, P(0, 0.06, -0.005), V(0.82, 0.9, 1.0), hair, { slice: 0.66, rot: V(-0.3, 0, 0), seg: 18, spec: 0.32 }); break;
      case 4: cap(1.02); for (let i = 0; i < 6; i++) ball(0.05 - i * 0.004, P(0, 0.05 - i * 0.05, -0.1 - i * 0.004), V(1, 1.3, 0.9), hair, { seg: 8, spec: 0.32 }); break;
      default: { // hijab: covers head, ears and neck, opening for the face; drape over the shoulders
        const hc = C(OPTIONS.cloth[(look.tc + 3) % OPTIONS.cloth.length]);
        // the sphere's missing bottom cap is turned to face forward: that is the face opening
        ball(0.27, P(0, 0.07, 0.01), V(0.8, 0.95, 0.95), hc, { slice: 0.8, rot: V(-Math.PI / 2, 0, 0), seg: 24 });
        tube(scene, frame, 0.09 * k, 0.19 * k, 0.2 * k, -0.01 * k, hc);
      }
    }
  }
  // hats (men)
  if (!f && look.hat === 1) {
    const hc = C(OPTIONS.cloth[(look.tc + 5) % OPTIONS.cloth.length]);
    ball(0.305, P(0, 0.092, -0.004), V(0.76, 0.84, 0.93), hc, { slice: 0.5, seg: 22 });
    const brim = MeshBuilder.CreateCylinder('brim', { diameter: 0.15 * k, height: 0.008 * k, tessellation: 20 }, scene);
    brim.parent = frame; brim.position.copyFrom(P(0, 0.15, 0.12)); brim.scaling.z = 0.75; brim.rotation.x = 0.15; brim.material = mat(scene, hc); brim.isPickable = false;
  }
  if (!f && look.hat === 2) {
    const tupi = MeshBuilder.CreateCylinder('tupi', { diameterTop: 0.17 * k, diameterBottom: 0.185 * k, height: 0.05 * k, tessellation: 24 }, scene);
    tupi.parent = frame; tupi.position.copyFrom(P(0, 0.19, 0.0)); tupi.rotation.x = -0.12; tupi.material = mat(scene, new Color3(0.96, 0.96, 0.94)); tupi.isPickable = false;
  }
}

// hips frame: origin at the Hips bone, +Y up, +Z forward. legLen = hip to ankle, hipW = hip joint spacing
export function buildHips(scene, frame, look, legLen, hipW) {
  const top = C(OPTIONS.cloth[look.tc]), bot = C(OPTIONS.cloth[look.bc]);
  const f = look.g === 1, waist = hipW * 1.15;
  // hem: a thin darker band at the bottom edge, so a garment reads as
  // finished cloth instead of a cut cone. tube() spans [y-h, y].
  const hem = (r, bottomY, col) => tube(scene, frame, r * 1.01, r * 1.02, legLen * 0.045, bottomY + legLen * 0.045, mix(col, new Color3(0, 0, 0), 0.28));
  if ((!f && look.top === 2) || (f && look.top === 0)) { tube(scene, frame, waist * 0.97, waist * 1.12, legLen * (f ? 0.6 : 0.55), hipW * 0.25, top); hem(waist * 1.12, hipW * 0.25 - legLen * (f ? 0.6 : 0.55), top); }   // panjabi / kameez
  if (!f && look.bot === 2) {                                                                                                                         // lungi with a check stripe
    tube(scene, frame, waist * 1.02, waist * 1.12, legLen * 0.92, hipW * 0.15, bot);
    tube(scene, frame, waist * 1.04, waist * 1.04, legLen * 0.05, hipW * 0.1, mix(bot, new Color3(1, 1, 1), 0.35));
    hem(waist * 1.12, hipW * 0.15 - legLen * 0.92, bot);
  }
  if (f && look.bot === 2) { tube(scene, frame, waist, waist * 1.45, legLen * 0.5, hipW * 0.15, bot); hem(waist * 1.45, hipW * 0.15 - legLen * 0.5, bot); }                                                   // skirt
  if (f && look.bot === 3) { tube(scene, frame, waist, waist * 1.5, legLen * 0.95, hipW * 0.15, bot); hem(waist * 1.5, hipW * 0.15 - legLen * 0.95, bot); }                                                   // long skirt
}

// Keeps an accessory frame glued to a bone: world = rest offset * bone world (removes the glTF mirror)
export class BoneFollower {
  constructor(scene, bone, holder) {
    this.bone = bone; this.node = new TransformNode('follow', scene);
    holder.computeWorldMatrix(true); bone.computeWorldMatrix(true);
    const want = Matrix.Compose(Vector3.One(), Quaternion.FromRotationMatrix(holder.getWorldMatrix().getRotationMatrix()), bone.getAbsolutePosition());
    this.offset = want.multiply(Matrix.Invert(bone.getWorldMatrix()));
    this._m = new Matrix(); this._s = new Vector3(); this._q = new Quaternion(); this._p = new Vector3();
    this.node.rotationQuaternion = new Quaternion();
  }
  update() {
    this.offset.multiplyToRef(this.bone.getWorldMatrix(), this._m);
    this._m.decompose(this._s, this._q, this._p);
    this.node.position.copyFrom(this._p); this.node.rotationQuaternion.copyFrom(this._q);
    this.node.scaling.setAll((Math.abs(this._s.x) + Math.abs(this._s.y) + Math.abs(this._s.z)) / 3);
  }
  dispose() { this.node.dispose(false, true); }
}
