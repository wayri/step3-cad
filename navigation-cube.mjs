import * as THREE from 'three';

const NS='http://www.w3.org/2000/svg';
const INSET=0.72;
export const CUBE_FACES=[
 {label:'Right',direction:[1,0,0],vertices:[[1,-1,-1],[1,1,-1],[1,1,1],[1,-1,1]]},
 {label:'Left',direction:[-1,0,0],vertices:[[-1,1,-1],[-1,-1,-1],[-1,-1,1],[-1,1,1]]},
 {label:'Back',direction:[0,1,0],vertices:[[1,1,-1],[-1,1,-1],[-1,1,1],[1,1,1]]},
 {label:'Front',direction:[0,-1,0],vertices:[[-1,-1,-1],[1,-1,-1],[1,-1,1],[-1,-1,1]]},
 {label:'Top',direction:[0,0,1],vertices:[[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]]},
 {label:'Bottom',direction:[0,0,-1],vertices:[[-1,1,-1],[1,1,-1],[1,-1,-1],[-1,-1,-1]]},
];
export function cubeTargets(){const targets=[];for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++){const direction=[x,y,z],count=direction.filter(Boolean).length;if(count<2)continue;const names=[z>0?'Top':z<0?'Bottom':'',y<0?'Front':y>0?'Back':'',x>0?'Right':x<0?'Left':''].filter(Boolean);targets.push({direction,label:names.join(' '),kind:count===3?'corner':'edge'});}return targets;}
export function cubeProjection(point,quaternion){const p=new THREE.Vector3(...point).applyQuaternion(quaternion.clone().invert());return {x:70+p.x*27,y:70-p.y*27,z:p.z};}

function targetVertices(direction){
 const axes=direction.map((v,i)=>v?i:-1).filter(i=>i>=0);
 if(axes.length===3)return axes.map(axis=>direction.map((v,i)=>v*(i===axis?1:INSET)));
 const free=direction.findIndex(v=>!v),[a,b]=axes;
 return [[a,-1],[b,-1],[b,1],[a,1]].map(([outer,end])=>direction.map((v,i)=>i===free?end*INSET:v*(i===outer?1:INSET)));
}
function svgElement(name){return document.createElementNS(NS,name);}

export class NavigationCube{
 constructor(scene,host,onNavigate=()=>{}){
  this.scene=scene;this.host=host;this.onNavigate=onNavigate;this.drag=null;this.moved=false;
  host.className='navigation-cube';host.setAttribute('aria-label','CAD view navigation');
  this.svg=svgElement('svg');this.svg.setAttribute('viewBox','14 14 112 112');this.svg.setAttribute('aria-label','Navigation cube. Click a face, edge, or corner. Shift-click for the opposite view. Drag to orbit.');
  this.faces=CUBE_FACES.map(face=>this.makeSurface({...face,kind:'face',vertices:face.vertices.map(p=>p.map((v,i)=>face.direction[i]?v:v*INSET))}));
  this.targets=cubeTargets().map(target=>this.makeSurface({...target,vertices:targetVertices(target.direction)}));
  this.surfaces=[...this.faces,...this.targets];host.prepend(this.svg);
  this.svg.addEventListener('pointerdown',event=>{if(event.button!==0)return;this.drag=[event.clientX,event.clientY];this.moved=false;event.stopPropagation();});
  this.svg.addEventListener('pointermove',event=>{if(!this.drag)return;const dx=event.clientX-this.drag[0],dy=event.clientY-this.drag[1];if(!this.moved&&Math.hypot(dx,dy)<4)return;this.moved=true;if(!this.svg.hasPointerCapture(event.pointerId))this.svg.setPointerCapture(event.pointerId);scene.orbitView(dx,dy);this.drag=[event.clientX,event.clientY];this.onNavigate('Custom');});
  this.svg.addEventListener('pointerup',event=>{this.drag=null;if(this.svg.hasPointerCapture(event.pointerId))this.svg.releasePointerCapture(event.pointerId);if(this.moved){event.preventDefault();event.stopPropagation();}});
  this.svg.addEventListener('pointercancel',()=>{this.drag=null;this.moved=true;});
  scene.controls.addEventListener('change',()=>this.update());this.update();
 }
 makeSurface(surface){
  const group=svgElement('g'),polygon=svgElement('polygon');
  group.classList.add('cube-surface',`cube-${surface.kind}`);group.setAttribute('role','button');group.setAttribute('aria-label',`View ${surface.label}${surface.kind==='face'?'':` ${surface.kind}`}`);group.setAttribute('tabindex','0');
  group.append(polygon);
  let text=null;if(surface.kind==='face'){text=svgElement('text');text.textContent=surface.label.toUpperCase();text.setAttribute('text-anchor','middle');text.setAttribute('dominant-baseline','central');text.setAttribute('pointer-events','none');group.append(text);}
  const title=svgElement('title');
  title.textContent=`${surface.label} · Shift-click for opposite`;
  group.append(title);
  this.activate(group,event=>{
   const target=event.shiftKey
    ? this.surfaces.find(candidate=>candidate.direction.every((value,index)=>value===-surface.direction[index]))
    : surface;
   this.scene.orient(target.direction);
   this.onNavigate(target.label);
  });this.svg.append(group);
  return {...surface,group,polygon,text};
 }
 activate(element,action){element.addEventListener('click',event=>{event.stopPropagation();if(!this.moved||event.detail===0)action(event);this.moved=false;});element.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();action(event);}});}
 update(){
  const camera=this.scene.camera;camera.updateMatrixWorld();const q=camera.quaternion,back=new THREE.Vector3(0,0,1).applyQuaternion(q);
  for(const surface of this.surfaces){
   const normal=new THREE.Vector3(...surface.direction).normalize(),facing=normal.dot(back),visible=facing>1e-5;
   surface.group.style.display=visible?'':'none';surface.group.setAttribute('aria-hidden',String(!visible));surface.group.setAttribute('tabindex',visible?'0':'-1');if(!visible)continue;
   const points=surface.vertices.map(p=>cubeProjection(p,q));surface.polygon.setAttribute('points',points.map(p=>`${p.x},${p.y}`).join(' '));
   surface.depth=points.reduce((sum,p)=>sum+p.z,0)/points.length;
   surface.group.style.setProperty('--shade',String(Math.round((0.78+0.22*Math.max(0,normal.dot(new THREE.Vector3(-0.35,-0.45,0.82).normalize())))*100)/100));
   surface.group.classList.toggle('cube-axis-face',surface.kind==='face'&&facing>.9999);
   if(surface.text){const [a,b,,d]=points,cx=points.reduce((s,p)=>s+p.x,0)/4,cy=points.reduce((s,p)=>s+p.y,0)/4;surface.text.setAttribute('transform',`matrix(${(b.x-a.x)/40} ${(b.y-a.y)/40} ${(a.x-d.x)/40} ${(a.y-d.y)/40} ${cx} ${cy})`);surface.text.setAttribute('x','0');surface.text.setAttribute('y','0');}
  }
  this.surfaces.filter(s=>s.depth!==undefined&&s.group.style.display!=='none').sort((a,b)=>a.depth-b.depth).forEach(s=>this.svg.append(s.group));
 }
}
