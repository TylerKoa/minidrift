// Skid marks / snow tracks (ring buffers of quads) and the particle pools used for drift smoke
// styles, dust and the like.

import * as THREE from 'three';

export class Skids {
  // opts: { tint, hold (s before fading), fade (s to fade out), minSeg (m), alpha }
  constructor(scene, max = 1800, opts = {}) {
    this.max = max;
    this.hold = opts.hold ?? 12;
    this.fade = opts.fade ?? 18;
    this.minSeg = opts.minSeg ?? 0.3;
    this.alphaScale = opts.alpha ?? 0.45;
    this.pos = new Float32Array(max * 18);
    this.col = new Float32Array(max * 24);
    this.age = new Float32Array(max).fill(999);
    this.alpha0 = new Float32Array(max);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo = g;
    const m = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -6,
      polygonOffsetUnits: -6,
    });
    this.material = m;
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
    this.last = [];
    this.idx = 0;
    this.tint = new THREE.Color(opts.tint ?? '#2B2A33');
    this.dirty = false;
    this.fadeAcc = 0;
  }

  breakTrail(i) {
    this.last[i] = null;
  }

  add(i, x, y, z, strength, width = 0.15) {
    const prev = this.last[i];
    if (!prev) {
      this.last[i] = { x, y, z };
      return;
    }
    const dx = x - prev.x;
    const dz = z - prev.z;
    const d = Math.hypot(dx, dz);
    if (d > 2.5) {
      this.last[i] = { x, y, z };
      return;
    }
    if (d < this.minSeg) return;
    const nx = (-dz / d) * width * 0.5;
    const nz = (dx / d) * width * 0.5;
    const k = this.idx;
    const p = this.pos;
    const o = k * 18;
    const ay = prev.y + 0.012;
    const by = y + 0.012;
    // two triangles: (a-, a+, b+) and (a-, b+, b-)
    p.set([prev.x - nx, ay, prev.z - nz, prev.x + nx, ay, prev.z + nz, x + nx, by, z + nz], o);
    p.set([prev.x - nx, ay, prev.z - nz, x + nx, by, z + nz, x - nx, by, z - nz], o + 9);
    this.age[k] = 0;
    this.alpha0[k] = this.alphaScale * Math.min(1, strength);
    const c = this.col;
    for (let v = 0; v < 6; v++) {
      const co = k * 24 + v * 4;
      c[co] = this.tint.r;
      c[co + 1] = this.tint.g;
      c[co + 2] = this.tint.b;
      c[co + 3] = this.alpha0[k];
    }
    this.idx = (k + 1) % this.max;
    this.last[i] = { x, y, z };
    this.dirty = true;
  }

  update(dt) {
    // fading runs at about 10 Hz so the big color buffer isn't re-uploaded every frame
    this.fadeAcc += dt;
    let any = this.dirty;
    if (this.fadeAcc >= 0.1) {
      const step = this.fadeAcc;
      this.fadeAcc = 0;
      const c = this.col;
      const end = this.hold + this.fade;
      for (let k = 0; k < this.max; k++) {
        if (this.age[k] > end) continue;
        this.age[k] += step;
        const a = this.age[k];
        if (a > this.hold) {
          const alpha = a > end ? 0 : this.alpha0[k] * (1 - (a - this.hold) / this.fade);
          for (let v = 0; v < 6; v++) c[k * 24 + v * 4 + 3] = alpha;
          any = true;
        }
      }
    }
    if (any) {
      this.geo.attributes.color.needsUpdate = true;
      this.geo.attributes.position.needsUpdate = true;
      this.dirty = false;
    }
  }

  clear() {
    this.age.fill(999);
    this.col.fill(0);
    this.last = [];
    this.geo.attributes.color.needsUpdate = true;
  }
}

// ---- particle pools -------------------------------------------------------------------------
// mode: 'puff' (rise + grow, smoke), 'float' (hearts: drift up, face the camera, wobble),
//       'flutter' (petals: swirl down slowly, tumble), 'twinkle' (stars: spin + pulse)

