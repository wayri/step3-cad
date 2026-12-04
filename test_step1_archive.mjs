import test from 'node:test';
import assert from 'node:assert/strict';
import {readStep1,writeStep1} from './step1-archive.mjs';
import {validateInspectionView} from './inspection-view.mjs';

const view={
 name:'Bracket fit',decoder:'browser',camera:{position:[20,-45,35],target:[3,4,5],up:[0,0,1],height:90},
 hidden:[],selected:{id:0,bounds:[0,0,0,40,20,12]},edges:true,filter:'face',
 section:{enabled:true,axis:'z',flip:false,show:true,offsets:[0,0,2],target:null},
};
const source=new File(['ISO-10303-21;\r\nEND-ISO-10303-21;'],'Bracket.step');

test('portable archive preserves exact source bytes and the saved inspection view',async()=>{
 const archive=await writeStep1(source,validateInspectionView(view));
 const loaded=await readStep1(archive);
 assert.equal(loaded.file.name,source.name);
 assert.deepEqual(await loaded.file.arrayBuffer(),await source.arrayBuffer());
 assert.deepEqual(validateInspectionView(loaded.view),view);
});

test('portable archive rejects damaged data, trailing bytes, and invalid camera state',async()=>{
 const archive=await writeStep1(source,view);
 const bytes=new Uint8Array(await archive.arrayBuffer());
 bytes[50]^=1;
 await assert.rejects(readStep1(new Blob([bytes])),/damaged/);
 await assert.rejects(readStep1(new Blob([archive,new Uint8Array(1)])),/Invalid/);
 assert.throws(()=>validateInspectionView({...view,camera:{...view.camera,up:[0,0,0]}}),/orientation/);
});

test('viewport finishes travel with component references and reject malformed controls',async()=>{
 const entry={...view.selected,finish:{roughness:.34,metalness:.88,tint:'#b0c8d4'}};
 const styled={...view,appearance:[entry]};
 const archive=await writeStep1(source,validateInspectionView(styled));
 assert.deepEqual(validateInspectionView((await readStep1(archive)).view),styled);
 assert.throws(()=>validateInspectionView({...styled,appearance:[entry,entry]}),/viewport finish/);
 for(const finish of [{...entry.finish,roughness:-.1},{...entry.finish,tint:'external.jpg'}]){
  assert.throws(()=>validateInspectionView({...styled,appearance:[{...entry,finish}]}),/viewport finish/);
 }
});
