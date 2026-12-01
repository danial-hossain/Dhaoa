// Realistic rigged characters (glTF). One shared Mixamo animation set (idle / walk / run / crouch)
// is retargeted onto every character with Babylon's AnimatorAvatar, so new Mixamo characters
// only need a .glb file and a line in public/characters/characters.json.
// Roster entries may also be *variants* of an existing model: same "file" with
// a different realistic skin tone and outfit colours ("skin" / "top" / "bot"
// in characters.json, painted per body region) and a different height, which
// reads as a different person without a new model file. The old whole-body
// "tint" survives only for the armoured Soldier entries, where the whole
// body really is one uniform. There is no character picker any more — the
// server assigns one of the 21 roster entries at random at the start of
// every match.
import {
  LoadAssetContainerAsync, AnimatorAvatar, AnimationGroup, TransformNode, Color3, MeshBuilder, StandardMaterial, Vector3, Quaternion, Matrix,
} from '@babylonjs/core';
import '@babylonjs/loaders/glTF';
import { paintBody, paintVariant, buildHead, buildEyes, measureEyeCentres, buildHips, buildTorso, buildShorts, buildLegTubes, buildUnderwear, buildWaistband, buildSleeves, buildShoes, recolorAccessories, BoneFollower, measureHead, TEXAVG } from './look.js';

// Per-vertex albedo texel tables (see look.js paintRegions): the baked
// textures carry strong colours that plain vertex paint cannot override,
// so the paint divides the picked colour by the texel at each vertex.
// Tables live in characters/<base>-tex.json (generated from the model
// files; regenerate if a .glb/.vrm changes). Cached per base file; a
// missing table falls back to the per-region averages in TEXAVG.
const texCache = new Map();
async function loadTexel(file) {
  const key = /michelle/i.test(file || '') ? 'michelle' : /jimmy/i.test(file || '') ? 'jimmy' : null;
  if (!key) return { v: null, avg: null };
  if (!texCache.has(key)) {
    texCache.set(key, (async () => {
      try {
        const j = await fetch(BASE + key + '-tex.json').then(r => r.json());
        const v = new Map();
        let flip = null;
        for (const [name, val] of Object.entries(j)) {
          // flipUV (round 4) is a plain index array, not a base64 texel table:
          // the nose verts whose UV v must be flipped (see paintRegions).
          if (name === 'flipUV' || Array.isArray(val)) { flip = val; continue; }
          const bin = atob(val), arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          v.set(name, arr);
        }
        return { v, avg: TEXAVG[key], flip };
      } catch { return { v: null, avg: TEXAVG[key], flip: null }; }
    })());
  }
  return texCache.get(key);
}

const BASE = 'characters/';

// Some model files point a bone's child joint the opposite way to the
// Mixamo animation source (Jimmy's .vrm: arm joints at -X where the source
// has +X, toes at -Z where the source has +Z). AnimatorAvatar retargets by
// rotation only, so a bone whose frame is genuinely mirrored swings the
// wrong way. Mirror the retargeted rotation keys of the flipped bones
// (and their descendants): a rotation mirrored across the plane
// perpendicular to the bone's long axis keeps the quaternion component
// along that axis and negates the other two.
// A child joint pointing the opposite way does NOT always mean a mirrored
// frame, though — it is usually just a rotated frame, and the raw retarget
// is already right for those:
//  - Michelle's thighs point opposite, but her thigh rest frames are
//    rotated ~176° about Z relative to the source — a rotation, not a
//    reflection. Mirroring those keys bends her knees backwards (measured:
//    knee 0.2–0.35 m behind the hip–ankle line through the whole walk/run
//    cycle) and flips the foot up (ankle 1.14 m high).
//  - Jimmy's arms point opposite in their local frames, but his whole
//    skeleton faces −Z while the source faces +Z, and the 180° facing
//    rotation applied before the retarget already accounts for that —
//    AnimatorAvatar folds it into the keys (conjugates them), which is
//    what makes his legs bend forward. Mirroring on top of it puts his
//    arms straight back up (measured: idle hands 1.76 m instead of 0.70 m).
// So the opposite-direction test is done in the WORLD frame, not the
// local one: each child direction is rotated by its bone's rest-pose
// world orientation (accumulated up the chain) plus, for the target, the
// body's facing rotation. Only when the children still point opposite
// in the world (dot < −0.9) AND the rest frames agree (difference under
// 10°) is a bone mirrored. For the current roster that mirrors nothing —
// the raw retarget is correct for every model — and the function stays as
// the safety net for a future model with a genuine reflection.
function mirrorFlippedKeys(srcSk, tgtSk, groups, facing = 0) {
  const srcByName = new Map(srcSk.bones.map(b => [b.name, b]));
  const tgtByName = new Map(tgtSk.bones.map(b => [b.name, b]));
  // Rest-pose world orientation of a bone in its skeleton's own space:
  // the local rest rotations accumulated up the bone chain. A LOCAL
  // comparison is not enough: Michelle's shin matches the source locally
  // (2°) but its thigh is rotated ~176°, so the shin's world frame is
  // flipped too. Missing quaternions return null (the caller falls back
  // to the local comparison for that bone).
  const acc = bone => {
    let q = bone.rotationQuaternion;
    if (!q) return null;
    q = q.clone();
    for (let p = bone.parent; p; p = p.parent) {
      if (!p.rotationQuaternion) return null;
      q = p.rotationQuaternion.multiply(q);
    }
    return q;
  };
  // Angle (degrees) between two bones' rest-pose world orientations.
  const worldRestAngle = (a, b) => {
    const qa = acc(a), qb = acc(b);
    if (!qa || !qb) return 0;
    return 2 * Math.acos(Math.min(1, Math.abs(Quaternion.Inverse(qa).multiply(qb).w))) * 180 / Math.PI;
  };
  // Unit vector from a bone to a child bone that exists in both skeletons,
  // in the bone's local frame. Returns the child name too, so the same child
  // is compared on both sides.
  const childDir = (bone, otherByName) => {
    for (const c of bone.children || []) {
      if (!otherByName.has(c.name)) continue;
      const p = c.position, l = Math.hypot(p.x, p.y, p.z);
      if (l > 1e-6) return { name: c.name, v: new Vector3(p.x / l, p.y / l, p.z / l) };
    }
    return null;
  };
  const rotY = Quaternion.RotationAxis(new Vector3(0, 1, 0), facing);
  const flipped = new Map(); // bone name -> long axis 'x' | 'y' | 'z'
  const mark = (bone, axis) => {
    if (!bone || flipped.has(bone.name)) return;
    flipped.set(bone.name, axis);
    for (const c of bone.children || []) mark(c, axis);
  };
  for (const tb of tgtSk.bones) {
    const sb = srcByName.get(tb.name);
    if (!sb || flipped.has(tb.name)) continue;
    const ds = childDir(sb, tgtByName), dt = childDir(tb, srcByName);
    if (!ds || !dt || ds.name !== dt.name) continue;
    const qs = acc(sb), qt = acc(tb);
    // Opposite in the world frame? The target's direction is rotated by
    // its bone's world orientation plus the body's facing rotation.
    const dot = qs && qt
      ? Vector3.Dot(ds.v.applyRotationQuaternion(qs), dt.v.applyRotationQuaternion(rotY.multiply(qt)))
      : Vector3.Dot(ds.v, dt.v);
    if (dot < -0.9 && worldRestAngle(sb, tb) < 10) {
      const a = Math.abs(dt.v.x) >= Math.abs(dt.v.y) && Math.abs(dt.v.x) >= Math.abs(dt.v.z) ? 'x'
        : Math.abs(dt.v.y) >= Math.abs(dt.v.z) ? 'y' : 'z';
      mark(tb, a);
    }
  }
  if (!flipped.size) return;
  for (const g of groups) {
    if (!g) continue;
    for (const ta of g.targetedAnimations) {
      const axis = ta.target?.name && flipped.get(ta.target.name);
      if (!axis || ta.animation.targetProperty !== 'rotationQuaternion') continue;
      for (const k of ta.animation.getKeys()) {
        const q = k.value;
        k.value = axis === 'x' ? new Quaternion(q.x, -q.y, -q.z, q.w)
          : axis === 'y' ? new Quaternion(-q.x, q.y, -q.z, q.w)
          : new Quaternion(-q.x, -q.y, q.z, q.w);
      }
    }
  }
}

