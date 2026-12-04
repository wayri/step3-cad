import {icon} from './ui-icons.mjs';

const API = '/api/ecad/projects';
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_FILES = 200;
const PROJECT_ASSET = /(?:\.(?:kicad_pcb|kicad_sch|kicad_pro|kicad_mod|kicad_sym|step|stp|wrl)|^model-manifest\.json)$/i;
const BOARD_FILE = /\.kicad_pcb$/i;
const MODEL_STATUS = {
  loaded: 'Source model',
  partial: 'Partial model',
  missing: 'Missing model',
  proxy: 'Proxy',
  'excluded-dnp': 'DNP excluded',
};

export function localProjectFiles(board, assets, folder, selectedPath = '') {
  const allFolderFiles = Array.from(folder);
  const files = allFolderFiles
    .filter(file => PROJECT_ASSET.test(file.name))
    .map(file => ({file, path: file.webkitRelativePath.split('/').slice(1).join('/')}));
  const boardPaths = files.filter(entry => BOARD_FILE.test(entry.path)).map(entry => entry.path);
  if (!board && boardPaths.length > 1 && !selectedPath) throw Error('Choose the board from the imported folder.');
  const boardPath = board?.name ?? (selectedPath || boardPaths[0]);
  if (!boardPath || !BOARD_FILE.test(boardPath)) throw Error('Choose a KiCad board (.kicad_pcb).');
  if (board) {
    const existing = files.findIndex(entry => entry.path === boardPath);
    if (existing >= 0) files.splice(existing, 1);
    files.push({file: board, path: boardPath});
  }
  if (!files.some(entry => entry.path === boardPath)) throw Error('The selected board is absent from the imported files.');
  for (const file of assets) {
    if (!PROJECT_ASSET.test(file.name)) throw Error(`Unsupported KiCad project asset: ${file.name}`);
    files.push({file, path: file.name});
  }
  if (files.length > MAX_FILES) throw Error(`Select at most ${MAX_FILES} KiCad project files.`);
  if (new Set(files.map(entry => entry.path.toLowerCase())).size !== files.length) {
    throw Error('The selected KiCad project contains duplicate file paths.');
  }
  if (files.reduce((bytes, entry) => bytes + entry.file.size, 0) > MAX_BYTES) {
    throw Error('The selected KiCad project exceeds 64 MiB.');
  }
  return {files, boardPath};
}

function base64File(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function filterComponents(components, search) {
  const query = search.trim().toLowerCase();
  return components.filter(component =>
    [component.ref, component.value, component.uuid].some(value => String(value ?? '').toLowerCase().includes(query)));
}

export function candidateEdits(uuid, coordinates, outlineText) {
  uuid = uuid.trim();
  const footprints = [];
  if (uuid || coordinates.some(value => value !== '')) {
    const [xMm, yMm, angleDegrees] = coordinates.map(value => value.trim() === '' ? NaN : Number(value));
    if (!uuid || ![xMm, yMm, angleDegrees].every(Number.isFinite)) {
      throw Error('Enter a footprint UUID and finite X, Y and angle values.');
    }
    footprints.push({uuid, xMm, yMm, angleDegrees});
  }
  let outline = null;
  if (outlineText.trim()) {
    try {
      outline = JSON.parse(outlineText);
    } catch {
      throw Error('Enter the outline as a JSON array of [x, y] pairs.');
    }
    if (!Array.isArray(outline) || outline.length < 3 ||
        !outline.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite))) {
      throw Error('Enter at least three outline vertices as finite [x, y] pairs.');
    }
  }
  if (!footprints.length && !outline) throw Error('Enter a footprint move or a replacement board outline.');
  return {footprints, outline};
}

function textOption(select, value, label) {
  const option = document.createElement('option');
  option.value = value;
  option.textContent = label;
  select.append(option);
}

function projectPath(id, suffix = '') {
  return `${API}/${encodeURIComponent(id)}${suffix}`;
}