export class Puffs {
  constructor(scene, max = 260, opts = {}) {
    this.max = max;
    this.mode = opts.mode || 'puff';
    const geo = opts.geometry || new THREE.IcosahedronGeometry(1, 0);
    const mat =
      opts.material ||
      new THREE.MeshStandardMaterial({
        color: '#ffffff', roughness: 1, flatShading: true, transparent: true, opacity: 0.72, depthWrite: false,
        emissive: '#ffffff', emissiveIntensity: 0.25,
      });
    this.material = mat;
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.renderOrder = 3;
    const white = new THREE.Color('#ffffff');
    for (let i = 0; i < max; i++) this.mesh.setColorAt(i, white);
    scene.add(this.mesh);
    this.p = [];
    for (let i = 0; i < max; i++) this.p.push({ alive: false });
    this.next = 0;
    this.live = 0;
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._e = new THREE.Euler();
    this._v = new THREE.Vector3();
    this._s = new THREE.Vector3();
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < max; i++) this.mesh.setMatrixAt(i, zero);
  }

  spawn(x, y, z, vx, vy, vz, size, life, color) {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    const p = this.p[i];
    p.alive = true;
    p.x = x; p.y = y; p.z = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.size = size;
    p.life = 0;
    p.max = life;
    p.rx = Math.random() * 6;
    p.ry = Math.random() * 6;
    p.rz = Math.random() * 6;
    p.spin = (Math.random() - 0.5) * (this.mode === 'twinkle' ? 14 : this.mode === 'flutter' ? 7 : 3);
    p.seed = Math.random() * 100;
    this.mesh.setColorAt(i, color);
    this.mesh.instanceColor.needsUpdate = true;
  }

  update(dt, cam) {
    const m = this._m;
    const mode = this.mode;
    let any = false;
    for (let i = 0; i < this.max; i++) {
      const p = this.p[i];
      if (!p.alive) continue;
      any = true;
      p.life += dt;
      if (p.life >= p.max) {
        p.alive = false;
        m.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, m);
        continue;
      }
      const t = p.life / p.max;
      let s;
      if (mode === 'flutter') {
        const drag = Math.exp(-2.4 * dt);
        p.vx = p.vx * drag + Math.sin(p.life * 3.4 + p.seed) * 3.0 * dt;
        p.vz = p.vz * drag + Math.cos(p.life * 2.9 + p.seed) * 3.0 * dt;
        p.vy = p.vy * Math.exp(-1.7 * dt) + (Math.sin(p.life * 5 + p.seed) * 0.9 - 0.85) * dt;
        p.rx += p.spin * dt;
        p.ry += p.spin * 0.62 * dt;
        p.rz += p.spin * 0.78 * dt;
        s = p.size * (t < 0.08 ? t / 0.08 : t > 0.82 ? 1 - (t - 0.82) / 0.18 : 1);
      } else if (mode === 'float') {
        const drag = Math.exp(-2.5 * dt);
        p.vx *= drag;
        p.vz *= drag;
        p.vy = p.vy * drag + 1.6 * dt;
        const pop = t < 0.15 ? Math.sin((t / 0.15) * Math.PI * 0.5) * 1.15 : t > 0.85 ? 1 - (t - 0.85) / 0.15 : 1;
        s = p.size * pop;
      } else if (mode === 'twinkle') {
        const drag = Math.exp(-3 * dt);
        p.vx *= drag;
        p.vz *= drag;
        p.vy = p.vy * drag + 0.4 * dt;
        p.ry += p.spin * dt;
        s = p.size * (1 - t) * (0.75 + 0.25 * Math.sin(p.life * 25 + p.seed));
      } else {
        const drag = Math.exp(-2.2 * dt);
        p.vx *= drag;
        p.vz *= drag;
        p.vy = p.vy * drag + 0.6 * dt;
        p.rx += p.spin * dt;
        const grow = 0.55 + 1.05 * Math.sqrt(t);
        const fade = t < 0.6 ? 1 : 1 - (t - 0.6) / 0.4;
        s = p.size * grow * fade;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (cam) {
        const d2 = (p.x - cam.x) ** 2 + (p.y - cam.y) ** 2 + (p.z - cam.z) ** 2;
        if (d2 < 2.2) s *= Math.max(0, (Math.sqrt(d2) - 0.6) / 0.88);
      }
      if (mode === 'float' && cam) {
        // hearts face the camera and sway a little
        const yaw = Math.atan2(cam.x - p.x, cam.z - p.z);
        this._q.setFromEuler(this._e.set(0, yaw, Math.sin(p.life * 4 + p.seed) * 0.35, 'YXZ'));
      } else this._q.setFromEuler(this._e.set(p.rx, p.ry, p.rz));
      m.compose(this._v.set(p.x, p.y, p.z), this._q, this._s.set(s, mode === 'puff' ? s * 0.85 : s, s));
      this.mesh.setMatrixAt(i, m);
    }
    if (any) this.mesh.instanceMatrix.needsUpdate = true;
  }
}

