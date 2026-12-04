'use strict';
importScripts('/engine/step-mesh.js','/engine/occt-import-js.js');
let kernel;
self.onmessage=async({data})=>{
 try{
  const bytes=data.bytes;
  if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>8*1024*1024)throw Error('Choose a nonempty STEP file up to 8 MiB.');
  if(!/ISO-10303-21\s*;/i.test(new TextDecoder().decode(bytes.subarray(0,256))))throw Error('This file is not STEP Part 21 data.');
  kernel ||= occtimportjs({locateFile:()=>'/engine/occt-import-js.wasm'});
  const occt=await kernel;
  self.postMessage({stage:'ready'});
  const start=performance.now();
  const result=occt.ReadStepFile(bytes,{linearUnit:'millimeter',linearDeflectionType:'absolute_value',linearDeflection:.05,angularDeflection:.5});
  const {meshStats}=await import('/geometry.mjs');
  const meshes=adaptStepMeshes(result).map(m=>({...m,stats:meshStats(m.positions,m.index)}));
  self.postMessage({ok:true,meshes,milliseconds:performance.now()-start},meshes.flatMap(m=>[m.positions.buffer,m.index.buffer,...(m.normals?[m.normals.buffer]:[])]));
 }catch(e){self.postMessage({ok:false,error:String(e.message||e).slice(0,300)});}
};
