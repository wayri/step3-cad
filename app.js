import {getUnitSettings,setUnitSettings,formatValue,fromCanonical,toCanonical,unitLabel} from '/units.mjs';
import {EcadWorkspace} from '/ecad-workspace.mjs';
import {requestDisassembly,visibleRemovalSteps} from '/disassembly-view.mjs';
import {icon,setIcon} from '/ui-icons.mjs';
import * as THREE from 'three';
import {MechPanel} from '/mech-panel.mjs';
import {ViewportSketch} from '/mech-sketch.mjs';
import {MechManipulator} from '/mech-manipulator.mjs';
import {MAX_STEP_PROJECT_SOURCE,readStepProject,writeStepProject} from '/step1-archive.mjs';
import {applyInspectionView,captureInspectionView,MAX_REVIEW_VIEWS,validateInspectionView} from '/inspection-view.mjs';
import {ViewAnnotations} from '/annotations.mjs';
import {reviewImage,reviewReport} from '/review-report.mjs';
import {canExtractFace,extractFaceProfile,faceProfileDxf,faceProject,isFaceProject,readFaceProject} from '/face-profile.mjs';
import {MechanismPanel} from '/mechanism-panel.mjs';
import {EdgeFinishPanel} from '/edge-finish-panel.mjs';
import {materials,partMass,assemblyMass,assignDensity} from '/mass-properties.mjs';
import {defaultAppearance,finishes,withAppearance} from '/appearance.mjs';
import {DrawingViewer,isDrawingFile} from '/drawing-viewer.mjs';
import {RenderPanel} from '/render-panel.mjs';
import {InspectionScene} from '/scene.mjs';
import {NavigationCube} from '/navigation-cube.mjs';
import {InspectionInteraction} from '/interaction.mjs';
import {ModelImporter} from '/importer.mjs';
import {exportPrint3mf} from '/print-3mf.mjs';
import {exportBlenderGlb} from '/blender-glb.mjs';
import {installWorkspaceSearch,panelSearchEntries} from '/workspace-search.mjs';
import {connectWebView} from '/webview-embed.mjs';
import {createWorkspaceHistory} from '/workspace-history.mjs';
import {buildBrowserExplosion} from '/browser-explode.mjs';
import {installPrintTools} from '/print-tools.mjs';
import {installSheetMetal} from '/sheet-metal.mjs';
import {bindProjectFile,pickProjectDestination,saveProjectFile} from '/project-files.mjs';
import {AssemblyStudioPanel,buildProjectTemplate,appendPartsToScene,createParametricPart} from '/assembly-studio.mjs';
import {createParametricCurveSolid,applyBrowserEdgeFinish,exportSceneToStep} from '/cad-design-engine.mjs';
import {captureStudio,validateStudio,readStudio,restoreStudio} from '/assembly-studio.mjs';
import {evaluateBrowserProbe} from '/browser-measurements.mjs';
import {DfmReviewPanel} from '/quick-review.mjs';
const $=id=>document.getElementById(id),fmt=n=>Number(n).toLocaleString(undefined,{maximumFractionDigits:4});
const embedded=location.pathname==='/webview';
const systemOpenPicker=!embedded&&typeof window.showOpenFilePicker==='function';
const systemSavePicker=!embedded&&typeof window.showSaveFilePicker==='function';
let projectDestination=null,projectOpenGeneration=0,savingProject=false;
if(embedded)document.body.classList.add('webview-embed');
document.querySelectorAll('[data-icon]').forEach(element=>setIcon(element,element.dataset.icon));
let rightPanel=null,removalRequest=null,removalSerial=0,removalBusy=false,removalError='',removalOverrides={},removalProgress=null,removalJob=null,removalStop=Promise.resolve();
const workspaceHistory=createWorkspaceHistory(syncHistory);
function syncHistory(){
 $('workspace-undo').disabled=!workspaceHistory.canUndo;
 $('workspace-redo').disabled=!workspaceHistory.canRedo;
}
function changeHistory(direction){
 try{workspaceHistory[direction]();}catch(error){notice(error.message,true);}
}
for(const direction of ['undo','redo'])$('workspace-'+direction).onclick=()=>changeHistory(direction);
function closeLeft(){$('assembly').hidden=true;$('library').hidden=true;$('assembly-toggle').setAttribute('aria-pressed','false');$('library-toggle').setAttribute('aria-pressed','false');}
function syncExplode(){
 const value=Number((scene.explosion*100).toFixed(2)),result=scene.disassembly,steps=visibleRemovalSteps(result);
 $('explode').value=value;$('explode-value').textContent=value+'%';$('explode-reset').disabled=value===0;$('explode').disabled=removalBusy||!steps.length;$('explode-toggle').title=value?'Exploded view · '+value+'%':'Exploded view';$('explode-cancel').hidden=!removalBusy;$('explode-prev').disabled=removalBusy||!steps.length||scene.explosion<=0;$('explode-next').disabled=removalBusy||!steps.length||scene.explosion>=1;$('explode-step-count').textContent=`${Math.floor(scene.explosion*steps.length+1e-9)} / ${steps.length}`;$('explode-apply').disabled=removalBusy||!selected||!importer?.currentJob;$('explode-recheck').disabled=removalBusy||!importer?.currentJob;
 let status=removalBusy?(removalProgress?.state==='running'?`${removalProgress.stage||'Checking removal paths'} · ${removalProgress.completed||0}/${removalProgress.total||scene.parts.length-1} parts · ${removalProgress.checks||0} checks · ${removalProgress.seconds||0}s`:'Waiting for the geometry engine; then checking complete removal paths…'):removalError||'Open exploded view to check native removal paths.';
 if(result&&!removalBusy&&!removalError){const row=result.parts.find(p=>p.id===selected?.id),features=result.parts.flatMap(p=>p.features||[]);status=`${features.filter(f=>f.type==='hole').length} bore features · ${features.filter(f=>f.type==='clip').length} clip candidates · ${steps.length}/${scene.parts.length-1} checked steps`;if(row)status+=` · ${row.status}`;const overlap=result.parts.filter(p=>p.initialInterference?.length).length,blocked=result.parts.filter(p=>p.status==='blocked').length;if(overlap)status+=` · ${overlap} initial overlaps`;if(blocked)status+=` · ${blocked} blocked`;if(!result.complete)status+=' · partial plan';if(result.timedOut||result.pairLimitReached)status+=' · work limit reached';if(result.errors?.length)status+=' · '+result.errors[0];}
 $('explode-panel').classList.toggle('mesh-explode',!importer?.currentJob);
 if(!importer?.currentJob&&!result&&!removalError)status='Open an assembly to preview component separation.';
 if(result?.engine==='browser-mesh-preview')status=`${steps.length} preview steps. ${result.limitation}`;
 $('explode-status').textContent=status;
}
async function checkRemoval(force=false){
 if(removalBusy||(!force&&scene.disassembly))return;
 if(!importer.currentJob){
  try{scene.disassembly=buildBrowserExplosion(scene);}catch(error){removalError=error.message;}
  syncExplode();
  return;
 }
 const job=importer.currentJob,ticket=++removalSerial;removalRequest?.abort();removalRequest=new AbortController();removalBusy=true;removalError='';removalProgress=null;removalJob=job;scene.explode(0);syncExplode();
 try{const result=await requestDisassembly(job,removalOverrides,removalRequest.signal,force,info=>{if(ticket===removalSerial){removalProgress=info;syncExplode();}});if(ticket!==removalSerial||job!==importer.currentJob)return;scene.disassembly=result;scene.explode(0);}catch(error){if(ticket===removalSerial&&error.name!=='AbortError')removalError=error.message;}finally{if(ticket===removalSerial){removalBusy=false;removalJob=null;syncExplode();}}
}
function resetRemoval(){if(removalBusy&&removalJob){const job=removalJob;removalStop=(async()=>{try{await fetch(`/api/jobs/${job}/disassembly/cancel`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});const until=performance.now()+3000;while(performance.now()<until){const response=await fetch(`/api/jobs/${job}/disassembly`);if(!response.ok||(await response.json()).state!=='running')break;await new Promise(resolve=>setTimeout(resolve,100));}}catch{}})();}removalSerial++;removalRequest?.abort();removalRequest=null;removalBusy=false;removalError='';removalOverrides={};removalJob=null;removalProgress=null;}

function closeExplode(){$('explode-panel').hidden=true;syncRails();}
$('explode-panel').addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeExplode();$('explode-toggle').focus();}});
function closeRight(){mechPanel?.close();if(rightPanel==='dfm-review')dfmReviewPanel?.resetResults();closeAssemblyTools();scene.setColorEditing(false);$('inspector').hidden=true;document.body.classList.remove('inspector-open','ecad-mode');$('ecad-mode').setAttribute('aria-pressed','false');$('assembly-studio-mode')?.setAttribute('aria-pressed','false');$('dfm-review-mode')?.setAttribute('aria-pressed','false');rightPanel=null;syncRails();}
function showInspector(mode){closeExplode();if(rightPanel==='dfm-review'&&mode!==rightPanel)dfmReviewPanel?.resetResults();if(mode!=='assembly-studio')closeAssemblyTools();scene.setColorEditing(mode==='color');if(mode==='color')refreshColor();if(mode==='mech')mechPanel?.open();else mechPanel?.close();if(mode==='assembly-studio'&&assemblyStudio)syncAssemblySelection();if(mode==='materials')refreshMass();if(mode==='export')refreshExport();if(mode==='review')syncReview();if(mode==='print')printTools.open();if(mode==='render')renderPanel.open();else renderPanel?.close();rightPanel=mode;document.body.classList.toggle('ecad-mode',mode==='ecad');$('ecad-mode').setAttribute('aria-pressed',String(mode==='ecad'));$('assembly-studio-mode')?.setAttribute('aria-pressed',String(mode==='assembly-studio'));$('dfm-review-mode')?.setAttribute('aria-pressed',String(mode==='dfm-review'));$('inspect-mode').setAttribute('aria-pressed',String(!fileEditEnabled&&!mechMode&&mode!=='ecad'&&mode!=='assembly-studio'&&mode!=='dfm-review'));$('inspector').hidden=false;document.body.classList.add('inspector-open');for(const [key,id] of Object.entries({settings:'settings-panel',properties:'properties-panel',measurement:'measurement-panel',section:'section-panel',gap:'gap-panel',materials:'materials-panel',color:'color-panel',render:'render-panel',export:'export-panel',review:'review-panel',formats:'formats-panel',print:'print-panel',mech:'mech-panel',ecad:'ecad-panel','assembly-studio':'assembly-studio-panel','dfm-review':'dfm-review-panel'}))$(id).hidden=key!==mode;$('inspector-title').textContent=({settings:'Settings',properties:'Properties',measurement:'Measure',section:'Cross section',gap:'Minimum gap',materials:'Materials & mass',color:'Component color',render:'Photoreal render',export:'Save & export',review:'Review views',formats:'Supported formats',print:'3D printing',mech:'mech Step',ecad:'ECAD / MCAD project','assembly-studio':'Assembly & ECAD/MCAD','dfm-review':'DFM & Quick Review'})[mode];syncRails();}
function syncRails(){
 $('quick-save').disabled=loadBusy||savingProject||!!drawingFile||!canSaveProject();
 $('explode-toggle').disabled=scene.parts.length<2||loadBusy;for(const [id,active] of [['inspector-toggle',rightPanel==='properties'],['review-toggle',rightPanel==='review'],['gap-toggle',rightPanel==='gap'],['explode-toggle',!$('explode-panel').hidden]])$(id).setAttribute('aria-pressed',String(active));if(interaction){$('measure').setAttribute('aria-pressed',String(drawingFile?drawingViewer.measure.active:interaction.measuring));$('section').setAttribute('aria-pressed',String(scene.sectionEnabled));}}
