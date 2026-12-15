import {DrawingMeasure} from './drawing-measure.mjs'
import {icon} from './ui-icons.mjs';
import {ViewAnnotations} from './annotations.mjs';
const extensions = new Set(['pdf', 'svg', 'png', 'jpg', 'jpeg', 'dxf'])
const maxFileBytes = 32 * 1024 * 1024
const maxDxfBytes = 8 * 1024 * 1024
const maxSide = 4096
const maxPixels = 12_000_000
const maxPdfImageChars = 23 * 1024 * 1024
const tau = Math.PI * 2
const palettes = ['#182f46', '#075e9d', '#a33b58', '#266441', '#854600', '#634298']
const darkViewportColors = ['#e0e9f5', '#82c5ff', '#f69cba', '#82d3ac', '#f2c279', '#c8b1f0']

const extensionOf = name => name.split('.').at(-1).toLowerCase()
export const isDrawingFile = value => extensions.has(extensionOf(typeof value === 'string' ? value : value?.name ?? ''))
const xml = value => String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;'})[ch])
const angle = degrees => degrees * Math.PI / 180
const groupValue = (groups, code, fallback) => groups.find(group => group.code === code)?.value ?? fallback
function number(groups, code, fallback = NaN) {
  const value = groupValue(groups, code, fallback)
  return value === '' ? NaN : Number(value)
}
const point = (groups, x = 10, y = 20) => [number(groups, x), number(groups, y)]

function decodeEntity(type, groups) {
  const n = (code, fallback) => number(groups, code, fallback)
  const base = { type, layer: groupValue(groups, 8, '0') || '0' }
  if ([210, 220, 230].some((code, i) => n(code, i === 2 ? 1 : 0) !== (i === 2 ? 1 : 0))) return null
  if (type === 'LINE') return { ...base, points: [point(groups), point(groups, 11, 21)] }
  if (type === 'CIRCLE' || type === 'ARC') {
    const start = type === 'ARC' ? angle(n(50)) : 0
    const delta = type === 'ARC' ? ((angle(n(51)) - start) % tau + tau) % tau : tau
    return { ...base, points: [point(groups)], radius: n(40), start, delta }
  }
  if (type === 'LWPOLYLINE') {
    const points = []
    for (const { code, value } of groups) {
      if (code === 10) points.push([Number(value || 'NaN'), NaN])
      if (code === 20 && points.length) points.at(-1)[1] = Number(value || 'NaN')
    }
    return { ...base, points, closed: Boolean(n(70, 0) & 1),
      simplified: groups.some(({ code, value }) => [40, 41, 42, 43].includes(code) && Number(value) !== 0) }
  }
  if (type === 'TEXT') {
    const text = groupValue(groups, 1, '')
    const content = text.slice(0, 512).replace(/[\u0000-\u001f\ufffe\uffff]/g, '')
    return { ...base, points: [point(groups)], content, size: n(40), rotation: n(50, 0),
      simplified: Boolean(n(72, 0) || n(73, 0) || n(51, 0) || n(41, 1) !== 1 || content.includes('%%') || content !== text) }
  }
  return null
}