function changeOverview(kind, report) {
  const outline = report.outline?.changed ? 'outline changed' : 'outline unchanged';
  if (kind === 'candidate') {
    const footprints = report.footprints?.length ?? 0;
    const drc = report.drc?.state === 'completed'
      ? `${report.drc.added.reduce((sum, finding) => sum + finding.count, 0)} new DRC findings`
      : report.drc?.message;
    return [`Footprint edits ${footprints} · ${outline} · Native KiCad XY in mm with +Y down`, drc].filter(Boolean).join('\n');
  }
  const components = report.components ?? {};
  const drills = report.drills ?? {};
  const dimensions = report.thickness?.changed
    ? `thickness ${report.thickness.before} → ${report.thickness.after} mm`
    : 'thickness unchanged';
  return [
    `Footprints · ${components.added?.length ?? 0} added, ${components.removed?.length ?? 0} removed, ${components.moved?.length ?? 0} moved, ${components.changed?.length ?? 0} other changes`,
    `Drills · ${drills.added?.length ?? 0} added, ${drills.removed?.length ?? 0} removed, ${drills.changed?.length ?? 0} changed`,
    `Board · ${outline}, ${dimensions}`,
  ].join('\n');
}

export class EcadPanel {
  constructor(container, callbacks = {}) {
    this.callbacks = callbacks;
    this.root = document.createElement('section');
    this.root.className = 'ecad-panel';
    this.root.innerHTML = `
      <fieldset>
        <div class="ecad-tabs" role="group" aria-label="KiCad project source">
          <button type="button" data-source="local" aria-pressed="true">Local</button>
          <button type="button" data-source="github" aria-pressed="false">GitHub</button>
        </div>
        <div data-page="local">
          <label>KiCad board<input type="file" data-field="board" accept=".kicad_pcb"></label>
          <label>Project assets<input type="file" data-field="assets" multiple accept=".kicad_sch,.kicad_pro,.kicad_mod,.kicad_sym,.step,.stp,.wrl,.json"></label>
          <label>Project folder<input type="file" data-field="folder" webkitdirectory multiple></label>
          <label data-field="folder-choice" hidden>Board in project folder<select data-field="folder-board"></select></label>
          <p class="hint">Use the folder picker to retain relative paths for sheets and models.</p>
          <button type="button" class="action-button" data-action="local">Import local project</button>
        </div>
        <div data-page="github" hidden>
          <label>GitHub repository URL<input type="url" data-field="url" maxlength="1024" value="https://github.com/wayri/KERO"></label>
          <label>Board path<input data-field="board-path" maxlength="512" value="KERO.kicad_pcb"></label>
          <label>Branch, tag or commit<input data-field="ref" maxlength="256" placeholder="Default branch"></label>
          <button type="button" class="action-button" data-action="github">Pin and import project</button>
        </div>
        <div class="ecad-actions">
          <label>Saved KiCad projects<select data-field="projects"><option value="">Choose a project</option></select></label>
          <button type="button" class="icon-button" data-action="refresh" aria-label="Refresh KiCad projects" title="Refresh KiCad projects"></button>
        </div>
        <p class="ecad-status" data-field="status" role="status">Import a KiCad project to review PCB and mechanical geometry.</p>
        <div data-field="project-view" hidden>
          <p class="ecad-provenance" data-field="provenance"></p>
          <p class="hint" data-field="review-status"></p>
          <div class="ecad-actions">
            <button type="button" class="quiet-button" data-action="review">Open ECAD review</button>
            <a class="quiet-button" data-field="manifest" download="step1-ecad-manifest.json">Download manifest</a><a class="quiet-button" data-field="step" download="pcb-assembly.step" hidden>Download PCB STEP</a>
          </div>
          <details>
            <summary>Component model options</summary>
            <label><input type="checkbox" data-field="include-dnp"> Include DNP footprints</label>
            <label>Proxy height (mm)<input type="number" data-field="proxy-height" min="0.001" step="any" placeholder="Leave missing models omitted"></label>
          </details>
          <button type="button" class="action-button" data-action="build">Build and open MCAD</button>
          <p class="hint" data-field="component-status"></p>
          <details data-field="diagnostics-details" hidden>
            <summary data-field="diagnostics-heading">Import and build diagnostics</summary>
            <ul class="ecad-diagnostics" data-field="diagnostics"></ul>
          </details>
          <label>Find PCB components<input type="search" data-field="search" placeholder="Reference, value or UUID"></label>
          <label>PCB components<select data-field="components" size="6"></select></label>
          <details data-field="enclosure-tools" hidden>
            <summary>Enclosure placement</summary>
            <div class="ecad-placement">
              <label>X (mm)<input type="number" data-field="x" value="0" step="any"></label>
              <label>Y (mm)<input type="number" data-field="y" value="0" step="any"></label>
              <label>Z (mm)<input type="number" data-field="z" value="0" step="any"></label>
              <label>Yaw (°)<input type="number" data-field="yaw" value="0" step="any"></label>
            </div>
            <div class="ecad-actions">
              <button type="button" class="quiet-button" data-action="enclosure">Attach current CAD as enclosure</button>
              <button type="button" class="quiet-button" data-action="check">Check enclosure clearances</button>
            </div>
            <p class="hint">Open the enclosure in the CAD viewer, attach it here, then build the combined assembly.</p>
            <div class="ecad-placement">
              <label>Tray wall (mm)<input type="number" data-field="tray-wall" value="2" min="0.5" max="30" step="any"></label>
              <label>Tray clearance (mm)<input type="number" data-field="tray-clearance" value="2" min="0.1" max="50" step="any"></label>
            </div>
            <button type="button" class="quiet-button" data-action="generate-tray">Generate linked tray</button>
            <p class="hint">The tray follows the placed board and component envelope when you apply a board revision.</p>
            <p class="hint" data-field="enclosure-status" hidden></p><p class="ecad-check-result" data-field="check-result" role="status" hidden></p><a class="quiet-button" data-field="check-report" download="pcb-mechanical-check.json" hidden>Download clearance report</a>
          </details>
          <details data-field="change-review">
            <summary>ECAD change review</summary>
            <label>Review direction<select data-field="review-kind">
              <option value="revision">KiCad revision to enclosure</option>
              <option value="candidate">Mechanical edits to KiCad candidate</option>
            </select></label>
            <div data-field="revision-inputs">
              <p class="hint" data-field="revision-guide"></p>
              <label>Candidate revision<select data-field="revision-project"></select></label>
            </div>
            <div data-field="candidate-inputs" hidden>
              <p class="hint">Use native KiCad board coordinates in millimetres with +Y down. Enter the angle from the KiCad footprint placement in degrees.</p>
              <label>Footprint UUID<input data-field="candidate-uuid" maxlength="128" spellcheck="false"></label>
              <button type="button" class="quiet-button" data-action="candidate-use-selected" disabled>Use selected PCB component</button>
              <div class="ecad-placement">
                <label>X (mm)<input type="number" data-field="candidate-x" step="any"></label>
                <label>Y (mm)<input type="number" data-field="candidate-y" step="any"></label>
                <label>KiCad angle (°)<input type="number" data-field="candidate-angle" step="any"></label>
              </div>
              <label>Replacement Edge.Cuts polygon (optional)
                <textarea data-field="candidate-outline" rows="3" spellcheck="false" placeholder="[[0,0],[60,0],[60,40],[0,40]]"></textarea>
              </label>
              <p class="hint">A polygon replaces the entire Edge.Cuts layer. Leave the footprint fields blank for an outline-only proposal.</p>
            </div>
            <div class="ecad-actions">
              <button type="button" class="quiet-button" data-action="preview-change"><span data-field="preview-label">Preview revision changes</span></button>
              <button type="button" class="quiet-button" data-action="apply-change" hidden disabled><span data-field="apply-label"></span></button>
              <a class="quiet-button" data-field="candidate-board" download hidden>Download candidate KiCad board</a>
            </div>
            <p class="ecad-check-result" data-field="change-status" role="status" hidden></p>
            <p class="ecad-change-overview hint" data-field="change-overview" hidden></p>
            <details data-field="change-report" hidden>
              <summary data-field="change-report-heading">Proposal details</summary>
              <pre class="ecad-change-report" data-field="change-report-text"></pre>
            </details>
          </details>
        </div>
      </fieldset>`;
    container.append(this.root);
    this.$ = field => this.root.querySelector(`[data-field="${field}"]`);
    const actions = {
      local: ['folder', () => this.importLocal()],
      github: ['code', () => this.importGitHub()],
      refresh: ['refresh', () => this.loadProjects()],
      review: ['document', () => this.callbacks.onReview?.(projectPath(this.project.id, '/review'))],
      build: ['model', () => this.build()],
      enclosure: ['assembly', () => this.callbacks.onEnclosure?.(this.project, this.placement())],
      check: ['gap', () => this.callbacks.onCheck?.(this.project, this.placement())],
      'generate-tray': ['assembly', () => this.generateTray()],
      'candidate-use-selected': ['point', () => {
        this.$('candidate-uuid').value = this.selected;
        const component = this.project.geometry?.components?.find(item => item.uuid === this.selected);
        if (component?.xy?.length === 2) {
          this.$('candidate-x').value = component.xy[0];
          this.$('candidate-y').value = -component.xy[1];
          this.$('candidate-angle').value = component.angle;
        }
        this.clearChangeProposal();
      }],
      'preview-change': ['document', () => this.previewChange()],
      'apply-change': ['check', () => this.applyChange()],
    };
    this.action = name => this.root.querySelector(`[data-action="${name}"]`);
    this.root.querySelectorAll('[data-action]').forEach(button => {
      const [symbol, action] = actions[button.dataset.action];
      button.prepend(icon(symbol));
      const errorField = ['preview-change', 'apply-change'].includes(button.dataset.action) ? 'change-status' : 'status';
      button.addEventListener('click', () => this.run(action, errorField));
    });
    this.root.querySelectorAll('[data-source]').forEach(button => {
      button.addEventListener('click', () => this.setSource(button.dataset.source));
    });
    this.$('folder').addEventListener('change', () => this.renderFolderBoards());
    this.$('projects').addEventListener('change', () => this.run(() => this.openProject(this.$('projects').value)));
    this.$('search').addEventListener('input', () => this.renderComponents());
    this.$('components').addEventListener('change', () => this.selectComponent(this.$('components').value, true));
    this.$('review-kind').addEventListener('change', () => {
      this.clearChangeProposal();
      this.renderChangeControls();
    });
    this.$('revision-project').addEventListener('change', () => {
      this.clearChangeProposal();
      this.renderChangeControls();
    });
    for (const field of ['candidate-uuid', 'candidate-x', 'candidate-y', 'candidate-angle', 'candidate-outline']) {
      this.$(field).addEventListener('input', () => this.clearChangeProposal());
    }
    this.$('manifest').prepend(icon('export'));this.$('step').prepend(icon('export'));this.$('check-report').prepend(icon('document'));
    this.$('candidate-board').prepend(icon('export'));
  }

