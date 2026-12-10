import * as THREE from 'three';
import {meshStats} from './geometry.mjs';
import {MechanismPanel} from './mechanism-panel.mjs';
import {SimulationEngine, buildSimulationPreset} from './sim-engine.mjs';
import {ColorAnimationPlayer} from './color-animation.mjs';
import {appendPartsToScene} from './assembly-studio.mjs';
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
   if(!['revolute','prismatic','screw','cylindrical'].includes(item.kind)||!bodies.has(item.id)||(item.parent!==null&&!bodies.has(item.parent))||joints.has(item.id)){
    throw Error('Each moving body accepts one joint with a valid parent.');
   }
   joints.set(item.id,item);
  }else throw Error('Unsupported motion operation.');
 }
 for(const [id,joint] of joints){
  const {min,max,startStop=min,endStop=max,reference}=joint;
  const start=startStop??min,end=endStop??max,limit=joint.kind==='prismatic'?1e6:360;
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

export function installChromeMotion(host,viewport,scene,{notice,onPose,onPick,onSample,recordEdit}){
 const root=document.createElement('section');
 root.className='mech-panel chrome-motion-panel';
 root.innerHTML=`<fieldset>
  <div class="mech-actions">
   <button type="button" data-motion-file="open">Open</button>
   <button type="button" data-motion-file="save">Save</button>
   <input type="file" accept=".json" data-motion-file="input" hidden>
  </div>
  <details class="sim-studio" open>
   <summary>Interactive Simulation Engine</summary>
   <div class="control-group">
    <label>Simulation preset
     <select data-sim="preset">
      <option value="hinge-slider">Hinge &amp; Slider (Kinematic)</option>
      <option value="gear-train">Meshed Spur Gears 2:1 (Coupled)</option>
      <option value="analog-watch">Mechanical Analog Watch (Single Mainspring)</option>
      <option value="crank-slider">Crank-Slider Piston (Closed Loop)</option>
      <option value="robot-arm">3-DOF Robotic Arm (Multi-Axis)</option>
      <option value="pendulum">Gravity Pendulum (Dynamic Physics)</option>
      <option value="spring-mass">Spring-Mass-Damper (Dynamic Physics)</option>
     </select>
    </label>
    <button type="button" class="action-button" data-sim="load-preset">Load simulation preset</button>
    <div class="mech-grid">
     <label>Solver mode
      <select data-sim="mode">
       <option value="kinematic">Kinematic (Motors &amp; Links)</option>
       <option value="dynamic">Dynamic (Gravity, Springs, Inertia)</option>
      </select>
     </label>
     <label>Speed
      <select data-sim="speed">
       <option value="0.25">0.25×</option>
       <option value="0.5">0.5×</option>
       <option value="1" selected>1.0×</option>
       <option value="2">2.0×</option>
       <option value="4">4.0×</option>
      </select>
     </label>
    </div>
    <div class="mech-grid">
     <label>Gravity (m/s²)<input data-sim="gravity" type="number" step="0.1" value="9.81"></label>
     <label>Check collisions<select data-sim="collision"><option value="off">Off</option><option value="warn">Monitor</option><option value="stop">Stop on hit</option></select></label>
    </div>
    <div class="mech-actions">
     <button type="button" class="action-button" data-sim="run">Simulate</button>
     <button type="button" class="quiet-button" data-sim="step">Step</button>
     <button type="button" class="quiet-button" data-sim="reset">Reset</button>
     <button type="button" class="quiet-button" data-sim="csv">CSV</button>
    </div>
    <p class="hint" data-sim="telemetry" role="status">Ready · Load a preset or add joints below to simulate.</p>
   </div>
  </details>
  <details class="sim-studio">
   <summary>Colored Animations</summary>
   <div class="control-group">
    <label>Animation style
     <select data-anim="preset">
      <option value="thermal-ramp">Thermal / Stress Color Ramp</option>
      <option value="rainbow-cycle">Rainbow Color Cycle</option>
      <option value="highlight-sequence">Sequential Component Highlight</option>
      <option value="explode-pulse">Explode &amp; Color Pulse</option>
      <option value="turntable">Turntable 360° + Color Blend</option>
      <option value="custom">Custom Color + Spin + Lift</option>
     </select>
    </label>
    <div class="mech-grid">
     <label>Start color<input data-anim="from" type="color" value="#2b7fff"></label>
     <label>End color<input data-anim="to" type="color" value="#ff4b3e"></label>
     <label>Duration (s)<input data-anim="dur" type="number" min="0.5" max="30" step="0.5" value="4"></label>
     <label>Lift / Explode (mm)<input data-anim="lift" type="number" step="any" value="20"></label>
    </div>
    <label>Timeline <output data-anim="pct">0%</output><input data-anim="scrub" type="range" min="0" max="100" step="0.5" value="0"></label>
    <div class="mech-actions">
     <button type="button" class="action-button" data-anim="play">Play</button>
     <button type="button" class="quiet-button" data-anim="reset">Reset</button>
    </div>
   </div>
  </details>
  <div data-motion-file="editor"></div>
 </fieldset>`;
 host.append(root);
 const control=name=>root.querySelector(`[data-motion-file="${name}"]`);
 const simEl=name=>root.querySelector(`[data-sim="${name}"]`);
 const animEl=name=>root.querySelector(`[data-anim="${name}"]`);
 const colorAnim=new ColorAnimationPlayer(scene,{
  onFrame:u=>{
   if(animEl('scrub'))animEl('scrub').value=String((u*100).toFixed(1));
   if(animEl('pct'))animEl('pct').textContent=Math.round(u*100)+'%';
  }
 });
 const syncAnimConfig=()=>{
  colorAnim.preset=animEl('preset').value;
  colorAnim.fromColor=animEl('from').value;
  colorAnim.toColor=animEl('to').value;
  colorAnim.durationSec=Number(animEl('dur').value)||4;
  colorAnim.liftZMm=Number(animEl('lift').value)||20;
 };
 animEl('play').onclick=()=>{
  if(colorAnim.running){colorAnim.stop();animEl('play').textContent='Play';return;}
  if(!scene.parts.length){notice('Open or create a model first to play a colored animation.',true);return;}
  syncAnimConfig();
  colorAnim.play();
  animEl('play').textContent='Pause';
 };
 animEl('reset').onclick=()=>{colorAnim.restore();animEl('play').textContent='Play';};
 animEl('scrub').oninput=()=>{
  colorAnim.stop();animEl('play').textContent='Play';
  syncAnimConfig();
  colorAnim.apply(Number(animEl('scrub').value)/100);
 };
 for(const k of ['preset','from','to','dur','lift']){
  animEl(k).onchange=()=>{syncAnimConfig();if(colorAnim.snapshot)colorAnim.apply(colorAnim.progress);};
 }
 control('open').prepend(icon('folder'));
 control('save').prepend(icon('save'));
 simEl('run').prepend(icon('play'));
 simEl('reset').prepend(icon('refresh'));
 const fieldset=root.querySelector('fieldset');
 let panel,parts,active=false,key,dirty=false;
 let simEngine=null,simRunning=false,simRaf=null,simLastTs=0,activeLinkages=[];

 const confirmReplacement=()=>!dirty||confirm('Replace this assembly and discard unsaved motion edits?');

 function stopSim(){
  colorAnim?.stop();
  if(animEl('play'))animEl('play').textContent='Play';
  simRunning=false;
  if(simRaf!=null){cancelAnimationFrame(simRaf);simRaf=null;}
  const btn=simEl('run');
  if(btn)btn.lastChild.textContent='Simulate';
 }

 function ensureSimEngine(){
  if(!panel?.pose)panel?.attach();
  if(!panel?.pose)return null;
  if(!simEngine||simEngine.pose!==panel.pose){
   simEngine=new SimulationEngine(panel.pose,{
    mode:simEl('mode').value,
    gravity:Number(simEl('gravity').value)||0,
    detectCollisions:simEl('collision').value!=='off',
    stopOnCollision:simEl('collision').value==='stop',
    linkages:activeLinkages,
   });
  }else{
   simEngine.mode=simEl('mode').value;
   simEngine.gravity=Number(simEl('gravity').value)||0;
   simEngine.detectCollisions=simEl('collision').value!=='off';
   simEngine.stopOnCollision=simEl('collision').value==='stop';
  }
  return simEngine;
 }

 function updateTelemetry(sample){
  if(!sample){simEl('telemetry').textContent='Ready · 0.00 s';return;}
  const firstId=panel?.activeId||[...(simEngine?.pose?.joints?.keys()||[])][0];
  const pos=firstId!=null?sample.positions[firstId]:0;
  const vel=firstId!=null?sample.velocities[firstId]:0;
  const hit=sample.collisions?` · ⚠ ${sample.collisions} collision(s)`:'';
  simEl('telemetry').textContent=`t=${sample.t.toFixed(2)}s · q=${Number(pos).toFixed(1)} · v=${Number(vel).toFixed(1)} · E=${sample.totalJ.toFixed(3)} J${hit}`;
 }

 function simLoop(ts){
  if(!simRunning)return;
  const rawDt=simLastTs?Math.min(0.05,(ts-simLastTs)/1000):1/60;
  simLastTs=ts;
  const speed=Number(simEl('speed').value)||1;
  const engine=ensureSimEngine();
  if(!engine){stopSim();return;}
  const sample=engine.step(rawDt*speed,scene);
  onPose();
  updateTelemetry(sample);
  if(engine.stopOnCollision&&sample.collisions>0){
   stopSim();
   notice(`Simulation paused: ${sample.collisions} collision(s) detected.`,true);
   return;
  }
  simRaf=requestAnimationFrame(simLoop);
 }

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
   stopSim();
   activeLinkages=[];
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
   if(!this.document)throw Error('Open a STEP assembly or start with a preset.');
   validateMotion(operations,new Set(this.objects.map(body=>body.id)));
   const before=this.document.operations,after=structuredClone(operations);
   if(JSON.stringify(before)===JSON.stringify(after))return;
   const apply=next=>{
    stopSim();
    simEngine=null;
    this.document={operations:next};
    dirty=true;
    panel.refresh();
    if(active)panel.attach();
   };
   apply(after);
   recordEdit?.({undo:()=>apply(before),redo:()=>apply(after)});
  }
 };

 function syncModel(){
  if(parts===scene.parts)return;
  stopSim();
  simEngine=null;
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

 simEl('load-preset').onclick=()=>model.run(async()=>{
  const presetId=simEl('preset').value;
  if(!confirmReplacement())return;
  stopSim();
  const preset=buildSimulationPreset(presetId);
  activeLinkages=preset.linkages||[];
  appendPartsToScene(scene,preset.parts,{replace:true});
  onSample(preset.name);
  syncModel();
  simEl('mode').value=preset.mode||'kinematic';
  await model.rebuild(preset.operations);
  dirty=false;
  simEngine=null;
  const eng=ensureSimEngine();
  if(eng){eng.reset();onPose();updateTelemetry(null);}
  notice(`Loaded ${preset.name}. Click Simulate to run.`);
 });

 simEl('run').onclick=()=>{
  if(simRunning){stopSim();return;}
  const engine=ensureSimEngine();
  if(!engine||!engine.pose.joints.size){notice('Add at least one joint or load a simulation preset first.',true);return;}
  simRunning=true;
  simLastTs=0;
  simEl('run').lastChild.textContent='Pause';
  simRaf=requestAnimationFrame(simLoop);
 };

 simEl('step').onclick=()=>{
  stopSim();
  const engine=ensureSimEngine();
  if(!engine||!engine.pose.joints.size){notice('Add at least one joint or load a simulation preset first.',true);return;}
  const sample=engine.step(1/30,scene);
  onPose();
  updateTelemetry(sample);
 };

 simEl('reset').onclick=()=>{
  stopSim();
  const engine=ensureSimEngine();
  if(engine){engine.reset();onPose();updateTelemetry(null);}
 };

 simEl('csv').onclick=()=>{
  if(!simEngine||!simEngine.telemetry.length){notice('Run the simulation first to collect telemetry.',true);return;}
  const blob=new Blob([simEngine.exportCsv()],{type:'text/csv'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url;a.download='step3-simulation-telemetry.csv';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
 };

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
  close(){stopSim();active=false;panel.detach();},
  allowReplace(){return !model.busy&&confirmReplacement();},
  acceptPick(snap){return active&&panel.acceptPick(snap);},
  cancelPick(){if(!panel.pickMode)return false;panel.cancelPick();return true;},
  render(){panel.render();},
  loadPreset(presetId){simEl('preset').value=presetId;simEl('load-preset').click();}
 };
}
