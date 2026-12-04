import * as THREE from 'three';
import {meshStats} from './geometry.mjs';
import {MechanismPanel} from './mechanism-panel.mjs';
import {icon} from './ui-icons.mjs';

export function validateMotion(operations,bodies){
 const references=new Map(),joints=new Map();
 const finite=value=>Number.isFinite(value)&&Math.abs(value)<=1e15;
 const vector=value=>Array.isArray(value)&&value.length===3&&value.every(finite);
 const identifier=value=>typeof value==='string'&&/^[\w-]{1,64}$/.test(value);
 if(!Array.isArray(operations)||operations.length>256)throw Error('Motion projects support up to 256 joints and references.');
 for(const item of operations){
  if(!item||!identifier(item.id)||!vector(item.origin)||!vector(item.axis))throw Error('A motion operation has invalid reference coordinates.');
  if(item.op==='motion-reference'){
   if(!['axis','fulcrum'].includes(item.kind)||typeof item.name!=='string'||!item.name.trim()||item.name.length>80||
     references.has(item.id)||(item.kind==='axis'&&Math.hypot(...item.axis)<1e-9))throw Error('Enter a unique named axis or fulcrum.');
   references.set(item.id,item);
  }else if(item.op==='joint'){
   if(!['revolute','prismatic'].includes(item.kind)||!bodies.has(item.id)||(item.parent!==null&&!bodies.has(item.parent))||joints.has(item.id)){
    throw Error('Each moving body accepts one hinge or slider with a valid parent.');
   }
   joints.set(item.id,item);
  }else throw Error('Unsupported motion operation.');
 }
 for(const [id,joint] of joints){
  const {min,max,startStop=min,endStop=max,reference}=joint;
  const start=startStop??min,end=endStop??max,limit=joint.kind==='revolute'?360:1e6;
  if(![min,max,start,end].every(finite)||!(min>=-limit&&min<=start&&start<=0&&end>=0&&end<=max&&max<=limit&&start<end)){
   throw Error('Travel and end stops must leave motion around zero and stay within the joint limits.');
  }
  if(reference!=null&&!references.has(reference))throw Error('The joint uses a missing axis or fulcrum.');
  const datum=references.get(reference),axis=datum?.kind==='axis'?datum.axis:joint.axis;
  if(Math.hypot(...axis)<1e-9)throw Error('Enter a nonzero joint direction.');
  const visited=new Set([id]);
  let parent=joint.parent;
  while(joints.has(parent)){
   if(visited.has(parent))throw Error('Joint chain would create a closed loop.');
   visited.add(parent);
   parent=joints.get(parent).parent;
  }
 }
}

const digest=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('');
const encode=value=>new TextEncoder().encode(JSON.stringify(value));
async function modelKey(scene){
 const meshes=[];
 for(const part of scene.parts){
  meshes.push([part.objectId,await digest(part.geometry.attributes.position.array),await digest(part.geometry.index.array)]);
 }
 return digest(encode([scene.origin,meshes]));
}

export function installChromeMotion(host,viewport,scene,{notice,onPose,onPick,onSample}){
 const root=document.createElement('section');
 root.className='mech-panel chrome-motion-panel';
 root.innerHTML=`<fieldset><div class="mech-actions">
  <button type="button" data-motion-file="open">Open project</button>
  <button type="button" data-motion-file="save">Save project</button>
  <input type="file" accept=".json" data-motion-file="input" hidden>
 </div><p class="hint">Open an assembly or start with the sample. Motion projects link to the original STEP geometry.</p><div data-motion-file="editor"></div></fieldset>`;
 host.append(root);
 const control=name=>root.querySelector(`[data-motion-file="${name}"]`);
 control('open').prepend(icon('folder'));
 control('save').prepend(icon('save'));
 const fieldset=root.querySelector('fieldset');
 let panel,parts,active=false,key,dirty=false;
 const confirmReplacement=()=>!dirty||confirm('Replace this assembly and discard unsaved motion edits?');
 const model={
  objects:[],document:null,
  async run(work){
   if(this.busy)return;
   this.busy=true;
   fieldset.disabled=true;
   try{await work();}
   catch(error){notice(error.message,true);}
   finally{this.busy=false;fieldset.disabled=false;}
  },
  async api(path,bundle){
   if(path!=='/import'||bundle.base!==null)throw Error('Choose a STEP assembly or open its saved motion project.');
   if(!confirmReplacement())return null;
   const stage=scene.beginImport();
   for(const body of bundle.operations.filter(item=>item.op==='primitive'&&item.kind==='box')){
    const {width,depth,height,origin}=body;
    const geometry=new THREE.BoxGeometry(width,depth,height);
    geometry.translate(origin[0]+width/2,origin[1]+depth/2,origin[2]+height/2);
    const positions=geometry.attributes.position.array,indices=geometry.index.array;
    scene.addPart({id:stage.parts.length,objectId:body.id,name:body.name,
     stats:{...meshStats(positions,indices),exact:false}},positions,indices,stage);
    geometry.dispose();
   }
   scene.commitImport(stage);
   onSample(bundle.name);
   return {operations:bundle.operations.filter(item=>item.op!=='primitive')};
  },
  async accept(result){await this.rebuild(result.operations);dirty=false;},
  async rebuild(operations){
   if(!this.document)throw Error('Open a STEP assembly or start with the sample.');
   validateMotion(operations,new Set(this.objects.map(body=>body.id)));
   this.document={operations};
   dirty=true;
   panel.refresh();
   if(active)panel.attach();
  }
 };
 function syncModel(){
  if(parts===scene.parts)return;
  panel.detach();
  parts=scene.parts;
  for(const part of parts)part.objectId??='mesh-'+part.id;
  model.objects=parts.map(part=>({id:part.objectId,name:part.name,kind:'solid'}));
  model.document=parts.length?{operations:[]}:null;
  key=null;
  dirty=false;
  control('save').disabled=control('open').disabled=!parts.length;
  panel.refresh();
 }
 panel=new MechanismPanel(control('editor'),viewport,scene,model,{onPose,onPick,allowMeshEdges:true});
 control('save').onclick=()=>model.run(async()=>{
  const source=key??=await modelKey(scene);
  const url=URL.createObjectURL(new Blob([JSON.stringify({version:1,source,operations:model.document.operations})],{type:'application/json'}));
  const link=document.createElement('a');
  link.download='step3-cad-motion.json';
  link.href=url;
  link.click();
  dirty=false;
  setTimeout(()=>URL.revokeObjectURL(url),1000);
 });
 control('open').onclick=()=>control('input').click();
 control('input').onchange=()=>model.run(async()=>{
  const input=control('input'),file=input.files[0];
  input.value='';
  if(!file)return;
  if(file.size>512*1024)throw Error('Motion project exceeds 512 KiB.');
  const project=JSON.parse(await file.text());
  if(project?.version!==1||project.source!==(key??=await modelKey(scene)))throw Error('Open the matching STEP assembly or sample first.');
  await model.rebuild(project.operations);
  dirty=false;
 });
 syncModel();
 return {
  open(){active=true;syncModel();panel.attach();},
  close(){active=false;panel.detach();},
  allowReplace(){return !model.busy&&confirmReplacement();},
  acceptPick(snap){return active&&panel.acceptPick(snap);},
  cancelPick(){if(!panel.pickMode)return false;panel.cancelPick();return true;},
  render(){panel.render();}
 };
}
