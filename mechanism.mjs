import * as THREE from 'three';

export function jointTravel({min,max,startStop,endStop}){
 return [startStop??min,endStop??max];
}

export class MechanismPose{
 constructor(parts,joints,sourceOrigin,references=[]){
  const datums=new Map(references.map(reference=>[reference.id,reference]));
  const origin=new THREE.Vector3(...sourceOrigin);
  this.joints=new Map(joints.map(joint=>{
   const reference=datums.get(joint.reference);
   return [joint.id,{
    ...joint,center:new THREE.Vector3(...(reference?.origin||joint.origin)).sub(origin),
    direction:new THREE.Vector3(...(reference?.kind==='axis'?reference.axis:joint.axis)).normalize(),value:0,
   }];
  }));
  this.states=parts.filter(part=>this.joints.has(part.objectId)).map(({mesh,objectId})=>({
   mesh,objectId,position:mesh.position.clone(),rotation:mesh.quaternion.clone(),
  }));
  this.poses=new Map();
 }
 set(id,value){
  const joint=this.joints.get(id);
  if(!joint||!Number.isFinite(value))return;
  joint.value=THREE.MathUtils.clamp(value,...jointTravel(joint));
  this.apply();
 }
 pose(id){
  const existing=this.poses.get(id);
  if(existing)return existing;
  const joint=this.joints.get(id);
  if(!joint)return new THREE.Matrix4();
  const pose=this.pose(joint.parent).clone();
  const local=new THREE.Matrix4();
  if(joint.kind==='prismatic'){
   local.makeTranslation(joint.direction.clone().multiplyScalar(joint.value));
  }else{
   local.makeRotationAxis(joint.direction,THREE.MathUtils.degToRad(joint.value));
   local.setPosition(joint.center.clone().sub(joint.center.clone().applyMatrix4(local)));
  }
  pose.multiply(local);
  this.poses.set(id,pose);
  return pose;
 }
 apply(){
  this.poses.clear();
  const rotation=new THREE.Quaternion();
  for(const state of this.states){
   const pose=this.pose(state.objectId);
   state.mesh.position.copy(state.position).applyMatrix4(pose);
   state.mesh.quaternion.copy(rotation.setFromRotationMatrix(pose)).multiply(state.rotation);
   state.mesh.updateMatrixWorld();
  }
 }
 frame(id){
  const joint=this.joints.get(id);
  if(!joint)return null;
  const parent=this.pose(joint.parent);
  return {
   center:joint.center.clone().applyMatrix4(parent),
   axis:joint.direction.clone().transformDirection(parent),
  };
 }
 restore(){
  for(const state of this.states){
   state.mesh.position.copy(state.position);
   state.mesh.quaternion.copy(state.rotation);
   state.mesh.updateMatrixWorld();
  }
 }
}

export const mechanismExample=[
 {op:'primitive',id:'mount',name:'Ground bracket',kind:'box',origin:[-12,-11,0],width:24,depth:22,height:5},
 {op:'primitive',id:'arm',name:'Swing arm',kind:'box',origin:[-6,-5,5],width:64,depth:10,height:5},
 {op:'primitive',id:'carriage',name:'Sliding carriage',kind:'box',origin:[12,-8,10],width:16,depth:16,height:9},
 {op:'motion-reference',id:'arm-pivot',kind:'fulcrum',name:'Arm fulcrum',origin:[0,0,5],axis:[0,0,1]},
 {op:'motion-reference',id:'rail-axis',kind:'axis',name:'Carriage rail',origin:[20,0,10],axis:[1,0,0]},
 {op:'joint',id:'arm',kind:'revolute',parent:'mount',origin:[0,0,5],axis:[0,0,1],reference:'arm-pivot',min:-120,max:120,startStop:-90,endStop:100},
 {op:'joint',id:'carriage',kind:'prismatic',parent:'arm',origin:[20,0,10],axis:[1,0,0],reference:'rail-axis',min:-10,max:30,startStop:-6,endStop:25},
];
