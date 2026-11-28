// Player characters: simple low-poly figures with a walk cycle, role colours and team name tags.
import {
  MeshBuilder, StandardMaterial, Color3, TransformNode, DynamicTexture, Mesh, Vector3,
} from '@babylonjs/core';

const HIDER_COLS = ['#2f9bd6', '#38b2a3', '#5a7fe0', '#2bb673', '#8a6fe0', '#e0a82f', '#3fa7c9', '#6fbf4a'];
const HUNTER_COL = '#d8342c';

function mat(scene, hex, emissive = 0) {
  const m = new StandardMaterial('m' + hex + emissive, scene);
  const c = Color3.FromHexString(hex);
  m.diffuseColor = c; m.specularColor = new Color3(0.1, 0.1, 0.1);
  m.emissiveColor = c.scale(emissive);
  return m;
}

export class Avatar {
  constructor(scene, id, name) {
    this.scene = scene; this.id = id; this.name = name;
    this.root = new TransformNode('p' + id, scene);
    const skin = mat(scene, '#c99a74');
    this.body = MeshBuilder.CreateCapsule('b', { height: 1.05, radius: 0.27, tessellation: 8 }, scene);
    this.body.position.y = 1.05; this.body.parent = this.root;
    this.head = MeshBuilder.CreateSphere('h', { diameter: 0.36, segments: 6 }, scene);
    this.head.position.y = 1.72; this.head.parent = this.root; this.head.material = skin;
    this.legs = [-0.12, 0.12].map(x => {
      const pivot = new TransformNode('lp', scene); pivot.parent = this.root; pivot.position.set(x, 0.62, 0);
      const leg = MeshBuilder.CreateBox('l', { width: 0.16, height: 0.62, depth: 0.18 }, scene);
      leg.position.y = -0.31; leg.parent = pivot; leg.material = mat(scene, '#2c3440');
      return pivot;
    });
    this.arms = [-0.34, 0.34].map(x => {
      const pivot = new TransformNode('ap', scene); pivot.parent = this.root; pivot.position.set(x, 1.38, 0);
      const arm = MeshBuilder.CreateBox('a', { width: 0.12, height: 0.58, depth: 0.14 }, scene);
      arm.position.y = -0.29; arm.parent = pivot; this.armMeshes = (this.armMeshes || []).concat(arm);
      return pivot;
    });
    for (const m of this.root.getChildMeshes()) m.isPickable = false;
    this.tag = null;
    this.role = null;
    this.phase = 0;
    this.buf = [];
    this.setRole('hider');
  }

  setRole(role) {
    if (role === this.role) return;
    this.role = role;
    const m = role === 'hunter' ? mat(this.scene, HUNTER_COL, 0.35) : mat(this.scene, HIDER_COLS[this.id % HIDER_COLS.length]);
    this.body.material = m;
    for (const a of this.armMeshes) a.material = m;
  }

  showTag(on) {
    if (on && !this.tag) {
      const dt = new DynamicTexture('dt' + this.id, { width: 256, height: 64 }, this.scene, true);
      dt.hasAlpha = true;
      const ctx = dt.getContext();
      ctx.clearRect(0, 0, 256, 64);
      ctx.font = '600 34px "Anek Bangla", "Hind Siliguri", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(0,0,0,.65)'; ctx.strokeText(this.name, 128, 32);
      ctx.fillStyle = '#fff'; ctx.fillText(this.name, 128, 32);
      dt.update();
      const plane = MeshBuilder.CreatePlane('tag', { width: 1.4, height: 0.35 }, this.scene);
      const pm = new StandardMaterial('tm' + this.id, this.scene);
      pm.diffuseTexture = dt; pm.emissiveColor = Color3.White(); pm.disableLighting = true; pm.useAlphaFromDiffuseTexture = true; pm.backFaceCulling = false;
      plane.material = pm; plane.parent = this.root; plane.position.y = 2.2; plane.billboardMode = Mesh.BILLBOARDMODE_ALL; plane.isPickable = false;
      this.tag = plane;
    }
    if (this.tag) this.tag.setEnabled(on);
  }

  // Animate from a world position/yaw; speed in m/s drives the walk cycle.
  pose(x, y, z, yaw, crouch, speed, dt) {
    this.root.position.set(x, y, z);
    this.root.rotation.y = yaw;
    const k = crouch ? 0.68 : 1;
    this.root.scaling.y += (k - this.root.scaling.y) * Math.min(1, dt * 12);
    const amp = Math.min(0.9, speed * 0.13);
    this.phase += dt * (4 + speed * 1.6);
    const s = Math.sin(this.phase) * amp;
    this.legs[0].rotation.x = s; this.legs[1].rotation.x = -s;
    this.arms[0].rotation.x = -s * 0.8; this.arms[1].rotation.x = s * 0.8;
  }

