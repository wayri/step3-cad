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
    for (let i = first * 3; i <= last * 3; i += 3) {
      const a = vertex[index[i]], b = vertex[index[i + 1]], c = vertex[index[i + 2]];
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
    return {id,first,last,type:'STEP surface preview',vertexIds:[],edgeIds:[]};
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
