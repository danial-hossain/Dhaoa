// PUBG-style character looks: a realistic rigged base body — Michelle for
// women, Jimmy for men — turned into a person by painting skin / clothes /
// shoes per body part (vertex colours from the skin weights) and adding
// hair, beard, hats, hijab, lungi, skirt and panjabi as separate meshes that follow the
// head and hips bones every frame. The face itself is the base model's own
// textured face — no primitive doll-eyes are pasted on top of it any more.
// The look is a small object of option indices, validated on the server
// and sent to every player.
import { MeshBuilder, StandardMaterial, Color3, TransformNode, Vector3, Matrix, Quaternion, VertexBuffer, VertexData, Mesh } from '@babylonjs/core';

import { OPTIONS } from './lookdata.js';
export { OPTIONS, randomLook, sanitizeLook } from './lookdata.js';

const C = hex => Color3.FromHexString(hex);
const mix = (a, b, t) => new Color3(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t);

// ---- body paint from skin weights ----
// Measured per-region average albedo texels (from the model files) — fallback
// when a model's per-vertex texel table is unavailable (see paintRegions).
// Michelle's texture is the problem child: yellow pants, dark grey top.
const TEXAVG = {
  michelle: { head: [0.41, 0.19, 0.14], hand: [0.44, 0.32, 0.25], forearm: [0.39, 0.24, 0.15], upperarm: [0.32, 0.21, 0.14], torso: [0.37, 0.33, 0.31], hips: [0.41, 0.33, 0.20], thigh: [0.89, 0.80, 0.29], shin: [0.50, 0.42, 0.21], foot: [0.55, 0.52, 0.52] },
  jimmy: { head: [0.82, 0.66, 0.54], hand: [1.00, 0.79, 0.55], forearm: [0.83, 0.66, 0.46], upperarm: [1.00, 0.79, 0.54], torso: [1.00, 0.79, 0.54], hips: [0.83, 0.66, 0.47], thigh: [0.52, 0.44, 0.33], shin: [0.76, 0.61, 0.44], foot: [0.62, 0.62, 0.62] },
};
export { TEXAVG };
// Real-eye targets (round 3): the baked face textures carry no white
// sclera — the whole eye socket is dark brown — so the paint must draw the
// eye. (round 6) The paint draws ONLY the dark socket now: the white
// sclera is a real eyeball mesh (see buildEyes), because the paint's huge
// vertex-colour lifts (up to ~450) across the sharp red-disc boundary
// interpolate into a green kaleidoscope, and the broad socket box painted
// the brows white. The socket target is dark brown; the eyeball mesh
// supplies the white + the iris.
const EYE_SCLERA = new Color3(0.96, 0.96, 0.93);
const EYE_IRIS = new Color3(0.12, 0.08, 0.06);
// sRGB -> linear (round 4): the PBR shader sRGB-decodes the albedo texture
// before lighting, so the neutralization MUST divide in linear space.
// Dividing in sRGB space (the old code) left every saturated texel
// under-neutralized in blue: yellow pants stayed yellow on skin (the
// "shorts are still long pants" bug — shin render [0.78,0.56,0.39] for a
// skin target [0.89,0.69,0.53]), the face rendered brown, and the eye
// sockets rendered orange (the 5.0 clamp could never lift the dark blue
// channel). Measured live in real WebGL: the linear math reproduces the
// live pixels for the legs, the green thigh and the face. Targets and
// texels are sRGB numbers; the divisor and the target are both converted
// here, so the shader's VC x texel-linear product equals the target.
const SRGB2LIN = c => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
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
// NEUTRALIZATION — why the paint alone could not fix the outfits: the baked
// textures carry strong colours of their own (Michelle: bright yellow pants,
// dark grey top, black sneakers; measured per-region averages in TEXAVG).
// render = vertexColour x texel x texLevel, so a grey vertex colour on the
// yellow pants rendered mustard-yellow, and the picked top colour washed
// out to white on the torso. The fix: divide the picked colour by the texel
// at each vertex (vertexColour = target / max(texel x texLevel, floor)),
// so the rendered product equals the picked colour. The texel comes from
// `tex` — { v: Map(mesh -> Uint8Array rgb per vertex), avg: {region: [r,g,b]} }
// built from the per-vertex tables in characters/<base>-tex.json (generated
// from the model files; regenerate if a .glb/.vrm changes). Without texel
// data the paint falls back to the plain target colour, as before.
// Two guards keep the face real: dark texels are floored (0.30, so eyes,
// lashes and lips stay dark instead of being boosted to skin), and the
// model's own hair — dark texels on the back/top of the head, which used to
// render as grey puffs — is painted the picked hair colour instead of skin
// (colors.hair; the front of the face is never reclassified, so the
// features stay where they belong).
//
// FACE FEATURES — the baked face texture is one flat image per model, so
// the paint has to sort its texels by what they ARE, not just by region:
//   * near-white texels on the head stay white (the sclera and the teeth —
//     neutralizing them to skin is what made the eyes read as big black
//     dots on skin and the grin vanish);
//   * very dark texels (lum < 0.09) stay dark (pupils, liner, lashes, the
//     mouth interior) instead of being boosted toward skin;
//   * warm bright texels on the top/back of the head are hair, not skin —
//     Jimmy's orange fringe rendered as skin because the old rule only
//     caught dark hair (lum < 0.35);
//   * the brow band gets the picked hair colour (the texture's brows are
//     warm/dark texels that used to wash out to skin);
//   * light-pink texels in the mouth band are the lips (Michelle's lip
//     texel is a pale pink, not a saturated red) and render as a muted
//     rose instead of vanishing into skin;
//   * face skin itself uses a 0.08 floor, not 0.18: the old floor crushed
//     the blue channel of the dark red-brown face texels (0.2,0.1,0.05)
//     and turned the whole face orange. With 0.08 the render equals the
//     picked skin tone, while the iris — whose texel is darker still
//     (lum < 0.09) — is kept dark by the rule above and does not wash out.
// The bands are measured from the head centre (mesh-local), so they work
// for both bases even though Jimmy's model faces -Z locally and
// Michelle's faces +Z (the face direction is read off the eye band).
function paintRegions(meshes, skeleton, colors, texLevel = 1, tex = null) {
  const names = skeleton.bones.map(b => region(b.name));
  const isPuci = meshes.some(m => m.material?.name === 'female_muscle_13442');
  for (const m of meshes) {
    const mn = m.material?.name || '';
    if (mn === 'ponytail01') {
      m.setEnabled(!!colors.puciPonytail);
      if (colors.puciPonytail && m.material?.albedoColor !== undefined) {
        m.material.albedoColor = (colors.hair || new Color3(0.2, 0.12, 0.08)).clone();
        m.material.metallic = 0; m.material.roughness = 0.72;
        m.useVertexColors = false;
      }
      continue;
    }
    if (mn === 'eyebrow001' || mn === 'eyelashes02' || mn === 'teeth_shape03' || mn === 'tongue01') {
      if (m.material?.albedoColor !== undefined) {
        if (mn === 'eyebrow001') m.material.albedoColor = (colors.brow || colors.hair || new Color3(0.2, 0.12, 0.08)).clone();
        else if (mn === 'eyelashes02') m.material.albedoColor = new Color3(0.08, 0.06, 0.05);
        else if (mn === 'teeth_shape03') m.material.albedoColor = new Color3(0.92, 0.90, 0.85);
        else if (mn === 'tongue01') m.material.albedoColor = new Color3(0.72, 0.42, 0.40);
        m.material.metallic = 0;
        m.useVertexColors = false;
      }
      continue;
    }
    if (mn === 'high-poly') {
      m.makeGeometryUnique();
      const epos = m.getVerticesData(VertexBuffer.PositionKind);
      const en = m.getTotalVertices();
      if (epos && en) {
        const ecols = new Float32Array(en * 4);
        for (let i = 0; i < en; i++) {
          const isIris = epos[i * 3 + 2] > 1.145;
          const r = isIris ? 0.10 : 0.94, g = isIris ? 0.07 : 0.94, b = isIris ? 0.05 : 0.92;
          ecols[i * 4] = r; ecols[i * 4 + 1] = g; ecols[i * 4 + 2] = b; ecols[i * 4 + 3] = 1;
        }
        m.setVerticesData(VertexBuffer.ColorKind, ecols, false, 4);
        m.useVertexColors = true;
      }
      if (m.material?.albedoColor !== undefined) { m.material.albedoColor = Color3.White(); m.material.metallic = 0; m.material.roughness = 0.25; }
      continue;
    }
    m.makeGeometryUnique();
    const idx = m.getVerticesData(VertexBuffer.MatricesIndicesKind), w = m.getVerticesData(VertexBuffer.MatricesWeightsKind);
    const pos = m.getVerticesData(VertexBuffer.PositionKind);
    if (!idx || !w) continue;
    const n = m.getTotalVertices(), cols = new Float32Array(n * 4);
    const tv = tex?.v?.get(m.name);
    const hasTexel = tv && tv.length === n * 3;
    // Nose UV flip (round 4): the nose-centre verts' UVs point at the
    // texture's black bottom edge (v ≈ 0.05) while the face skin is at
    // (u, 1-v) — so they render as a black band down the nose no matter
    // the paint (vertex colour x black texel = black). The texel table
    // (michelle-tex.json) stores the flipped texel for these verts, so
    // flip their UV v here and the shader samples skin. Guarded so a
    // re-paint (creator look change) does not flip them back.
    if (hasTexel && tex?.flip && !m._r4uvFlipDone) {
      const uvs = m.getVerticesData(VertexBuffer.UVKind);
      if (uvs) {
        for (const i of tex.flip) if (i >= 0 && i < n) uvs[i * 2 + 1] = 1 - uvs[i * 2 + 1];
        m.setVerticesData(VertexBuffer.UVKind, uvs);
      }
      m._r4uvFlipDone = true;
    }
    // head centre (mesh-local) for the feature bands, and the face
    // direction: the eye band's mean z tells which way the face points.
    let hx = 0, hy = 0, hz = 0, hn = 0, fz = 1;
    if (hasTexel && colors.hair) {
      for (let i = 0; i < n; i++) {
        let best = 0, bw = -1;
        for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
        if (names[best] === 'head' && pos) { hx += pos[i * 3]; hy += pos[i * 3 + 1]; hz += pos[i * 3 + 2]; hn++; }
      }
      if (hn) {
        hx /= hn; hy /= hn; hz /= hn;
        let ez = 0, en = 0;
        for (let i = 0; i < n; i++) {
          let best = 0, bw = -1;
          for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
          if (names[best] !== 'head' || !pos) continue;
          const y = pos[i * 3 + 1] - hy, ax = Math.abs(pos[i * 3] - hx);
          if (y > 0.015 && y < 0.05 && ax > 0.01 && ax < 0.05) { ez += pos[i * 3 + 2] - hz; en++; }
        }
        if (en) fz = ez / en >= 0 ? 1 : -1;
      }
    }
    // Face envelope + own-hair collapse (round 3): the base models carry
    // their own hair as geometry — a wide afro-like mass that sticks out
    // ~0.15 m past the skull on both sides and cannot be fixed by paint.
    // Measure the real face (front skin in the face band) and pull every
    // hair-classified vertex back onto an ellipsoid just outside the skull,
    // so the hair hugs the head and the added cap / styles shape it.
    // faceHW / faceDepth are also used by the paint loop's side-hair rule.
    // (round 6b) two more averages, measured here so the paint loop can
    // use uniform divisors: socketAvg — the mean texel of the socket
    // candidates (the socket paint divides by this, not the per-vertex
    // texel, so neighbouring socket verts share one vertex colour and
    // the shader cannot interpolate a kaleidoscope between them);
    // skinAvg[reg] — the mean texel of the skin-like texels per region
    // (the skin paint divides by this: the whole-region TEXAVG is grey
    // for the torso and yellow for the shin, so the belly rendered
    // orange and the shins pale yellow — the skin-like average matches
    // the texels actually being neutralized).
    let faceHW = 0, faceDepth = 0, eyeCX = 0, eyeCY = 0.032, eyeCN = 0;
    let sockR = 0, sockG = 0, sockB = 0, sockN = 0;
    const skinAvg = {};
    // collapsedFlag[i] (round 6c): set by the collapse below, read by the
    // paint loop — declared here so both see it.
    let collapsedFlag = null;
    if (hasTexel && colors.hair && hn) {
      for (let i = 0; i < n; i++) {
        let best = 0, bw = -1;
        for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
        if (names[best] !== 'head' || !pos) continue;
        const dx = pos[i * 3] - hx, dy = pos[i * 3 + 1] - hy, dz = (pos[i * 3 + 2] - hz) * fz;
        if (dz > 0.02 && dy > -0.06 && dy < 0.06) {
          const ax = Math.abs(dx);
          if (ax > faceHW) faceHW = ax;
          if (dz > faceDepth) faceDepth = dz;
        }
        // eye centre, measured from the data: the baked eye socket is the
        // dark-brown texels in the eye band (Michelle) or the near-white
        // eye whites (Jimmy, whose texture draws big white eyes). The mean
        // is clamped to the anatomical eye position — brow / nose texels
        // pull it, so it is not trusted beyond ~0.38 x face half-width
        // and the socket height. (round 6) The old warm-only mean missed
        // Jimmy entirely (his eye texels are white, not warm brown).
        if (dz > 0 && dy > 0.005 && dy < 0.06) {
          const ax = Math.abs(dx);
          if (ax > 0.005 && ax < 0.06) {
            const tr = tv[i * 3] / 255, tg = tv[i * 3 + 1] / 255, tb = tv[i * 3 + 2] / 255;
            const lum = 0.3 * tr + 0.5 * tg + 0.2 * tb;
            // striped texels are HAIR, not socket (round 6c): Jimmy's
            // temple spike is dark-warm, so it qualified as a socket
            // candidate and pulled the eye centre — and the max-z — out
            // to the spike. The socket texels (dark red/green/brown,
            // white) are never striped.
            const striped = (tr - tg > 0.28) || (tg - tb > 0.15) || (tr > 0.65 && tg > 0.55 && tb < 0.4);
            const socket = !striped && ((lum < 0.45 && ((tr > tg && tg > tb) || (tg > tr && tg > tb))) || (tr > 0.85 && tg > 0.85 && tb > 0.85));
            if (socket) { eyeCX += ax; eyeCY += dy; eyeCN++; sockR += tr; sockG += tg; sockB += tb; sockN++; }
          }
        }
      }
      // skinAvg is accumulated after the splits (below): only the verts
      // that will actually be skin-painted count, or the grey chest
      // texels drag the torso average grey and the belly renders orange.
      if (!faceHW) faceHW = 0.085;
      if (!faceDepth) faceDepth = 0.13;
      if (eyeCN) { eyeCX /= eyeCN; eyeCY /= eyeCN; }
      else { eyeCX = faceHW * 0.38; eyeCY = 0.022; }
      eyeCX = Math.max(faceHW * 0.28, Math.min(faceHW * 0.5, eyeCX));
      eyeCY = Math.max(0.008, Math.min(0.035, eyeCY));
      // Stash the measured head frame for the eyeball placement
      // (characters.js reads it after the paint): the eye centre in
      // mesh-local coords, the face size, and the head centre.
      m._headData = { hx, hy, hz, fz, faceHW, faceDepth, eyeCX, eyeCY };
      const rx = faceHW + 0.012, ry = (faceHW + faceDepth) / 2 + 0.02, rz = faceDepth + 0.012;
      let collapsed = 0;
      // collapsedFlag[i]: this vert was pulled onto the skull — the paint
      // loop colours it hair (round 6c). Needed for skin-toned hair
      // geometry (Jimmy's temple spike): its texel is skin, so no texel
      // test ever classifies it as hair, but its position gives it away.
      collapsedFlag = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        let best = 0, bw = -1;
        for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
        if (names[best] !== 'head' || !pos) continue;
        const tr = tv[i * 3] / 255, tg = tv[i * 3 + 1] / 255, tb = tv[i * 3 + 2] / 255;
        const lum = 0.3 * tr + 0.5 * tg + 0.2 * tb;
        const warm = tr - tg > 0.2 && tg - tb > 0.1;
        // striped hair (round 6): the models' hair is striped red / yellow
        // / green / tan in the texture, and 'warm' misses the yellow and
        // tan strands — they rendered as skin (the gold arc on top of the
        // cap, the tan spikes). Skin texels are warm brown with
        // tr-tg <= 0.22 and tg-tb <= 0.12, so these thresholds never
        // catch skin.
        const striped = (tr - tg > 0.28) || (tg - tb > 0.15) || (tr > 0.65 && tg > 0.55 && tb < 0.4);
        const dx = pos[i * 3] - hx, dy = pos[i * 3 + 1] - hy, dz = (pos[i * 3 + 2] - hz) * fz;
        const back = dz < -0.005, top = dy > 0.07, side = Math.abs(dx) > faceHW + 0.008;
        // temple (round 6b): Jimmy's spiky hair sticks out at the temples
        // — front-side, at eye height — where back/top/side never catch
        // it, so the spikes rendered as tan skin. Striped texels there
        // are unambiguously hair (skin is never striped), so only the
        // striped test reaches the temple zone; the cheeks and jaw stay
        // put because their texels are skin, not striped.
        const temple = Math.abs(dx) > 0.055 && dy > -0.02 && dy < 0.08 && dz > -0.02;
        const nx = dx / rx, ny = dy / ry, nz = dz / rz;
        const q = Math.sqrt(nx * nx + ny * ny + nz * nz);
        // (round 6c) a vert FAR outside the skull (q > 1.15) in a hair
        // zone is hair whatever its texel is — the face itself is inside
        // the ellipsoid (q < 1) and the ears sit at q ~1.0-1.05, so this
        // cannot catch face or ears. This is what finally gets Jimmy's
        // skin-toned temple spike (q ~2.5).
        const hairTex = (lum < 0.35 || warm || striped);
        if (q > 1 && ((hairTex && (back || top || side)) || (striped && temple) || (q > 1.15 && (back || top || side || temple)))) {
          const s = 1 / q;
          pos[i * 3] = hx + dx * s;
          pos[i * 3 + 1] = hy + dy * s;
          pos[i * 3 + 2] = hz + (pos[i * 3 + 2] - hz) * s;
          collapsed++;
          collapsedFlag[i] = 1;
        }
      }
      if (collapsed) m.setVerticesData(VertexBuffer.PositionKind, pos);
    }
    // PUBG default splits (round 3): a vest leaves the midriff bare and
    // shorts leave the lower thigh bare. Split by height within the region
    // so only the covered part takes the cloth colour — the rest is skin.
    // (Measured per model from the vertex heights, so it adapts to both bases.)
    let torsoSplitY = Infinity, thighSplitY = -Infinity, bootTopY = -Infinity, tMin = Infinity, tMax = -Infinity;
    if ((colors.vest || colors.shorts) && pos) {
      let thMin = Infinity, thMax = -Infinity, shMin = Infinity, shMax = -Infinity;
      for (let i = 0; i < n; i++) {
        let best = 0, bw = -1;
        for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
        const y = pos[i * 3 + 1];
        if (names[best] === 'torso') { if (y < tMin) tMin = y; if (y > tMax) tMax = y; }
        else if (names[best] === 'thigh') { if (y < thMin) thMin = y; if (y > thMax) thMax = y; }
        else if (names[best] === 'shin') { if (y < shMin) shMin = y; if (y > shMax) shMax = y; }
      }
      // Ankle boots: the base mesh has a boot cuff (dark / brown texels) up to
      // ~29% of the shin; skin paint over those texels glows, so that part of
      // the shin takes the shoe colour — a short boot, like the PUBG default.
      if (colors.shorts && shMax > shMin) bootTopY = shMin + (isPuci ? 0.14 : 0.36) * (shMax - shMin);
      // The vest garment ends just under the bust (~0.62 of the torso from
      // the waist), so the paint's cloth region must end there too — at the
      // old 0.5 split the body's torso below the vest hem was still painted
      // with the top colour, and it rendered darker than the vest garment
      // (PBR body vs flat garment material): a dark bib hanging under the
      // vest. The split sits just above the garment hem, so no painted
      // cloth ever shows below the vest.
      if (colors.vest && tMax > tMin) torsoSplitY = tMin + 0.74 * (tMax - tMin);
      // Shorts (round 6): the shorts are a real garment mesh now
      // (buildShorts) — two fitted tubes per leg that end at mid-thigh.
      // The paint only needs cloth above the tube hem (hidden under the
      // tubes) and skin below, so no painted cloth shows at the knee
      // under the tube hem. The split sits just above the hem (0.55: the
      // hem is ~0.41-0.52 of the thigh from the knee, depending on the
      // model), so a sliver of cloth paint never shows below the hem.
      if (colors.shorts && thMax > thMin) thighSplitY = thMin + (isPuci ? 0.84 : 0.80) * (thMax - thMin);
    }
    // skin-like texel average per region (round 6b/6c): warm,
    // mid-luminance texels — the skin being neutralized. Grey cloth
    // texels and cyan bars are excluded, so the average matches the
    // visible skin. (round 6c) Only the verts that will actually be
    // SKIN-painted count: the torso above the vest split is cloth (grey
    // baked top), and it dragged the torso average grey so the belly
    // rendered orange. Torso counts only below the vest split, thigh
    // only below the shorts split.
    if (hasTexel && pos) {
      for (let i = 0; i < n; i++) {
        let best = 0, bw = -1;
        for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
        const r = names[best];
        if (r === 'torso' && colors.vest && pos[i * 3 + 1] >= torsoSplitY) continue;
        if (r === 'thigh' && colors.shorts && pos[i * 3 + 1] >= thighSplitY) continue;
        const tr = tv[i * 3] / 255, tg = tv[i * 3 + 1] / 255, tb = tv[i * 3 + 2] / 255;
        const lum = 0.3 * tr + 0.5 * tg + 0.2 * tb;
        if (tr > tg && tg > tb && lum > 0.25 && lum < 0.8) {
          const a = skinAvg[r] || (skinAvg[r] = [0, 0, 0, 0]);
          a[0] += tr; a[1] += tg; a[2] += tb; a[3]++;
        }
      }
    }
    for (let i = 0; i < n; i++) {
      let best = 0, bw = -1;
      for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
      const reg = names[best];
      let c = colors[reg] || colors.torso;
      // vest / bra: the midriff below the split is bare skin, not cloth; for Puci bra, sit on the bust (0.24..0.58) with V-neck + thin straps
      if (colors.bra && reg === 'torso' && pos && tMax > tMin) {
        const yn = (pos[i * 3 + 1] - tMin) / (tMax - tMin);
        const ax = Math.abs(pos[i * 3]), pz = pos[i * 3 + 2];
        const onStrap = yn > 0.58 && ax > 0.65 && ax < 1.05;
        const inV = yn > 0.44 && ax < 0.24 && pz > 0.2;
        if (yn < 0.24 || (yn > 0.58 && !onStrap) || inV) c = colors.head;
      } else if (colors.vest && reg === 'torso' && pos && pos[i * 3 + 1] < torsoSplitY) c = colors.head;
      // shorts: the lower thigh below the split is bare skin
      if (colors.shorts && reg === 'thigh' && pos && pos[i * 3 + 1] < thighSplitY) c = colors.head;
      if (colors.shorts && reg === 'shin' && pos && pos[i * 3 + 1] < bootTopY) c = colors.foot;
      let floor = c === colors.head ? 0.08 : 0.30; // skin renders true; cloth keeps the 0.30 guard
      let raw = false; // vertex colour stays 1: the texel renders as-is
      let isSocket = false; // this vert is inside an eye socket (uniform divisor, see below)
      if (hasTexel) {
        const tr = tv[i * 3] / 255, tg = tv[i * 3 + 1] / 255, tb = tv[i * 3 + 2] / 255;
        const lum = 0.3 * tr + 0.5 * tg + 0.2 * tb;
        const warm = tr - tg > 0.2 && tg - tb > 0.1; // orange hair / brows, not skin (skin is r-g ~0.14)
        const striped = (tr - tg > 0.28) || (tg - tb > 0.15) || (tr > 0.65 && tg > 0.55 && tb < 0.4); // red / yellow / tan striped hair, not skin (see the collapse pre-pass)
        if (colors.hair && reg === 'head' && hn) {
          const dx = pos[i * 3] - hx, dy = pos[i * 3 + 1] - hy, dz = (pos[i * 3 + 2] - hz) * fz;
          const back = dz < -0.005, top = dy > 0.07;
          const ax = Math.abs(dx);
          // the brow band is checked first: it sits at the top of the face,
          // so the hair rule's "top" test would otherwise catch it and
          // paint the brows the hair colour (under a hijab, the hijab colour).
          const inBrow = dy > 0.05 && dy < 0.09 && ax > 0.01 && ax < 0.06 && dz > 0;
          // real eyes (round 6): the socket is a tight ELLIPSE around the
          // measured eye centre — the old broad box (dy/ax < 0.06) caught
          // the brows and the forehead and painted them white sclera (the
          // white forehead patch), and the huge vertex-colour lifts the
          // white target needs across the sharp red-disc boundary
          // interpolate into a green kaleidoscope. So the paint draws
          // ONLY a dark socket here (small lifts, no overshoot); the white
          // sclera + dark iris are real eyeball meshes (see buildEyes).
          // The ellipse is the eye: 0.016 x 0.012 around the centre, so
          // the dark ring reads as eyeliner around the eyeball.
          // (round 6b) the socket still kaleidoscoped INSIDE the ellipse:
          // socket verts at the edge render tan with VC ~10 while the
          // centre renders dark with VC ~0.2, and the shader interpolates
          // green streaks between them. So the socket divides by the
          // SOCKET AVERAGE texel (see the pre-pass), not the per-vertex
          // texel — one uniform vertex colour across the socket, no
          // interpolation overshoot possible.
          const exn = (ax - eyeCX) / 0.012, eyn = (dy - eyeCY) / 0.008; // (goggle fix) smaller socket: a thin liner ring, not a dark goggle
          const inSocket = (exn * exn + eyn * eyn) < 1 && dz > 0;
          // Striped hair framing the face (round 4): the fringe / side
          // strands are orange- and green-striped in the texture and the
          // back/top/side rule never caught them. Warm/green texels at the
          // hairline (dy > 0.05, any ax — the striped arc across the
          // forehead) or at the sides (ax > 0.035) become hair; the centre
          // of the face (dy <= 0.05, ax <= 0.035) is NOT hair, or the
          // fringe hanging there renders as a black band down the nose.
          // Face skin is neither warm nor green-dominant, so the cheeks
          // and nose stay skin. Very dark texels at the sides (the black
          // parts of the side strands) are hair too. (round 6) striped
          // texels — the yellow / tan hairline strands that rendered as
          // the gold arc — are hair here too.
          const frameHair = (warm || striped || (tg > tr && tg > tb)) && dz > 0 && dy > -0.06 && dy < 0.08 && (dy > 0.05 || ax > 0.035);
          const sideDarkHair = lum < 0.09 && ax > 0.06 && dz > 0 && dy > -0.06 && dy < 0.08;
          const templeHair = striped && ax > 0.055 && dy > -0.02 && dy < 0.08 && dz > -0.02; // spiky hair at the temples (round 6b, see the collapse)
          if (inSocket) {
            isSocket = true;
            c = EYE_IRIS; floor = 0.08; // dark socket under the eyeball mesh
          } else if (inBrow && (warm || lum < 0.35)) { c = colors.brow || colors.hair; floor = 0.15; } // brow band
          else if (collapsedFlag && collapsedFlag[i]) { c = colors.hair; floor = 0.15; } // pulled onto the skull by the collapse (round 6c): hair, whatever its texel is
          else if (((lum < 0.35 || warm || striped) && (back || top || (faceHW && ax > faceHW + 0.008)) && !inBrow) || (templeHair && !inBrow)) { c = colors.hair; floor = 0.15; } // the model's own hair
          else if ((frameHair || sideDarkHair) && !inBrow) { c = colors.hair; floor = 0.15; } // striped hair framing the face
          else if (tr > 0.85 && tg > 0.85 && tb > 0.85 && dz > 0 && dy > -0.045 && dy < -0.005 && ax < 0.05) {
            // near-white texels stay white ONLY as teeth — and only the
            // central teeth (ax < 0.012). The baked textures also carry
            // white on the forehead and the eye whites; the old blanket
            // rule rendered those as white patches and giant cartoon eyes
            // (Jimmy's whole eye ring, his forehead). Outside the mouth
            // they are painted skin. The outer teeth (ax 0.012-0.05) become
            // lips, so the grin narrows to a thin white line instead of a
            // wide white block with a gold outline.
            if (ax < 0.012) raw = true; // central teeth
            else { c = colors.lips || colors.head; floor = 0.15; }
          }
          else if (lum < 0.09 && ((dy > 0.005 && dy < 0.06 && ax > 0.005 && ax < 0.06 && dz > 0) || (dy > -0.06 && dy < -0.02 && ax < 0.05 && dz > 0))) raw = true; // pupils, liner, lashes and the mouth slit stay dark — but NOT the nose/chin skin (round 4: the nose texels are near-black and the old blanket rule left them raw, so the whole lower face rendered a black blob). (round 6b) the slit is the whole mouth width (ax < 0.05, was 0.02): the dark mouth corners were skin-painted with VC ~77, and the shader interpolated a glowing yellow arc between them and the teeth. (round 6c) the window is dy -0.06..-0.02 (was -0.04..-0.025): Jimmy's mouth sits lower (dy ~-0.05) and his slit escaped it, so the yellow arc survived.
          else if (dy > -0.05 && dy < -0.005 && ax < 0.04 && lum > 0.45 && lum < 0.75 && tr - tg < 0.25 && tg - tb < 0.12) { c = colors.lips || colors.head; floor = 0.15; } // lips: pale pink, not yellow skin
        } else if (lum < 0.09) raw = true; // dark details on skin anywhere (nails, nipples) stay dark
      }
      // Neutralize: divide the target colour by the texel so the render
      // equals the target. Round 4: the texel and the target are both
      // converted to LINEAR space first — the PBR shader sRGB-decodes the
      // albedo texture before lighting, so dividing in sRGB space (the old
      // code) left yellow pants yellow on skin and eye sockets orange.
      // The divisor floor is converted too, so dark detail keeps some
      // shading. The clamp is 300, not 5.0: a very dark texel needs a
      // large vertex colour to reach a bright target (the eye's blue
      // channel needs ~110) — the shader multiplies it back down, so the
      // render stays the target.
      // (round 6) non-head regions use the REGION AVERAGE texel as the
      // divisor, not the per-vertex texel: the baked textures carry
      // saturated bands (cyan knee bars, wrist / ankle bands) whose
      // per-vertex lifts differ 3-9x from their neighbours, and the
      // shader's interpolation between them renders glowing orange
      // halos at the knees, wrists and ankles. A uniform divisor per
      // region makes the vertex colours smooth, so the render equals the
      // target times (texel / average) — the bars read as faint lines,
      // not glowing patches. The face keeps per-vertex texels (the
      // features need them).
      // (round 6b) two refinements of the divisor: the socket divides by
      // the socket average (uniform across the socket — the kaleidoscope
      // inside the eye was per-vertex socket lifts interpolating); a
      // SKIN target divides by the skin-like average of its region (the
      // whole-region average is grey for the torso and yellow for the
      // shin, which rendered the belly orange and the shins pale yellow).
      // Cloth targets keep the whole-region average.
      // (round 6c) skin on the THIGH and SHIN divides by the per-vertex
      // texel instead: their texels are the yellow pants texture, smooth
      // except for the knee bars (covered by the shorts), so the average
      // leaves bright-yellow verts rendering pale yellow-white. The
      // forearm keeps the average (its dark wrist bands would overshoot
      // per-vertex).
      let cr = c.r, cg = c.g, cb = c.b;
      const cl = 300;
      if (raw) { cr = cg = cb = 1; }
      else if (hasTexel) {
        const fl = SRGB2LIN(floor);
        let a = null;
        if (isSocket && sockN) a = [sockR / sockN, sockG / sockN, sockB / sockN];
        else if (c === colors.head && reg !== 'head' && reg !== 'thigh' && reg !== 'shin' && skinAvg[reg] && skinAvg[reg][3]) { const s = skinAvg[reg]; a = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; }
        else if (reg !== 'head' && !(c === colors.head && (reg === 'thigh' || reg === 'shin')) && tex?.avg?.[reg]) a = tex.avg[reg];
        const d = a
          ? [Math.max(SRGB2LIN(a[0]) * texLevel, fl), Math.max(SRGB2LIN(a[1]) * texLevel, fl), Math.max(SRGB2LIN(a[2]) * texLevel, fl)]
          : [Math.max(SRGB2LIN(tv[i * 3] / 255) * texLevel, fl), Math.max(SRGB2LIN(tv[i * 3 + 1] / 255) * texLevel, fl), Math.max(SRGB2LIN(tv[i * 3 + 2] / 255) * texLevel, fl)];
        cr = Math.min(cl, SRGB2LIN(cr) / d[0]); cg = Math.min(cl, SRGB2LIN(cg) / d[1]); cb = Math.min(cl, SRGB2LIN(cb) / d[2]);
      } else if (tex?.avg?.[reg]) {
        const a = tex.avg[reg];
        const fl = SRGB2LIN(floor);
        const d = [Math.max(SRGB2LIN(a[0]) * texLevel, fl), Math.max(SRGB2LIN(a[1]) * texLevel, fl), Math.max(SRGB2LIN(a[2]) * texLevel, fl)];
        cr = Math.min(cl, SRGB2LIN(cr) / d[0]); cg = Math.min(cl, SRGB2LIN(cg) / d[1]); cb = Math.min(cl, SRGB2LIN(cb) / d[2]);
      }
      let jitter;
      if (raw) jitter = 1;
      else if (c === colors.head) { // skin: smooth mottling, not flat plastic
        const px = pos ? pos[i * 3] : 0, py = pos ? pos[i * 3 + 1] : 0, pz = pos ? pos[i * 3 + 2] : 0;
        jitter = 0.94 + 0.06 * (0.5 + 0.5 * Math.sin(px * 43 + py * 29 + pz * 37 + (i % 5) * 0.9));
      } else if (reg === 'foot') jitter = 1; // shoes: uniform
      else jitter = 0.94 + 0.06 * ((i * 2654435761) % 997) / 997; // cloth: faint weave
      cols[i * 4] = cr * jitter; cols[i * 4 + 1] = cg * jitter; cols[i * 4 + 2] = cb * jitter; cols[i * 4 + 3] = 1;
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


// Bare-leg slimming (PUBG look): Michelle's mesh is modelled as a person in
// baggy harem trousers (wide thigh, bell shin, cuffed ankle), so shorts over
// it still read as pants. Here the leg vertices are pulled in towards each
// leg's own centreline, bin by bin down the leg, until the radius follows a
// slim human profile (fractions of the leg length, so it adapts to any
// model). Only the radius shrinks (never grows); the dents, knee and calf
// shape of the mesh are kept because every vertex in a bin takes the same
// factor. Runs on the rest-pose vertices, before the paint.
const LEG_PROFILE = [[0, 0.036], [0.08, 0.040], [0.30, 0.056], [0.45, 0.060], [0.55, 0.058], [0.72, 0.082], [0.90, 0.098], [1, 0.105]]; // [t down->up, radius / leg length]
function legR(t) {
  for (let i = 1; i < LEG_PROFILE.length; i++) {
    if (t <= LEG_PROFILE[i][0]) { const a = LEG_PROFILE[i - 1], b = LEG_PROFILE[i]; return a[1] + (b[1] - a[1]) * (t - a[0]) / (b[0] - a[0]); }
  }
  return LEG_PROFILE[LEG_PROFILE.length - 1][1];
}
export function slimLegs(meshes, skeleton, strength = 1) {
  const names = skeleton.bones.map(b => region(b.name));
  for (const m of meshes) {
    const idx = m.getVerticesData(VertexBuffer.MatricesIndicesKind), w = m.getVerticesData(VertexBuffer.MatricesWeightsKind);
    const pos = m.getVerticesData(VertexBuffer.PositionKind);
    if (!idx || !w || !pos || m._legsSlimmed) continue;
    const n = m.getTotalVertices();
    const reg = new Array(n);
    let hxSum = 0, hxN = 0;
    for (let i = 0; i < n; i++) {
      let best = 0, bw = -1;
      for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
      reg[i] = names[best];
      if (reg[i] === 'hips') { hxSum += pos[i * 3]; hxN++; }
    }
    if (!hxN) continue;
    const cx0 = hxSum / hxN;
    let applied = false;
    for (const side of [-1, 1]) {
      const vs = [];
      let yMin = Infinity, yMax = -Infinity;
      for (let i = 0; i < n; i++) {
        if (reg[i] !== 'thigh' && reg[i] !== 'shin') continue;
        if ((pos[i * 3] - cx0) * side <= 0) continue;
        vs.push(i);
        const y = pos[i * 3 + 1];
        if (y < yMin) yMin = y; if (y > yMax) yMax = y;
      }
      if (vs.length < 50 || yMax <= yMin) continue;
      const L = yMax - yMin, B = 40;
      const bx = new Float64Array(B), bz = new Float64Array(B), bn = new Float64Array(B);
      const bin = i => Math.min(B - 1, Math.max(0, Math.floor((pos[i * 3 + 1] - yMin) / L * B)));
      for (const i of vs) { const k = bin(i); bx[k] += pos[i * 3]; bz[k] += pos[i * 3 + 2]; bn[k]++; }
      const rad = Array.from({ length: B }, () => []);
      for (const i of vs) {
        const k = bin(i); if (!bn[k]) continue;
        rad[k].push(Math.hypot(pos[i * 3] - bx[k] / bn[k], pos[i * 3 + 2] - bz[k] / bn[k]));
      }
      const fac = new Float64Array(B).fill(1);
      for (let k = 0; k < B; k++) {
        if (!rad[k].length) continue;
        rad[k].sort((a, b) => a - b);
        const r = rad[k][Math.floor(rad[k].length * 0.9)] || 1e-6; // outer surface of the leg
        const tgt = legR((k + 0.5) / B) * L;
        fac[k] = Math.min(1, 1 - strength * (1 - tgt / r));
        if (fac[k] < 0.3) fac[k] = 0.3;
      }
      // smooth the factor down the leg so the slimming has no steps
      // (only over bins that hold vertices: the leg is a low-poly tube, so many
      // bins are empty and must not dilute the factor with a neutral 1)
      const sm = new Float64Array(B);
      for (let k = 0; k < B; k++) { let a = 0, c = 0; for (let d = -2; d <= 2; d++) { const q = k + d; if (q >= 0 && q < B && bn[q]) { a += fac[q]; c++; } } sm[k] = c ? a / c : 1; }
      for (const i of vs) {
        const k = bin(i); if (!bn[k]) continue;
        const cx = bx[k] / bn[k], cz = bz[k] / bn[k];
        pos[i * 3] = cx + (pos[i * 3] - cx) * sm[k];
        pos[i * 3 + 2] = cz + (pos[i * 3 + 2] - cz) * sm[k];
        applied = true;
      }
    }
    if (applied) { m.makeGeometryUnique(); m.setVerticesData(VertexBuffer.PositionKind, pos); m._legsSlimmed = true; }
  }
}

export function paintBody(meshes, skeleton, look, texLevel = 1, tex = null) {
  const skin = C(OPTIONS.skin[look.skin]), top = C(OPTIONS.cloth[look.tc]), bot = C(OPTIONS.cloth[look.bc]), shoe = C(OPTIONS.shoe[look.shoe]);
  const hair = C(OPTIONS.hc[look.hc]);
  const f = look.g === 1;
  // under a hijab the model's own hair is hidden by the veil: paint it the
  // hijab cloth colour, so the side puffs that stick out past the veil read
  // as folds of the hijab instead of stray hair. The brows keep the picked
  // hair colour — they show through the face opening.
  const hairPaint = f && look.hair === 5 ? C(OPTIONS.cloth[(look.tc + 3) % OPTIONS.cloth.length]) : hair;
  const sleeveLong = f ? look.top !== 1 && look.top !== 3 : look.top === 1 || look.top === 2;
  const sleeveless = look.top === 3; // vest / tank (top 3) is sleeveless for both genders
  const vest = look.top === 3; // small top: the midriff below it renders as skin
  const shorts = (!f && look.bot === 1) || (f && look.bot === 4); // half-pants / shorts: bare shin
  const isPuci = meshes.some(m => m.material?.name === 'female_muscle_13442');
  const bare = { head: skin, hand: skin, forearm: sleeveLong ? top : skin, upperarm: sleeveless ? skin : top, torso: top, hips: bot, thigh: bot, shin: shorts ? skin : bot, foot: shoe, hair: hairPaint, brow: hair, lips: C('#b0524a'), vest, shorts, bra: isPuci && f && look.top === 3, puciPonytail: isPuci && f && look.hair === 1 };
  if (f && look.bot >= 2 && look.bot !== 4) bare.shin = skin; // skirts: bare legs under the skirt mesh
  if (f && look.bot === 4 && !isPuci) { bare.hips = skin; bare.thigh = skin; } // shorts: the pelvis + leg garment shells are the cloth, the body under them stays skin (no glowing yellow where paint peeks out)
  paintRegions(meshes, skeleton, bare, texLevel, tex);
}

// Roster variants (no creator look): the same region paint, but the colours
// come from the manifest entry (skin / top / bot / shoe) instead of a look.
// Both bases wear short sleeves / bare arms, so arms stay skin — a variant
// reads as a real person in different clothes, instead of one flat colour
// over the whole body (the old whole-body "tint" turned faces red, blue,
// gold… like a plastic doll).
export function paintVariant(meshes, skeleton, def, texLevel = 1, tex = null) {
  const skin = C(def.skin || '#c98f63'), top = C(def.top || '#f4f2ec'), bot = C(def.bot || '#1b1d22'), shoe = C(def.shoe || '#141414');
  paintRegions(meshes, skeleton, { head: skin, hand: skin, forearm: skin, upperarm: skin, torso: top, hips: bot, thigh: bot, shin: bot, foot: shoe, hair: new Color3(0.16, 0.11, 0.07), brow: new Color3(0.16, 0.11, 0.07), lips: C('#b0524a') }, texLevel, tex);
}

// Measure the model's own face (bind-pose mesh units) so the head
// accessories scale to the model's head instead of the X Bot reference.
// Returns {x, y, z} — the anisotropic head scale for buildHead. The face
// band is the front of the head below the brow: its half-width and depth
// give kx/kz, and ky is their mean (the head scales roughly uniformly).
// The face scale (look.face) is a bone scale, not vertex data, so this
// reads the unscaled head and the follower follows the face shape.
export function measureHead(meshes, skeleton) {
  const names = skeleton.bones.map(b => region(b.name));
  let mesh = null;
  for (const m of meshes) { if (m.skeleton) { mesh = m; break; } }
  if (!mesh) return { x: 1, y: 1, z: 1 };
  const idx = mesh.getVerticesData(VertexBuffer.MatricesIndicesKind);
  const w = mesh.getVerticesData(VertexBuffer.MatricesWeightsKind);
  const pos = mesh.getVerticesData(VertexBuffer.PositionKind);
  if (!idx || !w || !pos) return { x: 1, y: 1, z: 1 };
  const n = mesh.getTotalVertices();
  let hx = 0, hy = 0, hz = 0, hn = 0;
  for (let i = 0; i < n; i++) {
    let best = 0, bw = -1;
    for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
    if (names[best] === 'head') { hx += pos[i * 3]; hy += pos[i * 3 + 1]; hz += pos[i * 3 + 2]; hn++; }
  }
  if (!hn) return { x: 1, y: 1, z: 1 };
  hx /= hn; hy /= hn; hz /= hn;
  let ez = 0, en = 0;
  for (let i = 0; i < n; i++) {
    let best = 0, bw = -1;
    for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
    if (names[best] !== 'head') continue;
    const y = pos[i * 3 + 1] - hy, ax = Math.abs(pos[i * 3] - hx);
    if (y > 0.015 && y < 0.05 && ax > 0.01 && ax < 0.05) { ez += pos[i * 3 + 2] - hz; en++; }
  }
  const fz = en && ez / en < 0 ? -1 : 1;
  let faceHW = 0, faceDepth = 0;
  for (let i = 0; i < n; i++) {
    let best = 0, bw = -1;
    for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
    if (names[best] !== 'head') continue;
    const dx = pos[i * 3] - hx, dy = pos[i * 3 + 1] - hy, dz = (pos[i * 3 + 2] - hz) * fz;
    if (dz > 0.02 && dy > -0.06 && dy < 0.06) {
      const ax = Math.abs(dx);
      if (ax > faceHW) faceHW = ax;
      if (dz > faceDepth) faceDepth = dz;
    }
  }
  if (!faceHW) faceHW = 0.085;
  if (!faceDepth) faceDepth = 0.13;
  const kx = Math.max(0.7, Math.min(2.5, faceHW / 0.085));
  const kz = Math.max(0.7, Math.min(2.5, faceDepth / 0.13));
  return { x: kx, y: (kx + kz) / 2, z: kz };
}

// ---- accessories ----
// spec: specular highlight strength. (round 5) Hair and beard used to get a
// real sheen (0.32) so they would read as hair instead of a matte plastic
// ball — but the hard highlight on a black cap / bun reads as a helmet and
// as a small orange tip on top of the head (the warm key light's specular
// spot). Hair is matte now (0.08): a faint sheen, no hard highlight.
// part: a tag for the lag fix — recolorAccessories() re-colours the tagged
// meshes in place on a colour-only look change, instead of a full rebuild.
function mat(scene, col, rough = 0.85, spec = 0.1) {
  const m = new StandardMaterial('acc', scene);
  m.diffuseColor = col; m.specularColor = new Color3(spec, spec * 0.95, spec * 0.9);
  return m;
}
function sphere(scene, parent, d, pos, scale, col, opts = {}) {
  const s = MeshBuilder.CreateSphere('s', { diameter: d, segments: opts.seg || 12, slice: opts.slice, sideOrientation: opts.double ? Mesh.DOUBLESIDE : undefined }, scene);
  s.parent = parent; s.position.copyFrom(pos); if (scale) s.scaling.copyFrom(scale); if (opts.rot) s.rotation.copyFrom(opts.rot);
  s.material = mat(scene, col, opts.rough, opts.spec); s.isPickable = false; if (opts.part) s.metadata = { part: opts.part }; return s;
}
function box(scene, parent, size, pos, col, rot, spec = 0.08, part) {
  const b = MeshBuilder.CreateBox('b', { width: size.x, height: size.y, depth: size.z }, scene);
  b.parent = parent; b.position.copyFrom(pos); if (rot) b.rotation.copyFrom(rot); b.material = mat(scene, col, 0.85, spec); b.isPickable = false; if (part) b.metadata = { part }; return b;
}
function tube(scene, parent, rTop, rBot, h, y, col, zScale = 1, part) {
  const t = MeshBuilder.CreateCylinder('t', { diameterTop: rTop * 2, diameterBottom: rBot * 2, height: h, tessellation: 28, cap: Mesh.NO_CAP }, scene);
  t.parent = parent; t.position.y = y - h / 2; if (zScale !== 1) t.scaling.z = zScale;
  t.material = mat(scene, col); t.isPickable = false; if (part) t.metadata = { part }; return t;
}
const V = (x, y, z) => new Vector3(x, y, z);

// head frame: origin at the Head bone, +Y up, +Z forward, metres. Numbers below were measured
// from the X Bot head (top +0.20, chin -0.055, face plane +0.13 forward, half width 0.085).
// hs is the ANISOTROPIC head scale {x, y, z} measured from the model's own
// face (see measureHead in characters.js): the old single k = H/0.21
// inflated every style by 43% (Michelle) to 116% (Jimmy) in WIDTH, which
// is why the cap was a balloon and the side masses floated beside the head.
// The model's own hair is now collapsed onto the skull by paintRegions, so
// the side masses that used to "join" it to the cap are gone — they were
// the long black oval drops hanging to the shoulders.
export function buildHead(scene, frame, look, hs, isPuci = false) {
  const skin = C(OPTIONS.skin[look.skin]), hair = C(OPTIONS.hc[look.hc]);
  const ky = (hs && typeof hs === 'object' ? hs.y : hs / 0.21) || 1;
  const kx = (hs && typeof hs === 'object' && hs.x) || ky;
  const kz = (hs && typeof hs === 'object' && hs.z) || ky;
  const kh = (kx + kz) / 2;
  const P = (x, y, z) => V(x * kx, y * ky, z * kz), S = (x, y, z) => V(x * kx, y * ky, z * kz);
  const f = look.g === 1;
  // a ball's diameter scales with the head height; its shape then scales
  // with the head width/depth, so a cap stays an ellipsoid that hugs the
  // skull instead of a ball 43% too wide.
  const ball = (d, pos, scale, col, opts) => {
    const sc = scale ? V(scale.x * kx / ky, scale.y, scale.z * kz / ky) : V(kx / ky, 1, kz / ky);
    return sphere(scene, frame, d * ky, pos, sc, col, opts);
  };
  // No primitive eyes / brows / nose / lips are added any more: the base
  // models have their own textured faces (Michelle's real eyes, Jimmy's
  // painted face), and pasted-on spheres on top of that read as a doll.
  // Hair, beard and hats below are still separate meshes, as before.

  // hair: a cap over the skull, tilted back so the forehead shows.
  // (round 5) the cap is matte (spec 0.08, not 0.32) and flatter
  // (y 0.8, not 0.9): a shiny smooth dome reads as a helmet, and the
  // hard specular spot on a black bun reads as an orange tip on top of
  // the head. The cap hugs the skull instead of ballooning over it.
  // (round 6) the measured cap was still 0.144 half-width against a
  // ~0.105 face (Michelle's faceHW is 1.24x the X Bot reference, so the
  // old 0.76 x-scale was far too wide) — narrowed to 0.64 so it hugs
  // the skull, and raised (y 0.10) so the model's own hair top no
  // longer pokes through it as a gold arc.
  const cap = (scale = 1, slice = 0.55, tilt = -0.4) => ball(0.29 * scale, P(0, 0.10, -0.004), V(0.64, 0.80, 0.90), hair, { slice, rot: V(tilt, 0, 0), seg: 22, spec: 0.08, part: 'hair' });
  if (!f) {
    switch (look.hair) {
      case 0: cap(); for (const sx of [-1, 1]) ball(0.05, P(sx * 0.088, -0.02, 0.01), V(0.6, 1.6, 0.8), hair, { seg: 8, spec: 0.08, part: 'hair' }); break; // short: slim side locks at the temples break the bowl silhouette — a bare cap reads as a helmet
      case 1: cap(); box(scene, frame, S(0.11, 0.022, 0.05), P(0.02, 0.17, 0.085), hair, V(0.35, 0, 0.22), undefined, 'hair'); break;
      case 2: cap(0.97, 0.55, -0.5); break;
      case 3: cap(1.06, 0.55, -0.45); break; // curly: a fuller cap, NO separate balls — the 14-ball ring read as a bunch of grapes / a cactus on top of the head and the user asked for it to be removed ("etare sorao"). A clean cap is the only safe curly look with this rig.
      case 4: cap(1.03); box(scene, frame, S(0.16, 0.17, 0.035), P(0, 0.05, -0.085), hair, undefined, undefined, 'hair'); break;
      default: break; // bald
    }
    // beard: masses around the chin and jaw that poke out of the face
    const bc = mix(hair, skin, 0.08);
    if (look.beard === 1) ball(0.15, P(0, 0.005, 0.066), V(1.0, 0.62, 0.8), mix(skin, hair, 0.5), { seg: 14, spec: 0.08, part: 'beardLight' });
    if (look.beard === 2) ball(0.155, P(0, 0.0, 0.07), V(1.02, 0.7, 0.86), bc, { seg: 14, spec: 0.08, part: 'beard' });
    if (look.beard === 3) { ball(0.17, P(0, -0.012, 0.07), V(1.04, 0.82, 0.9), bc, { seg: 14, spec: 0.08, part: 'beard' }); ball(0.07, P(0, -0.05, 0.11), V(1.1, 1, 0.8), bc, { seg: 10, spec: 0.08, part: 'beard' }); }
    if (look.beard >= 2 && look.beard <= 4) box(scene, frame, S(0.056, 0.011, 0.014), P(0, 0.032, 0.133), bc, undefined, undefined, 'beard');
    if (look.beard >= 2 && look.beard <= 3) for (const sx of [-1, 1]) box(scene, frame, S(0.012, 0.06, 0.03), P(sx * 0.078, 0.05, 0.04), bc, undefined, undefined, 'beard');
  } else {
    switch (look.hair) {
      case 0: cap(1.04); box(scene, frame, S(0.18, 0.3, 0.04), P(0, 0.0, -0.08), hair, undefined, undefined, 'hair'); for (const sx of [-1, 1]) box(scene, frame, S(0.03, 0.2, 0.08), P(sx * 0.085, 0.04, -0.02), hair, undefined, undefined, 'hair'); break;
      case 1: if (!isPuci) { cap(1.02); ball(0.07, P(0, 0.05, -0.12), V(0.8, 2.4, 0.8), hair, { seg: 8, spec: 0.08, part: 'hair' }); } break;
      case 2: cap(1.05); // খোঁপা (round 5): the bun sits at the BACK of the head (y 0.05, z -0.13), flattened — not a crest on top (the old y 0.16 ball's specular spot was the orange tip). The cap is a touch bigger (1.05) so the model's own hair never pokes through it.
        ball(0.09, P(0, 0.05, -0.13), V(0.9, 0.8, 0.7), hair, { seg: 10, spec: 0.08, part: 'hair' }); break;
      case 3: cap(1.04); // bob: flat back volume hugging the skull + side strands framing the face (was one giant ball)
        ball(0.21, P(0, 0.03, -0.05), V(0.85, 0.8, 0.95), hair, { slice: 0.7, rot: V(-0.25, 0, 0), seg: 16, spec: 0.08, part: 'hair' });
        for (const sx of [-1, 1]) ball(0.085, P(sx * 0.085, -0.03, -0.01), V(0.7, 1.5, 0.9), hair, { seg: 8, spec: 0.08, part: 'hair' });
        break;
      case 4: cap(1.02); for (let i = 0; i < 6; i++) ball(0.05 - i * 0.004, P(0, 0.05 - i * 0.05, -0.1 - i * 0.004), V(1, 1.3, 0.9), hair, { seg: 8, spec: 0.08, part: 'hair' }); break;
      default: { // hijab: covers head, ears and neck, opening for the face; a lathed drape over the shoulders (was a stiff cone)
        const hc = C(OPTIONS.cloth[(look.tc + 3) % OPTIONS.cloth.length]);
        // the sphere's missing bottom cap is turned to face forward: that is the face opening
        ball(0.29, P(0, 0.07, 0.01), V(0.85, 0.95, 0.95), hc, { slice: 0.8, rot: V(-Math.PI / 2, 0, 0), seg: 24, part: 'hijab' });
        // drape: narrow at the chin, easing out over the shoulders — a
        // veil, not a cone. Profile in the head frame (y by ky, radius by kh).
        garment(scene, frame, [[-0.02 * ky, 0.10 * kh], [-0.10 * ky, 0.13 * kh], [-0.18 * ky, 0.17 * kh], [-0.25 * ky, 0.21 * kh]], hc, 'hijab');
      }
    }
  }
  // (Brow meshes were tried here and removed: the head-frame scale factor
  // k overstates Jimmy's head, so the boxes floated ~9 cm in front of his
  // forehead. The face options still read differently — proportions plus
  // the brow-band paint, which now renders the texture's brows in the
  // picked hair colour instead of washing them out to skin. A mesh brow
  // needs the head dimensions measured first; that is the next round.)
  // hats (men)
  if (!f && look.hat === 1) {
    const hc = C(OPTIONS.cloth[(look.tc + 5) % OPTIONS.cloth.length]);
    ball(0.305, P(0, 0.092, -0.004), V(0.76, 0.84, 0.93), hc, { slice: 0.5, seg: 22, part: 'hat' });
    const brim = MeshBuilder.CreateCylinder('brim', { diameter: 0.15 * kh, height: 0.008 * ky, tessellation: 20 }, scene);
    brim.parent = frame; brim.position.copyFrom(P(0, 0.15, 0.12)); brim.scaling.z = 0.75; brim.rotation.x = 0.15; brim.material = mat(scene, hc); brim.isPickable = false; brim.metadata = { part: 'hat' };
  }
  if (!f && look.hat === 2) {
    const tupi = MeshBuilder.CreateCylinder('tupi', { diameterTop: 0.17 * kh, diameterBottom: 0.185 * kh, height: 0.05 * ky, tessellation: 24 }, scene);
    tupi.parent = frame; tupi.position.copyFrom(P(0, 0.19, 0.0)); tupi.rotation.x = -0.12; tupi.material = mat(scene, new Color3(0.96, 0.96, 0.94)); tupi.isPickable = false; tupi.metadata = { part: 'hatWhite' };
  }
}

// Real eyeballs (round 6): the baked face textures carry no usable eyes —
// Michelle's are solid red discs with a yellow stripe, Jimmy's are big
// white rings — and painting them is what made the kaleidoscope: the
// white sclera target needs vertex-colour lifts up to ~450, and across
// the sharp red-disc boundary the shader's interpolation overshoots into
// bright green. The paint now draws only a dark socket (see
// paintRegions); the white + iris are real meshes, placed at the eye
// centres measured from the model's own socket texels (see
// measureEyeCentres). They are children of the head follower, so they
// track the head, the face-shape scale and the animation. The eyeball
// sits with its centre 4 mm behind the face surface, so only a ~22 mm
// white cap shows; the iris is a small dark dome on its front. Matte
// (spec 0.08) — a shiny eyeball reads as a plastic doll eye.
export function buildEyes(scene, frame, eyes) {
  if (!eyes || !eyes.left || !eyes.right) return 0;
  let n = 0;
  for (const e of [eyes.left, eyes.right]) {
    const white = new Color3(0.97, 0.97, 0.95), dark = new Color3(0.10, 0.07, 0.05);
    // (round 6c) 0.040 — big enough to cover the baked eye disc and the
    // kaleidoscope streaks inside it; the paint underneath is only a dark
    // backdrop now, the mesh IS the eye. The iris is ~1/3 of the white.
    sphere(scene, frame, 0.022, V(e.x, e.y, e.z - 0.002), V(1, 1, 0.40), white, { seg: 20, spec: 0.08, part: 'eye' });
    sphere(scene, frame, 0.0135, V(e.x, e.y, e.z + 0.001), V(1, 1, 0.5), dark, { seg: 14, spec: 0.08, part: 'iris' });
    n += 2;
  }
  return n;
}

// Measure the eye centres in the HEAD FOLLOWER frame, from the model's own
// socket texels (the same candidates paintRegions uses: dark warm/green
// socket texels, or near-white eye whites for Jimmy). The skinned vertex
// positions (getPositionData(true, true)) already carry the face-shape
// scale and the rest pose, so the result is exact in the frame buildHead
// places things in. Returns {left, right} (follower-frame metres) or null
// if the model has no texel table / no socket verts — the caller falls
// back to the anatomical default. The mean is clamped to the anatomical
// eye box: brow / nose texels pull it, so it is not trusted beyond it.
export function measureEyeCentres(mesh, followerNode, tex) {
  if (!mesh || !mesh.skeleton || !followerNode || !tex?.v) return null;
  const hd = mesh._headData;
  if (!hd || hd.hx === undefined) return null;
  const tv = tex.v.get(mesh.name);
  const n = mesh.getTotalVertices();
  if (!tv || tv.length !== n * 3) return null;
  const idx = mesh.getVerticesData(VertexBuffer.MatricesIndicesKind), w = mesh.getVerticesData(VertexBuffer.MatricesWeightsKind);
  const pos = mesh.getVerticesData(VertexBuffer.PositionKind);
  const skinned = mesh.getPositionData(true, true);
  if (!idx || !w || !pos || !skinned) return null;
  const names = mesh.skeleton.bones.map(b => region(b.name));
  const { hx, hy, hz, fz } = hd;
  // the caller updates the follower first (fh.update()), so the node's
  // world matrix is the rest-pose head frame.
  followerNode.computeWorldMatrix(true);
  mesh.computeWorldMatrix(true);
  const inv = followerNode.getWorldMatrix().clone().invert();
  const wm = mesh.getWorldMatrix();
  const acc = { L: { xs: [], ys: [], n: 0, zm: -9 }, R: { xs: [], ys: [], n: 0, zm: -9 } };
  const tmp = new Vector3();
  for (let i = 0; i < n; i++) {
    let best = 0, bw = -1;
    for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
    if (names[best] !== 'head') continue;
    const dx = pos[i * 3] - hx, dy = pos[i * 3 + 1] - hy, dz = (pos[i * 3 + 2] - hz) * fz;
    if (dz <= 0 || dy <= 0.005 || dy >= 0.06) continue;
    const ax = Math.abs(dx);
    if (ax <= 0.005 || ax >= 0.06) continue;
    const tr = tv[i * 3] / 255, tg = tv[i * 3 + 1] / 255, tb = tv[i * 3 + 2] / 255;
    const lum = 0.3 * tr + 0.5 * tg + 0.2 * tb;
    // striped texels are HAIR, not socket (round 6c): Jimmy's temple
    // spike is dark-warm, so it qualified as a socket candidate and its
    // z (0.239, far in front of the face) became the eye depth — the
    // eyeballs floated in front of the face.
    const striped = (tr - tg > 0.28) || (tg - tb > 0.15) || (tr > 0.65 && tg > 0.55 && tb < 0.4);
    const socket = !striped && ((lum < 0.45 && ((tr > tg && tg > tb) || (tg > tr && tg > tb))) || (tr > 0.85 && tg > 0.85 && tb > 0.85));
    if (!socket) continue;
    tmp.set(skinned[i * 3], skinned[i * 3 + 1], skinned[i * 3 + 2]);
    Vector3.TransformCoordinatesToRef(tmp, wm, tmp);
    Vector3.TransformCoordinatesToRef(tmp, inv, tmp);
    const a = acc[dx > 0 ? 'R' : 'L'];
    a.xs.push(tmp.x); a.ys.push(tmp.y); a.n++;
    // front-most point of the EYE DISC itself (within 0.02 of the measured
    // centre): the cornea bulge. The mean z sits behind the eye surface
    // (the socket is a bowl), so an eyeball placed at the mean is buried
    // — Jimmy's rendered as a dark ring with a tan centre. The disc
    // restriction keeps a temple spike out of the max (round 6b).
    if (Math.abs(ax - hd.eyeCX) < 0.02 && Math.abs(dy - hd.eyeCY) < 0.015 && tmp.z > a.zm) a.zm = tmp.z;
  }
  const median = arr => { const s = arr.slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const out = {};
  let ok = true;
  for (const s of ['L', 'R']) {
    const a = acc[s];
    if (!a.n) { ok = false; break; }
    // Anatomical eye box in the head frame (measured from the live
    // render): |x| 0.020–0.050, y 0.09–0.14. X/Y are MEDIANS (round 6c):
    // the mean is pulled up by brow texels and inward by the nose-side
    // dark verts, so the eyeballs sat high and inward — googly eyes
    // floating above the dark discs. Z is the front-most socket point
    // (the cornea), clamped wide — Jimmy's head is bigger and his
    // Head bone sits deeper, so his eye front is further out than
    // Michelle's.
    const mx = median(a.xs), my = median(a.ys);
    out[s === 'L' ? 'left' : 'right'] = {
      x: Math.sign(mx || 1) * Math.max(0.02, Math.min(0.05, Math.abs(mx))),
      y: Math.max(0.09, Math.min(0.14, my)),
      z: Math.max(0.07, Math.min(0.26, a.zm > -9 ? a.zm : 0.11)),
    };
  }
  if (!ok) return null;
  return out;
}

// Garments are ELLIPTICAL tubes, not straight cones or circular lathes:
// a real torso is an ellipse (Michelle's chest is 0.087 wide but 0.137
// deep; her waist cinches to 0.068 x 0.089), so a circular lathe is either
// wider than the body at the sides or lets the chest poke through front
// and back — the "straight tube / bucket" the user sees. Profile entries
// are [y, rx, rz, cz?] top to bottom (metres, in the follower frame);
// rx/rz are the ring's half-width / half-depth, cz its centre offset in
// Z (the chest sits forward of the spine). Two entries give a plain tube;
// rx=rz gives a circle. Double-sided so the inside reads as cloth too.
function garment(scene, parent, profile, col, part) {
  const SEG = 28, rings = profile.length;
  const positions = [], uvs = [], indices = [];
  for (let i = 0; i < rings; i++) {
    const p = profile[i];
    const y = p[0], rx = p[1], rz = p[2] !== undefined ? p[2] : p[1], cz = p[3] || 0;
    for (let j = 0; j <= SEG; j++) {
      const a = j / SEG * Math.PI * 2;
      positions.push(Math.cos(a) * rx, y, Math.sin(a) * rz + cz);
      uvs.push(j / SEG, rings > 1 ? i / (rings - 1) : 0);
    }
  }
  for (let i = 0; i < rings - 1; i++) {
    for (let j = 0; j < SEG; j++) {
      const a = i * (SEG + 1) + j, b = a + SEG + 1;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const vd = new VertexData();
  vd.positions = positions; vd.indices = indices; vd.uvs = uvs;
  const normals = [];
  VertexData.ComputeNormals(positions, indices, normals);
  vd.normals = normals;
  const g = new Mesh('g', scene);
  vd.applyToMesh(g);
  g.parent = parent;
  const m = mat(scene, col);
  m.backFaceCulling = false;
  g.material = m;
  g.isPickable = false;
  if (part) g.metadata = { part };
  return g;
}

// The upper garment: a fitted chest shell on the spine, so the torso reads
// as clothed instead of bare painted skin above a tube. It spans the
// collarbone (just below the chin, a crew neckline) to below the waist,
// overlapping the lower garment's top so locomotion never opens a gap.
// The shell uses the same StandardMaterial as the lower pieces, so the
// torso photographs the same colour as the tube — the old pale-torso
// mismatch was the PBR body material under the creator lights, not the paint.
// Profile is [y, rx, rz, cz] in the spine frame (Spine1 sits ~0.12 above
// the hips): measured torso radii, not hipW multiples. Female chest
// rx 0.087 / rz 0.137, waist rx 0.068 / rz 0.089 — a real cinch, and an
// ellipse (Z deeper than X). The old shell used hipW multiples (0.11–0.123
// circular) and was 55–70% wider than the waist with no cinch: the
// straight tube. cz shifts each ring forward — the chest sticks out in
// front of the spine, the back is nearly flat.
export function buildTorso(scene, frame, look, hipW, k) {
  const top = C(OPTIONS.cloth[look.tc]);
  const f = look.g === 1;
  // a vest / tank (top 3) is a SMALL top: it ends just under the bust, and
  // the midriff below it is bare skin (see the torso split in paintRegions).
  // Every other top runs full-length to the waist.
  // (round 5) the female vest profile was a near-circular tube (rx 0.10,
  // rz 0.11–0.12) while the chest is an ellipse the other way round
  // (rx 0.087, rz 0.137): the vest was wider than the body at the sides
  // and shallower than the chest front-to-back, so the chest poked out
  // front and back and the vest read as a flat grey slab. The profile now
  // follows the chest ellipse (rx < rz, deepest at the bust, cinched
  // under it) and the collar sits on the neckline.
  const prof = look.top === 3 ? (f ? [
    [0.10 * k, 0.092, 0.118, 0.018],
    [0.06 * k, 0.095, 0.140, 0.026],
    [0.015 * k, 0.093, 0.136, 0.018],
  ] : [
    [0.20 * k, 0.142, 0.132, 0.02],
    [0.15 * k, 0.152, 0.145, 0.02],
    [0.10 * k, 0.172, 0.148, 0.02],
    [0.0 * k, 0.175, 0.135, 0.015],
  ]) : f ? [
    [0.10 * k, 0.114, 0.116, 0.017],
    [0.02 * k, 0.114, 0.142, 0.028],
    [-0.05 * k, 0.098, 0.112, 0.013],
    [-0.10 * k, 0.094, 0.104, 0.011],
    [-0.18 * k, 0.100, 0.104, 0.007],
  ] : [
    [0.20 * k, 0.142, 0.132, 0.02],
    [0.15 * k, 0.152, 0.145, 0.02],
    [0.10 * k, 0.172, 0.148, 0.02],
    [0.05 * k, 0.180, 0.130, 0.015],
    [-0.05 * k, 0.178, 0.110, 0.01],
    [-0.15 * k, 0.172, 0.100, 0.005],
  ];
  garment(scene, frame, prof, top, 'top');
  // collar band at the top edge, so the neckline reads as finished cloth.
  // (round 6c) the band sits on the profile's TOP ring (tr[0]): the old
  // hardcoded 0.11k put it in the middle of the male vest (whose top ring
  // is at 0.20k), so a dark band crossed the chest.
  const tr = prof[0];
  tube(scene, frame, tr[1] * 0.97, tr[1] * 0.98, 0.02 * k, tr[0] + 0.01 * k, mix(top, new Color3(0, 0, 0), 0.25), tr[2] / tr[1], 'topDark');
}
export function buildHips(scene, frame, look, legLen, hipW) {
  const top = C(OPTIONS.cloth[look.tc]), bot = C(OPTIONS.cloth[look.bc]);
  const f = look.g === 1, L = legLen;
  // hem: a thin darker band at the bottom edge, so a garment reads as
  // finished cloth instead of a cut cone. tube() spans [y-h, y].
  const hem = (rx, rz, bottomY, col, part) => tube(scene, frame, rx * 1.01, rx * 1.02, L * 0.045, bottomY + L * 0.045, mix(col, new Color3(0, 0, 0), 0.28), rz / rx, part);
  // Lower garments follow the body the same way: narrow at the waist, then
  // a real A-line that eases out over the hips and thighs to the hem.
  // The two legs together are wide (the idle stance spreads them), so the
  // hem is wide — but the WAIST is the body's own waist, not hipW, which
  // is what made the old kameez / panjabi read as a bucket. Profiles are
  // [y, rx, rz, cz] in the hips frame; radii are the measured body extents
  // plus a little ease (female waist rx 0.070 / rz 0.090, knee rx 0.23;
  // male waist rx 0.17 / rz 0.13). Y is a fraction of legLen so the length
  // follows the legs; the kameez now ends at the knee (-0.5 L) instead of
  // mid-shin, so the salwar shows below it the way a kameez should.
  const KAM = f ? [
    [0.03, 0.082, 0.102, 0.01], [-0.2 * L, 0.165, 0.105, 0.005], [-0.35 * L, 0.21, 0.115, 0], [-0.5 * L, 0.25, 0.125, 0],
  ] : [
    [0.03, 0.182, 0.142, 0.01], [-0.2 * L, 0.24, 0.15, 0.005], [-0.35 * L, 0.28, 0.15, 0], [-0.5 * L, 0.31, 0.15, 0],
  ];
  if ((!f && look.top === 2) || (f && look.top === 0)) { // panjabi / kameez: knee-length, fitted waist, real A-line to the hem
    garment(scene, frame, KAM, top, 'top');
    const h0 = KAM[KAM.length - 1];
    hem(h0[1], h0[2], h0[0], top, 'topDark');
  }
  if (!f && look.bot === 2) { // lungi with a check stripe
    const prof = [[0.03, 0.182, 0.142, 0.01], [-0.3 * L, 0.24, 0.15, 0.005], [-0.6 * L, 0.28, 0.15, 0], [-0.92 * L, 0.32, 0.15, 0]];
    garment(scene, frame, prof, bot, 'bot');
    tube(scene, frame, 0.182, 0.182, L * 0.05, 0.025 * L, mix(bot, new Color3(1, 1, 1), 0.35), 0.142 / 0.182, 'botLight');
    const h0 = prof[prof.length - 1];
    hem(h0[1], h0[2], h0[0], bot, 'botDark');
  }
  if (f && look.bot === 4) { // shorts: pelvis shell that joins the two leg tubes at the waist
    garment(scene, frame, [[0.03, 0.084, 0.104, 0.01], [-0.03 * L, 0.125, 0.110, 0.005], [-0.09 * L, 0.185, 0.115, 0]], bot, 'bot');
  }
  if (f && look.bot === 2) { // skirt: knee-length A-line
    const prof = [[0.03, 0.082, 0.102, 0.01], [-0.2 * L, 0.14, 0.11, 0.005], [-0.5 * L, 0.20, 0.12, 0]];
    garment(scene, frame, prof, bot, 'bot');
    const h0 = prof[prof.length - 1];
    hem(h0[1], h0[2], h0[0], bot, 'botDark');
  }
  if (f && look.bot === 3) { // long skirt: ankle-length A-line
    const prof = [[0.03, 0.082, 0.102, 0.01], [-0.25 * L, 0.13, 0.11, 0.005], [-0.5 * L, 0.17, 0.12, 0], [-0.8 * L, 0.21, 0.13, 0], [-0.95 * L, 0.23, 0.13, 0]];
    garment(scene, frame, prof, bot, 'bot');
    const h0 = prof[prof.length - 1];
    hem(h0[1], h0[2], h0[0], bot, 'botDark');
  }
}

// Short fitted bottoms (round 6b): a real garment per leg, not paint. The
// base models' thigh texture carries printed cyan bars at the lower thigh
// that per-vertex paint cannot cancel (they fall between vertices), so
// painted "shorts" always showed blue marks on the bare thigh. Two short
// fitted tubes — one per leg, following the UpLeg bones — cover the bars
// and end just above the knee, so the shins below are bare skin. Fitted
// (rx ~0.072 over the slimmed thigh, ~0.06 radius), not flared, so they
// read as shorts, not a skirt or fat pants. The parent frames are the leg
// followers (world-aligned at rest, rotating with the leg), so the tubes
// swing with the legs in-game. Y is down the leg in the follower frame
// (-Y at rest), so the tube runs from just above the hip joint (+0.02)
// to just above the knee (-0.44 L). (round 6 had the hem at -0.26 L —
// mid-thigh — but Michelle's cyan bars sit just above the knee at
// Y 0.665-0.683, so they showed as blue stripes on the bare thigh below
// the hem. The hem must reach the knee to cover them; the narrow tube
// still reads as a fitted short, not capri.)
export function buildShorts(scene, legFrameL, legFrameR, look, legLen) {
  const bot = C(OPTIONS.cloth[look.bc]);
  const L = legLen, hemY = -0.17 * L; // PUBG-style tiny shorts: the knee bars are painted out of michelle.glb, so the hem no longer has to reach the knee
  for (const frame of [legFrameL, legFrameR]) {
    if (!frame) continue;
    // (round 6c) a gentle flare to the hem: the knee is knobbier than the
    // thigh, and the cyan bars sit on the knee's outer edge — the old
    // straight 0.068 hem left the bars poking out sideways past the tube
    // (blue rectangles on the thighs below the hem). The flare covers the
    // knee; the hip stays fitted (0.072), so they still read as shorts.
    garment(scene, frame, [[0.03, 0.100, 0.098, 0], [-0.08 * L, 0.097, 0.095, 0], [hemY, 0.092, 0.090, 0]], bot, 'bot');
    tube(scene, frame, 0.093, 0.094, L * 0.03, hemY + L * 0.03, mix(bot, new Color3(0, 0, 0), 0.22), 0.090 / 0.092, 'botDark');
  }
}

// Re-colour the accessory meshes in place (round 5, lag fix): a colour-only
// look change (tc / bc / skin / hc / shoe) does not need a full character
// rebuild — the body is re-painted (paintBody, ~4 ms) and the garment /
// hair meshes (tagged with metadata.part when built) get their material
// colour updated directly. Returns the number of meshes re-coloured (0 if
// the instance has no tagged accessories — the caller falls back to a
// rebuild). The part colours are computed exactly as in the builders above.
export function recolorAccessories(followers, look) {
  const top = C(OPTIONS.cloth[look.tc]), bot = C(OPTIONS.cloth[look.bc]);
  const hair = C(OPTIONS.hc[look.hc]), skin = C(OPTIONS.skin[look.skin]);
  const f = look.g === 1;
  const BLACK = new Color3(0, 0, 0), WHITE = new Color3(1, 1, 1);
  const byPart = {
    top, topDark: mix(top, BLACK, 0.25),
    bot, botDark: mix(bot, BLACK, 0.28), botLight: mix(bot, WHITE, 0.35),
    hair, hijab: f && look.hair === 5 ? C(OPTIONS.cloth[(look.tc + 3) % OPTIONS.cloth.length]) : hair,
    hat: C(OPTIONS.cloth[(look.tc + 5) % OPTIONS.cloth.length]), hatWhite: new Color3(0.96, 0.96, 0.94),
    beard: mix(hair, skin, 0.08), beardLight: mix(skin, hair, 0.5),
  };
  let n = 0;
  for (const fl of followers || []) {
    if (!fl || !fl.node) continue;
    for (const m of fl.node.getChildMeshes(false)) {
      const part = m.metadata && m.metadata.part;
      const col = part && byPart[part];
      if (!col || !m.material || m.material.diffuseColor === undefined) continue;
      m.material.diffuseColor.copyFrom(col);
      n++;
    }
  }
  return n;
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
