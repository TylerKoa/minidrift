// Little heading-up mini map: the road ahead, color-coded by how tight each bend is,
// plus cones and the car. Drawn on a 2D canvas in the HUD.

import { ROAD } from './config.js?v=biomes-achievements-1';

const INK = '#2b2a33';
const ROAD_C = '#5b5870';
const TIGHT = '#ff7a59';
const MEDIUM = '#ffd36e';
const CONE = '#ff9a3c';

export class MiniMap {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.size = 0;
    this.bg = '#9ACF68';
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const css = Math.max(60, Math.round(r.width || 148));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(css * dpr);
    this.canvas.height = Math.round(css * dpr);
    this.size = css;
    this.dpr = dpr;
  }

  setBiomeColor(hex) {
    this.bg = hex;
  }

  // race mode: a fixed overview of the whole loop
  setTrack(track) {
    this.track = track;
    const b = track.bounds;
    this.tb = b;
    this.bgRace = { dirt: '#76A250', circuit: '#86C65B', city: '#C9C3BC' }[track.def.style] || '#9ACF68';
  }

  drawRace(track, racers) {
    if (!this.size || !this.canvas.offsetParent) return;
    const ctx = this.ctx;
    const S = this.size;
    const b = this.tb;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = this.bgRace;
    ctx.fillRect(0, 0, S, S);
    const pad = 12;
    const w = b.maxx - b.minx;
    const h = b.maxz - b.minz;
    const sc = (S - pad * 2) / Math.max(w, h);
    const ox = S / 2 + ((b.maxx + b.minx) / 2) * sc;
    const oy = S / 2 + ((b.maxz + b.minz) / 2) * sc;
    // +x is the driver's left, so mirror x to keep the map the right way round
    const X = (x) => ox - x * sc;
    const Y = (z) => oy - z * sc;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const path = () => {
      ctx.beginPath();
      for (let i = 0; i <= track.n; i += 3) {
        const k = i % track.n;
        if (i === 0) ctx.moveTo(X(track.x[k]), Y(track.z[k]));
        else ctx.lineTo(X(track.x[k]), Y(track.z[k]));
      }
      ctx.closePath();
    };
    path();
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(6, track.halfWidth * 2 * sc + 4);
    ctx.stroke();
    path();
    ctx.strokeStyle = ROAD_C;
    ctx.lineWidth = Math.max(3.5, track.halfWidth * 2 * sc);
    ctx.stroke();
    // start line
    ctx.strokeStyle = '#fff7ea';
    ctx.lineWidth = 3;
    const p0 = track.pointAt(0, {});
    const nx = Math.cos(p0.h) * track.halfWidth * 1.4;
    const nz = -Math.sin(p0.h) * track.halfWidth * 1.4;
    ctx.beginPath();
    ctx.moveTo(X(p0.x - nx), Y(p0.z - nz));
    ctx.lineTo(X(p0.x + nx), Y(p0.z + nz));
    ctx.stroke();
    // racers (player last so it's on top)
    const list = [...racers].sort((a, c) => (a.isPlayer ? 1 : 0) - (c.isPlayer ? 1 : 0));
    for (const r of list) {
      if (r.gone) continue;
      const x = X(r.car.x);
      const y = Y(r.car.z);
      ctx.beginPath();
      ctx.arc(x, y, r.isPlayer ? 5.5 : 4, 0, Math.PI * 2);
      ctx.fillStyle = r.paint;
      ctx.fill();
      ctx.lineWidth = r.isPlayer ? 2.5 : 1.8;
      ctx.strokeStyle = INK;
      ctx.stroke();
    }
  }

  // heading: map "up" direction in world yaw (radians, 0 = +Z)
  draw(car, world, heading) {
    if (!this.size || !this.canvas.offsetParent) return;
    const ctx = this.ctx;
    const S = this.size;
    const road = world.road;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = this.bg;
    ctx.fillRect(0, 0, S, S);
    // soft grid so motion reads even on straights
    const scale = (S / 148) * 0.55; // px per meter
    const cx = S / 2;
    const cy = S * 0.74;
    const sh = Math.sin(heading);
    const ch = Math.cos(heading);
    const toScreen = (x, z, out) => {
      const dx = x - car.x;
      const dz = z - car.z;
      const f = dx * sh + dz * ch;
      const l = dx * ch - dz * sh;
      out[0] = cx - l * scale;
      out[1] = cy - f * scale;
      return out;
    };

    ctx.save();
    ctx.globalAlpha = 0.12;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1;
    const g = 40;
    const ox = ((car.x % g) + g) % g;
    const oz = ((car.z % g) + g) % g;
    const p = [0, 0];
    for (let i = -6; i <= 6; i++) {
      const a = toScreen(car.x - ox + i * g, car.z - 300, [0, 0]);
      const b = toScreen(car.x - ox + i * g, car.z + 300, [0, 0]);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
      const c = toScreen(car.x - 300, car.z - oz + i * g, [0, 0]);
      const d = toScreen(car.x + 300, car.z - oz + i * g, [0, 0]);
      ctx.beginPath();
      ctx.moveTo(c[0], c[1]);
      ctx.lineTo(d[0], d[1]);
      ctx.stroke();
    }
    ctx.restore();

    const fi = car.q.index ?? road.indexAtZ(car.z);
    const i0 = Math.max(0, Math.floor(fi) - 45);
    const i1 = Math.min(road.count - 1, Math.floor(fi) + 150);
    const roadW = Math.max(4, ROAD.halfWidth * 2 * scale + 1);

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    // outline + asphalt
    const path = () => {
      ctx.beginPath();
      for (let i = i0; i <= i1; i += 2) {
        toScreen(road.x[i], road.z[i], p);
        if (i === i0) ctx.moveTo(p[0], p[1]);
        else ctx.lineTo(p[0], p[1]);
      }
    };
    path();
    ctx.strokeStyle = INK;
    ctx.lineWidth = roadW + 4;
    ctx.stroke();
    path();
    ctx.strokeStyle = ROAD_C;
    ctx.lineWidth = roadW;
    ctx.stroke();

    // bends: tight = coral, medium = butter
    ctx.lineWidth = Math.max(2.5, roadW * 0.5);
    for (let i = i0; i < i1; i += 2) {
      const k = Math.abs(road.k[i]);
      if (k < 1 / 75) continue;
      ctx.strokeStyle = k > 1 / 34 ? TIGHT : MEDIUM;
      ctx.beginPath();
      toScreen(road.x[i], road.z[i], p);
      ctx.moveTo(p[0], p[1]);
      toScreen(road.x[i + 2] ?? road.x[i], road.z[i + 2] ?? road.z[i], p);
      ctx.lineTo(p[0], p[1]);
      ctx.stroke();
    }

    // jump ramps
    ctx.fillStyle = MEDIUM;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.5;
    for (const r of road.ramps || []) {
      if (r.i < i0 || r.i > i1) continue;
      toScreen(road.x[r.i], road.z[r.i], p);
      ctx.fillRect(p[0] - 3.5, p[1] - 3.5, 7, 7);
      ctx.strokeRect(p[0] - 3.5, p[1] - 3.5, 7, 7);
    }

    // cones
    ctx.fillStyle = CONE;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1;
    for (const c of world.cones) {
      if (c.state === 2) continue;
      toScreen(c.x, c.z, p);
      if (p[0] < -4 || p[0] > S + 4 || p[1] < -4 || p[1] > S + 4) continue;
      ctx.beginPath();
      ctx.arc(p[0], p[1], 1.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // car arrow
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-(car.yaw - heading));
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(6, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-6, 6);
    ctx.closePath();
    ctx.fillStyle = '#fff7ea';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}
