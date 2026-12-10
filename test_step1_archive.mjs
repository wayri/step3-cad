import test from 'node:test';
import assert from 'node:assert/strict';
import {readStepProject,writeStepProject} from './step1-archive.mjs';
import {applyInspectionView,MAX_REVIEW_VIEWS,validateInspectionView} from './inspection-view.mjs';
import {annotationPoint,annotationPixel,sameAnnotationView,validAnnotations} from './annotations.mjs';

import {reviewReport} from './review-report.mjs';

const view={
 name:'Bracket fit',decoder:'browser',camera:{position:[20,-45,35],target:[3,4,5],up:[0,0,1],height:90},
 hidden:[],selected:{id:0,bounds:[0,0,0,40,20,12]},edges:true,filter:'face',
 section:{enabled:true,axis:'z',flip:false,show:true,offsets:[0,0,2],target:null},
};
const source=new File(['ISO-10303-21;\r\nEND-ISO-10303-21;'],'Bracket.step');

test('portable archive preserves exact source bytes and the saved inspection view',async()=>{
 const archive=await writeStepProject(source,validateInspectionView(view));
 assert.ok(Buffer.from(await archive.arrayBuffer()).includes('"format":"STEP3"'));
 const loaded=await readStepProject(archive);
 assert.equal(loaded.file.name,source.name);
 assert.deepEqual(await loaded.file.arrayBuffer(),await source.arrayBuffer());
 assert.deepEqual(validateInspectionView(loaded.view),view);
});

test('portable archive rejects damaged data, trailing bytes, and invalid camera state',async()=>{
 const archive=await writeStepProject(source,view);
 const bytes=new Uint8Array(await archive.arrayBuffer());
 bytes[50]^=1;
 await assert.rejects(readStepProject(new Blob([bytes])),/damaged/);
 await assert.rejects(readStepProject(new Blob([archive,new Uint8Array(1)])),/Invalid/);
 assert.throws(()=>validateInspectionView({...view,camera:{...view.camera,up:[0,0,0]}}),/orientation/);
});

test('viewport finishes travel with component references and reject malformed controls',async()=>{
 const entry={...view.selected,finish:{roughness:.34,metalness:.88,tint:'#b0c8d4'}};
 const styled={...view,appearance:[entry]};
 const archive=await writeStepProject(source,validateInspectionView(styled));
 assert.deepEqual(validateInspectionView((await readStepProject(archive)).view),styled);
 assert.throws(()=>validateInspectionView({...styled,appearance:[entry,entry]}),/viewport finish/);
 for(const finish of [{...entry.finish,roughness:-.1},{...entry.finish,tint:'external.jpg'}]){
  assert.throws(()=>validateInspectionView({...styled,appearance:[{...entry,finish}]}),/viewport finish/);
 }
});

test('view annotations preserve their tools and placement in portable archives',async()=>{
 const annotations=[
  {kind:'pen',color:'#ffbd49',points:[[0,0],[.05,.08],[.1,.2]]},
  {kind:'arrow',color:'#62ddff',points:[[.5,.3],[.1,.2]]},
  {kind:'text',color:'#f5f8ff',point:[.5,.3],text:'Bearing seat'},
 ];
 const styled={...view,annotations};
 const archive=await writeStepProject(source,validateInspectionView(styled));
 assert.deepEqual(validateInspectionView((await readStepProject(archive)).view).annotations,annotations);
 assert.equal(validAnnotations([{...annotations[0],points:Array(4097).fill([0,0])}]),false);
 assert.equal(validAnnotations([{...annotations[1],points:[[0,0],[Infinity,0]]}]),false);
 assert.equal(validAnnotations([{...annotations[2],text:'x'.repeat(121)}]),false);
 assert.throws(()=>validateInspectionView({...view,annotations:[{...annotations[0],color:'invalid'}]}),/annotations/);
});

test('markup moves with viewport size and only shows at the matching camera',()=>{
 const anchor=annotationPoint(432,300,960,600);
 assert.deepEqual(annotationPixel(anchor,1280,800),[576,400]);
 assert.equal(sameAnnotationView(view.camera,{...view.camera}),true);
 assert.equal(sameAnnotationView(view.camera,{...view.camera,position:[21,-45,35]}),false);
 assert.equal(sameAnnotationView(view.camera,{...view.camera,height:88}),false);
});

test('a review archive preserves separate named views and rejects invalid galleries',async()=>{
 const notes=[{kind:'text',color:'#ffbd49',point:[0,0],text:'Verify bore'}];
 const section={...view.section,enabled:false,axis:'x'};
 const views=[{...view,name:'Bore',annotations:notes},{...view,name:'Mount',section,hidden:[view.selected]}];
 const review={...view,review:{views,active:1}};
 const archive=await writeStepProject(source,validateInspectionView(review));
 assert.deepEqual(validateInspectionView((await readStepProject(archive)).view),review);
 for(const invalid of [{views,active:2},{views:Array(MAX_REVIEW_VIEWS+1).fill(view),active:null},{views:[review],active:0}]){
  assert.throws(()=>validateInspectionView({...view,review:invalid}),/review gallery/);
 }
});

test('restoring another review clears an earlier view’s visibility and finish overrides',()=>{
 const first={id:0,stats:{min:[0,0,0],max:[40,20,12]},mesh:{visible:true}};
 const vec=()=>({set(){return this},normalize(){return this}});
 const scene={parts:[first],origin:[0,0,0],canvas:{clientWidth:800,clientHeight:600},
  camera:{position:vec(),up:vec(),updateProjectionMatrix(){}},controls:{target:vec(),update(){}},
  setAppearances(changes){for(const [part,finish] of changes)part.appearance=finish},
  setEdges(){},syncOrbitUp(){},updateDepth(){},sectionController:()=>({restore(){}}),invalidate(){}};
 applyInspectionView(scene,{...view,hidden:[view.selected],
  appearance:[{...view.selected,finish:{roughness:.34,metalness:.88,tint:'#b0c8d4'}}]},false);
 assert.equal(first.mesh.visible,false);
 assert.equal(first.appearance.tint,'#b0c8d4');
 applyInspectionView(scene,view,false);
 assert.equal(first.mesh.visible,true);
 assert.equal(first.appearance,null);
});

test('the standalone review embeds each image and escapes user-supplied names and labels',async()=>{
 const image='data:image/jpeg;base64,YQ==';
 const report=await reviewReport('<part>',[
  {name:'Cut <view>',image,annotations:[{kind:'text',text:'<script>label</script>'}]},
  {name:'Front',image},
 ]).text();
 assert.match(report,/&lt;part&gt;/);
 assert.match(report,/&lt;script&gt;label&lt;\/script&gt;/);
 assert.doesNotMatch(report,/<script/);
 assert.equal((report.match(/src="data:image\/jpeg/g)||[]).length,2);
 assert.throws(()=>reviewReport('part',[{name:'Bad',image:'https://example.org/image'}]),/render/);
});
