import earcut from 'earcut';
import { genProps, propRing, treeRing, DIMS, PROP } from './props.js';
import { isEnterableBuilding, buildInteriorPlan, GF_H, DOOR_H, WIN_Y0, WIN_Y1, PART_T } from './interiors.js';
// Geometry worker: fetches map packs and builds one merged mesh per 500 m chunk.

// ---------- geometry worker: pack fetch + chunk mesh building ----------
let BASE='';const packs=new Map();
async function fetchPackWithRetry(k){
 const delays=[400,1200];
 for(let i=0;i<=delays.length;i++){
  try{
   const r=await fetch(BASE+'packs/p_'+k+'.json');
   if(r.ok)return await r.json();
   throw new Error('HTTP '+r.status);
  }catch(e){
   if(i<delays.length){await new Promise(res=>setTimeout(res,delays[i]));continue;}
   packs.delete(k);
   postMessage({type:'packError',key:k,err:String(e?.message||e)});
   return {};
  }
 }
}
async function getPack(px,py){const k=px+'_'+py;if(packs.has(k))return packs.get(k);
 const p=fetchPackWithRetry(k);packs.set(k,p);
 if(packs.size>20){packs.delete(packs.keys().next().value);}return p;}
function rnd(s){s=Math.imul(s^0x9e3779b9,0x85ebca6b);s^=s>>>13;s=Math.imul(s,0xc2b2ae35);s^=s>>>16;return (s>>>0)/4294967296;}
const PAL={0:[[.91,.86,.77],[.93,.83,.56],[.86,.62,.52],[.68,.78,.84],[.72,.83,.72],[.95,.94,.9],[.76,.74,.7],[.9,.7,.73],[.85,.66,.4],[.82,.8,.74],[.94,.9,.82],[.8,.86,.9]],
 3:[[.82,.85,.88],[.62,.7,.78],[.92,.92,.9],[.78,.74,.68]],4:[[.72,.42,.32],[.86,.79,.62],[.9,.88,.8]],5:[[.96,.96,.94],[.78,.89,.81]],
 6:[[.56,.61,.67],[.64,.57,.52],[.72,.72,.72],[.5,.62,.7]],7:[[.96,.96,.96],[.88,.92,.95]],8:[[.63,.61,.59]],9:[[.86,.86,.83]]};
const GCOL=[[.36,.56,.68],[.5,.66,.36],[.56,.72,.4],[.38,.55,.28],[.5,.62,.5],[.84,.78,.62],[.74,.72,.67]];
const GY=[.025,.035,.04,.035,.03,.035,.045];
const RCOL=[[.27,.28,.3],[.28,.29,.31],[.3,.31,.33],[.32,.33,.35],[.34,.35,.37],[.37,.38,.39],[.42,.42,.42],[.72,.69,.63],[.35,.36,.37]];
const RY=[.13,.125,.12,.11,.10,.09,.08,.065,.10];
function G(){return{p:[],n:[],c:[],u:[],k:[],i:[],v:0};}
function vert(g,x,y,z,nx,ny,nz,c,a,u,v,k,kp){g.p.push(x,y,z);g.n.push(nx,ny,nz);g.c.push(c[0],c[1],c[2],a);g.u.push(u,v);g.k.push(k,kp);return g.v++;}
function quad(g,ax,ay,az,bx,by,bz,cx,cy,cz,dx,dy,dz,nx,ny,nz,col,u0,v0,u1,v1,k,kp,a){
 const al=a===undefined?1:a;const s=g.v;vert(g,ax,ay,az,nx,ny,nz,col,al,u0,v0,k,kp);vert(g,bx,by,bz,nx,ny,nz,col,al,u1,v0,k,kp);vert(g,cx,cy,cz,nx,ny,nz,col,al,u1,v1,k,kp);vert(g,dx,dy,dz,nx,ny,nz,col,al,u0,v1,k,kp);
 g.i.push(s,s+1,s+2,s,s+2,s+3);}
function flatPoly(g,outer,holes,ox,oz,y,col,k=0,kp=0,a=1){
 const pts=[];const hi=[];for(let i=0;i<outer.length;i++)pts.push(outer[i]/10);
 if(holes)for(const h of holes){hi.push(pts.length/2);for(let i=0;i<h.length;i++)pts.push(h[i]/10);}
 const tri=earcut(pts,hi.length?hi:null,2);if(!tri.length)return;const s=g.v;
 for(let i=0;i<pts.length;i+=2)vert(g,ox+pts[i],y,oz+pts[i+1],0,1,0,col,a,-1,0,k,kp);
 for(let i=0;i<tri.length;i++)g.i.push(s+tri[i]);}
function walls(g,ring,ox,oz,y0,y1,col,kp,seed){let u=0;const n=ring.length/2;
 for(let i=0;i<n;i++){const j=(i+1)%n;const ax=ox+ring[2*i]/10,az=oz+ring[2*i+1]/10,bx=ox+ring[2*j]/10,bz=oz+ring[2*j+1]/10;
  const dx=bx-ax,dz=bz-az,L=Math.hypot(dx,dz);if(L<.01)continue;const nx=dz/L,nz=-dx/L;
  quad(g,ax,y0,az,bx,y0,bz,bx,y1,bz,ax,y1,az,nx,0,nz,col,u,y0,u+L,y1,1,kp,seed);u+=L;}}
function box(g,x,z,w,y0,y1,col){const a=w/2;
 const s=[[x-a,z-a,x+a,z-a,0,-1],[x+a,z-a,x+a,z+a,1,0],[x+a,z+a,x-a,z+a,0,1],[x-a,z+a,x-a,z-a,-1,0]];
 for(const q of s)quad(g,q[0],y0,q[1],q[2],y0,q[3],q[2],y1,q[3],q[0],y1,q[1],q[4],0,q[5],col,-1,0,-1,0,0,0);
 quad(g,x-a,y1,z-a,x+a,y1,z-a,x+a,y1,z+a,x-a,y1,z+a,0,1,0,col,-1,0,-1,0,0,0);} // top cap (was open: hollow from above)
