const maxPoints=4096;
const dot=(a,b)=>a.reduce((sum,v,i)=>sum+v*b[i],0);
const subtract=(a,b)=>a.map((v,i)=>v-b[i]);
const cross=(a,b)=>a.map((_,i)=>a[(i+1)%3]*b[(i+2)%3]-a[(i+2)%3]*b[(i+1)%3]);
const unit=a=>a.map(v=>v/Math.hypot(...a));
const ringArea=ring=>ring.reduce((sum,p,i)=>{const q=ring[(i+1)%ring.length];return sum+p[0]*q[1]-p[1]*q[0];},0)/2;
const version='step3-face-profile';
export const isFaceProject=file=>/\.step3-profile\.json$/i.test(file?.name||'');
export const canExtractFace=snap=>snap?.kind==='face'&&/^(plane|planar\b)/i.test(snap.face?.type||'');

function inside(point,ring){
 let result=false;
 for(let i=0,j=ring.length-1;i<ring.length;j=i++){
  const [x,y]=ring[i],[u,v]=ring[j];
  if((y>point[1])!==(v>point[1])&&point[0]<(u-x)*(point[1]-y)/(v-y)+x)result=!result;
 }
 return result;
}
function intersects(a,b,c,d){
 const side=(p,q,r)=>(q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]);
 return [0,1].every(i=>Math.max(Math.min(a[i],b[i]),Math.min(c[i],d[i]))<=Math.min(Math.max(a[i],b[i]),Math.max(c[i],d[i])))&&
  side(a,b,c)*side(a,b,d)<=0&&side(c,d,a)*side(c,d,b)<=0;
}
export function validateFaceLoops(loops){
 if(!Array.isArray(loops)||!loops.length||loops.length>128)throw Error('A face profile needs one outline and up to 127 holes.');
 let count=0;
 for(const ring of loops){
  if(!Array.isArray(ring)||ring.length<3||(count+=ring.length)>maxPoints||
     !ring.every(p=>Array.isArray(p)&&p.length===2&&p.every(v=>Number.isFinite(v)&&Math.abs(v)<=1e8))||
     Math.abs(ringArea(ring))<1e-10)throw Error('Use closed, finite contours with at most 4,096 total points.');
 }
 for(const [i,ring] of loops.entries()){
  if(i&&!inside(ring[0],loops[0]))throw Error('Every hole must lie inside the outer contour.');
  for(let edge=0;edge<ring.length;edge++){
   const a=ring[edge], b=ring[(edge+1)%ring.length];
   if(Math.hypot(...subtract(a,b))<1e-8)throw Error('Remove repeated points from the contour.');
   for(let k=i;k<loops.length;k++){
    const other=loops[k];
    for(let j=k===i?edge+2:0;j<other.length;j++){
     if(k===i&&edge===0&&j===ring.length-1)continue;
     if(intersects(a,b,other[j],other[(j+1)%other.length]))throw Error('Contours cannot cross or touch.');
    }
   }
  }
  if(i&&loops.slice(1,i).some(other=>inside(ring[0],other)||inside(other[0],ring)))throw Error('Hole contours cannot contain one another.');
 }
 return loops.map((ring,i)=>(ringArea(ring)>0)===(i===0)?ring:[...ring].reverse());
}

export function extractFaceProfile(snap){
 if(!canExtractFace(snap))throw Error('Select a planar CAD surface to extract its boundary.');
 const {part,face}=snap,geometry=part.geometry;
 const positions=geometry.getAttribute('position'),indices=geometry.index?.array;
 if(!indices)throw Error('No indexed geometry is available for this face.');
 const triangles=face.triangles;
 const count=triangles?.length??(face.last-face.first+1);
 if(!Number.isInteger(count)||count<1||count>150000)throw Error('This face exceeds the extraction budget or has no boundary data.');
 const point=i=>[positions.getX(i),positions.getY(i),positions.getZ(i)];
 const buffer=new Map(),points=[];
 const id=p=>{
  const key=p.map(v=>Math.round(v*1e5)).join(',');
  if(!buffer.has(key)){buffer.set(key,points.length);points.push(p);}
  return buffer.get(key);
 };
 const edges=new Map();
 let largest=[0,0,0];
 for(let i=0;i<count;i++){
  const at=3*(triangles?.[i]??(face.first+i));
  if(at<0||at+2>=indices.length)throw Error('Selected face contains invalid triangle references.');
  const vertices=[0,1,2].map(j=>point(indices[at+j]));
  const area=cross(subtract(vertices[1],vertices[0]),subtract(vertices[2],vertices[0]));
  if(dot(area,area)>dot(largest,largest))largest=area;
  const ids=vertices.map(id);
  if(new Set(ids).size!==3)continue;
  for(let j=0;j<3;j++){
   const a=ids[j],b=ids[(j+1)%3],key=a<b?a+':'+b:b+':'+a;
   const edge=edges.get(key);
   if(edge){if(++edge.count>2)throw Error('The face has a non-manifold boundary.');}
   else edges.set(key,{a,b,count:1});
  }
 }
 if(!Math.hypot(...largest))throw Error('This face has no usable area.');
 const n=face.normal&&Math.hypot(...face.normal)?unit(face.normal):unit(largest);
 const origin=points[0],seed=Math.abs(n[0])<.9?[1,0,0]:[0,1,0];
 const u=unit(seed.map((v,i)=>v-dot(seed,n)*n[i])),v=cross(n,u);
 const relative=p=>subtract(p,origin);
 const tolerance=Math.max(1e-5,...(part.stats?.size||[]).map(value=>value*5e-7));
 if(points.some(p=>Math.abs(dot(relative(p),n))>tolerance))throw Error('The selected surface is not flat enough to extract as a profile.');
 const xy=p=>[dot(relative(p),u),dot(relative(p),v)];
 const neighbors=new Map();
 for(const {a,b,count} of edges.values())if(count===1){
  for(const [from,to] of [[a,b],[b,a]]){
   if(!neighbors.has(from))neighbors.set(from,[]);
   neighbors.get(from).push(to);
  }
 }
 if(!neighbors.size||neighbors.size>maxPoints||[...neighbors.values()].some(list=>list.length!==2)){
  throw Error('This face does not have a closed, unbranched boundary within the extraction budget.');
 }
 const seen=new Set(),rings=[];
 for(const first of neighbors.keys()){
  if(seen.has(first))continue;
  const ring=[];
  let current=first,previous=-1;
  do{
   if(seen.has(current))throw Error('The face boundary intersects itself.');
   seen.add(current);ring.push(xy(points[current]));
   const next=neighbors.get(current).find(i=>i!==previous);
   previous=current;current=next;
  }while(current!==first);
  rings.push(ring);
 }
 rings.sort((a,b)=>Math.abs(ringArea(b))-Math.abs(ringArea(a)));
 const lower=[0,1].map(i=>Math.min(...rings[0].map(p=>p[i])));
 const flatten=p=>subtract(xy(p),lower);
 const loops=validateFaceLoops(rings.map(ring=>ring.map(p=>subtract(p,lower))));
 const selectedEdges=new Set(face.edgeIds||[]);
 const nativeEdges=part.stats?.exact?part.edges?.filter(edge=>selectedEdges.has(edge.id)):null;
 const entities=nativeEdges?.length?nativeEdges.flatMap(edge=>nativeEntities(edge,flatten)):null;
 return {loops,entities,fidelity:entities?.length?'Native CAD edges. General curves use sampled points.':'Browser mesh boundary. Curved edges are approximated.'};
}

