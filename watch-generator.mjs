import * as THREE from 'three';
import {meshStats} from './geometry.mjs';
import {buildSpurGearGeometry, createParametricPart} from './assembly-studio.mjs';

function buffersFrom(geom) {
  const g = geom.index ? geom.toNonIndexed() : geom;
  const positions = Float32Array.from(g.attributes.position.array);
  const count = positions.length / 3;
  const index = new Uint32Array(count);
  for (let i = 0; i < count; i++) index[i] = i;
  if (g !== geom) g.dispose();
  geom.dispose();
  return { positions, index };
}

function makePart(id, name, geom, color, group = 'movement') {
  const { positions, index } = buffersFrom(geom);
  return {
    objectId: id,
    name,
    group,
    color,
    positions,
    index,
    stats: { ...meshStats(positions, index), exact: false },
  };
}

function circlePoints(radius, segs = 48, cx = 0, cy = 0, ccw = true) {
  const pts = [];
  for (let i = 0; i < segs; i++) {
    const a = (ccw ? 1 : -1) * (i / segs) * Math.PI * 2;
    pts.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
  }
  return pts;
}

function addHole(shape, pts) {
  const path = new THREE.Path();
  pts.forEach(([x, y], i) => (i === 0 ? path.moveTo(x, y) : path.lineTo(x, y)));
  path.closePath();
  shape.holes.push(path);
}

function buildRingGeometry(outerR, innerR, height, z0 = 0, segs = 64, holes = []) {
  const shape = new THREE.Shape();
  circlePoints(outerR, segs, 0, 0, true).forEach(([x, y], i) => (i === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y)));
  shape.closePath();
  if (innerR > 0.2) addHole(shape, circlePoints(innerR, segs, 0, 0, false));
  for (const h of holes) addHole(shape, circlePoints(h.r, 20, h.x, h.y, false));
  const geom = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, curveSegments: 1 });
  geom.translate(0, 0, z0);
  return geom;
}

/**
 * Single power source: true Archimedean spiral mainspring ribbon (watertight extruded closed ribbon).
 */
export function buildSpiralMainspringGeometry({
  innerRadius = 2.0,
  outerRadius = 6.8,
  turns = 3.25,
  ribbonThickness = 0.65,
  height = 2.4,
  segmentsPerTurn = 40,
} = {}) {
  const totalSegs = Math.round(turns * segmentsPerTurn);
  const outerPts = [];
  const innerPts = [];
  for (let i = 0; i <= totalSegs; i++) {
    const u = i / totalSegs;
    const theta = u * turns * Math.PI * 2;
    const rCenter = innerRadius + (outerRadius - innerRadius) * u;
    const rOut = rCenter + ribbonThickness * 0.5;
    const rIn = Math.max(0.5, rCenter - ribbonThickness * 0.5);
    outerPts.push([rOut * Math.cos(theta), rOut * Math.sin(theta)]);
    innerPts.push([rIn * Math.cos(theta), rIn * Math.sin(theta)]);
  }
  const contour = [...outerPts, ...innerPts.reverse()];
  const shape = new THREE.Shape();
  contour.forEach(([x, y], i) => (i === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y)));
  shape.closePath();
  return new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, curveSegments: 1 });
}

