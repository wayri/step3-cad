import * as THREE from 'three';
import {MechanismPose, jointTravel} from './mechanism.mjs';
import {createParametricPart, checkAssemblyInterferences} from './assembly-studio.mjs';
import {buildMechanicalWatch} from './watch-generator.mjs';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/**
 * Exact closed-loop planar crank-slider solver.
 * Returns piston displacement from TDC/origin (mm) and connecting rod angle (deg).
 */
export function solveCrankSlider(crankRadiusMm, rodLengthMm, crankAngleDeg) {
  const r = Math.max(0.1, Number(crankRadiusMm));
  const L = Math.max(r + 0.1, Number(rodLengthMm));
  const theta = crankAngleDeg * DEG2RAD;
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);
  const sinBeta = (r * sinT) / L;
  const betaRad = -Math.asin(Math.max(-1, Math.min(1, sinBeta)));
  const pistonX = r * cosT + Math.sqrt(Math.max(0, L * L - r * r * sinT * sinT));
  const zeroX = r + L; // position at theta = 0
  return {
    pistonOffsetMm: pistonX - zeroX,
    rodAngleDeg: betaRad * RAD2DEG,
    crankPinXY: [r * cosT, r * sinT],
  };
}

/**
 * Interactive Kinematic + Dynamic Physics Simulation Engine.
 * Units at CAD boundary: mm and deg. Internal dynamics: SI (m, rad, kg, N, N*m, s).
 */
export class SimulationEngine {
  constructor(pose, config = {}) {
    this.pose = pose;
    this.mode = config.mode || 'kinematic'; // 'kinematic' | 'dynamic'
    this.gravity = config.gravity ?? 9.81; // m/s^2
    this.gravityAxis = new THREE.Vector3(...(config.gravityAxis || [0, 0, -1])).normalize();
    this.substeps = Math.max(1, Math.min(32, config.substeps || 8));
    this.detectCollisions = Boolean(config.detectCollisions);
    this.stopOnCollision = Boolean(config.stopOnCollision);
    this.time = 0;
    this.states = new Map();
    this.drivers = new Map();
    this.linkages = config.linkages || [];
    this.telemetry = [];
    this.maxTelemetry = 600;
    this.lastCollisions = [];
    this.initStates();
  }

  initStates() {
    this.states.clear();
    this.drivers.clear();
    for (const [id, joint] of this.pose.joints) {
      const isLinear = joint.kind === 'prismatic';
      const q0 = isLinear ? joint.value / 1000 : joint.value * DEG2RAD;
      const v0 = isLinear ? (joint.initialVelocity || 0) / 1000 : (joint.initialVelocity || 0) * DEG2RAD;
      this.states.set(id, {
        q: q0,         // m or rad
        v: v0,         // m/s or rad/s
        a: 0,          // m/s^2 or rad/s^2
        mass: Math.max(0.01, Number(joint.massKg) || 0.5),
        inertia: Math.max(1e-5, Number(joint.inertiaKgM2) || 0.002),
        comArmM: (Number(joint.comArmMm) || 0) / 1000,
        comAxis: new THREE.Vector3(...(joint.comAxis || [1, 0, 0])).normalize(),
        stiffness: Math.max(0, Number(joint.stiffness) || 0),
        damping: Math.max(0, Number(joint.damping) || 0),
        friction: Math.max(0, Number(joint.friction) || 0),
        restitution: Math.max(0, Math.min(1, Number(joint.restitution ?? 0.3))),
        restQ: isLinear ? (Number(joint.restPosition) || 0) / 1000 : (Number(joint.restPosition) || 0) * DEG2RAD,
        torque: Number(joint.appliedForce) || 0,
      });
      this.drivers.set(id, {
        type: joint.driver || (joint.motorSpeed ? 'motor' : joint.oscAmp ? 'oscillate' : 'manual'),
        speed: Number(joint.motorSpeed) || 0,        // deg/s or mm/s
        amplitude: Number(joint.oscAmp) || 0,        // deg or mm
        frequency: Number(joint.oscFreq) || 0.5,     // Hz
        phase: Number(joint.oscPhase) || 0,          // rad
      });
    }
  }

  setDriver(id, driverPatch) {
    const existing = this.drivers.get(id) || { type: 'manual', speed: 0, amplitude: 0, frequency: 0.5, phase: 0 };
    this.drivers.set(id, { ...existing, ...driverPatch });
  }

  setPhysics(id, physicsPatch) {
    const existing = this.states.get(id);
    if (!existing) return;
    Object.assign(existing, physicsPatch);
  }