function ribbon(g,line,ox,oz,hw,y,col,cls,elev){const P=[];for(let i=0;i<line.length;i+=2)P.push([ox+line[i]/10,oz+line[i+1]/10]);
 const n=P.length;if(n<2)return;const N=[];
 for(let i=0;i<n;i++){let ax=0,az=0;
  if(i>0){const dx=P[i][0]-P[i-1][0],dz=P[i][1]-P[i-1][1],L=Math.hypot(dx,dz)||1;ax+=dz/L;az+=-dx/L;}
  if(i<n-1){const dx=P[i+1][0]-P[i][0],dz=P[i+1][1]-P[i][1],L=Math.hypot(dx,dz)||1;ax+=dz/L;az+=-dx/L;}
  let L=Math.hypot(ax,az)||1;ax/=L;az/=L;let m=1;
  if(i>0&&i<n-1){const dx=P[i+1][0]-P[i][0],dz=P[i+1][1]-P[i][1],l2=Math.hypot(dx,dz)||1;const c=ax*(dz/l2)+az*(-dx/l2);m=Math.min(2.5,1/Math.max(c,.4));}
  N.push([ax*m,az*m]);}
 const yy=y+elev;let u=0;const s=g.v;const a=hw/20;
 for(let i=0;i<n;i++){if(i>0)u+=Math.hypot(P[i][0]-P[i-1][0],P[i][1]-P[i-1][1]);
  vert(g,P[i][0]+N[i][0]*hw,yy,P[i][1]+N[i][1]*hw,0,1,0,col,a,u,1,2,cls);
  vert(g,P[i][0]-N[i][0]*hw,yy,P[i][1]-N[i][1]*hw,0,1,0,col,a,u,-1,2,cls);}
 for(let i=0;i<n-1;i++){const b=s+2*i;g.i.push(b,b+1,b+3,b,b+3,b+2);}
 if(elev>0){const cc=[.72,.71,.68];
  for(const sd of[1,-1]){let uu=0;for(let i=0;i<n-1;i++){const x0=P[i][0]+N[i][0]*hw*sd,z0=P[i][1]+N[i][1]*hw*sd,x1=P[i+1][0]+N[i+1][0]*hw*sd,z1=P[i+1][1]+N[i+1][1]*hw*sd;
   quad(g,x0,yy-1,z0,x1,yy-1,z1,x1,yy+.1,z1,x0,yy+.1,z0,N[i][0]*sd,0,N[i][1]*sd,cc,-1,0,-1,0,0,0);}}
  let acc=12;for(let i=0;i<n-1;i++){const dx=P[i+1][0]-P[i][0],dz=P[i+1][1]-P[i][1],L=Math.hypot(dx,dz);let t=acc;
   while(t<L){box(g,P[i][0]+dx*t/L,P[i][1]+dz*t/L,Math.min(2.2,hw*.5),0,yy-.9,cc);t+=32;}acc=t-L;}}
 else if(cls<8){for(const k of[0,n-1]){const s2=g.v;const r=hw;vert(g,P[k][0],y-.005,P[k][1],0,1,0,col,0,0,0,2,cls);
  for(let j=0;j<=8;j++){const t=j/8*Math.PI*2;vert(g,P[k][0]+Math.cos(t)*r,y-.005,P[k][1]+Math.sin(t)*r,0,1,0,col,0,0,0,2,cls);}
  for(let j=0;j<8;j++)g.i.push(s2,s2+1+j,s2+2+j);}}}
function pip(x,z,r){let ins=false;for(let i=0,j=r.length-2;i<r.length;j=i,i+=2){const xi=r[i],zi=r[i+1],xj=r[j],zj=r[j+1];
 if(((zi>z)!==(zj>z))&&(x<(xj-xi)*(z-zi)/(zj-zi)+xi))ins=!ins;}return ins;}
// ---------- street props (vehicles, poles, wires, stalls, bins, banners, tanks) ----------
// oriented box: centre (x,z) + yaw; local offset (lx along right, ly up, lz forward); size (sx,sy,sz)
function obox(g,x,z,yaw,lx,ly,lz,sx,sy,sz,col,k){const s=Math.sin(yaw),c=Math.cos(yaw);
 const P=(a,b,e)=>[x+a*c+e*s,ly+b,z-a*s+e*c];const hx=sx/2,hz=sz/2,x0=lx-hx,x1=lx+hx,z0=lz-hz,z1=lz+hz;
 const v=[P(x0,0,z0),P(x1,0,z0),P(x1,0,z1),P(x0,0,z1),P(x0,sy,z0),P(x1,sy,z0),P(x1,sy,z1),P(x0,sy,z1)];
 const R=[c,0,-s],F=[s,0,c];const kk=k||0;
 const f=(a,b,cc,d,n)=>{const st=g.v;for(const q of[a,b,cc,d])vert(g,q[0],q[1],q[2],n[0],n[1],n[2],col,1,kk===3?0:-1,0,kk,0);g.i.push(st,st+1,st+2,st,st+2,st+3);};
 f(v[4],v[5],v[6],v[7],[0,1,0]);f(v[0],v[1],v[5],v[4],[-F[0],0,-F[2]]);f(v[2],v[3],v[7],v[6],F);
 f(v[1],v[2],v[6],v[5],R);f(v[3],v[0],v[4],v[7],[-R[0],0,-R[2]]);}
