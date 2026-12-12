import * as THREE from 'three';
import {meshStats} from './geometry.mjs';
import {validateFaceLoops} from './face-profile.mjs';

const DEG2RAD = Math.PI / 180;

/**
 * Orthonormal basis for standard CAD datum planes:
 * XY: u=+X, v=+Y, n=+Z
 * XZ: u=+X, v=+Z, n=-Y
 * YZ: u=+Y, v=+Z, n=+X
 */
export function planeBasis(plane = 'XY', offset = 0) {
  let u, v, n;
  if (plane === 'XZ') {
    u = new THREE.Vector3(1, 0, 0);
    v = new THREE.Vector3(0, 0, 1);
    n = new THREE.Vector3(0, -1, 0);
  } else if (plane === 'YZ') {
    u = new THREE.Vector3(0, 1, 0);
    v = new THREE.Vector3(0, 0, 1);
    n = new THREE.Vector3(1, 0, 0);
  } else {
    u = new THREE.Vector3(1, 0, 0);
    v = new THREE.Vector3(0, 1, 0);
    n = new THREE.Vector3(0, 0, 1);
  }
  const origin = n.clone().multiplyScalar(Number(offset) || 0);
  const matrix = new THREE.Matrix4().makeBasis(u, v, n).setPosition(origin);
  return { plane, u, v, n, origin, matrix };
}

/**
 * Generate a 2D closed sketch profile with translation, rotation, and scale.
 */
export function buildSketchProfile(kind, params = {}) {
  const width = Math.max(0.5, Number(params.width) || 40);
  const height = Math.max(0.5, Number(params.height) || 28);
  const radius = Math.max(0.25, Number(params.radius) || 18);
  const sides = Math.max(3, Math.min(64, Math.round(Number(params.sides) || 6)));
  const cornerR = Math.max(0, Math.min(Math.min(width, height) * 0.48, Number(params.cornerRadius) || 4));
  const offsetU = Number(params.offsetU) || 0;
  const offsetV = Number(params.offsetV) || 0;
  const rotationDeg = Number(params.rotationDeg) || 0;
  const scale = Math.max(0.05, Math.min(100, Number(params.scale) || 1));

  let raw = [];
  if (kind === 'rectangle') {
    const hw = width / 2, hh = height / 2;
    raw = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  } else if (kind === 'circle') {
    const segs = 36;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      raw.push([radius * Math.cos(a), radius * Math.sin(a)]);
    }
  } else if (kind === 'ellipse') {
    const rx = width / 2, ry = height / 2, segs = 36;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      raw.push([rx * Math.cos(a), ry * Math.sin(a)]);
    }
  } else if (kind === 'polygon') {
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      raw.push([radius * Math.cos(a), radius * Math.sin(a)]);
    }
  } else if (kind === 'rounded-rect') {
    const hw = width / 2, hh = height / 2, r = cornerR;
    const corners = [
      [hw - r, -hh + r, -Math.PI / 2, 0],
      [hw - r, hh - r, 0, Math.PI / 2],
      [-hw + r, hh - r, Math.PI / 2, Math.PI],
      [-hw + r, -hh + r, Math.PI, 1.5 * Math.PI],
    ];
    for (const [cx, cy, a0, a1] of corners) {
      for (let i = 0; i <= 6; i++) {
        const a = a0 + (a1 - a0) * (i / 6);
        raw.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
      }
    }
  } else if (kind === 'slot') {
    const r = Math.min(height / 2, width / 2);
    const straight = Math.max(0, width / 2 - r);
    for (let i = 0; i <= 12; i++) {
      const a = -Math.PI / 2 + (Math.PI * i) / 12;
      raw.push([straight + r * Math.cos(a), r * Math.sin(a)]);
    }
    for (let i = 0; i <= 12; i++) {
      const a = Math.PI / 2 + (Math.PI * i) / 12;
      raw.push([-straight + r * Math.cos(a), r * Math.sin(a)]);
    }
  } else if (kind === 'custom' && Array.isArray(params.points) && params.points.length >= 3) {
    raw = params.points;
    if (raw.length > 512 || !raw.every(point => point.length === 2 && point.every(Number.isFinite))) {
      throw Error('Use a closed profile with 3 to 512 finite points.');
    }
    const cross = (a,b,c) => (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
    for (let i = 0; i < raw.length; i++) {
      const a = raw[i], b = raw[(i+1)%raw.length];
      for (let j = i+2; j < raw.length; j++) {
        if (i === 0 && j === raw.length-1) continue;
        const c = raw[j], d = raw[(j+1)%raw.length];
        const overlaps = [0,1].every(axis =>
          Math.max(Math.min(a[axis],b[axis]),Math.min(c[axis],d[axis])) <=
          Math.min(Math.max(a[axis],b[axis]),Math.max(c[axis],d[axis])));
        if (overlaps && cross(a,b,c)*cross(a,b,d) <= 0 && cross(c,d,a)*cross(c,d,b) <= 0) {
          throw Error('The sketch outline crosses or touches itself.');
        }
      }
    }
  } else {
    throw Error(`Unsupported sketch primitive: ${kind}`);
  }

  const rad = rotationDeg * DEG2RAD;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const points = raw.map(([u, v]) => {
    const su = u * scale, sv = v * scale;
    return [offsetU + su * cos - sv * sin, offsetV + su * sin + sv * cos];
  });

  const shape = new THREE.Shape();
  points.forEach(([u, v], idx) => (idx === 0 ? shape.moveTo(u, v) : shape.lineTo(u, v)));
  shape.closePath();

  return {
    kind,
    plane: params.plane || 'XY',
    planeOffset: Number(params.planeOffset) || 0,
    points,
    shape,
  };
}

