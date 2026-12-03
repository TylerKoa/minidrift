// Closed race track: a smooth loop through control points, resampled every 2 m.
// Speaks the same language as the endless Road (query, pointAt, curvatureAhead, x/z/h/k arrays)
// so the car, camera and autopilot work on it unchanged. Lookups use a grid of segments.

import { clamp, wrapAngle } from './noise.js?v=reverse-fix-1';

const STEP = 2;
const CELL = 12;
const key = (ix, iz) => ix * 73856093 + iz * 19349663;

// centripetal Catmull-Rom through a closed list of [x, z] points, densely sampled
function splineLoop(pts, perSeg = 24) {
  const n = pts.length;
  const out = [];
  const P = (i) => pts[((i % n) + n) % n];
  for (let i = 0; i < n; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    const d = (a, b) => Math.pow(Math.hypot(b[0] - a[0], b[1] - a[1]), 0.5) || 1e-4;
    const t0 = 0, t1 = t0 + d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3);
    for (let s = 0; s < perSeg; s++) {
      const t = t1 + ((t2 - t1) * s) / perSeg;
      const pt = [0, 0];
      for (let k = 0; k < 2; k++) {
        const A1 = ((t1 - t) / (t1 - t0)) * p0[k] + ((t - t0) / (t1 - t0)) * p1[k];
        const A2 = ((t2 - t) / (t2 - t1)) * p1[k] + ((t - t1) / (t2 - t1)) * p2[k];
        const A3 = ((t3 - t) / (t3 - t2)) * p2[k] + ((t - t2) / (t3 - t2)) * p3[k];
        const B1 = ((t2 - t) / (t2 - t0)) * A1 + ((t - t0) / (t2 - t0)) * A2;
        const B2 = ((t3 - t) / (t3 - t1)) * A2 + ((t - t1) / (t3 - t1)) * A3;
        pt[k] = ((t2 - t) / (t2 - t1)) * B1 + ((t - t1) / (t2 - t1)) * B2;
      }
      out.push(pt);
    }
  }
  return out;
}

export class Track {
  // def: { points: [[x,z]...], halfWidth, elevation?: (x, z) => y, smoothY?: meters }
  constructor(def) {
    this.def = def;
    this.closed = true;
    this.step = STEP;
    this.halfWidth = def.halfWidth;

    // dense spline, then resample at even arc length
    const dense = splineLoop(def.points, 40);
    dense.push(dense[0]);
    const cum = [0];
    for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
    const total = cum[cum.length - 1];
    const N = Math.round(total / STEP);
    this.length = N * STEP;
    const scale = total / this.length;
    this.x = new Float32Array(N);
    this.z = new Float32Array(N);
    let j = 0;
    for (let i = 0; i < N; i++) {
      const s = i * STEP * scale;
      while (j < cum.length - 2 && cum[j + 1] < s) j++;
      const f = (s - cum[j]) / Math.max(1e-6, cum[j + 1] - cum[j]);
      this.x[i] = dense[j][0] + (dense[j + 1][0] - dense[j][0]) * f;
      this.z[i] = dense[j][1] + (dense[j + 1][1] - dense[j][1]) * f;
    }
    // optional start offset so index 0 sits on the start line
    if (def.startShift) this._rotate(Math.round(def.startShift / STEP));
    this.n = N;

    // headings + curvature (smoothed)
    this.h = new Float32Array(N);
    this.k = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const a = this._i(i - 1);
      const b = this._i(i + 1);
      this.h[i] = Math.atan2(this.x[b] - this.x[a], this.z[b] - this.z[a]);
    }
    const kr = new Float32Array(N);
    for (let i = 0; i < N; i++) kr[i] = wrapAngle(this.h[this._i(i + 2)] - this.h[this._i(i - 2)]) / (4 * STEP);
    for (let i = 0; i < N; i++) {
      let sum = 0;
      for (let o = -3; o <= 3; o++) sum += kr[this._i(i + o)];
      this.k[i] = sum / 7;
    }

    // elevation: sample the world's hills under the track, then smooth along it
    this.y = new Float32Array(N);
    if (def.elevation) {
      const raw = new Float32Array(N);
      for (let i = 0; i < N; i++) raw[i] = def.elevation(this.x[i], this.z[i]);
      const W = Math.round((def.smoothY ?? 40) / STEP);
      for (let pass = 0; pass < 2; pass++) {
        const src = pass === 0 ? raw : Float32Array.from(this.y);
        for (let i = 0; i < N; i++) {
          let sum = 0;
          for (let o = -W; o <= W; o++) sum += src[this._i(i + o)];
          this.y[i] = sum / (2 * W + 1);
        }
      }
    }

