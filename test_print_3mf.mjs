import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { exportPrint3mf } from './print-3mf.mjs';

const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const index = [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3];
const tetrahedron = { positions, index };

test('writes a core ZIP, exact-welds a facet-split mesh and retains names, units and source placement', () => {
  const first = {
    name: 'Washer & bolt <M3> "é"\t',
    positions: Float32Array.from(index.flatMap(i => positions.slice(i * 3, i * 3 + 3))),
    index: Uint32Array.from(index.keys()),
  };
  const second = {
    name: 'Far offset\u0000',
    positions: positions.map((v, i) => v + (i % 3 === 0 ? 25 : 0)),
    indices: index
  };
  const bytes = exportPrint3mf([first, second], [400, -60, 20]);
  const verify = `
from io import BytesIO
import sys
import xml.etree.ElementTree as ET
import zipfile

core = '{http://schemas.microsoft.com/3dmanufacturing/core/2015/02}'
opc = '{http://schemas.openxmlformats.org/package/2006/relationships}'
content = '{http://schemas.openxmlformats.org/package/2006/content-types}'
with zipfile.ZipFile(BytesIO(sys.stdin.buffer.read())) as package:
    assert package.testzip() is None
    assert set(package.namelist()) == {'[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model'}
    types = ET.fromstring(package.read('[Content_Types].xml'))
    defaults = {e.get('Extension'): e.get('ContentType') for e in types.findall(content + 'Default')}
    assert defaults['model'] == 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml'
    relations = ET.fromstring(package.read('_rels/.rels'))
    relation = relations.find(opc + 'Relationship')
    assert relation.get('Type') == 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel'
    model = ET.fromstring(package.read(relation.get('Target').lstrip('/')))
    assert model.tag == core + 'model' and model.get('unit') == 'millimeter'
    objects = model.find(core + 'resources').findall(core + 'object')
    assert [o.get('name') for o in objects] == ['Washer & bolt <M3> "é"\t', 'Far offset\ufffd']
    items = model.find(core + 'build').findall(core + 'item')
    assert len(items) == len(objects) == 2
    for i, (obj, item) in enumerate(zip(objects, items)):
        assert obj.get('id') == item.get('objectid') == str(i + 1)
        transform = list(map(float, item.get('transform').split()))
        assert transform == [1, 0, 0, 0, 1, 0, 0, 0, 1, 400, -60, 20]
        mesh = obj.find(core + 'mesh')
        verts = mesh.find(core + 'vertices').findall(core + 'vertex')
        tris = mesh.find(core + 'triangles').findall(core + 'triangle')
        assert len(verts) == len(tris) == 4
        bounds_min = [min(float(v.get(c)) for v in verts) + transform[9 + j] for j, c in enumerate('xyz')]
        assert bounds_min == [400 + 25 * i, -60, 20]
        assert all(0 <= int(t.get(c)) < len(verts) for t in tris for c in ('v1', 'v2', 'v3'))
`;
  execFileSync(process.env.STEP3_TEST_PYTHON || 'python', ['-B', '-c', verify], { input: bytes });
  assert.deepEqual(exportPrint3mf([first, second], [400, -60, 20]), bytes);
});

test('rejects open, misoriented, pinched, inward and geometrically degenerate input', () => {
  const openCube = {
    positions: [...positions, 1, 0, 1],
    index: [...index.slice(0, 9), 2, 0, 4],
  };
  assert.throws(() => exportPrint3mf([openCube]), /open boundary/);
  assert.throws(() => exportPrint3mf([{ positions, index: [0, 1, 2, ...index.slice(3)] }]), /inconsistently oriented/);
  assert.throws(() => exportPrint3mf([{ positions, index: [...index, 0, 2, 1] }]), /non-manifold edge/);
  const pinched = {
    positions: [...positions, 0, 0, 0, -1, 0, 0, 0, -1, 0, 0, 0, -1],
    index: [...index, ...index.map(i => i + 4)],
  };
  assert.throws(() => exportPrint3mf([pinched]), /non-manifold vertex/);
  assert.throws(() => exportPrint3mf([{ positions, index: [...index].reverse() }]), /inward-wound/);
  assert.throws(() => exportPrint3mf([{ positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 0, 1], index }]), /zero-area/);
  assert.throws(() => exportPrint3mf([{ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0], index }]), /enclosed volume/);
});

test('drops exactly collapsed triangles only if the remaining geometry is closed', () => {
  const withSeam = { positions: [...positions, 200, 0, 0], index: [...index, 0, 4, 0] };
  assert.deepEqual(exportPrint3mf([withSeam]), exportPrint3mf([tetrahedron]));
  const brokenSeam = { positions, index: [...index.slice(0, -3), 2, 0, 0] };
  assert.throws(() => exportPrint3mf([brokenSeam]), /fewer than four triangles/);
});

test('rejects malformed and oversized input before serialization', () => {
  assert.throws(() => exportPrint3mf([]), /at least one source mesh/);
  assert.throws(() => exportPrint3mf([tetrahedron], new Array(3)), /finite three-coordinate/);
  assert.throws(() => exportPrint3mf([{ positions: [NaN, ...positions.slice(1)], index }]), /non-finite coordinate/);
  assert.throws(() => exportPrint3mf([{ positions, index: [4, ...index.slice(1)] }]), /invalid vertex index/);
  assert.throws(() => exportPrint3mf(new Array(4097)), /4096 mesh objects/);
  assert.throws(() => exportPrint3mf([{ positions, index: new Uint32Array(3 * 250_001) }]), /250000 triangles/);
});
