import {icon} from './ui-icons.mjs';
import {chooseSnap} from './selection.mjs';
const PLANE_AXES = { XY: [0, 1, 2], XZ: [0, 2, 1], YZ: [1, 2, 0] };
export const SKETCH_DIMENSIONS = {
  rectangle: ['width', 'height'],
  circle: ['radius'],
  polygon: [],
  ellipse: ['radiusX', 'radiusY'],
  'regular-polygon': ['radius', 'sides'],
  'rounded-rectangle': ['width', 'height', 'radius'],
  slot: ['width', 'height'],
};
const GRID_SPAN_MM = 120;
const MIN_PROFILE_SIZE = 0.001;

// Plane coordinates use +X/+Y, +X/+Z, or +Y/+Z. The third index
// retains the unshown world coordinate when redrawing a profile.
export function planeToWorld(point, plane, offset = 0) {
  const [u, v, normal] = PLANE_AXES[plane];
  const world = [0, 0, 0];
  world[u] = point[0];
  world[v] = point[1];
  world[normal] = offset;
  return world;
}

export function mapScreenToPlane([x, y], { width, height, scale, center }, snap = 0) {
  const point = [center[0] + (x - width / 2) / scale, center[1] - (y - height / 2) / scale];
  return snap > 0 ? point.map(value => Math.round(value / snap) * snap || 0) : point;
}

function mapPlaneToScreen([u, v], { width, height, scale, center }) {
  return [width / 2 + (u - center[0]) * scale, height / 2 - (v - center[1]) * scale];
}

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const finitePoint = (point, dimensions) =>
  Array.isArray(point) && point.length === dimensions && point.every(Number.isFinite);
const validLength = value => Number.isFinite(value) && value >= MIN_PROFILE_SIZE;

function polygonIsUsable(points) {
  if (!Array.isArray(points) || points.length < 3 || !points.every(point => finitePoint(point, 2))) return false;
  const [anchorX, anchorY] = points[0];
  let twiceArea = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (distance(a, b) < MIN_PROFILE_SIZE) return false;
    twiceArea += (a[0] - anchorX) * (b[1] - anchorY) - (a[1] - anchorY) * (b[0] - anchorX);
  }
  return Math.abs(twiceArea) >= MIN_PROFILE_SIZE ** 2;
}

function copyProfile(profile) {
  if (!profile || !Object.hasOwn(PLANE_AXES, profile.plane) || !finitePoint(profile.origin, 3) ||
      !Object.hasOwn(SKETCH_DIMENSIONS, profile.kind)) return null;
  const base = { kind: profile.kind, plane: profile.plane, origin: [...profile.origin] };
  if (profile.kind === 'polygon') {
    return polygonIsUsable(profile.points) ? { ...base, points: profile.points.map(point => [...point]) } : null;
  }
  for (const key of SKETCH_DIMENSIONS[profile.kind]) {
    if (key === 'sides' ? !Number.isInteger(profile.sides) || profile.sides < 3 || profile.sides > 128
      : !validLength(profile[key])) return null;
    base[key] = profile[key];
  }
  if ((profile.kind === 'rounded-rectangle' && Math.min(profile.width, profile.height) - 2 * profile.radius <= 1e-6) ||
      (profile.kind === 'slot' && profile.width - profile.height <= 1e-6)) return null;
  return base;
}