// ---- shapes -------------------------------------------------------------------------------

function centered(geo, size) {
  geo.computeBoundingBox();
  const b = geo.boundingBox;
  const c = new THREE.Vector3();
  b.getCenter(c);
  geo.translate(-c.x, -c.y, -c.z);
  const span = Math.max(b.max.x - b.min.x, b.max.y - b.min.y);
  geo.scale(size / span, size / span, size / span);
  return geo.index ? geo.toNonIndexed() : geo;
}

function heartGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0, -0.9);
  s.bezierCurveTo(-0.15, -0.65, -1.05, -0.2, -1.0, 0.35);
  s.bezierCurveTo(-0.95, 0.95, -0.2, 1.05, 0, 0.55);
  s.bezierCurveTo(0.2, 1.05, 0.95, 0.95, 1.0, 0.35);
  s.bezierCurveTo(1.05, -0.2, 0.15, -0.65, 0, -0.9);
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.45, bevelEnabled: true, bevelThickness: 0.12, bevelSize: 0.1, bevelSegments: 1, curveSegments: 4 });
  return centered(g, 2);
}

function starGeometry() {
  const s = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
    const r = i % 2 === 0 ? 1 : 0.45;
    if (i === 0) s.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else s.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.35, bevelEnabled: true, bevelThickness: 0.12, bevelSize: 0.08, bevelSegments: 1 });
  return centered(g, 2);
}

function petalGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0, -1);
  s.bezierCurveTo(-0.72, -0.72, -0.92, 0.18, -0.58, 0.72);
  s.bezierCurveTo(-0.38, 1.02, -0.12, 0.88, 0, 0.72);
  s.bezierCurveTo(0.12, 0.88, 0.38, 1.02, 0.58, 0.72);
  s.bezierCurveTo(0.92, 0.18, 0.72, -0.72, 0, -1);
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.05, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.035, bevelSegments: 1, curveSegments: 7 });
  return centered(g, 1.65);
}

// ---- drift smoke styles ---------------------------------------------------------------------

export const SMOKES = [
  { key: 'cloud', name: 'cloud' },
  { key: 'rainbow', name: 'rainbow' },
  { key: 'flame', name: 'flame' },
  { key: 'sakura', name: 'sakura' },
  { key: 'sparkle', name: 'sparkle' },
  { key: 'hearts', name: 'hearts' },
];

const FLAME = ['#FFE27A', '#FFB347', '#FF8A3D', '#FF5E3A'].map((c) => new THREE.Color(c));
const SAKURA = ['#FFB7D1', '#FFD9E6', '#FFF7FA', '#F78FB8', '#FF9FC0', '#FFE3EE'].map((c) => new THREE.Color(c));
const SPARK = ['#FFF3A8', '#FFFFFF', '#A8F0FF', '#FFD36E'].map((c) => new THREE.Color(c));
const HEART = ['#FF6F9C', '#FF8FB1', '#FF4D7A', '#FFB3CB'].map((c) => new THREE.Color(c));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

