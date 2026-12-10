import * as THREE from 'three';
import {meshStats} from './geometry.mjs';

const BOARD_MASK_COLORS = {
  green: [0.12, 0.43, 0.24],
  black: [0.14, 0.16, 0.19],
  blue: [0.11, 0.30, 0.54],
  red: [0.56, 0.14, 0.14],
  white: [0.85, 0.87, 0.90],
  purple: [0.32, 0.18, 0.48],
};

/**
 * Lightweight iterative S-expression parser for KiCad .kicad_pcb files.
 */
export function parseSexp(text) {
  const root = [];
  const stack = [root];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (ch <= 32) { i++; continue; }
    if (ch === 40) { // '('
      const node = [];
      stack[stack.length - 1].push(node);
      stack.push(node);
      i++;
    } else if (ch === 41) { // ')'
      if (stack.length > 1) stack.pop();
      i++;
    } else if (ch === 34) { // '"'
      i++;
      let str = '';
      while (i < n) {
        const c = text.charCodeAt(i);
        if (c === 92 && i + 1 < n) { // '\'
          const next = text[i + 1];
          str += next === 'n' ? '\n' : next === 't' ? '\t' : next;
          i += 2;
        } else if (c === 34) {
          i++;
          break;
        } else {
          str += text[i++];
        }
      }
      stack[stack.length - 1].push(str);
    } else {
      const start = i;
      while (i < n) {
        const c = text.charCodeAt(i);
        if (c <= 32 || c === 40 || c === 41) break;
        i++;
      }
      stack[stack.length - 1].push(text.slice(start, i));
    }
  }
  return root[0] || [];
}

function child(node, tag) {
  if (!Array.isArray(node)) return null;
  for (let i = 1; i < node.length; i++) {
    if (Array.isArray(node[i]) && node[i][0] === tag) return node[i];
  }
  return null;
}

function children(node, tag) {
  const out = [];
  if (!Array.isArray(node)) return out;
  for (let i = 1; i < node.length; i++) {
    if (Array.isArray(node[i]) && node[i][0] === tag) out.push(node[i]);
  }
  return out;
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function toMcadXY(x, y) {
  return [num(x), -num(y)];
}

function sampleArc(start, mid, end, segments = 16) {
  const [x1, y1] = start, [x2, y2] = mid, [x3, y3] = end;
  const d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
  if (Math.abs(d) < 1e-9) return [start, end];
  const ux = ((x1 * x1 + y1 * y1) * (y2 - y3) + (x2 * x2 + y2 * y2) * (y3 - y1) + (x3 * x3 + y3 * y3) * (y1 - y2)) / d;
  const uy = ((x1 * x1 + y1 * y1) * (x3 - x2) + (x2 * x2 + y2 * y2) * (x1 - x3) + (x3 * x3 + y3 * y3) * (x2 - x1)) / d;
  const r = Math.hypot(x1 - ux, y1 - uy);
  let a1 = Math.atan2(y1 - uy, x1 - ux);
  let a2 = Math.atan2(y2 - uy, x2 - ux);
  let a3 = Math.atan2(y3 - uy, x3 - ux);
  const norm = a => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const ccw12 = norm(a2 - a1);
  const ccw13 = norm(a3 - a1);
  const sweep = ccw12 < ccw13 ? ccw13 : ccw13 - 2 * Math.PI;
  const pts = [];
  for (let i = 0; i <= segments; i++) {
    const a = a1 + sweep * (i / segments);
    pts.push([ux + r * Math.cos(a), uy + r * Math.sin(a)]);
  }
  return pts;
}

function polygonArea(pts) {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    area += x1 * y2 - x2 * y1;
  }
  return area * 0.5;
}

function chainSegments(segments, tol = 0.05) {
  const remaining = segments.map(seg => seg.slice());
  const loops = [];
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  while (remaining.length) {
    const chain = remaining.shift();
    let grew = true;
    while (grew && remaining.length) {
      grew = false;
      const tail = chain[chain.length - 1];
      for (let i = 0; i < remaining.length; i++) {
        const seg = remaining[i];
        if (dist(tail, seg[0]) <= tol) {
          chain.push(...seg.slice(1));
          remaining.splice(i, 1);
          grew = true;
          break;
        }
        if (dist(tail, seg[seg.length - 1]) <= tol) {
          chain.push(...seg.slice(0, -1).reverse());
          remaining.splice(i, 1);
          grew = true;
          break;
        }
      }
    }
    if (chain.length >= 3 && dist(chain[0], chain[chain.length - 1]) <= Math.max(tol * 2, 0.25)) {
      chain.pop();
      if (chain.length >= 3) loops.push(chain);
    }
  }
  return loops;
}

