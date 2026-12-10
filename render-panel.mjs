import {icon} from './ui-icons.mjs';
function create(tag, className, text) {
 const element = document.createElement(tag);
 if (className) element.className = className;
 if (text) element.textContent = text;
 return element;
}

function select(label, values, selected) {
 const field = create('label', 'render-field');
 field.append(create('span', '', label));
 const input = create('select');
 for (const [value, text] of values) {
  const option = create('option', '', text);
  option.value = value;
  option.selected = value === selected;
  input.append(option);
 }
 field.append(input);
 return {field, input};
}

export class RenderPanel {
 constructor(container, scene, {jobId}) {
  this.scene = scene;
  this.jobId = jobId;
  this.ticket = 0;
  this.root = create('section', 'render-panel');
  this.root.hidden = true;
  const finish = select('Finish', [
   ['original', 'Viewport appearance'], ['aluminum', 'Aluminum'], ['plastic', 'Blue plastic'],
  ], 'original');
  const size = select('Image size', [
   ['384', '384 px'], ['512', '512 px'], ['768', '768 px'], ['1024', '1024 px'],
  ], '768');
  const quality = select('Samples', [
   ['8', '8'], ['16', '16'], ['24', '24'], ['32', '32'],
  ], '16');
  const framing = select('Camera', [
   ['studio', 'Studio view'], ['viewport', 'Current camera'],
  ], 'studio');
  this.inputs = {finish: finish.input, size: size.input, quality: quality.input, framing: framing.input};
  const settings = create('div', 'render-settings');
  settings.append(finish.field, size.field, quality.field, framing.field);
  this.generate = create('button', 'render-generate', 'Render image');
  this.cancel = create('button', 'render-cancel', 'Cancel');
  this.download = create('a', 'render-download', 'Download PNG');
  this.generate.prepend(icon('camera'));this.cancel.prepend(icon('stop'));this.download.prepend(icon('export'));this.download.download = 'studio-render.png';
  this.download.hidden = true;
  this.cancel.hidden = true;
  const actions = create('div', 'render-actions');
  actions.append(this.generate, this.cancel, this.download);
  this.message = create('p', 'render-status');
  this.message.setAttribute('role', 'status');
  this.preview = create('img', 'render-preview');
  this.preview.alt = 'Studio render of the imported STEP model';
  this.preview.hidden = true;
  const note=create('p','hint','Renders all source components, uncut and un-exploded. Current camera uses the viewport framing.');this.root.append(settings, actions, this.message, this.preview,note);
  container.append(this.root);
  this.generate.addEventListener('click', () => this.start());
  this.cancel.addEventListener('click', () => this.cancelRender());
 }

 open() {
  this.root.hidden = false;
  this.refresh();
 }

 close() {
  this.root.hidden = true;
 }

 reset() {
  const previous = this.currentJob;
  const cancelPrevious = previous && previous !== this.jobId() && this.busy;
  this.ticket++;
  clearTimeout(this.timer);
  this.currentJob = this.jobId();
  this.image(null);
  this.update({state: 'idle'});
  if (cancelPrevious) this.request(previous, '/cancel', {}).catch(() => {});
  if (!this.root.hidden) this.refresh();
 }