const sh=(c,k)=>[c[0]*k,c[1]*k,c[2]*k];
const TYRE=[.09,.09,.1],GLASS=[.12,.16,.2],CHROME=[.7,.72,.74],BLACK=[.08,.08,.09];
const CARC=[[.92,.92,.9],[.75,.77,.8],[.12,.13,.15],[.62,.1,.1],[.16,.28,.52],[.85,.85,.8],[.35,.36,.38]];
const LIVERY=[[.75,.12,.1],[.1,.45,.25],[.12,.32,.62],[.85,.55,.1],[.9,.88,.8]];
const VIVID=[[.95,.2,.25],[.15,.6,.85],[.98,.75,.1],[.2,.7,.35],[.85,.3,.75],[.98,.45,.1]];
function wheel(g,x,z,yaw,lx,lz,d,w){obox(g,x,z,yaw,lx,0,lz,w,d,d,TYRE);obox(g,x,z,yaw,lx+(lx>0?.01:-.01),d*.3,lz,w*.9,d*.4,d*.4,CHROME);}
function drawProp(g,p,decor){const r=mulb(p.c);const x=p.x,z=p.z,y=p.yaw;const[L,W,H]=DIMS[p.t];
 if(p.t===PROP.car){const col=CARC[Math.floor(r()*CARC.length)];
  obox(g,x,z,y,0,.32,0,W,.62,L,col);obox(g,x,z,y,0,.94,-.15,W*.9,.5,L*.5,GLASS,3);obox(g,x,z,y,0,1.42,-.15,W*.86,.06,L*.46,col);
  obox(g,x,z,y,0,.55,L/2+.01,W*.7,.12,.04,[.95,.95,.85]);obox(g,x,z,y,0,.55,-L/2-.01,W*.75,.12,.04,[.7,.08,.06]);
  for(const a of[-1,1])for(const b of[-1,1])wheel(g,x,z,y,a*(W/2-.12),b*(L/2-.75),.62,.24);}
 else if(p.t===PROP.cng){const G2=[.13,.52,.24];
  obox(g,x,z,y,0,.35,-.25,W,.95,L*.62,G2);obox(g,x,z,y,0,.35,L*.28,W*.55,.75,L*.36,G2);
  obox(g,x,z,y,0,1.3,-.1,W*1.02,.45,L*.86,[.12,.12,.12]);obox(g,x,z,y,0,1.05,L*.3,W*.5,.35,.05,GLASS,3);
  obox(g,x,z,y,0,.75,-.25,W*1.01,.45,L*.4,[.1,.1,.1]);
  wheel(g,x,z,y,0,L/2-.3,.48,.16);for(const a of[-1,1])wheel(g,x,z,y,a*(W/2-.08),-L/2+.45,.48,.16);}
 else if(p.t===PROP.rickshaw){const hood=VIVID[Math.floor(r()*VIVID.length)],trim=VIVID[Math.floor(r()*VIVID.length)];
  obox(g,x,z,y,0,.55,-.45,W*.95,.18,.7,[.55,.08,.12]);obox(g,x,z,y,0,.73,-.72,W*.95,.55,.12,trim);
  obox(g,x,z,y,0,1.05,-.6,W,.75,.9,hood);obox(g,x,z,y,0,1.8,-.55,W*.9,.1,.8,sh(hood,.8));obox(g,x,z,y,0,1.1,-.12,W*1.02,.08,.08,trim);
  obox(g,x,z,y,0,.6,.35,.06,.06,1.1,[.25,.25,.28]);obox(g,x,z,y,0,.95,.75,.22,.06,.3,BLACK);obox(g,x,z,y,0,.95,.92,.6,.04,.04,CHROME);
  wheel(g,x,z,y,0,.85,.68,.06);for(const a of[-1,1])wheel(g,x,z,y,a*(W/2),-.55,.72,.06);}
 else if(p.t===PROP.bus){const col=LIVERY[Math.floor(r()*LIVERY.length)],stripe=LIVERY[Math.floor(r()*LIVERY.length)];
  obox(g,x,z,y,0,.45,0,W,1.25,L,col);obox(g,x,z,y,0,1.7,0,W*1.005,.95,L*.96,GLASS,3);obox(g,x,z,y,0,2.65,0,W,.5,L,[.9,.9,.88]);
  obox(g,x,z,y,0,1.05,0,W*1.01,.18,L*.98,stripe);obox(g,x,z,y,0,1.7,L/2-.05,W*.9,.9,.12,GLASS,3);
  for(const a of[-1,1])for(const b of[-1,.65,1])wheel(g,x,z,y,a*(W/2-.2),b*(L/2-1.6),.95,.32);}
 else if(p.t===PROP.truck){const cab=VIVID[Math.floor(r()*VIVID.length)],box=VIVID[Math.floor(r()*VIVID.length)],art=VIVID[Math.floor(r()*VIVID.length)];
  obox(g,x,z,y,0,.55,L/2-1.1,W,1.55,2.2,cab);obox(g,x,z,y,0,1.45,L/2-.05,W*.88,.6,.1,GLASS,3);obox(g,x,z,y,0,2.1,L/2-1.2,W*.95,.5,1.6,art);
  obox(g,x,z,y,0,.85,-1.0,W,2.0,L-2.4,box);obox(g,x,z,y,0,1.5,-1.0,W*1.01,.25,L-2.5,art);obox(g,x,z,y,0,2.4,-1.0,W*1.01,.5,L-2.4,sh(box,.75));
  obox(g,x,z,y,0,.45,0,W*.9,.25,L*.98,[.15,.15,.16]);
  for(const a of[-1,1])for(const b of[1,-.35,-.8])wheel(g,x,z,y,a*(W/2-.2),b*(L/2-1.2),1.0,.32);}
 else if(p.t===PROP.pole){const conc=[.62,.61,.58];obox(g,x,z,y,0,0,0,.28,9,.28,conc);obox(g,x,z,y,0,8.2,0,1.8,.14,.14,[.4,.4,.42]);
  obox(g,x,z,y,0,7.75,0,1.4,.12,.12,[.4,.4,.42]);for(const a of[-.8,0,.8])obox(g,x,z,y,a,8.34,0,.07,.14,.07,[.85,.85,.82]);
  if(r()<.25){obox(g,x,z,y,0,5.4,.32,.62,1.0,.55,[.3,.34,.3]);obox(g,x,z,y,0,6.4,.32,.66,.08,.6,[.25,.27,.25]);}
  if(r()<.5)obox(g,x,z,y,0,3.2,.16,.5,.7,.03,VIVID[Math.floor(r()*VIVID.length)]);
  if(decor>0&&r()<.35){const bc=VIVID[Math.floor(r()*VIVID.length)];obox(g,x,z,y,0,6.7,0,.9,1.45,.06,bc);obox(g,x,z,y,0,6.7,0,.92,.2,.08,sh(bc,.6));}}
 else if(p.t===PROP.stall){ // footpath tea stall / tong shop: counter faces the road (-X local)
  const tarp=[[.9,.25,.15],[.1,.55,.75],[.95,.75,.1],[.15,.6,.3]][Math.floor(r()*4)];
  obox(g,x,z,y,-.55,.55,0,.5,1.1,2.0,[.5,.38,.26]);obox(g,x,z,y,.55,.35,0,1.3,.7,2.2,[.42,.3,.2]);
  for(const a of[-1,1])for(const b of[-1,1])obox(g,x,z,y,a*1.0,0,b*.95,.09,2.2,.09,[.3,.3,.32]);
  obox(g,x,z,y,-.35,2.25,0,2.0,.08,2.3,tarp);obox(g,x,z,y,-1.3,1.95,0,.06,.35,2.3,sh(tarp,.7));
  obox(g,x,z,y,-1.1,.3,0,.45,.6,1.6,[.45,.34,.22]);
  obox(g,x,z,y,.9,1.15,.7,.5,.4,.5,[.85,.6,.2]);obox(g,x,z,y,.9,1.15,-.7,.5,.35,.4,[.2,.5,.3]);
  obox(g,x,z,y,-.9,2.5,0,.08,.5,2.0,[.95,.85,.15]);}
 else if(p.t===PROP.bin){const col=r()<.5?[.12,.4,.2]:[.15,.3,.55];
  obox(g,x,z,y,0,.45,0,.62,.9,.62,col);obox(g,x,z,y,0,.92,0,.66,.08,.66,[.08,.08,.09]);}}
