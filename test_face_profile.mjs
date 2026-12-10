import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
registerHooks({resolve(specifier,context,next){
 return specifier==='three'?{shortCircuit:true,url:new URL('./vendor/three/build/three.module.js',import.meta.url).href}:next(specifier,context);
}});
import {extractFaceProfile,faceProfileDxf,faceProject,readFaceProject} from './face-profile.mjs';
import {parseDxf} from './drawing-viewer.mjs';
const {buildExtractedSketch,extrudeSketch,revolveSketch}=await import('./cad-design-engine.mjs');

function fixture(){
 const points=[[0,0],[40,0],[40,30],[0,30],[10,10],[20,10],[20,18],[10,18]];
 const indices=[];
 for(let i=0;i<4;i++){const j=(i+1)%4;indices.push(i,j,i+4,j,j+4,i+4);}
 return {kind:'face',face:{type:'Planar CAD surface',id:0,first:0,last:7,normal:[0,-1,0]},part:{
  stats:{size:[40,0,30]},geometry:{index:{array:indices},
   getAttribute:()=>({getX:i=>points[i][0],getY:()=>4,getZ:i=>points[i][1]})},
 }};
}
test('face-local DXF closes both outlines, excludes interior mesh edges and uses millimetres',()=>{
 const profile=extractFaceProfile(fixture());
 assert.equal(profile.loops.length,2);
 assert.deepEqual(profile.loops[0],[[0,0],[40,0],[40,30],[0,30]]);
 const dxf=faceProfileDxf(profile);
 assert.equal((dxf.match(/LWPOLYLINE/g)||[]).length,2);
 assert.ok(dxf.includes('$INSUNITS\n70\n4'));
 assert.ok(parseDxf(dxf));
 const solid=extrudeSketch(buildExtractedSketch(profile.loops),{depth:6});
 assert.equal(solid.stats.closed,true);
 assert.ok(Math.abs(solid.stats.volume-6720)<1e-8);
 assert.throws(()=>revolveSketch(buildExtractedSketch(profile.loops)),/without holes/);
});

test('native DXF retains a line, a circular edge and an arc as entities',()=>{
 const snap=fixture();
 snap.face.type='Plane';snap.face.edgeIds=[3,5,8];snap.part.stats.exact=true;
 const line=[[0,4,0],[40,4,0]], circle=[[18,4,14],[12,4,14],[18,4,14]];
 const arc=[[23,4,20],[20,4,23],[17,4,20]];
 snap.part.edges=[
  {id:3,type:'Line',points:line},
  {id:5,type:'Circle',radius:3,points:circle,signature:circle},
  {id:8,type:'Circle',radius:3,points:arc,signature:arc},
 ];
 const dxf=faceProfileDxf(extractFaceProfile(snap));
 for(const entity of ['LINE','CIRCLE','ARC'])assert.match(dxf,new RegExp('0\\n'+entity+'\\n'));
 assert.ok(parseDxf(dxf));
});

test('profile projects reopen edited coordinates and plane and reject invalid or curved inputs',async()=>{
 const profile=extractFaceProfile(fixture());
 const project=faceProject('Bracket',profile.loops,'XZ',6);
 const reopened=await readFaceProject(new File([JSON.stringify(project)],'Bracket.step3-profile.json'));
 assert.deepEqual(reopened,project);
 assert.throws(()=>faceProject('Bad',[[[0,0],[4,4],[0,5],[5,0]]]),/cross/);
 const snap=fixture();snap.face.type='Cylinder';
 assert.throws(()=>extractFaceProfile(snap),/planar CAD/);
});