function buildWatchCaseWithLugs({ outerR = 22.0, innerR = 19.5, height = 10.0, lugWidth = 20.0 } = {}) {
  // Smooth outer profile combining the 44 mm circular case with 4 integrated 20 mm strap lugs
  const shape = new THREE.Shape();
  const halfStrap = lugWidth / 2;       // 10 mm
  const lugOuterX = halfStrap + 3.2;    // 13.2 mm (3.2 mm thick lug horns)
  const lugTipY = outerR + 4.8;         // 26.8 mm from center (53.6 mm lug-to-lug)

  const lugAngle = Math.asin(lugOuterX / outerR); // angle on circle where lug meets case
  const pts = [];

  // Top-right lug -> right case arc -> bottom-right lug -> bottom-left lug -> left case arc -> top-left lug
  pts.push([halfStrap, outerR - 0.5]);
  pts.push([halfStrap, lugTipY]);
  pts.push([lugOuterX, lugTipY]);
  pts.push([lugOuterX, Math.sqrt(outerR * outerR - lugOuterX * lugOuterX)]);

  // Right circular arc from (pi/2 - lugAngle) down to (-pi/2 + lugAngle)
  const aStartR = Math.PI / 2 - lugAngle;
  const aEndR = -Math.PI / 2 + lugAngle;
  for (let i = 1; i < 24; i++) {
    const a = aStartR + (aEndR - aStartR) * (i / 24);
    pts.push([outerR * Math.cos(a), outerR * Math.sin(a)]);
  }

  // Bottom-right lug
  pts.push([lugOuterX, -Math.sqrt(outerR * outerR - lugOuterX * lugOuterX)]);
  pts.push([lugOuterX, -lugTipY]);
  pts.push([halfStrap, -lugTipY]);
  pts.push([halfStrap, -(outerR - 0.5)]);

  // Bottom notch between lugs
  pts.push([-halfStrap, -(outerR - 0.5)]);
  pts.push([-halfStrap, -lugTipY]);
  pts.push([-lugOuterX, -lugTipY]);
  pts.push([-lugOuterX, -Math.sqrt(outerR * outerR - lugOuterX * lugOuterX)]);

  // Left circular arc from (-pi/2 - lugAngle) down to (-3*pi/2 + lugAngle)
  const aStartL = -Math.PI / 2 - lugAngle;
  const aEndL = -1.5 * Math.PI + lugAngle;
  for (let i = 1; i < 24; i++) {
    const a = aStartL + (aEndL - aStartL) * (i / 24);
    pts.push([outerR * Math.cos(a), outerR * Math.sin(a)]);
  }

  // Top-left lug
  pts.push([-lugOuterX, Math.sqrt(outerR * outerR - lugOuterX * lugOuterX)]);
  pts.push([-lugOuterX, lugTipY]);
  pts.push([-halfStrap, lugTipY]);
  pts.push([-halfStrap, outerR - 0.5]);

  pts.forEach(([x, y], i) => (i === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y)));
  shape.closePath();

  // Inner movement cavity
  addHole(shape, circlePoints(innerR, 64, 0, 0, false));
  return new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, curveSegments: 1 });
}

function buildHandGeometry(length, width, thickness, tail = 4.0) {
  const shape = new THREE.Shape();
  shape.moveTo(-tail, -width * 0.45);
  shape.lineTo(length * 0.82, -width * 0.35);
  shape.lineTo(length, 0);
  shape.lineTo(length * 0.82, width * 0.35);
  shape.lineTo(-tail, width * 0.45);
  shape.closePath();
  return new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, curveSegments: 1 });
}

function buildBalanceWheelGeometry(outerR = 6.2, rimWidth = 1.1, height = 1.4) {
  const shape = new THREE.Shape();
  circlePoints(outerR, 40, 0, 0, true).forEach(([x, y], i) => (i === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y)));
  shape.closePath();
  // 3 sector cutouts to form a 3-spoke spoked balance wheel
  const innerR = outerR - rimWidth;
  const hubR = 1.6;
  for (let s = 0; s < 3; s++) {
    const a0 = (s * 2 * Math.PI) / 3 + 0.22;
    const a1 = ((s + 1) * 2 * Math.PI) / 3 - 0.22;
    const holePts = [];
    for (let i = 0; i <= 10; i++) {
      const a = a1 - (a1 - a0) * (i / 10);
      holePts.push([innerR * Math.cos(a), innerR * Math.sin(a)]);
    }
    for (let i = 0; i <= 6; i++) {
      const a = a0 + (a1 - a0) * (i / 6);
      holePts.push([hubR * Math.cos(a), hubR * Math.sin(a)]);
    }
    addHole(shape, holePts);
  }
  addHole(shape, circlePoints(0.65, 16, 0, 0, false));
  return new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, curveSegments: 1 });
}

