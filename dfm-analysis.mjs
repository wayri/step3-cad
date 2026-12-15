import * as THREE from 'three';
import {checkAssemblyInterferences} from './assembly-studio.mjs';
import {partMass} from './mass-properties.mjs';

// Integrate signed tetrahedra relative to a nearby vertex, then apply the
// component placement. Do not substitute a box midpoint for missing volume.
export function meshBalance(parts) {
  const sum = new THREE.Vector3();
  const densities = parts.map(part => partMass(part).densityKgM3);
  const weighted = densities.every(value => value !== null);
  let weight = 0;
  for (const [i, part] of parts.entries()) {
    if (part.stats?.closed === false || !(part.stats?.volume > 0)) return null;
    const pos = part.geometry.attributes.position, idx = part.geometry.index;
    const origin = new THREE.Vector3().fromBufferAttribute(pos, 0);
    const a = new THREE.Vector3(), b = a.clone(), c = a.clone(), cross = a.clone(), moment = a.clone();
    const vertex = (v,j) => v.fromBufferAttribute(pos,idx ? idx.getX(j) : j).sub(origin);
    let volume6 = 0;
    for (let j=0; j<(idx?.count ?? pos.count); j+=3) {
      vertex(a,j); vertex(b,j+1); vertex(c,j+2);
      const v = a.dot(cross.crossVectors(b,c));
      volume6 += v;
      moment.addScaledVector(a.add(b).add(c),v);
    }
    if (!Number.isFinite(volume6) || Math.abs(volume6)<1e-12) return null;
    part.mesh.updateWorldMatrix(true,false);
    const w = part.stats.volume * (weighted ? densities[i] : 1);
    sum.addScaledVector(moment.divideScalar(4*volume6).add(origin).applyMatrix4(part.mesh.matrixWorld),w);
    weight += w;
  }
  return weight ? {point:sum.divideScalar(weight), weighted} : null;
}

export const DFM_PROFILES = {
  fdm: {
    id: 'fdm',
    label: 'FDM 3D Printing',
    minWallMm: 1.0,
    maxWallMm: null,
    overhangDeg: 45,
    minDraftDeg: 0,
    envelopeMm: [250, 250, 250],
    defaultDensityKgM3: 1240, // PLA
    defaultMaterial: 'PLA (1240 kg/m³)',
  },
  sla: {
    id: 'sla',
    label: 'SLA / Resin Printing',
    minWallMm: 0.6,
    maxWallMm: null,
    overhangDeg: 35,
    minDraftDeg: 0,
    envelopeMm: [200, 125, 200],
    defaultDensityKgM3: 1180,
    defaultMaterial: 'Standard Resin (1180 kg/m³)',
  },
  cnc: {
    id: 'cnc',
    label: '3-Axis CNC Milling',
    minWallMm: 0.8,
    maxWallMm: null,
    overhangDeg: 90,
    minDraftDeg: 0,
    checkUndercuts: true,
    envelopeMm: [300, 200, 100],
    defaultDensityKgM3: 2700, // Al 6061
    defaultMaterial: 'Aluminum 6061 (2700 kg/m³)',
  },
  molding: {
    id: 'molding',
    label: 'Injection Molding',
    minWallMm: 1.0,
    maxWallMm: 4.5,
    overhangDeg: 90,
    minDraftDeg: 1.5,
    checkUndercuts: true,
    envelopeMm: [350, 250, 150],
    defaultDensityKgM3: 1050, // ABS
    defaultMaterial: 'ABS (1050 kg/m³)',
  },
  sheet: {
    id: 'sheet',
    label: 'Sheet Metal Fabrication',
    minWallMm: 0.5,
    maxWallMm: 6.0,
    overhangDeg: 90,
    minDraftDeg: 0,
    envelopeMm: [600, 400, 200],
    defaultDensityKgM3: 7850, // Steel
    defaultMaterial: 'Mild Steel (7850 kg/m³)',
  },
};

function axisVector(axisName = 'Z') {
  if (axisName === 'X') return new THREE.Vector3(1, 0, 0);
  if (axisName === 'Y') return new THREE.Vector3(0, 1, 0);
  return new THREE.Vector3(0, 0, 1);
}

