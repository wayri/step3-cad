// OCCT identifies source faces but does not supply their analytic edge curves.
// Recover display boundaries by cancelling the interior triangulation of each face.
export function stepPreviewTopology(positions, index, ranges) {
  if (!ranges?.length) return {};
  const points = [];
  const welded = new Map();
  const vertex = new Uint32Array(positions.length / 3);
  for (let i = 0; i < vertex.length; i++) {
    const point = Array.from(positions.subarray(i * 3, i * 3 + 3));
    const key = point.map(value => Math.round(value * 1e5)).join(',');
    if (!welded.has(key)) {
      welded.set(key, points.length);
      points.push(point);
    }
    vertex[i] = welded.get(key);
  }
  const boundaries = new Map();
  const faces = ranges.map(({first, last}, id) => {
    const boundary = new Map();
    let area = 0, nx = 0, ny = 0, nz = 0;
    let minDot = 1, refNx = 0, refNy = 0, refNz = 0, hasRef = false;
    for (let i = first * 3; i <= last * 3; i += 3) {
      const ia = index[i], ib = index[i + 1], ic = index[i + 2];
      const a = vertex[ia], b = vertex[ib], c = vertex[ic];
      const ax = positions[ia * 3], ay = positions[ia * 3 + 1], az = positions[ia * 3 + 2];
      const ux = positions[ib * 3] - ax, uy = positions[ib * 3 + 1] - ay, uz = positions[ib * 3 + 2] - az;
      const vx = positions[ic * 3] - ax, vy = positions[ic * 3 + 1] - ay, vz = positions[ic * 3 + 2] - az;
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      const mag = Math.hypot(cx, cy, cz);
      if (mag > 1e-12) {
        area += mag * 0.5;
        nx += cx; ny += cy; nz += cz;
        const tx = cx / mag, ty = cy / mag, tz = cz / mag;
        if (!hasRef) { refNx = tx; refNy = ty; refNz = tz; hasRef = true; }
        else { const d = tx * refNx + ty * refNy + tz * refNz; if (d < minDot) minDot = d; }
      }
      for (const [u, v] of [[a,b],[b,c],[c,a]]) {
        if (u === v) continue;
        const key = u < v ? u * points.length + v : v * points.length + u;
        if (boundary.has(key)) boundary.delete(key);
        else boundary.set(key, [u,v]);
      }
    }
    for (const [key, ends] of boundary) {
      if (!boundaries.has(key)) boundaries.set(key,{ends,faces:[]});
      boundaries.get(key).faces.push(id);
    }
    const nLen = Math.hypot(nx, ny, nz);
    const normal = nLen > 1e-12 ? [nx / nLen, ny / nLen, nz / nLen] : [0, 0, 1];
    const type = minDot > 0.999 ? 'Planar CAD surface' : 'Curved CAD surface';
    return {id,first,last,area,normal,type,vertexIds:[],edgeIds:[]};
  });

  const groups = new Map();
  for (const segment of boundaries.values()) {
    const key = segment.faces.join(',');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(segment);
  }
  const edges = [], vertices = [], vertexIds = new Map();
  const cornerId = point => {
    if (!vertexIds.has(point)) {
      vertexIds.set(point, vertices.length);
      vertices.push(points[point]);
    }
    return vertexIds.get(point);
  };
  const vector = (a,b) => points[b].map((value,i)=>value-points[a][i]);
  for (const segments of groups.values()) {
    const neighborhood = new Map();
    for (const segment of segments) for (const end of segment.ends) {
      if (!neighborhood.has(end)) neighborhood.set(end, []);
      neighborhood.get(end).push(segment);
    }
    const opposite = (segment, point) => segment.ends[0] === point ? segment.ends[1] : segment.ends[0];
    const corners = new Set();
    for (const [point, neighbors] of neighborhood) {
      if (neighbors.length !== 2) corners.add(point);
      else if (segments[0].faces.length === 1) {
        const [a,b] = neighbors.map(segment => vector(point,opposite(segment,point)));
        const dot = a.reduce((sum,value,i)=>sum+value*b[i],0);
        if (dot > -.75 * Math.hypot(...a) * Math.hypot(...b)) corners.add(point);
      }
    }
    const unused = new Set(segments);
    const trace = (start, first) => {
      const chain = [start];
      let point = start, segment = first, length = 0;
      while (unused.delete(segment)) {
        const end = opposite(segment, point);
        length += Math.hypot(...vector(point,end));
        chain.push(end);
        point = end;
        if (point === start || corners.has(point)) break;
        segment = neighborhood.get(point).find(next=>unused.has(next));
      }
      const span=vector(start,point), chord=Math.hypot(...span);
      const direction=chord && length-chord < 1e-5 ? span.map(value=>value/chord) : null;
      const edge={id:edges.length,type:direction?'Straight STEP boundary':'STEP boundary preview',
        points:chain.map(id=>points[id]),length,direction};
      edges.push(edge);
      const ends=point===start&&!corners.has(point)?[]:[cornerId(start),cornerId(point)];
      for (const id of first.faces) {
        faces[id].edgeIds.push(edge.id);
        faces[id].vertexIds.push(...ends);
      }
    };
    for (const corner of corners) for (const segment of neighborhood.get(corner)) {
      if (unused.has(segment)) trace(corner,segment);
    }
    while (unused.size) {
      const segment=unused.values().next().value;
      trace(segment.ends[0],segment);
    }
  }
  return {faces,edges,vertices};
}

