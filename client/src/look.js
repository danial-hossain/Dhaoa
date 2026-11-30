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
// eye. Sclera near-white, iris dark brown; neutralization makes the render
// equal these targets.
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
  for (const m of meshes) {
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
    let faceHW = 0, faceDepth = 0, eyeCX = 0, eyeCY = 0.032, eyeCN = 0;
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
        // dark-brown texels in the eye band. The old hardcoded centre
        // (dy 0.032) missed the real eyes (dy 0.022), so the iris disc
        // never fired and the whole band neutralized to skin = orange lenses.
        if (dz > 0 && dy > 0.005 && dy < 0.06) {
          const ax = Math.abs(dx);
          if (ax > 0.005 && ax < 0.06) {
            const tr = tv[i * 3] / 255, tg = tv[i * 3 + 1] / 255, tb = tv[i * 3 + 2] / 255;
            const lum = 0.3 * tr + 0.5 * tg + 0.2 * tb;
            if (lum < 0.45 && tr > tg && tg > tb) { eyeCX += ax; eyeCY += dy; eyeCN++; } // dark brown socket (warm is too strict: eye texels have r-g 0.08-0.14)
          }
        }
      }
      if (!faceHW) faceHW = 0.085;
      if (!faceDepth) faceDepth = 0.13;
      if (eyeCN) { eyeCX /= eyeCN; eyeCY /= eyeCN; }
      else { eyeCX = faceHW * 0.32; eyeCY = 0.032; }
      const rx = faceHW + 0.012, ry = (faceHW + faceDepth) / 2 + 0.02, rz = faceDepth + 0.012;
      let collapsed = 0;
      for (let i = 0; i < n; i++) {
        let best = 0, bw = -1;
        for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
        if (names[best] !== 'head' || !pos) continue;
        const tr = tv[i * 3] / 255, tg = tv[i * 3 + 1] / 255, tb = tv[i * 3 + 2] / 255;
        const lum = 0.3 * tr + 0.5 * tg + 0.2 * tb;
        const warm = tr - tg > 0.2 && tg - tb > 0.1;
        const dx = pos[i * 3] - hx, dy = pos[i * 3 + 1] - hy, dz = (pos[i * 3 + 2] - hz) * fz;
        const back = dz < -0.005, top = dy > 0.07, side = Math.abs(dx) > faceHW + 0.008;
        if ((lum < 0.35 || warm) && (back || top || side)) {
          const nx = dx / rx, ny = dy / ry, nz = dz / rz;
          const q = Math.sqrt(nx * nx + ny * ny + nz * nz);
          if (q > 1) {
            const s = 1 / q;
            pos[i * 3] = hx + dx * s;
            pos[i * 3 + 1] = hy + dy * s;
            pos[i * 3 + 2] = hz + (pos[i * 3 + 2] - hz) * s;
            collapsed++;
          }
        }
      }
      if (collapsed) m.setVerticesData(VertexBuffer.PositionKind, pos);
    }
    // PUBG default splits (round 3): a vest leaves the midriff bare and
    // shorts leave the lower thigh bare. Split by height within the region
    // so only the covered part takes the cloth colour — the rest is skin.
    // (Measured per model from the vertex heights, so it adapts to both bases.)
    let torsoSplitY = Infinity, thighSplitY = -Infinity;
    if ((colors.vest || colors.shorts) && pos) {
      let tMin = Infinity, tMax = -Infinity, thMin = Infinity, thMax = -Infinity;
      for (let i = 0; i < n; i++) {
        let best = 0, bw = -1;
        for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
        const y = pos[i * 3 + 1];
        if (names[best] === 'torso') { if (y < tMin) tMin = y; if (y > tMax) tMax = y; }
        else if (names[best] === 'thigh') { if (y < thMin) thMin = y; if (y > thMax) thMax = y; }
      }
      if (colors.vest && tMax > tMin) torsoSplitY = tMin + 0.5 * (tMax - tMin);
      // Shorts end at the knee (round 4), not mid-thigh: the model's pants
      // texture carries printed cyan stripes at the knee (y ≈ thMin) that
      // per-vertex colours cannot cancel cleanly — the exact neutralization
      // fringes pink at the stripe edge and a blurred divisor leaves the
      // stripes solid blue on bare skin (the "small blue marks"). Covering
      // the whole thigh with the shorts hides them; the shins below stay
      // bare skin. On the dark green cloth the stripe edge only tints the
      // green slightly, it does not read as a mark.
      if (colors.shorts && thMax > thMin) thighSplitY = thMin;
    }
    for (let i = 0; i < n; i++) {
      let best = 0, bw = -1;
      for (let j = 0; j < 4; j++) if (w[i * 4 + j] > bw) { bw = w[i * 4 + j]; best = idx[i * 4 + j]; }
      const reg = names[best];
      let c = colors[reg] || colors.torso;
      // vest: the midriff below the split is bare skin, not cloth
      if (colors.vest && reg === 'torso' && pos && pos[i * 3 + 1] < torsoSplitY) c = colors.head;
      // shorts: the lower thigh below the split is bare skin
      if (colors.shorts && reg === 'thigh' && pos && pos[i * 3 + 1] < thighSplitY) c = colors.head;
      let floor = c === colors.head ? 0.08 : 0.30; // skin renders true; cloth keeps the 0.30 guard
      let raw = false; // vertex colour stays 1: the texel renders as-is
      let isEye = false; // this vert is inside an eye socket (needs a low divisor floor + high clamp)
      if (hasTexel) {
        const tr = tv[i * 3] / 255, tg = tv[i * 3 + 1] / 255, tb = tv[i * 3 + 2] / 255;
        const lum = 0.3 * tr + 0.5 * tg + 0.2 * tb;
        const warm = tr - tg > 0.2 && tg - tb > 0.1; // orange hair / brows, not skin (skin is r-g ~0.14)
        if (colors.hair && reg === 'head' && hn) {
          const dx = pos[i * 3] - hx, dy = pos[i * 3 + 1] - hy, dz = (pos[i * 3 + 2] - hz) * fz;
          const back = dz < -0.005, top = dy > 0.07;
          const ax = Math.abs(dx);
          // the brow band is checked first: it sits at the top of the face,
          // so the hair rule's "top" test would otherwise catch it and
          // paint the brows the hair colour (under a hijab, the hijab colour).
          const inBrow = dy > 0.05 && dy < 0.09 && ax > 0.01 && ax < 0.06 && dz > 0;
          // real eyes (round 3): the baked texture has no white sclera —
          // the whole eye socket is dark brown, so neutralizing it to skin
          // erases the eyes and the live render reads them as orange
          // lenses. Paint the eye socket as an eye instead: a dark iris disc
          // in the middle of each eye, white sclera around it. The centre
          // is measured from the socket texels (see the pre-pass), and only
          // socket texels are painted — the skin around the eyes stays skin,
          // so no white/orange rectangle forms.
          const inSocket = (lum < 0.45 && tr > tg && tg > tb) && dz > 0 && dy > 0.005 && dy < 0.06 && ax > 0.005 && ax < 0.06;
          // Striped hair framing the face (round 4): the fringe / side
          // strands are orange- and green-striped in the texture and the
          // back/top/side rule never caught them. Warm/green texels at the
          // hairline (dy > 0.05, any ax — the striped arc across the
          // forehead) or at the sides (ax > 0.035) become hair; the centre
          // of the face (dy <= 0.05, ax <= 0.035) is NOT hair, or the
          // fringe hanging there renders as a black band down the nose.
          // Face skin is neither warm nor green-dominant, so the cheeks
          // and nose stay skin. Very dark texels at the sides (the black
          // parts of the side strands) are hair too.
          const frameHair = (warm || (tg > tr && tg > tb)) && dz > 0 && dy > -0.06 && dy < 0.08 && (dy > 0.05 || ax > 0.035);
          const sideDarkHair = lum < 0.09 && ax > 0.06 && dz > 0 && dy > -0.06 && dy < 0.08;
          if (inSocket) {
            isEye = true;
            const ex = (ax - eyeCX) / 0.02, ey = (dy - eyeCY) / 0.02;
            const ed = Math.sqrt(ex * ex + ey * ey);
            c = ed < 0.55 ? EYE_IRIS : EYE_SCLERA; floor = 0.08;
          } else if (inBrow && (warm || lum < 0.35)) { c = colors.brow || colors.hair; floor = 0.15; } // brow band
          else if ((lum < 0.35 || warm) && (back || top || (faceHW && ax > faceHW + 0.008)) && !inBrow) { c = colors.hair; floor = 0.15; } // the model's own hair
          else if ((frameHair || sideDarkHair) && !inBrow) { c = colors.hair; floor = 0.15; } // striped hair framing the face
          else if (tr > 0.85 && tg > 0.85 && tb > 0.85) raw = true; // sclera / teeth stay white
          else if (lum < 0.09 && ((dy > 0.005 && dy < 0.06 && ax > 0.005 && ax < 0.06 && dz > 0) || (dy > -0.04 && dy < -0.025 && ax < 0.02 && dz > 0))) raw = true; // pupils, liner, lashes and the mouth slit stay dark — but NOT the nose/chin skin (round 4: the nose texels are near-black and the old blanket rule left them raw, so the whole lower face rendered a black blob)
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
      // render stays the target. Eye sockets get a lower floor (0.002
      // linear) so the sclera renders white, not warm.
      let cr = c.r, cg = c.g, cb = c.b;
      if (raw) { cr = cg = cb = 1; }
      else if (hasTexel) {
        const fl = isEye ? 0.002 : SRGB2LIN(floor);
        const d = [Math.max(SRGB2LIN(tv[i * 3] / 255) * texLevel, fl), Math.max(SRGB2LIN(tv[i * 3 + 1] / 255) * texLevel, fl), Math.max(SRGB2LIN(tv[i * 3 + 2] / 255) * texLevel, fl)];
        cr = Math.min(300, SRGB2LIN(cr) / d[0]); cg = Math.min(300, SRGB2LIN(cg) / d[1]); cb = Math.min(300, SRGB2LIN(cb) / d[2]);
      } else if (tex?.avg?.[reg]) {
        const a = tex.avg[reg];
        const fl = SRGB2LIN(floor);
        const d = [Math.max(SRGB2LIN(a[0]) * texLevel, fl), Math.max(SRGB2LIN(a[1]) * texLevel, fl), Math.max(SRGB2LIN(a[2]) * texLevel, fl)];
        cr = Math.min(300, SRGB2LIN(cr) / d[0]); cg = Math.min(300, SRGB2LIN(cg) / d[1]); cb = Math.min(300, SRGB2LIN(cb) / d[2]);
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
  const bare = { head: skin, hand: skin, forearm: sleeveLong ? top : skin, upperarm: sleeveless ? skin : top, torso: top, hips: bot, thigh: bot, shin: shorts ? skin : bot, foot: shoe, hair: hairPaint, brow: hair, lips: C('#b0524a'), vest, shorts };
  if (f && look.bot >= 2 && look.bot !== 4) bare.shin = skin; // skirts: bare legs under the skirt mesh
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
function tube(scene, parent, rTop, rBot, h, y, col, zScale = 1) {
  const t = MeshBuilder.CreateCylinder('t', { diameterTop: rTop * 2, diameterBottom: rBot * 2, height: h, tessellation: 28, cap: Mesh.NO_CAP }, scene);
  t.parent = parent; t.position.y = y - h / 2; if (zScale !== 1) t.scaling.z = zScale;
  t.material = mat(scene, col); t.isPickable = false; return t;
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
export function buildHead(scene, frame, look, hs) {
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

  // hair: a cap over the skull, tilted back so the forehead shows
  const cap = (scale = 1, slice = 0.55, tilt = -0.4) => ball(0.29 * scale, P(0, 0.086, -0.004), V(0.76, 0.9, 0.93), hair, { slice, rot: V(tilt, 0, 0), seg: 22, spec: 0.32 });
  if (!f) {
    switch (look.hair) {
      case 0: cap(); break;
      case 1: cap(); box(scene, frame, S(0.11, 0.022, 0.05), P(0.02, 0.17, 0.085), hair, V(0.35, 0, 0.22)); break;
      case 2: cap(0.97, 0.55, -0.5); break;
      case 3: cap(1.06, 0.55, -0.45); break; // curly: a fuller cap, NO separate balls — the 14-ball ring read as a bunch of grapes / a cactus on top of the head and the user asked for it to be removed ("etare sorao"). A clean cap is the only safe curly look with this rig.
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
      case 3: cap(1.04); // bob: flat back volume hugging the skull + side strands framing the face (was one giant ball)
        ball(0.21, P(0, 0.03, -0.05), V(0.85, 0.8, 0.95), hair, { slice: 0.7, rot: V(-0.25, 0, 0), seg: 16, spec: 0.32 });
        for (const sx of [-1, 1]) ball(0.085, P(sx * 0.085, -0.03, -0.01), V(0.7, 1.5, 0.9), hair, { seg: 8, spec: 0.32 });
        break;
      case 4: cap(1.02); for (let i = 0; i < 6; i++) ball(0.05 - i * 0.004, P(0, 0.05 - i * 0.05, -0.1 - i * 0.004), V(1, 1.3, 0.9), hair, { seg: 8, spec: 0.32 }); break;
      default: { // hijab: covers head, ears and neck, opening for the face; a lathed drape over the shoulders (was a stiff cone)
        const hc = C(OPTIONS.cloth[(look.tc + 3) % OPTIONS.cloth.length]);
        // the sphere's missing bottom cap is turned to face forward: that is the face opening
        ball(0.29, P(0, 0.07, 0.01), V(0.85, 0.95, 0.95), hc, { slice: 0.8, rot: V(-Math.PI / 2, 0, 0), seg: 24 });
        // drape: narrow at the chin, easing out over the shoulders — a
        // veil, not a cone. Profile in the head frame (y by ky, radius by kh).
        garment(scene, frame, [[-0.02 * ky, 0.10 * kh], [-0.10 * ky, 0.13 * kh], [-0.18 * ky, 0.17 * kh], [-0.25 * ky, 0.21 * kh]], hc);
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
    ball(0.305, P(0, 0.092, -0.004), V(0.76, 0.84, 0.93), hc, { slice: 0.5, seg: 22 });
    const brim = MeshBuilder.CreateCylinder('brim', { diameter: 0.15 * kh, height: 0.008 * ky, tessellation: 20 }, scene);
    brim.parent = frame; brim.position.copyFrom(P(0, 0.15, 0.12)); brim.scaling.z = 0.75; brim.rotation.x = 0.15; brim.material = mat(scene, hc); brim.isPickable = false;
  }
  if (!f && look.hat === 2) {
    const tupi = MeshBuilder.CreateCylinder('tupi', { diameterTop: 0.17 * kh, diameterBottom: 0.185 * kh, height: 0.05 * ky, tessellation: 24 }, scene);
    tupi.parent = frame; tupi.position.copyFrom(P(0, 0.19, 0.0)); tupi.rotation.x = -0.12; tupi.material = mat(scene, new Color3(0.96, 0.96, 0.94)); tupi.isPickable = false;
  }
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
function garment(scene, parent, profile, col) {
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
  const prof = look.top === 3 ? (f ? [
    [0.10 * k, 0.101, 0.104, 0.017],
    [0.05 * k, 0.100, 0.120, 0.027],
    [0.02 * k, 0.096, 0.112, 0.022],
  ] : [
    [0.20 * k, 0.142, 0.132, 0.02],
    [0.15 * k, 0.152, 0.145, 0.02],
    [0.10 * k, 0.172, 0.148, 0.02],
    [0.05 * k, 0.175, 0.135, 0.015],
  ]) : f ? [
    [0.10 * k, 0.101, 0.104, 0.017],
    [0.02 * k, 0.099, 0.120, 0.028],
    [-0.05 * k, 0.087, 0.100, 0.013],
    [-0.10 * k, 0.084, 0.093, 0.011],
    [-0.18 * k, 0.092, 0.094, 0.007],
  ] : [
    [0.20 * k, 0.142, 0.132, 0.02],
    [0.15 * k, 0.152, 0.145, 0.02],
    [0.10 * k, 0.172, 0.148, 0.02],
    [0.05 * k, 0.180, 0.130, 0.015],
    [-0.05 * k, 0.178, 0.110, 0.01],
    [-0.15 * k, 0.172, 0.100, 0.005],
  ];
  garment(scene, frame, prof, top);
  // collar band at the top edge, so the neckline reads as finished cloth
  const tr = prof[0];
  tube(scene, frame, tr[1] * 0.97, tr[1] * 0.98, 0.02 * k, 0.11 * k, mix(top, new Color3(0, 0, 0), 0.25), tr[2] / tr[1]);
}
export function buildHips(scene, frame, look, legLen, hipW) {
  const top = C(OPTIONS.cloth[look.tc]), bot = C(OPTIONS.cloth[look.bc]);
  const f = look.g === 1, L = legLen;
  // hem: a thin darker band at the bottom edge, so a garment reads as
  // finished cloth instead of a cut cone. tube() spans [y-h, y].
  const hem = (rx, rz, bottomY, col) => tube(scene, frame, rx * 1.01, rx * 1.02, L * 0.045, bottomY + L * 0.045, mix(col, new Color3(0, 0, 0), 0.28), rz / rx);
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
    garment(scene, frame, KAM, top);
    const h0 = KAM[KAM.length - 1];
    hem(h0[1], h0[2], h0[0], top);
  }
  if (!f && look.bot === 2) { // lungi with a check stripe
    const prof = [[0.03, 0.182, 0.142, 0.01], [-0.3 * L, 0.24, 0.15, 0.005], [-0.6 * L, 0.28, 0.15, 0], [-0.92 * L, 0.32, 0.15, 0]];
    garment(scene, frame, prof, bot);
    tube(scene, frame, 0.182, 0.182, L * 0.05, 0.025 * L, mix(bot, new Color3(1, 1, 1), 0.35), 0.142 / 0.182);
    const h0 = prof[prof.length - 1];
    hem(h0[1], h0[2], h0[0], bot);
  }
  if (f && look.bot === 2) { // skirt: knee-length A-line
    const prof = [[0.03, 0.082, 0.102, 0.01], [-0.2 * L, 0.14, 0.11, 0.005], [-0.5 * L, 0.20, 0.12, 0]];
    garment(scene, frame, prof, bot);
    const h0 = prof[prof.length - 1];
    hem(h0[1], h0[2], h0[0], bot);
  }
  if (f && look.bot === 3) { // long skirt: ankle-length A-line
    const prof = [[0.03, 0.082, 0.102, 0.01], [-0.25 * L, 0.13, 0.11, 0.005], [-0.5 * L, 0.17, 0.12, 0], [-0.8 * L, 0.21, 0.13, 0], [-0.95 * L, 0.23, 0.13, 0]];
    garment(scene, frame, prof, bot);
    const h0 = prof[prof.length - 1];
    hem(h0[1], h0[2], h0[0], bot);
  }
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
