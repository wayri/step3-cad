import {precisionCursor} from '/precision-cursor.mjs';
import {sectionDragFraction} from '/section-plane.mjs';
import {singleModes,featureValue,angleValue} from '/advanced-measurements.mjs';
import {chooseSnap,measurement,parallelPlaneGap,parallelEdgeGap} from '/selection.mjs';
import {stepPreviewTopology,meshSurfaceTopology} from '/step-preview-topology.mjs';

function ensurePartTopology(part){
 if(!part||part._topologyReady)return;
 const posAttr=part.geometry?.attributes?.position;
 const idxAttr=part.geometry?.index;
 if(posAttr&&idxAttr){
  if(part.topologyDeferred&&part.faces?.length){
   const topo=stepPreviewTopology(posAttr.array,idxAttr.array,part.faces);
   if(topo.faces?.length){
    part.faces=topo.faces;
    part.edges=topo.edges||[];
    part.vertices=topo.vertices||[];
   }
   part.topologyDeferred=false;
  }else if(!part.faces?.length){
   const topo=meshSurfaceTopology(posAttr.array,idxAttr.array);
   if(topo.faces?.length){
    part.faces=topo.faces;
    part.edges=topo.edges||[];
    part.vertices=topo.vertices||[];
   }
  }
  const triCount=Math.floor(idxAttr.array.length/3);
  if(part.faces?.length&&triCount>0){
   const map=new Int32Array(triCount).fill(-1);
   for(let fi=0;fi<part.faces.length;fi++){
    const f=part.faces[fi];
    if(f.triangles){for(let k=0;k<f.triangles.length;k++){const t=f.triangles[k];if(t>=0&&t<triCount)map[t]=fi;}}
    else if(Number.isInteger(f.first)&&Number.isInteger(f.last)){const end=Math.min(f.last,triCount-1);for(let t=Math.max(0,f.first);t<=end;t++)map[t]=fi;}
   }
   part._triToFace=map;
  }
 }
 part._topologyReady=true;
}

function faceForTriangle(part,faceIndex){
 if(!part?.faces?.length||!Number.isInteger(faceIndex))return null;
 if(part._triToFace&&faceIndex>=0&&faceIndex<part._triToFace.length){
  const idx=part._triToFace[faceIndex];
  return idx>=0?part.faces[idx]:null;
 }
 return part.faces.find(f=>f.triangles?f.triangles.includes(faceIndex):(faceIndex>=f.first&&faceIndex<=f.last))||null;
}

function meshTriangleFeatures(hit,part,project){
 const positions=part.geometry?.attributes.position;
 if(!positions)return {vertices:[],edges:[]};
 const vertices=[hit.face.a,hit.face.b,hit.face.c].map(id=>{
  const point=[positions.getX(id),positions.getY(id),positions.getZ(id)];
  return {id,point,screen:project(point)};
 });
 const edges=vertices.map((a,i)=>{
  const b=vertices[(i+1)%3], delta=b.point.map((v,j)=>v-a.point[j]),length=Math.hypot(...delta);
  return {id:[a.id,b.id].sort((x,y)=>x-y).join('–'),type:'Mesh segment',length,
   direction:length?delta.map(v=>v/length):null,points:[a.point,b.point],screen:[a.screen,b.screen]};
 });
 return {vertices,edges};
}

