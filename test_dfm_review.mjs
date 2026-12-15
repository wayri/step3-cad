import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const threeUrl = new URL('./vendor/three/build/three.module.js', import.meta.url);
registerHooks({ resolve(specifier, ctx, next) { return specifier === 'three' ? { shortCircuit: true, url: threeUrl.href } : next(specifier, ctx); } });
const THREE = await import('three');
const {createParametricPart} = await import('./assembly-studio.mjs');
const {runDfmAnalysis, applyDfmHeatmap} = await import('./dfm-analysis.mjs');
const {QuickReviewController} = await import('./quick-review.mjs');

test('Wall rays take the nearest exit and always restore the display material', () => {
  const scene = makeMockScene([createParametricPart('box',{width:10,depth:10,height:2})]);
  const part = scene.parts[0], side = part.material.side;
  part.mesh.raycast = (ray,hits) => hits.push({distance:5},{distance:0},{distance:2});
  assert.equal(runDfmAnalysis(scene).summary.minWallMm,2);
  part.mesh.raycast = () => { throw Error('sample failed'); };
  assert.throws(()=>runDfmAnalysis(scene),/sample failed/);
  assert.equal(part.material.side,side);
});

test('Asymmetric solid uses a transformed volume centroid, not the box center', () => {
  const scene = makeMockScene([{positions:new Float32Array([0,0,0,4,0,0,0,8,0,0,0,12]),
    index:new Uint32Array([0,2,1,0,1,3,1,2,3,2,0,3]),stats:{closed:true,volume:64}}]);
  scene.origin=[100,200,300];
  scene.parts[0].mesh.rotation.z=Math.PI/2;
  scene.parts[0].mesh.position.x=10;
  const ctrl = new QuickReviewController(scene);
  assert.deepEqual(ctrl.setBoundsAndComOverlay(true).comMm,[108,201,303]);
  scene.parts[0].stats.closed=false;
  assert.equal(ctrl.setBoundsAndComOverlay(true).comMm,null);
});

test('Mixed densities, scope, custom mass and signed process margins', () => {
  const scene = makeMockScene([0,1].map(i=>createParametricPart('box',{name:'Box '+i,width:10,depth:10,height:10})));
  scene.selected=null;
  scene.parts[1].mesh.position.x=20;
  scene.parts[0].materialOverride={densityKgM3:1000};
  scene.parts[1].cadMaterial={densityKgM3:3000};
  const ctrl = new QuickReviewController(scene);
  const info=ctrl.setBoundsAndComOverlay(true);
  assert.equal(info.comMm[0],15);
  const report=runDfmAnalysis(scene);
  assert.equal(report.summary.estimatedMassG,4);
  assert.equal(report.parts[1].massShare,0.75);
  assert.equal(report.summary.closestSeparatedBoxes.distanceMm,10);
  assert.deepEqual(report.summary.envelopeMarginMm,[220,240,240]);
  scene.parts[1].mesh.position.x=300;
  assert.equal(runDfmAnalysis(scene).summary.envelopeMarginMm[0],-60);
  scene.parts[1].mesh.visible=false;
  assert.equal(runDfmAnalysis(scene,{densityKgM3:2700}).summary.estimatedMassG,2.7);
  assert.throws(()=>runDfmAnalysis(scene,{targetPart:scene.parts[1]}));
  assert.throws(()=>runDfmAnalysis(scene,{densityKgM3:0}));
  scene.parts[0].stats.closed=false;
  assert.equal(runDfmAnalysis(scene).summary.estimatedMassG,null);
});

function makeMockScene(partDefs) {
  const root = new THREE.Group();
  const threeScene = new THREE.Scene();
  threeScene.add(root);
  const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 1000);
  camera.position.set(60, -60, 60);
  const controls = { target: new THREE.Vector3(0, 0, 0), update() {} };
  const parts = partDefs.map((p, id) => {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
    geom.setIndex(new THREE.BufferAttribute(p.index, 1));
    geom.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(...(p.color || [0.5, 0.6, 0.7])) });
    const mesh = new THREE.Mesh(geom, mat);
    root.add(mesh);
    return { ...p, id, geometry: geom, material: mat, color: mat.color.clone(), mesh };
  });
  return {
    scene: threeScene, root, camera, controls,
    origin: [0, 0, 0], parts, selected: parts[0] || null,
    invalidate() {},
  };
}

