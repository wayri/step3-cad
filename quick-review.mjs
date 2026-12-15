import * as THREE from 'three';
import {icon} from './ui-icons.mjs';
import {DFM_PROFILES, runDfmAnalysis, applyDfmHeatmap, meshBalance} from './dfm-analysis.mjs';

/**
 * Nifty Quick View & Review Helper:
 * - X-Ray / Ghost mode & Isolate-with-Ghost-Context
 * - Wireframe mode
 * - 3D Bounding Box & Center-of-Mass (COM) overlay
 * - Camera Viewpoint Bookmarks (save / recall / delete)
 * - Timestamped Review Notes pinned to camera views + Markdown/JSON export
 */
export class QuickReviewController {
  constructor(scene, { getSelected } = {}) {
    this.scene = scene;
    this.getSelected = getSelected || (() => scene.selected);
    this.displayMode = 'normal'; // 'normal' | 'xray' | 'ghost-context' | 'wireframe'
    this.bookmarks = [];
    this.notes = [];
    this.boundsOverlay = null;
    this.savedMaterials = null;
  }

  setDisplayMode(mode) {
    this.restoreMaterials();
    this.displayMode = mode;
    if (mode === 'normal' || !this.scene.parts.length) {
      this.scene.invalidate();
      return;
    }
    const sel = this.getSelected();
    this.savedMaterials = this.scene.parts.map(part => ({
      part,
      transparent: part.material.transparent,
      opacity: part.material.opacity,
      depthWrite: part.material.depthWrite,
      wireframe: part.material.wireframe,
    }));

    for (const part of this.scene.parts) {
      if (mode === 'xray') {
        part.material.transparent = true;
        part.material.opacity = 0.28;
        part.material.depthWrite = false;
      } else if (mode === 'ghost-context') {
        const isSelected = sel && (part === sel || (sel.objectId && part.objectId === sel.objectId));
        if (!isSelected) {
          part.material.transparent = true;
          part.material.opacity = 0.18;
          part.material.depthWrite = false;
        }
      } else if (mode === 'wireframe') {
        part.material.wireframe = true;
      }
      part.material.needsUpdate = true;
    }
    this.scene.invalidate();
  }

  restoreMaterials() {
    if (!this.savedMaterials) return;
    for (const s of this.savedMaterials) {
      s.part.material.transparent = s.transparent;
      s.part.material.opacity = s.opacity;
      s.part.material.depthWrite = s.depthWrite;
      s.part.material.wireframe = s.wireframe;
      s.part.material.needsUpdate = true;
    }
    this.savedMaterials = null;
  }

  setBoundsAndComOverlay(enabled) {
    if (this.boundsOverlay) {
      this.scene.scene.remove(this.boundsOverlay);
      this.boundsOverlay.traverse(o => {
        o.geometry?.dispose();
        o.material?.dispose();
      });
      this.boundsOverlay = null;
    }
    if (!enabled || !this.scene.parts.length) {
      this.scene.invalidate();
      return null;
    }

    const group = new THREE.Group();
    group.name = 'QuickReviewBoundsCOM';
    const target = this.getSelected();
    const parts = target ? [target] : this.scene.parts.filter(p => p.mesh.visible);
    const box = new THREE.Box3();
    if (!parts.length || target && !target.mesh.visible) return null;
    const balance = meshBalance(parts);
    const com = balance?.point;
    for (const part of parts) box.expandByObject(part.mesh, true);

    const helper = new THREE.Box3Helper(box, 0x38bdf8);
    group.add(helper);

    if (com) {
      const arm = Math.max(3, box.getSize(new THREE.Vector3()).length() * 0.08);
      const pts = [
        com.x - arm, com.y, com.z, com.x + arm, com.y, com.z,
        com.x, com.y - arm, com.z, com.x, com.y + arm, com.z,
        com.x, com.y, com.z - arm, com.x, com.y, com.z + arm,
      ];
      const lineGeom = new THREE.BufferGeometry();
      lineGeom.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const cross = new THREE.LineSegments(lineGeom, new THREE.LineBasicMaterial({ color: 0xf59e0b, depthTest: false }));
      cross.renderOrder = 98;
      group.add(cross);
    }
    this.scene.scene.add(group);
    this.boundsOverlay = group;
    this.scene.invalidate();

    const origin = this.scene.origin || [0, 0, 0];
    const size = box.getSize(new THREE.Vector3());
    return {
      sizeMm: [size.x, size.y, size.z].map(v => Number(v.toFixed(2))),
      comMm: com ? com.toArray().map((v,i) => Number((v+origin[i]).toFixed(2))) : null,
      method: balance?.weighted ? 'Estimated center of mass' : 'Volume centroid · uniform density',
    };
  }

