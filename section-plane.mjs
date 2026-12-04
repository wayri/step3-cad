const index={x:0,y:1,z:2};
const colors={x:0xe96a65,y:0x37ba86,z:0x579cff};
const limit=value=>Math.max(-10000,Math.min(10000,value));
export function sectionDragFraction(drag,dx,dy){const [sx,sy]=drag.direction,den=sx*sx+sy*sy;return limit(drag.fraction+(den>=16?(dx*sx+dy*sy)/den:-dy/180));}
function segmentDistance(x,y,a,b){const dx=b[0]-a[0],dy=b[1]-a[1],den=dx*dx+dy*dy,t=den?Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy)/den)):0;return Math.hypot(x-a[0]-dx*t,y-a[1]-dy*t);}
export class SectionPlane{
 constructor(scene,T){this.scene=scene;this.T=T;this.target=null;this.positions=new Map();this.createVisual();}
 key(){return this.target?(this.target.objectId?'object:'+this.target.objectId:'part:'+this.target.id):'model';}
 offsets(){const key=this.key();if(!this.positions.has(key))this.positions.set(key,{x:0,y:0,z:0});return this.positions.get(key);}
 parts(){if(!this.target)return this.scene.parts;return this.scene.parts.filter(p=>this.target.objectId?p.objectId===this.target.objectId:p.id===this.target.id);}
 affects(part){return !this.target||(this.target.objectId?part.objectId===this.target.objectId:part.id===this.target.id);}
 createVisual(){const T=this.T,scene=this.scene;scene.clear(scene.sectionVisual);this.frame=new T.Group();scene.sectionVisual.add(this.frame);this.pane=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({color:colors.z,side:T.DoubleSide,transparent:true,opacity:.14,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2}));this.frame.add(this.pane);this.outline=new T.LineSegments(new T.EdgesGeometry(this.pane.geometry),new T.LineBasicMaterial({color:colors.z,transparent:true,opacity:.9,depthTest:false,depthWrite:false}));this.outline.renderOrder=110;this.pane.add(this.outline);this.arrows=[1,-1].map(sign=>{const arrow=new T.ArrowHelper(new T.Vector3(0,0,sign),new T.Vector3(),1,colors.z);arrow.traverse(o=>{if(o.material){o.material.depthTest=false;o.material.depthWrite=false;}o.renderOrder=120;});this.frame.add(arrow);return arrow;});this.halo=new T.Mesh(new T.SphereGeometry(1,16,10),new T.MeshBasicMaterial({color:0x17202b,depthTest:false,depthWrite:false}));this.handle=new T.Mesh(new T.SphereGeometry(1,16,10),new T.MeshBasicMaterial({color:colors.z,depthTest:false,depthWrite:false}));this.halo.renderOrder=121;this.handle.renderOrder=122;this.frame.add(this.halo,this.handle);}
 reference(){const T=this.T,scene=this.scene,parts=this.parts();if(this.target&&!parts.length)return null;let frame=new T.Matrix4(),size;
  if(!this.target){const center=scene.box.getCenter(new T.Vector3());size=scene.box.getSize(new T.Vector3());frame.makeTranslation(...center.toArray());}
  else{const part=parts[0];part.mesh.updateWorldMatrix(true,false);let bounds;
   if(part.sectionFrame?.length===16&&part.sectionBounds?.length===6){bounds=new T.Box3(new T.Vector3(...part.sectionBounds.slice(0,3)),new T.Vector3(...part.sectionBounds.slice(3)));frame.fromArray(part.sectionFrame);const center=bounds.getCenter(new T.Vector3());frame.multiply(new T.Matrix4().makeTranslation(...center.toArray()));frame.elements[12]-=scene.origin[0];frame.elements[13]-=scene.origin[1];frame.elements[14]-=scene.origin[2];}
   else{bounds=new T.Box3();for(const p of parts)bounds.union(new T.Box3(new T.Vector3(...p.stats.min),new T.Vector3(...p.stats.max)));frame.makeTranslation(...bounds.getCenter(new T.Vector3()).toArray());}
   size=bounds.getSize(new T.Vector3());frame.premultiply(part.mesh.matrixWorld);
  }
  return {frame,size,name:this.target?parts[0].name:'Entire model'};
 }
 setTarget(part){this.target=part?{...(part.objectId?{objectId:part.objectId}:{}),id:part.id}:null;this.sync();}
 setAxis(axis){if(!(axis in index))return;this.scene.sectionAxis=axis;this.sync();}
 set(enabled,axis,fraction,flip){const scene=this.scene;scene.sectionEnabled=enabled;scene.sectionAxis=axis in index?axis:'z';scene.sectionFlip=flip;const ref=this.reference();if(ref&&Number.isFinite(fraction)){const span=this.span(ref.size);this.offsets()[scene.sectionAxis]=(limit(fraction)-.5)*span;}this.sync();return this.position?.getComponent(index[scene.sectionAxis])??0;}
 span(size){return Math.max(size.getComponent(index[this.scene.sectionAxis]),Math.max(...size.toArray())*.01,.0001);}
 sync(){const T=this.T,scene=this.scene,axis=scene.sectionAxis||'z',idx=index[axis],ref=this.reference();if(!ref){scene.sectionEnabled=false;scene.sectionVisual.visible=false;for(const p of scene.parts)this.applyClip(p,false);return;}
  this.frame.matrixAutoUpdate=false;this.frame.matrix.copy(ref.frame);this.frame.matrixWorldNeedsUpdate=true;this.size=ref.size;this.name=ref.name;this.range=this.span(ref.size);this.offset=this.offsets()[axis];scene.sectionFraction=.5+this.offset/this.range;
  const local=new T.Vector3().setComponent(idx,this.offset),normal=new T.Vector3().setComponent(idx,1).transformDirection(ref.frame);this.position=local.clone().applyMatrix4(ref.frame);this.normal=normal;scene.clip.setFromNormalAndCoplanarPoint(normal.clone().multiplyScalar(scene.sectionFlip?1:-1),this.position);
  for(const part of scene.parts)this.applyClip(part,scene.sectionEnabled&&this.affects(part));scene.sectionVisual.visible=!!scene.sectionEnabled&&scene.showSectionPlane;
  this.pane.position.copy(local);this.pane.quaternion.setFromUnitVectors(new T.Vector3(0,0,1),new T.Vector3().setComponent(idx,1));const other=[0,1,2].filter(i=>i!==idx);let u=ref.size.getComponent(other[0]),v=ref.size.getComponent(other[1]);if(axis==='x'){u=ref.size.z;v=ref.size.y;}this.pane.scale.set(Math.max(u*1.16,.1),Math.max(v*1.16,.1),1);this.pane.material.color.setHex(colors[axis]);this.outline.material.color.setHex(colors[axis]);
  const pixel=Math.max(scene.worldPerPixel(),1e-8),reach=pixel*55;const handleLocal=local.clone().setComponent(other[0],ref.size.getComponent(other[0])*.62).setComponent(other[1],-ref.size.getComponent(other[1])*.62);this.handle.position.copy(handleLocal);this.halo.position.copy(handleLocal);this.handleWorld=handleLocal.clone().applyMatrix4(ref.frame);this.handle.scale.setScalar(pixel*5.5);this.halo.scale.setScalar(pixel*8);this.handle.material.color.setHex(colors[axis]);
  scene.camera.updateMatrixWorld();const a=scene.project(this.handleWorld.toArray()),b=scene.project(this.handleWorld.clone().addScaledVector(normal,this.range).toArray()),direction=[b[0]-a[0],b[1]-a[1]];this.depthDrag=direction[0]**2+direction[1]**2<16;
  let visualAxis=new T.Vector3().setComponent(idx,1);if(this.depthDrag){const q=new T.Quaternion();ref.frame.decompose(new T.Vector3(),q,new T.Vector3());visualAxis.setFromMatrixColumn(scene.camera.matrixWorld,1).applyQuaternion(q.invert()).normalize();}
  for(let i=0;i<2;i++){this.arrows[i].position.copy(handleLocal);this.arrows[i].setDirection(visualAxis.clone().multiplyScalar(i?-1:1));this.arrows[i].setLength(reach,pixel*12,pixel*8);this.arrows[i].setColor(colors[axis]);}
  this.frame.updateMatrixWorld(true);this.screenHandles=[a,...[-1,1].map(sign=>scene.project(handleLocal.clone().addScaledVector(visualAxis,reach*sign).applyMatrix4(ref.frame).toArray()))];scene.sectionHandle={position:this.handleWorld};
 }
 applyClip(part,enabled){for(const material of [part.material,part.lines.material]){if(enabled&&material.clippingPlanes?.[0]===this.scene.clip||!enabled&&!material.clippingPlanes?.length)continue;material.clippingPlanes=enabled?[this.scene.clip]:[];material.needsUpdate=true;}}
 hitTest(x,y){if(!this.scene.sectionEnabled||!this.scene.showSectionPlane||!this.screenHandles)return false;return this.screenHandles.some(p=>Math.hypot(x-p[0],y-p[1])<=13)||this.screenHandles.slice(1).some(p=>segmentDistance(x,y,this.screenHandles[0],p)<=9);}
 beginDrag(x,y){this.sync();if(!this.hitTest(x,y))return null;const a=this.scene.project(this.handleWorld.toArray()),b=this.scene.project(this.handleWorld.clone().addScaledVector(this.normal,this.range).toArray());return {x,y,fraction:this.scene.sectionFraction,direction:[b[0]-a[0],b[1]-a[1]],controlsEnabled:this.scene.controls.enabled};}
 offsetFraction(value){return .5+value/this.range;}
 snapshot(){return {enabled:this.scene.sectionEnabled,axis:this.scene.sectionAxis,flip:this.scene.sectionFlip,show:this.scene.showSectionPlane,target:this.target?{...this.target}:null,offsets:{...this.offsets()}};}
 restore(value){this.target=value.target;this.positions.set(this.key(),{...value.offsets});Object.assign(this.scene,{sectionEnabled:value.enabled,sectionAxis:value.axis,sectionFlip:value.flip,showSectionPlane:value.show});this.sync();}
 reset(){this.target=null;this.positions.clear();this.scene.sectionEnabled=false;this.sync();}
}

