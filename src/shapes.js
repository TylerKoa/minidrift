// Low-poly shape helpers on top of MeshBuilder: boxes, cylinders, wedges, discs.
// Faces are wound outward from a reference point, so any convex shape comes out right.

import * as THREE from 'three';
import { MeshBuilder } from './meshbuilder.js?v=reverse-fix-1';

const _c = new THREE.Color();

export class Shapes extends MeshBuilder {
  // triangle facing away from (rx, ry, rz)
  triOut(a, b, c, rx, ry, rz, color) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const mx = (a[0] + b[0] + c[0]) / 3 - rx, my = (a[1] + b[1] + c[1]) / 3 - ry, mz = (a[2] + b[2] + c[2]) / 3 - rz;
    if (nx * mx + ny * my + nz * mz < 0) this.tri(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2], color, false);
    else this.tri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], color, false);
  }

  quadOut(a, b, c, d, rx, ry, rz, color) {
    // a-b-c-d around the edge
    this.triOut(a, b, c, rx, ry, rz, color);
    this.triOut(a, c, d, rx, ry, rz, color);
  }

  // box centered at (cx, cy, cz) with half sizes, turned by yaw around Y.
  // colors: one color, or { side, top, bottom?, front?, back? }
  box(cx, cy, cz, hx, hy, hz, yaw, colors, noBottom = true) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const P = (lx, ly, lz) => [cx + lx * c + lz * s, cy + ly, cz - lx * s + lz * c];
    const col = colors && colors.isColor ? { side: colors, top: colors } : colors;
    const side = col.side;
    const top = col.top || side;
    const v = [
      P(-hx, -hy, -hz), P(hx, -hy, -hz), P(hx, -hy, hz), P(-hx, -hy, hz),
      P(-hx, hy, -hz), P(hx, hy, -hz), P(hx, hy, hz), P(-hx, hy, hz),
    ];
    this.quadOut(v[4], v[5], v[6], v[7], cx, cy, cz, top);
    if (!noBottom) this.quadOut(v[0], v[1], v[2], v[3], cx, cy, cz, col.bottom || side);
    this.quadOut(v[0], v[1], v[5], v[4], cx, cy, cz, col.back || side); // -z
    this.quadOut(v[3], v[2], v[6], v[7], cx, cy, cz, col.front || side); // +z
    this.quadOut(v[0], v[3], v[7], v[4], cx, cy, cz, col.left || side); // -x
    this.quadOut(v[1], v[2], v[6], v[5], cx, cy, cz, col.right || side); // +x
  }

  // vertical cylinder (or prism) standing on y
  cyl(x, y, z, r, h, sides, color, topColor = color, r2 = r) {
    const cy = y + h / 2;
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2;
      const a1 = ((i + 1) / sides) * Math.PI * 2;
      const b0 = [x + Math.cos(a0) * r, y, z + Math.sin(a0) * r];
      const b1 = [x + Math.cos(a1) * r, y, z + Math.sin(a1) * r];
      const t0 = [x + Math.cos(a0) * r2, y + h, z + Math.sin(a0) * r2];
      const t1 = [x + Math.cos(a1) * r2, y + h, z + Math.sin(a1) * r2];
      this.quadOut(b0, b1, t1, t0, x, cy, z, color);
      if (r2 > 0.001) this.triOut([x, y + h, z], t0, t1, x, cy - 1, z, topColor);
    }
  }

  // horizontal cylinder (logs, barrels on their side) along the direction of yaw
  cylH(x, y, z, r, len, yaw, sides, color, capColor = color) {
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const hl = len / 2;
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2;
      const a1 = ((i + 1) / sides) * Math.PI * 2;
      const ring = (a, o) => [x + rx * Math.cos(a) * r + fx * o, y + Math.sin(a) * r, z + rz * Math.cos(a) * r + fz * o];
      const p0 = ring(a0, -hl), p1 = ring(a1, -hl), q0 = ring(a0, hl), q1 = ring(a1, hl);
      this.quadOut(p0, p1, q1, q0, x, y, z, color);
      this.triOut([x - fx * hl, y, z - fz * hl], p0, p1, x, y, z, capColor);
      this.triOut([x + fx * hl, y, z + fz * hl], q0, q1, x, y, z, capColor);
    }
  }

  // flat disc / ellipse lying on the ground, axes along yaw
  ellipse(x, y, z, ra, rb, yaw, sides, color, yFn = null) {
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const center = [x, yFn ? yFn(x, z) : y, z];
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2;
      const a1 = ((i + 1) / sides) * Math.PI * 2;
      const p = (a) => {
        const px = x + fx * Math.cos(a) * ra + rx * Math.sin(a) * rb;
        const pz = z + fz * Math.cos(a) * ra + rz * Math.sin(a) * rb;
        return [px, yFn ? yFn(px, pz) : y, pz];
      };
      const a = p(a0), b = p(a1);
      this.tri(center[0], center[1], center[2], a[0], a[1], a[2], b[0], b[1], b[2], color, true);
    }
  }

  // flat quad lying on the ground (faces up) from 4 corners [x,y,z]
  flat(a, b, c, d, color) {
    this.tri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], color, true);
    this.tri(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2], color, true);
  }
}

export function color(hex) {
  return new THREE.Color(hex);
}

// slightly varied copy of a color (for low-poly variety)
export function vary(c, amount, r) {
  return _c.copy(c).multiplyScalar(1 - amount + r * amount * 2).clone();
}
