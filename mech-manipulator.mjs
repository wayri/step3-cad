import * as THREE from 'three';
import {TransformControls} from '/vendor/TransformControls.js';
import {toCanonical,unitLabel} from '/units.mjs';

const worldAxes={
 X:new THREE.Vector3(1,0,0),
 Y:new THREE.Vector3(0,1,0),
 Z:new THREE.Vector3(0,0,1)
};
const signedNumber=/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?$/i;
// Match the coordinate limit applied by the native recipe to transform vectors.
const maxTranslation=1e6;

export class MechManipulator {
 constructor(scene,{onCommit,onDrag,entry}){
  this.scene=scene;this.onCommit=onCommit;this.onDrag=onDrag;this.entry=entry;
  this.pivot=new THREE.Object3D();
  scene.scene.add(this.pivot);
  const {canvas}=scene;
  this.controls=new TransformControls(scene.camera,canvas);
  this.controls.setSpace('world');
  this.controls.setSize(.8);
  scene.scene.add(this.controls.getHelper());
  this.controls.addEventListener('change',()=>scene.invalidate());
  this.controls.addEventListener('mouseDown',()=>this.begin(this.controls.mode,this.controls.axis));
  this.controls.addEventListener('objectChange',()=>{
   this.preview();
   this.refreshFields();
  });
  this.controls.addEventListener('mouseUp',()=>{
   const drag=this.start;
   if(drag&&!this.exact)queueMicrotask(()=>{
    if(this.start===drag&&!this.exact)this.commit();
   });
  });
  canvas.addEventListener('pointerdown',event=>{
   if(this.exact){
    event.stopImmediatePropagation();
    return;
   }
   if(event.button===0)this.pointerId=event.pointerId;
  },true);
  canvas.addEventListener('pointermove',event=>{
   if(this.exact)event.stopImmediatePropagation();
  },true);
  canvas.addEventListener('pointercancel',event=>{
   if(this.start&&event.pointerId===this.pointerId)this.cancel();
  });
  canvas.addEventListener('lostpointercapture',event=>{
   if(!this.controls.dragging||event.pointerId!==this.pointerId)return;
   if(event.buttons&1){
    try{
     canvas.setPointerCapture(event.pointerId);
     if(canvas.hasPointerCapture(event.pointerId))return;
    }catch{}
   }
   this.cancel();
  });
  entry.addEventListener('submit',event=>{
   event.preventDefault();
   this.acceptEntry();
  });
  entry.querySelector('[data-transform-cancel]').addEventListener('click',()=>this.cancel());
  entry.addEventListener('focusin',event=>{
   if(event.target.matches('input'))this.exact=true;
  });
  entry.addEventListener('input',()=>this.previewEntry());
  document.addEventListener('keydown',event=>this.keyDown(event),true);
 }
 attach(part,mode='translate',{single=false}={}){
  this.detach();
  if(!part||(!single&&!part.objectId))return;
  this.part=part;
  this.parts=single?[part]:this.scene.parts.filter(p=>p.objectId===part.objectId);
  if(!this.parts.length)this.parts=[part];
  const bounds=new THREE.Box3();
  for(const p of this.parts)bounds.union(new THREE.Box3().setFromObject(p.mesh));
  bounds.getCenter(this.pivot.position);
  this.pivot.quaternion.identity();
  this.pivot.scale.set(1,1,1);
  this.controls.setMode(mode);
  this.controls.attach(this.pivot);
  this.scene.invalidate();
 }
 detach(){
  this.cancel();
  this.controls.detach();
  this.part=null;
  this.scene.invalidate();
 }
 begin(mode,handle){
  if(!this.part)return;
  this.start={
   center:this.pivot.position.clone(),mode,handle,
   cameraEnabled:this.scene.controls?.enabled,
   states:this.parts.map(part=>({part,position:part.mesh.position.clone(),quaternion:part.mesh.quaternion.clone()}))
  };
  if(mode==='rotate'){
   this.start.axis=(worldAxes[handle]||this.controls.eye).clone();
  }
  this.scene.showHover(null);
  if(this.scene.controls)this.scene.controls.enabled=false;
  if(this.entry){
   this.focusBeforeEntry=document.activeElement;
   this.openEntry();
  }
  this.onDrag?.(true);
 }
 openEntry(){
  this.entry.hidden=false;
  this.entry.querySelector('strong').textContent=this.start.mode==='rotate'?'Rotate body':'Move body';
  this.entryKind=null;
  this.refreshFields();
 }
 refreshFields(){
  if(!this.start||!this.entry||this.exact)return;
  const {mode,handle}=this.start;
  const kind=mode==='rotate'?'angle':'length';
  if(this.entryKind!==kind){
   this.entryKind=kind;
   const unitText=unitLabel(kind);
   this.entryFactor=toCanonical(1,kind);
   const axes=mode==='rotate'?[worldAxes[handle]?handle:'Angle']:[...handle].filter(axis=>worldAxes[axis]);
   this.entry.querySelector('[data-transform-fields]').replaceChildren(...axes.map(axis=>{
    const label=document.createElement('label');
    const name=document.createElement('span');
    name.textContent=axis;
    const input=document.createElement('input');
    input.type='text';
    input.inputMode='decimal';
    input.autocomplete='off';
    input.dataset.axis=axis;
    input.required=true;
    const unit=document.createElement('span');
    unit.textContent=unitText;
    label.append(name,input,unit);
    return label;
   }));
   this.fields=[...this.entry.querySelectorAll('input')];
  }
  const translation=this.pivot.position.clone().sub(this.start.center);
  if(mode==='rotate'&&!this.exact){
   if(handle==='XYZE'&&this.controls.rotationAxis.lengthSq()>0)this.start.axis.copy(this.controls.rotationAxis);
   const direction=this.controls.rotationAxis.dot(this.start.axis)<0?-1:1;
   const {x,y,z}=this.pivot.quaternion;
   this.start.degrees=x||y||z?direction*THREE.MathUtils.radToDeg(this.controls.rotationAngle):0;
  }
  for(const input of this.fields){
   const value=mode==='rotate'?this.start.degrees||0:translation[input.dataset.axis.toLowerCase()];
   input.value=String(Number((value/this.entryFactor).toPrecision(12)));
   input.removeAttribute('aria-invalid');
  }
 }
 keyDown(event){
  if(!this.start||event.ctrlKey||event.metaKey||event.altKey)return;
  if(event.key==='Escape'||event.key==='Enter'){
   if(event.key==='Enter'&&event.target.matches?.('button')&&this.entry?.contains(event.target))return;
   event.preventDefault();
   event.stopImmediatePropagation();
   if(event.key==='Escape')this.cancel();
   else this.acceptEntry();
   return;
  }
  if(!this.exact&&(event.key==='Tab'||/^[0-9.,+-]$/.test(event.key))){
   event.preventDefault();
   event.stopImmediatePropagation();
   const first=this.fields?.[0];
   first?.focus();
   first?.select();
   if(event.key!=='Tab'&&first){
    first.value=event.key;
    this.previewEntry();
   }
  }
 }
 previewEntry(){
  if(!this.start||!this.fields?.length)return false;
  const kind=this.entryKind;
  const values=this.fields.map(input=>{
   const raw=input.value.trim(),displayValue=signedNumber.test(raw)?Number(raw.replace(',','.')):NaN;
   const value=displayValue*this.entryFactor;
   const invalid=!Number.isFinite(value)||kind==='length'&&Math.abs(value)>maxTranslation;
   input.setAttribute('aria-invalid',String(invalid));
   return invalid?NaN:value;
  });
  if(values.some(value=>!Number.isFinite(value)))return false;
  if(kind==='angle'){
   this.start.degrees=values[0];
   this.pivot.quaternion.setFromAxisAngle(this.start.axis,THREE.MathUtils.degToRad(values[0]%360));
  }else{
   this.pivot.position.copy(this.start.center);
   this.fields.forEach((input,index)=>{
    const axis=input.dataset.axis.toLowerCase();
    this.pivot.position[axis]+=values[index];
   });
  }
  this.preview();
  return true;
 }
 acceptEntry(){
  if(!this.exact||this.previewEntry())this.commit();
  else this.fields.find(input=>input.getAttribute('aria-invalid')==='true')?.focus();
 }
 preview(){
  if(!this.start||!this.part)return;
  const q=this.pivot.quaternion;
  for(const state of this.start.states){
   state.part.mesh.position.copy(state.position).sub(this.start.center).applyQuaternion(q).add(this.pivot.position);
   state.part.mesh.quaternion.copy(q).multiply(state.quaternion);
   state.part.mesh.updateMatrixWorld();
  }
  this.scene.invalidate();
 }
 restore(){
  for(const state of this.start.states){
   state.part.mesh.position.copy(state.position);
   state.part.mesh.quaternion.copy(state.quaternion);
   state.part.mesh.updateMatrixWorld();
  }
 }
 cancel(){
  if(this.start)this.finish();
 }
 finish(){
  const {center,cameraEnabled}=this.start;
  this.restore();
  this.start=null;
  this.pivot.position.copy(center);
  this.pivot.quaternion.identity();
  if(this.controls?.dragging)this.controls.pointerUp(null);
  const canvas=this.scene.canvas;
  if(this.pointerId!==undefined&&canvas?.hasPointerCapture(this.pointerId))canvas.releasePointerCapture(this.pointerId);
  this.pointerId=undefined;
  this.exact=false;
  if(this.entry){
   this.entry.hidden=true;
   this.focusBeforeEntry?.focus({preventScroll:true});
   this.focusBeforeEntry=null;
  }
  if(this.scene.controls)this.scene.controls.enabled=cameraEnabled;
  this.onDrag?.(false);
  this.scene.invalidate();
 }
 commit(){
  if(!this.start||!this.part)return;
  const center=this.start.center;
  const translation=this.pivot.position.clone().sub(center).toArray();
  const q=this.pivot.quaternion.clone().normalize();
  if(q.w<0)q.set(-q.x,-q.y,-q.z,-q.w);
  const length=Math.hypot(q.x,q.y,q.z);
  const angle=2*Math.atan2(length,q.w);
  const axis=length<1e-12?[0,0,1]:[q.x/length,q.y/length,q.z/length];
  const operation={op:'transform',id:this.part.objectId,name:this.part.name,translation,axis,
   angle:THREE.MathUtils.radToDeg(angle),origin:center.toArray().map((v,i)=>v+this.scene.origin[i])};
  this.finish();
  if(Math.hypot(...translation)>1e-7||angle>1e-7)this.onCommit(operation);
 }
 get dragging(){return !!this.start;}
}
