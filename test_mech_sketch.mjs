import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeSketchProfile, mapScreenToPlane, planeToWorld, SketchEditor } from './mech-sketch.mjs';

test('maps CSS pixels into a panned millimetre view with an upward vertical axis', () => {
  const view = { width: 600, height: 240, scale: 2, center: [35, -22] };
  assert.deepEqual(mapScreenToPlane([300, 120], view), [35, -22]);
  assert.deepEqual(mapScreenToPlane([287.5, 109], view), [28.75, -16.5]);
  assert.deepEqual(mapScreenToPlane([287.5, 109], view, 1), [29, -16]);
  assert.deepEqual(mapScreenToPlane([230, 76], view, 1), [0, 0]);
});

test('maps the two positive sketch axes and normal offset to world coordinates', () => {
  assert.deepEqual(planeToWorld([10, 20], 'XY', -5), [10, 20, -5]);
  assert.deepEqual(planeToWorld([10, 20], 'XZ', -5), [10, -5, 20]);
  assert.deepEqual(planeToWorld([10, 20], 'YZ', -5), [-5, 10, 20]);
});

test('measures a rectangle drawn in the reverse direction from its lower-left world origin', () => {
  assert.deepEqual(makeSketchProfile('rectangle', 'XZ', [[17, 8], [3, -2]], 4), {
    kind: 'rectangle', plane: 'XZ', origin: [3, 4, -2], width: 14, height: 10
  });
});

test('measures a circle from centre to pointer in the active plane', () => {
  assert.deepEqual(makeSketchProfile('circle', 'YZ', [[5, 7], [2, 11]], -4), {
    kind: 'circle', plane: 'YZ', origin: [-4, 5, 7], radius: 5
  });
});

test('preserves polygon winding and reports coordinates relative to its first corner', () => {
  assert.deepEqual(makeSketchProfile('polygon', 'XZ', [[200, 50], [194, 50], [194, 54], [200, 54]], 6), {
    kind: 'polygon', plane: 'XZ', origin: [200, 6, 50], points: [[0, 0], [-6, 0], [-6, 4], [0, 4]]
  });
});

test('rejects degenerate and non-finite input', () => {
  assert.equal(makeSketchProfile('rectangle', 'XY', [[1, 0], [1, 5]]), null);
  assert.equal(makeSketchProfile('circle', 'XY', [[0, 0], [0, 0]]), null);
  assert.equal(makeSketchProfile('circle', 'XY', [[0, 0], [Infinity, 0]]), null);
  assert.equal(makeSketchProfile('circle', 'ZX', [[0, 0], [2, 0]]), null);
  assert.equal(makeSketchProfile('polygon', 'XY', [[0, 0], [2, 2], [4, 4]]), null);
  assert.equal(makeSketchProfile('polygon', 'XY', [[0, 0], [2, 0], [0, 2], [0, 0]]), null);
});

test('supports numeric profile updates, copying and reorienting the same local coordinates', () => {
  const editor = Object.create(SketchEditor.prototype);
  editor.clearDraft = () => {};
  editor.draw = () => {};
  const profile = {
    kind: 'polygon', plane: 'XY', origin: [1.1, 2.2, 3.3], points: [[0, 0], [5.5, 0], [0, 4.4]]
  };
  assert.equal(editor.setProfile(profile), true);
  profile.points[1][0] = 99;
  editor.getProfile().points[1][0] = 100;
  editor.setPlane('YZ');
  const actual = editor.getProfile();
  assert.deepEqual(actual, {
    kind: 'polygon', plane: 'YZ', origin: [3.3, 1.1, 2.2], points: [[0, 0], [5.5, 0], [0, 4.4]]
  });
  assert.equal(editor.setProfile({ ...actual, points: [[0, 0], [0, 0], [0, 0]] }), false);
  assert.deepEqual(editor.getProfile(), actual);
});
