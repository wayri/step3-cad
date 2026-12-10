export function visibleRemovalSteps(result){
 const plan=result?.plan||[];
 const status=result?.engine==='browser-mesh-preview'&&result.collisionChecked===false?'preview':'clear';
 const firstUnverified=plan.findIndex(step=>step.status!==status);
 return firstUnverified<0?plan:plan.slice(0,firstUnverified);
}
export function removalOffsets(parts,result,fraction){
 const steps=visibleRemovalSteps(result),offsets=new Map(parts.map(p=>[p.id,[0,0,0]]));
 let progress=Math.max(0,Math.min(1,Number(fraction)||0))*steps.length;
 if(Math.abs(progress-Math.round(progress))<1e-9)progress=Math.round(progress);
 for(const [index,step] of steps.entries()){
  const phase=Math.max(0,Math.min(1,progress-index));
  if(!offsets.has(step.id)||!Array.isArray(step.axis)||step.axis.length!==3||!step.axis.every(Number.isFinite)||!Number.isFinite(step.distance)||step.distance<0)throw Error('Invalid removal plan');
  offsets.set(step.id,step.axis.map(v=>v*step.distance*phase||0));
 }
 return offsets;
}
export async function requestDisassembly(job,overrides={},signal,refresh=false,onProgress=()=>{}){
 const deadline=performance.now()+125000;
 let finished=false,timer;
 async function poll(){try{const response=await fetch(`/api/jobs/${job}/disassembly`,{signal});if(response.ok&&!finished)onProgress(await response.json());}catch{}finally{if(!finished&&!signal?.aborted)timer=setTimeout(poll,1200);}}
 timer=setTimeout(poll,1200);
 try{
 while(true){
  const response=await fetch(`/api/jobs/${job}/disassembly`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({overrides,refresh}),signal});
  const result=await response.json();
  if(response.status===409&&performance.now()<deadline){await new Promise((resolve,reject)=>{const done=()=>{signal?.removeEventListener('abort',abort);resolve();},timer=setTimeout(done,600),abort=()=>{clearTimeout(timer);reject(new DOMException('Cancelled','AbortError'));};signal?.addEventListener('abort',abort,{once:true});});continue;}
  if(!response.ok)throw Error(result.error||result.message||'Native removal analysis unavailable.');
  if(!Array.isArray(result.plan)||!Array.isArray(result.parts))throw Error('Invalid removal analysis');
  return result;
 }
 }finally{finished=true;clearTimeout(timer);}
}
