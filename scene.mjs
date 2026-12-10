import {removalOffsets} from './disassembly-view.mjs';
import {SectionPlane,SectionHatch} from '/section-plane.mjs';
import * as THREE from 'three';
import {OrbitControls} from '/vendor/OrbitControls.js';
import {defaultAppearance,studioReflection,validAppearance} from './appearance.mjs';

function hoverStroke(points,color,width,resolution,clip,order){
 const positions=[],other=[],sides=[],indices=[];
 for(let i=1;i<points.length;i++){const a=points[i-1],b=points[i],offset=positions.length/3;positions.push(...a,...a,...b,...b);other.push(...b,...b,...a,...a);sides.push(1,-1,-1,1);indices.push(offset,offset+1,offset+2,offset+2,offset+1,offset+3);}
 const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geometry.setAttribute('other',new THREE.Float32BufferAttribute(other,3));geometry.setAttribute('side',new THREE.Float32BufferAttribute(sides,1));geometry.setIndex(indices);
 const material=new THREE.ShaderMaterial({uniforms:{color:{value:new THREE.Color(color)},width:{value:width},resolution:{value:new THREE.Vector2(...resolution)}},vertexShader:`
  attribute vec3 other;attribute float side;uniform vec2 resolution;uniform float width;
  #include <clipping_planes_pars_vertex>
  void main(){vec4 mvPosition=modelViewMatrix*vec4(position,1.0);vec4 p=projectionMatrix*mvPosition;vec4 q=projectionMatrix*modelViewMatrix*vec4(other,1.0);vec2 delta=(q.xy/q.w-p.xy/p.w)*resolution;float len=length(delta);vec2 direction=len>0.001?delta/len:vec2(1.0,0.0);p.xy+=vec2(-direction.y,direction.x)*side*width/resolution*p.w;gl_Position=p;
   #include <clipping_planes_vertex>
  }`,fragmentShader:`uniform vec3 color;
  #include <clipping_planes_pars_fragment>
  void main(){
   #include <clipping_planes_fragment>
   gl_FragColor=vec4(color,1.0);
   #include <colorspace_fragment>
  }`,depthTest:false,depthWrite:false,transparent:true,side:THREE.DoubleSide,toneMapped:false,clipping:true,clippingPlanes:clip});
 const mesh=new THREE.Mesh(geometry,material);mesh.frustumCulled=false;mesh.renderOrder=order;return mesh;
}

function precisionMarker(kind,color,resolution){const group=new THREE.Group();group.userData.precisionMarker=true;const paths=kind==='vertex'||kind==='point'?[[[-4,-4,0],[4,-4,0],[4,4,0],[-4,4,0],[-4,-4,0]]]:kind==='edge'?[[[0,-4,0],[4,0,0],[0,4,0],[-4,0,0],[0,-4,0]]]:[];paths.push([[-10,0,0],[-6,0,0]],[[6,0,0],[10,0,0]],[[0,-10,0],[0,-6,0]],[[0,6,0],[0,10,0]]);for(const path of paths)group.add(hoverStroke(path,0x17202b,3.5,resolution,[],99),hoverStroke(path,color,1.25,resolution,[],100));return group;}

