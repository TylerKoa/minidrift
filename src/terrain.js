// Terrain height field, biomes, and chunk meshes.
// The road follows hLow (smooth hills). Detail hills fade in away from the road, and big
// mountains rise far to the sides, so the road always has a clean flat bed.

import * as THREE from 'three';
import { ROAD, TERRAIN, BIOMES } from './config.js';
import { makeSimplex, smoothstep, clamp, hashInts } from './noise.js';
import { MeshBuilder } from './meshbuilder.js';
import { ToyRooms, TOY_INDEX, BAND_SHIFT, bandAt, floorColor, doormatColor } from './toyroom.js';

const toColors = (arr) => arr.map((c) => new THREE.Color(c));

export const BIOME_COLORS = BIOMES.map((b) => ({
  grass: toColors(b.grass),
  rock: new THREE.Color(b.rock),
  dirt: new THREE.Color(b.dirt),
}));

const SAND = new THREE.Color('#E6D6A4');
const SNOWCAP = new THREE.Color('#F4F7FB');
const CLIFF = new THREE.Color('#9D96A0');

export class Terrain {
  constructor(seed, road) {
    this.seed = seed;
    this.road = road;
    this.n1 = makeSimplex(seed + 11);
    this.n2 = makeSimplex(seed + 23);
    this.n3 = makeSimplex(seed + 37);
    this.n4 = makeSimplex(seed + 41);
    this.n5 = makeSimplex(seed + 59);
    this._d = 0;
    this._tmp = new THREE.Color();
    this._tmp2 = new THREE.Color();
    // toy rooms: the land flattens into a floor for each giant kid's room (see toyroom.js)
    this.rooms = new ToyRooms(road, seed, (x, z) => this.hLowRaw(x, z));
    this.stunts = true; // loops & jumps in the toy room
    this._fw = 0;
  }

  hLowRaw(x, z) {
    const n = this.n1;
    return 7 * n(x / 430, z / 430) + 3.2 * n(x / 175 + 31.7, z / 175 - 12.3);
  }

  // the smooth hills the road follows (flattened into a floor in and around a toy room)
  hLow(x, z) {
    const raw = this.hLowRaw(x, z);
    const w = this.rooms.flat(z);
    this._fw = w;
    return w > 0 ? raw + (this.rooms.F - raw) * w : raw;
  }

  detail(x, z) {
    const n = this.n2;
    return 6.5 * n(x / 95 + 7.1, z / 95) + 2.6 * n(x / 38, z / 38 + 3.3) + 0.7 * n(x / 14, z / 14);
  }

  mountain(x, z) {
    const n = this.n3;
    const r = 1 - Math.abs(n(x / 260, z / 260));
    return 18 + 80 * r * r * r + 18 * n(x / 110 + 5, z / 110);
  }

  forest(x, z) {
    return clamp(0.5 + 0.65 * this.n4(x / 150, z / 150), 0, 1);
  }

  // Full terrain height. Leaves distance-to-road in this._d.
  height(x, z) {
    const low = this.hLow(x, z);
    const keep = 1 - this._fw;
    const d = this.road.distance(x, z, TERRAIN.flatEnd + 2);
    this._d = d;
    let h = low;
    if (keep <= 0) return h;
    const m = smoothstep(TERRAIN.flatStart, TERRAIN.flatEnd, d) * keep;
    if (m > 0) h += m * this.detail(x, z);
    const lat = this.road.lateralFar(x, z);
    const mm = smoothstep(120, 330, lat) * keep;
    if (mm > 0) h += mm * this.mountain(x, z);
    return h;
  }

  // height of a jump ramp at a road query (0 if none)
  rampHeight(q) {
    const R = this.road.ramps;
    for (let k = R.length - 1; k >= 0; k--) {
      const r = R[k];
      if (r.i > q.index + 1) continue;
      const along = (q.index - r.i) * ROAD.step;
      if (along < -2) break;
      if (along < 0 || along > r.len || Math.abs(q.lateral - r.lat) > r.hw) continue;
      if (r.toy && !this.stunts) continue;
      return r.pow ? r.h * Math.pow(along / r.len, r.pow) : (r.h * along) / r.len;
    }
    return 0;
  }

  // Ground height under the car. q is a fresh road.query() result for (x,z).
  ground(x, z, q) {
    const hw = ROAD.halfWidth;
    this.onRamp = false;
    if (q && q.dist < hw + 0.15) {
      const r = this.road.ramps.length ? this.rampHeight(q) : 0;
      if (r > 0) this.onRamp = true;
      return this.hLow(x, z) + ROAD.lift + r;
    }
    if (q && q.dist < hw + ROAD.shoulder) {
      const t = (q.dist - hw) / ROAD.shoulder;
      return this.hLow(x, z) + ROAD.lift * (1 - t) * 0.8 + 0.02 * t;
    }
    return this.height(x, z);
  }

