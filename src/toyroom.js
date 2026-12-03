// Toy Room: a giant kid's bedroom on the endless road. The road drives in through the open front
// door of a huge house, turns into an orange toy-car track across the floorboards (with loops,
// jumps and tire boosters when "loops & jumps" is on), and leaves through a door at the far end.
// The car is a tiny toy here: blocks, crayons and balls are bigger than it is, the bed is a cliff.
//
// Everything is in world meters. A room fills the toy room's biome band in z exactly (crisp walls,
// no blending), and its side walls sit a fixed margin outside the road's widest swing.

import * as THREE from 'three';
import { ROAD, TERRAIN, BIOMES, BIOME_LENGTH } from './config.js';
import { Shapes } from './shapes.js';
import { mulberry32, hashInts, smoothstep, clamp } from './noise.js';

export const TOY_KEY = 'toyroom';
export const TOY_INDEX = BIOMES.findIndex((b) => b.key === TOY_KEY);

// ---- biome bands ------------------------------------------------------------------------------
// Biomes follow each other along z. Each has its own length (default BIOME_LENGTH).

export const BAND_SHIFT = 300;
const NB = BIOMES.length;
const LENS = BIOMES.map((b) => b.length || BIOME_LENGTH);
const STARTS = [];
let CYCLE = 0;
for (const l of LENS) {
  STARTS.push(CYCLE);
  CYCLE += l;
}

// t = z + BAND_SHIFT (plus noise). out: { i: biome index, k: cycle, f: 0..1 through the band }
export function bandAt(t, out = {}) {
  const k = Math.floor(t / CYCLE);
  const r = t - k * CYCLE;
  let i = NB - 1;
  for (let j = 1; j < NB; j++) {
    if (r < STARTS[j]) {
      i = j - 1;
      break;
    }
  }
  out.i = i;
  out.k = k;
  out.f = (r - STARTS[i]) / LENS[i];
  return out;
}

export const ROOM = {
  margin: 120, // side walls this far outside the road's widest swing
  height: 165, // floor to ceiling (a real room is ~2.5 m: the car is a ~3 cm toy)
  wall: 4, // wall thickness
  flat: 220, // the land flattens toward the floor this far outside the end walls
  doorW: 62,
  doorH: 128,
  lipH: 0.24, // toy track side rails
  lipW: 0.16,
};

const C = (h) => new THREE.Color(h);
const COL = {
  orange: C('#FF6B1F'),
  orange2: C('#F25C14'),
  orange3: C('#D95010'),
  blue: C('#2F6FE0'),
  blueDark: C('#2457B8'),
  wall: C('#8FC3EA'),
  cloud: C('#FBFDFF'),
  trim: C('#F7F2E8'),
  trimShade: C('#E6DFD2'),
  ceiling: C('#F6F0E5'),
  siding: C('#9EC4E4'),
  siding2: C('#91B8DA'),
  found: C('#A39A8C'),
  roof: C('#B4523C'),
  roof2: C('#A2462F'),
  wood: C('#C98F55'),
  woodDark: C('#9C6838'),
  woodLight: C('#E3B67F'),
  blockWood: C('#EBCB96'),
  white: C('#F7F5F0'),
  ink: C('#2B2A33'),
  pane: C('#5F84B0'),
  gold: C('#E8B64A'),
  red: C('#D9443B'),
  yellow: C('#F2B233'),
  green: C('#3E9E4F'),
  purple: C('#9A4FC2'),
  sky: C('#9ED3F2'),
  pages: C('#F3EAD6'),
  fur: C('#B97A48'),
  furLight: C('#E7C79C'),
};
const TOY_COLS = ['#D9443B', '#2F63C9', '#3E9E4F', '#F2B233', '#9A4FC2', '#F27C2E', '#E85D9A', '#2BB3B1'].map(C);
const BOOK_COLS = ['#C8473F', '#3F6FB5', '#4F9A5A', '#E9A93B', '#7A4FA8', '#2E8C8C', '#D9663A', '#30405F', '#B23A62'].map(C);
const RUG = ['#C8473F', '#F4E3C1', '#3F6FB5', '#F2B33D', '#F4E3C1', '#5FA052', '#E07A4F', '#F4E3C1'].map(C);
const WOOD = ['#D9A46A', '#CE985E', '#E2B07A', '#C78F57', '#D49F65', '#DDAA70'].map(C);

// ---- rooms ------------------------------------------------------------------------------------

export class ToyRooms {
  constructor(road, seed, rawLow) {
    this.road = road;
    this.seed = seed;
    this.rawLow = rawLow;
    this.rooms = new Map();
    this.F = 0;
    this.enabled = TOY_INDEX >= 0;
  }

  // the room nearest to z (rooms repeat every biome cycle)
  idx(z) {
    return Math.round((z + BAND_SHIFT - STARTS[TOY_INDEX] - LENS[TOY_INDEX] / 2) / CYCLE);
  }

  zA(k) {
    return k * CYCLE + STARTS[TOY_INDEX] - BAND_SHIFT;
  }

  span(k) {
    const a = this.zA(k);
    return [a, a + LENS[TOY_INDEX]];
  }

  // how much the land flattens toward the room floor at z (0..1); sets this.F to the floor height
  flat(z) {
    if (!this.enabled) return 0;
    const k = this.idx(z);
    const zA = this.zA(k);
    const zB = zA + LENS[TOY_INDEX];
    const d = z < zA ? zA - z : z > zB ? z - zB : 0;
    if (d >= ROOM.flat) return 0;
    this.F = this.get(k).F;
    return 1 - smoothstep(0, ROOM.flat, d);
  }

  // true when z is between a room's end walls (the road there is toy track)
  trackAt(z) {
    if (!this.enabled) return false;
    const zA = this.zA(this.idx(z));
    return z >= zA && z <= zA + LENS[TOY_INDEX];
  }

  get(k) {
    let r = this.rooms.get(k);
    if (!r) {
      r = this._build(k);
      this.rooms.set(k, r);
    }
    return r;
  }

  // the room whose box (grown by pad) holds the point, or null
  near(x, z, pad = 0) {
    if (!this.enabled) return null;
    const k = this.idx(z);
    const zA = this.zA(k);
    if (z < zA - pad || z > zA + LENS[TOY_INDEX] + pad) return null;
    const r = this.get(k);
    return x >= r.xL - pad && x <= r.xR + pad ? r : null;
  }

  // 0 outdoors .. 1 well inside a room (lighting, fog, weather)
  indoor(x, z) {
    const r = this.near(x, z, 0);
    if (!r) return 0;
    const d = Math.min(z - r.zA, r.zB - z, x - r.xL, r.xR - x);
    return smoothstep(0, 60, d);
  }

  _build(k) {
    const road = this.road;
    const zA = this.zA(k);
    const zB = zA + LENS[TOY_INDEX];
    road.extendTo(zB + 120);
    const i0 = road.indexAtZ(zA - 30);
    const i1 = road.indexAtZ(zB + 30);
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = i0; i <= i1; i++) {
      if (road.x[i] < minX) minX = road.x[i];
      if (road.x[i] > maxX) maxX = road.x[i];
    }
    const doorAt = (z) => {
      const i = road.indexAtZ(z);
      const dz = road.z[i + 1] - road.z[i];
      const t = dz > 1e-6 ? clamp((z - road.z[i]) / dz, 0, 1) : 0;
      return { x: road.x[i] + (road.x[i + 1] - road.x[i]) * t, i: i + t, h: road.h[i] };
    };
    const doorA = doorAt(zA);
    const doorB = doorAt(zB);
    const F = clamp((this.rawLow(doorA.x, zA) + this.rawLow(doorB.x, zB)) / 2, TERRAIN.waterLevel + 6, 14);
    const seed = hashInts(k, 4242, this.seed);
    const rng = mulberry32(seed);
    const xL = minX - ROOM.margin;
    const xR = maxX + ROOM.margin;
    // braided rug somewhere the track crosses it
    const rz = zA + LENS[TOY_INDEX] * (0.42 + rng() * 0.16);
    const ri = road.indexAtZ(rz);
    const room = {
      k, zA, zB, xL, xR, F, H: ROOM.height, doorA, doorB, seed,
      rug: { x: road.x[ri] + (rng() - 0.5) * 30, z: rz, rx: 95 + rng() * 25, rz: 140 + rng() * 30 },
      bedLeft: rng() < 0.5,
      furniture: [], // world rects { x0, x1, z0, z1 } the toys keep clear of
    };
    planLayout(room, rng);
    planStunts(room, road, this.seed);
    return room;
  }
}

// ---- floor colors -------------------------------------------------------------------------------

export function floorColor(room, x, z, r, out) {
  const g = room.rug;
  const ex = (x - g.x) / g.rx;
  const ez = (z - g.z) / g.rz;
  const e = Math.sqrt(ex * ex + ez * ez);
  if (e < 1) {
    const ring = Math.floor(e * 15);
    out.copy(RUG[ring % RUG.length]);
    if (ring >= 14) out.multiplyScalar(0.82);
    return out.multiplyScalar(0.96 + r * 0.06);
  }
  // floorboards along z, 6 m wide (two terrain cells), boards end at staggered joints
  const p = Math.floor(x / 6);
  const h = hashInts(p, 77, room.seed);
  const seg = Math.floor((z + (h % 113)) / 92);
  out.copy(WOOD[hashInts(p, seg, room.seed + 5) % WOOD.length]);
  return out.multiplyScalar(0.97 + r * 0.05);
}

// welcome mat outside the front door (the land just before the room)
export function doormatColor(rooms, x, z, out) {
  if (!rooms.enabled) return false;
  const k = rooms.idx(z);
  const zA = rooms.zA(k);
  if (z > zA - ROOM.wall - 3 || z < zA - ROOM.wall - 44) return false;
  const room = rooms.get(k);
  const dx = Math.abs(x - room.doorA.x);
  if (dx > 36) return false;
  const edge = dx > 31 || z < zA - ROOM.wall - 39 || z > zA - ROOM.wall - 8;
  out.set(edge ? '#7A4A2E' : '#B9874F');
  return true;
}

// ---- layout (pure data, so toys and colliders agree with the meshes) ------------------------------

function planLayout(room, rng) {
  const L = room.zB - room.zA;
  const bedWall = room.bedLeft ? 'left' : 'right';
  const winWall = room.bedLeft ? 'right' : 'left';
  const j = () => (rng() - 0.5) * 30;
  room.layout = {
    bedWall,
    winWall,
    bed: { u: L * 0.2 + j(), len: 132, depth: 66 },
    nightstand: null,
    bookshelf: { u: L * 0.56 + j(), len: 56, depth: 22 },
    shelf: { u: L * 0.8 + j(), len: 64 },
    chest: { u: L * 0.12 + j() * 0.5, len: 56, depth: 33 },
    windows: [L * 0.36 + j() * 0.5, L * 0.6 + j() * 0.5],
    dresser: { u: L * 0.8 + j() * 0.5, len: 72, depth: 36 },
  };
  const lay = room.layout;
  lay.nightstand = { u: lay.bed.u - 38, len: 30, depth: 28 };
  const rect = (wall, u, len, depth) => {
    const pad = 4;
    if (wall === 'left') room.furniture.push({ x0: room.xL, x1: room.xL + depth + pad, z0: room.zA + u - pad, z1: room.zA + u + len + pad });
    else room.furniture.push({ x0: room.xR - depth - pad, x1: room.xR, z0: room.zA + u - pad, z1: room.zA + u + len + pad });
  };
  rect(bedWall, lay.bed.u - 6, lay.bed.len + 12, lay.bed.depth);
  rect(bedWall, lay.nightstand.u, lay.nightstand.len, lay.nightstand.depth);
  rect(bedWall, lay.bookshelf.u, lay.bookshelf.len, lay.bookshelf.depth);
  rect(winWall, lay.chest.u, lay.chest.len, lay.chest.depth);
  rect(winWall, lay.dresser.u, lay.dresser.len, lay.dresser.depth);
}

