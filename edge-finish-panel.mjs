import * as THREE from 'three';
import {icon} from './ui-icons.mjs';

export class EdgeFinishPanel{
 constructor(host,scene,model,onPick){
  Object.assign(this,{scene,model,onPick,ticket:0,active:false});
  host.innerHTML=`
   <div class="mech-actions"><button data-finish="fillet" aria-pressed="true">Fillet</button><button data-finish="chamfer" aria-pressed="false">Chamfer</button></div>
   <label><span data-finish="dimension">Radius (mm)</span><input data-finish="amount" type="number" step="0.1" min="0.001" value="1"></label>
   <div class="mech-actions"><button data-finish="pick">Pick edge</button><button class="mech-primary" data-finish="apply" disabled>Apply</button><button data-finish="cancel">Cancel</button></div>
   <p class="hint" role="status" data-finish="status"></p>`;
  this.field=key=>host.querySelector(`[data-finish="${key}"]`);
  for(const [key,symbol] of [['fillet','face'],['chamfer','edge'],['apply','save'],['pick','point'],['cancel','close']]){
   this.field(key).prepend(icon(symbol));
  }
  this.kind='fillet';
  this.field('fillet').onclick=()=>this.setKind('fillet');
  this.field('chamfer').onclick=()=>this.setKind('chamfer');
  this.field('amount').oninput=()=>this.schedule();
  this.field('pick').onclick=()=>this.reset(true);
  this.field('cancel').onclick=()=>this.reset(false);
  this.field('apply').onclick=()=>this.commit();
  this.activate(false);
 }
 activate(active){
  if(this.active===active)return;
  this.active=active;
  this.reset(active);
 }
 setKind(kind){
  this.kind=kind;
  for(const button of ['fillet','chamfer'])this.field(button).setAttribute('aria-pressed',String(button===kind));
  this.field('dimension').textContent=kind==='fillet'?'Radius (mm)':'Equal setback (mm)';
  this.schedule();
 }
 setStatus(text){this.field('status').textContent=text;}
 clearPreview(){
  if(!this.preview)return;
  for(const [part,visible] of this.preview.original)part.mesh.visible=visible;
  this.scene.clear(this.preview.group);
  this.preview.group.removeFromParent();
  this.preview=null;
  this.scene.invalidate();
 }
 reset(pick){
  this.ticket++;
  clearTimeout(this.timer);
  this.clearPreview();
  this.reference=null;
  this.picking=pick;
  this.accepted=null;
  this.field('apply').disabled=true;
  this.onPick(pick);
  this.setStatus(this.model.document?(pick?'Click a corner edge on a solid.':'Pick an edge to start a new preview.'):'Create a model or use Edit current CAD first.');
 }
 acceptPick(snap){
  if(!this.active||(!this.picking&&!this.reference))return false;
  if(this.reference)return true;
  if(!this.model.document||this.model.busy)return true;
  const {part,edge}=snap||{};
  const body=this.model.objects.find(item=>item.id===part?.objectId&&item.kind==='solid');
  if(!body||!edge?.signature){
   this.setStatus('Pick a native edge on a saved solid body.');
   return true;
  }
  this.reference={id:body.id,edge:{type:edge.type,length:edge.length,
   points:edge.signature.map(point=>point.map((value,i)=>value+this.scene.origin[i]))}};
  this.schedule();
  return true;
 }
 schedule(){
  if(!this.reference)return;
  this.ticket++;
  this.accepted=null;
  this.field('apply').disabled=true;
  clearTimeout(this.timer);
  const amount=this.field('amount').valueAsNumber;
  if(!(amount>0)){
   this.clearPreview();
   this.setStatus('Enter a positive dimension.');
   return;
  }
  this.setStatus('Updating native preview…');
  this.timer=setTimeout(()=>this.renderPreview(),200);
 }
 async renderPreview(){
  if(!this.active||!this.reference||this.running)return;
  clearTimeout(this.timer);
  const amount=this.field('amount').valueAsNumber;
  if(!(amount>0))return;
  const ticket=this.ticket,document=this.model.document;
  const operation={op:'edge-finish',kind:this.kind,amount,...this.reference};
  this.running=true;
  try{
   const preview=await this.model.api('/'+document.id+'/edge-preview',{revision:document.revision,operation});
   if(ticket!==this.ticket||document!==this.model.document)return;
   this.showPreview(preview,operation.id);
   this.accepted={document,operation};
   this.field('apply').disabled=false;
   this.setStatus('Preview ready. Apply to save the finish.');
  }catch(error){
   if(ticket!==this.ticket)return;
   this.clearPreview();
   this.setStatus(error.message);
  }finally{
   this.running=false;
   if(ticket!==this.ticket&&this.active&&this.reference)this.renderPreview();
  }
 }
 showPreview(data,id){
  this.clearPreview();
  const scene=this.scene;
  const original=scene.parts.filter(part=>part.objectId===id).map(part=>[part,part.mesh.visible]);
  const group=new THREE.Group();
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(data.positions,3));
  geometry.setIndex(data.indices);
  geometry.computeVertexNormals();
  const mesh=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({
   color:0xe8af65,roughness:.55,side:THREE.DoubleSide,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1,
  }));
  mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry,25),
   new THREE.LineBasicMaterial({color:0x71471e,depthWrite:false})));
  group.position.set(...data.origin.map((value,i)=>value-scene.origin[i]));
  group.add(mesh);
  for(const [part] of original)part.mesh.visible=false;
  scene.scene.add(group);
  this.preview={group,original};
  scene.showHover(null);
 }
 async commit(){
  const accepted=this.accepted;
  if(!accepted||accepted.document!==this.model.document||this.model.busy)return;
  this.reset(false);
  await this.model.run(()=>this.model.rebuild([...accepted.document.operations,accepted.operation]));
 }
}