export class DriftSmoke {
  constructor(scene) {
    this.cloud = new Puffs(scene, 260);
    const glowMat = () => new THREE.MeshBasicMaterial({ color: new THREE.Color(1.35, 1.35, 1.35), transparent: true, opacity: 0.85, depthWrite: false });
    this.glow = new Puffs(scene, 260, { material: glowMat() });
    this.hearts = new Puffs(scene, 90, {
      mode: 'float',
      geometry: heartGeometry(),
      material: new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.6, flatShading: true, emissive: '#ff4d7a', emissiveIntensity: 0.25 }),
    });
    this.stars = new Puffs(scene, 160, { mode: 'twinkle', geometry: starGeometry(), material: glowMat() });
    this.petals = new Puffs(scene, 300, {
      mode: 'flutter',
      geometry: petalGeometry(),
      material: new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.65, flatShading: true, side: THREE.DoubleSide, transparent: true, opacity: 0.94, emissive: '#ff9fc0', emissiveIntensity: 0.34 }),
    });
    this.pools = [this.cloud, this.glow, this.hearts, this.stars, this.petals];
    this.time = 0;
    this._c = new THREE.Color();
  }

  // how many particles per second each style wants, relative to cloud smoke
  rate(style) {
    return { hearts: 0.28, sparkle: 0.8, sakura: 1.3, flame: 1.1 }[style] ?? 1;
  }

  // one particle at a rear wheel. v = car velocity, a = drift angle magnitude, night 0..1
  emit(style, x, y, z, vx, vz, a, night) {
    const c = this._c;
    const r = Math.random;
    switch (style) {
      case 'rainbow': {
        c.setHSL((this.time * 1.1 + r() * 0.08) % 1, 0.9, 0.62);
        this.glow.spawn(x, y + 0.12, z, vx * 0.25 + (r() - 0.5) * 1.2, 0.5 + r() * 0.6, vz * 0.25 + (r() - 0.5) * 1.2, 0.15 + r() * 0.18 + a * 0.1, 0.8 + r() * 0.6, c);
        break;
      }
      case 'flame': {
        this.glow.spawn(x, y + 0.1, z, vx * 0.15 + (r() - 0.5), 1.0 + r() * 0.9, vz * 0.15 + (r() - 0.5), 0.12 + r() * 0.14 + a * 0.08, 0.35 + r() * 0.35, pick(FLAME));
        if (r() < 0.3) {
          c.setRGB(0.32, 0.3, 0.33);
          this.cloud.spawn(x, y + 0.3, z, vx * 0.2, 0.9 + r() * 0.5, vz * 0.2, 0.14 + r() * 0.12, 0.8 + r() * 0.5, c);
        }
        break;
      }
      case 'sakura': {
        const sway = (r() - 0.5) * 3.2;
        this.petals.spawn(x + (r() - 0.5) * 0.35, y + 0.22 + r() * 0.2, z + (r() - 0.5) * 0.35, vx * 0.34 + sway, 1.35 + r() * 1.7, vz * 0.34 + (r() - 0.5) * 3.2, 0.13 + r() * 0.09 + a * 0.03, 2.2 + r() * 1.2, pick(SAKURA));
        if (r() < 0.38) this.petals.spawn(x, y + 0.34, z, vx * 0.22 + (r() - 0.5) * 4.2, 1.8 + r() * 1.5, vz * 0.22 + (r() - 0.5) * 4.2, 0.08 + r() * 0.05, 1.7 + r() * 0.9, pick(SAKURA));
        break;
      }
      case 'sparkle':
        this.stars.spawn(x, y + 0.15, z, vx * 0.2 + (r() - 0.5) * 2.4, 1.0 + r() * 1.6, vz * 0.2 + (r() - 0.5) * 2.4, 0.09 + r() * 0.08, 0.6 + r() * 0.5, pick(SPARK));
        break;
      case 'hearts':
        this.hearts.spawn(x, y + 0.3, z, vx * 0.2 + (r() - 0.5) * 0.8, 0.6 + r() * 0.5, vz * 0.2 + (r() - 0.5) * 0.8, 0.14 + r() * 0.08, 1.3 + r() * 0.6, pick(HEART));
        break;
      default: {
        c.set('#F4F1EC').lerp(_night, night * 0.8);
        this.cloud.spawn(x + (r() - 0.5) * 0.2, y + 0.12, z + (r() - 0.5) * 0.2, vx * 0.25 + (r() - 0.5) * 1.2, 0.5 + r() * 0.6, vz * 0.25 + (r() - 0.5) * 1.2, 0.16 + r() * 0.2 + a * 0.12, 0.8 + r() * 0.6, c);
      }
    }
  }

  // dust kicked up off-road (always plain lit puffs)
  dust(x, y, z, vx, vz, color) {
    const r = Math.random;
    this.cloud.spawn(x, y + 0.1, z, vx * 0.15 + (r() - 0.5), 0.4 + r() * 0.4, vz * 0.15 + (r() - 0.5), 0.18 + r() * 0.18, 0.6 + r() * 0.4, color);
  }

  update(dt, cam, night) {
    this.time += dt;
    this.cloud.material.emissiveIntensity = 0.25 * (1 - night * 0.8);
    for (const p of this.pools) p.update(dt, cam);
  }
}

