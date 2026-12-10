import assert from 'node:assert/strict';
import test from 'node:test';
import {bindProjectFile,pickProjectDestination,saveProjectFile} from './project-files.mjs';

function project(name='inspection.step3'){
 let contents='old',staged=null;
 const state={permission:'granted',requested:0,opened:0,aborted:0};
 return {
  state,kind:'file',name,
  change(value){contents=value;},
  async getFile(){return new File([contents],name,{lastModified:123});},
  async requestPermission(options){
   assert.deepEqual(options,{mode:'readwrite'});
   state.requested++;
   return state.permission;
  },
  async createWritable(options){
   assert.deepEqual(options,{mode:'exclusive'});
   state.opened++;
   return {
    async write(blob){staged=await blob.text();state.onWrite?.();},
    async close(){contents=staged;},
    async abort(){state.aborted++;staged=null;},
   };
  },
 };
}
const archive=text=>()=>new Blob([text]);

test('save updates only the bound project and advances its revision',async()=>{
 const handle=project();
 const first=await bindProjectFile(handle);
 const second=await saveProjectFile(first,archive('new'),{confirmPermission:true});
 assert.equal(handle.state.requested,1);
 assert.equal(await (await handle.getFile()).text(),'new');
 assert.notEqual(first.revision,second.revision);
 await assert.rejects(saveProjectFile(first,archive('stale')),/changed on disk/);
 assert.equal(handle.state.opened,1);
 await saveProjectFile(second,archive('newer'));
 assert.equal(await (await handle.getFile()).text(),'newer');
});

test('refuse same-size external writes, mid-save changes, and workspace replacement',async()=>{
 const handle=project();
 const initial=await bindProjectFile(handle);
 handle.change('ext');
 await assert.rejects(saveProjectFile(initial,archive('new')),/changed on disk/);
 assert.equal(handle.state.opened,0);
 const destination=await bindProjectFile(handle);
 handle.state.onWrite=()=>handle.change('sync');
 await assert.rejects(saveProjectFile(destination,archive('new')),/changed on disk/);
 assert.equal(handle.state.aborted,1);
 assert.equal(await (await handle.getFile()).text(),'sync');
 delete handle.state.onWrite;
 const current=await bindProjectFile(handle);
 let active=true;
 handle.state.onWrite=()=>{active=false;};
 await assert.rejects(saveProjectFile(current,archive('new'),{isCurrent:()=>active}),/workspace changed/);
 assert.equal(handle.state.aborted,2);
 assert.equal(await (await handle.getFile()).text(),'sync');
});

test('permission denial and non-current extensions never open a writer',async()=>{
 const handle=project();
 handle.state.permission='denied';
 await assert.rejects(saveProjectFile(await bindProjectFile(handle),archive('new'),{confirmPermission:true}),/declined/);
 assert.equal(handle.state.opened,0);
 for(const name of ['inspection.step1','model.step','model.stl']){
  assert.equal(await bindProjectFile(project(name)),null);
 }
 const result=await pickProjectDestination(options=>{
  assert.equal(options.suggestedName,'inspection.step3');
  assert.equal(options.startIn,handle);
  assert.deepEqual(options.types[0].accept['application/zip'],['.step3']);
  return handle;
 },'inspection.step3',handle);
 assert.equal(result,handle);
});
