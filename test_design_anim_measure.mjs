import {fileURLToPath} from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createRequire, registerHooks} from 'node:module';

const threeUrl = new URL('./vendor/three/build/three.module.js', import.meta.url);
registerHooks({ resolve(specifier, ctx, next) { return specifier === 'three' ? { shortCircuit: true, url: threeUrl.href } : next(specifier, ctx); } });
const THREE = await import('three');
const {
  planeBasis,
  buildSketchProfile,
  extrudeSketch,
  revolveSketch,
  DatumPlaneOverlay,
  exportSceneToStep,
} = await import('./cad-design-engine.mjs');
const {ColorAnimationPlayer} = await import('./color-animation.mjs');
const {evaluateBrowserProbe} = await import('./browser-measurements.mjs');
const {meshStats} = await import('./geometry.mjs');

function makeMockScene(partDefs) {
  const root = new THREE.Group();
  const threeScene = new THREE.Scene();
  threeScene.add(root);
  const parts = partDefs.map((p, id) => {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
    geom.setIndex(new THREE.BufferAttribute(p.index, 1));
    geom.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(...(p.color || [0.5, 0.6, 0.7])) });
    const mesh = new THREE.Mesh(geom, mat);
    root.add(mesh);
    return {
      ...p,
      id,
      geometry: geom,
      material: mat,
      color: mat.color.clone(),
      mesh,
      mid: new THREE.Vector3(
        (p.stats.min[0] + p.stats.max[0]) / 2,
        (p.stats.min[1] + p.stats.max[1]) / 2,
        (p.stats.min[2] + p.stats.max[2]) / 2
      ),
    };
  });
  return {
    scene: threeScene,
    root,
    origin: [0, 0, 0],
    center: new THREE.Vector3(0, 0, 0),
    radius: 50,
    parts,
    invalidate() {},
  };
}

test('datum planes toggle visibility, switch XY/XZ/YZ, and preview rotated sketches', () => {
  const sk = buildSketchProfile('rectangle', { width: 40, height: 20, offsetU: 5, offsetV: -3, rotationDeg: 45, plane: 'XZ', planeOffset: 10 });
  assert.equal(sk.points.length, 4);
  assert.equal(sk.plane, 'XZ');
  const mock = makeMockScene([]);
  const overlay = new DatumPlaneOverlay(mock);
  assert.equal(overlay.group.visible, false);
  overlay.setVisible(true);
  assert.equal(overlay.group.visible, true);
  overlay.setActive('XZ', 10);
  overlay.showSketchPreview(sk);
  assert.ok(overlay.sketchLine);
  overlay.setVisible(false);
  assert.equal(overlay.group.visible, false);
});

test('extrudeSketch and revolveSketch create valid solids on XY/XZ/YZ planes', () => {
  const rect = buildSketchProfile('rectangle', { width: 30, height: 20, plane: 'XY', planeOffset: 5 });
  const box = extrudeSketch(rect, { depth: 12 });
  assert.ok(Math.abs(box.stats.size[0] - 30) < 1e-3);
  assert.ok(Math.abs(box.stats.size[1] - 20) < 1e-3);
  assert.ok(Math.abs(box.stats.size[2] - 12) < 1e-3);
  assert.ok(Math.abs(box.stats.volume - 7200) < 1);

  const poly = buildSketchProfile('polygon', { radius: 8, sides: 6, plane: 'XZ' });
  const ring = revolveSketch(poly, { angleDeg: 360, radialOffset: 16, segments: 24 });
  assert.ok(ring.stats.triangles > 100);
  assert.ok(ring.stats.area > 0);
});

