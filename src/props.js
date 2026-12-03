// Props from the Blender props.glb: parsed into raw triangle parts per material, then merged per
// chunk with biome-specific colors baked into vertex colors (one draw call per chunk).

import * as THREE from 'three';
import { ROAD, TERRAIN, BIOMES } from './config.js';
import { mulberry32, hashInts } from './noise.js';
import { scatterToys } from './toyroom.js';

const cleanName = (n) => (n || '').replace(/\.\d+$/, '');

export class PropLibrary {
  constructor(root) {
    this.props = {};
    if (!root) return;
    root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4();
    const rel = new THREE.Matrix4();
    const wp = new THREE.Vector3();
    const nm = new THREE.Matrix3();
    for (const obj of root.children) {
      const name = cleanName(obj.name);
      obj.getWorldPosition(wp);
      const origin = wp.clone();
      // Blades keep their hub pivot; everything else is re-centered on its base origin.
      inv.makeTranslation(-wp.x, -wp.y, -wp.z);
      const parts = [];
      obj.traverse((o) => {
        if (!o.isMesh) return;
        rel.multiplyMatrices(inv, o.matrixWorld);
        nm.getNormalMatrix(rel);
        let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
        if (!g.attributes.normal) g.computeVertexNormals();
        g.applyMatrix4(rel);
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const pos = g.attributes.position.array;
        const nor = g.attributes.normal.array;
        if (g.groups.length && mats.length > 1) {
          for (const gr of g.groups) {
            const m = mats[gr.materialIndex];
            parts.push({
              pos: pos.slice(gr.start * 3, (gr.start + gr.count) * 3),
              nor: nor.slice(gr.start * 3, (gr.start + gr.count) * 3),
              mat: cleanName(m.name),
              color: m.color ? m.color.clone() : new THREE.Color(1, 1, 1),
            });
          }
        } else {
          const m = mats[0];
          parts.push({
            pos: Float32Array.from(pos),
            nor: Float32Array.from(nor),
            mat: cleanName(m.name),
            color: m.color ? m.color.clone() : new THREE.Color(1, 1, 1),
          });
        }
      });
      if (!parts.length) continue;
      const box = new THREE.Box3();
      for (const p of parts) {
        for (let i = 0; i < p.pos.length; i += 3) box.expandByPoint(wp.set(p.pos[i], p.pos[i + 1], p.pos[i + 2]));
      }
      this.props[name] = { parts, box, height: box.max.y - box.min.y, origin };
    }
  }

  has(name) {
    return !!this.props[name];
  }

  // Single merged geometry for a prop (used for cones, windmill blades, clouds).
  geometry(name, colorFn) {
    const b = new Batcher(this);
    b.add(name, new THREE.Matrix4(), colorFn);
    return b.build();
  }
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

export function propMatrix(x, y, z, yaw, scale = 1, mirror = false, out = new THREE.Matrix4()) {
  _q.setFromAxisAngle(_up, yaw);
  _s.set(mirror ? -scale : scale, scale, scale);
  _p.set(x, y, z);
  return out.compose(_p, _q, _s);
}

export class Batcher {
  constructor(lib) {
    this.lib = lib;
    this.items = [];
    this.verts = 0;
  }

  add(name, matrix, colorFn) {
    const p = this.lib.props[name];
    if (!p) return false;
    const m = matrix.clone();
    for (const part of p.parts) {
      const c = colorFn ? colorFn(part) : part.color;
      this.items.push({ part, m, c });
      this.verts += part.pos.length / 3;
    }
    return true;
  }

