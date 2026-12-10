import {MAX_STEP_PROJECT_SOURCE} from './step1-archive.mjs';

const maxArchiveBytes=MAX_STEP_PROJECT_SOURCE+512*1024+1024;
const isProjectName=name=>typeof name==='string'&&/\.step3$/i.test(name);
const revision=async file=>{
 if(file.size>maxArchiveBytes)throw Error('Choose a .step3 destination within the inspection archive size limit.');
 const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
};
const conflict=()=>Error('The project changed on disk. Reopen it or choose a different file with Save As.');

export async function bindProjectFile(handle,file){
 if(handle?.kind!=='file'||!isProjectName(handle.name))return null;
 return {handle,revision:await revision(file??await handle.getFile())};
}

export function pickProjectDestination(picker,suggestedName,startIn){
 return picker({
  id:'step3-cad-project',
  suggestedName,
  ...(startIn?{startIn}:{}),
  types:[{description:'step3 CAD inspection project',accept:{'application/zip':['.step3']}}],
  excludeAcceptAllOption:true,
 });
}

export async function saveProjectFile(destination,makeArchive,{confirmPermission=false,isCurrent=()=>true}={}){
 if(!destination||!isProjectName(destination.handle?.name))throw Error('Choose a .step3 project file.');
 const {handle}=destination;
 if(confirmPermission&&typeof handle.requestPermission==='function'
     &&await handle.requestPermission({mode:'readwrite'})!=='granted'){
  throw Error('Write permission was declined. Use Save As to choose a writable destination.');
 }
 const checkCurrent=()=>{
  if(!isCurrent())throw Error('The workspace changed before the save completed.');
 };
 const assertRevision=async()=>{
  if(await revision(await handle.getFile())!==destination.revision)throw conflict();
 };
 checkCurrent();
 await assertRevision();
 const file=await makeArchive();
 const savedRevision=await revision(file);
 checkCurrent();
 const stream=await handle.createWritable({mode:'exclusive'});
 try{
  await stream.write(file);
  await assertRevision();
  checkCurrent();
  await stream.close();
 }catch(error){
  try{await stream.abort();}catch{}
  throw error;
 }
 return {handle,revision:savedRevision};
}
