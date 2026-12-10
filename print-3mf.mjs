// 3MF Core mesh export using only browser-standard APIs.
const encoder = new TextEncoder();
const xml = '<?xml version="1.0" encoding="UTF-8"?>';
const modelPath = '3D/3dmodel.model';
const limits = { objects: 4096, triangles: 250_000, vertices: 750_000 };

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

function storedZip(entries) {
  const directory = [];
  const contents = [];
  let offset = 0;
  let directoryLength = 0;
  for (const [path, data] of entries) {
    const name = encoder.encode(path);
    let crc = 0xffffffff;
    for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    const local = new Uint8Array(30 + name.length);
    const header = new DataView(local.buffer);
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(12, 0x21, true);
    header.setUint32(14, crc ^ 0xffffffff, true);
    header.setUint32(18, data.length, true);
    header.setUint32(22, data.length, true);
    header.setUint16(26, name.length, true);
    local.set(name, 30);
    const central = new Uint8Array(46 + name.length);
    const entry = new DataView(central.buffer);
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    central.set(local.subarray(4, 30), 6);
    entry.setUint32(42, offset, true);
    central.set(name, 46);
    directory.push(central);
    contents.push(local, data);
    offset += local.length + data.length;
    directoryLength += central.length;
  }
  const end = new Uint8Array(22);
  const footer = new DataView(end.buffer);
  footer.setUint32(0, 0x06054b50, true);
  footer.setUint16(8, entries.length, true);
  footer.setUint16(10, entries.length, true);
  footer.setUint32(12, directoryLength, true);
  footer.setUint32(16, offset, true);
  const archive = new Uint8Array(offset + directoryLength + end.length);
  let cursor = 0;
  for (const bytes of [...contents, ...directory, end]) {
    archive.set(bytes, cursor);
    cursor += bytes.length;
  }
  return archive;
}

const isArray = value => Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));
const next = edge => edge % 3 === 2 ? edge - 2 : edge + 1;
const coordinateKey = (x, y, z) => `${x},${y},${z}`;
const xmlEscapes = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\t': '&#9;', '\n': '&#10;', '\r': '&#13;'
};

function xmlName(name) {
  return name.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '\uFFFD')
    .replace(/[&<>"\t\r\n]/g, char => xmlEscapes[char]);
}

function weldMesh(positions, index, fail) {
  const vertexCount = positions.length / 3;
  const vertices = [];
  const triangles = new Uint32Array(index.length);
  const keys = new Array(vertexCount);
  const byCoordinate = new Map();
  for (const value of positions) if (!Number.isFinite(value)) fail('contains a non-finite coordinate');
  const keyFor = vertex => {
    if (!Number.isInteger(vertex) || vertex < 0 || vertex >= vertexCount) fail('contains an invalid vertex index');
    const offset = vertex * 3;
    return keys[vertex] ??= coordinateKey(positions[offset], positions[offset + 1], positions[offset + 2]);
  };
  const append = (key, vertex) => {
    let welded = byCoordinate.get(key);
    if (welded === undefined) {
      const offset = vertex * 3;
      welded = vertices.length / 3;
      byCoordinate.set(key, welded);
      vertices.push(positions[offset], positions[offset + 1], positions[offset + 2]);
    }
    return welded;
  };
  let kept = 0;
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i], b = index[i + 1], c = index[i + 2];
    const keyA = keyFor(a), keyB = keyFor(b), keyC = keyFor(c);
    // A triangle collapsed to an exact point or line contributes no mesh surface.
    if (keyA === keyB || keyB === keyC || keyC === keyA) continue;
    triangles[kept++] = append(keyA, a);
    triangles[kept++] = append(keyB, b);
    triangles[kept++] = append(keyC, c);
  }
  if (kept < 12) fail('has fewer than four triangles after removing exactly collapsed triangles');
  return { vertices, triangles: triangles.subarray(0, kept) };
}

function checkTopology(vertices, triangles, fail) {
  const vertexCount = vertices.length / 3;
  const edgeByVertices = new Map();
  const opposite = new Int32Array(triangles.length).fill(-1);
  for (let edge = 0; edge < triangles.length; edge++) {
    const a = triangles[edge], b = triangles[next(edge)];
    const key = Math.min(a, b) * vertexCount + Math.max(a, b);
    const other = edgeByVertices.get(key);
    if (other === undefined) {
      edgeByVertices.set(key, edge);
    } else {
      if (opposite[other] !== -1) fail('contains a non-manifold edge');
      if (triangles[other] === a) fail('contains an inconsistently oriented edge');
      opposite[edge] = other;
      opposite[other] = edge;
    }
  }
  if (opposite.includes(-1)) fail('contains an open boundary after exact-coordinate welding');

  // One closed ring of incident faces is required at each welded vertex.
  const visitedEdges = new Uint8Array(triangles.length);
  const visitedVertices = new Uint8Array(vertexCount);
  for (let edge = 0; edge < triangles.length; edge++) {
    if (visitedEdges[edge]) continue;
    const vertex = triangles[edge];
    if (visitedVertices[vertex]) fail('contains a non-manifold vertex');
    visitedVertices[vertex] = 1;
    let current = edge;
    do {
      visitedEdges[current] = 1;
      current = next(opposite[current]);
    } while (current !== edge);
  }
  return opposite;
}