function selectionMode(value){$('selection-filter').value=value;interaction.setMode(value);document.querySelectorAll('[data-select]').forEach(button=>{const active=button.dataset.select===value;button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));});const labels={auto:'Auto',vertex:'Point',edge:'Edge',face:'Surface',component:'Part'};$('snap-resolved').textContent=(labels[value]||value).toUpperCase();}
let ecadWorkspace,assemblyStudio,dfmReviewPanel,drawingViewer,renderPanel,mechPanel,mechManipulator,mechanismPanel,finishPanel,mechCurves,viewportSketch,drawRequested=false,handleMode="translate",mechMode=false,activeMechDocumentId=null,drawingFile=null;
let scene,interaction,importer,selected=null,currentModel=null,lastGap=null,noticeTimer,loadBusy=false,lastInspectionSnap=null;
try{scene=new InspectionScene($('canvas'));}catch(error){$('status').textContent='WebGL is unavailable';$('welcome').innerHTML='<h1>Graphics unavailable</h1><p>Open in Chrome or Edge with graphics acceleration.</p>';throw error;}
new NavigationCube(scene,$('navigation-cube'),label=>{$('view-name').textContent=label.toUpperCase();});
const sectionDrawers=['assembly','library','inspector','explode-panel'].map($);
scene.sectionHandleInsets=()=>{
 const [assembly,library,inspector,explode]=sectionDrawers;
 const viewport=scene.canvas.getBoundingClientRect(),nav=$('navigation-cube').getBoundingClientRect();
 const cube=nav.width?{left:nav.left-viewport.left,right:nav.right-viewport.left,top:nav.top-viewport.top,bottom:nav.bottom-viewport.top}:null;
 return {leftInset:Math.max(assembly.offsetWidth,library.offsetWidth),rightInset:Math.max(inspector.offsetWidth,explode.offsetWidth),cube};
};
const sectionDrawerObserver=new MutationObserver(()=>{if(scene.sectionEnabled)scene.invalidate();});
for(const drawer of sectionDrawers)sectionDrawerObserver.observe(drawer,{attributes:true,attributeFilter:['hidden']});
const viewportAnnotations=new ViewAnnotations(scene,$('annotation-layer'),$('annotation-toolbar'),$('annotate'));
function notice(message,error=false,{sticky=false}={}){const el=$('notice');el.replaceChildren();el.append(document.createTextNode(String(message||'')));if(sticky){const btn=document.createElement('button');btn.type='button';btn.textContent='×';btn.setAttribute('aria-label','Dismiss message');btn.style.cssText='margin-left:10px;padding:1px 6px;border:1px solid var(--line);border-radius:4px;font-size:12px;line-height:1.2';btn.onclick=()=>{el.hidden=true;};el.append(btn);}el.classList.toggle('error',error);el.hidden=false;clearTimeout(noticeTimer);if(!sticky)noticeTimer=setTimeout(()=>{el.hidden=true;},error?12000:5000);}
function setTheme(light){document.body.classList.toggle('light',light);scene.theme(light);mechPanel?.editor.draw();ecadWorkspace?.theme();drawingViewer?.theme();setIcon($('theme'),light?'moon':'sun');$('theme').setAttribute('aria-label',light?'Use dark appearance':'Use light appearance');try{localStorage.setItem('step-inspect-theme',light?'light':'dark');}catch{}}
let light=false;try{light=localStorage.getItem('step-inspect-theme')==='light';}catch{}setTheme(light);$('theme').onclick=()=>setTheme(!document.body.classList.contains('light'));
function syncUnitControls(){
 const units=getUnitSettings();
 for(const key of ['length','angle','decimals','style','separator'])$('unit-'+key).value=String(units[key]);
 $('unit-marker').textContent=units.length;
 $('slice-mm').nextElementSibling.textContent=units.length;
 $('slice-mm').setAttribute('aria-label','Plane offset in '+units.length);
}
$('settings-toggle').onclick=()=>rightPanel==='settings'?closeRight():showInspector('settings');
for(const key of ['length','angle','decimals','style','separator']){
 const input=$('unit-'+key);
 input.onchange=()=>setUnitSettings({[key]:key==='decimals'?Number(input.value):input.value});
}
window.addEventListener('step1-units-changed',()=>{syncUnitControls();if(currentModel)showSummary();if(selected&&lastInspectionSnap&&!mechMode)selectFeature(lastInspectionSnap);if(lastGap)showGap(lastGap);if(interaction?.result)showMeasurement(interaction.result,interaction.anchors);if(scene.parts.length)syncSectionUI();});
syncUnitControls();
function definitionList(entries){const dl=document.createElement('dl');for(const [label,value] of entries){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=value;dl.append(dt,dd);}return dl;}
function dimensions(stats){return stats.size.map(n=>formatValue(n,'length',false)).join(' × ')+' '+unitLabel('length');}
function showSummary(){const parts=scene.parts,triangles=parts.reduce((s,p)=>s+p.stats.triangles,0),area=parts.reduce((s,p)=>s+p.stats.area,0),volume=parts.every(p=>p.stats.volume!==null)?parts.reduce((s,p)=>s+p.stats.volume,0):null;
 const h=document.createElement('h2');h.textContent=`${parts.length} component${parts.length===1?'':'s'}`;const note=document.createElement('p');note.className='hint';note.textContent=(currentModel?.native&&currentModel?.metadata?.geometryKind!=='mesh'?'Volume is a component sum; overlapping regions count more than once.':'Mesh measurements are estimates.')+' '+(currentModel?.metadata?.warnings||[]).join(' ');
 $('model-summary').replaceChildren(h,definitionList([['Dimensions',scene.size.toArray().map(n=>formatValue(n,'length',false)).join(' × ')+' '+unitLabel('length')],['Surface area',formatValue(area,'area')],['Sum volumes',volume===null?'Not available':formatValue(volume,'volume')],['Triangles',fmt(triangles)]]),note);$('status').textContent=`${parts.length} components · ${fmt(triangles)} triangles`;
}
const componentRows=new Map();
let hoveredTreeRow=null;
function syncTreeHover(part){
 const row=componentRows.get(part);
 if(row===hoveredTreeRow)return;
 hoveredTreeRow?.classList.remove('viewport-hover');
 hoveredTreeRow=row;
 row?.classList.add('viewport-hover');
}
function tree({revealSelection=false}={}){
 const hasHidden=scene.parts.some(part=>!part.mesh.visible);
 $('isolate').disabled=!selected;
 $('invert-visibility').disabled=!scene.parts.length||(!selected&&!hasHidden);
 $('hide').disabled=!selected||!selected.mesh.visible;
 $('deselect').disabled=!selected;
 $('show-all').disabled=!hasHidden;
 if($('assembly').hidden){componentRows.clear();hoveredTreeRow=null;return;}
 const query=$('search').value.trim().toLocaleLowerCase();
 const matches=scene.parts.filter(part=>part.name.toLocaleLowerCase().includes(query));
 const visible=matches.slice(0,250);
 if(selected&&!visible.includes(selected))visible.unshift(selected);
 const list=$('tree');
 const focusedPart=[...componentRows].find(([,row])=>row.contains(document.activeElement))?.[0];
 list.replaceChildren();
 componentRows.clear();
 for(const part of visible){
  const row=document.createElement('div');
  row.className='component'+(part===selected?' selected':'');
  const swatch=document.createElement('span');
  swatch.className='swatch';swatch.style.background='#'+part.color.getHexString();
  const button=document.createElement('button');
  button.className='select-component';button.textContent=part.name;
  button.title=[...(part.assemblyPath||[]),part.name].join(' / ');
  button.setAttribute('aria-pressed',String(part===selected));
  button.onclick=()=>selectFeature({kind:'component',part});
  const preview=()=>{if(part.mesh.visible)scene.showHover({kind:'component',part});};
  button.onpointerenter=button.onfocus=preview;
  button.onpointerleave=button.onblur=()=>{if(scene.hoveredComponent===part)scene.showHover(null);};
  const visibility=document.createElement('button');
  visibility.className='visibility';visibility.append(icon(part.mesh.visible?'eye':'eye-off'));
  visibility.setAttribute('aria-label',(part.mesh.visible?'Hide ':'Show ')+part.name);
  visibility.onclick=()=>{part.mesh.visible=!part.mesh.visible;interaction.version++;tree();scene.invalidate();};
  row.append(swatch,button,visibility);
  list.append(row);
  componentRows.set(part,row);
 }
 componentRows.get(focusedPart)?.querySelector('.select-component')?.focus({preventScroll:true});
 if(revealSelection)componentRows.get(selected)?.scrollIntoView?.({block:'nearest'});
 syncTreeHover(scene.hoveredComponent);
 if(matches.length>250){
  const note=document.createElement('p');note.className='hint';
  note.textContent='Showing 250 of '+matches.length+'; narrow the search.';list.append(note);
 }
}
function selectFeature(snap,cursor){
 if(finishPanel?.acceptPick(snap))return;
 if(mechanismPanel?.acceptPick(snap))return;
 if(mechManipulator?.dragging)return;
 inspectFeature(snap,cursor);
}
function inspectFeature(snap,cursor){
 if(!snap&&cursor){
  const curve=pickMechCurve([cursor.x,cursor.y]);
  if(curve){mechPanel.selectObject(curve.userData.objectId);return;}
 }
 if(mechMode&&!snap){mechPanel.selected=null;mechManipulator.detach();syncMechToolbar();}
 syncFaceActions(snap);
 lastInspectionSnap=snap;ecadWorkspace?.selected(snap?.part);if(mechMode&&snap?.part?.objectId){selected=snap.part;scene.selectPart(selected);mechPanel.selectObject(selected.objectId);if(rightPanel==='materials')refreshMass();if(rightPanel==='color')refreshColor();tree({revealSelection:true});return;}selected=snap?.part||null;scene.selectPart(selected,snap&&snap.kind!=='component'?snap:null);$('selection').hidden=!selected;if(selected){document.body.classList.remove('landing');$('welcome').hidden=true;document.querySelectorAll('[data-requires-model]').forEach(button=>button.disabled=false);$('selected-name').textContent=selected.name;const entries=[['Selection',snap.kind],['Dimensions',dimensions(selected.stats)],['Surface area',formatValue(selected.stats.area,'area')],[selected.stats.exact?'CAD volume':'Mesh volume',selected.stats.volume===null?'Not available':formatValue(selected.stats.volume,'volume')]];if(snap.kind==='vertex')entries.unshift(['Vertex',String(snap.id)],['Source XYZ',snap.point.map((v,i)=>formatValue(v+scene.origin[i],'length',false)).join(', ')+' '+unitLabel('length')]);if(snap.kind==='edge')entries.unshift(['Edge',String(snap.id)],['Curve',snap.edge.type],['Edge length',formatValue(snap.edge.length,'length')]);if(snap.kind==='face'){const faceEntries=[['Surface',snap.face.type]];if(Number.isFinite(snap.face.area))faceEntries.push(['Face area',formatValue(snap.face.area,'area')]);entries.unshift(['Face',String(snap.id)],...faceEntries);}$('selected-stats').replaceChildren(definitionList(entries));if(!rightPanel&&!document.body.classList.contains('ecad-review-active')&&!interaction.measuring)showInspector('properties');}
 if(rightPanel==='materials')refreshMass();
 if(rightPanel==='color')refreshColor();
 if(rightPanel==='assembly-studio')syncAssemblySelection();
 tree({revealSelection:true});
}
function showMeasurement(result,anchors=[]){
 $('measure-label').hidden=!result;
 if(result){const value=result.value??result.distance,unit=result.unit||'mm',label=`${result.preview?'Hover · ':''}${formatValue(value,unit==='°'?'angle':unit==='mm²'?'area':unit==='mm³'?'volume':unit==='mm⁻¹'?'curvature':'length')}`;$('distance').textContent=label;$('measure-label').textContent=label;$('measurement-caption').textContent=result.kind||result.axis||'Distance';let details=result.details||'';if(result.kind==='length'&&details.includes(' · radius '))details=details.split(' · radius ')[0];if(result.delta)details=`ΔX ${formatValue(result.delta[0],'length',false)} · ΔY ${formatValue(result.delta[1],'length',false)} · ΔZ ${formatValue(result.delta[2],'length')}`;if(result.principalCurvatures)details+=` · κ₁ ${formatValue(result.principalCurvatures[0],'curvature',false)}, κ₂ ${formatValue(result.principalCurvatures[1],'curvature')} · R₁ ${result.principalRadii[0]==null?'∞':formatValue(result.principalRadii[0],'length',false)}, R₂ ${result.principalRadii[1]==null?'∞':formatValue(result.principalRadii[1],'length')}`;$('measurement-detail').textContent=details+(result.preview?' · Click to pin':'');}
 else{$('measurement-caption').textContent=$('measure-kind').selectedOptions[0].textContent;$('distance').textContent=interaction?.measureMode==='angle-points'?['Pick the first point','Pick the angle vertex','Pick the third point'][Math.min(anchors.length,2)]:anchors.length?'Pick the second feature':'Hover a feature or click to measure';$('measurement-detail').textContent='';}
}
const probeCache=new Map();let pendingProbe=null;
async function probeMeasurement(kind,snap,preview){
 if(!importer.currentJob)return evaluateBrowserProbe(kind,snap);
 const job=importer.currentJob;const key=[job,kind,snap.part.id,snap.face?.id,...snap.point.map(v=>v.toFixed(3))].join(':');if(probeCache.has(key))return probeCache.get(key);if(pendingProbe){if(pendingProbe.key===key)return pendingProbe.promise;if(preview)return null;await pendingProbe.promise.catch(()=>{});if(importer.currentJob!==job)return null;}
 if(!preview){$('distance').textContent=kind==='thinness'?'Sampling wall thickness…':'Evaluating CAD surface…';$('measurement-detail').textContent='';}
 const request=(async()=>{const response=await fetch(`/api/jobs/${job}/measure`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind,part:snap.part.id,face:snap.face?.id??0,point:snap.point})});const result=await response.json();if(!response.ok||result.state!=='ready')throw Error(result.error||result.message||'Surface measurement unavailable.');if(probeCache.size>=128)probeCache.delete(probeCache.keys().next().value);probeCache.set(key,result);return result;})();pendingProbe={key,promise:request};try{return await request;}finally{if(pendingProbe?.promise===request)pendingProbe=null;}
}

function hoverReadout(snap){const el=$('hover-readout');el.hidden=!snap;if(!snap)return;let text;if(snap.kind==='edge')text=`Length ${formatValue(snap.edge.length,'length')}${snap.edge.radius?' · R '+formatValue(snap.edge.radius,'length'):''}`;else if(snap.kind==='face')text=Number.isFinite(snap.face.area)?`Area ${formatValue(snap.face.area,'area')} · ${snap.face.type}`:snap.face.type;else if(snap.kind==='component')text=snap.part.stats.volume==null?'Open component · volume unavailable':`Volume ${formatValue(snap.part.stats.volume,'volume')}`;else text=snap.point.map((v,i)=>formatValue(v+scene.origin[i],'length',false)).join(', ')+' '+unitLabel('length');el.textContent=text;}
interaction=new InspectionInteraction(scene,{onCurveHover:hoverMechCurve,onHover:snap=>{syncTreeHover(snap?.part);hoverReadout(snap);$('snap-resolved').textContent=snap?`${snap.kind.toUpperCase()}${snap.id===undefined?'':' '+snap.id}`:(interaction?.mode||'auto').toUpperCase();},onSelect:selectFeature,onMeasurement:showMeasurement,onProbe:probeMeasurement,onSectionMove:value=>{scene.setSection(scene.sectionEnabled,scene.sectionAxis,value,scene.sectionFlip);syncSectionUI();interaction.version++;},onNotice:message=>notice(message)});
function setBusy(value){loadBusy=value;$('new-workspace').disabled=value;$('loading').hidden=!value;$('open').disabled=value;$('edit-open-file').disabled=value;syncRails();syncHistory();}
function loaded(model){pendingDesignName=null;assemblyStudio?.clearExtractedProfile();syncFaceActions(null);rememberedView=null;$('restore-view').disabled=true;projectDestination=null;workspaceHistory.clear();viewportAnnotations.reset();resetRemoval();mechManipulator?.detach();hoverMechCurve(null);mechCurves=null;leaveDrawing();renderPanel?.reset();probeCache.clear();document.body.classList.remove('landing');document.body.classList.add('has-model');document.querySelectorAll('[data-requires-model]').forEach(button=>button.disabled=false);$('return-model').hidden=false;closeLeft();closeRight();closeExplode();currentModel=model;if(!mechMode)fileEditEnabled=false;syncEditAction();lastGap=null;selected=null;interaction.reset();$('selection').hidden=true;$('filename').textContent=model.name;$('welcome').hidden=true;$('search').value='';$('explode').disabled=false;$('explode').value=0;$('explode-value').textContent='0%';$('explode-reset').disabled=true;$('section-panel').hidden=true;$('section').classList.remove('active');$('measurement-panel').hidden=true;$('measure').classList.remove('active');interaction.setMeasure(false);$('report').disabled=false;$('bounds-check').disabled=false;$('gap-focus').disabled=true;$('checks').textContent=model.native?'Finding the global minimum BRep gap…':'Exact clearance checks are available in the native workspace.';$('engine-label').textContent=model.native?'Native FreeCAD':'Browser WASM';showSummary();tree();syncExplode();syncRails();setBusy(false);
 dfmReviewPanel?.resetResults();
 if(model.studio)setFileEditing(true);
 else showCadEditRibbon(fileEditEnabled);
 resetReview(model.inspectionView?.review);
 $('inspection-view-name').value=model.inspectionView?.name||(model.studio?model.name.slice(0,80):'Inspection view');
 $('view-name').textContent=model.inspectionView?'SAVED VIEW':'ISOMETRIC';
 if(model.inspectionView){
  const unresolved=restoreReviewView(model.inspectionView);
  if(rightPanel==='properties')closeRight();
  if(savedReviewViews.length)showInspector('review');
  notice(unresolved?'Opened the review. Some component references could not be matched.':'Opened '+model.inspectionView.name+'.',!!unresolved);
 }
}
function selectedGap(){if(!lastGap||lastGap.state!=='ready')return null;return $('gap-kind').value==='positive'?lastGap.minimumPositive:lastGap.minimum;}
function showGap(result){lastGap=result;$('gap-focus').disabled=true;if(result.state==='ready'){const gap=selectedGap(),complete=result.complete!==false;$('checks').replaceChildren();const strong=document.createElement('strong');strong.className='gap-distance';strong.textContent=gap?formatValue(gap.distance,'length'):($('gap-kind').value==='positive'?'No positive pair gap found':'No component pair');const note=document.createElement('p');note.className='hint';note.textContent=complete?'Global search complete · native BRep distance.':'Search incomplete · result is a candidate, not a certified global minimum.';$('checks').append(strong,note);if(gap){const pair=document.createElement('p');pair.textContent=`${scene.parts[gap.a]?.name||gap.a} ↔ ${scene.parts[gap.b]?.name||gap.b}`;$('checks').append(pair);$('gap-focus').disabled=false;}const contacts=document.createElement('p');contacts.className='hint';contacts.textContent=`${result.contacts??0} contact/intersection pairs (zero distance). Zero distance alone does not establish penetration.`;$('checks').append(contacts);}else $('checks').textContent=result.message||result.error||(result.state==='running'?'Finding minimum BRep gap…':'Distance analysis unavailable.');}
importer=new ModelImporter(scene,{progress:(message,value)=>{setBusy(true);$('progress').textContent=message;$('import-progress').value=value;},loaded,gap:showGap,failed:message=>{setBusy(false);notice(message,true,{sticky:true});$('status').textContent=scene.parts.length?`Import failed (${message}) · previous model retained`:`Import failed · ${message}`;}});
async function openFile(file,{throwOnError=false}={}){if(!file)return;sampleRequest?.abort();try{
 projectOpenGeneration++;
 if(!embedded&&!isFaceProject(file)&&!isDrawingFile(file)&&!allowReplacingWorkspace())return false;
 if(!embedded&&isFaceProject(file))return await startFaceProject(await readFaceProject(file));
 if(embedded&&!/\.step[13]$/i.test(file.name)&&!importer.accepts(file)&&!isDrawingFile(file))throw Error('This format cannot be opened in step3c WebView.');
 ecadWorkspace?.closeReview();if(/\.kicad_pcb$/i.test(file.name)){setMechMode(false);leaveDrawing();if(importer.capabilities.native){showInspector('ecad');await ecadWorkspace.panel.run(()=>ecadWorkspace.panel.importBoard(file));}else{showInspector('assembly-studio');assemblyStudio?.showTab('ecad');await assemblyStudio?.importLocalPcb(file);}return;}if(removalBusy)resetRemoval();await removalStop;if(/\.step[13]$/i.test(file.name)){
 const project=await readStepProject(file);
 const view=validateInspectionView(project.view);
 if(!embedded&&view.studio!==undefined){
  const design=readStudio(view.studio);
  await resetToDesignWorkspace(design.name);
  restoreStudio(scene,design);
  loaded({name:design.name,native:false,studio:true,engine:'Assembly Studio',inspectionView:view});
  showInspector('assembly-studio');assemblyStudio.showTab('transform');
  return true;
 }
 if(mechMode)setMechMode(false);
 mechPanel?.clearDocument();activeMechDocumentId=null;
 return await importer.read(project.file,view,{throwOnError});
 }if(/\.mechstep\.json$/i.test(file.name)){setMechMode(true);await mechPanel.importFile(file);return;}if(mechMode)setMechMode(false);if(isDrawingFile(file)){await openDrawing(file);return drawingFile===file;}mechPanel?.clearDocument();activeMechDocumentId=null;return await importer.read(file,null,{throwOnError});}catch(error){setBusy(false);const msg=error?.message||String(error);notice(msg,true,{sticky:true});$('status').textContent=scene.parts.length?`Import failed (${msg}) · previous model retained`:`Import failed · ${msg}`;if(throwOnError)throw error;return false;}}