// Count oriented clipped surfaces in the stencil buffer. A nonzero count
// at the cap marks material, including the space between outer and inner walls.
export class SectionHatch {
 constructor(scene, T) {
  this.group = new T.Group();
  this.group.renderOrder = -10;
  scene.scene.add(this.group);
  this.masks = new Map();
  this.center = new T.Vector3();
  this.normal = new T.Vector3(0, 0, 1);
  this.materials = [[T.BackSide, T.IncrementWrapStencilOp], [T.FrontSide, T.DecrementWrapStencilOp]]
   .map(([side, op]) => new T.MeshBasicMaterial({
    side, colorWrite: false, depthWrite: false, depthTest: false, clippingPlanes: [scene.clip],
    stencilWrite: true, stencilFunc: T.AlwaysStencilFunc,
    stencilFail: op, stencilZFail: op, stencilZPass: op,
   }));
  const material = new T.ShaderMaterial({
   side: T.DoubleSide, stencilWrite: true, stencilFunc: T.NotEqualStencilFunc,
   polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
   uniforms: {pixelRatio: {value: 1}},
   vertexShader: 'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
   fragmentShader: `
    uniform float pixelRatio;
    void main(){
     float stripe=abs(fract((gl_FragCoord.x-gl_FragCoord.y)/(10.0*pixelRatio)+0.5)-0.5);
     float ink=1.0-smoothstep(0.035,0.16,stripe);
     gl_FragColor=vec4(mix(vec3(0.68,0.76,0.82),vec3(0.19,0.29,0.37),ink),1.0);
    }`,
  });
  this.cap = new T.Mesh(new T.PlaneGeometry(2, 2), material);
  this.cap.renderOrder = 1;
  this.group.add(this.cap);
  this.group.visible = false;
  this.THREE = T;
 }
 reset() {
  for (const meshes of this.masks.values()) for (const mesh of meshes) mesh.removeFromParent();
  this.masks.clear();
  this.group.visible = false;
 }
 update(scene, section) {
  this.group.visible = false;
  if (!scene.sectionEnabled || !section?.position) return;
  for (const meshes of this.masks.values()) for (const mesh of meshes) mesh.visible = false;
  let extent = 0;
  for (const part of scene.parts) {
   if (!part.mesh.visible || !part.stats?.closed || !section.affects(part)) continue;
   const sphere = part.mesh.geometry.boundingSphere;
   if (!sphere) continue;
   part.mesh.updateWorldMatrix(true, false);
   const matrix = part.mesh.matrixWorld;
   this.center.copy(sphere.center).applyMatrix4(matrix);
   const radius = sphere.radius * matrix.getMaxScaleOnAxis();
   if (Math.abs(scene.clip.distanceToPoint(this.center)) >= radius) continue;
   extent = Math.max(extent, this.center.distanceTo(section.position) + radius);
   let masks = this.masks.get(part);
   if (!masks) {
    masks = this.materials.map(material => {
     const mesh = new this.THREE.Mesh(part.mesh.geometry, material);
     mesh.matrixAutoUpdate = false;
     this.group.add(mesh);
     return mesh;
    });
    this.masks.set(part, masks);
   }
   for (const mesh of masks) {
    mesh.matrix.copy(matrix);
    mesh.matrixWorldNeedsUpdate = true;
    mesh.visible = true;
   }
  }
  if (!extent) return;
  this.cap.position.copy(section.position);
  this.cap.quaternion.setFromUnitVectors(this.normal, section.normal);
  this.cap.scale.set(extent, extent, 1);
  this.cap.material.uniforms.pixelRatio.value = scene.renderer.getPixelRatio();
  this.group.visible = true;
 }
}
