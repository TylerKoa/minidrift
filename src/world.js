// Streams terrain chunks, road chunks and props around the car. Also owns colliders,
// knockable cones, spinning windmills and the water plane.

import * as THREE from 'three';
import { ROAD, TERRAIN, BIOMES } from './config.js';
import { Road } from './road.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Terrain } from './terrain.js';
import { MeshBuilder } from './meshbuilder.js';
import { Shapes } from './shapes.js';
import { Batcher, propMatrix, scatterChunk, biomeColorFn } from './props.js';
import { mulberry32, hashInts, clamp } from './noise.js';
import {
  trackSegment, trackSeam, chevrons, rampGeometry, loopGeometry, boosterGeometry, tireGeometry, buildShell,
  startLoop, stepLoop, endLoop,
} from './toyroom.js';

const CELL = 8;

// Snow layer shader patch. strength = max coverage, patch = how much noise breaks it up.
function addSnow(mat, snowU, strength, patch, key) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uSnow = snowU;
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uSnow;
float snowHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float snowNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(snowHash(i), snowHash(i + vec2(1.0, 0.0)), f.x), mix(snowHash(i + vec2(0.0, 1.0)), snowHash(i + vec2(1.0, 1.0)), f.x), f.y);
}`)
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        if (uSnow > 0.001) {
          vec3 wN = inverseTransformDirection(normal, viewMatrix);
          float cover = uSnow * ${strength.toFixed(2)} * smoothstep(0.45, 0.8, wN.y);
          if (${patch.toFixed(2)} > 0.0) {
            vec3 wP = (inverse(viewMatrix) * vec4(-vViewPosition, 1.0)).xyz;
            float n = snowNoise(wP.xz * 0.7) * 0.65 + snowNoise(wP.xz * 2.3) * 0.35;
            cover *= 1.0 - ${patch.toFixed(2)} * smoothstep(0.35, 0.8, n);
          }
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.95, 1.0), cover);
        }`,
      );
  };
  mat.customProgramCacheKey = () => `minidrift-snow-${key}`;
}
const cellKey = (ix, iz) => ix * 73856093 + iz * 19349663;

