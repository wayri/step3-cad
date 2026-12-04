const axes = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

function isPoint(point, dimensions = 3) {
  if (!point || point.length < dimensions) return false;
  for (let i = 0; i < dimensions; i++) {
    if (!Number.isFinite(point[i])) return false;
  }
  return true;
}

function difference(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function unitVector(vector) {
  if (!isPoint(vector)) return null;
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  if (!length || !Number.isFinite(length)) return null;
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

function offset(point, direction, distance) {
  return [
    point[0] + direction[0] * distance,
    point[1] + direction[1] * distance,
    point[2] + direction[2] * distance,
  ];
}

function clampFraction(fraction) {
  return Math.min(1, Math.max(0, fraction));
}

function interpolate(start, end, fraction) {
  if (fraction === 0) return [start[0], start[1], start[2]];
  if (fraction === 1) return [end[0], end[1], end[2]];
  return offset(start, difference(end, start), fraction);
}

export function closestSegmentPoint(point, start, end) {
  if (!isPoint(point) || !isPoint(start) || !isPoint(end)) return null;
  const delta = difference(end, start);
  const length = Math.hypot(...delta);
  if (!length) return interpolate(start, end, 0);
  if (!Number.isFinite(length)) return null;
  const direction = delta.map(value => value / length);
  const fraction = clampFraction(dot(difference(point, start), direction) / length);
  const closest = interpolate(start, end, fraction);
  return isPoint(closest) ? closest : null;
}

function nearestVertex(cursor, vertices, radius) {
  let nearest = null;
  let nearestDistance = radius;
  for (const vertex of vertices) {
    if (vertex?.visible === false || !isPoint(vertex?.point) || !isPoint(vertex.screen, 2)) continue;
    const distance = Math.hypot(cursor[0] - vertex.screen[0], cursor[1] - vertex.screen[1]);
    if (distance > nearestDistance || (nearest && distance === nearestDistance)) continue;
    nearest = vertex;
    nearestDistance = distance;
  }
  return nearest && { ...nearest, kind: 'vertex' };
}

function nearestEdge(cursor, edges, radius) {
  let nearest = null;
  let nearestDistance = radius;
  for (const edge of edges) {
    if (edge?.visible === false || !edge?.screen || !edge.points) continue;
    const count = Math.min(edge.screen.length, edge.points.length);
    for (let segmentIndex = 0; segmentIndex + 1 < count; segmentIndex++) {
      const startScreen = edge.screen[segmentIndex];
      const endScreen = edge.screen[segmentIndex + 1];
      const start = edge.points[segmentIndex];
      const end = edge.points[segmentIndex + 1];
      if (!isPoint(startScreen, 2) || !isPoint(endScreen, 2) || !isPoint(start) || !isPoint(end)) continue;

      const dx = endScreen[0] - startScreen[0];
      const dy = endScreen[1] - startScreen[1];
      const length = Math.hypot(dx, dy);
      if (!Number.isFinite(length)) continue;
      const cursorX = cursor[0] - startScreen[0];
      const cursorY = cursor[1] - startScreen[1];
      const screenFraction = length
        ? clampFraction((cursorX * (dx / length) + cursorY * (dy / length)) / length)
        : 0;
      const distance = Math.hypot(cursorX - dx * screenFraction, cursorY - dy * screenFraction);
      if (!Number.isFinite(distance) || distance > nearestDistance || (nearest && distance === nearestDistance)) continue;

      const w0 = startScreen[2] ?? 1;
      const w1 = endScreen[2] ?? 1;
      if (!Number.isFinite(w0) || !Number.isFinite(w1) || w0 <= 0 || w1 <= 0) continue;
      // Convert the screen-space fraction to the corresponding model-space point.
      const weightedStart = (1 - screenFraction) * w1;
      const weightedEnd = screenFraction * w0;
      const fraction = weightedEnd / (weightedStart + weightedEnd);
      const point = interpolate(start, end, fraction);
      if (!isPoint(point)) continue;
      nearest = { kind: 'edge', id: edge.id, point, segmentIndex, fraction, screenFraction, edge };
      nearestDistance = distance;
    }
  }
  return nearest;
}

export function chooseSnap({ cursor, vertices = [], edges = [], face = null, mode = 'auto', radius = 10 } = {}) {
  if (!isPoint(cursor, 2) || !Number.isFinite(radius) || radius < 0) return null;
  if (mode === 'vertex' || mode === 'auto') {
    const vertex = nearestVertex(cursor, vertices, radius);
    if (vertex || mode === 'vertex') return vertex;
  }
  if (mode === 'edge' || mode === 'auto') {
    const edge = nearestEdge(cursor, edges, radius);
    if (edge || mode === 'edge') return edge;
  }
  if (face?.visible === false || !isPoint(face?.point)) return null;
  if (mode === 'face' || mode === 'auto') return { ...face, kind: 'face' };
  if (mode === 'component') return { ...face, kind: 'component' };
  return null;
}

export function measurement(a, b, { axis = 'free', parallel } = {}) {
  if (!isPoint(a) || !isPoint(b)) return null;
  const delta = difference(b, a);
  const euclidean = Math.hypot(...delta);
  if (!Number.isFinite(euclidean)) return null;
  if (axis === 'free') {
    return { distance: euclidean, euclidean, delta, axis, projectedEnd: [b[0], b[1], b[2]], unit: 'mm' };
  }

  const direction = axis === 'edge' ? unitVector(parallel) : axes[axis];
  if (!isPoint(direction)) return null;
  const projection = dot(delta, direction);
  const projectedEnd = offset(a, direction, projection);
  if (!isPoint(projectedEnd)) return null;
  return { distance: Math.abs(projection), euclidean, delta, axis, projectedEnd, unit: 'mm' };
}

function areParallel(directionA, directionB, tolerance) {
  // Tolerance bounds the sine of the angle between unit directions.
  return Boolean(directionA && directionB
    && Number.isFinite(tolerance) && tolerance >= 0 && tolerance < 1
    && Math.hypot(...cross(directionA, directionB)) <= Math.max(tolerance, 2 * Number.EPSILON));
}

export function parallelPlaneGap(aPoint, aNormal, bPoint, bNormal, tolerance = 1e-6) {
  const normalA = unitVector(aNormal);
  const normalB = unitVector(bNormal);
  if (isPoint(aPoint) && isPoint(bPoint) && areParallel(normalA, normalB, tolerance)) {
    const distance = Math.abs(dot(difference(bPoint, aPoint), normalA));
    if (Number.isFinite(distance)) return { parallel: true, distance };
  }
  return { parallel: false, distance: null };
}

// The endpoints define supporting lines, so the witness on A can lie outside its segment.
export function parallelEdgeGap(a0, a1, b0, b1, tolerance = 1e-6) {
  if (isPoint(a0) && isPoint(a1) && isPoint(b0) && isPoint(b1)) {
    const directionA = unitVector(difference(a1, a0));
    const directionB = unitVector(difference(b1, b0));
    if (areParallel(directionA, directionB, tolerance)) {
      const delta = difference(b0, a0);
      const normal = cross(delta, directionA);
      const distance = Math.hypot(...normal);
      const pointA = offset(b0, cross(directionA, normal), -1);
      const pointB = [b0[0], b0[1], b0[2]];
      if (Number.isFinite(distance) && isPoint(pointA)) return { parallel: true, distance, pointA, pointB };
    }
  }
  return { parallel: false, distance: null, pointA: null, pointB: null };
}