function buffersFromGeometry(geometry) {
  const posAttr = geometry.attributes.position;
  const positions = Float32Array.from(posAttr.array);
  let index;
  if (geometry.index) {
    index = Uint32Array.from(geometry.index.array);
  } else {
    const count = posAttr.count;
    index = new Uint32Array(count);
    for (let i = 0; i < count; i++) index[i] = i;
  }
  return { positions, index };
}

export function buildExtractedSketch(loops, plane='XY', planeOffset=0){
  const [points,...holes]=validateFaceLoops(loops);
  const shape=new THREE.Shape(points.map(p=>new THREE.Vector2(...p)));
  shape.closePath();
  shape.holes=holes.map(ring=>{
    const path=new THREE.Path(ring.map(p=>new THREE.Vector2(...p)));
    path.closePath();
    return path;
  });
  return {kind:'extracted face',points,holes,plane,planeOffset,shape};
}

/**
 * Extrude a 2D sketch profile along its datum plane normal.
 */
export function extrudeSketch(sketch, {
  depth = 20,
  symmetric = false,
  color = [0.48, 0.68, 0.82],
  name = '',
} = {}) {
  const rawDepth = Number(depth);
  if (!Number.isFinite(rawDepth) || Math.abs(rawDepth) < 0.1) {
    throw Error('Extrude depth must be at least 0.1 mm.');
  }
  const absDepth = Math.abs(rawDepth);
  const geom = new THREE.ExtrudeGeometry(sketch.shape, {
    depth: absDepth,
    bevelEnabled: false,
    curveSegments: 16,
  });
  if (symmetric) geom.translate(0, 0, -absDepth / 2);
  else if (rawDepth < 0) geom.translate(0, 0, -absDepth);

  const basis = planeBasis(sketch.plane, sketch.planeOffset);
  geom.applyMatrix4(basis.matrix);
  const { positions, index } = buffersFromGeometry(geom);
  geom.dispose();

  const uid = `extrude-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    objectId: uid,
    name: name || `Extrude ${sketch.kind} (${sketch.plane}, ${rawDepth} mm)`,
    color,
    positions,
    index,
    stats: { ...meshStats(positions, index), exact: false },
  };
}

/**
 * Revolve around an axis parallel to V, offset left of the profile by the axis clearance.
 */
export function revolveSketch(sketch, {
  angleDeg = 360,
  radialOffset = 15,
  segments = 36,
  color = [0.76, 0.62, 0.42],
  name = '',
} = {}) {
  if(sketch.holes?.length)throw Error('Revolve currently needs a profile without holes. Extrude retains the holes.');
  const deg = Number(angleDeg), clearance = Number(radialOffset);
  if (!(deg >= 5 && deg <= 360)) throw Error('Enter a revolve angle between 5° and 360°.');
  if (!Number.isFinite(clearance) || clearance <= 0) throw Error('Axis clearance must be greater than zero.');
  const segs = Math.max(8, Math.min(96, Math.round(Number(segments) || 36)));
  const axisU = Math.min(...sketch.points.map(point => point[0])) - clearance;
  const outline = sketch.points.map(point => new THREE.Vector2(...point));
  if (THREE.ShapeUtils.isClockWise(outline)) outline.reverse();
  const width = outline.length, closedSweep = deg === 360, rings = closedSweep ? segs : segs + 1;
  const positions = new Float32Array(rings * width * 3), triangles = [];
  const basis = planeBasis(sketch.plane, sketch.planeOffset);
  const point = new THREE.Vector3();
  for (let ring = 0; ring < rings; ring++) {
    const angle = deg * DEG2RAD * ring / segs;
    for (let i = 0; i < width; i++) {
      const {x,y} = outline[i], radius = x - axisU;
      point.set(axisU + radius * Math.cos(angle), y, -radius * Math.sin(angle)).applyMatrix4(basis.matrix);
      point.toArray(positions, (ring * width + i) * 3);
    }
  }
  for (let ring = 0; ring < segs; ring++) {
    const start = ring * width, end = ((ring + 1) % rings) * width;
    for (let i = 0; i < width; i++) {
      const j = (i + 1) % width;
      triangles.push(start + i, end + i, start + j, start + j, end + i, end + j);
    }
  }
  if (!closedSweep) {
    const end = (rings - 1) * width;
    for (const [a,b,c] of THREE.ShapeUtils.triangulateShape(outline, [])) {
      triangles.push(a,b,c,end+a,end+c,end+b);
    }
  }
  const index = Uint32Array.from(triangles);

  const uid = `revolve-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    objectId: uid,
    name: name || `Revolve ${sketch.kind} (${sketch.plane}, ${deg}°)`,
    color,
    positions,
    index,
    stats: { ...meshStats(positions, index), exact: false },
  };
}