 async request(job, route = '', body) {
  const options = body === undefined ? {} : {
   method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  };
  const response = await fetch(`/api/jobs/${encodeURIComponent(job)}/render${route}`, {
   ...options, cache: 'no-store',
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || result.message || `Studio render request failed (${response.status}).`);
  return result;
 }

 async refresh() {
  const job = this.jobId();
  const ticket = ++this.ticket;
  clearTimeout(this.timer);
  this.currentJob = job;
  if (!job) {
   this.image(null);
   this.update({state: 'idle'});
   return;
  }
  this.generate.disabled = true;
  this.message.textContent = 'Checking studio renderer…';
  try {
   const response = await fetch('/api/capabilities', {cache: 'no-store'});
   if (!response.ok) throw new Error('Could not check studio renderer availability.');
   const {renderer} = await response.json();
   if (ticket !== this.ticket) return;
   this.available = Boolean(renderer?.available);
   if (!this.available) {
    this.update({state: 'idle'});
    return;
   }
   await this.poll(job, ticket);
  } catch (error) {
   if (ticket === this.ticket) this.update({state: 'error', message: error.message});
  }
 }

 camera() {
  if (this.inputs.framing.value !== 'viewport') return undefined;
  const {camera, controls} = this.scene;
  const up = camera.up.clone().set(0, 1, 0).applyQuaternion(camera.quaternion);
  const height = camera.top - camera.bottom;
  return {
   position: camera.position.toArray(), target: controls.target.toArray(), up: up.toArray(),
   span: height / camera.zoom, aspect: Math.max(.25, Math.min(4, (camera.right - camera.left) / height)),
  };
 }

 async start() {
  const job = this.jobId();
  if (!job || this.busy) return;
  const ticket = ++this.ticket;
  clearTimeout(this.timer);
  this.currentJob = job;
  this.update({state: 'running'});
  this.cancel.disabled = true;
  try {
   await this.request(job, '', {
    resolution: Number(this.inputs.size.value), samples: Number(this.inputs.quality.value),
    finish: this.inputs.finish.value, camera: this.camera(),
    componentAppearance: this.inputs.finish.value==='original'
     ? this.scene.parts.filter(part=>part.appearance)
      .map(({id,appearance:{tint,roughness,metalness}})=>({id,tint,roughness,metalness}))
     : undefined,
   });
   if (job !== this.jobId()) {
    await this.request(job, '/cancel', {});
    return;
   }
   if (ticket !== this.ticket) return;
   this.image(null);
   await this.poll(job, ticket);
  } catch (error) {
   if (ticket === this.ticket) this.update({state: 'error', message: error.message});
  }
 }

 async cancelRender() {
  const job = this.currentJob;
  if (!job) return;
  const ticket = ++this.ticket;
  clearTimeout(this.timer);
  this.update({state: 'cancelling'});
  try {
   const status = await this.request(job, '/cancel', {});
   if (ticket === this.ticket) this.show(job, ticket, status);
  } catch (error) {
   if (ticket === this.ticket) this.update({state: 'error', message: error.message});
  }
 }

 async poll(job, ticket) {
  try {
   const status = await this.request(job);
   if (ticket === this.ticket) this.show(job, ticket, status);
  } catch (error) {
   if (ticket === this.ticket) this.update({state: 'error', message: error.message});
  }
 }

 show(job, ticket, status) {
  if (job !== this.jobId()) return;
  this.update(status);
  if (status.state === 'ready') {
   this.image(`/api/jobs/${encodeURIComponent(job)}/render/image?v=${status.id || 'saved'}`);
  } else if (this.busy) {
   this.timer = setTimeout(() => this.poll(job, ticket), 900);
  }
 }

 image(url) {
  this.preview.hidden = this.download.hidden = !url;
  if (url) {
   this.preview.src = url;
   this.download.href = url;
  } else {
   this.preview.removeAttribute('src');
   this.download.removeAttribute('href');
  }
 }

 update({state, message}) {
  this.busy = state === 'running' || state === 'cancelling';
  this.generate.disabled = this.busy || !this.currentJob || !this.available;
  this.cancel.hidden = !this.busy;
  this.cancel.disabled = state === 'cancelling';
  for (const input of Object.values(this.inputs)) input.disabled = this.generate.disabled;
  this.message.textContent = message || ({
   running: 'Rendering with Blender Cycles…',
   cancelling: 'Cancelling render…',
   cancelled: 'Render cancelled.',
   ready: 'Studio render ready.',
  })[state] || (!this.currentJob ? 'Import a STEP model to render it.'
   : !this.available ? 'This local server does not have Blender Cycles available.' : '');
 }
}