  reset() {
    this.time = 0;
    this.telemetry.length = 0;
    this.lastCollisions = [];
    for (const [id, joint] of this.pose.joints) {
      const initVal = Number.isFinite(joint.initialValue) ? joint.initialValue : 0;
      joint.value = initVal;
      joint._coupledState = initVal;
    }
    this.initStates();
    this.pose.apply();
  }

  computeAccel(joint, st, q, v) {
    const isLinear = joint.kind === 'prismatic';
    const effInertia = isLinear ? st.mass : st.inertia;
    let force = st.torque;

    // Spring-damper restoring force/torque
    force += -st.stiffness * (q - st.restQ) - st.damping * v;

    // Gravity contribution
    if (this.gravity !== 0) {
      if (isLinear) {
        const gProj = joint.direction.dot(this.gravityAxis);
        force += st.mass * this.gravity * gProj;
      } else if (st.comArmM > 0) {
        // Rotate COM arm vector around joint axis by q to compute exact gravitational torque tau = (r x m*g) . axis
        const rVec = st.comAxis.clone().applyAxisAngle(joint.direction, q).multiplyScalar(st.comArmM);
        const mg = this.gravityAxis.clone().multiplyScalar(st.mass * this.gravity);
        const tauVec = new THREE.Vector3().crossVectors(rVec, mg);
        force += tauVec.dot(joint.direction);
      }
    }

    // Coulomb dry friction
    if (st.friction > 0) {
      if (Math.abs(v) > 1e-5) {
        force -= Math.sign(v) * st.friction;
      } else if (Math.abs(force) <= st.friction) {
        force = 0;
      } else {
        force -= Math.sign(force) * st.friction;
      }
    }

    return force / effInertia;
  }

