// The tiny Z car: arcade drift physics + visuals (wheels, suspension lean, lights).
//
// Physics idea: velocity and heading are separate. Lateral velocity (in the car's frame) decays
// with "grip". Grip is high normally and drops a lot while drifting, so the nose can point into
// the corner while the car slides. In a drift, steering adds yaw relative to the direction of
// travel, so steering into the corner deepens the angle and steering out of it straightens up.

import * as THREE from 'three';
import { ROAD } from './config.js';
import { clamp, approach, damp, wrapAngle } from './noise.js';
import { buildCarModel, DEFAULT_LOOK } from './carmodels.js';

export const CAR = {
  wheelBase: 1.08,
  topSpeed: 33,
  offTop: 18,
  reverseTop: 18,
  accel: 24, // punchy kart-style launch (race mode)
  accelChill: 14.5, // smooth pull in free roam
  brake: 22,
  steerMax: 0.62,
  maxLat: 13,
  gripRoad: 7.2,
  gripOff: 3.6,
  gripDrift: 1.3,
  gripHandbrake: 0.7,
  driftAngle: 0.68, // drift angle (rad) at full steer, off throttle
  driftThrottleAngle: 0.22, // extra angle with full throttle
  driftAngleRate: 3.8, // how fast the nose swings toward the target angle
  driftKeep: 0.5, // share of lost sideways speed turned back into forward speed
  // drift turbo: hold a drift to charge it, let go to fire it
  chargeLevels: [0.55, 1.35, 2.4], // seconds of good drifting for blue / orange / purple
  boostTime: [0, 0.55, 0.9, 1.3],
  boostTop: 5.5, // extra top speed while boosting (m/s)
  boostAccel: 15,
  gravity: 24,
};

// boost flavors: drift levels 1-3, plus trick landings, boost pads and rocket starts
export const BOOST_COLORS = {
  1: { core: '#E9F6FF', flame: '#4FA8FF' },
  2: { core: '#FFF3C4', flame: '#FF8A2A' },
  3: { core: '#FFE6FF', flame: '#D45BFF' },
  trick: { core: '#FFF3C4', flame: '#FF7A2A' },
  pad: { core: '#FFF3C4', flame: '#FF6A1A' },
  start: { core: '#FFF3C4', flame: '#FF8A2A' },
};

const TRICKS = ['flip', 'roll', 'spin'];
const BOOST_CODES = [0, 1, 2, 3, 'trick', 'pad', 'start'];

function spring(state, target, k, c, dt) {
  state.v += (k * (target - state.x) - c * state.v) * dt;
  state.x += state.v * dt;
  return state.x;
}

// Underglow: an additive glow on the ground under the car (rainbow cycles around the car)
const GLOW_VERT = /* glsl */ `
uniform vec2 uScale;
varying vec2 vP;
void main() {
  vP = vec2(position.x * uScale.x, -position.z * uScale.y);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const GLOW_FRAG = /* glsl */ `
