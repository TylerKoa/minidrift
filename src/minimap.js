// Little heading-up mini map: the road ahead, color-coded by how tight each bend is,
// plus cones and the car. Drawn on a 2D canvas in the HUD.

import { ROAD } from './config.js';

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
