import {formatValue} from './units.mjs'

const tau = 2*Math.PI
const sub = (a,b) => [a[0]-b[0],a[1]-b[1]]
const add = (a,b,t=1) => [a[0]+t*b[0],a[1]+t*b[1]]
const dot = (a,b) => a[0]*b[0]+a[1]*b[1]
const cross = (a,b) => a[0]*b[1]-a[1]*b[0]
const norm = a => Math.hypot(...a)
const distance = (a,b) => norm(sub(a,b))
const radial = (s,t) => add(s.points[0],[Math.cos(t),Math.sin(t)],s.radius)
const inside = (s,t) => ((t-s.start)%tau+tau)%tau <= s.delta+1e-10
const circular = ['radius','diameter','ring']

// Build once per visible layer set. All projection and incidence tests use source XY.
export function features(model,hidden=new Set()) {
  const result=[]
  for (const s of model.shapes) {
    if (hidden.has(s.layer) || s.simplified || s.type==='TEXT') continue
    if (s.radius) {
      const marks=[[s.points[0],'Center']]
      if (s.type==='ARC') {
        marks.push([radial(s,s.start),'Endpoint'],[radial(s,s.start+s.delta),'Endpoint'],
          [radial(s,s.start+s.delta/2),'Midpoint'])
      }
      for (const t of [0,tau/4,tau/2,3*tau/4]) if (inside(s,t)) marks.push([radial(s,t),'Quadrant'])
      result.push({s,marks})
    } else {
      for (let i=1;i<s.points.length+Number(!!s.closed);i++) {
        const a=s.points[i-1], b=s.points[i%s.points.length], v=sub(b,a)
        if (norm(v)) result.push({a,b,v,marks:[[a,'Corner'],[b,'Corner'],[add(a,v,.5),'Midpoint']]})
      }
    }
  }
  return result
}

export function snap(items,p,tol,mode='distance',origin,filter='auto') {
  let best=null, score=Infinity
  const lines=[]
  function offer(item,q,kind,priority=0) {
    if (filter!=='auto' && kind.toLowerCase()!==filter) return
    const d=distance(q,p)
    const cost=d+priority*tol
    if (d<=tol && cost<score) { best={p:q,kind,item}; score=cost }
  }
  for (const item of items) {
    const {s,a,b,v,marks}=item
    if (s) {
      if (mode==='width' || (mode==='ring' && s.type!=='CIRCLE')) continue
      const c=s.points[0], dx=p[0]-c[0],dy=p[1]-c[1]
      if (Math.abs(dx)>s.radius+tol || Math.abs(dy)>s.radius+tol) continue
      const t=Math.atan2(dy,dx)
      if (inside(s,t)) offer(item,radial(s,t),'Edge',.65)
      for (const [q,kind] of marks) if (kind!=='Center'||(!circular.includes(mode)&&mode!=='length')) offer(item,q,kind)
    } else {
      if (circular.includes(mode) || p[0]<Math.min(a[0],b[0])-tol || p[0]>Math.max(a[0],b[0])+tol ||
          p[1]<Math.min(a[1],b[1])-tol || p[1]>Math.max(a[1],b[1])+tol) continue
      const t=dot(sub(p,a),v)/dot(v,v)
      const q=add(a,v,Math.max(0,Math.min(1,t)))
      if (distance(p,q)>tol) continue
      offer(item,q,'Edge',.65)
      if (mode==='width'||mode==='length') continue
      for (const [pt,kind] of marks) offer(item,pt,kind)
      if (origin) {
        const k=dot(sub(origin,a),v)/dot(v,v)
        if (k>=0 && k<=1 && distance(origin,add(a,v,k))>1e-10) offer(item,add(a,v,k),'Perpendicular')
      }
      // Bound the local crossing search even on dense hatch-like linework.
      if (lines.length<32) {
        for (const line of lines) {
          const det=cross(v,line.v)
          if (!det) continue
          const offset=sub(line.a,a), u=cross(offset,line.v)/det, t=cross(offset,v)/det
          if (u>=0 && u<=1 && t>=0 && t<=1) offer(item,add(a,v,u),'Intersection')
        }
        lines.push(item)
      }
    }
  }
  return best
}