test('runDfmAnalysis flags thin walls, molding low-draft, and computes mass/buy-to-fly', () => {
  // Very thin 0.5 mm plate -> should trigger THIN_WALL for FDM (1.0 mm min)
  const thinPlate = createParametricPart('box', { name: 'ThinCover', width: 40, depth: 30, height: 0.5 });
  const mock = makeMockScene([thinPlate]);
  const fdm = runDfmAnalysis(mock, { profileId: 'fdm', pullAxis: 'Z' });
  assert.ok(fdm.findings.some(f => f.code === 'THIN_WALL'), 'expected THIN_WALL finding');
  assert.ok(fdm.summary.estimatedMassG > 0);
  assert.ok(fdm.summary.estPrintMinutes >= 5);

  // Vertical-walled box for injection molding -> should flag LOW_DRAFT (< 1.5 deg) and THICK_WALL (> 4.5 mm)
  const thickBox = createParametricPart('box', { name: 'MoldedBlock', width: 30, depth: 30, height: 12 });
  const moldMock = makeMockScene([thickBox]);
  const mold = runDfmAnalysis(moldMock, { profileId: 'molding', pullAxis: 'Z' });
  assert.ok(mold.findings.some(f => f.code === 'LOW_DRAFT'), 'expected LOW_DRAFT finding');
  assert.ok(mold.findings.some(f => f.code === 'THICK_WALL'), 'expected THICK_WALL finding');
  assert.ok(mold.summary.buyToFlyRatio >= 1);
});

test('applyDfmHeatmap paints vertex colors and restores original material cleanly', () => {
  const box = createParametricPart('box', { name: 'Bracket', width: 25, depth: 20, height: 10 });
  const mock = makeMockScene([box]);
  const origColor = mock.parts[0].material.color.getHex();
  const restore = applyDfmHeatmap(mock, { mode: 'overhang', pullAxis: 'Z', overhangDeg: 45 });
  assert.equal(mock.parts[0].material.vertexColors, true);
  assert.ok(mock.parts[0].geometry.getAttribute('color'));
  restore();
  assert.equal(mock.parts[0].material.vertexColors, false);
  assert.equal(mock.parts[0].material.color.getHex(), origColor);
  assert.equal(mock.parts[0].geometry.getAttribute('color'), undefined);
});

test('QuickReviewController toggles X-Ray/Ghost/Wireframe, Bounds+COM, Bookmarks, and Notes', () => {
  const a = createParametricPart('box', { name: 'Housing', width: 40, depth: 30, height: 20, origin: [0, 0, 0] });
  const b = createParametricPart('box', { name: 'InnerPCB', width: 20, depth: 15, height: 2, origin: [0, 0, 4] });
  const mock = makeMockScene([a, b]);
  const ctrl = new QuickReviewController(mock, { getSelected: () => mock.parts[1] });

  ctrl.setDisplayMode('xray');
  assert.equal(mock.parts[0].material.transparent, true);
  assert.equal(mock.parts[0].material.opacity, 0.28);

  ctrl.setDisplayMode('ghost-context');
  assert.equal(mock.parts[0].material.opacity, 0.18);
  assert.equal(mock.parts[1].material.transparent, false);

  ctrl.setDisplayMode('wireframe');
  assert.equal(mock.parts[0].material.wireframe, true);

  ctrl.setDisplayMode('normal');
  assert.equal(mock.parts[0].material.wireframe, false);
  assert.equal(mock.parts[0].material.transparent, false);

  const bounds = ctrl.setBoundsAndComOverlay(true);
  assert.ok(bounds && bounds.sizeMm.length === 3 && bounds.comMm.length === 3);
  ctrl.setBoundsAndComOverlay(false);

  const bm = ctrl.saveBookmark('PCB Clearance');
  mock.camera.position.set(1, 2, 3);
  ctrl.applyCamera(bm.camera);
  assert.equal(mock.camera.position.x, 60);

  ctrl.addReviewNote('Check USB-C wall clearance', 'warn');
  const md = ctrl.exportReviewMarkdown('Controller', runDfmAnalysis(mock, { profileId: 'cnc' }));
  assert.ok(md.includes('Check USB-C wall clearance'));
  assert.ok(md.includes('DFM Summary (3-Axis CNC Milling)'));
});