$('open').onclick=async()=>{
 if(!systemOpenPicker){$('file').click();return;}
 let handle;
 try{
  [handle]=await window.showOpenFilePicker({id:'step3-cad-open',multiple:false});
 }catch(error){
  if(error.name==='AbortError')return;
  if(error.name==='NotAllowedError'||error.name==='SecurityError'){$('file').click();return;}
  notice(error.message,true);
  return;
 }
 if(!handle)return;
 try{
  const file=await handle.getFile();
  const request=openFile(file,{throwOnError:true}),generation=projectOpenGeneration;
  if(!await request||generation!==projectOpenGeneration||!/\.step3$/i.test(file.name))return;
  const destination=await bindProjectFile(handle,file);
  if(generation===projectOpenGeneration){projectDestination=destination;refreshExport();}
 }catch(error){if(error.name!=='AbortError')notice(error.message||String(error),true,{sticky:true});}
};
$('file').onchange=()=>{openFile($('file').files[0]);$('file').value='';};$('cancel').onclick=()=>{importer.cancel();setBusy(false);notice('Import cancelled.');};
let sampleRequest;
async function sample(kind){
 sampleRequest?.abort();
 const request=new AbortController();
 sampleRequest=request;
 try{const names={sample:['sample.step','Inspection assembly.step'],cube:['cube.step','Calibration cube.step'],'benchmark-pin-array':['benchmark-pin-array.step','Pin array 1001 components.step'],gearbox:['gearbox.step','Turbine gearbox.step'],'gearbox-native':['gearbox.fcstd','Turbine gearbox.FCStd'],drawing:['engineering-sample.dxf','Engineering sample.dxf'],'drawing-pdf':['engineering-sample.pdf','Engineering sample.pdf']};const [path,name]=names[kind];const r=await fetch(`/fixtures/${path}`,{signal:request.signal});
 if(!r.ok)throw Error('Sample is unavailable.');
 const blob=await r.blob();
 if(request.signal.aborted)return;
 sampleRequest=null;
 await openFile(new File([blob],name));
 }catch(e){if(!request.signal.aborted)notice(e.message,true);}
 finally{if(sampleRequest===request)sampleRequest=null;}
}

document.querySelectorAll('[data-sample]').forEach(button=>button.onclick=()=>sample(button.dataset.sample));
const libraryFilters=document.querySelectorAll('[data-library-filter]');
for(const button of libraryFilters)button.onclick=()=>{
 const filter=button.dataset.libraryFilter;
 for(const control of libraryFilters)control.setAttribute('aria-pressed',String(control===button));
 for(const card of $('library').querySelectorAll('[data-sample]')){
  card.hidden=filter!=='all'&&filter!==(card.dataset.sampleType||'model');
 }
};
$('browse-samples').onclick=()=>{
 if($('library').hidden)$('library-toggle').click();
 $('library').querySelector('[data-library-filter][aria-pressed=true]').focus();
};
$('landing-open').onclick=()=>$('open').click();$('start-toggle').onclick=()=>{if(fileEditEnabled)setFileEditing(false);ecadWorkspace?.closeReview();leaveDrawing();closeLeft();closeRight();document.body.classList.add('landing');document.querySelectorAll('[data-requires-model]').forEach(button=>button.disabled=true);$('welcome').hidden=false;};$('return-model').onclick=()=>{document.body.classList.remove('landing');document.querySelectorAll('[data-requires-model]').forEach(button=>button.disabled=false);tree();$('welcome').hidden=true;};$('viewport').addEventListener('dragover',e=>e.preventDefault());$('viewport').addEventListener('drop',e=>{e.preventDefault();if(!loadBusy)openFile(e.dataTransfer.files[0]);});
$('search').oninput=()=>tree();$('selection-filter').onchange=()=>selectionMode($('selection-filter').value);document.querySelectorAll('[data-select]').forEach(button=>button.onclick=()=>selectionMode(button.dataset.select));$('assembly-toggle').onclick=()=>{const open=$('assembly').hidden;closeLeft();if(open){$('assembly').hidden=false;$('assembly-toggle').setAttribute('aria-pressed','true');tree();}};$('library-toggle').onclick=()=>{const open=$('library').hidden;closeLeft();if(open){$('library').hidden=false;$('library-toggle').setAttribute('aria-pressed','true');}};document.querySelectorAll('[data-close]').forEach(button=>button.onclick=()=>button.dataset.close==='left'?closeLeft():button.dataset.close==='explode'?closeExplode():closeRight());$('inspector-toggle').onclick=()=>rightPanel==='properties'?closeRight():showInspector('properties');$('gap-toggle').onclick=()=>rightPanel==='gap'?closeRight():showInspector('gap');$('explode-toggle').onclick=()=>{const open=$('explode-panel').hidden;closeRight();$('explode-panel').hidden=!open;syncExplode();syncRails();if(open)checkRemoval();};$('explode-reset').onclick=()=>setExplosion(0);document.addEventListener('pointerdown',event=>{if(!$('explode-panel').hidden&&!$('explode-panel').contains(event.target)&&!$('explode-toggle').contains(event.target))closeExplode();});
$('show-all').onclick=()=>{scene.parts.forEach(p=>p.mesh.visible=true);tree();interaction.version++;scene.invalidate();};$('deselect').onclick=()=>selectFeature(null);$('hide').onclick=()=>{if(selected){selected.mesh.visible=false;selectFeature(null);scene.invalidate();}};$('isolate').onclick=()=>{if(selected){scene.parts.forEach(p=>p.mesh.visible=p===selected);tree();scene.invalidate();}};$('invert-visibility').onclick=()=>{if(!scene.parts.length)return;const anyHidden=scene.parts.some(p=>!p.mesh.visible);if(anyHidden){scene.parts.forEach(p=>{p.mesh.visible=!p.mesh.visible;});if(selected&&!selected.mesh.visible)selectFeature(null);}else if(selected){selected.mesh.visible=false;selectFeature(null);}else{notice('Select a part or hide parts first to reverse visibility.');return;}interaction.version++;tree();scene.invalidate();};
function fitInspectionView(view){
 const left=$('library').hidden?$('assembly'):$('library');
 const right=$('inspector');
 scene.fit(view,{leftInset:left.offsetWidth,rightInset:right.offsetWidth});
}
$('fit').onclick=()=>{if(mechMode&&!scene.parts.length)fitMechView();else if(!scene.parts.length&&mechCurves?.children.length)fitMechCurves();else fitInspectionView();};$('view-home').onclick=()=>{fitInspectionView('iso');$('view-name').textContent='ISOMETRIC';};$('roll-left').onclick=()=>scene.rollView(Math.PI/2);
$('roll-right').onclick=()=>scene.rollView(-Math.PI/2);
$('remember-view').onclick=()=>{
 rememberedView=captureTransformCamera();
 $('restore-view').disabled=false;
 notice('Camera view remembered for this workspace.');
};
$('restore-view').onclick=()=>{if(rememberedView)restoreTransformCamera(rememberedView);};$('appearance').onclick=()=>{scene.setEdges(!scene.edgeVisible);$('mode-label').textContent=scene.edgeVisible?'SHADED WITH EDGES':'SHADED';$('appearance').setAttribute('aria-pressed',String(scene.edgeVisible));$('appearance').classList.toggle('active',scene.edgeVisible);};
$('explode-apply').onclick=()=>{if(!selected)return;const value=$('explode-direction').value;if(value==='auto')delete removalOverrides[selected.id];else removalOverrides[selected.id]=value.split(',').map(Number);checkRemoval(true);};
$('explode-recheck').onclick=()=>checkRemoval(true);
$('explode-cancel').onclick=()=>{resetRemoval();removalError='Removal analysis cancelled.';syncExplode();};
for(const [id,delta] of [['explode-prev',-1],['explode-next',1]])$(id).onclick=()=>{const count=visibleRemovalSteps(scene.disassembly).length;if(!count)return;const at=scene.explosion*count,next=delta>0?Math.floor(at+1e-9)+1:Math.ceil(at-1e-9)-1;setExplosion(Math.max(0,Math.min(count,next))/count);};
function applyExplosion(fraction){
 interaction.setMeasure(false);
 $('measure').classList.remove('active');
 $('measurement-panel').hidden=true;
 $('measure-label').hidden=true;
 scene.explode(fraction);
 syncRails();
 interaction.version++;
 syncExplode();
}
function setExplosion(fraction,key){
 const previous=scene.explosion;
 if(previous===fraction)return;
 applyExplosion(fraction);
 workspaceHistory.record({key,undo:()=>applyExplosion(previous),redo:()=>applyExplosion(fraction)});
}
$('explode').oninput=()=>setExplosion(Number($('explode').value)/100,'explode');
$('explode').onchange=()=>workspaceHistory.finish();
$('explode').onblur=()=>workspaceHistory.finish();
function syncSectionUI(){const controller=scene.sectionController();controller.sync();const percent=scene.sectionFraction*100;$('slice').min=Math.min(-50,Math.floor(percent/50)*50);$('slice').max=Math.max(150,Math.ceil(percent/50)*50);$('slice').value=percent;$('slice-value').textContent=`${scene.sectionAxis.toUpperCase()} · ${formatValue(controller.offset||0,'length')}`;if(document.activeElement!==$('slice-mm'))$('slice-mm').value=Number(fromCanonical(controller.offset||0,'length').toFixed(8));$('section-reference').value=controller.target?'object':'model';$('section-reference-name').textContent=controller.target?`Following ${controller.name||'selected object'} · local axes`:'Entire model · fixed axes';$('section-follow').disabled=!selected;$('show-plane').checked=scene.showSectionPlane;document.querySelectorAll('[data-axis]').forEach(button=>button.classList.toggle('active',button.dataset.axis===scene.sectionAxis));$('flip').classList.toggle('active',scene.sectionFlip);syncRails();}
function updateSection(){if(!scene.parts.length)return;scene.setSection(scene.sectionEnabled,scene.sectionAxis,Number($('slice').value)/100,scene.sectionFlip);syncSectionUI();interaction.version++;}
$('section').onclick=()=>{if(!scene.parts.length)return;const controller=scene.sectionController();if(scene.sectionEnabled&&rightPanel==='section'){scene.sectionEnabled=false;closeRight();}else{if(!scene.sectionEnabled&&selected)controller.setTarget(selected);scene.sectionEnabled=true;showInspector('section');}controller.sync();syncSectionUI();scene.invalidate();interaction.version++;};$('section-off').onclick=()=>{scene.setSection(false);closeRight();syncRails();};$('slice').oninput=updateSection;
function setSectionOffset(){if($('slice-mm').value==='')return;const value=toCanonical(Number($('slice-mm').value),'length');if(!Number.isFinite(value))return;scene.setSection(scene.sectionEnabled,scene.sectionAxis,scene.sectionController().offsetFraction(value),scene.sectionFlip);syncSectionUI();interaction.version++;}$('slice-mm').oninput=setSectionOffset;$('slice-mm').onchange=setSectionOffset;
document.querySelectorAll('[data-axis]').forEach(button=>button.onclick=()=>{scene.sectionController().setAxis(button.dataset.axis);syncSectionUI();scene.invalidate();interaction.version++;});function refreshSectionGeometry(){scene.setSection(scene.sectionEnabled,scene.sectionAxis,scene.sectionFraction,scene.sectionFlip);syncSectionUI();interaction.version++;}$('flip').onclick=()=>{scene.sectionFlip=!scene.sectionFlip;refreshSectionGeometry();};$('show-plane').onchange=()=>{scene.showSectionPlane=$('show-plane').checked;refreshSectionGeometry();};
function followSectionSelection(){if(!selected){notice('Select an object in the viewport or assembly list first.');$('section-reference').value=scene.sectionController().target?'object':'model';return;}scene.sectionController().setTarget(selected);syncSectionUI();scene.invalidate();interaction.version++;}
$('section-follow').onclick=followSectionSelection;$('section-reference').onchange=()=>{if($('section-reference').value==='object')followSectionSelection();else{scene.sectionController().setTarget(null);syncSectionUI();scene.invalidate();interaction.version++;}};

function setMeasure(enabled){if(!scene.parts.length)return;if(enabled){viewportAnnotations.setActive(false);closeExplode();$('explode').value=0;scene.explode(0);syncExplode();}interaction.setMeasure(enabled);$('measure').classList.toggle('active',enabled);$('measurement-panel').hidden=!enabled;$('measure-label').hidden=true;$('distance').textContent='Pick the first feature';if(enabled)showInspector('measurement');else if(rightPanel==='measurement')closeRight();syncRails();}
$('measure').onclick=()=>{if(drawingFile){drawingViewer.measure.toggle();return;}if(interaction.measuring&&rightPanel!=='measurement')showInspector('measurement');else setMeasure(!interaction.measuring);};$('measure-off').onclick=()=>setMeasure(false);$('measure-kind').onchange=()=>{interaction.setMeasureMode($('measure-kind').value);selectionMode(interaction.mode);$('measure-axis').hidden=interaction.measureMode!=='distance';$('measure-axis').previousElementSibling.hidden=interaction.measureMode!=='distance';$('measurement-help').textContent=({distance:'Pick two features. Hover after the first click to preview the dimension.',length:'Hover an edge to preview its length; click to pin.',area:'Hover a face to preview its area; click to pin.',volume:'Hover a component to preview its volume; click to pin.',thickness:'Pause over a face for a local normal thickness query; click to pin.',thinness:'Click a component face to search sampled wall thicknesses. This is not a certified global minimum.',curvature:'Pause over a surface to evaluate principal curvatures and radii; click to pin.','angle-features':'Pick two straight edges or two planar faces. Reference rays are drawn automatically.','angle-points':'Pick three points. The second point is the angle vertex.'})[interaction.measureMode];showMeasurement(null,[]);};$('measure-axis').onchange=()=>{interaction.axis=$('measure-axis').value;interaction.reset();showMeasurement(null,[]);};
$('gap-kind').onchange=()=>lastGap&&showGap(lastGap);$('bounds-check').onclick=()=>{if(importer.currentJob)importer.pollGap(importer.currentJob,importer.serial);else notice('Native BRep analysis requires the local geometry engine.',true);};$('gap-focus').onclick=()=>{const gap=selectedGap();if(!gap)return;setMeasure(false);scene.explode(0);syncExplode();scene.parts.forEach((part,i)=>part.mesh.visible=i===gap.a||i===gap.b);scene.fit();scene.showMeasurement(gap.pointA,gap.pointB);$('measure-label').textContent=`${formatValue(gap.distance,'length')} · native BRep minimum`;$('measure-label').hidden=false;tree();};
$('save-report').onclick=()=>{const report={application:'step1',file:currentModel?.name,engine:currentModel?.engine,sourceFormat:currentModel?.metadata?.sourceFormat,importWarnings:currentModel?.metadata?.warnings,units:'mm',origin:scene.origin,limits:importer.capabilities,components:scene.parts.map(p=>({id:p.id,name:p.name,stats:p.stats,assemblyPath:p.assemblyPath,material:p.cadMaterial,originalMaterial:p.originalMaterial,materialOverride:p.materialOverride,mass:partMass(p)})),assemblyMass:assemblyMass(scene.parts),measurement:interaction.result?{...interaction.result,anchors:interaction.anchors.map(a=>({kind:a.kind,id:a.id,part:a.part.id,point:a.point.map((v,i)=>v+scene.origin[i])}))}:null,minimumGap:lastGap,removalAnalysis:scene.disassembly,removalPreview:{fraction:scene.explosion,checkedSequenceOnly:scene.disassembly?.collisionChecked!==false},crossSection:scene._sectionPlane?.snapshot()||null,limitations:['Native BRep distances use the imported component solids. Zero distance does not quantify penetration.','Curved edge snaps use discretized CAD edge polylines; point and straight-edge snaps use native topology.','Mesh display is approximate. Positive-gap mode excludes touching component pairs.','Input cap is not a large-assembly performance qualification.','Thinness is a sampled minimum normal wall thickness, not a certified global minimum. Curvature is local to the projected CAD surface point.']};const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download=currentModel.name.replace(/\.[^.]+$/,'')+'-inspection.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
document.addEventListener('keydown',event=>{if(event.defaultPrevented||document.querySelector('dialog[open]'))return;if(event.key==='Escape'&&(viewportAnnotations.active||drawingViewer?.annotations.active)){event.preventDefault();(drawingFile?drawingViewer.annotations:viewportAnnotations).setActive(false);return;}if(['INPUT','SELECT','TEXTAREA'].includes(event.target.tagName))return;if(event.ctrlKey||event.metaKey){const key=event.key.toLowerCase();if(key==='o'){event.preventDefault();$('open').click();}
 if(key==='s'&&!drawingFile&&canSaveProject()&&!loadBusy){
  event.preventDefault();
  saveInspectionProject(event.shiftKey&&systemSavePicker?'save-as':projectDestination||systemSavePicker?'save':'download');
  return;
 }
 if(!drawingFile&&!loadBusy&&!event.altKey&&['z','y'].includes(key)){
  const direction=key==='y'||event.shiftKey?'redo':'undo';
  if(!$('workspace-'+direction).disabled){event.preventDefault();changeHistory(direction);}
 }return;}if(drawingFile){
   if(event.key==='Escape'){if(drawingViewer.measure.active)drawingViewer.measure.toggle(false);else leaveDrawing();}
   else if(event.key.toLowerCase()==='m')$('measure').click();
   return;}const actions={'1':()=>selectionMode('auto'),'2':()=>selectionMode('vertex'),'3':()=>selectionMode('edge'),'4':()=>selectionMode('face'),'5':()=>selectionMode('component'),'?':()=>openHelp(false),f:()=>$('fit').click(),a:()=>$('assembly-toggle').click(),m:()=>$('measure').click(),s:()=>$('section').click(),i:()=>$('isolate').click(),I:()=>$('invert-visibility').click(),h:()=>$('hide').click(),Escape:()=>{if(finishPanel?.active){finishPanel.reset(false);return;}if(mechanismPanel?.pickMode){mechanismPanel.cancelPick();return;}if(assemblyStudio?.drawing){assemblyStudio.setDrawing(false,{restore:true});return;}if(viewportSketch?.active()){drawRequested=false;viewportSketch.reset();syncMechToolbar();return;}closeExplode();setMeasure(false);selectFeature(null);}};actions[event.key]?.();});
function downloadBlob(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);}
function shaderParts(){return $('shader-scope').value==='all'?scene.parts:[selected].filter(Boolean);}
function shaderFields(finish){
 for(const field of ['roughness','metalness']){
  $(`shader-${field}`).value=finish[field];
  $(`shader-${field}-value`).textContent=Number(finish[field]).toFixed(2);
 }
}
function refreshShader(){
 const scope=$('shader-scope');
 scope.options[0].disabled=!selected;
 if(!selected)scope.value='all';
 const parts=shaderParts(),finish=parts[0]?.appearance;
 const uniform=finish&&parts.every(({appearance})=>appearance&&appearance.roughness===finish.roughness&&appearance.metalness===finish.metalness);
 shaderFields(uniform?finish:defaultAppearance);
 $('shader-preset').value=uniform?(Object.keys(finishes).find(key=>
  finishes[key].roughness===finish.roughness&&finishes[key].metalness===finish.metalness)??''):'';
}
function editAppearance(parts,transform,key){
 const before=parts.map(part=>[part,part.appearance??null]);
 const after=parts.map(part=>[part,transform(part)]);
 if(before.every(([,value],index)=>JSON.stringify(value)===JSON.stringify(after[index][1])))return;
 scene.setAppearances(after);
 const restore=states=>{
  scene.setAppearances(states);
  if(rightPanel==='color')refreshColor();
  if(rightPanel==='materials')refreshShader();
 };
 workspaceHistory.record({key,undo:()=>restore(before),redo:()=>restore(after)});
}
function applyAppearance(parts,change,key){
 editAppearance(parts,part=>withAppearance(part,change),key);
}
for(const [key,finish] of Object.entries(finishes))$('shader-preset').append(new Option(finish.label,key));
$('shader-preset').onchange=()=>{
 const finish=finishes[$('shader-preset').value];
 if(!finish)return;
 shaderFields(finish);
 applyAppearance(shaderParts(),{roughness:finish.roughness,metalness:finish.metalness});
};
for(const key of ['roughness','metalness'])$(`shader-${key}`).oninput=event=>{
 $('shader-preset').value='';
 const value=event.target.valueAsNumber;
 applyAppearance(shaderParts(),{[key]:value},key);
 $(`shader-${key}-value`).textContent=value.toFixed(2);
};
$('shader-scope').onchange=refreshShader;
$('shader-reset').onclick=()=>{editAppearance(shaderParts(),()=>null);refreshShader();};

