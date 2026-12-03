// The Dhaka city: Babylon scene, chunk streaming, building collision.
import {
  Engine, Scene, FreeCamera, Vector3, Vector2, Color3, Color4, HemisphericLight, DirectionalLight,
  ShaderMaterial, Effect, Mesh, VertexData, MeshBuilder, StandardMaterial, VertexBuffer, Matrix, Quaternion, Axis,
  DefaultRenderingPipeline, ImageProcessingConfiguration, CubeTexture,
} from '@babylonjs/core';
import { evalFloorHeight } from './interiors.js';

// warm late-afternoon light over a hazy Dhaka sky
const SKY_TOP = new Color3(0.36, 0.56, 0.80);
const SKY_HOR = new Color3(0.80, 0.85, 0.88);
const FOG = SKY_HOR;
const SUN = new Vector3(0.55, 0.62, 0.38).normalize();

Effect.ShadersStore.skyVertexShader = `precision highp float;
attribute vec3 position;uniform mat4 worldViewProjection;varying vec3 vDir;
void main(){vDir=position;gl_Position=worldViewProjection*vec4(position,1.0);}`;
Effect.ShadersStore.skyFragmentShader = `precision highp float;
varying vec3 vDir;uniform vec3 top;uniform vec3 hor;uniform vec3 sun;
void main(){vec3 d=normalize(vDir);float h=max(d.y,0.0);
 vec3 c=mix(hor,top,pow(h,0.55));
 c=mix(c,hor*0.92,smoothstep(0.0,-0.15,d.y));
 float s=max(dot(d,sun),0.0);
 c+=vec3(1.0,0.86,0.62)*(pow(s,350.0)*1.6+pow(s,12.0)*0.18);
 gl_FragColor=vec4(c,1.0);}`;