export function makeSketchProfile(kind, plane, points, offset = 0, template = {}) {
  if (!Object.hasOwn(PLANE_AXES, plane) || !Number.isFinite(offset) ||
      !Array.isArray(points) || !points.every(point => finitePoint(point, 2))) return null;
  if (kind === 'polygon' && polygonIsUsable(points)) {
    const [u, v] = points[0];
    return copyProfile({ kind, plane, origin: planeToWorld([u, v], plane, offset),
      points: points.map(([x, y]) => [x - u, y - v]) });
  }
  if (points.length !== 2) return null;
  const [start, end] = points;
  if (kind === 'circle') {
    return copyProfile({ kind, plane, origin: planeToWorld(start, plane, offset), radius: distance(start, end) });
  }
  if (kind === 'regular-polygon') {
    return copyProfile({ kind, plane, origin: planeToWorld(start, plane, offset),
      radius: distance(start, end), sides: template?.sides ?? 6 });
  }
  const [x1, y1] = start;
  const [x2, y2] = end;
  const width = Math.abs(x2 - x1), height = Math.abs(y2 - y1);
  if (kind === 'ellipse') {
    return copyProfile({ kind, plane, origin: planeToWorld(start, plane, offset), radiusX: width, radiusY: height });
  }
  if (['rectangle', 'rounded-rectangle', 'slot'].includes(kind)) {
    return copyProfile({ kind, plane, origin: planeToWorld([Math.min(x1, x2), Math.min(y1, y2)], plane, offset),
      width, height, radius: Math.min(template?.radius ?? 4, Math.min(width, height) / 4) });
  }
  return null;
}

function defaultProfile(kind, plane) {
  if (kind === 'circle' || kind === 'regular-polygon') return makeSketchProfile(kind, plane, [[0, 0], [15, 0]]);
  if (kind === 'ellipse') return makeSketchProfile(kind, plane, [[0, 0], [20, 12]]);
  if (kind === 'polygon') return makeSketchProfile(kind, plane, [[-20, -15], [20, -15], [20, 5], [0, 15], [-20, 5]]);
  return makeSketchProfile(kind, plane, [[-20, -15], [20, 15]]);
}

export function profileDrawing(profile) {
  const [u, v] = PLANE_AXES[profile.plane].map(axis => profile.origin[axis]);
  if (profile.kind === 'circle') return { points: [[u, v]], radius: profile.radius };
  if (profile.kind === 'polygon') return { points: profile.points.map(([x, y]) => [u + x, v + y]) };
  const radial = (x, y, a, b, angle) => [x + a * Math.cos(angle), y + b * Math.sin(angle)];
  if (profile.kind === 'ellipse') return { points: Array.from({ length: 64 }, (_, i) =>
    radial(u, v, profile.radiusX, profile.radiusY, 2 * Math.PI * i / 64)) };
  if (profile.kind === 'regular-polygon') return { points: Array.from({ length: profile.sides }, (_, i) =>
    radial(u, v, profile.radius, profile.radius, 2 * Math.PI * i / profile.sides)) };
  const right = u + profile.width;
  const top = v + profile.height;
  if (profile.kind === 'rectangle') return { points: [[u, v], [right, v], [right, top], [u, top]] };
  const radius = profile.kind === 'slot' ? profile.height / 2 : profile.radius;
  const arc = (x, y, start, sweep) => Array.from({ length: 17 }, (_, i) =>
    radial(x, y, radius, radius, Math.PI * (start + sweep * i / 16)));
  if (profile.kind === 'slot') return { points: [
    ...arc(right - radius, v + radius, -.5, 1), ...arc(u + radius, v + radius, .5, 1),
  ] };
  return { points: [
    ...arc(right - radius, v + radius, -.5, .5), ...arc(right - radius, top - radius, 0, .5),
    ...arc(u + radius, top - radius, .5, .5), ...arc(u + radius, v + radius, 1, .5),
  ] };
}