// The retargeted animation groups carry scaling keys for EVERY bone
// (AnimatorAvatar writes them at ~1.0 even though the Mixamo clips have
// no scale keys at all). A playing group writes those keys every frame,
// so any node scale set after the retarget — the face-shape Head scale
// and the female chest scale — was reset to 1 on the first rendered
// frame, and মুখের গড়ন did nothing live (it only survived in headless
// checks that never rendered). The keys are all identity, so removing
// them changes nothing except letting the node scales survive.
function stripScaleKeys(groups) {
  for (const g of groups) {
    if (!g) continue;
    const scaled = g.targetedAnimations.filter(ta => ta.animation && ta.animation.targetProperty === 'scaling');
    for (const ta of scaled) g.removeTargetedAnimation(ta.animation);
  }
}

export class CharacterLib {
  constructor(scene) { this.scene = scene; this.templates = new Map(); this.ready = null; }
  load() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      this.manifest = await fetch(BASE + 'characters.json').then(r => r.json());
      // animation source, kept hidden in the scene (retargeting reads its rest pose)
      const src = await LoadAssetContainerAsync(BASE + this.manifest.animSource, this.scene);
      src.addAllToScene();
      for (const m of src.meshes) m.setEnabled(false);
      for (const g of src.animationGroups) { g.stop(); g.reset && g.reset(); }
      for (const sk of src.skeletons) sk.returnToRest();
      this.animSrc = src;
      this.srcGroups = Object.fromEntries(Object.entries(this.manifest.anims).map(([k, n]) => [k, src.animationGroups.find(g => g.name === n)]));
      return this.manifest.characters;
    })();
    return this.ready;
  }

  // Templates are cached by .glb file, not by character id: several roster
  // entries can share one model file with a different tint / height (see
  // the "tint" field in characters.json), and the file is only parsed once.
  async template(id) {
    await this.load();
    const def = this.manifest.characters.find(c => c.id === id) || this.manifest.characters[0];
    if (!this.templates.has(def.file)) {
      this.templates.set(def.file, this.#loadFile(def.file));
    }
    return { def, c: await this.templates.get(def.file) };
  }

  // A "file" may be an absolute https URL (e.g. RobotExpressive, fetched
  // from its public host at runtime — the host must send CORS headers;
  // raw.githubusercontent.com sends Access-Control-Allow-Origin: *).
  // Anything else is a local file under characters/.
  // A ".vrm" file is plain glTF 2.0 (VRM 0.x): the glTF plugin is forced
  // for it with pluginExtension, and the VRM extension block is ignored —
  // the file must NOT list VRM under "extensionsRequired" (Jimmy's does
  // not). If the file cannot be loaded (e.g. a model the user has not
  // uploaded yet, or a host that is down), fall back to the
  // animation-source body (the old X Bot mannequin) so the player still
  // gets a visible character instead of nothing — the fallback only ever
  // triggers for that file.
  async #loadFile(file) {
    const url = /^https?:\/\//.test(file) ? file : BASE + file;
    const opts = /\.vrm($|\?)/i.test(url) ? { pluginExtension: '.glb' } : undefined;
    const delays = [400, 1000, 2000];
    const ld = typeof document !== 'undefined' ? document.getElementById('loading') : null;
    const ldTimer = ld ? setTimeout(() => { ld.textContent = 'চরিত্র লোড হচ্ছে…'; ld.hidden = false; }, 250) : null;
    try {
      for (let attempt = 0; attempt <= delays.length; attempt++) {
        try {
          const c = await LoadAssetContainerAsync(url, this.scene, opts);
          for (const g of c.animationGroups) g.stop();
          console.info('[char]', file, 'clips:', c.animationGroups.map(g => `${g.name}(${(g.to - g.from).toFixed(2)}s)`));
          return c;
        } catch (e) {
          if (attempt < delays.length) { await new Promise(r => setTimeout(r, delays[attempt])); continue; }
          if (file === this.manifest.animSource) throw e;
          console.warn('character file failed after retries, using animation-source body:', file);
          return this.#loadFile(this.manifest.animSource);
        }
      }
    } finally {
      if (ldTimer) clearTimeout(ldTimer);
      if (ld && ld.textContent === 'চরিত্র লোড হচ্ছে…') ld.hidden = true;
    }
  }

  // look: a PUBG-style custom look (see look.js); built on a realistic body —
  // Michelle for women, Jimmy for men (manifest "creator" mapping) — instead
  // of the old X Bot mannequin. The mannequin is only the animation source now.
  // opts.preview: the creator preview only needs the idle clip (it
  // auto-rotates the camera; walk/run are never played there), so skip
  // retargeting them — a preview rebuild drops from ~90 ms to ~30 ms.
  // opts.isStale: a callback the creator passes so a rebuild superseded by
  // a newer tap bails out BEFORE the expensive work (instantiate / paint /
  // retarget) instead of running to completion and being thrown away — rapid
  // chip taps used to queue several ~100 ms creates back-to-back, which is
  // what made the creator feel very laggy. Returns null when stale.
  async create(id, name, look, opts = {}) {
    // The creator preview calls create() as its very first use of the lib,
    // so the manifest must be loaded BEFORE reading the creator mapping —
    // this.manifest is undefined until load() runs, and reading .creator
    // off undefined threw and left the preview as an empty disc.
    await this.load();
    if (opts.isStale && opts.isStale()) return null;
    const baseId = look ? (look.g === 1 ? (this.manifest.creator?.f || 'michelle') : (this.manifest.creator?.m || 'jimmy')) : id;
    const t0 = await this.template(baseId);
    if (opts.isStale && opts.isStale()) return null;
    const c = t0.c;
    const def = look ? { ...t0.def, id: 'custom', tint: null, height: look.g === 1 ? 1.62 : 1.74 } : t0.def;
    const inst = c.instantiateModelsToScene(n => n, true, { doNotInstantiate: true });
    const own = {};
    const CLIP_MAP = { idle: ['idle', 'stand', 'breath'], walk: ['walk', 'jog'], run: ['run', 'sprint'] };
    for (const g of inst.animationGroups) {
      g.stop();
      const gLow = (g.name || '').toLowerCase();
      let key = def.own && Object.keys(def.own).find(k => {
        const want = (def.own[k] || '').toLowerCase();
        return gLow === want || gLow.includes(want) || gLow.includes(k);
      });
      if (!key) key = Object.keys(CLIP_MAP).find(k => CLIP_MAP[k].some(w => gLow.includes(w)));
      if (key && !own[key]) own[key] = g; else g.dispose();
    }
    if (def.own) {
      for (const k of ['idle', 'walk', 'run']) if (!own[k]) console.warn(`[char ${def.id}] missing clip for "${k}"`);
    }
    const holder = new TransformNode('char_' + name, this.scene);
    const body = new TransformNode('body', this.scene);
    body.parent = holder;
    for (const r of inst.rootNodes) r.parent = body;
    const isPuci = /puciowlx/i.test(def.file || '');
    if (isPuci) {
      for (const n of body.getChildTransformNodes(false)) {
        if (n.name.startsWith('mixamorig_')) n.name = n.name.replace(/^mixamorig_/, 'mixamorig:');
      }
      for (const sk of inst.skeletons) {
        for (const b of sk.bones) if (b.name.startsWith('mixamorig_')) b.name = b.name.replace(/^mixamorig_/, 'mixamorig:');
      }
    }
    // normalise height so feet sit on y = 0
    const meshes = body.getChildMeshes(false).filter(m => m.getTotalVertices() > 0);
    for (const sk of inst.skeletons) { sk.returnToRest(); sk.prepare(true); }
    body.computeWorldMatrix(true);
    for (const r of body.getChildTransformNodes(false)) r.computeWorldMatrix(true);
    for (const sk of inst.skeletons) sk.computeAbsoluteMatrices(true);
    for (const m of meshes) { m.refreshBoundingInfo({ applySkeleton: true }); m.isPickable = false; m.alwaysSelectAsActiveMesh = true; }
    const { min, max } = body.getHierarchyBoundingVectors(true);
    const h = Math.max(0.01, max.y - min.y);
    const s = def.height / h;
    body.scaling.setAll(s);
    // Facing goes on BEFORE the retarget below on purpose: AnimatorAvatar
    // folds the body's Y-rotation into the retargeted keys (a 180° facing
    // conjugates every key), and that conjugation is what makes Jimmy's
    // legs bend forward — his skeleton faces −Z while the source faces +Z.
    body.rotation.y = def.facing || 0;
    body.position.y = -min.y * s + 0.1;
    // outfit variant: region-paint the instance's own (cloned) materials so
    // the same rig reads as a different person — realistic skin tone on the
    // skin regions, outfit colours on the clothes (see paintVariant). The
    // old whole-body "tint" survives only for the armoured Soldier entries.
    // Texture lift (see paintRegions in look.js): Michelle's baked texture
    // is dark (median texel ~0.3) and Jimmy's is a light tan (~0.8), so
    // without a lift the painted colours render muddy and dark on her and
    // warm/dark on him. One value per base file, tuned from the measured
    // texture averages — change here if the live render is still off.
    const texLevel = /michelle/i.test(def.file || '') ? 1.6 : /jimmy/i.test(def.file || '') ? 1.15 : 1;
    const tex = await loadTexel(def.file);
    // (round 5) stale-create bail-out: dispose the partially built instance
    // and return null instead of painting / retargeting / building garments
    // for a look the user has already moved on from.
    const bail = () => {
      try { holder.dispose(false, true); } catch {}
      for (const g of inst.animationGroups) { try { g.dispose(); } catch {} }
      for (const sk of inst.skeletons) { try { sk.dispose(); } catch {} }
      return null;
    };
    if (opts.isStale && opts.isStale()) return bail();
    if (look) paintBody(meshes, inst.skeletons[0], look, texLevel, tex);
    else if (def.skin || def.top || def.bot) paintVariant(meshes, inst.skeletons[0], def, texLevel, tex);
    else if (def.tint) {
      const tint = Color3.FromHexString(def.tint);
      for (const m of meshes) {
        const mat = m.material; if (!mat) continue;
        if (mat.albedoColor !== undefined) mat.albedoColor = tint.clone();
        else if (mat.diffuseColor !== undefined) mat.diffuseColor = tint.clone();
      }
    }
    // retarget the shared animation set
    if (opts.isStale && opts.isStale()) return bail();
    const avatar = new AnimatorAvatar('av_' + name, inst.rootNodes[0], false, false);
    avatar.showWarnings = false;
    const anims = {};
    for (const [k, g] of Object.entries(own)) {
      g.enableBlending = true;
      g.blendingSpeed = 0.08;
      g.loopAnimation = true;
      g.weight = 0;
      g.play(true);
      anims[k] = g;
    }
    const retargeted = [];
    const nodeMap = new Map();
    for (const n of body.getChildTransformNodes(false)) {
      nodeMap.set(n.name, n);
      const short = n.name.replace(/^.*[:_]/, '');
      if (short && !nodeMap.has(short)) nodeMap.set(short, n);
    }
    const srcMap = new Map();
    for (const n of this.animSrc.rootNodes[0].getChildTransformNodes(false)) srcMap.set(n.name, n);
    const worldRestQ = (node, stopAt) => {
      let q = (node.rotationQuaternion ? node.rotationQuaternion.clone() : Quaternion.FromEulerVector(node.rotation));
      for (let p = node.parent; p && p !== stopAt; p = p.parent) {
        const pq = p.rotationQuaternion ? p.rotationQuaternion : Quaternion.FromEulerVector(p.rotation);
        q = pq.multiply(q);
      }
      return q;
    };
    for (const [k, g] of Object.entries(this.srcGroups)) {
      if (!g || anims[k] || def.own || k === 'crouch') continue;
      if (opts.preview && k !== 'idle') continue;
      let a = isPuci ? null : avatar.retargetAnimationGroup(g, { animationGroupName: `${k}_${name}`, fixRootPosition: false, fixGroundReference: false });
      if (!a || !a.targetedAnimations.length) {
        if (a) a.dispose();
        a = new AnimationGroup(`${k}_${name}`, this.scene);
        for (const ta of g.targetedAnimations) {
          if (ta.animation.targetProperty !== 'rotationQuaternion') continue;
          const bName = ta.target?.name;
          const shortName = bName && bName.replace(/^.*[:_]/, '');
          const tgt = (bName && nodeMap.get(bName)) || (shortName && nodeMap.get(shortName));
          const src = bName && srcMap.get(bName);
          if (!tgt || !src) continue;
          const L_tgt0 = (tgt.rotationQuaternion ? tgt.rotationQuaternion : Quaternion.FromEulerVector(tgt.rotation)).clone();
          const L_src0 = (src.rotationQuaternion ? src.rotationQuaternion : Quaternion.FromEulerVector(src.rotation)).clone();
          const invL_src0 = Quaternion.Inverse(L_src0);
          const W_src0 = worldRestQ(src, null);
          const W_tgt0 = worldRestQ(tgt, body);
          const C = Quaternion.Inverse(W_tgt0).multiply(W_src0);
          const invC = Quaternion.Inverse(C);
          const anim = ta.animation.clone();
          for (const key of anim.getKeys()) {
            const dL = invL_src0.multiply(key.value);
            key.value = L_tgt0.multiply(C.multiply(dL).multiply(invC));
          }
          a.addTargetedAnimation(anim, tgt);
        }
      }
      // strip the identity scaling keys BEFORE play (see stripScaleKeys):
      // a playing group has already built its animatables, so stripping
      // after play would leave the scale keys running.
      stripScaleKeys([a]);
      a.loopAnimation = true; a.weight = 0; a.play(true);
      anims[k] = a; retargeted.push(a);
    }
    // Jimmy's rig mirrors the source's arm/toe bones (see mirrorFlippedKeys);
    // without this his arms point straight up in every animation.
    if (retargeted.length && inst.skeletons[0] && this.animSrc.skeletons[0]) {
      mirrorFlippedKeys(this.animSrc.skeletons[0], inst.skeletons[0], retargeted, body.rotation.y);
    }
    // The mirror test accounts for the facing (see mirrorFlippedKeys), so
    // the two do not double-apply.
    const find = suffix => body.getChildTransformNodes(false).find(n => n.name.endsWith(':' + suffix) || n.name.endsWith('_' + suffix) || n.name === suffix);
    const bones = {
      spine: find('Spine'), spine1: find('Spine1'),
      lUp: find('LeftUpLeg'), lLeg: find('LeftLeg'), lFoot: find('LeftFoot'),
      rUp: find('RightUpLeg'), rLeg: find('RightLeg'), rFoot: find('RightFoot'),
      lArm: find('LeftArm'), lFA: find('LeftForeArm'),
      rArm: find('RightArm'), rFA: find('RightForeArm'),
    };
    const ci = new CharacterInstance(this.scene, holder, meshes, anims, def, body, bones);
    // (round 5) the repaint path needs the paint inputs and the body meshes
    // (attachFollowers appends the accessory meshes to this.meshes later,
    // and paintBody must only see the skinned body meshes).
    ci._skeleton = inst.skeletons[0];
    ci._texLevel = texLevel;
    ci._tex = tex;
    if (look) {
      const head = find('Head'), headTop = find('HeadTop_End'), hips = find('Hips');
      // face shape (look.face): the base models have one baked face each, so
      // the choice is the head's proportions — a Head-bone scale reads as a
      // different face (PUBG's face grid), and each option also gets its own
      // brow shape (see buildHead). Applied before the followers are built,
      // so the hair follows the new head shape. The retargeted groups'
      // scaling keys are stripped (see stripScaleKeys), so the animation
      // never overwrites the scale.
      if (head) {
        // Deltas are large on purpose (14–24%): the old 8–10% was invisible
        // at a glance. A head ~0.17 m wide changes by ~3–4 cm per option —
        // obvious, but still within a human range, not deformed.
        const FACE_SCALE = [[1, 1, 1], [1.12, 0.94, 1.06], [0.90, 1.12, 0.95], [1.15, 0.97, 1.08]][look.face || 0] || [1, 1, 1];
        head.scaling.set(FACE_SCALE[0], FACE_SCALE[1], FACE_SCALE[2]);
      }
      if (look.g === 1) { const chest = find('Spine2'); if (chest) chest.scaling.x *= 0.9; }
      // Slim legs (round 4): the base models' thighs are wide, straight
      // tubes, so bare legs in shorts still read as baggy pants (the user
      // kept seeing "pant" below the shorts). Thin the leg bones' cross-
      // section (X/Z only — the length and joint positions are untouched,
      // and the child Leg/Foot inherit it, so the whole leg thins
      // uniformly). The retargeted groups' scaling keys are stripped, so
      // the animation never overwrites the scale (same mechanism as the
      // face shape above).
      if (!isPuci) for (const leg of [bones.lUp, bones.rUp]) if (leg) { leg.scaling.x *= 0.7; leg.scaling.z *= 0.7; }
      // The Head bone the skinning uses is a different object from the
      // TransformNode above — Skeleton.prepare() copies the node's scale
      // into the bone, but only when it runs (once per frame in the game).
      // Sync it now so the face shape is already right in the first frame
      // (and in any headless check that reads the bone matrices).
      for (const sk of inst.skeletons) sk.prepare(true);
      body.computeWorldMatrix(true);
      for (const n of body.getChildTransformNodes(false)) n.computeWorldMatrix(true);
      const dist = (a, b) => (a && b ? Vector3.Distance(a.getAbsolutePosition(), b.getAbsolutePosition()) : 0);
      const legLen = (dist(bones.lUp, bones.lLeg) + dist(bones.lLeg, bones.lFoot)) || 0.85;
      const hipW = dist(bones.lUp, bones.rUp) || 0.18;
      const fh = new BoneFollower(this.scene, head, holder), fp = new BoneFollower(this.scene, hips, holder);
      const spine1 = find('Spine1') || find('Spine');
      const fs = new BoneFollower(this.scene, spine1, holder);
      // head scale measured from the model's own face (round 3): the old
      // single H = def.height + 0.1 - headY, divided by 0.21, inflated the
      // hair 43% (Michelle) to 116% (Jimmy) in width.
      buildHead(this.scene, fh.node, look, isPuci ? { x: 1, y: 1, z: 1 } : measureHead(meshes, inst.skeletons[0]), isPuci);
      if (!isPuci) {
        fh.update();
        const headMesh = meshes.find(m => m._headData);
        let eyes = headMesh ? measureEyeCentres(headMesh, fh.node, tex) : null;
        if (!eyes) eyes = { left: { x: -0.032, y: 0.117, z: 0.117 }, right: { x: 0.032, y: 0.117, z: 0.117 } };
        buildEyes(this.scene, fh.node, eyes);
      }
      buildHips(this.scene, fp.node, look, legLen, hipW);
      // the upper garment is a fitted shell on the spine (see buildTorso):
      // it covers the torso, so a panjabi / kameez reads as one garment
      // instead of bare skin above a tube.
      if (!(isPuci && look.g === 1 && look.top === 4)) buildTorso(this.scene, fs.node, look, hipW, def.height / 1.74);
      // sleeves (round 8): t-shirt = short sleeves, shirt / panjabi =
      // long sleeves, on the arm followers. The kameez keeps its painted
      // sleeves (it is verified as-is); the vest / bra / bare chest are
      // sleeveless.
      const followers = [fh, fp, fs];
      const isF = look.g === 1;
      const shortSleeve = (isF && look.top === 1) || (!isF && look.top === 0);
      const longSleeve = (isF && look.top === 2) || (!isF && (look.top === 1 || look.top === 2));
      if ((shortSleeve || longSleeve) && bones.lArm && bones.rArm) {
        const flArm = new BoneFollower(this.scene, bones.lArm, holder);
        const frArm = new BoneFollower(this.scene, bones.rArm, holder);
        let flFA = null, frFA = null;
        if (longSleeve && bones.lFA && bones.rFA) {
          flFA = new BoneFollower(this.scene, bones.lFA, holder);
          frFA = new BoneFollower(this.scene, bones.rFA, holder);
        }
        buildSleeves(this.scene, flArm.node, frArm.node, flFA && flFA.node, frFA && frFA.node, look, longSleeve);
        followers.push(flArm, frArm);
        if (flFA) followers.push(flFA, frFA);
      }
      if (!isPuci && isF && look.bot === 5 && bones.lUp && bones.rUp) {
        const flUp = new BoneFollower(this.scene, bones.lUp, holder);
        const frUp = new BoneFollower(this.scene, bones.rUp, holder);
        buildUnderwear(this.scene, fp.node, flUp.node, frUp.node, look, legLen);
        followers.push(flUp, frUp);
      } else if (!isPuci && ((!isF && look.bot === 1) || (isF && look.bot === 4)) && bones.lUp && bones.rUp) {
        const flUp = new BoneFollower(this.scene, bones.lUp, holder);
        const frUp = new BoneFollower(this.scene, bones.rUp, holder);
        buildWaistband(this.scene, fp.node, look, legLen);
        buildShorts(this.scene, flUp.node, frUp.node, look, legLen, { cx: [0, 0.005, 0.012], cz: [0, 0.005, 0.005] });
        followers.push(flUp, frUp);
      } else if (((isF && (look.bot === 0 || look.bot === 1)) || (!isF && look.bot === 3)) && bones.lUp && bones.rUp && bones.lLeg && bones.rLeg) {
        // jeans (F bot 1, M bot 3) fitted tubes; salwar (F bot 0) loose
        // tubes — see buildLegTubes. Pants (M bot 0) stays painted.
        const flUp = new BoneFollower(this.scene, bones.lUp, holder);
        const frUp = new BoneFollower(this.scene, bones.rUp, holder);
        const flLow = new BoneFollower(this.scene, bones.lLeg, holder);
        const frLow = new BoneFollower(this.scene, bones.rLeg, holder);
        buildWaistband(this.scene, fp.node, look, legLen);
        buildLegTubes(this.scene, flUp.node, frUp.node, flLow.node, frLow.node, look, legLen, isF && look.bot === 0);
        followers.push(flUp, frUp, flLow, frLow);
      }
      // shoes (round 8): real shoe meshes on the foot followers, so the
      // foot does not read as a bare foot in a sock with individual toes.
      if (bones.lFoot && bones.rFoot) {
        const flFoot = new BoneFollower(this.scene, bones.lFoot, holder);
        const frFoot = new BoneFollower(this.scene, bones.rFoot, holder);
        buildShoes(this.scene, flFoot.node, frFoot.node, look);
        followers.push(flFoot, frFoot);
      }
      ci.attachFollowers(followers, body);
    }
    return ci;
  }
}