  stepDynamic(dt) {
    const h = dt / this.substeps;
    for (let s = 0; s < this.substeps; s++) {
      for (const [id, joint] of this.pose.joints) {
        if (joint.coupledTo) continue;
        const st = this.states.get(id);
        const isLinear = joint.kind === 'prismatic';
        const [minVal, maxVal] = jointTravel(joint);
        const minQ = isLinear ? minVal / 1000 : minVal * DEG2RAD;
        const maxQ = isLinear ? maxVal / 1000 : maxVal * DEG2RAD;

        // Classic 4th-order Runge-Kutta (RK4) for accurate energy conservation
        const k1q = st.v;
        const k1v = this.computeAccel(joint, st, st.q, st.v);

        const k2q = st.v + 0.5 * h * k1v;
        const k2v = this.computeAccel(joint, st, st.q + 0.5 * h * k1q, k2q);

        const k3q = st.v + 0.5 * h * k2v;
        const k3v = this.computeAccel(joint, st, st.q + 0.5 * h * k2q, k3q);

        const k4q = st.v + h * k3v;
        const k4v = this.computeAccel(joint, st, st.q + h * k3q, k4q);

        st.q += (h / 6) * (k1q + 2 * k2q + 2 * k3q + k4q);
        st.v += (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
        st.a = k4v;

        // Hard stops with bounce restitution
        if (st.q < minQ) {
          st.q = minQ;
          if (st.v < 0) st.v = -st.v * st.restitution;
        } else if (st.q > maxQ) {
          st.q = maxQ;
          if (st.v > 0) st.v = -st.v * st.restitution;
        }

        const cadVal = isLinear ? st.q * 1000 : st.q * RAD2DEG;
        joint.value = THREE.MathUtils.clamp(cadVal, minVal, maxVal);
        this.pose.syncCouplings(id);
      }
    }
  }

  stepKinematic(dt) {
    for (const [id, joint] of this.pose.joints) {
      if (joint.coupledTo) continue;
      const drv = this.drivers.get(id);
      if (!drv || drv.type === 'manual') continue;
      const [minVal, maxVal] = jointTravel(joint);
      let next = joint.value;
      if (drv.type === 'motor') {
        next = joint.value + drv.speed * dt;
        if (joint.kind === 'revolute' && maxVal - minVal >= 360) {
          // Continuous wrap for full-rotation motors
          const span = maxVal - minVal;
          while (next > maxVal) next -= span;
          while (next < minVal) next += span;
        } else if (next >= maxVal || next <= minVal) {
          next = THREE.MathUtils.clamp(next, minVal, maxVal);
          drv.speed = -drv.speed;
        }
      } else if (drv.type === 'oscillate') {
        const mid = (minVal + maxVal) / 2;
        const amp = Math.min(drv.amplitude || (maxVal - minVal) / 2, (maxVal - minVal) / 2);
        next = mid + amp * Math.sin(2 * Math.PI * drv.frequency * this.time + drv.phase);
      }
      const st = this.states.get(id);
      const isLinear = joint.kind === 'prismatic';
      const prevQ = st.q;
      joint.value = THREE.MathUtils.clamp(next, minVal, maxVal);
      const newQ = isLinear ? joint.value / 1000 : joint.value * DEG2RAD;
      const newV = dt > 1e-6 ? (newQ - prevQ) / dt : 0;
      st.a = dt > 1e-6 ? (newV - st.v) / dt : 0;
      st.v = newV;
      st.q = newQ;
      this.pose.syncCouplings(id);
    }

    // Apply analytical closed-loop linkages (e.g., crank-slider)
    for (const link of this.linkages) {
      if (link.type === 'crank-slider') {
        const crank = this.pose.joints.get(link.crankId);
        const rod = this.pose.joints.get(link.rodId);
        const piston = this.pose.joints.get(link.pistonId);
        if (crank && piston) {
          const solved = solveCrankSlider(link.crankRadiusMm, link.rodLengthMm, crank.value);
          piston.value = THREE.MathUtils.clamp(solved.pistonOffsetMm, ...jointTravel(piston));
          if (rod) {
            // Rod is child of crank, so its relative rotation cancels crank angle + adds beta
            rod.value = THREE.MathUtils.clamp(solved.rodAngleDeg - crank.value, ...jointTravel(rod));
          }
        }
      }
    }
  }

  energy() {
    let kinetic = 0;
    let potential = 0;
    for (const [id, joint] of this.pose.joints) {
      const st = this.states.get(id);
      if (!st) continue;
      const isLinear = joint.kind === 'prismatic';
      const effInertia = isLinear ? st.mass : st.inertia;
      kinetic += 0.5 * effInertia * st.v * st.v;
      potential += 0.5 * st.stiffness * (st.q - st.restQ) ** 2;
      if (this.gravity !== 0) {
        if (isLinear) {
          const h = -st.q * joint.direction.dot(this.gravityAxis);
          potential += st.mass * this.gravity * h;
        } else if (st.comArmM > 0) {
          const rVec = st.comAxis.clone().applyAxisAngle(joint.direction, st.q).multiplyScalar(st.comArmM);
          const height = -rVec.dot(this.gravityAxis);
          potential += st.mass * this.gravity * (height + st.comArmM);
        }
      }
    }
    return { kinetic, potential, total: kinetic + potential };
  }

  step(dt, scene = null) {
    const safeDt = Math.max(0.0005, Math.min(0.05, Number(dt) || 1 / 60));
    this.time += safeDt;
    if (this.mode === 'dynamic') this.stepDynamic(safeDt);
    else this.stepKinematic(safeDt);
    this.pose.apply();

    let collisions = [];
    if (this.detectCollisions && scene) {
      const check = checkAssemblyInterferences(scene, { toleranceMm: 0.05 });
      collisions = check.interferences;
    }
    this.lastCollisions = collisions;

    const e = this.energy();
    const positions = {};
    const velocities = {};
    for (const [id, joint] of this.pose.joints) {
      const st = this.states.get(id);
      const isLinear = joint.kind === 'prismatic';
      positions[id] = Number(joint.value.toFixed(4));
      velocities[id] = Number((isLinear ? st.v * 1000 : st.v * RAD2DEG).toFixed(4));
    }
    const sample = {
      t: Number(this.time.toFixed(4)),
      positions,
      velocities,
      kineticJ: Number(e.kinetic.toFixed(6)),
      potentialJ: Number(e.potential.toFixed(6)),
      totalJ: Number(e.total.toFixed(6)),
      collisions: collisions.length,
    };
    this.telemetry.push(sample);
    if (this.telemetry.length > this.maxTelemetry) this.telemetry.shift();
    return sample;
  }

  exportCsv() {
    if (!this.telemetry.length) return 'time_s,kinetic_J,potential_J,total_J,collisions\n';
    const jointIds = [...this.pose.joints.keys()];
    const header = ['time_s', ...jointIds.map(id => `${id}_pos`), ...jointIds.map(id => `${id}_vel`), 'kinetic_J', 'potential_J', 'total_J', 'collisions'];
    const rows = this.telemetry.map(s => [
      s.t,
      ...jointIds.map(id => s.positions[id] ?? 0),
      ...jointIds.map(id => s.velocities[id] ?? 0),
      s.kineticJ, s.potentialJ, s.totalJ, s.collisions,
    ].join(','));
    return [header.join(','), ...rows].join('\n') + '\n';
  }
}

/**
 * Six ready-to-run interactive simulation presets (parametric Three.js + joints + dynamics).
 */
export function buildSimulationPreset(presetId) {
  if (presetId === 'analog-watch') {
    const watch = buildMechanicalWatch();
    return { name: watch.name, mode: 'kinematic', parts: watch.parts, operations: watch.operations };
  }
  if (presetId === 'gear-train') {
    const m = 2, z1 = 16, z2 = 32;
    const dist = m * (z1 + z2) / 2;
    return {
      name: 'Meshed Spur Gear Pair (2:1)',
      mode: 'kinematic',
      parts: [
        createParametricPart('plate', { id: 'gear-base', name: 'Gear Baseplate', width: 130, depth: 84, thickness: 5, origin: [dist / 2, 0, 0] }),
        createParametricPart('gear', { id: 'pinion', name: 'Drive Pinion (16T)', moduleMm: m, teeth: z1, faceWidth: 10, boreRadius: 4, origin: [0, 0, 6], color: [0.80, 0.62, 0.34] }),
        createParametricPart('gear', { id: 'wheel', name: 'Driven Gear (32T)', moduleMm: m, teeth: z2, faceWidth: 10, boreRadius: 6, origin: [dist, 0, 6], color: [0.46, 0.65, 0.80] }),
      ],
      operations: [
        { op: 'joint', id: 'pinion', kind: 'revolute', parent: 'gear-base', origin: [0, 0, 11], axis: [0, 0, 1], min: -360, max: 360, driver: 'motor', motorSpeed: 60 },
        { op: 'joint', id: 'wheel', kind: 'revolute', parent: 'gear-base', origin: [dist, 0, 11], axis: [0, 0, 1], min: -360, max: 360, coupledTo: 'pinion', ratio: -(z1 / z2), backlash: 0.5 },
      ],
    };
  }

  if (presetId === 'crank-slider') {
    const r = 18, L = 58;
    return {
      name: 'Crank-Slider Piston Engine',
      mode: 'kinematic',
      parts: [
        createParametricPart('box', { id: 'block', name: 'Engine Base', width: 120, depth: 34, height: 6, origin: [36, 0, 0], color: [0.35, 0.40, 0.46] }),
        createParametricPart('box', { id: 'crank', name: 'Crank Arm', width: r + 8, depth: 8, height: 6, origin: [r / 2, 0, 6], color: [0.82, 0.52, 0.28] }),
        createParametricPart('box', { id: 'rod', name: 'Connecting Rod', width: L + 6, depth: 6, height: 5, origin: [r + L / 2, 0, 12], color: [0.64, 0.72, 0.78] }),
        createParametricPart('box', { id: 'piston', name: 'Piston Slider', width: 22, depth: 20, height: 14, origin: [r + L, 0, 6], color: [0.42, 0.72, 0.64] }),
      ],
      operations: [
        { op: 'joint', id: 'crank', kind: 'revolute', parent: 'block', origin: [0, 0, 9], axis: [0, 0, 1], min: -360, max: 360, driver: 'motor', motorSpeed: 90 },
        { op: 'joint', id: 'rod', kind: 'revolute', parent: 'crank', origin: [r, 0, 14], axis: [0, 0, 1], min: -360, max: 360 },
        { op: 'joint', id: 'piston', kind: 'prismatic', parent: 'block', origin: [r + L, 0, 12], axis: [1, 0, 0], min: -45, max: 5 },
      ],
      linkages: [{ type: 'crank-slider', crankId: 'crank', rodId: 'rod', pistonId: 'piston', crankRadiusMm: r, rodLengthMm: L }],
    };
  }

  if (presetId === 'robot-arm') {
    return {
      name: '3-DOF Robotic Arm',
      mode: 'kinematic',
      parts: [
        createParametricPart('cylinder', { id: 'pedestal', name: 'Robot Base', radius: 22, height: 12, origin: [0, 0, 0], color: [0.30, 0.34, 0.40] }),
        createParametricPart('cylinder', { id: 'turret', name: 'Yaw Turret', radius: 14, height: 16, origin: [0, 0, 12], color: [0.48, 0.62, 0.76] }),
        createParametricPart('box', { id: 'upper-arm', name: 'Upper Arm', width: 10, depth: 10, height: 55, origin: [0, 0, 26], color: [0.84, 0.62, 0.28] }),
        createParametricPart('box', { id: 'forearm', name: 'Forearm', width: 48, depth: 8, height: 8, origin: [20, 0, 76], color: [0.58, 0.76, 0.68] }),
      ],
      operations: [
        { op: 'joint', id: 'turret', kind: 'revolute', parent: 'pedestal', origin: [0, 0, 12], axis: [0, 0, 1], min: -180, max: 180, driver: 'oscillate', oscAmp: 75, oscFreq: 0.25 },
        { op: 'joint', id: 'upper-arm', kind: 'revolute', parent: 'turret', origin: [0, 0, 26], axis: [0, 1, 0], min: -60, max: 60, driver: 'oscillate', oscAmp: 35, oscFreq: 0.35 },
        { op: 'joint', id: 'forearm', kind: 'revolute', parent: 'upper-arm', origin: [0, 0, 78], axis: [0, 1, 0], min: -90, max: 90, driver: 'oscillate', oscAmp: 50, oscFreq: 0.5 },
      ],
    };
  }

  if (presetId === 'pendulum') {
    return {
      name: 'Gravity Pendulum (Dynamic Physics)',
      mode: 'dynamic',
      parts: [
        createParametricPart('box', { id: 'stand', name: 'Pivot Stand', width: 20, depth: 20, height: 90, origin: [0, -18, 0], color: [0.34, 0.38, 0.44] }),
        createParametricPart('box', { id: 'bob-arm', name: 'Pendulum Arm', width: 8, depth: 8, height: 64, origin: [0, 0, 16], color: [0.85, 0.58, 0.30] }),
      ],
      operations: [
        {
          op: 'joint', id: 'bob-arm', kind: 'revolute', parent: 'stand',
          origin: [0, 0, 80], axis: [0, 1, 0], min: -175, max: 175,
          initialValue: 65, massKg: 0.8, inertiaKgM2: 0.0032, comArmMm: 45, comAxis: [0, 0, -1],
          damping: 0.0008, restitution: 0.6,
        },
      ],
    };
  }

  if (presetId === 'spring-mass') {
    return {
      name: 'Spring-Mass-Damper Oscillator (Dynamic)',
      mode: 'dynamic',
      parts: [
        createParametricPart('plate', { id: 'frame', name: 'Test Frame', width: 60, depth: 50, thickness: 6, origin: [0, 0, 0], color: [0.34, 0.38, 0.44] }),
        createParametricPart('box', { id: 'mass-block', name: 'Oscillating Mass (1 kg)', width: 26, depth: 26, height: 22, origin: [0, 0, 32], color: [0.42, 0.72, 0.86] }),
      ],
      operations: [
        {
          op: 'joint', id: 'mass-block', kind: 'prismatic', parent: 'frame',
          origin: [0, 0, 32], axis: [0, 0, 1], min: -24, max: 40,
          initialValue: 26, massKg: 1.0, stiffness: 80, damping: 1.2, restPosition: 0, restitution: 0.7,
        },
      ],
    };
  }

  // Default: hinge-slider
  return {
    name: 'Hinge & Slider Mechanism',
    mode: 'kinematic',
    parts: [
      createParametricPart('box', { id: 'mount', name: 'Ground bracket', width: 24, depth: 22, height: 5, origin: [0, 0, 0] }),
      createParametricPart('box', { id: 'arm', name: 'Swing arm', width: 64, depth: 10, height: 5, origin: [26, 0, 5] }),
      createParametricPart('box', { id: 'carriage', name: 'Sliding carriage', width: 16, depth: 16, height: 9, origin: [20, 0, 10] }),
    ],
    operations: [
      { op: 'motion-reference', id: 'arm-pivot', kind: 'fulcrum', name: 'Arm fulcrum', origin: [0, 0, 5], axis: [0, 0, 1] },
      { op: 'motion-reference', id: 'rail-axis', kind: 'axis', name: 'Carriage rail', origin: [20, 0, 10], axis: [1, 0, 0] },
      { op: 'joint', id: 'arm', kind: 'revolute', parent: 'mount', origin: [0, 0, 5], axis: [0, 0, 1], reference: 'arm-pivot', min: -120, max: 120, startStop: -90, endStop: 100, driver: 'oscillate', oscAmp: 60, oscFreq: 0.3 },
      { op: 'joint', id: 'carriage', kind: 'prismatic', parent: 'arm', origin: [20, 0, 10], axis: [1, 0, 0], reference: 'rail-axis', min: -10, max: 30, startStop: -6, endStop: 25, driver: 'oscillate', oscAmp: 12, oscFreq: 0.6 },
    ],
  };
}
