/* SPDX-License-Identifier: MPL-2.0 */
'use strict';

const STEP_MAX_COMPONENTS = 50000;
const STEP_MAX_VERTICES = 24000000;
const STEP_MAX_TRIANGLES = 15000000;

function stepColor(value) {
  return Array.isArray(value) && value.length === 3
    && value.every(component => Number.isFinite(component) && component >= 0 && component <= 1)
    ? value : null;
}

function stepColoredBuffers(coordinates, triangles, normals, faces, baseColor) {
  if (!faces.some(face => face.color)) return {};
  const palette = [baseColor ?? [.32, .42, .49]];
  const paletteKeys = new Map([[palette[0].join(','), 0]]);
  const faceColors = faces.map(face => {
    if (!face.color) return 0;
    const key = face.color.join(',');
    if (!paletteKeys.has(key)) {
      paletteKeys.set(key, palette.length);
      palette.push(face.color);
    }
    return paletteKeys.get(key);
  });
  const colors = new Float32Array(coordinates.length);
  const colorIndices = new Int32Array(coordinates.length / 3).fill(-1);
  const additions = [], extraColors = [], extraNormals = [], remapped = new Map();
  let faceIndex = 0;
  const index = new Uint32Array(triangles.length);
  for (let offset = 0; offset < triangles.length; offset++) {
    const vertex = triangles[offset];
    const triangle = (offset / 3) | 0;
    while (faces[faceIndex]?.last < triangle) faceIndex++;
    const colorIndex = faces[faceIndex]?.first <= triangle ? faceColors[faceIndex] : 0;
    if (colorIndices[vertex] === -1) {
      const col = palette[colorIndex];
      const v3 = vertex * 3;
      colors[v3] = col[0]; colors[v3 + 1] = col[1]; colors[v3 + 2] = col[2];
      colorIndices[vertex] = colorIndex;
    }
    if (colorIndices[vertex] === colorIndex) {
      index[offset] = vertex;
      continue;
    }
    const key = vertex + ':' + colorIndex;
    let mapped = remapped.get(key);
    if (mapped === undefined) {
      mapped = (coordinates.length + additions.length) / 3;
      remapped.set(key, mapped);
      const start = vertex * 3;
      additions.push(coordinates[start], coordinates[start + 1], coordinates[start + 2]);
      if (normals) extraNormals.push(normals[start], normals[start + 1], normals[start + 2]);
      const col = palette[colorIndex];
      extraColors.push(col[0], col[1], col[2]);
    }
    index[offset] = mapped;
  }
  if (!additions.length) return { index, colors };
  function append(values, extra) {
    const result = new Float32Array(values.length + extra.length);
    result.set(values);
    result.set(extra, values.length);
    return result;
  }
  return {
    index,
    colors: append(colors, extraColors),
    positions: append(coordinates, additions),
    normals: normals ? append(normals, extraNormals) : null,
  };
}