function sampleWallThicknesses(part, maxSamples = 20) {
  const geom = part.geometry;
  const pos = geom.attributes.position;
  const idx = geom.index;
  const triCount = idx ? idx.count / 3 : pos.count / 3;
  if (triCount < 4) return [];

  part.mesh.updateWorldMatrix(true, false);

  const step = Math.max(1, Math.floor(triCount / maxSamples));
  const samples = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), n = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();
  raycaster.near = 5e-4;
  raycaster.far = 1e6;

  for (let t = 0; t < triCount && samples.length < maxSamples; t += step) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    a.fromBufferAttribute(pos, i0);
    b.fromBufferAttribute(pos, i1);
    c.fromBufferAttribute(pos, i2);
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    n.crossVectors(ab, ac);
    if (n.lengthSq() < 1e-12) continue;
    n.normalize();

    const centroid = a.clone().add(b).add(c).multiplyScalar(1 / 3);
    const worldStart = centroid.applyMatrix4(part.mesh.matrixWorld);
    const worldDir = n.clone().negate().transformDirection(part.mesh.matrixWorld).normalize();
    raycaster.set(worldStart, worldDir);
    const hits = [];
    const side = part.material.side;
    try {
      part.material.side = THREE.DoubleSide;
      part.mesh.raycast(raycaster, hits);
    } finally {
      part.material.side = side;
    }
    // Mesh.raycast returns triangle order, not distance order.
    let nearest = Infinity;
    for (const hit of hits) if (hit.distance >= raycaster.near) nearest = Math.min(nearest,hit.distance);
    if (Number.isFinite(nearest)) samples.push(nearest);
  }
  return samples;
}

/**
 * Run comprehensive DFM & manufacturing analysis on a single part or full scene.
 */
