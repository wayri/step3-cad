const maxFacets = 170_000
const real = /^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)$/i
const isVector = vector => vector.length === 3 && vector.every(value => real.test(value) && Number.isFinite(Number(value)))

function coordinate(value) {
  if (!Number.isFinite(Math.fround(value))) throw Error('STL contains an invalid vertex.')
  return value
}

function readAscii(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const values = []
  let state = 'header'
  let vertices = 0
  for (const [line] of text.matchAll(/[^\r\n]+/g)) {
    if (!line.trim()) continue
    const [word, ...args] = line.trim().split(/\s+/)
    if (word === 'solid' && ['header', 'end'].includes(state)) state = 'facet'
    else if (word === 'endsolid' && state === 'facet') state = 'end'
    else if (word === 'facet' && state === 'facet' && args[0] === 'normal' && isVector(args.slice(1))) state = 'loop'
    else if (word === 'outer' && state === 'loop' && args.join(' ') === 'loop') {
      vertices = 0
      state = 'vertex'
    } else if (word === 'vertex' && state === 'vertex' && vertices < 3 && isVector(args)) {
      if (values.length === maxFacets * 9) throw Error('STL exceeds the browser triangle limit.')
      values.push(...args.map(value => coordinate(Number(value))))
      vertices++
    } else if (word === 'endloop' && state === 'vertex' && vertices === 3 && !args.length) state = 'endfacet'
    else if (word === 'endfacet' && state === 'endfacet' && !args.length) state = 'facet'
    else throw Error('Invalid ASCII STL facet structure.')
  }
  if (state !== 'end' || !values.length) throw Error('STL contains no complete triangular surface.')
  return Float32Array.from(values)
}

export function parseStl(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = bytes.length >= 84 ? view.getUint32(80, true) : 0
  let positions
  if (bytes.length >= 84 && bytes.length === 84 + count * 50) {
    if (!count || count > maxFacets) throw Error('STL must contain 1 to 170,000 triangles.')
    positions = new Float32Array(count * 9)
    for (let facet = 0; facet < count; facet++) {
      const offset = 96 + facet * 50
      for (let i = 0; i < 9; i++) positions[facet * 9 + i] = coordinate(view.getFloat32(offset + i * 4, true))
    }
  } else {
    if (!/^\s*solid(?:\s|$)/.test(new TextDecoder().decode(bytes.subarray(0, 256)))) {
      throw Error('STL has an invalid binary length or ASCII header.')
    }
    positions = readAscii(bytes)
  }
  const index = Uint32Array.from({ length: positions.length / 3 }, (_, i) => i)
  return { positions, index }
}