  setVisible(v) { this.root.setEnabled(v); }
  dispose() { this.root.dispose(false, true); }
}

// Expanding ring used for capture / infection feedback (non-blocking).
export function burst(scene, x, z, hex) {
  const ring = MeshBuilder.CreateTorus('burst', { diameter: 1, thickness: 0.12, tessellation: 32 }, scene);
  const m = new StandardMaterial('bm', scene);
  m.emissiveColor = Color3.FromHexString(hex); m.disableLighting = true; m.alpha = 0.9;
  ring.material = m; ring.position.set(x, 0.3, z); ring.isPickable = false;
  let t = 0;
  const obs = scene.onBeforeRenderObservable.add(() => {
    t += scene.getEngine().getDeltaTime() / 1000;
    const s = 1 + t * 10; ring.scaling.set(s, 1, s); m.alpha = Math.max(0, 0.9 - t * 1.5);
    if (t > 0.6) { scene.onBeforeRenderObservable.remove(obs); ring.dispose(); m.dispose(); }
  });
}

export { Vector3 };

// soft round contact shadow under each character (cheap and always grounded)
let blobMat = null;
function blobShadow(scene, parent) {
  if (!blobMat || blobMat.getScene() !== scene) {
    const tex = new DynamicTexture('blobtex', { width: 128, height: 128 }, scene, false);
    const g = tex.getContext(), grd = g.createRadialGradient(64, 64, 4, 64, 64, 62);
    grd.addColorStop(0, 'rgba(0,0,0,0.55)'); grd.addColorStop(0.55, 'rgba(0,0,0,0.28)'); grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.clearRect(0, 0, 128, 128); g.fillStyle = grd; g.fillRect(0, 0, 128, 128); tex.hasAlpha = true; tex.update();
    blobMat = new StandardMaterial('blobm', scene);
    blobMat.diffuseTexture = tex; blobMat.useAlphaFromDiffuseTexture = true; blobMat.disableLighting = true;
    blobMat.emissiveColor = Color3.Black(); blobMat.zOffset = -2; blobMat.backFaceCulling = false;
  }
  const p = MeshBuilder.CreateGround('blob', { width: 1.25, height: 1.25 }, scene);
  p.material = blobMat; p.parent = parent; p.position.y = 0.145; p.isPickable = false;
  return p;
}

// Realistic character from the CharacterLib, loaded asynchronously; same interface as Avatar.
export class PlayerAvatar {
  constructor(scene, lib, id, name, charId) {
    this.scene = scene; this.id = id; this.name = name; this.char = charId;
    this.root = new TransformNode('pa' + id, scene);
    this.role = 'hider'; this.inst = null; this.tag = null; this.buf = []; this.dead = false;
    this.shadow = blobShadow(scene, this.root);
    // charId is either a roster id or a custom look object (character creator)
    const look = charId && typeof charId === 'object' ? charId : null;
    lib.create(look ? 'xbot' : charId, `${id}_${Math.random().toString(36).slice(2, 7)}`, look).then(inst => {
      if (this.dead) { inst.dispose(); return; }
      inst.root.parent = this.root; this.inst = inst; inst.setRole(this.role);
      if (this._detailFar) inst.setDetail(true);
    }).catch(e => console.warn('character load failed', e));
  }
  setRole(role) { this.role = role; if (this.inst) this.inst.setRole(role); }
  // LOD (see CharacterInstance.setDetail): the model may still be loading,
  // so remember the wanted level and apply it once the instance arrives.
  setDetail(far) { this._detailFar = far; if (this.inst) this.inst.setDetail(far); }
  // one-shot catch animation (see CharacterInstance): Hunter kicks, victim
  // stumbles. No-op until the character model has finished loading.
  kick() { if (this.inst) this.inst.kick(); }
  stumble() { if (this.inst) this.inst.stumble(); }
  // fear tremble (see CharacterInstance): continuous level 0..1, set every
  // frame from the heartbeat level. No-op until the model has loaded.
  tremble(v) { if (this.inst) this.inst.tremble(v); }
  showTag(on) { Avatar.prototype.showTag.call(this, on); }
  pose(x, y, z, yaw, crouch, speed, dt) {
    this.root.position.set(x, y, z);
    this.root.rotation.y = yaw;
    if (this.shadow) { this.shadow.position.y = 0.145 - y; const s = Math.max(0.5, 1 - y * 0.25); this.shadow.scaling.set(s, 1, s); }
    if (this.inst) { this.inst.animate(speed, crouch, dt); this.inst.updateFollowers(); }
  }
  setVisible(v) { this.root.setEnabled(v); }
  dispose() { this.dead = true; if (this.inst) this.inst.dispose(); this.root.dispose(false, true); }
}
