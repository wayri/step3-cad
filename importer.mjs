export const MAX_BROWSER_FILE_BYTES=1024*1024*1024;
const COMPANION_ORIGIN='http://127.0.0.1:8769';
const browserFormats=[
 {id:'step',label:'STEP',extensions:['.step','.stp'],kind:'brep',import:true},
 {id:'stl',label:'STL',extensions:['.stl'],kind:'mesh',import:true}
];
const extensionOf=file=>'.'+file.name.split('.').pop().toLowerCase();
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// Background-safe micro-yield: MessageChannel is not paused like requestAnimationFrame when tab is hidden.
function yieldToMain(){
 if(typeof document!=='undefined'&&!document.hidden&&typeof requestAnimationFrame==='function'){
  return new Promise(resolve=>requestAnimationFrame(resolve));
 }
 if(typeof MessageChannel==='function'){
  return new Promise(resolve=>{const ch=new MessageChannel();ch.port1.onmessage=()=>resolve();ch.port2.postMessage(null);});
 }
 return pause(0);
}
function withWebLock(name,work){
 if(typeof navigator!=='undefined'&&navigator.locks?.request){
  return navigator.locks.request(name,{mode:'exclusive'},work);
 }
 return work();
}
function setTabTitle(text){
 try{if(typeof document!=='undefined')document.title=text;}catch{}
}