function inFurniture(room, x, z, pad) {
  for (const f of room.furniture) if (x > f.x0 - pad && x < f.x1 + pad && z > f.z0 - pad && z < f.z1 + pad) return true;
  return false;
}

// ---- stunts: loops, jumps and tire boosters along the toy track ----------------------------------

const LOOP = { R: 6.4, k: 0.3 * 6.4, latIn: 1.7, latOut: -1.7, half: 1.65 };

function planStunts(room, road, seed) {
  const rng = mulberry32(hashInts(room.k, 9191, seed));
  const iA = road.indexAtZ(room.zA + 80);
  const iB = road.indexAtZ(room.zB - 80);
  const maxK = (a, b) => {
    let m = 0;
    for (let i = Math.max(0, a); i <= b; i++) m = Math.max(m, Math.abs(road.k[i]));
    return m;
  };
  const used = [];
  const free = (a, b) => used.every(([u0, u1]) => b < u0 - 26 || a > u1 + 26);
  const loops = [];
  const ramps = [];
  // loops want a long, nearly straight stretch: booster run-up + the loop's footprint
  for (const lim of [1 / 90, 1 / 55, 1 / 34]) {
    for (let i = iA + 14; i < iB - 20 && loops.length < 2; i += 2) {
      if (maxK(i - 15, i + 12) > lim || !free(i - 15, i + 12)) continue;
      loops.push(i);
      used.push([i - 15, i + 12]);
    }
    if (loops.length >= 2) break;
  }
  // jumps: a kicker with room to land after it
  for (const lim of [1 / 70, 1 / 45, 1 / 30]) {
    for (let i = iA + 12; i < iB - 26 && ramps.length < 3; i += 2) {
      if (maxK(i - 12, i + 24) > lim || !free(i - 12, i + 24)) continue;
      ramps.push(i);
      used.push([i - 12, i + 24]);
    }
    if (ramps.length >= 2) break;
  }
  road.toyLoops = road.toyLoops || [];
  road.toyBoosters = road.toyBoosters || [];
  const clearAround = (a, b) => {
    road.screws = road.screws.filter((s) => s.i < a || s.i > b);
    road.cones = road.cones.filter((c) => c.i < a || c.i > b);
    road.signs = road.signs.filter((s) => s.i < a || s.i > b);
  };
  for (const i of loops) {
    const lp = { i, R: LOOP.R, k: LOOP.k, latIn: LOOP.latIn, latOut: LOOP.latOut, D: 2 * Math.PI * LOOP.k };
    lp.path = buildLoopPath(road, room.F, lp);
    lp.base = road.pointAt(i + lp.D / 2 / ROAD.step, {});
    lp.base.y = room.F;
    // the ride camera sits off to the side so the whole loop (and the car inside it) is in view
    const b = lp.base;
    const camAt = (side) => {
      const o = side * 18;
      return new THREE.Vector3(b.x + Math.cos(b.h) * o - Math.sin(b.h) * 3, room.F + 6.4, b.z - Math.sin(b.h) * o - Math.cos(b.h) * 3);
    };
    const camOk = (v) => v.x > room.xL + 6 && v.x < room.xR - 6 && !inFurniture(room, v.x, v.z, 3) && road.distance(v.x, v.z, 30) > 9;
    const side = rng() < 0.5 ? 1 : -1;
    lp.cam = camAt(side);
    if (!camOk(lp.cam) && camOk(camAt(-side))) lp.cam = camAt(-side);
    road.toyLoops.push(lp);
    road.toyBoosters.push({ i: i - 11 });
    clearAround(i - 16, i + 13);
  }
  for (const i of ramps) {
    const r = { i, lat: 0, hw: ROAD.halfWidth, len: 7.5, h: 2.2 + rng() * 0.5, pow: 1.6, toy: true };
    let at = road.ramps.length;
    while (at > 0 && road.ramps[at - 1].i > i) at--;
    road.ramps.splice(at, 0, r);
    road.toyBoosters.push({ i: i - 9 });
    clearAround(i - 12, i + 20);
  }
  road.toyBoosters.sort((a, b) => a.i - b.i);
  room.stunts = { loops, ramps };
}

// Sample a loop: up, over (shifting one lane sideways so it clears itself) and back down.
// Built along the road's own curve, so the exit always lands back on the track.
function buildLoopPath(road, F, lp) {
  const M = 160;
  const pos = [];
  const up = [];
  const fwd = [];
  const left = [];
  const quat = [];
  const s = [];
  const th = [];
  const p = {};
  const mat = new THREE.Matrix4();
  for (let j = 0; j <= M; j++) {
    const t = (j / M) * Math.PI * 2;
    const a = lp.R * Math.sin(t) + lp.k * t;
    const y = lp.R * (1 - Math.cos(t));
    const f = j / M;
    const lat = lp.latIn + (lp.latOut - lp.latIn) * f * f * (3 - 2 * f);
    road.pointAt(lp.i + a / ROAD.step, p);
    const c = Math.cos(p.h);
    const sn = Math.sin(p.h);
    pos.push(new THREE.Vector3(p.x + c * lat, F + ROAD.lift + 0.05 + y, p.z - sn * lat));
    // inward normal of the loop (in the plane of the road heading and up)
    const na = -lp.R * Math.sin(t);
    const ny = lp.R * Math.cos(t) + lp.k;
    const nl = Math.hypot(na, ny);
    up.push(new THREE.Vector3((sn * na) / nl, ny / nl, (c * na) / nl));
    th.push(t);
  }
  let acc = 0;
  for (let j = 0; j <= M; j++) {
    const f = new THREE.Vector3().subVectors(pos[Math.min(M, j + 1)], pos[Math.max(0, j - 1)]).normalize();
    const u = up[j];
    u.addScaledVector(f, -u.dot(f)).normalize();
    const l = new THREE.Vector3().crossVectors(u, f);
    fwd.push(f);
    left.push(l);
    quat.push(new THREE.Quaternion().setFromRotationMatrix(mat.makeBasis(l, u, f)));
    if (j > 0) acc += pos[j].distanceTo(pos[j - 1]);
    s.push(acc);
  }
  return { M, pos, up, fwd, left, quat, s, th, total: acc };
}

// ---- loop ride (the car follows the loop on rails) -----------------------------------------------

const _l = new THREE.Vector3();
const _f = new THREE.Vector3();

export function startLoop(car, lp, lateral) {
  car.loopRide = { lp, s: 0, j: 0, v0: clamp(car.speed, 21, 34), lat0: clamp(lateral, -ROAD.halfWidth, ROAD.halfWidth) };
  car.pose = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
  car.drifting = false;
  car.braking = false;
  car.burnout = false;
  car.offroad = false;
  car.airborne = true;
  car.trick = null;
  car.tricks = 0;
  car.jumpAir = false;
  car.charge = 0;
}

// advance the ride; returns true when the car is back on the track
export function stepLoop(car, road, dt) {
  const R = car.loopRide;
  const lp = R.lp;
  const P = lp.path;
  const h = Math.max(0, car.y - P.pos[0].y);
  const v = Math.sqrt(Math.max(R.v0 * R.v0 - 2 * 11 * h, 120));
  R.s += v * dt;
  if (R.s >= P.total) {
    endLoop(car, road);
    return true;
  }
  while (R.j < P.M - 1 && P.s[R.j + 1] < R.s) R.j++;
  const j = R.j;
  const t = clamp((R.s - P.s[j]) / Math.max(1e-6, P.s[j + 1] - P.s[j]), 0, 1);
  const pose = car.pose;
  pose.p.lerpVectors(P.pos[j], P.pos[j + 1], t);
  const blend = (R.lat0 - lp.latIn) * (1 - smoothstep(0, 0.13, R.s / P.total));
  pose.p.addScaledVector(_l.lerpVectors(P.left[j], P.left[j + 1], t), blend);
  pose.q.slerpQuaternions(P.quat[j], P.quat[j + 1], t);
  _f.lerpVectors(P.fwd[j], P.fwd[j + 1], t);
  car.x = pose.p.x;
  car.y = pose.p.y;
  car.z = pose.p.z;
  if (Math.abs(_f.x) + Math.abs(_f.z) > 1e-3) car.yaw = Math.atan2(_f.x, _f.z);
  car.speed = v;
  car.vF = v;
  car.vx = _f.x * v;
  car.vz = _f.z * v;
  return false;
}

export function endLoop(car, road) {
  const R = car.loopRide;
  if (!R) return;
  const lp = R.lp;
  const p = road.pointAt(lp.i + lp.D / ROAD.step, {});
  const v = R.v0;
  car.x = p.x + Math.cos(p.h) * lp.latOut;
  car.z = p.z - Math.sin(p.h) * lp.latOut;
  car.yaw = p.h;
  car.vx = Math.sin(p.h) * v;
  car.vz = Math.cos(p.h) * v;
  car.speed = v;
  car.vF = v;
  car.w = 0;
  car.y = lp.path.pos[lp.path.M].y - 0.05;
  car.lastG = car.y;
  car.vy = 0;
  car.vyG = 0;
  car.airborne = false;
  car.phiPrev = p.h;
  car.phiDot = 0;
  car.loopRide = null;
  car.pose = null;
}

// ---- small geometry helpers -------------------------------------------------------------------------

// outward-wound ellipsoid (works with single-sided materials)
function ellipsoid(sh, cx, cy, cz, rx, ry, rz, lon, lat, color, yaw = 0) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const fn = typeof color === 'function' ? color : () => color;
  const P = (i, j) => {
    const t = (i / lon) * Math.PI * 2;
    const ph = (j / lat) * Math.PI;
    const lx = Math.sin(ph) * Math.cos(t) * rx;
    const ly = -Math.cos(ph) * ry;
    const lz = Math.sin(ph) * Math.sin(t) * rz;
    return [cx + lx * c + lz * s, cy + ly, cz - lx * s + lz * c];
  };
  for (let j = 0; j < lat; j++) {
    for (let i = 0; i < lon; i++) {
      const col = fn(i, j);
      const a = P(i, j);
      const b = P(i + 1, j);
      const d = P(i, j + 1);
      const e = P(i + 1, j + 1);
      if (j > 0) sh.triOut(a, b, e, cx, cy, cz, col);
      if (j < lat - 1) sh.triOut(a, e, d, cx, cy, cz, col);
    }
  }
}

// a body-local point -> world, for toys built around (x, y0, z) turned by yaw
function local(x, y0, z, yaw) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return (lx, ly, lz) => [x + lx * c + lz * s, y0 + ly, z - lx * s + lz * c];
}

// horizontal cone (crayon tips) pointing along yaw
function coneH(sh, x, y, z, r, len, yaw, sides, color) {
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const tip = [x + fx * len, y, z + fz * len];
  const ref = [x + fx * len * 0.3, y, z + fz * len * 0.3];
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2;
    const a1 = ((i + 1) / sides) * Math.PI * 2;
    const p0 = [x + rx * Math.cos(a0) * r, y + Math.sin(a0) * r, z + rz * Math.cos(a0) * r];
    const p1 = [x + rx * Math.cos(a1) * r, y + Math.sin(a1) * r, z + rz * Math.cos(a1) * r];
    sh.triOut(p0, p1, tip, ref[0], ref[1], ref[2], color);
  }
}

