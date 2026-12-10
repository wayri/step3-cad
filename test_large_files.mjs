import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {MAX_BROWSER_FILE_BYTES} from './importer.mjs';
import {MAX_STEP_PROJECT_SOURCE} from './step1-archive.mjs';
import {parseStl} from './stl-mesh.mjs';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

test('browser importer and archive caps support up to 1 GiB files', () => {
  assert.ok(MAX_BROWSER_FILE_BYTES >= 1024 * 1024 * 1024, 'browser cap must allow 1 GiB files');
  assert.equal(MAX_BROWSER_FILE_BYTES, 1024 * 1024 * 1024);
  assert.equal(MAX_STEP_PROJECT_SOURCE, 1024 * 1024 * 1024);
});

test('standalone-step-mesh accepts >1,024 components and >500,000 triangles', () => {
  const ctx = {};
  vm.runInNewContext(fs.readFileSync(path.join(here, 'engine/step-mesh.js'), 'utf8'), ctx);
  const meshes = [];
  // 1,200 components (above old 1,024 hard cap)
  for (let i = 0; i < 1200; i++) {
    meshes.push({
      name: `Part_${i}`,
      attributes: { position: { array: [0, 0, 0, 1, 0, 0, 0, 1, 0] } },
      index: { array: [0, 1, 2] },
    });
  }
  const adapted = ctx.adaptStepMeshes({ success: true, meshes });
  assert.equal(adapted.length, 1200);

  // Single mesh with 600,000 triangles (above old 500,000 hard cap)
  const bigVerts = new Float32Array(300003 * 3);
  const bigIdx = new Uint32Array(600000 * 3);
  for (let i = 0; i < 600000; i++) {
    bigIdx[i * 3] = 0;
    bigIdx[i * 3 + 1] = 1;
    bigIdx[i * 3 + 2] = 2;
  }
  const bigAdapted = ctx.adaptStepMeshes({
    success: true,
    meshes: [{ name: 'LargeSolid', attributes: { position: { array: bigVerts } }, index: { array: bigIdx } }],
  });
  assert.equal(bigAdapted[0].index.length, 600000 * 3);
});

test('parseStl fast-parses >200,000 facets (above old 170,000 cap)', () => {
  const count = 220000; // ~11 MB binary STL, well above old 170k cap
  const bytes = new Uint8Array(84 + count * 50);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, count, true);
  // Write valid non-degenerate coordinates for first facet
  view.setFloat32(96, 0, true); view.setFloat32(100, 0, true); view.setFloat32(104, 0, true);
  view.setFloat32(108, 1, true); view.setFloat32(112, 0, true); view.setFloat32(116, 0, true);
  view.setFloat32(120, 0, true); view.setFloat32(124, 1, true); view.setFloat32(128, 0, true);
  const mesh = parseStl(bytes);
  assert.equal(mesh.positions.length, count * 9);
  assert.equal(mesh.index.length, count * 3);
});

test('worker.js adaptive tessellation tiers scale cleanly up to 300+ MiB', () => {
  const messages = [];
  const self = { postMessage: v => messages.push(v) };
  const ctx = { self, importScripts: () => {}, TextDecoder, Uint8Array, performance };
  vm.runInNewContext(fs.readFileSync(path.join(here, 'worker.js'), 'utf8'), ctx);
  assert.equal(ctx.stepTessellationProfile(500 * 1024).linearDeflection, 0.05);
  assert.equal(ctx.stepTessellationProfile(10 * 1024 * 1024).linearDeflection, 0.25);
  assert.equal(ctx.stepTessellationProfile(40 * 1024 * 1024).linearDeflection, 0.5);
  assert.equal(ctx.stepTessellationProfile(100 * 1024 * 1024).linearDeflection, 1.0);
  assert.equal(ctx.stepTessellationProfile(250 * 1024 * 1024).linearDeflection, 2.0);
  assert.equal(ctx.stepTessellationProfile(400 * 1024 * 1024).linearDeflection, 3.5);
});

test('standalone-step-mesh skips empty/datum/degenerate STEP leaves instead of aborting large assemblies', () => {
  const ctx = {};
  vm.runInNewContext(fs.readFileSync(path.join(here, 'engine/step-mesh.js'), 'utf8'), ctx);
  const adapted = ctx.adaptStepMeshes({
    success: true,
    meshes: [
      { name: 'EmptyDatum', attributes: { position: { array: [] } }, index: { array: [] } },
      { name: 'WireframeOnly', attributes: {} },
      { name: 'ValidHousing', attributes: { position: { array: [0, 0, 0, 10, 0, 0, 0, 10, 0] }, normal: { array: [0, 0, NaN, 0, 0, 1, 0, 0, 1] } }, index: { array: [0, 1, 2] } },
      { name: 'BadIndexLeaf', attributes: { position: { array: [0, 0, 0] } }, index: { array: [0, 1, 99] } },
    ],
  });
  assert.equal(adapted.length, 1);
  assert.equal(adapted[0].name, 'ValidHousing');
  assert.equal(adapted[0].normals, null, 'non-finite normals fall back cleanly instead of aborting');
});