function colorParts(){return $('color-scope').value==='all'?scene.parts:[selected].filter(Boolean);}
function refreshColor(keepHex=false){
 const scope=$('color-scope'),hex=$('color-hex');
 scope.options[0].disabled=!selected;
 if(!selected)scope.value='all';
 const parts=colorParts();
 const colors=new Set(parts.map(part=>part.appearance?.tint??'#'+part.color.getHexString()));
 const value=colors.values().next().value??'#91b5b9';
 $('shader-tint').value=value;
 if(!keepHex){
  hex.value=colors.size>1?'':value;
  hex.setCustomValidity('');
 }
 hex.placeholder=colors.size>1?'Mixed colors':'#RRGGBB';
 $('color-reset').disabled=!parts.some(part=>part.appearance?.tint);
 $('color-status').textContent=colors.size>1?'Mixed colors. Choose a color to apply it to this scope.':
  parts.some(part=>part.appearance?.tint)?'Custom color':'Imported color';
}
function openColor(scope=selected?'selected':'all'){
 viewportAnnotations.setActive(false);
 if(mechMode)setMechMode(false);
 $('color-scope').value=scope;
 showInspector('color');
 $('shader-tint').focus();
}
$('color-scope').onchange=()=>refreshColor();
$('shader-tint').oninput=event=>{applyAppearance(colorParts(),{tint:event.target.value},'color-picker');refreshColor();};
$('color-hex').oninput=event=>{
 const input=event.target,tint=input.value.trim().toLowerCase();
 const valid=/^#[\da-f]{6}$/.test(tint);
 input.setCustomValidity(valid?'':'Enter a color as #RRGGBB.');
 if(valid){applyAppearance(colorParts(),{tint},'color-hex');refreshColor(true);}
};
$('color-hex').onchange=event=>event.target.reportValidity();
$('color-reset').onclick=()=>{applyAppearance(colorParts(),{tint:null});refreshColor();};
for(const id of ['shader-roughness','shader-metalness','shader-tint','color-hex']){
 for(const type of ['change','blur'])$(id).addEventListener(type,()=>workspaceHistory.finish());
}
function refreshMass(){
 refreshShader();
 const total=assemblyMass(scene.parts),part=selected,entries=[['Assembly mass',total.known?`${fmt(total.massKg)} kg${total.complete?'':' · partial'}`:'Unknown'],['Known components',`${total.known} / ${scene.parts.length}`]];
 if(part){const mass=partMass(part);entries.unshift(['Component',part.name],['Material',mass.material||'Unknown'],['Density',mass.densityKgM3===null?'Unknown':fmt(mass.densityKgM3)+' kg/m³'],['Mass',mass.massKg===null?'Unknown':fmt(mass.massKg)+' kg'+(mass.estimated?' · mesh estimate':'')]);$('material-metadata').textContent=JSON.stringify(part.cadMaterial||{note:'No material metadata was retained by this importer.'},null,2);}
 else $('material-metadata').textContent='Select a component to inspect its original material metadata.';
 $('mass-summary').replaceChildren(definitionList(entries));$('material-scope').options[0].disabled=!part;if(!part)$('material-scope').value='all';
}
for(const [name,density] of materials){const option=new Option(name,density??'');$('material-preset').append(option);}
$('material-preset').onchange=()=>{const option=$('material-preset').selectedOptions[0];if(option.value){$('material-density').value=option.value;$('material-name').value=option.textContent.split(' · ')[0];}};
$('material-apply').onclick=async()=>{try{const parts=$('material-scope').value==='all'?scene.parts:[selected].filter(Boolean);if(!parts.length)throw Error('Select a component first.');const material={name:$('material-name').value,densityKgM3:Number($('material-density').value)};assignDensity([{stats:{}}],material);if(mechPanel.document&&parts.every(p=>p.objectId)){if(!await mechPanel.assignMaterial(parts,material))return;showInspector('materials');}else assignDensity(parts,material);refreshMass();notice(`Density assigned to ${parts.length} component(s).`);}catch(error){notice(error.message,true);}};
$('material-reset').onclick=async()=>{const parts=$('material-scope').value==='all'?scene.parts:[selected].filter(Boolean);if(mechPanel.document&&parts.length&&parts.every(p=>p.objectId)){if(!await mechPanel.assignMaterial(parts,null))return;showInspector('materials');}else for(const part of parts)delete part.materialOverride;refreshMass();};

const printTools=installPrintTools($('print-panel'),{scene,notice,download:downloadBlob,modelName:()=>currentModel?.name});
const sheetMetal=installSheetMetal($('sheet-metal-dialog'),{notice,download:downloadBlob,openFile});
$('print-tool').onclick=()=>rightPanel==='print'?closeRight():showInspector('print');
$('sheet-metal-tool').onclick=()=>sheetMetal.open();
$('material-toggle').onclick=()=>showInspector('materials');$('render-toggle').onclick=()=>showInspector('render');$('report').onclick=()=>showInspector('export');$('formats-open').onclick=()=>showInspector('formats');
let allowReplacingWorkspace=()=>!savingProject&&(!currentModel?.studio||!scene.parts.length||
 confirm('Replace the current design? Save a copy first if you need to keep your edits.'));
let pendingDesignName=null;
function canSaveProject(){
 return !!portableSource()||!!(currentModel?.studio&&scene.parts.length);
}
$('landing-new').onclick=()=>$('new-workspace').click();
$('quick-save').onclick=()=>{
 if(!canSaveProject()){showInspector('export');return;}
 saveInspectionProject(projectDestination||systemSavePicker?'save':'download');
};
const newProjectDialog=$('new-project-dialog');
const newProjectName=()=>$('new-project-name').value.trim()||'Untitled project';
$('new-workspace').onclick=()=>{
 $('new-project-native').hidden=!importer.capabilities.native;
 newProjectDialog.showModal();
 $('new-project-name').select();
};
$('new-project-inspection').onclick=()=>{
 newProjectDialog.close();
 $('open').click();
};
$('new-project-sheet').onclick=()=>{newProjectDialog.close();sheetMetal.open();};
function showCadEditRibbon(show){
 const ribbon=$('cad-edit-ribbon');
 if(ribbon)ribbon.hidden=!show;
}
async function startTemplateProject(templateId,tab='parts'){
 if(!allowReplacingWorkspace())return;
 const name=newProjectName();
 newProjectDialog.close();
 const tpl=buildProjectTemplate(templateId,name);
 await resetToDesignWorkspace(name);
 appendPartsToScene(scene,tpl.parts,{replace:true});
 loaded({name:tpl.name,native:false,studio:true,engine:'step3 CAD Assembly Studio'});
 showInspector('assembly-studio');
 assemblyStudio?.showTab(tab);
 inspectFeature({part:scene.parts[0],kind:'component'});
 fitInspectionView('iso');
}
$('new-project-part').onclick=()=>startTemplateProject('blank-part','parts');
$('new-project-assembly').onclick=()=>startTemplateProject('mcad-assembly','parts');
$('new-project-ecad-mcad').onclick=()=>startTemplateProject('ecad-mcad','ecad');
$('new-project-sim').onclick=()=>{
 if(!allowReplacingWorkspace())return;
 newProjectDialog.close();
 leaveDrawing();setMeasure(false);ecadWorkspace?.closeReview();
 $('mech-mode').click();
 if(typeof chromeMotion!=='undefined'&&chromeMotion?.loadPreset){
  chromeMotion.loadPreset('gear-train');
 }else{
  const tpl=buildProjectTemplate('gear-train',newProjectName());
  appendPartsToScene(scene,tpl.parts,{replace:true});
  loaded({name:tpl.name,native:false,engine:'step3 CAD Simulation'});
  fitInspectionView('iso');
 }
};
$('new-project-empty').onclick=async()=>{
 if(!allowReplacingWorkspace())return;
 if(!currentModel?.studio&&workspaceHistory.canUndo&&!confirm('Start an empty workspace and discard the current inspection edits?'))return;
 const name=newProjectName();
 newProjectDialog.close();
 await resetToDesignWorkspace(name);
 assemblyStudio.showTab('parts');
};
async function resetToDesignWorkspace(name){
 dfmReviewPanel?.resetResults();
 setMechMode(false);
 pendingDesignName=name;
 sampleRequest?.abort();
 await importer.cancel();
 setFileEditing(false);
 leaveDrawing();
 setMeasure(false);
 viewportAnnotations.reset();
 resetReview();
 ecadWorkspace?.closeReview();
 mechPanel.clearDocument();
 activeMechDocumentId=null;
 currentModel=null;
 assemblyStudio.clearExtractedProfile();
 projectDestination=null;
 selected=null;
 lastInspectionSnap=null;
 syncFaceActions(null);
 scene.reset();
 interaction.reset();
 workspaceHistory.clear();
 importer.currentJob=null;
 importer.currentMetadata=null;
 importer.gapResult=null;
 try{sessionStorage.removeItem('step-inspect-job');}catch{}
 document.body.classList.remove('landing');$('welcome').hidden=true;showCadEditRibbon(true);showInspector('assembly-studio');
 $('filename').textContent=name;
 $('inspection-view-name').value=name;
 $('return-model').hidden=true;
 $('report').disabled=true;
 $('status').textContent='Ready';
 $('selection').hidden=true;
 document.body.classList.remove('has-model');
 tree();
 syncEditAction();
 syncRails();
 scene.invalidate();
}
$('new-project-native').onclick=async()=>{
 if(!importer.capabilities.native)return;
 const name=newProjectName();
 newProjectDialog.close();
 setMechMode(true);
 mechPanel.$('name').value=name;
 await mechPanel.run(()=>mechPanel.action('new'));
};
function syncFaceActions(snap){
 const planar=canExtractFace(snap);
 $('face-actions').hidden=snap?.kind!=='face';
 $('face-dxf').hidden=$('face-new-project').hidden=!planar;
 if(!planar){$('face-fidelity').textContent='Select a planar face to extract a drawing or an editable profile.';return;}
 $('face-fidelity').textContent=snap.part.stats.exact
  ? 'Native lines and circular curves are retained in DXF. Other curves use samples.'
  : 'DXF uses the displayed face boundary in millimetres. Curves are approximated.';
}

function faceFromSelection(){
 if(!canExtractFace(lastInspectionSnap)||!scene.parts.includes(lastInspectionSnap.part))throw Error('Select a planar CAD face.');
 const snap=lastInspectionSnap;
 const name=(snap.part.name+' face '+(snap.face.id+1)).replace(/[^\p{L}\p{N} ._-]/gu,'_').slice(0,120);
 return {name,profile:extractFaceProfile(snap)};
}

async function startFaceProject(project){
 if(!allowReplacingWorkspace())return false;
 if((workspaceHistory.canUndo||savedReviewViews.length||viewportAnnotations.marks.length||assemblyStudio.extractedProject||activeMechDocumentId)&&
    !confirm('Open the face profile as a new project in this workspace? Save any unsaved changes first.'))return false;
 setMechMode(false);
 await resetToDesignWorkspace(project.name);
 currentModel={name:project.name,engine:'step3 CAD Face Profile',native:false,studio:true};
 const bounds=new THREE.Box3();
 const planeMap={
  XY:([u,v])=>[u,v,project.offset],XZ:([u,v])=>[u,-project.offset,v],YZ:([u,v])=>[project.offset,u,v],
 };
 for(const point of project.loops[0])bounds.expandByPoint(new THREE.Vector3(...planeMap[project.plane](point)));
 const center=bounds.getCenter(new THREE.Vector3()),radius=Math.max(1,bounds.getSize(new THREE.Vector3()).length()/2);
 const height=scene.canvas.clientHeight||1,width=scene.canvas.clientWidth||1;
 const drawer=$('inspector').offsetWidth+24,half=radius*1.2/Math.min(1,Math.max(width-drawer,120)/height);
 const shift=drawer*half/height;
 const normal=({XY:[0,0,1],XZ:[0,-1,0],YZ:[1,0,0]})[project.plane];
 const up=new THREE.Vector3(...(project.plane==='XY'?[0,1,0]:[0,0,1]));
 const back=new THREE.Vector3(...normal);
 scene.controls.target.copy(center).addScaledVector(up.clone().cross(back),shift);
 scene.camera.position.copy(scene.controls.target).addScaledVector(back,radius*4);
 scene.camera.up.copy(up);
 scene.syncOrbitUp();
 Object.assign(scene.camera,{top:half,bottom:-half,left:-half*width/height,right:half*width/height,near:.001,far:radius*20,zoom:1});
 scene.camera.updateProjectionMatrix();
 scene.controls.update();
 $('view-name').textContent=({XY:'TOP',XZ:'FRONT',YZ:'RIGHT'})[project.plane];
 $('status').textContent='Editable face profile';
 assemblyStudio.openExtractedProfile(project);
 scene.invalidate();
 return true;
}

