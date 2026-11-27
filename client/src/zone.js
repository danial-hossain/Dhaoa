// Safe-zone visuals: a translucent blue wall for the current zone, a white ground ring for the next one.
import { MeshBuilder, StandardMaterial, Color3, Mesh } from '@babylonjs/core';

export class ZoneView {
  constructor(scene) {
    this.wall = MeshBuilder.CreateCylinder('zone', { height: 160, diameter: 2, tessellation: 128, cap: Mesh.NO_CAP, sideOrientation: Mesh.DOUBLESIDE }, scene);
    const m = new StandardMaterial('zm', scene);
    m.emissiveColor = new Color3(0.2, 0.45, 1); m.diffuseColor = Color3.Black(); m.disableLighting = true; m.alpha = 0.22; m.backFaceCulling = false;
    this.wall.material = m; this.wall.position.y = 80; this.wall.isPickable = false;
    this.next = MeshBuilder.CreateTorus('next', { diameter: 2, thickness: 0.004, tessellation: 160 }, scene);
    const n = new StandardMaterial('nm', scene);
    n.emissiveColor = new Color3(1, 1, 1); n.disableLighting = true; n.alpha = 0.85;
    this.next.material = n; this.next.position.y = 0.6; this.next.isPickable = false;
    this.nextPost = MeshBuilder.CreateCylinder('npost', { height: 40, diameter: 2, tessellation: 128, cap: Mesh.NO_CAP, sideOrientation: Mesh.DOUBLESIDE }, scene);
    const np = new StandardMaterial('npm', scene);
    np.emissiveColor = new Color3(1, 1, 1); np.disableLighting = true; np.alpha = 0.08; np.backFaceCulling = false;
    this.nextPost.material = np; this.nextPost.position.y = 20; this.nextPost.isPickable = false;
    this.hide();
  }

  update(zone, next) {
    if (zone) {
      this.wall.setEnabled(true);
      this.wall.position.x = zone.x; this.wall.position.z = zone.z;
      this.wall.scaling.x = this.wall.scaling.z = zone.r;
    }
    const on = !!next;
    this.next.setEnabled(on); this.nextPost.setEnabled(on);
    if (on) {
      this.next.position.x = this.nextPost.position.x = next.x;
      this.next.position.z = this.nextPost.position.z = next.z;
      this.next.scaling.set(next.r, 1, next.r);
      this.nextPost.scaling.x = this.nextPost.scaling.z = next.r;
      // keep the ring line ~0.6 m thick whatever the radius
      this.next.scaling.y = 1;
    }
  }

  hide() { this.wall.setEnabled(false); this.next.setEnabled(false); this.nextPost.setEnabled(false); }
}