export class SketchEditor {
  constructor(container, { onChange = () => {} } = {}) {
    this.onChange = onChange;
    this.plane = 'XY';
    this.kind = 'rectangle';
    this.profile = defaultProfile(this.kind, this.plane);
    this.center = [0, 0];
    this.zoom = 1;
    this.polygon = [];
    this.listeners = new AbortController();
    const document = container.ownerDocument;
    this.root = document.createElement('div');
    this.root.innerHTML = `
      <canvas tabindex="0" aria-label="Millimetre sketch canvas"></canvas>
      <div class="step1-sketch-tools">
        <label><input type="checkbox" checked> Snap to 1 mm</label>
        <button type="button" data-command="finish" hidden>Finish polygon</button>
        <button type="button" data-command="fit">Fit sketch</button>
      </div>
      <p class="step1-sketch-hint" aria-live="polite"></p>`;
    this.root.className = 'step1-sketch';this.root.querySelector('[data-command=fit]').prepend(icon('fit'));this.root.querySelector('[data-command=finish]').prepend(icon('face'));
    this.canvas = this.root.querySelector('canvas');
    this.context = this.canvas.getContext('2d');
    this.snapInput = this.root.querySelector('input');
    this.finishButton = this.root.querySelector('[data-command="finish"]');
    this.hint = this.root.querySelector('p');
    container.append(this.root);
    const listen = (node, type, handler, options = {}) =>
      node.addEventListener(type, handler, { ...options, signal: this.listeners.signal });
    listen(this.canvas, 'pointerdown', event => this.startPointer(event));
    listen(this.canvas, 'pointermove', event => this.movePointer(event));
    listen(this.canvas, 'pointerleave', () => { this.hoverPixel=null; this.draw(); });
    listen(this.canvas, 'pointerup', event => this.endPointer(event));
    listen(this.canvas, 'pointercancel', event => this.cancelPointer(event));
    listen(this.canvas, 'lostpointercapture', event => this.cancelPointer(event));
    listen(this.canvas, 'contextmenu', event => event.preventDefault());
    listen(this.canvas, 'wheel', event => this.wheel(event), { passive: false });
    listen(this.canvas, 'keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.clearDraft();
        this.draw();
      } else if (event.key === 'Enter' && this.kind === 'polygon') {
        event.preventDefault();
        this.finishPolygon();
      }
    });
    listen(this.finishButton, 'click', () => this.finishPolygon());
    listen(this.root.querySelector('[data-command="fit"]'), 'click', () => this.fit());
    this.resizeObserver = new ResizeObserver(() => this.draw());
    this.resizeObserver.observe(this.canvas);
    this.draw();
  }

  getProfile() { return copyProfile(this.profile); }

  setProfile(profile) {
    const valid = copyProfile(profile);
    if (!valid) return false;
    this.clearDraft();
    this.plane = valid.plane;
    this.kind = valid.kind;
    this.profile = valid;
    this.draw();
    return true;
  }

  setPlane(plane) {
    if (!Object.hasOwn(PLANE_AXES, plane) || plane === this.plane) return;
    const [u, v, normal] = PLANE_AXES[this.plane];
    const origin = planeToWorld([this.profile.origin[u], this.profile.origin[v]], plane, this.profile.origin[normal]);
    this.setProfile({ ...this.profile, plane, origin });
  }

  setKind(kind) {
    if (Object.hasOwn(SKETCH_DIMENSIONS, kind) && kind !== this.kind) this.setProfile(defaultProfile(kind, this.plane));
  }

  reset() {
    this.setProfile(defaultProfile(this.kind, this.plane));
    this.fit();
  }

  destroy() {
    this.listeners.abort();
    this.resizeObserver.disconnect();
    this.root.remove();
  }

  fit() {
    const { points, radius } = this.profileDrawing(this.profile);
    const [u, v] = points[0];
    const minU = radius ? u - radius : Math.min(...points.map(point => point[0]));
    const maxU = radius ? u + radius : Math.max(...points.map(point => point[0]));
    const minV = radius ? v - radius : Math.min(...points.map(point => point[1]));
    const maxV = radius ? v + radius : Math.max(...points.map(point => point[1]));
    this.center = [(minU + maxU) / 2, (minV + maxV) / 2];
    this.zoom = Math.min(1, GRID_SPAN_MM / Math.max(maxU - minU, maxV - minV) * 0.8);
    this.draw();
  }

  view() {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    return { width, height, center: this.center, scale: Math.min(width, height) / GRID_SPAN_MM * this.zoom };
  }

  screenPoint(event) {
    const bounds = this.canvas.getBoundingClientRect();
    return [event.clientX - bounds.left - this.canvas.clientLeft, event.clientY - bounds.top - this.canvas.clientTop];
  }

  pointerPoint(event) {
    return mapScreenToPlane(this.screenPoint(event), this.view(), this.snapInput.checked ? 1 : 0);
  }

  startPointer(event) {
    if (this.pointer || ![0, 1, 2].includes(event.button)) return;
    event.preventDefault();
    this.canvas.focus({ preventScroll: true });
    const pan = event.button !== 0 || event.altKey;
    const screen = this.screenPoint(event);
    this.hoverPixel = null;
    this.pointer = { id: event.pointerId, pan, screen, center: [...this.center] };
    this.canvas.setPointerCapture(event.pointerId);
    if (!pan) {
      const point = this.pointerPoint(event);
      if (this.kind === 'polygon') this.hover = point;
      else this.drag = { start: point, end: point };
    }
    this.draw();
  }

  movePointer(event) {
    if (this.pointer && this.pointer.id !== event.pointerId) return;
    this.hoverPixel = this.pointer ? null : this.screenPoint(event);
    if (this.pointer?.pan) {
      const [x, y] = this.screenPoint(event);
      const { scale } = this.view();
      this.center = [this.pointer.center[0] - (x - this.pointer.screen[0]) / scale,
        this.pointer.center[1] + (y - this.pointer.screen[1]) / scale];
    } else if (this.drag) {
      this.drag.end = this.pointerPoint(event);
    } else if (this.kind === 'polygon') {
      this.hover = this.pointerPoint(event);
    }
    this.draw();
  }

  endPointer(event) {
    if (this.pointer?.id !== event.pointerId) return;
    const { pan, screen } = this.pointer;
    this.pointer = null;
    if (pan) return;
    const end = this.pointerPoint(event);
    if (this.drag) {
      const profile = makeSketchProfile(this.kind, this.plane, [this.drag.start, end], this.offset(), this.profile);
      this.drag = null;
      if (profile) this.commit(profile);
    } else if (distance(screen, this.screenPoint(event)) <= 6) {
      this.addPolygonPoint(end, event);
    }
    this.draw();
  }

  cancelPointer(event) {
    if (this.pointer?.id !== event.pointerId) return;
    this.pointer = null;
    this.drag = null;
    this.draw();
  }

  addPolygonPoint(point, event) {
    this.polygonError = false;
    const first = this.polygon[0];
    const last = this.polygon.at(-1);
    const screenPoint = this.screenPoint(event);
    if (this.polygon.length >= 3 &&
        (distance(screenPoint, mapPlaneToScreen(first, this.view())) <= 10 ||
         (event.timeStamp - this.lastPolygonClick < 400 &&
          distance(screenPoint, mapPlaneToScreen(last, this.view())) <= 5))) {
      this.finishPolygon();
      return;
    }
    if (last && distance(point, last) < MIN_PROFILE_SIZE) {
      if (this.polygon.length >= 3) this.finishPolygon();
      return;
    }
    this.polygon.push(point);
    this.lastPolygonClick = event.timeStamp;
    this.hover = point;
  }

  finishPolygon() {
    if (this.kind !== 'polygon') return;
    const profile = makeSketchProfile(this.kind, this.plane, this.polygon, this.offset());
    if (profile) this.commit(profile);
    else {
      this.polygonError = true;
      this.draw();
    }
  }

  offset() { return this.profile.origin[PLANE_AXES[this.plane][2]]; }

  commit(profile) {
    this.setProfile(profile);
    this.onChange(this.getProfile());
  }

  clearDraft() {
    if (this.pointer && this.canvas.hasPointerCapture(this.pointer.id)) {
      this.canvas.releasePointerCapture(this.pointer.id);
    }
    this.pointer = null;
    this.drag = null;
    this.polygon = [];
    this.hover = null;
    this.polygonError = false;
    this.lastPolygonClick = -Infinity;
  }

  wheel(event) {
    event.preventDefault();
    const position = this.screenPoint(event);
    const anchor = mapScreenToPlane(position, this.view());
    const factor = Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.003);
    this.zoom = Math.max(0.05, Math.min(20, this.zoom * factor));
    const moved = mapScreenToPlane(position, this.view());
    this.center = [this.center[0] + anchor[0] - moved[0], this.center[1] + anchor[1] - moved[1]];
    this.draw();
  }

  profileDrawing(profile) { return profileDrawing(profile); }

  draw() {
    const view = this.view();
    const { width, height, scale } = view;
    this.finishButton.hidden = this.kind !== 'polygon';
    this.finishButton.disabled = this.polygon.length < 3;
    const hint = {
      polygon: 'Click to add corners. Click the first corner, double-click the last corner, or choose Finish polygon to close.',
      circle: 'Drag from the centre to set the radius.',
      ellipse: 'Drag from the centre to set the two radii.',
      'regular-polygon': 'Drag from the centre to set the outer radius. Set the number of sides in the panel.',
      slot: 'Drag a bounding rectangle wider than it is tall.',
    }[this.kind] ?? 'Drag between opposite corners.';
    const instructions = this.polygonError ? 'Draw a polygon with at least three corners enclosing an area.' :
      `${this.plane} · mm · ${hint} Wheel to zoom or Alt-drag to pan.`;
    if (this.hint.textContent !== instructions) this.hint.textContent = instructions;
    const context = this.context;
    if (!context || !width || !height) return;
    const ratio = this.canvas.ownerDocument.defaultView.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (this.canvas.width !== pixelWidth) this.canvas.width = pixelWidth;
    if (this.canvas.height !== pixelHeight) this.canvas.height = pixelHeight;
    context.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
    context.clearRect(0, 0, width, height);
    const theme=this.canvas.ownerDocument.defaultView.getComputedStyle(this.root);const token=name=>theme.getPropertyValue(name).trim();this.colors={grid:token('--line'),stroke:token('--accent'),fill:token('--accent-bg'),axisX:token('--axis-x'),axisY:token('--axis-y')};
    this.drawGrid(context, view);
    const preview = this.drag && makeSketchProfile(this.kind, this.plane, [this.drag.start, this.drag.end], this.offset(), this.profile);
    if (this.polygon.length) {
      this.drawShape(context, view, { points: [...this.polygon, ...(this.hover ? [this.hover] : [])] }, false);
    } else {
      this.drawShape(context, view, this.profileDrawing(preview || this.profile), true);
    }
  }

  drawGrid(context, view) {
    const { width, height, scale } = view;
    const [left, top] = mapScreenToPlane([0, 0], view);
    const [right, bottom] = mapScreenToPlane([width, height], view);
    const spacing = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(step => step * scale >= 16) ?? 2000;
    const line = (a, b) => {
      context.moveTo(...mapPlaneToScreen(a, view));
      context.lineTo(...mapPlaneToScreen(b, view));
    };
    context.lineWidth = 1;
    context.strokeStyle = this.colors.grid;
    context.beginPath();
    const firstU = Math.ceil(left / spacing) * spacing;
    const firstV = Math.ceil(bottom / spacing) * spacing;
    for (let index = 0; index <= (right - left) / spacing; index++) {
      const u = firstU + index * spacing;
      if (u <= right) line([u, bottom], [u, top]);
    }
    for (let index = 0; index <= (top - bottom) / spacing; index++) {
      const v = firstV + index * spacing;
      if (v <= top) line([left, v], [right, v]);
    }
    context.stroke();
    context.font = '11px system-ui, sans-serif';
    const axis = (a, b, point, label, color) => {
      context.beginPath();
      context.strokeStyle = color;
      context.fillStyle = color;
      line(a, b);
      context.stroke();
      const [x, y] = mapPlaneToScreen(point, view);
      context.fillText(label, x + 3, y - 3);
    };
    axis([left, 0], [right, 0], [right - 14 / scale, 0], this.plane[0], this.colors.axisX);
    axis([0, bottom], [0, top], [0, top - 14 / scale], this.plane[1], this.colors.axisY);
  }

  drawShape(context, view, { points, radius }, closed) {
    const screen = points.map(point => mapPlaneToScreen(point, view));
    context.beginPath();
    context.lineWidth = 1.6;
    context.strokeStyle = this.colors.stroke;
    context.fillStyle = this.colors.fill;
    if (radius) {
      context.arc(...screen[0], radius * view.scale, 0, Math.PI * 2);
    } else {
      context.moveTo(...screen[0]);
      for (const point of screen.slice(1)) context.lineTo(...point);
    }
    if (closed) {
      context.closePath();
      context.fill();
    }
    context.stroke();
    if (this.hoverPixel && !this.polygon.length) {
      const matrix = context.getTransform();
      const [x,y] = this.hoverPixel;
      context.lineWidth = 12;
      if (context.isPointInStroke(x * matrix.a,y * matrix.d)) {
        context.lineWidth = 2.5;
        context.strokeStyle = '#df8500';
        context.stroke();
      }
    }
    context.beginPath();
    context.rect(screen[0][0]-3,screen[0][1]-3,6,6);
    context.fillStyle = this.colors.stroke;
    context.fill();
  }
}