  captureCamera() {
    const cam = this.scene.camera;
    const target = this.scene.controls.target;
    return {
      position: cam.position.toArray(),
      target: target.toArray(),
      up: cam.up.toArray(),
      zoom: cam.zoom,
    };
  }

  applyCamera(state) {
    if (!state) return;
    const cam = this.scene.camera;
    cam.position.set(...state.position);
    cam.up.set(...state.up);
    cam.zoom = state.zoom || 1;
    this.scene.controls.target.set(...state.target);
    this.scene.syncOrbitUp?.();
    cam.updateProjectionMatrix();
    this.scene.controls.update();
    this.scene.updateDepth?.();
    this.scene.invalidate();
  }

  saveBookmark(label) {
    const entry = {
      id: `bm-${Date.now().toString(36)}-${this.bookmarks.length}`,
      label: (label || `View ${this.bookmarks.length + 1}`).trim(),
      camera: this.captureCamera(),
      createdAt: new Date().toISOString(),
    };
    this.bookmarks.push(entry);
    return entry;
  }

  addReviewNote(text, severity = 'info') {
    const clean = String(text || '').trim();
    if (!clean) throw Error('Enter a review note.');
    const sel = this.getSelected();
    const note = {
      id: `note-${Date.now().toString(36)}-${this.notes.length}`,
      text: clean,
      severity,
      part: sel ? sel.name : 'Assembly',
      camera: this.captureCamera(),
      createdAt: new Date().toISOString(),
    };
    this.notes.push(note);
    return note;
  }

  exportReviewMarkdown(modelName = 'Model', lastDfm = null) {
    const lines = [`# Design & DFM Review — ${modelName}`, '', `Generated: ${new Date().toISOString()}`, ''];
    if (lastDfm) {
      lines.push(`## DFM Summary (${lastDfm.profileLabel})`, `- **Score:** ${lastDfm.score}/100 (${lastDfm.status})`);
      const s = lastDfm.summary;
      lines.push('- **Bounds** '+s.boundsMm.join(' × ')+' mm',
        '- **Spare X/Y/Z** '+s.envelopeMarginMm.join(' / ')+' mm',
        '- **Estimated mass** '+(s.estimatedMassG === null ? 'Unavailable' :
          s.estimatedMassG+' g ('+s.material+', '+s.missingMass+' excluded)'),
        '- '+s.method, '');
      if (lastDfm.findings.length) {
        lines.push('### Findings');
        for (const f of lastDfm.findings) lines.push(`- **[${f.severity.toUpperCase()}]** ${f.message}`);
        lines.push('');
      }
    }
    if (this.notes.length) {
      lines.push('## Review Notes');
      for (const n of this.notes) lines.push(`- **[${n.severity.toUpperCase()}]** (${n.part}) ${n.text}`);
      lines.push('');
    }
    return lines.join('\n');
  }
}

/**
 * Inspector Panel UI for Manufacturing DFM Checks & Quick Review Tools.
 */