export function parseDxf(source) {
  if (source.length > maxDxfBytes || source.includes('\0')) throw new Error('Expected a bounded ASCII DXF file')
  const rows = source.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)
  if (rows.at(-1) === '') rows.pop()
  if (rows.length % 2) throw new Error('DXF contains an incomplete group pair')
  let header=false, insunits=0, readUnits=false
  let inEntities = false
  let expectingSection = false
  let sawEntities = false
  let entity = null
  let legacy = null
  const shapes = []
  const omitted = new Map()
  const simplified = new Map()
  const increment = (counts, type) => counts.set(type, (counts.get(type) ?? 0) + 1)

  function add(shape, type) {
    if (!shape || !shape.points.length || !shape.points.every(p => p.every(n => Number.isFinite(n) && Math.abs(n) <= 1e12))
      || (shape.radius !== undefined && !(shape.radius > 0 && shape.radius <= 1e12 && shape.delta > 0))
      || (shape.size !== undefined && !(shape.size > 0 && shape.size <= 1e12 && Number.isFinite(shape.rotation)))
      || ((shape.type === 'LWPOLYLINE' || shape.type === 'POLYLINE') && shape.points.length < 2)) {
      increment(omitted, type)
      return
    }
    if (shape.simplified) increment(simplified, type)
    shapes.push(shape)
    if (shapes.length > 25000) throw new Error('DXF exceeds the 25,000 supported entity limit')
  }

  function finish() {
    if (!entity) return
    const { type, groups } = entity
    if (type === 'POLYLINE') {
      if (legacy) increment(omitted, 'POLYLINE')
      const flags = number(groups, 70, 0)
      legacy = { type, layer: groupValue(groups, 8, '0') || '0', points: [], closed: Boolean(flags & 1),
        invalid: Boolean(flags & (8 | 16 | 64)), simplified: Boolean(flags & (2 | 4)) }
    } else if (type === 'VERTEX' && legacy) {
      legacy.points.push(point(groups))
      legacy.simplified ||= [40, 41, 42].some(code => number(groups, code, 0) !== 0)
    } else if (type === 'SEQEND' && legacy) {
      add(legacy.invalid ? null : legacy, 'POLYLINE')
      legacy = null
    } else {
      if (legacy) increment(omitted, 'POLYLINE')
      legacy = null
      add(decodeEntity(type, groups), type)
    }
    entity = null
  }

  for (let offset = 0; offset < rows.length; offset += 2) {
    const codeText = rows[offset].trim()
    if (!/^\d{1,4}$/.test(codeText)) throw new Error('DXF contains an invalid group code')
    const code = Number(codeText)
    const value = rows[offset + 1].trim()
    if (header && readUnits && code===70) insunits=Number(value)
    readUnits=header && code===9 && value==='$INSUNITS'
    if (expectingSection) {
      if (code !== 2) throw new Error('DXF section has no name')
      header=value==='HEADER'
      inEntities = value === 'ENTITIES'
      sawEntities ||= inEntities
      expectingSection = false
    } else if (code === 0 && value === 'SECTION') {
      finish()
      expectingSection = true
    } else if (code === 0 && (value === 'ENDSEC' || value === 'EOF')) {
      finish()
      header=false
      if (legacy) increment(omitted, 'POLYLINE')
      legacy = null
      inEntities = false
    } else if (inEntities && code === 0) {
      finish()
      entity = { type: value.slice(0, 80), groups: [] }
    } else if (entity && [1, 8, 10, 11, 20, 21, 40, 41, 42, 43, 50, 51, 70, 72, 73, 210, 220, 230].includes(code)) {
      entity.groups.push({ code, value })
    }
  }
  finish()
  if (legacy) increment(omitted, 'POLYLINE')
  if (!sawEntities) throw new Error('DXF contains no ENTITIES section')
  return { insunits, shapes, layers: [...new Set(shapes.map(shape => shape.layer))], omitted, simplified }
}

function boundsOf(shapes) {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  function include(x, y) {
    box.minX = Math.min(box.minX, x)
    box.minY = Math.min(box.minY, y)
    box.maxX = Math.max(box.maxX, x)
    box.maxY = Math.max(box.maxY, y)
  }
  for (const shape of shapes) {
    for (const [x, y] of shape.points) include(x, -y)
    const [x, y] = shape.points[0]
    if (shape.radius) {
      for (const a of [shape.start, shape.start + shape.delta, 0, tau / 4, tau / 2, 3 * tau / 4]) {
        if (((a - shape.start) % tau + tau) % tau <= shape.delta + 1e-9) {
          include(x + shape.radius * Math.cos(a), -y - shape.radius * Math.sin(a))
        }
      }
    }
    if (shape.size) {
      const rotation = -angle(shape.rotation)
      const right = shape.content.length * shape.size
      for (const [dx, dy] of [[0, -shape.size], [right, -shape.size], [right, shape.size / 4], [0, shape.size / 4]]) {
        include(x + dx * Math.cos(rotation) - dy * Math.sin(rotation), -y + dx * Math.sin(rotation) + dy * Math.cos(rotation))
      }
    }
  }
  return box
}

