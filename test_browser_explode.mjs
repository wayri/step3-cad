import test from 'node:test';
import assert from 'node:assert/strict';
import {buildBrowserExplosion} from './browser-explode.mjs';
import {removalOffsets, visibleRemovalSteps} from './disassembly-view.mjs';

const part = (id, min, max, volume, extra) => ({id, stats: {min, max, volume}, ...extra});

test('browser plan retains the reference and separates opposite faces along their normals', () => {
  const reference = part('frame', [-10, -10, -5], [10, 10, 5], 4000);
  const plateFaces = [{type: 'Plane', normal: [0, 0, -1], area: 100}];
  const top = part('top', [-6, -6, 5], [6, 6, 6], 144, {faces: plateFaces});
  const bottom = part('bottom', [-6, -6, -6], [6, 6, -5], 144, {faces: plateFaces});
  const scene = {parts: [top, reference, bottom]};
  const before = structuredClone(scene);

  const result = buildBrowserExplosion(scene);
  assert.deepEqual(scene, before);
  assert.equal(result.fixed, 'frame');
  assert.equal(result.engine, 'browser-mesh-preview');
  assert.equal(result.collisionChecked, false);
  assert.equal(result.checks, 0);
  assert.equal(result.complete, true);
  assert.match(result.limitation, /collisions are not checked/i);
  assert.deepEqual(result.plan.map(({id, axis, status}) => [id, axis, status]), [
    ['top', [0, 0, 1], 'preview'], ['bottom', [0, 0, -1], 'preview'],
  ]);
});

test('explicit axial directions preserve sign and leave visible gaps between parked boxes', () => {
  const reference = part(0, [-6, -6, -5], [6, 6, 5], 1440);
  const parts = [reference,
    part(1, [-3, -3, 2], [3, 3, 4], 72, {explodeDirection: [0, 0, -3]}),
    part(2, [-3, -3, 2], [3, 3, 4], 72, {explodeDirection: [0, 0, -3]}),
    part(3, [-3, -3, 2], [3, 3, 4], 72, {explodeDirection: [0, 0, -3]}),
  ];
  const result = buildBrowserExplosion({parts});
  assert.deepEqual(result.plan.map(step => step.id), [1, 2, 3]);
  let nextHigh = reference.stats.min[2];
  for (const step of result.plan) {
    assert.deepEqual(step.axis, [0, 0, -1]);
    assert.equal(step.source, 'Explicit removal direction');
    assert.ok(parts[step.id].stats.max[2] - step.distance < nextHigh - 0.5);
    nextHigh = parts[step.id].stats.min[2] - step.distance;
  }
});

test('axis fallback handles mesh placeholders and separates repeated instances without reading tessellation', () => {
  const parts = [part(0, [-10, -10, -4], [10, 10, 4], 3200)];
  for (let i = 1; i <= 24; i++) {
    const instance = part(i, [-5, -5, 4 + i], [5, 5, 5 + i], null, {
      faces: [{type: 'STEP surface preview'}],
    });
    Object.defineProperty(instance, 'geometry', {
      get() { throw Error('The planner should use existing bounds.'); },
    });
    parts.push(instance);
  }
  const result = buildBrowserExplosion({parts});
  assert.deepEqual(result.plan.map(step => step.id), parts.slice(1).reverse().map(part => part.id));
  for (const step of result.plan) {
    assert.deepEqual(step.axis, [0, 0, 1]);
    assert.equal(step.source, 'Thin bounding box axis');
    assert.ok(Number.isFinite(step.distance) && step.distance > 0);
  }
});

test('empty, single and malformed input have no manufactured removal steps', () => {
  const fixed = part(0, [-1, -1, -1], [1, 1, 1], 8);
  assert.deepEqual(buildBrowserExplosion({parts: []}).plan, []);
  const singleton = buildBrowserExplosion({parts: [fixed]});
  assert.deepEqual(singleton.plan, []);
  assert.equal(singleton.fixed, 0);
  assert.equal(singleton.complete, true);
  const partial = buildBrowserExplosion({parts: [fixed, part(1, [NaN, 0, 0], [1, 1, 1], 1)]});
  assert.deepEqual(partial.plan, []);
  assert.equal(partial.complete, false);
  assert.equal(partial.parts[1].status, 'unavailable');
});

test('the viewer steps mixed browser axes sequentially without treating them as native results', () => {
  const parts = [part(0, [-3, -3, -3], [3, 3, 3], 216),
    part(1, [0, 0, 3], [1, 1, 4], 1, {explodeDirection: [0, 0, 1]}),
    part(2, [3, 0, 0], [4, 1, 1], 1, {explodeDirection: [1, 0, 0]}),
  ];
  const result = buildBrowserExplosion({parts});
  const [first, second] = visibleRemovalSteps(result);
  assert.ok(first && second);
  assert.deepEqual(visibleRemovalSteps({plan: result.plan}), []);
  const halfway = removalOffsets(parts, result, 0.5);
  assert.deepEqual(halfway.get(0), [0, 0, 0]);
  assert.deepEqual(halfway.get(first.id), first.axis.map(value => value * first.distance));
  assert.deepEqual(halfway.get(second.id), [0, 0, 0]);
  const parked = removalOffsets(parts, result, 1);
  assert.deepEqual(parked.get(second.id), second.axis.map(value => value * second.distance));
});
