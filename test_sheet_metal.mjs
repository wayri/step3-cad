import assert from 'node:assert/strict'
import test from 'node:test'
import { parseDxf } from './drawing-viewer.mjs'
import { buildSheetMetalBracket, exportSheetMetalDxf, exportSheetMetalStl } from './sheet-metal.mjs'
import { parseStl } from './stl-mesh.mjs'

const input = { width: 40, flangeA: 55, flangeB: 35, thickness: 2, insideRadius: 3, kFactor: 0.4 }
const near = (actual, expected, absoluteTolerance = 1e-10) => assert.ok(Math.abs(actual - expected) <= absoluteTolerance, `${actual} ≈ ${expected}`)

test('straight flange dimensions drive an independently computed neutral-axis flat pattern', () => {
  const bracket = buildSheetMetalBracket(input)
  const allowance = Math.PI * 3.8 / 2
  near(bracket.flatLength, 90 + allowance)
  near(bracket.bendAllowance, allowance)
  assert.deepEqual(bracket.foldedBounds, [60, 40, 40])
  assert.equal(bracket.bendAngleDegrees, 90)
  assert.equal(bracket.units, 'mm')

  const edited = { ...input, kFactor: 0.75, flangeB: 45 }
  const regenerated = buildSheetMetalBracket(edited)
  near(regenerated.flatLength, 100 + Math.PI * 4.5 / 2)
  assert.deepEqual(regenerated.foldedBounds, [60, 40, 50])
  assert.deepEqual(exportSheetMetalStl({ ...input, kFactor: 0.75 }), exportSheetMetalStl(input))

  for (const badInput of [{ ...input, width: 0 }, { ...input, thickness: Infinity },
    { ...input, flangeB: '35' }, { ...input, insideRadius: NaN }, { ...input, kFactor: 1.01 }, null]) {
    assert.throws(() => buildSheetMetalBracket(badInput), /must be between/)
  }
})

test('flat DXF reopens with metric units, the cut loop, bend stations and an isolated callout', () => {
  const flatDxf = exportSheetMetalDxf(input)
  assert.match(flatDxf, /\$INSUNITS\r\n70\r\n4\r\n/)
  const { shapes, layers, omitted, simplified } = parseDxf(flatDxf)
  assert.equal(omitted.size, 0)
  assert.equal(simplified.size, 0)
  assert.deepEqual(layers, ['CUT', 'BEND_TANGENT', 'BEND_CENTER', 'BEND_INFO'])
  const [cut, start, center, end, callout] = shapes
  const allowance = Math.PI * 3.8 / 2
  assert.equal(cut.type, 'LWPOLYLINE')
  assert.equal(cut.closed, true)
  assert.deepEqual(cut.points.map(([, y]) => y), [0, 0, 40, 40])
  for (const [index, x] of [0, 90 + allowance, 90 + allowance, 0].entries()) near(cut.points[index][0], x)
  for (const [line, x] of [[start, 55], [center, 55 + allowance / 2], [end, 55 + allowance]]) {
    assert.equal(line.type, 'LINE')
    assert.deepEqual(line.points.map(([, y]) => y), [0, 40])
    line.points.forEach(([actual]) => near(actual, x))
  }
  assert.match(callout.content, /BEND UP 90 DEG \| R 3 \| T 2 \| K 0\.4 \| BA .* mm/)
  assert.ok(callout.points[0][1] > input.width)
})

test('folded binary STL imports as a closed outward-facing mesh with expected bounds and volume', () => {
  const { positions } = parseStl(exportSheetMetalStl(input))
  assert.equal(positions.length / 9, 212)
  const edges = new Map()
  const bounds = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]]
  let volume = 0
  for (let offset = 0; offset < positions.length; offset += 9) {
    const vertices = [0, 3, 6].map(index => positions.slice(offset + index, offset + index + 3))
    const strings = vertices.map(vertex => vertex.join(','))
    assert.equal(new Set(strings).size, 3)
    for (let side = 0; side < 3; side++) {
      const a = strings[side]
      const b = strings[(side + 1) % 3]
      const key = [a, b].sort().join('/')
      const [count, order] = edges.get(key) ?? [0, 0]
      edges.set(key, [count + 1, order + (a < b ? 1 : -1)])
    }
    for (const vertex of vertices) {
      vertex.forEach((coordinate, axis) => {
        bounds[0][axis] = Math.min(bounds[0][axis], coordinate)
        bounds[1][axis] = Math.max(bounds[1][axis], coordinate)
      })
    }
    const [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] = vertices
    volume += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6
  }
  for (const halfEdges of edges.values()) assert.deepEqual(halfEdges, [2, 0])
  assert.deepEqual(bounds, [[0, 0, 0], [60, 40, 40]])
  const polygonBendArea = 24 * Math.sin(Math.PI / 48) * (5 ** 2 - 3 ** 2) / 2
  near(volume, (90 * 2 + polygonBendArea) * 40, 0.001)
})