export function measure(mode,picks) {
  const [a,b,c]=picks.map(h=>h.p)
  if (mode==='length') {
    const {s,a:start,b:end}=picks[0].item
    if (!s) return {path:[start,end],values:[['Length',distance(start,end)]]}
    return {path:[s.points[0],a],values:[[s.type==='CIRCLE'?'Circumference':'Arc length',s.radius*s.delta],['Radius',s.radius]]}
  }
  if (mode==='radius'||mode==='diameter') {
    const s=picks[0].item.s, center=s.points[0]
    return {path:[mode==='radius'?center:add(center,sub(center,a)),a],
      values:[[mode==='radius'?'Radius':'Diameter',s.radius*(mode==='radius'?1:2)],[s.type==='CIRCLE'?'Circumference':'Arc length',s.radius*s.delta]]}
  }
  if (!b) return
  if (mode==='ring') {
    const [s,t]=picks.map(h=>h.item.s)
    const outer=Math.max(s.radius,t.radius), inner=Math.min(s.radius,t.radius)
    if (distance(s.points[0],t.points[0])>outer*1e-8 || outer===inner) throw Error('Pick a different concentric circle')
    const center=t.points[0], direction=sub(b,center)
    return {path:[add(center,direction,inner/t.radius),add(center,direction,outer/t.radius)],
      values:[['Ring width',outer-inner],['ID',2*inner],['OD',2*outer],['Annular area',Math.PI*(outer-inner)*(outer+inner),'area']]}
  }
  if (mode==='width') {
    const [s,t]=picks.map(h=>h.item)
    if (Math.abs(cross(s.v,t.v))>1e-9*norm(s.v)*norm(t.v)) throw Error('Pick a parallel edge')
    const foot=add(s.a,s.v,dot(sub(b,s.a),s.v)/dot(s.v,s.v))
    if (!distance(foot,b) || s===t) throw Error('Pick a distinct parallel edge')
    return {path:[foot,b],values:[['Width',distance(foot,b)]]}
  }
  if (mode==='angle') {
    if (!c) return
    const u=sub(a,b),v=sub(c,b)
    if (!norm(u)||!norm(v)) throw Error('Use distinct points')
    return {path:[a,b,c],values:[['Angle',Math.atan2(Math.abs(cross(u,v)),dot(u,v))*180/Math.PI,'angle']]}
  }
  if (!distance(a,b)) throw Error('Pick a different point')
  return {path:[a,b],values:[['Distance',distance(a,b)],['ΔX',Math.abs(a[0]-b[0])],['ΔY',Math.abs(a[1]-b[1])]]}
}

const options = {distance:'Distance · X / Y',length:'Edge length',radius:'Radius',diameter:'Diameter',ring:'Annular ring',width:'Parallel width',angle:'Angle',calibrate:'Calibrate'}
const hints = {distance:'Pick two points',length:'Pick an edge, circle or arc',radius:'Pick a circle or arc',diameter:'Pick a circle or arc',
  ring:'Pick two concentric circles',width:'Pick two parallel edges',angle:'Pick point, vertex, point',calibrate:'Enter known mm, then pick both ends'}
const mm = {1:25.4,2:304.8,3:1609344,4:1,5:10,6:1000,7:1e6,8:.0000254,9:.0254,10:914.4,11:1e-7,12:1e-6,13:.001,14:100,15:1e4,16:1e5}

