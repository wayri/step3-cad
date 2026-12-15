import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const threeUrl = new URL('./vendor/three/build/three.module.js', import.meta.url);
registerHooks({ resolve(specifier, ctx, next) { return specifier === 'three' ? { shortCircuit: true, url: threeUrl.href } : next(specifier, ctx); } });
const THREE = await import('three');
const {
  createParametricPart,
  captureStudio,
  readStudio,
  buildProjectTemplate,
  checkAssemblyInterferences,
  exportSceneToBinaryStl,
} = await import('./assembly-studio.mjs');
const {parseStl} = await import('./stl-mesh.mjs');
const {exportSceneToStep} = await import('./cad-design-engine.mjs');

function makeMockScene(partDefs) {
  const parts = partDefs.map((p, id) => {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
    geom.setIndex(new THREE.BufferAttribute(p.index, 1));
    const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial());
    return { ...p, id, geometry: geom, mesh };
  });
  return { origin: [0, 0, 0], parts };
}

test('Studio saves hidden components and rejects malformed geometry and transforms', () => {
  const scene = makeMockScene([createParametricPart('box', {name:'Hidden bracket'})]);
  const part = scene.parts[0];
  part.color = new THREE.Color(0x4578bb);
  part.materialOverride = {name:'Aluminum',densityKgM3:2700};
  part.mesh.visible = false;
  part.mesh.position.set(10, 20, 30);
  part.mesh.rotation.z = Math.PI / 4;
  assert.throws(() => exportSceneToStep(scene), /No visible/);
  assert.match(exportSceneToStep(scene, 'Fixture', {includeHidden:true}), /Hidden bracket/);
  const design = JSON.parse(JSON.stringify(captureStudio(scene,'Fixture')));
  const [restored] = readStudio(design).parts;
  assert.deepEqual(restored.meta.color, part.color.toArray());
  assert.deepEqual(restored.meta.materialOverride, part.materialOverride);
  assert.throws(()=>readStudio({...design,parts:[{...design.parts[0],materialOverride:{name:'bad',densityKgM3:-1}}]}));
  assert.deepEqual(restored.position, [10,20,30]);
  assert.deepEqual(restored.quaternion, part.mesh.quaternion.toArray());
  assert.deepEqual(restored.vertices, part.geometry.attributes.position.array);
  for(const patch of [{index:[0,1,99999]}, {quaternion:[0,0,0,0]}, {position:[0,0,Infinity]}]){
    assert.throws(()=>readStudio({...design,parts:[{...design.parts[0],...patch}]}), /Invalid Assembly/);
  }
});

test('createParametricPart generates valid closed geometry for all part types', () => {
  for (const kind of ['box', 'cylinder', 'sphere', 'cone', 'torus', 'tube', 'gear', 'tray', 'plate']) {
    const part = createParametricPart(kind);
    assert.ok(part.positions.length >= 9, `${kind} has vertices`);
    assert.ok(part.index.length >= 3, `${kind} has triangles`);
    assert.ok(part.stats.area > 0, `${kind} has positive surface area`);
  }
});

test('buildProjectTemplate builds blank-part, mcad-assembly, ecad-mcad, and gear-train', () => {
  assert.equal(buildProjectTemplate('blank-part').parts.length, 1);
  assert.equal(buildProjectTemplate('mcad-assembly').parts.length, 5);
  assert.ok(buildProjectTemplate('ecad-mcad').parts.length >= 5);
  const gears = buildProjectTemplate('gear-train');
  assert.equal(gears.parts.length, 3);
  assert.equal(gears.joints.length, 2);
});

test('checkAssemblyInterferences detects overlapping parts and measures positive clearance', () => {
  const a = createParametricPart('box', { name: 'A', width: 20, depth: 20, height: 10, origin: [0, 0, 0] });
  const bClear = createParametricPart('box', { name: 'B', width: 20, depth: 20, height: 10, origin: [25, 0, 0] });
  const clearScene = makeMockScene([a, bClear]);
  const clearRes = checkAssemblyInterferences(clearScene);
  assert.equal(clearRes.interferences.length, 0);
  assert.ok(Math.abs(clearRes.minPositive.distanceMm - 5) < 1e-3);

  const bHit = createParametricPart('box', { name: 'B_Hit', width: 20, depth: 20, height: 10, origin: [10, 0, 0] });
  const hitScene = makeMockScene([a, bHit]);
  const hitRes = checkAssemblyInterferences(hitScene);
  assert.equal(hitRes.interferences.length, 1);
  assert.ok(hitRes.interferences[0].overlapMm3 > 100);
});

test('exportSceneToBinaryStl produces a valid parseable binary STL of the combined assembly', async () => {
  const tpl = buildProjectTemplate('mcad-assembly');
  const mockScene = makeMockScene(tpl.parts);
  const blob = exportSceneToBinaryStl(mockScene);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const parsed = parseStl(bytes);
  assert.ok(parsed.index.length > 100);
});

test('viewport outlines produce closed extrusions and capped revolutions', async () => {
  const {buildSketchProfile, extrudeSketch, revolveSketch} = await import('./cad-design-engine.mjs');
  const sketch = buildSketchProfile('custom', {points:[[22,5],[42,5],[42,17],[22,17]], plane:'XZ', planeOffset:5});
  const extrude = extrudeSketch(sketch, {depth:6});
  assert.deepEqual(extrude.stats.size,[20,6,12]);
  assert.equal(extrude.stats.volume,1440);
  for (const angleDeg of [90,360]) {
    const revolve = revolveSketch(sketch, {angleDeg,radialOffset:8});
    const expected = (angleDeg/360)*Math.PI*(28**2-8**2)*12;
    assert.equal(revolve.stats.closed,true);
    assert.ok(Math.abs(revolve.stats.volume/expected-1)<0.006);
  }
  assert.throws(() => buildSketchProfile('custom', {points:[[0,0],[6,5],[0,6],[4,0]]}), /crosses/);
});
