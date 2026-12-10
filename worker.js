'use strict';
const MAX_WORKER_BYTES = 1024 * 1024 * 1024;
const TOPOLOGY_TRIANGLE_LIMIT = 450000;
const TOPOLOGY_FILE_LIMIT = 64 * 1024 * 1024;
let kernel;

function stepTessellationProfile(byteLength) {
 const mib = byteLength / (1024 * 1024);
 if (mib >= 320) return { linearDeflection: 3.5, boundingBoxRatio: 0.018, angularDeflection: 1.4, largePreview: true };
 if (mib >= 180) return { linearDeflection: 2.0, boundingBoxRatio: 0.012, angularDeflection: 1.2, largePreview: true };
 if (mib >= 80) return { linearDeflection: 1.0, boundingBoxRatio: 0.008, angularDeflection: 0.9, largePreview: true };
 if (mib >= 24) return { linearDeflection: 0.5, boundingBoxRatio: 0.005, angularDeflection: 0.65, largePreview: true };
 if (mib >= 8) return { linearDeflection: 0.25, angularDeflection: 0.35, largePreview: true };
 if (mib >= 1) return { linearDeflection: 0.12, angularDeflection: 0.22, largePreview: true };
 return { linearDeflection: 0.05, angularDeflection: 0.16, largePreview: false };
}

