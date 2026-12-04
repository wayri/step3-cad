const colors=['#ffbd49','#62ddff','#ff8192','#f5f8ff'];
const maxMarks=100,maxPoints=4096;
const point=value=>Array.isArray(value)&&value.length===2&&value.every(n=>Number.isFinite(n)&&Math.abs(n)<=8);

export function validAnnotations(marks){
 if(!Array.isArray(marks)||marks.length>maxMarks)return false;
 let points=0;
 return marks.every(mark=>{
  if(!mark||!colors.includes(mark.color))return false;
  if(mark.kind==='text')return point(mark.point)&&typeof mark.text==='string'&&
   !!mark.text.trim()&&mark.text.length<=120&&!/[\x00-\x1f\x7f]/.test(mark.text);
  if(!Array.isArray(mark.points)||mark.points.length<2||!mark.points.every(point))return false;
  points+=mark.points.length;
  return points<=maxPoints&&(mark.kind==='pen'||mark.kind==='arrow'&&mark.points.length===2);
 });
}

export function cameraPose(scene){
 const {camera,controls}=scene;
 return {position:camera.position.toArray(),target:controls.target.toArray(),up:camera.up.toArray(),
  height:(camera.top-camera.bottom)/camera.zoom};
}

export function sameAnnotationView(a,b){
 const epsilon=Math.max(a.height,b.height,1e-6)*1e-7;
 return Math.abs(a.height-b.height)<=epsilon&&['position','target','up'].every(key=>
  a[key].every((value,index)=>Math.abs(value-b[key][index])<=(key==='up'?1e-7:epsilon)));
}

export function annotationPoint(x,y,width,height){
 return [(x-width/2)/height,(y-height/2)/height].map(n=>Number(Math.max(-8,Math.min(8,n)).toFixed(5)));
}

export function annotationPixel([x,y],width,height){return [width/2+x*height,height/2+y*height];}

