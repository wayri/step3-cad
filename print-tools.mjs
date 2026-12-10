import { exportPrint3mf, preparePrintMeshes } from './print-3mf.mjs';

const stlTriangleLimit = 170_000;
const buildAxes = ['+X', '-X', '+Y', '-Y', '+Z', '-Z'];

function facetNormal(vertices, triangles, start) {
  const a = 3 * triangles[start], b = 3 * triangles[start + 1], c = 3 * triangles[start + 2];
  const bx = vertices[b] - vertices[a], by = vertices[b + 1] - vertices[a + 1], bz = vertices[b + 2] - vertices[a + 2];
  const cx = vertices[c] - vertices[a], cy = vertices[c + 1] - vertices[a + 1], cz = vertices[c + 2] - vertices[a + 2];
  return [by * cz - bz * cy, bz * cx - bx * cz, bx * cy - by * cx];
}

export function analyzePrintModel({ meshes, origin, buildAxis = '+Z', overhangAngle = 45 }) {
  const direction = buildAxes.indexOf(buildAxis);
  if (direction === -1) throw Error('Choose a signed X, Y or Z build direction.');
  if (!Number.isFinite(overhangAngle) || overhangAngle < 0 || overhangAngle > 90) {
    throw Error('Enter an overhang angle between 0° and 90°.');
  }
  const { sources } = preparePrintMeshes(meshes, origin);
  const axis = Math.floor(direction / 2), sign = direction % 2 === 0 ? 1 : -1;
  const overhangLimit = Math.sin(overhangAngle * Math.PI / 180);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let triangles = 0, removedTriangles = 0, overhangTriangles = 0, overhangAreaMm2 = 0;
  for (const source of sources) {
    triangles += source.triangles.length / 3;
    removedTriangles += source.removedTriangles;
    for (let index = 0; index < source.vertices.length; index++) {
      const dimension = index % 3;
      min[dimension] = Math.min(min[dimension], source.vertices[index]);
      max[dimension] = Math.max(max[dimension], source.vertices[index]);
    }
    for (let start = 0; start < source.triangles.length; start += 3) {
      const normal = facetNormal(source.vertices, source.triangles, start);
      const doubleArea = Math.hypot(...normal);
      if (-sign * normal[axis] / doubleArea > overhangLimit) {
        overhangTriangles++;
        overhangAreaMm2 += doubleArea / 2;
      }
    }
  }
  return {
    meshes: sources.length,
    triangles,
    removedTriangles,
    dimensionsMm: max.map((value, axis) => value - min[axis]),
    topology: 'closed-manifold-per-mesh',
    buildAxis,
    overhangAngle,
    overhangTriangles,
    overhangAreaMm2,
  };
}

function exportPrintStl(meshes, origin) {
  if (Array.isArray(meshes) && meshes.reduce((count, mesh) => count + ((mesh?.index ?? mesh?.indices)?.length || 0) / 3, 0) > stlTriangleLimit) {
    throw Error('Binary STL export supports up to 170,000 input triangles.');
  }
  const prepared = preparePrintMeshes(meshes, origin, 'STL export');
  const rounded = prepared.sources.map(({ name, vertices, triangles }) => {
    const positions = Float32Array.from(vertices, (value, i) => value + prepared.origin[i % 3]);
    if (positions.some(value => !Number.isFinite(value))) {
      throw Error(`STL export cannot store the coordinates of ${name} in 32-bit precision.`);
    }
    return { name, positions, index: triangles };
  });
  let quantized;
  try {
    quantized = preparePrintMeshes(rounded).sources;
  } catch (error) {
    throw Error('STL 32-bit coordinates damaged the mesh. Use 3MF to retain local vertex precision.', { cause: error });
  }
  if (quantized.some(source => source.removedTriangles > 0)) {
    throw Error('STL 32-bit coordinates collapsed triangles. Use 3MF to retain local vertex precision.');
  }
  const count = quantized.reduce((sum, source) => sum + source.triangles.length / 3, 0);
  const bytes = new Uint8Array(84 + 50 * count);
  bytes.set(new TextEncoder().encode('step3 CAD binary STL | millimetre coordinates'));
  const view = new DataView(bytes.buffer);
  view.setUint32(80, count, true);
  let offset = 84;
  for (const { vertices, triangles } of quantized) {
    for (let start = 0; start < triangles.length; start += 3) {
      const normal = facetNormal(vertices, triangles, start);
      const magnitude = Math.hypot(...normal);
      for (let axis = 0; axis < 3; axis++) view.setFloat32(offset + axis * 4, normal[axis] / magnitude, true);
      for (let i = 0; i < 3; i++) {
        const vertex = 3 * triangles[start + i];
        for (let axis = 0; axis < 3; axis++) {
          view.setFloat32(offset + 12 + (i * 3 + axis) * 4, vertices[vertex + axis], true);
        }
      }
      offset += 50;
    }
  }
  return bytes;
}