function extractOutlines(tree) {
  const loops = [];
  const segments = [];
  const isEdgeCuts = node => {
    const layer = child(node, 'layer');
    return layer && layer[1] === 'Edge.Cuts';
  };

  for (const rect of children(tree, 'gr_rect')) {
    if (!isEdgeCuts(rect)) continue;
    const s = child(rect, 'start'), e = child(rect, 'end');
    if (!s || !e) continue;
    const [x1, y1] = toMcadXY(s[1], s[2]);
    const [x2, y2] = toMcadXY(e[1], e[2]);
    loops.push([[x1, y1], [x2, y1], [x2, y2], [x1, y2]]);
  }

  for (const poly of children(tree, 'gr_poly')) {
    if (!isEdgeCuts(poly)) continue;
    const ptsNode = child(poly, 'pts');
    if (!ptsNode) continue;
    const pts = children(ptsNode, 'xy').map(xy => toMcadXY(xy[1], xy[2]));
    if (pts.length >= 3) loops.push(pts);
  }

  for (const circle of children(tree, 'gr_circle')) {
    if (!isEdgeCuts(circle)) continue;
    const c = child(circle, 'center'), e = child(circle, 'end');
    if (!c || !e) continue;
    const [cx, cy] = toMcadXY(c[1], c[2]);
    const [ex, ey] = toMcadXY(e[1], e[2]);
    const r = Math.hypot(ex - cx, ey - cy);
    if (r > 0.05) {
      const pts = [];
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
      }
      loops.push(pts);
    }
  }

  for (const line of children(tree, 'gr_line')) {
    if (!isEdgeCuts(line)) continue;
    const s = child(line, 'start'), e = child(line, 'end');
    if (!s || !e) continue;
    segments.push([toMcadXY(s[1], s[2]), toMcadXY(e[1], e[2])]);
  }

  for (const arc of children(tree, 'gr_arc')) {
    if (!isEdgeCuts(arc)) continue;
    const s = child(arc, 'start'), m = child(arc, 'mid'), e = child(arc, 'end');
    if (!s || !m || !e) continue;
    segments.push(sampleArc(toMcadXY(s[1], s[2]), toMcadXY(m[1], m[2]), toMcadXY(e[1], e[2])));
  }

  if (segments.length) loops.push(...chainSegments(segments));

  if (!loops.length) return [];
  const sorted = loops
    .map(pts => ({ pts, area: Math.abs(polygonArea(pts)) }))
    .sort((a, b) => b.area - a.area);
  return [{
    outer: sorted[0].pts,
    holes: sorted.slice(1).map(item => item.pts),
  }];
}