function adaptStepMeshes(result, limits = {}) {
  const maxComponents = limits.maxComponents ?? STEP_MAX_COMPONENTS;
  const maxVertices = limits.maxVertices ?? STEP_MAX_VERTICES;
  const maxTriangles = limits.maxTriangles ?? STEP_MAX_TRIANGLES;

  if (result?.success !== true || !Array.isArray(result.meshes)
      || result.meshes.length < 1 || result.meshes.length > maxComponents) {
    throw new Error(`STEP did not produce between 1 and ${maxComponents.toLocaleString()} components.`);
  }

  let vertexCount = 0;
  let triangleCount = 0;
  const adapted = [];
  for (let index = 0; index < result.meshes.length; index++) {
    const mesh = result.meshes[index];
    result.meshes[index] = null;
    const coordinates = mesh?.attributes?.position?.array;
    const triangles = mesh?.index?.array;
    const rawNormals = mesh?.attributes?.normal?.array;
    const isCoordArray = Array.isArray(coordinates) || ArrayBuffer.isView(coordinates);
    const isTriArray = Array.isArray(triangles) || ArrayBuffer.isView(triangles);
    // Large STEP assemblies frequently contain empty datum/wireframe/sub-assembly
    // leaves with 0 vertices or 0 triangles — skip those instead of aborting the import.
    if (!isCoordArray || !coordinates.length || !isTriArray || !triangles.length) {
      continue;
    }
    if (coordinates.length % 3 || triangles.length % 3) {
      continue;
    }
    const vertices = coordinates.length / 3;
    const tris = triangles.length / 3;
    vertexCount += vertices;
    triangleCount += tris;
    if (vertexCount > maxVertices || triangleCount > maxTriangles) {
      throw new Error(`STEP exceeds ${maxVertices.toLocaleString()} vertices or ${maxTriangles.toLocaleString()} triangles.`);
    }
    let invalidCoord = false;
    for (let i = 0; i < coordinates.length; i++) {
      const value = coordinates[i];
      if (!Number.isFinite(value) || Math.abs(value) > 1e7) {
        invalidCoord = true;
        break;
      }
    }
    if (invalidCoord) continue;
    let invalidIndex = false;
    for (let i = 0; i < triangles.length; i++) {
      const value = triangles[i];
      if (!Number.isSafeInteger(value) || value < 0 || value >= vertices) {
        invalidIndex = true;
        break;
      }
    }
    if (invalidIndex) continue;
    let normals = null;
    if (rawNormals != null) {
      const isNormArray = Array.isArray(rawNormals) || ArrayBuffer.isView(rawNormals);
      if (isNormArray && rawNormals.length === coordinates.length) {
        let validNormals = true;
        for (let i = 0; i < rawNormals.length; i++) {
          if (!Number.isFinite(rawNormals[i])) { validNormals = false; break; }
        }
        if (validNormals) normals = rawNormals;
      }
    }
    const color = stepColor(mesh.color);
    const sourceFaces = Array.isArray(mesh.brep_faces) ? mesh.brep_faces : [];
    const faceRanges = [];
    if (sourceFaces.length <= tris) {
      let previous = -1;
      const sorted = sourceFaces
        .map(face => ({ first: face?.first, last: face?.last, color: stepColor(face?.color) }))
        .filter(({ first, last }) => Number.isSafeInteger(first) && Number.isSafeInteger(last) && first >= 0 && last >= first && last < tris)
        .sort((a, b) => a.first - b.first);
      for (const range of sorted) {
        if (range.first <= previous) continue;
        faceRanges.push(range);
        previous = range.last;
      }
    }

    const colored = limits.skipFaceColors ? {} : stepColoredBuffers(coordinates, triangles, normals, faceRanges, color);
    if (colored.positions) vertexCount += colored.positions.length / 3 - vertices;
    if (vertexCount > maxVertices) throw new Error('STEP face colors exceed the display vertex budget.');
    adapted.push({
      name: mesh.name || 'Component ' + (adapted.length + 1),
      color,
      positions: colored.positions ?? Float32Array.from(coordinates),
      normals: colored.positions ? colored.normals : normals == null ? null : Float32Array.from(normals),
      index: colored.index ?? Uint32Array.from(triangles),
      colors: colored.colors,
      faceRanges,
    });
  }
  if (!adapted.length && !limits.allowEmpty) {
    throw new Error('STEP contained no displayable solid mesh geometry.');
  }
  return adapted;
}

/**
 * Split a large multi-part STEP Part 21 assembly into byte-budgeted valid STEP
 * chunks (preserving assembly hierarchy, transforms, names, and styles) so
 * WASM32 occt-import-js can tessellate 100–300+ MiB assemblies without hitting
 * BRepMesh_IncrementalMesh OOM.
 * @param {Uint8Array} bytes
 * @param {{ targetChunkBytes?: number }} [options]
 * @returns {Array<{ bytes: Uint8Array, repCount: number }> | null}
 */
