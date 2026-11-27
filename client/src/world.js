// The Dhaka city: Babylon scene, chunk streaming, building collision.
import {
  Engine, Scene, FreeCamera, Vector3, Vector2, Color3, Color4, HemisphericLight, DirectionalLight,
  ShaderMaterial, Effect, Mesh, VertexData, MeshBuilder, StandardMaterial, VertexBuffer, Matrix, Quaternion, Axis,
} from '@babylonjs/core';

const FOG = new Color3(0.79, 0.82, 0.84);
const SUN = new Vector3(0.5, 0.75, 0.42).normalize();

Effect.ShadersStore.cityVertexShader = `precision highp float;
attribute vec3 position;attribute vec3 normal;attribute vec4 color;attribute vec2 uv;attribute vec2 uv2;
uniform mat4 worldViewProjection;varying vec3 vN;varying vec4 vC;varying vec2 vUV;varying vec2 vK;varying vec3 vW;
void main(){vW=position;vN=normal;vC=color;vUV=uv;vK=uv2;gl_Position=worldViewProjection*vec4(position,1.0);}`;
Effect.ShadersStore.cityFragmentShader = `precision highp float;
varying vec3 vN;varying vec4 vC;varying vec2 vUV;varying vec2 vK;varying vec3 vW;
uniform vec3 cam;uniform vec3 sun;uniform vec3 fogCol;uniform vec2 fogR;
float hash(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
void main(){vec3 base=vC.rgb;vec3 n=normalize(vN);float k=vK.x;
 if(k>0.5&&k<1.5){float h=vK.y;float v=vUV.y;float u=vUV.x;float ao=mix(0.6,1.0,clamp(v/7.0,0.0,1.0));
  if(h>4.0&&v<h-0.9){float fy=fract(v/3.2);float fx=fract(u/2.7);
   base*=1.0+0.10*step(fy,0.07);
   if(v<3.2){float sh=step(0.08,fx)*step(fx,0.92)*step(0.05,fy)*step(fy,0.8);
    float r=hash(vec2(floor(u/2.7),7.0));vec3 shc=r<0.5?vec3(0.42,0.43,0.45):vec3(0.25,0.27,0.3);
    base=mix(base,shc*(0.92+0.08*step(0.5,fract(v*5.0))),sh*0.85);}
   else{float win=step(0.2,fx)*step(fx,0.8)*step(0.3,fy)*step(fy,0.82);
    vec3 glass=vec3(0.15,0.19,0.23)+0.14*hash(vec2(floor(u/2.7),floor(v/3.2)));
    float grill=step(0.86,fract(fx*5.0))*win;
    base=mix(base,glass,win*0.88);base=mix(base,vec3(0.48),grill*0.45);
    float bal=step(fract(v/3.2),0.16)*step(0.12,fx)*step(fx,0.88)*step(0.6,hash(vec2(floor(u/2.7),floor(v/3.2)+3.0)));
    base=mix(base,base*0.8,bal);}}
  base*=ao;}
 else if(k>1.5){float cls=vK.y;float u=vUV.x;float hw=vC.a*20.0;
  if(hw>0.0){float acr=vUV.y*hw;
   if(cls<4.5&&hw>3.5){base=mix(base,vec3(0.92,0.9,0.8),step(fract(u/7.0),0.45)*step(abs(acr),0.1));}
   if(cls<3.5&&hw>5.0){base=mix(base,vec3(0.88),step(abs(abs(acr)-(hw-0.5)),0.08));}
   if(cls>8.5){float rail=step(abs(abs(acr)-0.72),0.05);float tie=step(fract(u/0.65),0.35)*step(abs(acr),1.25);
    base=mix(base,vec3(0.34,0.27,0.2),tie*0.9);base=mix(base,vec3(0.78,0.78,0.8),rail);}}
  base*=0.95+0.08*hash(floor(vW.xz*2.0));}
 else{base*=0.97+0.05*hash(floor(vW.xz*0.7));}
 float dif=max(dot(n,sun),0.0);float hemi=n.y*0.5+0.5;
 vec3 amb=mix(vec3(0.44,0.41,0.38),vec3(0.73,0.77,0.83),hemi);
 vec3 col=base*(amb*0.78+dif*vec3(1.0,0.94,0.84)*0.62);
 float d=length(vW-cam);float f=clamp((d-fogR.x)/(fogR.y-fogR.x),0.0,1.0);
 col=mix(col,fogCol,f*f*(3.0-2.0*f));gl_FragColor=vec4(col,1.0);}`;

