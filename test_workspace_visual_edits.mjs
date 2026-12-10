import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {createWorkspaceHistory} from './workspace-history.mjs';

test('STEP face colors split shared mesh vertices without changing triangle positions',()=>{
 const code=readFileSync(new URL('./engine/step-mesh.js',import.meta.url),'utf8');
 const adapt=vm.runInNewContext(code+'\nadaptStepMeshes');
 const [part]=adapt({success:true,meshes:[{
  attributes:{position:{array:[0,0,0,1,0,0,0,1,0,1,1,0]}},
  index:{array:[0,1,2,1,3,2]},
  color:[0,1,0],
  brep_faces:[{first:0,last:0,color:[1,0,0]}],
 }]});
 const triangleColors=Array.from(part.index,id=>Array.from(part.colors.slice(id*3,id*3+3)));
 assert.deepEqual(triangleColors,[[1,0,0],[1,0,0],[1,0,0],[0,1,0],[0,1,0],[0,1,0]]);
 const coords=Array.from(part.index,id=>Array.from(part.positions.slice(id*3,id*3+3)));
 assert.deepEqual(coords,[[0,0,0],[1,0,0],[0,1,0],[1,0,0],[1,1,0],[0,1,0]]);
});

test('undo coalesces one adjustment and a new edit invalidates redo',()=>{
 const history=createWorkspaceHistory(()=>{});
 let color='original';
 function edit(next,key){
  const previous=color;
  color=next;
  history.record({key,undo:()=>{color=previous;},redo:()=>{color=next;}});
 }
 edit('red','picker');
 edit('green','picker');
 history.finish();
 edit('blue','picker');
 history.undo();
 assert.equal(color,'green');
 history.undo();
 assert.equal(color,'original');
 history.redo();
 assert.equal(color,'green');
 edit('black');
 assert.equal(history.canRedo,false);
 history.clear();
 assert.equal(history.canUndo,false);
});