$('face-dxf').onclick=()=>{
 try{
  const {name,profile}=faceFromSelection();
  downloadBlob(new Blob([faceProfileDxf(profile)],{type:'application/dxf'}),name+'.dxf');
  notice(profile.fidelity);
 }catch(error){notice(error.message,true);}
};
$('face-new-project').onclick=async()=>{
 try{
  const {name,profile}=faceFromSelection();
  if(await startFaceProject(faceProject(name,profile.loops)))notice('Created an editable profile in XY. Extrude to make a solid.');
 }catch(error){notice(error.message,true);}
};
let savedReviewViews=[], activeReviewView=null;

function resetReview(review){
 savedReviewViews=review?.views||[];
 activeReviewView=review?.active??null;
 $('review-name').value=savedReviewViews[activeReviewView]?.name||'View '+(savedReviewViews.length+1);
 syncReview();
}

function captureReviewView(name,annotations){
 return captureInspectionView(scene,{name,selected,filter:interaction.mode,native:currentModel?.native,annotations});
}

function restoreReviewView(view){
 interaction.clearHover();
 const {selected:part,unresolved}=applyInspectionView(scene,view,currentModel?.native);
 viewportAnnotations.reset(view.annotations);
 selectionMode(view.filter);
 inspectFeature(part?{kind:'component',part}:null);
 $('view-name').textContent='SAVED VIEW';
 $('mode-label').textContent=scene.edgeVisible?'SHADED WITH EDGES':'SHADED';
 $('appearance').setAttribute('aria-pressed',String(scene.edgeVisible));
 $('appearance').classList.toggle('active',scene.edgeVisible);
 interaction.version++;
 syncSectionUI();
 return unresolved;
}

function syncReview(){
 const count=savedReviewViews.length, portable=canSaveProject()&&!activeMechDocumentId;
 const list=$('review-list');
 list.replaceChildren(...savedReviewViews.map((view,index)=>new Option(view.name,String(index))));
 list.selectedIndex=activeReviewView??-1;
 $('review-prev').disabled=!count||activeReviewView===0;
 $('review-next').disabled=!count||activeReviewView===count-1;
 $('review-remove').disabled=activeReviewView===null;
 $('review-save-view').textContent=activeReviewView===null?'Save view':'Update view';
 $('review-save-view').prepend(icon('save'));
 $('review-download').disabled=!count;
 $('review-project').disabled=!count||!portable||savingProject;
 $('review-save-project').hidden=!(systemSavePicker||projectDestination);
 $('review-save-project').disabled=!count||!portable||savingProject;
 $('review-status').textContent=count
  ? (activeReviewView===null?count+' saved · new view':(activeReviewView+1)+' of '+count+' saved views')
  : 'Save this camera, section, and markup as a review view.';
 $('review-share-note').textContent=portable
  ? 'HTML includes images and labels. The .step3 file includes the model for interactive review.'
  : 'Create a design or open a STEP model to save an interactive .step3 review.';
}

function confirmLeavingMarkup(){
 const saved=savedReviewViews[activeReviewView]?.annotations||[];
 return JSON.stringify(viewportAnnotations.marks)===JSON.stringify(saved)||
  confirm('Leave this view without saving its latest markup?');
}

function browseReview(index){
 if(!savedReviewViews[index]||scene.explosion){syncReview();if(scene.explosion)notice('Collapse the exploded view to browse saved views.',true);return;}
 if(!confirmLeavingMarkup()){syncReview();return;}
 const view=savedReviewViews[index];
 activeReviewView=index;
 $('review-name').value=view.name;
 if(restoreReviewView(view))notice('Some saved component references could not be matched.',true);
 syncReview();
}

function saveReviewView(){
 if(!scene.parts.length||scene.explosion){notice('Open an assembled 3D model to save a review view.',true);return;}
 try{
  if(activeReviewView===null&&savedReviewViews.length>=MAX_REVIEW_VIEWS)throw Error('A review holds up to '+MAX_REVIEW_VIEWS+' saved views.');
  const name=$('review-name').value.trim()||'View '+(savedReviewViews.length+1);
  const wasAnnotating=viewportAnnotations.active;
  if(!viewportAnnotations.matches())viewportAnnotations.returnToView();
  const view=captureReviewView(name,viewportAnnotations.snapshot());
  viewportAnnotations.setActive(false);
  activeReviewView??=savedReviewViews.length;
  savedReviewViews[activeReviewView]=view;
  $('review-name').value=name;
  if(wasAnnotating||rightPanel!=='review')showInspector('review');
  else syncReview();
  notice('Saved '+name+'.');
 }catch(error){notice(error.message,true);}
}

function downloadVisualReview(){
 if(!savedReviewViews.length||scene.explosion){notice('Collapse the exploded view and save a review view.',true);return;}
 const before=captureReviewView('Current view');
 const feature=scene.selectedFeature, marks=viewportAnnotations.marks, pose=viewportAnnotations.pose;
 const annotating=viewportAnnotations.active, cleared=viewportAnnotations.cleared;
 try{
  interaction.clearHover();
  const pages=savedReviewViews.map(view=>{
   const {selected:part}=applyInspectionView(scene,view,currentModel?.native);
   scene.selectPart(part);
   viewportAnnotations.reset(view.annotations);
   scene.render();
   return {...view,image:reviewImage(viewportAnnotations.composite())};
  });
  const name=currentModel?.name||'CAD assembly';
  downloadBlob(reviewReport(name,pages),name.replace(/\.[^.]+$/,'')+'-review.html');
  notice('Downloaded the visual review with '+pages.length+' views.');
 }catch(error){notice(error.message,true);}
 finally{
  const {selected:part}=applyInspectionView(scene,before,currentModel?.native);
  scene.selectPart(part,feature);
  viewportAnnotations.reset(marks);
  viewportAnnotations.pose=pose;
  viewportAnnotations.cleared=cleared;
  viewportAnnotations.setActive(annotating);
  interaction.version++;
 }
}

$('review-toggle').onclick=()=>rightPanel==='review'?closeRight():showInspector('review');
$('review-save-view').onclick=$('annotation-save-review').onclick=saveReviewView;
$('review-new-view').onclick=()=>{
 if(!confirmLeavingMarkup())return;
 activeReviewView=null;
 viewportAnnotations.reset();
 $('review-name').value='View '+(savedReviewViews.length+1);
 syncReview();
 $('review-name').focus();
};
$('review-markup').onclick=()=>{if(!viewportAnnotations.active)$('annotate').click();};
$('review-list').onchange=()=>browseReview($('review-list').selectedIndex);
$('review-prev').onclick=()=>browseReview(activeReviewView===null?savedReviewViews.length-1:activeReviewView-1);
$('review-next').onclick=()=>browseReview(activeReviewView===null?0:activeReviewView+1);
$('review-remove').onclick=()=>{
 if(activeReviewView===null||!confirm('Remove this saved view from the review?'))return;
 savedReviewViews.splice(activeReviewView,1);
 activeReviewView=null;
 viewportAnnotations.reset();
 $('review-name').value='View '+(savedReviewViews.length+1);
 syncReview();
};
$('review-download').onclick=downloadVisualReview;
$('review-project').onclick=()=>saveInspectionProject('download');
$('review-save-project').onclick=()=>saveInspectionProject('save');
function portableSource(){
 const source=currentModel?.sourceFile;
 return source&&/\.st(e)?p$/i.test(source.name)&&source.size<=MAX_STEP_PROJECT_SOURCE?source:null;
}
async function saveInspectionProject(mode){
 if(savingProject)return;
 if(!canSaveProject())return;
 const source=portableSource();
 if(scene.explosion||activeMechDocumentId){notice('Return to the assembled STEP view before saving the inspection project.',true);return;}
 const model=currentModel;
 const baseName=model.name.replace(/[\\/:*?"<>|]/g,'_').slice(0,120);
 const name=projectDestination?.handle.name??(source?source.name.replace(/\.[^.]+$/,'.step3'):baseName+'.step3');
 savingProject=true;
 refreshExport();syncReview();
 try{
  if(!viewportAnnotations.matches())viewportAnnotations.returnToView();
  const view=captureReviewView($('inspection-view-name').value,viewportAnnotations.snapshot());
  if(savedReviewViews.length)view.review={views:[...savedReviewViews],active:activeReviewView};
  let payload=source;
  if(!source){
   const step=exportSceneToStep(scene,baseName,{includeHidden:true});
   view.studio=captureStudio(scene,model.name);
   validateStudio(view.studio);
   payload=new File([step],baseName+'.step');
  }
  const archive=()=>writeStepProject(payload,view);
  if(mode==='download'){
   downloadBlob(await archive(),name);
   notice('Downloaded '+name);
   return;
  }
  const inPlace=mode==='save'&&!!projectDestination;
  const destination=inPlace?projectDestination:await bindProjectFile(await pickProjectDestination(
   window.showSaveFilePicker.bind(window),name,projectDestination?.handle));
  if(!destination)throw Error('Choose a .step3 inspection project destination.');
  const saved=await saveProjectFile(destination,archive,{
   confirmPermission:inPlace,isCurrent:()=>currentModel===model&&!drawingFile,
  });
  if(currentModel===model)projectDestination=saved;
  notice(`Saved ${saved.handle.name}. Your drive client manages syncing.`);
 }catch(error){if(error.name!=='AbortError')notice(error.message||String(error),true,{sticky:true});}
 finally{savingProject=false;refreshExport();syncReview();}
}
$('export-step1').onclick=()=>saveInspectionProject('download');
$('save-project-file').onclick=()=>saveInspectionProject('save');
$('save-project-as').onclick=()=>saveInspectionProject('save-as');
function refreshExport(){
 syncRails();
 const portable=canSaveProject();
 const hasDestination=!!projectDestination,canSave=systemSavePicker||hasDestination;
 $('export-step1').disabled=!portable||savingProject;
 $('save-project-file').hidden=!canSave;
 $('save-project-file').disabled=!portable||savingProject;
 $('save-project-as').hidden=!systemSavePicker||!hasDestination;
 $('save-project-as').disabled=!portable||savingProject;
 $('project-storage').hidden=!canSave;
 $('project-storage').textContent=hasDestination
  ?`Saving to ${projectDestination.handle.name}. Save As selects a different file.`
  :'Choose a local, synced cloud, or mounted network folder in the system file picker.';
 $('inspection-view-name').disabled=!portable;
 $('step1-note').textContent=currentModel?.studio
  ? 'Saves editable mesh placements, colors and views with a faceted STEP copy. Sketch history and motion are excluded.'
  : portable?'Includes saved views and the original STEP file.':'Create a design or open a STEP file to save a project.';
 const formats=(importer.capabilities.formats||[]).filter(f=>f.export&&(currentModel?.metadata?.geometryKind!=='mesh'||f.kind==='mesh'));$('export-format').replaceChildren(...formats.map(f=>new Option(f.label,f.id)));$('export-cad').disabled=!importer.currentJob||!formats.length;}
$('export-blender').onclick=()=>{
 const button=$('export-blender');
 const filename=(currentModel?.name||'model').replace(/\.[^.]+$/,'')+'.glb';
 const origin=scene.origin.slice();
 const parts=scene.parts.map(p=>{
  const posAttr=p.geometry.getAttribute('position'),normAttr=p.geometry.getAttribute('normal'),colAttr=p.geometry.getAttribute('color');
  const effectiveColor=p.appearance?.tint?new THREE.Color(p.appearance.tint):(p.color||p.material?.color||new THREE.Color(0x91b5b9));
  const useFaceColors=Boolean(p.hasFaceColors&&!p.appearance?.tint&&colAttr);
  return {
   name:p.name,
   visible:p.mesh.visible,
   positions:posAttr.array,
   normals:normAttr?.array||null,
   colors:useFaceColors?colAttr.array:null,
   vertexColors:useFaceColors,
   index:p.geometry.index.array,
   offset:[p.mesh.position.x,p.mesh.position.y,p.mesh.position.z],
   colorRgb:[effectiveColor.r,effectiveColor.g,effectiveColor.b],
   metalness:p.appearance?.metalness??p.material?.metalness,
   roughness:p.appearance?.roughness??p.material?.roughness,
   transparent:Boolean(p.material?.transparent),
   opacity:p.material?.opacity,
   materialName:p.cadMaterial?.name||p.materialOverride?.name||null,
   densityKgM3:p.materialOverride?.density??p.cadMaterial?.density??null,
   appearanceName:p.appearance?.preset||null,
  };
 });
 button.disabled=true;
 requestAnimationFrame(()=>setTimeout(()=>{
  try{
   const data=exportBlenderGlb(parts,origin,{sceneName:(currentModel?.name||'step3_CAD_Assembly').replace(/\.[^.]+$/,'')});
   downloadBlob(new Blob([data],{type:'model/gltf-binary'}),filename);
   notice(`Exported ${filename} for Blender (PBR colors & materials, mm → m scale).`);
  }catch(error){notice(error.message,true,{sticky:true});}
  finally{button.disabled=false;}
 },0));
};
$('export-3mf').onclick=()=>{
 const button=$('export-3mf');
 const filename=(currentModel?.name||'model').replace(/\.[^.]+$/,'')+'.3mf';
 const origin=scene.origin.slice();
 const parts=scene.parts.map(({name,geometry})=>({
  name,positions:geometry.getAttribute('position').array,index:geometry.index.array,
 }));
 button.disabled=true;
 requestAnimationFrame(()=>setTimeout(()=>{
  try{
   const data=exportPrint3mf(parts,origin);
   downloadBlob(new Blob([data],{type:'model/3mf'}),filename);
  }catch(error){notice(error.message,true);}
  finally{button.disabled=false;}
 },0));
};
$('export-cad').onclick=async()=>{const button=$('export-cad');button.disabled=true;try{const format=$('export-format').value,response=await fetch(`/api/jobs/${importer.currentJob}/export`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({format})});if(!response.ok){const data=await response.json();throw Error(data.error||'Geometry export failed.');}downloadBlob(await response.blob(),currentModel.name.replace(/\.[^.]+$/,'')+'.'+format);}catch(error){notice(error.message,true);}finally{button.disabled=false;}};
function viewImage(){scene.render();return viewportAnnotations.image();}
$('export-png').onclick=()=>{const a=document.createElement('a');a.href=viewImage();a.download='step3-cad-view.png';a.click();};
$('export-pdf').onclick=async()=>{const button=$('export-pdf');button.disabled=true;try{const response=await fetch('/api/documents/pdf',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({image:viewImage(),name:currentModel?.name||'step3 CAD view'})});if(!response.ok){const error=await response.json();throw Error(error.error||'PDF export failed.');}downloadBlob(await response.blob(),'step3-cad-view.pdf');}catch(error){notice(error.message,true);}finally{button.disabled=false;}};
const drawingAnnotationToolbar=$('annotation-toolbar').cloneNode(true);
drawingAnnotationToolbar.id='drawing-annotation-toolbar';
drawingAnnotationToolbar.querySelector('#annotation-save-review').remove();
drawingViewer=new DrawingViewer($('drawing-workspace'),{
 tools:$('drawing-tools'),annotationToolbar:drawingAnnotationToolbar,
 annotationButton:$('drawing-annotate'),notice:message=>notice(message,true)
});
renderPanel=new RenderPanel($('render-panel'),scene,{notice:message=>notice(message,true),jobId:()=>importer.currentJob});
async function openDrawing(file,{linked=false}={}){
 try{await drawingViewer.open(file);}catch(error){leaveDrawing();throw error;}
 if(drawingViewer.file!==file)return;
 linkedDrawing=linked;fileEditEnabled=false;viewportAnnotations.setActive(false);drawingFile=file;closeLeft();closeRight();setMeasure(false);$('welcome').hidden=true;$('drawing-workspace').hidden=false;$('drawing-ribbon').hidden=false;syncEditAction();document.body.classList.remove('landing');document.body.classList.add('drawing-active');$('filename').textContent=file.name;$('report').disabled=true;document.querySelectorAll('[data-requires-model]').forEach(button=>button.disabled=true);$('measure').disabled=false;$('status').textContent='2D drawing · '+file.name;}