// 5x5 pixel letters for the alphabet blocks and the toy chest
const FONT = {
  A: ['.###.', '#...#', '#####', '#...#', '#...#'], B: ['####.', '#...#', '####.', '#...#', '####.'],
  C: ['.####', '#....', '#....', '#....', '.####'], D: ['####.', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '####.', '#....', '#####'], F: ['#####', '#....', '####.', '#....', '#....'],
  G: ['.####', '#....', '#..##', '#...#', '.###.'], H: ['#...#', '#...#', '#####', '#...#', '#...#'],
  I: ['#####', '..#..', '..#..', '..#..', '#####'], J: ['..###', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '###..', '#..#.', '#...#'], L: ['#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#...#', '#...#'], N: ['#...#', '##..#', '#.#.#', '#..##', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '.###.'], P: ['####.', '#...#', '####.', '#....', '#....'],
  Q: ['.###.', '#...#', '#.#.#', '#..#.', '.##.#'], R: ['####.', '#...#', '####.', '#..#.', '#...#'],
  S: ['.####', '#....', '.###.', '....#', '####.'], T: ['#####', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '.###.'], V: ['#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#.#.#', '##.##', '#...#'], X: ['#...#', '.#.#.', '..#..', '.#.#.', '#...#'],
  Y: ['#...#', '.#.#.', '..#..', '..#..', '..#..'], Z: ['#####', '...#.', '..#..', '.#...', '#####'],
};
const LETTERS = Object.keys(FONT);

// calls quad(u0, u1, v0, v1) for each run of pixels; letter centered on (0,0), pixel size px
function letterRuns(ch, px, quad) {
  const g = FONT[ch];
  if (!g) return;
  for (let r = 0; r < 5; r++) {
    const row = g[r];
    let c = 0;
    while (c < 5) {
      if (row[c] !== '#') {
        c++;
        continue;
      }
      let e = c;
      while (e + 1 < 5 && row[e + 1] === '#') e++;
      const v1 = 2.5 * px - r * px;
      quad(-2.5 * px + c * px, -2.5 * px + (e + 1) * px, v1 - px, v1);
      c = e + 1;
    }
  }
}

// ---- toys (outward wound, single-sided) -----------------------------------------------------------

// wooden alphabet block: a colored frame and letter on every visible face
function toyBlock(sh, x, y0, z, s, yaw, seed) {
  const h = s / 2;
  const cy = y0 + h;
  sh.box(x, cy, z, h, h, h, yaw, COL.blockWood);
  const c = Math.cos(yaw);
  const sn = Math.sin(yaw);
  const X = [c, 0, -sn];
  const Y = [0, 1, 0];
  const Z = [sn, 0, c];
  const neg = (v) => [-v[0], -v[1], -v[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const faces = [[Z, Y], [neg(Z), Y], [X, Y], [neg(X), Y], [Y, Z]];
  const off = h + s * 0.012;
  faces.forEach(([n, upv], fi) => {
    const rt = cross(upv, n); // the viewer's right when facing this side
    const col = TOY_COLS[(seed + fi * 3) % TOY_COLS.length];
    const P = (u, v) => [x + n[0] * off + rt[0] * u + upv[0] * v, cy + n[1] * off + rt[1] * u + upv[1] * v, z + n[2] * off + rt[2] * u + upv[2] * v];
    const q = (u0, u1, v0, v1) => sh.quadOut(P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1), x, cy, z, col);
    const a = s * 0.41;
    const t = s * 0.065;
    q(-a, a, a - t, a);
    q(-a, a, -a, -a + t);
    q(-a, -a + t, -a + t, a - t);
    q(a - t, a, -a + t, a - t);
    letterRuns(LETTERS[(seed * 7 + fi * 5) % LETTERS.length], s * 0.1, q);
  });
}

function toyBrick(sh, x, y0, z, nx, nz, yaw, col) {
  const u = 1.15;
  const hx = (nx * u) / 2;
  const hz = (nz * u) / 2;
  const hy = 0.7;
  sh.box(x, y0 + hy, z, hx, hy, hz, yaw, col);
  const L = local(x, y0, z, yaw);
  const top = col.clone().multiplyScalar(1.06);
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nz; j++) {
      const p = L(-hx + u / 2 + i * u, 0, -hz + u / 2 + j * u);
      sh.cyl(p[0], y0 + hy * 2, p[2], 0.36, 0.3, 8, col, top);
    }
  }
}

function toyCrayon(sh, x, z, y0, len, r, yaw, col) {
  const y = y0 + r;
  sh.cylH(x, y, z, r, len, yaw, 8, col);
  const paper = col.clone().lerp(COL.white, 0.25).multiplyScalar(0.92);
  sh.cylH(x - Math.sin(yaw) * len * 0.06, y, z - Math.cos(yaw) * len * 0.06, r * 1.07, len * 0.66, yaw, 8, paper);
  coneH(sh, x + Math.sin(yaw) * len * 0.5, y, z + Math.cos(yaw) * len * 0.5, r * 0.98, len * 0.16, yaw, 8, col);
}

function toyBall(sh, x, y0, z, r, rng) {
  const a = TOY_COLS[Math.floor(rng() * TOY_COLS.length)];
  const b = rng() < 0.5 ? COL.white : TOY_COLS[Math.floor(rng() * TOY_COLS.length)];
  const c = TOY_COLS[Math.floor(rng() * TOY_COLS.length)];
  const beach = rng() < 0.6;
  ellipsoid(sh, x, y0 + r, z, r, r, r, 12, 8, (i, j) => {
    if (beach) return j === 0 || j === 7 ? COL.white : [a, b, c][Math.floor(i / 2) % 3];
    return j === 3 || j === 4 ? b : a;
  }, rng() * 6);
}

function toyBooks(sh, x, y0, z, yaw, rng, n) {
  let y = y0;
  for (let k = 0; k < n; k++) {
    const w = 5 + rng() * 2.2;
    const d = 6.6 + rng() * 2.4;
    const t = 0.55 + rng() * 0.45;
    const cover = BOOK_COLS[Math.floor(rng() * BOOK_COLS.length)];
    sh.box(x + (rng() - 0.5) * 0.8, y + t / 2, z + (rng() - 0.5) * 0.8, w / 2, t / 2, d / 2, yaw + (rng() - 0.5) * 0.5, { side: COL.pages, top: cover, left: cover });
    y += t;
  }
}

function toyDie(sh, x, y0, z, s, yaw) {
  const h = s / 2;
  const cy = y0 + h;
  sh.box(x, cy, z, h, h, h, yaw, COL.white);
  const c = Math.cos(yaw);
  const sn = Math.sin(yaw);
  const X = [c, 0, -sn];
  const Y = [0, 1, 0];
  const Z = [sn, 0, c];
  const faces = [
    [Y, X, Z, [[0, 0]]],
    [Z, X, Y, [[-1, -1], [1, 1]]],
    [X, Z, Y, [[-1, -1], [0, 0], [1, 1]]],
    [[-X[0], 0, -X[2]], Z, Y, [[-1, -1], [1, 1], [-1, 1], [1, -1]]],
    [[-Z[0], 0, -Z[2]], X, Y, [[-1, -1], [1, 1], [-1, 1], [1, -1], [0, 0]]],
  ];
  const off = h + s * 0.012;
  const g = s * 0.26;
  const p = s * 0.075;
  for (const [n, ru, rv, pips] of faces) {
    for (const [a, b] of pips) {
      const P = (u, v) => [x + n[0] * off + ru[0] * (a * g + u) + rv[0] * (b * g + v), cy + n[1] * off + rv[1] * (b * g + v), z + n[2] * off + ru[2] * (a * g + u) + rv[2] * (b * g + v)];
      sh.quadOut(P(-p, -p), P(p, -p), P(p, p), P(-p, p), x, cy, z, pips.length === 1 ? COL.red : COL.ink);
    }
  }
}

function toyStacker(sh, x, y0, z, s) {
  sh.cyl(x, y0, z, 2.3 * s, 0.7 * s, 12, COL.wood, COL.woodLight);
  sh.cyl(x, y0 + 0.7 * s, z, 0.3 * s, 5.6 * s, 8, COL.woodLight);
  const cols = [COL.red, C('#F27C2E'), COL.yellow, COL.green, C('#2F63C9')];
  let y = y0 + 0.7 * s;
  for (let k = 0; k < 5; k++) {
    const r = (2.05 - k * 0.24) * s;
    sh.cyl(x, y, z, r * 0.84, 0.42 * s, 12, cols[k], cols[k], r);
    sh.cyl(x, y + 0.42 * s, z, r, 0.42 * s, 12, cols[k], cols[k], r * 0.84);
    y += 0.84 * s;
  }
  ellipsoid(sh, x, y + 0.6 * s, z, 0.75 * s, 0.7 * s, 0.75 * s, 10, 6, COL.red);
}

function toyTop(sh, x, y0, z, s, rng) {
  const a = TOY_COLS[Math.floor(rng() * TOY_COLS.length)];
  const b = TOY_COLS[Math.floor(rng() * TOY_COLS.length)];
  sh.cyl(x, y0, z, 0.05, 1.3 * s, 12, a, a, 1.6 * s);
  sh.cyl(x, y0 + 1.3 * s, z, 1.6 * s, 0.5 * s, 12, b, b, 1.15 * s);
  sh.cyl(x, y0 + 1.8 * s, z, 0.26 * s, 1.1 * s, 8, COL.woodLight);
}

function toyRocket(sh, x, y0, z, s, yaw) {
  sh.cyl(x, y0 + 0.2 * s, z, 0.55 * s, 0.7 * s, 8, COL.found, COL.found, 0.75 * s);
  sh.cyl(x, y0 + 0.9 * s, z, 0.95 * s, 0.6 * s, 10, COL.red, COL.red);
  sh.cyl(x, y0 + 1.5 * s, z, 0.95 * s, 3.1 * s, 10, COL.white, COL.white);
  sh.cyl(x, y0 + 4.6 * s, z, 0.95 * s, 2.1 * s, 10, COL.red, COL.red, 0.001);
  const L = local(x, y0, z, yaw);
  const w = L(0, 3.4 * s, 0.86 * s);
  ellipsoid(sh, w[0], w[1], w[2], 0.42 * s, 0.42 * s, 0.2 * s, 8, 5, C('#7FC4F0'), yaw);
  for (let k = 0; k < 3; k++) {
    const a = yaw + (k / 3) * Math.PI * 2;
    sh.box(x + Math.sin(a) * 1.15 * s, y0 + 1.0 * s, z + Math.cos(a) * 1.15 * s, 0.1 * s, 1.0 * s, 0.55 * s, a, COL.red);
  }
}

function toyTeddy(sh, x, y0, z, s, yaw) {
  const L = local(x, y0, z, yaw);
  const E = (ox, oy, oz, rx, ry, rz, col, lon = 9, lat = 6) => {
    const p = L(ox * s, oy * s, oz * s);
    ellipsoid(sh, p[0], p[1], p[2], rx * s, ry * s, rz * s, lon, lat, col, yaw);
  };
  E(0, 2.6, 0, 2.2, 2.6, 1.9, COL.fur, 10, 7);
  E(0, 2.4, 1.05, 1.35, 1.65, 0.95, COL.furLight);
  E(0, 5.9, 0.15, 1.9, 1.8, 1.75, COL.fur, 10, 7);
  E(0, 5.55, 1.6, 0.85, 0.62, 0.6, COL.furLight, 8, 5);
  E(0, 5.8, 2.15, 0.28, 0.22, 0.2, COL.ink, 6, 4);
  E(0.68, 6.4, 1.5, 0.21, 0.24, 0.16, COL.ink, 6, 4);
  E(-0.68, 6.4, 1.5, 0.21, 0.24, 0.16, COL.ink, 6, 4);
  E(1.4, 7.35, 0, 0.7, 0.7, 0.4, COL.fur, 8, 5);
  E(-1.4, 7.35, 0, 0.7, 0.7, 0.4, COL.fur, 8, 5);
  E(2.05, 3.4, 0.55, 0.75, 1.5, 0.75, COL.fur);
  E(-2.05, 3.4, 0.55, 0.75, 1.5, 0.75, COL.fur);
  E(1.1, 0.85, 1.6, 0.9, 0.82, 1.5, COL.fur);
  E(-1.1, 0.85, 1.6, 0.9, 0.82, 1.5, COL.fur);
  E(1.1, 0.85, 3.05, 0.6, 0.6, 0.18, COL.furLight, 8, 4);
  E(-1.1, 0.85, 3.05, 0.6, 0.6, 0.18, COL.furLight, 8, 4);
  E(0.55, 4.55, 1.35, 0.5, 0.36, 0.3, COL.red, 6, 4);
  E(-0.55, 4.55, 1.35, 0.5, 0.36, 0.3, COL.red, 6, 4);
}