export function createPrintArtifact({ meshes, origin, format }) {
  if (format === '3mf') return { data: exportPrint3mf(meshes, origin), type: 'model/3mf' };
  if (format === 'stl') return { data: exportPrintStl(meshes, origin), type: 'model/stl' };
  throw Error('Choose STL or 3MF for print mesh export.');
}

function currentMeshes(scene, scope) {
  const selected = scene.selected;
  let parts = scene.parts;
  if (scope === 'visible') parts = parts.filter(part => part.mesh.visible);
  if (scope === 'selected') parts = parts.filter(part => part === selected || (selected?.objectId && part.objectId === selected.objectId));
  if (!parts.length) throw Error('Choose a scope containing at least one model mesh.');
  return parts.map(({ name, geometry }) => ({
    name,
    positions: geometry.getAttribute('position')?.array,
    index: geometry.index?.array,
  }));
}

const readableNumber = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 6 });
const number = value => readableNumber.format(value);
const meshCount = value => `${number(value)} ${value === 1 ? 'mesh' : 'meshes'}`;

export function installPrintTools(host, { scene, notice, download, modelName = () => undefined }) {
  host.innerHTML = `
    <div class="control-group">
      <div class="section-heading">Print mesh</div>
      <label for="print-scope">Components</label>
      <select id="print-scope">
        <option value="all">Entire model</option>
        <option value="visible">Visible components</option>
        <option value="selected">Selected component</option>
      </select>
      <p class="hint">Uses source-positioned tessellation. Section cuts, exploded views and motion poses are display-only here.</p>
    </div>
    <div class="control-group">
      <div class="section-heading">Mesh diagnostics</div>
      <label for="print-build-axis">Build direction</label>
      <select id="print-build-axis">
        <option value="+Z">+Z</option><option value="-Z">−Z</option>
        <option value="+Y">+Y</option><option value="-Y">−Y</option>
        <option value="+X">+X</option><option value="-X">−X</option>
      </select>
      <label for="print-overhang">Overhang angle from vertical</label>
      <div class="number-field"><input id="print-overhang" type="number" min="0" max="90" step="1" value="45"><span>°</span></div>
      <button type="button" class="quiet-button" data-print-check>Check mesh</button>
      <p class="hint" role="status" aria-live="polite" aria-atomic="true" data-print-status></p>
      <details class="tool-notes"><summary>About this check</summary>
        <p>Each mesh is checked for boundaries, non-manifold edges or vertices, and shell orientation after exact-coordinate welding. Overhangs include downward bed-contact faces. Build direction affects the diagnostic only.</p>
        <p>Self-intersections, wall thickness, support needs and slicer compatibility require separate checks.</p>
      </details>
    </div>
    <div class="control-group">
      <div class="section-heading">Save print mesh</div>
      <button type="button" class="quiet-button" data-print-save="3mf">Save 3MF</button>
      <p class="hint">Embeds millimetre units and keeps parts as separate objects.</p>
      <button type="button" class="quiet-button" data-print-save="stl">Save STL</button>
      <p class="hint">Binary STL contains one facet set. Set your slicer to millimetres for 1:1 scale.</p>
    </div>`;
  const scope = host.querySelector('#print-scope');
  const direction = host.querySelector('#print-build-axis');
  const angle = host.querySelector('#print-overhang');
  const status = host.querySelector('[data-print-status]');
  const check = host.querySelector('[data-print-check]');
  const save = [...host.querySelectorAll('[data-print-save]')];

  function open() {
    status.textContent = scene.parts.length ? 'Check the current component scope before export.' : 'Open a 3D model to check its print mesh.';
    for (const button of [check, ...save]) button.disabled = !scene.parts.length;
  }
  function input() {
    return { meshes: currentMeshes(scene, scope.value), origin: scene.origin };
  }
  function showError(error) {
    status.textContent = error.message;
    notice(status.textContent, true);
  }

  for (const control of [scope, direction, angle]) control.addEventListener('input', open);
  check.addEventListener('click', () => {
    try {
      const report = analyzePrintModel({ ...input(), buildAxis: direction.value, overhangAngle: angle.valueAsNumber });
      const dimensions = report.dimensionsMm.map(number).join(' × ');
      const removed = report.removedTriangles ? ` Removed ${number(report.removedTriangles)} exactly collapsed triangles from the export mesh.` : '';
      status.textContent = `${meshCount(report.meshes)} passed closed manifold and orientation checks. ` +
        `${number(report.triangles)} triangles, ${dimensions} mm. ` +
        `${number(report.overhangTriangles)} overhang triangles (${number(report.overhangAreaMm2)} mm²).${removed}`;
    } catch (error) {
      showError(error);
    }
  });
  for (const button of save) button.addEventListener('click', () => {
    const format = button.dataset.printSave;
    try {
      const { data, type } = createPrintArtifact({ ...input(), format });
      const name = (modelName() || 'model').replace(/\.[^.]+$/, '') || 'model';
      download(new Blob([data], { type }), `${name}.${format}`);
      notice(`Saved ${format.toUpperCase()} print mesh.`);
    } catch (error) {
      showError(error);
    }
  });
  open();
  return { open };
}