export class ViewAnnotations {
 constructor(scene,canvas,toolbar,button,{drawing=false}={}){
  Object.assign(this,{scene,canvas,toolbar,button,marks:[],kind:'pen',active:false});
  this.drawing=drawing;
  this.context=canvas.getContext('2d');
  this.field=key=>toolbar.querySelector('[data-annotation='+key+']');
  for(const kind of ['pen','arrow','text'])this.field(kind).onclick=()=>this.choose(kind);
  this.field('undo').onclick=()=>{
   if(this.cleared){this.marks=this.cleared;this.cleared=null;}else this.marks.pop();
   if(!this.marks.length)this.pose=null;
   this.sync();
  };
  this.field('clear').onclick=()=>{this.cleared=this.marks;this.marks=[];this.sync();};
  this.field('done').onclick=()=>{this.setActive(false);button.focus();};
  button.onclick=()=>{
   if(!this.active&&this.pose&&!this.matches())this.returnToView();
   this.setActive(!this.active);
  };
  for(const [event,action] of [['pointerdown','begin'],['pointermove','move'],['pointerup','end'],['pointercancel','cancel'],['lostpointercapture','cancel']]){
   canvas.addEventListener(event,event=>this[action](event));
  }
  this.choose('pen');
 }
 choose(kind){
  this.cancel();
  this.kind=kind;
  for(const option of ['pen','arrow','text'])this.field(option).setAttribute('aria-pressed',String(kind===option));
  this.field('label').hidden=kind!=='text';
  this.canvas.classList.toggle('placing-text',kind==='text');
 }
 setActive(active){
  this.active=active;
  if(!active)this.cancel();
  this.sync();
 }
 reset(marks=[]){
  this.cancel();
  this.marks=structuredClone(marks);
  this.cleared=null;
  this.pose=marks.length&&!this.drawing?cameraPose(this.scene):null;
  this.setActive(false);
 }
 matches(){return !this.pose||sameAnnotationView(this.pose,cameraPose(this.scene));}
 returnToView(){
  const {camera,controls,canvas}=this.scene,{position,target,up,height}=this.pose;
  camera.position.set(...position);
  controls.target.set(...target);
  camera.up.set(...up);
  this.scene.syncOrbitUp();
  const half=height/2,aspect=canvas.clientWidth/canvas.clientHeight;
  Object.assign(camera,{top:half,bottom:-half,left:-half*aspect,right:half*aspect,zoom:1});
  camera.updateProjectionMatrix();
  controls.update();
  this.scene.updateDepth();
  this.scene.invalidate();
 }
 snapshot(){
  if(this.marks.length&&!this.matches())throw Error('Return to the annotated view before saving. Select Annotate to go back.');
  return this.marks.length?structuredClone(this.marks):undefined;
 }
 sync(){
  this.toolbar.hidden=!this.active;
  this.button.classList.toggle('active',this.active);
  this.button.setAttribute('aria-pressed',String(this.active));
  this.field('undo').disabled=!this.marks.length&&!this.cleared;
  this.field('clear').disabled=!this.marks.length;
  if(!this.active)this.field('status').textContent='';
  this.render();
 }
 coordinates(event){
  const box=this.canvas.getBoundingClientRect();
  return annotationPoint(event.clientX-box.left,event.clientY-box.top,box.width,box.height);
 }
 begin(event){
  if(!this.active||event.button!==0||this.draft)return;
  if(this.marks.length>=maxMarks){this.field('status').textContent='This view has reached its annotation limit.';return;}
  const from=this.coordinates(event),color=this.field('color').value;
  if(this.kind==='text'){
   const text=this.field('text-value').value.trim();
   if(!text){this.field('status').textContent='Enter a label, then click on the view.';this.field('text-value').focus();return;}
   this.add({kind:'text',point:from,color,text});
   return;
  }
  this.pointBudget=maxPoints-this.marks.reduce((sum,mark)=>sum+(mark.points?.length||0),0);
  if(this.pointBudget<2){this.field('status').textContent='This view has reached its stroke limit.';return;}
  this.canvas.setPointerCapture(event.pointerId);
  this.pointer=event.pointerId;
  this.draft={kind:this.kind,color,points:this.kind==='arrow'?[from,from]:[from]};
 }
 move(event){
  if(!this.draft||event.pointerId!==this.pointer)return;
  const {kind,points}=this.draft,to=this.coordinates(event),from=points.at(-1);
  if(kind==='arrow')points[1]=to;
  else if(points.length<this.pointBudget&&Math.hypot(to[0]-from[0],to[1]-from[1])*this.canvas.clientHeight>=1.5)points.push(to);
  this.render();
 }
 end(event){
  if(!this.draft||event.pointerId!==this.pointer)return;
  this.move(event);
  const mark=this.draft;
  this.cancel();
  if(mark.points.length>1&&mark.points.some(p=>p.some((v,i)=>v!==mark.points[0][i])))this.add(mark);
 }
 cancel(){
  this.draft=null;
  this.pointer=null;
  if(this.context)this.render();
 }
 add(mark){
  if(!validAnnotations([...this.marks,mark]))return;
  if(!this.marks.length&&!this.drawing)this.pose=cameraPose(this.scene);
  this.marks.push(mark);
  this.cleared=null;
  this.field('status').textContent='';
  this.sync();
 }
 render(){
  if(this.active&&!this.matches()){
   this.setActive(false);
   return;
  }
  this.canvas.classList.toggle('annotating',this.active);
  const base=this.scene.canvas,visible=this.active||this.marks.length&&this.matches();
  this.canvas.hidden=!visible;
  if(!visible||!base)return;
  const {width,height}=base;
  if(this.canvas.width!==width)this.canvas.width=width;
  if(this.canvas.height!==height)this.canvas.height=height;
  const context=this.context;
  context.clearRect(0,0,width,height);
  const scale=this.drawing?height/800:height/(base.clientHeight||height||1);
  for(const mark of this.marks)this.paint(context,mark,width,height,scale);
  if(this.draft)this.paint(context,this.draft,width,height,scale);
 }
 paint(ctx,mark,width,height,scale){
  const pixel=p=>annotationPixel(p,width,height);
  ctx.lineCap='round';ctx.lineJoin='round';
  if(mark.kind==='text'){
   const [px,py]=pixel(mark.point),padding=6*scale;
   ctx.font=`600 ${15*scale}px system-ui, sans-serif`;ctx.textBaseline='top';
   const boxWidth=Math.min(ctx.measureText(mark.text).width+2*padding,width),boxHeight=25*scale;
   const x=Math.max(0,Math.min(px,width-boxWidth)),y=Math.max(0,Math.min(py,height-boxHeight));
   ctx.fillStyle='#17202bee';
   ctx.fillRect(x,y,boxWidth,boxHeight);
   if(boxWidth>2*padding){
    ctx.fillStyle=mark.color;ctx.fillText(mark.text,x+padding,y+5*scale,boxWidth-2*padding);
   }
   return;
  }
  const pixels=mark.points.map(pixel);
  ctx.beginPath();ctx.moveTo(...pixels[0]);
  for(const p of pixels.slice(1))ctx.lineTo(...p);
  if(mark.kind==='arrow'){
   const [x,y]=pixels[1], dx=x-pixels[0][0],dy=y-pixels[0][1],distance=Math.hypot(dx,dy);
   if(distance>0){
    const length=Math.min(13*scale,distance*.5),a=Math.atan2(dy,dx);
    ctx.moveTo(x-length*Math.cos(a-.52),y-length*Math.sin(a-.52));
    ctx.lineTo(x,y);ctx.lineTo(x-length*Math.cos(a+.52),y-length*Math.sin(a+.52));
   }
  }
  ctx.strokeStyle='#17202b';ctx.lineWidth=5*scale;ctx.stroke();
  ctx.strokeStyle=mark.color;ctx.lineWidth=2.8*scale;ctx.stroke();
 }
 composite(){
  const source=this.scene.canvas;
  if(!this.marks.length||!this.matches())return source;
  const composite=document.createElement('canvas');
  composite.width=source.width;composite.height=source.height;
  const context=composite.getContext('2d');
  context.drawImage(source,0,0);
  const scale=this.drawing?source.height/800:source.height/(source.clientHeight||source.height||1);
  for(const mark of this.marks)this.paint(context,mark,source.width,source.height,scale);
  return composite;
 }
 image(){return this.composite().toDataURL('image/png');}
}