function toyDuck(sh, x, y0, z, s, yaw) {
  const L = local(x, y0, z, yaw);
  const E = (ox, oy, oz, rx, ry, rz, col, lon = 10, lat = 6) => {
    const p = L(ox * s, oy * s, oz * s);
    ellipsoid(sh, p[0], p[1], p[2], rx * s, ry * s, rz * s, lon, lat, col, yaw);
  };
  const yel = C('#F7CF3B');
  E(0, 1.2, 0, 1.5, 1.15, 2.0, yel);
  E(0, 1.9, -1.85, 0.55, 0.55, 0.6, yel, 8, 5);
  E(0, 2.95, 1.0, 0.95, 0.95, 0.95, yel);
  E(0, 2.8, 2.0, 0.55, 0.22, 0.62, C('#F28C28'), 8, 4);
  E(0.45, 3.2, 1.72, 0.14, 0.16, 0.12, COL.ink, 6, 4);
  E(-0.45, 3.2, 1.72, 0.14, 0.16, 0.12, COL.ink, 6, 4);
}

function toyPlane(sh, x, y0, z, s, yaw) {
  const L = local(x, y0, z, yaw);
  const nose = L(0, 0.5 * s, 2.3 * s);
  const tl = L(-1.5 * s, 0.62 * s, -1.6 * s);
  const tr = L(1.5 * s, 0.62 * s, -1.6 * s);
  const tc = L(0, 0.56 * s, -1.6 * s);
  const keel = L(0, 0.05 * s, -1.6 * s);
  const two = (a, b, c, col) => {
    sh.tri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], col, false);
    sh.tri(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2], col, false);
  };
  two(nose, tl, tc, COL.white);
  two(nose, tc, tr, C('#ECEAE4'));
  two(nose, tc, keel, C('#DCD9D0'));
}

// Scatter toys over a terrain chunk inside a room. Returns { geometry, colliders, breakables } or null.
export function scatterToys(world, cx, cz) {
  const rooms = world.terrain.rooms;
  if (!rooms || !rooms.enabled) return null;
  const S = TERRAIN.chunkSize;
  const x0 = cx * S;
  const z0 = cz * S;
  const room = rooms.near(x0 + S / 2, z0 + S / 2, S * 0.75);
  if (!room) return null;
  const road = world.road;
  const hw = ROAD.halfWidth;
  const F = room.F;
  const sh = new Shapes(3000);
  const colliders = [];
  const breakables = [];
  const placed = [];
  const rng = mulberry32(hashInts(cx, cz, world.seed + 777));
  const tries = 9;
  for (let t = 0; t < tries; t++) {
    const x = x0 + 3 + rng() * (S - 6);
    const z = z0 + 3 + rng() * (S - 6);
    const r1 = rng();
    const r2 = rng();
    const yaw = rng() * Math.PI * 2;
    if (x < room.xL + 14 || x > room.xR - 14 || z < room.zA + 16 || z > room.zB - 16) continue;
    if (inFurniture(room, x, z, 8)) continue;
    let nearCam = false;
    for (const lp of road.toyLoops || []) if ((lp.cam.x - x) ** 2 + (lp.cam.z - z) ** 2 < 100) nearCam = true;
    if (nearCam) continue;
    const d = road.distance(x, z, 90);
    if (d < hw + 3.4) continue;
    if (d > 60 && r1 < 0.5) continue;
    // pick a toy by how close it is to the track (small things near it, big ones further out)
    let kind;
    if (d < 15) kind = ['block', 'block', 'crayon', 'crayon', 'brick', 'die', 'marbles', 'plane'][Math.floor(r2 * 8)];
    else kind = ['pyramid', 'tower', 'ball', 'ball', 'books', 'stacker', 'rocket', 'teddy', 'duck', 'top', 'bricks', 'crayon'][Math.floor(r2 * 12)];
    const R = { block: 2, crayon: 4, brick: 3, die: 1.6, marbles: 2.2, plane: 2.4, pyramid: 5.2, tower: 2.4, ball: 6, books: 5.2, stacker: 3, rocket: 2.6, teddy: 4.8, duck: 3, top: 2.2, bricks: 4 }[kind];
    if (d - R < hw + 2.6) continue;
    let clash = false;
    for (const p of placed) if ((p.x - x) ** 2 + (p.z - z) ** 2 < (p.r + R + 1.5) ** 2) clash = true;
    if (clash) continue;
    placed.push({ x, z, r: R });
    const seed = Math.floor(rng() * 1000);
    switch (kind) {
      case 'block': {
        const s = 2.2 + rng() * 0.9;
        const bs = new Shapes(200);
        toyBlock(bs, 0, 0, 0, s, 0, seed);
        breakables.push({ kind: 'block', geometry: bs.build(), x, y: F, z, yaw, scale: 1, r: s * 0.55 });
        break;
      }
      case 'crayon': {
        const len = 6 + rng() * 2.5;
        // lie roughly along the track so the tip never pokes onto it
        const q = road.query(x, z, {});
        toyCrayon(sh, x, z, F, len, 0.62, q.heading + (rng() - 0.5) * 0.6, TOY_COLS[seed % TOY_COLS.length]);
        colliders.push({ x: x - Math.sin(q.heading) * len * 0.4, z: z - Math.cos(q.heading) * len * 0.4, bx: x + Math.sin(q.heading) * len * 0.5, bz: z + Math.cos(q.heading) * len * 0.5, r: 0.6 });
        break;
      }
      case 'brick':
        toyBrick(sh, x, F, z, 4, 2, yaw, TOY_COLS[seed % TOY_COLS.length]);
        colliders.push({ x, z, r: 2.4 });
        break;
      case 'bricks': {
        toyBrick(sh, x, F, z, 4, 2, yaw, TOY_COLS[seed % TOY_COLS.length]);
        toyBrick(sh, x + Math.cos(yaw) * 0.6, F + 1.4, z - Math.sin(yaw) * 0.6, 2, 2, yaw + 0.2, TOY_COLS[(seed + 3) % TOY_COLS.length]);
        if (rng() < 0.6) toyBrick(sh, x - Math.cos(yaw) * 0.5, F + 2.8, z + Math.sin(yaw) * 0.5, 2, 4, yaw + Math.PI / 2, TOY_COLS[(seed + 5) % TOY_COLS.length]);
        colliders.push({ x, z, r: 2.8 });
        break;
      }
      case 'die':
        toyDie(sh, x, F, z, 2.1, yaw);
        colliders.push({ x, z, r: 1.2 });
        break;
      case 'marbles': {
        const n = 4 + Math.floor(rng() * 5);
        for (let m = 0; m < n; m++) {
          const mx = x + (rng() - 0.5) * 3.6;
          const mz = z + (rng() - 0.5) * 3.6;
          const mr = 0.32 + rng() * 0.18;
          const col = TOY_COLS[Math.floor(rng() * TOY_COLS.length)].clone().lerp(COL.white, 0.2);
          ellipsoid(sh, mx, F + mr, mz, mr, mr, mr, 8, 5, (i, j) => (j === 2 && i % 2 ? COL.white : col));
        }
        break;
      }
      case 'plane':
        toyPlane(sh, x, F, z, 1, yaw);
        break;
      case 'pyramid': {
        const s = 2.6 + rng() * 0.5;
        const c = Math.cos(yaw);
        const sn = Math.sin(yaw);
        const rows = [3, 2, 1];
        let sd = seed;
        rows.forEach((n, row) => {
          for (let b = 0; b < n; b++) {
            const o = (b - (n - 1) / 2) * s * 1.03;
            toyBlock(sh, x + c * o, F + row * s, z - sn * o, s, yaw + (rng() - 0.5) * 0.12, sd++);
          }
        });
        colliders.push({ x: x - c * s, z: z + sn * s, bx: x + c * s, bz: z - sn * s, r: s * 0.7 });
        break;
      }
      case 'tower': {
        const s = 2.4 + rng() * 0.6;
        const n = 2 + Math.floor(rng() * 3);
        for (let b = 0; b < n; b++) toyBlock(sh, x + (rng() - 0.5) * 0.3, F + b * s, z + (rng() - 0.5) * 0.3, s, yaw + (rng() - 0.5) * 0.4, seed + b);
        colliders.push({ x, z, r: s * 0.65 });
        break;
      }
      case 'ball': {
        const r = 3.2 + rng() * 2.6;
        toyBall(sh, x, F, z, r, rng);
        colliders.push({ x, z, r: r * 0.92 });
        break;
      }
      case 'books':
        toyBooks(sh, x, F, z, yaw, rng, 2 + Math.floor(rng() * 3));
        colliders.push({ x, z, r: 4.2 });
        break;
      case 'stacker':
        toyStacker(sh, x, F, z, 1.15);
        colliders.push({ x, z, r: 2.5 });
        break;
      case 'rocket':
        toyRocket(sh, x, F, z, 1.3, yaw);
        colliders.push({ x, z, r: 1.6 });
        break;
      case 'teddy': {
        const q = road.query(x, z, {});
        toyTeddy(sh, x, F, z, 0.95, Math.atan2(q.px - x, q.pz - z));
        colliders.push({ x, z, r: 3.6 });
        break;
      }
      case 'duck':
        toyDuck(sh, x, F, z, 1.25, yaw);
        colliders.push({ x, z, r: 2.4 });
        break;
      case 'top':
        toyTop(sh, x, F, z, 1.2, rng);
        colliders.push({ x, z, r: 1.8 });
        break;
      default:
        break;
    }
  }
  return { geometry: sh.n ? sh.build() : null, colliders, breakables };
}

// ---- toy track pieces (double-sided material, so winding doesn't matter) ------------------------

function quad4(mb, a, b, c, d, col) {
  mb.tri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], col, false);
  mb.tri(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2], col, false);
}

// one segment (road sample i -> j) of orange track: bed color and the two side rails
export function trackSegment(asphalt, rails, P, i, j, lift) {
  const hw = ROAD.halfWidth;
  const LH = ROOM.lipH;
  const LW = ROOM.lipW;
  const bed = i % 2 ? COL.orange : COL.orange.clone().multiplyScalar(0.985);
  const aL = P(i, hw, lift), aC = P(i, 0, lift), aR = P(i, -hw, lift);
  const bL = P(j, hw, lift), bC = P(j, 0, lift), bR = P(j, -hw, lift);
  asphalt.quad(aL, aC, bL, bC, bed);
  asphalt.quad(aC, aR, bC, bR, bed);
  const joint = i % 8 === 0;
  for (const sd of [1, -1]) {
    const o0 = sd * hw;
    const o1 = sd * (hw + LW);
    const col = joint ? COL.blue : COL.orange2;
    quad4(rails, P(i, o0, lift - 0.02), P(j, o0, lift - 0.02), P(j, o0, lift + LH), P(i, o0, lift + LH), col);
    quad4(rails, P(i, o0, lift + LH), P(j, o0, lift + LH), P(j, o1, lift + LH), P(i, o1, lift + LH), joint ? COL.blueDark : COL.orange);
    quad4(rails, P(i, o1, lift + LH), P(j, o1, lift + LH), P(j, o1, -0.05), P(i, o1, -0.05), joint ? COL.blue : COL.orange3);
  }
}