export class DfmReviewPanel {
  constructor(host, { scene, notice, download, getSelected, snapshotPng, selectPart }) {
    this.selectPart = selectPart;
    Object.assign(this, { host, scene, notice, download, getSelected, snapshotPng });
    this.controller = new QuickReviewController(scene, { getSelected });
    this.restoreHeatmap = null;
    this.lastDfm = null;
    this.root = document.createElement('section');
    this.root.className = 'mech-panel dfm-review-panel';
    this.root.innerHTML = `
      <div class="ecad-tabs" role="group" aria-label="DFM and Quick Review sections">
        <button type="button" data-dfm-tab="dfm" aria-pressed="true">DFM Checks</button>
        <button type="button" data-dfm-tab="review" aria-pressed="false">Quick Review</button>
      </div>

      <div data-dfm-page="dfm" class="control-group">
        <label>Manufacturing process
          <select data-dfm="profile">
            ${Object.values(DFM_PROFILES).map(p => `<option value="${p.id}">${p.label}</option>`).join('')}
          </select>
        </label>
        <div class="mech-grid">
          <label>Build / Pull axis
            <select data-dfm="axis">
              <option value="Z">+Z (Top)</option>
              <option value="Y">+Y</option>
              <option value="X">+X</option>
            </select>
          </label>
          <label>Scope
            <select data-dfm="scope">
              <option value="all">All visible parts</option>
              <option value="selected">Selected part only</option>
            </select>
          </label>
        </div>
        <label>Override density (kg/m³)<input data-dfm="density" type="number" step="any" placeholder="Component or process default"></label>
        <button type="button" class="action-button" data-dfm="run">Analyze parts</button>
        <div class="mech-actions">
          <button type="button" class="quiet-button" data-dfm="map-overhang">Overhang map</button>
          <button type="button" class="quiet-button" data-dfm="map-draft">Draft / Undercut</button>
          <button type="button" class="quiet-button" data-dfm="map-clear">Clear map</button>
        </div>
        <div data-dfm="summary" class="hint" role="status">Choose a process and analyze visible parts.</div>
        <div data-dfm="ranking"></div>
        <ul data-dfm="findings" class="ecad-diagnostics"></ul>
        <button type="button" class="quiet-button" data-dfm="export-json" disabled>Download DFM report (.json)</button>
      </div>

      <div data-dfm-page="review" class="control-group" hidden>
        <div class="section-heading">Quick Display Modes</div>
        <div class="mech-grid">
          <button type="button" class="quiet-button" data-rev="mode-normal" aria-pressed="true">Shaded</button>
          <button type="button" class="quiet-button" data-rev="mode-xray" aria-pressed="false">X-Ray Ghost</button>
          <button type="button" class="quiet-button" data-rev="mode-ghost-context" aria-pressed="false">Ghost Context</button>
          <button type="button" class="quiet-button" data-rev="mode-wireframe" aria-pressed="false">Wireframe</button>
        </div>
        <div class="mech-actions">
          <button type="button" class="quiet-button" data-rev="toggle-bounds" aria-pressed="false">Show Bounds &amp; COM</button>
          <button type="button" class="quiet-button" data-rev="snap-png">Quick PNG</button>
        </div>
        <p class="hint" data-rev="bounds-info"></p>

        <div class="section-heading">Quick Views &amp; Bookmarks</div>
        <div class="mech-actions">
          <button type="button" class="quiet-button" data-rev="view-iso">Iso</button>
          <button type="button" class="quiet-button" data-rev="view-top">Top</button>
          <button type="button" class="quiet-button" data-rev="view-front">Front</button>
          <button type="button" class="quiet-button" data-rev="view-right">Right</button>
        </div>
        <div class="mech-actions">
          <input type="text" data-rev="bm-label" placeholder="Bookmark name (e.g. Connector fit)" maxlength="60">
          <button type="button" class="quiet-button" data-rev="save-bm">Save view</button>
        </div>
        <div data-rev="bm-list" class="control-group"></div>

        <div class="section-heading">Review Notes</div>
        <div class="mech-actions">
          <input type="text" data-rev="note-text" placeholder="Pin a review comment to this view…" maxlength="200">
          <button type="button" class="quiet-button" data-rev="add-note">Pin note</button>
        </div>
        <ul data-rev="note-list" class="ecad-diagnostics"></ul>
        <button type="button" class="quiet-button" data-rev="export-md">Export review summary (.md)</button>
      </div>
    `;
    host.append(this.root);
    this.$d = k => this.root.querySelector(`[data-dfm="${k}"]`);
    this.$r = k => this.root.querySelector(`[data-rev="${k}"]`);
    this.wire();
  }