self.onmessage = async ({ data }) => {
 try {
  let bytes = data.bytes;
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_WORKER_BYTES) {
   throw Error(`Choose a nonempty model file up to ${Math.round(MAX_WORKER_BYTES / 1024 / 1024)} MiB.`);
  }
  const byteLength = bytes.length;
  if (data.format === 'stl') {
   self.postMessage({ stage: 'stl' });
   const { parseStl } = await import('/stl-mesh.mjs');
   const { meshStats } = await import('/geometry.mjs');
   const mesh = parseStl(bytes);
   bytes = null;
   data.bytes = null;
   const stats = { ...meshStats(mesh.positions, mesh.index), exact: false };
   const simplifiedTopology = mesh.index.length / 3 > TOPOLOGY_TRIANGLE_LIMIT;
   self.postMessage(
    { ok: true, meshes: [{ ...mesh, name: 'STL mesh', flatShading: true, stats }], simplifiedTopology },
    [mesh.positions.buffer, mesh.index.buffer]
   );
   return;
  }
  if (!/ISO-10303-21\s*;/i.test(new TextDecoder().decode(bytes.subarray(0, 256)))) {
   throw Error('This file is not STEP Part 21 data.');
  }
  if (!kernel) {
   self.postMessage({ stage: 'engine' });
   importScripts('/engine/step-mesh.js', '/engine/occt-import-js.js');
   kernel = occtimportjs({
    locateFile: () => '/engine/occt-import-js.wasm',
    onAbort: (what) => { kernel = null; throw Error('Browser WASM32 memory limit reached (' + String(what || 'abort') + ').'); },
   });
  }
  const occt = await kernel;
  const start = performance.now();
  let profile = stepTessellationProfile(byteLength);
  const sizeMiB = (byteLength / (1024 * 1024)).toFixed(1);
  self.postMessage({
   stage: 'tessellate',
   detail: byteLength >= 16 * 1024 * 1024
    ? `Tessellating ${sizeMiB} MiB STEP (${profile.linearDeflection} mm detail)…`
    : undefined
  });

  const readWith = (buf, p) => occt.ReadStepFile(buf, p.boundingBoxRatio
   ? {
     linearUnit: 'millimeter',
     linearDeflectionType: 'bounding_box_ratio',
     linearDeflection: p.boundingBoxRatio,
     angularDeflection: p.angularDeflection,
    }
   : {
     linearUnit: 'millimeter',
     linearDeflectionType: 'absolute_value',
     linearDeflection: p.linearDeflection,
     angularDeflection: p.angularDeflection,
    });

  let skipFaceColors = byteLength >= 32 * 1024 * 1024;
  let adapted;
  const runChunkedAssembly = () => {
   if (typeof splitStepAssemblyChunks !== 'function') return null;
   self.postMessage({
    stage: 'tessellate',
    detail: `Splitting large ${sizeMiB} MiB STEP assembly into memory-safe batches…`
   });
   const chunks = splitStepAssemblyChunks(bytes, { targetChunkBytes: 20 * 1024 * 1024 });
   if (!chunks || chunks.length <= 1) return null;
   bytes = null;
   data.bytes = null;
   const merged = [];
   for (let ci = 0; ci < chunks.length; ci++) {
    self.postMessage({
     stage: 'tessellate',
     detail: `Tessellating batch ${ci + 1} of ${chunks.length} (${merged.length} parts ready)…`
    });
    const chunkBytes = chunks[ci].bytes;
    chunks[ci] = null;
    try {
     const raw = readWith(chunkBytes, profile);
     const partMeshes = adaptStepMeshes(raw, { skipFaceColors: true, allowEmpty: true });
     for (const pm of partMeshes) merged.push(pm);
    } catch (chunkErr) {
     // Retry individual dense chunk at coarser detail
     const coarse = {
      linearDeflection: Number((profile.linearDeflection * 2.5).toFixed(3)),
      boundingBoxRatio: Math.min(0.05, Number(((profile.boundingBoxRatio || 0.008) * 2.5).toFixed(4))),
      angularDeflection: Math.min(1.55, Number((profile.angularDeflection * 1.25).toFixed(3))),
      largePreview: true,
     };
     try {
      const raw = readWith(chunkBytes, coarse);
      const partMeshes = adaptStepMeshes(raw, { skipFaceColors: true, allowEmpty: true });
      for (const pm of partMeshes) merged.push(pm);
     } catch {}
    }
   }
   if (!merged.length) throw Error('STEP contained no displayable solid mesh geometry.');
   return merged;
  };

  if (byteLength >= 48 * 1024 * 1024) {
   adapted = runChunkedAssembly();
  }
  if (!adapted) {
   for (let attempt = 0; attempt < 3; attempt++) {
    try {
     const raw = readWith(bytes, profile);
     adapted = adaptStepMeshes(raw, { skipFaceColors });
     break;
    } catch (err) {
     const msg = String(err?.message || err);
     if (attempt === 0 && /no displayable solid|out of memory|memory access/i.test(msg)) {
      const chunked = runChunkedAssembly();
      if (chunked) { adapted = chunked; break; }
     }
     if (attempt < 2 && /exceeds|budget|vertex|triangle|face/i.test(msg)) {
      const factor = attempt === 0 ? 2.5 : 3.0;
      skipFaceColors = true;
      profile = {
       linearDeflection: Number((profile.linearDeflection * factor).toFixed(3)),
       boundingBoxRatio: Math.min(0.05, Number(((profile.boundingBoxRatio || 0.005) * (attempt === 0 ? 2.0 : 2.5)).toFixed(4))),
       angularDeflection: Math.min(1.55, Number((profile.angularDeflection * 1.25).toFixed(3))),
       largePreview: true,
      };
      self.postMessage({
       stage: 'retry',
       detail: `Retrying STEP at coarser detail (pass ${attempt + 2}/3)…`
      });
     } else {
      throw err;
     }
    }
   }
  }
  // Free raw STEP input buffer immediately to reduce peak RAM before mesh stats & transfer
  bytes = null;
  data.bytes = null;

  self.postMessage({ stage: 'analyze' });
  const totalTriangles = adapted.reduce((sum, m) => sum + m.index.length / 3, 0);
  const simplifiedTopology = byteLength > TOPOLOGY_FILE_LIMIT || totalTriangles > TOPOLOGY_TRIANGLE_LIMIT;
  const [{ meshStats }, topoMod] = await Promise.all([
   import('/geometry.mjs'),
   simplifiedTopology ? Promise.resolve(null) : import('/step-preview-topology.mjs'),
  ]);
  const meshes = adapted.map(({ faceRanges, ...mesh }) => ({
   ...mesh,
   ...(topoMod
    ? topoMod.stepPreviewTopology(mesh.positions, mesh.index, faceRanges)
    : {
      vertices: [],
      edges: [],
      faces: Array.isArray(faceRanges)
       ? faceRanges.map(({ first, last }, id) => ({ id, first, last, type: 'STEP surface preview', vertexIds: [], edgeIds: [] }))
       : [],
      topologyDeferred: Boolean(faceRanges?.length),
     }),
   stats: { ...meshStats(mesh.positions, mesh.index), exact: false },
  }));
  const transferSet = new Set();
  for (const m of meshes) {
   transferSet.add(m.positions.buffer);
   transferSet.add(m.index.buffer);
   if (m.normals) transferSet.add(m.normals.buffer);
   if (m.colors) transferSet.add(m.colors.buffer);
  }
  self.postMessage({
   ok: true,
   meshes,
   largePreview: profile.largePreview,
   linearDeflection: profile.linearDeflection,
   simplifiedTopology,
   milliseconds: performance.now() - start,
  }, [...transferSet]);
 } catch (e) {
  const raw = String(e?.message || e);
  if (/out of memory|memory access out of bounds|allocation failed|RangeError|abort/i.test(raw)) kernel = null;
  const friendly = /out of memory|memory access out of bounds|allocation failed|RangeError|abort/i.test(raw)
   ? 'Browser WASM32 memory limit reached on this very large STEP file. Run start-viewer.cmd (local 64-bit FreeCAD engine) — the extension will connect automatically and open files up to 2 GiB.'
   : raw.slice(0, 300);
  self.postMessage({ ok: false, error: friendly });
 }
};
