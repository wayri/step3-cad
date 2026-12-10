import {removalAxis} from './explode-planner.mjs';

const limitation = 'Display mesh approximation. Distances separate parked bounding boxes. Motion paths and collisions are not checked.';
const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const vector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

function componentBounds(part) {
  const {min, max, volume} = part.stats ?? {};
  if (!vector(min) || !vector(max)) return null;
  const size = max.map((value, i) => value - min[i]);
  if (size.some(value => !Number.isFinite(value) || value < 0)) return null;
  const center = size.map((value, i) => min[i] + value / 2);
  const weight = Number.isFinite(volume) && volume > 0 ? volume : size.reduce((a, b) => a * b, 1);
  return {part, min, max, center, size, weight};
}

function displayDirection(component, offset) {
  const {explodeDirection, disassembly, faces} = component.part;
  const inferred = removalAxis({explodeDirection, disassembly, faces});
  if (inferred.explicit) return inferred;

  let {axis, source} = inferred;
  if (!axis) {
    const bySize = [0, 1, 2].sort((a, b) => component.size[a] - component.size[b]);
    const [thin, middle] = bySize;
    if (component.size[thin] < component.size[middle] * 0.5) {
      axis = axes[thin];
      source = 'Thin bounding box axis';
    } else {
      const along = [0, 1, 2].sort((a, b) => Math.abs(offset[b]) - Math.abs(offset[a]));
      axis = axes[Math.hypot(...offset) > 0 ? along[0] : bySize[2]];
      source = 'Bounding box separation axis';
    }
  }
  const sign = dot(offset, axis) < 0 ? -1 : 1;
  return {axis: axis.map(value => value * sign || 0), source};
}

// Parameter range whose endpoint would overlap another gap-expanded box.
function parkingInterval(moving, obstacle, axis, gap) {
  let enter = 0;
  let leave = Infinity;
  for (let i = 0; i < 3; i++) {
    const lo = obstacle.min[i] - moving.max[i] - gap;
    const hi = obstacle.max[i] - moving.min[i] + gap;
    if (axis[i] === 0) {
      if (lo > 0 || hi < 0) return null;
      continue;
    }
    const first = lo / axis[i];
    const second = hi / axis[i];
    enter = Math.max(enter, Math.min(first, second));
    leave = Math.min(leave, Math.max(first, second));
    if (enter > leave) return null;
  }
  return [enter, leave];
}

export function buildBrowserExplosion(scene) {
  const parts = scene.parts.map(({id}) => ({id, status: 'unavailable', blockers: [], candidates: [], features: []}));
  const plan = [];
  const result = {engine: 'browser-mesh-preview', collisionChecked: false, sequential: true,
    parts, plan, fixed: null, complete: false, checks: 0, errors: [], limitation};
  const components = scene.parts.map(componentBounds).filter(Boolean);
  if (!components.length) return result;

  const fixed = components.reduce((reference, component) => component.weight > reference.weight ? component : reference);
  const rows = new Map(parts.map(row => [row.id, row]));
  result.fixed = fixed.part.id;
  rows.get(result.fixed).status = 'fixed';
  const min = [...fixed.min];
  const max = [...fixed.max];
  for (const box of components) {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], box.min[i]);
      max[i] = Math.max(max[i], box.max[i]);
    }
  }
  const size = Math.hypot(...max.map((value, i) => value - min[i]));
  if (!Number.isFinite(size)) return result;
  const gap = Math.max(0.001, size * 0.04);
  const pending = components.filter(component => component !== fixed).map(component => {
    const offset = component.center.map((value, i) => value - fixed.center[i]);
    return {component, offset, radius: Math.hypot(...offset)};
  }).sort((a, b) => b.radius - a.radius);
  const boxes = new Map(components.map(component => [component.part.id, component]));
  for (const {component, offset} of pending) {
    const {axis, source} = displayDirection(component, offset);
    const {id} = component.part;
    const intervals = [];
    for (const [other, box] of boxes) {
      if (id === other) continue;
      const interval = parkingInterval(component, box, axis, gap);
      if (interval) intervals.push(interval);
    }
    intervals.sort(([a], [b]) => a - b);
    let distance = Math.max(gap, size * 0.12);
    for (const [enter, leave] of intervals) {
      if (enter > distance) break;
      if (leave >= distance) distance = leave + gap * 0.01;
    }
    const parked = {
      min: component.min.map((value, i) => value + axis[i] * distance),
      max: component.max.map((value, i) => value + axis[i] * distance),
    };
    if (!Number.isFinite(distance) || !vector(parked.min) || !vector(parked.max)) continue;
    boxes.set(id, parked);
    Object.assign(rows.get(id), {status: 'preview', source, candidates: [axis]});
    plan.push({id, axis, distance, status: 'preview', source});
  }
  result.complete = plan.length === parts.length - 1;
  return result;
}
