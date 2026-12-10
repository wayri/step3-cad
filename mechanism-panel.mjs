import * as THREE from 'three';
import {icon} from './ui-icons.mjs';
import {MechanismPose,jointTravel,mechanismExample} from './mechanism.mjs';
import {captureMotionGif} from './motion-gif.mjs';

export class MechanismPanel{
 constructor(host,viewport,scene,model,{onPose,onPick,allowMeshEdges=false}){
  Object.assign(this,{host,scene,model,onPose,onPick,allowMeshEdges});
  host.innerHTML=`
   <div class="mech-actions"><button data-motion="example">New sample mechanism</button></div>
   <label>Joint to edit<select data-motion="joint"></select></label>
   <label>Joint type<select data-motion="kind"><option value="revolute">Hinge</option><option value="prismatic">Slider</option></select></label>
   <div class="mech-grid"><label>Min travel <span data-motion="min-unit"></span><input data-motion="min" type="number" step="any" value="-90"></label><label>Max travel <span data-motion="max-unit"></span><input data-motion="max" type="number" step="any" value="90"></label></div>
   <div class="mech-grid"><label>Start stop <span data-motion="start-stop-unit"></span><input data-motion="start-stop" type="number" step="any" placeholder="Use min travel"></label><label>End stop <span data-motion="end-stop-unit"></span><input data-motion="end-stop" type="number" step="any" placeholder="Use max travel"></label></div>
   <label>Moving body<select data-motion="body"></select></label>
   <button data-motion="pick-body" class="quiet-button">Pick moving body</button>
   <label>Parent body<select data-motion="parent"></select></label>
   <button data-motion="pick-parent" class="quiet-button">Pick parent body</button>
   <label>Axis or fulcrum<select data-motion="reference"></select></label>
   <label>Origin XYZ (mm)<input data-motion="origin" value="0, 0, 0"></label>
   <label>Axis XYZ<input data-motion="axis" value="0, 0, 1"></label>
   <div class="mech-actions"><button data-motion="pick-origin">Pick origin</button><button data-motion="pick-axis">Pick straight edge</button></div>
   <details class="motion-reference">
    <summary>Manage axes and fulcrums</summary>
    <label>Reference to edit<select data-motion="datum"></select></label>
    <div class="mech-grid"><label>Name<input data-motion="datum-name" maxlength="80"></label>
     <label>Type<select data-motion="datum-kind"><option value="axis">Axis</option><option value="fulcrum">Fulcrum</option></select></label></div>
    <label>Origin XYZ (mm)<input data-motion="datum-origin" value="0, 0, 0"></label>
    <label>Direction XYZ<input data-motion="datum-axis" value="0, 0, 1"></label>
    <div class="mech-actions"><button data-motion="pick-datum-origin">Pick origin</button><button data-motion="pick-datum-axis">Pick edge</button></div>
    <div class="mech-actions"><button data-motion="save-datum">Save reference</button><button data-motion="remove-datum">Remove reference</button></div>
   </details>
   <div class="mech-actions"><button class="mech-primary" data-motion="save">Add joint</button><button data-motion="remove">Remove</button></div>
   <p class="hint" data-motion="status" role="status"></p>
   <details data-motion="gif-settings" hidden>
    <summary>Motion GIF</summary>
    <div class="mech-grid">
     <label>Start position <span data-motion="gif-start-unit"></span><input data-motion="gif-from" type="number" step="any"></label>
     <label>End position <span data-motion="gif-end-unit"></span><input data-motion="gif-to" type="number" step="any"></label>
     <label>Duration (s)<input data-motion="gif-seconds" type="number" min="1" max="8" step=".1" value="3"></label>
     <label>Long edge (px)<input data-motion="gif-size" type="number" min="160" max="720" step="1" value="480"></label>
    </div>
    <label>Playback<select data-motion="gif-loop"><option value="loop">Loop</option><option value="once">Play once</option></select></label>
    <div class="mech-actions"><button data-motion="gif-export">Export GIF</button></div>
   </details>
   <div class="motion-drive" data-motion="drive" role="group" aria-label="Motion playback" hidden>
    <button data-motion="play" aria-pressed="false" aria-label="Play joint" title="Play joint"></button>
    <label for="motion-position">Joint position</label><input id="motion-position" data-motion="position" type="range" step="any">
    <output data-motion="value" for="motion-position"></output>
    <button data-motion="reset" aria-label="Reset pose" title="Reset pose"></button>
    <button data-motion="gif" aria-label="Motion GIF settings" title="Motion GIF settings" aria-expanded="false"></button>
   </div>
   <p class="hint">Drive a hinge or slider with its viewport handle, position slider or playback. Motion previews return to the authored pose when you leave Motion.</p>`;
  this.driveBar=host.querySelector('[data-motion=drive]');
  viewport.append(this.driveBar);
  this.field=key=>key==='drive'?this.driveBar:host.querySelector(`[data-motion="${key}"]`)||
   this.driveBar.querySelector(`[data-motion="${key}"]`);
  const button=(key,symbol,action)=>{
   const control=this.field(key);
   control.prepend(icon(symbol));
   control.onclick=action;
  };
  button('example','assembly',()=>model.run(async()=>{
   this.detach();
   const response=await model.api('/import',{version:1,name:'Hinge and slider',base:null,operations:mechanismExample});
   if(!response){this.attach();return;}
   model.undo=[];model.redo=[];
   await model.accept(response);
   this.field('joint').value='arm';
   this.edit();
  }));
  button('save','save',()=>this.write());
  button('remove','clear',()=>this.write(true));
  button('save-datum','save',()=>this.writeDatum());
  button('remove-datum','clear',()=>this.writeDatum(true));
  for(const [key,symbol] of [['body','part'],['parent','assembly'],['origin','point'],['axis','edge'],['datum-origin','point'],['datum-axis','edge']]){
   button('pick-'+key,symbol,()=>this.pick(key));
  }
  button('play','play',()=>this.frame==null?this.play():this.pause());
  button('reset','refresh',()=>this.reset());
  button('gif','image',()=>{
   if(this.capture){this.capture.abort();return;}
   if(this.model.busy)return;
   const settings=this.field('gif-settings');
   settings.open=!settings.open;
   if(settings.open)settings.scrollIntoView({block:'nearest'});
  });
  button('gif-export','export',()=>this.exportGif());
  this.field('gif-settings').ontoggle=()=>this.field('gif').setAttribute('aria-expanded',String(this.field('gif-settings').open));
  this.field('kind').onchange=()=>this.units();
  this.field('joint').onchange=()=>this.edit();
  this.field('datum').onchange=()=>this.editDatum();
  this.field('datum-kind').onchange=()=>this.datumFields();
  this.field('reference').onchange=()=>this.referenceFields();
  this.field('position').oninput=()=>{this.pause();if(!model.busy)this.drive(this.field('position').valueAsNumber);};
  this.guide=document.createElement('div');
  this.guide.className='motion-guide';
  this.guide.hidden=true;
  this.guide.innerHTML='<svg aria-hidden="true"><line class="motion-axis"></line><polyline></polyline><circle class="motion-pivot" r="4"></circle><path class="motion-stops"></path></svg><button type="button" tabindex="-1" aria-label="Drag joint handle" title="Drag joint handle"></button>';
  viewport.append(this.guide);
  this.trace=this.guide.querySelector('polyline');
  this.axisMark=this.guide.querySelector('.motion-axis');
  this.pivotMark=this.guide.querySelector('.motion-pivot');
  this.stopMarks=this.guide.querySelector('.motion-stops');
  this.grip=this.guide.querySelector('button');
  this.grip.append(icon('move'));
  this.grip.onpointerdown=event=>{
   if(event.button!==0||this.model.busy||this.pickMode||this.capture)return;
   this.pause();
   const frame=this.pose?.frame(this.activeId);
   if(!frame)return;
   const joint=this.pose.joints.get(this.activeId);
   const vector=joint.kind==='prismatic'?this.screenAxis(frame):this.screenTangent(frame,joint.value);
   const length=Math.hypot(...vector);
   const along=length>(joint.kind==='prismatic'?.1:.2);
   this.drag={id:event.pointerId,x:event.clientX,y:event.clientY,value:joint.value,
    direction:along?vector.map(v=>v/length):joint.kind==='prismatic'?[0,-1]:[1,0],
    units:(along?1/length:joint.kind==='prismatic'?this.scene.worldPerPixel():1)*(event.shiftKey?.2:1)};
   this.grip.setPointerCapture(event.pointerId);
   event.preventDefault();
  };
  this.grip.onpointermove=event=>{
   const drag=this.drag;
   if(drag?.id!==event.pointerId)return;
   const delta=(event.clientX-drag.x)*drag.direction[0]+(event.clientY-drag.y)*drag.direction[1];
   this.drive(drag.value+delta*drag.units);
  };
  this.grip.onlostpointercapture=()=>{this.drag=null;};
 }
 refresh(){
  this.detach();
  const joints=this.model.document?.operations.filter(operation=>operation.op==='joint')||[];
  this.joints=joints;
  this.references=this.model.document?.operations.filter(operation=>operation.op==='motion-reference')||[];
  const references=()=>this.references.map(item=>new Option(item.name+' · '+item.kind,item.id));
  const solids=this.model.objects.filter(object=>object.kind==='solid'&&object.visible!==false);
  const label=id=>solids.find(object=>object.id===id)?.name||id;
  for(const [key,options] of [
   ['body',[new Option('Choose a solid',''),...solids.map(object=>new Option(object.name,object.id))]],
   ['parent',[new Option('Ground',''),...solids.map(object=>new Option(object.name,object.id))]],
   ['joint',[new Option('New joint',''),...joints.map(joint=>new Option(`${label(joint.id)} · ${joint.kind==='revolute'?'hinge':'slider'}`,joint.id))]],
   ['reference',[new Option('Direct coordinates',''),...references()]],
   ['datum',[new Option('New reference',''),...references()]],
  ]){
   const field=this.field(key);
   const previous=field.value;
   field.replaceChildren(...options);
   if(options.some(option=>option.value===previous))field.value=previous;
  }
  this.field('save').disabled=!solids.length;
  this.field('save-datum').disabled=!this.model.document;
  this.editDatum();
  this.edit();
 }
 attach(){
  if(this.pose)return;
  this.pose=new MechanismPose(this.scene.parts,this.joints||[],this.scene.origin,this.references);
  this.showDrive();
 }
 detach(){
  this.capture?.abort();
  this.pause();
  this.cancelPick();
  if(this.drag&&this.grip.hasPointerCapture(this.drag.id))this.grip.releasePointerCapture(this.drag.id);
  this.drag=null;
  if(this.pose){
   this.pose.restore();
   this.onPose();
  }
  this.pose=null;
  this.guide.hidden=true;
  this.driveBar.hidden=true;
  this.field('gif-settings').hidden=true;
 }
 edit(){
  this.capture?.abort();
  this.pause();
  this.cancelPick();
  if(this.activeId!==this.field('joint').value){
   this.field('gif-from').value='';
   this.field('gif-to').value='';
  }
  this.activeId=this.field('joint').value;
  const joint=this.joints.find(item=>item.id===this.activeId);
  this.field('kind').value=joint?.kind||'revolute';
  this.field('body').value=joint?.id||'';
  this.field('body').disabled=!!joint;
  this.field('pick-body').disabled=!!joint;
  this.field('parent').value=joint?.parent||'';
  this.field('origin').value=(joint?.origin||[0,0,0]).join(', ');
  this.field('axis').value=(joint?.axis||[0,0,1]).join(', ');
  this.field('reference').value=joint?.reference||'';
  this.field('min').value=joint?.min??-90;
  this.field('max').value=joint?.max??90;
  this.field('start-stop').value=joint?.startStop??'';
  this.field('end-stop').value=joint?.endStop??'';
  this.field('save').lastChild.textContent=joint?'Update joint':'Add joint';
  this.field('remove').disabled=!joint;
  this.units();
  this.referenceFields();
 }
 referenceFields(){
  const reference=this.references.find(item=>item.id===this.field('reference').value);
  const usesAxis=reference?.kind==='axis';
  this.field('origin').disabled=!!reference;
  this.field('pick-origin').disabled=!!reference;
  this.field('axis').disabled=usesAxis;
  this.field('pick-axis').disabled=usesAxis;
  this.showDrive();
 }
 editDatum(){
  const item=this.references.find(reference=>reference.id===this.field('datum').value);
  this.field('datum-name').value=item?.name||'';
  this.field('datum-kind').value=item?.kind||'axis';
  this.field('datum-origin').value=(item?.origin||[0,0,0]).join(', ');
  this.field('datum-axis').value=(item?.axis||[0,0,1]).join(', ');
  this.field('remove-datum').disabled=!item;
  this.datumFields();
  this.showDrive();
 }
 datumFields(){
  const isAxis=this.field('datum-kind').value==='axis';
  this.field('datum-axis').closest('label').hidden=!isAxis;
  this.field('pick-datum-axis').hidden=!isAxis;
 }
 units(){
  const unit=this.field('kind').value==='revolute'?'°':'mm';
  for(const key of ['min','max','start-stop','end-stop'])this.field(key+'-unit').textContent='('+unit+')';
 }
 pick(key){
  if(this.capture)return;
  if(this.pickMode===key){this.cancelPick();return;}
  this.reset();
  this.cancelPick();
  this.pickMode=key;
  this.field('pick-'+key).setAttribute('aria-pressed','true');
  const target=key.replace('datum-','');
  this.field('status').textContent={body:'Pick the moving solid.',parent:'Pick the parent solid.',origin:'Pick a model vertex.',axis:this.allowMeshEdges?'Pick a straight mesh edge.':'Pick a straight CAD edge.'}[target];
  this.onPick(target);
  this.showDrive();
 }
 cancelPick(){
  if(!this.pickMode)return;
  this.field('pick-'+this.pickMode).setAttribute('aria-pressed','false');
  this.field('status').textContent='';
  this.pickMode=null;
  this.onPick(null);
  this.showDrive();
 }
 acceptPick(snap){
  if(!this.pickMode)return false;
  if(!snap)return true;
  const {part,edge,point}=snap;
  const key=this.pickMode.replace('datum-',''),prefix=this.pickMode.startsWith('datum-')?'datum-':'';
  if(this.pickMode==='body'||this.pickMode==='parent'){
   const field=this.field(this.pickMode);
   if(!Array.from(field.options).some(option=>option.value===part.objectId))return true;
   field.value=part.objectId;
  }else if(key==='axis'){
   if(!(edge?.type==='Line'||(this.allowMeshEdges&&edge?.type==='Mesh segment'))||!edge.direction){
    this.field('status').textContent='Pick a straight edge or enter the axis directly.';
    return true;
   }
   this.field(prefix+'axis').value=edge.direction.map(value=>Number(value.toPrecision(8))).join(', ');
  }
  if((key==='axis'||key==='origin')&&point&&(prefix||!this.field('reference').value)){
   this.field(prefix+'origin').value=point.map((value,i)=>Number((value+this.scene.origin[i]).toFixed(6))).join(', ');
  }
  this.cancelPick();
  return true;
 }
 vector(key){
  const text=this.field(key).value.split(',').map(value=>value.trim());
  if(text.length!==3||text.some(value=>!value||!Number.isFinite(Number(value))))throw Error('Enter three finite values for '+key+'.');
  return text.map(Number);
 }
 async writeDatum(remove=false){
  if(this.capture)return;
  await this.model.run(async()=>{
   if(!this.model.document)throw Error('Create or open a mech Step document first.');
   this.cancelPick();
   const selected=this.field('datum').value;
   const id=selected||crypto.randomUUID();
   const operations=this.model.document.operations.filter(operation=>
    operation.op!=='motion-reference'||operation.id!==selected);
   if(!remove){
    const kind=this.field('datum-kind').value;
    const name=this.field('datum-name').value.trim();
    if(!name)throw Error('Enter a reference name.');
    operations.push({op:'motion-reference',id,kind,name,origin:this.vector('datum-origin'),
     axis:kind==='axis'?this.vector('datum-axis'):[0,0,0]});
   }
   await this.model.rebuild(operations);
   this.field('datum').value=remove?'':id;
   this.editDatum();
   if(!remove&&!this.activeId){
    this.field('reference').value=id;
    this.referenceFields();
   }
  });
 }
 async write(remove=false){
  if(this.capture)return;
  await this.model.run(async()=>{
   if(!this.model.document)throw Error('Create or open a mech Step document first.');
   this.cancelPick();
   const id=this.activeId||this.field('body').value;
   if(!id)throw Error('Choose a moving solid.');
   const operations=this.model.document.operations.filter(operation=>
    operation.op!=='joint'||operation.id!==this.activeId);
   if(!remove){
    const min=this.field('min').valueAsNumber,max=this.field('max').valueAsNumber;
    if(!Number.isFinite(min)||!Number.isFinite(max))throw Error('Enter both joint limits.');
    const stop=key=>{
     const input=this.field(key);
     if(input.validity.badInput)throw Error('Enter a numeric end stop or leave it blank.');
     return input.value===''?null:input.valueAsNumber;
    };
    operations.push({op:'joint',id,parent:this.field('parent').value||null,kind:this.field('kind').value,
     origin:this.vector('origin'),axis:this.vector('axis'),min,max,
     reference:this.field('reference').value||null,startStop:stop('start-stop'),endStop:stop('end-stop')});
   }
   await this.model.rebuild(operations);
   this.field('joint').value=remove?'':id;
   this.edit();
  });
 }
 showDrive(){
  const joint=this.pose?.joints.get(this.activeId);
  this.driveBar.hidden=!joint||!!this.pickMode;
  this.field('gif-settings').hidden=this.driveBar.hidden;
  this.guide.hidden=!this.pose||!!this.pickMode||(!joint&&!this.displayedReference());
  this.grip.hidden=!joint;
  if(joint){
   const range=this.field('position');
   const [start,end]=jointTravel(joint);
   range.min=start;
   range.max=end;
   this.field('gif-from').placeholder=String(start);
   this.field('gif-to').placeholder=String(end);
   const unit=joint.kind==='revolute'?'(°)':'(mm)';
   for(const key of ['gif-start-unit','gif-end-unit'])this.field(key).textContent=unit;
   this.showValue(joint);
  }
  this.scene.invalidate();
 }
 showValue(joint){
  const value=Number(joint.value.toFixed(2));
  this.field('position').value=joint.value;
  const output=this.field('value');
  const atStop=joint.value===joint.startStop||joint.value===joint.endStop;
  output.classList.toggle('at-stop',atStop);
  output.textContent=value+(joint.kind==='revolute'?'°':' mm')+(atStop?' · Stop':'');
 }
 drive(value){
  if(this.capture)return;
  const joint=this.pose?.joints.get(this.activeId);
  if(!joint)return;
  this.pose.set(this.activeId,value);
  this.showValue(joint);
  this.onPose();
 }
 reset(){
  if(this.capture)return;
  this.pause();
  if(!this.pose)return;
  for(const joint of this.pose.joints.values())joint.value=0;
  this.pose.apply();
  const joint=this.pose.joints.get(this.activeId);
  if(joint)this.showValue(joint);
  this.onPose();
 }
 play(){
  const joint=this.pose?.joints.get(this.activeId);
  if(!joint||this.pickMode||this.model.busy||this.capture)return;
  const button=this.field('play');
  button.setAttribute('aria-pressed','true');
  button.setAttribute('aria-label','Pause joint');
  button.title='Pause joint';
  button.replaceChildren(icon('pause'));
  const [lo,hi]=jointTravel(joint);
  const start=performance.now(),span=hi-lo,period=6;
  const seed=(joint.value-lo)/span;
  const tick=time=>{
   const phase=((seed+(time-start)/1000*2/period)%2);
   this.drive(lo+span*(phase<=1?phase:2-phase));
   this.frame=requestAnimationFrame(tick);
  };
  this.frame=requestAnimationFrame(tick);
 }
 pause(){
  if(this.frame==null)return;
  cancelAnimationFrame(this.frame);
  this.frame=null;
  const button=this.field('play');
  button.setAttribute('aria-pressed','false');
  button.setAttribute('aria-label','Play joint');
  button.title='Play joint';
  button.replaceChildren(icon('play'));
 }
 gifControls(running){
  for(const key of ['play','position','reset','gif-export'])this.field(key).disabled=running;
  this.grip.disabled=running;
  const button=this.field('gif'),label=running?'Cancel GIF export':'Motion GIF settings';
  button.title=label;
  button.setAttribute('aria-label',label);
  button.replaceChildren(icon(running?'stop':'image'));
 }
 async exportGif(){
  const pose=this.pose,jointId=this.activeId,joint=pose?.joints.get(jointId);
  if(!joint||this.capture||this.model.busy||this.pickMode||this.drag)return;
  this.pause();
  const controller=new AbortController(),status=this.field('status');
  const abort=()=>controller.abort();
  const onVisibility=()=>{if(document.hidden)abort();};
  const fieldValue=key=>{
   const input=this.field(key);
   return input.validity.badInput?NaN:input.value===''?undefined:input.valueAsNumber;
  };
  this.capture=controller;
  this.gifControls(true);
  status.textContent='Capturing GIF frames…';
  document.addEventListener('visibilitychange',onVisibility);
  this.scene.canvas.addEventListener('webglcontextlost',abort);
  try{
   const {blob,study}=await captureMotionGif({
    scene:this.scene,pose,jointId,native:!this.allowMeshEdges,
    settings:{from:fieldValue('gif-from'),to:fieldValue('gif-to'),
     seconds:this.field('gif-seconds').valueAsNumber,longEdge:this.field('gif-size').valueAsNumber,
     loop:this.field('gif-loop').value==='loop'},
    onPose:this.onPose,signal:controller.signal,isCurrent:()=>this.pose===pose,
    onProgress:(frame,total)=>{status.textContent=`Capturing GIF frame ${frame} of ${total}…`;},
   });
   const url=URL.createObjectURL(blob);
   const link=document.createElement('a');
   link.href=url;
   link.download='step3-motion.gif';
   setTimeout(()=>URL.revokeObjectURL(url),1000);
   link.click();
   status.textContent=`GIF downloaded · ${study.positions.length} frames`;
  }catch(error){
   status.textContent=controller.signal.aborted?'GIF export canceled.':error.message;
  }finally{
   document.removeEventListener('visibilitychange',onVisibility);
   this.scene.canvas.removeEventListener('webglcontextlost',abort);
   this.capture=null;
   this.gifControls(false);
   this.showDrive();
  }
 }
 screenAxis({center,axis}){
  const length=this.scene.worldPerPixel()*50;
  const [x,y]=this.scene.project(center.toArray());
  const [right,bottom]=this.scene.project(center.clone().addScaledVector(axis,length).toArray());
  return [(right-x)/length,(bottom-y)/length];
 }
 hingePoint({center,axis},value){
  return new THREE.Vector3(Math.abs(axis.x)<.8?1:0,Math.abs(axis.x)<.8?0:1,0)
   .cross(axis).normalize().applyAxisAngle(axis,THREE.MathUtils.degToRad(value))
   .multiplyScalar(this.scene.worldPerPixel()*42).add(center);
 }
 screenTangent(frame,value){
  const a=this.scene.project(this.hingePoint(frame,value-1).toArray());
  const b=this.scene.project(this.hingePoint(frame,value+1).toArray());
  return [(b[0]-a[0])/2,(b[1]-a[1])/2];
 }
 displayedReference(){
  const id=this.field('datum').value||this.field('reference').value;
  return this.references?.find(item=>item.id===id);
 }
 render(){
  if(this.guide.hidden)return;
  const joint=this.pose.joints.get(this.activeId);
  const reference=this.displayedReference();
  const frame=joint?this.pose.frame(this.activeId):{
   center:new THREE.Vector3(...reference.origin).sub(new THREE.Vector3(...this.scene.origin)),
   axis:new THREE.Vector3(...reference.axis).normalize(),
  };
  const {center,axis}=frame;
  const project=point=>this.scene.project(point.toArray()).slice(0,2);
  const [cx,cy]=project(center);
  this.pivotMark.setAttribute('cx',cx);
  this.pivotMark.setAttribute('cy',cy);
  const length=this.scene.worldPerPixel()*33;
  const ends=[-length,length].map(distance=>project(center.clone().addScaledVector(axis,distance)));
  for(const [index,[x,y]] of ends.entries()){
   this.axisMark.setAttribute('x'+(index+1),x);
   this.axisMark.setAttribute('y'+(index+1),y);
  }
  if(!joint){
   this.trace.setAttribute('points','');
   this.stopMarks.setAttribute('d','');
   return;
  }
  const [lo,hi]=jointTravel(joint),slider=joint.kind==='prismatic';
  const at=slider?value=>center.clone().addScaledVector(axis,value):value=>this.hingePoint(frame,value);
  const samples=slider?2:37;
  const points=Array.from({length:samples},(_,index)=>project(at(lo+(hi-lo)*index/(samples-1))));
  this.trace.setAttribute('points',points.map(point=>point.join(',')).join(' '));
  this.stopMarks.setAttribute('d',[joint.startStop,joint.endStop].filter(Number.isFinite).map(stop=>{
   const [sx,sy]=project(at(stop));
   return `M${sx} ${sy-5}l5 5-5 5-5-5z`;
  }).join(' '));
  const [x,y]=project(at(joint.value));
  this.grip.style.transform=`translate(${x}px,${y}px) translate(-50%,-50%)`;
 }
}
