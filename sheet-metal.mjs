const bendRadians = Math.PI / 2
const bendSegments = 24
const maxLengthMm = 1000
const minLengthMm = 0.1
const fields = [
  { key: 'width', label: 'Width (mm)', value: 40 },
  { key: 'flangeA', label: 'Flange A (mm)', value: 55 },
  { key: 'flangeB', label: 'Flange B (mm)', value: 35 },
  { key: 'thickness', label: 'Thickness (mm)', value: 2 },
  { key: 'insideRadius', label: 'Inside radius (mm)', value: 3 },
  { key: 'kFactor', label: 'K-factor', value: 0.4 },
]

export function buildSheetMetalBracket(input) {
  const dimensions = {}
  for (const { key, label } of fields) {
    const value = input?.[key]
    const [min, max] = key === 'kFactor' ? [0, 1] : [minLengthMm, maxLengthMm]
    if (!Number.isFinite(value) || value < min || value > max) {
      throw Error(`${label} must be between ${min} and ${max}.`)
    }
    dimensions[key] = value
  }
  const { width, flangeA, flangeB, thickness, insideRadius, kFactor } = dimensions
  const outsideRadius = insideRadius + thickness
  const bendAllowance = bendRadians * (insideRadius + kFactor * thickness)
  const bendEnd = flangeA + bendAllowance
  return {
    dimensions,
    units: 'mm',
    flangeConvention: 'straight tangent-to-free-edge length',
    bendAngleDegrees: 90,
    bendAllowance,
    bendStations: { start: flangeA, center: flangeA + bendAllowance / 2, end: bendEnd },
    flatLength: bendEnd + flangeB,
    foldedBounds: [flangeA + outsideRadius, width, outsideRadius + flangeB],
    foldedMesh: {
      bendSegments,
      maxChordDeviation: outsideRadius * (1 - Math.cos(bendRadians / (2 * bendSegments))),
    },
  }
}