/** A profile editor that uses the main camera and the same sketch recipe as the panel. */
export class ViewportSketch {
  constructor(scene, T, editor, {active, snap, onChange}) {
    Object.assign(this, {scene, T, editor, active, snap, onChange});
    this.polygon = [];
    this.ray = new T.Raycaster();
    this.group = new T.Group();
    this.group.visible = false;
    scene.scene.add(this.group);
    this.grid = new T.LineSegments(new T.BufferGeometry(), new T.LineBasicMaterial({
      color: 0x7196ba, opacity: .27, transparent: true, depthWrite: false,
    }));
    this.stroke = new T.Line(new T.BufferGeometry(), new T.LineBasicMaterial({
      color: 0x77b8ff, depthTest: false, depthWrite: false,
    }));
    this.grid.frustumCulled = this.stroke.frustumCulled = false;
    this.stroke.renderOrder = 80;
    this.group.add(this.grid, this.stroke);
    scene.controls.addEventListener('change', () => { if(this.active())this.redraw(); });
  }

  get plane() { return this.editor.plane; }
  get offset() { return this.editor.offset(); }

  world(point) {
    const coordinates = planeToWorld(point, this.plane, this.offset);
    return coordinates.map((value, index) => value - this.scene.origin[index]);
  }

  point(event) {
    const {scene, T} = this;
    const rect = scene.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const axis = PLANE_AXES[this.plane][2];
    const normal = new T.Vector3().setComponent(axis, 1);
    const plane = new T.Plane(normal, scene.origin[axis] - this.offset);
    scene.camera.updateMatrixWorld();
    this.ray.setFromCamera(new T.Vector2((event.clientX - rect.left)*2/rect.width-1,
      1-(event.clientY-rect.top)*2/rect.height), scene.camera);
    if (Math.abs(this.ray.ray.direction.dot(normal)) < .015) return null;
    const hit = this.ray.ray.intersectPlane(plane, new T.Vector3());
    if (!hit) return null;
    return PLANE_AXES[this.plane].slice(0, 2).map(i => {
      const value = hit.getComponent(i) + scene.origin[i];
      return this.snap() ? Math.round(value) : value;
    });
  }

