// Measurements use source mesh coordinates in millimetres, never exploded transforms.
export function meshStats(positions,indices){
 const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
 for(let i=0;i<positions.length;i++) {min[i%3]=Math.min(min[i%3],positions[i]);max[i%3]=Math.max(max[i%3],positions[i]);}
 let area=0,signedVolume=0;const edges=new Map();
 const point=i=>Array.from(positions.slice(i*3,i*3+3));
 const key=p=>p.map(v=>Object.is(v,-0)?0:v).join(',');
 for(let i=0;i<indices.length;i+=3){
  const a=point(indices[i]),b=point(indices[i+1]),c=point(indices[i+2]);
  const u=b.map((v,j)=>v-a[j]),v=c.map((v,j)=>v-a[j]);
  area+=Math.hypot(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0])/2;
  // Shift to a local origin for stable signed volume at large world coordinates.
  const aa=a.map((v,j)=>v-min[j]),bb=b.map((v,j)=>v-min[j]),cc=c.map((v,j)=>v-min[j]);
  signedVolume+=(aa[0]*(bb[1]*cc[2]-bb[2]*cc[1])+aa[1]*(bb[2]*cc[0]-bb[0]*cc[2])+aa[2]*(bb[0]*cc[1]-bb[1]*cc[0]))/6;
  const keys=[key(a),key(b),key(c)];
  for(let j=0;j<3;j++){const p=keys[j],q=keys[(j+1)%3],k=p<q?`${p}|${q}`:`${q}|${p}`;const entry=edges.get(k)||[0,0];entry[0]++;entry[1]+=p<q?1:-1;edges.set(k,entry);}
 }
 const closed=Array.from(edges.values()).every(([count,balance])=>count===2&&balance===0);
 return{min,max,size:max.map((v,i)=>v-min[i]),area,volume:closed?Math.abs(signedVolume):null,closed,triangles:indices.length/3};
}
export function boxGap(a,b){return Math.hypot(...a.min.map((v,i)=>Math.max(0,b.min[i]-a.max[i],v-b.max[i])));}
export function proximityCandidates(parts,threshold=1){
 const hits=[];
 for(let i=0;i<parts.length;i++)for(let j=i+1;j<parts.length;j++){const gap=boxGap(parts[i].stats,parts[j].stats);if(gap<=threshold)hits.push({a:parts[i].name,b:parts[j].name,boxGap:gap});}
 return hits;
}
