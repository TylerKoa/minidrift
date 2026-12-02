// A closed race track world: terrain shaped around the loop, the track surface (dirt trail,
// GP circuit or city street), ramps, boost pads, mud, scenery, colliders and city traffic.
// Exposes the same surface the endless World does (road, terrain.ground, collideCar...) so the
// car, camera and effects don't care which world they're in.

import * as THREE from 'three';
import { Track } from './track.js';
import { Shapes, color } from './shapes.js';
import { Batcher, propMatrix, biomeColorFn } from './props.js';
import { BIOMES } from './config.js';
import { mulberry32, hashInts, clamp, smoothstep, makeSimplex, lerp } from './noise.js';

const LIFT = 0.07;
const CELL = 8;
const ckey = (ix, iz) => ix * 73856093 + iz * 19349663;
const CHUNK = 60;
const SIDEWALK = 4.5;
const CURB = 0.18;

// yield to the browser between build steps (lets the loading bar paint). a message channel
// rather than a timer, because timers crawl in background tabs and an online race may start
// while this tab is hidden
const frame = () =>
  new Promise((r) => {
    if (typeof MessageChannel === 'undefined') return setTimeout(r, 0);
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      r();
    };
    ch.port2.postMessage(0);
  });

// a custom "biome" so the Blender props get forest-y colors
const WOODS_BIOME = {
  key: 'woods',
  leaves: ['#4E8A3E', '#5B9446', '#467F38', '#E8833A', '#D9A23A'],
  pine: ['#2F6B47', '#3A7550', '#2B5F40', '#356E4A'],
  grass: ['#6E9A4A', '#668F45', '#76A250'],
  petal: ['#FFFFFF', '#FFE07A'],
  rock: '#8F8A86',
};
const GP_BIOME = {
  key: 'gp',
  leaves: ['#5DB55A', '#6BC062', '#52A956'],
  pine: ['#3E8E5A', '#448F5E'],
  grass: ['#79B84E', '#71B048'],
  petal: ['#FFFFFF', '#FFE07A', '#F7A8C4'],
  rock: '#A7A6B3',
};
const CITY_BIOME = {
  key: 'city',
  leaves: ['#6DB560', '#7FC06A', '#F6B3C8'],
  pine: ['#3E8E5A'],
  grass: ['#7FB65A'],
  petal: ['#FFFFFF'],
  rock: '#B4AFC2',
};

const FACADES = ['#E8B4A0', '#F2D3A2', '#B8D4E3', '#C9C3E6', '#A8D8C0', '#F0C8D0', '#E6E1D3', '#9FB7CF', '#D9C2A7', '#F4E4C1'];
const CAR_COLORS = ['#E0413F', '#6FB5F0', '#F4F1EA', '#3B4A8C', '#7FD6B3', '#8C8C96', '#F59BB8', '#2B2A33'];

// ---- terrain ----------------------------------------------------------------------------

export class RaceTerrain {
  constructor(world) {
    this.w = world;
    this.track = world.track;
    this.def = world.def;
    this.style = world.def.style;
    this.hw = world.def.halfWidth;
    this.n1 = makeSimplex(1234);
    this.n2 = makeSimplex(5678);
    this.onRamp = false;
    this._q = {};
    this._d = 0;
    this._lat = 0;
    this._k = 0;
  }

  natural(x, z) {
    if (this.style === 'dirt') return this.def.elevation(x, z);
    if (this.style === 'circuit') return 0.8 * this.n1(x / 140, z / 140);
    return 0;
  }

  // coarse distance-to-track field for far terrain (exact lookups are only used near the track)
  buildField(area) {
    const C = 8;
    const nx = Math.ceil((area.x1 - area.x0) / C) + 1;
    const nz = Math.ceil((area.z1 - area.z0) / C) + 1;
    const f = new Float32Array(nx * nz);
    const tr = this.track;
    const xs = [], zs = [];
    for (let i = 0; i < tr.n; i += 2) {
      xs.push(tr.x[i]);
      zs.push(tr.z[i]);
    }
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const x = area.x0 + i * C, z = area.z0 + j * C;
        let best = Infinity;
        for (let k = 0; k < xs.length; k++) {
          const dx = xs[k] - x, dz = zs[k] - z;
          const d = dx * dx + dz * dz;
          if (d < best) best = d;
        }
        f[j * nx + i] = Math.sqrt(best);
      }
    }
    this.field = { f, nx, nz, x0: area.x0, z0: area.z0, C };
  }

  fieldDist(x, z) {
    const F = this.field;
    if (!F) return 999;
    const fx = clamp((x - F.x0) / F.C, 0, F.nx - 1.001);
    const fz = clamp((z - F.z0) / F.C, 0, F.nz - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz);
    const tx = fx - i, tz = fz - j;
    const a = F.f[j * F.nx + i], b = F.f[j * F.nx + i + 1];
    const c = F.f[(j + 1) * F.nx + i], d = F.f[(j + 1) * F.nx + i + 1];
    return lerp(lerp(a, b, tx), lerp(c, d, tx), tz);
  }

  // full terrain height; leaves distance / lateral / curvature of the nearest track point
  height(x, z) {
    const tr = this.track;
    const q = tr.query(x, z, this._q, 5, false);
    let d, ty;
    if (q.found && q.dist < 58) {
      d = q.dist;
      this._lat = q.lateral;
      this._k = tr.k[Math.floor(q.index)];
      ty = tr.yAt(q.index);
    } else {
      d = Math.max(58, this.fieldDist(x, z));
      this._lat = 0;
      this._k = 0;
      ty = 0;
    }
    this._d = d;
    if (this.style === 'city') return 0;
    const hw = this.hw;
    const nat = this.natural(x, z);
    const b = smoothstep(hw + 1.5, hw + 34, d);
    let h = lerp(ty, nat, b);
    if (this.style === 'dirt') {
      h += b * (1.6 * this.n2(x / 26, z / 26) + 0.6 * this.n2(x / 9 + 4, z / 9));
      h += smoothstep(70, 210, d) * (16 + 10 * this.n1(x / 120 + 7, z / 120));
    } else {
      h += smoothstep(110, 240, d) * (9 + 6 * this.n1(x / 90 + 3, z / 90));
    }
    return h;
  }

  rampHeight(q) {
    for (const r of this.w.ramps) {
      const along = this.track.delta(r.i0, q.index) * this.track.step;
      if (along < 0 || along > r.len) continue;
      if (Math.abs(q.lateral - r.lat) > r.hw) continue;
      return (r.h * along) / r.len;
    }
    return 0;
  }

  // ground under a car; q is a fresh track query for (x, z)
  ground(x, z, q) {
    this.onRamp = false;
    const hw = this.hw;
    const ty = this.track.yAt(q.index);
    if (q.dist < hw + 0.15) {
      const r = this.w.ramps.length ? this.rampHeight(q) : 0;
      if (r > 0) this.onRamp = true;
      return ty + LIFT + r;
    }
    if (this.style === 'city') {
      if (q.dist < hw + 0.35) return ty + LIFT + (CURB - LIFT) * ((q.dist - hw - 0.15) / 0.2);
      if (q.dist < hw + SIDEWALK) return ty + CURB;
      return this.height(x, z);
    }
    if (q.dist < hw + 1.2) {
      const t = (q.dist - hw - 0.15) / 1.05;
      return lerp(ty + LIFT, this.height(x, z), t);
    }
    return this.height(x, z);
  }

  biomeIndex() {
    return Math.max(0, BIOMES.findIndex((b) => b.key === this.def.weatherKey));
  }

  groundColor(x, z, h, d, ny, r, out) {
    const G = this.w.colors;
    const nv = (this.n1(x / 30 + 100, z / 30) + 1) * 0.5;
    const grass = G.grass[Math.min(G.grass.length - 1, Math.floor(nv * G.grass.length))];
    out.copy(grass).multiplyScalar(0.95 + r * 0.1);
    const hw = this.hw;
    if (this.style === 'dirt') {
      // forest floor gets darker and browner under the trees
      const floor = smoothstep(hw + 4, hw + 18, d) * (0.5 + 0.5 * nv);
      out.lerp(G.floor, floor * 0.45);
      if (d < hw + 3.2) out.lerp(G.edge, smoothstep(hw + 3.2, hw + 0.5, d));
      if (ny < 0.85) out.lerp(G.rock, smoothstep(0.85, 0.65, ny));
    } else if (this.style === 'circuit') {
      // mowed stripes + gravel traps on the outside of the tighter corners
      const stripe = Math.floor((x * 0.7 + z * 0.7) / 9) & 1;
      if (stripe) out.multiplyScalar(0.93);
      const outside = Math.sign(this._lat) === -Math.sign(this._k);
      if (outside && Math.abs(this._k) > 1 / 70 && d > hw + 1.6 && d < hw + 11) out.copy(G.gravel).multiplyScalar(0.95 + r * 0.1);
      if (ny < 0.88) out.lerp(G.rock, smoothstep(0.88, 0.7, ny) * 0.6);
    } else {
      // city: plazas and little parks
      const park = this.n2(x / 70, z / 70) > 0.35;
      if (!park) out.copy(G.plaza).multiplyScalar(0.94 + r * 0.08);
    }
    return out;
  }

  buildChunk(cx, cz, cell) {
    const S = CHUNK;
    const N = Math.round(S / cell);
    const x0 = cx * S;
    const z0 = cz * S;
    const W = N + 1;
    const H = new Float32Array(W * W);
    for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) H[j * W + i] = this.height(x0 + i * cell, z0 + j * cell);
    const mb = new Shapes(N * N * 2);
    const col = new THREE.Color();
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const xa = x0 + i * cell, xb = xa + cell;
        const za = z0 + j * cell, zb = za + cell;
        const h00 = H[j * W + i], h10 = H[j * W + i + 1];
        const h01 = H[(j + 1) * W + i], h11 = H[(j + 1) * W + i + 1];
        const flip = ((i + j) & 1) === 1;
        const tris = flip
          ? [[xa, h00, za, xb, h10, za, xb, h11, zb], [xa, h00, za, xb, h11, zb, xa, h01, zb]]
          : [[xa, h00, za, xb, h10, za, xa, h01, zb], [xb, h10, za, xb, h11, zb, xa, h01, zb]];
        for (let t = 0; t < 2; t++) {
          const v = tris[t];
          const cxm = (v[0] + v[3] + v[6]) / 3;
          const czm = (v[2] + v[5] + v[8]) / 3;
          const hm = (v[1] + v[4] + v[7]) / 3;
          const ux = v[3] - v[0], uy = v[4] - v[1], uz = v[5] - v[2];
          const wx = v[6] - v[0], wy = v[7] - v[1], wz = v[8] - v[2];
          const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
          const nyn = Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1);
          const r = (hashInts(i + cx * 64, j + cz * 64, t) % 1000) / 1000;
          this.height(cxm, czm); // refresh distance / lateral for the color
          this.groundColor(cxm, czm, hm, this._d, nyn, r, col);
          mb.tri(v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8], col);
        }
      }
    }
    return mb.build();
  }
}