export function exportSheetMetalDxf(input) {
  const { dimensions, bendAllowance, bendStations, flatLength } = buildSheetMetalBracket(input)
  const { width, insideRadius, thickness, kFactor } = dimensions
  const groups = []
  const add = (...pairs) => groups.push(...pairs)
  const entity = (type, layer, subclass) => add(0, type, 100, 'AcDbEntity', 8, layer, 100, subclass)
  const line = (layer, x) => {
    entity('LINE', layer, 'AcDbLine')
    add(10, x, 20, 0, 30, 0, 11, x, 21, width, 31, 0)
  }
  const layers = [['CUT', 7], ['BEND_CENTER', 1], ['BEND_TANGENT', 4], ['BEND_INFO', 7]]
  add(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC')
  add(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 100, 'AcDbSymbolTable', 70, layers.length)
  for (const [name, color] of layers) {
    add(0, 'LAYER', 100, 'AcDbSymbolTableRecord', 100, 'AcDbLayerTableRecord', 2, name,
      70, 0, 62, color, 6, 'CONTINUOUS')
  }
  add(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES')
  entity('LWPOLYLINE', 'CUT', 'AcDbPolyline')
  add(90, 4, 70, 1, 10, 0, 20, 0, 10, flatLength, 20, 0,
    10, flatLength, 20, width, 10, 0, 20, width)
  line('BEND_TANGENT', bendStations.start)
  line('BEND_CENTER', bendStations.center)
  line('BEND_TANGENT', bendStations.end)
  const textHeight = Math.max(0.001, Math.min(width / 12, 3))
  entity('TEXT', 'BEND_INFO', 'AcDbText')
  add(10, 0, 20, width + 2 * textHeight, 30, 0, 40, textHeight,
    1, `BEND UP 90 DEG | R ${insideRadius} | T ${thickness} | K ${kFactor} | BA ${bendAllowance.toPrecision(8)} mm`,
    50, 0, 100, 'AcDbText', 73, 0, 0, 'ENDSEC', 0, 'EOF')
  return `${groups.join('\r\n')}\r\n`
}

function foldedSections({ flangeA, flangeB, insideRadius, thickness }) {
  const outsideRadius = insideRadius + thickness
  // Each station is a pair of [x, z] points on the outside and inside surfaces.
  const sections = [[[0, 0], [0, thickness]]]
  for (let step = 0; step <= bendSegments; step++) {
    const angle = bendRadians * step / bendSegments
    const sine = Math.sin(angle)
    const cosine = Math.cos(angle)
    sections.push([outsideRadius, insideRadius].map(radius => [
      flangeA + radius * sine, outsideRadius - radius * cosine,
    ]))
  }
  sections.push([[flangeA + outsideRadius, outsideRadius + flangeB],
    [flangeA + insideRadius, outsideRadius + flangeB]])
  return sections
}

export function exportSheetMetalStl(input) {
  const { dimensions } = buildSheetMetalBracket(input)
  const rings = foldedSections(dimensions).map(([outer, inner]) => [
    [outer[0], 0, outer[1]], [outer[0], dimensions.width, outer[1]],
    [inner[0], dimensions.width, inner[1]], [inner[0], 0, inner[1]],
  ])
  const count = (rings.length - 1) * 8 + 4
  const bytes = new Uint8Array(84 + 50 * count)
  bytes.set(new TextEncoder().encode('step3 CAD single-bend bracket; coordinates in millimetres'))
  const view = new DataView(bytes.buffer)
  view.setUint32(80, count, true)
  let offset = 84
  const triangle = (a, b, c) => {
    const [ux, uy, uz] = b.map((value, axis) => value - a[axis])
    const [vx, vy, vz] = c.map((value, axis) => value - a[axis])
    const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
    const scale = Math.hypot(...normal)
    const values = [normal.map(value => value / scale), a, b, c].flat()
    values.forEach((value, axis) => view.setFloat32(offset + axis * 4, value, true))
    offset += 50
  }
  const quad = (a, b, c, d) => {
    triangle(a, b, c)
    triangle(a, c, d)
  }
  const [a, b, c, d] = rings[0]
  quad(a, d, c, b)
  for (let i = 1; i < rings.length; i++) {
    const ring = rings[i - 1]
    const next = rings[i]
    for (let side = 0; side < 4; side++) {
      const end = (side + 1) % 4
      quad(ring[side], ring[end], next[end], next[side])
    }
  }
  quad(...rings.at(-1))
  return bytes
}

function setViewBox(svg, width, height) {
  const inset = Math.max(width, height) / 25
  svg.setAttribute('viewBox', `${-inset} ${-inset} ${width + 2 * inset} ${height + 2 * inset}`)
}

export function installSheetMetal(host, { notice, download, openFile }) {
  host.innerHTML = `
    <header class="help-header">
      <h2>Sheet metal bracket</h2>
      <button type="button" data-close>Close</button>
    </header>
    <div class="help-body">
      <p>Single 90° bend. Measure each straight flange from the bend tangent to its free edge. Enter the K-factor for your forming process.</p>
      <form><dl>
        ${fields.map(({ key, label, value }) => `<dt><label for="sheet-metal-${key}">${label}</label></dt>
          <dd><input id="sheet-metal-${key}" name="${key}" type="number" size="10" step="any" value="${value}" required></dd>`).join('')}
      </dl></form>
      <p data-status role="status"></p>
      <div data-previews>
        <h3>Folded section</h3>
        <svg data-folded width="100%" height="95" role="img" aria-label="Bracket side profile">
          <polygon fill="currentColor" fill-opacity=".3" stroke="currentColor" vector-effect="non-scaling-stroke"/>
        </svg>
        <h3>Flat pattern</h3>
        <svg data-flat width="100%" height="85" role="img" aria-label="Flat bracket with a dashed center bend line and dotted tangent lines">
          <rect fill="currentColor" fill-opacity=".08" stroke="currentColor" vector-effect="non-scaling-stroke"/>
          <path data-tangent fill="none" stroke="currentColor" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/>
          <path data-center fill="none" stroke="currentColor" stroke-dasharray="7 4" vector-effect="non-scaling-stroke"/>
        </svg>
      </div>
      <button type="button" data-dxf>Download flat DXF</button>
      <button type="button" data-stl>Open folded mesh</button>
    </div>`
  const form = host.querySelector('form')
  const status = host.querySelector('[data-status]')
  const previews = host.querySelector('[data-previews]')
  const folded = host.querySelector('[data-folded]')
  const flat = host.querySelector('[data-flat]')
  const dxf = host.querySelector('[data-dxf]')
  const stl = host.querySelector('[data-stl]')
  const read = () => Object.fromEntries(fields.map(({ key }) => [key, form.elements.namedItem(key).valueAsNumber]))
  const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 5 })

  function update() {
    try {
      const bracket = buildSheetMetalBracket(read())
      const { dimensions, flatLength, bendAllowance, bendStations, foldedBounds, foldedMesh } = bracket
      const { width } = dimensions
      status.textContent = `Blank ${format.format(flatLength)} × ${format.format(width)} mm · Bend allowance ${format.format(bendAllowance)} mm · Folded mesh chord deviation ≈ ${foldedMesh.maxChordDeviation.toPrecision(3)} mm`
      const sections = foldedSections(dimensions)
      const profile = sections.map(([outside]) => outside).concat(sections.reverse().map(([, inside]) => inside))
      const points = profile.map(([x, z]) => `${x},${foldedBounds[2] - z}`).join(' ')
      folded.querySelector('polygon').setAttribute('points', points)
      setViewBox(folded, foldedBounds[0], foldedBounds[2])
      const outline = flat.querySelector('rect')
      outline.setAttribute('width', flatLength)
      outline.setAttribute('height', width)
      flat.querySelector('[data-tangent]').setAttribute('d', `M ${bendStations.start} 0 V ${width} M ${bendStations.end} 0 V ${width}`)
      flat.querySelector('[data-center]').setAttribute('d', `M ${bendStations.center} 0 V ${width}`)
      setViewBox(flat, flatLength, width)
      previews.hidden = dxf.disabled = stl.disabled = false
    } catch (error) {
      status.textContent = error.message
      previews.hidden = dxf.disabled = stl.disabled = true
    }
  }

  form.addEventListener('submit', event => event.preventDefault())
  form.addEventListener('input', update)
  host.querySelector('[data-close]').onclick = () => host.close()
  dxf.onclick = () => {
    try {
      download(new Blob([exportSheetMetalDxf(read())], { type: 'application/dxf' }), 'Sheet metal bracket flat.dxf')
    } catch (error) { notice(error.message, true) }
  }
  stl.onclick = async () => {
    try {
      const name = 'Sheet metal bracket folded (mm).stl'
      const file = new File([exportSheetMetalStl(read())], name, { type: 'model/stl' })
      host.close()
      await openFile(file, { throwOnError: true })
    } catch (error) { notice(error.message, true) }
  }
  return {
    open() {
      update()
      if (!host.open) host.showModal()
    },
  }
}
