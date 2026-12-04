'use strict';
let kernel;
self.onmessage=async({data})=>{
 try{
  const bytes=data.bytes;
  if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>8*1024*1024)throw Error('Choose a nonempty model file up to 8 MiB.');
  if(data.format==='stl'){
   self.postMessage({stage:'stl'});
   const {parseStl}=await import('/stl-mesh.mjs');
   const {meshStats}=await import('/geometry.mjs');
   const mesh=parseStl(bytes);
   const stats={...meshStats(mesh.positions,mesh.index),exact:false};
   self.postMessage({ok:true,meshes:[{...mesh,name:'STL mesh',stats}]},[mesh.positions.buffer,mesh.index.buffer]);
   return;
  }
  if(!/ISO-10303-21\s*;/i.test(new TextDecoder().decode(bytes.subarray(0,256))))throw Error('This file is not STEP Part 21 data.');
  if(!kernel){
   self.postMessage({stage:'engine'});
   importScripts('/engine/step-mesh.js','/engine/occt-import-js.js');
   kernel=occtimportjs({locateFile:()=>'/engine/occt-import-js.wasm'});
  }
  const occt=await kernel;
  self.postMessage({stage:'tessellate'});
  const start=performance.now();
  const largePreview=bytes.length>=1024*1024;
  const result=occt.ReadStepFile(bytes,{linearUnit:'millimeter',linearDeflectionType:'absolute_value',
   linearDeflection:largePreview ? .12 : .05,angularDeflection:largePreview ? .7 : .5});
  self.postMessage({stage:'analyze'});
  const [{meshStats},{stepPreviewTopology}]=await Promise.all([import('/geometry.mjs'),import('/step-preview-topology.mjs')]);
  const meshes=adaptStepMeshes(result).map(({faceRanges,...mesh})=>({
   ...mesh,...stepPreviewTopology(mesh.positions,mesh.index,faceRanges),
   stats:{...meshStats(mesh.positions,mesh.index),exact:false}
  }));
  self.postMessage({ok:true,meshes,largePreview,milliseconds:performance.now()-start},meshes.flatMap(m=>[m.positions.buffer,m.index.buffer,...(m.normals?[m.normals.buffer]:[])]));
 }catch(e){self.postMessage({ok:false,error:String(e.message||e).slice(0,300)});}
};
