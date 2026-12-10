import * as THREE from 'three';

function triangleNormal(pos, i0, i1, i2) {
  const a = new THREE.Vector3().fromBufferAttribute(pos, i0);
  const b = new THREE.Vector3().fromBufferAttribute(pos, i1);
  const c = new THREE.Vector3().fromBufferAttribute(pos, i2);
  const n = new THREE.Vector3().crossVectors(b.sub(a), c.sub(a));
  const len = n.length();
  return len > 1e-12 ? n.divideScalar(len) : new THREE.Vector3(0, 0, 1);
}

function castThicknessRay(mesh, localPoint, localNormal) {
  const origSide = mesh.material.side;
  mesh.material.side = THREE.DoubleSide;
  const eps = 1e-3;
  const start = localPoint.clone().addScaledVector(localNormal, -eps);
  const inward = localNormal.clone().negate().normalize();

  // Transform ray to world space for Three's Raycaster
  mesh.updateWorldMatrix(true, false);
  const worldStart = start.clone().applyMatrix4(mesh.matrixWorld);
  const worldDir = inward.clone().transformDirection(mesh.matrixWorld).normalize();
  const raycaster = new THREE.Raycaster(worldStart, worldDir, eps * 0.5, 1e6);
  const hits = [];
  mesh.raycast(raycaster, hits);
  mesh.material.side = origSide;

  if (!hits.length) return null;
  // Find first hit beyond epsilon
  const exitHit = hits.find(h => h.distance > 1e-3);
  if (!exitHit) return null;
  const exitLocal = mesh.worldToLocal(exitHit.point.clone());
  return {
    distance: exitLocal.distanceTo(localPoint),
    pointA: localPoint.toArray(),
    pointB: exitLocal.toArray(),
  };
}

function estimateLocalThickness(snap) {
  const part = snap?.part;
  if (!part?.mesh || !snap.point) throw Error('Point to a solid surface to measure wall thickness.');
  const localPoint = new THREE.Vector3(...snap.point);
  const localNormal = snap.normal
    ? new THREE.Vector3(...snap.normal).normalize()
    : new THREE.Vector3(0, 0, 1);
  const hit = castThicknessRay(part.mesh, localPoint, localNormal);
  if (!hit) throw Error('No opposite wall found along the inward surface normal.');
  return {
    state: 'ready',
    kind: 'thickness',
    value: hit.distance,
    unit: 'mm',
    pointA: hit.pointA,
    pointB: hit.pointB,
    details: 'Mesh inward-normal wall thickness',
    exact: false,
  };
}

function estimateSampledThinness(snap) {
  const part = snap?.part;
  if (!part?.mesh || !part.geometry) throw Error('Click a solid component to sample minimum wall thickness.');
  const pos = part.geometry.attributes.position;
  const idx = part.geometry.index;
  const triCount = idx ? idx.count / 3 : pos.count / 3;
  if (triCount < 4) throw Error('Component has too few triangles for thinness sampling.');

  const maxSamples = Math.min(24, triCount);
  const step = Math.max(1, Math.floor(triCount / maxSamples));
  let best = null;
  let evaluated = 0;

  // Include clicked point first
  if (snap.point && snap.normal) {
    const first = castThicknessRay(
      part.mesh,
      new THREE.Vector3(...snap.point),
      new THREE.Vector3(...snap.normal).normalize()
    );
    if (first && first.distance > 1e-3) {
      best = first;
      evaluated++;
    }
  }

  for (let t = 0; t < triCount && evaluated < maxSamples; t += step) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    const a = new THREE.Vector3().fromBufferAttribute(pos, i0);
    const b = new THREE.Vector3().fromBufferAttribute(pos, i1);
    const c = new THREE.Vector3().fromBufferAttribute(pos, i2);
    const centroid = a.clone().add(b).add(c).multiplyScalar(1 / 3);
    const normal = triangleNormal(pos, i0, i1, i2);
    const hit = castThicknessRay(part.mesh, centroid, normal);
    if (hit && hit.distance > 1e-3) {
      evaluated++;
      if (!best || hit.distance < best.distance) best = hit;
    }
  }

  if (!best) throw Error('Could not find valid opposing walls on this mesh.');
  return {
    state: 'ready',
    kind: 'thinness',
    value: best.distance,
    unit: 'mm',
    pointA: best.pointA,
    pointB: best.pointB,
    details: `Sampled minimum mesh wall thickness (${evaluated} samples)`,
    exact: false,
  };
}