/**
 * Build the complete printable/millable mechanical analog wristwatch with a single spiral mainspring.
 * Module m = 0.55 mm across the going train and 12:1 motion work.
 */
export function buildMechanicalWatch() {
  const m = 0.55; // Printable on SLA/0.25mm FDM and millable with 0.5-0.6mm endmill
  // Exact gear train layout (all center distances mathematically meshed!):
  // 1) Mainspring Barrel (28T) <-> Center Pinion (10T): d = 0.55*(28+10)/2 = 10.45 mm
  const barrelXY = [-7.40, -7.38]; // hypot = 10.451 mm
  // 2) Center Wheel (24T) <-> Third Pinion (8T): d = 0.55*(24+8)/2 = 8.80 mm
  const thirdXY = [8.80, 0.00];
  // 3) Third Wheel (22T) <-> Escape Pinion (8T): d = 0.55*(22+8)/2 = 8.25 mm
  const escapeXY = [5.80, 7.68];   // hypot from thirdXY = 8.245 mm
  // 4) Balance Wheel & Hairspring (oscillating escapement regulator)
  const balanceXY = [-4.20, 9.80];
  // 5) 12:1 Motion Work (Dial side): Cannon Pinion (10T) -> Minute Wheel (30T) [3:1] -> Minute Pinion (8T) -> Hour Wheel (32T) [4:1]
  // Exact center distance for both pairs: 0.55*(10+30)/2 = 11.00 mm AND 0.55*(8+32)/2 = 11.00 mm!
  const motionWorkXY = [0.00, 11.00];

  const parts = [];

  // --- CASE & STRUCTURE ---
  // 1. Caseback (z = -2.0 .. 0.0)
  const screwHoles = [
    { x: 16.5, y: 11.5, r: 1.05 }, { x: -16.5, y: 11.5, r: 1.05 },
    { x: 16.5, y: -11.5, r: 1.05 }, { x: -16.5, y: -11.5, r: 1.05 },
  ];
  parts.push(makePart('watch-caseback', 'Watch Caseback (44mm)', buildRingGeometry(21.5, 0, 2.0, -2.0, 64, screwHoles), [0.58, 0.62, 0.68], 'case'));

  // 2. Main Case Body with 20mm Strap Lugs (z = 0.0 .. 10.2)
  const caseGeom = buildWatchCaseWithLugs({ outerR: 22.0, innerR: 19.5, height: 10.2, lugWidth: 20.0 });
  parts.push(makePart('watch-case', 'Watch Case & 20mm Lugs', caseGeom, [0.64, 0.68, 0.74], 'case'));

  // 3. Top Bezel Ring (z = 10.2 .. 12.2)
  parts.push(makePart('watch-bezel', 'Top Bezel Ring (36mm Aperture)', buildRingGeometry(22.0, 18.0, 2.0, 10.2, 64), [0.72, 0.76, 0.80], 'case'));

  // 4. Winding Crown at 3 o'clock (x = +23.8, y = 0, z = 5.0)
  const crownGeom = new THREE.CylinderGeometry(3.2, 3.2, 3.4, 24);
  crownGeom.rotateZ(Math.PI / 2);
  crownGeom.translate(23.7, 0, 5.0);
  parts.push(makePart('watch-crown', 'Winding Crown (3 o\'clock)', crownGeom, [0.80, 0.66, 0.34], 'case'));

  // 5. Mainplate with precision pivot bores (z = 0.2 .. 2.0)
  const pivotBores = [
    { x: 0, y: 0, r: 1.1 },
    { x: barrelXY[0], y: barrelXY[1], r: 1.3 },
    { x: thirdXY[0], y: thirdXY[1], r: 0.9 },
    { x: escapeXY[0], y: escapeXY[1], r: 0.9 },
    { x: balanceXY[0], y: balanceXY[1], r: 0.9 },
    { x: motionWorkXY[0], y: motionWorkXY[1], r: 0.9 },
  ];
  parts.push(makePart('watch-mainplate', 'Movement Mainplate (38.8mm)', buildRingGeometry(19.4, 0, 1.8, 0.2, 64, pivotBores), [0.76, 0.68, 0.44], 'plate'));

  // --- SINGLE POWER SOURCE: SPIRAL MAINSPRING & BARREL ---
  // 6. Spiral Mainspring (single power source!) inside the barrel cavity (z = 2.4 .. 4.8)
  const springGeom = buildSpiralMainspringGeometry({ innerRadius: 1.8, outerRadius: 6.2, turns: 3.25, ribbonThickness: 0.62, height: 2.4 });
  springGeom.translate(barrelXY[0], barrelXY[1], 2.4);
  parts.push(makePart('watch-mainspring', 'Spiral Mainspring (Single Power Source)', springGeom, [0.22, 0.46, 0.78], 'mainspring'));

  // 7. Mainspring Barrel Gear (28T, m=0.55, z = 2.2 .. 4.0)
  const barrelGear = buildSpurGearGeometry({ moduleMm: m, teeth: 28, faceWidth: 1.8, boreRadius: 6.6 });
  barrelGear.translate(barrelXY[0], barrelXY[1], 2.2);
  parts.push(makePart('watch-barrel-gear', 'Mainspring Barrel Gear (28T)', barrelGear, [0.82, 0.66, 0.30], 'barrel'));

  // --- GOING TRAIN ---
  // 8. Center Pinion (10T, meshes with Barrel 28T, z = 2.2 .. 4.0)
  const centerPinion = buildSpurGearGeometry({ moduleMm: m, teeth: 10, faceWidth: 1.8, boreRadius: 1.0 });
  centerPinion.translate(0, 0, 2.2);
  parts.push(makePart('watch-center-pinion', 'Center Pinion (10T)', centerPinion, [0.74, 0.76, 0.80], 'gears'));

  // 9. Center Wheel (24T, drives Third Pinion, z = 4.2 .. 5.6)
  const centerWheel = buildSpurGearGeometry({ moduleMm: m, teeth: 24, faceWidth: 1.4, boreRadius: 1.0 });
  centerWheel.translate(0, 0, 4.2);
  parts.push(makePart('watch-center-wheel', 'Center Wheel (24T)', centerWheel, [0.84, 0.68, 0.34], 'gears'));

  // 10. Third Pinion (8T, z = 4.2 .. 5.6) + Third Wheel (22T, z = 5.8 .. 7.0)
  const thirdPinion = buildSpurGearGeometry({ moduleMm: m, teeth: 8, faceWidth: 1.4, boreRadius: 0.8 });
  thirdPinion.translate(thirdXY[0], thirdXY[1], 4.2);
  parts.push(makePart('watch-third-pinion', 'Third Pinion (8T)', thirdPinion, [0.72, 0.74, 0.78], 'gears'));

  const thirdWheel = buildSpurGearGeometry({ moduleMm: m, teeth: 22, faceWidth: 1.2, boreRadius: 0.8 });
  thirdWheel.translate(thirdXY[0], thirdXY[1], 5.8);
  parts.push(makePart('watch-third-wheel', 'Third Wheel (22T)', thirdWheel, [0.80, 0.64, 0.30], 'gears'));

  // 11. Escape Pinion (8T, z = 5.8 .. 7.0) + Escape Wheel (15T, z = 2.4 .. 3.8)
  const escapePinion = buildSpurGearGeometry({ moduleMm: m, teeth: 8, faceWidth: 1.2, boreRadius: 0.75 });
  escapePinion.translate(escapeXY[0], escapeXY[1], 5.8);
  parts.push(makePart('watch-escape-pinion', 'Escape Pinion (8T)', escapePinion, [0.72, 0.74, 0.78], 'gears'));

  const escapeWheel = buildSpurGearGeometry({ moduleMm: m, teeth: 15, faceWidth: 1.4, boreRadius: 0.75 });
  escapeWheel.translate(escapeXY[0], escapeXY[1], 2.4);
  parts.push(makePart('watch-escape-wheel', 'Escape Wheel (15T)', escapeWheel, [0.86, 0.42, 0.28], 'gears'));

  // 12. Balance Wheel (3-spoke oscillating regulator, z = 5.6 .. 7.0)
  const balanceGeom = buildBalanceWheelGeometry(6.0, 1.1, 1.4);
  balanceGeom.translate(balanceXY[0], balanceXY[1], 5.6);
  parts.push(makePart('watch-balance-wheel', 'Balance Wheel (3-Spoke Regulator)', balanceGeom, [0.88, 0.72, 0.32], 'gears'));

  // --- 12:1 MOTION WORK (HOUR & MINUTE HANDS) ---
  // 13. Cannon Pinion (10T, z = 5.8 .. 7.0) -> Minute Reduction Wheel (30T, z = 5.8 .. 7.0)
  const cannonPinion = buildSpurGearGeometry({ moduleMm: m, teeth: 10, faceWidth: 1.2, boreRadius: 1.0 });
  cannonPinion.translate(0, 0, 5.8);
  parts.push(makePart('watch-cannon-pinion', 'Cannon Pinion (10T)', cannonPinion, [0.70, 0.74, 0.80], 'motion-work'));

  const minRedWheel = buildSpurGearGeometry({ moduleMm: m, teeth: 30, faceWidth: 1.2, boreRadius: 0.8 });
  minRedWheel.translate(motionWorkXY[0], motionWorkXY[1], 5.8);
  parts.push(makePart('watch-minute-reduction-wheel', 'Minute Reduction Wheel (30T)', minRedWheel, [0.78, 0.64, 0.34], 'motion-work'));

  // 14. Minute Reduction Pinion (8T, z = 7.2 .. 8.3) -> Hour Wheel (32T, z = 7.2 .. 8.3)
  const minRedPinion = buildSpurGearGeometry({ moduleMm: m, teeth: 8, faceWidth: 1.1, boreRadius: 0.8 });
  minRedPinion.translate(motionWorkXY[0], motionWorkXY[1], 7.2);
  parts.push(makePart('watch-minute-reduction-pinion', 'Minute Reduction Pinion (8T)', minRedPinion, [0.70, 0.74, 0.80], 'motion-work'));

  const hourWheel = buildSpurGearGeometry({ moduleMm: m, teeth: 32, faceWidth: 1.1, boreRadius: 1.5 });
  hourWheel.translate(0, 0, 7.2);
  parts.push(makePart('watch-hour-wheel', 'Hour Wheel (32T · 12:1)', hourWheel, [0.82, 0.68, 0.36], 'motion-work'));

  // --- SKELETON DIAL & ANALOG HANDS ---
  // 15. Open-Heart Skeleton Chapter Ring Dial (z = 8.5 .. 9.2)
  parts.push(makePart('watch-dial', 'Skeleton Chapter Ring Dial', buildRingGeometry(18.6, 13.8, 0.7, 8.5, 64), [0.14, 0.17, 0.22], 'dial'));

  // 16. Hour Hand (z = 9.3 .. 9.8, initially pointing to 10 o'clock)
  const hourHand = buildHandGeometry(11.0, 2.2, 0.5, 3.0);
  hourHand.rotateZ(150 * Math.PI / 180);
  hourHand.translate(0, 0, 9.3);
  parts.push(makePart('watch-hour-hand', 'Hour Hand', hourHand, [0.92, 0.94, 0.96], 'dial'));

  // 17. Minute Hand (z = 9.9 .. 10.4, initially pointing to 2 o'clock)
  const minuteHand = buildHandGeometry(16.0, 1.6, 0.5, 3.5);
  minuteHand.rotateZ(30 * Math.PI / 180);
  minuteHand.translate(0, 0, 9.9);
  parts.push(makePart('watch-minute-hand', 'Minute Hand', minuteHand, [0.95, 0.96, 0.98], 'dial'));

  // 18. Seconds Hand (z = 10.5 .. 10.9, crimson sweep hand)
  const secHand = buildHandGeometry(16.8, 0.85, 0.4, 4.5);
  secHand.rotateZ(-60 * Math.PI / 180);
  secHand.translate(0, 0, 10.5);
  parts.push(makePart('watch-seconds-hand', 'Seconds Sweep Hand', secHand, [0.88, 0.22, 0.24], 'dial'));

  const gearSpec = {
    moduleMm: m,
    caseOuterDiameterMm: 44.0,
    lugWidthMm: 20.0,
    lugToLugMm: 53.6,
    totalThicknessMm: 14.2,
    powerSource: 'Single Archimedean Spiral Mainspring (3.25 turns, 0.62 mm × 2.4 mm ribbon)',
    train: [
      { stage: 'Barrel -> Center Pinion', zDriver: 28, zDriven: 10, ratio: '2.80:1', centerDistanceMm: 10.45 },
      { stage: 'Center Wheel -> Third Pinion', zDriver: 24, zDriven: 8, ratio: '3.00:1', centerDistanceMm: 8.80 },
      { stage: 'Third Wheel -> Escape Pinion', zDriver: 22, zDriven: 8, ratio: '2.75:1', centerDistanceMm: 8.25 },
      { stage: 'Motion Work (Cannon -> Minute -> Hour)', zDriver: '10->30, 8->32', zDriven: '12:1 exact', ratio: '1:12', centerDistanceMm: 11.00 },
    ],
  };

  // Interactive coupled kinematic joints for live simulation!
  const operations = [
    { op: 'joint', id: 'watch-barrel-gear', kind: 'revolute', parent: 'watch-mainplate', origin: [barrelXY[0], barrelXY[1], 3.1], axis: [0, 0, 1], min: -360, max: 360, driver: 'motor', motorSpeed: 12 },
    { op: 'joint', id: 'watch-center-wheel', kind: 'revolute', parent: 'watch-mainplate', origin: [0, 0, 4.9], axis: [0, 0, 1], min: -360, max: 360, coupledTo: 'watch-barrel-gear', ratio: -(28 / 10) },
    { op: 'joint', id: 'watch-minute-hand', kind: 'revolute', parent: 'watch-mainplate', origin: [0, 0, 10.1], axis: [0, 0, 1], min: -360, max: 360, coupledTo: 'watch-barrel-gear', ratio: -(28 / 10) },
    { op: 'joint', id: 'watch-hour-hand', kind: 'revolute', parent: 'watch-mainplate', origin: [0, 0, 9.5], axis: [0, 0, 1], min: -360, max: 360, coupledTo: 'watch-minute-hand', ratio: 1 / 12 },
    { op: 'joint', id: 'watch-third-wheel', kind: 'revolute', parent: 'watch-mainplate', origin: [thirdXY[0], thirdXY[1], 6.4], axis: [0, 0, 1], min: -360, max: 360, coupledTo: 'watch-center-wheel', ratio: -(24 / 8) },
    { op: 'joint', id: 'watch-escape-wheel', kind: 'revolute', parent: 'watch-mainplate', origin: [escapeXY[0], escapeXY[1], 3.1], axis: [0, 0, 1], min: -360, max: 360, coupledTo: 'watch-third-wheel', ratio: -(22 / 8) },
    { op: 'joint', id: 'watch-seconds-hand', kind: 'revolute', parent: 'watch-mainplate', origin: [0, 0, 10.7], axis: [0, 0, 1], min: -360, max: 360, driver: 'motor', motorSpeed: -60 },
    { op: 'joint', id: 'watch-balance-wheel', kind: 'revolute', parent: 'watch-mainplate', origin: [balanceXY[0], balanceXY[1], 6.3], axis: [0, 0, 1], min: -160, max: 160, driver: 'oscillate', oscAmp: 120, oscFreq: 2.0 },
  ];

  return { name: 'Mechanical Analog Wristwatch (Single Mainspring)', parts, operations, gearSpec };
}