  build() {
    if (!this.verts) return null;
    const pos = new Float32Array(this.verts * 3);
    const nor = new Float32Array(this.verts * 3);
    const col = new Float32Array(this.verts * 3);
    let o = 0;
    for (const { part, m, c } of this.items) {
      const e = m.elements;
      const det = e[0] * (e[5] * e[10] - e[9] * e[6]) - e[4] * (e[1] * e[10] - e[9] * e[2]) + e[8] * (e[1] * e[6] - e[5] * e[2]);
      const flip = det < 0;
      const P = part.pos;
      const N = part.nor;
      const triCount = P.length / 9;
      for (let t = 0; t < triCount; t++) {
        for (let k = 0; k < 3; k++) {
          // swap vertex 1 and 2 when mirrored to keep front faces outward
          const src = flip && k > 0 ? 3 - k : k;
          const si = t * 9 + src * 3;
          const x = P[si], y = P[si + 1], z = P[si + 2];
          pos[o] = e[0] * x + e[4] * y + e[8] * z + e[12];
          pos[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
          pos[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
          // with rotation * (uniform or mirrored) scale, M * n is parallel to the true normal
          const nx = N[si], ny = N[si + 1], nz = N[si + 2];
          const rx = e[0] * nx + e[4] * ny + e[8] * nz;
          const ry = e[1] * nx + e[5] * ny + e[9] * nz;
          const rz = e[2] * nx + e[6] * ny + e[10] * nz;
          const l = Math.hypot(rx, ry, rz) || 1;
          nor[o] = rx / l;
          nor[o + 1] = ry / l;
          nor[o + 2] = rz / l;
          col[o] = c.r;
          col[o + 1] = c.g;
          col[o + 2] = c.b;
          o += 3;
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.computeBoundingSphere();
    return g;
  }
}

// ---- biome coloring ----------------------------------------------------------------------

const colorCache = new Map();
function C(hex) {
  let c = colorCache.get(hex);
  if (!c) {
    c = new THREE.Color(hex);
    colorCache.set(hex, c);
  }
  return c;
}
const pick = (arr, r) => arr[Math.min(arr.length - 1, Math.floor(r * arr.length))];

export function biomeColorFn(propName, biome, r, r2 = 0.5) {
  return (part) => {
    switch (part.mat) {
      case 'Leaves':
        if (propName === 'Tree_Pine') return C(pick(biome.pine, r));
        if (propName === 'Bush' && biome.key === 'snow') return C(pick(biome.pine, r));
        return C(pick(biome.leaves, r));
      case 'Grass':
        return C(pick(biome.grass, r)).clone().multiplyScalar(0.82);
      case 'Petal':
        return C(pick(biome.petal, r2));
      case 'Rock':
        return C(biome.rock);
      default:
        return part.color;
    }
  };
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

const COLLIDE = {
  Tree_Pine: 0.32,
  Tree_Round: 0.34,
  Tree_Tall: 0.3,
  Rock_A: 0.55,
  Rock_B: 0.6,
};

// Scatter props over a terrain chunk. Returns { geometry, colliders, windmills }
export function scatterChunk(world, cx, cz) {
  const { terrain, lib } = world;
  const S = TERRAIN.chunkSize;
  const x0 = cx * S;
  const z0 = cz * S;
  const rng = mulberry32(hashInts(cx, cz, world.seed));
  const batch = new Batcher(lib);
  const colliders = [];
  const breakables = [];
  const windmills = [];
  const exclusions = [];
  const hw = ROAD.halfWidth;
  const wl = TERRAIN.waterLevel;
  const bi = {};
  const m = new THREE.Matrix4();

  const chunkBiome = BIOMES[terrain.biomeIndex(x0 + S / 2, z0 + S / 2)];
  const q = {};

  const placeLandmark = (name, dMin, dMax, radius) => {
    for (let tries = 0; tries < 6; tries++) {
      const x = x0 + 6 + rng() * (S - 12);
      const z = z0 + 6 + rng() * (S - 12);
      const h = terrain.height(x, z);
      const d = terrain._d;
      if (d < dMin || d > dMax || h < wl + 1.5) continue;
      if (terrain.rooms.near(x, z, 16 + radius)) continue;
      // flat enough?
      const s1 = Math.abs(terrain.height(x + radius, z) - h) + Math.abs(terrain.height(x, z + radius) - h);
      if (s1 > radius * 0.7) continue;
      world.road.query(x, z, q);
      const yaw = Math.atan2(q.px - x, q.pz - z);
      return { x, z, h, yaw };
    }
    return null;
  };

  // landmarks first
  if (lib.has('House') && rng() < chunkBiome.house) {
    const s = placeLandmark('House', 13, 60, 3);
    if (s) {
      batch.add('House', propMatrix(s.x, s.h - 0.25, s.z, s.yaw + (rng() - 0.5) * 0.4, 1), null);
      colliders.push({ x: s.x, z: s.z, r: 2.4 });
      exclusions.push({ x: s.x, z: s.z, r: 5 });
    }
  }
  if (lib.has('Windmill_Base') && rng() < chunkBiome.windmill) {
    const s = placeLandmark('Windmill_Base', 28, 110, 2.5);
    if (s) {
      const yaw = s.yaw + (rng() - 0.5) * 0.6;
      batch.add('Windmill_Base', propMatrix(s.x, s.h - 0.25, s.z, yaw, 1), null);
      colliders.push({ x: s.x, z: s.z, r: 1.7 });
      exclusions.push({ x: s.x, z: s.z, r: 5 });
      windmills.push({ x: s.x, y: s.h - 0.25, z: s.z, yaw, speed: 0.5 + rng() * 0.5 });
    }
  }

  // trees, bushes, rocks on a jittered grid
  const G = 8;
  const cs = S / G;
  for (let gz = 0; gz < G; gz++) {
    for (let gx = 0; gx < G; gx++) {
      const x = x0 + (gx + rng()) * cs;
      const z = z0 + (gz + rng()) * cs;
      const r1 = rng();
      const r2 = rng();
      const r3 = rng();
      const r4 = rng();
      const h = terrain.height(x, z);
      const d = terrain._d;
      if (d < hw + 4.6 || h < wl + 0.9) continue;
      if (terrain.rooms.near(x, z, 14)) continue; // nothing pokes through the walls of a toy room
      let blocked = false;
      for (const e of exclusions) if ((e.x - x) ** 2 + (e.z - z) ** 2 < e.r * e.r) blocked = true;
      if (blocked) continue;
      terrain.biomeAt(x, z, bi);
      const biome = BIOMES[r4 < bi.w ? bi.b : bi.a];
      const f = terrain.forest(x, z);
      const p = biome.density * (0.1 + 0.9 * f * f);
      if (r1 > p) continue;
      const name = weightedPick(biome.props, r2);
      if (!lib.has(name)) continue;
      const isRock = name.startsWith('Rock');
      const scale = isRock ? 0.6 + r3 * 0.9 : 0.75 + r3 * 0.55;
      const cr = COLLIDE[name];
      if (cr && name.startsWith('Tree_')) {
        breakables.push({ kind: 'tree', name, x, y: h - 0.15, z, yaw: r2 * 40, scale, r: cr * scale, colorFn: biomeColorFn(name, biome, r3, r1) });
      } else {
        propMatrix(x, h - 0.15, z, r2 * 40, scale, false, m);
        batch.add(name, m, biomeColorFn(name, biome, r3, r1));
        if (cr) colliders.push({ x, z, r: cr * scale });
      }
    }
  }

  // ground cover
  const covers = 30;
  for (let k = 0; k < covers; k++) {
    const x = x0 + rng() * S;
    const z = z0 + rng() * S;
    const r1 = rng();
    const r2 = rng();
    const r3 = rng();
    const h = terrain.height(x, z);
    const d = terrain._d;
    if (d < hw + ROAD.shoulder + 0.6 || h < wl + 0.5) continue;
    if (terrain.rooms.near(x, z, 3)) continue;
    terrain.biomeAt(x, z, bi);
    const biome = BIOMES[r3 < bi.w ? bi.b : bi.a];
    const flowerChance = biome.flowers * 0.32;
    if (r1 < flowerChance && lib.has('Flowers')) {
      const n = 1 + Math.floor(r2 * 3);
      const petalR = rng();
      for (let c = 0; c < n; c++) {
        const fx = x + (rng() - 0.5) * 2.2;
        const fz = z + (rng() - 0.5) * 2.2;
        const fh = terrain.height(fx, fz);
        batch.add('Flowers', propMatrix(fx, fh - 0.05, fz, rng() * 6.28, 0.9 + rng() * 0.5), biomeColorFn('Flowers', biome, r2, petalR));
      }
    } else if (biome.key !== 'snow' && lib.has('Grass_Tuft')) {
      batch.add('Grass_Tuft', propMatrix(x, h - 0.05, z, r2 * 6.28, 0.8 + r3 * 0.7), biomeColorFn('Grass_Tuft', biome, r2));
    }
  }

  // giant toys on the floor of a toy room
  const toys = scatterToys(world, cx, cz);
  if (toys) {
    colliders.push(...toys.colliders);
    breakables.push(...toys.breakables);
  }

  return { geometry: batch.build(), extraGeometry: toys ? toys.geometry : null, colliders, breakables, windmills };
}
