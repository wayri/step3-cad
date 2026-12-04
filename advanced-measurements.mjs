const subtract=(a,b)=>a.map((v,i)=>v-b[i]);
const length=a=>Math.hypot(...a);
const unit=a=>{const n=length(a);if(!(n>1e-12))throw Error('Choose distinct points or a nondegenerate direction.');return a.map(v=>v/n);};
export const singleModes=new Set(['length','area','volume','curvature','thickness','thinness']);
export function featureValue(kind,snap){
 const base={kind,pointA:snap.point,exact:!!snap.part.stats.exact};
 if(kind==='volume'){const value=snap.part.stats.volume;if(value==null)throw Error('Volume requires a closed, valid solid.');return {...base,value,unit:'mm³',details:base.exact?'CAD component volume':'Mesh estimate'};}
 if(kind==='area'&&Number.isFinite(snap.face?.area))return {...base,value:snap.face.area,unit:'mm²',details:'CAD face area',exact:true};
 if(kind==='length'){if(snap.kind!=='edge')throw Error('Point to a CAD edge.');return {...base,value:snap.edge.length,unit:'mm',details:'CAD edge length'+(snap.edge.radius?` · radius ${snap.edge.radius.toPrecision(6)} mm`:''),exact:true};}
 return null;
}
export function angleValue(anchors,kind){
 let a,b,vertex,details;
 if(kind==='angle-points'){
  if(anchors.length<3)return null;
  vertex=anchors[1].point;a=subtract(anchors[0].point,vertex);b=subtract(anchors[2].point,vertex);details='Three-point angle · second point is the vertex';
 }else{
  if(anchors.length<2)return null;
  const [first,second]=anchors;
  if(first.kind==='edge'&&second.kind==='edge'){a=first.edge?.direction;b=second.edge?.direction;details='Acute angle between supporting edge axes';}
  else if(first.kind==='face'&&second.kind==='face'&&/plane/i.test(first.face?.type)&&/plane/i.test(second.face?.type)){a=first.normal;b=second.normal;details='Acute angle between planar face normals';}
  if(!a||!b)throw Error('Choose two straight edges or two planar faces; use three-point angle for other features.');
  vertex=first.point;
 }
 a=unit(a);b=unit(b);let cosine=a.reduce((sum,v,i)=>sum+v*b[i],0);
 if(kind!=='angle-points'&&cosine<0){b=b.map(v=>-v);cosine=-cosine;}
 const radians=Math.acos(Math.max(-1,Math.min(1,cosine)));
 return {kind,value:radians*180/Math.PI,unit:'°',details,pointA:vertex,directions:[a,b],radians,exact:kind!=='angle-points'};
}
