import {icon} from './ui-icons.mjs';
import {SKETCH_DIMENSIONS,SketchEditor} from '/mech-sketch.mjs';
const clone=value=>JSON.parse(JSON.stringify(value));
const id=()=> 'obj_'+crypto.randomUUID().replaceAll('-','');
const option=(value,label)=>new Option(label,value);
const SOLID_DIMENSIONS={
 box:['width','depth','height'],
 cylinder:['radius','height'],
 cone:['radius','topRadius','height'],
 sphere:['radius'],
 torus:['radius','tubeRadius'],
 wedge:['width','depth','height'],
};
const SOLID_LABELS={
 extrude:'Extrude profile',cut:'Cut target',revolve:'Revolve profile',
 box:'Create box',cylinder:'Create cylinder',cone:'Create cone or frustum',sphere:'Create sphere',
 torus:'Create torus',wedge:'Create wedge',solidify:'Sew into solid',
 union:'Union solids',subtract:'Subtract tool',intersect:'Intersect solids',
};
const SOLID_BOOLEANS=['union','subtract','intersect'];
export class MechPanel{
 constructor(container,sketchHost,{onLoad,onSelect,onGizmo,sourceJob,sourceMaterials,notice,onSketchChange,onTab,onDrawing,loadSaved=true}){
  this.callbacks={onLoad,onSelect,onGizmo,sourceJob,sourceMaterials,notice,onSketchChange,onTab,onDrawing};this.undo=[];this.redo=[];this.objects=[];
  this.root=document.createElement('section');this.root.className='mech-panel';
  this.root.innerHTML=`<fieldset><div class="mech-document"><label>Document name<input data-field="name" value="Untitled model" maxlength="120"></label><div class="mech-actions"><button data-action="new">New</button><button data-action="edit-current">Edit current CAD</button></div><label>Saved documents<select data-field="saved"><option value="">Choose a document</option></select></label><div class="mech-actions"><button data-action="open">Open</button><button data-action="download">Save project</button><button data-action="undo" aria-label="Undo modeling edit" title="Undo modeling edit">↶</button><button data-action="redo" aria-label="Redo modeling edit" title="Redo modeling edit">↷</button></div></div>
  <p class="mech-state" role="status">Create a document or edit the current CAD model.</p>
  <label>Feature to edit<select data-field="feature"><option value="">New feature</option></select></label>
  <label>Object name<input data-field="object-name" value="Sketch" maxlength="120"></label>
  <div class="mech-tabs" role="group" aria-label="Modeling tools"><button data-tab="sketch" aria-pressed="true">Sketch</button><button data-tab="solid">Solid</button><button data-tab="equation">Equation</button><button data-tab="objects">Objects</button><button data-tab="motion">Motion</button><button data-tab="drawing">Drawing</button><button data-tab="finish">Finish</button></div>
  <div data-page="sketch"><label>Sketch shape<select data-field="sketch-kind"><option value="rectangle">Rectangle</option><option value="circle">Circle</option><option value="polygon">Free polygon</option><option value="ellipse">Ellipse</option><option value="regular-polygon">Regular polygon</option><option value="rounded-rectangle">Rounded rectangle</option><option value="slot">Slot</option></select></label><label>Sketch plane<select data-field="plane"><option>XY</option><option>XZ</option><option>YZ</option></select></label><div class="mech-grid"><label><span data-sketch-label="width">Width (mm)</span><input data-field="width" type="number" value="40" min="0.001" step="any"></label>
   <label><span data-sketch-label="height">Height (mm)</span><input data-field="height" type="number" value="30" min="0.001" step="any"></label>
   <label><span data-sketch-label="radius">Radius (mm)</span><input data-field="radius" type="number" value="15" min="0.001" step="any"></label>
   <label>Horizontal radius (mm)<input data-field="radiusX" type="number" value="20" min="0.001" step="any"></label>
   <label>Vertical radius (mm)<input data-field="radiusY" type="number" value="12" min="0.001" step="any"></label>
   <label>Sides<input data-field="sides" type="number" value="6" min="3" max="128" step="1"></label></div><label>Sketch origin XYZ (mm)<input data-field="sketch-origin" value="0, 0, 0"></label><div class="mech-actions"><button data-action="exact-sketch">Update drawing</button><button data-action="sketch">Add sketch</button></div><p class="hint">Choose Draw and sketch on the viewport plane, or enter exact dimensions here. Use Finish polygon to close a polygon. Positive normals: XY +Z, XZ −Y, YZ +X.</p></div>
  <div data-page="solid" hidden><label>Solid operation<select data-field="solid-kind"><optgroup label="From profiles"><option value="extrude">Extrude</option><option value="cut">Cut / negative extrude</option><option value="revolve">Revolve</option></optgroup>
   <optgroup label="Solid primitives"><option value="box">Box</option><option value="cylinder">Cylinder</option><option value="cone">Cone / frustum</option><option value="sphere">Sphere</option><option value="torus">Torus</option><option value="wedge">Right wedge</option></optgroup>
   <optgroup label="From existing geometry"><option value="solidify">Sew closed shell</option><option value="union">Union solids</option><option value="subtract">Subtract solids</option><option value="intersect">Intersect solids</option></optgroup></select></label><label>Profile<select data-field="profile"></select></label><label>Target object<select data-field="cut-target"></select></label>
   <label>Target object<select data-field="solid-target"></select></label>
   <label>Tool object<select data-field="solid-tool"></select></label>
   <label>Additional faces<select data-field="shell-faces" multiple size="4"></select></label>
   <div class="mech-grid" data-primitive-grid>
    <label>Width (mm)<input data-field="primitive-width" type="number" value="40" min="0.001" step="any"></label>
    <label>Depth (mm)<input data-field="primitive-depth" type="number" value="30" min="0.001" step="any"></label>
    <label>Height (mm)<input data-field="primitive-height" type="number" value="20" min="0.001" step="any"></label>
    <label><span data-primitive-radius>Radius (mm)</span><input data-field="primitive-radius" type="number" value="15" min="0.001" step="any"></label>
    <label>Top radius (mm)<input data-field="primitive-topRadius" type="number" value="0" min="0" step="any"></label>
    <label>Tube radius (mm)<input data-field="primitive-tubeRadius" type="number" value="4" min="0.001" step="any"></label>
   </div>
   <label>Origin XYZ (mm)<input data-field="primitive-origin" value="0, 0, 0"></label><label>Depth (mm, signed)<input data-field="depth" type="number" value="20" step="any"></label><label>Sweep angle (degrees)<input data-field="sweep" type="number" value="360" min="-360" max="360"></label><label>Revolution axis XYZ<input data-field="revolve-axis" value="0, 1, 0"></label><label>Axis origin XYZ (mm)<input data-field="revolve-origin" value="0, 0, 0"></label><button data-action="solid" class="mech-primary">Create solid</button><p class="hint" data-solid-hint></p></div>
  <div data-page="equation" hidden><label>Equation geometry<select data-field="equation-kind"><option value="curve">3D curve</option><option value="profile">Closed planar profile</option><option value="ruled">Surface between two curves</option></select></label><div class="mech-equations"><label>Curve A · x(t)<input data-field="ax" value="40*t"></label><label>Curve A · y(t)<input data-field="ay" value="0"></label><label>Curve A · z(t)<input data-field="az" value="10*sin(pi*t)"></label><details open><summary>Curve B · surface only</summary><label>Curve B · x(t)<input data-field="bx" value="40*t"></label><label>Curve B · y(t)<input data-field="by" value="30"></label><label>Curve B · z(t)<input data-field="bz" value="20+5*sin(pi*t)"></label></details></div><div class="mech-grid"><label>t start<input data-field="t0" type="number" value="0" step="any"></label><label>t end<input data-field="t1" type="number" value="1" step="any"></label><label>Samples<input data-field="samples" type="number" value="65" min="4" max="512"></label></div><button data-action="equation" class="mech-primary">Create equation geometry</button><p class="hint">Use t, pi, e and sin/cos/tan/sqrt/exp/log/abs; powers use ^ or **. Curves are B-spline interpolations of samples. A ruled surface joins corresponding curve parameters. Closed profiles use local x,y and z=0, then can extrude or revolve.</p></div>
  <div data-page="objects" hidden><label>Object<select data-field="target"></select></label><p class="mech-object-info"></p><label>Translation XYZ (mm)<input data-field="translation" value="0, 0, 0"></label><label>Rotation axis XYZ<input data-field="rotation-axis" value="0, 0, 1"></label><label>Rotation (degrees)<input data-field="rotation-angle" type="number" value="0" min="-360" max="360" step="any"></label><label>Rotation origin XYZ (mm)<input data-field="rotation-origin" value="0, 0, 0"></label><div class="mech-actions"><button data-action="transform">Apply transform</button><button data-action="gizmo-translate">Move handles</button><button data-action="gizmo-rotate">Rotate handles</button><button data-action="duplicate">Duplicate</button><button data-action="rename">Rename</button><button data-action="delete">Delete</button></div><p class="hint">Select an object in the viewport or here. Transforms preserve source geometry and are saved as recipe features.</p></div><div data-page="motion" hidden></div>
  <div data-page="drawing" hidden>
   <label>Source body<select data-field="drawing-target"></select></label>
   <button data-action="drawing-link" class="mech-primary">Save linked sheet</button>
   <p class="hint" data-drawing-status></p>
   <div class="mech-actions"><button data-action="drawing-open">Open sheet</button><button data-action="drawing-download">Vector PDF</button></div>
   <p class="hint">Front, top and right views use the saved body. Overall dimensions update with each model edit.</p>
  </div><div data-page="finish" hidden></div></fieldset>`;
  const symbols={new:'plus','edit-current':'edit',open:'folder',download:'save',undo:'undo',redo:'redo','exact-sketch':'refresh',sketch:'face',solid:'part',equation:'code',transform:'move','gizmo-translate':'move','gizmo-rotate':'rotate-right',duplicate:'duplicate',rename:'edit',delete:'clear','drawing-link':'document','drawing-open':'eye','drawing-download':'export'};this.root.querySelectorAll('[data-action]').forEach(button=>{button.prepend(icon(symbols[button.dataset.action]||'part'));if(['undo','redo'].includes(button.dataset.action)){button.lastChild.remove();button.classList.add('icon-button');}});
  container.append(this.root);this.$=field=>this.root.querySelector(`[data-field="${field}"]`);
  this.state=this.root.querySelector('.mech-state');this.editor=new SketchEditor(sketchHost,{onChange:profile=>this.syncSketch(profile)});this.sketchHost=sketchHost;
  this.root.querySelectorAll('[data-action]').forEach(button=>button.onclick=()=>this.run(()=>this.action(button.dataset.action)));
  this.root.querySelectorAll('[data-tab]').forEach(button=>button.onclick=()=>this.tab(button.dataset.tab));
  this.$('feature').onchange=()=>{this.editFeature();this.context();};this.$('target').onchange=()=>this.selectObject(this.$('target').value);
  this.$('sketch-kind').onchange=()=>{this.editor.setKind(this.$('sketch-kind').value);this.syncSketch(this.editor.getProfile());this.context();};this.$('plane').onchange=()=>{this.editor.setPlane(this.$('plane').value);this.syncSketch(this.editor.getProfile());};this.$('solid-kind').onchange=()=>{this.refreshSolidTargets();this.context();};this.$('solid-target').onchange=()=>this.refreshShellFaces();this.$('equation-kind').onchange=()=>this.context();
  this.tab('sketch');this.context();this.refreshDrawing();if(loadSaved)this.refreshSaved().catch(()=>{});this.updateButtons();
 }
 number(key){const value=Number(this.$(key).value);if(!Number.isFinite(value)||this.$(key).value.trim()==='')throw Error('Enter a finite number for '+key);return value;}
 vector(key){const values=this.$(key).value.split(',').map(Number);if(values.length!==3||values.some(v=>!Number.isFinite(v)))throw Error('Enter three comma-separated numbers for '+key);return values;}
 async api(path,body){const response=await fetch('/api/mech/documents'+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const result=await response.json();if(!response.ok)throw Error(result.error||result.message||'Modeling operation failed.');return result;}
 async run(work){if(this.busy)return;this.busy=true;this.root.querySelector('fieldset').disabled=true;this.state.textContent='Building native CAD geometry…';try{await work();if(this.state.textContent==='Building native CAD geometry…')this.state.textContent=this.document?`Saved locally · ${this.objects.length} objects · revision ${this.document.revision}`:'Create a document or edit the current CAD model.';return true;}catch(error){this.state.textContent=error.message;this.callbacks.notice(error.message,true);return false;}finally{this.busy=false;this.root.querySelector('fieldset').disabled=false;this.updateButtons();this.callbacks.onTab?.(this.opened?this.activeTab:null);}}
 tab(tab){this.activeTab=tab;this.root.querySelectorAll('[data-page]').forEach(p=>p.hidden=p.dataset.page!==tab);this.root.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.tab===tab)));this.sketchHost.hidden=true;this.context();this.callbacks.onTab?.(tab);}
 context(){
  for(const key of ['feature','object-name'])this.$(key).closest('label').hidden=['motion','drawing','finish'].includes(this.activeTab);
  const kind=this.$('sketch-kind').value,solid=this.$('solid-kind').value;
  const visible=(field,show)=>this.$(field).closest('label').hidden=!show;
  const primitives=Object.hasOwn(SOLID_DIMENSIONS,solid)?SOLID_DIMENSIONS[solid]:null;
  const boolean=SOLID_BOOLEANS.includes(solid);
  for(const field of ['width','height','radius','radiusX','radiusY','sides'])visible(field,SKETCH_DIMENSIONS[kind]?.includes(field));
  this.root.querySelector('[data-sketch-label="width"]').textContent=kind==='slot'?'Overall length (mm)':'Width (mm)';
  this.root.querySelector('[data-sketch-label="height"]').textContent=kind==='slot'?'Slot width (mm)':'Height (mm)';
  this.root.querySelector('[data-sketch-label="radius"]').textContent={
   'regular-polygon':'Outer radius (mm)','rounded-rectangle':'Corner radius (mm)',
  }[kind]||'Radius (mm)';
  visible('profile',['extrude','cut','revolve'].includes(solid));
  visible('cut-target',solid==='cut');
  visible('solid-target',boolean||solid==='solidify');
  visible('solid-tool',boolean);
  visible('shell-faces',solid==='solidify');
  visible('depth',['extrude','cut'].includes(solid));
  for(const field of ['sweep','revolve-axis','revolve-origin'])visible(field,solid==='revolve');
  this.root.querySelector('[data-primitive-grid]').hidden=!primitives;
  for(const field of ['width','depth','height','radius','topRadius','tubeRadius'])visible('primitive-'+field,primitives?.includes(field));
  visible('primitive-origin',primitives);
  this.root.querySelector('[data-primitive-radius]').textContent={
   torus:'Major radius (mm)',cone:'Base radius (mm)',
  }[solid]||'Radius (mm)';
  const hints={
   extrude:'Signed depth controls the sweep direction along the profile normal.',
   cut:'Subtracts the swept profile from the target. Signed depth controls the sweep direction.',
   revolve:'Revolution uses a world-space axis.',
   solidify:'Pick a target and any additional surfaces needed to close the shell. Sewing replaces the target and combines the selected surfaces into it.',
   cone:'Set top radius to zero for a pointed cone. Height follows +Z.',
   cylinder:'The cylinder axis follows +Z.',
   torus:'The major radius is measured from the centre to the tube centreline.',
   wedge:'The top tapers to the X-min edge. Width, depth and height follow X, Y and Z.',
  };
  this.root.querySelector('[data-solid-hint]').textContent=boolean
   ? 'Updates the target. Hide the retained tool in the assembly tree to inspect the result.' : hints[solid]||'';
  this.$('bx').closest('details').hidden=this.$('equation-kind').value!=='ruled';
  const label=this.$('feature').value!==''?'Update solid feature':SOLID_LABELS[solid];
  this.root.querySelector('[data-action=solid]').replaceChildren(icon(solid==='cut'||solid==='subtract'?'section':'part'),document.createTextNode(label));
 }
 open(){this.opened=true;this.tab(this.activeTab||'sketch');this.refreshSaved().catch(()=>{});}
 close(){this.opened=false;this.sketchHost.hidden=true;this.callbacks.onGizmo(null);this.callbacks.onTab?.(null);}
 clearDocument(){this.document=null;this.objects=[];this.selected=null;this.undo=[];this.redo=[];for(const key of ['target','profile','cut-target','solid-target','solid-tool','shell-faces','feature','drawing-target'])this.$(key).replaceChildren(option('','New feature'));this.state.textContent='Create a document or edit the current CAD model.';this.refreshDrawing();this.updateButtons();}
 async refreshSaved(){const response=await this.api('');const selected=this.$('saved').value||sessionStorage.getItem('mechStep-document')||'';this.$('saved').replaceChildren(option('','Choose a document'),...(response.documents||[]).map(d=>option(d.id,d.name)));this.$('saved').value=selected;}
 updateButtons(){for(const action of ['transform','duplicate','rename','delete','download'])this.root.querySelector(`[data-action="${action}"]`).disabled=!this.document;this.root.querySelector('[data-action="undo"]').disabled=!this.undo.length;this.root.querySelector('[data-action="redo"]').disabled=!this.redo.length;}
 syncSketch(profile){
  if(!profile)return;
  this.$('plane').value=profile.plane;this.$('sketch-kind').value=profile.kind;
  this.$('sketch-origin').value=profile.origin.join(', ');this.callbacks.onSketchChange?.(profile);
  for(const key of SKETCH_DIMENSIONS[profile.kind]||[])this.$(key).value=profile[key];
 }
 exactSketch(){
  const kind=this.$('sketch-kind').value;
  const profile={kind,plane:this.$('plane').value,origin:this.vector('sketch-origin')};
  for(const key of SKETCH_DIMENSIONS[kind])profile[key]=this.number(key);
  if(kind==='polygon')profile.points=this.editor.getProfile().points;
  if(!this.editor.setProfile(profile))throw Error('Enter a valid nondegenerate sketch.');
  return profile;
 }
 curve(prefix){return {x:this.$(prefix+'x').value,y:this.$(prefix+'y').value,z:this.$(prefix+'z').value,t0:this.number('t0'),t1:this.number('t1'),samples:this.number('samples')};}
 async accept(result){this.document=result.document;try{sessionStorage.setItem('mechStep-document',this.document.id);}catch{}this.$('name').value=this.document.name;this.objects=this.document.objects||[];this.refreshObjects();await this.callbacks.onLoad(result);this.state.textContent=`Saved locally · ${this.objects.length} objects · revision ${this.document.revision}`;await this.refreshSaved();this.updateButtons();}
 refreshObjects(){for(const [field,items] of [['target',this.objects],['cut-target',this.objects.filter(o=>o.kind==='solid')],['profile',this.objects.filter(o=>o.kind==='sketch')]]){const previous=this.$(field).value;this.$(field).replaceChildren(...items.map(o=>option(o.id,o.name+' · '+o.kind)));if(items.some(o=>o.id===previous))this.$(field).value=previous;}
  this.$('feature').replaceChildren(option('','New feature'),...(this.document.operations||[]).map((o,index)=>['material','joint','motion-reference','drawing','edge-finish'].includes(o.op)?null:option(String(index),`${index+1}. ${o.op} · ${o.name||o.id}`)).filter(Boolean));this.selectObject(this.objects.some(o=>o.id===this.selected)?this.selected:this.$('target').value,false);this.refreshSolidTargets();this.refreshDrawing();this.context();
 }
 refreshDrawing(){
  const bodies=this.objects.filter(item=>item.kind==='solid'&&item.visible);
  const sheet=this.document?.drawing;
  const field=this.$('drawing-target');
  const target=sheet?.target||field.value||this.selected;
  field.replaceChildren(option('','Choose a solid'),...bodies.map(item=>option(item.id,item.name)));
  if(bodies.some(item=>item.id===target))field.value=target;
  const status=this.root.querySelector('[data-drawing-status]');
  status.textContent=sheet?.state==='ready'
   ? `Linked to ${sheet.objectName} · model revision ${this.document.revision}`
   : sheet?.message||'Choose a body to create a linked sheet.';
  for(const action of ['drawing-open','drawing-download']){
   this.root.querySelector(`[data-action="${action}"]`).disabled=sheet?.state!=='ready';
  }
  this.root.querySelector('[data-action="drawing-link"]').disabled=!bodies.length;
 }
 refreshSolidTargets(original){
  const solid=this.$('solid-kind').value;
  for(const [field,role] of [['solid-target','id'],['solid-tool','tool']]){
   const control=this.$(field);
   const previous=original?.[role]||(field==='solid-target'?this.selected:control.value);
   const kinds=solid==='solidify'&&field==='solid-target'?['surface']:['solid'];
   const items=this.objects.filter(item=>kinds.includes(item.kind)||item.id===original?.[role]);
   if(original?.[role]&&!items.some(item=>item.id===original[role]))items.push({id:original[role],name:original[role],kind:kinds[0]});
   control.replaceChildren(option('','Choose an object'),...items.map(item=>option(item.id,item.name+' · '+item.kind)));
   control.value=items.some(item=>item.id===previous)?previous:'';
  }
  this.refreshShellFaces(original);
 }
 refreshShellFaces(original){
  const control=this.$('shell-faces');
  const selected=new Set(original?.faces||Array.from(control.selectedOptions,item=>item.value));
  const target=this.$('solid-target').value;
  const items=this.objects.filter(item=>item.id!==target&&item.kind==='surface');
  for(const key of original?.faces||[]){
   if(key!==target&&!items.some(item=>item.id===key))items.push({id:key,name:key,kind:'surface'});
  }
  control.replaceChildren(...items.map(item=>option(item.id,item.name+' · '+item.kind)));
  for(const item of control.options)item.selected=selected.has(item.value);
 }
 selectObject(value,notify=true){if(!value)return;this.selected=value;this.$('target').value=value;const object=this.objects.find(o=>o.id===value);this.root.querySelector('.mech-object-info').textContent=object?object.name+' · '+object.kind:'';if(notify){this.refreshSolidTargets();this.callbacks.onSelect(value);}}
 async rebuild(operations,{record=true}={}){if(!this.document)throw Error('Create a modeling document first.');const previous=clone(this.document.operations);const result=await this.api('/'+this.document.id+'/operations',{revision:this.document.revision,operations});if(record){this.undo.push(previous);this.redo=[];}await this.accept(result);}
 async addOperation(operation){const operations=clone(this.document.operations),edit=this.$('feature').value;if(edit!==''){operations[Number(edit)]=operation;}else operations.push(operation);await this.rebuild(operations);}
 async assignMaterial(parts,material){return this.run(()=>this.rebuild([...clone(this.document.operations),...[...new Set(parts.map(p=>p.objectId))].map(id=>({op:'material',id,material}))]));}
 async transform(operation){return this.run(()=>this.addOperation(operation));}
 async importFile(file){if(file.size>96*1024*1024)throw Error('Model project exceeds the portable project limit.');await this.run(async()=>{const result=await this.api('/import',JSON.parse(await file.text()));this.undo=[];this.redo=[];await this.accept(result);});}
 async action(action){
  if(action==='drawing-link'){
   const target=this.$('drawing-target').value;
   if(!target)throw Error('Choose a solid body for the sheet.');
   await this.rebuild([...this.document.operations.filter(item=>item.op!=='drawing'),{op:'drawing',id:target}]);
   return;
  }
  if(action==='drawing-open'||action==='drawing-download'){
   const path='/api/mech/documents/'+this.document.id+'/drawing.pdf';
   if(action==='drawing-open')await this.callbacks.onDrawing(path);
   else{
    const link=document.createElement('a');
    link.href=path;link.download='drawing.pdf';link.click();
   }
   return;
  }
  if(action==='new'||action==='edit-current'){const sourceJob=action==='edit-current'?this.callbacks.sourceJob():null;if(action==='edit-current'&&!sourceJob)throw Error('Open a CAD model first.');const result=await this.api('',{name:this.$('name').value,...(sourceJob?{sourceJob,materialOverrides:this.callbacks.sourceMaterials()}: {})});this.undo=[];this.redo=[];await this.accept(result);return;}
  if(action==='open'){const id=this.$('saved').value;if(!id)throw Error('Choose a saved document.');const {document}=await this.api('/'+id);this.undo=[];this.redo=[];await this.accept(await this.api('/'+id+'/operations',{revision:document.revision,operations:document.operations}));return;}
  if(action==='download'){const a=document.createElement('a');a.href='/api/mech/documents/'+this.document.id+'/download';a.download=this.document.name+'.mechstep.json';a.click();return;}
  if(action==='undo'||action==='redo'){const from=action==='undo'?this.undo:this.redo,to=action==='undo'?this.redo:this.undo;if(!from.length)return;const next=from.at(-1),previous=clone(this.document.operations);await this.rebuild(next,{record:false});from.pop();to.push(previous);return;}
  if(action==='exact-sketch'){this.exactSketch();this.editor.fit();this.state.textContent='Sketch drawing updated.';return;}
  if(action.startsWith('gizmo-')){this.callbacks.onGizmo(action.slice(6),this.selected);return;}
  if(!this.document && ['sketch','solid','equation'].includes(action)){
   await this.action(this.callbacks.sourceJob()?'edit-current':'new');
  }
  if(!this.document)throw Error('Create a modeling document first.');const edited=this.$('feature').value,original=edited===''?null:this.document.operations[Number(edited)];const name=this.$('object-name').value||'Object';let operation;
  if(action==='sketch'){const profile=this.exactSketch();if(!profile)throw Error('Finish the sketch first.');operation={op:'sketch',id:original?.id||id(),name,...profile};}
  else if(action==='solid'){
   const op=this.$('solid-kind').value;
   if(Object.hasOwn(SOLID_DIMENSIONS,op)){
    operation={op:'primitive',id:original?.id||id(),name,kind:op,origin:this.vector('primitive-origin')};
    for(const dimension of SOLID_DIMENSIONS[op])operation[dimension]=this.number('primitive-'+dimension);
   }else if(op==='solidify'||SOLID_BOOLEANS.includes(op)){
    operation={op,id:this.$('solid-target').value};
    if(!operation.id)throw Error('Choose a target object.');
    if(op==='solidify')operation.faces=Array.from(this.$('shell-faces').selectedOptions,item=>item.value);
    else{
     operation.tool=this.$('solid-tool').value;
     if(!operation.tool||operation.tool===operation.id)throw Error('Choose a different solid as the tool.');
    }
   }else{
    operation={op,id:op==='cut'?this.$('cut-target').value:original?.id||id(),name,profile:this.$('profile').value};
    if(op==='revolve')Object.assign(operation,{angle:this.number('sweep'),axis:this.vector('revolve-axis'),origin:this.vector('revolve-origin')});
    else operation.depth=this.number('depth');
   }
  }
  else if(action==='equation'){const kind=this.$('equation-kind').value;operation={op:kind==='profile'?'sketch':kind,id:original?.id||id(),name};if(kind==='ruled')Object.assign(operation,{a:this.curve('a'),b:this.curve('b')});else{operation.curve=this.curve('a');if(kind==='profile')Object.assign(operation,{kind:'equation',plane:this.$('plane').value,origin:this.vector('sketch-origin')});}}
  else{operation={op:action,id:this.selected};if(action==='rename')operation.name=name;if(!this.selected)throw Error('Select an object.');if(action==='duplicate')Object.assign(operation,{id:id(),source:this.selected,name:(this.objects.find(o=>o.id===this.selected)?.name||'Object')+' copy'});if(action==='transform')Object.assign(operation,{translation:this.vector('translation'),axis:this.vector('rotation-axis'),angle:this.number('rotation-angle'),origin:this.vector('rotation-origin')});}
  await this.addOperation(operation);
 }
 editFeature(){const index=this.$('feature').value;if(index==='')return;const o=this.document.operations[Number(index)];this.$('object-name').value=o.name||this.objects.find(item=>item.id===o.id)?.name||o.id;
  if(o.op==='sketch'&&o.kind!=='equation'){this.tab('sketch');this.editor.setProfile(o);this.syncSketch(o);}
  else if(o.op==='primitive'){
   this.tab('solid');this.$('solid-kind').value=o.kind;
   for(const dimension of SOLID_DIMENSIONS[o.kind])this.$('primitive-'+dimension).value=o[dimension]??0;
   this.$('primitive-origin').value=(o.origin||[0,0,0]).join(', ');
  }
  else if(o.op==='solidify'||SOLID_BOOLEANS.includes(o.op)){
   this.tab('solid');this.$('solid-kind').value=o.op;this.refreshSolidTargets(o);
  }
  else if(['extrude','cut','revolve'].includes(o.op)){this.tab('solid');this.$('solid-kind').value=o.op;this.$('profile').value=o.profile;if(o.op==='cut')this.$('cut-target').value=o.id;if(o.depth!==undefined)this.$('depth').value=o.depth;if(o.angle!==undefined)this.$('sweep').value=o.angle;if(o.axis)this.$('revolve-axis').value=o.axis.join(', ');if(o.origin)this.$('revolve-origin').value=o.origin.join(', ');}
  else if(['curve','ruled'].includes(o.op)||o.kind==='equation'){this.tab('equation');this.$('equation-kind').value=o.op==='sketch'?'profile':o.op;if(o.plane)this.$('plane').value=o.plane;if(o.origin)this.$('sketch-origin').value=o.origin.join(', ');for(const [prefix,c] of [['a',o.a||o.curve],['b',o.b]])if(c){for(const key of 'xyz')this.$(prefix+key).value=c[key];for(const key of ['t0','t1','samples'])this.$(key).value=c[key];}}
  else{this.tab('objects');this.selectObject(o.id);if(o.translation)this.$('translation').value=o.translation.join(', ');if(o.axis)this.$('rotation-axis').value=o.axis.join(', ');if(o.angle!==undefined)this.$('rotation-angle').value=o.angle;if(o.origin)this.$('rotation-origin').value=o.origin.join(', ');}
  this.context();
 }
}