  wire() {
    for (const btn of this.root.querySelectorAll('[data-dfm-tab]')) {
      btn.onclick = () => {
        for (const b of this.root.querySelectorAll('[data-dfm-tab]')) b.setAttribute('aria-pressed', String(b === btn));
        for (const p of this.root.querySelectorAll('[data-dfm-page]')) p.hidden = p.dataset.dfmPage !== btn.dataset.dfmTab;
      };
    }
    this.$d('run').prepend(icon('check'));
    this.$d('export-json').prepend(icon('export'));
    this.$r('snap-png').prepend(icon('camera'));
    this.$r('export-md').prepend(icon('export'));

    for (const key of ['profile','axis','scope','density']) this.$d(key).oninput = () => this.resetResults();
    this.$d('run').onclick = () => this.runAnalysis();
    this.$d('map-overhang').onclick = () => this.showHeatmap('overhang');
    this.$d('map-draft').onclick = () => this.showHeatmap('draft');
    this.$d('map-clear').onclick = () => this.clearHeatmap();
    this.$d('export-json').onclick = () => {
      if (!this.lastDfm) return;
      this.download(new Blob([JSON.stringify(this.lastDfm, null, 2)], { type: 'application/json' }), 'step3-dfm-report.json');
    };

    for (const m of ['normal', 'xray', 'ghost-context', 'wireframe']) {
      this.$r(`mode-${m}`).onclick = () => {
        this.controller.setDisplayMode(m);
        for (const k of ['normal', 'xray', 'ghost-context', 'wireframe']) {
          this.$r(`mode-${k}`).setAttribute('aria-pressed', String(k === m));
        }
      };
    }

    this.$r('toggle-bounds').onclick = () => {
      const info = this.controller.setBoundsAndComOverlay(!this.controller.boundsOverlay);
      this.$r('toggle-bounds').setAttribute('aria-pressed', String(!!info));
      this.$r('bounds-info').textContent = info
        ? 'Bounds · '+info.sizeMm.join(' × ')+' mm\n'+(info.comMm ? info.method+' · ('+info.comMm.join(', ')+') mm' : 'Center unavailable for open or zero-volume geometry')
        : '';
    };

    this.$r('snap-png').onclick = () => this.snapshotPng?.();
    for (const v of ['iso', 'top', 'front', 'right']) {
      this.$r(`view-${v}`).onclick = () => this.scene.fit(v);
    }

    this.$r('save-bm').onclick = () => {
      if (!this.scene.parts.length) { this.notice('Open or create a model first.', true); return; }
      this.controller.saveBookmark(this.$r('bm-label').value);
      this.$r('bm-label').value = '';
      this.renderBookmarks();
    };

    this.$r('add-note').onclick = () => {
      try {
        this.controller.addReviewNote(this.$r('note-text').value);
        this.$r('note-text').value = '';
        this.renderNotes();
      } catch (e) {
        this.notice(e.message, true);
      }
    };

    this.$r('export-md').onclick = () => {
      const md = this.controller.exportReviewMarkdown('step3 CAD', this.lastDfm);
      this.download(new Blob([md], { type: 'text/markdown' }), 'step3-review-summary.md');
    };
  }

  resetResults() {
    this.clearHeatmap();
    this.lastDfm = null;
    this.$d('export-json').disabled = true;
    this.$d('summary').textContent = 'Analyze parts for a current snapshot.';
    this.$d('ranking').replaceChildren();
    this.$d('findings').replaceChildren();
    if (this.controller.boundsOverlay) this.$r('toggle-bounds').click();
  }

  showMassShares(report) {
    const ranking = this.$d('ranking');
    const sorted = report.parts.filter(p => p.massShare !== null).sort((a,b)=>b.massG-a.massG);
    if (!sorted.length) return;
    ranking.textContent = 'Mass share · '+(sorted.length>10 ? 'top 10 components' : 'select a component');
    for (const row of sorted.slice(0,10)) {
      const part = this.scene.parts.find(p => p.id === row.id);
      const button = document.createElement('button');
      button.type = 'button';
      button.title = row.name+' · '+row.densityKgM3+' kg/m³ · '+row.densitySource;
      const label = document.createElement('span');
      label.textContent = row.name;
      const bar = document.createElement('progress');
      bar.value = row.massShare;
      bar.setAttribute('aria-label','Share of estimated mass');
      button.append(label,row.massG.toFixed(2)+' g · '+(100*row.massShare).toFixed(1)+'%',bar);
      button.onclick = () => {
        if (!part?.mesh.visible || !this.scene.parts.includes(part)) return this.notice('Run analysis again.',true);
        this.selectPart(part);
      };
      ranking.append(button);
    }
  }

