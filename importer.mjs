const browserFormats=[
 {id:'step',label:'STEP',extensions:['.step','.stp'],kind:'brep',import:true},
 {id:'stl',label:'STL',extensions:['.stl'],kind:'mesh',import:true}
];
const extensionOf=file=>'.'+file.name.split('.').pop().toLowerCase();
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export class ModelImporter{
 constructor(scene,{progress,loaded,gap,failed}){this.scene=scene;this.callbacks={progress,loaded,gap,failed};this.serial=0;this.active=null;this.currentJob=null;this.capabilities={native:false,maxFileBytes:8*1024*1024,formats:browserFormats};}
 async initialize(){try{const r=await fetch('/api/capabilities');if(r.ok){const detected=await r.json();if(!detected.native)detected.formats=browserFormats;this.capabilities=detected;}}catch{}return this.capabilities;}
 async cancel(){this.serial++;this.active?.abort();this.xhr?.abort();if(this.stage){this.scene.discardImport(this.stage);this.stage=null;}if(this.pendingJob){fetch(`/api/jobs/${this.pendingJob}/cancel`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{});this.pendingJob=null;}}
 accepts(file){return this.capabilities.formats.some(format=>format.import&&format.extensions.includes(extensionOf(file)));}
 async read(file,inspectionView=null){
  if(!this.accepts(file))throw Error('This format cannot be opened here. Check the File formats panel for supported files and export options.');
  const cap=this.capabilities.native?this.capabilities.maxFileBytes:8*1024*1024;
  if(!file.size||file.size>cap)throw Error(`Choose a nonempty model file up to ${Math.round(cap/1024/1024)} MiB.`);
  await this.cancel();const ticket=this.serial;this.active=new AbortController();const start=performance.now();
  try{if(this.capabilities.native){if(this.currentJob){await fetch(`/api/jobs/${this.currentJob}/cancel`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:this.active.signal});}const id=await this.upload(file,ticket);if(ticket!==this.serial){fetch(`/api/jobs/${id}/cancel`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{});return;}this.pendingJob=id;await this.loadJob(id,file.name,ticket,start,{sourceFile:file,inspectionView});}else{await this.browserImport(file,ticket,start,inspectionView);}}catch(error){if(ticket===this.serial){if(this.stage){this.scene.discardImport(this.stage);this.stage=null;}if(this.pendingJob){fetch(`/api/jobs/${this.pendingJob}/cancel`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{});this.pendingJob=null;}this.callbacks.failed(error.message||String(error));}}
 }
 upload(file,ticket){return new Promise((resolve,reject)=>{const xhr=this.xhr=new XMLHttpRequest();xhr.open('POST','/api/jobs');xhr.setRequestHeader('Content-Type',/\.(step|stp)$/i.test(file.name)?'application/step':'application/octet-stream');xhr.setRequestHeader('X-File-Name',encodeURIComponent(file.name));xhr.upload.onprogress=e=>{if(ticket===this.serial)this.callbacks.progress(`Sending to local engine · ${Math.round(e.loaded/file.size*100)}%`,Math.round(e.loaded/file.size*20));};xhr.onload=()=>{try{const data=JSON.parse(xhr.responseText);if(xhr.status!==202)throw Error(data.error||data.message||`Local import rejected (${xhr.status}).`);if(!/^[a-f0-9]{16,64}$/.test(data.id))throw Error('Invalid local job identifier.');resolve(data.id);}catch(e){reject(e);}};xhr.onerror=()=>reject(Error('Could not reach the local geometry engine.'));xhr.onabort=()=>reject(Error('Import cancelled.'));xhr.send(file);});}
 async loadJob(id,name,ticket,start=performance.now(),source={}){
  let job;
  while(ticket===this.serial){const response=await fetch(`/api/jobs/${id}`,{signal:this.active?.signal});if(!response.ok)throw Error(`Local model is unavailable (${response.status}).`);job=await response.json();if(job.state==='error'||job.state==='cancelled')throw Error(job.message||job.error||'Native import stopped.');if(job.state==='ready'&&job.metadata)break;this.callbacks.progress(job.message||'Importing CAD topology…',Math.min(70,20+(Number(job.progress)||0)*.5));await pause(400);}
  if(ticket!==this.serial)return;const meta=job.metadata;if(!meta?.meshes?.length||meta.meshes.length>10000||meta.triangleCount>2000000)throw Error('Native scene exceeds the rendering budget.');
  const stage=this.stage=this.scene.beginImport(meta.origin);let index=0;
  for(const mesh of meta.meshes){if(ticket!==this.serial)return;if(!Number.isInteger(mesh.id)||mesh.vertexCount<1||mesh.indexCount<3||mesh.indexCount%3||mesh.byteLength!==mesh.vertexCount*12+mesh.indexCount*4)throw Error('Invalid native mesh contract.');
   const response=await fetch(`/api/jobs/${id}/mesh/${mesh.id}`,{signal:this.active?.signal});if(!response.ok)throw Error('Could not read a native mesh.');const bytes=await response.arrayBuffer();if(bytes.byteLength!==mesh.byteLength)throw Error('Native mesh byte count mismatch.');
   this.scene.addPart(mesh,new Float32Array(bytes,0,mesh.vertexCount*3),new Uint32Array(bytes,mesh.vertexCount*12,mesh.indexCount),stage);index++;this.callbacks.progress(`Preparing component ${index} of ${meta.meshes.length}`,70+index/meta.meshes.length*28);await new Promise(requestAnimationFrame);
  }
  if(ticket!==this.serial)return;this.scene.commitImport(stage);this.stage=null;this.currentJob=id;this.pendingJob=null;this.currentMetadata=meta;
  try{sessionStorage.setItem('step-inspect-job',JSON.stringify({id,name}));}catch{}
  this.callbacks.loaded({name,engine:meta.engine||'FreeCAD / OpenCascade',native:true,metadata:meta,milliseconds:performance.now()-start,...source});this.pollGap(id,ticket);
 }
 async resume(){let saved;try{saved=JSON.parse(sessionStorage.getItem('step-inspect-job'));}catch{}if(!this.capabilities.native||!saved?.id||!/^[a-f0-9]{16,64}$/.test(saved.id))return false;this.active=new AbortController();const ticket=this.serial;try{await this.loadJob(saved.id,saved.name||'STEP assembly',ticket);return true;}catch{try{sessionStorage.removeItem('step-inspect-job');}catch{}return false;}}
 async pollGap(id,ticket){while(ticket===this.serial&&this.currentJob===id){try{const response=await fetch(`/api/jobs/${id}/gap`,{signal:this.active?.signal});if(!response.ok)throw Error(`Gap analysis unavailable (${response.status}).`);const result=await response.json();if(ticket!==this.serial)return;this.gapResult=result;this.callbacks.gap(result);if(result.state==='ready'||result.state==='error'||result.state==='cancelled')return;}catch(e){if(ticket===this.serial)this.callbacks.gap({state:'error',message:e.message});return;}await pause(600);}}
 async browserWorkerInput(format,bytes,signal){
  return {message:{bytes,format},transfer:[bytes.buffer]};
 }

 decodeBrowser(input,signal){
  const phases={
   engine:['Starting the STEP engine',16],
   tessellate:['Converting STEP surfaces to a display mesh',30],
   stl:['Reading STL triangles',30],
   analyze:['Checking mesh dimensions and surfaces',60]
  };
  return new Promise((resolve,reject)=>{
   const worker=new Worker('/worker.js');
   const finish=(error,result)=>{
    clearTimeout(timer);
    signal.removeEventListener('abort',abort);
    worker.terminate();
    if(error)reject(error);else resolve(result);
   };
   const abort=()=>finish(signal.reason);
   const timer=setTimeout(()=>finish(Error('Model conversion exceeded 60 seconds. Try a simpler export.')),60000);
   if(signal.aborted){abort();return;}
   signal.addEventListener('abort',abort,{once:true});
   worker.onmessage=({data})=>{
    if(data.stage){
     const phase=phases[data.stage];
     if(phase)this.callbacks.progress(...phase);
     return;
    }
    if(data.ok)finish(null,data);
    else finish(Error(data.error));
   };
   worker.onerror=()=>finish(Error('The model converter could not start or complete.'));
   try{worker.postMessage(input.message,input.transfer);}catch(error){finish(error);}
  });
 }

 async browserImport(file,ticket,start,inspectionView){
  const signal=this.active.signal;
  const format=extensionOf(file)==='.stl'?'stl':'step';
  this.callbacks.progress('Reading '+format.toUpperCase()+' file',5);
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(ticket!==this.serial)return;
  const input=await this.browserWorkerInput(format,bytes,signal);
  if(ticket!==this.serial)return;
  const {meshes,largePreview}=await this.decodeBrowser(input,signal);
  if(ticket!==this.serial)return;

  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(const mesh of meshes)for(let axis=0;axis<3;axis++){
   min[axis]=Math.min(min[axis],mesh.stats.min[axis]);
   max[axis]=Math.max(max[axis],mesh.stats.max[axis]);
  }
  const origin=min.map((value,axis)=>(value+max[axis])/2);
  const stage=this.stage=this.scene.beginImport(origin);
  this.callbacks.progress('Preparing '+meshes.length+' components for display',72);
  let sliceStart=performance.now();
  for(const [id,mesh] of meshes.entries()){
   for(let i=0;i<mesh.positions.length;i++)mesh.positions[i]-=origin[i%3];
   mesh.stats.min=mesh.stats.min.map((value,axis)=>value-origin[axis]);
   mesh.stats.max=mesh.stats.max.map((value,axis)=>value-origin[axis]);
   const local=point=>point.map((value,axis)=>value-origin[axis]);
   const vertices=(mesh.vertices||[]).map(local);
   const edges=(mesh.edges||[]).map(edge=>({...edge,points:edge.points.map(local)}));
   this.scene.addPart({...mesh,id,vertices,edges,faces:mesh.faces||[]},mesh.positions,mesh.index,stage);
   if(id+1<meshes.length&&performance.now()-sliceStart>=8){
    this.callbacks.progress('Preparing component '+(id+1)+' of '+meshes.length,72+(id+1)/meshes.length*24);
    await (globalThis.scheduler?.yield?.()??pause(0));
    if(ticket!==this.serial)return;
    sliceStart=performance.now();
   }
  }
  this.callbacks.progress('Opening the 3D view',98);
  this.scene.commitImport(stage);
  this.stage=null;
  this.currentJob=null;
  this.gapResult=null;
  try{sessionStorage.removeItem('step-inspect-job');}catch{}
  const warnings=format==='stl'?['STL coordinates are interpreted as millimetres.']:
   largePreview?['Large STEP preview uses 0.12 mm linear tessellation.']:undefined;
  const metadata=warnings?{geometryKind:'mesh',sourceFormat:format,warnings}:undefined;
  this.callbacks.loaded({name:file.name,native:false,engine:'Browser mesh preview',metadata,
   milliseconds:performance.now()-start,sourceFile:file,inspectionView});
  this.callbacks.gap({state:'unavailable',message:'Exact clearance checks are available in the native workspace.'});
 }
}