export class ModelImporter{
 constructor(scene,{progress,loaded,gap,failed}){this.scene=scene;this.callbacks={progress,loaded,gap,failed};this.serial=0;this.active=null;this.currentJob=null;this.apiBase='';this.capabilities={native:false,maxFileBytes:MAX_BROWSER_FILE_BYTES,formats:browserFormats};}
 async initialize(){
  // 1. Same-origin local server check (when served from http://127.0.0.1:8769)
  const isExt=typeof location!=='undefined'&&/^(?:chrome|moz)-extension:$/i.test(location.protocol);
  if(!isExt){
   try{
    const r=await fetch('/api/capabilities');
    if(r.ok){
     const detected=await r.json();
     if(!detected.native){detected.formats=browserFormats;detected.maxFileBytes=MAX_BROWSER_FILE_BYTES;}
     this.capabilities=detected;
     this.apiBase='';
     return this.capabilities;
    }
   }catch{}
  }
  // 2. Optional local native FreeCAD engine companion auto-detect for extension mode (fast 600ms probe)
  if(isExt){
   this.capabilities.browserExtension=true;
   try{
    const ctrl=new AbortController();
    const t=setTimeout(()=>ctrl.abort(),600);
    const r=await fetch(COMPANION_ORIGIN+'/api/capabilities',{signal:ctrl.signal});
    clearTimeout(t);
    if(r.ok){
     const detected=await r.json();
     if(detected.native){
      detected.browserExtension=true;
      detected.companionConnected=true;
      this.capabilities=detected;
      this.apiBase=COMPANION_ORIGIN;
      return this.capabilities;
     }
    }
   }catch{}
  }
  return this.capabilities;
 }
 apiUrl(path){return this.apiBase+path;}
 async cancel(){this.serial++;this.active?.abort();this.xhr?.abort();if(this.stage){this.scene.discardImport(this.stage);this.stage=null;}if(this.pendingJob){fetch(this.apiUrl(`/api/jobs/${this.pendingJob}/cancel`),{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{});this.pendingJob=null;}}
 accepts(file){return this.capabilities.formats.some(format=>format.import&&format.extensions.includes(extensionOf(file)));}
 reportProgress(fileName,message,percent){
  this.callbacks.progress(message,percent);
  setTabTitle(`⏳ ${Math.round(percent)}% · ${fileName} — step3 CAD`);
 }
 async read(file,inspectionView=null,{throwOnError=false}={}){
  if(!this.accepts(file))throw Error('This format cannot be opened here. Check the File formats panel for supported files and export options.');
  const cap=this.capabilities.native?this.capabilities.maxFileBytes:MAX_BROWSER_FILE_BYTES;
  if(!file.size||file.size>cap)throw Error(`Choose a nonempty model file up to ${Math.round(cap/1024/1024)} MiB.`);
  await this.cancel();const ticket=this.serial;this.active=new AbortController();const start=performance.now();
  return withWebLock('step3-cad-import',async()=>{
   try{
    if(!this.capabilities.native&&file.size>=32*1024*1024&&this.capabilities.browserExtension){
     await this.initialize();
    }
    if(this.capabilities.native){
     if(this.currentJob){await fetch(this.apiUrl(`/api/jobs/${this.currentJob}/cancel`),{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:this.active.signal});}
     const id=await this.upload(file,ticket);
     if(ticket!==this.serial){fetch(this.apiUrl(`/api/jobs/${id}/cancel`),{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{});return false;}
     this.pendingJob=id;
     await this.loadJob(id,file.name,ticket,start,{sourceFile:file,inspectionView});
    }else{
     await this.browserImport(file,ticket,start,inspectionView);
    }
    if(ticket===this.serial)setTabTitle(`${file.name} — step3 CAD`);
    return ticket===this.serial;
   }catch(error){
    if(ticket===this.serial){
     if(this.stage){this.scene.discardImport(this.stage);this.stage=null;}
     if(this.pendingJob){fetch(this.apiUrl(`/api/jobs/${this.pendingJob}/cancel`),{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{});this.pendingJob=null;}
     setTabTitle(`⚠ Import failed — step3 CAD`);
     this.callbacks.failed(error.message||String(error));
     if(throwOnError)throw error;
    }
    return false;
   }
  });
 }
 upload(file,ticket){return new Promise((resolve,reject)=>{const xhr=this.xhr=new XMLHttpRequest();xhr.open('POST',this.apiUrl('/api/jobs'));xhr.setRequestHeader('Content-Type',/\.(step|stp)$/i.test(file.name)?'application/step':'application/octet-stream');xhr.setRequestHeader('X-File-Name',encodeURIComponent(file.name));xhr.upload.onprogress=e=>{if(ticket===this.serial&&e.lengthComputable)this.reportProgress(file.name,`Sending to local engine · ${Math.round(e.loaded/e.total*100)}%`,Math.round(e.loaded/e.total*20));};xhr.onload=()=>{try{const data=JSON.parse(xhr.responseText);if(xhr.status!==202)throw Error(data.error||data.message||`Local import rejected (${xhr.status}).`);if(!/^[a-f0-9]{16,64}$/.test(data.id))throw Error('Invalid local job identifier.');resolve(data.id);}catch(e){reject(e);}};xhr.onerror=()=>reject(Error('Could not reach the local geometry engine.'));xhr.onabort=()=>reject(Error('Import cancelled.'));xhr.send(file);});}
 async loadJob(id,name,ticket,start=performance.now(),source={}){
  let job;
  while(ticket===this.serial){const response=await fetch(this.apiUrl(`/api/jobs/${id}`),{signal:this.active?.signal});if(!response.ok)throw Error(`Local model is unavailable (${response.status}).`);job=await response.json();if(job.state==='error'||job.state==='cancelled')throw Error(job.message||job.error||'Native import stopped.');if(job.state==='ready'&&job.metadata)break;this.reportProgress(name,job.message||'Importing CAD topology…',Math.min(70,20+(Number(job.progress)||0)*.5));await pause(400);}
  if(ticket!==this.serial)return;const meta=job.metadata;if(!meta?.meshes?.length||meta.meshes.length>25000||meta.triangleCount>10000000)throw Error('Native scene exceeds the rendering budget.');
  const stage=this.stage=this.scene.beginImport(meta.origin);let index=0;let sliceStart=performance.now();
  for(const mesh of meta.meshes){if(ticket!==this.serial)return;if(!Number.isInteger(mesh.id)||mesh.vertexCount<1||mesh.indexCount<3||mesh.indexCount%3||mesh.byteLength!==mesh.vertexCount*12+mesh.indexCount*4)throw Error('Invalid native mesh contract.');
   const response=await fetch(this.apiUrl(`/api/jobs/${id}/mesh/${mesh.id}`),{signal:this.active?.signal});if(!response.ok)throw Error('Could not read a native mesh.');const bytes=await response.arrayBuffer();if(bytes.byteLength!==mesh.byteLength)throw Error('Native mesh byte count mismatch.');
   this.scene.addPart(mesh,new Float32Array(bytes,0,mesh.vertexCount*3),new Uint32Array(bytes,mesh.vertexCount*12,mesh.indexCount),stage);index++;
   if(index<meta.meshes.length&&performance.now()-sliceStart>=24){
    this.reportProgress(name,`Preparing component ${index} of ${meta.meshes.length}`,70+index/meta.meshes.length*28);
    await yieldToMain();
    if(ticket!==this.serial)return;
    sliceStart=performance.now();
   }
  }
  if(ticket!==this.serial)return;this.scene.commitImport(stage);this.stage=null;this.currentJob=id;this.pendingJob=null;this.currentMetadata=meta;
  try{sessionStorage.setItem('step-inspect-job',JSON.stringify({id,name}));}catch{}
  this.callbacks.loaded({name,engine:meta.engine||'FreeCAD / OpenCascade',native:true,metadata:meta,milliseconds:performance.now()-start,...source});this.pollGap(id,ticket);
 }
 async resume(){let saved;try{saved=JSON.parse(sessionStorage.getItem('step-inspect-job'));}catch{}if(!this.capabilities.native||!saved?.id||!/^[a-f0-9]{16,64}$/.test(saved.id))return false;this.active=new AbortController();const ticket=this.serial;try{await this.loadJob(saved.id,saved.name||'STEP assembly',ticket);return true;}catch{try{sessionStorage.removeItem('step-inspect-job');}catch{}return false;}}
 async pollGap(id,ticket){while(ticket===this.serial&&this.currentJob===id){try{const response=await fetch(this.apiUrl(`/api/jobs/${id}/gap`),{signal:this.active?.signal});if(!response.ok)throw Error(`Gap analysis unavailable (${response.status}).`);const result=await response.json();if(ticket!==this.serial)return;this.gapResult=result;this.callbacks.gap(result);if(result.state==='ready'||result.state==='error'||result.state==='cancelled')return;}catch(e){if(ticket===this.serial)this.callbacks.gap({state:'error',message:e.message});return;}await pause(600);}}
 async browserWorkerInput(format,bytes,signal){
  return {message:{bytes,format},transfer:[bytes.buffer]};
 }

 decodeBrowser(input,signal,fileBytes=0,fileName='model'){
  const phases={
   engine:['Starting the STEP engine',14],
   tessellate:['Converting STEP surfaces to a display mesh',28],
   retry:['Retrying STEP tessellation at coarser detail for large assembly',44],
   stl:['Reading STL triangles',30],
   analyze:['Checking mesh dimensions and surfaces',60]
  };
  const fileMiB=fileBytes/(1024*1024);
  // Generous timeout (up to 30 minutes) so background-tabbed 200-300+ MiB imports never get prematurely killed
  const timeoutMs=Math.min(1800000,Math.max(120000,Math.round(120000+fileMiB*4000)));
  return new Promise((resolve,reject)=>{
   const worker=new Worker('/worker.js');
   const finish=(error,result)=>{
    clearTimeout(timer);
    signal.removeEventListener('abort',abort);
    worker.terminate();
    if(error)reject(error);else resolve(result);
   };
   const abort=()=>finish(signal.reason);
   const timer=setTimeout(()=>finish(Error(`Model conversion exceeded ${Math.round(timeoutMs/60000)} minutes. For 200–300+ MiB STEP assemblies, run start-viewer.cmd so the extension uses the 64-bit native FreeCAD engine.`)),timeoutMs);
   if(signal.aborted){abort();return;}
   signal.addEventListener('abort',abort,{once:true});
   worker.onmessage=({data})=>{
    if(data.stage){
     const phase=phases[data.stage];
     if(phase)this.reportProgress(fileName,data.detail||phase[0],phase[1]);
     return;
    }
    if(data.ok)finish(null,data);
    else finish(Error(data.error));
   };
   worker.onerror=event=>{
    const detail=event?.message?` (${event.message})`:'';
    finish(Error(`Browser WASM converter ran out of memory or stopped${detail}. For 200–300+ MiB STEP files, start the local native FreeCAD engine (start-viewer.cmd) — the extension will connect automatically.`));
   };
   worker.onmessageerror=()=>finish(Error('The converted mesh was too large to transfer from the browser worker. Start the local native FreeCAD engine (start-viewer.cmd) for streaming large assemblies.'));
   try{worker.postMessage(input.message,input.transfer);}catch(error){finish(error);}
  });
 }

 async browserImport(file,ticket,start,inspectionView){
  const signal=this.active.signal;
  const format=extensionOf(file)==='.stl'?'stl':'step';
  const sizeMiB=(file.size/(1024*1024)).toFixed(1);
  this.reportProgress(file.name,`Reading ${format.toUpperCase()} file (${sizeMiB} MiB)`,5);
  let bytes;
  try{
   bytes=new Uint8Array(await file.arrayBuffer());
  }catch(err){
   throw Error(`Could not read ${sizeMiB} MiB file into browser memory (${err?.message||err}). Run start-viewer.cmd to stream large files through the 64-bit native engine.`);
  }
  if(ticket!==this.serial)return;
  const input=await this.browserWorkerInput(format,bytes,signal);
  if(ticket!==this.serial)return;
  const {meshes,largePreview,linearDeflection,simplifiedTopology}=await this.decodeBrowser(input,signal,file.size,file.name);
  if(ticket!==this.serial)return;

  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(const mesh of meshes)for(let axis=0;axis<3;axis++){
   min[axis]=Math.min(min[axis],mesh.stats.min[axis]);
   max[axis]=Math.max(max[axis],mesh.stats.max[axis]);
  }
  const origin=min.map((value,axis)=>(value+max[axis])/2);
  const stage=this.stage=this.scene.beginImport(origin);
  this.reportProgress(file.name,'Preparing '+meshes.length+' components for display',72);
  let sliceStart=performance.now();
  for(const [id,mesh] of meshes.entries()){
   for(let i=0;i<mesh.positions.length;i++)mesh.positions[i]-=origin[i%3];
   mesh.stats.min=mesh.stats.min.map((value,axis)=>value-origin[axis]);
   mesh.stats.max=mesh.stats.max.map((value,axis)=>value-origin[axis]);
   const local=point=>point.map((value,axis)=>value-origin[axis]);
   const vertices=(mesh.vertices||[]).map(local);
   const edges=(mesh.edges||[]).map(edge=>({...edge,points:edge.points.map(local)}));
   this.scene.addPart({...mesh,id,vertices,edges,faces:mesh.faces||[]},mesh.positions,mesh.index,stage);
   if(id+1<meshes.length&&performance.now()-sliceStart>=32){
    this.reportProgress(file.name,'Preparing component '+(id+1)+' of '+meshes.length,72+(id+1)/meshes.length*24);
    await yieldToMain();
    if(ticket!==this.serial)return;
    sliceStart=performance.now();
   }
  }
  this.reportProgress(file.name,'Opening the 3D view',98);
  this.scene.commitImport(stage);
  this.stage=null;
  this.currentJob=null;
  this.gapResult=null;
  try{sessionStorage.removeItem('step-inspect-job');}catch{}
  const warnings=[];
  if(format==='stl')warnings.push('STL coordinates are interpreted as millimetres.');
  if(largePreview)warnings.push(`Large STEP preview uses ${linearDeflection??0.12} mm linear tessellation.`);
  if(simplifiedTopology)warnings.push('Fast large-assembly mesh mode active (reduced edge overlay for interactive frame rate).');
  const metadata=warnings.length?{geometryKind:'mesh',sourceFormat:format,warnings}:undefined;
  this.callbacks.loaded({name:file.name,native:false,engine:'Browser mesh preview',metadata,
   milliseconds:performance.now()-start,sourceFile:file,inspectionView});
  this.callbacks.gap({state:'unavailable',message:'Exact clearance checks are available in the native workspace.'});
 }
 async decodeFileToMeshes(file){
  const cap=MAX_BROWSER_FILE_BYTES;
  if(!file||!file.size||file.size>cap)throw Error(`Choose a nonempty STEP or STL file up to ${Math.round(cap/1024/1024)} MiB.`);
  const format=extensionOf(file)==='.stl'?'stl':'step';
  const sizeMiB=(file.size/(1024*1024)).toFixed(1);
  const controller=new AbortController();
  let bytes;
  try{
   bytes=new Uint8Array(await file.arrayBuffer());
  }catch(err){
   throw Error(`Could not read ${sizeMiB} MiB file into browser memory (${err?.message||err}). Run start-viewer.cmd to stream large files through the 64-bit native engine.`);
  }
  const input=await this.browserWorkerInput(format,bytes,controller.signal);
  return await this.decodeBrowser(input,controller.signal,file.size,file.name);
 }
}