function dxfBounds(model) {
  if (!model.shapes.length) throw new Error('DXF contains no supported geometry')
  const { minX, minY, maxX, maxY } = boundsOf(model.shapes)
  const extent = Math.max(maxX - minX, maxY - minY) || 1
  const padding = extent * 0.03
  return { x: minX - padding, y: minY - padding, width: maxX - minX + padding * 2,
    height: maxY - minY + padding * 2, extent }
}

export function dxfToSvg(model, hiddenLayers = new Set(), { dark = false, hover = false } = {}) {
  const { x, y, width, height, extent } = dxfBounds(model)
  const palette = dark ? darkViewportColors : palettes
  const colors = new Map(model.layers.map((layer, index) => [layer, palette[index % palette.length]]))
  const output = model.shapes.filter(shape => !hiddenLayers.has(shape.layer)).map(shape => {
    const [x, y] = shape.points[0]
    const stroke = colors.get(shape.layer)
    const target = hover ? ' data-dxf-entity="' + xml(shape.type + ' · ' + shape.layer) + '"' : ''
    if (shape.type === 'TEXT') {
      return '<text' + target + ' x="' + x + '" y="' + -y + '" transform="rotate(' + -shape.rotation + ' ' + x + ' ' + -y + ')" fill="' + stroke + '" stroke="none" font-family="sans-serif" font-size="' + shape.size + '">' + xml(shape.content) + '</text>'
    }
    if (shape.type === 'CIRCLE') return '<circle' + target + ' cx="' + x + '" cy="' + -y + '" r="' + shape.radius + '" stroke="' + stroke + '"/>'
    if (shape.type === 'ARC') {
      const { start, radius, delta } = shape
      const coord = a => (x + radius * Math.cos(a)) + ' ' + (-y - radius * Math.sin(a))
      return '<path' + target + ' d="M ' + coord(start) + ' A ' + radius + ' ' + radius + ' 0 ' + Number(delta > Math.PI) + ' 0 ' + coord(start + delta) + '" stroke="' + stroke + '"/>'
    }
    const tag = shape.closed ? 'polygon' : 'polyline'
    return '<' + tag + target + ' points="' + shape.points.map(([px, py]) => px + ',' + -py).join(' ') + '" stroke="' + stroke + '"/>'
  })
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + Math.ceil(width / Math.max(width, height) * 2000) +
    '" height="' + Math.ceil(height / Math.max(width, height) * 2000) + '" viewBox="' + [x, y, width, height].join(' ') +
    '"><g fill="none" stroke-width="' + (extent / 950) +
    '" stroke-linecap="round" stroke-linejoin="round">' + output.join('') + '</g></svg>'
}


function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function describe(counts) {
  return [...counts].slice(0, 8).map(([type, count]) => type + ' × ' + count).join(', ')
    + (counts.size > 8 ? ', …' : '')
}

function total(counts) {
  return [...counts.values()].reduce((sum, count) => sum + count, 0)
}

function boundedSize(width, height, preferredScale = 1) {
  if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) throw new Error('Drawing has an invalid page size')
  const scale = Math.min(preferredScale, maxSide / width, maxSide / height, Math.sqrt(maxPixels / (width * height)))
  return [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale)), scale]
}

async function imageCanvas(blob, transparent = false) {
  const url = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const [width, height] = boundedSize(image.naturalWidth, image.naturalHeight)
    const canvas = el('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d', { alpha: transparent })
    if (!transparent) {
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, width, height)
    }
    ctx.drawImage(image, 0, 0, width, height)
    return canvas
  } finally {
    URL.revokeObjectURL(url)
  }
}

function pdfImage(canvas) {
  const original = canvas.toDataURL('image/png')
  if (original.length <= maxPdfImageChars) return original

  // PNG compression varies with the artwork. Bound the retry even for noisy images.
  const scale = Math.sqrt(3_500_000 / (canvas.width * canvas.height))
  const reduced = el('canvas')
  reduced.width = Math.max(1, Math.floor(canvas.width * scale))
  reduced.height = Math.max(1, Math.floor(canvas.height * scale))
  reduced.getContext('2d', { alpha: false }).drawImage(canvas, 0, 0, reduced.width, reduced.height)
  return reduced.toDataURL('image/png')
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob)
  const anchor = el('a')
  anchor.href = url
  anchor.download = filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