// Group triangulated meshes (STL / procedural / KiCad PCB) into smooth/planar CAD-like surfaces,
// sharp crease/boundary edges, and corner vertices so Surface/Edge/Point picking never falls back
// to single triangulation triangles.
export function meshSurfaceTopology(positions, index, { smoothCos = 0.94, maxTriangles = 150000 } = {}) {
  if (!positions?.length || !index?.length) return { faces: [], edges: [], vertices: [] };
  const triCount = Math.floor(index.length / 3);
  if (!triCount || triCount > maxTriangles) return { faces: [], edges: [], vertices: [] };

  const points = [];
  const welded = new Map();
  const vertex = new Uint32Array(positions.length / 3);
  for (let i = 0; i < vertex.length; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    let id = welded.get(key);
    if (id === undefined) {
      id = points.length;
      welded.set(key, id);
      points.push([x, y, z]);
    }
    vertex[i] = id;
  }

  const triNormals = new Float32Array(triCount * 3);
  const triAreas = new Float32Array(triCount);
  const edgeToTris = new Map();
  const nPts = points.length;

  for (let t = 0; t < triCount; t++) {
    const ia = index[t * 3], ib = index[t * 3 + 1], ic = index[t * 3 + 2];
    const ax = positions[ia * 3], ay = positions[ia * 3 + 1], az = positions[ia * 3 + 2];
    const ux = positions[ib * 3] - ax, uy = positions[ib * 3 + 1] - ay, uz = positions[ib * 3 + 2] - az;
    const vx = positions[ic * 3] - ax, vy = positions[ic * 3 + 1] - ay, vz = positions[ic * 3 + 2] - az;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const mag = Math.hypot(cx, cy, cz);
    if (mag > 1e-12) {
      triNormals[t * 3] = cx / mag;
      triNormals[t * 3 + 1] = cy / mag;
      triNormals[t * 3 + 2] = cz / mag;
      triAreas[t] = mag * 0.5;
    }
    const a = vertex[ia], b = vertex[ib], c = vertex[ic];
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      if (u === v) continue;
      const key = u < v ? u * nPts + v : v * nPts + u;
      let list = edgeToTris.get(key);
      if (!list) { list = []; edgeToTris.set(key, list); }
      list.push(t);
    }
  }

  const triFace = new Int32Array(triCount).fill(-1);
  const faces = [];
  const boundaries = new Map();
  const queue = [];

  for (let seed = 0; seed < triCount; seed++) {
    if (triFace[seed] !== -1) continue;
    const faceId = faces.length;
    triFace[seed] = faceId;
    queue.length = 0;
    queue.push(seed);
    const tris = [];
    let area = 0, nx = 0, ny = 0, nz = 0;
    const refNx = triNormals[seed * 3], refNy = triNormals[seed * 3 + 1], refNz = triNormals[seed * 3 + 2];
    let minDot = 1;

    for (let head = 0; head < queue.length; head++) {
      const t = queue[head];
      tris.push(t);
      const aTri = triAreas[t];
      area += aTri;
      const tnx = triNormals[t * 3], tny = triNormals[t * 3 + 1], tnz = triNormals[t * 3 + 2];
      nx += tnx * aTri; ny += tny * aTri; nz += tnz * aTri;
      const dRef = tnx * refNx + tny * refNy + tnz * refNz;
      if (dRef < minDot) minDot = dRef;

      const a = vertex[index[t * 3]], b = vertex[index[t * 3 + 1]], c = vertex[index[t * 3 + 2]];
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        if (u === v) continue;
        const key = u < v ? u * nPts + v : v * nPts + u;
        const neighbors = edgeToTris.get(key);
        if (!neighbors) continue;
        for (const nb of neighbors) {
          if (nb === t || triFace[nb] !== -1) continue;
          const dot = tnx * triNormals[nb * 3] + tny * triNormals[nb * 3 + 1] + tnz * triNormals[nb * 3 + 2];
          if (dot >= smoothCos) {
            triFace[nb] = faceId;
            queue.push(nb);
          }
        }
      }
    }

    const boundary = new Map();
    for (const t of tris) {
      const a = vertex[index[t * 3]], b = vertex[index[t * 3 + 1]], c = vertex[index[t * 3 + 2]];
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        if (u === v) continue;
        const key = u < v ? u * nPts + v : v * nPts + u;
        if (boundary.has(key)) boundary.delete(key);
        else boundary.set(key, [u, v]);
      }
    }
    for (const [key, ends] of boundary) {
      let b = boundaries.get(key);
      if (!b) { b = { ends, faces: [] }; boundaries.set(key, b); }
      b.faces.push(faceId);
    }

    const nLen = Math.hypot(nx, ny, nz);
    const normal = nLen > 1e-12 ? [nx / nLen, ny / nLen, nz / nLen] : [0, 0, 1];
    tris.sort((a, b) => a - b);
    const contiguous = tris.length > 0 && tris[tris.length - 1] - tris[0] + 1 === tris.length;
    faces.push({
      id: faceId,
      first: tris[0],
      last: tris[tris.length - 1],
      ...(contiguous ? {} : { triangles: Uint32Array.from(tris) }),
      area,
      normal,
      type: minDot > 0.999 ? 'Planar surface' : 'Curved surface',
      vertexIds: [],
      edgeIds: [],
    });
  }

  const groups = new Map();
  for (const segment of boundaries.values()) {
    const key = segment.faces.join(',');
    let list = groups.get(key);
    if (!list) { list = []; groups.set(key, list); }
    list.push(segment);
  }

  const edges = [], vertices = [], vertexIds = new Map();
  const cornerId = pt => {
    let cid = vertexIds.get(pt);
    if (cid === undefined) { cid = vertices.length; vertexIds.set(pt, cid); vertices.push(points[pt]); }
    return cid;
  };
  const vector = (a, b) => [points[b][0] - points[a][0], points[b][1] - points[a][1], points[b][2] - points[a][2]];

  for (const segments of groups.values()) {
    const neighborhood = new Map();
    for (const segment of segments) {
      for (const end of segment.ends) {
        let list = neighborhood.get(end);
        if (!list) { list = []; neighborhood.set(end, list); }
        list.push(segment);
      }
    }
    const opposite = (segment, pt) => segment.ends[0] === pt ? segment.ends[1] : segment.ends[0];
    const corners = new Set();
    for (const [pt, neighbors] of neighborhood) {
      if (neighbors.length !== 2) corners.add(pt);
      else {
        const a = vector(pt, opposite(neighbors[0], pt));
        const b = vector(pt, opposite(neighbors[1], pt));
        const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        if (dot > -0.75 * Math.hypot(...a) * Math.hypot(...b)) corners.add(pt);
      }
    }
    const unused = new Set(segments);
    const trace = (start, first) => {
      const chain = [start];
      let pt = start, segment = first, length = 0;
      while (unused.delete(segment)) {
        const end = opposite(segment, pt);
        length += Math.hypot(...vector(pt, end));
        chain.push(end);
        pt = end;
        if (pt === start || corners.has(pt)) break;
        segment = neighborhood.get(pt).find(next => unused.has(next));
      }
      const span = vector(start, pt), chord = Math.hypot(...span);
      const direction = chord && length - chord < 1e-4 ? span.map(v => v / chord) : null;
      const edge = {
        id: edges.length,
        type: direction ? 'Straight edge' : 'Curved edge',
        points: chain.map(id => points[id]),
        length,
        direction,
      };
      edges.push(edge);
      const ends = pt === start && !corners.has(pt) ? [] : [cornerId(start), cornerId(pt)];
      for (const id of first.faces) {
        faces[id].edgeIds.push(edge.id);
        faces[id].vertexIds.push(...ends);
      }
    };
    for (const corner of corners) {
      for (const segment of neighborhood.get(corner)) {
        if (unused.has(segment)) trace(corner, segment);
      }
    }
    while (unused.size) {
      const segment = unused.values().next().value;
      trace(segment.ends[0], segment);
    }
  }
  return { faces, edges, vertices };
}