function leaveDrawing(){if(!drawingFile)return;linkedDrawing=false;fileEditEnabled=false;drawingViewer.close();drawingFile=null;document.body.classList.remove('drawing-active');$('drawing-workspace').hidden=true;$('drawing-ribbon').hidden=true;syncEditAction();$('filename').textContent=currentModel?.name||'New workspace';$('report').disabled=!scene.parts.length;document.querySelectorAll('[data-requires-model]').forEach(button=>button.disabled=!scene.parts.length);if(!scene.parts.length&&!mechCurves?.children.length){$('welcome').hidden=false;document.body.classList.add('landing');$('status').textContent='Ready';}else if(scene.parts.length)showSummary();else $('status').textContent='Equation curves';}
let linkedDrawing=false, fileEditEnabled=false;
function canEditMotion(){
 return importer.capabilities.browserExtension&&scene.parts.length>0&&currentModel?.metadata?.sourceFormat!=='stl';
}
function canEditSolid(){
 return !importer.capabilities.browserExtension&&importer.capabilities.native&&Boolean(mechPanel?.document||
  (importer.currentJob&&currentModel?.native&&currentModel.metadata?.geometryKind!=='mesh'));
}
function syncEditAction(){
 const showingTools=fileEditEnabled&&!drawingFile;
 const solid=canEditSolid();
 const button=$('edit-open-file');
 button.hidden=!(drawingFile||scene.parts.length||solid);
 button.disabled=loadBusy;
 button.setAttribute('aria-pressed',String(fileEditEnabled));
 $('inspect-mode').setAttribute('aria-pressed',String(!fileEditEnabled&&!mechMode&&!['mech','ecad'].includes(rightPanel)));
 button.title=fileEditEnabled?'Exit editing tools':drawingFile?'Enable drawing editing tools':'Enable editing tools';
 $('file-edit-tools').hidden=!showingTools;
 $('file-edit-model').hidden=!solid&&!scene.parts.length;
 $('file-edit-edge').hidden=!solid;
 $('file-edit-motion').hidden=!(solid||canEditMotion());
 $('file-edit-appearance').hidden=$('file-edit-color').hidden=!scene.parts.length;
 $('quick-color').hidden=showingTools;
 $('edit-drawing-source').hidden=!(fileEditEnabled&&drawingFile&&linkedDrawing);
 document.body.classList.toggle('file-edit-active',Boolean(showingTools));
 const annotate=$('annotate');
 if(showingTools&&annotate.parentElement!==$('file-edit-tools'))$('file-edit-tools').append(annotate);
 if(!showingTools&&annotate.previousElementSibling!==$('appearance'))$('appearance').after(annotate);
 $('document-mode').hidden=!(importer.capabilities.browserExtension&&!drawingFile&&scene.parts.length);
}
function setFileEditing(enabled){
 if(enabled&&(loadBusy||$('edit-open-file').hidden))return;
 fileEditEnabled=enabled;
 if(drawingFile){
  if(drawingViewer.annotations.active!==enabled)$('drawing-annotate').click();
 }else if(enabled){
  showCadEditRibbon(true);
 }else{
  viewportAnnotations.setActive(false);
  if(mechMode)setMechMode(false);
  if(['mech','materials','color','assembly-studio'].includes(rightPanel))closeRight();
  showCadEditRibbon(false);
 }
 syncEditAction();
}
async function openSolidEditing(tab){
 if(!canEditSolid()||mechPanel.busy)return;
 viewportAnnotations.setActive(false);
 setMechMode(true);
 if(!mechPanel.document){
  mechPanel.$('name').value=currentModel.name.replace(/\.[^.]+$/,'');
  if(!await mechPanel.run(()=>mechPanel.action('edit-current')))return;
 }
 mechPanel.tab(tab);
}
$('edit-open-file').onclick=()=>setFileEditing(!fileEditEnabled);
$('edit-drawing-source').onclick=()=>openSolidEditing('drawing');
$('file-edit-model').onclick=()=>canEditSolid()?openSolidEditing('sketch'):$('cad-sketch').click();
$('file-edit-edge').onclick=()=>openSolidEditing('finish');
$('file-edit-motion').onclick=()=>{
 viewportAnnotations.setActive(false);
 if(importer.capabilities.browserExtension)$('mech-mode').click();
 else return openSolidEditing('motion');
};
$('file-edit-color').onclick=$('quick-color').onclick=()=>openColor();
$('shader-open-color').onclick=()=>openColor($('shader-scope').value);
$('file-edit-appearance').onclick=()=>{
 viewportAnnotations.setActive(false);
 if(mechMode)setMechMode(false);
 showInspector('materials');
};
$('return-3d').onclick=()=>{
 const reopen=linkedDrawing&&mechMode;
 linkedDrawing=false;
 leaveDrawing();
 if(reopen)showInspector('mech');
};
function setMechMode(enabled){interaction.clearHover();mechMode=enabled;document.body.classList.toggle('mech-mode',enabled);$('mech-mode').setAttribute('aria-pressed',String(enabled));$('inspect-mode').setAttribute('aria-pressed',String(!fileEditEnabled&&!enabled));$('mech-brand-prefix').hidden=!enabled;$('brand-suffix').hidden=enabled;$('start-toggle').setAttribute('aria-label',enabled?'mech Step start page':'step3 CAD start page');if(enabled){leaveDrawing();setMeasure(false);document.body.classList.remove('landing');$('welcome').hidden=true;showInspector('mech');if(mechCurves)mechCurves.visible=true;}else{drawRequested=false;mechPanel?.close();mechManipulator?.detach();if(rightPanel==='mech')closeRight();if(!scene.parts.length&&!mechCurves?.children.length){document.body.classList.add('landing');$('welcome').hidden=false;}}syncMechToolbar();scene.invalidate();}
function fitMechView(){if(!scene.root.children.length)return;const box=new THREE.Box3().setFromObject(scene.root);if(box.isEmpty())return;const center=box.getCenter(new THREE.Vector3()),size=box.getSize(new THREE.Vector3()),radius=Math.max(size.length()/2,1),width=scene.canvas.clientWidth,height=scene.canvas.clientHeight,aspect=width/height,drawer=mechMode&&!$('inspector').hidden?$('inspector').getBoundingClientRect().width:0,available=Math.max(140,width-drawer-36),half=radius*1.15/Math.min(available/height,1);scene.center.copy(center);scene.size.copy(size);scene.radius=radius;scene.camera.up.set(0,0,1);scene.syncOrbitUp();const direction=new THREE.Vector3(1,-1,.8).normalize();scene.controls.target.copy(center);scene.camera.position.copy(center).addScaledVector(direction,radius*4);scene.controls.update();scene.camera.updateMatrixWorld();const shift=new THREE.Vector3().setFromMatrixColumn(scene.camera.matrixWorld,0).multiplyScalar(drawer*half/height);scene.controls.target.add(shift);scene.camera.position.add(shift);Object.assign(scene.camera,{top:half,bottom:-half,left:-half*aspect,right:half*aspect,near:.001,far:radius*10+shift.length()+1,zoom:1});scene.camera.updateProjectionMatrix();scene.controls.update();scene.invalidate();}
function fitMechCurves(){if(mechCurves?.children.length)fitMechView();}

let hoveredMechCurve=null;
function pickMechCurve([x,y]){
 if(!mechMode||!mechCurves?.visible||!mechCurves.children.length)return null;
 const rect=scene.canvas.getBoundingClientRect();
 if(!rect.width||!rect.height)return null;
 scene.raycaster.setFromCamera(new THREE.Vector2(x*2/rect.width-1,1-y*2/rect.height),scene.camera);
 scene.raycaster.params.Line.threshold=scene.worldPerPixel()*5;
 return scene.raycaster.intersectObjects(mechCurves.children,false)[0]?.object||null;
}
function curveColor(line){
 return line===hoveredMechCurve?0xffb323:line.userData.objectId===mechPanel?.selected?0x59baff:0x348fbe;
}
function hoverMechCurve(cursor){
 const next=cursor?pickMechCurve(cursor):null;
 if(next===hoveredMechCurve)return;
 const previous=hoveredMechCurve;
 hoveredMechCurve=next;
 previous?.material.color.setHex(curveColor(previous));
 next?.material.color.setHex(curveColor(next));
 scene.invalidate();
}
function drawMechCurves(document){hoverMechCurve(null);if(mechCurves?.parent){scene.clear(mechCurves);mechCurves.removeFromParent();}mechCurves=new THREE.Group();for(const object of document.objects||[])if(object.kind==='curve'&&object.points?.length){const points=object.points.map(p=>new THREE.Vector3(...p.map((v,i)=>v-scene.origin[i]))),line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineBasicMaterial({color:0x348fbe}));line.userData.objectId=object.id;mechCurves.add(line);}scene.root.add(mechCurves);if(!scene.parts.length)fitMechCurves();scene.invalidate();}
function mechObjectPart(id){const solid=scene.parts.find(p=>p.objectId===id);if(solid)return solid;const curve=mechCurves?.children.find(line=>line.userData.objectId===id);return curve?{objectId:id,name:mechPanel.objects.find(o=>o.id===id)?.name||'Curve',mesh:curve}:null;}
function syncMechToolbar(){
 $('mech-viewport-tools').hidden=!mechMode||(mechPanel?.opened&&mechPanel.activeTab==='motion');
 if(!mechPanel||!viewportSketch)return;
 $('mech-plane').value=mechPanel.editor.plane;
 $('mech-draw').setAttribute('aria-pressed',String(viewportSketch.active()));
 const canTransform=!['motion','finish'].includes(mechPanel.activeTab)&&!!mechObjectPart(mechPanel.selected)&&!viewportSketch.active();
 for(const [button,mode] of [['mech-move','translate'],['mech-rotate','rotate']]){
  $(button).disabled=!canTransform;
  $(button).setAttribute('aria-pressed',String(canTransform&&!!mechManipulator.part&&handleMode===mode));
 }
 interaction.setCursor();
 viewportSketch.redraw();
}
function selectMechObject(id){
 const part=scene.parts.find(p=>p.objectId===id),handlePart=mechObjectPart(id);
 selected=part||null;scene.selectPart(selected);
 if(handlePart&&!['motion','finish'].includes(mechPanel.activeTab)&&!(drawRequested&&mechPanel.opened&&mechPanel.activeTab==='sketch'))mechManipulator.attach(handlePart,handleMode);
 else mechManipulator.detach();
 for(const line of mechCurves?.children||[])line.material.color.setHex(curveColor(line));
 syncMechToolbar();scene.invalidate();tree({revealSelection:true});
}

