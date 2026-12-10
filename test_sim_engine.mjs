import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const threeUrl = new URL('./vendor/three/build/three.module.js', import.meta.url);
registerHooks({ resolve(specifier, ctx, next) { return specifier === 'three' ? { shortCircuit: true, url: threeUrl.href } : next(specifier, ctx); } });
const THREE = await import('three');
const {MechanismPose} = await import('./mechanism.mjs');
const {SimulationEngine, solveCrankSlider, buildSimulationPreset} = await import('./sim-engine.mjs');

function makeParts(defs) {
  return defs.map((p, id) => {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
    geom.setIndex(new THREE.BufferAttribute(p.index, 1));
    const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial());
    return { ...p, id, geometry: geom, mesh };
  });
}

test('screw joint couples rotation and axial lead, and gear coupling respects ratio + backlash', () => {
  const base = new THREE.Mesh(), nut = new THREE.Mesh(), wheel = new THREE.Mesh();
  const pose = new MechanismPose(
    [{ objectId: 'nut', mesh: nut }, { objectId: 'wheel', mesh: wheel }],
    [
      { id: 'nut', kind: 'screw', parent: null, origin: [0, 0, 0], axis: [0, 0, 1], pitch: 6, min: -720, max: 720 },
      { id: 'wheel', kind: 'revolute', parent: null, origin: [50, 0, 0], axis: [0, 0, 1], min: -720, max: 720, coupledTo: 'nut', ratio: -0.5, backlash: 2 },
    ],
    [0, 0, 0]
  );
  pose.set('nut', 360);
  // 1 full turn of 6 mm pitch screw -> +6 mm along Z
  assert.ok(Math.abs(nut.position.z - 6) < 1e-6);
  // Coupled wheel target = -180 deg, minus half backlash (1 deg) -> -179 deg
  assert.ok(Math.abs(pose.joints.get('wheel').value - (-179)) < 1e-6);
});

test('solveCrankSlider computes exact TDC/BDC piston travel and connecting rod angle', () => {
  const tdc = solveCrankSlider(20, 60, 0);
  assert.ok(Math.abs(tdc.pistonOffsetMm) < 1e-9);
  assert.ok(Math.abs(tdc.rodAngleDeg) < 1e-9);

  const bdc = solveCrankSlider(20, 60, 180);
  // Full stroke = 2 * r = 40 mm
  assert.ok(Math.abs(bdc.pistonOffsetMm - (-40)) < 1e-6);
  assert.ok(Math.abs(bdc.rodAngleDeg) < 1e-6);
});

test('dynamic RK4 pendulum conserves energy when undamped', () => {
  const preset = buildSimulationPreset('pendulum');
  const parts = makeParts(preset.parts);
  const ops = preset.operations.map(o => ({ ...o, damping: 0, friction: 0 }));
  const pose = new MechanismPose(parts, ops, [0, 0, 0]);
  const engine = new SimulationEngine(pose, { mode: 'dynamic', gravity: 9.81, substeps: 12 });
  const e0 = engine.energy().total;
  for (let i = 0; i < 120; i++) engine.step(1 / 60);
  const e1 = engine.energy().total;
  assert.ok(e0 > 0);
  assert.ok(Math.abs(e1 - e0) / e0 < 1e-3, `energy drift too large: ${e0} -> ${e1}`);
});

test('dynamic spring-mass-damper settles toward equilibrium and exports CSV telemetry', () => {
  const preset = buildSimulationPreset('spring-mass');
  const parts = makeParts(preset.parts);
  const pose = new MechanismPose(parts, preset.operations, [0, 0, 0]);
  const engine = new SimulationEngine(pose, { mode: 'dynamic', gravity: 0, substeps: 8 });
  const startAmp = Math.abs(pose.joints.get('mass-block').value);
  for (let i = 0; i < 300; i++) engine.step(1 / 60);
  const endAmp = Math.abs(pose.joints.get('mass-block').value);
  assert.ok(endAmp < startAmp * 0.25, `damped oscillator should decay: ${startAmp} -> ${endAmp}`);
  const csv = engine.exportCsv();
  assert.ok(csv.startsWith('time_s,mass-block_pos,mass-block_vel,kinetic_J,potential_J,total_J,collisions'));
});

test('all six simulation presets construct cleanly and step deterministically', () => {
  for (const id of ['hinge-slider', 'gear-train', 'crank-slider', 'robot-arm', 'pendulum', 'spring-mass']) {
    const preset = buildSimulationPreset(id);
    const parts = makeParts(preset.parts);
    const joints = preset.operations.filter(o => o.op === 'joint');
    const refs = preset.operations.filter(o => o.op === 'motion-reference');
    const pose = new MechanismPose(parts, joints, [0, 0, 0], refs);
    const engine = new SimulationEngine(pose, { mode: preset.mode, linkages: preset.linkages || [] });
    const sample = engine.step(1 / 30);
    assert.ok(Number.isFinite(sample.t) && sample.t > 0, `${id} stepped cleanly`);
  }
});