function checkShells(vertices, triangles, opposite, fail) {
  const visited = new Uint8Array(triangles.length / 3);
  for (let seed = 0; seed < visited.length; seed++) {
    if (visited[seed]) continue;
    const root = 3 * triangles[seed * 3];
    const ox = vertices[root], oy = vertices[root + 1], oz = vertices[root + 2];
    const stack = [seed];
    visited[seed] = 1;
    let volume = 0;
    let correction = 0;
    while (stack.length) {
      const start = stack.pop() * 3;
      const a = triangles[start] * 3, b = triangles[start + 1] * 3, c = triangles[start + 2] * 3;
      const bx = vertices[b] - vertices[a], by = vertices[b + 1] - vertices[a + 1], bz = vertices[b + 2] - vertices[a + 2];
      const cx = vertices[c] - vertices[a], cy = vertices[c + 1] - vertices[a + 1], cz = vertices[c + 2] - vertices[a + 2];
      const nx = by * cz - bz * cy, ny = bz * cx - bx * cz, nz = bx * cy - by * cx;
      const area = Math.hypot(nx, ny, nz);
      if (!Number.isFinite(area) || area === 0) fail('contains a zero-area or numerically invalid triangle');
      const term = (vertices[a] - ox) * nx + (vertices[a + 1] - oy) * ny + (vertices[a + 2] - oz) * nz;
      const adjusted = term - correction;
      const sum = volume + adjusted;
      correction = (sum - volume) - adjusted;
      volume = sum;
      for (let edge = start; edge < start + 3; edge++) {
        const neighbor = Math.floor(opposite[edge] / 3);
        if (!visited[neighbor]) {
          visited[neighbor] = 1;
          stack.push(neighbor);
        }
      }
    }
    if (!Number.isFinite(volume) || volume === 0) fail('contains a shell without a valid enclosed volume');
    if (volume < 0) fail('contains an inward-wound shell (including cavity shells this exporter cannot validate)');
  }
}

/**
 * Prepare indexed source meshes in millimetres. Positions are assembly-origin-relative
 * and already include source part placements. The caller can restore the common
 * assembly origin without applying viewer transforms.
 * Checks closed edge and vertex topology, orientation and signed shell volume.
 */
export function preparePrintMeshes(meshes, assemblyOrigin = [0, 0, 0], operation = 'Print mesh check') {
  if (!Array.isArray(meshes) || !meshes.length) throw Error(`${operation} requires at least one source mesh.`);
  if (meshes.length > limits.objects) throw Error(`${operation} supports up to ${limits.objects} mesh objects.`);
  if (!isArray(assemblyOrigin) || assemblyOrigin.length !== 3 || !Array.from(assemblyOrigin).every(Number.isFinite)) {
    throw Error(`${operation} requires a finite three-coordinate assembly origin in millimetres.`);
  }
  const origin = Array.from(assemblyOrigin);
  let totalVertices = 0;
  let totalTriangles = 0;
  const sources = Array.from(meshes, (mesh, i) => {
    const name = typeof mesh?.name === 'string' && mesh.name ? mesh.name : `Part ${i + 1}`;
    if (name.length > 1024) throw Error(`${operation} cannot store the name of part ${i + 1} (over 1024 characters).`);
    const fail = reason => { throw Error(`${operation}: part ${i + 1} (${name}) ${reason}.`); };
    const positions = mesh?.positions, index = mesh?.index ?? mesh?.indices;
    if (!isArray(positions) || positions.length < 12 || positions.length % 3 !== 0 ||
        !isArray(index) || index.length < 12 || index.length % 3 !== 0) {
      fail('requires indexed positions and at least four triangles');
    }
    totalVertices += positions.length / 3;
    totalTriangles += index.length / 3;
    return { name, positions, index, fail };
  });
  if (totalVertices > limits.vertices || totalTriangles > limits.triangles) {
    throw Error(`${operation} supports up to ${limits.vertices} input vertices and ${limits.triangles} triangles per model.`);
  }

  return { origin, sources: sources.map(({ name, positions, index, fail }) => {
    const { vertices, triangles } = weldMesh(positions, index, fail);
    const opposite = checkTopology(vertices, triangles, fail);
    checkShells(vertices, triangles, opposite, fail);
    for (let j = 0; j < vertices.length; j++) {
      if (!Number.isFinite(vertices[j] + origin[j % 3])) {
        fail('exceeds the finite coordinate range after restoring the assembly origin');
      }
    }
    return { name, vertices, triangles, removedTriangles: (index.length - triangles.length) / 3 };
  }) };
}

export function exportPrint3mf(meshes, assemblyOrigin = [0, 0, 0]) {
  const { origin, sources } = preparePrintMeshes(meshes, assemblyOrigin, '3MF export');
  const model = [xml, '<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>'];
  sources.forEach(({ name, vertices, triangles }, i) => {
    model.push(`<object id="${i + 1}" type="model" name="${xmlName(name)}"><mesh><vertices>`);
    for (let j = 0; j < vertices.length; j += 3) {
      model.push(`<vertex x="${vertices[j]}" y="${vertices[j + 1]}" z="${vertices[j + 2]}"/>`);
    }
    model.push('</vertices><triangles>');
    for (let j = 0; j < triangles.length; j += 3) {
      model.push(`<triangle v1="${triangles[j]}" v2="${triangles[j + 1]}" v3="${triangles[j + 2]}"/>`);
    }
    model.push('</triangles></mesh></object>');
  });
  model.push('</resources><build>');
  const transform = origin.some(Boolean) ? ` transform="1 0 0 0 1 0 0 0 1 ${origin.join(' ')}"` : '';
  for (let i = 1; i <= sources.length; i++) model.push(`<item objectid="${i}"${transform}/>`);
  model.push('</build></model>');

  const contentTypes = xml + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>';
  const relationships = xml + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    `<Relationship Target="/${modelPath}" Id="model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
  return storedZip([
    ['[Content_Types].xml', encoder.encode(contentTypes)],
    ['_rels/.rels', encoder.encode(relationships)],
    [modelPath, encoder.encode(model.join(''))],
  ]);
}
