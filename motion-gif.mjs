import {captureInspectionView} from './inspection-view.mjs';
import {jointTravel} from './mechanism.mjs';

const framesPerSecond=10;
const maxPixels=30_000_000;

function makePalette(){
 const palette=new Uint8Array(768);
 for(let r=0;r<6;r++)for(let g=0;g<6;g++)for(let b=0;b<6;b++){
  palette.set([r*51,g*51,b*51],(r*36+g*6+b)*3);
 }
 for(let gray=0;gray<40;gray++){
  const shade=Math.round(gray*255/39);
  palette.fill(shade,(216+gray)*3,(217+gray)*3);
 }
 return palette;
}

const palette=makePalette();
const cubeLevels=Uint8Array.from({length:256},(_,value)=>Math.round(value/51));

function indexedPixels(rgba,width,height){
 const indexed=new Uint8Array(width*height);
 for(let pixel=0,offset=0;pixel<indexed.length;pixel++,offset+=4){
  const r=rgba[offset],g=rgba[offset+1],b=rgba[offset+2];
  const cube=cubeLevels[r]*36+cubeLevels[g]*6+cubeLevels[b];
  const gray=216+Math.round((r+g+b)*13/255);
  const shade=palette[gray*3];
  const cubeError=(r-palette[cube*3])**2+(g-palette[cube*3+1])**2+(b-palette[cube*3+2])**2;
  const grayError=(r-shade)**2+(g-shade)**2+(b-shade)**2;
  indexed[pixel]=grayError<cubeError?gray:cube;
 }
 return indexed;
}

function imageData(indices){
 const blocks=new Uint8Array(Math.ceil((indices.length+Math.ceil(indices.length/253)+2)*9/8));
 const codes=new Map();
 let cursor=0,pending=0,bits=0,next=258;
 const emit=code=>{
  pending|=code<<bits;
  bits+=9;
  while(bits>=8){blocks[cursor++]=pending&255;pending>>>=8;bits-=8;}
 };
 emit(256);
 let prefix=indices[0];
 for(let i=1;i<indices.length;i++){
  const index=indices[i],key=(prefix<<8)|index,code=codes.get(key);
  if(code!==undefined){prefix=code;continue;}
  emit(prefix);
  // Clear before the decoder must widen its 9-bit code words.
  if(next===511){emit(256);codes.clear();next=258;}
  else codes.set(key,next++);
  prefix=index;
 }
 emit(prefix);emit(257);
 if(bits)blocks[cursor++]=pending;
 const packet=new Uint8Array(cursor+Math.ceil(cursor/255)+2);
 packet[0]=8;
 for(let offset=0,head=1;offset<cursor;offset+=255){
  const count=Math.min(255,cursor-offset);
  packet[head++]=count;
  packet.set(blocks.subarray(offset,offset+count),head);
  head+=count;
 }
 return packet;
}

const word=value=>[value&255,value>>>8];

export class MotionGifEncoder{
 constructor(width,height,{loop=false}={}){
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>720||height>720){
   throw Error('GIF dimensions must be between 1 and 720 pixels.');
  }
  Object.assign(this,{width,height});
  this.chunks=[new Uint8Array([71,73,70,56,57,97,...word(width),...word(height),0xf7,0,0]),palette];
  this.count=0;
  if(loop)this.chunks.push(new Uint8Array([0x21,0xff,11,78,69,84,83,67,65,80,69,50,46,48,3,1,0,0,0]));
 }
 addFrame(rgba,delay){
  const {width,height}=this;
  if(rgba.length!==width*height*4||!Number.isInteger(delay)||delay<1||delay>65535){
   throw Error('Invalid GIF frame pixels or delay.');
  }
  if((this.count+1)*width*height>maxPixels||this.count>=80)throw Error('GIF frame budget exceeded.');
  this.chunks.push(
   new Uint8Array([0x21,0xf9,4,4,...word(delay),0,0,0x2c,0,0,0,0,...word(width),...word(height),0]),
   imageData(indexedPixels(rgba,width,height)),
  );
  this.count++;
 }
 finish(){
  if(!this.count)throw Error('The GIF has no frames.');
  return new Blob([...this.chunks,new Uint8Array([0x3b])],{type:'image/gif'});
 }
}