// rotate a bone about a world-space axis, applied on top of the current (animated) pose
const _m = new Matrix(), _q = new Quaternion();
const _td = new Vector3();
// Hip swing of one leg, measured from the thigh direction (hip -> knee) in
// world space: +ve when the thigh points forward of straight down, -ve
// when it points back. Used by the stride amplification (round 8).
function thighSwing(hip, knee, fwd) {
  if (!hip || !knee) return 0;
  knee.getAbsolutePosition().subtractToRef(hip.getAbsolutePosition(), _td);
  if (_td.lengthSquared() < 1e-8) return 0;
  _td.normalize();
  return Math.atan2(Vector3.Dot(_td, fwd), -_td.y);
}
function bendWorld(node, axisWorld, angle) {
  if (!node || !node.parent) return;
  const pm = node.parent.getWorldMatrix();
  pm.invertToRef(_m);
  const ax = Vector3.TransformNormal(axisWorld, _m).normalize();
  const sign = pm.determinant() < 0 ? -1 : 1; // glTF roots are mirrored
  Quaternion.RotationAxisToRef(ax, angle * sign, _q);
  if (!node.rotationQuaternion) node.rotationQuaternion = Quaternion.FromEulerVector(node.rotation);
  _q.multiplyToRef(node.rotationQuaternion, node.rotationQuaternion);
  node.computeWorldMatrix(true);
}