  setSource(source) {
    this.root.querySelectorAll('[data-page]').forEach(page => { page.hidden = page.dataset.page !== source; });
    this.root.querySelectorAll('[data-source]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.source === source));
    });
  }

  async request(path, body) {
    const response = await fetch(path, body === undefined ? {} : {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result === null) throw Error(result?.error || result?.message || `KiCad project request failed (${response.status}).`);
    return result;
  }

  async run(action, errorField = 'status') {
    if (this.busy) return;
    this.busy = true;
    this.root.querySelector('fieldset').disabled = true;
    try {
      return await action();
    } catch (error) {
      const status = this.$(errorField);
      status.textContent = error.message;
      status.hidden = false;
      this.callbacks.notice?.(error.message, true);
      return undefined;
    } finally {
      this.$('projects').value = this.project?.id ?? '';
      this.root.querySelector('fieldset').disabled = false;
      this.busy = false;
    }
  }

  refresh() {
    return this.run(() => this.loadProjects());
  }

  async loadProjects() {
    const result = await this.request(API);
    this.savedProjects = result.projects ?? result;
    this.renderProjectChoices();
  }

  renderProjectChoices() {
    const select = this.$('projects');
    const revisions = this.$('revision-project');
    const previous = revisions.value;
    select.replaceChildren();
    revisions.replaceChildren();
    textOption(select, '', 'Choose a project');
    textOption(revisions, '', 'Choose a saved revision');
    for (const project of this.savedProjects ?? []) {
      const source = project.source?.kind === 'reviewed-candidate' ? 'candidate' : 'local';
      const revision = project.source?.commit ? `commit ${project.source.commit.slice(0, 8)}` : source;
      const label = `${project.boardPath} · ${revision} · ${project.id.slice(0, 8)}`;
      textOption(select, project.id, label);
      if (project.id !== this.project?.id) textOption(revisions, project.id, label);
    }
    select.value = this.project?.id ?? '';
    revisions.value = previous;
    if (!revisions.value) {
      revisions.value = '';
      if (previous) this.clearChangeProposal();
    }
    this.renderChangeControls();
  }

  async openProject(id) {
    const result = id ? await this.request(projectPath(id)) : null;
    this.renderProject(result?.project ?? result);
  }

  acceptProject(project) {
    this.renderProject(project);
    this.$('projects').value = project?.id ?? '';
  }

  renderFolderBoards() {
    const boards = Array.from(this.$('folder').files)
      .filter(file => BOARD_FILE.test(file.name))
      .map(file => file.webkitRelativePath.split('/').slice(1).join('/'));
    const select = this.$('folder-board');
    select.replaceChildren();
    textOption(select, '', 'Choose a board');
    for (const path of boards) textOption(select, path, path);
    this.$('folder-choice').hidden = boards.length < 2;
  }

  async importBoard(file) {
    localProjectFiles(file, [], []);
    await this.imported(await this.request(`${API}/local`, {boardPath:file.name,files:[{path:file.name,content:await base64File(file)}]}));
  }

  async importLocal() {
    const {files, boardPath} = localProjectFiles(this.$('board').files[0], this.$('assets').files,
      this.$('folder').files, this.$('folder-board').value);
    this.$('status').textContent = 'Importing local KiCad files…';
    const encoded = [];
    for (const {file, path} of files) encoded.push({path, content: await base64File(file)});
    await this.imported(await this.request(`${API}/local`, {files: encoded, boardPath}));
  }

  async importGitHub() {
    const url = this.$('url').value.trim();
    const boardPath = this.$('board-path').value.trim();
    const ref = this.$('ref').value.trim();
    this.$('status').textContent = 'Pinning and importing GitHub project…';
    await this.imported(await this.request(`${API}/github`, {url, boardPath, ...(ref ? {ref} : {})}));
  }

  async imported(result) {
    this.renderProject(result.project ?? result);
    await this.loadProjects();
  }

  options() {
    const height = this.$('proxy-height').value;
    const proxyHeightMm = height === '' ? null : Number(height);
    if (proxyHeightMm !== null && !(Number.isFinite(proxyHeightMm) && proxyHeightMm >= 0.001)) {
      throw Error('Enter a proxy height of at least 0.001 mm.');
    }
    return {includeDnp: this.$('include-dnp').checked, proxyHeightMm};
  }

  placement() {
    const values = ['x', 'y', 'z', 'yaw'].map(field => this.$(field).valueAsNumber);
    if (!values.every(Number.isFinite)) throw Error('Enter finite X, Y, Z and yaw values.');
    const [x, y, z, angleDegrees] = values;
    return {translation: [x, y, z], rotation: {axis: [0, 0, 1], angleDegrees}};
  }

  async build() {
    const options = this.options();
    this.$('status').textContent = 'Building PCB mechanical geometry…';
    const result = await this.request(projectPath(this.project.id, '/build'), {options});
    this.renderProject(result.project);
    if (result.job) await this.callbacks.onLoad?.(result);
  }

  async generateTray() {
    const wallMm = this.$('tray-wall').valueAsNumber;
    const clearanceMm = this.$('tray-clearance').valueAsNumber;
    if (!(wallMm >= 0.5 && wallMm <= 30 && clearanceMm >= 0.1 && clearanceMm <= 50)) {
      throw Error('Use a tray wall of 0.5–30 mm and clearance of 0.1–50 mm.');
    }
    const placement = this.placement();
    this.$('status').textContent = 'Generating board-linked tray…';
    const result = await this.request(projectPath(this.project.id, '/mechanical'), {
      jobId: null, placement, tray: {wallMm, clearanceMm},
    });
    this.acceptProject(result.project);
    if (result.job) await this.callbacks.onLoad?.(result);
  }

  renderChangeControls() {
    const isRevision = this.$('review-kind').value === 'revision';
    const linked = Boolean(this.project?.mechanical?.enclosure);
    this.$('revision-inputs').hidden = !isRevision;
    this.$('candidate-inputs').hidden = isRevision;
    this.$('revision-project').disabled = !linked;
    this.$('revision-guide').textContent = linked
      ? 'Import the new board using Local or GitHub, then reselect the board with the linked enclosure before comparing.'
      : 'Attach an enclosure to the current board to review a replacement revision.';
    this.$('preview-label').textContent = isRevision ? 'Preview revision changes' : 'Preview KiCad candidate';
    this.$('apply-label').textContent = isRevision ? 'Apply revision to linked enclosure' : 'Create local KiCad candidate';
    this.action('preview-change').disabled = isRevision && (!linked || !this.$('revision-project').value);
  }

  showChangeStatus(message) {
    const status = this.$('change-status');
    status.textContent = message;
    status.hidden = !message;
  }

  clearChangeProposal() {
    this.changeProposal = null;
    const apply = this.action('apply-change');
    apply.disabled = true;
    apply.hidden = true;
    const report = this.$('change-report');
    report.hidden = true;
    report.open = false;
    const overview = this.$('change-overview');
    overview.hidden = true;
    overview.textContent = '';
    this.$('change-report-text').textContent = '';
    this.showChangeStatus('');
  }

  showChangeReport(kind, report, applied = false) {
    const overview = this.$('change-overview');
    overview.textContent = changeOverview(kind, report);
    overview.hidden = false;
    this.$('change-report-heading').textContent = applied ? 'Applied proposal details' : 'Proposal details';
    this.$('change-report-text').textContent = JSON.stringify(report, null, 2);
    this.$('change-report').hidden = false;
  }

  async previewChange() {
    const baseId = this.project.id;
    const kind = this.$('review-kind').value;
    this.clearChangeProposal();
    let body;
    if (kind === 'revision') {
      const projectId = this.$('revision-project').value;
      if (!this.project.mechanical?.enclosure || !projectId || projectId === baseId) {
        throw Error('Attach an enclosure and choose a different saved revision.');
      }
      body = {projectId};
    } else {
      const fields = ['candidate-x', 'candidate-y', 'candidate-angle'].map(field => this.$(field));
      if (fields.some(field => field.validity?.badInput)) throw Error('Enter numeric KiCad placement values.');
      body = candidateEdits(this.$('candidate-uuid').value, fields.map(field => field.value), this.$('candidate-outline').value);
    }
    this.showChangeStatus('Preparing change preview…');
    const result = await this.request(projectPath(baseId, `/${kind}-preview`), body);
    if (this.project?.id !== baseId) return;
    if (!result.proposalId || !result.report) throw Error('The preview returned an incomplete proposal.');
    this.changeProposal = {baseId, kind, id: result.proposalId};
    this.showChangeStatus(result.summary || 'Review the proposed changes before applying.');
    this.showChangeReport(kind, result.report);
    const apply = this.action('apply-change');
    apply.hidden = false;
    apply.disabled = false;
  }

  async applyChange() {
    const proposal = this.changeProposal;
    if (!proposal || this.project?.id !== proposal.baseId) throw Error('Preview the change before applying.');
    const {baseId, kind, id} = proposal;
    this.showChangeStatus(kind === 'revision' ? 'Refreshing linked enclosure…' : 'Creating local KiCad candidate…');
    const result = await this.request(projectPath(baseId, `/${kind}-apply`), {proposalId: id});
    this.clearChangeProposal();
    if (!result.project?.id) throw Error('Applying the change returned no saved KiCad project.');
    this.savedProjects = [...(this.savedProjects ?? []).filter(project => project.id !== result.project.id), result.project];
    this.acceptProject(result.project);
    if (kind === 'candidate') {
      const download = this.$('candidate-board');
      download.href = projectPath(result.project.id, '/original');
      download.hidden = false;
    }
    this.showChangeStatus(kind === 'revision' ? 'Linked enclosure refreshed from the reviewed revision.' : 'Candidate board saved locally.');
    if (result.job) await this.callbacks.onLoad?.(result);
  }

  renderProject(project) {
    const projectChanged = project?.id !== this.project?.id;
    if (projectChanged) {
      this.selected = '';
      this.$('search').value = '';
      this.$('review-kind').value = project?.mechanical?.enclosure ? 'revision' : 'candidate';
      this.$('revision-project').value = '';
      for (const field of ['candidate-uuid', 'candidate-x', 'candidate-y', 'candidate-angle', 'candidate-outline']) {
        this.$(field).value = '';
      }
      this.$('candidate-board').hidden = true;
    }
    if (projectChanged || project?.geometry?.jobId !== this.project?.geometry?.jobId ||
        project?.mechanical?.enclosure?.sha256 !== this.project?.mechanical?.enclosure?.sha256) {
      this.clearChangeProposal();
    }
    this.project = project;
    if (projectChanged) this.renderProjectChoices();
    else this.renderChangeControls();
    this.$('project-view').hidden = !project;
    this.$('enclosure-tools').hidden = !project;
    const status = this.$('status');
    if (!project) {
      status.textContent = 'Import a KiCad project to review PCB and mechanical geometry.';
      return;
    }
    status.textContent = project.geometry?.jobId ? 'PCB mechanical geometry available.' : 'KiCad project imported.';
    const hash = project.files?.find(file => file.path === project.boardPath)?.sha256;
    const isCandidate = project.source?.kind === 'reviewed-candidate';
    const download = this.$('candidate-board');
    download.hidden = !isCandidate;
    if (isCandidate) download.href = projectPath(project.id, '/original');
    if (projectChanged && project.changeReview?.report) {
      this.showChangeReport(project.changeReview.kind, project.changeReview.report, true);
    }
    const revision = project.source?.commit ? `Commit ${project.source.commit}` : isCandidate ? 'Local candidate' : 'Local snapshot';
    const provenance = this.$('provenance');
    provenance.textContent = [project.boardPath, revision, hash && `Board SHA-256 ${hash}`].filter(Boolean).join(' · ');
    const review = this.root.querySelector('[data-action="review"]');
    review.disabled = !project.review?.available || !this.callbacks.onReview;
    this.$('review-status').textContent = project.review?.available
      ? (project.schematicPath ? `PCB and schematic review · ${project.schematicPath}` : 'PCB review available.')
      : 'KiCad WebView review unavailable.';
    const manifest = this.$('manifest');
    manifest.href = projectPath(project.id, '/manifest');
    manifest.hidden = !project.review?.manifestAvailable;
    this.$('step').hidden=!project.geometry?.stepAvailable;this.$('step').href=projectPath(project.id,'/board.step');
    this.$('include-dnp').checked = Boolean(project.options?.includeDnp);
    this.$('proxy-height').value = project.options?.proxyHeightMm ?? '';
    for (const [action, callback] of [['enclosure', 'onEnclosure'], ['check', 'onCheck']]) {
      const button = this.root.querySelector(`[data-action="${action}"]`);
      button.hidden = !this.callbacks[callback];
      button.disabled = action === 'check' && !(project.geometry?.jobId && project.mechanical?.enclosure);
    }
    const enclosureStatus = this.$('enclosure-status');
    enclosureStatus.hidden = !project.mechanical?.enclosure;
    const enclosure = project.mechanical?.enclosure;
    const tray = project.mechanical?.tray;
    enclosureStatus.textContent = tray
      ? `Board-linked tray · ${tray.wallMm} mm walls · ${tray.clearanceMm} mm envelope clearance`
      : enclosure ? `Fixed enclosure attached${enclosure.name ? ` · ${enclosure.name}` : ''}.` : '';
    this.$('tray-wall').value = tray?.wallMm ?? 2;
    this.$('tray-clearance').value = tray?.clearanceMm ?? 2;
    const checks=project.mechanical?.checks,checkResult=this.$('check-result');checkResult.hidden=!checks;this.$('check-report').hidden=!checks;if(checks){checkResult.textContent=`${checks.interferences.length} interference(s) · nearest gap ${checks.minimumGap?.distance?.toFixed(3)??'unknown'} mm · ${checks.complete?'completed':'partial'} geometry checks · ${checks.coverage.complete?'complete':'incomplete'} component model coverage${checks.envelopeScreen.insideBounds?'':' · outside enclosure bounding envelope'}`;this.$('check-report').href=projectPath(project.id,'/mechanical-report');}
    const diagnostics = this.$('diagnostics');
    diagnostics.replaceChildren();
    for (const message of project.diagnostics ?? []) {
      const item = document.createElement('li');
      item.textContent = message;
      diagnostics.append(item);
    }
    this.$('diagnostics-details').hidden = !diagnostics.childElementCount;
    this.$('diagnostics-heading').textContent = `Import and build diagnostics (${diagnostics.childElementCount})`;
    this.renderComponents();
  }

  selectComponent(uuid, notify = false) {
    this.selected = uuid ?? '';
    this.$('components').value = this.selected;
    this.action('candidate-use-selected').disabled = !this.selected;
    if (notify && this.selected) this.callbacks.onSelect?.(this.selected);
  }

  renderComponents() {
    const all = this.project?.geometry?.components ?? this.project?.components ?? [];
    const matched = filterComponents(all, this.$('search').value);
    const select = this.$('components');
    select.replaceChildren();
    for (const component of matched) {
      const status = [
        component.dnp && component.status !== 'excluded-dnp' && 'DNP',
        MODEL_STATUS[component.status],
      ].filter(Boolean).join(' · ');
      textOption(select, component.uuid, [component.ref || component.uuid, component.value, status].filter(Boolean).join(' · '));
      select.lastElementChild.title = component.uuid;
    }
    select.disabled = !matched.length;
    select.value = this.selected ?? '';
    this.action('candidate-use-selected').disabled = !this.selected;
    const counts = new Map();
    for (const component of all) counts.set(component.status, (counts.get(component.status) ?? 0) + 1);
    const issues = [
      ['partial', 'partial'],
      ['missing', 'missing'],
      ['proxy', 'proxy'],
      ['excluded-dnp', 'DNP excluded'],
    ].filter(([value]) => counts.has(value)).map(([value, label]) => `${counts.get(value)} ${label}`);
    this.$('component-status').textContent = all.length
      ? [`${matched.length} of ${all.length} PCB components`, ...issues].join(' · ')
      : 'Build the PCB geometry to inspect its component mapping.';
  }
}