export class World {
  constructor(canvas, overview) {
    this.ov = overview;
    this.C = overview.chunk; this.P = overview.pack;
    this.engine = new Engine(canvas, true, { stencil: false, antialias: true }, true);
    this.engine.setHardwareScalingLevel(1 / Math.min(window.devicePixelRatio || 1, 1.5));
    const scene = this.scene = new Scene(this.engine);
    scene.clearColor = new Color4(FOG.r, FOG.g, FOG.b, 1);
    scene.fogMode = Scene.FOGMODE_LINEAR; scene.fogColor = FOG; scene.fogStart = 160; scene.fogEnd = 620;
    scene.skipPointerMovePicking = true;
    this.camera = new FreeCamera('cam', new Vector3(0, 2, 0), scene);
    this.camera.minZ = 0.2; this.camera.maxZ = 4000; this.camera.fov = 1.0; this.camera.inputs.clear();
    const hl = new HemisphericLight('h', new Vector3(0, 1, 0), scene); hl.intensity = 0.8; hl.groundColor = new Color3(0.45, 0.42, 0.4);
    const dl = new DirectionalLight('d', SUN.scale(-1), scene); dl.intensity = 0.65;
    this.mat = new ShaderMaterial('city', scene, { vertex: 'city', fragment: 'city' },
      { attributes: ['position', 'normal', 'color', 'uv', 'uv2'], uniforms: ['worldViewProjection', 'cam', 'sun', 'fogCol', 'fogR'] });
    this.mat.backFaceCulling = false; this.mat.setVector3('sun', SUN); this.mat.setColor3('fogCol', FOG);
    this.fogR = new Vector2(160, 620);
    this.#makeTree();
    this.loaded = new Map(); this.inflight = new Set(); this.wanted = new Set();
    this.center = { x: 0, z: 0 }; this.radius = 1;
    this.worker = new Worker(new URL('./chunkWorker.js', import.meta.url), { type: 'module' });
    this.worker.postMessage({ type: 'init', base: new URL('map/', location.href).href });
    this.worker.onmessage = e => this.#onChunk(e.data);
    scene.onBeforeRenderObservable.add(() => {
      this.mat.setVector3('cam', this.camera.position);
      this.mat.setVector2('fogR', this.fogR);
    });
    this.engine.runRenderLoop(() => scene.render());
    addEventListener('resize', () => this.engine.resize());
  }