export class CharacterInstance {
  // catch slow-mo (see main.js): while a catch the local player is involved
  // in is fresh, character animations run at this fraction of real time.
  // Visual only — movement, snapshots and the server tick are untouched.
  static timeScale = 1;

  constructor(scene, holder, meshes, anims, def, body, bones) {
    this.scene = scene; this.root = holder; this.meshes = meshes; this.anims = anims; this.def = def;
    // the skinned body meshes only (attachFollowers appends the accessory
    // meshes to this.meshes later; paintBody must only see the body).
    this.bodyMeshes = meshes.slice();
    this.body = body; this.bones = bones || {}; this.baseY = body ? body.position.y : 0;
    this.crouchW = 0;
    this.kickT = -1; this.stumbleT = -1; // one-shot catch animation timers (-1 = idle)
    this.trembleL = 0; // fear tremble level 0..1, set every frame (0 = steady)
    this.detailFar = false; // LOD: far away, creator accessories are hidden (see setDetail)
    // leg lengths (rest pose) for the hip drop
    const len = (a, b) => (a && b ? Vector3.Distance(a.getAbsolutePosition(), b.getAbsolutePosition()) : 0.42);
    this.thigh = len(this.bones.lUp, this.bones.lLeg) || 0.42;
    this.shin = len(this.bones.lLeg, this.bones.lFoot) || 0.42;
    this.followers = [];
    this.afterAnim = scene.onAfterAnimationsObservable.add(() => { this.#applyProcedural(); this.updateFollowers(); });
    this.weights = Object.fromEntries(Object.keys(anims).map(k => [k, k === 'idle' ? 1 : 0]));
    if (anims.idle) anims.idle.weight = 1;
    this.role = null;
    // ground ring that marks hunters (subtle)
    this.ring = MeshBuilder.CreateTorus('ring', { diameter: 0.95, thickness: 0.035, tessellation: 32 }, scene);
    const rm = new StandardMaterial('ringm', scene);
    rm.emissiveColor = new Color3(1, 0.2, 0.15); rm.disableLighting = true; rm.alpha = 0.42;
    this.ring.material = rm; this.ring.parent = holder; this.ring.position.y = 0.17; this.ring.isPickable = false; this.ring.setEnabled(false);
  }

  // Re-paint the body and re-colour the accessories in place (round 5, lag
  // fix): a colour-only look change (tc / bc / skin / hc / shoe) is ~5 ms
  // instead of a full rebuild (~50–120 ms of instantiate + retarget +
  // garment building on the main thread). Returns false if the instance
  // cannot be repainted (the caller falls back to a full rebuild).
  repaint(look) {
    if (!look || !this.bodyMeshes || !this._skeleton) return false;
    try {
      paintBody(this.bodyMeshes, this._skeleton, look, this._texLevel || 1, this._tex || null);
      recolorAccessories(this.followers, look);
      return true;
    } catch { return false; }
  }

  setRole(role) {
    if (role === this.role) return;
    this.role = role;
    const hunter = role === 'hunter';
    for (const m of this.meshes) {
      const mat = m.material; if (!mat) continue;
      if (mat.emissiveColor) mat.emissiveColor = hunter ? new Color3(0.12, 0.01, 0.0) : Color3.Black();
    }
    this.ring.setEnabled(hunter);
  }

  // state from movement: speed m/s, crouch bool
  animate(speed, crouch, dt) {
    dt = Math.min(0.1, dt) * CharacterInstance.timeScale; // clamp dt & stretch during catch slow-mo
    this._lastSpeed = speed;
    let target = speed < 0.1 ? 'idle' : speed < 4.2 ? 'walk' : 'run';
    if (!this.anims[target]) target = 'idle';
    this.animState = crouch ? `crouch-${target}` : target;
    if (!Object.keys(this.anims).length) {
      // Procedural fallback if a model has zero usable clips (never stay in T-pose)
      this._procT = (this._procT || 0) + dt * (speed < 0.1 ? 2.2 : 4 + speed * 1.5);
      const sw = speed < 0.1 ? 0.03 : Math.min(0.65, speed * 0.1);
      const s = Math.sin(this._procT) * sw;
      if (this.bones.lUp) this.bones.lUp.rotation.x = s;
      if (this.bones.rUp) this.bones.rUp.rotation.x = -s;
      if (this.bones.lArm) this.bones.lArm.rotation.x = -s * 0.7;
      if (this.bones.rArm) this.bones.rArm.rotation.x = s * 0.7;
      this.crouchW += ((crouch ? 1 : 0) - this.crouchW) * Math.min(1, dt * 10);
      return;
    }
    const k = Math.min(1, dt * 8);
    // crouch-walking blends walk with idle for short, careful steps
    const want = n => (crouch && target === 'walk') ? (n === 'walk' ? 0.55 : n === 'idle' ? 0.45 : 0) : (n === target ? 1 : 0);
    for (const [n, a] of Object.entries(this.anims)) {
      const w = this.weights[n] + (want(n) - this.weights[n]) * k;
      this.weights[n] = w; a.weight = w;
    }
    // Foot planting (round 8): the walk/run clips are in-place Mixamo cycles
    // whose stride is short for the game speeds, so the old references made
    // the feet skid forward across the ground instead of planting — the
    // character ice-skated (measured in real WebGL, female, game path:
    // walk 3.5 m/s slid +2.3 m/s, run 6 m/s +2.1 m/s, sprint 8.5 m/s
    // +3.8 m/s). Two halves: (a) the cadence below, so a planted foot stays
    // still on the ground — walk stride 0.66 m over a ~0.5 stance fraction
    // of the 1.933 s clip, run stride 0.71 m over a ~0.3 stance fraction of
    // the 1.4 s clip; (b) the stride amplification in #applyProcedural,
    // which lengthens the hip swing so the stride grows toward the ground
    // speed (cadence alone would need an absurd 6-7x playback). The caps
    // cover the fastest game speeds (walk 4.2, sprint 8.5). Models with
    // their own clips (soldier, robot) keep the old references — their
    // clips were never measured.
    const walkRef = this.def.own ? 2.0 : 1.13;
    // crouch-walking: shorter, slower steps
    if (this.anims.walk) this.anims.walk.speedRatio = Math.max(0.5, Math.min(3.2, speed / (crouch ? walkRef * 0.8 : walkRef)));
    if (this.anims.run) this.anims.run.speedRatio = Math.max(0.7, Math.min(3.3, speed / (this.def.own ? 5.5 : 2.6)));
    // Stride amplification (round 8, applied in #applyProcedural): ramps
    // in with speed so a slow stroll keeps its natural short stride; none
    // while crouching (short careful steps) or idle. Walk 1.5x and run
    // 1.7x are the measured balance: the Mixamo clip's right leg swings
    // further back than the left, so more amp over-corrects the right foot
    // (it skids backwards) while less leaves the left foot sliding fwd.
    // Michelle only: the same bend SHRINKS Jimmy's stride (his VRM
    // skeleton is mirrored, so the world-frame bend lands the wrong way;
    // measured 0.50 m -> 0.30 m, slide +3.9). Jimmy keeps the cadence
    // retune below, which is model-agnostic and helps him on its own.
    const ampT = Math.max(0, Math.min(1, (speed - 1.2) / 2.0));
    const isMichelle = /michelle/i.test(this.def.file || '');
    this._strideAmp = isMichelle && !crouch && target === 'walk' ? 1 + 0.5 * ampT : isMichelle && !crouch && target === 'run' ? 1 + 0.7 * ampT : 1;
    this.crouchW += ((crouch ? 1 : 0) - this.crouchW) * Math.min(1, dt * 10);
  }

  // one-shot catch animation (~0.9s): the Hunter kicks, the caught player
  // stumbles. Timers run in the after-animations hook (not in animate()), so
  // the kick still plays for a player whose snapshots have stopped, e.g. an
  // eliminated victim. The Mixamo models have no kick clip, so this is
  // procedural — the same bone-bending the crouch uses, layered over the
  // current animation. Visual only: it never changes roles, speed or rules.
  kick() { this.kickT = 0; }
  stumble() { this.stumbleT = 0; }
  // LOD for distant players: hide the creator accessories (hair, beard, hats,
  // panjabi / lungi / skirt meshes) that follow the head and hip bones, so a
  // far-away character costs less to draw. The body and its animations keep
  // playing; coming closer restores the accessories. Cheap on phones.
  setDetail(far) {
    if (this.detailFar === far) return;
    this.detailFar = far;
    for (const f of this.followers) f.node.setEnabled(!far);
  }

  // fear tremble: continuous level, driven by the heartbeat (see main.js).
  // Unlike the one-shot kick/stumble it is set every frame, so it stops
  // the instant the Hunter moves away or the role changes.
  tremble(v) { this.trembleL = v; }

  // procedural poses layered over the current animation: crouch (bend knees,
  // lower hips, lean forward), Hunter kick (right leg swings forward/up) and
  // victim stumble (torso lurches forward with a small hop). Every assignment
  // below is absolute each frame, so each effect eases back to neutral alone.
  #applyProcedural() {
    const w = this.crouchW, b = this.bones;
    if (!this.body) return;
    // catch slow-mo stretches the one-shot kick/stumble timers too, so the
    // kick plays in slow motion for ~0.4 s after a catch.
    const dt = Math.min(0.05, this.scene.getEngine().getDeltaTime() / 1000) * CharacterInstance.timeScale;
    if (this.kickT >= 0) { this.kickT += dt; if (this.kickT > 0.9) this.kickT = -1; }
    if (this.stumbleT >= 0) { this.stumbleT += dt; if (this.stumbleT > 0.9) this.stumbleT = -1; }
    const kEnv = this.kickT < 0 ? 0 : Math.sin(Math.PI * Math.min(1, this.kickT / 0.9));
    const sEnv = this.stumbleT < 0 ? 0 : Math.sin(Math.PI * Math.min(1, this.stumbleT / 0.9));
    const tr = this.trembleL;
    const amp = this._strideAmp || 1;
    this.root.computeWorldMatrix(true);
    const right = Vector3.TransformNormal(Vector3.Right(), this.root.getWorldMatrix()).normalize();
    const lowerArm = (arm, fa, sideSign) => {
      if (!arm || !fa) return;
      fa.getAbsolutePosition().subtractToRef(arm.getAbsolutePosition(), _td);
      if (_td.lengthSquared() < 1e-8) return;
      _td.normalize();
      if (_td.y <= -0.45) return; // already hanging naturally down
      const target = right.scale(sideSign * 0.22).add(new Vector3(0, -0.975, 0)).normalize();
      const axis = Vector3.Cross(_td, target);
      if (axis.lengthSquared() < 1e-8) return;
      const dot = Math.max(-1, Math.min(1, Vector3.Dot(_td, target)));
      bendWorld(arm, axis.normalize(), Math.acos(dot));
    };
    const idleBreath = (this._lastSpeed || 0) < 0.1 && w < 0.01 && kEnv === 0 && sEnv === 0 && tr < 0.01;
    if (w < 0.01 && kEnv === 0 && sEnv === 0 && tr < 0.01 && amp <= 1.01) {
      this.body.position.y = this.baseY; this.body.position.x = 0; this.body.position.z = 0;
      this.body.computeWorldMatrix(true);
      for (const n of this.body.getChildTransformNodes(false)) n.computeWorldMatrix(true);
      if (idleBreath && b.spine) {
        bendWorld(b.spine, right, Math.sin(performance.now() * 0.0022) * 0.014);
      }
      lowerArm(b.lArm, b.lFA, -1); lowerArm(b.rArm, b.rFA, 1);
      return;
    }
    const a = 0.95 * w;            // thigh forward (~55 degrees)
    const kb = 1.65 * w;           // knee bend (~95 degrees)
    const lean = 0.5 * w;          // torso lean forward
    // hips: crouch drops them, the kick/stumble add a small hop
    this.body.position.y = this.baseY - (this.thigh * (1 - Math.cos(a)) + this.shin * (1 - Math.cos(kb - a)))
      + 0.06 * kEnv + 0.12 * sEnv;
    // victim lurches forward (local +z is the facing direction)
    this.body.position.z = 0.22 * sEnv;
    // fear tremble: fast tiny shiver, stronger the closer the Hunter is.
    // Position and spine bends are absolute each frame, so it stops cleanly.
    const tt = performance.now() / 1000;
    this.body.position.x = tr > 0.01 ? Math.sin(tt * 31) * 0.012 * tr : 0;
    this.body.computeWorldMatrix(true);
    for (const n of this.body.getChildTransformNodes(false)) n.computeWorldMatrix(true);
    lowerArm(b.lArm, b.lFA, -1); lowerArm(b.rArm, b.rFA, 1);
    if (amp > 1.01 && b.lUp && b.rUp && b.lLeg && b.rLeg) {
      const fwd = Vector3.TransformNormal(Vector3.Forward(), this.root.getWorldMatrix()).normalize();
      const swL = thighSwing(b.lUp, b.lLeg, fwd);
      const swR = thighSwing(b.rUp, b.rLeg, fwd);
      bendWorld(b.lUp, right, -swL * (amp - 1));
      bendWorld(b.rUp, right, -swR * (amp - 1));
    }
    if (w >= 0.01) {
      bendWorld(b.lUp, right, -a); bendWorld(b.lLeg, right, kb);
      bendWorld(b.rUp, right, -a); bendWorld(b.rLeg, right, kb);
      // keep feet flat
      bendWorld(b.lFoot, right, -(kb - a)); bendWorld(b.rFoot, right, -(kb - a));
    }
    if (kEnv > 0) {
      // Hunter's kick: right thigh swings forward/up, knee mostly straight,
      // toe points down — a playful kick to the caught player's backside.
      bendWorld(b.rUp, right, -1.05 * kEnv); bendWorld(b.rLeg, right, 0.55 * kEnv);
      bendWorld(b.rFoot, right, 0.5 * kEnv);
    }
    bendWorld(b.spine, right, lean * 0.6 + 0.22 * kEnv + 0.5 * sEnv);
    bendWorld(b.spine1, right, lean * 0.4 + 0.12 * kEnv + 0.3 * sEnv);
    if (tr > 0.01) {
      bendWorld(b.spine, right, Math.sin(tt * 27) * 0.03 * tr);
      bendWorld(b.spine1, right, Math.sin(tt * 33 + 1) * 0.02 * tr);
    }
  }

  attachFollowers(list, body) {
    this.followers = list;
    // accessory meshes take part in role tinting
    for (const f of list) for (const m of f.node.getChildMeshes(false)) this.meshes.push(m);
    // ancestors of each followed bone, top-down, so their world matrices can be refreshed in order
    for (const f of list) { const chain = []; let n = f.bone; while (n && n !== body.parent) { chain.unshift(n); n = n.parent; } f.chain = chain; }
  }

  // also called right after the avatar is moved for the frame, so accessories never lag behind
  updateFollowers() {
    if (!this.followers.length) return;
    const on = this.root.isEnabled() && !this.detailFar;
    for (const f of this.followers) {
      f.node.setEnabled(on);
      if (!on) continue;
      if (this.root.parent) this.root.parent.computeWorldMatrix(true);
      this.root.computeWorldMatrix(true);
      for (const n of f.chain) n.computeWorldMatrix(true);
      f.update();
    }
  }

  dispose() {
    for (const f of this.followers) f.dispose();
    this.scene.onAfterAnimationsObservable.remove(this.afterAnim);
    for (const a of Object.values(this.anims)) a.dispose();
    this.root.dispose(false, true);
  }
}
export { Vector3 };
