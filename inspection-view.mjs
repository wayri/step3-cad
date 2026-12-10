import {validAppearance} from './appearance.mjs';
import {validAnnotations} from './annotations.mjs';

const axes=['x','y','z'];
const modes=['auto','vertex','edge','face','component'];
const number=value=>Number.isFinite(value)&&Math.abs(value)<=1e15;
const vector=(value,size=3)=>Array.isArray(value)&&value.length===size&&value.every(number);
const flag=value=>typeof value==='boolean';
const partRef=ref=>ref&&Number.isInteger(ref.id)&&ref.id>=0&&vector(ref.bounds,6);
export const MAX_REVIEW_VIEWS=24;

export function validateInspectionView(view,{allowReview=true}={}){
 const {camera,section}=view||{};
 if(!camera||!section||typeof view.name!=='string'||!view.name.trim()||view.name.length>80||
    !vector(camera.position)||!vector(camera.target)||!vector(camera.up)||
    !number(camera.height)||camera.height<1e-9||!['native','browser'].includes(view.decoder)||
    !axes.includes(section.axis)||!vector(section.offsets)||![section.enabled,section.flip,section.show,view.edges].every(flag)||
    !Array.isArray(view.hidden)||view.hidden.length>10000||!view.hidden.every(partRef)||
    (view.selected!==null&&!partRef(view.selected))||(section.target!==null&&!partRef(section.target))||
    !modes.includes(view.filter)){
  throw Error('Invalid STEP1 inspection view.');
 }
 const forward=camera.position.map((value,i)=>value-camera.target[i]);
 if(view.annotations!==undefined&&!validAnnotations(view.annotations))throw Error('Invalid STEP1 viewport annotations.');
 if(view.appearance!==undefined&&(!Array.isArray(view.appearance)||view.appearance.length>10000||
    !view.appearance.every(entry=>partRef(entry)&&validAppearance(entry.finish))||
    new Set(view.appearance.map(({id})=>id)).size!==view.appearance.length)){
  throw Error('Invalid STEP1 viewport finish.');
 }
 const perpendicular=forward.map((value,i)=>forward[(i+1)%3]*camera.up[(i+2)%3]-
  forward[(i+2)%3]*camera.up[(i+1)%3]);
 if(Math.hypot(...forward)<1e-9||Math.hypot(...perpendicular)<1e-9)throw Error('Invalid STEP1 camera orientation.');
 if(view.review!==undefined){
  const {views,active}=view.review||{};
  if(!allowReview||!Array.isArray(views)||!views.length||views.length>MAX_REVIEW_VIEWS||
     (active!==null&&(!Number.isInteger(active)||active<0||active>=views.length))){
   throw Error('Invalid saved review gallery.');
  }
  for(const entry of views)validateInspectionView(entry,{allowReview:false});
 }
 return view;
}

function sourcePoint(point,origin){return point.map((value,index)=>value+origin[index]);}
function bounds(part,origin){return [...sourcePoint(part.stats.min,origin),...sourcePoint(part.stats.max,origin)];}

export function captureInspectionView(scene,{name,selected,filter,native,annotations}){
 const reference=part=>part?{id:part.id,bounds:bounds(part,scene.origin)}:null;
 const controller=scene.sectionController(), section=controller.snapshot();
 const appearance=scene.parts.filter(part=>part.appearance).map(part=>({...reference(part),finish:part.appearance}));
 return validateInspectionView({
  name:name.trim(),decoder:native?'native':'browser',
  camera:{
   position:sourcePoint(scene.camera.position.toArray(),scene.origin),
   target:sourcePoint(scene.controls.target.toArray(),scene.origin),
   up:scene.camera.up.toArray(),
   height:(scene.camera.top-scene.camera.bottom)/scene.camera.zoom,
  },
  hidden:scene.parts.filter(part=>!part.mesh.visible).map(reference),
  selected:reference(selected),
  section:{enabled:section.enabled,axis:section.axis,flip:section.flip,show:section.show,
   offsets:axes.map(axis=>section.offsets[axis]),target:reference(section.target?controller.parts()[0]:null)},
  edges:scene.edgeVisible,filter,...(appearance.length?{appearance}:{}),...(annotations?.length?{annotations}:{}),
 });
}

export function applyInspectionView(scene,view,native){
 const sameDecoder=view.decoder===(native?'native':'browser');
 const candidates=scene.parts.map(part=>({part,box:bounds(part,scene.origin)}));
 const byId=new Map(candidates.map(candidate=>[candidate.part.id,candidate]));
 let unresolved=0;
 function find(ref){
  if(!ref)return null;
  const overlaps=({box})=>box.every((value,index)=>Math.abs(value-ref.bounds[index])<=.05);
  const known=sameDecoder&&byId.get(ref.id);
  if(known&&overlaps(known))return known.part;
  const matches=candidates.filter(overlaps);
  if(matches.length===1)return matches[0].part;
  unresolved++;
  return null;
 }
 const hidden=new Set(view.hidden.map(find).filter(Boolean));
 for(const part of scene.parts)part.mesh.visible=!hidden.has(part);
 const selected=find(view.selected),target=find(view.section.target);
 const finishes=new Map((view.appearance||[]).flatMap(ref=>{
  const part=find(ref);
  return part?[[part,ref.finish]]:[];
 }));
 const changes=scene.parts.filter(part=>part.appearance||finishes.has(part))
  .map(part=>[part,finishes.get(part)||null]);
 if(changes.length)scene.setAppearances(changes);
 scene.setEdges(view.edges);
 const {camera,controls}=scene;
 const relative=point=>point.map((value,i)=>value-scene.origin[i]);
 camera.position.set(...relative(view.camera.position));
 controls.target.set(...relative(view.camera.target));
 camera.up.set(...view.camera.up).normalize();
 scene.syncOrbitUp();
 controls.update();
 const half=view.camera.height/2,aspect=scene.canvas.clientWidth/scene.canvas.clientHeight;
 Object.assign(camera,{top:half,bottom:-half,left:-half*aspect,right:half*aspect,zoom:1});
 camera.updateProjectionMatrix();
 scene.updateDepth();
 scene.sectionController().restore({
  ...view.section,enabled:view.section.enabled&&(!view.section.target||!!target),
  target:target?{id:target.id,...(target.objectId?{objectId:target.objectId}:{})}:null,
  offsets:Object.fromEntries(axes.map((axis,i)=>[axis,view.section.offsets[i]])),
 });
 scene.invalidate();
 return {selected,unresolved};
}