function splitStepAssemblyChunks(bytes, options = {}) {
  const targetChunkBytes = options.targetChunkBytes ?? 20 * 1024 * 1024;
  // Fast latin1 decode (1 byte = 1 char) to minimize memory overhead
  const decoder = new TextDecoder('latin1');
  const raw = decoder.decode(bytes);
  const dataIdx = raw.indexOf('DATA;');
  const endIdx = raw.lastIndexOf('ENDSEC;');
  if (dataIdx < 0 || endIdx <= dataIdx) return null;
  const header = raw.slice(0, dataIdx + 5);
  const dataBody = raw.slice(dataIdx + 5, endIdx);

  const entities = new Map();
  const asmLinks = [];
  const styleByItem = new Map();
  const shapeRepCandidates = [];
  const isShapeModel = body =>
    body.startsWith('SHELL_BASED_SURFACE_MODEL') ||
    body.startsWith('MANIFOLD_SOLID_BREP') ||
    body.startsWith('BREP_WITH_VOIDS') ||
    body.startsWith('FACETED_BREP');

  const entRe = /#(\d+)\s*=\s*([^;]*;)/g;
  let m;
  while ((m = entRe.exec(dataBody))) {
    const id = Number(m[1]);
    const body = m[2];
    entities.set(id, body);
    if (
      body.startsWith('MANIFOLD_SURFACE_SHAPE_REPRESENTATION') ||
      body.startsWith('ADVANCED_BREP_SHAPE_REPRESENTATION') ||
      body.startsWith('FACETED_BREP_SHAPE_REPRESENTATION') ||
      body.startsWith('GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION') ||
      body.startsWith('SHAPE_REPRESENTATION(')
    ) {
      shapeRepCandidates.push(id);
    } else if (body.startsWith('STYLED_ITEM')) {
      const refs = body.match(/#(\d+)/g);
      if (refs && refs.length >= 2) {
        const target = Number(refs[refs.length - 1].slice(1));
        let arr = styleByItem.get(target);
        if (!arr) { arr = []; styleByItem.set(target, arr); }
        arr.push(id);
      }
    } else if (
      body.startsWith('CONTEXT_DEPENDENT_SHAPE_REPRESENTATION') ||
      body.startsWith('SHAPE_DEFINITION_REPRESENTATION') ||
      body.startsWith('SHAPE_REPRESENTATION_RELATIONSHIP') ||
      body.startsWith('APPLICATION_PROTOCOL_DEFINITION')
    ) {
      asmLinks.push(id);
    }
  }

  const repChildren = new Map();
  const refRe = /#(\d+)/g;
  for (const id of shapeRepCandidates) {
    const body = entities.get(id);
    const items = [];
    refRe.lastIndex = 0;
    let rm;
    while ((rm = refRe.exec(body))) {
      const tid = Number(rm[1]);
      const tb = entities.get(tid);
      if (tb && isShapeModel(tb)) items.push(tid);
    }
    if (items.length) repChildren.set(id, items);
  }
  if (repChildren.size <= 1) return null;

  // Measure each rep's unique geometry byte footprint so we can pack balanced chunks
  const repEntries = [];
  const allRepIds = [...repChildren.keys()];
  const globalVisited = new Set();
  for (const repId of allRepIds) {
    let estBytes = 0;
    const stack = [...repChildren.get(repId)];
    const localSeen = new Set();
    while (stack.length) {
      const cur = stack.pop();
      if (localSeen.has(cur)) continue;
      localSeen.add(cur);
      const body = entities.get(cur);
      if (!body) continue;
      estBytes += body.length + 12;
      if (!globalVisited.has(cur)) {
        globalVisited.add(cur);
        refRe.lastIndex = 0;
        let rm;
        while ((rm = refRe.exec(body))) {
          const nxt = Number(rm[1]);
          if (!localSeen.has(nxt)) stack.push(nxt);
        }
      }
    }
    repEntries.push({ repId, estBytes });
  }
  globalVisited.clear();

  // Pack reps into byte- and shape-budgeted batches so no single WASM batch
  // ever exceeds BRepMesh_IncrementalMesh's 32-bit heap ceiling.
  const maxShapesPerBatch = options.maxShapesPerBatch ?? 450;
  const maxRepsPerBatch = options.maxRepsPerBatch ?? 100;
  const batches = [];
  let currentBatch = [];
  let currentBytes = 0;
  let currentShapes = 0;
  for (const entry of repEntries) {
    const shapeCount = repChildren.get(entry.repId)?.length || 1;
    if (
      currentBatch.length &&
      (currentBytes + entry.estBytes > targetChunkBytes ||
       currentShapes + shapeCount > maxShapesPerBatch ||
       currentBatch.length >= maxRepsPerBatch)
    ) {
      batches.push(currentBatch);
      currentBatch = [];
      currentBytes = 0;
      currentShapes = 0;
    }
    currentBatch.push(entry.repId);
    currentBytes += entry.estBytes;
    currentShapes += shapeCount;
  }
  if (currentBatch.length) batches.push(currentBatch);
  if (batches.length <= 1) return null;

  // Build valid STEP Uint8Array per batch (preserving assembly transform skeleton)
  const encodeLatin1 = str => {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  };

  const chunks = [];
  for (const batchReps of batches) {
    const keepSet = new Set(batchReps);
    const dropReps = new Set();
    const dropItems = new Set();
    for (const repId of allRepIds) {
      if (!keepSet.has(repId)) {
        dropReps.add(repId);
        for (const tid of repChildren.get(repId)) dropItems.add(tid);
      }
    }
    const needed = new Set();
    const queue = [];
    for (const id of asmLinks) {
      const body = entities.get(id);
      if (body.startsWith('SHAPE_REPRESENTATION_RELATIONSHIP')) {
        refRe.lastIndex = 0;
        let rm, touchesDropped = false;
        while ((rm = refRe.exec(body))) {
          if (dropReps.has(Number(rm[1]))) { touchesDropped = true; break; }
        }
        if (touchesDropped) continue;
      }
      queue.push(id);
    }
    for (const repId of batchReps) {
      queue.push(repId);
      for (const tid of repChildren.get(repId)) {
        const styles = styleByItem.get(tid);
        if (styles) for (const sid of styles) queue.push(sid);
      }
    }
    while (queue.length) {
      const id = queue.pop();
      if (needed.has(id) || dropItems.has(id) || dropReps.has(id)) continue;
      const body = entities.get(id);
      if (!body) continue;
      needed.add(id);
      refRe.lastIndex = 0;
      let rm;
      while ((rm = refRe.exec(body))) {
        const nxt = Number(rm[1]);
        if (!needed.has(nxt) && !dropItems.has(nxt) && !dropReps.has(nxt)) queue.push(nxt);
      }
    }
    const parts = [header, '\n'];
    for (const id of needed) {
      parts.push('#', String(id), '=', entities.get(id), '\n');
    }
    parts.push('ENDSEC;\nEND-ISO-10303-21;\n');
    chunks.push({ bytes: encodeLatin1(parts.join('')), repCount: batchReps.length });
  }
  return chunks;
}
