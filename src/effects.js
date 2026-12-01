// Skid marks (ring buffer of quads) and chunky low-poly smoke puffs.

import * as THREE from 'three';

export class Skids {
  constructor(scene, max = 1800) {
    this.max = max;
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
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
    this.last = [];
    this.idx = 0;
    this.tint = new THREE.Color('#2B2A33');
    this.dirty = false;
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
    if (d < 0.3) return;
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
    this.alpha0[k] = 0.45 * Math.min(1, strength);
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
    const c = this.col;
    let any = this.dirty;
    for (let k = 0; k < this.max; k++) {
      if (this.age[k] > 30) continue;
      this.age[k] += dt;
      const a = this.age[k];
      if (a > 12) {
        const alpha = a > 30 ? 0 : this.alpha0[k] * (1 - (a - 12) / 18);
        for (let v = 0; v < 6; v++) c[k * 24 + v * 4 + 3] = alpha;
        any = true;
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

export class Puffs {
  constructor(scene, max = 260) {
    this.max = max;
    const geo = new THREE.IcosahedronGeometry(1, 0);
    const mat = new THREE.MeshStandardMaterial({
      color: '#ffffff', roughness: 1, flatShading: true, transparent: true, opacity: 0.72, depthWrite: false,
      emissive: '#ffffff', emissiveIntensity: 0.25,
    });
    this.material = mat;
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    const white = new THREE.Color('#ffffff');
    for (let i = 0; i < max; i++) this.mesh.setColorAt(i, white);
    scene.add(this.mesh);
    this.p = [];
    for (let i = 0; i < max; i++) this.p.push({ alive: false });
    this.next = 0;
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
    p.spin = (Math.random() - 0.5) * 3;
    this.mesh.setColorAt(i, color);
    this.mesh.instanceColor.needsUpdate = true;
  }

  // cam: optional camera position; puffs right in front of the lens are hidden
  update(dt, cam) {
    const m = this._m;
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
      const drag = Math.exp(-2.2 * dt);
      p.vx *= drag;
      p.vz *= drag;
      p.vy = p.vy * drag + 0.6 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.rx += p.spin * dt;
      const t = p.life / p.max;
      const grow = 0.55 + 1.05 * Math.sqrt(t);
      const fade = t < 0.6 ? 1 : 1 - (t - 0.6) / 0.4;
      let s = p.size * grow * fade;
      if (cam) {
        const d2 = (p.x - cam.x) ** 2 + (p.y - cam.y) ** 2 + (p.z - cam.z) ** 2;
        if (d2 < 2.2) s *= Math.max(0, (Math.sqrt(d2) - 0.6) / 0.88);
      }
      this._q.setFromEuler(this._e.set(p.rx, p.ry, 0));
      m.compose(this._v.set(p.x, p.y, p.z), this._q, this._s.set(s, s * 0.85, s));
      this.mesh.setMatrixAt(i, m);
    }
    if (any) this.mesh.instanceMatrix.needsUpdate = true;
  }
}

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