export class World {
  constructor(scene, seed, lib) {
    this.scene = scene;
    this.seed = seed;
    this.lib = lib;
    this.road = new Road(seed);
    this.terrain = new Terrain(seed, this.road);
    this.road.extendTo(1600);

    this.mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.92, metalness: 0 });
    this.roadMat = new THREE.MeshStandardMaterial({
      vertexColors: true, flatShading: true, roughness: 0.92, metalness: 0,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    });
    this.lineMat = new THREE.MeshStandardMaterial({
      vertexColors: true, flatShading: true, roughness: 0.78, metalness: 0,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    });

    // snow cover: whitens upward-facing terrain, props and the road (driven by weather).
    // The road gets a patchy, slightly greyer layer so it still reads as a road and tracks show.
    this.snowU = { value: 0 };
    addSnow(this.mat, this.snowU, 1.0, 0.0, 'terrain');
    addSnow(this.roadMat, this.snowU, 0.9, 0.35, 'road');
    addSnow(this.lineMat, this.snowU, 0.75, 0.35, 'line');

    this.terrainChunks = new Map();
    this.propChunks = new Map();
    this.roadChunks = new Map();
    this.grid = new Map();
    this.windmills = [];
    this.cones = [];
    this.screws = [];
    this.breaks = [];
    this.falling = [];

    // shared dynamic geometries
    this.coneGeo = lib.has('Cone') ? lib.geometry('Cone') : null;
    const screwHead = new THREE.CylinderGeometry(0.17, 0.17, 0.07, 6).translate(0, 0.17, 0);
    const screwShaft = new THREE.CylinderGeometry(0.055, 0.04, 0.3, 8).translate(0, -0.02, 0);
    const screwTip = new THREE.CylinderGeometry(0.04, 0.001, 0.12, 8).translate(0, -0.22, 0);
    this.screwGeo = mergeGeometries([screwHead, screwShaft, screwTip]);
    this.screwMat = new THREE.MeshStandardMaterial({
      color: '#9A8F84', emissive: '#2A2118', emissiveIntensity: 0.16,
      metalness: 0.78, roughness: 0.52, flatShading: true,
    });
    this.screwGlowGeo = new THREE.PlaneGeometry(1.25, 1.25);
    this.screwGlowTex = this._makeScrewGlowTexture();
    this.screwGlowMat = new THREE.MeshBasicMaterial({
      map: this.screwGlowTex, color: '#FFD98A', transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending,
      depthWrite: false, side: THREE.DoubleSide,
    });
    this.bladeGeo = lib.has('Windmill_Blades') ? lib.geometry('Windmill_Blades') : null;
    this.bladeOffset = new THREE.Vector3(0, 5.2, 0.9);
    const wb = lib.props.Windmill_Blades;
    const wbase = lib.props.Windmill_Base;
    if (wb && wbase && wb.origin.distanceTo(wbase.origin) > 0.1) this.bladeOffset.copy(wb.origin).sub(wbase.origin);

    // water
    const wg = new THREE.PlaneGeometry(2600, 2600, 1, 1).rotateX(-Math.PI / 2);
    this.waterMat = new THREE.MeshStandardMaterial({ color: '#62C4D8', roughness: 0.45, metalness: 0.02, flatShading: true });
    this.water = new THREE.Mesh(wg, this.waterMat);
    this.water.position.y = TERRAIN.waterLevel;
    this.water.receiveShadow = true;
    scene.add(this.water);

    // toy rooms (see toyroom.js): orange track, loops, jumps, boosters and the room itself
    this.rooms = this.terrain.rooms;
    this.stunts = true;
    this.toyMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.5, metalness: 0, side: THREE.DoubleSide });
    this.shellMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.88, metalness: 0, side: THREE.DoubleSide });
    this.glowMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
    this.tireGeo = tireGeometry();
    this.spinners = [];
    this.shells = new Map();

    this._q = {};
    this.time = 0;
  }

  // ---- toy room ----------------------------------------------------------------------------

  // loops & jumps (and their boosters) on or off; the road rebuilds around the car
  setStunts(on) {
    on = !!on;
    if (on === this.stunts) return;
    this.stunts = on;
    this.terrain.stunts = on;
    for (const [c, rc] of this.roadChunks) {
      this._removeColliders(rc.owner);
      for (const cone of rc.cones) this.cones.splice(this.cones.indexOf(cone), 1);
      for (const screw of rc.screws || []) this.screws.splice(this.screws.indexOf(screw), 1);
      for (const sp of rc.spinners || []) this.spinners.splice(this.spinners.indexOf(sp), 1);
      this._disposeGroup(rc.group);
      this.roadChunks.delete(c);
    }
  }

  // 0 outdoors .. 1 inside a toy room
  indoor(x, z) {
    return this.rooms.indoor(x, z);
  }

  // tire boosters and loop entries. Returns 'boost', 'loop' or null.
  toyTriggers(car) {
    if (!this.stunts || car.loopRide) return null;
    const road = this.road;
    const q = car.q;
    const fi = q.index;
    if (fi === undefined || q.dist > ROAD.halfWidth + 0.6) return null;
    const along = car.vx * Math.sin(q.heading) + car.vz * Math.cos(q.heading);
    if (along < 2) return null;
    for (const b of road.toyBoosters || []) {
      if (fi < b.i || fi > b.i + 1.8 || car.padCool > 0) continue;
      const want = 27;
      const sp = car.speed;
      if (sp < 0.5) {
        car.vx = Math.sin(q.heading) * want;
        car.vz = Math.cos(q.heading) * want;
      } else if (sp < want) {
        car.vx *= want / sp;
        car.vz *= want / sp;
      }
      car.fireBoost('pad', 1.2);
      car.padCool = 0.9;
      return 'boost';
    }
    for (const lp of road.toyLoops || []) {
      if (fi < lp.i || fi > lp.i + 1.4) continue;
      if (car.y > lp.path.pos[0].y + 1.2) continue; // flew over it
      startLoop(car, lp, q.lateral);
      return 'loop';
    }
    return null;
  }

  // ride a loop for one step; true when the car is back on the track
  rideLoop(car, dt) {
    return stepLoop(car, this.road, dt);
  }

  cancelLoop(car) {
    if (car.loopRide) endLoop(car, this.road);
  }

  _buildShell(k) {
    const room = this.rooms.get(k);
    const res = buildShell(room, this.road);
    const group = new THREE.Group();
    const walls = new THREE.Mesh(res.geoA, this.shellMat);
    const stuff = new THREE.Mesh(res.geoB, this.shellMat);
    stuff.castShadow = true;
    stuff.receiveShadow = true;
    const glow = new THREE.Mesh(res.geoG, this.glowMat);
    group.add(walls, stuff, glow);
    this.scene.add(group);
    const owner = [];
    for (const c of res.colliders) this._addCollider(c, owner);
    return { group, owner };
  }

  _updateShells(z) {
    const rooms = this.rooms;
    if (!rooms.enabled) return;
    const dist = (k) => {
      const [a, b] = rooms.span(k);
      return z < a ? a - z : z > b ? z - b : 0;
    };
    const k = rooms.idx(z);
    if (dist(k) < 1300 && !this.shells.has(k)) this.shells.set(k, this._buildShell(k));
    for (const [kk, sh] of this.shells) {
      if (dist(kk) < 1700) continue;
      this._removeColliders(sh.owner);
      this._disposeGroup(sh.group);
      this.shells.delete(kk);
    }
  }

  // ---- colliders ------------------------------------------------------------------------

  _addCollider(c, owner) {
    const r = c.r + 0.1;
    const minx = Math.min(c.x, c.bx ?? c.x) - r;
    const maxx = Math.max(c.x, c.bx ?? c.x) + r;
    const minz = Math.min(c.z, c.bz ?? c.z) - r;
    const maxz = Math.max(c.z, c.bz ?? c.z) + r;
    for (let ix = Math.floor(minx / CELL); ix <= Math.floor(maxx / CELL); ix++) {
      for (let iz = Math.floor(minz / CELL); iz <= Math.floor(maxz / CELL); iz++) {
        const k = cellKey(ix, iz);
        let arr = this.grid.get(k);
        if (!arr) this.grid.set(k, (arr = []));
        arr.push(c);
        owner.push([k, c]);
      }
    }
  }

  _removeColliders(owner) {
    for (const [k, c] of owner) {
      const arr = this.grid.get(k);
      if (!arr) continue;
      const i = arr.indexOf(c);
      if (i >= 0) arr.splice(i, 1);
      if (!arr.length) this.grid.delete(k);
    }
    owner.length = 0;
  }

  takeBreaks() {
    const out = this.breaks;
    this.breaks = [];
    return out;
  }

  _breakProp(col, car) {
    col.broken = true;
    this.breaks.push(col.kind);
    let dx = col.x - car.x;
    let dz = col.z - car.z;
    let d = Math.hypot(dx, dz);
    if (d < 0.05) { dx = car.vx; dz = car.vz; d = Math.hypot(dx, dz) || 1; }
    dx /= d; dz /= d;
    if (col.mesh) this.falling.push({ mesh: col.mesh, t: 0, rot: 0, axis: new THREE.Vector3(dz, 0, -dx) });
    const keep = col.kind === 'tree' ? 0.72 : 0.86;
    car.vx *= keep;
    car.vz *= keep;
    car.w += (Math.random() - 0.5) * (col.kind === 'tree' ? 0.7 : 0.35);
  }

  _updateFalling(dt) {
    for (let i = this.falling.length - 1; i >= 0; i--) {
      const f = this.falling[i];
      f.t += dt;
      const step = Math.min(dt * 2.6, Math.max(0, 1.45 - f.rot));
      if (step > 0) { f.mesh.rotateOnWorldAxis(f.axis, step); f.rot += step; }
      if (f.t > 1.5) f.mesh.position.y -= dt * 0.22;
      if (f.t > 2.4) this.falling.splice(i, 1);
    }
  }

  // Push the car out of trees/rocks/houses/fences. Returns impact speed (0 if none).
  collideCar(car) {
    let impact = 0;
    const s = Math.sin(car.yaw);
    const c = Math.cos(car.yaw);
    const offs = [car.frontZ * 0.8, 0, car.rearZ * 0.8];
    const R = 0.5;
    for (const o of offs) {
      const px = car.x + s * o;
      const pz = car.z + c * o;
      const ix = Math.floor(px / CELL);
      const iz = Math.floor(pz / CELL);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const arr = this.grid.get(cellKey(ix + dx, iz + dz));
          if (!arr) continue;
          for (const col of arr) {
            let cx = col.x;
            let cz = col.z;
            if (col.bx !== undefined) {
              const ex = col.bx - col.x;
              const ez = col.bz - col.z;
              const t = clamp(((px - col.x) * ex + (pz - col.z) * ez) / (ex * ex + ez * ez), 0, 1);
              cx = col.x + ex * t;
              cz = col.z + ez * t;
            }
            const ddx = px - cx;
            const ddz = pz - cz;
            const d = Math.hypot(ddx, ddz);
            const min = R + col.r;
            if (d >= min) continue;
            if (col.kind) {
              if (col.broken) continue;
              if (car.speed > 3) {
                this._breakProp(col, car);
                impact = Math.max(impact, 2.2);
                continue;
              }
              if (d < 1e-5) continue;
            } else if (d < 1e-5) continue;
            const nx = ddx / d;
            const nz = ddz / d;
            const pen = min - d;
            car.x += nx * pen;
            car.z += nz * pen;
            const vn = car.vx * nx + car.vz * nz;
            if (vn < 0) {
              car.vx -= 1.35 * vn * nx;
              car.vz -= 1.35 * vn * nz;
              car.vx *= 0.8;
              car.vz *= 0.8;
              car.w += (Math.random() - 0.5) * 1.5;
              impact = Math.max(impact, -vn);
            }
          }
        }
      }
    }
    return impact;
  }

  // ---- cones ----------------------------------------------------------------------------

  // returns number of cones knocked this step
  hitCones(car) {
    let hits = 0;
    for (const cone of this.cones) {
      if (cone.state !== 0) continue;
      const dx = cone.x - car.x;
      const dz = cone.z - car.z;
      if (dx * dx + dz * dz > 0.85 * 0.85) continue;
      const d = Math.hypot(dx, dz) || 1;
      cone.state = 1;
      cone.vx = car.vx * 1.1 + (dx / d) * 3;
      cone.vz = car.vz * 1.1 + (dz / d) * 3;
      cone.vy = 3.5 + Math.random() * 2 + car.speed * 0.12;
      cone.ax = (Math.random() - 0.5) * 14;
      cone.az = (Math.random() - 0.5) * 14;
      cone.t = 0;
      car.vx *= 0.97;
      car.vz *= 0.97;
      hits++;
    }
    return hits;
  }

  _updateCones(dt) {
    const m = this._m || (this._m = new THREE.Matrix4());
    const e = this._e || (this._e = new THREE.Euler());
    const qq = this._qq || (this._qq = new THREE.Quaternion());
    const v = this._v || (this._v = new THREE.Vector3());
    const sv = this._sv || (this._sv = new THREE.Vector3());
    const touched = new Set();
    for (const cone of this.cones) {
      if (cone.state !== 1) continue;
      cone.t += dt;
      cone.vy -= 20 * dt;
      cone.x += cone.vx * dt;
      cone.y += cone.vy * dt;
      cone.z += cone.vz * dt;
      cone.rx += cone.ax * dt;
      cone.rz += cone.az * dt;
      const g = this.terrain.height(cone.x, cone.z) + 0.05;
      if (cone.y < g) {
        cone.y = g;
        cone.vy = Math.abs(cone.vy) * 0.35;
        cone.vx *= 0.7;
        cone.vz *= 0.7;
        cone.ax *= 0.7;
        cone.az *= 0.7;
      }
      let scale = 1;
      if (cone.t > 2.6) scale = Math.max(0, 1 - (cone.t - 2.6) / 0.5);
      if (scale <= 0) cone.state = 2;
      qq.setFromEuler(e.set(cone.rx, cone.yaw, cone.rz));
      m.compose(v.set(cone.x, cone.y, cone.z), qq, sv.set(scale, scale, scale));
      cone.mesh.setMatrixAt(cone.index, m);
      touched.add(cone.mesh);
    }
    for (const mesh of touched) mesh.instanceMatrix.needsUpdate = true;
  }

  // ---- scrap screws ----------------------------------------------------------------------------

  _makeScrewGlowTexture() {
    const size = 128;
    const data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const nx = (x / (size - 1)) * 2 - 1;
        const ny = (y / (size - 1)) * 2 - 1;
        const r = Math.hypot(nx, ny);
        const a = Math.atan2(ny, nx);
        const ray = Math.pow(Math.max(0, 1 - Math.abs(Math.sin(a * 4))), 2);
        const radial = Math.max(0, 1 - r);
        const falloff = radial * radial * (3 - 2 * radial);
        const rayFade = Math.min(1, Math.max(0, (r - 0.06) / 0.25));
        const center = Math.exp(-r * r * 7);
        const alpha = Math.min(1, center * 0.48 + ray * rayFade * falloff * 0.58);
        const o = (y * size + x) * 4;
        data[o] = 255;
        data[o + 1] = 216;
        data[o + 2] = 138;
        data[o + 3] = Math.round(alpha * 255);
      }
    }
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  _placeScrew(screw) {
    const m = this._m || (this._m = new THREE.Matrix4());
    const e = this._e || (this._e = new THREE.Euler());
    const qq = this._qq || (this._qq = new THREE.Quaternion());
    const v = this._v || (this._v = new THREE.Vector3());
    const sv = this._sv || (this._sv = new THREE.Vector3());
    const bob = Math.sin(this.time * 3.0 + screw.phase) * 0.05;
    qq.setFromEuler(e.set(0.22, screw.h + this.time * 2.2 + screw.phase, 0.12));
    const s = screw.taken ? 0 : 1;
    m.compose(v.set(screw.x, screw.y + bob, screw.z), qq, sv.set(s, s, s));
    screw.mesh.setMatrixAt(screw.index, m);
    screw.mesh.instanceMatrix.needsUpdate = true;
    if (screw.glowMesh) {
      const pulse = screw.taken ? 0 : 0.92 + Math.sin(this.time * 2.4 + screw.phase) * 0.1;
      qq.setFromEuler(e.set(0, screw.h, this.time * 0.85 + screw.phase, 'YXZ'));
      m.compose(v.set(screw.x, screw.y + bob + 0.02, screw.z), qq, sv.set(pulse, pulse, pulse));
      screw.glowMesh.setMatrixAt(screw.index, m);
      screw.glowMesh.instanceMatrix.needsUpdate = true;
    }
  }

  // returns number of scrap screws collected this step
  checkScrews(car) {
    let got = 0;
    for (const screw of this.screws) {
      if (screw.taken) continue;
      const dx = screw.x - car.x;
      const dz = screw.z - car.z;
      if (dx * dx + dz * dz > 1.25 * 1.25) continue;
      if (Math.abs(car.y - (screw.y - 0.55)) > 1.7) continue;
      screw.taken = true;
      this._placeScrew(screw);
      got++;
    }
    return got;
  }

  _updateScrews() {
    for (const screw of this.screws) if (!screw.taken) this._placeScrew(screw);
  }

  // ---- road chunks ----------------------------------------------------------------------

  _buildRoadChunk(ci) {
    const road = this.road;
    const terrain = this.terrain;
    const CP = ROAD.chunkPoints;
    const i0 = ci * CP;
    const i1 = Math.min(i0 + CP, road.count - 1);
    if (i1 <= i0) return null;
    const hw = ROAD.halfWidth;
    const sh = ROAD.shoulder;
    const lift = ROAD.lift;
    const asphalt = new MeshBuilder((i1 - i0) * 4);
    const lines = new MeshBuilder((i1 - i0) * 6);
    const rails = new MeshBuilder(16); // toy track side rails
    const rooms = this.rooms;
    const asph = new THREE.Color('#4C5061');
    const asph2 = new THREE.Color('#474B5B');
    const lineC = new THREE.Color('#F6F0E2');
    const dirt = new THREE.Color();
    const bi = {};
    const P = (i, o, y) => {
      const h = road.h[i];
      const x = road.x[i] + Math.cos(h) * o;
      const z = road.z[i] - Math.sin(h) * o;
      return [x, terrain.hLow(x, z) + y, z];
    };
    for (let i = i0; i < i1; i++) {
      const j = i + 1;
      if (rooms.trackAt((road.z[i] + road.z[j]) / 2)) {
        // inside a toy room the road is an orange toy track with blue joints
        trackSegment(asphalt, rails, P, i, j, lift);
        if (i % 8 === 0) trackSeam(lines, road, terrain, i, lift + 0.006);
        continue;
      }
      terrain.biomeAt(road.x[i], road.z[i], bi);
      const shade = (hashInts(i, 7, this.seed) % 100) / 100 < 0.5 ? asph : asph2;
      // asphalt (two lanes)
      const aL = P(i, hw, lift), aC = P(i, 0, lift), aR = P(i, -hw, lift);
      const bL = P(j, hw, lift), bC = P(j, 0, lift), bR = P(j, -hw, lift);
      asphalt.quad(aL, aC, bL, bC, shade);
      asphalt.quad(aC, aR, bC, bR, shade);
      // gravel shoulders
      terrain.biomeAt(road.x[i], road.z[i], bi);
      dirt.set(BIOMES[bi.a % BIOMES.length].dirt).lerp(new THREE.Color(BIOMES[bi.b % BIOMES.length].dirt), bi.w).multiplyScalar(0.92);
      const sLo = P(i, hw + sh, 0.015), sLi = P(i, hw, lift * 0.85);
      const tLo = P(j, hw + sh, 0.015), tLi = P(j, hw, lift * 0.85);
      asphalt.quad(sLi, sLo, tLi, tLo, dirt);
      const sRo = P(i, -hw - sh, 0.015), sRi = P(i, -hw, lift * 0.85);
      const tRo = P(j, -hw - sh, 0.015), tRi = P(j, -hw, lift * 0.85);
      asphalt.quad(sRo, sRi, tRo, tRi, dirt);
      // edge lines
      const ly = lift + 0.006;
      for (const side of [1, -1]) {
        const o1 = side * (hw - 0.28), o2 = side * (hw - 0.44);
        lines.quad(P(i, o1, ly), P(i, o2, ly), P(j, o1, ly), P(j, o2, ly), lineC);
      }
      // dashed center line: 4 m on, 4 m off
      if (Math.floor(i / 2) % 2 === 0) lines.quad(P(i, 0.08, ly), P(i, -0.08, ly), P(j, 0.08, ly), P(j, -0.08, ly), lineC);
    }
    const group = new THREE.Group();
    const owner = [];
    if (rails.n) {
      const rm = new THREE.Mesh(rails.build(), this.toyMat);
      rm.castShadow = true;
      rm.receiveShadow = true;
      group.add(rm);
    }

    // toy room stunts: loops, tire boosters and orange kickers
    const spinners = [];
    if (this.stunts) {
      for (const lp of road.toyLoops || []) {
        if (lp.i < i0 || lp.i >= i1) continue;
        const lm2 = new THREE.Mesh(loopGeometry(lp), this.toyMat);
        lm2.castShadow = true;
        lm2.receiveShadow = true;
        group.add(lm2);
        const b = lp.base;
        for (const sd of [1, -1]) {
          const o = sd * (hw + 0.75);
          const cx = b.x + Math.cos(b.h) * o;
          const cz = b.z - Math.sin(b.h) * o;
          const fx = Math.sin(b.h) * (lp.D / 2 + 2);
          const fz = Math.cos(b.h) * (lp.D / 2 + 2);
          this._addCollider({ x: cx - fx, z: cz - fz, bx: cx + fx, bz: cz + fz, r: 0.5 }, owner);
        }
      }
      for (const bst of road.toyBoosters || []) {
        if (bst.i < i0 || bst.i >= i1) continue;
        const res = boosterGeometry(road, terrain, bst);
        const hm = new THREE.Mesh(res.geometry, this.toyMat);
        hm.castShadow = true;
        hm.receiveShadow = true;
        group.add(hm);
        for (const t of res.tires) {
          const tm = new THREE.Mesh(this.tireGeo, this.mat);
          tm.position.set(t.x, t.y, t.z);
          tm.castShadow = true;
          group.add(tm);
          const sp = { mesh: tm, speed: 14 * t.dir };
          spinners.push(sp);
          this.spinners.push(sp);
        }
        for (const c of res.colliders) this._addCollider(c, owner);
        chevrons(lines, road, terrain, bst.i - 1.5, 3, lift + 0.008);
      }
    }

    // jump ramps: striped wedges (toy rooms: orange kickers)
    const ramps = road.ramps.filter((r) => r.i >= i0 && r.i < i1 && !r.toy);
    for (const r of road.ramps) {
      if (!r.toy || !this.stunts || r.i < i0 || r.i >= i1) continue;
      const km = new THREE.Mesh(rampGeometry(road, terrain, r), this.toyMat);
      km.castShadow = true;
      km.receiveShadow = true;
      group.add(km);
    }
    if (ramps.length) {
      const rs = new Shapes(200);
      const cA = new THREE.Color('#F2C14E');
      const cB = new THREE.Color('#2B2A33');
      const sideC = new THREE.Color('#D9534F');
      const RP = (f, o, y) => {
        const p = road.pointAt(f, {});
        const x = p.x + Math.cos(p.h) * o;
        const z = p.z - Math.sin(p.h) * o;
        return [x, terrain.hLow(x, z) + y, z];
      };
      for (const r of ramps) {
        const L = r.len / ROAD.step;
        const parts = 6;
        for (let p = 0; p < parts; p++) {
          const f0 = r.i + (L * p) / parts, f1 = r.i + (L * (p + 1)) / parts;
          const y0 = lift + (r.h * p) / parts, y1 = lift + (r.h * (p + 1)) / parts;
          rs.flat(RP(f0, r.lat - r.hw, y0), RP(f0, r.lat + r.hw, y0), RP(f1, r.lat + r.hw, y1), RP(f1, r.lat - r.hw, y1), p % 2 ? cA : cB);
          for (const sd of [-1, 1]) {
            const ref = RP((f0 + f1) / 2, r.lat, 0.3);
            rs.quadOut(RP(f0, r.lat + sd * r.hw, lift), RP(f1, r.lat + sd * r.hw, lift), RP(f1, r.lat + sd * r.hw, y1), RP(f0, r.lat + sd * r.hw, y0), ref[0], ref[1], ref[2], sideC);
          }
        }
        const fe = r.i + L;
        const ref = RP(fe - 1, r.lat, r.h * 0.5);
        rs.quadOut(RP(fe, r.lat - r.hw, lift), RP(fe, r.lat + r.hw, lift), RP(fe, r.lat + r.hw, lift + r.h), RP(fe, r.lat - r.hw, lift + r.h), ref[0], ref[1], ref[2], sideC);
      }
      const rm = new THREE.Mesh(rs.build(), this.mat);
      rm.castShadow = true;
      rm.receiveShadow = true;
      group.add(rm);
    }

    const am = new THREE.Mesh(asphalt.build(), this.roadMat);
    am.receiveShadow = true;
    const lm = new THREE.Mesh(lines.build(), this.lineMat);
    lm.receiveShadow = true;
    group.add(am, lm);

    // signs + fences (static props)
    const batch = new Batcher(this.lib);
    const rng = mulberry32(hashInts(ci, 991, this.seed));
    for (const s of road.signs) {
      if (s.i < i0 || s.i >= i1) continue;
      const h = road.h[s.i];
      const o = -(hw + sh + 0.6);
      const x = road.x[s.i] + Math.cos(h) * o;
      const z = road.z[s.i] - Math.sin(h) * o;
      const signMesh = new THREE.Mesh(this.lib.geometry('Sign_Curve'), this.mat);
      signMesh.position.set(x, terrain.height(x, z) - 0.05, z);
      signMesh.rotation.y = h + Math.PI;
      if (s.turn > 0) signMesh.scale.x = -1;
      signMesh.castShadow = true;
      signMesh.receiveShadow = true;
      group.add(signMesh);
      this._addCollider({ x, z, r: 0.16, kind: 'sign', mesh: signMesh, broken: false }, owner);
    }
    terrain.biomeAt(road.x[i0], road.z[i0], bi);
    const biome = BIOMES[bi.w > 0.5 ? bi.b : bi.a];
    if (rng() < biome.fence) {
      const side = rng() < 0.5 ? 1 : -1;
      const o = side * (hw + sh + 2.0);
      const segLen = 3.0;
      const stepI = segLen / ROAD.step;
      const pa = {};
      const pb = {};
      const startF = i0 + Math.floor(rng() * 6);
      const endF = i1 - Math.floor(rng() * 6) - stepI;
      const fs = new Shapes(1200);
      const postC = new THREE.Color('#7A4E2A');
      const railC = new THREE.Color('#9A6838');
      const railC2 = new THREE.Color('#8A5A30');
      const ptAt = (f, out) => {
        road.pointAt(f, out);
        const x = out.x + Math.cos(out.h) * o;
        const z = out.z - Math.sin(out.h) * o;
        return { x, z, y: terrain.height(x, z) };
      };
      const beam = (a, b, h, c) => {
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz) || 1;
        const px = (-dz / len) * 0.035;
        const pz = (dx / len) * 0.035;
        const ay = a.y + h;
        const by = b.y + h;
        const A = [a.x - px, ay - 0.045, a.z - pz];
        const B = [a.x + px, ay - 0.045, a.z + pz];
        const C = [b.x + px, by - 0.045, b.z + pz];
        const D = [b.x - px, by - 0.045, b.z - pz];
        const A2 = [a.x - px, ay + 0.045, a.z - pz];
        const B2 = [a.x + px, ay + 0.045, a.z + pz];
        const C2 = [b.x + px, by + 0.045, b.z + pz];
        const D2 = [b.x - px, by + 0.045, b.z - pz];
        const mx = (a.x + b.x) / 2;
        const my = (ay + by) / 2;
        const mz = (a.z + b.z) / 2;
        fs.quadOut(A2, B2, C2, D2, mx, my - 1, mz, c);
        fs.quadOut(A, B, B2, A2, mx, my, mz, c);
        fs.quadOut(D, C, C2, D2, mx, my, mz, c);
        fs.quadOut(B, C, C2, B2, mx, my, mz, c);
        fs.quadOut(A, D, D2, A2, mx, my, mz, c);
      };
      let prev = ptAt(startF, pa);
      for (let f = startF; f <= endF; f += stepI) {
        const cur = ptAt(f + stepI, pb);
        const yaw = Math.atan2(cur.x - prev.x, cur.z - prev.z);
        fs.box(prev.x, prev.y + 0.42, prev.z, 0.07, 0.57, 0.07, yaw, postC);
        beam(prev, cur, 0.48, railC);
        beam(prev, cur, 0.82, railC2);
        this._addCollider({ x: prev.x, z: prev.z, bx: cur.x, bz: cur.z, r: 0.12 }, owner);
        prev = cur;
      }
      fs.box(prev.x, prev.y + 0.42, prev.z, 0.07, 0.57, 0.07, 0, postC);
      const fm = new THREE.Mesh(fs.build(), this.mat);
      fm.castShadow = true;
      fm.receiveShadow = true;
      group.add(fm);
    }
    const pg = batch.build();
    if (pg) {
      const pm = new THREE.Mesh(pg, this.mat);
      pm.castShadow = true;
      pm.receiveShadow = true;
      group.add(pm);
    }

    // cones
    const cones = [];
    const coneDefs = road.cones.filter((c) => c.i >= i0 && c.i < i1);
    if (coneDefs.length && this.coneGeo) {
      const im = new THREE.InstancedMesh(this.coneGeo, this.mat, coneDefs.length);
      im.castShadow = true;
      im.receiveShadow = true;
      im.frustumCulled = false;
      const m = new THREE.Matrix4();
      coneDefs.forEach((c, k) => {
        const h = road.h[c.i];
        const o = c.side * (hw + 0.45);
        const x = road.x[c.i] + Math.cos(h) * o;
        const z = road.z[c.i] - Math.sin(h) * o;
        const y = terrain.hLow(x, z) + lift;
        const yaw = rng() * 6.28;
        m.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1));
        im.setMatrixAt(k, m);
        const cone = { x, y, z, yaw, rx: 0, rz: 0, state: 0, mesh: im, index: k };
        cones.push(cone);
        this.cones.push(cone);
      });
      group.add(im);
    }

    // scrap screws: small metal screws in lines on straights and arcs through curves
    const screws = [];
    const screwDefs = road.screws.filter((c) => c.i >= i0 && c.i < i1);
    if (screwDefs.length) {
      const im = new THREE.InstancedMesh(this.screwGeo, this.screwMat, screwDefs.length);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.castShadow = true;
      im.frustumCulled = false;
      const glow = new THREE.InstancedMesh(this.screwGlowGeo, this.screwGlowMat, screwDefs.length);
      glow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      glow.frustumCulled = false;
      glow.renderOrder = 4;
      screwDefs.forEach((c, k) => {
        const p = road.pointAt(c.i, {});
        const x = p.x + Math.cos(p.h) * c.lat;
        const z = p.z - Math.sin(p.h) * c.lat;
        const y = terrain.hLow(x, z) + lift + 0.55;
        const screw = { x, y, z, h: p.h, phase: (k % 12) * 0.37, taken: false, mesh: im, glowMesh: glow, index: k };
        screws.push(screw);
        this.screws.push(screw);
        this._placeScrew(screw);
      });
      group.add(im, glow);
    }

    this.scene.add(group);
    return { group, owner, cones, screws, spinners };
  }

  _disposeGroup(group) {
    group.traverse((o) => {
      if (o.isMesh && o.geometry !== this.coneGeo && o.geometry !== this.bladeGeo && o.geometry !== this.screwGeo && o.geometry !== this.screwGlowGeo && o.geometry !== this.tireGeo) o.geometry.dispose();
      if (o.isInstancedMesh) o.dispose();
    });
    group.removeFromParent();
  }

  // ---- terrain + props chunks -----------------------------------------------------------

  _buildTerrainChunk(cx, cz) {
    const geo = this.terrain.buildChunk(cx, cz);
    const mesh = new THREE.Mesh(geo, this.mat);
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    return { mesh };
  }

  _buildPropChunk(cx, cz) {
    const res = scatterChunk(this, cx, cz);
    const group = new THREE.Group();
    for (const geo of [res.geometry, res.extraGeometry]) {
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, this.mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    const owner = [];
    for (const c of res.colliders) this._addCollider(c, owner);
    for (const b of res.breakables || []) {
      const mesh = new THREE.Mesh(b.geometry || this.lib.geometry(b.name, b.colorFn), this.mat);
      mesh.position.set(b.x, b.y, b.z);
      mesh.rotation.y = b.yaw;
      mesh.scale.setScalar(b.scale);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      this._addCollider({ x: b.x, z: b.z, r: b.r, kind: b.kind, mesh, broken: false }, owner);
    }
    const mills = [];
    if (this.bladeGeo) {
      for (const w of res.windmills) {
        const holder = new THREE.Group();
        holder.position.set(w.x, w.y, w.z);
        holder.rotation.y = w.yaw;
        const blades = new THREE.Mesh(this.bladeGeo, this.mat);
        blades.position.copy(this.bladeOffset);
        blades.castShadow = true;
        holder.add(blades);
        group.add(holder);
        const mill = { blades, speed: w.speed };
        mills.push(mill);
        this.windmills.push(mill);
      }
    }
    this.scene.add(group);
    return { group, owner, mills };
  }

  // Weather hooks: wet = shiny dark asphalt, cover = snow on the ground.
  setWeather(wet, cover) {
    this.roadMat.roughness = 0.92 - 0.18 * wet;
    this.roadMat.color.setScalar(1 - 0.32 * wet);
    this.lineMat.roughness = 0.78 - 0.22 * wet;
    this.snowU.value = cover;
    // snowy asphalt isn't shiny
    this.roadMat.roughness = Math.max(this.roadMat.roughness, 0.5 + 0.4 * cover);
  }

  // Remove everything this world added to the scene (used for "new road").
  dispose() {
    for (const ch of this.terrainChunks.values()) {
      ch.mesh.geometry.dispose();
      ch.mesh.removeFromParent();
    }
    for (const ch of this.propChunks.values()) this._disposeGroup(ch.group);
    for (const rc of this.roadChunks.values()) this._disposeGroup(rc.group);
    for (const sh of this.shells.values()) this._disposeGroup(sh.group);
    this.shells.clear();
    this.spinners.length = 0;
    this.terrainChunks.clear();
    this.propChunks.clear();
    this.roadChunks.clear();
    this.grid.clear();
    this.windmills.length = 0;
    this.cones.length = 0;
    this.screws.length = 0;
    this.water.geometry.dispose();
    this.water.removeFromParent();
    if (this.coneGeo) this.coneGeo.dispose();
    if (this.bladeGeo) this.bladeGeo.dispose();
    this.screwGeo.dispose();
    this.screwGlowGeo.dispose();
    this.screwGlowTex.dispose();
    this.tireGeo.dispose();
    for (const m of [this.mat, this.roadMat, this.lineMat, this.waterMat, this.screwMat, this.screwGlowMat, this.toyMat, this.shellMat, this.glowMat]) m.dispose();
  }

  // Stream everything around (x, z). budget = how many chunk builds this frame.
  update(dt, x, z, roadIndex, budget = 3) {
    this.time += dt;
    this.road.extendTo(z + 1500);
    const S = TERRAIN.chunkSize;
    const R = TERRAIN.viewRadius;
    const PR = R - 1;
    const ccx = Math.floor(x / S);
    const ccz = Math.floor(z / S);

    // terrain
    const want = [];
    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) {
        const d2 = dx * dx + dz * dz;
        if (d2 > R * R + 1) continue;
        want.push([ccx + dx, ccz + dz, d2]);
      }
    }
    want.sort((a, b) => a[2] - b[2]);
    let built = 0;
    for (const [cx, cz, d2] of want) {
      const key = `${cx},${cz}`;
      if (!this.terrainChunks.has(key)) {
        if (built >= budget) break;
        this.terrainChunks.set(key, this._buildTerrainChunk(cx, cz));
        built++;
      }
      if (d2 <= PR * PR + 1 && !this.propChunks.has(key)) {
        if (built >= budget) break;
        this.propChunks.set(key, this._buildPropChunk(cx, cz));
        built++;
      }
    }
    for (const [key, ch] of this.terrainChunks) {
      const [cx, cz] = key.split(',').map(Number);
      if ((cx - ccx) ** 2 + (cz - ccz) ** 2 > (R + 1.5) ** 2) {
        ch.mesh.geometry.dispose();
        ch.mesh.removeFromParent();
        this.terrainChunks.delete(key);
      }
    }
    for (const [key, ch] of this.propChunks) {
      const [cx, cz] = key.split(',').map(Number);
      if ((cx - ccx) ** 2 + (cz - ccz) ** 2 > (PR + 1.5) ** 2) {
        this._removeColliders(ch.owner);
        for (const m of ch.mills) this.windmills.splice(this.windmills.indexOf(m), 1);
        this._disposeGroup(ch.group);
        this.propChunks.delete(key);
      }
    }

    // road
    const CP = ROAD.chunkPoints;
    const ri = Math.floor(roadIndex / CP);
    const maxChunk = Math.floor((this.road.count - 2) / CP) - 1;
    for (let c = Math.max(0, ri - 4); c <= Math.min(maxChunk, ri + 7); c++) {
      if (!this.roadChunks.has(c)) {
        const rc = this._buildRoadChunk(c);
        if (rc) this.roadChunks.set(c, rc);
      }
    }
    for (const [c, rc] of this.roadChunks) {
      if (c < ri - 5 || c > ri + 8) {
        this._removeColliders(rc.owner);
        for (const cone of rc.cones) this.cones.splice(this.cones.indexOf(cone), 1);
        for (const screw of rc.screws || []) this.screws.splice(this.screws.indexOf(screw), 1);
        for (const sp of rc.spinners || []) this.spinners.splice(this.spinners.indexOf(sp), 1);
        this._disposeGroup(rc.group);
        this.roadChunks.delete(c);
      }
    }
    this._updateShells(z);
    for (const sp of this.spinners) sp.mesh.rotation.y += sp.speed * dt;

    // water follows the car
    this.water.position.x = Math.round(x / 50) * 50;
    this.water.position.z = Math.round(z / 50) * 50;

    for (const m of this.windmills) m.blades.rotation.z += m.speed * dt;
    this._updateCones(dt);
    this._updateScrews();
    this._updateFalling(dt);
  }
}