// a seam across the bed and a chevron arrow painted on the track (lines builder)
export function trackSeam(lines, road, terrain, i, ly) {
  const p = road.pointAt(i, {});
  const fx = Math.sin(p.h) * 0.07;
  const fz = Math.cos(p.h) * 0.07;
  const lx = Math.cos(p.h) * ROAD.halfWidth;
  const lz = -Math.sin(p.h) * ROAD.halfWidth;
  const y = terrain.hLow(p.x, p.z) + ly;
  lines.quad([p.x + lx - fx, y, p.z + lz - fz], [p.x - lx - fx, y, p.z - lz - fz], [p.x + lx + fx, y, p.z + lz + fz], [p.x - lx + fx, y, p.z - lz + fz], COL.orange3);
}

export function chevrons(lines, road, terrain, fi, count, ly) {
  const PF = (f, o) => {
    const p = road.pointAt(f, {});
    const x = p.x + Math.cos(p.h) * o;
    const z = p.z - Math.sin(p.h) * o;
    return [x, terrain.hLow(x, z) + ly, z];
  };
  const w = 0.3 / ROAD.step;
  const back = 1.0 / ROAD.step;
  for (let n = 0; n < count; n++) {
    const f = fi - n * (2.2 / ROAD.step);
    for (const sd of [1, -1]) {
      lines.quad(PF(f - back, sd * 1.5), PF(f - back - w, sd * 1.5), PF(f, 0), PF(f - w, 0), COL.white);
    }
  }
}

// toy track kicker: the track curls up off the floor on a blue stand
export function rampGeometry(road, terrain, r) {
  const mb = new Shapes(400);
  const lift = ROAD.lift;
  const LH = ROOM.lipH;
  const LW = ROOM.lipW;
  const RP = (f, o, y) => {
    const p = road.pointAt(f, {});
    const x = p.x + Math.cos(p.h) * o;
    const z = p.z - Math.sin(p.h) * o;
    return [x, terrain.hLow(x, z) + y, z];
  };
  const L = r.len / ROAD.step;
  const parts = 10;
  const hAt = (p) => r.h * Math.pow(p / parts, r.pow || 1);
  const hw = r.hw;
  for (let p = 0; p < parts; p++) {
    const f0 = r.i + (L * p) / parts;
    const f1 = r.i + (L * (p + 1)) / parts;
    const y0 = lift + hAt(p) + 0.01;
    const y1 = lift + hAt(p + 1) + 0.01;
    const stripe = p === parts - 1 ? COL.white : p % 2 ? COL.orange : COL.orange2;
    quad4(mb, RP(f0, -hw, y0), RP(f0, hw, y0), RP(f1, hw, y1), RP(f1, -hw, y1), stripe);
    for (const sd of [1, -1]) {
      const o0 = sd * hw;
      const o1 = sd * (hw + LW);
      quad4(mb, RP(f0, o0, y0), RP(f1, o0, y1), RP(f1, o0, y1 + LH), RP(f0, o0, y0 + LH), COL.orange2);
      quad4(mb, RP(f0, o0, y0 + LH), RP(f1, o0, y1 + LH), RP(f1, o1, y1 + LH), RP(f0, o1, y0 + LH), COL.orange);
      quad4(mb, RP(f0, o1, y0 + LH), RP(f1, o1, y1 + LH), RP(f1, o1, -0.05), RP(f0, o1, -0.05), COL.orange3);
    }
  }
  const fe = r.i + L;
  const top = lift + r.h + 0.01;
  quad4(mb, RP(fe, -hw - LW, -0.05), RP(fe, hw + LW, -0.05), RP(fe, hw + LW, top + LH), RP(fe, -hw - LW, top + LH), COL.orange3);
  // blue stand under the lip of the ramp, with feet
  for (const f of [fe - 0.25, fe - 0.6]) {
    quad4(mb, RP(f, -hw - 0.4, 0), RP(f, hw + 0.4, 0), RP(f, hw + 0.4, top - 0.05), RP(f, -hw - 0.4, top - 0.05), COL.blue);
  }
  for (const sd of [1, -1]) {
    const o = sd * (hw + 0.4);
    quad4(mb, RP(fe - 0.25, o, 0), RP(fe - 0.6, o, 0), RP(fe - 0.6, o, top - 0.05), RP(fe - 0.25, o, top - 0.05), COL.blueDark);
    quad4(mb, RP(fe - 1.4, o, 0.02), RP(fe + 0.4, o, 0.02), RP(fe + 0.4, o + sd * 0.9, 0.02), RP(fe - 1.4, o + sd * 0.9, 0.02), COL.blueDark);
  }
  return mb.build();
}

export function loopGeometry(lp) {
  const P = lp.path;
  const mb = new Shapes(P.M * 24);
  const LH = 0.32;
  const LW = 0.16;
  const TH = 0.16;
  const add = (j, l, u) => {
    const p = P.pos[j];
    const L = P.left[j];
    const U = P.up[j];
    return [p.x + L.x * l + U.x * u, p.y + L.y * l + U.y * u, p.z + L.z * l + U.z * u];
  };
  const offR = (j) => -LOOP.half - 3.55 * (1 - smoothstep(0, 0.75, P.th[j]));
  for (let j = 0; j < P.M; j++) {
    const k = j + 1;
    const joint = j % 16 === 0;
    const l0 = LOOP.half;
    const r0 = offR(j);
    const r1 = offR(k);
    quad4(mb, add(j, l0, 0), add(j, r0, 0), add(k, r1, 0), add(k, l0, 0), j % 2 ? COL.orange : COL.orange.clone().multiplyScalar(0.985));
    quad4(mb, add(j, l0, -TH), add(j, r0, -TH), add(k, r1, -TH), add(k, l0, -TH), COL.orange3);
    for (const [e0, e1, sd] of [[l0, l0, 1], [r0, r1, -1]]) {
      const c1 = joint ? COL.blue : COL.orange2;
      quad4(mb, add(j, e0, 0), add(k, e1, 0), add(k, e1, LH), add(j, e0, LH), c1);
      quad4(mb, add(j, e0, LH), add(k, e1, LH), add(k, e1 + sd * LW, LH), add(j, e0 + sd * LW, LH), joint ? COL.blueDark : COL.orange);
      quad4(mb, add(j, e0 + sd * LW, LH), add(k, e1 + sd * LW, LH), add(k, e1 + sd * LW, -TH), add(j, e0 + sd * LW, -TH), joint ? COL.blue : COL.orange3);
    }
  }
  // blue base clamps on both sides of the loop's foot
  const b = lp.base;
  for (const sd of [1, -1]) {
    const o = sd * (ROAD.halfWidth + 0.75);
    mb.box(b.x + Math.cos(b.h) * o, b.y + 0.5, b.z - Math.sin(b.h) * o, 0.45, 0.5, lp.D / 2 + 2.2, b.h, { side: COL.blue, top: COL.blueDark });
  }
  return mb.build();
}

// tire booster: two spinning tires either side of the track squeeze the car up to speed
export function boosterGeometry(road, terrain, b) {
  const mb = new Shapes(200);
  const p = road.pointAt(b.i, {});
  const F = terrain.hLow(p.x, p.z);
  const hw = ROAD.halfWidth;
  const tires = [];
  for (const sd of [1, -1]) {
    const o = sd * (hw + 1.6);
    const x = p.x + Math.cos(p.h) * o;
    const z = p.z - Math.sin(p.h) * o;
    mb.box(x, F + 0.6, z, 0.85, 0.6, 1.7, p.h, { side: C('#3A3F4B'), top: C('#4A505E') });
    const oc = sd * (hw + 1.25);
    mb.box(p.x + Math.cos(p.h) * oc, F + 1.3, p.z - Math.sin(p.h) * oc, 1.35, 0.12, 1.9, p.h, { side: COL.red, top: COL.red });
    mb.box(p.x + Math.cos(p.h) * oc, F + 1.43, p.z - Math.sin(p.h) * oc, 0.9, 0.02, 1.1, p.h, COL.yellow);
    const ot = sd * (hw + 0.62);
    tires.push({ x: p.x + Math.cos(p.h) * ot, y: F + 0.12, z: p.z - Math.sin(p.h) * ot, dir: sd });
  }
  return { geometry: mb.build(), tires, colliders: [1, -1].map((sd) => ({ x: p.x + Math.cos(p.h) * sd * (hw + 1.6), z: p.z - Math.sin(p.h) * sd * (hw + 1.6), r: 1.1 })) };
}

// shared spinning tire (local, around its own vertical axis)
export function tireGeometry() {
  const mb = new Shapes(80);
  const r = 0.95;
  const h = 0.78;
  const sides = 14;
  const a = C('#2B2A33');
  const b = C('#45444E');
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2;
    const a1 = ((i + 1) / sides) * Math.PI * 2;
    const p0 = [Math.cos(a0) * r, 0, Math.sin(a0) * r];
    const p1 = [Math.cos(a1) * r, 0, Math.sin(a1) * r];
    const q0 = [p0[0], h, p0[2]];
    const q1 = [p1[0], h, p1[2]];
    mb.quadOut(p0, p1, q1, q0, 0, h / 2, 0, i % 2 ? a : b);
    mb.triOut([0, h, 0], q0, q1, 0, 0, 0, i % 2 ? C('#3A3942') : C('#C9CDD6'));
  }
  return mb.build();
}

// ---- the room itself: walls, doors, windows, ceiling, roof, furniture and wall decor ---------------

function wallSpaces(room) {
  const { xL, xR, zA, zB, F } = room;
  return {
    // flip: u runs right to left as seen from inside the room (text has to be mirrored there)
    left: { len: zB - zA, flip: true, P: (u, y, n) => [xL + n, F + y, zA + u] },
    right: { len: zB - zA, flip: false, P: (u, y, n) => [xR - n, F + y, zA + u] },
    back: { len: xR - xL, flip: false, P: (u, y, n) => [xL + u, F + y, zA + n] },
    front: { len: xR - xL, flip: true, P: (u, y, n) => [xL + u, F + y, zB - n] },
  };
}

function wq(mb, W, u0, u1, y0, y1, n, col) {
  quad4(mb, W.P(u0, y0, n), W.P(u1, y0, n), W.P(u1, y1, n), W.P(u0, y1, n), col);
}

function wdisc(mb, W, u, y, ru, ry, n, col, sides = 14, a0 = 0) {
  const c = W.P(u, y, n);
  for (let i = 0; i < sides; i++) {
    const t0 = a0 + (i / sides) * Math.PI * 2;
    const t1 = a0 + ((i + 1) / sides) * Math.PI * 2;
    const p = W.P(u + Math.cos(t0) * ru, y + Math.sin(t0) * ry, n);
    const q = W.P(u + Math.cos(t1) * ru, y + Math.sin(t1) * ry, n);
    mb.tri(c[0], c[1], c[2], p[0], p[1], p[2], q[0], q[1], q[2], col, false);
  }
}

function wtri(mb, W, a, b, c, n, col) {
  const A = W.P(a[0], a[1], n);
  const B = W.P(b[0], b[1], n);
  const Cc = W.P(c[0], c[1], n);
  mb.tri(A[0], A[1], A[2], B[0], B[1], B[2], Cc[0], Cc[1], Cc[2], col, false);
}