function estimateComponentSpec(ref, value, footprint, width, depth, overrideHeight) {
  const r = String(ref || '').toUpperCase();
  const fp = String(footprint || '').toLowerCase();
  const val = String(value || '').toLowerCase();
  if (overrideHeight && Number.isFinite(overrideHeight) && overrideHeight > 0) {
    return { height: overrideHeight, color: [0.35, 0.42, 0.50] };
  }
  if (/^(H|MH|FID|TP|G)\d*/.test(r) || fp.includes('mountinghole') || fp.includes('fiducial') || fp.includes('testpoint')) {
    return { height: 0, color: [0.82, 0.68, 0.25] };
  }
  if (/^(J|P|CON|USB|CN|X)\d*/.test(r) || fp.includes('usb') || fp.includes('connector') || fp.includes('header') || fp.includes('pinheader')) {
    const isUsb = fp.includes('usb') || val.includes('usb');
    return { height: isUsb ? 3.4 : Math.max(4.5, Math.min(11, Math.min(width, depth) * 1.1)), color: isUsb ? [0.76, 0.79, 0.82] : [0.18, 0.20, 0.23] };
  }
  if (/^(SW|BTN|S)\d*/.test(r) || fp.includes('button') || fp.includes('switch')) {
    return { height: 3.2, color: [0.24, 0.26, 0.30] };
  }
  if (/^(U|IC|Q|MCU|CPU)\d*/.test(r) || fp.includes('qfn') || fp.includes('qfp') || fp.includes('soic') || fp.includes('bga') || fp.includes('sot')) {
    return { height: fp.includes('bga') || fp.includes('qfn') ? 1.1 : 1.8, color: [0.15, 0.16, 0.19] };
  }
  if (/^(L|T|FB)\d*/.test(r) || fp.includes('inductor')) {
    return { height: Math.max(1.8, Math.min(6, Math.min(width, depth) * 0.65)), color: [0.28, 0.29, 0.32] };
  }
  if (/^(D|LED)\d*/.test(r) || fp.includes('led')) {
    return { height: 1.0, color: fp.includes('led') ? [0.92, 0.86, 0.42] : [0.20, 0.21, 0.24] };
  }
  if (/^C\d*/.test(r)) {
    return { height: Math.max(0.7, Math.min(4.5, Math.min(width, depth) * 0.55)), color: [0.68, 0.50, 0.32] };
  }
  if (/^R\d*/.test(r)) {
    return { height: Math.max(0.55, Math.min(2.2, Math.min(width, depth) * 0.4)), color: [0.17, 0.19, 0.24] };
  }
  if (/^(Y|XTAL)\d*/.test(r) || fp.includes('crystal')) {
    return { height: 1.2, color: [0.75, 0.74, 0.68] };
  }
  if (/^(BT|BAT)\d*/.test(r) || fp.includes('battery')) {
    return { height: 4.5, color: [0.72, 0.74, 0.78] };
  }
  return { height: Math.max(1.0, Math.min(3.5, Math.min(width, depth) * 0.45)), color: [0.32, 0.36, 0.42] };
}

