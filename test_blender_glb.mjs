import test from 'node:test';
import assert from 'node:assert/strict';
import { exportBlenderGlb } from './blender-glb.mjs';

test('exportBlenderGlb produces valid glTF 2.0 binary with PBR materials, glass transmission, vertex colors and mm→m scaling', () => {
  const glb = exportBlenderGlb([
    {
      name: 'Watch_Case_Steel',
      visible: true,
      positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 20, 30]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      index: new Uint32Array([0, 1, 2]),
      colorRgb: [0.8, 0.82, 0.85],
      metalness: 0.9,
      roughness: 0.22,
      materialName: '316L Stainless Steel',
      densityKgM3: 8000,
    },
    {
      name: 'Sapphire_Crystal_Top',
      visible: true,
      positions: new Float32Array([0, 0, 10, 5, 0, 10, 0, 5, 10]),
      index: new Uint32Array([0, 1, 2]),
      colorRgb: [0.85, 0.93, 1.0],
      transparent: true,
      opacity: 0.14,
      roughness: 0.04,
      metalness: 0.05,
    },
    {
      name: 'Hidden_Helper',
      visible: false,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      index: new Uint32Array([0, 1, 2]),
    },
  ], [0, 0, 0], { sceneName: 'Chronometer' });

  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  assert.equal(view.getUint32(0, true), 0x46546c67, 'glTF magic');
  assert.equal(view.getUint32(4, true), 2, 'glTF version 2');
  assert.equal(view.getUint32(8, true), glb.byteLength, 'total byte length');
  const jsonLen = view.getUint32(12, true);
  assert.equal(view.getUint32(16, true), 0x4e4f534a, 'JSON chunk');
  const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLen)));

  assert.equal(gltf.nodes.length, 2, 'hidden parts excluded by default');
  assert.equal(gltf.nodes[0].name, 'Watch_Case_Steel');
  assert.equal(gltf.nodes[1].name, 'Sapphire_Crystal_Top');
  assert.equal(gltf.materials[0].name, '316L Stainless Steel');
  assert.equal(gltf.materials[0].pbrMetallicRoughness.metallicFactor, 0.9);
  assert.equal(gltf.materials[0].extras.densityKgM3, 8000);
  assert.equal(gltf.materials[1].alphaMode, 'BLEND');
  assert.equal(gltf.materials[1].extensions.KHR_materials_transmission.transmissionFactor, 0.92);
  assert.equal(gltf.materials[1].extensions.KHR_materials_ior.ior, 1.77);
  assert.ok(gltf.extensionsUsed.includes('KHR_materials_transmission'));
  // Check mm → m & Z-up → Y-up conversion on vertex 2 (0, 20, 30) mm → (0, 0.03, -0.02) m
  const posAccessor = gltf.accessors[gltf.meshes[0].primitives[0].attributes.POSITION];
  assert.ok(Math.abs(posAccessor.max[0] - 0.01) < 1e-6);
  assert.ok(Math.abs(posAccessor.max[1] - 0.03) < 1e-6);
  assert.ok(Math.abs(posAccessor.min[2] - (-0.02)) < 1e-6);
  assert.ok(gltf.meshes[0].primitives[0].attributes.NORMAL !== undefined);
});
