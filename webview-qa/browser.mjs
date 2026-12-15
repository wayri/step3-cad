import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createClient} from '../webview-sdk/index.js';
import {exerciseStudio} from './studio.mjs';

const profile = await mkdtemp(join(import.meta.dirname, 'profile-'));
const token = randomBytes(32).toString('base64url');
const env = {...process.env, TEMP:profile, TMP:profile, APPDATA:profile, LOCALAPPDATA:profile};
const host = spawn(process.env.WEBVIEW_QA_PYTHON ?? 'python', ['-B', join(import.meta.dirname, 'test_host.py')], {
 env:{...env,STEP3C_WEBVIEW_TOKEN:token}, stdio:['ignore','pipe','inherit'],
});
let chrome, socket;
try {
 const addresses = await Promise.race([
  once(host.stdout, 'data').then(([data]) => data.toString().trim().split(' ')),
  once(host, 'exit').then(code => {throw Error('Test host exited: '+code);}),
 ]);
 const [site, viewer] = addresses;
 const client=createClient({baseUrl:viewer,token});
 const catalog=await client.call('catalog.list',{limit:2});
 assert.deepEqual(catalog.items.map(item=>item.name),['catalog.list','catalog.describe']);
 const spec=await client.call('catalog.describe',{name:'project.inspect'});
 assert.equal(spec.capability.availability,'unconfigured');
 await assert.rejects(client.call('project.inspect',{alias:'hidden'}),{status:400});
 const frameURL = origin => viewer+'/webview?parentOrigin='+encodeURIComponent(origin);
 const normal = await fetch(viewer);
 assert.match(normal.headers.get('content-security-policy'), /frame-ancestors 'none'/);
 const allowed = await fetch(frameURL(site));
 assert.equal(allowed.status, 200);
 assert.ok(allowed.headers.get('content-security-policy').endsWith('frame-ancestors '+site));
 assert.equal((await fetch(frameURL('https://other.invalid'))).status, 403);
 assert.equal((await fetch(frameURL(viewer))).status, 403);
 assert.equal((await fetch(frameURL(site)+'&parentOrigin='+encodeURIComponent(site))).status, 403);

 chrome = spawn(process.env.WEBVIEW_QA_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless','--no-first-run','--disable-background-networking','--enable-unsafe-swiftshader','--remote-debugging-port=0',
  '--user-data-dir='+profile,'--disk-cache-dir='+join(profile,'cache'),'about:blank',
 ], {env, stdio:'ignore',windowsHide:true});
 let url;
 for(let attempt=0;attempt<100;attempt++){
  try {
   const [port,path]=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).trim().split(/\r?\n/);
   url='ws://127.0.0.1:'+port+path;
   break;
  } catch {await new Promise(done=>setTimeout(done,100));}
 }
 assert.ok(url,'Chrome debug port');
 socket = new WebSocket(url);
 await once(socket,'open');
 let sequence=0;
 const calls=new Map();
 const errors=[];
 socket.addEventListener('message', event=>{
  const msg=JSON.parse(event.data);
  if(msg.method==='Runtime.exceptionThrown')errors.push(msg.params.exceptionDetails.exception?.description||msg.params.exceptionDetails.text);
  calls.get(msg.id)?.(msg);
 });
 const call=(method,params={},sessionId)=>new Promise((resolve,reject)=>{
  const id=++sequence;
  const timer=setTimeout(()=>{calls.delete(id);reject(Error('Timed out: '+method));},50_000);
  calls.set(id,msg=>{
   calls.delete(id);
   clearTimeout(timer);
   if(msg.error)reject(Error(method+': '+msg.error.message));else resolve(msg.result);
  });
  socket.send(JSON.stringify({id,method,params,sessionId}));
 });
 const {targetId}=await call('Target.createTarget',{url:'about:blank'});
 const {sessionId}=await call('Target.attachToTarget',{targetId,flatten:true});
 await call('Runtime.enable',{},sessionId);
 await call('Page.navigate',{url:site},sessionId);
 let hostReady;
 for(let attempt=0;attempt<100;attempt++){
  const status=await call('Runtime.evaluate',{expression:'!!document.querySelector("#host")',returnByValue:true},sessionId).catch(()=>null);
  if(status?.result.value){hostReady=true;break;}
  await new Promise(done=>setTimeout(done,100));
 }
 assert.ok(hostReady,'Embedding page loaded');
 const {result,exceptionDetails}=await call('Runtime.evaluate',{
  awaitPromise:true,returnByValue:true,expression:`(async()=>{
   if(document.readyState==='loading')await new Promise(resolve=>document.addEventListener('DOMContentLoaded',resolve,{once:true}));
   const host=document.querySelector('#host');
   const {mountViewer}=await import('/sdk.js');
   const instance=mountViewer(host,{baseUrl:${JSON.stringify(viewer)},timeoutMs:15000});
   host.querySelector('iframe').style.cssText='width:100%;height:100%;border:0';
   await instance.ready;
   const empty=await instance.describe();
   const emptyFit=await instance.fit().then(()=>false,()=>true);
   const blob=await (await fetch('/sample.step')).blob();
   const model=await instance.open(new File([blob],'sample.step'));
   const fit=await instance.fit();
   const updates=[];
   const stop=await instance.watch(state=>updates.push(state));
   const parts=await instance.components({limit:1});
   const secondPage=await instance.components({offset:parts.nextOffset,limit:1});
   const faces=await instance.faces({part:parts.items[0].id});
   const planar=faces.items.find(face=>face.planar);
   const reference={part:parts.items[0].id,face:planar.id};
   const unselectedImage=(await instance.snapshot(384)).image;
   const selected=await instance.select(reference);
   const selectedImage=(await instance.snapshot(384)).image;
   const imageDigest=async image=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await image.arrayBuffer()))).join(',');
   const selectionChangedImage=await imageDigest(unselectedImage)!==await imageDigest(selectedImage);
   const face=await instance.extractFace(reference);
   for(let attempt=0;attempt<50&&!updates.some(update=>update.selection?.face===planar.id);attempt++)await new Promise(resolve=>setTimeout(resolve,25));
   const selectionStream=updates.some(update=>update.selection?.part===reference.part&&update.selection?.face===reference.face);
   const cleared=await instance.select({part:null});
   const invalidPart=await instance.select({part:100000}).then(()=>false,()=>true);
   const invalidPage=await instance.components({limit:21}).then(()=>false,()=>true);
   const section=await instance.section({enabled:true,axis:'y',fraction:0.4,flip:true});
   for(let attempt=0;attempt<50&&!updates.some(update=>update.document.section?.axis==='y');attempt++)await new Promise(resolve=>setTimeout(resolve,25));
   const streamReflectedSection=updates.some(update=>update.document.section?.axis==='y'&&update.document.section?.enabled);
   await stop();
   const afterStop=updates.length;
   await instance.section({enabled:true,axis:'z',fraction:0.4,flip:true});
   await new Promise(resolve=>setTimeout(resolve,180));
   const stopped=updates.length===afterStop;
   await instance.section({enabled:true,axis:'y',fraction:0.4,flip:true});
   const shot=await instance.snapshot(512);
   const bitmap=await createImageBitmap(shot.image);
   const visual={type:shot.image.type,width:bitmap.width,height:bitmap.height,bytes:shot.image.size,section:shot.state.document.section};
   bitmap.close();
   const extracted={units:face.units,loops:face.project.loops.length,dxf:(await face.dxf.text()).includes('LWPOLYLINE')};
   const malformed=await instance.open(new File(['bad data'],'broken.step')).then(()=>false,()=>true);
   const retained=await instance.describe();
   const unsupported=await instance.open(new File(['bad data'],'board.kicad_pcb')).then(()=>false,()=>true);
   const dxf=await (await fetch('/drawing.dxf')).blob();
   const drawing=await instance.open(new File([dxf],'drawing.dxf'));
   const fitDrawing=await instance.fit();
   const rejectDrawingSection=await instance.section({enabled:true}).then(()=>false,()=>true);
   instance.destroy();
   const destroyed=!host.querySelector('iframe');
   return {empty,emptyFit,model,fit,section,streamReflectedSection,stopped,visual,extracted,malformed,retained,unsupported,drawing,fitDrawing,rejectDrawingSection,destroyed,
    parts,secondPage,reference,selected,selectionStream,selectionChangedImage,cleared,invalidPart,invalidPage};
  })()`,
 },sessionId);
 if(exceptionDetails)throw Error(exceptionDetails.exception?.description||exceptionDetails.text);
 const report=result.value;
 assert.deepEqual(report.empty,{kind:'empty'});
 assert.equal(report.model.components,7);
 assert.equal(report.model.fidelity,'display mesh');
 assert.equal(report.parts.total,7);
 assert.equal(report.parts.nextOffset,1);
 assert.notEqual(report.parts.items[0].id,report.secondPage.items[0].id);
 assert.equal(report.selected.selection.part,report.reference.part);
 assert.equal(report.selected.selection.face,report.reference.face);
 assert.equal(report.cleared.selection,null);
 assert.ok(report.selectionStream&&report.selectionChangedImage&&report.invalidPart&&report.invalidPage);
 assert.ok(report.model.triangles>0);
 assert.deepEqual(report.fit,report.model);
 assert.deepEqual(report.section.section,{enabled:true,axis:'y',fraction:0.4,flip:true});
 assert.deepEqual(report.retained,report.section);
 assert.ok(report.streamReflectedSection);
 assert.ok(report.stopped);
 assert.deepEqual(report.extracted,{units:'mm',loops:1,dxf:true});
 assert.equal(report.visual.type,'image/png');
 assert.ok(report.visual.bytes>1000&&report.visual.width===512);
 assert.deepEqual(report.visual.section,report.section.section);
 assert.deepEqual(report.drawing,{kind:'drawing',name:'drawing.dxf'});
 assert.deepEqual(report.fitDrawing,report.drawing);
 for(const action of ['emptyFit','malformed','unsupported','rejectDrawingSection','destroyed'])assert.ok(report[action],action);
 assert.deepEqual(errors,[]);
 await call('Page.navigate',{url:viewer},sessionId);
 for(let attempt=0;attempt<100;attempt++){
  const ready=await call('Runtime.evaluate',{expression:'location.pathname==="/" && document.readyState==="complete" && !!document.getElementById("help-about")?.onclick'},sessionId).catch(()=>null);
  if(ready?.result.value)break;
  await new Promise(done=>setTimeout(done,100));
 }
 const studio=await call('Runtime.evaluate',{expression:'('+exerciseStudio.toString()+')()',awaitPromise:true,returnByValue:true},sessionId);
 assert.deepEqual(errors,[]);
 assert.ok(!studio.exceptionDetails && studio.result.value?.bytes>0,studio.exceptionDetails?.exception?.description);
 console.log(JSON.stringify({chrome:(await call('Browser.getVersion')).product,...report,studio:studio.result.value},null,2));
 await call('Browser.close');
} finally {
 socket?.close();
 chrome?.kill();
 host.kill();
}