// ---- world ------------------------------------------------------------------------------

export class RaceWorld {
  constructor(scene, def, lib) {
    this.kart = true; // race tracks use the kart rules (drift turbo, punchy launch)
    this.scene = scene;
    this.def = def;
    this.lib = lib;
    this.isRace = true;
    this.track = new Track(def);
    this.road = this.track;
    this.style = def.style;
    this.hw = def.halfWidth;
    this.waterLevel = -1e9;
    this.cones = [];
    this.grid = new Map();
    this.owner = [];
    this.group = new THREE.Group();
    scene.add(this.group);
    this.time = 0;
    this.seed = 777;

    const G = def.ground;
    const grass = (G.grass || ['#7FB65A']).map((c) => new THREE.Color(c));
    this.colors = {
      grass,
      edge: new THREE.Color(G.edge || '#7D6A43'),
      floor: new THREE.Color('#5E6B3A'),
      rock: new THREE.Color('#8F8A86'),
      gravel: new THREE.Color(G.gravel || '#D8C79C'),
      plaza: new THREE.Color('#B3AEA8'),
    };
    this.biome = def.style === 'dirt' ? WOODS_BIOME : def.style === 'circuit' ? GP_BIOME : CITY_BIOME;

    // ramps / pads / mud in track index space
    const tr = this.track;
    this.ramps = (def.ramps || []).map((r) => ({ ...r, i0: tr.wrap(r.at / tr.step) }));
    this.pads = (def.pads || []).map((p) => ({ ...p, i0: tr.wrap(p.at / tr.step), len: 5, hw: 1.7 }));
    this.mud = (def.mud || []).map((m) => ({ ...m, i0: tr.wrap(m.at / tr.step) }));
    this.coins = this._makeCoins();
    this.coinMesh = null;

    this.terrain = new RaceTerrain(this);

    // materials
    this.mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.92, metalness: 0 });
    this.snowU = { value: 0 };
    const snowU = this.snowU;
    this.mat.onBeforeCompile = (sh) => {
      sh.uniforms.uSnow = snowU;
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
uniform float uSnow;`)
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          if (uSnow > 0.001) {
            vec3 wN = inverseTransformDirection(normal, viewMatrix);
            float cover = uSnow * smoothstep(0.45, 0.8, wN.y);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.95, 1.0), cover);
          }`,
        );
    };
    this.mat.customProgramCacheKey = () => 'minidrift-snowcover';
    this.roadMat = new THREE.MeshStandardMaterial({
      vertexColors: true, flatShading: true, roughness: 0.85, metalness: 0,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    });
    this.lineMat = new THREE.MeshStandardMaterial({
      vertexColors: true, flatShading: true, roughness: 0.7, metalness: 0,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    });
    this.mudMat = new THREE.MeshStandardMaterial({
      vertexColors: true, flatShading: true, roughness: 0.28, metalness: 0.05,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
    });
    this.padMat = new THREE.MeshBasicMaterial({
      vertexColors: true, toneMapped: false,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
    });
    this.glowMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.6, emissive: '#FFD98A', emissiveIntensity: 0 });
    this.tireMat = new THREE.MeshStandardMaterial({ flatShading: true, roughness: 0.9 });
    this.coinMat = new THREE.MeshStandardMaterial({
      color: '#FFC83D', emissive: '#8A5A00', emissiveIntensity: 0.28,
      metalness: 0.65, roughness: 0.24, flatShading: true,
    });
    this.lightMats = [];
    this.materials = [this.mat, this.roadMat, this.lineMat, this.mudMat, this.padMat, this.glowMat, this.tireMat, this.coinMat];

    this.traffic = [];
    this.flags = [];
    this._tq = {};
    this._m = new THREE.Matrix4();
    this._coinPos = new THREE.Vector3();
    this._coinQuat = new THREE.Quaternion();
    this._coinEuler = new THREE.Euler();
    this._coinScale = new THREE.Vector3();
  }

  _coinBlocked(at, lat) {
    for (const r of this.ramps) {
      if (at >= r.at - 2 && at <= r.at + r.len + 2 && Math.abs(lat - r.lat) < r.hw + 1.1) return true;
    }
    for (const p of this.pads) {
      if (at >= p.at - 2 && at <= p.at + p.len + 2 && Math.abs(lat - p.lat) < p.hw + 0.8) return true;
    }
    for (const m of this.mud) {
      const e = ((at - m.at) / m.ra) ** 2 + ((lat - m.lat) / m.rl) ** 2;
      if (e < 1.15) return true;
    }
    return false;
  }

  _makeCoins() {
    const tr = this.track;
    const coins = [];
    const maxLat = Math.max(0, this.hw - 1.35);
    const straightLats = [-2.2, 0, 2.2, 0];
    let group = 0;
    for (let center = 86; center < tr.length - 58; center += 118, group++) {
      const i0 = Math.round(center / tr.step);
      let signed = 0;
      let bend = 0;
      let samples = 0;
      for (let o = -9; o <= 9; o++) {
        const k = tr.k[tr._i(i0 + o)];
        signed += k;
        bend += Math.abs(k);
        samples++;
      }
      signed /= samples;
      bend /= samples;
      const onCurve = bend > 1 / 105;
      const count = onCurve ? 6 : 5;
      const spacing = onCurve ? 3.7 : 4.3;
      const start = center - ((count - 1) * spacing) / 2;
      const curveLat = clamp(Math.sign(signed || 1) * Math.min(2.15, maxLat), -maxLat, maxLat);
      const lineLat = clamp(straightLats[group % straightLats.length], -maxLat, maxLat);
      for (let s = 0; s < count; s++) {
        const at = start + s * spacing;
        const arc = count === 1 ? 0 : Math.sin((s / (count - 1)) * Math.PI) * 0.45;
        const lat = onCurve ? clamp(curveLat + Math.sign(signed || 1) * arc, -maxLat, maxLat) : lineLat;
        if (at < 42 || at > tr.length - 24 || this._coinBlocked(at, lat)) continue;
        const p = tr.offsetPoint(tr.wrap(at / tr.step), lat, {});
        coins.push({
          i0: tr.wrap(at / tr.step),
          at,
          lat,
          x: p.x,
          y: p.y + 0.92,
          z: p.z,
          h: p.h,
          phase: (coins.length % 12) * 0.37,
          taken: false,
        });
      }
    }
    return coins;
  }

  // ---- building -------------------------------------------------------------------------

  async build(progress = () => {}) {
    const b = this.track.bounds;
    const margin = this.style === 'city' ? 170 : this.style === 'dirt' ? 240 : 230;
    const cx0 = Math.floor((b.minx - margin) / CHUNK);
    const cx1 = Math.floor((b.maxx + margin) / CHUNK);
    const cz0 = Math.floor((b.minz - margin) / CHUNK);
    const cz1 = Math.floor((b.maxz + margin) / CHUNK);
    const cell = this.style === 'city' ? 6 : 4;
    this.area = { x0: cx0 * CHUNK, x1: (cx1 + 1) * CHUNK, z0: cz0 * CHUNK, z1: (cz1 + 1) * CHUNK };
    this.terrain.buildField(this.area);
    progress(0.08);
    await frame();
    const total = (cx1 - cx0 + 1) * (cz1 - cz0 + 1);
    let k = 0;
    let t0 = performance.now();
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const geo = this.terrain.buildChunk(cx, cz, cell);
        const mesh = new THREE.Mesh(geo, this.mat);
        mesh.receiveShadow = true;
        this.group.add(mesh);
        k++;
        if (performance.now() - t0 > 40) {
          progress(0.05 + 0.5 * (k / total));
          await frame();
          t0 = performance.now();
        }
      }
    }

    // a big skirt beyond the terrain so the horizon never shows a hole
    const skirtY = this.style === 'city' ? -0.05 : this.style === 'dirt' ? 14 : 8;
    const skirtC = this.style === 'city' ? this.colors.plaza : this.colors.grass[0].clone().multiplyScalar(0.9);
    const sg = new THREE.PlaneGeometry(5000, 5000).rotateX(-Math.PI / 2);
    const skirt = new THREE.Mesh(sg, new THREE.MeshStandardMaterial({ color: skirtC, roughness: 1, flatShading: true }));
    skirt.position.set((b.minx + b.maxx) / 2, skirtY - 0.3, (b.minz + b.maxz) / 2);
    skirt.receiveShadow = true;
    this.skirt = skirt;
    this.materials.push(skirt.material);
    this.group.add(skirt);
    progress(0.6);
    await frame();

    this._buildTrackSurface();
    progress(0.68);
    await frame();
    this._buildRampsPadsMud();
    this._buildCoins();
    this._buildStart();
    progress(0.72);
    await frame();
    if (this.style === 'dirt') await this._buildWoods(progress);
    else if (this.style === 'circuit') await this._buildCircuit(progress);
    else await this._buildCity(progress);
    progress(0.98);
  }

  _P(fi, lat, dy = LIFT) {
    const p = this.track.offsetPoint(fi, lat, this._pp || (this._pp = {}));
    return [p.x, p.y + dy, p.z];
  }

  _buildTrackSurface() {
    const tr = this.track;
    const hw = this.hw;
    const N = tr.n;
    const style = this.style;
    const CP = 40;
    const C = (h) => new THREE.Color(h);
    const white = C('#F6F0E2');
    const yellow = C('#F2C14E');
    const red = C('#E0413F');
    const rng = mulberry32(99);
    const crossAt = new Set();
    if (style === 'city') {
      for (let i = 0; i < N; i++) {
        const a = Math.abs(tr.k[i]) > 1 / 60;
        const b = Math.abs(tr.k[(i - 1 + N) % N]) > 1 / 60;
        if (a && !b) crossAt.add((i - 7 + N) % N);
        if (!a && b) crossAt.add((i + 6) % N);
      }
    }
    for (let c0 = 0; c0 < N; c0 += CP) {
      const surf = new Shapes(CP * 16);
      const lines = new Shapes(CP * 8);
      for (let i = c0; i < Math.min(N, c0 + CP); i++) {
        const j = i + 1;
        const r = rng();
        const strip = (o1, o2, dy1, dy2, col, mb = surf) => {
          mb.flat(this._P(i, o1, dy1), this._P(i, o2, dy2), this._P(j, o2, dy2), this._P(j, o1, dy1), col);
        };
        if (style === 'dirt') {
          const G = this.def.ground;
          const base = C(G.dirt).multiplyScalar(0.94 + r * 0.1);
          const rut = C(G.dirt2).multiplyScalar(0.94 + r * 0.08);
          const edge = C(G.edge);
          const prof = [-hw - 1.3, -hw, -2.3, -1.5, 1.5, 2.3, hw, hw + 1.3];
          const cols = [edge, base, rut, base, rut, base, edge];
          const dys = [0.0, LIFT, LIFT, LIFT, LIFT, LIFT, LIFT, 0.0];
          for (let s = 0; s < prof.length - 1; s++) strip(prof[s], prof[s + 1], dys[s], dys[s + 1], cols[s]);
        } else if (style === 'circuit') {
          const asph = C(this.def.ground.asphalt).multiplyScalar(r < 0.5 ? 1 : 0.96);
          strip(-hw, 0, LIFT, LIFT, asph);
          strip(0, hw, LIFT, LIFT, asph);
          // edge lines
          strip(hw - 0.5, hw - 0.25, LIFT + 0.006, LIFT + 0.006, white, lines);
          strip(-hw + 0.25, -hw + 0.5, LIFT + 0.006, LIFT + 0.006, white, lines);
          // kerbs in the bends, a grass edge elsewhere
          const bend = Math.abs(tr.k[i]) > 1 / 95;
          const kc = Math.floor(i / 1) % 2 === 0 ? red : white;
          for (const side of [1, -1]) {
            if (bend) strip(side * hw, side * (hw + 1.3), LIFT + 0.03, 0.04, kc);
            else strip(side * hw, side * (hw + 0.8), LIFT, 0.0, asph);
          }
        } else {
          // city street
          const asph = C(this.def.ground.asphalt).multiplyScalar(r < 0.5 ? 1 : 0.96);
          strip(-hw, 0, LIFT, LIFT, asph);
          strip(0, hw, LIFT, LIFT, asph);
          const ly = LIFT + 0.006;
          strip(hw - 0.45, hw - 0.25, ly, ly, white, lines);
          strip(-hw + 0.25, -hw + 0.45, ly, ly, white, lines);
          if (Math.floor(i / 1.5) % 2 === 0 && !crossAt.has(i) && !crossAt.has((i + 1) % N)) {
            strip(-4.08, -3.92, ly, ly, white, lines);
            strip(3.92, 4.08, ly, ly, white, lines);
          }
          strip(-0.22, -0.08, ly, ly, yellow, lines);
          strip(0.08, 0.22, ly, ly, yellow, lines);
          if (crossAt.has(i) || crossAt.has((i - 1 + N) % N)) {
            for (let o = -hw + 0.8; o < hw - 0.8; o += 1.3) strip(o, o + 0.65, ly + 0.001, ly + 0.001, white, lines);
          }
          // curb + sidewalk
          const sw = C(this.def.ground.sidewalk).multiplyScalar(Math.floor(i / 2) % 2 ? 1 : 0.95);
          const curb = C(this.def.ground.curb);
          for (const side of [1, -1]) {
            const a = this._P(i, side * hw, LIFT), b = this._P(j, side * hw, LIFT);
            const a2 = this._P(i, side * hw, CURB), b2 = this._P(j, side * hw, CURB);
            const ref = this._P(i + 0.5, side * (hw + 3), 0);
            surf.quadOut(a, b, b2, a2, ref[0], ref[1], ref[2], curb);
            strip(side * hw, side * (hw + 0.3), CURB, CURB, curb);
            strip(side * (hw + 0.3), side * (hw + SIDEWALK), CURB, CURB, sw);
            const o0 = this._P(i, side * (hw + SIDEWALK), 0), o1 = this._P(j, side * (hw + SIDEWALK), 0);
            const u0 = this._P(i, side * (hw + SIDEWALK), CURB), u1 = this._P(j, side * (hw + SIDEWALK), CURB);
            const ref2 = this._P(i + 0.5, side * (hw + 1), 0);
            surf.quadOut(o0, o1, u1, u0, ref2[0], ref2[1], ref2[2], sw);
          }
        }
      }
      const group = new THREE.Group();
      const sm = new THREE.Mesh(surf.build(), this.roadMat);
      sm.receiveShadow = true;
      group.add(sm);
      if (lines.n) {
        const lm = new THREE.Mesh(lines.build(), this.lineMat);
        lm.receiveShadow = true;
        group.add(lm);
      }
      this.group.add(group);
    }

    // start line: checkers across the track
    const chk = new Shapes(400);
    const cw = 1.0;
    for (let row = 0; row < 2; row++) {
      for (let o = -hw, c = 0; o < hw - 0.01; o += cw, c++) {
        const col = (c + row) % 2 ? C('#2B2A33') : C('#F6F0E2');
        const fa = -0.5 + row * 0.5;
        const fb = fa + 0.5;
        chk.flat(this._P(fa, o, LIFT + 0.01), this._P(fa, o + cw, LIFT + 0.01), this._P(fb, o + cw, LIFT + 0.01), this._P(fb, o, LIFT + 0.01), col);
      }
    }
    // grid boxes
    if (style !== 'dirt') {
      for (let s = 0; s < 6; s++) {
        const g = this.gridSlot(s);
        const f0 = g.fi + 0.9;
        const w = 1.0;
        chk.flat(this._P(f0, g.lat - w, LIFT + 0.01), this._P(f0, g.lat + w, LIFT + 0.01), this._P(f0 + 0.1, g.lat + w, LIFT + 0.01), this._P(f0 + 0.1, g.lat - w, LIFT + 0.01), white);
      }
    }
    const cm = new THREE.Mesh(chk.build(), this.lineMat);
    cm.receiveShadow = true;
    this.group.add(cm);
  }

  _buildRampsPadsMud() {
    const tr = this.track;
    const style = this.style;
    // ramps: striped wedges
    const rs = new Shapes(400);
    const cA = new THREE.Color(style === 'dirt' ? '#B07A45' : '#F2C14E');
    const cB = new THREE.Color(style === 'dirt' ? '#8E5E33' : '#2B2A33');
    const side = new THREE.Color(style === 'dirt' ? '#7A5030' : '#D9534F');
    for (const r of this.ramps) {
      const parts = 6;
      const L = r.len / tr.step;
      for (let p = 0; p < parts; p++) {
        const f0 = r.i0 + (L * p) / parts;
        const f1 = r.i0 + (L * (p + 1)) / parts;
        const y0 = LIFT + (r.h * p) / parts;
        const y1 = LIFT + (r.h * (p + 1)) / parts;
        const a = this._P(f0, r.lat - r.hw, y0), b = this._P(f0, r.lat + r.hw, y0);
        const c = this._P(f1, r.lat + r.hw, y1), d = this._P(f1, r.lat - r.hw, y1);
        rs.flat(a, b, c, d, p % 2 ? cA : cB);
        // sides
        for (const s of [-1, 1]) {
          const lo0 = this._P(f0, r.lat + s * r.hw, LIFT), lo1 = this._P(f1, r.lat + s * r.hw, LIFT);
          const hi0 = this._P(f0, r.lat + s * r.hw, y0), hi1 = this._P(f1, r.lat + s * r.hw, y1);
          const ref = this._P((f0 + f1) / 2, r.lat, 0);
          rs.quadOut(lo0, lo1, hi1, hi0, ref[0], ref[1] + 0.3, ref[2], side);
        }
      }
      // back face
      const fe = r.i0 + L;
      const ref = this._P(fe - 1, r.lat, LIFT + r.h * 0.5);
      rs.quadOut(this._P(fe, r.lat - r.hw, LIFT), this._P(fe, r.lat + r.hw, LIFT), this._P(fe, r.lat + r.hw, LIFT + r.h), this._P(fe, r.lat - r.hw, LIFT + r.h), ref[0], ref[1], ref[2], side);
    }
    if (rs.n) {
      const m = new THREE.Mesh(rs.build(), this.mat);
      m.castShadow = true;
      m.receiveShadow = true;
      this.group.add(m);
    }

    // boost pads: glowing chevrons
    const ps = new Shapes(300);
    const base = new THREE.Color('#E8542A');
    const chev = new THREE.Color('#FFE27A');
    for (const p of this.pads) {
      const L = p.len / tr.step;
      const y = LIFT + 0.02;
      ps.flat(this._P(p.i0, p.lat - p.hw, y), this._P(p.i0, p.lat + p.hw, y), this._P(p.i0 + L, p.lat + p.hw, y), this._P(p.i0 + L, p.lat - p.hw, y), base);
      for (let c = 0; c < 3; c++) {
        const f = p.i0 + 0.25 + c * 0.75;
        const tip = f + 0.55;
        const w = p.hw * 0.75;
        const y2 = y + 0.005;
        // two arms of a chevron pointing forward
        ps.flat(this._P(f, p.lat + w, y2), this._P(f + 0.22, p.lat + w, y2), this._P(tip + 0.22, p.lat, y2), this._P(tip, p.lat, y2), chev);
        ps.flat(this._P(f, p.lat - w, y2), this._P(tip, p.lat, y2), this._P(tip + 0.22, p.lat, y2), this._P(f + 0.22, p.lat - w, y2), chev);
      }
    }
    if (ps.n) this.group.add(new THREE.Mesh(ps.build(), this.padMat));

    // mud puddles
    if (this.mud.length) {
      const ms = new Shapes(600);
      const mc = new THREE.Color(this.def.ground.mud || '#5A3F2A');
      const mc2 = mc.clone().multiplyScalar(0.8);
      const p = {};
      for (const m of this.mud) {
        tr.offsetPoint(m.i0, m.lat, p);
        const yFn = (x, z) => {
          const q = tr.query(x, z, this._tq);
          return tr.yAt(q.index) + LIFT + 0.015;
        };
        ms.ellipse(p.x, 0, p.z, m.ra, m.rl, p.h, 14, mc, yFn);
        ms.ellipse(p.x + Math.sin(p.h) * 1.2, 0, p.z + Math.cos(p.h) * 1.2, m.ra * 0.55, m.rl * 0.6, p.h, 10, mc2, (x, z) => yFn(x, z) + 0.004);
      }
      this.group.add(new THREE.Mesh(ms.build(), this.mudMat));
    }
  }

  _buildCoins() {
    if (!this.coins.length) return;
    const geo = new THREE.CylinderGeometry(0.55, 0.55, 0.13, 20).rotateX(Math.PI / 2);
    this.coinMesh = new THREE.InstancedMesh(geo, this.coinMat, this.coins.length);
    this.coinMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.coinMesh.castShadow = true;
    this.coinMesh.frustumCulled = false;
    this.group.add(this.coinMesh);
    this._placeCoins();
  }

  _placeCoins() {
    if (!this.coinMesh) return;
    for (let i = 0; i < this.coins.length; i++) {
      const c = this.coins[i];
      const bob = Math.sin(this.time * 3.4 + c.phase) * 0.08;
      this._coinPos.set(c.x, c.y + bob, c.z);
      this._coinEuler.set(0, c.h + this.time * 3.1 + c.phase, 0);
      this._coinQuat.setFromEuler(this._coinEuler);
      const s = c.taken ? 0 : 1;
      this._coinScale.set(s, s, s);
      this._m.compose(this._coinPos, this._coinQuat, this._coinScale);
      this.coinMesh.setMatrixAt(i, this._m);
    }
    this.coinMesh.instanceMatrix.needsUpdate = true;
  }

  resetCoins() {
    for (const c of this.coins) c.taken = false;
    this._placeCoins();
  }

  checkCoins(car) {
    if (!this.coins.length || !car.q) return 0;
    const q = car.q;
    let got = 0;
    for (const c of this.coins) {
      if (c.taken) continue;
      const da = this.track.delta(c.i0, q.index) * this.track.step;
      if (Math.abs(da) > 2.05) continue;
      if (Math.abs(q.lateral - c.lat) > 1.55) continue;
      if (Math.abs(car.y - c.y) > 1.85) continue;
      c.taken = true;
      got++;
    }
    if (got) this._placeCoins();
    return got;
  }

  // ---- start gantry / arch --------------------------------------------------------------

  _banner(text, w, h, bg, fg) {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = Math.round((512 * h) / w);
    const g = c.getContext('2d');
    g.fillStyle = bg;
    g.fillRect(0, 0, c.width, c.height);
    g.strokeStyle = '#2B2A33';
    g.lineWidth = 10;
    g.strokeRect(5, 5, c.width - 10, c.height - 10);
    g.fillStyle = fg;
    g.font = `700 ${Math.round(c.height * 0.56)}px Fredoka, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, c.width / 2, c.height / 2 + 2);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8, side: THREE.DoubleSide });
    this.materials.push(mat);
    this._textures = this._textures || [];
    this._textures.push(tex);
    return new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  }

  _buildStart() {
    const tr = this.track;
    const hw = this.hw;
    const p = tr.pointAt(0);
    const s = new Shapes(400);
    const dirt = this.style === 'dirt';
    const post = new THREE.Color(dirt ? '#7A5030' : '#E6E1D3');
    const beam = new THREE.Color(dirt ? '#8E5E33' : '#2B2A33');
    const H = dirt ? 5.4 : 6.6;
    const span = hw + 1.2;
    for (const side of [-1, 1]) {
      const q = this._P(0, side * span, 0);
      if (dirt) s.cyl(q[0], q[1] - 0.3, q[2], 0.32, H + 0.8, 7, post);
      else s.box(q[0], q[1] + H / 2, q[2], 0.35, H / 2, 0.35, p.h, post);
    }
    const c = this._P(0, 0, 0);
    s.box(c[0], c[1] + H + 0.3, c[2], span + 0.4, 0.35, 0.35, p.h, beam);
    const m = new THREE.Mesh(s.build(), this.mat);
    m.castShadow = true;
    this.group.add(m);
    for (const side of [-1, 1]) this._addCollider({ ...this._xz(0, side * span), r: dirt ? 0.4 : 0.45 });

    // banner
    const text = dirt ? 'MUDWOOD TRAIL' : this.style === 'circuit' ? 'SUNSET GP' : 'DOWNTOWN RUSH';
    const ban = this._banner(text, span * 1.6, 1.3, dirt ? '#F2C14E' : '#FF7A59', '#2B2A33');
    ban.position.set(c[0], c[1] + H - 0.75, c[2]);
    ban.rotation.y = p.h + Math.PI;
    ban.castShadow = true;
    this.group.add(ban);

    // countdown lights: five pods under the beam facing the grid
    this.startLights = [];
    const geo = new THREE.SphereGeometry(0.28, 10, 8);
    this._lightGeo = geo;
    for (let k = 0; k < 5; k++) {
      const mat = new THREE.MeshBasicMaterial({ color: '#3A2A2A', toneMapped: false });
      this.lightMats.push(mat);
      const q = this._P(-0.25, (k - 2) * 1.05, 0);
      const b = new THREE.Mesh(geo, mat);
      b.position.set(q[0], c[1] + H + 0.3, q[2]);
      this.group.add(b);
      this.startLights.push(b);
    }
  }

  // lit: number of red lights on (0-5); go: all green
  setStartLights(lit, go = false) {
    this.lightMats.forEach((m, k) => {
      if (go) m.color.set('#3DFF7A');
      else m.color.set(k < lit ? '#FF2A2A' : '#3A2A2A');
    });
  }

  _xz(fi, lat) {
    const p = this.track.offsetPoint(fi, lat, {});
    return { x: p.x, z: p.z };
  }

  // grid slot k (0 = pole): fractional index and lateral offset
  gridSlot(k) {
    const row = Math.floor(k / 2);
    const col = k % 2;
    const along = -(5 + row * 7.5 + col * 3.6);
    const lat = (col === 0 ? 1 : -1) * Math.min(2.6, this.hw * 0.42);
    return { fi: this.track.wrap(along / this.track.step), lat };
  }

  // ---- scenery: woods -------------------------------------------------------------------

  // true if (x, z) is clear of the track by at least `clear` meters (and of the start / ramps)
  _clear(x, z, clear) {
    const q = this.track.query(x, z, this._tq, Math.ceil(clear / 12) + 1, false);
    return !q.found || q.dist >= clear;
  }

  _scatterTrees(opts, progress, p0, p1) {
    const { spacing, near, far, nearP, farP, weights, minClear } = opts;
    const a = this.area;
    const lib = this.lib;
    const rng = mulberry32(4242);
    const batches = new Map();
    const getB = (x, z) => {
      const k = `${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}`;
      let b = batches.get(k);
      if (!b) batches.set(k, (b = new Batcher(lib)));
      return b;
    };
    const m = new THREE.Matrix4();
    const COLL = { Tree_Pine: 0.32, Tree_Round: 0.34, Tree_Tall: 0.3, Rock_A: 0.55, Rock_B: 0.6 };
    for (let z = a.z0; z < a.z1; z += spacing) {
      for (let x = a.x0; x < a.x1; x += spacing) {
        const px = x + rng() * spacing;
        const pz = z + rng() * spacing;
        const r1 = rng(), r2 = rng(), r3 = rng();
        const h = this.terrain.height(px, pz);
        const d = this.terrain._d;
        if (d < minClear + r3 * 2) continue;
        const p = d < near ? nearP : d < far ? lerp(nearP, farP, (d - near) / (far - near)) : farP;
        if (r1 > p) continue;
        const name = weightedPick(weights, r2);
        if (!lib.has(name)) continue;
        const isRock = name.startsWith('Rock');
        const scale = isRock ? 0.6 + r3 * 1.0 : 0.8 + r3 * 0.7;
        propMatrix(px, h - 0.15, pz, r2 * 40, scale, false, m);
        getB(px, pz).add(name, m, biomeColorFn(name, this.biome, r3, r1));
        const cr = COLL[name];
        if (cr && d < 45) this._addCollider({ x: px, z: pz, r: cr * scale });
      }
    }
    for (const b of batches.values()) {
      const g = b.build();
      if (!g) continue;
      const mesh = new THREE.Mesh(g, this.mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
  }

  async _buildWoods(progress) {
    const hw = this.hw;
    this._scatterTrees(
      {
        spacing: 7.5, near: 40, far: 130, nearP: 0.58, farP: 0.16, minClear: hw + 3.5,
        weights: { Tree_Pine: 4.5, Tree_Tall: 2.2, Tree_Round: 1.4, Bush: 1.1, Rock_A: 0.7, Rock_B: 0.6 },
      },
      progress,
    );
    progress(0.86);
    await frame();
    // logs, hay bales on the outside of bends, mushrooms, signs
    const tr = this.track;
    const s = new Shapes(4000);
    const rng = mulberry32(31337);
    const bark = new THREE.Color('#6E4A2E');
    const ring = new THREE.Color('#C9A06A');
    const hay = new THREE.Color('#E3C46A');
    const hayEnd = new THREE.Color('#C9A550');
    const cap = new THREE.Color('#E0413F');
    const stem = new THREE.Color('#F4F1EA');
    const batch = new Batcher(this.lib);
    const pt = {};
    for (let i = 0; i < tr.n; i += 3) {
      const k = tr.k[i];
      const r = rng();
      // hay bales on the outside of tighter bends
      if (Math.abs(k) > 1 / 55 && i % 6 === 0) {
        const side = -Math.sign(k);
        const lat = side * (hw + 2.4);
        tr.offsetPoint(i, lat, pt);
        if (this._clear(pt.x, pt.z, hw + 2)) {
          const y = this.terrain.height(pt.x, pt.z);
          s.cylH(pt.x, y + 0.55, pt.z, 0.55, 1.5, pt.h, 8, hay, hayEnd);
          this._addCollider({ x: pt.x, z: pt.z, r: 0.75 });
        }
      } else if (r < 0.06) {
        // fallen log beside the trail
        const side = rng() < 0.5 ? 1 : -1;
        tr.offsetPoint(i, side * (hw + 4 + rng() * 3), pt);
        if (this._clear(pt.x, pt.z, hw + 3)) {
          const y = this.terrain.height(pt.x, pt.z);
          const len = 3 + rng() * 3;
          const yaw = pt.h + (rng() - 0.5) * 0.6;
          s.cylH(pt.x, y + 0.3, pt.z, 0.32, len, yaw, 7, bark, ring);
          this._addCollider({ x: pt.x - Math.sin(yaw) * len * 0.45, z: pt.z - Math.cos(yaw) * len * 0.45, bx: pt.x + Math.sin(yaw) * len * 0.45, bz: pt.z + Math.cos(yaw) * len * 0.45, r: 0.35 });
        }
      } else if (r < 0.2) {
        // mushrooms
        const side = rng() < 0.5 ? 1 : -1;
        tr.offsetPoint(i, side * (hw + 2.2 + rng() * 4), pt);
        const y = this.terrain.height(pt.x, pt.z);
        for (let c = 0; c < 3; c++) {
          const mx = pt.x + (rng() - 0.5) * 1.2, mz = pt.z + (rng() - 0.5) * 1.2;
          const sc = 0.6 + rng() * 0.6;
          s.cyl(mx, y - 0.05, mz, 0.06 * sc, 0.25 * sc, 5, stem);
          s.cyl(mx, y + 0.18 * sc, mz, 0.2 * sc, 0.14 * sc, 7, cap, cap, 0.02);
        }
      }
      // curve signs before the tighter bends
      if (i % 3 === 0 && Math.abs(tr.k[(i + 13) % tr.n]) > 1 / 50 && Math.abs(tr.k[(i + 10) % tr.n]) < 1 / 70 && this.lib.has('Sign_Curve')) {
        const turn = Math.sign(tr.k[(i + 13) % tr.n]);
        tr.offsetPoint(i, -(hw + 1.6), pt);
        const y = this.terrain.height(pt.x, pt.z);
        batch.add('Sign_Curve', propMatrix(pt.x, y - 0.05, pt.z, pt.h + Math.PI, 1, turn > 0), null);
        this._addCollider({ x: pt.x, z: pt.z, r: 0.12 });
      }
    }
    const m = new THREE.Mesh(s.build(), this.mat);
    m.castShadow = true;
    m.receiveShadow = true;
    this.group.add(m);
    const bg = batch.build();
    if (bg) {
      const bm = new THREE.Mesh(bg, this.mat);
      bm.castShadow = true;
      this.group.add(bm);
    }
  }

  // ---- scenery: circuit -----------------------------------------------------------------

  async _buildCircuit(progress) {
    const tr = this.track;
    const hw = this.hw;
    const N = tr.n;
    const pt = {};
    // keep the main straight clear for grandstands and pits
    const inStand = (i) => {
      const d = tr.delta(0, i);
      return d >= -90 / tr.step && d <= 150 / tr.step;
    };

    // tire walls along the edge of the run-off
    const tires = [];
    for (const side of [1, -1]) {
      let prev = null;
      for (let i = 0; i < N; i++) {
        const k = tr.k[i];
        const outside = Math.sign(k) === -side && Math.abs(k) > 1 / 120;
        const lat = side * (hw + (outside ? 12.5 : 8.5));
        if (inStand(i)) {
          prev = null;
          continue;
        }
        tr.offsetPoint(i, lat, pt);
        if (!this._clear(pt.x, pt.z, Math.abs(lat) - 0.6)) {
          prev = null;
          continue;
        }
        const y = this.terrain.height(pt.x, pt.z);
        tires.push({ x: pt.x, y, z: pt.z, c: Math.floor(i / 3) % 2 });
        if (prev) this._addCollider({ x: prev.x, z: prev.z, bx: pt.x, bz: pt.z, r: 0.5 });
        prev = { x: pt.x, z: pt.z };
      }
    }
    const tgeo = new THREE.CylinderGeometry(0.46, 0.46, 0.34, 10);
    this._tireGeo = tgeo;
    const im = new THREE.InstancedMesh(tgeo, this.tireMat, tires.length * 2);
    const black = new THREE.Color('#2A2A30');
    const redc = new THREE.Color('#E0413F');
    const whitec = new THREE.Color('#F4F1EA');
    let n = 0;
    for (const t of tires) {
      for (let h = 0; h < 2; h++) {
        this._m.makeTranslation(t.x, t.y + 0.17 + h * 0.34, t.z);
        im.setMatrixAt(n, this._m);
        im.setColorAt(n, h === 1 ? (t.c ? redc : whitec) : black);
        n++;
      }
    }
    im.castShadow = true;
    im.receiveShadow = true;
    this.group.add(im);
    progress(0.8);
    await frame();

    // grandstands on the left of the main straight, pit garages on the right
    const s = new Shapes(20000);
    const rng = mulberry32(2024);
    const crowd = ['#FF7A59', '#FFD36E', '#8FE0C0', '#8CC8F2', '#F59BB8', '#FFFFFF', '#B497E8', '#E0413F'].map((c) => new THREE.Color(c));
    const standC = new THREE.Color('#E6E1D3');
    const seatC = new THREE.Color('#6FB5F0');
    const roofC = new THREE.Color('#FF7A59');
    for (const [a0, a1] of [[-80, 10], [20, 140]]) {
      for (let a = a0; a < a1; a += 6) {
        const fi = tr.wrap(a / tr.step);
        const p = tr.pointAt(fi, {});
        for (let row = 0; row < 6; row++) {
          const lat = hw + 9 + row * 1.4;
          tr.offsetPoint(fi, lat, pt);
          const y = this.terrain.height(pt.x, pt.z);
          const top = y + 0.6 + row * 0.75;
          s.box(pt.x, (y + top) / 2, pt.z, 0.7, (top - y) / 2, 3.05, p.h, { side: standC, top: seatC });
          for (let c = 0; c < 6; c++) {
            if (rng() < 0.25) continue;
            const o = -2.6 + c * 1.05;
            const cx = pt.x + Math.sin(p.h) * o;
            const cz = pt.z + Math.cos(p.h) * o;
            s.box(cx, top + 0.32, cz, 0.2, 0.32, 0.2, p.h, crowd[(rng() * crowd.length) | 0]);
          }
        }
        // roof on posts
        tr.offsetPoint(fi, hw + 12.5, pt);
        const y = this.terrain.height(pt.x, pt.z);
        s.box(pt.x, y + 7.2, pt.z, 5.2, 0.15, 3.05, p.h, roofC);
        tr.offsetPoint(fi, hw + 16.4, pt);
        s.box(pt.x, y + 3.6, pt.z, 0.15, 3.6, 0.15, p.h, standC);
        const c0 = this._xz(fi, hw + 8.4);
        const c1 = this._xz(tr.wrap((a + 6) / tr.step), hw + 8.4);
        this._addCollider({ x: c0.x, z: c0.z, bx: c1.x, bz: c1.z, r: 0.6 });
      }
    }
    // pit building
    const pitC = new THREE.Color('#F4F1EA');
    const doorC = new THREE.Color('#3B4A6B');
    const stripeC = new THREE.Color('#FF7A59');
    for (let a = -70; a < 130; a += 10) {
      const fi = tr.wrap(a / tr.step);
      const p = tr.pointAt(fi, {});
      tr.offsetPoint(fi, -(hw + 15), pt);
      const y = this.terrain.height(pt.x, pt.z);
      s.box(pt.x, y + 2.4, pt.z, 4, 2.4, 5, p.h, { side: pitC, top: new THREE.Color('#D8D2C6') });
      tr.offsetPoint(fi, -(hw + 10.9), pt);
      s.box(pt.x, y + 1.4, pt.z, 0.08, 1.4, 3.6, p.h, doorC);
      s.box(pt.x, y + 3.9, pt.z, 0.1, 0.35, 5, p.h, stripeC);
      const c0 = this._xz(fi, -(hw + 11));
      const c1 = this._xz(tr.wrap((a + 10) / tr.step), -(hw + 11));
      this._addCollider({ x: c0.x, z: c0.z, bx: c1.x, bz: c1.z, r: 0.5 });
    }
    // pit wall
    for (let a = -80; a < 140; a += 2) {
      const fi = tr.wrap(a / tr.step);
      const p = tr.pointAt(fi, {});
      tr.offsetPoint(fi, -(hw + 2.2), pt);
      const y = tr.yAt(fi);
      s.box(pt.x, y + 0.5, pt.z, 0.25, 0.5, 1.02, p.h, { side: Math.floor(a / 4) % 2 ? redc : whitec, top: whitec });
    }
    {
      const c0 = this._xz(tr.wrap(-80 / tr.step), -(hw + 2.2));
      const c1 = this._xz(tr.wrap(140 / tr.step), -(hw + 2.2));
      // the straight is straight, so one segment does it
      this._addCollider({ x: c0.x, z: c0.z, bx: c1.x, bz: c1.z, r: 0.3 });
    }
    // billboards around the lap
    const ads = ['TURBO!', 'MINI DRIFT', 'zoom zoom', 'DRIFT = BOOST', 'tiny tires co.', 'GO GO GO'];
    let ad = 0;
    for (let i = 40; i < N; i += 95) {
      const side = Math.sign(tr.k[i]) || 1;
      const lat = side * (hw + 16);
      tr.offsetPoint(i, lat, pt);
      if (!this._clear(pt.x, pt.z, hw + 14)) continue;
      const y = this.terrain.height(pt.x, pt.z);
      const b = this._banner(ads[ad++ % ads.length], 9, 2.4, ['#FFD36E', '#8FE0C0', '#8CC8F2', '#F59BB8'][ad % 4], '#2B2A33');
      b.position.set(pt.x, y + 3.2, pt.z);
      b.rotation.y = pt.h + (side > 0 ? -Math.PI / 2 : Math.PI / 2);
      b.castShadow = true;
      this.group.add(b);
      for (const o of [-4, 4]) s.box(pt.x + Math.sin(pt.h) * o, y + 1, pt.z + Math.cos(pt.h) * o, 0.15, 1.0, 0.15, pt.h, new THREE.Color('#8E8A86'));
    }
    const sm = new THREE.Mesh(s.build(), this.mat);
    sm.castShadow = true;
    sm.receiveShadow = true;
    this.group.add(sm);
    progress(0.88);
    await frame();
    this._scatterTrees(
      {
        spacing: 9, near: 60, far: 200, nearP: 0.08, farP: 0.22, minClear: hw + 22,
        weights: { Tree_Round: 3, Tree_Tall: 2, Tree_Pine: 1.5, Bush: 1.5, Rock_A: 0.3 },
      },
      progress,
    );
  }

  // ---- scenery: city --------------------------------------------------------------------

  async _buildCity(progress) {
    const tr = this.track;
    const hw = this.hw;
    const N = tr.n;
    const rng = mulberry32(8080);
    const s = new Shapes(60000);
    const win = new Shapes(40000);
    const roofC = new THREE.Color('#8E8A96');
    const winDay = new THREE.Color('#4A5A7A');
    const trim = new THREE.Color('#F4F1EA');
    const placed = [];
    const front = hw + SIDEWALK + 0.6;
    const pt = {};

    const fits = (x, z, rad) => {
      for (const b of placed) if ((b.x - x) ** 2 + (b.z - z) ** 2 < (b.r + rad) ** 2) return false;
      return true;
    };
    const addBuilding = (x, z, yaw, w, d, h, colliders, windows = true) => {
      const fc = new THREE.Color(FACADES[(rng() * FACADES.length) | 0]);
      s.box(x, h / 2, z, w / 2, h / 2, d / 2, yaw, { side: fc, top: roofC });
      // roof bits
      if (rng() < 0.7) s.box(x + (rng() - 0.5) * w * 0.4, h + 0.6, z + (rng() - 0.5) * d * 0.4, 1.2, 0.6, 1.0, yaw, roofC);
      s.box(x, h + 0.12, z, w / 2 + 0.15, 0.12, d / 2 + 0.15, yaw, trim);
      // windows on all four sides (flat quads; only near the street, they add up)
      const c = Math.cos(yaw), sn = Math.sin(yaw);
      const W = (lx, ly, lz) => [x + lx * c + lz * sn, ly, z - lx * sn + lz * c];
      const floors = windows ? Math.floor((h - 1.5) / 3.2) : 0;
      for (const [ax, az, half, other] of [[1, 0, w / 2, d / 2], [-1, 0, w / 2, d / 2], [0, 1, d / 2, w / 2], [0, -1, d / 2, w / 2]]) {
        const cols = Math.max(1, Math.floor((other * 2 - 1) / 2.6));
        const stepA = cols > 1 ? (other * 2 - 2.6) / (cols - 1) : 0;
        for (let f = 0; f < floors; f++) {
          const wy = 2.2 + f * 3.2;
          for (let k = 0; k < cols; k++) {
            if (rng() < 0.12) continue;
            const along = cols > 1 ? -other + 1.3 + k * stepA : 0;
            const o = half + 0.04;
            let p0, p1, p2, p3;
            if (ax !== 0) {
              p0 = W(ax * o, wy - 0.75, along - 0.55); p1 = W(ax * o, wy - 0.75, along + 0.55);
              p2 = W(ax * o, wy + 0.75, along + 0.55); p3 = W(ax * o, wy + 0.75, along - 0.55);
            } else {
              p0 = W(along - 0.55, wy - 0.75, az * o); p1 = W(along + 0.55, wy - 0.75, az * o);
              p2 = W(along + 0.55, wy + 0.75, az * o); p3 = W(along - 0.55, wy + 0.75, az * o);
            }
            win.quadOut(p0, p1, p2, p3, x, wy, z, winDay);
          }
        }
      }
      if (colliders) {
        const P = (lx, lz) => ({ x: x + lx * c + lz * sn, z: z - lx * sn + lz * c });
        const cs = [P(-w / 2, -d / 2), P(w / 2, -d / 2), P(w / 2, d / 2), P(-w / 2, d / 2)];
        for (let e = 0; e < 4; e++) {
          const a = cs[e], b = cs[(e + 1) % 4];
          this._addCollider({ x: a.x, z: a.z, bx: b.x, bz: b.z, r: 0.3 });
        }
      }
    };

    // a row of buildings facing the street on both sides
    for (const side of [1, -1]) {
      let i = 0;
      while (i < N) {
        const w = 10 + rng() * 10;
        const d = 10 + rng() * 12;
        const h = 9 + rng() * rng() * 42;
        const fi = i + w / 2 / tr.step;
        tr.offsetPoint(fi, side * (front + d / 2), pt);
        const rad = Math.min(w, d) / 2;
        const ok = this._clear(pt.x, pt.z, front + d / 2 - 1.2) && fits(pt.x, pt.z, rad);
        // corners of the footprint must also stay off the street
        let ok2 = ok;
        if (ok) {
          const c = Math.cos(pt.h), sn = Math.sin(pt.h);
          for (const [lx, lz] of [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]]) {
            const cx = pt.x + lz * c + lx * sn;
            const cz = pt.z - lz * sn + lx * c;
            if (!this._clear(cx, cz, front - 0.4)) ok2 = false;
          }
        }
        if (ok2) {
          addBuilding(pt.x, pt.z, pt.h, d, w, h, true);
          placed.push({ x: pt.x, z: pt.z, r: rad });
        }
        i += (w + 1.5 + rng() * 2) / tr.step;
      }
    }
    progress(0.8);
    await frame();
    // fill the blocks and the outskirts
    const a = this.area;
    for (let z = a.z0 + 10; z < a.z1 - 10; z += 22) {
      for (let x = a.x0 + 10; x < a.x1 - 10; x += 22) {
        const px = x + (rng() - 0.5) * 6;
        const pz = z + (rng() - 0.5) * 6;
        const w = 12 + rng() * 8;
        const d = 12 + rng() * 8;
        const rad = Math.max(w, d) * 0.62;
        if (!this._clear(px, pz, front + rad + 1) || !fits(px, pz, rad * 0.85)) continue;
        const q = this.track.query(px, pz, this._tq, 8, false);
        const far = !q.found || q.dist > 60;
        const h = 8 + rng() * rng() * (far ? 30 : 40);
        addBuilding(px, pz, 0, w, d, h, !far, !far);
        placed.push({ x: px, z: pz, r: rad * 0.8 });
      }
    }
    progress(0.88);
    await frame();
    // distant skyline
    const sky = new THREE.Color('#9FB0C8');
    const cx = (a.x0 + a.x1) / 2, cz = (a.z0 + a.z1) / 2;
    const R = Math.max(a.x1 - a.x0, a.z1 - a.z0) / 2 + 60;
    for (let k = 0; k < 70; k++) {
      const ang = (k / 70) * Math.PI * 2 + rng() * 0.05;
      const r = R + rng() * 140;
      const h = 30 + rng() * 90;
      s.box(cx + Math.cos(ang) * r, h / 2, cz + Math.sin(ang) * r, 9 + rng() * 10, h / 2, 9 + rng() * 10, ang, sky);
    }

    // sidewalk furniture: lamps, trees in planters, hydrants
    const batch = new Batcher(this.lib);
    const planter = new THREE.Color('#8E8A86');
    const hydrant = new THREE.Color('#E0413F');
    for (let i = 0; i < N; i += 6) {
      if (Math.abs(tr.k[i]) > 1 / 60) continue;
      for (const side of [1, -1]) {
        const lat = side * (hw + 1.0);
        tr.offsetPoint(i + (side > 0 ? 0 : 3), lat, pt);
        if (!this._clear(pt.x, pt.z, hw + 0.8)) continue;
        const y = tr.yAt(i) + CURB;
        if ((i / 6) % 2 === 0 && this.lib.has('Lamp')) {
          batch.add('Lamp', propMatrix(pt.x, y, pt.z, pt.h + (side > 0 ? -Math.PI / 2 : Math.PI / 2), 1), null);
          this._addCollider({ x: pt.x, z: pt.z, r: 0.18 });
        } else if (rng() < 0.7 && this.lib.has('Tree_Round')) {
          tr.offsetPoint(i, side * (hw + 2.2), pt);
          s.box(pt.x, y + 0.25, pt.z, 0.8, 0.25, 0.8, pt.h, planter);
          batch.add('Tree_Round', propMatrix(pt.x, y + 0.4, pt.z, rng() * 6, 0.65 + rng() * 0.2), biomeColorFn('Tree_Round', this.biome, rng(), rng()));
          this._addCollider({ x: pt.x, z: pt.z, r: 0.55 });
        } else {
          s.cyl(pt.x, y, pt.z, 0.14, 0.6, 6, hydrant);
          this._addCollider({ x: pt.x, z: pt.z, r: 0.18 });
        }
      }
    }
    const sm = new THREE.Mesh(s.build(), this.mat);
    sm.castShadow = true;
    sm.receiveShadow = true;
    this.group.add(sm);
    const wm = new THREE.Mesh(win.build(), this.glowMat);
    this.group.add(wm);
    const bg = batch.build();
    if (bg) {
      const bm = new THREE.Mesh(bg, this.mat);
      bm.castShadow = true;
      this.group.add(bm);
    }
    progress(0.94);
    await frame();
    this._buildTraffic();
  }

  // ---- traffic --------------------------------------------------------------------------

  _vehicleMesh(kind, paint) {
    const s = new Shapes(300);
    const C = (h) => new THREE.Color(h);
    const glass = C('#2E3B55');
    const tire = C('#26262A');
    const body = C(paint);
    let L, W, H;
    if (kind === 'bus') {
      L = 8.5; W = 2.3; H = 2.8;
      s.box(0, 0.45 + H / 2, 0, W / 2, H / 2, L / 2, 0, { side: body, top: C('#F4F1EA') });
      for (let k = 0; k < 6; k++) {
        s.box(W / 2 + 0.01, 2.2, -3.2 + k * 1.3, 0.02, 0.45, 0.5, 0, glass);
        s.box(-W / 2 - 0.01, 2.2, -3.2 + k * 1.3, 0.02, 0.45, 0.5, 0, glass);
      }
      s.box(0, 2.0, L / 2 + 0.01, 1.0, 0.7, 0.02, 0, glass);
    } else if (kind === 'van') {
      L = 4.6; W = 2.0; H = 2.1;
      s.box(0, 0.4 + H / 2, -0.3, W / 2, H / 2, L / 2 - 0.3, 0, body);
      s.box(0, 0.4 + 0.65, L / 2 - 0.5, W / 2, 0.65, 0.5, 0, body);
      s.box(0, 1.85, L / 2 - 0.62, W / 2 - 0.1, 0.4, 0.02, 0, glass);
    } else {
      L = 3.9; W = 1.8; H = 1.45;
      s.box(0, 0.35 + 0.35, 0, W / 2, 0.35, L / 2, 0, body);
      s.box(0, 1.05 + 0.3, -0.2, W / 2 - 0.12, 0.32, 1.0, 0, { side: glass, top: body });
      if (kind === 'taxi') s.box(0, 1.78, -0.2, 0.3, 0.1, 0.15, 0, C('#FFF3C4'));
    }
    const wz = L / 2 - (kind === 'bus' ? 1.4 : 0.8);
    for (const x of [-W / 2 + 0.1, W / 2 - 0.1]) for (const z of [-wz, wz]) s.cylH(x, 0.38, z, 0.38, 0.28, Math.PI / 2, 8, tire);
    const mesh = new THREE.Mesh(s.build(), this.mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return { mesh, L, W };
  }

  _buildTraffic() {
    const cfg = this.def.traffic;
    if (!cfg) return;
    const tr = this.track;
    const rng = mulberry32(555);
    for (let k = 0; k < cfg.count; k++) {
      const r = rng();
      const kind = r < 0.15 ? 'bus' : r < 0.35 ? 'van' : r < 0.6 ? 'taxi' : 'car';
      const paint = kind === 'taxi' ? '#F2C14E' : kind === 'bus' ? '#4FB3A9' : kind === 'van' ? '#F4F1EA' : CAR_COLORS[(rng() * CAR_COLORS.length) | 0];
      const v = this._vehicleMesh(kind, paint);
      this.group.add(v.mesh);
      const lane = cfg.lanes[k % cfg.lanes.length];
      // spread evenly, but keep clear of the start grid
      let fi = tr.wrap(((k + 0.5) / cfg.count) * tr.n + rng() * 6);
      if (tr.delta(tr.wrap(-60 / tr.step), fi) >= 0 && tr.delta(tr.wrap(-60 / tr.step), fi) < 90 / tr.step) fi = tr.wrap(fi + 90 / tr.step);
      const speed = cfg.speed[0] + rng() * (cfg.speed[1] - cfg.speed[0]);
      this.traffic.push({ fi, lat: lane, speed, cur: speed, mesh: v.mesh, hl: v.L / 2, hw: v.W / 2, x: 0, z: 0, yaw: 0, vx: 0, vz: 0, bob: rng() * 6 });
    }
    this._placeTraffic(0);
  }

  _placeTraffic(dt) {
    const tr = this.track;
    const p = {};
    for (const t of this.traffic) {
      // slow down behind another vehicle in the same lane
      let gap = Infinity;
      for (const o of this.traffic) {
        if (o === t || o.lat !== t.lat) continue;
        const d = tr.delta(t.fi, o.fi) * tr.step;
        if (d > 0 && d < gap) gap = d - o.hl - t.hl;
      }
      const want = gap < 4 ? 0 : gap < 14 ? t.speed * (gap - 4) / 10 : t.speed;
      t.cur = lerp(t.cur, want, 1 - Math.exp(-3 * dt));
      t.fi = tr.wrap(t.fi + (t.cur * dt) / tr.step);
      tr.offsetPoint(t.fi, t.lat, p);
      const px = t.x, pz = t.z;
      t.x = p.x;
      t.z = p.z;
      t.yaw = p.h;
      if (dt > 0) {
        t.vx = (t.x - px) / dt;
        t.vz = (t.z - pz) / dt;
      }
      t.mesh.position.set(p.x, p.y + LIFT, p.z);
      t.mesh.rotation.y = p.h;
    }
  }

  // push racers out of traffic (oriented boxes); returns the hardest hit for the player
  _collideTraffic(car) {
    let impact = 0;
    const R = 0.75;
    for (const t of this.traffic) {
      const dx = car.x - t.x;
      const dz = car.z - t.z;
      if (dx * dx + dz * dz > (t.hl + 2) ** 2) continue;
      const s = Math.sin(t.yaw), c = Math.cos(t.yaw);
      // into vehicle space: f along heading, l sideways
      const f = dx * s + dz * c;
      const l = dx * c - dz * s;
      const cf = clamp(f, -t.hl, t.hl);
      const cl = clamp(l, -t.hw, t.hw);
      let nf = f - cf, nl = l - cl;
      let d = Math.hypot(nf, nl);
      if (d >= R) continue;
      if (d < 1e-4) {
        // center inside the box: push out the short way
        const pf = t.hl - Math.abs(f), pl = t.hw - Math.abs(l);
        if (pf < pl) { nf = Math.sign(f) || 1; nl = 0; } else { nl = Math.sign(l) || 1; nf = 0; }
        d = 0;
      } else {
        nf /= d;
        nl /= d;
      }
      const nx = nf * s + nl * c;
      const nz = nf * c - nl * s;
      const pen = R - d;
      car.x += nx * pen;
      car.z += nz * pen;
      const rvx = car.vx - t.vx, rvz = car.vz - t.vz;
      const vn = rvx * nx + rvz * nz;
      if (vn < 0) {
        car.vx -= 1.4 * vn * nx;
        car.vz -= 1.4 * vn * nz;
        car.vx *= 0.85;
        car.vz *= 0.85;
        car.w += (Math.random() - 0.5) * 2;
        impact = Math.max(impact, -vn);
      }
    }
    return impact;
  }

  // ---- colliders ------------------------------------------------------------------------

  _addCollider(c) {
    const r = c.r + 0.1;
    const minx = Math.min(c.x, c.bx ?? c.x) - r;
    const maxx = Math.max(c.x, c.bx ?? c.x) + r;
    const minz = Math.min(c.z, c.bz ?? c.z) - r;
    const maxz = Math.max(c.z, c.bz ?? c.z) + r;
    for (let ix = Math.floor(minx / CELL); ix <= Math.floor(maxx / CELL); ix++) {
      for (let iz = Math.floor(minz / CELL); iz <= Math.floor(maxz / CELL); iz++) {
        const k = ckey(ix, iz);
        let arr = this.grid.get(k);
        if (!arr) this.grid.set(k, (arr = []));
        arr.push(c);
      }
    }
  }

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
          const arr = this.grid.get(ckey(ix + dx, iz + dz));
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
            if (d >= min || d < 1e-5) continue;
            const nx = ddx / d;
            const nz = ddz / d;
            const pen = min - d;
            car.x += nx * pen;
            car.z += nz * pen;
            const vn = car.vx * nx + car.vz * nz;
            if (vn < 0) {
              car.vx -= 1.3 * vn * nx;
              car.vz -= 1.3 * vn * nz;
              car.vx *= 0.82;
              car.vz *= 0.82;
              car.w += (Math.random() - 0.5) * 1.2;
              impact = Math.max(impact, -vn);
            }
          }
        }
      }
    }
    if (this.traffic.length) impact = Math.max(impact, this._collideTraffic(car));
    return impact;
  }

  // racers bump each other. returns impacts per car index.
  // fixed[k]: car k is driven over the network, so only the other car gets pushed
  collideCars(cars, out, fixed = null) {
    const R = 0.95;
    for (let a = 0; a < cars.length; a++) out[a] = 0;
    for (let a = 0; a < cars.length; a++) {
      for (let b = a + 1; b < cars.length; b++) {
        const A = cars[a], B = cars[b];
        const dx = B.x - A.x, dz = B.z - A.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > (R * 2) ** 2 || d2 < 1e-6) continue;
        if (Math.abs(A.y - B.y) > 1.2) continue;
        const fa = fixed ? fixed[a] : false;
        const fb = fixed ? fixed[b] : false;
        if (fa && fb) continue;
        const wa = fa ? 0 : fb ? 1 : 0.5;
        const wb = fb ? 0 : fa ? 1 : 0.5;
        const d = Math.sqrt(d2);
        const nx = dx / d, nz = dz / d;
        const pen = R * 2 - d;
        A.x -= nx * pen * wa;
        A.z -= nz * pen * wa;
        B.x += nx * pen * wb;
        B.z += nz * pen * wb;
        const vn = (B.vx - A.vx) * nx + (B.vz - A.vz) * nz;
        if (vn < 0) {
          const j = -vn * 1.3;
          A.vx -= nx * j * wa;
          A.vz -= nz * j * wa;
          B.vx += nx * j * wb;
          B.vz += nz * j * wb;
          if (!fa) A.w += (Math.random() - 0.5) * 0.8;
          if (!fb) B.w += (Math.random() - 0.5) * 0.8;
          out[a] = Math.max(out[a], -vn);
          out[b] = Math.max(out[b], -vn);
        }
      }
    }
    return out;
  }

  hitCones() {
    return 0;
  }

  // ---- per-step / per-frame -------------------------------------------------------------

  // what's under a car: off the track? in mud?
  surface(x, z, q) {
    const res = this._sf || (this._sf = { offroad: false, mud: 0 });
    const hw = this.hw;
    res.offroad = this.style === 'city' ? q.dist > hw + SIDEWALK + 0.5 : q.dist > hw + (this.style === 'circuit' ? 1.4 : 0.9);
    let mud = 0;
    for (const m of this.mud) {
      const da = this.track.delta(m.i0, q.index) * this.track.step;
      if (Math.abs(da) > m.ra) continue;
      const dl = q.lateral - m.lat;
      const e = (da / m.ra) ** 2 + (dl / m.rl) ** 2;
      if (e < 1) mud = Math.max(mud, Math.min(1, (1 - e) * 2.2));
    }
    res.mud = mud;
    return res;
  }

  // boost pads (called each physics step per racer)
  checkPads(car) {
    if (car.padCool > 0 || car.airborne) return false;
    const q = car.q;
    for (const p of this.pads) {
      const da = this.track.delta(p.i0, q.index) * this.track.step;
      if (da < -0.3 || da > p.len + 0.3) continue;
      if (Math.abs(q.lateral - p.lat) > p.hw + 0.35) continue;
      car.fireBoost('pad', 0.85);
      car.padCool = 0.5;
      return true;
    }
    return false;
  }

  // drop a car back on the track at fractional index fi
  respawn(car, fi) {
    car.resetTo(this.track, fi);
  }

  dustColor(out) {
    if (this.style === 'dirt') return out.set(this.def.ground.dirt);
    if (this.style === 'circuit') return out.set('#C9BD94');
    return out.set('#B9B4AE');
  }

  setWeather(wet, cover) {
    this.roadMat.roughness = 0.85 - 0.32 * wet;
    this.roadMat.color.setScalar(1 - (this.style === 'dirt' ? 0.22 : 0.32) * wet);
    this.lineMat.roughness = 0.7 - 0.4 * wet;
    this.snowU.value = cover;
  }

  setNight(night) {
    this.glowMat.emissiveIntensity = night * 1.4;
    this.glowMat.color.setScalar(1 - night * 0.6);
  }

  update(dt) {
    this.time += dt;
    if (this.traffic.length) this._placeTraffic(dt);
    this._placeCoins();
    // pads pulse
    const pulse = 0.75 + 0.25 * Math.sin(this.time * 8);
    this.padMat.color.setScalar(pulse);
  }

  dispose() {
    this.group.traverse((o) => {
      if (o.isMesh && o.geometry) o.geometry.dispose();
      if (o.isInstancedMesh) o.dispose();
    });
    this.group.removeFromParent();
    for (const m of this.materials.concat(this.lightMats)) m.dispose();
    for (const t of this._textures || []) t.dispose();
    this.grid.clear();
    this.traffic.length = 0;
    this.coinMesh = null;
  }
}

function weightedPick(weights, r) {
  let total = 0;
  for (const k in weights) total += weights[k];
  let t = r * total;
  for (const k in weights) {
    t -= weights[k];
    if (t <= 0) return k;
  }
  return Object.keys(weights)[0];
}
