/* SPDX-License-Identifier: MPL-2.0 */
// Zero-dependency glTF 2.0 Binary (.glb) exporter for Blender with PBR materials,
// vertex face colors, smooth normals, optical glass transmission, and exact mm→m scaling.

function srgbToLinear(c) {
  const v = Math.max(0, Math.min(1, Number(c) || 0));
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function align4(n) {
  return (n + 3) & ~3;
}

function isGlassPart(part) {
  return Boolean(
    part.transparent ||
    (Number.isFinite(part.opacity) && part.opacity < 0.98) ||
    /(?:sapphire|crystal|glass|lens|window)/i.test(part.name || '')
  );
}

/**
 * Build a glTF 2.0 Binary (.glb) Uint8Array from scene parts.
 * @param {Array<object>} parts
 * @param {number[]} origin CAD origin offset [ox, oy, oz] in mm
 * @param {object} [options]
 * @returns {Uint8Array}
 */
export function exportBlenderGlb(parts, origin = [0, 0, 0], options = {}) {
  const includeHidden = options.includeHidden === true;
  const scale = options.scale ?? 0.001; // mm → m (Blender native scale)
  const ox = Number(origin?.[0]) || 0;
  const oy = Number(origin?.[1]) || 0;
  const oz = Number(origin?.[2]) || 0;

  const activeParts = (parts || []).filter(p => (includeHidden || p.visible !== false) && p.positions?.length >= 9 && p.index?.length >= 3);
  if (!activeParts.length) throw new Error('No visible parts to export for Blender.');

  const chunks = [];
  let binLength = 0;
  const bufferViews = [];
  const accessors = [];
  const materials = [];
  const materialMap = new Map();
  const meshes = [];
  const nodes = [];
  const extensionsUsed = new Set();

  function appendBuffer(typedArray, target) {
    const byteOffset = align4(binLength);
    const pad = byteOffset - binLength;
    if (pad > 0) {
      chunks.push(new Uint8Array(pad));
      binLength += pad;
    }
    const bytes = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
    chunks.push(bytes);
    binLength += bytes.byteLength;
    const viewIndex = bufferViews.length;
    const view = { buffer: 0, byteOffset, byteLength: bytes.byteLength };
    if (target) view.target = target;
    bufferViews.push(view);
    return viewIndex;
  }

  function materialFor(part, hasVertexColors) {
    const glass = isGlassPart(part);
    const rawRgb = part.colorRgb || [0.57, 0.71, 0.73];
    const baseRgb = hasVertexColors ? [1, 1, 1] : rawRgb.map(srgbToLinear);
    const alpha = glass ? Math.max(0.05, Math.min(0.95, Number.isFinite(part.opacity) ? part.opacity : 0.18)) : 1.0;
    const metallic = Math.max(0, Math.min(1, Number.isFinite(part.metalness) ? part.metalness : (glass ? 0.05 : 0.15)));
    const roughness = Math.max(0.02, Math.min(1, Number.isFinite(part.roughness) ? part.roughness : (glass ? 0.04 : 0.45)));
    const matName = part.materialName || part.appearanceName || (glass ? 'Optical_Glass_Sapphire' : `${part.name || 'Part'}_Mat`);
    const key = JSON.stringify([matName, baseRgb.map(v => +v.toFixed(4)), +alpha.toFixed(3), +metallic.toFixed(3), +roughness.toFixed(3), glass, hasVertexColors, part.densityKgM3 ?? null]);
    if (materialMap.has(key)) return materialMap.get(key);

    const mat = {
      name: matName,
      doubleSided: true,
      pbrMetallicRoughness: {
        baseColorFactor: [baseRgb[0], baseRgb[1], baseRgb[2], alpha],
        metallicFactor: metallic,
        roughnessFactor: roughness,
      },
    };
    if (glass) {
      mat.alphaMode = 'BLEND';
      mat.extensions = {
        KHR_materials_transmission: { transmissionFactor: 0.92 },
        KHR_materials_ior: { ior: 1.77 },
      };
      extensionsUsed.add('KHR_materials_transmission');
      extensionsUsed.add('KHR_materials_ior');
    }
    const extras = {};
    if (part.materialName) extras.cadMaterial = part.materialName;
    if (Number.isFinite(part.densityKgM3)) extras.densityKgM3 = part.densityKgM3;
    if (part.appearanceName) extras.appearancePreset = part.appearanceName;
    if (Object.keys(extras).length) mat.extras = extras;

    const index = materials.length;
    materials.push(mat);
    materialMap.set(key, index);
    return index;
  }

  for (let pIdx = 0; pIdx < activeParts.length; pIdx++) {
    const part = activeParts[pIdx];
    const srcPos = part.positions;
    const vertCount = Math.floor(srcPos.length / 3);
    const outPos = new Float32Array(vertCount * 3);
    const offset = part.offset || [0, 0, 0];
    const dx = ox + (Number(offset[0]) || 0);
    const dy = oy + (Number(offset[1]) || 0);
    const dz = oz + (Number(offset[2]) || 0);

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < vertCount; i++) {
      const x = (srcPos[i * 3] + dx) * scale;
      const y = (srcPos[i * 3 + 1] + dy) * scale;
      const z = (srcPos[i * 3 + 2] + dz) * scale;
      // CAD Z-up → glTF Y-up: (x, y, z) -> (x, z, -y) (det = +1, preserves CCW winding)
      const gx = x, gy = z, gz = -y;
      outPos[i * 3] = gx;
      outPos[i * 3 + 1] = gy;
      outPos[i * 3 + 2] = gz;
      if (gx < minX) minX = gx;
      if (gy < minY) minY = gy;
      if (gz < minZ) minZ = gz;
      if (gx > maxX) maxX = gx;
      if (gy > maxY) maxY = gy;
      if (gz > maxZ) maxZ = gz;
    }

    const posView = appendBuffer(outPos, 34962);
    const posAccessor = accessors.length;
    accessors.push({
      bufferView: posView,
      componentType: 5126, // FLOAT
      count: vertCount,
      type: 'VEC3',
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    });

    const attributes = { POSITION: posAccessor };

    if (part.normals?.length === vertCount * 3) {
      const outNorm = new Float32Array(vertCount * 3);
      for (let i = 0; i < vertCount; i++) {
        const nx = part.normals[i * 3], ny = part.normals[i * 3 + 1], nz = part.normals[i * 3 + 2];
        const len = Math.hypot(nx, ny, nz) || 1;
        outNorm[i * 3] = nx / len;
        outNorm[i * 3 + 1] = nz / len;
        outNorm[i * 3 + 2] = -ny / len;
      }
      const normView = appendBuffer(outNorm, 34962);
      const normAccessor = accessors.length;
      accessors.push({ bufferView: normView, componentType: 5126, count: vertCount, type: 'VEC3' });
      attributes.NORMAL = normAccessor;
    }

    const hasVertexColors = Boolean(part.vertexColors && part.colors?.length === vertCount * 3);
    if (hasVertexColors) {
      const outCol = new Float32Array(vertCount * 3);
      for (let i = 0; i < vertCount * 3; i++) outCol[i] = srgbToLinear(part.colors[i]);
      const colView = appendBuffer(outCol, 34962);
      const colAccessor = accessors.length;
      accessors.push({ bufferView: colView, componentType: 5126, count: vertCount, type: 'VEC3' });
      attributes.COLOR_0 = colAccessor;
    }

    const srcIdx = part.index;
    const outIdx = srcIdx instanceof Uint32Array ? srcIdx : Uint32Array.from(srcIdx);
    const idxView = appendBuffer(outIdx, 34963);
    const idxAccessor = accessors.length;
    accessors.push({ bufferView: idxView, componentType: 5125, count: outIdx.length, type: 'SCALAR' });

    const matIndex = materialFor(part, hasVertexColors);
    const meshIndex = meshes.length;
    const partName = String(part.name || `Component_${pIdx + 1}`);
    meshes.push({
      name: partName,
      primitives: [{ attributes, indices: idxAccessor, material: matIndex, mode: 4 }],
    });
    const node = { name: partName, mesh: meshIndex };
    if (part.materialName || Number.isFinite(part.densityKgM3)) {
      node.extras = {
        ...(part.materialName ? { cadMaterial: part.materialName } : {}),
        ...(Number.isFinite(part.densityKgM3) ? { densityKgM3: part.densityKgM3 } : {}),
      };
    }
    nodes.push(node);
  }

  const paddedBinLength = align4(binLength);
  if (paddedBinLength > binLength) {
    chunks.push(new Uint8Array(paddedBinLength - binLength));
    binLength = paddedBinLength;
  }

  const gltf = {
    asset: { version: '2.0', generator: 'step3 CAD Blender PBR Exporter' },
    scene: 0,
    scenes: [{ name: options.sceneName || 'step3_CAD_Assembly', nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: binLength }],
  };
  if (extensionsUsed.size) gltf.extensionsUsed = [...extensionsUsed];

  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
  const paddedJsonLength = align4(jsonBytes.byteLength);
  const totalLength = 12 + 8 + paddedJsonLength + 8 + binLength;

  const glb = new Uint8Array(totalLength);
  const view = new DataView(glb.buffer);
  // Header
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true);          // version 2
  view.setUint32(8, totalLength, true);
  // JSON chunk
  view.setUint32(12, paddedJsonLength, true);
  view.setUint32(16, 0x4e4f534a, true); // 'JSON'
  glb.set(jsonBytes, 20);
  for (let i = jsonBytes.byteLength; i < paddedJsonLength; i++) glb[20 + i] = 0x20;
  // BIN chunk
  const binHeaderOffset = 20 + paddedJsonLength;
  view.setUint32(binHeaderOffset, binLength, true);
  view.setUint32(binHeaderOffset + 4, 0x004e4942, true); // 'BIN\0'
  let writeOffset = binHeaderOffset + 8;
  for (const chunk of chunks) {
    glb.set(chunk, writeOffset);
    writeOffset += chunk.byteLength;
  }
  return glb;
}