export class DrawingViewer {
  constructor(container, { tools, annotationToolbar, annotationButton, notice = () => {} }) {
    this.notice = notice
    this.revision = 0
    this.renderRevision = 0
    const root = this.root = el('section', 'drawing-viewer')
    root.setAttribute('aria-label', 'Drawing preview')
    const zoomOut = this.button('−', 'Zoom out', () => this.zoomBy(0.8))
    const zoomIn = this.button('+', 'Zoom in', () => this.zoomBy(1.25))
    const fit = this.button('Fit', 'Fit drawing', () => this.fit())
    this.pageField = el('label', 'drawing-field', 'Page')
    this.pages = el('select')
    this.pages.addEventListener('change', () => this.draw(true).catch(error => this.renderError(error)))
    this.pageField.append(this.pages)
    this.layerButton = this.button('Layers', 'Toggle drawing layers', () => this.setLayersVisible(this.layers.hidden))
    this.original = this.button('Download original', 'Download original drawing', () => {
      if (this.file) download(this.file, this.file.name)
    })
    this.svgButton = this.button('SVG', 'Download drawing as SVG', () => this.exportSvg())
    this.pngButton = this.button('PNG', 'Download current drawing page as PNG', () => this.exportPng())
    this.pdfButton = this.button('Raster PDF', 'Download current drawing page as raster PDF', () => this.exportPdf())
    tools.append(zoomOut, zoomIn, fit, this.pageField, this.layerButton, this.original, this.svgButton, this.pngButton, this.pdfButton)
    this.status = el('p', 'drawing-warning')
    this.status.setAttribute('role', 'status')
    const main = el('div', 'drawing-main')
    this.stage = el('div', 'drawing-stage')
    this.stage.tabIndex = 0
    this.stage.setAttribute('role', 'region')
    this.stage.setAttribute('aria-label', 'Drawing. Arrow keys pan, plus and minus zoom, Home fits.')
    this.layers = el('aside', 'drawing-layers')
    this.layers.setAttribute('aria-label', 'Visible drawing layers')
    main.append(this.stage, this.layers)
    const overlay = this.overlay = el('canvas', 'drawing-annotation-layer')
    overlay.setAttribute('aria-label', 'Drawing annotation overlay')
    const viewer = this
    this.annotations = new ViewAnnotations({ get canvas() { return viewer.canvas } }, overlay,
      annotationToolbar, annotationButton, { drawing: true })
    this.hoverLabel = el('span', 'drawing-hover-label')
    this.hoverLabel.hidden = true
    root.append(main, this.status, this.hoverLabel, annotationToolbar)
    container.append(root)
    this.measure = new DrawingMeasure(this,document.getElementById('measure'))
    annotationButton.addEventListener('click',()=>this.measure.toggle(false),true)
    this.bindNavigation()
    this.resize = new ResizeObserver(() => { if (this.canvas && this.fitted) this.fit(); else this.measure.paint() })
    this.resize.observe(this.stage)
    this.close()
  }

  button(label, description, action) {
    const names={'Zoom out':'minus','Zoom in':'plus','Fit drawing':'fit','Toggle drawing layers':'layers','Download original drawing':'export','Download drawing as SVG':'code','Download current drawing page as PNG':'image','Download current drawing page as raster PDF':'document'};
    const button = el('button', 'drawing-tool');button.append(icon(names[description]||'document'));if(['SVG','PNG','Raster PDF'].includes(label))button.append(el('span','',label==='Raster PDF'?'PDF':label));else button.classList.add('icon-button')
    button.type = 'button'
    button.title = description
    button.setAttribute('aria-label', description)
    button.addEventListener('click', () => Promise.resolve().then(action).catch(error => this.renderError(error)))
    return button
  }

  setStatus(value) {
    this.status.textContent = value
    this.status.hidden = !value
  }

  static supports(file) { return isDrawingFile(file) }