  #makeTree() {
    const s = this.scene;
    const trunk = MeshBuilder.CreateCylinder('tr', { height: 2.6, diameterTop: 0.25, diameterBottom: 0.4, tessellation: 6 }, s); trunk.position.y = 1.3;
    const crown = MeshBuilder.CreateIcoSphere('cr', { radius: 2.4, subdivisions: 1, flat: true }, s); crown.position.y = 4; crown.scaling.y = 0.85;
    const paint = (m, c) => { const n = m.getTotalVertices(), a = []; for (let i = 0; i < n; i++) { const k = 0.85 + 0.3 * ((i * 37) % 11) / 11; a.push(c[0] * k, c[1] * k, c[2] * k, 1); } m.setVerticesData(VertexBuffer.ColorKind, a); };
    paint(trunk, [0.36, 0.27, 0.2]); paint(crown, [0.26, 0.45, 0.2]);
    this.tree = Mesh.MergeMeshes([trunk, crown], true, true);
    const tm = new StandardMaterial('tm', s); tm.specularColor = Color3.Black();
    this.tree.material = tm; this.tree.isVisible = false; this.tree.isPickable = false;
  }

  setFog(near, far) { this.scene.fogStart = near; this.scene.fogEnd = far; this.fogR.set(near, far); }

  // Load the chunks around a point; radius in chunks.
  focus(x, z, R = 1) {
    const ov = this.ov, C = this.C;
    const pcx = Math.floor(x / C), pcy = Math.floor(z / C);
    const want = [];
    for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++) {
      const cx = pcx + dx, cy = pcy + dy;
      if (cx < 0 || cy < 0 || cx >= ov.ncx || cy >= ov.ncy) continue;
      want.push([dx * dx + dy * dy, cx, cy]);
    }
    want.sort((a, b) => a[0] - b[0]);
    this.wanted = new Set(want.map(w => w[1] + '_' + w[2]));
    for (const [k, v] of this.loaded) {
      const [cx, cy] = k.split('_').map(Number);
      if (Math.abs(cx - pcx) > R + 1 || Math.abs(cy - pcy) > R + 1) { v.mesh.dispose(); v.tm && v.tm.dispose(); this.loaded.delete(k); }
    }
    for (const w of want) {
      const k = w[1] + '_' + w[2];
      if (this.loaded.has(k) || this.inflight.has(k)) continue;
      if (this.inflight.size >= 3) break;
      this.inflight.add(k);
      this.worker.postMessage({ type: 'build', cx: w[1], cy: w[2], C, P: this.P });
    }
    return this.inflight.size;
  }

  isLoaded(x, z) { return this.loaded.has(Math.floor(x / this.C) + '_' + Math.floor(z / this.C)); }

  #onChunk(m) {
    if (m.type !== 'chunk') return;
    const key = m.cx + '_' + m.cy;
    this.inflight.delete(key);
    if (!this.wanted.has(key)) return;
    const r = m.r;
    const mesh = new Mesh('c' + key, this.scene);
    const vd = new VertexData();
    vd.positions = r.p; vd.normals = r.n; vd.colors = r.c; vd.uvs = r.u; vd.uvs2 = r.k; vd.indices = r.i;
    vd.applyToMesh(mesh, false);
    mesh.material = this.mat; mesh.isPickable = false; mesh.freezeWorldMatrix(); mesh.doNotSyncBoundingInfo = true;
    let tm = null;
    const nt = r.t.length / 4;
    if (nt) {
      tm = this.tree.clone('t' + key); tm.makeGeometryUnique(); tm.isVisible = true;
      const buf = new Float32Array(nt * 16), M = Matrix.Identity();
      for (let i = 0; i < nt; i++) {
        const s = r.t[i * 4 + 2];
        Matrix.ComposeToRef(new Vector3(s, s, s), Quaternion.RotationAxis(Axis.Y, r.t[i * 4 + 3]), new Vector3(r.t[i * 4], 0, r.t[i * 4 + 1]), M);
        M.copyToArray(buf, i * 16);
      }
      tm.thinInstanceSetBuffer('matrix', buf, 16, true); tm.freezeWorldMatrix();
    }
    const grid = new Map(), cb = r.cb;
    for (let i = 0; i < cb.length; i += 6)
      for (let gx = Math.floor(cb[i + 2] / 25); gx <= Math.floor(cb[i + 4] / 25); gx++)
        for (let gz = Math.floor(cb[i + 3] / 25); gz <= Math.floor(cb[i + 5] / 25); gz++) {
          const gk = gx + ',' + gz; let a = grid.get(gk); if (!a) grid.set(gk, a = []); a.push(i);
        }
    this.loaded.set(key, { mesh, tm, coll: r.coll, cb, grid });
  }

  blocked(x, z) {
    const ch = this.loaded.get(Math.floor(x / this.C) + '_' + Math.floor(z / this.C));
    if (!ch) return false;
    const a = ch.grid.get(Math.floor(x / 25) + ',' + Math.floor(z / 25));
    if (!a) return false;
    for (const i of a) {
      const cb = ch.cb;
      if (x < cb[i + 2] || x > cb[i + 4] || z < cb[i + 3] || z > cb[i + 5]) continue;
      const s = cb[i], e = cb[i + 1], r = ch.coll;
      let ins = false;
      for (let p = s, q = e - 2; p < e; q = p, p += 2) {
        const xi = r[p], zi = r[p + 1], xj = r[q], zj = r[q + 1];
        if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / (zj - zi) + xi)) ins = !ins;
      }
      if (ins) return true;
    }
    return false;
  }

  clear(x, z, r) {
    if (this.blocked(x, z)) return false;
    for (let a = 0; a < 6.28; a += 0.785) if (this.blocked(x + Math.cos(a) * r, z + Math.sin(a) * r)) return false;
    return true;
  }
}
