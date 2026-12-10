import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportPrint3mf } from './print-3mf.mjs';
import { analyzePrintModel, createPrintArtifact } from './print-tools.mjs';
import { parseStl } from './stl-mesh.mjs';

const tetrahedron = {
  name: 'Test tetrahedron',
  positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
  index: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3],
};

test('print diagnostics report mesh dimensions, dropped triangles and directional overhangs', () => {
  const withDegenerateFacet = { ...tetrahedron, index: [...tetrahedron.index, 0, 1, 0] };
  const options = { meshes: [withDegenerateFacet], origin: [25, -4, 7] };
  assert.deepEqual(analyzePrintModel(options), {
    meshes: 1, triangles: 4, removedTriangles: 1, dimensionsMm: [1, 1, 1], topology: 'closed-manifold-per-mesh',
    buildAxis: '+Z', overhangAngle: 45, overhangTriangles: 1, overhangAreaMm2: 0.5,
  });
  assert.equal(analyzePrintModel({ ...options, buildAxis: '-Z' }).overhangTriangles, 0);
  const tilted = analyzePrintModel({ ...options, buildAxis: '-Z', overhangAngle: 30 });
  assert.equal(tilted.overhangTriangles, 1);
  assert.equal(tilted.overhangAreaMm2, Math.sqrt(3) / 2);
  assert.throws(() => analyzePrintModel({ ...options, overhangAngle: NaN }), /0° and 90°/);
  assert.throws(() => analyzePrintModel({ ...options, buildAxis: 'north' }), /build direction/);
});

test('binary STL reopens with millimetre source placement, facet count and unit normals', () => {
  const origin = [25.5, -4, 7];
  const { data, type } = createPrintArtifact({ meshes: [tetrahedron], origin, format: 'stl' });
  assert.equal(type, 'model/stl');
  assert.equal(data.length, 84 + 50 * 4);
  assert.equal(new DataView(data.buffer).getFloat32(92, true), -1);
  const reopened = parseStl(data);
  assert.deepEqual(Array.from(reopened.positions),
    tetrahedron.index.flatMap(vertex => origin.map((offset, axis) => tetrahedron.positions[3 * vertex + axis] + offset)));
  assert.equal(analyzePrintModel({ meshes: [reopened] }).topology, 'closed-manifold-per-mesh');
});

test('3MF uses the same exporter, while both formats refuse open geometry and STL rejects precision loss', () => {
  const origin = [100_000_000, 0, 0];
  const meshes = [tetrahedron];
  const mf = createPrintArtifact({ meshes, origin, format: '3mf' });
  assert.equal(mf.type, 'model/3mf');
  assert.deepEqual(mf.data, exportPrint3mf(meshes, origin));
  assert.throws(() => createPrintArtifact({ meshes, origin, format: 'stl' }), /32-bit coordinates/);
  const open = {
    ...tetrahedron,
    positions: [...tetrahedron.positions, 1, 0, 1],
    index: [...tetrahedron.index.slice(0, -3), 2, 0, 4],
  };
  for (const format of ['stl', '3mf']) {
    assert.throws(() => createPrintArtifact({ meshes: [open], format }), /open boundary/);
  }
  assert.throws(() => createPrintArtifact({ meshes, format: 'other' }), /Choose STL or 3MF/);
});
