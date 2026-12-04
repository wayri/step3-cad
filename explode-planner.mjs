// Display-only removal directions. No radial fallback or disassembly solver.
const dot=(a,b)=>a.reduce((sum,v,i)=>sum+v*b[i],0);
function unit(value){if(!Array.isArray(value)||value.length!==3||!value.every(Number.isFinite))return null;const length=Math.hypot(...value);return length>1e-12?value.map(v=>v/length):null;}
function canonical(axis){const i=axis.findIndex(v=>Math.abs(v)>1e-8);return axis[i]<0?axis.map(v=>-v):axis;}
function grouped(items){const groups=[];for(const {axis,weight} of items){const v=unit(axis);if(!v||!Number.isFinite(weight)||weight<=0)continue;const group=groups.find(g=>Math.abs(dot(g.axis,v))>.995);if(group)group.weight+=weight;else groups.push({axis:canonical(v),weight});}return groups.sort((a,b)=>b.weight-a.weight);}
function dominant(groups){return groups.length&&(!groups[1]||groups[0].weight>groups[1].weight*1.25)?groups[0]:null;}

export function removalAxis(part){
 const explicit=unit(part.explodeDirection||part.disassembly?.direction);
 if(explicit)return {axis:explicit,source:'Explicit removal direction',explicit:true};
 const faces=part.faces||[],cylinders=grouped(faces.filter(f=>/^(Cylinder|Cone)$/.test(f.type)).map(f=>({axis:f.axis,weight:f.area}))),planes=grouped(faces.filter(f=>f.type==='Plane').map(f=>({axis:f.normal,weight:f.area})));
 const cylinder=dominant(cylinders),plane=dominant(planes);
 if(cylinder&&(!plane||cylinder.weight>plane.weight||Math.abs(dot(cylinder.axis,plane.axis))>.995))return {axis:cylinder.axis,source:plane&&plane.weight>cylinder.weight?'Inferred face / hole axis':'Inferred cylindrical axis'};
 if(plane)return {axis:plane.axis,source:'Inferred planar normal'};
 // Mesh-only import: dominant surface normals can identify panels, not clips.
 if(!faces.length&&part.geometry){const position=part.geometry.attributes.position,index=part.geometry.index;const samples=[],count=index?.count||position.count,stride=Math.max(1,Math.ceil(count/60000))*3;for(let i=0;i+2<count;i+=stride){const points=[0,1,2].map(j=>{const n=index?index.array[i+j]:i+j;return [position.getX(n),position.getY(n),position.getZ(n)];}),a=points[1].map((v,j)=>v-points[0][j]),b=points[2].map((v,j)=>v-points[0][j]),cross=[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];samples.push({axis:cross,weight:Math.hypot(...cross)});}const normal=dominant(grouped(samples));if(normal)return {axis:normal.axis,source:'Inferred mesh face normal'};}
 return {axis:null,source:'Removal direction needed'};
}

export function planExplosion(parts){
 if(!parts.length)return [];
 const center=p=>p.stats.min.map((v,i)=>v/2+p.stats.max[i]/2);
 const weight=p=>p.stats.volume??p.stats.min.reduce((v,n,i)=>v*Math.max(0,p.stats.max[i]-n),1);
 const anchor=parts.reduce((a,p)=>weight(p)>weight(a)?p:a),origin=center(anchor);
 const size=parts.reduce((max,p)=>Math.max(max,...p.stats.max.map((v,i)=>v-p.stats.min[i])),1);
 return parts.map(part=>{const result=removalAxis(part);if(part===anchor&&!result.explicit)return {...result,axis:null,source:'Stationary reference part',distance:0};if(!result.axis)return {...result,distance:0};const projection=dot(center(part).map((v,i)=>v-origin[i]),result.axis),sign=result.explicit?1:projection< -1e-8?-1:1;return {...result,axis:result.axis.map(v=>v*sign||0),distance:size*.65+Math.abs(projection)*.5};});
}
