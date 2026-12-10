const maxFacets = 16_000_000
const real = /^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)$/i
const isVector = vector => vector.length === 3 && vector.every(value => real.test(value) && Number.isFinite(Number(value)))

function coordinate(value) {
  if (!Number.isFinite(Math.fround(value))) throw Error('STL contains an invalid vertex.')
  return value
}

function readAscii(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  let capacity = Math.min(maxFacets * 9, Math.max(9000, Math.ceil(bytes.length / 22) * 9))
  let values = new Float32Array(capacity)
  let length = 0
  let state = 'header'
  let vertices = 0
  let pos = 0
  const n = text.length
  while (pos < n) {
    let end = text.indexOf('\n', pos)
    if (end === -1) end = n
    const line = text.slice(pos, end).trim()
    pos = end + 1
    if (!line) continue
    const parts = line.split(/\s+/)
    const word = parts[0]
    const args = parts.slice(1)
    if (word === 'solid' && (state === 'header' || state === 'end')) state = 'facet'
    else if (word === 'endsolid' && state === 'facet') state = 'end'
    else if (word === 'facet' && state === 'facet' && args[0] === 'normal' && isVector(args.slice(1))) state = 'loop'
    else if (word === 'outer' && state === 'loop' && args.length === 1 && args[0] === 'loop') {
      vertices = 0
      state = 'vertex'
    } else if (word === 'vertex' && state === 'vertex' && vertices < 3 && isVector(args)) {
      if (length + 3 > maxFacets * 9) throw Error('STL exceeds the browser triangle limit.')
      if (length + 3 > capacity) {
        capacity = Math.min(maxFacets * 9, capacity * 2)
        const next = new Float32Array(capacity)
        next.set(values)
        values = next
      }
      values[length++] = coordinate(Number(args[0]))
      values[length++] = coordinate(Number(args[1]))
      values[length++] = coordinate(Number(args[2]))
      vertices++
    } else if (word === 'endloop' && state === 'vertex' && vertices === 3 && !args.length) state = 'endfacet'
    else if (word === 'endfacet' && state === 'endfacet' && !args.length) state = 'facet'
    else throw Error('Invalid ASCII STL facet structure.')
  }
  if (state !== 'end' || !length) throw Error('STL contains no complete triangular surface.')
  return values.subarray(0, length).slice()
}

export function parseStl(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = bytes.length >= 84 ? view.getUint32(80, true) : 0
  let positions
  if (bytes.length >= 84 && bytes.length === 84 + count * 50) {
    if (!count || count > maxFacets) throw Error(`STL must contain 1 to ${maxFacets.toLocaleString()} triangles.`)
    positions = new Float32Array(count * 9)
    for (let facet = 0; facet < count; facet++) {
      const offset = 96 + facet * 50
      const base = facet * 9
      for (let i = 0; i < 9; i++) {
        positions[base + i] = coordinate(view.getFloat32(offset + i * 4, true))
      }
    }
  } else {
    if (!/^\s*solid(?:\s|$)/.test(new TextDecoder().decode(bytes.subarray(0, 256)))) {
      throw Error('STL has an invalid binary length or ASCII header.')
    }
    positions = readAscii(bytes)
  }
  const vertexCount = positions.length / 3
  const index = new Uint32Array(vertexCount)
  for (let i = 0; i < vertexCount; i++) index[i] = i
  return { positions, index }
}