export function parseKicadPcb(text, filename = 'board.kicad_pcb') {
  const tree = parseSexp(text);
  if (!Array.isArray(tree) || tree[0] !== 'kicad_pcb') {
    throw Error('This file is not a valid KiCad PCB (.kicad_pcb) S-expression.');
  }
  const general = child(tree, 'general');
  const thicknessNode = general ? child(general, 'thickness') : null;
  const thickness = Math.max(0.2, Math.min(10, num(thicknessNode?.[1], 1.6)));
  const outlines = extractOutlines(tree);
  const components = [];
  const drills = [];
  const warnings = [];

  const fpNodes = [...children(tree, 'footprint'), ...children(tree, 'module')];
  let fpIndex = 0;
  for (const fp of fpNodes) {
    fpIndex++;
    const fpid = typeof fp[1] === 'string' ? fp[1] : `Footprint_${fpIndex}`;
    const layerNode = child(fp, 'layer');
    const side = layerNode?.[1] === 'B.Cu' ? 'bottom' : 'top';
    const atNode = child(fp, 'at');
    const [fx, fy] = atNode ? toMcadXY(atNode[1], atNode[2]) : [0, 0];
    const angle = atNode ? num(atNode[3], 0) : 0;
    const uuidNode = child(fp, 'uuid') || child(fp, 'tstamp');
    const uuid = uuidNode?.[1] || `fp-${fpIndex}`;

    let ref = '', value = '';
    for (const prop of children(fp, 'property')) {
      if (prop[1] === 'Reference') ref = prop[2] || '';
      if (prop[1] === 'Value') value = prop[2] || '';
    }
    for (const fpt of children(fp, 'fp_text')) {
      if (fpt[1] === 'reference' && !ref) ref = fpt[2] || '';
      if (fpt[1] === 'value' && !value) value = fpt[2] || '';
    }
    if (!ref) ref = `FP${fpIndex}`;

    const attrNode = child(fp, 'attr');
    const dnpNode = child(fp, 'dnp');
    const dnp = Boolean(
      (attrNode && attrNode.includes('dnp')) ||
      (dnpNode && (dnpNode[1] === 'yes' || dnpNode[1] === 'true'))
    );

    const rad = angle * Math.PI / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    const localToBoard = (lx, ly) => {
      // KiCad local pad coordinates have +Y down; flip Y to MCAD then rotate
      const mx = lx, my = -ly;
      return [fx + mx * cos - my * sin, fy + mx * sin + my * cos];
    };

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const pads = [];
    for (const pad of children(fp, 'pad')) {
      const pAt = child(pad, 'at');
      const pSize = child(pad, 'size');
      const pDrill = child(pad, 'drill');
      const px = num(pAt?.[1], 0), py = num(pAt?.[2], 0);
      const sx = Math.max(0.2, num(pSize?.[1], 1)), sy = Math.max(0.2, num(pSize?.[2], sx));
      const [bx, by] = localToBoard(px, py);
      minX = Math.min(minX, bx - sx / 2); maxX = Math.max(maxX, bx + sx / 2);
      minY = Math.min(minY, by - sy / 2); maxY = Math.max(maxY, by + sy / 2);
      pads.push({ x: bx, y: by, w: sx, h: sy, type: pad[2] || 'smd' });
      if (pDrill) {
        const d1 = pDrill[1] === 'oval' ? num(pDrill[2], 0) : num(pDrill[1], 0);
        const d2 = pDrill[1] === 'oval' ? num(pDrill[3], d1) : d1;
        if (d1 > 0.05) drills.push({ xy: [bx, by], size: [d1, d2], uuid: `${uuid}-drill-${drills.length}` });
      }
    }

    // Also include fp_rect / fp_line on Courtyard/Fab if pads are absent
    if (!Number.isFinite(minX)) {
      for (const rect of children(fp, 'fp_rect')) {
        const s = child(rect, 'start'), e = child(rect, 'end');
        if (!s || !e) continue;
        for (const pt of [localToBoard(num(s[1]), num(s[2])), localToBoard(num(e[1]), num(e[2]))]) {
          minX = Math.min(minX, pt[0]); maxX = Math.max(maxX, pt[0]);
          minY = Math.min(minY, pt[1]); maxY = Math.max(maxY, pt[1]);
        }
      }
    }

    const models = children(fp, 'model').map(m => ({
      source: m[1] || '',
      show: true,
    }));

    const bounds = Number.isFinite(minX) ? [minX, minY, maxX, maxY] : [fx - 1.5, fy - 1.5, fx + 1.5, fy + 1.5];
    components.push({
      uuid, ref, value, footprint: fpid, side, dnp,
      xy: [fx, fy], angle, bounds, pads, models,
    });
  }

  for (const via of children(tree, 'via')) {
    const vAt = child(via, 'at');
    const vDrill = child(via, 'drill');
    if (vAt && vDrill) {
      const d = num(vDrill[1], 0);
      if (d > 0.05) drills.push({ xy: toMcadXY(vAt[1], vAt[2]), size: [d, d], uuid: `via-${drills.length}` });
    }
  }

  if (!outlines.length) {
    // Derive fallback rectangular outline from component/drill bounds
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of components) {
      minX = Math.min(minX, c.bounds[0]); minY = Math.min(minY, c.bounds[1]);
      maxX = Math.max(maxX, c.bounds[2]); maxY = Math.max(maxY, c.bounds[3]);
    }
    if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 50; maxY = 40; }
    const margin = 3;
    outlines.push({
      outer: [[minX - margin, minY - margin], [maxX + margin, minY - margin], [maxX + margin, maxY + margin], [minX - margin, maxY + margin]],
      holes: [],
    });
    warnings.push('No closed Edge.Cuts outline found; generated bounding substrate from footprint extents.');
  }

  return {
    source: filename,
    thickness,
    outlines,
    components,
    drills,
    warnings,
  };
}

function geometryToBuffers(geometry) {
  const g = geometry.index ? geometry : geometry.toNonIndexed ? geometry : geometry;
  const posAttr = g.attributes.position;
  const positions = Float32Array.from(posAttr.array);
  let index;
  if (g.index) {
    index = Uint32Array.from(g.index.array);
  } else {
    const count = posAttr.count;
    index = new Uint32Array(count);
    for (let i = 0; i < count; i++) index[i] = i;
  }
  return { positions, index };
}

/**
 * Convert a parsed KiCad board into Three.js-ready part descriptors for InspectionScene.
 */