  async open(file) {
    this.close()
    const revision = this.revision
    const type = extensionOf(file.name)
    if (!extensions.has(type)) throw new Error('Unsupported drawing format')
    if (file.size > (type === 'dxf' ? maxDxfBytes : maxFileBytes)) throw new Error('Drawing exceeds the preview file size limit')
    this.file = file
    this.type = type
    this.root.hidden = false
    this.stage.classList.toggle('drawing-world', type === 'dxf')
    this.original.disabled = false
    this.setStatus('Opening drawing…')
    try {
      if (type === 'pdf') {
        const pdfjs = await import('/vendor/pdfjs/build/pdf.min.mjs')
        pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/build/pdf.worker.min.mjs'
        const data = new Uint8Array(await file.arrayBuffer())
        if (revision !== this.revision) return
        const loading = pdfjs.getDocument({ data, isEvalSupported: false, maxImageSize: maxPixels,
          cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true,
          standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
          wasmUrl: '/vendor/pdfjs/wasm/', useSystemFonts: true })
        this.loading = loading
        const pdf = await loading.promise
        if (revision !== this.revision) return
        this.pdf = pdf
        this.pages.replaceChildren()
        for (let i = 1; i <= pdf.numPages; i++) {
          this.pages.append(new Option(i + ' of ' + pdf.numPages, String(i)))
        }
        this.pageField.hidden = pdf.numPages < 2
      } else if (type === 'dxf') {
        const source = await file.text()
        if (revision !== this.revision) return
        this.model = parseDxf(source)
        const { omitted, simplified } = this.model
        this.drawingStatus = [
          omitted.size ? total(omitted) + ' omitted entities (' + describe(omitted) + ').' : '',
          simplified.size ? total(simplified) + ' simplified entities (' + describe(simplified) + ').' : ''
        ].filter(Boolean).join(' ')
        this.populateLayers()
        if (!this.model.shapes.length) throw new Error(this.drawingStatus + ' No supported DXF entities to display.')
        this.worldBounds = dxfBounds(this.model)
      }
      if (revision !== this.revision) return
      await this.draw(true)
    } catch (error) {
      if (revision !== this.revision) return
      this.setStatus(error.message)
      throw error
    }
  }

  setLayersVisible(visible) {
    this.layers.hidden = !visible
    this.layerButton.setAttribute('aria-expanded', String(visible))
    this.layerButton.setAttribute('aria-pressed', String(visible))
  }

  populateLayers() {
    this.layers.replaceChildren()
    for (const layer of this.model.layers) {
      const label = el('label')
      const input = el('input')
      input.type = 'checkbox'
      input.checked = true
      input.addEventListener('change', () => {
        if (input.checked) this.hiddenLayers.delete(layer)
        else this.hiddenLayers.add(layer)
        this.draw(false).catch(error => this.renderError(error))
      })
      label.append(input, document.createTextNode(layer))
      this.layers.append(label)
    }
    this.layerButton.hidden = false
    this.svgButton.hidden = false
  }

  async draw(fit) {
    const revision = ++this.renderRevision
    this.renderTask?.cancel()
    this.pngButton.disabled = this.pdfButton.disabled = true
    let canvas
    try {
      if (this.pdf) {
        const page = await this.pdf.getPage(Number(this.pages.value) || 1)
        if (revision !== this.renderRevision) return
        const base = page.getViewport({ scale: 1 })
        const [width, height, scale] = boundedSize(base.width, base.height, 3)
        canvas = el('canvas')
        canvas.width = width
        canvas.height = height
        const task = page.render({ canvas, viewport: page.getViewport({ scale }), background: '#fff' })
        this.renderTask = task
        await task.promise
        if (this.renderTask === task) this.renderTask = null
      } else {
        const blob = this.model ? new Blob([dxfToSvg(this.model, this.hiddenLayers, { dark: !document.body.classList.contains('light') })], { type: 'image/svg+xml' })
          : new Blob([this.file], { type: this.type === 'svg' ? 'image/svg+xml' : this.type === 'png' ? 'image/png' : 'image/jpeg' })
        canvas = await imageCanvas(blob, Boolean(this.model))
      }
    } catch (error) {
      if (revision !== this.renderRevision || error.name === 'RenderingCancelledException') return
      throw error
    }
    if (revision !== this.renderRevision) return
    const changedSize = !this.canvas || this.canvas.width !== canvas.width || this.canvas.height !== canvas.height
    const page = this.pdf ? this.pages.value : 'drawing'
    const changedPage=this.renderedPage !== page
    if (changedPage) {
      if (this.renderedPage) this.pageAnnotations.set(this.renderedPage, this.annotations.snapshot())
      this.renderedPage = page
      this.annotations.reset(this.pageAnnotations.get(page))
    }
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', this.file.name + (this.pdf ? ', page ' + this.pages.value : ''))
    canvas.style.width = canvas.width + 'px'
    canvas.style.height = canvas.height + 'px'
    this.canvas = canvas
    this.overlay.style.width = canvas.style.width
    this.overlay.style.height = canvas.style.height
    this.clearHover()
    const layers = [canvas]
    this.hitLayer = null
    if (this.model) {
      // Only draw the generated DXF shapes in the DOM. Imported SVG stays in its image preview.
      const markup = dxfToSvg(this.model, this.hiddenLayers, { hover: true })
      const svg = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement
      svg.classList.add('drawing-hit-layer')
      svg.setAttribute('aria-hidden', 'true')
      svg.style.width = canvas.style.width
      svg.style.height = canvas.style.height
      layers.push(svg)
      this.hitLayer = svg
    }
    this.stage.replaceChildren(...layers, this.overlay)
    this.measure.attach(changedPage)
    if (fit || this.fitted || changedSize) this.fit()
    else this.transform()
    this.annotations.render()
    this.setStatus(this.drawingStatus)
    this.pngButton.disabled = this.pdfButton.disabled = false
  }