  pointerDown(event) {
    if (event.button !== 0 || !this.active()) return false;
    const point = this.point(event);
    this.pointer = event.pointerId;
    if (point) this.start = this.end = point;
    this.scene.canvas.setPointerCapture(event.pointerId);
    event.stopImmediatePropagation();
    event.preventDefault();
    this.redraw();
    return true;
  }

  pointerMove(event) {
    if (!this.active() || (event.buttons && event.pointerId !== this.pointer)) return false;
    if (event.buttons && this.pointer == null) return false;
    this.end = this.point(event);
    this.redraw();
    if (this.pointer != null) event.stopImmediatePropagation();
    return true;
  }

  pointerUp(event) {
    if (this.pointer == null || this.pointer !== event.pointerId || event.button !== 0) return false;
    const end = this.point(event), start = this.start;
    this.cancelPointer();
    event.stopImmediatePropagation();
    if (start && end) {
      if (this.editor.kind === 'polygon') {
        const first = this.polygon[0], last = this.polygon.at(-1);
        const nearFirst = first && distance(first, end) <= this.scene.worldPerPixel()*9;
        if (this.polygon.length >= 3 && nearFirst) this.finish();
        else if (!last || distance(last,end) >= MIN_PROFILE_SIZE) this.polygon.push(end);
      } else {
        const profile = makeSketchProfile(this.editor.kind, this.plane, [start,end], this.offset, this.editor.getProfile());
        if (profile) this.editor.commit(profile);
      }
    }
    this.redraw();
    return true;
  }

