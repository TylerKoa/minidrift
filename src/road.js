// Endless road: built from straights, sweepers and tight corners with smoothed curvature.
// The road always heads roughly +Z (heading kept within about +-65 degrees), so z is monotonic
// along the road. That makes nearest-point queries a simple binary search.

import { ROAD } from './config.js';
import { mulberry32, clamp } from './noise.js';

export class Road {
  constructor(seed) {
    this.rng = mulberry32((seed ^ 0x9e3779b9) >>> 0);
    this.coinRng = mulberry32((seed ^ 0x51ab3c9d) >>> 0);
    this.x = [];
    this.z = [];
    this.h = []; // heading (0 = +Z, positive turns toward +X, which is the driver's left)
    this.k = []; // curvature
    this.signs = []; // { i, turn }  turn +1 = left, -1 = right
    this.cones = []; // { i, side }
    this.coins = []; // { i, lat } fractional road index + lateral offset (+ = left)
    this.ramps = []; // { i, lat, hw, len, h }  (the endless road stays jump-free: it's a chill drive)
    this.curX = 0;
    this.curZ = -700;
    this.curH = 0;
    this.curK = 0;
    this.segK = 0;
    this.segLeft = 0;
    this.segIndex = 0;
    this.lastKind = 'straight';
    this.lastSign = 1;
    this._push();
  }

  get count() {
    return this.x.length;
  }

  _push() {
    this.x.push(this.curX);
    this.z.push(this.curZ);
    this.h.push(this.curH);
    this.k.push(this.curK);
  }

  _addCoinLine(startI, count, spacingM, lat) {
    const maxLat = ROAD.halfWidth - 0.9;
    const o = clamp(lat, -maxLat, maxLat);
    for (let s = 0; s < count; s++) this.coins.push({ i: startI + (s * spacingM) / ROAD.step, lat: o });
  }

  _addCoinArc(startI, count, spacingM, sign) {
    const maxLat = ROAD.halfWidth - 0.9;
    for (let s = 0; s < count; s++) {
      const t = count === 1 ? 0 : s / (count - 1);
      const lat = clamp(sign * (1.45 + Math.sin(t * Math.PI) * 0.35), -maxLat, maxLat);
      this.coins.push({ i: startI + (s * spacingM) / ROAD.step, lat });
    }
  }

  _nextSegment() {
    const rng = this.rng;
    const n = this.x.length - 1;
    this.segIndex++;
    if (this.segIndex === 1) {
      // calm straight run-up from far behind the start
      this.segK = 0;
      this.segLeft = 620;
      this._addCoinLine(292, 5, 4, 0);
      return;
    }
    let kind;
    const r = rng();
    if (r < 0.12 && this.lastKind !== 'straight') kind = 'straight';
    else if (r < 0.5) kind = 'sweeper';
    else kind = 'corner';

    let k = 0;
    let len;
    if (kind === 'straight') {
      len = 20 + rng() * 40;
      if (len >= 26 && this.coinRng() < 0.38) {
        const lats = [-1.8, 0, 1.8, 0];
        const startI = n + Math.max(4, Math.round((len / 2 - 8) / ROAD.step));
        this._addCoinLine(startI, 5, 4, lats[this.segIndex % lats.length]);
      }
    } else {
      let radius, angle;
      if (kind === 'sweeper') {
        radius = 34 + rng() * 46;
        angle = 0.45 + rng() * 0.7;
      } else {
        radius = 13 + rng() * 15;
        angle = 0.85 + rng() * 1.05;
      }
      // flowing S-bends: prefer switching direction
      let sign = rng() < 0.75 ? -this.lastSign : this.lastSign;
      const lim = 1.0;
      const h = this.curH;
      if (Math.abs(h + sign * angle) > lim) {
        if (Math.abs(h - sign * angle) <= lim) sign = -sign;
        else {
          sign = h > 0 ? -1 : 1;
          angle = Math.min(angle, lim + Math.abs(h));
        }
      }
      k = sign / radius;
      len = radius * angle;
      this.lastSign = sign;

      if (kind === 'corner' && angle > 0.6) {
        const si = n - Math.round(26 / ROAD.step);
        if (si > 4) this.signs.push({ i: si, turn: sign });
        if (rng() < 0.55) {
          const apex = n + Math.round(len / 2 / ROAD.step) + 4;
          for (let c = -1; c <= 1; c++) this.cones.push({ i: apex + c * 3, side: sign });
        }
      }
      if (len >= 21 && this.coinRng() < (kind === 'corner' ? 0.5 : 0.38)) {
        const count = kind === 'corner' ? 5 : 6;
        const spacing = kind === 'corner' ? 3.2 : 3.8;
        const startI = n + Math.max(4, Math.round((len / 2 - ((count - 1) * spacing) / 2) / ROAD.step));
        this._addCoinArc(startI, count, spacing, sign);
      }
    }
    this.lastKind = kind;
    this.segK = k;
    this.segLeft = len;
  }