  runAnalysis() {
    this.resetResults();
    try {
      this.clearHeatmap();
      const targetPart = this.$d('scope').value === 'selected' ? this.getSelected() : null;
      if (this.$d('scope').value === 'selected' && !targetPart) throw Error('Select a visible component first.');
      const input = this.$d('density');
      const report = runDfmAnalysis(this.scene, {
        densityKgM3: input.value || input.validity.badInput ? input.valueAsNumber : null,
        profileId: this.$d('profile').value,
        pullAxis: this.$d('axis').value,
        targetPart,
      });
      this.lastDfm = report;
      this.$d('export-json').disabled = false;
      const s = report.summary;
      const bits = [
        `Snapshot · ${s.partsAnalyzed} part(s) · ${report.profileLabel}`,
        `Score: ${report.score}/100 (${report.status})`,
        `Bounds: ${s.boundsMm.join(' × ')} mm`,
        'Spare X/Y/Z · '+s.envelopeMarginMm.join(' / ')+' mm',
        'Volume · '+s.totalVolumeCm3+' cm³',
        s.estimatedMassG === null ? 'Mass unavailable' : (s.missingMass ? 'Partial' : 'Estimated')+' mass · '+s.estimatedMassG+' g',
        s.missingMass ? s.missingMass+' part(s) excluded from mass' : null,
        s.assumedDensity ? s.assumedDensity+' using '+DFM_PROFILES[report.profile].defaultMaterial : null,
        s.sampledParts ? 'Sampled surface areas · '+s.sampledParts+' parts' : null,
        s.closestSeparatedBoxes ? 'Closest separated boxes · '+s.closestSeparatedBoxes.distanceMm+' mm' : null,
        s.minWallMm != null ? `Sampled walls: ${s.minWallMm}–${s.maxWallMm} mm` : null,
        s.buyToFlyRatio != null ? `Buy-to-fly: ${s.buyToFlyRatio}:1` : null,
        s.estPrintMinutes != null ? `Est. FDM print: ~${s.estPrintMinutes} min` : null,
      ].filter(Boolean);
      this.$d('summary').textContent = bits.join('\n');
      this.showMassShares(report);

      const list = this.$d('findings');
      list.replaceChildren();
      if (!report.findings.length) {
        const li = document.createElement('li');
        li.textContent = `No DFM issues flagged for ${report.profileLabel}.`;
        list.append(li);
      } else {
        for (const f of report.findings) {
          const li = document.createElement('li');
          li.textContent = `[${f.severity.toUpperCase()}] ${f.message}`;
          list.append(li);
        }
      }
      this.notice(`DFM score: ${report.score}/100 (${report.findings.length} finding(s)).`);
    } catch (e) {
      this.notice(e.message, true);
    }
  }

  showHeatmap(mode) {
    if (!this.scene.parts.length) { this.notice('Open or create a model first.', true); return; }
    this.clearHeatmap();
    const profile = DFM_PROFILES[this.$d('profile').value] || DFM_PROFILES.fdm;
    this.restoreHeatmap = applyDfmHeatmap(this.scene, {
      mode,
      pullAxis: this.$d('axis').value,
      overhangDeg: profile.overhangDeg,
      minDraftDeg: Math.max(1.5, profile.minDraftDeg || 1.5),
    });
    this.notice(mode === 'overhang'
      ? 'Overhang heatmap: Red = support needed, Amber = marginal, Green = OK.'
      : 'Draft heatmap: Magenta = undercut, Yellow = low draft, Green = OK.');
  }

  clearHeatmap() {
    if (this.restoreHeatmap) {
      this.restoreHeatmap();
      this.restoreHeatmap = null;
    }
  }

  renderBookmarks() {
    const host = this.$r('bm-list');
    host.replaceChildren();
    for (const bm of this.controller.bookmarks) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quiet-button';
      btn.textContent = `Jump: ${bm.label}`;
      btn.onclick = () => this.controller.applyCamera(bm.camera);
      host.append(btn);
    }
  }

  renderNotes() {
    const list = this.$r('note-list');
    list.replaceChildren();
    for (const note of this.controller.notes) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quiet-button';
      btn.textContent = `[${note.part}] ${note.text}`;
      btn.onclick = () => this.controller.applyCamera(note.camera);
      li.append(btn);
      list.append(li);
    }
  }
}