  cancelPointer() {
    const pointer = this.pointer;
    this.pointer = this.start = this.end = null;
    const canvas = this.scene.canvas;
    if (pointer != null && canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
  }

  reset() {
    this.cancelPointer();
    this.polygon = [];
    this.clearHover();
    this.redraw();
  }

  clearHover() {
    if(this.stroke.material.color.getHex()===0x77b8ff)return;
    this.stroke.material.color.setHex(0x77b8ff);
    this.scene.invalidate();
  }

  highlight(cursor) {
    if(!this.active()||this.pointer!=null||!this.strokePoints?.length){this.clearHover();return false;}
    const points=this.strokePoints;
    const screen=points.map(point=>this.scene.project(point));
    const hit=chooseSnap({cursor,edges:[{id:0,points,screen}],mode:'edge',radius:7});
    const color=hit?0xffb323:0x77b8ff;
    if(this.stroke.material.color.getHex()!==color){
      this.stroke.material.color.setHex(color);
      this.scene.invalidate();
    }
    return !!hit;
  }

  finish() {
    const profile = makeSketchProfile('polygon', this.plane, this.polygon, this.offset);
    if (!profile) return false;
    this.polygon = [];
    this.editor.commit(profile);
    this.redraw();
    return true;
  }

  redraw() {
    const {scene, T} = this;
    const visible = this.active();
    this.group.visible = visible;
    if (visible) {
      const span = Math.max(scene.worldPerPixel()*Math.max(scene.canvas.clientWidth, scene.canvas.clientHeight), .01);
      const step = 10**Math.ceil(Math.log10(span/24));
      const [u,v] = PLANE_AXES[this.plane].map(i => Math.round((scene.controls.target.getComponent(i)+scene.origin[i])/step)*step);
      const key = [this.plane,this.offset,step,u,v,...scene.origin].join('/');
      if (key !== this.gridKey) {
        this.gridKey = key;
        const lines = [], half = step*20;
        for(let i=-20;i<=20;i++){
          const x=u+i*step, y=v+i*step;
          lines.push([x,v-half],[x,v+half],[u-half,y],[u+half,y]);
        }
        this.replace(this.grid,lines);
      }
      let points = this.polygon.length ? [...this.polygon,...(this.end?[this.end]:[])] : [];
      const draft = this.start && this.end && makeSketchProfile(this.editor.kind,this.plane,
        [this.start,this.end],this.offset,this.editor.getProfile());
      const profile = draft || this.editor.getProfile();
      if (!points.length && profile) {
        const shape = this.editor.profileDrawing(profile);
        points = shape.radius ? Array.from({length: 65},(_,i)=>{
          const angle=i*Math.PI/32;
          return [shape.points[0][0]+shape.radius*Math.cos(angle),shape.points[0][1]+shape.radius*Math.sin(angle)];
        }) : [...shape.points,shape.points[0]];
      }
      const strokeKey = JSON.stringify([key,points]);
      if (strokeKey !== this.strokeKey) {
        this.strokeKey = strokeKey;
        this.strokePoints = (this.polygon.length ? this.polygon : points).map(point=>this.world(point));
        this.replace(this.stroke,points);
      }
    }
    this.onChange(this.polygon.length);
    scene.invalidate();
  }

  replace(line, points) {
    const position = new Float32Array(points.flatMap(point => this.world(point)));
    line.geometry.dispose();
    line.geometry = new this.T.BufferGeometry();
    line.geometry.setAttribute('position',new this.T.BufferAttribute(position,3));
  }
}
