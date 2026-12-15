import * as THREE from 'three';
import {meshStats} from './geometry.mjs';
import {icon} from './ui-icons.mjs';
import {profileDrawing, ViewportSketch} from './mech-sketch.mjs';
import {faceProject,faceProfileDxf} from './face-profile.mjs';
import {parseKicadPcb, buildPcbSceneParts, fetchGithubKicadPcb} from './kicad-pcb-browser.mjs';
import {buildExtractedSketch, buildSketchProfile, extrudeSketch, revolveSketch, DatumPlaneOverlay, exportSceneToStep} from './cad-design-engine.mjs';

function geometryToBuffers(geometry) {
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

function makePart(id, name, geometry, color, extra = {}) {
  const { positions, index } = geometryToBuffers(geometry);
  geometry.dispose();
  return {
    objectId: id,
    name,
    color,
    positions,
    index,
    stats: { ...meshStats(positions, index), exact: false },
    ...extra,
  };
}

/**
 * Parametric involute-profile spur gear solid centered on Z-axis from z=0 to z=faceWidth.
 */
export function buildSpurGearGeometry({
  moduleMm = 2,
  teeth = 18,
  faceWidth = 8,
  boreRadius = 4,
  pressureAngleDeg = 20,
} = {}) {
  const z = Math.max(6, Math.min(120, Math.round(Number(teeth) || 18)));
  const m = Math.max(0.25, Math.min(25, Number(moduleMm) || 2));
  const fw = Math.max(1, Math.min(200, Number(faceWidth) || 8));
  const pitchR = (m * z) / 2;
  const addendum = m;
  const dedendum = 1.25 * m;
  const outerR = pitchR + addendum;
  const rootR = Math.max(0.5, pitchR - dedendum);
  const alpha = (Number(pressureAngleDeg) || 20) * Math.PI / 180;
  const baseR = pitchR * Math.cos(alpha);
  const pitchAngle = (2 * Math.PI) / z;
  const toothHalfPitch = pitchAngle * 0.24; // slight backlash clearance

  const shape = new THREE.Shape();
  for (let i = 0; i < z; i++) {
    const center = i * pitchAngle;
    const r0 = rootR;
    const r1 = Math.max(rootR, baseR);
    const r2 = pitchR;
    const r3 = outerR;
    const tipHalf = toothHalfPitch * 0.56;
    const rootHalf = toothHalfPitch * 1.32;

    const pts = [
      [r0, center - rootHalf],
      [r1, center - toothHalfPitch * 1.12],
      [r2, center - toothHalfPitch],
      [r3, center - tipHalf],
      [r3, center + tipHalf],
      [r2, center + toothHalfPitch],
      [r1, center + toothHalfPitch * 1.12],
      [r0, center + rootHalf],
    ];
    for (let j = 0; j < pts.length; j++) {
      const [r, a] = pts[j];
      const x = r * Math.cos(a), y = r * Math.sin(a);
      if (i === 0 && j === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    }
  }
  shape.closePath();

  const bore = Math.max(0, Math.min(rootR - 0.5, Number(boreRadius) || 0));
  if (bore > 0.2) {
    const hole = new THREE.Path();
    hole.absarc(0, 0, bore, 0, Math.PI * 2, true);
    shape.holes.push(hole);
  }

  return new THREE.ExtrudeGeometry(shape, { depth: fw, bevelEnabled: false, curveSegments: 12 });
}

/**
 * Parametric rectangular enclosure tray (floor + 4 walls) centered on X/Y with inner floor at z=0.
 */
export function buildEnclosureTrayGeometry({
  innerWidth = 80,
  innerDepth = 60,
  wallHeight = 18,
  wallThickness = 2.5,
  floorThickness = 2.5,
} = {}) {
  const iw = Math.max(5, Number(innerWidth) || 80);
  const id = Math.max(5, Number(innerDepth) || 60);
  const wh = Math.max(2, Number(wallHeight) || 18);
  const wt = Math.max(0.5, Number(wallThickness) || 2.5);
  const ft = Math.max(0.5, Number(floorThickness) || 2.5);

  const ow = iw + 2 * wt;
  const od = id + 2 * wt;

  // Build floor + walls as merged non-indexed geometry
  const floor = new THREE.BoxGeometry(ow, od, ft);
  floor.translate(0, 0, -ft / 2);

  const wallFront = new THREE.BoxGeometry(ow, wt, wh);
  wallFront.translate(0, -(id + wt) / 2, wh / 2);

  const wallBack = new THREE.BoxGeometry(ow, wt, wh);
  wallBack.translate(0, (id + wt) / 2, wh / 2);

  const wallLeft = new THREE.BoxGeometry(wt, id, wh);
  wallLeft.translate(-(iw + wt) / 2, 0, wh / 2);

  const wallRight = new THREE.BoxGeometry(wt, id, wh);
  wallRight.translate((iw + wt) / 2, 0, wh / 2);

  return mergeGeometries([floor, wallFront, wallBack, wallLeft, wallRight]);
}

/**
 * Parametric enclosure top lid with circular indicator/LED cutouts and corner screw holes.
 */
export function buildEnclosureLidGeometry({
  innerWidth = 80,
  innerDepth = 60,
  wallThickness = 2.5,
  lidThickness = 2.5,
  cutouts = [],
} = {}) {
  const iw = Math.max(5, Number(innerWidth) || 80);
  const id = Math.max(5, Number(innerDepth) || 60);
  const wt = Math.max(0.5, Number(wallThickness) || 2.5);
  const lt = Math.max(0.5, Number(lidThickness) || 2.5);
  const ow = iw + 2 * wt;
  const od = id + 2 * wt;

  const shape = new THREE.Shape();
  shape.moveTo(-ow / 2, -od / 2);
  shape.lineTo(ow / 2, -od / 2);
  shape.lineTo(ow / 2, od / 2);
  shape.lineTo(-ow / 2, od / 2);
  shape.closePath();

  for (const cut of cutouts) {
    const x = Number(cut.x) || 0;
    const y = Number(cut.y) || 0;
    const hole = new THREE.Path();
    if (cut.kind === 'rect') {
      const hw = Math.max(0.5, Number(cut.width) || 6) / 2;
      const hh = Math.max(0.5, Number(cut.height) || 6) / 2;
      hole.moveTo(x - hw, y - hh);
      hole.lineTo(x - hw, y + hh);
      hole.lineTo(x + hw, y + hh);
      hole.lineTo(x + hw, y - hh);
      hole.closePath();
    } else {
      const r = Math.max(0.4, Number(cut.radius) || 2.8);
      hole.absarc(x, y, r, 0, Math.PI * 2, true);
    }
    shape.holes.push(hole);
  }

  return new THREE.ExtrudeGeometry(shape, { depth: lt, bevelEnabled: false, curveSegments: 24 });
}

function mergeGeometries(list) {
  const parts = list.map(g => (g.index ? g.toNonIndexed() : g));
  let totalFloats = 0;
  for (const g of parts) totalFloats += g.attributes.position.array.length;
  const positions = new Float32Array(totalFloats);
  let offset = 0;
  for (const g of parts) {
    positions.set(g.attributes.position.array, offset);
    offset += g.attributes.position.array.length;
  }
  for (const g of list) g.dispose();
  for (const g of parts) g.dispose();
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const vertCount = positions.length / 3;
  const index = new Uint32Array(vertCount);
  for (let i = 0; i < vertCount; i++) index[i] = i;
  merged.setIndex(new THREE.BufferAttribute(index, 1));
  merged.computeVertexNormals();
  return merged;
}

/**
 * Create a parametric solid part descriptor ready for InspectionScene.
 */
export function createParametricPart(kind, params = {}) {
  const uid = params.id || `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const [ox, oy, oz] = params.origin || [0, 0, 0];
  let geom, defaultName, defaultColor;

  if (kind === 'box') {
    const w = Math.max(0.5, Number(params.width) || 40);
    const d = Math.max(0.5, Number(params.depth) || 30);
    const h = Math.max(0.5, Number(params.height) || 15);
    geom = new THREE.BoxGeometry(w, d, h);
    geom.translate(ox, oy, oz + h / 2);
    defaultName = `Box ${w}×${d}×${h}`;
    defaultColor = [0.56, 0.71, 0.78];
  } else if (kind === 'cylinder') {
    const r = Math.max(0.25, Number(params.radius) || 12);
    const h = Math.max(0.5, Number(params.height) || 30);
    geom = new THREE.CylinderGeometry(r, r, h, 64);
    geom.rotateX(Math.PI / 2);
    geom.translate(ox, oy, oz + h / 2);
    defaultName = `Cylinder Ø${r * 2}×${h}`;
    defaultColor = [0.68, 0.75, 0.82];
  } else if (kind === 'sphere') {
    const r = Math.max(0.25, Number(params.radius) || 15);
    geom = new THREE.SphereGeometry(r, 64, 36);
    geom.translate(ox, oy, oz + r);
    defaultName = `Sphere R${r}`;
    defaultColor = [0.76, 0.67, 0.52];
  } else if (kind === 'cone') {
    const rb = Math.max(0.25, Number(params.bottomRadius) || 15);
    const rt = Math.max(0, Number(params.topRadius ?? 4));
    const h = Math.max(0.5, Number(params.height) || 28);
    geom = new THREE.CylinderGeometry(rt, rb, h, 64);
    geom.rotateX(Math.PI / 2);
    geom.translate(ox, oy, oz + h / 2);
    defaultName = `Cone ${rb * 2}→${rt * 2}×${h}`;
    defaultColor = [0.61, 0.72, 0.64];
  } else if (kind === 'torus') {
    const major = Math.max(1, Number(params.majorRadius) || 18);
    const tube = Math.max(0.25, Number(params.tubeRadius) || 4);
    geom = new THREE.TorusGeometry(major, tube, 32, 64);
    geom.translate(ox, oy, oz + tube);
    defaultName = `Torus R${major}×r${tube}`;
    defaultColor = [0.71, 0.64, 0.73];
  } else if (kind === 'tube') {
    const ro = Math.max(1, Number(params.outerRadius) || 10);
    const ri = Math.max(0.2, Math.min(ro - 0.3, Number(params.innerRadius) || 5));
    const h = Math.max(0.5, Number(params.height) || 20);
    const segs = 32;
    const shape = new THREE.Shape();
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const x = ro * Math.cos(a), y = ro * Math.sin(a);
      if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
    }
    shape.closePath();
    const hole = new THREE.Path();
    for (let i = 0; i < segs; i++) {
      const a = -(i / segs) * Math.PI * 2;
      const x = ri * Math.cos(a), y = ri * Math.sin(a);
      if (i === 0) hole.moveTo(x, y); else hole.lineTo(x, y);
    }
    hole.closePath();
    shape.holes.push(hole);
    geom = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false, curveSegments: 1 });
    geom.translate(ox, oy, oz);
    defaultName = `Standoff Ø${ro * 2}/Ø${ri * 2}×${h}`;
    defaultColor = [0.78, 0.68, 0.36];
  } else if (kind === 'gear') {
    geom = buildSpurGearGeometry(params);
    geom.translate(ox, oy, oz);
    defaultName = `Spur Gear Z${params.teeth || 18} M${params.moduleMm || 2}`;
    defaultColor = [0.58, 0.66, 0.74];
  } else if (kind === 'tray') {
    geom = buildEnclosureTrayGeometry(params);
    geom.translate(ox, oy, oz);
    defaultName = `Enclosure Tray ${Math.round(params.innerWidth || 80)}×${Math.round(params.innerDepth || 60)}`;
    defaultColor = [0.35, 0.40, 0.47];
  } else if (kind === 'lid') {
    geom = buildEnclosureLidGeometry(params);
    geom.translate(ox, oy, oz);
    defaultName = `Enclosure Lid (${(params.cutouts || []).length} cutouts)`;
    defaultColor = [0.42, 0.48, 0.56];
  } else if (kind === 'plate') {
    const w = Math.max(10, Number(params.width) || 90);
    const d = Math.max(10, Number(params.depth) || 60);
    const t = Math.max(0.5, Number(params.thickness) || 4);
    const holeR = Math.max(0.5, Math.min(Math.min(w, d) / 6, Number(params.holeRadius) || 2.2));
    const inset = Math.max(holeR + 2, Number(params.holeInset) || 6);
    const shape = new THREE.Shape();
    shape.moveTo(-w / 2, -d / 2);
    shape.lineTo(w / 2, -d / 2);
    shape.lineTo(w / 2, d / 2);
    shape.lineTo(-w / 2, d / 2);
    shape.closePath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const h = new THREE.Path();
      h.absarc(sx * (w / 2 - inset), sy * (d / 2 - inset), holeR, 0, Math.PI * 2, true);
      shape.holes.push(h);
    }
    geom = new THREE.ExtrudeGeometry(shape, { depth: t, bevelEnabled: false, curveSegments: 18 });
    geom.translate(ox, oy, oz);
    defaultName = `Mounting Plate ${w}×${d}×${t}`;
    defaultColor = [0.54, 0.65, 0.72];
  } else {
    throw Error(`Unsupported parametric part kind: ${kind}`);
  }

  return makePart(uid, params.name || defaultName, geom, params.color || defaultColor);
}

/**
 * Generate starter multi-part projects for the New Project dialog.
 */
export function buildProjectTemplate(templateId, name = 'Untitled project') {
  if (templateId === 'blank-part') {
    return {
      name,
      parts: [
        createParametricPart('box', { id: 'base-block', name: 'Base Block', width: 60, depth: 40, height: 16, origin: [0, 0, 0] }),
      ],
    };
  }
  if (templateId === 'mcad-assembly') {
    return {
      name,
      parts: [
        createParametricPart('plate', { id: 'base-plate', name: 'Base Plate', width: 100, depth: 70, thickness: 5, origin: [0, 0, 0] }),
        createParametricPart('tube', { id: 'boss-left', name: 'Left Standoff', outerRadius: 6, innerRadius: 2.5, height: 18, origin: [-38, -23, 5] }),
        createParametricPart('tube', { id: 'boss-right', name: 'Right Standoff', outerRadius: 6, innerRadius: 2.5, height: 18, origin: [38, 23, 5] }),
        createParametricPart('cylinder', { id: 'center-shaft', name: 'Main Shaft', radius: 8, height: 42, origin: [0, 0, 5], color: [0.76, 0.78, 0.82] }),
        createParametricPart('torus', { id: 'collar-ring', name: 'Retaining Collar', majorRadius: 11, tubeRadius: 3, origin: [0, 0, 24], color: [0.85, 0.56, 0.28] }),
      ],
    };
  }
  if (templateId === 'gear-train') {
    const m = 2, z1 = 16, z2 = 32;
    const centerDist = m * (z1 + z2) / 2; // 48 mm exact pitch center distance
    return {
      name,
      parts: [
        createParametricPart('plate', { id: 'gear-base', name: 'Gearbox Baseplate', width: 130, depth: 84, thickness: 5, origin: [centerDist / 2, 0, 0] }),
        createParametricPart('gear', { id: 'pinion', name: 'Drive Pinion (16T)', moduleMm: m, teeth: z1, faceWidth: 10, boreRadius: 4, origin: [0, 0, 6], color: [0.78, 0.62, 0.34] }),
        createParametricPart('gear', { id: 'wheel', name: 'Driven Gear (32T)', moduleMm: m, teeth: z2, faceWidth: 10, boreRadius: 6, origin: [centerDist, 0, 6], color: [0.48, 0.64, 0.78] }),
      ],
      joints: [
        { op: 'joint', id: 'pinion', kind: 'revolute', parent: 'gear-base', origin: [0, 0, 11], axis: [0, 0, 1], min: -360, max: 360, motorSpeed: 45 },
        { op: 'joint', id: 'wheel', kind: 'revolute', parent: 'gear-base', origin: [centerDist, 0, 11], axis: [0, 0, 1], min: -360, max: 360, coupledTo: 'pinion', ratio: -(z1 / z2), backlash: 0.4 },
      ],
    };
  }
  if (templateId === 'ecad-mcad') {
    const samplePcb = `(kicad_pcb (version 20240108)
      (general (thickness 1.6))
      (gr_rect (start 0 0) (end 70 48) (layer "Edge.Cuts"))
      (footprint "Package_QFP:TQFP-48" (layer "F.Cu") (at 35 24 0) (uuid "u1-mcu")
        (property "Reference" "U1") (property "Value" "STM32F4")
        (pad "1" smd rect (at -4 -4) (size 2 2)) (pad "2" smd rect (at 4 4) (size 2 2)))
      (footprint "Connector_USB:USB_C" (layer "F.Cu") (at 6 24 90) (uuid "j1-usbc")
        (property "Reference" "J1") (property "Value" "USB-C")
        (pad "1" smd rect (at -4.5 -3.5) (size 1.5 1.5)) (pad "2" smd rect (at 4.5 3.5) (size 1.5 1.5)))
      (footprint "Connector_PinHeader:PinHeader_1x06" (layer "F.Cu") (at 62 24 0) (uuid "j2-hdr")
        (property "Reference" "J2") (property "Value" "GPIO_6P")
        (pad "1" thru_hole circle (at 0 -6.35) (size 1.7 1.7) (drill 1.0))
        (pad "6" thru_hole circle (at 0 6.35) (size 1.7 1.7) (drill 1.0)))
      (footprint "Capacitor_SMD:C_0805" (layer "F.Cu") (at 22 14 0) (uuid "c1-cap")
        (property "Reference" "C1") (property "Value" "10uF")
        (pad "1" smd rect (at -1 0) (size 1.2 1.4)) (pad "2" smd rect (at 1 0) (size 1.2 1.4)))
      (footprint "MountingHole:M3" (layer "F.Cu") (at 5 5 0) (uuid "h1")
        (property "Reference" "H1") (property "Value" "M3")
        (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2)))
      (footprint "MountingHole:M3" (layer "F.Cu") (at 65 5 0) (uuid "h2")
        (property "Reference" "H2") (property "Value" "M3")
        (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2)))
      (footprint "MountingHole:M3" (layer "F.Cu") (at 65 43 0) (uuid "h3")
        (property "Reference" "H3") (property "Value" "M3")
        (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2)))
      (footprint "MountingHole:M3" (layer "F.Cu") (at 5 43 0) (uuid "h4")
        (property "Reference" "H4") (property "Value" "M3")
        (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2)))
    )`;
    const board = parseKicadPcb(samplePcb, 'controller.kicad_pcb');
    const pcbParts = buildPcbSceneParts(board, { offset: [-35, 24, 5], solderMask: 'green', prefix: 'starter-pcb' });
    const tray = createParametricPart('tray', {
      id: 'enclosure-tray',
      name: 'Enclosure Tray',
      innerWidth: 74,
      innerDepth: 52,
      wallHeight: 16,
      wallThickness: 2.5,
      floorThickness: 2.5,
      origin: [0, 0, 0],
    });
    return { name, parts: [tray, ...pcbParts] };
  }
  throw Error(`Unknown project template: ${templateId}`);
}

/**
 * Append part descriptors into an active InspectionScene (or start fresh if empty).
 */
export function appendPartsToScene(scene, partDefs, { replace = false } = {}) {
  if (!partDefs?.length) return [];
  if (replace || !scene.parts.length) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const p of partDefs) {
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a], p.stats.min[a]);
        max[a] = Math.max(max[a], p.stats.max[a]);
      }
    }
    const origin = min.map((v, a) => (v + max[a]) / 2);
    const stage = scene.beginImport(origin);
    for (const [idx, p] of partDefs.entries()) {
      const shifted = new Float32Array(p.positions.length);
      for (let i = 0; i < p.positions.length; i++) shifted[i] = p.positions[i] - origin[i % 3];
      const stats = {
        ...p.stats,
        min: p.stats.min.map((v, a) => v - origin[a]),
        max: p.stats.max.map((v, a) => v - origin[a]),
      };
      scene.addPart({ ...p, id: idx, stats }, shifted, p.index, stage);
    }
    scene.commitImport(stage);
    return scene.parts.slice();
  }

  const origin = scene.origin || [0, 0, 0];
  const added = [];
  for (const p of partDefs) {
    const shifted = new Float32Array(p.positions.length);
    for (let i = 0; i < p.positions.length; i++) shifted[i] = p.positions[i] - origin[i % 3];
    const stats = {
      ...p.stats,
      min: p.stats.min.map((v, a) => v - origin[a]),
      max: p.stats.max.map((v, a) => v - origin[a]),
    };
    const nextId = scene.parts.length;
    const part = scene.addPart({ ...p, id: nextId, stats }, shifted, p.index);
    added.push(part);
  }
  scene.box.setFromObject(scene.root);
  scene.box.getCenter(scene.center);
  scene.box.getSize(scene.size);
  scene.radius = Math.max(scene.size.length() / 2, 1e-4);
  scene.updateDepth();
  scene.invalidate();
  return added;
}

// Keep local mesh coordinates separate from the placement so Arrange can
// continue editing the same transform after a project is reopened.
export function captureStudio(scene, name) {
  return {
    version: 1, name, origin: scene.origin,
    parts: scene.parts.map(part => ({
      name: part.name, color: part.color.toArray(),
      materialOverride: part.materialOverride && {name:part.materialOverride.name,densityKgM3:part.materialOverride.densityKgM3},
      positions: Array.from(part.geometry.attributes.position.array),
      index: Array.from(part.geometry.index.array),
      position: part.mesh.position.toArray(), quaternion: part.mesh.quaternion.toArray(),
    })),
  };
}

export function validateStudio(data) {
  const vector = (values, size) => Array.isArray(values) && values.length === size &&
    values.every(value => Number.isFinite(value) && Math.abs(value) <= 1e9);
  const invalid = () => Error('Invalid Assembly Studio geometry or placement.');
  if (data?.version !== 1 || !vector(data.origin, 3) || typeof data.name !== 'string' ||
      !data.name.trim() || data.name.length > 120 || !Array.isArray(data.parts) ||
      !data.parts.length || data.parts.length > 10000) throw invalid();
  let triangles = 0;
  for (const part of data.parts) {
    const {name, color, position, quaternion, positions, index} = part || {};
    const material = part?.materialOverride;
    if (material !== undefined && (typeof material?.name !== 'string' || material.name.length > 160 ||
        !Number.isFinite(material.densityKgM3) || material.densityKgM3 <= 0 || material.densityKgM3 > 1e6)) throw invalid();
    if (typeof name !== 'string' || name.length > 512 || !vector(color, 3) ||
        !vector(position, 3) || !vector(quaternion, 4) || Math.abs(Math.hypot(...quaternion) - 1) > 1e-5 ||
        !Array.isArray(positions) || positions.length < 9 || positions.length % 3 ||
        !vector(positions, positions.length) || !Array.isArray(index) || !index.length || index.length % 3 ||
        !index.every(i => Number.isInteger(i) && i >= 0 && i < positions.length / 3)) throw invalid();
    triangles += index.length / 3;
    if (triangles > 80000) throw invalid();
  }
}

export function readStudio(data) {
  validateStudio(data);
  const parts = data.parts.map(({name, color, position, quaternion, positions, index, materialOverride}, id) => {
    const vertices = Float32Array.from(positions), indices = Uint32Array.from(index);
    return {meta: {id, name, color, materialOverride, stats: {...meshStats(vertices, indices), exact: false}},
      vertices, indices, position, quaternion};
  });
  return {parts, origin: data.origin, name: data.name};
}

export function restoreStudio(scene, project) {
  const stage = scene.beginImport(project.origin);
  for (const part of project.parts) {
    const {mesh} = scene.addPart(part.meta, part.vertices, part.indices, stage);
    mesh.position.fromArray(part.position);
    mesh.quaternion.fromArray(part.quaternion);
  }
  scene.commitImport(stage);
}

/**
 * Remove a single part from an InspectionScene.
 */
export function removePartFromScene(scene, part) {
  const idx = scene.parts.indexOf(part);
  if (idx < 0) return false;
  scene.root.remove(part.mesh);
  part.geometry?.dispose();
  for (const m of [].concat(part.material || [])) m.dispose();
  part.lines?.geometry?.dispose();
  part.lines?.material?.dispose();
  scene.parts.splice(idx, 1);
  scene.parts.forEach((p, i) => { p.id = i; });
  if (scene.selected === part) scene.selectPart(null);
  if (scene.parts.length) {
    scene.box.setFromObject(scene.root);
    scene.box.getCenter(scene.center);
    scene.box.getSize(scene.size);
    scene.radius = Math.max(scene.size.length() / 2, 1e-4);
  }
  scene.invalidate();
  return true;
}

/**
 * Compute world-space AABB clearances and interferences across all visible parts.
 */
export function checkAssemblyInterferences(scene, { toleranceMm = 0.01 } = {}) {
  const visible = scene.parts.filter(p => p.mesh.visible);
  const boxes = visible.map(part => {
    part.mesh.updateWorldMatrix(true, false);
    const box = new THREE.Box3().setFromObject(part.mesh);
    return { part, box };
  });
  const interferences = [];
  let minPositive = null;

  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      const dx = Math.max(0, a.box.min.x - b.box.max.x, b.box.min.x - a.box.max.x);
      const dy = Math.max(0, a.box.min.y - b.box.max.y, b.box.min.y - a.box.max.y);
      const dz = Math.max(0, a.box.min.z - b.box.max.z, b.box.min.z - a.box.max.z);
      const dist = Math.hypot(dx, dy, dz);
      if (dist <= toleranceMm) {
        const ox = Math.max(0, Math.min(a.box.max.x, b.box.max.x) - Math.max(a.box.min.x, b.box.min.x));
        const oy = Math.max(0, Math.min(a.box.max.y, b.box.max.y) - Math.max(a.box.min.y, b.box.min.y));
        const oz = Math.max(0, Math.min(a.box.max.z, b.box.max.z) - Math.max(a.box.min.z, b.box.min.z));
        const overlapVolume = ox * oy * oz;
        if (overlapVolume > 1e-4) {
          interferences.push({
            a: a.part.name,
            b: b.part.name,
            partA: a.part,
            partB: b.part,
            overlapMm3: Number(overlapVolume.toFixed(3)),
          });
        }
      } else if (!minPositive || dist < minPositive.distanceMm) {
        minPositive = { a: a.part.name, b: b.part.name, distanceMm: Number(dist.toFixed(4)) };
      }
    }
  }
  return { checkedPairs: (boxes.length * (boxes.length - 1)) / 2, interferences, minPositive };
}

/**
 * Export all visible scene parts (with live world transforms) as a binary STL Blob in mm.
 */
export function exportSceneToBinaryStl(scene) {
  const visible = scene.parts.filter(p => p.mesh.visible);
  let totalTris = 0;
  for (const part of visible) {
    const idx = part.geometry.index;
    totalTris += idx ? idx.count / 3 : part.geometry.attributes.position.count / 3;
  }
  if (!totalTris) throw Error('No visible geometry to export.');

  const bytes = new Uint8Array(84 + totalTris * 50);
  bytes.set(new TextEncoder().encode('step3 CAD combined assembly STL (millimetres)').subarray(0, 80));
  const view = new DataView(bytes.buffer);
  view.setUint32(80, totalTris, true);

  const origin = scene.origin || [0, 0, 0];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), n = new THREE.Vector3();
  let offset = 84;

  for (const part of visible) {
    part.mesh.updateWorldMatrix(true, false);
    const mat = part.mesh.matrixWorld;
    const pos = part.geometry.attributes.position;
    const idx = part.geometry.index;
    const triCount = idx ? idx.count / 3 : pos.count / 3;
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      a.fromBufferAttribute(pos, i0).applyMatrix4(mat);
      b.fromBufferAttribute(pos, i1).applyMatrix4(mat);
      c.fromBufferAttribute(pos, i2).applyMatrix4(mat);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      n.crossVectors(ab, ac).normalize();
      view.setFloat32(offset, n.x, true);
      view.setFloat32(offset + 4, n.y, true);
      view.setFloat32(offset + 8, n.z, true);
      view.setFloat32(offset + 12, a.x + origin[0], true);
      view.setFloat32(offset + 16, a.y + origin[1], true);
      view.setFloat32(offset + 20, a.z + origin[2], true);
      view.setFloat32(offset + 24, b.x + origin[0], true);
      view.setFloat32(offset + 28, b.y + origin[1], true);
      view.setFloat32(offset + 32, b.z + origin[2], true);
      view.setFloat32(offset + 36, c.x + origin[0], true);
      view.setFloat32(offset + 40, c.y + origin[1], true);
      view.setFloat32(offset + 44, c.z + origin[2], true);
      offset += 50;
    }
  }
  return new Blob([bytes], { type: 'application/octet-stream' });
}

/**
 * Interactive Assembly & ECAD/MCAD Studio Panel (works offline in browser extension and locally).
 */
export class AssemblyStudioPanel {
  constructor(host, { scene, importer, notice, onSceneChanged, getSelected, selectPart, download, onSketchMode, onHandleMode, onPlacement, canRename, rename }) {
    this.canRename = canRename;
    this.rename = rename;
    Object.assign(this, { host, scene, importer, notice, onSceneChanged, getSelected, selectPart, download, onSketchMode, onHandleMode, onPlacement });
    this.root = document.createElement('section');
    this.root.className = 'mech-panel assembly-studio-panel';
    this.root.innerHTML = `
      <div class="ecad-tabs" role="group" aria-label="Assembly builder sections">
        <button type="button" data-asm-tab="design" aria-pressed="true">Design</button>
        <button type="button" data-asm-tab="parts" aria-pressed="false">Parts</button>
        <button type="button" data-asm-tab="ecad" aria-pressed="false">ECAD</button>
        <button type="button" data-asm-tab="transform" aria-pressed="false">Arrange</button>
      </div>

      <div data-asm-page="design" class="control-group">
        <div class="section-heading">Reference Planes</div>
        <div class="mech-actions">
          <button type="button" class="quiet-button" data-asm="toggle-planes" aria-pressed="false">Show planes</button>
          <select data-asm="plane" aria-label="Active datum plane">
            <option value="XY">XY Plane (Top)</option>
            <option value="XZ">XZ Plane (Front)</option>
            <option value="YZ">YZ Plane (Right)</option>
          </select>
        </div>
        <label>Plane offset (mm)<input data-asm="plane-offset" type="number" step="any" value="0"></label>

        <div class="section-heading">Sketch profile</div>
        <label>2D Profile
          <select data-asm="sketch-kind">
            <option value="rectangle">Rectangle</option>
            <option value="circle">Circle</option>
            <option value="polygon">Regular polygon</option>
            <option value="free-polygon">Polygon by points</option>
            <option value="rounded-rect">Rounded Rectangle</option>
            <option value="slot">Slot</option>
            <option value="ellipse">Ellipse</option>
          </select>
        </label>
        <div class="mech-actions">
          <button type="button" class="quiet-button" data-asm="draw" aria-pressed="false">Draw in viewport</button>
          <button type="button" class="quiet-button" data-asm="normal">Face sketch plane</button>
          <button type="button" class="quiet-button" data-asm="finish-profile" hidden>Close polygon</button>
          <label><input type="checkbox" data-asm="snap" checked> Snap to 1 mm</label>
        </div>
        <p class="hint" data-asm="profile-status" role="status">Draw a closed profile or use the dimensions above. Browser modeling is experimental and creates mesh geometry.</p>
        <details class="tool-notes" data-asm="dimensions"><summary>Dimensioned profile</summary>
        <div class="mech-grid">
          <label>Width / Radius (mm)<input data-asm="sk-a" type="number" step="any" value="40"></label>
          <label>Height / Sides<input data-asm="sk-b" type="number" step="any" value="28"></label>
          <label>Offset U (mm)<input data-asm="sk-u" type="number" step="any" value="0"></label>
          <label>Offset V (mm)<input data-asm="sk-v" type="number" step="any" value="0"></label>
          <label>Rotate (°)<input data-asm="sk-rot" type="number" step="any" value="0"></label>
          <label>Scale<input data-asm="sk-scale" type="number" step="0.1" min="0.1" value="1"></label>
        </div>
        </details>
        <button type="button" class="quiet-button" data-asm="preview-sketch">Preview sketch on plane</button>

        <details class="tool-notes" data-asm="extracted-editor" hidden>
          <summary>Extracted contours</summary>
          <p class="hint">Enter X, Y in millimetres, one point per line. Separate the outer contour and each hole with a blank line.</p>
          <label>Profile coordinates<textarea data-asm="extracted-points" rows="8" spellcheck="false"></textarea></label>
          <div class="mech-actions">
            <button type="button" class="quiet-button" data-asm="extracted-apply">Preview changes</button>
            <button type="button" class="quiet-button" data-asm="extracted-dxf">Download profile DXF</button>
            <button type="button" class="quiet-button" data-asm="extracted-save">Save profile project</button>
          </div>
        </details>
        <div class="section-heading">3D Solid Operations</div>
        <div class="mech-grid">
          <label>Extrude depth (mm)<input data-asm="ext-depth" type="number" step="any" value="20"></label>
          <label>Revolve angle (°)<input data-asm="rev-angle" type="number" step="any" min="5" max="360" value="360"></label>
          <label>Axis clearance (mm)<input data-asm="rev-offset" type="number" step="any" min="0.001" value="12"></label>
          <label><input type="checkbox" data-asm="ext-sym"> Symmetric extrude</label>
        </div>
        <div class="mech-actions">
          <button type="button" class="action-button" data-asm="do-extrude">Extrude</button>
          <button type="button" class="action-button" data-asm="do-revolve">Revolve</button>
        </div>
        <button type="button" class="quiet-button" data-asm="export-step">Export STEP (.step)</button>
      </div>

      <div data-asm-page="parts" class="control-group" hidden>
        <label>Add parametric part
          <select data-asm="prim-kind">
            <option value="box">Box / Block</option>
            <option value="cylinder">Cylinder / Shaft</option>
            <option value="tube">Standoff / Hollow Tube</option>
            <option value="plate">Mounting Plate (4 holes)</option>
            <option value="gear">Spur Gear (Involute)</option>
            <option value="tray">Enclosure Tray</option>
            <option value="cone">Cone / Frustum</option>
            <option value="sphere">Sphere</option>
            <option value="torus">Torus / Ring</option>
          </select>
        </label>
        <div class="mech-grid">
          <label>Dim A (mm / teeth)<input data-asm="dim-a" type="number" step="any" value="40"></label>
          <label>Dim B (mm / mod)<input data-asm="dim-b" type="number" step="any" value="30"></label>
          <label>Height / Depth (mm)<input data-asm="dim-c" type="number" step="any" value="15"></label>
          <label>Z offset (mm)<input data-asm="dim-z" type="number" step="any" value="0"></label>
        </div>
        <button type="button" class="action-button" data-asm="add-prim">Add part to assembly</button>
        <div class="section-heading">Combine CAD files</div>
        <input type="file" data-asm="cad-file" accept=".step,.stp,.stl" hidden>
        <button type="button" class="quiet-button" data-asm="import-cad">Add STEP or STL into assembly…</button>
        <p class="hint">Appends components from STEP or STL files (up to 1 GiB) into the active assembly without replacing existing parts.</p>
      </div>

      <div data-asm-page="ecad" class="control-group" hidden>
        <div class="section-heading">Import KiCad PCB (.kicad_pcb)</div>
        <input type="file" data-asm="pcb-file" accept=".kicad_pcb" hidden>
        <button type="button" class="action-button" data-asm="import-local-pcb">Import local .kicad_pcb into assembly…</button>
        <label>Or paste GitHub PCB / repo link
          <input type="url" data-asm="github-url" placeholder="https://github.com/owner/repo or .../board.kicad_pcb">
        </label>
        <div class="mech-grid">
          <label>Board path (optional)<input data-asm="github-path" placeholder="Auto-detect"></label>
          <label>Solder mask
            <select data-asm="pcb-mask">
              <option value="green">Green</option>
              <option value="black">Black</option>
              <option value="blue">Blue</option>
              <option value="red">Red</option>
              <option value="purple">Purple</option>
              <option value="white">White</option>
            </select>
          </label>
        </div>
        <div class="mech-grid">
          <label>PCB X (mm)<input data-asm="pcb-x" type="number" step="any" value="0"></label>
          <label>PCB Y (mm)<input data-asm="pcb-y" type="number" step="any" value="0"></label>
          <label>PCB Z (mm)<input data-asm="pcb-z" type="number" step="any" value="5"></label>
          <label>Yaw (°)<input data-asm="pcb-yaw" type="number" step="any" value="0"></label>
        </div>
        <button type="button" class="action-button" data-asm="import-github-pcb">Fetch GitHub PCB &amp; add to assembly</button>
        <button type="button" class="quiet-button" data-asm="auto-enclosure">Generate matching enclosure tray</button>
        <p class="hint" data-asm="ecad-status" role="status">Combine local or GitHub KiCad boards with MCAD enclosures and parts directly in the browser.</p>
      </div>

      <div data-asm-page="transform" class="control-group" hidden>
        <p class="hint" data-asm="sel-label">Select a component in the viewport or tree to move, rotate or duplicate.</p>
        <label>Component<select data-asm="selected-part"></select></label>
        <div class="mech-actions" data-asm="rename-row" hidden>
          <input data-asm="part-name" aria-label="Component name" maxlength="80" style="min-width:0;flex:1">
          <button type="button" class="quiet-button" data-asm="rename-part">Rename</button>
        </div>
        <div class="mech-grid">
          <label>Move X (mm)<input data-asm="tx" type="number" step="any" value="0"></label>
          <label>Move Y (mm)<input data-asm="ty" type="number" step="any" value="0"></label>
          <label>Move Z (mm)<input data-asm="tz" type="number" step="any" value="0"></label>
          <label>Rot Z (°)<input data-asm="rz" type="number" step="any" value="0"></label>
          <label>Rot X (°)<input data-asm="rx" type="number" step="any" value="0"></label>
          <label>Rot Y (°)<input data-asm="ry" type="number" step="any" value="0"></label>
        </div>
        <div class="mech-actions">
          <button type="button" class="quiet-button" data-asm="move-handle" aria-pressed="false">Move handles</button>
          <button type="button" class="quiet-button" data-asm="rotate-handle" aria-pressed="false">Rotation rings</button>
          <button type="button" class="action-button" data-asm="apply-xform">Apply transform</button>
          <button type="button" class="quiet-button" data-asm="duplicate-part">Duplicate</button>
          <button type="button" class="quiet-button" data-asm="delete-part">Remove</button>
        </div>
        <div class="section-heading">Assembly checks &amp; export</div>
        <div class="mech-actions">
          <button type="button" class="quiet-button" data-asm="check-fit">Check interferences</button>
          <button type="button" class="quiet-button" data-asm="export-stl">Export STL</button>
          <button type="button" class="quiet-button" data-asm="export-step-2">Export STEP</button>
        </div>
        <p class="hint" data-asm="check-status" role="status"></p>
      </div>
    `;
    host.append(this.root);
    this.$ = key => this.root.querySelector(`[data-asm="${key}"]`);
    this.planes = new DatumPlaneOverlay(this.scene);
    const panel = this;
    this.sketch = new ViewportSketch(scene, THREE, {
      get plane() { return panel.$('plane').value; },
      get kind() {
        const kind = panel.$('sketch-kind').value;
        return ({polygon:'regular-polygon','free-polygon':'polygon','rounded-rect':'rounded-rectangle'})[kind] || kind;
      },
      offset: () => (Number(this.$('plane-offset').value) || 0) * (this.$('plane').value === 'XZ' ? -1 : 1),
      getProfile: () => this.drawnProfile,
      profileDrawing,
      commit: profile => {
        this.drawnProfile = profile;
        try { this.currentSketch(); }
        catch (error) { this.drawnProfile = null; this.notice(error.message, true); return; }
        this.setDrawing(false, {restore:true});
        this.previewSketch();
        this.$('profile-status').textContent = 'Closed profile ready. Set a depth or angle, then Extrude or Revolve.';
      },
    }, {
      active: () => !!this.drawing,
      snap: () => this.$('snap').checked,
      onChange: count => {
        const finish = this.$('finish-profile');
        finish.hidden = !this.drawing || this.$('sketch-kind').value !== 'free-polygon';
        finish.disabled = count < 3;
      },
    });
    this.wire();
  }

  wire() {
    for (const btn of this.root.querySelectorAll('[data-asm-tab]')) {
      btn.onclick = () => this.showTab(btn.dataset.asmTab);
    }
    this.$('add-prim').prepend(icon('primitive'));
    this.$('import-cad').prepend(icon('folder'));
    this.$('import-local-pcb').prepend(icon('pcb'));
    this.$('import-github-pcb').prepend(icon('pcb'));
    this.$('export-stl').prepend(icon('export'));
    this.$('export-step').prepend(icon('export'));
    this.$('export-step-2').prepend(icon('export'));

    for (const [key, glyph] of [['draw','sketch'],['normal','plane-normal'],['finish-profile','face'],['move-handle','move'],['rotate-handle','gizmo-rotate']]) {
      this.$(key).prepend(icon(glyph));
    }
    this.$('extracted-apply').onclick = () => this.previewSketch();
    for (const [key,handler] of [
      ['extracted-save',project=>this.download(new Blob([JSON.stringify(project,null,2)],{type:'application/json'}),project.name+'.step3-profile.json')],
      ['extracted-dxf',project=>this.download(new Blob([faceProfileDxf(project)],{type:'application/dxf'}),project.name+'.dxf')],
    ]) this.$(key).onclick = () => {
      try { handler(faceProject(this.extractedProject.name,this.readExtractedLoops(),this.$('plane').value,Number(this.$('plane-offset').value))); }
      catch (error) { this.notice(error.message,true); }
    };
    this.$('draw').onclick = () => this.setDrawing(!this.drawing);
    this.$('normal').onclick = () => this.scene.orient(({XY:[0,0,1],XZ:[0,-1,0],YZ:[1,0,0]})[this.$('plane').value]);
    this.$('finish-profile').onclick = () => {
      if (!this.sketch.finish()) this.notice('Close a profile with at least three distinct corners.', true);
    };
    this.$('rename-part').onclick = () => {
      const name = this.$('part-name').value.trim();
      if (!name) return this.notice('Enter a component name.', true);
      this.rename(this.getSelected(), name);
    };
    this.$('part-name').onkeydown = event => {
      if (event.key === 'Enter') this.$('rename-part').click();
    };
    this.$('selected-part').onchange = () => {
      const value = this.$('selected-part').value;
      this.selectPart(value === '' ? null : this.scene.parts[Number(value)]);
    };
    this.$('move-handle').onclick = () => this.onHandleMode?.('translate');
    this.$('rotate-handle').onclick = () => this.onHandleMode?.('rotate');
    const updatePlane = () => {
      this.drawnProfile = null;
      this.sketch.reset();
      this.planes.setActive(this.$('plane').value, Number(this.$('plane-offset').value) || 0);
      if (this.planes.group.visible) {
        if (this.$('sketch-kind').value === 'free-polygon') this.planes.showSketchPreview(null);
        else this.previewSketch();
        this.syncPreviewVisibility();
      }
    };
    this.$('toggle-planes').onclick = () => {
      const next = !this.planesShown;
      this.planesShown = next;
      this.planes.setVisible(next);
      this.$('toggle-planes').setAttribute('aria-pressed', String(next));
      this.$('toggle-planes').textContent = next ? 'Hide planes' : 'Show planes';
      if (next && (this.drawnProfile || this.$('sketch-kind').value !== 'free-polygon')) this.previewSketch();
      this.syncPreviewVisibility();
    };
    this.$('plane').onchange = updatePlane;
    this.$('plane-offset').oninput = updatePlane;
    this.$('preview-sketch').onclick = () => this.previewSketch();
    for (const key of ['sketch-kind', 'sk-a', 'sk-b', 'sk-u', 'sk-v', 'sk-rot', 'sk-scale']) {
      this.$(key).oninput = () => {
        this.drawnProfile = null;
        this.sketch.reset();
        this.planes.showSketchPreview(null);
        this.syncPreviewVisibility();
        if (this.planesShown && !this.drawing && this.$('sketch-kind').value !== 'free-polygon') this.previewSketch();
      };
    }
    this.$('do-extrude').onclick = () => this.runExtrude();
    this.$('do-revolve').onclick = () => this.runRevolve();
    const doExportStep = () => {
      try {
        const text = exportSceneToStep(this.scene, 'step3-design');
        this.download(new Blob([text], { type: 'application/step' }), 'step3-design.step');
        this.notice('Exported ISO-10303-21 STEP (.step) file.');
      } catch (e) {
        this.notice(e.message, true);
      }
    };
    this.$('export-step').onclick = doExportStep;
    this.$('export-step-2').onclick = doExportStep;

    this.$('prim-kind').onchange = () => this.syncPrimDefaults();
    this.$('add-prim').onclick = () => this.addPrimitive();
    this.$('import-cad').onclick = () => this.$('cad-file').click();
    this.$('cad-file').onchange = () => {
      const f = this.$('cad-file').files[0];
      this.$('cad-file').value = '';
      if (f) this.importCadIntoAssembly(f);
    };
    this.$('import-local-pcb').onclick = () => this.$('pcb-file').click();
    this.$('pcb-file').onchange = () => {
      const f = this.$('pcb-file').files[0];
      this.$('pcb-file').value = '';
      if (f) this.importLocalPcb(f);
    };
    this.$('import-github-pcb').onclick = () => this.importGithubPcb();
    this.$('auto-enclosure').onclick = () => this.generateMatchingEnclosure();
    this.$('apply-xform').onclick = () => this.applyTransform();
    this.$('duplicate-part').onclick = () => this.duplicateSelected();
    this.$('delete-part').onclick = () => this.deleteSelected();
    this.$('check-fit').onclick = () => this.runInterferenceCheck();
    this.$('export-stl').onclick = () => {
      try {
        const blob = exportSceneToBinaryStl(this.scene);
        this.download(blob, 'step3-assembly.stl');
        this.notice('Exported combined assembly STL.');
      } catch (e) {
        this.notice(e.message, true);
      }
    };
  }

  setDrawing(active, {restore=false} = {}) {
    if (active) {
      this.drawnProfile = null;
      this.planes.showSketchPreview(null);
      this.planesShown = false;
      this.planes.setVisible(false);
      this.$('toggle-planes').setAttribute('aria-pressed', 'false');
      this.$('toggle-planes').textContent = 'Show planes';
    }
    this.drawing = active;
    this.$('draw').setAttribute('aria-pressed', String(active));
    this.$('profile-status').textContent = active
      ? this.$('sketch-kind').value === 'free-polygon'
        ? 'Click corners, then close the polygon.'
        : 'Drag on the sketch plane to draw the profile.'
      : 'Draw a closed profile or use the dimensions above. Browser modeling is experimental and creates mesh geometry.';
    this.onSketchMode?.(active, restore);
    if (active) this.$('normal').click();
    this.sketch.reset();
  }

  syncPreviewVisibility() {
    for (const {holder} of Object.values(this.planes.planes)) holder.visible = !!this.planesShown;
    this.planes.setVisible(!!(this.planesShown || this.planes.sketchLine));
  }

  close() {
    this.planesShown = false;
    if (this.drawing) this.setDrawing(false, {restore:true});
    this.planes.showSketchPreview(null);
    this.syncPreviewVisibility();
    this.$('toggle-planes').setAttribute('aria-pressed', 'false');
    this.$('toggle-planes').textContent = 'Show planes';
  }

  showTab(tab) {
    this.activeTab = tab;
    if (tab !== 'design') this.close();
    for (const btn of this.root.querySelectorAll('[data-asm-tab]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.asmTab === tab));
    }
    for (const page of this.root.querySelectorAll('[data-asm-page]')) {
      page.hidden = page.dataset.asmPage !== tab;
    }
    if (tab === 'transform') this.syncSelection();
  }

  openExtractedProfile(project) {
    this.extractedProject=project;
    this.drawnProfile=null;
    this.$('plane').value=project.plane;
    this.$('plane-offset').value=String(project.offset);
    this.$('draw').hidden=true;
    this.$('snap').closest('label').hidden=true;
    this.$('sketch-kind').closest('label').hidden=true;
    this.$('dimensions').hidden=true;
    const editor=this.$('extracted-editor');
    editor.hidden=false;
    editor.open=true;
    this.$('extracted-points').value=project.loops.map(ring=>ring.map(point=>point.map(v=>Number(v.toFixed(8))).join(', ')).join('\n')).join('\n\n');
    this.showTab('design');
    this.previewSketch();
    this.$('profile-status').textContent='Face profile ready. Edit its contours or extrude to make a solid.';
  }

  clearExtractedProfile() {
    this.extractedProject=null;
    this.$('extracted-editor').hidden=true;
    this.$('draw').hidden=false;
    this.$('snap').closest('label').hidden=false;
    this.$('sketch-kind').closest('label').hidden=false;
    this.$('dimensions').hidden=false;
  }

  readExtractedLoops() {
    return this.$('extracted-points').value.trim().split(/\r?\n[ \t]*\r?\n+/).map(ring=>
      ring.split(/\r?\n/).map(line=>line.trim().split(/[,\s]+/).map(Number)));
  }

  currentSketch() {
    const kind = this.$('sketch-kind').value;
    if (this.extractedProject)return buildExtractedSketch(this.readExtractedLoops(),this.$('plane').value,Number(this.$('plane-offset').value)||0);
    if (this.drawnProfile) {
      const {points, radius} = profileDrawing(this.drawnProfile);
      const outline = radius ? Array.from({length:64}, (_, i) => {
        const angle = i * Math.PI / 32;
        return [points[0][0] + radius * Math.cos(angle), points[0][1] + radius * Math.sin(angle)];
      }) : points;
      return buildSketchProfile('custom', {points:outline, plane:this.drawnProfile.plane,
        planeOffset:Number(this.$('plane-offset').value) || 0});
    }
    if (kind === 'free-polygon') throw Error('Draw and close the polygon before creating a solid.');
    const a = Number(this.$('sk-a').value) || 40;
    const b = Number(this.$('sk-b').value) || 28;
    return buildSketchProfile(kind, {
      width: a,
      height: b,
      radius: a,
      sides: b,
      offsetU: Number(this.$('sk-u').value) || 0,
      offsetV: Number(this.$('sk-v').value) || 0,
      rotationDeg: Number(this.$('sk-rot').value) || 0,
      scale: Number(this.$('sk-scale').value) || 1,
      plane: this.$('plane').value,
      planeOffset: Number(this.$('plane-offset').value) || 0,
    });
  }

  previewSketch() {
    try {
      const sk = this.currentSketch();
      this.planes.setActive(sk.plane, sk.planeOffset);
      this.planes.showSketchPreview(sk);
      this.syncPreviewVisibility();
    } catch (e) {
      this.notice(e.message, true);
    }
  }

  runExtrude() {
    try {
      if (this.drawing) throw Error('Complete the viewport profile first.');
      const sk = this.currentSketch();
      const depth = Number(this.$('ext-depth').value);
      const symmetric = this.$('ext-sym').checked;
      const partDef = extrudeSketch(sk, { depth, symmetric });
      const added = appendPartsToScene(this.scene, [partDef]);
      this.planes.showSketchPreview(null);
      this.syncPreviewVisibility();
      this.onSceneChanged(partDef.name);
      if (added[0]) this.selectPart(added[0]);
      this.notice('Extrusion added.');
    } catch (e) {
      this.notice(e.message, true);
    }
  }

  runRevolve() {
    try {
      if (this.drawing) throw Error('Complete the viewport profile first.');
      const sk = this.currentSketch();
      const angleDeg = Number(this.$('rev-angle').value);
      const radialOffset = Number(this.$('rev-offset').value);
      const partDef = revolveSketch(sk, { angleDeg, radialOffset });
      const added = appendPartsToScene(this.scene, [partDef]);
      this.planes.showSketchPreview(null);
      this.syncPreviewVisibility();
      this.onSceneChanged(partDef.name);
      if (added[0]) this.selectPart(added[0]);
      this.notice('Revolved part added.');
    } catch (e) {
      this.notice(e.message, true);
    }
  }

  syncPrimDefaults() {
    const kind = this.$('prim-kind').value;
    const presets = {
      box: [40, 30, 15],
      cylinder: [12, 12, 30],
      tube: [8, 4, 20],
      plate: [90, 60, 4],
      gear: [18, 2, 8],
      tray: [80, 60, 18],
      cone: [15, 4, 28],
      sphere: [15, 15, 15],
      torus: [18, 4, 4],
    };
    const [a, b, c] = presets[kind] || [40, 30, 15];
    this.$('dim-a').value = a;
    this.$('dim-b').value = b;
    this.$('dim-c').value = c;
  }

  syncSelection() {
    const part = this.getSelected();
    const label = this.$('sel-label');
    if (this.activeTab === 'transform') {
      const picker = this.$('selected-part');
      const choices = this.scene.parts.map((item,index) => [String(index),item.name]);
      const signature = JSON.stringify(choices);
      if (picker.dataset.parts !== signature) {
        picker.replaceChildren(new Option('Choose a component',''),...choices.map(([value,name])=>new Option(name,value)));
        picker.dataset.parts = signature;
      }
      picker.value = part ? String(this.scene.parts.indexOf(part)) : '';
      this.$('rename-row').hidden = !part || !this.canRename?.();
      this.$('part-name').value = part?.name ?? '';
    }
    for (const key of ['move-handle','rotate-handle','apply-xform','duplicate-part','delete-part']) this.$(key).disabled = !part;
    if (!part) {
      for (const key of ['tx','ty','tz','rx','ry','rz']) this.$(key).value = '';
      label.textContent = 'Select a component in the viewport or tree to move, rotate or duplicate.';
      return;
    }
    label.textContent = `Selected: ${part.name}`;
    this.$('tx').value = Number(part.mesh.position.x.toFixed(3));
    this.$('ty').value = Number(part.mesh.position.y.toFixed(3));
    this.$('tz').value = Number(part.mesh.position.z.toFixed(3));
    this.$('rx').value = Number(THREE.MathUtils.radToDeg(part.mesh.rotation.x).toFixed(2));
    this.$('ry').value = Number(THREE.MathUtils.radToDeg(part.mesh.rotation.y).toFixed(2));
    this.$('rz').value = Number(THREE.MathUtils.radToDeg(part.mesh.rotation.z).toFixed(2));
  }

  addPrimitive() {
    try {
      const kind = this.$('prim-kind').value;
      const a = Number(this.$('dim-a').value);
      const b = Number(this.$('dim-b').value);
      const c = Number(this.$('dim-c').value);
      const z = Number(this.$('dim-z').value) || 0;
      const params = { origin: [0, 0, z] };
      if (kind === 'box') Object.assign(params, { width: a, depth: b, height: c });
      else if (kind === 'cylinder') Object.assign(params, { radius: a, height: c });
      else if (kind === 'sphere') Object.assign(params, { radius: a });
      else if (kind === 'cone') Object.assign(params, { bottomRadius: a, topRadius: b, height: c });
      else if (kind === 'torus') Object.assign(params, { majorRadius: a, tubeRadius: b });
      else if (kind === 'tube') Object.assign(params, { outerRadius: a, innerRadius: b, height: c });
      else if (kind === 'gear') Object.assign(params, { teeth: a, moduleMm: b, faceWidth: c });
      else if (kind === 'tray') Object.assign(params, { innerWidth: a, innerDepth: b, wallHeight: c });
      else if (kind === 'plate') Object.assign(params, { width: a, depth: b, thickness: c });

      const partDef = createParametricPart(kind, params);
      const added = appendPartsToScene(this.scene, [partDef]);
      this.onSceneChanged(`Added ${partDef.name}`);
      if (added[0]) this.selectPart(added[0]);
      this.notice(`Added ${partDef.name} to assembly.`);
    } catch (e) {
      this.notice(e.message, true);
    }
  }

  async importCadIntoAssembly(file) {
    try {
      this.notice(`Decoding ${file.name} into assembly…`);
      const { meshes } = await this.importer.decodeFileToMeshes(file);
      const base = file.name.replace(/\.[^.]+$/, '');
      const defs = meshes.map((m, i) => ({
        ...m,
        objectId: `${base}-${Date.now().toString(36)}-${i}`,
        name: meshes.length === 1 ? base : `${base} · ${m.name}`,
      }));
      appendPartsToScene(this.scene, defs);
      this.onSceneChanged(`Added ${defs.length} part(s) from ${file.name}`);
      this.notice(`Added ${defs.length} component(s) from ${file.name} to assembly.`);
    } catch (e) {
      this.notice(e.message, true);
    }
  }

  pcbOptions() {
    return {
      solderMask: this.$('pcb-mask').value || 'green',
      offset: [
        Number(this.$('pcb-x').value) || 0,
        Number(this.$('pcb-y').value) || 0,
        Number(this.$('pcb-z').value) || 0,
      ],
      yawDeg: Number(this.$('pcb-yaw').value) || 0,
    };
  }

  async importLocalPcb(file) {
    try {
      const text = await file.text();
      const board = parseKicadPcb(text, file.name);
      // Center PCB around XY=0 before applying user offset
      const outer = board.outlines[0]?.outer || [[0, 0]];
      const xs = outer.map(p => p[0]), ys = outer.map(p => p[1]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      const opts = this.pcbOptions();
      opts.offset = [opts.offset[0] - cx, opts.offset[1] - cy, opts.offset[2]];
      opts.prefix = `pcb-${Date.now().toString(36)}`;
      const parts = buildPcbSceneParts(board, opts);
      this.lastBoard = { board, center: [cx, cy], offset: this.pcbOptions().offset };
      appendPartsToScene(this.scene, parts);
      this.$('ecad-status').textContent = `Loaded ${file.name}: ${board.components.length} footprints, ${board.drills.length} drills, ${board.thickness} mm thick.`;
      this.onSceneChanged(`PCB · ${file.name}`);
      this.notice(`Added KiCad PCB ${file.name} (${parts.length} solids) to assembly.`);
    } catch (e) {
      this.$('ecad-status').textContent = e.message;
      this.notice(e.message, true);
    }
  }

  async importGithubPcb() {
    const url = this.$('github-url').value.trim();
    const boardPath = this.$('github-path').value.trim();
    if (!url) { this.notice('Enter a GitHub repository or .kicad_pcb URL.', true); return; }
    const status = this.$('ecad-status');
    status.textContent = 'Fetching KiCad PCB from GitHub…';
    try {
      const result = await fetchGithubKicadPcb(url, { boardPath });
      const board = result.board;
      const outer = board.outlines[0]?.outer || [[0, 0]];
      const xs = outer.map(p => p[0]), ys = outer.map(p => p[1]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      const opts = this.pcbOptions();
      opts.offset = [opts.offset[0] - cx, opts.offset[1] - cy, opts.offset[2]];
      opts.prefix = `gh-pcb-${Date.now().toString(36)}`;
      const parts = buildPcbSceneParts(board, opts);
      this.lastBoard = { board, center: [cx, cy], offset: this.pcbOptions().offset };
      appendPartsToScene(this.scene, parts);
      const shortSha = result.commitSha.slice(0, 7);
      status.textContent = `Pinned ${result.owner}/${result.repo}@${shortSha} (${result.boardPath}): ${board.components.length} footprints, ${board.drills.length} drills.`;
      this.onSceneChanged(`${result.repo} · ${result.boardPath}`);
      this.notice(`Imported ${result.boardPath} from GitHub (${parts.length} solids).`);
    } catch (e) {
      status.textContent = e.message;
      this.notice(e.message, true);
    }
  }

  generateMatchingEnclosure() {
    if (!this.scene.parts.length) {
      this.notice('Import a PCB or add parts first to generate a matching enclosure.', true);
      return;
    }
    const box = new THREE.Box3();
    for (const part of this.scene.parts) {
      if (part.mesh.visible) box.union(new THREE.Box3().setFromObject(part.mesh));
    }
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const clearance = 2.0;
    const wall = 2.5;
    const innerWidth = Math.ceil(size.x + clearance * 2);
    const innerDepth = Math.ceil(size.y + clearance * 2);
    const wallHeight = Math.max(12, Math.ceil(size.z + clearance + 4));
    const baseZ = box.min.z + this.scene.origin[2] - 3.0;
    const cxWorld = center.x + this.scene.origin[0];
    const cyWorld = center.y + this.scene.origin[1];

    const created = [];
    created.push(createParametricPart('tray', {
      id: 'enclosure-tray',
      name: 'Enclosure Tray',
      innerWidth,
      innerDepth,
      wallHeight,
      wallThickness: wall,
      floorThickness: wall,
      origin: [cxWorld, cyWorld, baseZ],
    }));

    const cutouts = [];
    if (this.lastBoard?.board) {
      const { board, center: [bcx, bcy], offset: [ox, oy, oz] } = this.lastBoard;
      const standoffHeight = Math.max(1.5, oz - board.thickness - baseZ);
      for (const comp of board.components || []) {
        const ref = String(comp.ref || '').toUpperCase();
        const fp = String(comp.footprint || '').toLowerCase();
        const rx = comp.xy[0] - bcx + ox;
        const ry = comp.xy[1] - bcy + oy;
        if (/^(D|LED)\d*/.test(ref) || fp.includes('led')) {
          cutouts.push({ label: `${ref} (${comp.value || 'LED'})`, kind: 'circle', x: rx - cxWorld, y: ry - cyWorld, radius: 2.8 });
        } else if (/^TP\d*/.test(ref) || fp.includes('testpoint')) {
          cutouts.push({ label: `${ref} (${comp.value || 'TP'})`, kind: 'circle', x: rx - cxWorld, y: ry - cyWorld, radius: 1.7 });
        } else if (/^(H|MH)\d*/.test(ref) || fp.includes('mountinghole')) {
          cutouts.push({ label: `${ref} screw`, kind: 'circle', x: rx - cxWorld, y: ry - cyWorld, radius: 1.25 });
          created.push(createParametricPart('tube', {
            id: `standoff-${ref.toLowerCase()}`,
            name: `Standoff ${ref}`,
            outerRadius: 2.6,
            innerRadius: 1.1,
            height: standoffHeight,
            origin: [rx, ry, baseZ],
            color: [0.50, 0.54, 0.60],
          }));
        }
      }
    }

    created.push(createParametricPart('lid', {
      id: 'enclosure-lid',
      name: cutouts.length ? `Enclosure Lid (${cutouts.length} cutouts)` : 'Enclosure Lid',
      innerWidth,
      innerDepth,
      wallThickness: wall,
      lidThickness: 2.2,
      cutouts,
      origin: [cxWorld, cyWorld, baseZ + wallHeight + 0.1],
    }));

    appendPartsToScene(this.scene, created);
    this.onSceneChanged('Generated fitted enclosure & indicator lid');
    this.notice(`Generated ${innerWidth}×${innerDepth} mm box + lid with ${cutouts.length} cutout(s).`);
  }

  applyTransform() {
    const part = this.getSelected();
    if (!part) { this.notice('Select a component first.', true); return; }
    const position = new THREE.Vector3(...['tx','ty','tz'].map(key => Number(this.$(key).value)));
    const rotation = new THREE.Euler(...['rx','ry','rz'].map(key => THREE.MathUtils.degToRad(Number(this.$(key).value))));
    if (!this.onPlacement(part, position, new THREE.Quaternion().setFromEuler(rotation))) return;
    this.notice(`Updated placement for ${part.name}.`);
  }

  duplicateSelected() {
    const part = this.getSelected();
    if (!part) { this.notice('Select a component to duplicate.', true); return; }
    const pos = Float32Array.from(part.geometry.attributes.position.array);
    const idx = Uint32Array.from(part.geometry.index.array);
    const copyDef = {
      objectId: `${part.objectId || 'part'}-copy-${Date.now().toString(36)}`,
      name: `${part.name} (Copy)`,
      materialOverride: part.materialOverride && {...part.materialOverride},
      color: [part.color.r, part.color.g, part.color.b],
      positions: pos.map((v, i) => v + this.scene.origin[i % 3]),
      index: idx,
      stats: { ...part.stats, min: part.stats.min.map((v, a) => v + this.scene.origin[a]), max: part.stats.max.map((v, a) => v + this.scene.origin[a]) },
    };
    const [added] = appendPartsToScene(this.scene, [copyDef]);
    added.mesh.position.copy(part.mesh.position);
    added.mesh.position.x += 15;
    added.mesh.quaternion.copy(part.mesh.quaternion);
    this.scene.box.setFromObject(this.scene.root);
    this.scene.box.getCenter(this.scene.center);
    this.scene.box.getSize(this.scene.size);
    this.scene.radius = Math.max(this.scene.size.length() / 2, 1e-4);
    this.scene.updateDepth();
    this.onSceneChanged(`Duplicated ${part.name}`);
    if (added) this.selectPart(added);
  }

  deleteSelected() {
    const part = this.getSelected();
    if (!part) { this.notice('Select a component to remove.', true); return; }
    const name = part.name;
    this.selectPart(null);
    removePartFromScene(this.scene, part);
    this.onSceneChanged(`Removed ${name}`);
    this.syncSelection();
    this.notice(`Removed ${name}.`);
  }

  runInterferenceCheck() {
    const res = checkAssemblyInterferences(this.scene);
    const out = this.$('check-status');
    if (res.interferences.length) {
      const top = res.interferences.slice(0, 3).map(i => `${i.a} ↔ ${i.b} (${i.overlapMm3} mm³)`).join('; ');
      out.textContent = `${res.interferences.length} interference(s) across ${res.checkedPairs} pairs: ${top}`;
      this.notice(`Found ${res.interferences.length} assembly interference(s).`, true);
    } else {
      const gapText = res.minPositive ? `Min clearance: ${res.minPositive.distanceMm} mm (${res.minPositive.a} ↔ ${res.minPositive.b}).` : 'No part pairs.';
      out.textContent = `0 interferences across ${res.checkedPairs} pairs. ${gapText}`;
      this.notice(`Assembly clear: 0 interferences. ${gapText}`);
    }
  }
}