  // Which biome(s) a point belongs to. Returns indices a, b and blend weight w toward b.
  // Biomes follow each other along z with soft, wobbly borders. The toy room is the exception:
  // it fills its band exactly (walls at both ends), and beside the house it's the lawn before it.
  biomeAt(x, z, out = {}) {
    const N = BIOMES.length;
    const ex = bandAt(z + BAND_SHIFT, this._ex || (this._ex = {}));
    if (ex.i === TOY_INDEX) {
      out.a = out.b = this.rooms.near(x, z, 0) ? TOY_INDEX : (TOY_INDEX - 1 + N) % N;
      out.w = 0;
      return out;
    }
    const nb = bandAt(z + 180 * this.n5(x / 520, z / 520) + BAND_SHIFT, this._nb || (this._nb = {}));
    let a = nb.i;
    let b = (nb.i + 1) % N;
    let w = smoothstep(0.8, 1.0, nb.f);
    if (a === TOY_INDEX || b === TOY_INDEX) {
      a = b = ex.i;
      w = 0;
    }
    out.a = a;
    out.b = b;
    out.w = w;
    return out;
  }

  biomeIndex(x, z) {
    const b = this.biomeAt(x, z, this._bi || (this._bi = {}));
    return b.w > 0.5 ? b.b : b.a;
  }

  groundColor(x, z, h, d, ny, r, out) {
    const bi = this.biomeAt(x, z, this._bi2 || (this._bi2 = {}));
    if (bi.a === TOY_INDEX) return floorColor(this.rooms.near(x, z, 0), x, z, r, out);
    if (doormatColor(this.rooms, x, z, out)) return out;
    const A = BIOME_COLORS[bi.a];
    const B = BIOME_COLORS[bi.b];
    const nv = (this.n4(x / 28 + 100, z / 28) + 1) * 0.5;
    const ia = Math.min(A.grass.length - 1, Math.floor(nv * A.grass.length));
    const ib = Math.min(B.grass.length - 1, Math.floor(nv * B.grass.length));
    out.copy(A.grass[ia]);
    if (bi.w > 0) out.lerp(B.grass[ib], bi.w);
    const jitter = 0.95 + r * 0.1;
    out.multiplyScalar(jitter);

    // steep slopes show rock
    if (ny < 0.88) {
      const rock = this._tmp.copy(A.rock).lerp(B.rock, bi.w);
      out.lerp(rock, smoothstep(0.88, 0.7, ny));
    }
    // dirt shoulder next to the road
    const hw = ROAD.halfWidth + ROAD.shoulder;
    if (d < hw + 1.6) {
      const dirt = this._tmp2.copy(A.dirt).lerp(B.dirt, bi.w);
      out.lerp(dirt, smoothstep(hw + 1.6, hw - 0.2, d) * 0.7);
    }
    // beaches
    const wl = TERRAIN.waterLevel;
    if (h < wl + 1.4) out.lerp(SAND, smoothstep(wl + 1.4, wl + 0.4, h));
    // mountain tops
    if (h > 34) {
      out.lerp(CLIFF, smoothstep(34, 46, h) * (ny < 0.8 ? 0.8 : 0.35));
      out.lerp(SNOWCAP, smoothstep(52, 62, h + nv * 8));
    }
    return out;
  }

  buildChunk(cx, cz) {
    const S = TERRAIN.chunkSize;
    const C = TERRAIN.cell;
    const N = Math.round(S / C);
    const x0 = cx * S;
    const z0 = cz * S;
    const W = N + 1;
    const H = new Float32Array(W * W);
    const D = new Float32Array(W * W);
    for (let j = 0; j < W; j++) {
      for (let i = 0; i < W; i++) {
        const x = x0 + i * C;
        const z = z0 + j * C;
        H[j * W + i] = this.height(x, z);
        D[j * W + i] = this._d;
      }
    }
    const mb = new MeshBuilder(N * N * 2);
    const col = new THREE.Color();
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const xa = x0 + i * C, xb = xa + C;
        const za = z0 + j * C, zb = za + C;
        const h00 = H[j * W + i], h10 = H[j * W + i + 1];
        const h01 = H[(j + 1) * W + i], h11 = H[(j + 1) * W + i + 1];
        const d00 = D[j * W + i], d10 = D[j * W + i + 1];
        const d01 = D[(j + 1) * W + i], d11 = D[(j + 1) * W + i + 1];
        const flip = ((i + j) & 1) === 1;
        const tris = flip
          ? [[xa, h00, za, d00, xb, h10, za, d10, xb, h11, zb, d11], [xa, h00, za, d00, xb, h11, zb, d11, xa, h01, zb, d01]]
          : [[xa, h00, za, d00, xb, h10, za, d10, xa, h01, zb, d01], [xb, h10, za, d10, xb, h11, zb, d11, xa, h01, zb, d01]];
        for (let t = 0; t < 2; t++) {
          const v = tris[t];
          const cxm = (v[0] + v[4] + v[8]) / 3;
          const czm = (v[2] + v[6] + v[10]) / 3;
          const hm = (v[1] + v[5] + v[9]) / 3;
          const dm = (v[3] + v[7] + v[11]) / 3;
          // normal y for slope coloring
          const ux = v[4] - v[0], uy = v[5] - v[1], uz = v[6] - v[2];
          const wx = v[8] - v[0], wy = v[9] - v[1], wz = v[10] - v[2];
          const nx = uy * wz - uz * wy;
          const ny = uz * wx - ux * wz;
          const nz = ux * wy - uy * wx;
          const nyn = Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1);
          const r = (hashInts(i + cx * 64, j + cz * 64, t + this.seed) % 1000) / 1000;
          this.groundColor(cxm, czm, hm, dm, nyn, r, col);
          mb.tri(v[0], v[1], v[2], v[4], v[5], v[6], v[8], v[9], v[10], col);
        }
      }
    }
    return mb.build();
  }
}
