import {EcadPanel} from './ecad-panel.mjs';
import {icons} from './ui-icons.mjs';

export class EcadWorkspace {
 constructor(context){
  this.context=context;this.reviewProject=null;
  this.frame=document.getElementById('ecad-review-frame');
  this.panel=new EcadPanel(document.getElementById('ecad-panel'),{
   notice:context.notice,onLoad:result=>this.load(result),onSelect:uuid=>this.select(uuid),
   onReview:url=>this.review(url),
   onEnclosure:(project,placement)=>this.mechanical(project,placement,true),
   onCheck:(project,placement)=>this.mechanical(project,placement,false),
  });
  document.getElementById('ecad-review-close').onclick=()=>this.closeReview();
  this.frame.onload=()=>this.theme();
  window.addEventListener('message',event=>{
   const data=event.data;
   if(event.source!==this.frame.contentWindow||!this.reviewProject||data?.projectId!==this.reviewProject)return;
   if(data.type==='step1:ecad-ready')this.theme();
   else if(document.body.classList.contains('ecad-review-active')&&data.type==='step1:ecad-selection'&&typeof data.uuid==='string'&&data.uuid!==context.selected()?.ecadUuid)this.select(data.uuid);
  });
 }
 async open(){await this.panel.refresh();}
 async load(result){
  const id=typeof result.job==='string'?result.job:result.job?.id;
  if(!id)throw Error('The PCB build returned no native geometry job.');
  this.context.prepare();this.closeReview();this.context.busy(true);
  try{
   const importer=this.context.importer;await importer.cancel();importer.active=new AbortController();
   await importer.loadJob(id,result.project.boardPath.replace(/\.kicad_pcb$/i,'')+' · ECAD assembly.brep',importer.serial);
   this.panel.acceptProject(result.project);this.context.openPanel();
   const scene=this.context.scene,width=scene.canvas.clientWidth,drawer=document.getElementById('inspector').getBoundingClientRect().width;
   scene.fit();scene.camera.zoom*=Math.max(140,width-drawer-24)/width;
   scene.camera.updateProjectionMatrix();scene.camera.updateMatrixWorld();
   const shift=scene.controls.target.clone().setFromMatrixColumn(scene.camera.matrixWorld,0).multiplyScalar(drawer*.5*scene.worldPerPixel());
   scene.camera.position.add(shift);scene.controls.target.add(shift);scene.controls.update();scene.invalidate();
  }finally{this.context.busy(false);}
 }
 select(uuid){
  const parts=this.context.scene.parts.filter(p=>p.ecadUuid===uuid);
  if(!parts.length){this.panel.selectComponent(uuid);this.context.notice('This footprint has no loaded MCAD solid. Check model coverage.');return;}
  this.context.select(parts[0]);
 }
 selected(part){
  if(!part?.ecadUuid)return;
  this.panel.selectComponent(part.ecadUuid);
  if(this.reviewProject)this.frame.contentWindow?.postMessage({type:'step1:select',projectId:this.reviewProject,uuid:part.ecadUuid},'*');
 }
 review(url){
  this.context.prepare();this.context.closePanels();this.reviewProject=this.panel.project.id;
  const linked=this.panel.project.geometry?.jobId===this.context.importer.currentJob;
  document.body.classList.add('ecad-review-active');document.body.classList.toggle('ecad-review-linked',linked);
  document.getElementById('ecad-review').hidden=false;document.getElementById('ecad-mode').setAttribute('aria-pressed','true');document.getElementById('inspect-mode').setAttribute('aria-pressed','false');
  document.getElementById('ecad-review-heading').textContent=linked?'Linked ECAD and MCAD':'ECAD review';
  if(this.frame.getAttribute('src')!==url)this.frame.src=url;else this.theme();
  if(linked)requestAnimationFrame(()=>{this.context.scene.resize();this.context.scene.fit();});
 }
 closeReview(){
  document.getElementById('ecad-review').hidden=true;
  document.body.classList.remove('ecad-review-active','ecad-review-linked');
  this.context.scene.resize();
 }
 theme(){
  if(!this.reviewProject)return;
  const css=getComputedStyle(document.body),tokens={};
  for(const name of ['--bg','--panel','--chrome','--raised','--line','--ink','--muted','--accent'])tokens[name]=css.getPropertyValue(name).trim();
  this.frame.contentWindow?.postMessage({type:'step1:theme',projectId:this.reviewProject,theme:document.body.classList.contains('light')?'light':'dark',tokens,icons:{info:icons.info,tree:icons.tree}},'*');
 }
 async mechanical(project,placement,attach){
  const jobId=attach?this.context.importer.currentJob:null;
  if(attach&&(!jobId||jobId===project.geometry?.jobId))throw Error('Open the enclosure CAD file first, then attach it to this PCB project.');
  const result=await this.panel.request(`/api/ecad/projects/${project.id}/mechanical`,{jobId,placement});
  await this.load(result);
  const checks=result.checks;
  if(checks)this.context.notice(`${checks.interferences.length} enclosure interference(s); ${checks.coverage.complete?'complete':'incomplete'} component model coverage.`,Boolean(checks.interferences.length||!checks.coverage.complete));
 }
}