// box against a wall: u0..u1 along it, y0..y1 up, n0..n1 out into the room
function wbox(mb, W, u0, u1, y0, y1, n0, n1, cols) {
  const c = cols.isColor ? { front: cols, top: cols, side: cols } : cols;
  const front = c.front || c.side;
  const top = c.top || front;
  const side = c.side || front;
  wq(mb, W, u0, u1, y0, y1, n1, front);
  if (n0 > 0.01) wq(mb, W, u0, u1, y0, y1, n0, side);
  quad4(mb, W.P(u0, y1, n0), W.P(u1, y1, n0), W.P(u1, y1, n1), W.P(u0, y1, n1), top);
  if (y0 > 0.01) quad4(mb, W.P(u0, y0, n0), W.P(u1, y0, n0), W.P(u1, y0, n1), W.P(u0, y0, n1), side);
  quad4(mb, W.P(u0, y0, n0), W.P(u0, y0, n1), W.P(u0, y1, n1), W.P(u0, y1, n0), side);
  quad4(mb, W.P(u1, y0, n0), W.P(u1, y0, n1), W.P(u1, y1, n1), W.P(u1, y1, n0), side);
}

// puffy cloud on the wallpaper
function cloud(mb, W, u, y, s, n, rng) {
  const parts = [[0, 0, 1], [-0.85, -0.15, 0.7], [0.85, -0.1, 0.75], [-0.4, 0.42, 0.66], [0.38, 0.38, 0.72]];
  for (const [du, dy, r] of parts) wdisc(mb, W, u + du * s, y + dy * s * 0.8, r * s * (0.9 + rng() * 0.2), r * s * 0.62, n, COL.cloud, 12);
  wq(mb, W, u - s * 1.25, u + s * 1.3, y - s * 0.55, y - s * 0.2, n, COL.cloud);
}

function buildWall(A, W, H, T, openings, siding) {
  const ops = openings.slice().sort((a, b) => a.u0 - b.u0);
  const rects = (lo, hi, top) => {
    const out = [];
    let cur = lo;
    for (const o of ops) {
      if (o.u0 > cur) out.push([cur, o.u0, 0, top]);
      if (o.y0 > 0) out.push([o.u0, o.u1, 0, o.y0]);
      if (o.y1 < top) out.push([o.u0, o.u1, o.y1, top]);
      cur = o.u1;
    }
    if (cur < hi) out.push([cur, hi, 0, top]);
    return out;
  };
  const clipRow = (r, y0, y1) => [r[0], r[1], Math.max(r[2], y0), Math.min(r[3], y1)];
  // inside: wallpaper and crown molding
  for (const r of rects(0, W.len, H)) {
    const p = clipRow(r, 0, H - 6);
    if (p[3] > p[2]) wq(A, W, p[0], p[1], p[2], p[3], 0, COL.wall);
    const c = clipRow(r, H - 6, H);
    if (c[3] > c[2]) wq(A, W, c[0], c[1], c[2], c[3], 0.6, COL.trim);
  }
  // outside: foundation and lap siding, up to the eaves
  const HE = H + 2;
  for (const r of rects(-T, W.len + T, HE)) {
    const f = clipRow(r, 0, 7);
    if (f[3] > f[2]) wq(A, W, f[0], f[1], f[2], f[3], -T, COL.found);
    for (let y = 7; y < HE; y += 9) {
      const s = clipRow(r, y, Math.min(HE, y + 9));
      if (s[3] > s[2]) wq(A, W, s[0], s[1], s[2], s[3], -T, ((y - 7) / 9) % 2 ? siding[1] : siding[0]);
    }
  }
  // openings: reveals and white casing inside and out
  for (const o of ops) {
    quad4(A, W.P(o.u0, o.y0, -T), W.P(o.u0, o.y0, 0), W.P(o.u0, o.y1, 0), W.P(o.u0, o.y1, -T), COL.trimShade);
    quad4(A, W.P(o.u1, o.y0, -T), W.P(o.u1, o.y0, 0), W.P(o.u1, o.y1, 0), W.P(o.u1, o.y1, -T), COL.trimShade);
    quad4(A, W.P(o.u0, o.y1, -T), W.P(o.u1, o.y1, -T), W.P(o.u1, o.y1, 0), W.P(o.u0, o.y1, 0), COL.trim);
    if (o.y0 > 0) quad4(A, W.P(o.u0, o.y0, -T), W.P(o.u1, o.y0, -T), W.P(o.u1, o.y0, 0), W.P(o.u0, o.y0, 0), COL.trim);
    const cw = o.door ? 6 : 5;
    for (const n of [0.5, -T - 0.5]) {
      wq(A, W, o.u0 - cw, o.u0, o.y0 > 0 ? o.y0 - cw : 0, o.y1 + cw, n, COL.trim);
      wq(A, W, o.u1, o.u1 + cw, o.y0 > 0 ? o.y0 - cw : 0, o.y1 + cw, n, COL.trim);
      wq(A, W, o.u0 - cw, o.u1 + cw, o.y1, o.y1 + cw, n, COL.trim);
      if (o.y0 > 0) wq(A, W, o.u0 - cw, o.u1 + cw, o.y0 - cw, o.y0, n, COL.trim);
    }
  }
  // baseboard (stops at door casings)
  let cur = 0;
  const doors = ops.filter((o) => o.door);
  const spans = [];
  for (const o of doors) {
    if (o.u0 - 6 > cur) spans.push([cur, o.u0 - 6]);
    cur = o.u1 + 6;
  }
  if (cur < W.len) spans.push([cur, W.len]);
  for (const [a, b] of spans) {
    wq(A, W, a, b, 0, 9, 0.9, COL.trim);
    quad4(A, W.P(a, 9, 0), W.P(b, 9, 0), W.P(b, 9, 0.9), W.P(a, 9, 0.9), COL.trimShade);
  }
}

function pixelText(mb, W, text, u, y, px, n, col) {
  const step = px * 6;
  const start = u - (text.length * step - px) / 2 + 2.5 * px;
  const m = (x) => (W.flip ? 2 * u - x : x); // mirror about the middle so it reads left to right from inside
  [...text].forEach((ch, i) => {
    letterRuns(ch, px, (u0, u1, v0, v1) => wq(mb, W, m(start + i * step + u0), m(start + i * step + u1), y + v0, y + v1, n, col));
  });
}