export function runDfmAnalysis(scene, {
  profileId = 'fdm',
  pullAxis = 'Z',
  targetPart = null,
  densityKgM3 = null,
} = {}) {
  const profile = DFM_PROFILES[profileId] || DFM_PROFILES.fdm;
  const pull = axisVector(pullAxis);
  const parts = targetPart ? [targetPart] : (scene.parts || []).filter(p => p.mesh.visible);
  if (!parts.length) throw Error('No visible parts to analyze.');

  if (scene.explosion) throw Error('Collapse the exploded view before checking the assembly.');
  if (targetPart && (!scene.parts.includes(targetPart) || !targetPart.mesh.visible)) throw Error('Select a visible component.');
  if (densityKgM3 !== null && (!Number.isFinite(densityKgM3) || densityKgM3 <= 0 || densityKgM3 > 1e6))
    throw Error('Density must be greater than 0 and at most 1,000,000 kg/m³.');
  let massGrams = 0, missingMass = 0, assumedDensity = 0;
  const findings = [];
  const partReports = [];
  const totalBox = new THREE.Box3();
  let totalVolumeMm3 = 0;
  let totalAreaMm2 = 0;
  let totalOverhangAreaMm2 = 0;
  let totalUndercutAreaMm2 = 0;
  let totalLowDraftAreaMm2 = 0;
  let globalMinWall = Infinity;
  let globalMaxWall = 0;

  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), n = new THREE.Vector3();
  const overhangCosLimit = -Math.sin((90 - profile.overhangDeg) * Math.PI / 180);
  const draftSinLimit = Math.sin((profile.minDraftDeg || 0) * Math.PI / 180);

  for (const part of parts) {
    part.mesh.updateWorldMatrix(true, false);
    const box = new THREE.Box3().setFromObject(part.mesh,true);
    totalBox.union(box);
    const size = box.getSize(new THREE.Vector3());
    const pos = part.geometry.attributes.position;
    const idx = part.geometry.index;
    const triCount = idx ? idx.count / 3 : pos.count / 3;
    const normalMat = new THREE.Matrix3().getNormalMatrix(part.mesh.matrixWorld);

    let areaMm2 = 0;
    let overhangArea = 0;
    let lowDraftArea = 0;
    let undercutArea = 0;
    const minZWorld = box.min.dot(pull);

    // Bounded triangle scan for very large meshes
    const stride = triCount > 120000 ? Math.ceil(triCount / 60000) : 1;
    for (let t = 0; t < triCount; t += stride) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      a.fromBufferAttribute(pos, i0).applyMatrix4(part.mesh.matrixWorld);
      b.fromBufferAttribute(pos, i1).applyMatrix4(part.mesh.matrixWorld);
      c.fromBufferAttribute(pos, i2).applyMatrix4(part.mesh.matrixWorld);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      n.crossVectors(ab, ac);
      const triArea = 0.5 * n.length() * stride;
      if (triArea < 1e-9) continue;
      n.normalize();
      areaMm2 += triArea;

      const dotPull = n.dot(pull);
      const triZ = ((a.dot(pull) + b.dot(pull) + c.dot(pull)) / 3);
      const onBuildPlate = Math.abs(triZ - minZWorld) < 0.25 && dotPull < -0.95;

      // Overhang check (downward-facing surfaces not resting on build plate)
      if (!onBuildPlate && dotPull < overhangCosLimit) {
        overhangArea += triArea;
      }

      // Draft & undercut check relative to pull axis
      if (profile.minDraftDeg > 0 || profile.checkUndercuts) {
        if (!onBuildPlate && dotPull < -0.05) {
          undercutArea += triArea;
        } else if (profile.minDraftDeg > 0 && Math.abs(dotPull) < draftSinLimit) {
          lowDraftArea += triArea;
        }
      }
    }

    const wallSamples = sampleWallThicknesses(part, 18);
    const minWall = wallSamples.length ? Math.min(...wallSamples) : null;
    const maxWall = wallSamples.length ? Math.max(...wallSamples) : null;
    const avgWall = wallSamples.length ? wallSamples.reduce((s, v) => s + v, 0) / wallSamples.length : null;
    if (minWall !== null) {
      globalMinWall = Math.min(globalMinWall, minWall);
      globalMaxWall = Math.max(globalMaxWall, maxWall);
    }

    const material = partMass(part);
    const vol = part.stats?.closed === false ? null : material.volumeMm3;
    const density = densityKgM3 ?? material.densityKgM3 ?? profile.defaultDensityKgM3;
    const source = densityKgM3 !== null ? 'custom' : material.densityKgM3 === null ? 'profile' : 'component';
    const grams = vol === null ? null : vol * density / 1e6;
    if (grams === null) missingMass++;
    else {
      massGrams += grams;
      if (source === 'profile') assumedDensity++;
    }
    if (vol !== null) totalVolumeMm3 += vol;
    totalAreaMm2 += areaMm2;
    totalOverhangAreaMm2 += overhangArea;
    totalUndercutAreaMm2 += undercutArea;
    totalLowDraftAreaMm2 += lowDraftArea;

    // Per-part DFM findings
    if (part.stats?.closed === false || vol === null) {
      findings.push({ severity: 'error', code: 'OPEN_MESH', part: part.name, message: `${part.name}: Non-watertight / open surface (cannot compute solid mass or slice reliably).` });
    }
    if (minWall !== null && minWall < profile.minWallMm) {
      findings.push({ severity: 'warn', code: 'THIN_WALL', part: part.name, message: `${part.name}: Sampled thin wall ${minWall.toFixed(2)} mm < ${profile.minWallMm} mm minimum for ${profile.label}.` });
    }
    if (profile.maxWallMm && maxWall !== null && maxWall > profile.maxWallMm) {
      findings.push({ severity: 'warn', code: 'THICK_WALL', part: part.name, message: `${part.name}: Thick section ${maxWall.toFixed(2)} mm > ${profile.maxWallMm} mm (sink/warp risk).` });
    }
    if (overhangArea > 1 && (profile.id === 'fdm' || profile.id === 'sla')) {
      const pct = (overhangArea / Math.max(1e-6, areaMm2)) * 100;
      findings.push({ severity: pct > 15 ? 'warn' : 'info', code: 'OVERHANG', part: part.name, message: `${part.name}: ${overhangArea.toFixed(1)} mm² (${pct.toFixed(1)}%) exceeds ${profile.overhangDeg}° overhang (supports recommended).` });
    }
    if (profile.minDraftDeg > 0 && lowDraftArea > 1) {
      findings.push({ severity: 'warn', code: 'LOW_DRAFT', part: part.name, message: `${part.name}: ${lowDraftArea.toFixed(1)} mm² has < ${profile.minDraftDeg}° draft along ${pullAxis}.` });
    }
    if (profile.checkUndercuts && undercutArea > 1) {
      findings.push({ severity: 'warn', code: 'UNDERCUT', part: part.name, message: `${part.name}: ${undercutArea.toFixed(1)} mm² downward/undercut faces relative to ${pullAxis} tool/mold axis.` });
    }

    const sortedSize = [size.x, size.y, size.z].sort((u, v) => v - u);
    const aspectRatio = sortedSize[2] > 0.1 ? sortedSize[0] / sortedSize[2] : 1;
    if (aspectRatio > 15) {
      findings.push({ severity: 'info', code: 'HIGH_ASPECT', part: part.name, message: `${part.name}: Slender aspect ratio (${aspectRatio.toFixed(1)}:1) may flex or warp.` });
    }

    partReports.push({
      id: part.id, massG: grams, densityKgM3: density, densitySource: source,
      sampled: stride > 1,
      name: part.name,
      closed: part.stats?.closed !== false,
      sizeMm: [Number(size.x.toFixed(2)), Number(size.y.toFixed(2)), Number(size.z.toFixed(2))],
      volumeMm3: vol !== null ? Number(vol.toFixed(2)) : null,
      areaMm2: Number(areaMm2.toFixed(2)),
      minWallMm: minWall !== null ? Number(minWall.toFixed(3)) : null,
      maxWallMm: maxWall !== null ? Number(maxWall.toFixed(3)) : null,
      avgWallMm: avgWall !== null ? Number(avgWall.toFixed(3)) : null,
      overhangAreaMm2: Number(overhangArea.toFixed(2)),
      lowDraftAreaMm2: Number(lowDraftArea.toFixed(2)),
      undercutAreaMm2: Number(undercutArea.toFixed(2)),
    });
  }

  // Envelope check
  const envSize = totalBox.getSize(new THREE.Vector3());
  const envDims = [envSize.x, envSize.y, envSize.z];
  const exceedsEnvelope = envDims.some((d, i) => d > profile.envelopeMm[i]);
  if (exceedsEnvelope) {
    findings.push({
      severity: 'warn',
      code: 'ENVELOPE_EXCEEDED',
      part: 'Assembly',
      message: `Bounds ${envDims.map(v => v.toFixed(1)).join(' × ')} mm exceed ${profile.label} envelope (${profile.envelopeMm.join(' × ')} mm).`,
    });
  }

  // Assembly interference check when multiple parts
  const interferenceCheck = parts.length > 1 ? checkAssemblyInterferences(scene) : { interferences: [], checkedPairs: 0, minPositive: null };
  if (interferenceCheck.interferences.length) {
    findings.push({
      severity: 'warn',
      code: 'BOX_OVERLAP',
      part: 'Assembly',
      message: `${interferenceCheck.interferences.length} bounding-box overlaps. Verify actual contact with solid geometry.`,
    });
  }

  for (const row of partReports) row.massShare = massGrams && row.massG !== null ? row.massG / massGrams : null;
  const stockVolumeMm3 = Math.max(1e-6, envSize.x * envSize.y * envSize.z);
  const buyToFly = totalVolumeMm3 > 0 ? stockVolumeMm3 / totalVolumeMm3 : null;
  // Rough FDM print-time estimate at ~10 cm^3/hr effective extrusion rate
  const estPrintMinutes = profile.id === 'fdm' && totalVolumeMm3 > 0 ? Math.max(5, Math.round((totalVolumeMm3 / 1000) * 6)) : null;

  const errorCount = findings.filter(f => f.severity === 'error').length;
  const warnCount = findings.filter(f => f.severity === 'warn').length;
  const score = Math.max(0, Math.min(100, 100 - errorCount * 22 - warnCount * 8));

  return {
    profile: profile.id,
    profileLabel: profile.label,
    pullAxis,
    score,
    status: errorCount > 0 ? 'Needs fixes' : warnCount > 0 ? 'Review warnings' : 'No issues flagged',
    summary: {
      partsAnalyzed: parts.length,
      envelopeMarginMm: envDims.map((v,i) => Number((profile.envelopeMm[i]-v).toFixed(3))),
      missingMass, assumedDensity, sampledParts: partReports.filter(row => row.sampled).length,
      boxPairsChecked: interferenceCheck.checkedPairs,
      closestSeparatedBoxes: interferenceCheck.minPositive,
      method: 'Mesh screening. Box overlap is not proof of interference. Mass shares use known volumes only.',
      boundsMm: envDims.map(v => Number(v.toFixed(2))),
      envelopeMm: profile.envelopeMm,
      exceedsEnvelope,
      totalVolumeCm3: Number((totalVolumeMm3 / 1000).toFixed(3)),
      totalAreaCm2: Number((totalAreaMm2 / 100).toFixed(2)),
      estimatedMassG: missingMass === parts.length ? null : Number(massGrams.toFixed(3)),
      material: densityKgM3 !== null ? `Custom ${densityKgM3} kg/m³` :
        assumedDensity === parts.length ? profile.defaultMaterial : 'Per-component densities with profile fallback',
      buyToFlyRatio: buyToFly !== null ? Number(buyToFly.toFixed(2)) : null,
      estPrintMinutes,
      minWallMm: Number.isFinite(globalMinWall) ? Number(globalMinWall.toFixed(3)) : null,
      maxWallMm: globalMaxWall > 0 ? Number(globalMaxWall.toFixed(3)) : null,
      overhangAreaMm2: Number(totalOverhangAreaMm2.toFixed(2)),
      lowDraftAreaMm2: Number(totalLowDraftAreaMm2.toFixed(2)),
      undercutAreaMm2: Number(totalUndercutAreaMm2.toFixed(2)),
      interferences: interferenceCheck.interferences.length,
    },
    findings,
    parts: partReports,
  };
}