Effect.ShadersStore.cityVertexShader = `precision highp float;
attribute vec3 position;attribute vec3 normal;attribute vec4 color;attribute vec2 uv;attribute vec2 uv2;
uniform mat4 worldViewProjection;varying vec3 vN;varying vec4 vC;varying vec2 vUV;varying vec2 vK;varying vec3 vW;
void main(){vW=position;vN=normal;vC=color;vUV=uv;vK=uv2;gl_Position=worldViewProjection*vec4(position,1.0);}`;
Effect.ShadersStore.cityFragmentShader = `precision highp float;
varying vec3 vN;varying vec4 vC;varying vec2 vUV;varying vec2 vK;varying vec3 vW;
uniform vec3 cam;uniform vec3 sun;uniform vec3 fogCol;uniform vec2 fogR;uniform vec3 skyTop;uniform vec3 skyHor;uniform float detail;
float hash(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
float vnoise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);
 return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
void main(){vec3 base=vC.rgb;vec3 n=normalize(vN);float k=vK.x;
 vec3 V=normalize(vW-cam);float spec=0.0;float glassAmt=0.0;vec3 glassRefl=vec3(0.0);
 if(k>0.5&&k<1.5){float h=vK.y;float v=vUV.y;float u=vUV.x;
  float ao=mix(0.55,1.0,clamp(v/6.0,0.0,1.0));
  // weathering: streaks under slabs and per-wall tone variation
  float bld=hash(vec2(floor(u/37.0),floor(vW.x*0.013+vW.z*0.017)));
  base*=0.9+0.12*bld;
  float seed=vC.a; // per-building seed (wall vertex alpha, set by the chunk worker)
  base*=vec3(1.0+0.07*(seed-0.5),1.0,1.0-0.07*(seed-0.5)); // warm/cool facade tint per building
  if(bld>0.86&&h>4.0){ // unplastered brick building
   float row=floor(v/0.075);float bx=fract(u/0.24+0.5*mod(row,2.0));float by=fract(v/0.075);
   vec3 brick=vec3(0.62,0.3,0.2)*(0.85+0.3*hash(vec2(floor(u/0.24+0.5*mod(row,2.0)),row)));
   base=mix(vec3(0.7,0.68,0.62),brick,step(0.06,bx)*step(0.12,by));}
  base*=0.94+0.06*vnoise(vec2(u*0.6,v*0.15));
  // ceramic tile facades on some buildings, vertical pilaster strips, darker plinth (medium/high detail)
  float det=step(0.5,detail);
  float tileB=step(0.62,hash(vec2(seed*3.1,8.0)));
  float tile=clamp(step(0.93,fract(u/0.35))+step(0.93,fract(v/0.35)),0.0,1.0);
  base*=1.0-0.05*tile*tileB*det;
  float pil=step(0.9,fract(u/5.5+seed*2.0));
  base*=1.0-0.06*pil*det;
  base*=1.0-0.14*step(v,0.45);
  if(h>4.0&&v<h-0.9){float fy=fract(v/3.2);float fx=fract(u/2.7);
   base*=1.0+0.10*step(fy,0.07);
   base*=1.0-0.10*smoothstep(0.07,0.35,fy)*(1.0-smoothstep(0.35,0.6,fy))*vnoise(vec2(u*1.3,v));
   if(v<3.2){
    // ground floor: shops. Each 2.7 m bay is a shutter, an open lit shop or a glass front;
    // a long painted signboard with Bangla-style lettering runs above groups of bays.
    float bay=floor(u/2.7);float bh=hash(vec2(bay,floor(vW.x*0.01+vW.z*0.013)));
    float inBay=step(0.06,fx)*step(fx,0.94)*step(0.02,v/3.2)*step(v,2.35);
    vec3 shut=(bh<0.33?vec3(0.42,0.43,0.45):vec3(0.27,0.29,0.32))*(0.9+0.1*step(0.5,fract(v*5.0)));
    vec3 shop=mix(vec3(0.95,0.78,0.45),vec3(0.98,0.93,0.8),hash(vec2(bay,3.0)))*0.9;
    float shelf=step(0.5,fract(v*2.2))*step(0.15,fx)*step(fx,0.85);
    shop=mix(shop,vec3(0.5,0.25,0.15)+0.4*vec3(hash(vec2(bay,floor(v*2.2))),hash(vec2(floor(fx*6.0),bay)),0.3),shelf*0.55);
    vec3 glassF=mix(vec3(0.16,0.2,0.24),vec3(0.55,0.62,0.7),0.35);
    vec3 front=bh<0.42?shut:(bh<0.85?shop:glassF);
    base=mix(base,front,inBay);
    // signboard
    float grp=floor(u/8.1);float gh=hash(vec2(grp,floor(vW.y)+7.0));
    if(v>2.42&&v<3.12&&gh>0.18){
     vec3 sc=gh<0.35?vec3(0.78,0.12,0.12):gh<0.52?vec3(0.1,0.45,0.25):gh<0.68?vec3(0.95,0.8,0.15):gh<0.84?vec3(0.12,0.3,0.65):vec3(0.95,0.95,0.92);
     vec3 ink=gh>0.84||(gh>0.52&&gh<0.68)?vec3(0.75,0.08,0.08):vec3(1.0,0.97,0.88);
     float sx=fract(u/8.1);float edge=step(0.02,sx)*step(sx,0.98);
     float ty=(v-2.42)/0.7; float gx=u*3.2;
     float line=step(0.62,ty)*step(ty,0.68)*step(0.12,sx)*step(sx,0.88);                 // matra (headline)
     float stem=step(0.6,hash(vec2(floor(gx),grp)))*step(0.28,ty)*step(ty,0.66)*step(0.35,fract(gx))*step(fract(gx),0.6)*step(0.12,sx)*step(sx,0.88);
     float bowl=step(0.55,hash(vec2(floor(gx*0.5),grp+3.0)))*step(0.3,ty)*step(ty,0.42)*step(0.12,sx)*step(sx,0.88);
     base=mix(base,sc,edge);base=mix(base,ink,edge*clamp(line+stem+bowl,0.0,1.0));
     spec=edge*0.05;}
   }
   else{
    // per-building window size: half-width 0.26–0.38 of the bay, sill height varies
    float wHalf=0.26+0.12*hash(vec2(seed*13.7,1.0));
    float y0=0.30+0.10*hash(vec2(seed*7.3,2.0));
    float win=step(0.5-wHalf,fx)*step(fx,0.5+wHalf)*step(y0,fy)*step(fy,y0+0.52);
    float lit=hash(vec2(floor(u/2.7),floor(v/3.2)));
    vec3 glass=vec3(0.10,0.13,0.16)+0.08*lit;
    // warm lit windows (late-afternoon Dhaka): a few flats glow amber (medium/high detail)
    float litWin=step(0.74,lit)*step(0.5,detail);
    glass=mix(glass,vec3(0.95,0.62,0.28),litWin*0.85);
    float grill=step(0.86,fract(fx*5.0))*win;
    vec3 R=reflect(V,n);vec3 sky=mix(skyHor,skyTop,clamp(R.y*1.4,0.0,1.0));
    float fres=0.25+0.6*pow(1.0-max(dot(-V,n),0.0),4.0);
    glassAmt=win*0.9;glassRefl=mix(glass,sky,fres*0.8*(1.0-litWin*0.7));
    spec=win*pow(max(dot(R,sun),0.0),60.0)*0.8;
    base=mix(base,glassRefl,glassAmt);base=mix(base,vec3(0.42),grill*0.45);
    // window frame: dark border around the glass
    float fr=win*(1.0-step(0.5-wHalf+0.03,fx)*step(fx,0.5+wHalf-0.03)*step(y0+0.03,fy)*step(fy,y0+0.49));
    base=mix(base,vec3(0.16,0.16,0.17),fr*0.85);
    float bal=step(fract(v/3.2),0.16)*step(0.12,fx)*step(fx,0.88)*step(0.6,hash(vec2(floor(u/2.7),floor(v/3.2)+3.0)));
    base=mix(base,base*0.78,bal);
    // balcony railing: thin vertical bars across the balcony band
    float rail=bal*step(0.55,fract(fx*9.0));
    base=mix(base,vec3(0.18,0.18,0.19),rail*0.7);
    // sunshade (chhajja) over each window: lit ledge with a shadow under it
    float ledge=step(0.84,fy)*step(fy,0.9)*step(0.12,fx)*step(fx,0.88);
    float under=step(0.78,fy)*step(fy,0.84)*step(0.2,fx)*step(fx,0.8);
    base=mix(base,base*1.18,ledge);base=mix(base,base*0.55,under);
    // window grills on some flats
    float hasGrill=step(0.55,hash(vec2(floor(u/2.7)+11.0,floor(v/3.2))));
    base=mix(base,vec3(0.2,0.21,0.22),win*hasGrill*step(0.8,fract(fx*7.0))*0.8);
    // AC units under some windows
    float ac=step(0.82,hash(vec2(floor(u/2.7)+5.0,floor(v/3.2)+9.0)))*step(0.22,fx)*step(fx,0.42)*step(0.12,fy)*step(fy,0.27);
    base=mix(base,vec3(0.86,0.86,0.84)*(0.9+0.1*step(0.5,fract(fx*40.0))),ac);}}
  else if(h<0.5){ // glass curtain-wall tower (types 6/9): full-height glass, mullions, floor lines
   float fy=fract(v/3.2);
   vec3 R=reflect(V,n);vec3 sky=mix(skyHor,skyTop,clamp(R.y*1.4,0.0,1.0));
   float fres=0.3+0.6*pow(1.0-max(dot(-V,n),0.0),4.0);
   float mull=step(0.9,fract(u/1.5));
   float slab=step(fy,0.08);
   float litG=step(0.8,hash(vec2(floor(u/1.5),floor(v/3.2))))*step(0.5,detail);
   vec3 gcol=mix(vec3(0.14,0.19,0.24),sky,fres*0.85);
   gcol=mix(gcol,vec3(0.95,0.66,0.3),litG*0.8);
   spec=pow(max(dot(R,sun),0.0),70.0)*0.9;
   base=mix(base,gcol,0.85);
   base=mix(base,vec3(0.2,0.22,0.25),clamp(mull+slab,0.0,1.0)*0.8);}
  // roof edge (parapet line) + light coping cap on top
  base*=1.0-0.18*smoothstep(h-0.35,h-0.05,v)*step(0.5,h);
  base=mix(base,base*1.28+0.04,step(h-0.12,v)*step(0.5,h));
  base*=ao;}
 else if(k>3.5){ // building interiors: sub = vK.y (0=wall, 1=tile floor, 2=wood floor, 3=concrete floor, 4=ceiling)
  float sub=vK.y;float lit=vC.a;float det=step(0.5,detail);
  if(sub<0.5){ // interior wall: skirting board, ceiling trim, subtle paint/stain variation
   base*=1.0-0.42*step(vW.y,0.14);
   base*=1.0+0.12*step(3.04,vW.y);
   if(det>0.5){base*=0.93+0.07*vnoise(vW.xz*1.6+vec2(vW.y*0.6));}
  }else if(sub<1.5){ // tile floor (0.6m grid)
   float gx=step(0.94,fract(vW.x/0.6)),gz=step(0.94,fract(vW.z/0.6));
   float th=hash(floor(vW.xz/0.6));
   base*=0.94+0.08*th;base*=1.0-0.18*clamp(gx+gz,0.0,1.0);
  }else if(sub<2.5){ // wood plank floor
   float row=floor(vW.z/0.22);
   float px=step(0.95,fract(vW.x/1.2+0.5*mod(row,2.0)));
   float pz=step(0.92,fract(vW.z/0.22));
   base*=0.90+0.14*hash(vec2(floor(vW.x/1.2+0.5*mod(row,2.0)),row));
   base*=1.0-0.18*clamp(px+pz,0.0,1.0);
  }else if(sub<3.5){ // concrete/warehouse floor
   float gx=step(0.97,fract(vW.x/2.0)),gz=step(0.97,fract(vW.z/2.0));
   if(det>0.5){base*=0.88+0.14*vnoise(vW.xz*1.2);}
   base*=1.0-0.14*clamp(gx+gz,0.0,1.0);
  }else{ // ceiling
   base*=0.86;
  }
  // interior lighting: darker than outdoors, with warm overhead glow when lit
  vec3 intAmb=vec3(0.32,0.31,0.33)+lit*vec3(0.42,0.34,0.22)*(0.55+0.45*clamp(vW.y/3.2,0.0,1.0));
  float intDif=max(dot(n,sun),0.0)*0.18;
  vec3 col=base*(intAmb+vec3(intDif));
  float d=length(vW-cam);float f=clamp((d-fogR.x)/(fogR.y-fogR.x),0.0,1.0);
  col=mix(col,fogCol,f*f*(3.0-2.0*f)*0.8);gl_FragColor=vec4(col,1.0);return;
 }
 else if(k>2.5){ // vehicle glass: dark, reflects the sky
  vec3 R=reflect(V,n);vec3 sky=mix(skyHor,skyTop,clamp(R.y*1.4,0.0,1.0));
  float fres=0.3+0.6*pow(1.0-abs(dot(-V,n)),3.0);
  base=mix(base,sky,fres*0.75);spec=pow(max(dot(R,sun),0.0),80.0)*0.9;}
 else if(k>1.5){float cls=vK.y;float u=vUV.x;float hw=vC.a*20.0;
  if(hw>0.0){float acr=vUV.y*hw;
   if(cls<4.5&&hw>3.5){base=mix(base,vec3(0.92,0.9,0.8),step(fract(u/7.0),0.45)*step(abs(acr),0.1));}
   if(cls<3.5&&hw>5.0){base=mix(base,vec3(0.88),step(abs(abs(acr)-(hw-0.5)),0.08));}
   // worn edges of the asphalt
   base*=1.0-0.12*smoothstep(hw-1.2,hw,abs(acr))*step(cls,6.5);
   if(cls>8.5){float rail=step(abs(abs(acr)-0.72),0.05);float tie=step(fract(u/0.65),0.35)*step(abs(acr),1.25);
    base=mix(base,vec3(0.34,0.27,0.2),tie*0.9);base=mix(base,vec3(0.78,0.78,0.8),rail);}}
  if(detail>0.1){base*=0.9+0.1*vnoise(vW.xz*3.0)+0.04*vnoise(vW.xz*0.2);}
  else{base*=0.94+0.06*hash(floor(vW.xz*2.0));}}
 else{if(detail>0.1){base*=0.84+0.16*vnoise(vW.xz*1.4)+0.08*vnoise(vW.xz*0.12);}
  else{base*=0.91+0.09*hash(floor(vW.xz*1.2));}
  if(vW.y>1.0){ // rooftop: stained concrete + expansion-joint grid
   if(detail>0.1){base*=0.92+0.10*vnoise(vW.xz*0.35);}
   float jx=step(0.965,fract(vW.x/4.0));float jz=step(0.965,fract(vW.z/4.0));
   base*=1.0-0.09*clamp(jx+jz,0.0,1.0);}}
 float dif=max(dot(n,sun),0.0);float hemi=n.y*0.5+0.5;
 vec3 amb=mix(vec3(0.40,0.37,0.34),vec3(0.70,0.76,0.86),hemi);
 vec3 col=base*(amb*0.72+dif*vec3(1.0,0.90,0.74)*0.78)+vec3(1.0,0.92,0.8)*spec;
 float d=length(vW-cam);float f=clamp((d-fogR.x)/(fogR.y-fogR.x),0.0,1.0);
 float hf=clamp(1.0-(vW.y-cam.y)*0.004,0.6,1.0);
 col=mix(col,fogCol,f*f*(3.0-2.0*f)*hf);gl_FragColor=vec4(col,1.0);}`;