export function motionGifPlan(joint,settings,sourceWidth,sourceHeight){
 const [lo,hi]=jointTravel(joint);
 const {from=lo,to=hi,seconds=3,longEdge=480,loop=true}=settings;
 if(![from,to].every(value=>Number.isFinite(value)&&lo<=value&&value<=hi)||from===to){
  throw Error('Choose different GIF start and end positions within the joint travel.');
 }
 if(!Number.isFinite(seconds)||seconds<1||seconds>8||!Number.isInteger(longEdge)||longEdge<160||longEdge>720||typeof loop!=='boolean'){
  throw Error('GIF settings require a 1–8 second duration and a 160–720 pixel long edge.');
 }
 if(!Number.isInteger(sourceWidth)||!Number.isInteger(sourceHeight)||sourceWidth<1||sourceHeight<1){
  throw Error('The viewport is unavailable for GIF export.');
 }
 const scale=longEdge/Math.max(sourceWidth,sourceHeight);
 const width=Math.max(1,Math.round(sourceWidth*scale));
 const height=Math.max(1,Math.round(sourceHeight*scale));
 const count=Math.round(seconds*framesPerSecond);
 if(count*width*height>maxPixels)throw Error('Reduce GIF size or duration to stay within the 30 megapixel frame budget.');
 const positions=Array.from({length:count},(_,index)=>index===count-1?to:from+(to-from)*index/(count-1));
 return {width,height,positions,frameDelayCs:100/framesPerSecond,loop};
}

function viewportState(scene){
 const camera=scene.camera;
 return JSON.stringify([
  scene.canvas.width,scene.canvas.height,camera.position.toArray(),camera.quaternion.toArray(),
  camera.top,camera.right,camera.bottom,camera.left,camera.zoom,
  scene.sectionController().snapshot(),scene.parts.map(part=>part.mesh.visible),
  scene.edgeVisible,scene.explosion,scene.selected?.id,scene.scene.background?.getHex(),
 ]);
}

function drawPosition(context,width,height,joint){
 const value=Number(joint.value.toFixed(2));
 const stop=joint.value===joint.startStop||joint.value===joint.endStop;
 const label=value+(joint.kind==='revolute'?'°':' mm')+(stop?' · Stop':'');
 const fontSize=Math.min(20,Math.max(11,Math.round(Math.min(width,height)/20)));
 context.font=fontSize+'px sans-serif';
 context.textBaseline='middle';
 context.fillStyle='#17202b';
 context.fillRect(6,6,Math.min(width-12,context.measureText(label).width+14),fontSize+10);
 context.fillStyle='#fff';
 context.fillText(label,13,11+fontSize/2,Math.max(1,width-24));
}

export async function captureMotionGif({scene,pose,jointId,settings={},native=false,onPose,onProgress,signal,isCurrent=()=>true}){
 const canvas=scene.canvas,parts=scene.parts,joint=pose.joints.get(jointId);
 if(!joint)throw Error('Choose a hinge or slider to export.');
 const plan=motionGifPlan(joint,settings,canvas.width,canvas.height);
 const {width,height,positions,frameDelayCs,loop}=plan;
 const started=performance.now();
 const view=captureInspectionView(scene,{name:'Motion GIF',selected:scene.selected,filter:'auto',native});
 const initialView=viewportState(scene);
 const jointPositions=Array.from(pose.joints,([id,state])=>({id,value:state.value}));
 const original=joint.value;
 const image=document.createElement('canvas');
 Object.assign(image,{width,height});
 const context=image.getContext('2d',{alpha:false,willReadFrequently:true});
 if(!context)throw Error('The browser cannot create a GIF capture canvas.');
 const encoder=new MotionGifEncoder(width,height,{loop});
 const stillCurrent=()=>scene.parts===parts&&isCurrent();
 let moved=false;
 try{
  for(const [index,value] of positions.entries()){
   signal?.throwIfAborted();
   if(!stillCurrent()||viewportState(scene)!==initialView)throw Error('The viewport changed during GIF export.');
   if(document.hidden||scene.renderer.getContext().isContextLost())throw Error('Keep the model viewport open while exporting a GIF.');
   if(performance.now()-started>45_000)throw Error('GIF export timed out. Try a smaller image or shorter duration.');
   moved=true;
   pose.set(jointId,value);
   onPose?.();
   scene.invalidate();
   scene.render();
   // Copy in the same task as rendering while WebGL's drawing buffer is valid.
   context.drawImage(canvas,0,0,width,height);
   drawPosition(context,width,height,joint);
   encoder.addFrame(context.getImageData(0,0,width,height).data,frameDelayCs);
   onProgress?.(index+1,positions.length);
   if(index+1<positions.length)await new Promise(resolve=>setTimeout(resolve,0));
  }
  return {
   blob:encoder.finish(),
   study:{version:1,method:'authored-joint-kinematics',jointId,kind:joint.kind,
    units:joint.kind==='revolute'?'deg':'mm',jointPositions,view,...plan},
  };
 }finally{
  if(moved&&stillCurrent()){
   pose.set(jointId,original);
   onPose?.();
   scene.invalidate();
  }
 }
}