function nativeEntities(edge,flatten){
 const points=edge.points.map(flatten);
 if(points.length<2)return [];
 if(edge.type==='Line')return [{kind:'LINE',points:[points[0],points.at(-1)]}];
 if(edge.type==='Circle'&&edge.signature?.length===3&&edge.radius>0){
  const [a,b,c]=edge.signature.map(flatten);
  if(Math.hypot(...subtract(a,c))<=edge.radius*1e-7){
   return [{kind:'CIRCLE',center:a.map((v,i)=>(v+b[i])/2),radius:edge.radius}];
  }
  const [x,y]=subtract(b,a),[u,v]=subtract(c,a),d=2*(x*v-y*u);
  if(Math.abs(d)>1e-10){
   const center=[a[0]+((x*x+y*y)*v-(u*u+v*v)*y)/d,a[1]+(x*(u*u+v*v)-u*(x*x+y*y))/d];
   const angles=[a,b,c].map(p=>(Math.atan2(p[1]-center[1],p[0]-center[0])*180/Math.PI+360)%360);
   const [start,mid,end]=angles;
   const forward=(mid-start+360)%360<(end-start+360)%360;
   return [{kind:'ARC',center,radius:edge.radius,start:forward?start:end,end:forward?end:start}];
  }
 }
 return [{kind:'LWPOLYLINE',points,closed:false}];
}

export function faceProfileDxf(profile){
 const rows=[0,'SECTION',2,'HEADER',9,'$ACADVER',1,'AC1015',9,'$INSUNITS',70,4,0,'ENDSEC',0,'SECTION',2,'ENTITIES'];
 const add=(...values)=>rows.push(...values);
 const xy=(point,offset=0)=>add(10+offset,point[0],20+offset,point[1],30+offset,0);
 const entities=profile.entities?.length?profile.entities:profile.loops.map(points=>({kind:'LWPOLYLINE',points,closed:true}));
 for(const entity of entities){
  add(0,entity.kind,100,'AcDbEntity',8,'FACE');
  if(entity.kind==='LINE'){add(100,'AcDbLine');xy(entity.points[0]);xy(entity.points[1],1);}
  else if(entity.kind==='CIRCLE'||entity.kind==='ARC'){
   add(100,'AcDbCircle');xy(entity.center);add(40,entity.radius);
   if(entity.kind==='ARC')add(100,'AcDbArc',50,entity.start,51,entity.end);
  }else{
   add(100,'AcDbPolyline',90,entity.points.length,70,entity.closed?1:0);
   for(const [x,y] of entity.points)add(10,x,20,y);
  }
 }
 add(0,'ENDSEC',0,'EOF');
 return rows.join('\n')+'\n';
}

export function faceProject(name,loops,plane='XY',offset=0){
 if(typeof name!=='string'||!name.trim()||name.length>120)throw Error('Enter a valid profile project name.');
 if(!['XY','XZ','YZ'].includes(plane)||!Number.isFinite(offset)||Math.abs(offset)>1e8)throw Error('Enter a valid sketch plane and offset.');
 return {format:version,version:1,name:name.trim(),plane,offset,loops:validateFaceLoops(loops)};
}
export async function readFaceProject(file){
 if(file.size>512*1024)throw Error('Face profile projects are limited to 512 KiB.');
 const value=JSON.parse(await file.text());
 if(value?.format!==version||value.version!==1)throw Error('Invalid step3 face profile project.');
 return faceProject(value.name,value.loops,value.plane,value.offset);
}
