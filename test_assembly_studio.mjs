import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const threeUrl = new URL('./vendor/three/build/three.module.js', import.meta.url);
registerHooks({ resolve(specifier, ctx, next) { return specifier === 'three' ? { shortCircuit: true, url: threeUrl.href } : next(specifier, ctx); } });
const THREE = await import('three');
const {
  createParametricPart,
  buildProjectTemplate,
  checkAssemblyInterferences,
  exportSceneToBinaryStl,
} = await import('./assembly-studio.mjs');
const {parseStl} = await import('./stl-mesh.mjs');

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