test('exportSceneToStep outputs valid ISO-10303-21 AP214 STEP readable by real OCCT WASM', async () => {
  const rect = buildSketchProfile('rectangle', { width: 40, height: 25, plane: 'XY' });
  const solid = extrudeSketch(rect, { depth: 10, name: 'TestBlock', color: [0.2, 0.6, 0.9] });
  const mock = makeMockScene([solid]);
  const stepText = exportSceneToStep(mock, 'TestBlock');
  assert.ok(stepText.startsWith('ISO-10303-21;'));
  assert.ok(stepText.includes('MANIFOLD_SOLID_BREP'));
  assert.ok(stepText.includes('COLOUR_RGB'));

  // Re-import through the REAL occt-import-js WASM kernel!
  const require = createRequire(import.meta.url);
  const initOcct = require(fileURLToPath(new URL('./engine/occt/occt-import-js.js', import.meta.url)));
  const occt = await initOcct({ locateFile: () => fileURLToPath(new URL('./engine/occt/occt-import-js.wasm', import.meta.url)) });
  const bytes = new TextEncoder().encode(stepText);
  const res = occt.ReadStepFile(bytes, { linearUnit: 'millimeter' });
  assert.equal(res.success, true);
  assert.equal(res.meshes.length, 1);
  assert.equal(res.meshes[0].brep_faces.length, 6, 'coplanar triangles must merge into 6 clean rectangular faces');
  const pos = Float32Array.from(res.meshes[0].attributes.position.array);
  const idx = Uint32Array.from(res.meshes[0].index.array);
  const st = meshStats(pos, idx);
  assert.ok(Math.abs(st.size[0] - 40) < 0.05, `X size ${st.size[0]}`);
  assert.ok(Math.abs(st.size[1] - 25) < 0.05, `Y size ${st.size[1]}`);
  assert.ok(Math.abs(st.size[2] - 10) < 0.05, `Z size ${st.size[2]}`);
});

test('ColorAnimationPlayer animates colors and transforms and restores cleanly', () => {
  const rect = buildSketchProfile('rectangle', { width: 20, height: 20, plane: 'XY' });
  const solid = extrudeSketch(rect, { depth: 10, color: [0.2, 0.3, 0.4] });
  const mock = makeMockScene([solid]);
  const origHex = mock.parts[0].material.color.getHex();
  const anim = new ColorAnimationPlayer(mock);
  for (const preset of ['thermal-ramp', 'rainbow-cycle', 'highlight-sequence', 'explode-pulse', 'turntable', 'custom']) {
    anim.preset = preset;
    anim.apply(0.5);
  }
  assert.notEqual(mock.parts[0].material.color.getHex(), origHex);
  anim.restore();
  assert.equal(mock.parts[0].material.color.getHex(), origHex);
  assert.equal(mock.parts[0].mesh.position.length(), 0);
});

test('browser advanced measurements compute wall thickness, thinness, and surface curvature', () => {
  // 30 x 20 x 8 mm box -> thickness along Z should be 8 mm, minimum thinness should be 8 mm
  const rect = buildSketchProfile('rectangle', { width: 30, height: 20, plane: 'XY' });
  const solid = extrudeSketch(rect, { depth: 8 });
  const mock = makeMockScene([solid]);
  const part = mock.parts[0];

  const thick = evaluateBrowserProbe('thickness', { part, point: [0, 0, 8], normal: [0, 0, 1] });
  assert.equal(thick.state, 'ready');
  assert.ok(Math.abs(thick.value - 8) < 0.05, `expected ~8 mm thickness, got ${thick.value}`);

  const thin = evaluateBrowserProbe('thinness', { part, point: [0, 0, 8], normal: [0, 0, 1] });
  assert.equal(thin.state, 'ready');
  assert.ok(Math.abs(thin.value - 8) < 0.05, `expected ~8 mm thinness, got ${thin.value}`);

  // Sphere R = 10 mm -> curvature ~ 0.1 mm^-1, radius ~ 10 mm
  const sphereGeom = new THREE.SphereGeometry(10, 32, 24);
  const spherePos = Float32Array.from(sphereGeom.attributes.position.array);
  const sphereIdx = Uint32Array.from(sphereGeom.index.array);
  sphereGeom.dispose();
  const sphereMock = makeMockScene([{
    objectId: 's1', name: 'Sphere', positions: spherePos, index: sphereIdx,
    stats: meshStats(spherePos, sphereIdx),
  }]);
  const curv = evaluateBrowserProbe('curvature', { part: sphereMock.parts[0], point: [10, 0, 0], normal: [1, 0, 0] });
  assert.equal(curv.state, 'ready');
  assert.ok(curv.value > 0.05 && curv.value < 0.15, `expected ~0.1 mm^-1 curvature, got ${curv.value}`);
});
