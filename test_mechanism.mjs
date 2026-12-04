import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const threeUrl=new URL('./vendor/three/build/three.module.js',import.meta.url);
const THREE=await import(threeUrl);
const source=(await readFile(fileURLToPath(new URL('./mechanism.mjs',import.meta.url)),'utf8'))
 .replace("from 'three'",`from '${threeUrl.href}'`);
const {MechanismPose,mechanismExample}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));

test('hinge moves its child slider along the rotated axis and preserves rest transforms',()=>{
 const origin=[5000,700,200];
 const parts=['arm','carriage','mount'].map(objectId=>({objectId,mesh:new THREE.Object3D()}));
 const [arm,carriage,mount]=parts.map(part=>part.mesh);
 carriage.position.set(3,0,0);
 carriage.rotateX(Math.PI/7);
 const rest=carriage.quaternion.clone();
 const joints=mechanismExample.filter(operation=>operation.op==='joint')
  .map(joint=>({...joint,origin:origin.slice()})).reverse();
 const pose=new MechanismPose(parts,joints,origin);
 pose.set('arm',90);
 pose.set('carriage',100);
 assert.equal(pose.joints.get('carriage').value,25);
 assert.ok(carriage.position.distanceTo(new THREE.Vector3(0,28,0))<1e-10);
 assert.ok(pose.frame('carriage').axis.distanceTo(new THREE.Vector3(0,1,0))<1e-10);
 assert.ok(new THREE.Vector3(1,0,0).applyQuaternion(arm.quaternion).distanceTo(new THREE.Vector3(0,1,0))<1e-10);
 assert.equal(mount.position.length(),0);
 for(let i=0;i<100;i++)pose.set('arm',i%2?-60:90);
 pose.restore();
 assert.deepEqual(carriage.position.toArray(),[3,0,0]);
 assert.deepEqual(carriage.quaternion.toArray(),rest.toArray());
 assert.deepEqual(arm.quaternion.toArray(),[0,0,0,1]);
});

test('a non-origin hinge keeps the specified pivot fixed after rebasing',()=>{
 const mesh=new THREE.Object3D();
 const rotation={id:'leaf',kind:'revolute',origin:[1015,2020,3000],axis:[0,0,4],min:-90,max:90};
 const pose=new MechanismPose([{objectId:'leaf',mesh}],[rotation],[1000,2000,3000]);
 pose.set('leaf',-90);
 const hinge=new THREE.Vector3(15,20,0);
 const rotatedHinge=hinge.clone().applyQuaternion(mesh.quaternion).add(mesh.position);
 assert.ok(rotatedHinge.distanceTo(hinge)<1e-12);
 assert.ok(mesh.position.distanceTo(new THREE.Vector3(-5,35,0))<1e-12);
});

test('named axis and fulcrum resolve separately and stops clamp before travel limits',()=>{
 const arm=new THREE.Object3D(),rail=new THREE.Object3D();
 const joints=[
  {id:'arm',kind:'revolute',reference:'center',origin:[0,0,0],axis:[0,0,1],min:-135,max:135,startStop:-45,endStop:60},
  {id:'rail',kind:'prismatic',reference:'axis',origin:[0,0,0],axis:[0,0,1],min:-10,max:100,endStop:25},
 ];
 const references=[
  {id:'center',kind:'fulcrum',origin:[2,3,0],axis:[0,0,0]},
  {id:'axis',kind:'axis',origin:[12,0,0],axis:[1,0,0]},
 ];
 const pose=new MechanismPose([{objectId:'arm',mesh:arm},{objectId:'rail',mesh:rail}],joints,[0,0,0],references);
 pose.set('arm',135);
 pose.set('rail',100);
 assert.equal(pose.joints.get('arm').value,60);
 assert.equal(pose.joints.get('rail').value,25);
 assert.deepEqual(rail.position.toArray(),[25,0,0]);
 assert.deepEqual(pose.frame('arm').center.toArray(),[2,3,0]);
 pose.set('arm',-100);
 pose.set('rail',-100);
 assert.equal(pose.joints.get('arm').value,-45);
 assert.equal(pose.joints.get('rail').value,-10);
});