export class InspectionScene{
 constructor(canvas){
  this.canvas=canvas;this.parts=[];this.origin=[0,0,0];this.selected=null;this.sectionAxis='z';this.sectionFraction=.5;this.sectionFlip=false;this.sectionEnabled=false;this.showSectionPlane=true;this.explosion=0;this.edgeVisible=true;
  // Rebasing and a tight orthographic depth interval retain polygon-offset support.
  this.renderer=new THREE.WebGLRenderer({canvas,antialias:true,stencil:true,powerPreference:'high-performance'});
   this.renderer.setPixelRatio(Math.min(devicePixelRatio,2));this.renderer.localClippingEnabled=true;
   this.renderer.outputColorSpace=THREE.SRGBColorSpace;
  this.scene=new THREE.Scene();this.camera=new THREE.OrthographicCamera(-100,100,100,-100,.01,10000);this.camera.up.set(0,0,1);this.camera.position.set(180,-230,180);
  this.controls=this.createViewportControls();
  this.scene.add(new THREE.HemisphereLight(0xe6f2ff,0x455666,2));
  for(const [color,intensity,position] of [[0xffffff,3,[100,-180,300]],[0xabc9e8,1.2,[-150,80,90]]]){const light=new THREE.DirectionalLight(color,intensity);light.position.set(...position);this.scene.add(light);}
  this.root=new THREE.Group();this.overlay=new THREE.Group();this.measurements=new THREE.Group();this.sectionVisual=new THREE.Group();this.featureSelection=new THREE.Group();this.scene.add(this.root,this.overlay,this.measurements,this.sectionVisual,this.featureSelection);
  this.clip=new THREE.Plane();this.box=new THREE.Box3();this.size=new THREE.Vector3(100,100,100);this.center=new THREE.Vector3();this.radius=100;this.raycaster=new THREE.Raycaster();this.frame=null;this.meshParts=new WeakMap();
  new ResizeObserver(()=>this.resize()).observe(canvas.parentElement);this.resize();
 }
 createViewportControls(){
  const controls=new OrbitControls(this.camera,this.canvas);
  controls.enableDamping=false;
  controls.screenSpacePanning=true;
  // OrbitControls switches a pan binding to orbit when a modifier is held.
  controls.mouseButtons={LEFT:null,MIDDLE:THREE.MOUSE.PAN,RIGHT:null};
  controls.zoomToCursor=true;
  controls.addEventListener('change',()=>{this.updateDepth();this.invalidate();});
  return controls;
 }
 theme(light){this.scene.background=new THREE.Color(light?0xf0f3f6:0x171b22);this.invalidate();}
 render(){
  this.featureSelection.visible=Boolean(this.selectedFeature?.part.mesh.visible);
  if(this.sectionEnabled)this._sectionHatch??=new SectionHatch(this,THREE);
  this._sectionHatch?.update(this,this._sectionPlane);
  this.renderer.render(this.scene,this.camera);
  this.onRender?.();
 }
 invalidate(){if(this.sectionEnabled)this._sectionPlane?.sync();for(const group of [this.overlay,this.measurements,this.featureSelection])group?.traverse(o=>{if(o.userData.precisionMarker){o.quaternion.copy(this.camera.quaternion);o.scale.setScalar(this.worldPerPixel());}});if(this.frame!==null)return;this.frame=requestAnimationFrame(()=>{this.frame=null;this.render();});}
 resize(){const rect=this.canvas.parentElement.getBoundingClientRect();if(!rect.width||!rect.height)return;const aspect=rect.width/rect.height,vertical=this.camera.top-this.camera.bottom;this.camera.left=-vertical*aspect/2;this.camera.right=vertical*aspect/2;this.camera.updateProjectionMatrix();this.renderer.setSize(rect.width,rect.height,false);for(const group of [this.overlay,this.measurements,this.featureSelection])group?.traverse(object=>object.material?.uniforms?.resolution?.value.set(rect.width,rect.height));this.invalidate();}
 clear(group){for(const child of [...group.children]){child.traverse(o=>{o.geometry?.dispose();for(const m of [].concat(o.material||[]))m.dispose();});group.remove(child);}}
 reset(origin=[0,0,0]){this._sectionPlane?.reset();this._sectionHatch?.reset();this.clear(this.featureSelection);this.selectedFeature=null;this.clear(this.root);this.clear(this.overlay);this.clear(this.measurements);this.parts=[];this.meshParts=new WeakMap();this.origin=origin;this.selected=null;this.hoverKey=null;this.hoveredComponent=null;this.explosion=0;this.assembledPositions=null;this.explodePlan=null;this.disassembly=null;this.sectionEnabled=false;this.sectionVisual.visible=false;}
 beginImport(origin=[0,0,0]){return {root:new THREE.Group(),parts:[],meshParts:new WeakMap(),origin};}
 commitImport(stage){this.reset(stage.origin);this.scene.remove(this.root);this.root=stage.root;this.scene.add(this.root);this.parts=stage.parts;this.meshParts=stage.meshParts;this.finish();}
 discardImport(stage){this.clear(stage.root);}
 addPart(meta,positions,index,stage){
  const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));geometry.setIndex(new THREE.BufferAttribute(index,1));
  const hasCadNormals=meta.normals?.length===positions.length;
  if(hasCadNormals)geometry.setAttribute('normal',new THREE.BufferAttribute(meta.normals,3));
  else geometry.computeVertexNormals();
  geometry.computeBoundingBox();geometry.computeBoundingSphere();
  const list=stage?.parts||this.parts,group=stage?.root||this.root;
  const palette=[0x91b5b9,0xb7c8d6,0x9cb8a5,0xc7ad86,0x9cacc9,0xb6a4ba,0x8dc1b5],color=Array.isArray(meta.color)?new THREE.Color().setRGB(...meta.color):new THREE.Color(palette[list.length%palette.length]);
  // Filled faces are offset away from their explicit topological edge strokes.
  const vertexColors=meta.colors?.length===positions.length;
  if(vertexColors)geometry.setAttribute('color',new THREE.BufferAttribute(meta.colors,3));
  const useFlatShading=meta.flatShading===true||(!hasCadNormals&&meta.stats?.exact===false&&meta.name==='STL mesh');
  const isOpticalGlass=/(?:sapphire|crystal|glass|lens|window)/i.test(meta.name||'');
  const material=isOpticalGlass
   ? new THREE.MeshStandardMaterial({color:0xd8eeff,emissiveIntensity:0,roughness:.06,metalness:.12,transparent:true,opacity:.14,depthWrite:false,side:THREE.DoubleSide,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1})
   : new THREE.MeshStandardMaterial({color:vertexColors?0xffffff:color,vertexColors,emissiveIntensity:0,roughness:.6,metalness:.08,flatShading:useFlatShading,side:THREE.DoubleSide,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1+(list.length%16)/32});
  const mesh=new THREE.Mesh(geometry,material);if(isOpticalGlass)mesh.renderOrder=4;group.add(mesh);
  let edgePositions;
  if(meta.edges?.length){const values=[];for(const edge of meta.edges)for(let j=1;j<edge.points.length;j++)values.push(...edge.points[j-1],...edge.points[j]);edgePositions=new Float32Array(values);}
  else if(index.length/3<=150000){const edgeGeometry=new THREE.EdgesGeometry(geometry,25);edgePositions=edgeGeometry.attributes.position.array.slice();edgeGeometry.dispose();}
  else {edgePositions=new Float32Array(0);}
  const lineGeometry=new THREE.BufferGeometry();lineGeometry.setAttribute('position',new THREE.BufferAttribute(edgePositions,3));
  const lines=new THREE.LineSegments(lineGeometry,new THREE.LineBasicMaterial({color:isOpticalGlass?0x9ec5e6:0x344c58,depthWrite:false,transparent:isOpticalGlass,opacity:isOpticalGlass?.22:1}));lines.visible=this.edgeVisible;lines.renderOrder=2;mesh.add(lines);
  const stats=meta.stats;const part={...meta,cadMaterial:meta.material||null,mesh,geometry,material,lines,color,hasFaceColors:vertexColors,stats,mid:new THREE.Vector3(...stats.min).add(new THREE.Vector3(...stats.max)).multiplyScalar(.5)};
  (stage?.meshParts??(this.meshParts??=new WeakMap())).set(mesh,part);
  list.push(part);if(!stage)this.invalidate();return part;
 }
 finish(){this.box.setFromObject(this.root);this.box.getCenter(this.center);this.box.getSize(this.size);this.radius=Math.max(this.size.length()/2,1e-4);this.sectionFraction=.5;this.setSection(false);this.fit('iso');}
 updateDepth(){if(!this.parts.length)return;const distance=this.camera.position.distanceTo(this.center),travel=this.explosion?this.parts.reduce((max,part)=>Math.max(max,part.mesh.position.length()),0):0,extent=this.radius*2+travel;this.camera.near=Math.max(.00001,distance-extent);this.camera.far=Math.max(this.camera.near+extent*2,distance+extent);this.camera.updateProjectionMatrix();}
 syncOrbitUp(){// Three r171 caches this transform at construction; CAD top/bottom and roll change up.
  if(this.controls._quat&&this.controls._quatInverse){this.controls._quat.setFromUnitVectors(this.camera.up,new THREE.Vector3(0,1,0));this.controls._quatInverse.copy(this.controls._quat).invert();}
 }
 orient(direction){const d=new THREE.Vector3(...direction);if(!d.lengthSq())return;d.normalize();const distance=Math.max(this.camera.position.distanceTo(this.controls.target),.001);this.camera.up.set(...(Math.abs(d.z)>.9999?[0,d.z>0?1:-1,0]:[0,0,1]));this.syncOrbitUp();this.camera.position.copy(this.controls.target).addScaledVector(d,distance);this.controls.update();this.updateDepth();this.invalidate();}
 rollView(angle){const back=this.camera.position.clone().sub(this.controls.target).normalize(),up=new THREE.Vector3(0,1,0).applyQuaternion(this.camera.quaternion);this.camera.up.copy(up.applyAxisAngle(back,angle));this.syncOrbitUp();this.controls.update();this.invalidate();}
 orbitView(dx,dy){const offset=this.camera.position.clone().sub(this.controls.target),up=this.camera.up.clone().normalize();offset.applyAxisAngle(up,-dx*.008);const angle=offset.angleTo(up),next=THREE.MathUtils.clamp(angle+dy*.008,.001,Math.PI-.001),right=up.clone().cross(offset).normalize();offset.applyAxisAngle(right,next-angle);this.camera.position.copy(this.controls.target).add(offset);this.controls.update();this.updateDepth();this.invalidate();}
 fit(view,{leftInset=0,rightInset=0}={}){
  const visible=this.parts.filter(p=>p.mesh.visible);if(!visible.length)return;
  const bounds=new THREE.Box3();visible.forEach(p=>bounds.union(new THREE.Box3().setFromObject(p.mesh)));const c=bounds.getCenter(new THREE.Vector3()),s=bounds.getSize(new THREE.Vector3()),radius=Math.max(s.length()/2,.001);
  let direction=this.camera.position.clone().sub(this.controls.target).normalize();
  if(view==='iso')direction.set(1,-1,.85).normalize();if(view==='top')direction.set(0,0,1);if(view==='front')direction.set(0,-1,0);if(view==='right')direction.set(1,0,0);
  // Explicit views reset screen up. Fit alone preserves the current view and roll.
  if(view)this.camera.up.set(...(view==='top'?[0,1,0]:[0,0,1]));
  this.syncOrbitUp();this.controls.target.copy(c);this.camera.position.copy(c).addScaledVector(direction,radius*4+1);
  const width=this.canvas.clientWidth,height=this.canvas.clientHeight;
  const aspect=width/height,available=Math.max(Math.min(width,96),width-leftInset-rightInset);
  const half=radius*1.12/Math.min(available/height,1);
  const right=this.camera.up.clone().cross(direction).normalize();
  const shift=THREE.MathUtils.clamp(rightInset-leftInset,available-width,width-available);
  this.controls.target.addScaledVector(right,shift*half/height);
  this.camera.position.addScaledVector(right,shift*half/height);
  this.camera.top=half;this.camera.bottom=-half;this.camera.left=-half*aspect;this.camera.right=half*aspect;this.camera.zoom=1;this.controls.minZoom=.05;this.controls.maxZoom=10000;
  this.controls.update();this.updateDepth();this.invalidate();
 }
 project(point){const p=new THREE.Vector3(...point).project(this.camera),rect=this.canvas.getBoundingClientRect();return [(p.x+1)*rect.width/2,(1-p.y)*rect.height/2,1];}
 sourcePoint(point,part){return part.mesh.worldToLocal(point.clone()).toArray();}
 scenePoint(point,part){const local=new THREE.Vector3(...point);return part?part.mesh.localToWorld(local):local;}
 partForMesh(mesh){return this.meshParts?.get(mesh)??this.parts.find(part=>part.mesh===mesh);}
 pick(x,y){
  const rect=this.canvas.getBoundingClientRect();
  const raycaster=this.raycaster;
  raycaster.setFromCamera(new THREE.Vector2(x/rect.width*2-1,1-y/rect.height*2),this.camera);
  const hits=[];
  let nearest=null;
  for(const part of this.parts){
   const mesh=part.mesh;
   if(!mesh.visible||!mesh.layers.test(raycaster.layers))continue;
   mesh.raycast(raycaster,hits);
   if(hits.length){
    const clipped=this.sectionClips(part);
    // Resolve ties in the same mesh and traversal order as Three's stable sort.
    for(const hit of hits){
     if(nearest&&nearest.distance<=hit.distance)continue;
     if(!clipped||this.clip.distanceToPoint(hit.point)>=-1e-7)nearest=hit;
    }
    hits.length=0;
   }
  }
  return nearest;
 }
 pickAll(x,y){
  const rect=this.canvas.getBoundingClientRect();
  const raycaster=this.raycaster;
  raycaster.setFromCamera(new THREE.Vector2(x/rect.width*2-1,1-y/rect.height*2),this.camera);
  const hits=[],bestByPart=new Map();
  for(const part of this.parts){
   const mesh=part.mesh;
   if(!mesh.visible||!mesh.layers.test(raycaster.layers))continue;
   mesh.raycast(raycaster,hits);
   if(hits.length){
    const clipped=this.sectionClips(part);
    let partNearest=null;
    for(const hit of hits){
     if(partNearest&&partNearest.distance<=hit.distance)continue;
     if(!clipped||this.clip.distanceToPoint(hit.point)>=-1e-7)partNearest=hit;
    }
    if(partNearest)bestByPart.set(part,partNearest);
    hits.length=0;
   }
  }
  return [...bestByPart.values()].sort((a,b)=>a.distance-b.distance);
 }
 visiblePoint(point,part){const world=this.scenePoint(point,part);if(this.sectionClips(part)&&this.clip.distanceToPoint(world)<-1e-6)return false;const screen=this.project(world.toArray()),hit=this.pick(screen[0],screen[1]);return !hit||world.clone().sub(hit.point).dot(this.raycaster.ray.direction)<=Math.max(this.worldPerPixel()*.25,1e-6);}
 setAppearances(changes){
  if(changes.some(([,appearance])=>appearance!==null&&!validAppearance(appearance)))throw Error('Invalid viewport finish.');
  if(changes.some(([,appearance])=>appearance!==null))this.reflection??=studioReflection(THREE,this.renderer);
  for(const [part,appearance] of changes){
   part.appearance=appearance?{...appearance}:null;
   part.material.roughness=appearance?.roughness??defaultAppearance.roughness;
   part.material.metalness=appearance?.metalness??defaultAppearance.metalness;
   const envMap=appearance?this.reflection.texture:null;
   if(part.material.envMap!==envMap){part.material.envMap=envMap;part.material.needsUpdate=true;}
  }
  this.refreshSelection(changes.map(([part])=>part));
  this.invalidate();
 }
 setColorEditing(enabled){
  if(this.colorEditing===enabled)return;
  this.colorEditing=enabled;this.refreshSelection(this.highlightedParts(this.selected,this.hoveredComponent));this.invalidate();
 }
 highlightedParts(...parts){
  const affected=new Set(parts.filter(Boolean));
  const ids=new Set([...affected].map(part=>part.objectId).filter(Boolean));
  if(ids.size)for(const part of this.parts)if(ids.has(part.objectId))affected.add(part);
  return affected;
 }
 refreshSelection(parts=this.parts){for(const p of parts){const selected=!this.selectedFeature&&(p===this.selected||!!(this.selected?.objectId&&p.objectId===this.selected.objectId)),hover=p===this.hoveredComponent||!!(this.hoveredComponent?.objectId&&p.objectId===this.hoveredComponent.objectId);
  const useFaceColors=p.hasFaceColors===true&&!p.appearance?.tint;
  if(Boolean(p.material.vertexColors)!==useFaceColors){p.material.vertexColors=useFaceColors;p.material.needsUpdate=true;}
  if(useFaceColors)p.material.color.setHex(0xffffff);
  else if(p.appearance?.tint)p.material.color.set(p.appearance.tint);
  else if(p.color)p.material.color.copy(p.color);
  else p.material.color.setHex(0x91b5b9);
  if(selected&&!useFaceColors&&!p.appearance&&!this.colorEditing)p.material.color.setHex(0x288fed);
  p.material.emissive.setHex(hover?0x9b5700:selected?0x123e73:0);
  p.material.emissiveIntensity=this.colorEditing?0:hover ? .55 : selected ? (p.appearance ? .32 : .65) : 0;
  p.lines.material.color.setHex(hover?0xffb323:selected?(this.colorEditing?0x4ab5ff:0x073966):0x344c58);
 }}
 selectPart(part,feature=null){
  const previous=this.selected;
  this.selected=part;
  this.selectedFeature=feature;
  this.redrawSelectedFeature();
  this.refreshSelection(this.highlightedParts(previous,part));
  this.invalidate();
 }
 redrawSelectedFeature(){
  if(!this.featureSelection)return;
  this.clear(this.featureSelection);
  if(this.selectedFeature?.part.mesh.visible)this.drawFeature(this.selectedFeature,this.featureSelection,0x56b4ff);
 }
 setEdges(value){this.edgeVisible=value;this.parts.forEach(p=>p.lines.visible=value);this.invalidate();}
 explode(fraction){
  const next=Math.max(0,Math.min(1,Number(fraction)||0));
  const offsets=next&&this.disassembly?removalOffsets(this.parts,this.disassembly,next):null;
  if(offsets&&!this.assembledPositions)this.assembledPositions=new Map(this.parts.map(part=>[part,part.mesh.position.clone()]));
  if(this.assembledPositions){
   for(const [part,position] of this.assembledPositions){
    part.mesh.position.copy(position);
    if(offsets){
     const [x,y,z]=offsets.get(part.id)||[0,0,0];
     part.mesh.position.x+=x;part.mesh.position.y+=y;part.mesh.position.z+=z;
    }
   }
   if(!offsets)this.assembledPositions=null;
  }
  this.explosion=next;
  this.clear(this.overlay);this.clear(this.measurements);this.redrawSelectedFeature();this.updateDepth();this.invalidate();
 }
 sectionController(){return this._sectionPlane??=new SectionPlane(this,THREE);}
 setSection(enabled,axis=this.sectionAxis,fraction=this.sectionFraction,flip=this.sectionFlip){this.hoverKey=null;this.clear(this.overlay);this.hoverMarker=null;this.hoverHalo=null;const position=this.sectionController().set(enabled,axis,fraction,flip);this.redrawSelectedFeature();this.invalidate();return position;}
 sectionDragDelta(dx,dy){if(!this.sectionHandle)return 0;const drag=this.sectionController().beginDrag(...this.project(this.sectionHandle.position.toArray()));return drag?(drag.direction[0]**2+drag.direction[1]**2>=16?(dx*drag.direction[0]+dy*drag.direction[1])/(drag.direction[0]**2+drag.direction[1]**2):-dy/180):0;}
 sectionClips(part){return this.sectionEnabled&&(!this._sectionPlane||this._sectionPlane.affects(part));}
 showHover(snap){if(!snap&&!this.hoverKey&&!this.hoveredComponent&&!this.overlay.children.length)return;const key=snap?`${snap.part.id}:${snap.kind}:${snap.id}`:null;if(key&&key===this.hoverKey&&(snap.kind==='component'||this.hoverMarker?.parent===this.overlay)){if(this.hoverMarker)this.hoverMarker.position.copy(this.scenePoint(snap.point,snap.part));this.invalidate();return;}this.hoverKey=key;const previous=this.hoveredComponent;this.hoveredComponent=snap?.kind==='component'?snap.part:null;if(previous!==this.hoveredComponent)this.refreshSelection(this.highlightedParts(previous,this.hoveredComponent));this.clear(this.overlay);this.hoverMarker=null;this.hoverHalo=null;if(!snap){this.invalidate();return;}if(snap.kind!=='component')this.hoverMarker=this.drawFeature(snap,this.overlay,0xffb323);
  this.invalidate();
 }
 drawFeature(snap,group,color){
  const part=snap.part,position=snap.point?this.scenePoint(snap.point,part):null,clip=this.sectionClips(part)?[this.clip]:[],resolution=[this.canvas.clientWidth,this.canvas.clientHeight];
  const stroke=points=>{const world=points.map(p=>this.scenePoint(p,part).toArray());group.add(hoverStroke(world,0x17202b,7,resolution,clip,70),hoverStroke(world,color,3.5,resolution,clip,71));};
  if(snap.kind==='edge'&&snap.edge)stroke(snap.edge.points);
  if(snap.kind==='face'&&snap.face){
   const source=part.geometry.attributes.position,idxArr=part.geometry.index?.array;
   let values;
   if(snap.face.triangles?.length&&idxArr){
    const tris=snap.face.triangles;values=new Float32Array(tris.length*9);
    for(let t=0;t<tris.length;t++){
     const base=tris[t]*3;
     for(let c=0;c<3;c++){
      const vi=idxArr[base+c],out=(t*3+c)*3;
      values[out]=source.getX(vi);values[out+1]=source.getY(vi);values[out+2]=source.getZ(vi);
     }
    }
   }else if(idxArr){
    const first=snap.face.first*3,count=(snap.face.last-snap.face.first+1)*3,indices=idxArr.subarray(first,first+count);
    values=new Float32Array(count*3);
    for(let i=0;i<indices.length;i++){const index=indices[i];values[i*3]=source.getX(index);values[i*3+1]=source.getY(index);values[i*3+2]=source.getZ(index);}
   }else{
    const first=snap.face.first*3,count=(snap.face.last-snap.face.first+1)*3;
    values=new Float32Array(count*3);
    for(let i=0;i<count;i++){const index=first+i;values[i*3]=source.getX(index);values[i*3+1]=source.getY(index);values[i*3+2]=source.getZ(index);}
   }
   const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(values,3));
   const mesh=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({color:color,transparent:true,opacity:.68,side:THREE.DoubleSide,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2,clippingPlanes:clip,toneMapped:false}));
   part.mesh.updateWorldMatrix(true,false);mesh.matrixAutoUpdate=false;mesh.matrix.copy(part.mesh.matrixWorld);mesh.renderOrder=60;group.add(mesh);
   for(const edge of part.edges||[])if(snap.face.edgeIds?.includes(edge.id))stroke(edge.points);
  }
  if(position&&snap.kind!=='component'&&(!clip.length||this.clip.distanceToPoint(position)>=-1e-6)){const marker=precisionMarker(snap.kind,color,resolution);marker.position.copy(position);group.add(marker);return marker;}return null;
 }
 worldPerPixel(){return (this.camera.top-this.camera.bottom)/this.camera.zoom/this.canvas.clientHeight;}
 showAngle(result){
  this.clear(this.measurements);const center=new THREE.Vector3(...result.pointA),a=new THREE.Vector3(...result.directions[0]),b=new THREE.Vector3(...result.directions[1]),r=this.worldPerPixel()*55;
  let tangent=b.clone().addScaledVector(a,-a.dot(b));if(tangent.length()<1e-8)tangent=a.clone().cross(new THREE.Vector3(0,0,1));if(tangent.length()<1e-8)tangent=a.clone().cross(new THREE.Vector3(0,1,0));tangent.normalize();const points=[];for(let i=0;i<=48;i++){const angle=result.radians*i/48;points.push(center.clone().addScaledVector(a,r*Math.cos(angle)).addScaledVector(tangent,r*Math.sin(angle)));}
  for(const vertices of [[center,center.clone().addScaledVector(a,r*1.35)],[center,center.clone().addScaledVector(b,r*1.35)],points]){const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(vertices),new THREE.LineBasicMaterial({color:0x35a787,depthTest:false,depthWrite:false}));line.renderOrder=100;this.measurements.add(line);}this.invalidate();
 }
 showMeasurement(a,b,projectedEnd){
  this.clear(this.measurements);const color=0x35a787,point=p=>new THREE.Vector3(...p),line=(points,dashed=false)=>{const material=dashed?new THREE.LineDashedMaterial({color:0x8798ab,dashSize:this.worldPerPixel()*5,gapSize:this.worldPerPixel()*3,depthTest:false,depthWrite:false}):new THREE.LineBasicMaterial({color,depthTest:false,depthWrite:false});const object=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),material);if(dashed)object.computeLineDistances();object.renderOrder=100;this.measurements.add(object);};
  for(const p of [a,b].filter(Boolean)){const marker=precisionMarker('point',color,[this.canvas.clientWidth,this.canvas.clientHeight]);marker.position.copy(point(p));this.measurements.add(marker);}
  if(a&&b){const start=point(a),end=point(projectedEnd||b),direction=end.clone().sub(start);if(direction.length()>1e-10){direction.normalize();const view=this.camera.getWorldDirection(new THREE.Vector3()),offset=new THREE.Vector3().crossVectors(direction,view);if(offset.length()<1e-8)offset.setFromMatrixColumn(this.camera.matrixWorld,0);offset.normalize().multiplyScalar(this.worldPerPixel()*24);const da=start.clone().add(offset),db=end.clone().add(offset);line([start,da],true);line([end,db],true);line([da,db]);const tick=offset.clone().normalize().multiplyScalar(this.worldPerPixel()*4);for(const p of [da,db])line([p.clone().sub(tick),p.clone().add(tick)]);}if(projectedEnd)line([end,point(b)],true);}this.invalidate();
 }

}
