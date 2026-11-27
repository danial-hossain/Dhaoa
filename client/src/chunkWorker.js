import earcut from 'earcut';
// Geometry worker: fetches map packs and builds one merged mesh per 500 m chunk.

// ---------- geometry worker: pack fetch + chunk mesh building ----------
let BASE='';const packs=new Map();
async function getPack(px,py){const k=px+'_'+py;if(packs.has(k))return packs.get(k);
 const p=fetch(BASE+'packs/p_'+k+'.json').then(r=>r.ok?r.json():{}).catch(()=>({}));packs.set(k,p);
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
function quad(g,ax,ay,az,bx,by,bz,cx,cy,cz,dx,dy,dz,nx,ny,nz,col,u0,v0,u1,v1,k,kp){
 const s=g.v;vert(g,ax,ay,az,nx,ny,nz,col,1,u0,v0,k,kp);vert(g,bx,by,bz,nx,ny,nz,col,1,u1,v0,k,kp);vert(g,cx,cy,cz,nx,ny,nz,col,1,u1,v1,k,kp);vert(g,dx,dy,dz,nx,ny,nz,col,1,u0,v1,k,kp);
 g.i.push(s,s+1,s+2,s,s+2,s+3);}
function flatPoly(g,outer,holes,ox,oz,y,col){
 const pts=[];const hi=[];for(let i=0;i<outer.length;i++)pts.push(outer[i]/10);
 if(holes)for(const h of holes){hi.push(pts.length/2);for(let i=0;i<h.length;i++)pts.push(h[i]/10);}
 const tri=earcut(pts,hi.length?hi:null,2);if(!tri.length)return;const s=g.v;
 for(let i=0;i<pts.length;i+=2)vert(g,ox+pts[i],y,oz+pts[i+1],0,1,0,col,1,-1,0,0,0);
 for(let i=0;i<tri.length;i++)g.i.push(s+tri[i]);}
function walls(g,ring,ox,oz,h,col,kp){let u=0;const n=ring.length/2;
 for(let i=0;i<n;i++){const j=(i+1)%n;const ax=ox+ring[2*i]/10,az=oz+ring[2*i+1]/10,bx=ox+ring[2*j]/10,bz=oz+ring[2*j+1]/10;
  const dx=bx-ax,dz=bz-az,L=Math.hypot(dx,dz);if(L<.01)continue;const nx=dz/L,nz=-dx/L;
  quad(g,ax,0,az,bx,0,bz,bx,h,bz,ax,h,az,nx,0,nz,col,u,0,u+L,h,1,kp);u+=L;}}
function box(g,x,z,w,y0,y1,col){const a=w/2;
 const s=[[x-a,z-a,x+a,z-a,0,-1],[x+a,z-a,x+a,z+a,1,0],[x+a,z+a,x-a,z+a,0,1],[x-a,z+a,x-a,z-a,-1,0]];
 for(const q of s)quad(g,q[0],y0,q[1],q[2],y0,q[3],q[2],y1,q[3],q[0],y1,q[1],q[4],0,q[5],col,-1,0,-1,0,0,0);}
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
function build(cx,cy,d,C){const g=G();const ox=cx*C,oz=cy*C;
 quad(g,ox,0,oz,ox+C,0,oz,ox+C,0,oz+C,ox,0,oz+C,0,1,0,[.76,.73,.66],-1,0,-1,0,0,0);
 const trees=[];const coll=[];const cb=[];
 if(d){
 for(const r of d.g||[]){const k=r[0];flatPoly(g,r[1],r[2],ox,oz,GY[k],GCOL[k]);
  if(k===1||k===3){const ring=r[1];let x0=1e9,z0=1e9,x1=-1e9,z1=-1e9;for(let i=0;i<ring.length;i+=2){x0=Math.min(x0,ring[i]);x1=Math.max(x1,ring[i]);z0=Math.min(z0,ring[i+1]);z1=Math.max(z1,ring[i+1]);}
   const sp=(k===3?70:110);let sd=(cx*131+cy*977+ring.length)|0;
   for(let x=x0;x<x1;x+=sp)for(let z=z0;z<z1;z+=sp){if(trees.length>4800)break;sd++;const jx=x+(rnd(sd)-.5)*sp,jz=z+(rnd(sd*3)-.5)*sp;
    if(pip(jx,jz,ring))trees.push(ox+jx/10,oz+jz/10,.75+rnd(sd*7)*.6,rnd(sd*11)*6.28);}}}
 for(const r of d.r||[]){const cls=r[0];ribbon(g,r[3],ox,oz,r[1]/20,RY[cls],RCOL[cls],cls,r[2]/10);}
 for(const r of d.l||[]){const metro=r[0]===1,el=r[1]===1;ribbon(g,r[2],ox,oz,metro&&el?4.5:2,metro&&el?.5:.07,metro&&el?[.78,.77,.74]:[.45,.42,.38],9,el?11:0);}
 let bi=0;
 for(const b of d.b||[]){bi++;const h=b[0]/10,t=b[1];const pal=PAL[t]||PAL[0];const s=(cx*7919+cy*104729+bi*2654435761)|0;
  const base=pal[Math.floor(rnd(s)*pal.length)];const sh=.9+rnd(s*5)*.14;const col=[base[0]*sh,base[1]*sh,base[2]*sh];
  const kp=(t===6||t===9)?0:h;
  walls(g,b[2],ox,oz,h,col,kp);if(b[3])for(const hr of b[3])walls(g,hr,ox,oz,h,col,kp);
  const rf=t===6?(rnd(s*9)<.5?[.52,.44,.38]:[.42,.52,.6]):[.64*sh,.62*sh,.58*sh];
  flatPoly(g,b[2],b[3],ox,oz,h,rf);
  if(t!==6&&h>9&&rnd(s*13)<.55){let mx=0,mz=0;const rg=b[2];for(let i=0;i<rg.length;i+=2){mx+=rg[i];mz+=rg[i+1];}mx/=rg.length/2;mz/=rg.length/2;
   if(pip(mx,mz,rg))box(g,ox+mx/10,oz+mz/10,2.2,h,h+1.8,rnd(s*17)<.6?[.2,.22,.25]:[.85,.85,.82]);}
  const ring=b[2];const st=coll.length;let x0=1e9,z0=1e9,x1=-1e9,z1=-1e9;
  for(let i=0;i<ring.length;i+=2){const X=ox+ring[i]/10,Z=oz+ring[i+1]/10;coll.push(X,Z);x0=Math.min(x0,X);x1=Math.max(x1,X);z0=Math.min(z0,Z);z1=Math.max(z1,Z);}
  cb.push(st,coll.length,x0,z0,x1,z1);}
 }
 return{p:new Float32Array(g.p),n:new Float32Array(g.n),c:new Float32Array(g.c),u:new Float32Array(g.u),k:new Float32Array(g.k),i:new Uint32Array(g.i),
  t:new Float32Array(trees),coll:new Float32Array(coll),cb:new Float32Array(cb),nb:(d&&d.b||[]).length};}
let busy=false;const q=[];
onmessage=e=>{const m=e.data;if(m.type==='init'){BASE=m.base;return;}if(m.type==='build'){q.push(m);pump();}};
async function pump(){if(busy)return;busy=true;while(q.length){const m=q.shift();
 const pk=await getPack(Math.floor(m.cx/m.P),Math.floor(m.cy/m.P));const d=pk[m.cx+'_'+m.cy];
 const r=build(m.cx,m.cy,d,m.C);
 postMessage({type:'chunk',cx:m.cx,cy:m.cy,r},[r.p.buffer,r.n.buffer,r.c.buffer,r.u.buffer,r.k.buffer,r.i.buffer,r.t.buffer,r.coll.buffer,r.cb.buffer]);}
 busy=false;}