uniform float uTime;
uniform float uRainbow;
uniform float uIntensity;
uniform vec3 uColor;
uniform vec2 uHalf;
uniform vec2 uPlane;
varying vec2 vP;
vec3 hsv(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
void main() {
  vec2 ep = vec2(vP.x / (uHalf.x * 1.75), vP.y / (uHalf.y * 1.6));
  float r = length(ep);
  float core = exp(-r * r * 2.15);
  float halo = exp(-r * r * 0.85) * 0.42;
  float bodyShade = mix(0.68, 1.0, smoothstep(0.18, 0.78, r));
  float glow = (core + halo) * bodyShade * smoothstep(1.55, 0.25, r);
  vec2 e = uPlane - abs(vP);
  glow *= smoothstep(0.0, 0.85, min(e.x, e.y));
  vec3 col = uColor;
  if (uRainbow > 0.5) col = hsv(vec3(fract(atan(vP.x, vP.y) / 6.2831853 + uTime * 0.22), 0.8, 1.0));
  gl_FragColor = vec4(col * glow * uIntensity, 1.0);
}`;

// Shared snow-on-the-roof amount for every vehicle (set from the weather)
export const carSnow = { value: 0 };


export class Car {
  // opts.lights: give this car a real headlight (only the player, lights are expensive)
  constructor(gltfRoot, opts = {}) {
    this.root = new THREE.Group();
    // spin pivots around the middle of the car (tricks); tilt follows the ground
    this.spin = new THREE.Group();
    this.spin.position.y = 0.45;
    this.tilt = new THREE.Group();
    this.tilt.position.y = -0.45;
    this.lean = new THREE.Group();
    this.root.add(this.spin);
    this.spin.add(this.tilt);
    this.tilt.add(this.lean);
    this.wheels = [];
    this.mats = { paint: [], head: [], tail: [] };
    this.look = { ...DEFAULT_LOOK };
    this.spec = { top: 1, accel: 1, offroad: 1 }; // the body's character (see carmodels.js)
    this.pipes = [{ x: 0.26, y: 0.27, z: -0.92 }, { x: -0.26, y: 0.27, z: -0.92 }]; // exhaust tips
    this.flameSize = 1;
    this.camLift = 0;
    this.paintHex = null;

    if (gltfRoot) this._setupModel(gltfRoot);
    else this._fallbackModel();
    this._shadows();

    // headlights (intensity 0 by day; never removed so shaders don't recompile)
    this.headlight = null;
    if (opts.lights !== false) {
      this.headlight = new THREE.SpotLight('#FFE9C4', 0, 34, 0.58, 0.85, 1.35);
      this.headlight.position.set(0, 0.45, 0.9);
      this.headlight.target.position.set(0, -0.6, 12);
      this.root.add(this.headlight, this.headlight.target);
    }
    this._buildFlames();
    this._makeGlow();
    this._fit();

    // state
    this.x = 0;
    this.z = 0;
    this.y = 0;
    this.vy = 0;
    this.vyG = 0;
    this.lastG = 0;
    this.yaw = 0;
    this.vx = 0;
    this.vz = 0;
    this.w = 0;
    this.steer = 0;
    this.drifting = false;
    this.grip = CAR.gripRoad;
    this.calm = 0;
    this.hardSteer = 0;
    this.surfaceGrip = 1;
    this.phiPrev = 0;
    this.phiDot = 0;
    this.pitch = 0;
    this.roll = 0;
    this.slopeF = 0;
    this.leanP = { x: 0, v: 0 };
    this.leanR = { x: 0, v: 0 };
    this.aLong = 0;
    this.aLat = 0;
    this.offroad = false;
    this.driftAngle = 0;
    this.speed = 0;
    this.vF = 0;
    this.steerVis = 0;
    this.braking = false;
    this.burnout = false;
    this.throttle = 0;
    this.airborne = false;
    this.q = {};
    this._q2 = {};
    // kart bits
    this.perf = { top: 1, accel: 1 }; // per-car tuning (bots)
    this.boost = 0; // seconds of boost left
    this.boostKind = 2;
    this.boostMax = 1;
    this.charge = 0; // seconds of good drifting this drift
    this.chargeLevel = 0;
    this.hbPrev = false;
    this.airTime = 0;
    this.jumpAir = false; // launched hard enough to trick
    this.rampT = 0;
    this.trick = null; // { kind, t, dur }
    this.tricks = 0; // tricks done this jump
    this.trickAngle = { x: 0, y: 0, z: 0 };
    this.mud = 0;
    this.padCool = 0;
    this.loopRide = null; // toy loop ride state (toyroom.js)
    this.pose = null; // { p, q } visual override while riding
    this.botCharge = 0; // bots fake a drift charge (for sparks)
    this.events = [];
  }

  _buildFlames() {
    // two exhaust flames: an outer colored cone and a hot inner core, additive so bloom catches them
    const geo = new THREE.ConeGeometry(0.11, 1, 7, 1, true).translate(0, -0.5, 0).rotateX(-Math.PI / 2);
    const mk = (color, opacity) =>
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    this.flameMat = mk('#FF8A2A', 0.9);
    this.flameCoreMat = mk('#FFF3C4', 1);
    this.flames = [];
    for (const x of [-0.26, 0.26]) {
      const outer = new THREE.Mesh(geo, this.flameMat);
      const core = new THREE.Mesh(geo, this.flameCoreMat);
      core.scale.set(0.5, 0.5, 0.6);
      outer.add(core);
      outer.position.set(x, 0.27, -0.92);
      outer.visible = false;
      outer.renderOrder = 3;
      outer.castShadow = false;
      core.castShadow = false;
      this.lean.add(outer);
      this.flames.push(outer);
    }
    this.flameLen = 0;
  }

  // fire a boost; kind: 1-3 drift levels, 'trick', 'pad', 'start'
  fireBoost(kind, seconds) {
    const t = seconds ?? CAR.boostTime[kind] ?? 1;
    if (this.boost < t) {
      this.boost = t;
      this.boostMax = t;
    } else this.boost = Math.min(this.boost + t * 0.25, Math.max(this.boostMax, t) + 0.3);
    this.boostKind = kind;
    const c = BOOST_COLORS[kind] || BOOST_COLORS[2];
    this.flameMat.color.set(c.flame);
    this.flameCoreMat.color.set(c.core);
    this.events.push({ type: 'boost', kind, seconds: t });
  }

  // underglow plane (sized to the body in _fit)
  _makeGlow() {
    this.glowMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uRainbow: { value: 1 },
        uIntensity: { value: 0 },
        uColor: { value: new THREE.Color('#ff5fd2') },
        uHalf: { value: new THREE.Vector2(0.5, 0.8) },
        uPlane: { value: new THREE.Vector2(1.4, 1.8) },
        uScale: { value: new THREE.Vector2(2.8, 3.6) },
      },
      vertexShader: GLOW_VERT,
      fragmentShader: GLOW_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    this.glow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.glowMat);
    this.glow.renderOrder = 1;
    this.glow.visible = false;
    this.glow.castShadow = false;
    this.glow.receiveShadow = false;
    this.tilt.add(this.glow);
    this.glowMode = 'off';
  }

  // measure the current body: wheelbase, size, headlight spot, underglow size
  _fit() {
    const hide = this.glow ? this.glow.visible : false;
    if (this.glow) this.glow.visible = false;
    const bb = new THREE.Box3();
    for (const c of this.lean.children) if (!this.flames || !this.flames.includes(c)) bb.expandByObject(c);
    if (this.glow) this.glow.visible = hide;
    if (bb.isEmpty()) bb.set(new THREE.Vector3(-0.55, 0, -0.9), new THREE.Vector3(0.55, 0.9, 0.9));
    this.length = bb.max.z - bb.min.z;
    this.width = bb.max.x - bb.min.x;
    this.height = bb.max.y;
    this.noseZ = bb.max.z;
    this.wheelBase = Math.max(0.8, this.frontZ - this.rearZ);
    if (this.headlight) this.headlight.position.set(0, Math.min(0.55, this.height * 0.5), this.noseZ - 0.05);
    if (this.glow) {
      const W = this.width + 2.6;
      const L = this.length + 2.6;
      this.glow.scale.set(W, 1, L);
      this.glow.position.set(0, 0.04, (bb.max.z + bb.min.z) / 2);
      // the plane geometry is 1x1 and scaled; the shader gets meters via uScale
      const u = this.glowMat.uniforms;
      u.uScale.value.set(W, L);
      u.uHalf.value.set(this.width * 0.5, this.length * 0.5);
      u.uPlane.value.set(W / 2, L / 2);
    }
  }

  _shadows() {
    this.root.traverse((o) => {
      if (o.isMesh && o.material !== this.flameMat && o.material !== this.flameCoreMat && o !== this.glow) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
  }

  // Swap this car's body and mods (look: { body, kit, wing, pipes }). template: the loaded car.glb.
  setLook(template, look) {
    if (!template) return;
    const built = buildCarModel(template, look);
    // out with the old
    for (const w of this.wheels) w.pivot.removeFromParent();
    this.wheels = [];
    for (const child of [...this.lean.children]) {
      if (this.flames.includes(child)) continue;
      child.traverse((o) => {
        if (o.isMesh && o.parent && o.parent.userData.own) o.geometry.dispose();
      });
      child.removeFromParent();
    }
    for (const m of [...this.mats.paint, ...this.mats.head, ...this.mats.tail, ...(this._claimed || [])]) m.dispose();
    this.mats = { paint: [], head: [], tail: [] };
    // in with the new
    this._setupModel(built.root);
    this._shadows();
    this.look = built.look;
    this.spec = built.stats;
    this.pipes = built.pipes;
    this.flameSize = built.flame;
    this.camLift = built.camLift;
    this.flames.forEach((f, i) => {
      const p = this.pipes[i % this.pipes.length];
      f.position.set(p.x, p.y, p.z - 0.01);
    });
    if (this.paintHex) this.setPaint(this.paintHex);
    this._fit();
  }

  _setupModel(src) {
    const carNode = src.getObjectByName('Car') || src.getObjectByName('Truck') || src;
    carNode.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(carNode.matrixWorld).invert();
    const body = carNode.getObjectByName('Body');
    const wheelNames = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'];

    // clone materials so recoloring never touches the cached GLTF
    const matCache = new Map();
    this._claimed = [];
    const claim = (m) => {
      if (!matCache.has(m)) {
        const c = m.clone();
        const name = (m.name || '').replace(/\.\d+$/, '');
        if (name === 'Paint') {
          c.roughness = 0.58;
          c.metalness = 0.03;
          addSnow(c);
          this.mats.paint.push(c);
        } else if (name === 'HeadLight') {
          c.emissive = new THREE.Color('#FFF1D2');
          c.emissiveIntensity = 0.35;
          if ('roughness' in c) c.roughness = 0.55;
          if ('metalness' in c) c.metalness = 0.02;
          this.mats.head.push(c);
        } else if (name === 'TailLight') {
          c.emissive = new THREE.Color('#FF2A3A');
          c.emissiveIntensity = 0.35;
          if ('roughness' in c) c.roughness = 0.55;
          if ('metalness' in c) c.metalness = 0.02;
          this.mats.tail.push(c);
        } else if (name === 'Glass') {
          c.roughness = 0.38;
          c.metalness = 0.05;
        } else {
          if ('roughness' in c) c.roughness = Math.max(c.roughness ?? 0.7, 0.72);
          if ('metalness' in c) c.metalness = Math.min(c.metalness ?? 0, 0.08);
        }
        matCache.set(m, c);
        this._claimed.push(c);
      }
      return matCache.get(m);
    };
    const remat = (obj) =>
      obj.traverse((o) => {
        if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map(claim) : claim(o.material);
      });

    const placeIn = (obj, parent) => {
      const m = new THREE.Matrix4().multiplyMatrices(inv, obj.matrixWorld);
      obj.removeFromParent();
      m.decompose(obj.position, obj.quaternion, obj.scale);
      parent.add(obj);
    };

    if (body) {
      remat(body);
      placeIn(body, this.lean);
    }
    // everything else that isn't a wheel also rides on the body
    for (const child of [...carNode.children]) {
      if (child === body || wheelNames.includes(child.name)) continue;
      remat(child);
      placeIn(child, this.lean);
    }
    for (const name of wheelNames) {
      const wheel = carNode.getObjectByName(name);
      if (!wheel) continue;
      remat(wheel);
      const m = new THREE.Matrix4().multiplyMatrices(inv, wheel.matrixWorld);
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const scl = new THREE.Vector3();
      m.decompose(pos, quat, scl);
      wheel.removeFromParent();
      wheel.position.set(0, 0, 0);
      wheel.quaternion.copy(quat);
      wheel.scale.copy(scl);
      const pivot = new THREE.Object3D();
      pivot.position.copy(pos);
      const spinner = new THREE.Object3D();
      pivot.add(spinner);
      spinner.add(wheel);
      this.tilt.add(pivot);
      const box = new THREE.Box3().setFromObject(spinner);
      const radius = Math.max(0.1, (box.max.y - box.min.y) / 2);
      const tw = Math.min(0.32, Math.max(0.12, box.max.x - box.min.x));
      this.wheels.push({ pivot, spinner, front: name.includes('F'), left: name.endsWith('L'), radius, pos, tw });
    }
    this._measure();
  }

  _fallbackModel() {
    const paint = new THREE.MeshStandardMaterial({ color: '#F2B33D', roughness: 0.58, metalness: 0.03, flatShading: true });
    this.mats.paint.push(paint);
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.38, 1.95), paint);
    body.position.y = 0.42;
    const cab = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.3, 0.8), new THREE.MeshStandardMaterial({ color: '#1E2A3A', flatShading: true }));
    cab.position.set(0, 0.74, -0.2);
    this.lean.add(body, cab);
    const tire = new THREE.MeshStandardMaterial({ color: '#26262A', flatShading: true });
    const geo = new THREE.CylinderGeometry(0.23, 0.23, 0.2, 12).rotateZ(Math.PI / 2);
    for (const [x, z, front, left] of [[0.5, 0.62, true, true], [-0.5, 0.62, true, false], [0.5, -0.62, false, true], [-0.5, -0.62, false, false]]) {
      const pivot = new THREE.Object3D();
      pivot.position.set(x, 0.23, z);
      const spinner = new THREE.Object3D();
      spinner.add(new THREE.Mesh(geo, tire));
      pivot.add(spinner);
      this.tilt.add(pivot);
      this.wheels.push({ pivot, spinner, front, left, radius: 0.23, pos: pivot.position.clone() });
    }
    this._measure();
  }

  _measure() {
    const fronts = this.wheels.filter((w) => w.front);
    const rears = this.wheels.filter((w) => !w.front);
    const avgZ = (arr) => arr.reduce((a, w) => a + w.pos.z, 0) / Math.max(1, arr.length);
    this.frontZ = fronts.length ? avgZ(fronts) : 0.62;
    this.rearZ = rears.length ? avgZ(rears) : -0.62;
    this.rearWheels = rears.length ? rears : this.wheels;
    const xs = this.wheels.map((w) => Math.abs(w.pos.x));
    this.halfTrack = xs.length ? Math.max(...xs) : 0.5;
    this.tireWidth = this.wheels.reduce((a, w) => Math.max(a, w.tw || 0.2), 0.12) * 0.9;
  }

  // 'off', 'rainbow' or a hex color
  setGlow(mode) {
    this.glowMode = mode;
    this.glow.visible = mode !== 'off';
    this.glowMat.uniforms.uRainbow.value = mode === 'rainbow' ? 1 : 0;
    if (mode !== 'off' && mode !== 'rainbow') this.glowMat.uniforms.uColor.value.set(mode);
  }

  setPaint(hex) {
    this.paintHex = hex;
    for (const m of this.mats.paint) m.color.set(hex);
  }

  resetTo(road, index) {
    const p = road.pointAt(index);
    this.x = p.x;
    this.z = p.z;
    this.yaw = p.h;
    this.vx = this.vz = this.w = 0;
    this.vy = 0;
    this.vyG = 0;
    this.steer = 0;
    this.drifting = false;
    this.grip = CAR.gripRoad;
    this.phiPrev = p.h;
    this.phiDot = 0;
    this.y = -1e9; // snaps to ground on next step
    this.lastG = null;
    this.boost = 0;
    this.charge = 0;
    this.chargeLevel = 0;
    this.trick = null;
    this.tricks = 0;
    this.jumpAir = false;
    this.airTime = 0;
    this.loopRide = null;
    this.pose = null;
  }

  step(dt, inp, world) {
    const terrain = world.terrain;
    const q = world.road.query(this.x, this.z, this.q);
    // surface: worlds can supply their own (race tracks: width, mud); endless uses the road width
    if (world.surface) {
      const sf = world.surface(this.x, this.z, q);
      this.offroad = sf.offroad;
      this.mud = sf.mud;
    } else {
      this.offroad = q.dist > ROAD.halfWidth + 0.7;
      this.mud = 0;
    }
    const boosting = this.boost > 0;
    if (this.padCool > 0) this.padCool -= dt;

    // steering input smoothing (faster return to center)
    const st = inp.steer;
    const rate = st === 0 || Math.sign(st) !== Math.sign(this.steer) ? 7.5 : 4.4;
    this.steer = approach(this.steer, st, rate * dt);

    const s = Math.sin(this.yaw);
    const c = Math.cos(this.yaw);
    let vF = this.vx * s + this.vz * c;
    let vL = this.vx * c - this.vz * s;
    const speed = Math.hypot(this.vx, this.vz);
    const driftAngle = speed > 1 ? -Math.atan2(vL, Math.max(0.5, Math.abs(vF))) : 0;
    this.driftAngle = driftAngle;

    const sp = this.spec;
    const baseTop = CAR.topSpeed * this.perf.top * sp.top;
    let topSpeed = this.offroad ? Math.min(baseTop, CAR.offTop * sp.offroad) : baseTop;
    if (this.mud > 0) topSpeed *= 1 - (0.42 * this.mud) / sp.offroad;
    if (boosting) topSpeed += CAR.boostTop * (this.offroad || this.mud > 0 ? 1.6 : 1); // boosts help through grass and mud
    const steerAngle = (this.steer * CAR.steerMax) / (1 + speed * 0.05);
    let wGrip = (vF * Math.tan(steerAngle)) / this.wheelBase;
    const demand = Math.abs(wGrip) * speed;
    const wMax = (CAR.maxLat * (0.4 + 0.6 * this.surfaceGrip)) / Math.max(speed, 0.5);
    wGrip = clamp(wGrip, -wMax, wMax);

    // drift state machine: handbrake + steer starts one; so does throwing it into a corner
    // (full steer held for a moment at speed with throttle or a brake stab)
    const hbEdge = inp.handbrake && !this.hbPrev;
    this.hbPrev = inp.handbrake;
    if (Math.abs(this.steer) > 0.85 && (inp.throttle > 0.5 || inp.brake > 0.3)) this.hardSteer += dt;
    else this.hardSteer = 0;
    const wasDrifting = this.drifting;
    if (!this.drifting) {
      // no hop: the car stays planted and just swings into a smooth slide
      if (inp.handbrake && speed > 5 && Math.abs(vF) > 4 && Math.abs(this.steer) > 0.15 && !this.airborne) {
        this._startDrift(1);
      } else if (vF > 12.5 && this.hardSteer > 0.24 && demand > CAR.maxLat * 1.2) this._startDrift(0.6);
    } else {
      const donutHold = inp.throttle > 0.5 && Math.abs(this.steer) > 0.7;
      if (speed < (donutHold ? 2 : 3.5)) {
        this.drifting = false;
        this.charge = 0;
      } else if (Math.abs(driftAngle) < 0.1 && !inp.handbrake) {
        this.calm += dt;
        if (this.calm > 0.25) this.drifting = false;
      } else this.calm = 0;
    }
    // drift turbo (race mode only): builds while sliding at a decent angle, fires when the drift ends
    // on its own. Free roam has no turbo so drifting stays smooth and chill.
    const kart = !!world.kart;
    if (this.drifting && kart) {
      if (Math.abs(driftAngle) > 0.16 && speed > 7 && !this.airborne) this.charge += dt * (0.75 + Math.min(Math.abs(driftAngle), 0.9) * 0.6);
      let lvl = 0;
      for (let i = 0; i < CAR.chargeLevels.length; i++) if (this.charge >= CAR.chargeLevels[i]) lvl = i + 1;
      if (lvl > this.chargeLevel) this.events.push({ type: 'charge', level: lvl });
      this.chargeLevel = lvl;
    } else if (wasDrifting || this.chargeLevel) {
      if (this.chargeLevel > 0 && speed > 4) this.fireBoost(this.chargeLevel);
      this.charge = 0;
      this.chargeLevel = 0;
    }

    const thrIn = inp.throttle;

    // grip blending
    let gripT = this.offroad ? CAR.gripOff : CAR.gripRoad;
    if (this.drifting) gripT = inp.handbrake ? CAR.gripHandbrake : CAR.gripDrift * (this.offroad ? 0.8 : 1);
    if (boosting && !this.drifting) gripT *= 1.1;
    gripT *= this.surfaceGrip * (sp.grip ?? 1); // weather: rain and snow make everything slipperier
    if (this.mud > 0) gripT *= 1 - 0.3 * this.mud;
    this.grip = this.grip > gripT ? damp(this.grip, gripT, 14, dt) : damp(this.grip, gripT, this.drifting ? 3 : 2.4, dt);

    // yaw
    if (this.drifting) {
      // steering picks the drift angle (nose into the corner); the yaw rate chases it smoothly
      const reach = (inp.handbrake ? 1.0 : CAR.driftAngle + CAR.driftThrottleAngle * thrIn) * (this.spec.drift ?? 1);
      const angT = clamp(this.steer, -1, 1) * reach;
      let wT = this.phiDot + CAR.driftAngleRate * (angT - driftAngle);
      let lim = 1.05;
      // held handbrake + steer = spin it around (works rolling backwards too: J-turns and 360s)
      const spin = inp.handbrake && Math.abs(this.steer) > 0.35 && speed > 4;
      const donut = thrIn > 0.5 && Math.abs(this.steer) > 0.7 && speed > 2;
      if (spin || donut) {
        const dir = Math.sign(vF * this.steer) || Math.sign(this.steer) || 1;
        wT = dir * (spin ? 2.6 + Math.min(speed, 25) * 0.045 : 2.7);
        lim = 3.2;
      }
      if (Math.abs(driftAngle) > lim) wT -= (driftAngle - Math.sign(driftAngle) * lim) * 6;
      this.w = damp(this.w, wT, 8, dt);
    } else {
      this.w = damp(this.w, wGrip, speed < 3 ? 6 : 11, dt);
    }

    // longitudinal
    const thr = inp.throttle;
    const brk = inp.brake;
    // burnout: gas + brake (or handbrake) at a standstill spins the rears in place
    this.burnout = !this.airborne && speed < 3 && thr > 0.55 && (brk > 0.35 || inp.handbrake);
    let aF = 0;
    if (!this.burnout && thr > 0 && vF < topSpeed) {
      const r = Math.max(0, vF) / topSpeed;
      aF += (kart ? CAR.accel : CAR.accelChill) * this.perf.accel * sp.accel * thr * (1 - r * r * 0.82) * (this.drifting ? 1.08 : 1);
    }
    if (boosting) {
      this.boost = Math.max(0, this.boost - dt);
      if (vF < topSpeed) aF += CAR.boostAccel * Math.min(1, this.boost / 0.25 + 0.3);
    }
    if (brk > 0) {
      if (vF > 0.6) aF -= CAR.brake * brk;
      else if (vF > -CAR.reverseTop) aF -= 13 * brk;
    }
    if (inp.handbrake && !this.burnout) aF -= Math.sign(vF) * (this.drifting ? 2.6 : 9);
    aF -= Math.sign(vF) * (0.35 + 0.0016 * vF * vF + ((this.offroad && !boosting ? 1.6 : 0) + this.mud * 4) / sp.offroad);
    if (vF > topSpeed) aF -= (vF - topSpeed) * (boosting ? 1.5 : 1.1);
    if (!this.airborne) aF -= 9.8 * this.slopeF * 0.75;
    const vFn = vF + aF * dt;
    if (thr === 0 && brk === 0 && !boosting && Math.sign(vFn) !== Math.sign(vF) && Math.abs(vF) < 1.2) vF = 0;
    else vF = vFn;

    // lateral grip (part of the lost sideways speed is kept as forward speed while drifting)
    // (capped so a drift can never add speed on its own)
    const vLn = vL * Math.exp(-this.grip * dt);
    if (this.drifting && vF !== 0) vF += Math.sign(vF) * (Math.sqrt(vF * vF + vL * vL - vLn * vLn) - Math.abs(vF)) * CAR.driftKeep;
    vL = vLn;
    if (this.burnout) {
      const hold = Math.exp(-10 * dt);
      vF *= hold;
      vL *= hold;
    }

    const pvx = this.vx;
    const pvz = this.vz;
    this.vx = s * vF + c * vL;
    this.vz = c * vF - s * vL;

    const phi = Math.atan2(this.vx, this.vz);
    if (speed > 1.5) this.phiDot = damp(this.phiDot, wrapAngle(phi - this.phiPrev) / dt, 18, dt);
    else this.phiDot = damp(this.phiDot, 0, 18, dt);
    this.phiPrev = phi;

    // less steering authority in the air
    this.yaw = wrapAngle(this.yaw + this.w * dt * (this.airborne && this.jumpAir ? 0.45 : 1));
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    // accelerations for body lean (car frame)
    const ax = (this.vx - pvx) / dt;
    const az = (this.vz - pvz) / dt;
    this.aLong = damp(this.aLong, ax * s + az * c, 10, dt);
    this.aLat = damp(this.aLat, ax * c - az * s, 10, dt);

    this.vF = vF;
    this.speed = Math.hypot(this.vx, this.vz);
    this.braking = brk > 0 && vF > 0.5;
    this.throttle = thr;

    // vertical: follow the ground, small hops over crests, real launches off ramps
    world.road.query(this.x, this.z, q);
    const g = terrain.ground(this.x, this.z, q);
    if (terrain.onRamp) this.rampT = 0.18;
    else this.rampT = Math.max(0, this.rampT - dt);
    if (this.lastG === null || this.y < -1e8) {
      this.y = g;
      this.vy = 0;
      this.lastG = g;
    }
    this.vy -= CAR.gravity * dt;
    this.y += this.vy * dt;
    if (this.y <= g) {
      const wasAirborne = this.airborne;
      if (wasAirborne && this.jumpAir) this._land();
      this.vyG = damp(this.vyG, clamp((g - this.lastG) / dt, -14, 14), 14, dt);
      this.y = g;
      // land flat: no relaunch bounce after airtime. Ramps can still launch from the ground.
      this.vy = wasAirborne ? 0 : Math.min(this.vyG, this.rampT > 0 ? 14 : 3.5);
      if (wasAirborne) { this.leanP.v = 0; this.leanR.v = 0; }
      this.airborne = false;
      this.airTime = 0;
      if (!wasAirborne && this.vy > 5) this.jumpAir = true; // launching off a ramp
      else if (this.rampT <= 0) this.jumpAir = false;
    } else {
      this.airborne = this.y > g + 0.05;
      if (this.airborne) this.airTime += dt;
      // tricks: tap the drift button in the air
      if (this.jumpAir && hbEdge && this.y > g + 0.3 && (!this.trick || this.trick.t > this.trick.dur * 0.6)) {
        const kind = Math.abs(inp.steer) > 0.3 ? 'roll' : TRICKS[(this.tricks + (Math.random() * 3) | 0) % 3];
        this.trick = { kind, t: 0, dur: 0.42, dir: inp.steer > 0.3 ? 1 : inp.steer < -0.3 ? -1 : Math.random() < 0.5 ? 1 : -1, base: this.trick ? this._trickTotal() : { x: 0, y: 0, z: 0 } };
        this.tricks++;
        this.events.push({ type: 'trick', kind, count: this.tricks });
      }
    }
    if (this.trick) this.trick.t += dt;
    this.lastG = g;
  }

  // ---- network state (compact array) ---------------------------------------------------
  // [x, y, z, yaw, vx, vz, flags, driftAngle, steer, boost, boostKind, charge, trick, trickT, trickDir, mud]
  packState() {
    const r = (v, k = 100) => Math.round(v * k) / k;
    const flags = (this.drifting ? 1 : 0) | (this.airborne ? 2 : 0) | (this.braking ? 4 : 0) | (this.offroad ? 8 : 0) | (this.jumpAir ? 16 : 0);
    const tr = this.trick;
    return [
      r(this.x), r(this.y), r(this.z), r(this.yaw, 1000), r(this.vx), r(this.vz), flags,
      r(this.driftAngle, 1000), r(this.steer), r(this.boost), BOOST_CODES.indexOf(this.boostKind),
      this.drifting ? this.chargeLevel : this.botCharge || 0,
      tr ? TRICKS.indexOf(tr.kind) + 1 : 0, tr ? r(tr.t) : 0, tr ? tr.dir : 0, r(this.mud),
    ];
  }

  // drive this car from a received state (other players and, on clients, the bots)
  applyState(s, dt) {
    const pvx = this.vx, pvz = this.vz;
    this.x = s[0];
    this.y = s[1];
    this.z = s[2];
    this.yaw = s[3];
    this.vx = s[4];
    this.vz = s[5];
    const f = s[6];
    this.drifting = !!(f & 1);
    this.airborne = !!(f & 2);
    this.braking = !!(f & 4);
    this.offroad = !!(f & 8);
    this.jumpAir = !!(f & 16);
    this.driftAngle = s[7];
    this.steer = s[8];
    this.boost = s[9];
    const kind = BOOST_CODES[s[10]] ?? 2;
    if (kind !== this.boostKind || (this.boost > 0 && this.boostMax < this.boost)) {
      this.boostKind = kind;
      const c = BOOST_COLORS[kind] || BOOST_COLORS[2];
      this.flameMat.color.set(c.flame);
      this.flameCoreMat.color.set(c.core);
    }
    if (this.boost > this.boostMax || this.boost === 0) this.boostMax = Math.max(0.3, this.boost);
    this.chargeLevel = this.drifting ? s[11] : 0;
    this.botCharge = this.drifting ? 0 : s[11];
    if (s[12] > 0) {
      const kindT = TRICKS[s[12] - 1];
      if (!this.trick || this.trick.kind !== kindT) this.trick = { kind: kindT, t: s[13], dur: 0.42, dir: s[14] || 1 };
      else this.trick.t = Math.max(this.trick.t, s[13]);
    } else this.trick = null;
    this.mud = s[15] || 0;
    const s0 = Math.sin(this.yaw), c0 = Math.cos(this.yaw);
    this.vF = this.vx * s0 + this.vz * c0;
    this.speed = Math.hypot(this.vx, this.vz);
    this.throttle = 1;
    if (dt > 0) {
      const ax = (this.vx - pvx) / dt, az = (this.vz - pvz) / dt;
      this.aLong = damp(this.aLong, clamp(ax * s0 + az * c0, -30, 30), 10, dt);
      this.aLat = damp(this.aLat, clamp(ax * c0 - az * s0, -30, 30), 10, dt);
    }
  }

  // take over a car from a received state and carry on driving it here (joining mid-race)
  adopt(s) {
    this.applyState(s, 0);
    this.drifting = false;
    this.charge = 0;
    this.chargeLevel = 0;
    this.botCharge = 0;
    this.trick = null;
    this.tricks = 0;
    this.steer = 0;
    this.w = 0;
    this.vy = 0;
    this.vyG = 0;
    this.hbPrev = false;
    this.grip = CAR.gripRoad;
    this.phiPrev = Math.atan2(this.vx, this.vz) || this.yaw;
    this.phiDot = 0;
    this.lastG = null; // settles onto the ground on the next step
    this.airborne = false;
    this.jumpAir = false;
  }

  _trickTotal() {
    const a = this.trickAngle;
    return { x: a.x, y: a.y, z: a.z };
  }

  _land() {
    if (this.tricks > 0) {
      this.fireBoost('trick', 0.5 + 0.2 * Math.min(this.tricks, 3));
      this.events.push({ type: 'land', tricks: this.tricks });
    }
    this.tricks = 0;
    this.trick = null;
    this.jumpAir = false;
  }

  _startDrift(kick) {
    this.drifting = true;
    this.calm = 0;
    this.w += Math.sign(this.steer || 1) * kick * 1.3;
  }

  updateVisual(dt, world, night) {
    const terrain = world.terrain;
    if (this.pose) {
      // scripted ride (toy loops): the world hands us a full orientation
      this.root.position.copy(this.pose.p);
      this.root.quaternion.copy(this.pose.q);
      this.pitch = this.roll = 0;
      this.tilt.rotation.set(0, 0, 0);
      this.spin.rotation.set(0, 0, 0);
      this.trickAngle.x = this.trickAngle.y = this.trickAngle.z = 0;
      this._visualRest(dt, night);
      return;
    }
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, this.yaw, 0);

    // terrain pitch / roll from four ground samples
    const s = Math.sin(this.yaw);
    const c = Math.cos(this.yaw);
    const q2 = this._q2;
    const sample = (ox, oz) => {
      const x = this.x + ox;
      const z = this.z + oz;
      world.road.query(x, z, q2);
      return terrain.ground(x, z, q2);
    };
    const fz = this.frontZ;
    const rz = this.rearZ;
    const ht = this.halfTrack;
    const hf = sample(s * fz, c * fz);
    const hb = sample(s * rz, c * rz);
    const hl = sample(c * ht, -s * ht);
    const hr = sample(-c * ht, s * ht);
    const pitchT = Math.atan2(hf - hb, fz - rz);
    const rollT = Math.atan2(hl - hr, ht * 2);
    this.pitch = damp(this.pitch, pitchT, this.airborne ? 2 : 14, dt);
    this.roll = damp(this.roll, rollT, this.airborne ? 2 : 14, dt);
    this.slopeF = Math.sin(this.pitch);
    this.tilt.rotation.set(-this.pitch, 0, this.roll, 'YXZ');

    // tricks: a quick flip / barrel roll / flat spin around the middle of the car
    const ta = this.trickAngle;
    if (this.trick) {
      const tr = this.trick;
      const f = clamp(tr.t / tr.dur, 0, 1);
      const e = 1 - Math.pow(1 - f, 3);
      const full = Math.PI * 2 * e * tr.dir;
      ta.x = tr.kind === 'flip' ? -Math.abs(full) : 0;
      ta.z = tr.kind === 'roll' ? full : 0;
      ta.y = tr.kind === 'spin' ? full : 0;
    } else {
      ta.x = damp(ta.x, 0, 20, dt);
      ta.y = damp(ta.y, 0, 20, dt);
      ta.z = damp(ta.z, 0, 20, dt);
      if (Math.abs(ta.x) > 0.5 || Math.abs(ta.y) > 0.5 || Math.abs(ta.z) > 0.5) ta.x = ta.y = ta.z = 0;
    }
    this.spin.rotation.set(ta.x, ta.y, ta.z);
    this._visualRest(dt, night);
  }

  _visualRest(dt, night) {
    // bouncy toy suspension
    const bo = this.spec.bounce ?? 1;
    const lp = spring(this.leanP, clamp(this.aLong * 0.0065 * bo, -0.07 * bo, 0.07 * bo), 140 / bo, 10 / bo, dt);
    const lr = spring(this.leanR, clamp(this.aLat * 0.0105 * bo, -0.1 * bo, 0.1 * bo), 140 / bo, 10 / bo, dt);
    this.lean.rotation.set(-lp, 0, lr);
    this.lean.position.y = Math.abs(lr) * 0.05;

    // wheels
    const steerT = this.drifting ? clamp(-this.driftAngle * 0.9 + this.steer * 0.2, -0.6, 0.6) : (this.steer * CAR.steerMax) / (1 + this.speed * 0.05);
    this.steerVis = damp(this.steerVis, steerT, 14, dt);
    const camber = this.look.camber === 2 ? 0.3 : this.look.camber === 1 ? 0.13 : 0;
    for (const w of this.wheels) {
      w.spinner.rotation.x += ((this.vF + (this.burnout && !w.front ? 7 : 0)) / w.radius) * dt;
      if (w.front) w.pivot.rotation.y = this.steerVis;
      w.pivot.rotation.z = camber * (w.left ? 1 : -1);
    }

    // lights
    const brake = this.braking ? 1 : 0;
    for (const m of this.mats.tail) m.emissiveIntensity = damp(m.emissiveIntensity, 0.35 + night * 0.75 + brake * 1.7, 16, dt);
    for (const m of this.mats.head) m.emissiveIntensity = 0.12 + night * 1.55;
    if (this.headlight) this.headlight.intensity = night * 34;

    // exhaust flames while boosting
    const want = this.boost > 0 ? 0.55 + 0.75 * Math.min(1, this.boost / Math.max(0.3, this.boostMax * 0.5)) : 0;
    this.flameLen = damp(this.flameLen, want, want > this.flameLen ? 30 : 10, dt);
    const on = this.flameLen > 0.03;
    for (const f of this.flames) {
      f.visible = on;
      if (!on) continue;
      const flick = 0.8 + Math.random() * 0.4;
      const w = (0.8 + this.flameLen * 0.9) * this.flameSize;
      f.scale.set(w, w, this.flameLen * flick * 1.15 * (0.6 + 0.4 * this.flameSize));
    }

    if (this.glow.visible) {
      const u = this.glowMat.uniforms;
      u.uTime.value += dt;
      u.uIntensity.value = 0.38 + night * 0.82;
    }
  }

  wheelWorld(out, i) {
    const w = this.wheels[i % this.wheels.length];
    out.set(w.pos.x, 0, w.pos.z).applyAxisAngle(_Y, this.yaw);
    out.x += this.x;
    out.z += this.z;
    out.y = this.y;
    return out;
  }

  rearWheelWorld(out, i) {
    const w = this.rearWheels[i % this.rearWheels.length];
    out.set(w.pos.x, 0, w.pos.z).applyAxisAngle(_Y, this.yaw);
    out.x += this.x;
    out.z += this.z;
    out.y = this.y;
    return out;
  }
}

const _Y = new THREE.Vector3(0, 1, 0);

// snow settles on upward-facing paint (roof, hood) when it's snowing
function addSnow(mat) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uSnow = carSnow;
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uSnow;`)
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
      if (uSnow > 0.001) {
        vec3 wN = inverseTransformDirection(normal, viewMatrix);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.97, 1.0), uSnow * smoothstep(0.6, 0.9, wN.y));
      }`,
      );
  };
  mat.customProgramCacheKey = () => 'minidrift-car-snow';
}