let transformCamera=null, rememberedView=null, sketchCamera=null, assemblyHandleMode=null;
function captureTransformCamera(){
 const {camera,controls,origin}=scene;
 return {origin:[...origin],position:camera.position.clone(),target:controls.target.clone(),up:camera.up.clone(),
  top:camera.top,bottom:camera.bottom,zoom:camera.zoom,label:$('view-name').textContent};
}
function restoreTransformCamera(view){
 const {camera,controls}=scene;
 const offset=new THREE.Vector3(...view.origin.map((value,index)=>value-scene.origin[index]));
 camera.position.copy(view.position).add(offset);
 controls.target.copy(view.target).add(offset);
 camera.up.copy(view.up);
 scene.syncOrbitUp();
 const {top,bottom,zoom}=view;
 const halfWidth=(top-bottom)*scene.canvas.clientWidth/Math.max(1,scene.canvas.clientHeight)/2;
 Object.assign(camera,{top,bottom,left:-halfWidth,right:halfWidth,zoom});
 camera.updateProjectionMatrix();
 controls.update();
 scene.updateDepth();
 $('view-name').textContent=view.label;
 scene.invalidate();
}
mechManipulator=new MechManipulator(scene,{
 entry:$('mech-transform-entry'),
 onCommit:async operation=>{
  if(rightPanel==='assembly-studio'&&assemblyHandleMode&&selected){
   const origin=new THREE.Vector3(...operation.origin.map((value,index)=>value-scene.origin[index]));
   const rotation=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...operation.axis),THREE.MathUtils.degToRad(operation.angle));
   const position=selected.mesh.position.clone().sub(origin).applyQuaternion(rotation).add(origin).add(new THREE.Vector3(...operation.translation));
   commitAssemblyPlacement(selected,position,rotation.multiply(selected.mesh.quaternion));
   return;
  }
  if(mechPanel.busy)return;
  mechManipulator.detach();
  syncMechToolbar();
  mechPanel.$('feature').value='';
  transformCamera=captureTransformCamera();
  try{
   const applied=await mechPanel.transform(operation);
   if(!applied&&mechMode&&mechPanel.selected===operation.id)selectMechObject(operation.id);
  }finally{
   transformCamera=null;
  }
 },
 onDrag:active=>{
  interaction.version++;
  if(active){
   interaction.down=null;
   interaction.clearHover();
  }
 }
});
mechPanel=new MechPanel($('mech-panel'),$('mech-sketch-host'),{notice,loadSaved:!embedded,sourceJob:()=>importer.currentJob,sourceMaterials:()=>Object.fromEntries(scene.parts.filter(p=>p.materialOverride).map(p=>[String(p.id),p.materialOverride])),onSelect:selectMechObject,
 onDrawing:async path=>{
  const response=await fetch(path);
  if(!response.ok)throw Error((await response.json()).error||'The linked sheet is unavailable.');
  await openDrawing(new File([await response.blob()],'Linked drawing.pdf',{type:'application/pdf'}),{linked:true});
 },
 onSketchChange:()=>{viewportSketch?.reset();syncMechToolbar();},
 onTab:tab=>{
  if(tab&&tab!=='sketch'){drawRequested=false;viewportSketch?.reset();}
  if(tab==='motion'&&mechMode&&mechPanel?.opened){
   mechManipulator.detach();interaction.clearHover();mechanismPanel?.attach();
  }else mechanismPanel?.detach();
  const finishing=tab==='finish'&&mechMode&&!!mechPanel?.opened;
  if(finishing)mechManipulator.detach();
  finishPanel?.activate(finishing);
  syncMechToolbar();
 },
 onGizmo:(mode,id)=>{const part=mechObjectPart(id);if(mode&&part){handleMode=mode;mechManipulator.attach(part,mode);}else mechManipulator.detach();syncMechToolbar();},onLoad:async result=>{
 mechanismPanel?.detach();
 if(result.geometryUnchanged&&activeMechDocumentId===result.document.id){
  mechanismPanel.refresh();if(mechPanel.opened&&mechPanel.activeTab==='motion')mechanismPanel.attach();return;
 }
 const sameDocument=activeMechDocumentId===result.document.id;
 const cameraBefore=transformCamera||(sameDocument?captureTransformCamera():null);
 const assemblyWasOpen=sameDocument&&!$('assembly').hidden;
 const savedCamera=sameDocument?rememberedView:null;
 const sameDocumentReview=sameDocument?{views:savedReviewViews,active:activeReviewView}:null;
 const sectionState=scene.sectionEnabled&&sameDocument?scene.sectionController().snapshot():null;activeMechDocumentId=result.document.id;mechManipulator.detach();await importer.cancel();if(result.job){importer.active=new AbortController();await importer.loadJob(result.job,result.document.name+'.brep',importer.serial);}else{scene.reset();importer.currentJob=null;try{sessionStorage.removeItem('step-inspect-job');}catch{}currentModel={name:result.document.name+'.mechstep.json',native:true,engine:'mech Step / FreeCAD'};$('filename').textContent=result.document.name;document.querySelectorAll('[data-requires-model]').forEach(button=>button.disabled=true);$('report').disabled=true;$('status').textContent=result.document.objects.length+' modeling objects';$('welcome').hidden=true;document.body.classList.remove('landing');}
 syncEditAction();drawMechCurves(result.document);if(sectionState){scene.sectionController().restore(sectionState);syncSectionUI();}mechanismPanel?.refresh();showInspector('mech');if(mechPanel.selected)selectMechObject(mechPanel.selected);if(!result.job&&mechCurves.children.length)$('fit').disabled=false;if(cameraBefore)restoreTransformCamera(cameraBefore);else fitMechView();if(savedCamera){rememberedView=savedCamera;$('restore-view').disabled=false;}if(sameDocumentReview)resetReview(sameDocumentReview);if(assemblyWasOpen)$('assembly-toggle').click();syncMechToolbar();
}});
let motionPickMode;
mechanismPanel=new MechanismPanel(mechPanel.root.querySelector('[data-page=motion]'),$('viewport'),scene,mechPanel,{
 onPose:()=>{interaction.version++;scene.updateDepth();scene.invalidate();},
 onPick:kind=>{
  if(!kind){if(motionPickMode)interaction.setMode(motionPickMode);motionPickMode=null;return;}
  motionPickMode=interaction.mode;
  interaction.setMode({body:'component',parent:'component',axis:'edge',origin:'vertex'}[kind]);
 }
});
scene.onRender=()=>{mechanismPanel.render();viewportAnnotations.render();};
let finishSelection;
finishPanel=new EdgeFinishPanel(mechPanel.root.querySelector('[data-page=finish]'),scene,mechPanel,pick=>{
 if(pick){
  finishSelection??=interaction.mode;
  selectionMode('edge');
 }else if(finishSelection){
  selectionMode(finishSelection);
  finishSelection=null;
 }
});
viewportSketch=new ViewportSketch(scene,THREE,mechPanel.editor,{
 active:()=>mechMode&&drawRequested&&mechPanel.opened&&mechPanel.activeTab==='sketch'&&!mechPanel.busy,
 snap:()=>$('mech-snap').checked,
 onChange:count=>{$('mech-finish').hidden=!viewportSketch?.active()||mechPanel.editor.kind!=='polygon';$('mech-finish').disabled=count<3;}
});
interaction.viewportSketch=viewportSketch;
$('mech-draw').onclick=()=>{
 if(rightPanel!=='mech')showInspector('mech');
 const enable=!viewportSketch.active();
 if(enable){setMeasure(false);showInspector('mech');mechPanel.tab('sketch');mechManipulator.detach();interaction.clearHover();}
 drawRequested=enable;
 viewportSketch.reset();
 if(!enable&&mechPanel.selected)selectMechObject(mechPanel.selected);
 syncMechToolbar();
};
$('mech-plane').onchange=()=>{
 const plane=$('mech-plane').value;
 if(rightPanel!=='mech')showInspector('mech');
 mechPanel.tab('sketch');
 mechPanel.$('plane').value=plane;
 mechPanel.$('plane').onchange();
 drawRequested=true;
 mechManipulator.detach();
 interaction.clearHover();
 syncMechToolbar();
};
$('mech-normal').onclick=()=>{
 const plane=mechPanel.editor.plane;
 scene.orient({XY:[0,0,1],XZ:[0,-1,0],YZ:[1,0,0]}[plane]);
 $('view-name').textContent={XY:'TOP',XZ:'FRONT',YZ:'RIGHT'}[plane];
};
$('mech-finish').onclick=()=>{if(!viewportSketch.finish())notice('Draw at least three corners enclosing an area.',true);};
for(const [tool,tab] of [['mech-part','solid'],['mech-equation','equation']])$(tool).onclick=()=>{
 showInspector('mech');mechPanel.$('feature').value='';mechPanel.tab(tab);
 if(tab==='solid'){mechPanel.$('solid-kind').value='box';mechPanel.$('solid-kind').onchange();}
 mechPanel.$('object-name').value=tab==='solid'?'Part':'Equation';
};
for(const [tool,mode] of [['mech-move','translate'],['mech-rotate','rotate']])$(tool).onclick=()=>{
 if(['motion','finish'].includes(mechPanel.activeTab)||!mechObjectPart(mechPanel.selected))return;
 drawRequested=false;handleMode=mode;selectMechObject(mechPanel.selected);
};
$('canvas').addEventListener('lostpointercapture',event=>{const sketch=interaction.viewportSketch;if(sketch?.pointer===event.pointerId){sketch.cancelPointer();sketch.redraw();}});
$('mech-mode').onclick=()=>setMechMode(true);$('inspect-mode').onclick=()=>{if(fileEditEnabled)setFileEditing(false);ecadWorkspace?.closeReview();closeRight();setMechMode(false);};
ecadWorkspace=new EcadWorkspace({scene,importer,notice,busy:setBusy,selected:()=>selected,select:part=>selectFeature({part,kind:'component',id:part.id}),prepare:()=>{leaveDrawing();if(mechMode)setMechMode(false);},closePanels:()=>{closeLeft();closeRight();closeExplode();},openPanel:()=>showInspector('ecad')});
function closeAssemblyTools(){
 assemblyStudio?.close();
 if(assemblyHandleMode){
  assemblyHandleMode=null;
  mechManipulator.detach();
 }
}
function syncAssemblySelection(){
 assemblyStudio.syncSelection();
 const part=selected?.mesh.visible&&!scene.explosion?selected:null;
 if(assemblyHandleMode&&part)mechManipulator.attach(part,assemblyHandleMode,{single:true});
 else if(mechManipulator.part&&!mechMode)mechManipulator.detach();
 for(const [key,mode] of [['move-handle','translate'],['rotate-handle','rotate']]){
  assemblyStudio.$(key).setAttribute('aria-pressed',String(!!part&&assemblyHandleMode===mode));
 }
}
function commitAssemblyPlacement(part,position,rotation){
 if(!position.toArray().every(Number.isFinite)||!rotation.toArray().every(Number.isFinite)){notice('Enter finite placement values.',true);return false;}
 if(scene.explosion){notice('Collapse the exploded view before editing placement.',true);return false;}
 const mesh=part.mesh,before={position:mesh.position.clone(),rotation:mesh.quaternion.clone()};
 const apply=({position,rotation})=>{
  dfmReviewPanel?.resetResults();
  mesh.position.copy(position);mesh.quaternion.copy(rotation);mesh.updateMatrixWorld(true);
  scene.disassembly=null;
  scene.redrawSelectedFeature();
  scene.box.setFromObject(scene.root);
  scene.box.getCenter(scene.center);scene.box.getSize(scene.size);
  scene.radius=Math.max(scene.size.length()/2,.001);
  scene.updateDepth();scene.invalidate();interaction.version++;
  if(rightPanel==='assembly-studio')syncAssemblySelection();
 };
 const after={position,rotation};
 apply(after);
 workspaceHistory.record({undo:()=>apply(before),redo:()=>apply(after)});
 return true;
}
assemblyStudio=new AssemblyStudioPanel($('assembly-studio-panel'),{
 scene,importer,notice,
 getSelected:()=>selected,
 selectPart:part=>inspectFeature(part&&{part,kind:'component',id:part.id}),
 download:downloadBlob,
 onSketchMode:(active,restore)=>{
  if(active){
   sketchCamera=captureTransformCamera();
   assemblyHandleMode=null;
   mechManipulator.detach();
   interaction.clearHover();
   interaction.viewportSketch=assemblyStudio.sketch;
   $('view-name').textContent=({XY:'TOP',XZ:'FRONT',YZ:'RIGHT'})[assemblyStudio.$('plane').value];
  }else{
   interaction.viewportSketch=viewportSketch;
   if(restore&&sketchCamera)restoreTransformCamera(sketchCamera);
   sketchCamera=null;
  }
  interaction.setCursor();
 },
 onHandleMode:mode=>{
  if(!selected?.mesh.visible||scene.explosion){notice('Select a visible part in the assembled view.',true);return;}
  assemblyHandleMode=assemblyHandleMode===mode?null:mode;
  syncAssemblySelection();
 },
 onPlacement:commitAssemblyPlacement,
 canRename:()=>!!currentModel?.studio,
 rename:(part,name)=>{
  if(!currentModel?.studio||!part||name===part.name)return;
  const previous=part.name;
  const apply=value=>{
   part.name=value;
   tree();
   if(selected===part)inspectFeature({part,kind:'component',id:part.id});
   assemblyStudio.syncSelection();
  };
  apply(name);
  workspaceHistory.record({undo:()=>apply(previous),redo:()=>apply(name)});
 },
 onSceneChanged:label=>{
  dfmReviewPanel?.resetResults();
  if(!currentModel){
   loaded({name:pendingDesignName||label||'Assembly project',native:false,studio:true,engine:'step3 CAD Assembly Studio'});
   showInspector('assembly-studio');
   fitInspectionView();
  }else{
   if(assemblyStudio.extractedProject&&!document.body.classList.contains('has-model')&&scene.parts.length)$('view-name').textContent='ISOMETRIC';
   document.body.classList.toggle('has-model',!!scene.parts.length);
   $('report').disabled=!scene.parts.length;
   showSummary();tree();syncRails();syncAssemblySelection();
  }
 }
});
$('assembly-studio-mode').onclick=()=>{if(removalBusy)resetRemoval();ecadWorkspace.closeReview();setMechMode(false);leaveDrawing();document.body.classList.remove('landing');$('welcome').hidden=true;showCadEditRibbon(true);if(scene.explosion)applyExplosion(0);showInspector('assembly-studio');};
function addRibbonPart(part,label){
 if(scene.explosion)applyExplosion(0);
 const hadParts=scene.parts.length>0;
 appendPartsToScene(scene,[part],{replace:false});
 if(!currentModel){loaded({name:pendingDesignName||label||part.name,native:false,studio:true,engine:'step3 CAD Parametric'});}
 else{showSummary();tree();syncRails();}
 const added=scene.parts[scene.parts.length-1];
 if(added)selectFeature({part:added,kind:'component',id:added.id});
 showCadEditRibbon(true);
 if(!hadParts)fitInspectionView();
 notice(`Added ${part.name}.`);
}
$('cad-add-box').onclick=()=>addRibbonPart(createParametricPart('box',{width:40,depth:30,height:20,x:scene.parts.length*12}),'Parametric Part');
$('cad-add-cylinder').onclick=()=>addRibbonPart(createParametricPart('cylinder',{radius:15,height:28,x:scene.parts.length*12}),'Parametric Part');
$('cad-add-sphere').onclick=()=>addRibbonPart(createParametricPart('sphere',{radius:16,x:scene.parts.length*12}),'Parametric Part');
$('cad-add-tube').onclick=()=>addRibbonPart(createParametricPart('tube',{outerRadius:18,innerRadius:12,height:24,x:scene.parts.length*12}),'Parametric Part');
$('cad-add-gear').onclick=()=>addRibbonPart(createParametricPart('gear',{teeth:20,moduleMm:2,faceWidth:8,boreRadius:4,x:scene.parts.length*12}),'Parametric Gear');
for(const [id,field] of [['cad-sketch','draw'],['cad-extrude','ext-depth'],['cad-revolve','rev-angle']])$(id).onclick=()=>{
 showCadEditRibbon(true);
 setMechMode(false);
 setMeasure(false);
 document.body.classList.remove('landing');$('welcome').hidden=true;
 if(scene.explosion)applyExplosion(0);
 showInspector('assembly-studio');
 assemblyStudio.showTab('design');
 assemblyStudio.$(field).focus();
};
$('cad-curve').onclick=()=>addRibbonPart(createParametricCurveSolid({type:'helix',radius:16,pitch:10,turns:2.5,tubeRadius:2.2,offset:[scene.parts.length*10,0,0]}),'Parametric Curve');
function applyRibbonEdgeFinish(kind){
 if(importer.capabilities.native&&finishPanel&&selected){finishPanel.open(kind);return;}
 if(!selected){notice(`Select a part first to apply a ${kind}.`,true);return;}
 try{
  const sizeMm=Math.max(0.5,Math.min(3,Math.min(...selected.stats.size)*0.15));
  const finished=applyBrowserEdgeFinish(selected,{kind,sizeMm});
  selected.mesh.visible=false;
  addRibbonPart(finished,finished.name);
 }catch(error){notice(error.message,true);}
}
$('cad-chamfer').onclick=()=>applyRibbonEdgeFinish('chamfer');
$('cad-fillet').onclick=()=>applyRibbonEdgeFinish('fillet');
$('cad-color').onclick=()=>openColor(selected?'selected':'all');
dfmReviewPanel=new DfmReviewPanel($('dfm-review-panel'),{
 selectPart:part=>inspectFeature({part,kind:'component',id:part.id}),
 scene,notice,download:downloadBlob,getSelected:()=>selected,
 snapshotPng:()=>$('export-png')?.click()
});
$('dfm-review-mode').onclick=()=>{if(removalBusy)resetRemoval();ecadWorkspace.closeReview();setMechMode(false);leaveDrawing();showInspector('dfm-review');};
$('ecad-mode').onclick=async()=>{if(removalBusy)resetRemoval();await removalStop;ecadWorkspace.closeReview();setMechMode(false);leaveDrawing();showInspector('ecad');await ecadWorkspace.open();};
function formatGroup(title,rows){
 const section=document.createElement('section');
 const heading=document.createElement('h3');
 heading.textContent=title;
 section.append(heading,definitionList(rows));
 return section;
}
function showFileFormats(capabilities){
 const native=capabilities.native;
 const boards=!embedded;
 const formats=capabilities.formats.filter(format=>format.import);
 const models=formats.map(format=>[format.label+(format.id==='step'&&!native?' mesh preview':''),format.extensions.join(', ')]);
 const groups=[
  formatGroup('Projects',[['step3 CAD inspection project','.step3'],...(!embedded?[['Face profile project','.step3-profile.json']]:[]),['Legacy inspection project','.step1'],
   ...(native?[['mech Step project','.mechstep.json']]:[]),
   ...(boards?[['KiCad board','.kicad_pcb']]:[])]),
  formatGroup('3D models',models),
  formatGroup('Drawings and images',[['PDF and SVG','.pdf, .svg'],['2D ASCII DXF subset','.dxf'],['PNG and JPEG','.png, .jpg, .jpeg']]),
 ];
 if(!native)groups.push(formatGroup('Available with the native engine',[
  ['Solid and surface CAD','.iges, .igs, .brep, .brp'],['FreeCAD and OBJ','.fcstd, .obj'],
  boards?['Modeling project','.mechstep.json']:['Modeling and board projects','.mechstep.json, .kicad_pcb']
 ]));
 const exports=[['Inspection view','.step3 from a STEP source'],['Print mesh','.3mf from closed, consistently oriented meshes'],['View and report','.png, .json'],['DXF linework','.svg']];
 const geometry=formats.filter(format=>format.export).map(format=>format.label);
 if(geometry.length)exports.push(['Geometry conversion',geometry.join(', ')]);
 groups.push(formatGroup('Save and export',exports));
 const note=document.createElement('p');
 note.className='hint';
 note.textContent='DXF previews supported linework up to 8 MiB. Export STEP from proprietary CAD or PDF from DWG to open it here.';
 $('format-list').replaceChildren(...groups,note);
 const extras=['.step3','.step1',...(!embedded?['.step3-profile.json']:[]),'.pdf','.svg','.dxf','.png','.jpg','.jpeg'];
 $('file').accept=[...formats.flatMap(format=>format.extensions),...extras,
  ...(native?['.mechstep.json']:[]),...(boards?['.kicad_pcb']:[])].join(',');
 const modelLimit=capabilities.maxFileBytes>=1024**3?Math.round(capabilities.maxFileBytes/1024**3)+' GB':Math.round(capabilities.maxFileBytes/1024**2)+' MB';
 $('file-limit').textContent=native?'CAD up to '+modelLimit+' / Drawings up to 32 MB':'STEP, STL & KiCad PCB up to '+modelLimit+' / Drawings up to 32 MB';
 $('file-limit').title='DXF is limited to 8 MiB. Geometry complexity may lower the model limit.';
}
const capabilities=embedded?importer.capabilities:await importer.initialize();
showFileFormats(capabilities);
$('engine-label').textContent=capabilities.native?'Native FreeCAD':'Browser WASM';
if(!embedded){setBusy(true);$('progress').textContent='Checking local model session…';if(!await importer.resume())setBusy(false);}

function openModelForSearch(){
 if(document.body.classList.contains('ecad-review-active'))ecadWorkspace.closeReview();
 if(drawingFile)$('return-3d').click();
 if(scene.parts.length&&document.body.classList.contains('landing'))$('return-model').click();
}

