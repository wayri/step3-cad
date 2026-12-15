import test from 'node:test'
import assert from 'node:assert/strict'
import {features,snap,measure} from './drawing-measure.mjs'
import {parseDxf} from './drawing-viewer.mjs'

function model(...records) {
  return parseDxf([0,'SECTION',2,'HEADER',9,'$INSUNITS',70,1,0,'ENDSEC',0,'SECTION',2,'ENTITIES',
    ...records.flat(),0,'ENDSEC',0,'EOF'].join('\n'))
}
const line=(x,y,u,v)=>[0,'LINE',10,x,20,y,11,u,21,v]
const circle=(r,x=0)=>[0,'CIRCLE',8,String(r),10,x,20,0,40,r]
const pick=(items,mode,...points)=>measure(mode,points.map(p=>snap(items,p,.1,mode)))
test('DXF dimensions use source radius and actual annular area',()=>{
  const source=model(circle(7),circle(10),circle(4,1))
  assert.equal(source.insunits,1)
  const items=features(source)
  assert.deepEqual(pick(items,'ring',[7,0],[10,0]).values.map(v=>v[1]),[3,14,20,Math.PI*51])
  assert.equal(pick(items,'diameter',[0,7]).values[0][1],14)
  assert.throws(()=>pick(items,'ring',[7,0],[5,0]),/concentric/)
  assert.throws(()=>pick(items,'ring',[7,0],[0,7]),/concentric/)
  assert.equal(snap(features(source,new Set(['7'])),[0,7],.1,'radius'),null)
})
test('arc through zero excludes the opposite quadrant and snaps to endpoints',()=>{
  const items=features(model([0,'ARC',10,0,20,0,40,5,50,270,51,90]))
  assert.equal(snap(items,[-5,0],.01),null)
  assert.equal(snap(items,[0,-5],.01).kind,'Endpoint')
  assert.equal(pick(items,'radius',[5,0]).values[0][1],5)
  assert.equal(snap(items,[0,0],.01).kind,'Center')
})
test('crossing, perpendicular, closed corners, midpoint and edge projection',()=>{
  const items=features(model([0,'LWPOLYLINE',70,1,10,0,20,0,10,10,20,0,10,10,20,10],line(3,-1,3,4)))
  assert.deepEqual(snap(items,[3,.01],.1).p,[3,0])
  assert.equal(snap(items,[0,0],.1).kind,'Corner')
  assert.equal(snap(items,[5,5],.1).kind,'Midpoint')
  assert.deepEqual(snap(items,[7.02,.01],.1,'distance',[7,3]).p,[7,0])
  const edge=snap(items,[7.02,.01],.1,'distance',null,'edge')
  assert.ok(Math.abs(edge.p[0]-7.02)<1e-12 && edge.p[1]===0)
  assert.equal(measure('length',[edge]).values[0][1],10)
})
test('parallel spacing is perpendicular, and skew lines are rejected',()=>{
  const items=features(model(line(0,0,3,4),line(7,1,4,-3),line(0,3,1,3)))
  assert.equal(pick(items,'width',[0,0],[7,1]).values[0][1],5)
  assert.throws(()=>pick(items,'width',[0,0],[0,3]),/parallel/)
  assert.equal(measure('angle',[[0,1],[0,0],[1,0]].map(p=>({p}))).values[0][1],90)
})