  bindNavigation() {
    this.stage.addEventListener('wheel', event => {
      if (!this.canvas) return
      event.preventDefault()
      const rect = this.stage.getBoundingClientRect()
      this.zoomBy(event.deltaY < 0 ? 1.15 : 1 / 1.15,
        event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2)
    }, { passive: false })
    this.stage.addEventListener('pointerdown', event => {
      if (!this.canvas || ![0,1].includes(event.button) || this.annotations.active) return
      event.preventDefault()
      if (this.measure.active && event.button===0) return this.measure.pick(event,true)
      this.clearHover()
      this.stage.setPointerCapture(event.pointerId)
      this.drag = { id: event.pointerId, x: event.clientX - this.x, y: event.clientY - this.y }
    })
    this.stage.addEventListener('pointermove', event => {
      if (this.drag?.id !== event.pointerId) {
        if (this.measure.active) return this.measure.pick(event,false)
        const target = !event.buttons && !this.annotations.active ? event.target.closest('[data-dxf-entity]') : null
        if (target === this.hovered) return
        this.clearHover()
        if (target) {
          this.hovered = target
          const highlight = this.hoverShape = target.cloneNode(true)
          highlight.removeAttribute('data-dxf-entity')
          highlight.classList.add('geometry-hover')
          this.hitLayer.firstElementChild.append(highlight)
          this.hoverLabel.textContent = target.dataset.dxfEntity
          this.hoverLabel.hidden = false
        }
        return
      }
      this.x = event.clientX - this.drag.x
      this.y = event.clientY - this.drag.y
      this.fitted = false
      this.transform()
    })
    this.stage.addEventListener('lostpointercapture', () => { this.drag = null })
    this.stage.addEventListener('pointerleave', () => {this.clearHover();this.measure.paint()})
    this.stage.addEventListener('keydown', event => {
      if (!this.canvas) return
      const pan = { ArrowRight: [-28, 0], ArrowLeft: [28, 0], ArrowUp: [0, 28], ArrowDown: [0, -28] }[event.key]
      if (pan) {
        this.x += pan[0]
        this.y += pan[1]
        this.fitted = false
        this.transform()
      } else if (event.key === '+' || event.key === '=') this.zoomBy(1.25)
      else if (event.key === '-') this.zoomBy(0.8)
      else if (event.key === 'Home') this.fit()
      else return
      event.preventDefault()
    })
  }

  fit() {
    if (!this.canvas) return
    this.fitted = true
    this.x = this.y = 0
    this.zoom = Math.min(Math.max(1, this.stage.clientWidth - 32) / this.canvas.width,
      Math.max(1, this.stage.clientHeight - 32) / this.canvas.height)
    this.fitZoom = this.zoom
    this.transform()
  }