function wire(g,a,b){const n=7,sag=.55,col=[.06,.06,.07];let prev=null;
 for(let i=0;i<=n;i++){const t=i/n,X=a[0]+(b[0]-a[0])*t,Z=a[2]+(b[2]-a[2])*t,Y=a[1]+(b[1]-a[1])*t-4*sag*t*(1-t);
  if(prev){const dx=X-prev[0],dz=Z-prev[2],L=Math.hypot(dx,dz)||1,px=-dz/L*.025,pz=dx/L*.025;const st=g.v;
   vert(g,prev[0]+px,prev[1],prev[2]+pz,0,1,0,col,1,-1,0,0,0);vert(g,X+px,Y,Z+pz,0,1,0,col,1,-1,0,0,0);vert(g,X-px,Y,Z-pz,0,1,0,col,1,-1,0,0,0);vert(g,prev[0]-px,prev[1],prev[2]-pz,0,1,0,col,1,-1,0,0,0);
   vert(g,prev[0],prev[1]+.025,prev[2],1,0,0,col,1,-1,0,0,0);vert(g,X,Y+.025,Z,1,0,0,col,1,-1,0,0,0);vert(g,X,Y-.025,Z,1,0,0,col,1,-1,0,0,0);vert(g,prev[0],prev[1]-.025,prev[2],1,0,0,col,1,-1,0,0,0);
   g.i.push(st,st+1,st+2,st,st+2,st+3,st+4,st+5,st+6,st+4,st+6,st+7);}
  prev=[X,Y,Z];}}
// upright cylinder (roof water tank): side quads + top fan
function cyl(g,x,y0,z,r,h,col,seg){seg=seg||10;
 for(let i=0;i<seg;i++){const a0=i/seg*Math.PI*2,a1=(i+1)/seg*Math.PI*2;
  const x0=x+Math.cos(a0)*r,z0=z+Math.sin(a0)*r,x1=x+Math.cos(a1)*r,z1=z+Math.sin(a1)*r;
  const nx=Math.cos((a0+a1)/2),nz=Math.sin((a0+a1)/2);
  quad(g,x0,y0,z0,x1,y0,z1,x1,y0+h,z1,x0,y0+h,z0,nx,0,nz,col,-1,0,-1,0,0,0);}
 const s1=g.v;vert(g,x,y0+h,z,0,1,0,col,1,-1,0,0,0);
 for(let i=0;i<seg;i++){const a=i/seg*Math.PI*2;vert(g,x+Math.cos(a)*r,y0+h,z+Math.sin(a)*r,0,1,0,col,1,-1,0,0,0);}
 for(let i=0;i<seg;i++)g.i.push(s1,s1+1+i,s1+1+((i+1)%seg));}
// cloth banner hanging from a cross-street cable (double-sided thin box + bottom stripe)
function drawBanner(g,b){const r=mulb(b.c);
 const cols=[[.85,.15,.15],[.1,.5,.2],[.1,.3,.7],[.95,.75,.1],[.85,.35,.7],[.1,.6,.6]];
 const col=cols[Math.floor(r()*cols.length)];
 obox(g,b.x,b.z,b.yaw,0,5.85,0,b.w,1.05,.07,col);
 obox(g,b.x,b.z,b.yaw,0,5.85,0,b.w,.22,.09,sh(col,.55));}
function mulb(seed){let a=seed>>>0;return()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}

// ---------- building structure helpers ----------
// centroid of a ring (chunk-local 0.1 m coords)
function ringCentroid(rg){let x=0,z=0;for(let i=0;i<rg.length;i+=2){x+=rg[i];z+=rg[i+1];}const n=rg.length/2;return[x/n,z/n];}
// ring scaled toward its centroid (stepped tower tops)
function scaleRing(rg,f){const[cx,cz]=ringCentroid(rg);const o=[];for(let i=0;i<rg.length;i+=2){o.push(cx+(rg[i]-cx)*f,cz+(rg[i+1]-cz)*f);}return o;}
// is every vertex and edge midpoint of `inner` strictly inside `outer`?
function ringInside(inner,outer){for(let i=0;i<inner.length;i+=2){if(!pip(inner[i],inner[i+1],outer))return false;
 const j=(i+2)%inner.length;if(!pip((inner[i]+inner[j])/2,(inner[i+1]+inner[j+1])/2,outer))return false;}return true;}