export class DrawingMeasure {
  constructor(viewer,button) {
    this.viewer=viewer
    this.button=button
    const panel=this.panel=document.createElement('div')
    panel.className='sheet-measure'
    panel.hidden=true
    panel.innerHTML='<select aria-label="Drawing measurement"></select><select aria-label="Snap to"></select>'+
      '<input type="number" min="0" step="any" aria-label="Known length in millimetres" placeholder="Known mm">'+
      '<output></output><button type="button">Clear</button><button type="button" aria-label="Stop measuring">×</button>'
    const [mode,filter,known,out,clear,close]=panel.children
    Object.assign(this,{mode,filter,known,out})
    for (const [key,label] of Object.entries(options)) mode.add(new Option(label,key))
    for (const name of ['Auto','Center','Corner','Edge','Midpoint','Quadrant','Endpoint','Intersection','Perpendicular','Free'])
      filter.add(new Option(name==='Auto'?'Auto snap':name,name.toLowerCase()))
    mode.onchange=()=>{filter.value='auto';this.reset()}
    clear.onclick=filter.onchange=()=>this.reset()
    close.onclick=()=>this.toggle(false)
    viewer.root.append(panel)
    this.layer=document.createElementNS('http://www.w3.org/2000/svg','svg')
    this.layer.classList.add('dimension-overlay')
  }
  get active() {return !this.panel.hidden}
  toggle(on=!this.active) {
    this.panel.hidden=!on
    this.viewer.stage.classList.toggle('measuring',on)
    this.button.setAttribute('aria-pressed',String(on))
    if (on) {
      this.viewer.annotations.setActive(false)
      this.viewer.clearHover()
      this.viewer.stage.focus()
    }
    this.reset()
  }
  attach(changedPage) {
    const {model,stage}=this.viewer
    if (changedPage) {
      this.scale=mm[model?.insunits]||null
      this.mode.value='distance'
      this.filter.value='auto'
      this.known.value=''
    }
    this.items=null
    for (const opt of this.mode.options) opt.hidden=!model && [...circular,'width','length'].includes(opt.value)
    stage.append(this.layer)
    this.reset()
  }
  reset() {
    this.picks=[]
    this.result=null
    const mode=this.mode.value
    this.known.hidden=mode!=='calibrate'
    this.filter.hidden=!this.viewer.model || circular.includes(mode) || mode==='width' || mode==='length'
    this.paint()
  }
  coordinates() {
    const {hitLayer,canvas}=this.viewer
    if (hitLayer) return hitLayer.getScreenCTM().scale(1,-1)
    const rect=canvas.getBoundingClientRect()
    return new DOMMatrix().translate(rect.left,rect.top).scale(rect.width/canvas.width,rect.height/canvas.height)
  }
  pick(e,commit) {
    const {model,hiddenLayers,canvas}=this.viewer
    if (!canvas) return
    const matrix=this.coordinates()
    const {x,y}=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse())
    const mode=this.mode.value,filter=this.filter.hidden?'auto':this.filter.value
    const prior=this.result?[]:this.picks
    const free=!model || filter==='free'
    const hit=free?{p:[x,y],kind:'Free'}:snap(this.items??=features(model,hiddenLayers),[x,y],
      10/Math.abs(matrix.a),mode,prior.at(-1)?.p,filter)
    if (!hit) {this.paint();if(commit)this.out.textContent='No snap · '+hints[mode];return}
    const next=[...prior,hit]
    try {
      const result=measure(mode,next)
      if (commit) {
        if (result && mode==='calibrate') {
          const value=this.known.valueAsNumber/result.values[0][1]
          if (!Number.isFinite(value)||value<=0) throw Error('Enter a positive length in mm')
          this.scale=value
          this.mode.value='distance'
          this.reset()
          this.out.textContent='Calibrated · '+formatValue(this.known.valueAsNumber,'length')
          return
        }
        this.picks=next
        this.result=result
      }
      this.paint(commit?null:hit,commit?null:result)
    } catch(error) {this.paint();this.out.textContent=error.message}
  }
  paint(hit,preview) {
    this.layer.replaceChildren()
    if (!this.active || !this.viewer.canvas || !this.viewer.stage.clientWidth) return
    const result=preview||this.result
    const pts=result?.path||[...this.picks,...(hit?[hit]:[])].map(h=>h.p)
    const matrix=this.coordinates(),rect=this.viewer.stage.getBoundingClientRect()
    const screen=p=>{const q=new DOMPoint(...p).matrixTransform(matrix);return [q.x-rect.left,q.y-rect.top]}
    const draw=(type,attrs)=>{
      const node=document.createElementNS(this.layer.namespaceURI,type)
      for(const [k,v] of Object.entries(attrs)) node.setAttribute(k,v)
      this.layer.append(node)
    }
    if (pts.length>1) draw('polyline',{points:pts.map(screen).join(' ')})
    for (const p of pts) {
      const [cx,cy]=screen(p)
      draw('circle',{cx,cy,r:4})
    }
    if (hit) {
      const [x,y]=screen(hit.p)
      draw('rect',{x:x-6,y:y-6,width:12,height:12})
    }
    const unit=this.viewer.model?' du':' px'
    const text=result?.values.map(([label,value,kind='length'])=>label+' '+(kind==='angle'?formatValue(value,kind):
      this.scale?formatValue(value*this.scale**(kind==='area'?2:1),kind):Number(value.toPrecision(7))+unit+(kind==='area'?'²':''))).join(' · ')
    this.out.textContent=[hit?.kind,text||hints[this.mode.value]+(this.scale?'':' · '+unit.trim()+' unscaled')].filter(Boolean).join(' · ')
  }
}