export class InspectionInteraction{
 constructor(scene,{onHover,onCurveHover,onSelect,onMeasurement,onSectionMove,onNotice,onProbe}){
  this.scene=scene;this.callbacks={onHover,onCurveHover,onSelect,onMeasurement,onSectionMove,onNotice,onProbe};this.mode='auto';this.measureMode='distance';this.axis='free';this.measuring=false;this.anchors=[];this.hover=null;this.down=null;this.pending=null;this.frame=null;this.version=0;this.cache=new WeakMap();
  const canvas=scene.canvas;
  const owner=canvas.ownerDocument;
  this.hoverWindow=owner.defaultView;
  this.lifecycle=new AbortController();
  const listen=(target,type,callback,capture=false)=>target.addEventListener(type,callback,{capture,signal:this.lifecycle.signal});
  this.cameraChanged=()=>{this.version++;};
  scene.controls.addEventListener('change',this.cameraChanged);
  this.resizeObserver=new this.hoverWindow.ResizeObserver(this.cameraChanged);
  this.resizeObserver.observe(canvas);
  listen(this.hoverWindow,'blur',()=>{this.hoverPaused=true;this.cancelInteraction();});
  listen(this.hoverWindow,'focus',()=>{this.hoverPaused=false;});
  listen(this.hoverWindow,'pagehide',event=>{if(event.persisted){this.hoverPaused=true;this.cancelInteraction();}else this.dispose();});
  listen(this.hoverWindow,'pageshow',()=>{this.hoverPaused=false;});
  listen(owner,'visibilitychange',()=>{if(owner.hidden)this.cancelInteraction();});
  listen(canvas,'webglcontextlost',()=>{this.hoverContextLost=true;this.cancelInteraction();});
  listen(canvas,'webglcontextrestored',()=>{this.hoverContextLost=false;});
  listen(canvas,'pointerdown',event=>this.pointerDown(event),true);
  listen(canvas,'pointermove',event=>this.pointerMove(event),true);
  listen(canvas,'pointerup',event=>this.pointerUp(event),true);
  listen(canvas,'pointercancel',()=>this.cancelInteraction());
  listen(canvas,'lostpointercapture',event=>{
   if(this.navigationPointer===event.pointerId||this.drag?.pointerId===event.pointerId)this.cancelInteraction();
   else this.cancelQueuedHover();
  });
  listen(canvas,'pointerleave',()=>{if(!this.drag){this.clearHover();if(!this.navigation)this.setCursor(this.mode);}});
 }
 cancelInteraction(){
  this.viewportSketch?.cancelPointer();this.viewportSketch?.redraw();
  if(this.drag)this.scene.controls.enabled=this.drag.controlsEnabled;
  this.down=this.drag=this.navigation=this.navigationPointer=null;
  this.clearHover();this.setCursor();
 }
 dispose(){
  if(this.lifecycle.signal.aborted)return;
  this.lifecycle.abort();
  this.cancelQueuedHover();
  clearTimeout(this.previewTimer);
  this.probeTicket=(this.probeTicket||0)+1;
  this.resizeObserver.disconnect?.();
  this.scene.controls.removeEventListener('change',this.cameraChanged);
 }
 setCursor(kind=this.hover?.kind||this.mode){const cursor=this.navigation==='pan'?'move':this.navigation==='orbit'?precisionCursor('orbit'):this.viewportSketch?.active()?precisionCursor('auto',true):precisionCursor(kind,this.measuring);if(this.scene.canvas.style.cursor!==cursor)this.scene.canvas.style.cursor=cursor;}
 setMode(mode){this.mode=mode;this.clearHover();this.setCursor(mode);}
 reset(){this.cancelQueuedHover();clearTimeout(this.previewTimer);this.probeTicket=(this.probeTicket||0)+1;this.anchors=[];this.result=null;this.cache=new WeakMap();this.version++;this.scene.clear(this.scene.measurements);this.scene.clear(this.scene.overlay);this.scene.invalidate();}
 setMeasure(enabled){this.measuring=enabled;this.reset();this.setCursor();}
 setMeasureMode(mode){this.measureMode=mode;this.reset();if(mode==='parallel-edges')this.setMode('edge');else if(mode==='parallel-faces')this.setMode('face');else if(['area','thickness','curvature','thinness'].includes(mode))this.setMode('face');else if(mode==='volume')this.setMode('component');else if(mode==='length')this.setMode('edge');else this.setMode('auto');}
 coordinates(event){const r=this.scene.canvas.getBoundingClientRect();return [event.clientX-r.left,event.clientY-r.top];}
 clearHover(){
  this.cancelQueuedHover();
  this.hover=null;
  this.scene.showHover(null);
  this.callbacks.onHover?.(null);
  this.callbacks.onCurveHover?.(null);
  this.viewportSketch?.clearHover();
  this.preview(null);
 }
 cancelQueuedHover(){
  if(this.frame!=null)this.hoverWindow.cancelAnimationFrame(this.frame);
  this.frame=null;
  this.pending=null;
  this.hoverGeneration=(this.hoverGeneration||0)+1;
 }
 hoverAvailable(){
  return !this.lifecycle?.signal.aborted&&!this.hoverPaused&&!this.hoverContextLost&&!this.scene.canvas.ownerDocument.hidden&&!this.navigation&&!this.drag;
 }
 pointerDown(event){
  if(event.button===0)this.clearHover();
  if(this.viewportSketch?.pointerDown(event))return;
  const scene=this.scene;
  const [x,y]=this.coordinates(event);
  if(event.button===0){
   this.down={x,y};
   const plane=scene.sectionEnabled&&scene.sectionController();
   const drag=plane&&plane.beginDrag(x,y);
   if(drag){
    this.drag=drag;
    drag.pointerId=event.pointerId;
    this.clearHover();
    scene.controls.enabled=false;
    scene.canvas.style.cursor=plane.depthDrag?'ns-resize':'move';
    scene.canvas.setPointerCapture(event.pointerId);
    event.stopImmediatePropagation();
    event.preventDefault();
    return;
   }
  }
  if(event.button!==1||event.pointerType==='touch'||!scene.controls.enabled)return;
  event.preventDefault();
  const modifier=event.ctrlKey||event.metaKey||event.shiftKey;
  this.navigation=modifier?'orbit':'pan';
  this.navigationPointer=event.pointerId;
  this.clearHover();
  this.setCursor();
 }
 pointerMove(event){
  if(this.viewportSketch?.pointerMove(event)&&event.buttons)return;
  const [x,y]=this.coordinates(event);
  if(this.drag){
   this.callbacks.onSectionMove(sectionDragFraction(this.drag,x-this.drag.x,y-this.drag.y));
   event.stopImmediatePropagation();
   event.preventDefault();
   return;
  }
  if(event.buttons||!this.hoverAvailable()){this.cancelQueuedHover();return;}
  this.pending=[x,y];
  if(this.frame!==null)return;
  const generation=this.hoverGeneration;
  this.frame=this.hoverWindow.requestAnimationFrame(()=>{
   if(generation!==this.hoverGeneration)return;
   this.frame=null;
   const cursor=this.pending;
   this.pending=null;
   if(!cursor||!this.hoverAvailable())return;
   const plane=this.scene._sectionPlane;
   if(plane?.hitTest(...cursor)){
    this.clearHover();
    this.scene.canvas.style.cursor=plane.depthDrag?'ns-resize':'move';
    return;
   }
   const sketch=this.viewportSketch?.highlight(cursor);
   this.hover=sketch?null:this.snapAt(...cursor);
   this.callbacks.onCurveHover?.(sketch||this.hover||this.measuring?null:cursor);
   this.setCursor();
   this.scene.showHover(this.hover);
   this.callbacks.onHover(this.hover);
   this.preview(this.hover);
  });
 }
 pointerUp(event){
  if(this.viewportSketch?.pointerUp(event))return;
  const [x,y]=this.coordinates(event);
  if(this.drag){
   this.scene.controls.enabled=this.drag.controlsEnabled;
   this.drag=null;
   this.down=null;
   this.setCursor();
   if(this.scene.canvas.hasPointerCapture(event.pointerId))this.scene.canvas.releasePointerCapture(event.pointerId);
   event.stopImmediatePropagation();
   return;
  }
  if(this.navigation&&event.pointerId===this.navigationPointer){
   this.navigation=null;
   this.navigationPointer=null;
   this.setCursor();
  }
  const down=this.down;
  this.down=null;
  if(event.button!==0||!down||Math.hypot(x-down.x,y-down.y)>4)return;
  this.cancelQueuedHover();
  let snap=null;
  const sameSpot=this._lastPick&&Math.hypot(x-this._lastPick.x,y-this._lastPick.y)<=6;
  if(!this.measuring&&typeof this.scene.pickAll==='function'&&(event.altKey||(sameSpot&&this.scene.selected))){
   const hits=this.scene.pickAll(x,y);
   if(hits.length>1){
    const curIdx=hits.findIndex(h=>this.scene.partForMesh(h.object)===this.scene.selected);
    const nextHit=hits[(curIdx+1)%hits.length];
    snap=this.snapHit(nextHit,[x,y]);
   }
  }
  if(!snap)snap=this.snapAt(x,y);
  this._lastPick={x,y};
  this.hover=snap;
  this.setCursor();
  if(this.measuring&&snap)this.addAnchor(snap);
  else this.callbacks.onSelect(snap,{x,y});
 }
 projected(part){const cached=this.cache.get(part);if(cached?.version===this.version)return cached;const project=p=>this.scene.project(this.scene.scenePoint(p,part).toArray());const value={version:this.version,vertices:(part.vertices||[]).map((p,i)=>({id:i,point:p,screen:project(p)})),edges:(part.edges||[]).map(edge=>({...edge,screen:edge.points.map(project)}))};this.cache.set(part,value);return value;}
 snapAt(x,y){
  const cursor=[x,y], hit=this.scene.pick(x,y);
  const direct=this.snapHit(hit,cursor);
  if(direct||hit||!['auto','vertex','edge'].includes(this.mode))return direct;
  // A point just outside the silhouette can still be inside the snap radius.
  for(const step of [3,7,10]){
   const candidates=[];
   for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1],[.707,.707],[-.707,.707],[.707,-.707],[-.707,-.707]]){
    const snap=this.snapHit(this.scene.pick(x+dx*step,y+dy*step),cursor);
    if(snap&&snap.kind!=='face')candidates.push(snap);
   }
   if(candidates.length)return candidates.sort((a,b)=>{
    const priority=Number(b.kind==='vertex')-Number(a.kind==='vertex');
    const distance=snap=>Math.hypot(...this.scene.project(this.scene.scenePoint(snap.point,snap.part).toArray()).slice(0,2).map((v,i)=>v-cursor[i]));
    return priority||distance(a)-distance(b);
   })[0];
  }
  return null;
 }
 snapHit(hit,cursor){
  if(!hit)return null;
  const scene=this.scene,part=scene.partForMesh?scene.partForMesh(hit.object):scene.parts.find(p=>p.mesh===hit.object);
  if(!part)return null;
  const point=scene.sourcePoint(hit.point,part);
  ensurePartTopology(part);
  const nativeFace=faceForTriangle(part,hit.faceIndex);
  const face=nativeFace||{id:hit.faceIndex,first:hit.faceIndex,last:hit.faceIndex,type:'Mesh triangle',normal:hit.face.normal.toArray()};
  const faceHit={id:face.id,point,normal:face.normal||hit.face.normal.toArray(),face,part};
  if(this.mode==='component')return {...faceHit,id:part.id,kind:'component'};
  if(this.mode==='face')return {...faceHit,kind:'face'};
  const project=point=>scene.project(scene.scenePoint(point,part).toArray());
  const screen=nativeFace?this.projected(part):meshTriangleFeatures(hit,part,project);
  const radius=11, vertexIds=face.vertexIds?new Set(face.vertexIds):null;
  const vertices=screen.vertices.filter(v=>(!vertexIds||vertexIds.has(v.id))&&
   Math.hypot(v.screen[0]-cursor[0],v.screen[1]-cursor[1])<=radius&&scene.visiblePoint(v.point,part));
  const edgeIds=face.edgeIds?new Set(face.edgeIds):null;
  const edges=screen.edges.filter(edge=>!edgeIds||edgeIds.has(edge.id));
  while(true){
   const snap=chooseSnap({cursor,vertices,edges,face:faceHit,mode:this.mode,radius});
   if(!snap)return null;
   if(snap.kind==='face'||snap.kind==='vertex'||scene.visiblePoint(snap.point,part))return {...snap,part};
   edges.splice(edges.findIndex(edge=>edge.id===snap.id),1);
  }
 }
 drawResult(result){if(result?.directions)this.scene.showAngle(result);else if(result)this.scene.showMeasurement(result.pointA,result.pointB,result.projectedEnd);}
 preview(snap){
  clearTimeout(this.previewTimer);
  if(!this.measuring)return;
  if(!snap){this.probeTicket=(this.probeTicket||0)+1;if(this.result){this.drawResult(this.result);this.callbacks.onMeasurement(this.result,this.anchors);}else this.callbacks.onMeasurement(null,this.anchors);return;}
  if(this.result&&this.anchors.length===1&&this.anchors[0].part===snap.part&&this.anchors[0].id===snap.id&&Math.hypot(...snap.point.map((v,i)=>v-this.anchors[0].point[i]))<1e-6)return;
  if(singleModes.has(this.measureMode)&&this.measureMode!=='thinness')this.previewTimer=setTimeout(()=>this.probe(snap,true),260);
  else if(this.measureMode==='distance'&&this.anchors.length===1){const a=this.anchors[0];let parallel=this.axis==='edge'?(a.edge?.direction||snap.edge?.direction):undefined;if(this.axis==='edge'&&!parallel)return;const result=measurement(a.point,snap.point,{axis:this.axis,parallel});this.scene.showMeasurement(a.point,snap.point,this.axis==='free'?null:result.projectedEnd);this.callbacks.onMeasurement({...result,preview:true},[a,snap]);}
 }
 async probe(snap,preview=false){
  clearTimeout(this.previewTimer);const ticket=this.probeTicket=(this.probeTicket||0)+1,kind=this.measureMode;
  try{let result=featureValue(kind,snap);if(!result){result=await this.callbacks.onProbe(kind,snap,preview);}
   if(!result||ticket!==this.probeTicket||!this.measuring||kind!==this.measureMode)return;
   if(!preview){this.anchors=[snap];this.result=result;}
   this.drawResult(result);this.callbacks.onMeasurement({...result,preview},[snap]);
  }catch(error){if(ticket===this.probeTicket&&!preview)this.callbacks.onNotice(error.message);}
 }
 addAnchor(snap){
  clearTimeout(this.previewTimer);this.probeTicket=(this.probeTicket||0)+1;
  if(singleModes.has(this.measureMode)){this.probe(snap);return;}
  if(this.measureMode.startsWith('angle')){
   const count=this.measureMode==='angle-points'?3:2;if(this.anchors.length===count)this.reset();this.anchors.push(snap);
   try{const result=angleValue(this.anchors,this.measureMode);if(result){this.result=result;this.drawResult(result);}else this.scene.showMeasurement(this.anchors[0].point,snap.point);this.callbacks.onMeasurement(result,this.anchors);}catch(error){this.anchors.pop();this.callbacks.onNotice(error.message);}return;
  }
if(this.anchors.length===2)this.reset();if(this.measureMode==='parallel-edges'&&snap.kind!=='edge'){this.callbacks.onNotice('Select a straight CAD edge.');return;}if(this.measureMode==='parallel-faces'&&snap.kind!=='face'){this.callbacks.onNotice('Select a planar CAD face.');return;}this.anchors.push(snap);if(this.anchors.length===1){this.scene.showMeasurement(snap.point,null);this.callbacks.onMeasurement(null,this.anchors);return;}const [a,b]=this.anchors;let result;
  if(this.measureMode==='parallel-edges'){
   if(!a.edge?.direction||!b.edge?.direction){this.anchors.pop();this.callbacks.onNotice('Parallel-axis measurement requires two straight CAD edges, not curved polylines.');return;}
   const aa=a.edge.points[0],ab=aa.map((v,i)=>v+a.edge.direction[i]),ba=b.edge.points[0],bb=ba.map((v,i)=>v+b.edge.direction[i]);const gap=parallelEdgeGap(aa,ab,ba,bb);
   if(!gap.parallel){this.anchors.pop();this.callbacks.onNotice('Those edge axes are not parallel. Choose a parallel straight edge.');return;}result={...gap,axis:'parallel axes',euclidean:gap.distance,unit:'mm',delta:b.point.map((v,i)=>v-a.point[i])};this.scene.showMeasurement(gap.pointA,gap.pointB);
  }else if(this.measureMode==='parallel-faces'){
   if(!/plane/i.test(a.face?.type||'')||!/plane/i.test(b.face?.type||'')){this.anchors.pop();this.callbacks.onNotice('Parallel-face measurement requires two planar CAD faces.');return;}const gap=parallelPlaneGap(a.point,a.normal||a.face.normal,b.point,b.normal||b.face.normal);if(!gap.parallel){this.anchors.pop();this.callbacks.onNotice('Those planes are not parallel.');return;}result={...gap,axis:'parallel planes',euclidean:a.point.reduce((sum,v,i)=>sum+(b.point[i]-v)**2,0)**.5,unit:'mm',delta:b.point.map((v,i)=>v-a.point[i])};const end=a.point.map((v,i)=>v+(b.point.reduce((sum,w,j)=>sum+(w-a.point[j])*(a.normal||a.face.normal)[j],0))*(a.normal||a.face.normal)[i]);result.projectedEnd=end;this.scene.showMeasurement(a.point,b.point,end);
  }else {let parallel;if(this.axis==='edge'){parallel=a.edge?.direction||b.edge?.direction;if(!parallel){this.anchors.pop();this.callbacks.onNotice('For edge-axis projection, snap one endpoint onto a straight CAD edge.');return;}}result=measurement(a.point,b.point,{axis:this.axis,parallel});this.scene.showMeasurement(a.point,b.point,this.axis==='free'?null:result.projectedEnd);}
  result.pointA??=a.point;result.pointB??=b.point;this.result=result;this.callbacks.onMeasurement(result,this.anchors);
 }
}