  _stepOnce() {
    if (this.segLeft <= 0) this._nextSegment();
    const step = ROAD.step;
    const a = 1 - Math.exp(-step / 10);
    let target = this.segK;
    if (this.curH > 1.1 && target > 0) target = 0;
    if (this.curH < -1.1 && target < 0) target = 0;
    this.curK += (target - this.curK) * a;
    this.curH = clamp(this.curH + this.curK * step, -1.15, 1.15);
    this.curX += Math.sin(this.curH) * step;
    this.curZ += Math.cos(this.curH) * step;
    this.segLeft -= step;
    this._push();
  }

  extendTo(zTarget) {
    while (this.z[this.z.length - 1] < zTarget) this._stepOnce();
  }

  // last index with z <= qz
  indexAtZ(qz) {
    const Z = this.z;
    let lo = 0;
    let hi = Z.length - 1;
    if (qz <= Z[0]) return 0;
    if (qz >= Z[hi]) return hi;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (Z[mid] <= qz) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  // distance from (qx,qz) to the nearest road sample, capped at maxD
  distance(qx, qz, maxD) {
    const X = this.x;
    const Z = this.z;
    const n = X.length;
    const j = this.indexAtZ(qz);
    let best = maxD * maxD;
    for (let i = j; i < n; i++) {
      const dz = Z[i] - qz;
      if (dz * dz > best) break;
      const dx = X[i] - qx;
      const d = dx * dx + dz * dz;
      if (d < best) best = d;
    }
    for (let i = j - 1; i >= 0; i--) {
      const dz = qz - Z[i];
      if (dz * dz > best) break;
      const dx = X[i] - qx;
      const d = dx * dx + dz * dz;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  }

  nearestIndex(qx, qz) {
    const X = this.x;
    const Z = this.z;
    const n = X.length;
    const j = this.indexAtZ(qz);
    let best = Infinity;
    let bi = j;
    for (let i = j; i < n; i++) {
      const dz = Z[i] - qz;
      if (dz * dz > best) break;
      const dx = X[i] - qx;
      const d = dx * dx + dz * dz;
      if (d < best) { best = d; bi = i; }
    }
    for (let i = j - 1; i >= 0; i--) {
      const dz = qz - Z[i];
      if (dz * dz > best) break;
      const dx = X[i] - qx;
      const d = dx * dx + dz * dz;
      if (d < best) { best = d; bi = i; }
    }
    return bi;
  }

  // Precise query: projects onto the nearest segment.
  // out: { index (fractional), lateral (+ = left of travel), dist, heading, px, pz }
  query(qx, qz, out = {}) {
    const bi = this.nearestIndex(qx, qz);
    const X = this.x;
    const Z = this.z;
    let best = Infinity;
    for (let s = Math.max(0, bi - 1); s <= Math.min(X.length - 2, bi); s++) {
      const ax = X[s], az = Z[s];
      const bx = X[s + 1], bz = Z[s + 1];
      const ex = bx - ax, ez = bz - az;
      const len2 = ex * ex + ez * ez;
      const t = clamp(((qx - ax) * ex + (qz - az) * ez) / len2, 0, 1);
      const px = ax + ex * t;
      const pz = az + ez * t;
      const d = (qx - px) * (qx - px) + (qz - pz) * (qz - pz);
      if (d < best) {
        best = d;
        const h = Math.atan2(ex, ez);
        out.index = s + t;
        out.heading = h;
        out.px = px;
        out.pz = pz;
        out.lateral = (qx - px) * Math.cos(h) - (qz - pz) * Math.sin(h);
      }
    }
    out.dist = Math.abs(out.lateral);
    return out;
  }

  // Cheap lateral distance for far-away terrain (mountain placement)
  lateralFar(qx, qz) {
    const j = this.indexAtZ(qz);
    const j2 = Math.min(j + 1, this.x.length - 1);
    const dz = this.z[j2] - this.z[j];
    const t = dz > 1e-6 ? clamp((qz - this.z[j]) / dz, 0, 1) : 0;
    const rx = this.x[j] + (this.x[j2] - this.x[j]) * t;
    return Math.abs(qx - rx) * Math.cos(this.h[j]);
  }

  // position + heading at fractional index
  pointAt(fi, out = {}) {
    const n = this.x.length;
    const i = clamp(Math.floor(fi), 0, n - 2);
    const t = clamp(fi - i, 0, 1);
    out.x = this.x[i] + (this.x[i + 1] - this.x[i]) * t;
    out.z = this.z[i] + (this.z[i + 1] - this.z[i]) * t;
    out.h = this.h[i] + (this.h[i + 1] - this.h[i]) * t;
    return out;
  }

  // average absolute curvature over a window ahead (for autopilot speed)
  curvatureAhead(fi, meters) {
    const i0 = Math.max(0, Math.floor(fi));
    const i1 = Math.min(this.k.length - 1, i0 + Math.ceil(meters / ROAD.step));
    let m = 0;
    for (let i = i0; i <= i1; i++) m = Math.max(m, Math.abs(this.k[i]));
    return m;
  }
}