export function buildPcbSceneParts(board, {
  includeDnp = false,
  proxyHeight = null,
  solderMask = 'green',
  offset = [0, 0, 0],
  yawDeg = 0,
  prefix = 'pcb',
} = {}) {
  const parts = [];
  const maskColor = BOARD_MASK_COLORS[solderMask] || BOARD_MASK_COLORS.green;
  const [ox, oy, oz] = offset;
  const yawRad = (Number(yawDeg) || 0) * Math.PI / 180;
  const transform = new THREE.Matrix4()
    .makeTranslation(ox, oy, oz)
    .multiply(new THREE.Matrix4().makeRotationZ(yawRad));

  // Compute board center so we can rebase cleanly if needed
  for (const [outlineIdx, outline] of board.outlines.entries()) {
    const shape = new THREE.Shape();
    outline.outer.forEach(([x, y], idx) => idx === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y));
    shape.closePath();

    for (const holePts of outline.holes || []) {
      const path = new THREE.Path();
      holePts.forEach(([x, y], idx) => idx === 0 ? path.moveTo(x, y) : path.lineTo(x, y));
      path.closePath();
      shape.holes.push(path);
    }

    // Add large mounting holes (> 1.5 mm) as true substrate cutouts (bounded to 64 holes for speed)
    let holeCount = 0;
    for (const drill of board.drills || []) {
      const r = Math.min(drill.size[0], drill.size[1]) / 2;
      if (r >= 0.75 && holeCount < 64) {
        const path = new THREE.Path();
        path.absarc(drill.xy[0], drill.xy[1], r, 0, Math.PI * 2, true);
        shape.holes.push(path);
        holeCount++;
      }
    }

    const extrude = new THREE.ExtrudeGeometry(shape, {
      depth: board.thickness,
      bevelEnabled: false,
      curveSegments: 16,
    });
    // Place Z=0 at top surface of board (substrate spans -thickness to 0, matching ecad_extract.py)
    extrude.translate(0, 0, -board.thickness);
    extrude.applyMatrix4(transform);
    const { positions, index } = geometryToBuffers(extrude);
    extrude.dispose();
    parts.push({
      objectId: `${prefix}-substrate-${outlineIdx}`,
      name: `${board.source.replace(/\.kicad_pcb$/i, '')} · PCB Substrate`,
      color: maskColor,
      positions,
      index,
      ecadRole: 'substrate',
      stats: { ...meshStats(positions, index), exact: false },
    });
  }

  // Generate 3D bodies for components
  for (const comp of board.components || []) {
    if (comp.dnp && !includeDnp) continue;
    const width = Math.max(0.8, comp.bounds[2] - comp.bounds[0]);
    const depth = Math.max(0.8, comp.bounds[3] - comp.bounds[1]);
    const spec = estimateComponentSpec(comp.ref, comp.value, comp.footprint, width, depth, proxyHeight);
    if (spec.height <= 0) continue;

    const cx = (comp.bounds[0] + comp.bounds[2]) / 2;
    const cy = (comp.bounds[1] + comp.bounds[3]) / 2;
    const zCenter = comp.side === 'bottom' ? -(board.thickness + spec.height / 2) : (spec.height / 2);

    const box = new THREE.BoxGeometry(width, depth, spec.height);
    box.translate(cx, cy, zCenter);
    box.applyMatrix4(transform);
    const { positions, index } = geometryToBuffers(box);
    box.dispose();

    parts.push({
      objectId: `${prefix}-comp-${comp.uuid}`,
      ecadUuid: comp.uuid,
      ecadRef: comp.ref,
      ecadValue: comp.value,
      ecadFootprint: comp.footprint,
      ecadSide: comp.side,
      ecadRole: 'component',
      name: `${comp.ref}${comp.value ? ' · ' + comp.value : ''}`,
      color: spec.color,
      positions,
      index,
      stats: { ...meshStats(positions, index), exact: false },
    });
  }

  return parts;
}

/**
 * Parse a GitHub repository, blob, tree, or raw.githubusercontent.com URL for KiCad PCB intake.
 */