// shortest edge of a ring, in metres
function minEdge(rg){let m=1e9;for(let i=0,j=rg.length-2;i<rg.length;j=i,i+=2){m=Math.min(m,Math.hypot(rg[i]-rg[j],rg[i+1]-rg[j+1])/10);}return m;}
function ringBBox(rg){let x0=1e9,z0=1e9,x1=-1e9,z1=-1e9;for(let i=0;i<rg.length;i+=2){x0=Math.min(x0,rg[i]);x1=Math.max(x1,rg[i]);z0=Math.min(z0,rg[i+1]);z1=Math.max(z1,rg[i+1]);}return[x0,z0,x1,z1];}

function build(cx,cy,d,C,q){const g=G();const ox=cx*C,oz=cy*C;
 // decoration density by quality: low and ultra-low skip banners, cross-cables and roof tanks;
 // collision props and trees are never reduced (the server blocks the same spots).
 const decor=(q==='low'||q==='ultralow')?0:q==='medium'?0.6:1;
 quad(g,ox,0,oz,ox+C,0,oz,ox+C,0,oz+C,ox,0,oz+C,0,1,0,[.76,.73,.66],-1,0,-1,0,0,0);
 const rain=[];const palm=[];const coll=[];const cb=[];const cyMin=[];const cyMax=[];const floors=[];const stalls=[];
 if(d){
 for(const r of d.g||[]){const k=r[0];flatPoly(g,r[1],r[2],ox,oz,GY[k],GCOL[k]);}
 for(const r of d.r||[]){const cls=r[0];ribbon(g,r[3],ox,oz,r[1]/20,RY[cls],RCOL[cls],cls,r[2]/10);}
 for(const r of d.l||[]){const metro=r[0]===1,el=r[1]===1;ribbon(g,r[2],ox,oz,metro&&el?4.5:2,metro&&el?.5:.07,metro&&el?[.78,.77,.74]:[.45,.42,.38],9,el?11:0);}
 let bi=0;
 const seenRings=new Set(); // the pack lists a few buildings twice; drawing one twice z-fights
 for(const b of d.b||[]){bi++;const h=b[0]/10,t=b[1];const pal=PAL[t]||PAL[0];const s=(cx*7919+cy*104729+bi*2654435761)|0;
  const ringKey=b[2].join(',');if(seenRings.has(ringKey))continue;seenRings.add(ringKey);
  const base=pal[Math.floor(rnd(s)*pal.length)];const sh=.9+rnd(s*5)*.14;const col=[base[0]*sh,base[1]*sh,base[2]*sh];
  const kp=(t===6||t===9)?0:h;
  const bseed=rnd(s*101); // per-building seed, carried in wall vertex alpha for the city shader
  const glass=t===6||t===9;
  const rf=t===6?(rnd(s*9)<.5?[.52,.44,.38]:[.42,.52,.6]):[.64*sh,.62*sh,.58*sh];
  // stepped massing for tall blocks (not glass, no courtyard): the top one or
  // two storeys step back onto a podium, so tall buildings stop reading as
  // flat extruded slabs. The podium footprint is the collision footprint.
  let tower=null,podiumH=h;
  if(!glass&&!b[3]&&h>=21&&decor>0&&rnd(s*41)<0.75){
   const bb=ringBBox(b[2]);
   if(Math.min(bb[2]-bb[0],bb[3]-bb[1])>=80){ // footprint at least 8 m across
    const cand=scaleRing(b[2],0.7+0.08*rnd(s*43));
    if(minEdge(cand)>=1&&ringInside(cand,b[2])){tower=cand;podiumH=h-(h>=30?9.6:6.4);}
   }
  }
  const pcol=[col[0]*0.7,col[1]*0.7,col[2]*0.7]; // parapet: same facade, one shade darker
  const plan=isEnterableBuilding(b)?buildInteriorPlan(b[2],ox,oz,s,h):null;
  if(plan){
   const gfTop=Math.min(GF_H,podiumH);
   const f2Top=plan.stair?Math.min(GF_H*2,podiumH):gfTop;
   const {inCol,frameCol,flCol,ceilCol,bedCol,rugCol,propCol,floorSub}=plan.style;
   const litA=plan.lightsOn;
   for(const w of plan.wallSegs){
    const L=Math.hypot(w.x1-w.x0,w.z1-w.z0);
    const y0=w.yMin||0,y1=w.yMax!=null?Math.min(w.yMax,f2Top):gfTop;
    if(y1<=y0+0.02)continue;
    if(w.isInterior){
     quad(g,w.x0,y0,w.z0,w.x1,y0,w.z1,w.x1,y1,w.z1,w.x0,y1,w.z0,-w.inx,0,-w.inz,inCol,-1,0,-1,0,4,0,litA);
    }else{
     quad(g,w.x0,y0,w.z0,w.x1,y0,w.z1,w.x1,y1,w.z1,w.x0,y1,w.z0,-w.inx,0,-w.inz,col,0,y0,L,y1,1,kp,bseed);
    }
    quad(g,w.ix1,y0,w.iz1,w.ix0,y0,w.iz0,w.ix0,y1,w.iz0,w.ix1,y1,w.iz1,w.inx,0,w.inz,inCol,-1,0,-1,0,4,0,litA);
    if(w.isDoorJamb0){const dx=w.x1-w.x0,dz=w.z1-w.z0,dl=Math.hypot(dx,dz)||1;
     quad(g,w.ix0,y0,w.iz0,w.x0,y0,w.z0,w.x0,y1,w.z0,w.ix0,y1,w.iz0,-dx/dl,0,-dz/dl,frameCol,-1,0,-1,0,4,0,litA);}
    if(w.isDoorJamb1){const dx=w.x1-w.x0,dz=w.z1-w.z0,dl=Math.hypot(dx,dz)||1;
     quad(g,w.x1,y0,w.z1,w.ix1,y0,w.iz1,w.ix1,y1,w.iz1,w.x1,y1,w.z1,dx/dl,0,dz/dl,frameCol,-1,0,-1,0,4,0,litA);}
   }
   for(const ln of plan.lintels){
    const L=Math.hypot(ln.x1-ln.x0,ln.z1-ln.z0);
    if(gfTop>DOOR_H){
     if(ln.isInterior){
      quad(g,ln.x0,DOOR_H,ln.z0,ln.x1,DOOR_H,ln.z1,ln.x1,gfTop,ln.z1,ln.x0,gfTop,ln.z0,-ln.inx,0,-ln.inz,inCol,-1,0,-1,0,4,0,litA);
     }else{
      quad(g,ln.x0,DOOR_H,ln.z0,ln.x1,DOOR_H,ln.z1,ln.x1,gfTop,ln.z1,ln.x0,gfTop,ln.z0,-ln.inx,0,-ln.inz,col,0,DOOR_H,L,gfTop,1,kp,bseed);
     }
     quad(g,ln.ix1,DOOR_H,ln.iz1,ln.ix0,DOOR_H,ln.iz0,ln.ix0,gfTop,ln.iz0,ln.ix1,gfTop,ln.iz1,ln.inx,0,ln.inz,inCol,-1,0,-1,0,4,0,litA);
    }
    quad(g,ln.x0,DOOR_H,ln.z0,ln.x1,DOOR_H,ln.z1,ln.ix1,DOOR_H,ln.iz1,ln.ix0,DOOR_H,ln.iz0,0,-1,0,frameCol,-1,0,-1,0,4,0,litA);
   }
   for(const wn of plan.windows){
    // Window sill + top frame + side jambs + center mullion bar (open see-through PUBG style)
    quad(g,wn.x0,WIN_Y0,wn.z0,wn.x1,WIN_Y0,wn.z1,wn.ix1,WIN_Y0,wn.iz1,wn.ix0,WIN_Y0,wn.iz0,0,1,0,frameCol,-1,0,-1,0,4,0,litA);
    quad(g,wn.x0,WIN_Y1,wn.z0,wn.x1,WIN_Y1,wn.z1,wn.ix1,WIN_Y1,wn.iz1,wn.ix0,WIN_Y1,wn.iz0,0,-1,0,frameCol,-1,0,-1,0,4,0,litA);
    const wmx=(wn.x0+wn.x1)*0.5+wn.inx*0.22,wmz=(wn.z0+wn.z1)*0.5+wn.inz*0.22;
    const wyaw=Math.atan2(wn.x1-wn.x0,wn.z1-wn.z0);
    obox(g,wmx,wmz,wyaw,0,WIN_Y0,0,0.06,WIN_Y1-WIN_Y0,0.06,frameCol);
   }
   for(const dr of plan.doors){
    obox(g,dr.x,dr.z,dr.yaw,0,0.04,0.52,0.06,2.38,1.02,frameCol);
    obox(g,dr.x,dr.z,dr.yaw,0.05,1.05,0.88,0.04,0.05,0.14,[0.86,0.72,0.28]);
   }
   for(const wd of plan.wallDecor){
    if(wd.kind==='picture'){
     obox(g,wd.x,wd.z,wd.yaw,0,1.45,0,0.95,0.68,0.05,frameCol);
     obox(g,wd.x,wd.z,wd.yaw,0,1.51,0.03,0.80,0.55,0.02,rugCol);
    }else{
     obox(g,wd.x,wd.z,wd.yaw,0,2.05,0,0.38,0.38,0.05,frameCol);
     obox(g,wd.x,wd.z,wd.yaw,0,2.09,0.03,0.28,0.28,0.02,[0.94,0.94,0.92]);
    }
   }
   for(const lt of plan.lights){
    const ly=lt.y||gfTop;
    if(ly>f2Top+0.1)continue;
    obox(g,lt.x,lt.z,0,0,ly-0.12,0,0.42,0.06,0.42,frameCol);
    obox(g,lt.x,lt.z,0,0,ly-0.16,0,0.30,0.04,0.30,litA>0.5?[1.0,0.92,0.72]:[0.45,0.45,0.45]);
   }
   flatPoly(g,b[2],null,ox,oz,0.04,flCol,4,floorSub,litA);
   flatPoly(g,b[2],plan.stair?[plan.stair.holePack]:null,ox,oz,gfTop-0.04,ceilCol,4,4,litA);
   if(plan.stair&&f2Top>gfTop+0.1){
    flatPoly(g,b[2],[plan.stair.holePack],ox,oz,gfTop+0.04,flCol,4,floorSub,litA);
    flatPoly(g,b[2],null,ox,oz,f2Top-0.04,ceilCol,4,4,litA);
    const st=plan.stair,steps=12,stepH=GF_H/steps,stepD=st.len/steps;
    for(let si=0;si<steps;si++){
     const lz=((si+0.5)/steps-0.5)*st.len;
     obox(g,st.cx,st.cz,st.yaw,0,si*stepH,lz,st.w-0.10,stepH+0.02,stepD+0.04,propCol);
     if(si%3===0||si===steps-1){
      for(const side of[-1,1])obox(g,st.cx,st.cz,st.yaw,side*(st.w*0.5-0.05),si*stepH+stepH,lz,0.05,0.82,0.05,frameCol);
     }
    }
   }
   for(const f of plan.furniture){
    const fx=f.x,fz=f.z,fy=f.yaw,baseY=f.y||0;
    const ob=(lx,ly,lz,sx,sy,sz,c)=>obox(g,fx,fz,fy,lx,baseY+ly,lz,sx,sy,sz,c);
    if(f.kind==='bed'){
     ob(0,0.04,0,2.2,0.02,2.8,rugCol);
     ob(0,0.06,0,1.25,0.28,1.95,frameCol);
     ob(0,0.34,0.12,1.18,0.18,1.55,bedCol);
     ob(0,0.34,-0.75,1.18,0.16,0.35,[0.92,0.92,0.90]);
     ob(0,0.50,-0.72,0.75,0.11,0.30,[0.96,0.96,0.94]);
     ob(0,0.06,-0.96,1.28,0.72,0.08,frameCol);
     // bedside table + warm lamp
     ob(0.95,0.04,-0.70,0.46,0.50,0.46,propCol);
     ob(0.95,0.54,-0.70,0.16,0.22,0.16,[0.95,0.82,0.52]);
    }else if(f.kind==='table'||f.kind==='desk'){
     ob(0,0.72,0,1.35,0.07,0.85,propCol);
     for(const lx of[-0.58,0.58])for(const lz of[-0.34,0.34])ob(lx,0.04,lz,0.08,0.68,0.08,frameCol);
     ob(0,0.04,0.62,0.46,0.42,0.46,propCol);
     ob(0,0.46,0.81,0.46,0.42,0.07,propCol);
     if(f.kind==='desk'){ // monitor + books clutter
      ob(0,0.79,-0.22,0.54,0.36,0.05,[0.12,0.14,0.18]);
      ob(0.45,0.79,0.10,0.22,0.08,0.16,[0.75,0.22,0.20]);
     }else{ // cups & bottle clutter
      ob(-0.32,0.79,0.12,0.10,0.12,0.10,[0.92,0.92,0.90]);
      ob(0.28,0.79,-0.08,0.09,0.24,0.09,[0.20,0.52,0.28]);
     }
    }else if(f.kind==='sofa'){
     ob(0,0.04,0,2.1,0.02,1.4,rugCol);
     ob(0,0.06,0,1.8,0.38,0.82,bedCol);
     ob(0,0.44,-0.28,1.8,0.40,0.22,bedCol);
     for(const sx of[-0.80,0.80])ob(sx,0.44,0.05,0.18,0.24,0.72,bedCol);
    }else if(f.kind==='tvunit'){
     ob(0,0.04,0,1.75,0.52,0.50,propCol);
     ob(0,0.56,0,1.15,0.68,0.06,[0.10,0.12,0.15]);
     ob(-0.65,0.56,0.05,0.22,0.12,0.16,[0.22,0.42,0.72]);
    }else if(f.kind==='kitchen'||f.kind==='counter'){
     ob(-0.25,0.04,0,1.55,0.88,0.72,propCol);
     ob(-0.25,0.92,0,1.60,0.06,0.76,[0.86,0.86,0.84]);
     if(f.kind==='kitchen'){
      ob(0.85,0.04,0,0.68,1.75,0.68,[0.88,0.90,0.92]); // fridge
      ob(-0.65,0.98,0,0.46,0.05,0.44,[0.15,0.16,0.18]); // stove
     }else{
      ob(-0.55,0.98,0,0.26,0.22,0.24,[0.82,0.64,0.32]); // shop jars/boxes
      ob(0.15,0.98,0,0.32,0.18,0.26,[0.74,0.24,0.22]);
     }
    }else if(f.kind==='toilet'){
     const cer=[0.94,0.95,0.96],tile=[0.82,0.86,0.88];
     ob(-0.25,0.04,0,0.48,0.38,0.56,cer);
     ob(-0.25,0.42,-0.18,0.46,0.38,0.20,cer);
     ob(0.38,0.04,-0.05,0.56,0.78,0.46,tile);
     ob(0.38,0.82,-0.05,0.46,0.08,0.38,cer);
     ob(0.38,1.05,-0.24,0.44,0.56,0.04,[0.64,0.76,0.84]); // mirror
    }else if(f.kind==='wardrobe'||f.kind==='shelf'){
     if(f.kind==='wardrobe'){
      ob(0,0.04,0,1.25,2.05,0.58,propCol);
      ob(0,0.06,0.29,1.18,1.95,0.03,frameCol);
     }else{
      for(const lx of[-0.60,0.60])for(const lz of[-0.24,0.24])ob(lx,0.04,lz,0.06,1.90,0.06,frameCol);
      for(const sy of[0.18,0.85,1.52])ob(0,sy,0,1.30,0.05,0.54,propCol);
      ob(-0.28,0.90,0,0.36,0.32,0.34,bedCol);
      ob(0.25,1.57,0,0.34,0.26,0.30,rugCol);
     }
    }else if(f.kind==='crate'){
     ob(0,0.04,0,1.05,0.95,1.05,propCol);
     ob(0,0.99,0,0.95,0.06,0.95,frameCol);
     ob(0.35,1.05,0.15,0.32,0.26,0.32,bedCol);
    }else if(f.kind==='plant'){
     ob(0,0.04,0,0.34,0.38,0.34,[0.58,0.32,0.20]);
     ob(0,0.42,0,0.48,0.52,0.48,[0.20,0.52,0.22]);
    }
   }
   if(tower){
    if(podiumH>f2Top+0.05)walls(g,b[2],ox,oz,f2Top,podiumH,col,podiumH,bseed);
    flatPoly(g,b[2],[tower],ox,oz,podiumH,rf);
    walls(g,tower,ox,oz,podiumH,h,col,h,bseed);
    flatPoly(g,tower,null,ox,oz,h,rf);
    walls(g,b[2],ox,oz,podiumH,podiumH+0.9,pcol,podiumH+0.9,bseed);
    walls(g,tower,ox,oz,h,h+0.9,pcol,h+0.9,bseed);
   }else{
    if(h>f2Top+0.05)walls(g,b[2],ox,oz,f2Top,h,col,kp,bseed);
    flatPoly(g,b[2],null,ox,oz,h,rf);
    if(!glass&&decor>0)walls(g,b[2],ox,oz,h,h+0.9,pcol,h+0.9,bseed);
   }
  }else if(tower){
   walls(g,b[2],ox,oz,0,podiumH,col,podiumH,bseed);
   flatPoly(g,b[2],[tower],ox,oz,podiumH,rf);
   walls(g,tower,ox,oz,podiumH,h,col,h,bseed);
   flatPoly(g,tower,null,ox,oz,h,rf);
   walls(g,b[2],ox,oz,podiumH,podiumH+0.9,pcol,podiumH+0.9,bseed); // podium parapet
   walls(g,tower,ox,oz,h,h+0.9,pcol,h+0.9,bseed); // tower parapet
  }else{
   walls(g,b[2],ox,oz,0,h,col,kp,bseed);if(b[3])for(const hr of b[3])walls(g,hr,ox,oz,0,h,col,kp,bseed);
   flatPoly(g,b[2],b[3],ox,oz,h,rf);
   if(!glass&&decor>0)walls(g,b[2],ox,oz,h,h+0.9,pcol,h+0.9,bseed); // parapet: real roof edge
  }
  // roof furniture sits on the roof surface actually under it: the tower roof
  // when stepped and inside the tower, else the main roof; never over a void.
  const roofAt=(x,z)=>{
   if(tower){if(pip(x,z,tower))return h;if(pip(x,z,b[2]))return podiumH;return -1;}
   if(b[3])for(const hr of b[3])if(pip(x,z,hr))return -1;
   return pip(x,z,b[2])?h:-1;};
  const [mcx,mcz]=ringCentroid(b[2]);
  if(t!==6&&h>9&&rnd(s*13)<.55){const ry=roofAt(mcx,mcz);
   if(ry>0)box(g,ox+mcx/10,oz+mcz/10,2.2,ry,ry+1.8,rnd(s*17)<.6?[.2,.22,.25]:[.85,.85,.82]);}
  if(t!==6&&h>9&&decor>0&&rnd(s*19)<0.45*decor){ // black/white plastic water tank on the roof
   const bb=ringBBox(b[2]);
   const nt=rnd(s*23)<0.3?2:1;
   for(let k=0;k<nt;k++){
    const lx=mcx+(rnd(s*29+k*7)-.5)*Math.min(5,(bb[2]-bb[0])*0.35);
    const lz=mcz+(rnd(s*31+k*11)-.5)*Math.min(5,(bb[3]-bb[1])*0.35);
    const ry=roofAt(lx,lz);
    if(ry>0){const tc=rnd(s*37+k*13)<0.5?[0.09,0.09,0.1]:[0.88,0.88,0.86];
     cyl(g,ox+lx/10,ry,oz+lz/10,0.95,1.35,tc);cyl(g,ox+lx/10,ry+1.35,oz+lz/10,0.8,0.12,[0.05,0.05,0.06]);}}}
  if(plan){
   for(const bx of plan.collBoxes){const wr=bx.ring;const st=coll.length;let x0=1e9,z0=1e9,x1=-1e9,z1=-1e9;
    for(let i=0;i<wr.length;i+=2){const X=wr[i],Z=wr[i+1];coll.push(X,Z);x0=Math.min(x0,X);x1=Math.max(x1,X);z0=Math.min(z0,Z);z1=Math.max(z1,Z);}
    cb.push(st,coll.length,x0,z0,x1,z1);cyMin.push(bx.yMin);cyMax.push(bx.yMax);}
   if(plan.floorSurface)floors.push(plan.floorSurface);
  }else{
   const ring=b[2];const st=coll.length;let x0=1e9,z0=1e9,x1=-1e9,z1=-1e9;
   for(let i=0;i<ring.length;i+=2){const X=ox+ring[i]/10,Z=oz+ring[i+1]/10;coll.push(X,Z);x0=Math.min(x0,X);x1=Math.max(x1,X);z0=Math.min(z0,Z);z1=Math.max(z1,Z);}
   cb.push(st,coll.length,x0,z0,x1,z1);cyMin.push(0);cyMax.push(h);
  }}
 const pr=genProps(d,cx,cy,C,decor);
 for(const t of pr.trees){(t.k===1?palm:rain).push(t.x,t.z,t.s,t.yaw);
  const ring=treeRing(t);const st=coll.length;let x0=1e9,z0=1e9,x1=-1e9,z1=-1e9;
  for(let i=0;i<ring.length;i+=2){coll.push(ring[i],ring[i+1]);x0=Math.min(x0,ring[i]);x1=Math.max(x1,ring[i]);z0=Math.min(z0,ring[i+1]);z1=Math.max(z1,ring[i+1]);}
  cb.push(st,coll.length,x0,z0,x1,z1);cyMin.push(0);cyMax.push(10);}
 // tea-stall positions (for the market-murmur ambience zone): stalls only,
 // so the main thread never has to re-run the prop generator.
 for(const p of pr.props)if(p.t===PROP.stall)stalls.push(p.x,p.z);
 for(const p of pr.props){drawProp(g,p,decor);const ring=propRing(p);const st=coll.length;let x0=1e9,z0=1e9,x1=-1e9,z1=-1e9;
  for(let i=0;i<ring.length;i+=2){coll.push(ring[i],ring[i+1]);x0=Math.min(x0,ring[i]);x1=Math.max(x1,ring[i]);z0=Math.min(z0,ring[i+1]);z1=Math.max(z1,ring[i+1]);}
  cb.push(st,coll.length,x0,z0,x1,z1);cyMin.push(0);cyMax.push(10);}
 for(const w of pr.wires)wire(g,[w[0],w[1],w[2]],[w[3],w[4],w[5]]);
 for(const b of pr.banners)drawBanner(g,b);
 }
 return{p:new Float32Array(g.p),n:new Float32Array(g.n),c:new Float32Array(g.c),u:new Float32Array(g.u),k:new Float32Array(g.k),i:new Uint32Array(g.i),
  t:new Float32Array(rain),tp:new Float32Array(palm),st:new Float32Array(stalls),coll:new Float32Array(coll),cb:new Float32Array(cb),
  cyMin:new Float32Array(cyMin),cyMax:new Float32Array(cyMax),floors,nb:(d&&d.b||[]).length};}
let busy=false;const q=[];
onmessage=e=>{const m=e.data;if(m.type==='init'){BASE=m.base;return;}if(m.type==='build'){q.push(m);pump();}};
async function pump(){if(busy)return;busy=true;
 // fetch the packs for every queued chunk up front — nearest first, since
 // the queue is distance-sorted by focus() — so pack downloads run in
 // parallel with chunk builds instead of one slow fetch per build in turn.
 for(const m of q)getPack(Math.floor(m.cx/m.P),Math.floor(m.cy/m.P));
 while(q.length){const m=q.shift();
 const pk=await getPack(Math.floor(m.cx/m.P),Math.floor(m.cy/m.P));const d=pk[m.cx+'_'+m.cy];
 const r=build(m.cx,m.cy,d,m.C,m.q);
 postMessage({type:'chunk',cx:m.cx,cy:m.cy,r},[r.p.buffer,r.n.buffer,r.c.buffer,r.u.buffer,r.k.buffer,r.i.buffer,r.t.buffer,r.tp.buffer,r.st.buffer,r.coll.buffer,r.cb.buffer,r.cyMin.buffer,r.cyMax.buffer]);}
 busy=false;}