const _night = new THREE.Color('#8A90A8');
// Bright little additive sparks: drift-turbo sparks under the rear wheels and boost embers.
export class Sparks {
  constructor(scene, max = 420) {
    this.max = max;
    const geo = new THREE.OctahedronGeometry(1, 0);
    const mat = new THREE.MeshBasicMaterial({
      color: '#ffffff', transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    const white = new THREE.Color('#ffffff');
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < max; i++) {
      this.mesh.setColorAt(i, white);
      this.mesh.setMatrixAt(i, zero);
    }
    scene.add(this.mesh);
    this.p = [];
    for (let i = 0; i < max; i++) this.p.push({ alive: false });
    this.next = 0;
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 1, 0);
    this.any = false;
  }

  // gravity: how hard they fall (sparks fall, embers float)
  spawn(x, y, z, vx, vy, vz, size, life, color, gravity = 14) {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    const p = this.p[i];
    p.alive = true;
    p.x = x; p.y = y; p.z = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.size = size;
    p.life = 0;
    p.max = life;
    p.g = gravity;
    this.mesh.setColorAt(i, color);
    this.mesh.instanceColor.needsUpdate = true;
    this.any = true;
  }

  update(dt) {
    if (!this.any) return;
    const m = this._m;
    let alive = false;
    for (let i = 0; i < this.max; i++) {
      const p = this.p[i];
      if (!p.alive) continue;
      p.life += dt;
      if (p.life >= p.max) {
        p.alive = false;
        m.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, m);
        continue;
      }
      alive = true;
      p.vy -= p.g * dt;
      const drag = Math.exp(-1.5 * dt);
      p.vx *= drag;
      p.vz *= drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const t = p.life / p.max;
      const s = p.size * (1 - t * t);
      // stretch along the direction of travel so they read as streaks
      const sp = Math.hypot(p.vx, p.vy, p.vz);
      if (sp > 0.01) this._q.setFromUnitVectors(this._up, this._dir.set(p.vx / sp, p.vy / sp, p.vz / sp));
      m.compose(this._v.set(p.x, p.y, p.z), this._q, this._s.set(s * 0.6, s * (1 + Math.min(sp * 0.08, 2.2)), s * 0.6));
      this.mesh.setMatrixAt(i, m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.any = alive;
  }

  clear() {
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < this.max; i++) {
      this.p[i].alive = false;
      this.mesh.setMatrixAt(i, zero);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