export function parseGithubPcbUrl(rawUrl, explicitRef = '', explicitBoardPath = '') {
  const input = String(rawUrl || '').trim();
  let url;
  try { url = new URL(input); } catch { throw Error('Enter a valid HTTPS GitHub URL.'); }
  if (url.protocol !== 'https:') throw Error('Use an HTTPS GitHub URL.');

  const host = url.hostname.toLowerCase();
  const segments = url.pathname.replace(/^\/+|\/+$/g, '').split('/').map(decodeURIComponent).filter(Boolean);

  if (host === 'raw.githubusercontent.com') {
    if (segments.length < 4) throw Error('Invalid raw.githubusercontent.com file URL.');
    const [owner, repo, ref, ...rest] = segments;
    const boardPath = rest.join('/');
    if (!/\.kicad_pcb$/i.test(boardPath)) throw Error('Raw GitHub URL must point to a .kicad_pcb file.');
    return { owner, repo, ref: explicitRef.trim() || ref, boardPath: explicitBoardPath.trim() || boardPath };
  }

  if (host !== 'github.com' && host !== 'www.github.com') {
    throw Error('Provide a github.com or raw.githubusercontent.com URL.');
  }
  if (segments.length < 2) throw Error('Provide a GitHub URL with owner and repository name.');
  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/i, '');
  let ref = explicitRef.trim();
  let boardPath = explicitBoardPath.trim();

  if (segments.length >= 5 && (segments[2] === 'blob' || segments[2] === 'tree')) {
    if (!ref) ref = segments[3];
    const tail = segments.slice(4).join('/');
    if (segments[2] === 'blob' && !boardPath) boardPath = tail;
  }

  return { owner, repo, ref: ref || '', boardPath: boardPath || '' };
}

/**
 * Fetch and parse a public KiCad .kicad_pcb directly from GitHub (pins commit SHA).
 */
export async function fetchGithubKicadPcb(rawUrl, { ref = '', boardPath = '', fetchImpl = fetch } = {}) {
  const parsed = parseGithubPcbUrl(rawUrl, ref, boardPath);
  const { owner, repo } = parsed;
  let targetRef = parsed.ref;
  let targetBoard = parsed.boardPath;
  let commitSha = '';
  let availableBoards = [];

  // Resolve default branch & commit SHA via GitHub API
  if (!targetRef) {
    const repoResp = await fetchImpl(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!repoResp.ok) throw Error(`Could not read GitHub repository ${owner}/${repo} (HTTP ${repoResp.status}).`);
    const repoInfo = await repoResp.json();
    targetRef = repoInfo.default_branch || 'main';
  }

  try {
    const commitResp = await fetchImpl(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(targetRef)}`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (commitResp.ok) {
      const commitInfo = await commitResp.json();
      if (commitInfo?.sha) commitSha = commitInfo.sha;
    }
  } catch { /* fallback to branch ref */ }

  const pinRef = commitSha || targetRef;

  // Auto-discover .kicad_pcb files if boardPath was not specified
  if (!targetBoard) {
    const treeResp = await fetchImpl(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(pinRef)}?recursive=1`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!treeResp.ok) throw Error(`Could not list repository files for ${owner}/${repo} (HTTP ${treeResp.status}).`);
    const treeData = await treeResp.json();
    availableBoards = (treeData.tree || [])
      .filter(entry => entry.type === 'blob' && /\.kicad_pcb$/i.test(entry.path))
      .map(entry => entry.path);
    if (!availableBoards.length) {
      throw Error(`No .kicad_pcb files were found in ${owner}/${repo}@${targetRef}.`);
    }
    targetBoard = availableBoards[0];
  }

  const rawFileUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(pinRef)}/${targetBoard.split('/').map(encodeURIComponent).join('/')}`;
  const pcbResp = await fetchImpl(rawFileUrl);
  if (!pcbResp.ok) {
    throw Error(`Could not download ${targetBoard} from ${owner}/${repo}@${targetRef} (HTTP ${pcbResp.status}).`);
  }
  const pcbText = await pcbResp.text();
  const board = parseKicadPcb(pcbText, targetBoard.split('/').pop());

  return {
    owner,
    repo,
    ref: targetRef,
    commitSha: commitSha || targetRef,
    boardPath: targetBoard,
    sourceUrl: rawFileUrl,
    availableBoards,
    board,
    pcbText,
  };
}