  zoomBy(factor, x = 0, y = 0) {
    if (!this.canvas) return
    const zoom = Math.max(this.fitZoom / 10, Math.min(Math.max(12, this.fitZoom * 8), this.zoom * factor))
    const ratio = zoom / this.zoom
    this.x = x + (this.x - x) * ratio
    this.y = y + (this.y - y) * ratio
    this.zoom = zoom
    this.fitted = false
    this.transform()
  }

  transform() {
    this.clearHover()
    const transform = 'translate(calc(-50% + ' + this.x + 'px), calc(-50% + ' + this.y + 'px)) scale(' + this.zoom + ')'
    this.canvas.style.transform = this.overlay.style.transform = transform
    if (this.hitLayer) this.hitLayer.style.transform = transform
    this.measure.paint()
    if (this.worldBounds) {
      const { x, y, width, height } = this.worldBounds
      const pxPerUnit = Math.min(this.canvas.width / width, this.canvas.height / height) * this.zoom
      this.hitLayer.style.setProperty('--dxf-hit-width', 12 / pxPerUnit)
      this.hitLayer.style.setProperty('--dxf-hover-width', 2.5 / pxPerUnit)
      const unit = 10 ** Math.floor(Math.log10(30 / pxPerUnit))
      const spacing = [1, 2, 5, 10].find(value => value * unit * pxPerUnit >= 24) || 10
      const step = spacing * unit * pxPerUnit
      this.stage.style.setProperty('--drawing-grid-step', step + 'px')
      this.stage.style.setProperty('--drawing-grid-x', (this.stage.clientWidth / 2 + this.x - (x + width / 2) * pxPerUnit) % step + 'px')
      this.stage.style.setProperty('--drawing-grid-y', (this.stage.clientHeight / 2 + this.y - (y + height / 2) * pxPerUnit) % step + 'px')
    }
  }

  clearHover() {
    this.hoverShape?.remove()
    this.hoverShape = null
    this.hovered = null
    this.hoverLabel.hidden = true
  }

  theme() {
    if (this.model && this.canvas) this.draw(false).catch(error => this.renderError(error))
  }

  outputName(suffix) {
    const stem = this.file.name.replace(/\.[^.]+$/, '')
    return stem + (this.pdf ? '-page-' + this.pages.value : '') + suffix
  }

  exportSvg() {
    if (this.model?.shapes.length) download(new Blob([dxfToSvg(this.model, this.hiddenLayers)], { type: 'image/svg+xml' }), this.outputName('.svg'))
  }

  async exportPng() {
    if (!this.canvas) return
    const filename = this.outputName('.png')
    const blob = await new Promise(resolve => this.annotations.composite().toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('PNG encoding failed')
    download(blob, filename)
  }

  async exportPdf() {
    if (!this.canvas) return
    const revision = this.revision
    const filename = this.outputName('-raster.pdf')
    this.pdfButton.disabled = true
    try {
      const response = await fetch('/api/documents/pdf', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: pdfImage(this.annotations.composite()) })
      })
      if (!response.ok) throw new Error('Raster PDF conversion failed (HTTP ' + response.status + ')')
      download(await response.blob(), filename)
    } finally {
      if (revision === this.revision) this.pdfButton.disabled = !this.canvas
    }
  }

  renderError(error) {
    this.setStatus(error.message)
    this.notice(error.message, 'error')
  }

  close() {
    this.measure.toggle(false)
    this.measure.items=null
    this.revision++
    this.renderRevision++
    this.renderTask?.cancel()
    this.renderTask = null
    if (this.loading) void this.loading.destroy().catch(() => {})
    this.loading = this.pdf = this.model = this.file = this.canvas = this.drag = this.worldBounds = null
    this.clearHover()
    this.hitLayer = null
    this.renderedPage = null
    this.pageAnnotations = new Map()
    this.annotations.reset()
    this.stage.classList.remove('drawing-world')
    this.hiddenLayers = new Set()
    this.drawingStatus = ''
    this.stage.replaceChildren()
    this.layers.replaceChildren()
    this.setStatus('')
    this.pageField.hidden = this.layerButton.hidden = this.svgButton.hidden = true
    this.setLayersVisible(false)
    this.original.disabled = this.pngButton.disabled = this.pdfButton.disabled = true
    this.root.hidden = true
  }

  destroy() {
    this.close()
    this.resize.disconnect()
    this.root.remove()
  }
}