export class World {
  constructor(canvas, overview) {
    this.ov = overview;
    this.C = overview.chunk; this.P = overview.pack;
    const mobile = matchMedia('(hover:none)').matches || matchMedia('(pointer: coarse)').matches;
    this.engine = new Engine(canvas, !mobile, { stencil: false, antialias: !mobile, powerPreference: mobile ? 'default' : 'high-performance' }, true);
    this.engine.setHardwareScalingLevel(1 / Math.min(window.devicePixelRatio || 1, mobile ? 1.25 : 1.5));
    const scene = this.scene = new Scene(this.engine);
    scene.clearColor = new Color4(FOG.r, FOG.g, FOG.b, 1);
    scene.fogMode = Scene.FOGMODE_LINEAR; scene.fogColor = FOG; scene.fogStart = 160; scene.fogEnd = 620;
    scene.skipPointerMovePicking = true;
    this.camera = new FreeCamera('cam', new Vector3(0, 2, 0), scene);
    this.camera.minZ = 0.1; this.camera.maxZ = 5000; this.camera.fov = 1.25; this.camera.inputs.clear();
    const hl = new HemisphericLight('h', new Vector3(0, 1, 0), scene); hl.intensity = 0.55; hl.groundColor = new Color3(0.42, 0.38, 0.34);
    const dl = new DirectionalLight('d', SUN.scale(-1), scene); dl.intensity = 1.6; dl.diffuse = new Color3(1, 0.92, 0.8);
    this.mat = new ShaderMaterial('city', scene, { vertex: 'city', fragment: 'city' },
      { attributes: ['position', 'normal', 'color', 'uv', 'uv2'], uniforms: ['worldViewProjection', 'cam', 'sun', 'fogCol', 'fogR', 'skyTop', 'skyHor', 'detail'] });
    this.mat.backFaceCulling = false; this.mat.setVector3('sun', SUN); this.mat.setColor3('fogCol', FOG);
    this.mat.setColor3('skyTop', SKY_TOP); this.mat.setColor3('skyHor', SKY_HOR); this.mat.setFloat('detail', 1);
    // sky dome
    const sky = MeshBuilder.CreateSphere('sky', { diameter: 7000, segments: 24, sideOrientation: Mesh.BACKSIDE }, scene);
    const skyMat = new ShaderMaterial('skym', scene, { vertex: 'sky', fragment: 'sky' }, { attributes: ['position'], uniforms: ['worldViewProjection', 'top', 'hor', 'sun'] });
    skyMat.setColor3('top', SKY_TOP); skyMat.setColor3('hor', SKY_HOR); skyMat.setVector3('sun', SUN);
    skyMat.backFaceCulling = false; skyMat.disableDepthWrite = true;
    sky.material = skyMat; sky.infiniteDistance = true; sky.isPickable = false; sky.renderingGroupId = 0;
    this.sky = sky;
    // image-based lighting for the glTF characters (PBR)
    try { scene.environmentTexture = CubeTexture.CreateFromPrefilteredData('env/outdoor.env', scene); scene.environmentIntensity = 0.85; } catch {}
    this.fogR = new Vector2(200, 760); this.fogBase = [200, 760];
    this.#makeTree(); this.#makePalm();
    this.loaded = new Map(); this.inflight = new Set(); this.wanted = new Set(); this.pendingChunks = new Map();
    this.center = { x: 0, z: 0 }; this.radius = 1;
    this.worker = new Worker(new URL('./chunkWorker.js', import.meta.url), { type: 'module' });
    this.worker.postMessage({ type: 'init', base: new URL('map/', location.href).href });
    this.worker.onmessage = e => this.#onChunk(e.data);
    this.packErrors = 0;
    this.onPackError = null;
    this.onContextLost = null;
    this.onContextRestored = null;
    canvas.addEventListener('webglcontextlost', e => {
      e.preventDefault();
      console.error('[webgl] context lost');
      this.onContextLost?.();
    });
    canvas.addEventListener('webglcontextrestored', () => {
      console.info('[webgl] context restored — rebuilding chunks');
      for (const v of this.loaded.values()) { try { v.mesh.dispose(); v.tm?.dispose(); v.tm2?.dispose(); } catch {} }
      this.loaded.clear(); this.inflight.clear(); this.pendingChunks.clear();
      this.onContextRestored?.();
    });
    scene.onBeforeRenderObservable.add(() => {
      this.mat.setVector3('cam', this.camera.position);
      this.mat.setVector2('fogR', this.fogR);
    });
    this.quality = null; this.pipes = [];
    this.fps = []; this.autoQ = false; this.fpsEarlyDone = false;
    this.lastStepUp = 0; this.lowFpsStreak = 0; this.onThermal = null;
    this.maxFps = mobile ? 30 : 0; // mobile defaults to 30 fps battery saver
    this.frameCount = 0;
    this.lastFrameAt = performance.now();
    this._loopErrAt = 0;
    this.frameTimes = [];
    this.longTasks = 0;
    this.gpuRenderer = '';
    this.isSoftwareGpu = false;
    try {
      const gl = this.engine._gl;
      const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) {
        this.gpuRenderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
        this.isSoftwareGpu = /SwiftShader|llvmpipe|Software|Microsoft Basic Render/i.test(this.gpuRenderer);
        if (this.isSoftwareGpu) console.warn('[gpu] Software rendering detected:', this.gpuRenderer);
      }
    } catch {}
    if (typeof PerformanceObserver !== 'undefined') {
      try {
        const po = new PerformanceObserver(list => { this.longTasks += list.getEntries().length; });
        po.observe({ entryTypes: ['longtask'] });
      } catch {}
    }
    let lastDraw = 0;
    this.renderDt = 1 / 60;
    const loop = () => {
      try {
        const now = performance.now();
        if (this.maxFps > 0 && now - lastDraw < (1000 / this.maxFps) - 2) return;
        const dtMs = lastDraw ? (now - lastDraw) : 16.7;
        lastDraw = now;
        this.renderDt = Math.min(0.2, Math.max(0.001, dtMs / 1000));
        scene.render();
        this.frameCount++;
        this.lastFrameAt = now;
        this.frameTimes.push(dtMs);
        if (this.frameTimes.length > 120) this.frameTimes.shift();
        this.#watchFps();
      } catch (e) {
        const now = performance.now();
        if (now - this._loopErrAt > 2000) {
          this._loopErrAt = now;
          console.error('[render loop error]', e);
        }
      }
    };
    this._loop = loop;
    this.engine.runRenderLoop(loop);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.engine.stopRenderLoop();
      else { this.lastFrameAt = performance.now(); this.engine.stopRenderLoop(); this.engine.runRenderLoop(loop); }
    });
    addEventListener('resize', () => this.engine.resize());
  }

  restartRenderLoop() {
    this.lastFrameAt = performance.now();
    this.engine.stopRenderLoop();
    this.engine.runRenderLoop(this._loop);
  }

  getStats() {
    const s = this.scene;
    const am = s.getActiveMeshes();
    let tris = 0;
    for (let i = 0; i < am.length; i++) tris += ((am.data[i].getTotalIndices() / 3) | 0);
    let fps = Math.round(this.engine.getFps());
    const ft = this.frameTimes;
    let ftAvg = fps > 0 ? +(1000 / fps).toFixed(1) : 0, ftP95 = ftAvg, ftMax = ftAvg;
    if (ft.length >= 5) {
      const sorted = ft.slice().sort((a, b) => a - b);
      ftAvg = +(sorted.reduce((a, b) => a + b, 0) / sorted.length).toFixed(1);
      ftP95 = +sorted[Math.floor(sorted.length * 0.95)].toFixed(1);
      ftMax = +sorted[sorted.length - 1].toFixed(1);
      if (ftAvg > 0) fps = Math.round(1000 / ftAvg);
    }
    const heapMb = typeof performance !== 'undefined' && performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null;
    return {
      fps,
      ms: ftAvg,
      ftP95,
      ftMax,
      draws: am.length,
      tris,
      geos: s.geometries.length,
      texs: s.textures.length,
      heapMb,
      longTasks: this.longTasks,
      gpu: this.gpuRenderer ? this.gpuRenderer.slice(0, 28) : 'webgl',
      swGpu: this.isSoftwareGpu,
      pr: +(1 / this.engine.getHardwareScalingLevel()).toFixed(2),
      q: this.quality || 'auto',
    };
  }

  setQuality(q) {
    this.autoQ = q === 'auto';
    if (this.autoQ) { this.fpsEarlyDone = false; this.fps = []; }
    const mobile = matchMedia('(hover:none)').matches || matchMedia('(pointer: coarse)').matches;
    const weak = this.isSoftwareGpu || (navigator.deviceMemory && navigator.deviceMemory <= 2) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 2);
    const level = q === 'auto' ? (weak ? 'ultralow' : mobile ? 'low' : 'medium') : q;
    this.#apply(level);
  }

  #apply(level) {
    if (level === this.quality) return;
    this.quality = level;
    // facade detail for the city shader: 0 = plain (low / ultra-low), 0.6 = medium, 1 = full (high)
    this.mat.setFloat('detail', level === 'low' || level === 'ultralow' ? 0 : level === 'medium' ? 0.6 : 1);
    for (const p of this.pipes) p.dispose();
    this.pipes = [];
    const dpr = window.devicePixelRatio || 1, scene = this.scene, cam = this.camera;
    // ultra-low renders at 0.58x resolution on top of the shorter fog
    this.engine.setHardwareScalingLevel(1 / Math.min(dpr, level === 'high' ? 1.5 : level === 'medium' ? 1.25 : level === 'ultralow' ? 0.58 : 0.85));
    if (level === 'low' || level === 'ultralow') { this.fogBase = level === 'ultralow' ? [100, 380] : [140, 520]; this.setFog(...this.fogBase); return; }
    this.fogBase = level === 'high' ? [200, 760] : [170, 640];
    this.setFog(...this.fogBase);
    const dp = new DefaultRenderingPipeline('dp', true, scene, [cam]);
    dp.samples = 1; // no MSAA by default for consistent >= 55fps on integrated GPUs
    dp.fxaaEnabled = true;
    dp.imageProcessingEnabled = true;
    const ip = dp.imageProcessing;
    ip.toneMappingEnabled = true; ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_KHR_PBR_NEUTRAL;
    ip.exposure = 1.05; ip.contrast = 1.22;
    ip.colorCurvesEnabled = true; ip.colorCurves.globalSaturation = 18;
    ip.vignetteEnabled = true; ip.vignetteWeight = 1.4; ip.vignetteStretch = 0.4; ip.vignetteColor = new Color4(0.05, 0.05, 0.08, 0);
    dp.sharpenEnabled = level === 'high'; if (dp.sharpenEnabled) dp.sharpen.edgeAmount = 0.18;
    dp.bloomEnabled = false;
    this.pipes.push(dp);
  }

  #watchFps() {
    if (!this.autoQ) return;
    this.fps.push(this.engine.getFps());
    // early check: after the first ~1 s, a genuinely struggling device drops
    // straight to ultra-low instead of stepping down one level every ~4 s
    if (!this.fpsEarlyDone && this.fps.length >= 60) {
      this.fpsEarlyDone = true;
      const avg = this.fps.reduce((a, b) => a + b, 0) / this.fps.length;
      this.fps = [];
      if (avg < 20 && this.quality !== 'ultralow') this.#apply('ultralow');
      return;
    }
    if (this.fps.length < 180) return;
    const avg = this.fps.reduce((a, b) => a + b, 0) / this.fps.length;
    this.fps = [];
    if (avg < 45 && this.quality === 'high') this.#apply('medium');
    else if (avg < 35 && this.quality === 'medium') this.#apply('low');
    else if (avg < 25 && this.quality === 'low') this.#apply('ultralow');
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

  // coconut palm: tall thin trunk, drooping fronds, a few nuts at the crown
  #makePalm() {
    const s = this.scene;
    const parts = [];
    const paint = (m, c) => { const n = m.getTotalVertices(), a = []; for (let i = 0; i < n; i++) { const k = 0.85 + 0.3 * ((i * 37) % 11) / 11; a.push(c[0] * k, c[1] * k, c[2] * k, 1); } m.setVerticesData(VertexBuffer.ColorKind, a); };
    const trunk = MeshBuilder.CreateCylinder('pt', { height: 9, diameterTop: 0.22, diameterBottom: 0.38, tessellation: 6 }, s);
    trunk.position.y = 4.5; paint(trunk, [0.4, 0.32, 0.24]); parts.push(trunk);
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + 0.3;
      const f = MeshBuilder.CreateBox('pf', { width: 0.5, height: 0.05, depth: 3.6 }, s);
      f.position.set(Math.cos(a) * 1.6, 8.7, Math.sin(a) * 1.6);
      f.rotationQuaternion = Quaternion.RotationYawPitchRoll(Math.PI / 2 - a, 0.55, 0);
      paint(f, [0.25, 0.5, 0.2]); parts.push(f);
    }
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const nut = MeshBuilder.CreateIcoSphere('pn', { radius: 0.2, subdivisions: 0, flat: true }, s);
      nut.position.set(Math.cos(a) * 0.45, 8.5, Math.sin(a) * 0.45);
      paint(nut, [0.45, 0.32, 0.18]); parts.push(nut);
    }
    this.palm = Mesh.MergeMeshes(parts, true, true);
    const pm = new StandardMaterial('pm', s); pm.specularColor = Color3.Black();
    this.palm.material = pm; this.palm.isVisible = false; this.palm.isPickable = false;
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
      if (Math.abs(cx - pcx) > R + 1 || Math.abs(cy - pcy) > R + 1) { v.mesh.dispose(); v.tm && v.tm.dispose(); v.tm2 && v.tm2.dispose(); this.loaded.delete(k); }
    }
    for (const w of want) {
      const k = w[1] + '_' + w[2];
      if (this.loaded.has(k) || this.inflight.has(k)) continue;
      if (this.inflight.size >= 3) break;
      this.inflight.add(k);
      this.worker.postMessage({ type: 'build', cx: w[1], cy: w[2], C, P: this.P, q: this.quality || 'high' });
    }
    return this.inflight.size + this.pendingChunks.size;
  }

  isLoaded(x, z) { return this.loaded.has(Math.floor(x / this.C) + '_' + Math.floor(z / this.C)); }

  retryFailedChunks(x, z, R = 1) {
    this.packErrors = 0;
    this.inflight.clear();
    this.pendingChunks.clear();
    return this.focus(x, z, R);
  }

  #onChunk(m) {
    if (m.type === 'packError') {
      this.packErrors++;
      console.error('[world] pack load failed:', m.key, m.err);
      this.onPackError?.(m);
      return;
    }
    if (m.type !== 'chunk') return;
    const key = m.cx + '_' + m.cy;
    this.inflight.delete(key);
    if (!this.wanted.has(key)) return;
    // Mesh creation (applyToMesh + thin-instance buffers for a ~60k-vert
    // chunk) runs on the main thread and can freeze a frame, so finished
    // chunks wait in a queue and pumpChunks() builds at most one per frame.
    this.pendingChunks.set(key, m.r);
  }

  // Build queued chunk meshes, at most `max` per call — call once per frame
  // from the render loop, so a chunk arriving mid-run never hitches the game.
  pumpChunks(max = 1) {
    let n = 0;
    for (const [key, r] of this.pendingChunks) {
      this.pendingChunks.delete(key);
      if (this.wanted.has(key) && !this.loaded.has(key)) { this.#buildChunk(key, r); if (++n >= max) break; }
    }
    return this.pendingChunks.size;
  }

  #buildChunk(key, r) {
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
    let tm2 = null;
    const ntp = r.tp.length / 4;
    if (ntp) {
      tm2 = this.palm.clone('p' + key); tm2.makeGeometryUnique(); tm2.isVisible = true;
      const buf = new Float32Array(ntp * 16), M = Matrix.Identity();
      for (let i = 0; i < ntp; i++) {
        const s = r.tp[i * 4 + 2];
        Matrix.ComposeToRef(new Vector3(s, s, s), Quaternion.RotationAxis(Axis.Y, r.tp[i * 4 + 3]), new Vector3(r.tp[i * 4], 0, r.tp[i * 4 + 1]), M);
        M.copyToArray(buf, i * 16);
      }
      tm2.thinInstanceSetBuffer('matrix', buf, 16, true); tm2.freezeWorldMatrix();
    }
    const grid = new Map(), cb = r.cb;
    for (let i = 0; i < cb.length; i += 6)
      for (let gx = Math.floor(cb[i + 2] / 25); gx <= Math.floor(cb[i + 4] / 25); gx++)
        for (let gz = Math.floor(cb[i + 3] / 25); gz <= Math.floor(cb[i + 5] / 25); gz++) {
          const gk = gx + ',' + gz; let a = grid.get(gk); if (!a) grid.set(gk, a = []); a.push(i);
        }
    // tree / palm / stall positions are kept (as transferred Float32Arrays)
    // for the ambience zone sampler — no geometry is duplicated.
    this.loaded.set(key, {
      mesh, tm, tm2, coll: r.coll, cb, cyMin: r.cyMin, cyMax: r.cyMax,
      floors: r.floors || [], grid, stalls: r.st, trees: r.t, palms: r.tp,
    });
  }

  blocked(x, z, y = 0) {
    const ch = this.loaded.get(Math.floor(x / this.C) + '_' + Math.floor(z / this.C));
    if (!ch) return false;
    const a = ch.grid.get(Math.floor(x / 25) + ',' + Math.floor(z / 25));
    if (!a) return false;
    for (const i of a) {
      const cb = ch.cb;
      if (x < cb[i + 2] || x > cb[i + 4] || z < cb[i + 3] || z > cb[i + 5]) continue;
      if (ch.cyMin) {
        const bi = i / 6;
        if (y < ch.cyMin[bi] - 0.2 || y > ch.cyMax[bi] + 0.2) continue;
      }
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

  floorHeight(x, z, curY = 0) {
    const ch = this.loaded.get(Math.floor(x / this.C) + '_' + Math.floor(z / this.C));
    if (!ch || !ch.floors || !ch.floors.length) return 0;
    return evalFloorHeight(ch.floors, x, z, curY);
  }

  clear(x, z, r, y = 0) {
    if (this.blocked(x, z, y)) return false;
    for (let a = 0; a < 6.28; a += 0.785) if (this.blocked(x + Math.cos(a) * r, z + Math.sin(a) * r, y)) return false;
    return true;
  }
}