function estimateSurfaceCurvature(snap) {
  const part = snap?.part;
  if (!part?.geometry || !snap.point) throw Error('Point to a surface to evaluate curvature.');
  const pos = part.geometry.attributes.position;
  let normAttr = part.geometry.attributes.normal;
  if (!normAttr) {
    part.geometry.computeVertexNormals();
    normAttr = part.geometry.attributes.normal;
  }
  const p0 = new THREE.Vector3(...snap.point);
  const n0 = snap.normal ? new THREE.Vector3(...snap.normal).normalize() : new THREE.Vector3(0, 0, 1);

  // Build tangent basis (t1, t2) orthogonal to n0
  const ref = Math.abs(n0.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, n0).normalize();
  const t2 = new THREE.Vector3().crossVectors(n0, t1).normalize();

  // Search nearest vertices (bounded scan for fast hover)
  const vCount = pos.count;
  const stride = Math.max(1, Math.floor(vCount / 6000));
  const neighbors = [];
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let i = 0; i < vCount; i += stride) {
    v.fromBufferAttribute(pos, i);
    const d2 = v.distanceToSquared(p0);
    if (d2 > 1e-8) {
      neighbors.push({ i, d2 });
    }
  }
  neighbors.sort((a, b) => a.d2 - b.d2);
  const sample = neighbors.slice(0, 18);

  // Estimate directional normal curvatures k_n = (dn . du) / |du|^2 in tangent frame
  let s11 = 0, s22 = 0, s12 = 0, wSum = 0;
  const du = new THREE.Vector3();
  const dn = new THREE.Vector3();
  for (const item of sample) {
    v.fromBufferAttribute(pos, item.i);
    n.fromBufferAttribute(normAttr, item.i).normalize();
    if (n.dot(n0) < 0.35) continue; // skip sharp crease across different face
    du.subVectors(v, p0);
    const u1 = du.dot(t1), u2 = du.dot(t2);
    const r2 = u1 * u1 + u2 * u2;
    if (r2 < 1e-8) continue;
    dn.subVectors(n, n0);
    const kn = dn.dot(du) / r2;
    const w = 1 / Math.sqrt(r2);
    const c = u1 / Math.sqrt(r2), s = u2 / Math.sqrt(r2);
    s11 += w * kn * c * c;
    s22 += w * kn * s * s;
    s12 += w * kn * c * s;
    wSum += w;
  }

  let k1 = 0, k2 = 0;
  if (wSum > 0) {
    const a = (2 * s11) / wSum;
    const b = (2 * s22) / wSum;
    const c = (2 * s12) / wSum;
    const trace = a + b;
    const disc = Math.sqrt(Math.max(0, (a - b) * (a - b) + 4 * c * c));
    k1 = 0.5 * (trace + disc);
    k2 = 0.5 * (trace - disc);
    if (Math.abs(k1) < 1e-5) k1 = 0;
    if (Math.abs(k2) < 1e-5) k2 = 0;
  }

  const r1 = Math.abs(k1) > 1e-5 ? 1 / Math.abs(k1) : null;
  const r2 = Math.abs(k2) > 1e-5 ? 1 / Math.abs(k2) : null;
  const meanK = 0.5 * (Math.abs(k1) + Math.abs(k2));

  return {
    state: 'ready',
    kind: 'curvature',
    value: meanK,
    unit: 'mm⁻¹',
    principalCurvatures: [k1, k2],
    principalRadii: [r1, r2],
    pointA: snap.point,
    details: 'Mesh surface curvature estimate',
    exact: false,
  };
}

/**
 * Browser-side fallback for advanced surface probes (thickness, thinness, curvature).
 */
export function evaluateBrowserProbe(kind, snap) {
  if (kind === 'thickness') return estimateLocalThickness(snap);
  if (kind === 'thinness') return estimateSampledThinness(snap);
  if (kind === 'curvature') return estimateSurfaceCurvature(snap);
  throw Error(`Unsupported browser surface probe: ${kind}`);
}
