import * as THREE from 'three';

function lerpColorHex(hexA, hexB, t) {
  const a = new THREE.Color(hexA);
  const b = new THREE.Color(hexB);
  return a.lerp(b, Math.max(0, Math.min(1, t)));
}

function thermalColor(t) {
  const c = new THREE.Color();
  const u = Math.max(0, Math.min(1, t));
  // Blue (0.66) -> Cyan (0.50) -> Green (0.33) -> Yellow (0.16) -> Red (0.0)
  c.setHSL(0.66 * (1 - u), 0.88, 0.52);
  return c;
}

/**
 * Interactive Colored Animation & Basic Simulation Engine.
 * Works on any loaded or newly designed CAD assembly and restores original state on reset.
 */
export class ColorAnimationPlayer {
  constructor(scene, { onFrame } = {}) {
    this.scene = scene;
    this.onFrame = onFrame;
    this.preset = 'thermal-ramp';
    this.fromColor = '#2b7fff';
    this.toColor = '#ff4b3e';
    this.durationSec = 4;
    this.rotZDeg = 360;
    this.liftZMm = 20;
    this.loop = true;
    this.progress = 0; // 0..1
    this.running = false;
    this.raf = null;
    this.lastTs = 0;
    this.snapshot = null;
  }

  captureSnapshot() {
    if (this.snapshot) return;
    this.snapshot = this.scene.parts.map(part => ({
      part,
      position: part.mesh.position.clone(),
      quaternion: part.mesh.quaternion.clone(),
      color: part.material.color.clone(),
      emissive: part.material.emissive.clone(),
      emissiveIntensity: part.material.emissiveIntensity,
      vertexColors: part.material.vertexColors,
    }));
  }

  restore() {
    this.stop();
    if (!this.snapshot) return;
    for (const s of this.snapshot) {
      s.part.mesh.position.copy(s.position);
      s.part.mesh.quaternion.copy(s.quaternion);
      s.part.mesh.updateMatrixWorld();
      s.part.material.color.copy(s.color);
      s.part.material.emissive.copy(s.emissive);
      s.part.material.emissiveIntensity = s.emissiveIntensity;
      if (s.part.material.vertexColors !== s.vertexColors) {
        s.part.material.vertexColors = s.vertexColors;
        s.part.material.needsUpdate = true;
      }
    }
    this.snapshot = null;
    this.progress = 0;
    this.scene.invalidate();
    this.onFrame?.(0);
  }

  apply(t) {
    if (!this.scene.parts.length) return;
    this.captureSnapshot();
    const u = Math.max(0, Math.min(1, Number(t) || 0));
    this.progress = u;
    const count = this.snapshot.length;
    const wave = 0.5 - 0.5 * Math.cos(u * Math.PI * 2); // smooth 0 -> 1 -> 0
    const center = this.scene.center || new THREE.Vector3();

    for (let i = 0; i < count; i++) {
      const s = this.snapshot[i];
      const part = s.part;
      // Restore base transform first
      part.mesh.position.copy(s.position);
      part.mesh.quaternion.copy(s.quaternion);
      if (part.material.vertexColors) {
        part.material.vertexColors = false;
        part.material.needsUpdate = true;
      }

      if (this.preset === 'thermal-ramp') {
        const phase = count > 1 ? (i / (count - 1)) * 0.35 : 0;
        const heat = Math.min(1, wave * 0.85 + phase * wave);
        const col = thermalColor(heat);
        part.material.color.copy(col);
        part.material.emissive.copy(col);
        part.material.emissiveIntensity = 0.18 + heat * 0.25;
      } else if (this.preset === 'rainbow-cycle') {
        const col = new THREE.Color().setHSL((u + i / Math.max(1, count)) % 1, 0.78, 0.54);
        part.material.color.copy(col);
        part.material.emissive.setHex(0x000000);
        part.material.emissiveIntensity = 0;
      } else if (this.preset === 'highlight-sequence') {
        const activeIdx = Math.min(count - 1, Math.floor(u * count));
        if (i === activeIdx) {
          const col = new THREE.Color(this.toColor);
          part.material.color.copy(col);
          part.material.emissive.copy(col);
          part.material.emissiveIntensity = 0.45;
        } else {
          part.material.color.copy(s.color).multiplyScalar(0.55);
          part.material.emissive.setHex(0x000000);
          part.material.emissiveIntensity = 0;
        }
      } else if (this.preset === 'explode-pulse') {
        const dir = (part.mid ? part.mid.clone() : new THREE.Vector3()).sub(center);
        if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
        else dir.normalize();
        part.mesh.position.addScaledVector(dir, wave * Math.max(10, this.liftZMm));
        const col = lerpColorHex(this.fromColor, this.toColor, wave);
        part.material.color.copy(col);
        part.material.emissive.setHex(0x000000);
        part.material.emissiveIntensity = 0;
      } else if (this.preset === 'turntable') {
        const qRot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), u * Math.PI * 2);
        part.mesh.position.sub(center).applyQuaternion(qRot).add(center);
        part.mesh.quaternion.premultiply(qRot);
        const col = lerpColorHex(this.fromColor, this.toColor, wave);
        part.material.color.copy(col);
        part.material.emissive.setHex(0x000000);
        part.material.emissiveIntensity = 0;
      } else {
        // custom: color blend + Z rotation + Z lift
        const col = lerpColorHex(this.fromColor, this.toColor, wave);
        part.material.color.copy(col);
        const angle = THREE.MathUtils.degToRad(this.rotZDeg * u);
        const qRot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle);
        part.mesh.position.sub(center).applyQuaternion(qRot).add(center);
        part.mesh.position.z += wave * this.liftZMm;
        part.mesh.quaternion.premultiply(qRot);
      }
      part.mesh.updateMatrixWorld();
    }
    this.scene.invalidate();
    this.onFrame?.(u);
  }

  play() {
    if (this.running || !this.scene.parts.length) return;
    this.running = true;
    this.lastTs = 0;
    const tick = ts => {
      if (!this.running) return;
      const dt = this.lastTs ? Math.min(0.05, (ts - this.lastTs) / 1000) : 1 / 60;
      this.lastTs = ts;
      let next = this.progress + dt / Math.max(0.5, this.durationSec);
      if (next >= 1) {
        if (this.loop) next %= 1;
        else {
          this.apply(1);
          this.stop();
          return;
        }
      }
      this.apply(next);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop() {
    this.running = false;
    if (this.raf != null) {
      cancelAnimationFrame(this.raf);
      this.raf = null;
    }
  }
}