function workspaceSearchEntries(){
 const entries=[];
 const {native,browserExtension}=importer.capabilities;
 const modelReady=scene.parts.length&&!loadBusy;
 const title=['Top ribbon'], left=['Left ribbon'], right=['Right ribbon'];
 const add=(name,path,symbol,activate,keywords='',suggested=false)=>entries.push({
  name,path,symbol,activate,keywords,suggested
 });
 const action=(id,path,activate,keywords='',suggested=false)=>{
  const button=$(id);
  if(button.hidden||getComputedStyle(button).display==='none')return;
  add(button.getAttribute('aria-label')||button.textContent.trim(),path,button.dataset.icon,
   activate??(()=>button.click()),keywords,suggested);
 };
 const panel=(id,path,symbol,open)=>entries.push(...panelSearchEntries($(id),path,open,symbol));
 const openLeft=id=>{if($(id).hidden)$(id+'-toggle').click();};
 const openSettings=()=>showInspector('settings');
 const openSection=()=>{
  openModelForSearch();
  if(scene.sectionEnabled){showInspector('section');syncSectionUI();scene.invalidate();}
  else $('section').click();
 };
 const openMeasure=()=>{
  openModelForSearch();
  if(interaction.measuring)showInspector('measurement');
  else $('measure').click();
 };
 const openMotion=()=>{if(rightPanel!=='mech'||drawingFile)$('mech-mode').click();};
 const openEcad=()=>{
  openModelForSearch();
  if(rightPanel!=='ecad')showInspector('ecad');
 };

 if(!loadBusy)action('open',title,null,'import file load browse',true);
 action('new-workspace',title,null,'create new blank project',true);
 if(canSaveProject()&&!drawingFile){
  const path=[...title,'Save & export'];
  add('Download project (.step3)',path,'export',()=>saveInspectionProject('download'),'save copy portable backup');
  if(projectDestination||systemSavePicker)add('Save project',path,'save',()=>saveInspectionProject('save'),'cloud drive remote network sync');
  if(systemSavePicker)add('Save project as',path,'new-project',()=>saveInspectionProject('save-as'),'cloud drive synced folder mounted share');
 }
 if(canExtractFace(lastInspectionSnap)&&!drawingFile){
  action('face-dxf',['Properties','Selected face'],()=>$('face-dxf').click(),'export planar surface profile dxf');
  action('face-new-project',['Properties','Selected face'],()=>$('face-new-project').click(),'use planar face as editable sketch');
 }
 action('sheet-metal-tool',title,null,'flange bend sheet metal fabrication unfold flat pattern DXF');
 if(modelReady)action('review-toggle',title,()=>{openModelForSearch();showInspector('review');},'saved reviews browse markup comments annotations report');
 if(modelReady)action('print-tool',title,null,'print mesh STL 3MF manufacturing overhang');
 action('workspace-undo',title,null,'revert last edit');
 action('workspace-redo',title,null,'restore undone edit');
 action('settings-toggle',title,openSettings,'preferences units precision decimals',true);
 action('theme',title,null,'dark light theme appearance',true);
 add('Shortcuts & controls',[...title,'Help'],'help',()=>openHelp(false),'keyboard mouse gestures hotkeys');
 add('About step3 CAD',[...title,'Help'],'info',()=>openHelp(true),'version license formerly 1step CAD STEP1');
 add('Software updates',[...title,'Help','About'],'info',()=>openHelp(true),'version automatic release upgrade');
 if(modelReady)add('Mass breakdown and envelope margins',[...title,'DFM & Review'],'check',()=>{
  $('dfm-review-mode').click();
  dfmReviewPanel.root.querySelector('[data-dfm-tab="dfm"]').click();
  dfmReviewPanel.$d('run').focus();
 },'density weight volume fit overlap');
 action('assembly-toggle',left,()=>{if(modelReady)openModelForSearch();openLeft('assembly');$('search').focus();},'tree project parts components',true);
 action('library-toggle',left,()=>openLeft('library'),'samples demo examples',true);
 action('formats-open',['Start page'],()=>$('formats-open').click(),'supported file types extensions');
 action('inspect-mode',title);
 action('mech-mode',title,openMotion,'joint hinges sliders mechanisms');
 action('ecad-mode',title,null,'kicad pcb board enclosure');
 action('edit-open-file',title,()=>{if(!fileEditEnabled)setFileEditing(true);},'enable pencil edit source modeling CAD markup');
 if(drawingFile&&linkedDrawing){
  add('Edit linked drawing source',[...title,'Edit'],'edit',()=>openSolidEditing('drawing'));
 }else if(!drawingFile&&modelReady){
  const editPath=[...title,'Edit'];
  if(canEditSolid()){
   add('Edit model geometry',editPath,'sketch',()=>{setFileEditing(true);return openSolidEditing('sketch');});
   add('Chamfer or fillet an edge',editPath,'bevel',()=>{setFileEditing(true);return openSolidEditing('finish');});
  }
  if(canEditSolid()||canEditMotion())add('Edit motion',editPath,'move',()=>{setFileEditing(true);$('file-edit-motion').click();});
  add('Edit component color',editPath,'color',()=>{setFileEditing(true);openColor();},'base color colour picker tint hex sRGB');
  add('Edit appearance',editPath,'material',()=>{setFileEditing(true);$('file-edit-appearance').click();},'finish shader roughness');
 }
 panel('settings-panel',[...title,'Display settings'],'settings',openSettings);

 if(modelReady){
  action('section',right,openSection,'cutaway slice section plane hatching',true);
  if(!drawingFile)action('measure',right,openMeasure,'measurements inspect dimensions',true);
  for(const id of ['inspector-toggle','material-toggle','render-toggle','gap-toggle']){
   const mode={'inspector-toggle':'properties','material-toggle':'materials','render-toggle':'render','gap-toggle':'gap'}[id];
   action(id,right,()=>{openModelForSearch();showInspector(mode);},mode==='gap'?'clearance interference':'');
  }
  action('explode-toggle',right,()=>{openModelForSearch();if($('explode-panel').hidden)$('explode-toggle').click();},'disassembly sequence removal');
  action('report',title,()=>{openModelForSearch();showInspector('export');},'save download convert image pdf stl step3 step1');
  for(const id of ['fit','view-home','appearance','roll-left','roll-right','annotate']){
   action(id,[...title,id==='annotate'&&fileEditEnabled?'Edit':'View'],()=>{openModelForSearch();if(id!=='annotate'||!viewportAnnotations.active)$(id).click();},
    id==='annotate'?'markup overlay pen arrow text':'');
  }
  for(const id of ['isolate','invert-visibility','hide','show-all','deselect']){
   if(!$(id).disabled)action(id,left,()=>{openModelForSearch();$(id).click();});
  }
  for(const control of document.querySelectorAll('[data-select]')){
   add(control.getAttribute('aria-label'),[...title,'Select'],control.dataset.icon,
    ()=>{openModelForSearch();control.click();},control.title);
  }
  panel('section-panel',[...right,'Cross section'],'section',openSection);
  panel('measurement-panel',[...right,'Measure'],'ruler',openMeasure);
  for(const option of $('measure-kind').options){
   add(option.textContent,[...right,'Measure','Measurement type'],'ruler',()=>{
    openMeasure();
    const field=$('measure-kind');
    field.value=option.value;
    field.dispatchEvent(new Event('change'));
    field.focus();
   },'measurement');
  }
  panel('materials-panel',[...right,'Materials and mass'],'material',()=>{openModelForSearch();showInspector('materials');});
  panel('export-panel',[...title,'Save and export'],'export',()=>{openModelForSearch();showInspector('export');});
  if(native){
   panel('gap-panel',[...right,'Minimum gap analysis'],'gap',()=>{openModelForSearch();showInspector('gap');});
   panel('render-panel',[...right,'Photoreal render'],'camera',()=>{openModelForSearch();showInspector('render');});
   panel('explode-panel',[...right,'Exploded view'],'explode',()=>{openModelForSearch();if($('explode-panel').hidden)$('explode-toggle').click();});
  }

  add(currentModel?.name||$('filename').textContent,['Project','Open model'],'document',()=>{
   openModelForSearch();showInspector('properties');
  },'assembly root');
  const names=new Map();
  const parts=scene.parts.map(part=>{
   const path=(part.assemblyPath||[]).filter((name,i,all)=>i!==all.length-1||name!==part.name);
   const key=JSON.stringify([...path,part.name]);
   const occurrence=(names.get(key)||0)+1;
   names.set(key,occurrence);
   return {part,path,key,occurrence};
  });
  for(const {part,path,key,occurrence} of parts){
   const trail=['Project','Assembly',...path];
   if(names.get(key)>1)trail.push('Instance '+occurrence);
   add(part.name,trail,'part',()=>{
    if(!scene.parts.includes(part)||mechManipulator?.dragging)return;
    openModelForSearch();
    openLeft('assembly');
    $('search').value='';
    inspectFeature({kind:'component',part});
    const row=$('tree').querySelector('.selected .select-component');
    row?.scrollIntoView({block:'nearest'});
    row?.focus({preventScroll:true});
   },[part.cadMaterial?.name,part.ecadUuid,part.mesh.visible?'':'hidden'].join(' '));
  }
 }

 if(drawingFile){
  const file=drawingFile;
  action('return-3d',[...title,'Drawing']);
  action('measure',[...title,'Drawing'],()=>drawingViewer.measure.toggle(true),'radius diameter width annular ring snap center corner edge angle calibrate distance');
  action('drawing-annotate',[...title,'Drawing'],()=>{if(!drawingViewer.annotations.active)$('drawing-annotate').click();},'markup overlay');
  panel('drawing-tools',[...title,'Drawing'],'document',()=>{});
  add(file.name,['Project','Drawing'],'document',()=>{
   if(drawingFile===file)drawingViewer.stage.focus();
  },'open drawing sheet');
  const path=['Project','Drawing',file.name];
  for(const option of drawingViewer.pages.options){
   add('Page '+option.value,path,'document',()=>{
    if(drawingFile!==file)return;
    drawingViewer.pages.value=option.value;
    drawingViewer.pages.dispatchEvent(new Event('change'));
    drawingViewer.pages.focus();
   },option.textContent);
  }
  for(const label of drawingViewer.layers.querySelectorAll('label')){
   const name=label.textContent.trim();
   add(name,[...path,'Layers'],'document',()=>{
    if(drawingFile!==file)return;
    drawingViewer.setLayersVisible(true);
    const field=label.querySelector('input');
    field.scrollIntoView({block:'nearest'});
    field.focus({preventScroll:true});
   },'DXF layer');
  }
 }

 if(browserExtension){
  const motion=$('mech-panel').querySelector('.chrome-motion-panel');
  entries.push(...panelSearchEntries(motion,[...title,'Motion'],'move',openMotion));
 }else if(native){
  for(const tab of mechPanel.root.querySelectorAll('[data-tab]')){
   const name=tab.textContent.trim(), key=tab.dataset.tab;
   const open=()=>{if(!mechMode||rightPanel!=='mech')setMechMode(true);mechPanel.tab(key);};
   const path=[...title,'mech Step'];
   add(name,path,'sketch',open,'modeling');
   entries.push(...panelSearchEntries(mechPanel.root.querySelector('[data-page='+key+']'),[...path,name],open,'sketch'));
  }
  for(const [index,operation] of (mechPanel.document?.operations||[]).entries()){
   if(!operation.name)continue;
   add(operation.name,['Project','mech Step','Feature to edit',operation.op],'sketch',()=>{
    if(!mechMode||rightPanel!=='mech')setMechMode(true);
    const field=mechPanel.$('feature');
    field.value=String(index);
    if(field.value!==''){field.dispatchEvent(new Event('change'));field.focus();}
   },operation.kind);
  }
  for(const object of mechPanel.objects){
   add(object.name,['Project','mech Step','Objects'],'part',()=>{
    if(!mechMode||rightPanel!=='mech')setMechMode(true);
    mechPanel.tab('objects');
    mechPanel.selectObject(object.id);
   },object.kind);
  }
  const board=ecadWorkspace.panel.project;
  const components=board?.geometry?.components??board?.components??[];
  panel('ecad-panel',[...title,'ECAD'],'pcb',openEcad);
  for(const part of components){
   add([part.ref||part.uuid,part.value].filter(Boolean).join(' · '),['Project','ECAD','Footprints'],'pcb',()=>{
    openEcad();
    const filter=ecadWorkspace.panel.$('search');
    filter.value='';
    ecadWorkspace.panel.renderComponents();
    ecadWorkspace.select(part.uuid);
    ecadWorkspace.panel.$('components').focus();
   },[part.footprint,part.uuid].join(' '));
  }
 }
 return entries;
}

function showHelpSection(about){
 $('help-guide').hidden=about;
 $('help-product').hidden=!about;
 $('help-shortcuts').setAttribute('aria-pressed',String(!about));
 $('help-about').setAttribute('aria-pressed',String(about));
 $('help-dialog').querySelector('.help-body').scrollTop=0;
}

import {installUpdates} from '/updates.mjs';
if(!embedded)installUpdates($,globalThis.browser?.runtime??globalThis.chrome?.runtime,location.protocol);
else $('updates').hidden=true;

function openHelp(about){
 const dialog=$('help-dialog');
 const manifest=(globalThis.browser?.runtime??globalThis.chrome?.runtime)?.getManifest?.();
 if(manifest?.version){
  $('about-build').textContent='Browser extension · '+manifest.version;
  $('about-editing').textContent='Motion editing is experimental. Solid CAD editing uses the local workspace.';
 }
 showHelpSection(about);
 if(!dialog.open)dialog.showModal();
}

$('help-toggle').onclick=()=>openHelp(false);
$('help-close').onclick=()=>$('help-dialog').close();$('help-dialog').addEventListener('click',event=>{if(event.target!==$('help-dialog'))return;const r=$('help-dialog').getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)$('help-dialog').close();});
$('help-dialog').addEventListener('keydown',event=>{
 if(event.key!=='Escape'||event.isComposing)return;
 event.preventDefault();
 event.stopPropagation();
 $('help-dialog').close();
});
$('help-shortcuts').onclick=()=>showHelpSection(false);
$('help-about').onclick=()=>showHelpSection(true);
installWorkspaceSearch($('workspace-search'),workspaceSearchEntries,message=>notice(message,true));

if(embedded){
 const describe=()=>{
  if(drawingFile)return {kind:'drawing',name:drawingFile.name};
  if(!currentModel||!scene.parts.length)return {kind:'empty'};
  return {kind:'model',name:currentModel.name,components:scene.parts.length,
   triangles:scene.parts.reduce((total,part)=>total+part.stats.triangles,0),units:'mm',fidelity:'display mesh',
   section:{enabled:scene.sectionEnabled,axis:scene.sectionAxis,fraction:scene.sectionFraction,flip:scene.sectionFlip}};
 };
 const state=()=>{
  const document=describe();
  if(document.kind!=='model')return {document};
  const {camera,controls,origin}=scene;
  const coordinates=value=>value.toArray().map((value,index)=>value+origin[index]);
  return {document,camera:{position:coordinates(camera.position),target:coordinates(controls.target),
   up:camera.up.toArray(),height:(camera.top-camera.bottom)/camera.zoom},
   visibleComponents:scene.parts.reduce((count,part)=>count+Number(part.mesh.visible),0),
   selection:selected?{part:selected.id,name:selected.name,face:lastInspectionSnap?.kind==='face'?lastInspectionSnap.face.id:null}:null};
 };
 const requireModel=()=>{
  if(drawingFile||!scene.parts.length)throw Error('Open a 3D model first.');
 };
 const findPart=id=>{
  requireModel();
  const part=scene.parts.find(item=>item.id===id);
  if(!part)throw Error('The component is unavailable in the active 3D model.');
  return part;
 };
 const page=(items,offset=0,limit=10)=>({
  items:items.slice(offset,offset+limit),total:items.length,
  nextOffset:offset+limit<items.length?offset+limit:null
 });
 const emitViewState=connectWebView({
  owner:new URLSearchParams(location.search).get('parentOrigin'),describe,
  state,
  components({offset,limit}){
   requireModel();
   const result=page(scene.parts,offset,limit);
   return {...result,items:result.items.map(part=>({id:part.id,name:part.name,
    visible:part.mesh.visible,faces:part.faces?.length??0}))};
  },
  faces({part:id,offset,limit}){
   const part=findPart(id),result=page(part.faces??[],offset,limit);
   return {...result,items:result.items.map(face=>({id:face.id,type:face.type,
    planar:canExtractFace({part,face,kind:'face'})}))};
  },
  select({part:id,face:faceId}){
   requireModel();
   if(id===null){inspectFeature(null);return state();}
   const part=findPart(id);
   if(!part.mesh.visible)throw Error('Show the component in the viewer before selecting it.');
   const face=faceId===undefined?null:part.faces?.find(item=>item.id===faceId);
   if(faceId!==undefined&&!face)throw Error('The face is unavailable in the active 3D model.');
   inspectFeature(face?{part,face,id:face.id,kind:'face'}:{part,kind:'component'});
   return state();
  },
  async snapshot(maxSide){
   if(describe().kind!=='model')throw Error('Open a 3D model before requesting a snapshot.');
   scene.render();
   const source=viewportAnnotations.composite(),ratio=Math.min(1,maxSide/Math.max(source.width,source.height));
   const canvas=document.createElement('canvas');
   canvas.width=Math.max(1,Math.round(source.width*ratio));canvas.height=Math.max(1,Math.round(source.height*ratio));
   canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);
   const evidence=state();
   const image=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
   if(!image)throw Error('Could not encode the view snapshot.');
   return {image,width:canvas.width,height:canvas.height,state:evidence};
  },
  extractFace({part:id,face:faceId}){
   const part=scene.parts.find(item=>item.id===id),face=part?.faces?.find(item=>item.id===faceId);
   if(drawingFile||!face)throw Error('The face is unavailable in the active 3D model.');
   const profile=extractFaceProfile({part,face,kind:'face'});
   const name=(part.name+' face '+(faceId+1)).slice(0,120);
   return {units:'mm',part:id,face:faceId,fidelity:profile.fidelity,
    project:faceProject(name,profile.loops),dxf:new Blob([faceProfileDxf(profile)],{type:'application/dxf'})};
  },
  async open(file){
   if(!await openFile(file,{throwOnError:true}))throw Error('The file open was cancelled or superseded.');
   return describe();
  },
  fit(){
   if(drawingFile)drawingViewer.fit();
   else if(scene.parts.length)fitInspectionView();
   else throw Error('Open a model or drawing before fitting the view.');
   return describe();
  },
  section({enabled,axis=scene.sectionAxis,fraction,flip=scene.sectionFlip}){
   if(drawingFile||!scene.parts.length)throw Error('Open a 3D model before setting a cross section.');
   if(axis!==scene.sectionAxis)scene.sectionController().setAxis(axis);
   scene.setSection(enabled,axis,fraction??scene.sectionFraction,flip);
   syncSectionUI();interaction.version++;
   return describe();
  },
 });
 const render=scene.onRender;
 scene.onRender=()=>{render?.();emitViewState();};
}