// Build the whole room shell. A: walls/ceiling/roof (no shadows), B: furniture and decor, G: glowing bits.
export function buildShell(room, road) {
  const rng = mulberry32(room.seed + 31);
  const { xL, xR, zA, zB, F, H } = room;
  const T = ROOM.wall;
  const A = new Shapes(20000);
  const B = new Shapes(20000);
  const G = new Shapes(800);
  const colliders = [];
  const Ws = wallSpaces(room);
  const lay = room.layout;
  const siding = [COL.siding, COL.siding2];
  const busy = { left: [], right: [], back: [], front: [] }; // wall rects the clouds avoid

  // doors where the road crosses the end walls
  const dW = ROOM.doorW;
  const dH = ROOM.doorH;
  const uA = clamp(room.doorA.x - xL, dW, Ws.back.len - dW);
  const uB = clamp(room.doorB.x - xL, dW, Ws.front.len - dW);
  const openings = {
    back: [{ u0: uA - dW / 2, u1: uA + dW / 2, y0: 0, y1: dH, door: true }],
    front: [{ u0: uB - dW / 2, u1: uB + dW / 2, y0: 0, y1: dH, door: true }],
    left: [],
    right: [],
  };
  // windows (with sky behind them)
  for (const wc of lay.windows) openings[lay.winWall].push({ u0: wc - 40, u1: wc + 40, y0: 62, y1: 140 });
  for (const k of Object.keys(openings)) for (const o of openings[k]) busy[k].push([o.u0 - 34, o.u1 + 34, o.y0 - 14, o.y1 + 16]);

  for (const k of ['left', 'right', 'back', 'front']) buildWall(A, Ws[k], H, T, openings[k], siding);

  // ceiling + a plain floor under everything (covers past the terrain's view distance)
  quad4(A, [xL - 1, F + H, zA - 1], [xR + 1, F + H, zA - 1], [xR + 1, F + H, zB + 1], [xL - 1, F + H, zB + 1], COL.ceiling);
  quad4(A, [xL, F - 0.3, zA], [xR, F - 0.3, zA], [xR, F - 0.3, zB], [xL, F - 0.3, zB], WOOD[0].clone().multiplyScalar(0.96));

  // gable roof (seen from outside)
  const HE = F + H + 2;
  const xm = (xL + xR) / 2;
  const half = (xR - xL) / 2 + T;
  const rise = half * 0.42;
  const ov = 12;
  const z0 = zA - T - ov;
  const z1 = zB + T + ov;
  const rows = 22;
  for (const sd of [-1, 1]) {
    for (let r = 0; r < rows; r++) {
      const t0 = r / rows;
      const t1 = (r + 1) / rows;
      const ex = xm + sd * (half + ov);
      const ey = HE - ov * (rise / half);
      const xa = ex + (xm - ex) * t0;
      const xb = ex + (xm - ex) * t1;
      const ya = ey + (HE + rise - ey) * t0;
      const yb = ey + (HE + rise - ey) * t1;
      quad4(A, [xa, ya, z0], [xa, ya, z1], [xb, yb, z1], [xb, yb, z0], r % 2 ? COL.roof : COL.roof2);
    }
  }
  for (const [z, gw] of [[zA - T, Ws.back], [zB + T, Ws.front]]) {
    A.tri(xL - T, HE, z, xR + T, HE, z, xm, HE + rise, z, COL.siding, false);
    // round attic window
    const W2 = { P: (u, y, n) => [xL + u, F + y, z + (gw === Ws.back ? -n : n)] };
    wdisc(A, W2, xm - xL, H + 2 + rise * 0.42, 24, 24, 0.4, COL.trim, 18);
    wdisc(A, W2, xm - xL, H + 2 + rise * 0.42, 19, 19, 0.8, COL.pane, 18);
    wq(A, W2, xm - xL - 1.2, xm - xL + 1.2, H + 2 + rise * 0.42 - 19, H + 2 + rise * 0.42 + 19, 1.1, COL.trim);
    wq(A, W2, xm - xL - 19, xm - xL + 19, H + 2 + rise * 0.42 - 1.2, H + 2 + rise * 0.42 + 1.2, 1.1, COL.trim);
  }
  // fake windows on the outside of the end walls, beside the doors
  for (const [W, ud] of [[Ws.back, uA], [Ws.front, uB]]) {
    for (const off of [-150, 150]) {
      const u = ud + off;
      if (u < 60 || u > W.len - 60) continue;
      const n = -T - 0.6;
      wq(A, W, u - 40, u + 40, 58, 142, n, COL.trim);
      wq(A, W, u - 34, u + 34, 64, 136, n - 0.3, COL.pane);
      wq(A, W, u - 1.5, u + 1.5, 64, 136, n - 0.6, COL.trim);
      wq(A, W, u - 34, u + 34, 98.5, 101.5, n - 0.6, COL.trim);
      wq(A, W, u - 46, u + 46, 52, 58, n - 0.3, COL.trim);
    }
  }

  // ---- doors: the leaf stands open flat against the inside wall
  for (const [W, ud] of [[Ws.back, uA], [Ws.front, uB]]) {
    const hingeLeft = ud - dW * 1.6 > 20;
    const u0 = hingeLeft ? ud - dW / 2 - 6 - dW : ud + dW / 2 + 6;
    const u1 = u0 + dW;
    wbox(B, W, u0, u1, 0.5, dH - 1, 0.6, 3.4, { front: COL.white, top: COL.trimShade, side: COL.trimShade });
    for (const [a, b, c, d] of [[0.12, 0.45, 0.56, 0.92], [0.55, 0.88, 0.56, 0.92], [0.12, 0.45, 0.08, 0.48], [0.55, 0.88, 0.08, 0.48]]) {
      wq(B, W, u0 + dW * a, u0 + dW * b, dH * c, dH * d, 3.7, COL.trimShade);
    }
    const ku = hingeLeft ? u0 + 7 : u1 - 7;
    wdisc(B, W, ku, dH * 0.5, 2.6, 2.6, 4.6, COL.gold, 10);
    busy[W === Ws.back ? 'back' : 'front'].push([u0 - 10, u1 + 10, 0, dH + 10]);
    const wx = (u) => W.P(u, 0, 2)[0];
    colliders.push({ x: wx(u0), z: W.P(u0, 0, 2)[2], bx: wx(u1), bz: W.P(u1, 0, 2)[2], r: 1.8 });
  }
  // end walls: colliders either side of the door
  for (const [z, ud] of [[zA - T / 2, uA], [zB + T / 2, uB]]) {
    colliders.push({ x: xL - T, z, bx: xL + ud - dW / 2, bz: z, r: T / 2 + 0.3 });
    colliders.push({ x: xL + ud + dW / 2, z, bx: xR + T, bz: z, r: T / 2 + 0.3 });
  }
  colliders.push({ x: xL - T / 2, z: zA, bx: xL - T / 2, bz: zB, r: T / 2 + 0.3 });
  colliders.push({ x: xR + T / 2, z: zA, bx: xR + T / 2, bz: zB, r: T / 2 + 0.3 });

  // ---- clock above the entry door, light switch beside it
  {
    const W = Ws.back;
    wdisc(B, W, uA, 149, 12.5, 12.5, 0.4, COL.blue, 20);
    wdisc(B, W, uA, 149, 10.8, 10.8, 0.7, COL.white, 20);
    for (let h = 0; h < 12; h++) {
      const a = (h / 12) * Math.PI * 2;
      wdisc(B, W, uA + Math.cos(a) * 9, 149 + Math.sin(a) * 9, 0.7, 0.7, 0.9, COL.ink, 6);
    }
    wq(B, W, uA - 0.6, uA + 0.6, 149, 157, 1.0, COL.ink);
    const ha = 0.5;
    quad4(B, W.P(uA, 149, 1.1), W.P(uA + Math.cos(ha) * 6, 149 + Math.sin(ha) * 6, 1.1), W.P(uA + Math.cos(ha) * 6, 149 + Math.sin(ha) * 6 + 1.1, 1.1), W.P(uA, 150.1, 1.1), COL.ink);
    wdisc(B, W, uA, 149, 1.3, 1.3, 1.2, COL.red, 8);
    busy.back.push([uA - 16, uA + 16, 134, 164]);
    const su = uA + dW / 2 + 16;
    wq(B, W, su - 3.6, su + 3.6, 72, 84, 0.5, COL.white);
    wbox(B, W, su - 1, su + 1, 77.5, 80.5, 0.6, 2.2, COL.trimShade);
    busy.back.push([su - 6, su + 6, 68, 88]);
  }

  // ---- bed, nightstand + lamp, bookshelf, wall shelf, picture and bunting on the bed wall
  {
    const W = Ws[lay.bedWall];
    const { u, len, depth } = lay.bed;
    const u1 = u + len;
    for (const [a, b] of [[u, u + 5], [u1 - 5, u1]]) for (const [n0, n1] of [[0, 5], [depth - 5, depth]]) wbox(B, W, a, b, 0, 8, n0, n1, COL.woodDark);
    wbox(B, W, u, u1, 8, 19, 0, depth, { front: COL.wood, top: COL.wood, side: COL.woodDark });
    wbox(B, W, u + 2, u1 - 2, 19, 31, 1, depth - 1, { front: COL.white, top: COL.white, side: C('#E9E5DC') });
    // striped blanket over the foot of the bed, draping down the room side
    const bl = [C('#3F6FD6'), C('#6FA8EE')];
    const b0 = u + 30;
    const stripes = 7;
    for (let s = 0; s < stripes; s++) {
      const a = b0 + ((u1 - 1 - b0) * s) / stripes;
      const b = b0 + ((u1 - 1 - b0) * (s + 1)) / stripes;
      const col = bl[s % 2];
      quad4(B, W.P(a, 31.8, 0), W.P(b, 31.8, 0), W.P(b, 31.8, depth + 0.8), W.P(a, 31.8, depth + 0.8), col);
      wq(B, W, a, b, 14, 31.8, depth + 0.8, col);
    }
    // pillow, headboard, footboard
    wbox(B, W, u + 5, u + 27, 31, 38.5, 7, depth - 7, { front: C('#FFFDF8'), top: C('#FFFDF8'), side: C('#EEEAE0') });
    wbox(B, W, u - 4, u, 0, 64, 0, depth + 2, { front: COL.woodLight, top: COL.wood, side: COL.wood });
    wbox(B, W, u1, u1 + 4, 0, 42, 0, depth + 2, { front: COL.woodLight, top: COL.wood, side: COL.wood });
    // nightstand with a lamp
    const ns = lay.nightstand;
    wbox(B, W, ns.u, ns.u + ns.len, 0, 36, 0, ns.depth, { front: COL.woodLight, top: COL.wood, side: COL.wood });
    wq(B, W, ns.u + 3, ns.u + ns.len - 3, 19, 32, ns.depth + 0.3, COL.blockWood);
    wdisc(B, W, ns.u + ns.len / 2, 25.5, 1.5, 1.5, ns.depth + 0.6, COL.gold, 8);
    const lp = W.P(ns.u + ns.len / 2, 36, ns.depth / 2);
    B.cyl(lp[0], lp[1], lp[2], 5, 2.5, 12, COL.blue, COL.blue, 4);
    B.cyl(lp[0], lp[1] + 2.5, lp[2], 1, 17, 8, COL.gold);
    B.cyl(lp[0], lp[1] + 17, lp[2], 10.5, 12, 14, C('#FFE4A8'), C('#FFE4A8'), 6.2);
    G.cyl(lp[0], lp[1] + 16.6, lp[2], 6, 0.5, 12, C('#FFF6DA'));
    // bookshelf full of books
    const bs = lay.bookshelf;
    const s0 = bs.u;
    const s1 = bs.u + bs.len;
    wq(B, W, s0, s1, 0, 104, 0.6, COL.woodDark);
    wbox(B, W, s0, s0 + 2.5, 0, 104, 0, bs.depth, COL.wood);
    wbox(B, W, s1 - 2.5, s1, 0, 104, 0, bs.depth, COL.wood);
    for (const y of [0, 26, 52, 78, 101]) wbox(B, W, s0, s1, y, y + 3, 0, bs.depth, { front: COL.woodLight, top: COL.wood, side: COL.wood });
    for (const y of [3, 29, 55, 81]) {
      let a = s0 + 3.2;
      while (a < s1 - 6) {
        const w = 2.6 + rng() * 2.4;
        const h = 13 + rng() * 9;
        if (rng() < 0.12) {
          a += w;
          continue;
        }
        wbox(B, W, a, a + w - 0.25, y, y + Math.min(h, 22.5), 2, bs.depth - 2 - rng() * 2, { front: BOOK_COLS[Math.floor(rng() * BOOK_COLS.length)], top: COL.pages, side: COL.pages });
        a += w;
      }
    }
    // wall shelf with toys on it
    const sh = lay.shelf;
    wbox(B, W, sh.u, sh.u + sh.len, 98, 101, 0, 13, { front: COL.woodLight, top: COL.wood, side: COL.wood });
    for (const a of [sh.u + 8, sh.u + sh.len - 11]) wbox(B, W, a, a + 3, 88, 98, 0, 9, COL.woodDark);
    for (let k = 0; k < 6; k++) wbox(B, W, sh.u + 3 + k * 3.2, sh.u + 5.9 + k * 3.2, 101, 112 + rng() * 6, 2, 11, { front: BOOK_COLS[(k * 3) % BOOK_COLS.length], top: COL.pages, side: COL.pages });
    const bp = W.P(sh.u + 34, 101, 6.5);
    toyBlock(B, bp[0], bp[1], bp[2], 6, rng(), 3);
    toyBlock(B, bp[0], bp[1] + 6, bp[2], 6, rng(), 11);
    const balp = W.P(sh.u + 52, 101, 6.5);
    ellipsoid(B, balp[0], balp[1] + 4.5, balp[2], 4.5, 4.5, 4.5, 12, 8, (i, j) => (j === 0 || j === 7 ? COL.white : [COL.red, COL.yellow, COL.blue][Math.floor(i / 2) % 3]));
    busy[lay.bedWall].push([sh.u - 6, sh.u + sh.len + 6, 84, 122]);
    // the kid's drawing above the bed: house, sun, hill
    const pu = u + len / 2;
    const py = 100;
    wq(B, W, pu - 21, pu + 21, py - 16, py + 16, 0.4, COL.woodDark);
    wq(B, W, pu - 18, pu + 18, py - 13, py + 13, 0.7, C('#BFE3F7'));
    wdisc(B, W, pu, py - 13, 22, 7, 0.9, C('#62B34E'), 16, 0);
    wq(B, W, pu - 18.2, pu + 18.2, py - 16, py - 13, 1.0, COL.woodDark);
    wq(B, W, pu - 8, pu + 2, py - 9, py + 0.5, 1.1, C('#F29BB5'));
    wtri(B, W, [pu - 10, py + 0.5], [pu + 4, py + 0.5], [pu - 3, py + 7], 1.15, COL.red);
    wq(B, W, pu - 4.4, pu - 1.6, py - 9, py - 4, 1.2, COL.woodDark);
    wdisc(B, W, pu + 11, py + 7, 3.2, 3.2, 1.1, COL.yellow, 10);
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      wq(B, W, pu + 11 + Math.cos(a) * 4.2 - 0.4, pu + 11 + Math.cos(a) * 4.2 + 0.4, py + 7 + Math.sin(a) * 4.2 - 0.9, py + 7 + Math.sin(a) * 4.2 + 0.9, 1.15, COL.yellow);
    }
    busy[lay.bedWall].push([pu - 26, pu + 26, py - 20, py + 20]);
    // bunting near the ceiling
    const flags = [COL.red, COL.yellow, C('#2F63C9'), COL.green, C('#F27C2E'), C('#E85D9A')];
    for (let a = 30; a < W.len - 60; a += 70) {
      const b = Math.min(W.len - 30, a + 70);
      const n = 6;
      for (let f = 0; f < n; f++) {
        const t0 = (f + 0.15) / n;
        const t1 = (f + 0.85) / n;
        const sag = (t) => 152 - Math.sin(t * Math.PI) * 9;
        const ua = a + (b - a) * t0;
        const ub = a + (b - a) * t1;
        wtri(B, W, [ua, sag(t0)], [ub, sag(t1)], [(ua + ub) / 2, (sag(t0) + sag(t1)) / 2 - 8], 0.5, flags[(f + a) % flags.length]);
      }
      for (let f = 0; f < 10; f++) {
        const t0 = f / 10;
        const t1 = (f + 1) / 10;
        const sag = (t) => 152 - Math.sin(t * Math.PI) * 9;
        wq(B, W, a + (b - a) * t0, a + (b - a) * t1, sag(t0) - 0.3, sag(t1) + 0.3, 0.45, COL.trimShade);
      }
    }
    busy[lay.bedWall].push([0, W.len, 136, 160]);
    // furniture colliders
    const R = (u0, u1, depth2) => {
      const p0 = W.P(u0, 0, 0);
      const p1 = W.P(u1, 0, 0);
      const p2 = W.P(u1, 0, depth2);
      const p3 = W.P(u0, 0, depth2);
      colliders.push({ x: p0[0], z: p0[2], bx: p3[0], bz: p3[2], r: 0.6 });
      colliders.push({ x: p3[0], z: p3[2], bx: p2[0], bz: p2[2], r: 0.6 });
      colliders.push({ x: p2[0], z: p2[2], bx: p1[0], bz: p1[2], r: 0.6 });
    };
    R(u - 4, u1 + 4, depth + 2);
    R(ns.u, ns.u + ns.len, ns.depth);
    R(s0, s1, bs.depth);
  }

  // ---- window wall: windows with curtains, toy chest, dresser, poster
  {
    const W = Ws[lay.winWall];
    for (const wc of lay.windows) {
      const u0 = wc - 40;
      const u1 = wc + 40;
      wbox(B, W, wc - 1.5, wc + 1.5, 62, 140, -T * 0.6, -T * 0.4, COL.trim);
      wbox(B, W, u0, u1, 99.5, 102.5, -T * 0.6, -T * 0.4, COL.trim);
      wbox(B, W, u0 - 7, u1 + 7, 58, 62, 0, 7, { front: COL.trim, top: COL.white, side: COL.trimShade });
      const curtain = C('#E8665A');
      const curtain2 = C('#D45548');
      for (const [a, b] of [[u0 - 30, u0 - 3], [u1 + 3, u1 + 30]]) {
        const folds = 6;
        for (let f = 0; f < folds; f++) {
          const ua = a + ((b - a) * f) / folds;
          const ub = a + ((b - a) * (f + 1)) / folds;
          quad4(B, W.P(ua, 46, f % 2 ? 4.5 : 1.6), W.P(ub, 46, f % 2 ? 1.6 : 4.5), W.P(ub, 150, f % 2 ? 1.6 : 4.5), W.P(ua, 150, f % 2 ? 4.5 : 1.6), f % 2 ? curtain2 : curtain);
        }
        wq(B, W, a + 2, b - 2, 84, 88, 5, COL.yellow);
      }
      wbox(B, W, u0 - 38, u1 + 38, 150, 152.6, 3, 6.5, COL.woodDark);
      wbox(B, W, u0 - 41, u0 - 37, 148.5, 154, 2.5, 7, COL.gold);
      wbox(B, W, u1 + 37, u1 + 41, 148.5, 154, 2.5, 7, COL.gold);
    }
    // toy chest with TOYS on the front
    const tc = lay.chest;
    wbox(B, W, tc.u, tc.u + tc.len, 0, 30, 0, tc.depth, { front: COL.red, top: COL.red, side: C('#C23B33') });
    wbox(B, W, tc.u - 1.5, tc.u + tc.len + 1.5, 30, 35, 0, tc.depth + 1.5, { front: COL.yellow, top: COL.yellow, side: C('#E0A22B') });
    pixelText(B, W, 'TOYS', tc.u + tc.len / 2, 16, 1.9, tc.depth + 0.35, COL.white);
    const tb = W.P(tc.u + 14, 35, tc.depth / 2);
    toyBlock(B, tb[0], tb[1], tb[2], 7, rng(), 21);
    // dresser with drawers, a block tower and books on top
    const dr = lay.dresser;
    const d0 = dr.u;
    const d1 = dr.u + dr.len;
    wbox(B, W, d0, d1, 0, 56, 0, dr.depth, { front: C('#F3EEE4'), top: C('#F3EEE4'), side: C('#E2DCCF') });
    wbox(B, W, d0 - 2, d1 + 2, 56, 59, 0, dr.depth + 2, { front: COL.woodLight, top: COL.wood, side: COL.wood });
    for (const [y0, y1] of [[4, 19], [21, 36], [38, 53]]) {
      wq(B, W, d0 + 3, d1 - 3, y0, y1, dr.depth + 0.3, C('#8FC3EA'));
      for (const ku of [d0 + dr.len * 0.3, d0 + dr.len * 0.7]) wbox(B, W, ku - 2.5, ku + 2.5, (y0 + y1) / 2 - 1.2, (y0 + y1) / 2 + 1.2, dr.depth + 0.3, dr.depth + 2.2, COL.gold);
    }
    const tp = W.P(d0 + 18, 59, dr.depth / 2);
    for (let k = 0; k < 3; k++) toyBlock(B, tp[0] + (rng() - 0.5), tp[1] + k * 6.5, tp[2] + (rng() - 0.5), 6.5, rng(), 30 + k);
    const bk = W.P(d0 + 48, 59, dr.depth / 2);
    toyBooks(B, bk[0], bk[1], bk[2], rng(), rng, 3);
    // rocket poster above the dresser
    const pu = d0 + dr.len / 2;
    const py = 104;
    wq(B, W, pu - 18, pu + 18, py - 24, py + 24, 0.4, C('#24305E'));
    for (let k = 0; k < 14; k++) wdisc(B, W, pu - 15 + rng() * 30, py - 21 + rng() * 42, 0.55, 0.55, 0.6, COL.yellow, 5);
    wdisc(B, W, pu + 9, py + 13, 5, 5, 0.65, C('#F28C28'), 14);
    wdisc(B, W, pu + 9, py + 13, 8.5, 1.6, 0.7, C('#F7D58A'), 14);
    wq(B, W, pu - 4, pu + 4, py - 12, py + 6, 0.8, COL.white);
    wtri(B, W, [pu - 4, py + 6], [pu + 4, py + 6], [pu, py + 14], 0.8, COL.red);
    wtri(B, W, [pu - 4, py - 12], [pu - 9, py - 15], [pu - 4, py - 4], 0.8, COL.red);
    wtri(B, W, [pu + 4, py - 12], [pu + 9, py - 15], [pu + 4, py - 4], 0.8, COL.red);
    wdisc(B, W, pu, py + 0.5, 2, 2, 0.9, C('#7FC4F0'), 10);
    wtri(B, W, [pu - 2.5, py - 12], [pu + 2.5, py - 12], [pu, py - 19], 0.8, C('#FFB648'));
    busy[lay.winWall].push([pu - 22, pu + 22, py - 28, py + 28]);
    const R = (u0, u1, depth2) => {
      const p0 = W.P(u0, 0, 0);
      const p1 = W.P(u1, 0, 0);
      const p2 = W.P(u1, 0, depth2);
      const p3 = W.P(u0, 0, depth2);
      colliders.push({ x: p0[0], z: p0[2], bx: p3[0], bz: p3[2], r: 0.6 });
      colliders.push({ x: p3[0], z: p3[2], bx: p2[0], bz: p2[2], r: 0.6 });
      colliders.push({ x: p2[0], z: p2[2], bx: p1[0], bz: p1[2], r: 0.6 });
    };
    R(tc.u - 1.5, tc.u + tc.len + 1.5, tc.depth + 1.5);
    R(d0 - 2, d1 + 2, dr.depth + 2);
  }

  // ---- exit wall: a growth chart by the door
  {
    const W = Ws.front;
    const gu = uB + (uB + dW + 60 < W.len ? dW / 2 + 30 : -dW / 2 - 30);
    wq(B, W, gu - 4.5, gu + 4.5, 12, 132, 0.4, COL.white);
    for (let y = 16; y < 130; y += 8) wq(B, W, gu - 4.5, gu + (y % 32 === 0 ? 2.5 : 0), y - 0.35, y + 0.35, 0.6, COL.ink);
    for (const [y, c] of [[52, COL.red], [76, COL.blue], [98, COL.green]]) wtri(B, W, [gu + 4.5, y], [gu + 9, y - 2], [gu + 9, y + 2], 0.5, c);
    busy.front.push([gu - 10, gu + 14, 8, 136]);
  }

  // ---- wallpaper clouds
  for (const k of ['left', 'right', 'back', 'front']) {
    const W = Ws[k];
    const sx = 84;
    const sy = 46;
    let row = 0;
    for (let y = 30; y < H - 18; y += sy, row++) {
      for (let u = (row % 2 ? sx / 2 : 0) + 30 + rng() * 10; u < W.len - 30; u += sx) {
        const cu = u + (rng() - 0.5) * 18;
        const cy = y + (rng() - 0.5) * 10;
        const s = 9 + rng() * 4;
        let hit = false;
        for (const [a, b, c, d] of busy[k]) if (cu + s * 1.6 > a && cu - s * 1.6 < b && cy + s > c && cy - s < d) hit = true;
        if (!hit) cloud(A, W, cu, cy, s, 0.25, rng);
      }
    }
  }

  // ---- ceiling lamp and glow-in-the-dark stars
  {
    const zm = (zA + zB) / 2;
    B.cyl(xm, F + H - 5, zm, 26, 5, 20, COL.white, COL.white, 27);
    G.ellipse(xm, F + H - 5.2, zm, 22, 22, 0, 20, C('#FFF4D6'));
    for (let s = 0; s < 46; s++) {
      const sx = xL + 40 + rng() * (xR - xL - 80);
      const sz = zA + 40 + rng() * (zB - zA - 80);
      if ((sx - xm) ** 2 + (sz - zm) ** 2 < 60 * 60) continue;
      const r = 3 + rng() * 3;
      const a0 = rng() * 6;
      const y = F + H - 0.3;
      for (let p = 0; p < 5; p++) {
        const a = a0 + (p / 5) * Math.PI * 2;
        const b1 = a + Math.PI / 5;
        const b2 = a - Math.PI / 5;
        G.tri(sx, y, sz, sx + Math.cos(a) * r, y, sz + Math.sin(a) * r, sx + Math.cos(b1) * r * 0.42, y, sz + Math.sin(b1) * r * 0.42, C('#E9F7B8'), false);
        G.tri(sx, y, sz, sx + Math.cos(b2) * r * 0.42, y, sz + Math.sin(b2) * r * 0.42, sx + Math.cos(a) * r, y, sz + Math.sin(a) * r, C('#E9F7B8'), false);
      }
    }
  }

  // ---- checkered start arch over the track just inside the door
  {
    const fi = room.doorA.i + 17;
    const p = road.pointAt(fi, {});
    const hw = ROAD.halfWidth;
    const c = Math.cos(p.h);
    const s = Math.sin(p.h);
    for (const sd of [1, -1]) {
      const o = sd * (hw + 1.7);
      B.box(p.x + c * o, F + 4.6, p.z - s * o, 0.45, 4.6, 0.45, p.h, { side: COL.orange2, top: COL.orange });
      B.box(p.x + c * o, F + 0.25, p.z - s * o, 1.0, 0.25, 1.0, p.h, COL.blue);
      colliders.push({ x: p.x + c * o, z: p.z - s * o, r: 0.7 });
    }
    const half = hw + 2.15;
    B.box(p.x, F + 8.4, p.z, half, 1.0, 0.22, p.h, COL.white);
    const n = 14;
    for (let k = 0; k < n; k++) {
      for (let r = 0; r < 2; r++) {
        if ((k + r) % 2) continue;
        const o0 = -half + (2 * half * k) / n;
        const o1 = -half + (2 * half * (k + 1)) / n;
        const y0 = F + 7.4 + r * 1.0;
        const y1 = y0 + 1.0;
        for (const fo of [0.24, -0.24]) {
          const P = (o, y) => [p.x + c * o + s * fo, y, p.z - s * o + c * fo];
          quad4(B, P(o0, y0), P(o1, y0), P(o1, y1), P(o0, y1), COL.ink);
        }
      }
    }
  }

  return { geoA: A.build(), geoB: B.build(), geoG: G.build(), colliders };
}