/**
 * Apply a 3D per-vertex DFM heatmap overlay (overhang or draft/undercut) directly onto scene parts.
 * Returns a restore() function that cleanly restores original colors/materials.
 */
export function applyDfmHeatmap(scene, { mode = 'overhang', pullAxis = 'Z', overhangDeg = 45, minDraftDeg = 1.5 } = {}) {
  const pull = axisVector(pullAxis);
  const overhangCos = -Math.sin((90 - overhangDeg) * Math.PI / 180);
  const marginalCos = -Math.sin((90 - Math.max(15, overhangDeg - 15)) * Math.PI / 180);
  const draftSin = Math.sin(minDraftDeg * Math.PI / 180);

  const saved = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), n = new THREE.Vector3();

  for (const part of scene.parts || []) {
    if (!part.mesh.visible) continue;
    const geom = part.geometry;
    const pos = geom.attributes.position;
    const idx = geom.index;
    const origColorAttr = geom.getAttribute('color') || null;
    saved.push({
      part,
      origColorAttr,
      vertexColors: part.material.vertexColors,
      color: part.material.color.clone(),
      emissiveIntensity: part.material.emissiveIntensity,
    });

    const colors = new Float32Array(pos.count * 3);
    // Default green (pass)
    for (let i = 0; i < pos.count; i++) {
      colors[i * 3] = 0.24;
      colors[i * 3 + 1] = 0.72;
      colors[i * 3 + 2] = 0.42;
    }

    part.mesh.updateWorldMatrix(true, false);
    const box = new THREE.Box3().setFromObject(part.mesh,true);
    const minZWorld = box.min.dot(pull);
    const triCount = idx ? idx.count / 3 : pos.count / 3;

    const paint = (i0, i1, i2, r, g, bl) => {
      for (const vi of [i0, i1, i2]) {
        colors[vi * 3] = r; colors[vi * 3 + 1] = g; colors[vi * 3 + 2] = bl;
      }
    };

    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      a.fromBufferAttribute(pos, i0).applyMatrix4(part.mesh.matrixWorld);
      b.fromBufferAttribute(pos, i1).applyMatrix4(part.mesh.matrixWorld);
      c.fromBufferAttribute(pos, i2).applyMatrix4(part.mesh.matrixWorld);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      n.crossVectors(ab, ac);
      if (n.lengthSq() < 1e-12) continue;
      n.normalize();
      const dotPull = n.dot(pull);
      const triZ = (a.dot(pull) + b.dot(pull) + c.dot(pull)) / 3;
      const onPlate = Math.abs(triZ - minZWorld) < 0.25 && dotPull < -0.95;

      if (mode === 'overhang') {
        if (!onPlate && dotPull < overhangCos) paint(i0, i1, i2, 0.92, 0.22, 0.24);      // Red: severe overhang
        else if (!onPlate && dotPull < marginalCos) paint(i0, i1, i2, 0.96, 0.72, 0.18); // Amber: marginal
      } else {
        // Draft & undercut heatmap
        if (!onPlate && dotPull < -0.05) paint(i0, i1, i2, 0.88, 0.18, 0.56);            // Magenta: undercut
        else if (Math.abs(dotPull) < draftSin) paint(i0, i1, i2, 0.96, 0.76, 0.16);      // Yellow: insufficient draft
      }
    }

    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    part.material.vertexColors = true;
    part.material.color.setHex(0xffffff);
    part.material.needsUpdate = true;
  }

  scene.invalidate();

  return function restore() {
    for (const s of saved) {
      if (s.origColorAttr) s.part.geometry.setAttribute('color', s.origColorAttr);
      else s.part.geometry.deleteAttribute('color');
      s.part.material.vertexColors = s.vertexColors;
      s.part.material.color.copy(s.color);
      s.part.material.emissiveIntensity = s.emissiveIntensity;
      s.part.material.needsUpdate = true;
    }
    scene.invalidate();
  };
}