    // segment grid
    this.grid = new Map();
    for (let i = 0; i < N; i++) {
      const b = this._i(i + 1);
      const minx = Math.min(this.x[i], this.x[b]), maxx = Math.max(this.x[i], this.x[b]);
      const minz = Math.min(this.z[i], this.z[b]), maxz = Math.max(this.z[i], this.z[b]);
      for (let ix = Math.floor(minx / CELL); ix <= Math.floor(maxx / CELL); ix++) {
        for (let iz = Math.floor(minz / CELL); iz <= Math.floor(maxz / CELL); iz++) {
          const k = key(ix, iz);
          let arr = this.grid.get(k);
          if (!arr) this.grid.set(k, (arr = []));
          arr.push(i);
        }
      }
    }
    this.ramps = [];
    this.bounds = this._bounds();
  }

  _rotate(by) {
    const N = this.x.length;
    const rx = new Float32Array(N), rz = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      rx[i] = this.x[(i + by + N) % N];
      rz[i] = this.z[(i + by + N) % N];
    }
    this.x = rx;
    this.z = rz;
  }

  _bounds() {
    let minx = Infinity, maxx = -Infinity, minz = Infinity, maxz = -Infinity;
    for (let i = 0; i < this.n; i++) {
      minx = Math.min(minx, this.x[i]);
      maxx = Math.max(maxx, this.x[i]);
      minz = Math.min(minz, this.z[i]);
      maxz = Math.max(maxz, this.z[i]);
    }
    return { minx, maxx, minz, maxz };
  }

  get count() {
    return this.n;
  }

  _i(i) {
    const n = this.n;
    return ((i % n) + n) % n;
  }

  // wrap a fractional index into [0, n)
  wrap(fi) {
    const n = this.n;
    return ((fi % n) + n) % n;
  }

  // signed index difference b - a, taking the short way around the loop
  delta(a, b) {
    let d = b - a;
    const n = this.n;
    if (d > n / 2) d -= n;
    if (d < -n / 2) d += n;
    return d;
  }

  _segDist(s, qx, qz, out, best) {
    const b = s + 1 === this.n ? 0 : s + 1;
    const ax = this.x[s], az = this.z[s];
    const ex = this.x[b] - ax, ez = this.z[b] - az;
    const len2 = ex * ex + ez * ez || 1e-6;
    const t = clamp(((qx - ax) * ex + (qz - az) * ez) / len2, 0, 1);
    const px = ax + ex * t;
    const pz = az + ez * t;
    const d = (qx - px) * (qx - px) + (qz - pz) * (qz - pz);
    if (d < best && out) {
      const h = Math.atan2(ex, ez);
      out.index = s + t;
      out.heading = h;
      out.px = px;
      out.pz = pz;
      out.lateral = (qx - px) * Math.cos(h) - (qz - pz) * Math.sin(h);
    }
    return d;
  }

  // nearest point on the loop. out: { index, lateral (+ = left), dist, heading, px, pz }
  // maxRing limits the search (in 12 m cells); brute: scan everything if nothing was close
  query(qx, qz, out = {}, maxRing = 8, brute = true) {
    const ix = Math.floor(qx / CELL);
    const iz = Math.floor(qz / CELL);
    let best = Infinity;
    for (let r = 0; r <= maxRing; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const arr = this.grid.get(key(ix + dx, iz + dz));
          if (!arr) continue;
          for (const s of arr) {
            const d = this._segDist(s, qx, qz, out, best);
            if (d < best) best = d;
          }
        }
      }
      // anything in ring r+1 is at least r*CELL away
      if (best < (r * CELL) ** 2) break;
    }
    if (best === Infinity && brute) {
      for (let s = 0; s < this.n; s += 1) {
        const d = this._segDist(s, qx, qz, out, best);
        if (d < best) best = d;
      }
    }
    out.found = best !== Infinity;
    out.dist = out.found ? Math.abs(out.lateral) : Infinity;
    return out;
  }

  // nearest point searching only near a previous index (keeps lap progress continuous)
  queryNear(qx, qz, hint, window, out = {}) {
    let best = Infinity;
    const h0 = Math.floor(hint);
    for (let o = -window; o <= window; o++) {
      const s = this._i(h0 + o);
      const d = this._segDist(s, qx, qz, out, best);
      if (d < best) best = d;
    }
    out.dist = Math.abs(out.lateral);
    return out;
  }

  distance(qx, qz, maxD) {
    const q = this._dq || (this._dq = {});
    this.query(qx, qz, q, Math.ceil(maxD / CELL) + 1, false);
    return Math.min(maxD, q.dist);
  }

  indexAtZ() {
    return 0;
  }

  // position + heading (+ elevation) at a fractional index, wrapping around the loop
  pointAt(fi, out = {}) {
    const f = this.wrap(fi);
    const i = Math.floor(f);
    const j = i + 1 === this.n ? 0 : i + 1;
    const t = f - i;
    out.x = this.x[i] + (this.x[j] - this.x[i]) * t;
    out.z = this.z[i] + (this.z[j] - this.z[i]) * t;
    out.h = this.h[i] + wrapAngle(this.h[j] - this.h[i]) * t;
    out.y = this.y[i] + (this.y[j] - this.y[i]) * t;
    return out;
  }

  yAt(fi) {
    const f = this.wrap(fi);
    const i = Math.floor(f);
    const j = i + 1 === this.n ? 0 : i + 1;
    return this.y[i] + (this.y[j] - this.y[i]) * (f - i);
  }

  // world position of a point at index fi, offset sideways by lat (+ = left)
  offsetPoint(fi, lat, out = {}) {
    this.pointAt(fi, out);
    out.x += Math.cos(out.h) * lat;
    out.z -= Math.sin(out.h) * lat;
    return out;
  }

  curvatureAhead(fi, meters) {
    const i0 = Math.floor(fi);
    const n = Math.ceil(meters / STEP);
    let m = 0;
    for (let i = 0; i <= n; i++) m = Math.max(m, Math.abs(this.k[this._i(i0 + i)]));
    return m;
  }
}