/**
 * Interactive Datum Planes (XY / XZ / YZ) + live 3D sketch preview in the viewport.
 */
export class DatumPlaneOverlay {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'DatumPlanes';
    this.group.visible = false;
    this.activePlane = 'XY';
    this.planeOffset = 0;
    this.planes = {};
    this.sketchLine = null;
    this.buildPlanes();
    scene.scene.add(this.group);
  }

  buildPlanes() {
    const defs = [
      { id: 'XY', color: 0x3b82f6, rot: [0, 0, 0] },
      { id: 'XZ', color: 0x22c55e, rot: [Math.PI / 2, 0, 0] },
      { id: 'YZ', color: 0xef4444, rot: [0, Math.PI / 2, 0] },
    ];
    for (const def of defs) {
      const holder = new THREE.Group();
      const fill = new THREE.Mesh(
        new THREE.PlaneGeometry(140, 140),
        new THREE.MeshBasicMaterial({
          color: def.color,
          transparent: true,
          opacity: 0.10,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      const grid = new THREE.GridHelper(140, 14, def.color, def.color);
      grid.rotation.x = Math.PI / 2;
      grid.material.transparent = true;
      grid.material.opacity = 0.35;
      holder.add(fill, grid);
      holder.rotation.set(...def.rot);
      this.group.add(holder);
      this.planes[def.id] = { holder, fill, grid };
    }
    this.sync();
  }

  setVisible(visible) {
    this.group.visible = Boolean(visible);
    this.sync();
    this.scene.invalidate();
  }

  setActive(plane, offset = 0) {
    this.activePlane = ['XY', 'XZ', 'YZ'].includes(plane) ? plane : 'XY';
    this.planeOffset = Number(offset) || 0;
    this.sync();
    this.scene.invalidate();
  }

  sync() {
    const origin = this.scene.origin || [0, 0, 0];
    const scale = Math.max(0.5, (this.scene.radius || 70) / 65);
    for (const [id, entry] of Object.entries(this.planes)) {
      const isActive = id === this.activePlane;
      entry.fill.material.opacity = isActive ? 0.16 : 0.04;
      entry.grid.material.opacity = isActive ? 0.50 : 0.14;
      entry.holder.scale.setScalar(scale);
      const basis = planeBasis(id, isActive ? this.planeOffset : 0);
      entry.holder.position.set(
        basis.origin.x - origin[0],
        basis.origin.y - origin[1],
        basis.origin.z - origin[2]
      );
    }
  }

  showSketchPreview(sketch) {
    if (this.sketchLine) {
      this.group.remove(this.sketchLine);
      this.sketchLine.geometry.dispose();
      this.sketchLine.material.dispose();
      this.sketchLine = null;
    }
    if (!sketch?.points?.length) {
      this.scene.invalidate();
      return;
    }
    const basis = planeBasis(sketch.plane, sketch.planeOffset);
    const origin = this.scene.origin || [0, 0, 0];
    const pts = [];
    for (const contour of [sketch.points,...(sketch.holes||[])]) {
      for (let i=0;i<contour.length;i++) {
        for (const [u,v] of [contour[i],contour[(i+1)%contour.length]]) {
          const w = new THREE.Vector3(u, v, 0).applyMatrix4(basis.matrix);
          pts.push(w.x - origin[0], w.y - origin[1], w.z - origin[2]);
        }
      }
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.sketchLine = new THREE.LineSegments(
      geom,
      new THREE.LineBasicMaterial({ color: 0xffbd49, depthTest: false })
    );
    this.sketchLine.renderOrder = 95;
    this.group.add(this.sketchLine);
    this.scene.invalidate();
  }
}

/**
 * Format a number safely for ISO-10303-21 STEP ASCII output.
 */
function stepNum(n) {
  if (!Number.isFinite(n) || Math.abs(n) < 1e-10) return '0.';
  const s = Number(n.toFixed(6)).toString();
  return s.includes('.') || s.includes('e') || s.includes('E') ? s : s + '.';
}

function stepStr(s) {
  return "'" + String(s || 'Part').replace(/'/g, "''").replace(/[^\x20-\x7e]/g, '_') + "'";
}

/**
 * Export all visible parts in an InspectionScene to a genuine ISO-10303-21 STEP AP214 (.step) file.
 * Preserves live part positions, rotations, world coordinates (mm), names, and RGB colors.
 */
export function exportSceneToStep(scene, modelName = 'step3-assembly', {includeHidden = false} = {}) {
  const visible = (scene.parts || []).filter(p => includeHidden || p.mesh.visible);
  if (!visible.length) throw Error('No visible geometry to export as STEP.');

  // Guard browser STEP text size for extremely dense meshes
  let totalTris = 0;
  for (const part of visible) {
    const idx = part.geometry.index;
    totalTris += idx ? idx.count / 3 : part.geometry.attributes.position.count / 3;
  }
  if (totalTris > 80000) {
    throw Error(`Browser STEP export supports up to 80,000 triangles (scene has ${totalTris.toLocaleString()}). Use STL/3MF export or the local native FreeCAD engine for ultra-dense meshes.`);
  }

  let nextId = 1;
  const lines = [];
  const add = expr => {
    const id = nextId++;
    lines.push(`#${id}=${expr};`);
    return id;
  };

  const appCtx = add("APPLICATION_CONTEXT('automotive_design')");
  add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${appCtx})`);
  const prodCtx = add(`PRODUCT_CONTEXT('',#${appCtx},'mechanical')`);
  const product = add(`PRODUCT(${stepStr(modelName)},${stepStr(modelName)},'',(#${prodCtx}))`);
  const prodDefForm = add(`PRODUCT_DEFINITION_FORMATION('','',#${product})`);
  const prodDefCtx = add(`PRODUCT_DEFINITION_CONTEXT('part definition',#${appCtx},'design')`);
  const prodDef = add(`PRODUCT_DEFINITION('design','',#${prodDefForm},#${prodDefCtx})`);
  const prodDefShape = add(`PRODUCT_DEFINITION_SHAPE('','',#${prodDef})`);

  const lenUnit = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
  const angUnit = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
  const solidAngUnit = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
  const uncert = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-05),#${lenUnit},'distance_accuracy_value','confusion accuracy')`);
  const geomCtx = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${uncert}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lenUnit},#${angUnit},#${solidAngUnit}))REPRESENTATION_CONTEXT('Context3D','3D Context'))`);

  const worldOrigin = add("CARTESIAN_POINT('',(0.,0.,0.))");
  const zDir = add("DIRECTION('',(0.,0.,1.))");
  const xDir = add("DIRECTION('',(1.,0.,0.))");
  const worldAxis = add(`AXIS2_PLACEMENT_3D('',#${worldOrigin},#${zDir},#${xDir})`);

  const origin = scene.origin || [0, 0, 0];
  const repItems = [worldAxis];
  const styledItems = [];
  const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), normal = new THREE.Vector3(), refDir = new THREE.Vector3();

  for (const part of visible) {
    part.mesh.updateWorldMatrix(true, false);
    const mat = part.mesh.matrixWorld;
    const pos = part.geometry.attributes.position;
    const idx = part.geometry.index;
    const triCount = idx ? idx.count / 3 : pos.count / 3;

    const vertMap = new Map();
    const getVertex = vec => {
      const kx = Math.round(vec.x * 1e4), ky = Math.round(vec.y * 1e4), kz = Math.round(vec.z * 1e4);
      const key = `${kx},${ky},${kz}`;
      let entry = vertMap.get(key);
      if (!entry) {
        const ptId = add(`CARTESIAN_POINT('',(${stepNum(vec.x)},${stepNum(vec.y)},${stepNum(vec.z)}))`);
        const vtxId = add(`VERTEX_POINT('',#${ptId})`);
        entry = { ptId, vtxId, x: vec.x, y: vec.y, z: vec.z };
        vertMap.set(key, entry);
      }
      return entry;
    };

    const edgeMap = new Map();
    const getOrientedEdge = (va, vb) => {
      const fwdKey = `${va.vtxId}>${vb.vtxId}`;
      const revKey = `${vb.vtxId}>${va.vtxId}`;
      if (edgeMap.has(fwdKey)) return add(`ORIENTED_EDGE('',*,*,#${edgeMap.get(fwdKey)},.T.)`);
      if (edgeMap.has(revKey)) return add(`ORIENTED_EDGE('',*,*,#${edgeMap.get(revKey)},.F.)`);
      const dx = vb.x - va.x, dy = vb.y - va.y, dz = vb.z - va.z;
      const len = Math.hypot(dx, dy, dz);
      if (len < 1e-7) return null;
      const dirId = add(`DIRECTION('',(${stepNum(dx / len)},${stepNum(dy / len)},${stepNum(dz / len)}))`);
      const vecId = add(`VECTOR('',#${dirId},1.)`);
      const lineId = add(`LINE('',#${va.ptId},#${vecId})`);
      const ecId = add(`EDGE_CURVE('',#${va.vtxId},#${vb.vtxId},#${lineId},.T.)`);
      edgeMap.set(fwdKey, ecId);
      return add(`ORIENTED_EDGE('',*,*,#${ecId},.T.)`);
    };

    // Group coplanar triangles and cancel shared interior diagonal half-edges
    const planeGroups = new Map();
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      vA.fromBufferAttribute(pos, i0).applyMatrix4(mat);
      vB.fromBufferAttribute(pos, i1).applyMatrix4(mat);
      vC.fromBufferAttribute(pos, i2).applyMatrix4(mat);
      vA.x += origin[0]; vA.y += origin[1]; vA.z += origin[2];
      vB.x += origin[0]; vB.y += origin[1]; vB.z += origin[2];
      vC.x += origin[0]; vC.y += origin[1]; vC.z += origin[2];

      ab.subVectors(vB, vA);
      ac.subVectors(vC, vA);
      normal.crossVectors(ab, ac);
      if (normal.lengthSq() < 1e-12) continue;
      normal.normalize();

      const va = getVertex(vA), vb = getVertex(vB), vc = getVertex(vC);
      if (va.vtxId === vb.vtxId || vb.vtxId === vc.vtxId || vc.vtxId === va.vtxId) continue;

      const d = normal.x * va.x + normal.y * va.y + normal.z * va.z;
      const pKey = `${Math.round(normal.x * 1e3)},${Math.round(normal.y * 1e3)},${Math.round(normal.z * 1e3)},${Math.round(d * 1e2)}`;
      let group = planeGroups.get(pKey);
      if (!group) {
        group = { normal: normal.clone(), halfEdges: new Map(), tris: [] };
        planeGroups.set(pKey, group);
      }
      group.tris.push([va, vb, vc]);
      for (const [u, w] of [[va, vb], [vb, vc], [vc, va]]) {
        const fwd = `${u.vtxId}>${w.vtxId}`;
        const rev = `${w.vtxId}>${u.vtxId}`;
        if (group.halfEdges.has(rev)) group.halfEdges.delete(rev);
        else group.halfEdges.set(fwd, [u, w]);
      }
    }

    const emitFaceLoops = (loops, faceNormal) => {
      if (!loops.length) return;
      const v0 = loops[0][0];
      const v1 = loops[0][1];
      refDir.set(v1.x - v0.x, v1.y - v0.y, v1.z - v0.z);
      if (refDir.lengthSq() < 1e-12) refDir.set(1, 0, 0);
      else refDir.normalize();
      const nDirId = add(`DIRECTION('',(${stepNum(faceNormal.x)},${stepNum(faceNormal.y)},${stepNum(faceNormal.z)}))`);
      const rDirId = add(`DIRECTION('',(${stepNum(refDir.x)},${stepNum(refDir.y)},${stepNum(refDir.z)}))`);
      const axId = add(`AXIS2_PLACEMENT_3D('',#${v0.ptId},#${nDirId},#${rDirId})`);
      const planeId = add(`PLANE('',#${axId})`);

      // Compute 2D projected area of each loop to identify outer boundary vs inner holes
      const t1 = refDir.clone();
      const t2 = new THREE.Vector3().crossVectors(faceNormal, t1).normalize();
      const scored = loops.map(loop => {
        let area2 = 0;
        for (let i = 0; i < loop.length; i++) {
          const p = loop[i], q = loop[(i + 1) % loop.length];
          const px = (p.x - v0.x) * t1.x + (p.y - v0.y) * t1.y + (p.z - v0.z) * t1.z;
          const py = (p.x - v0.x) * t2.x + (p.y - v0.y) * t2.y + (p.z - v0.z) * t2.z;
          const qx = (q.x - v0.x) * t1.x + (q.y - v0.y) * t1.y + (q.z - v0.z) * t1.z;
          const qy = (q.x - v0.x) * t2.x + (q.y - v0.y) * t2.y + (q.z - v0.z) * t2.z;
          area2 += px * qy - qx * py;
        }
        return { loop, absArea: Math.abs(area2) };
      }).sort((x, y) => y.absArea - x.absArea);

      const bounds = [];
      scored.forEach((item, idxLoop) => {
        const edges = [];
        for (let i = 0; i < item.loop.length; i++) {
          const oe = getOrientedEdge(item.loop[i], item.loop[(i + 1) % item.loop.length]);
          if (oe) edges.push(oe);
        }
        if (edges.length >= 3) {
          const loopId = add(`EDGE_LOOP('',(${edges.map(e => '#' + e).join(',')}))`);
          const tag = idxLoop === 0 ? 'FACE_OUTER_BOUND' : 'FACE_BOUND';
          bounds.push(add(`${tag}('',#${loopId},.T.)`));
        }
      });
      if (bounds.length) {
        faces.push(add(`ADVANCED_FACE('',(${bounds.map(b => '#' + b).join(',')}),#${planeId},.T.)`));
      }
    };

    const faces = [];
    for (const group of planeGroups.values()) {
      // Build adjacency from remaining boundary half-edges
      const nextByStart = new Map();
      let clean = true;
      for (const [u, w] of group.halfEdges.values()) {
        if (nextByStart.has(u.vtxId)) { clean = false; break; }
        nextByStart.set(u.vtxId, [u, w]);
      }
      const loops = [];
      if (clean && nextByStart.size >= 3) {
        const visited = new Set();
        for (const startId of nextByStart.keys()) {
          if (visited.has(startId)) continue;
          const loop = [];
          let curr = startId;
          while (!visited.has(curr) && nextByStart.has(curr)) {
            visited.add(curr);
            const [u, w] = nextByStart.get(curr);
            loop.push(u);
            curr = w.vtxId;
          }
          if (curr === startId && loop.length >= 3) loops.push(loop);
          else { clean = false; break; }
        }
      } else {
        clean = false;
      }

      if (clean && loops.length) {
        emitFaceLoops(loops, group.normal);
      } else {
        // Fallback to individual triangles for non-manifold pinch vertices
        for (const [va, vb, vc] of group.tris) emitFaceLoops([[va, vb, vc]], group.normal);
      }
    }

    if (!faces.length) continue;
    const shellId = add(`CLOSED_SHELL('',(${faces.map(f => '#' + f).join(',')}))`);
    const brepId = add(`MANIFOLD_SOLID_BREP(${stepStr(part.name)},#${shellId})`);
    repItems.push(brepId);

    const col = part.appearance?.tint
      ? new THREE.Color(part.appearance.tint)
      : (part.color || new THREE.Color(0x91b5b9));
    const rgbId = add(`COLOUR_RGB('',${stepNum(col.r)},${stepNum(col.g)},${stepNum(col.b)})`);
    const fillColId = add(`FILL_AREA_STYLE_COLOUR('',#${rgbId})`);
    const fillStyleId = add(`FILL_AREA_STYLE('',(#${fillColId}))`);
    const surfFillId = add(`SURFACE_STYLE_FILL_AREA(#${fillStyleId})`);
    const surfSideId = add(`SURFACE_SIDE_STYLE('',(#${surfFillId}))`);
    const surfUsageId = add(`SURFACE_STYLE_USAGE(.BOTH.,#${surfSideId})`);
    const assignId = add(`PRESENTATION_STYLE_ASSIGNMENT((#${surfUsageId}))`);
    const styledId = add(`STYLED_ITEM('',(#${assignId}),#${brepId})`);
    styledItems.push(styledId);
  }

  const shapeRep = add(`ADVANCED_BREP_SHAPE_REPRESENTATION(${stepStr(modelName)},(${repItems.map(i => '#' + i).join(',')}),#${geomCtx})`);
  add(`SHAPE_DEFINITION_REPRESENTATION(#${prodDefShape},#${shapeRep})`);
  if (styledItems.length) {
    add(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${styledItems.map(i => '#' + i).join(',')}),#${geomCtx})`);
  }

  const isoDate = new Date().toISOString().replace(/\.\d+Z$/, '');
  const header = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('step3 CAD AP214 solid export'),'2;1');",
    `FILE_NAME(${stepStr(modelName + '.step')},'${isoDate}',('step3 CAD'),('step3 CAD'),'step3 CAD Browser Engine','','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
    'ENDSEC;',
    'DATA;',
  ];
  return [...header, ...lines, 'ENDSEC;', 'END-ISO-10303-21;', ''].join('\n');
}

function geometryToPartBuffers(geom) {
  const nonIdx = geom.index ? geom : geom;
  const posAttr = nonIdx.getAttribute('position');
  const normAttr = nonIdx.getAttribute('normal');
  const positions = new Float32Array(posAttr.array);
  const normals = normAttr ? new Float32Array(normAttr.array) : null;
  let index;
  if (nonIdx.index) {
    index = new Uint32Array(nonIdx.index.array);
  } else {
    index = new Uint32Array(posAttr.count);
    for (let i = 0; i < posAttr.count; i++) index[i] = i;
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  const size = [maxX - minX, maxY - minY, maxZ - minZ];
  return {
    positions,
    normals,
    index,
    stats: {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      size,
      triangles: Math.floor(index.length / 3),
      area: 0,
      volume: null,
      exact: false,
    },
  };
}

/**
 * Create a smooth 3D parametric curve swept solid (helix, spiral, wave, or arch).
 */
export function createParametricCurveSolid({
  type = 'helix',
  radius = 16,
  pitch = 12,
  turns = 2.5,
  tubeRadius = 2.2,
  offset = [0, 0, 0],
  color = [0.36, 0.68, 0.88],
  name,
} = {}) {
  const R = Math.max(1, Number(radius) || 16);
  const P = Math.max(1, Number(pitch) || 12);
  const T = Math.max(0.25, Math.min(12, Number(turns) || 2.5));
  const rTube = Math.max(0.2, Number(tubeRadius) || 2.2);
  const steps = Math.max(48, Math.round(T * 48));
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    if (type === 'spiral') {
      const a = u * T * Math.PI * 2;
      const r = R * (0.25 + 0.75 * u);
      pts.push(new THREE.Vector3(r * Math.cos(a), r * Math.sin(a), 0));
    } else if (type === 'wave') {
      const x = (u - 0.5) * R * 4;
      const y = R * 0.6 * Math.sin(u * T * Math.PI * 2);
      const z = P * 0.35 * Math.cos(u * T * Math.PI * 2);
      pts.push(new THREE.Vector3(x, y, z));
    } else if (type === 'arch') {
      const a = u * Math.PI;
      pts.push(new THREE.Vector3(R * Math.cos(a), 0, R * Math.sin(a)));
    } else {
      const a = u * T * Math.PI * 2;
      pts.push(new THREE.Vector3(R * Math.cos(a), R * Math.sin(a), u * T * P));
    }
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const geom = new THREE.TubeGeometry(curve, steps, rTube, 20, false);
  geom.translate(Number(offset[0]) || 0, Number(offset[1]) || 0, Number(offset[2]) || 0);
  geom.computeVertexNormals();
  const data = geometryToPartBuffers(geom);
  geom.dispose();
  const label = { helix: 'Helix', spiral: 'Spiral', wave: 'Parametric Wave', arch: 'Arch' }[type] || 'Parametric Curve';
  return {
    name: name || `${label} R${R}×r${rTube}`,
    color,
    ...data,
  };
}

/**
 * Apply a parametric chamfer or fillet edge finish to a browser-mode solid.
 */
export function applyBrowserEdgeFinish(part, { kind = 'fillet', sizeMm = 2 } = {}) {
  if (!part?.stats?.min || !part?.stats?.max) throw Error('Select a part first.');
  const min = part.stats.min, max = part.stats.max;
  const w = Math.max(0.5, max[0] - min[0]);
  const d = Math.max(0.5, max[1] - min[1]);
  const h = Math.max(0.5, max[2] - min[2]);
  const cx = (min[0] + max[0]) / 2;
  const cy = (min[1] + max[1]) / 2;
  const bevel = Math.max(0.15, Math.min(Number(sizeMm) || 2, Math.min(w, d, h) * 0.38));
  const innerW = Math.max(0.2, w - 2 * bevel);
  const innerD = Math.max(0.2, d - 2 * bevel);
  const innerH = Math.max(0.2, h - 2 * bevel);
  const shape = new THREE.Shape();
  const r2d = kind === 'fillet' ? Math.min(bevel, innerW * 0.45, innerD * 0.45) : 0;
  const x0 = -innerW / 2, y0 = -innerD / 2, x1 = innerW / 2, y1 = innerD / 2;
  if (r2d > 0.05) {
    shape.moveTo(x0 + r2d, y0);
    shape.lineTo(x1 - r2d, y0);
    shape.quadraticCurveTo(x1, y0, x1, y0 + r2d);
    shape.lineTo(x1, y1 - r2d);
    shape.quadraticCurveTo(x1, y1, x1 - r2d, y1);
    shape.lineTo(x0 + r2d, y1);
    shape.quadraticCurveTo(x0, y1, x0, y1 - r2d);
    shape.lineTo(x0, y0 + r2d);
    shape.quadraticCurveTo(x0, y0, x0 + r2d, y0);
  } else {
    shape.moveTo(x0, y0);
    shape.lineTo(x1, y0);
    shape.lineTo(x1, y1);
    shape.lineTo(x0, y1);
    shape.closePath();
  }
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: innerH,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: kind === 'chamfer' ? 1 : 8,
    curveSegments: kind === 'chamfer' ? 4 : 16,
  });
  geom.translate(cx, cy, min[2] + bevel);
  geom.computeVertexNormals();
  const data = geometryToPartBuffers(geom);
  geom.dispose();
  const col = part.color ? [part.color.r, part.color.g, part.color.b] : [0.55, 0.72, 0.8];
  const baseName = String(part.name || 'Part').replace(/\s+\((?:Chamfer|Fillet)\s+[^)]+\)$/i, '');
  return {
    name: `${baseName} (${kind === 'chamfer' ? 'Chamfer' : 'Fillet'} ${bevel.toFixed(1)} mm)`,
    color: col,
    ...data,
  };
}
