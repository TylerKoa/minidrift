// Tiny helper that collects flat-shaded, vertex-colored triangles into a BufferGeometry.

import * as THREE from 'three';

export class MeshBuilder {
  constructor(triCapacity = 1024) {
    this.pos = new Float32Array(triCapacity * 9);
    this.nor = new Float32Array(triCapacity * 9);
    this.col = new Float32Array(triCapacity * 9);
    this.n = 0; // floats written
  }

  _grow() {
    const grow = (a) => {
      const b = new Float32Array(a.length * 2);
      b.set(a);
      return b;
    };
    this.pos = grow(this.pos);
    this.nor = grow(this.nor);
    this.col = grow(this.col);
  }

  // Adds a triangle facing up (+Y) regardless of the order given (when faceUp is true).
  tri(ax, ay, az, bx, by, bz, cx, cy, cz, color, faceUp = true) {
    if (this.n + 9 > this.pos.length) this._grow();
    let ux = bx - ax, uy = by - ay, uz = bz - az;
    let vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    if (faceUp && ny < 0) {
      // swap b and c
      let t;
      t = bx; bx = cx; cx = t;
      t = by; by = cy; cy = t;
      t = bz; bz = cz; cz = t;
      nx = -nx; ny = -ny; nz = -nz;
    }
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    const p = this.pos, q = this.nor, c = this.col;
    let o = this.n;
    p[o] = ax; p[o + 1] = ay; p[o + 2] = az;
    p[o + 3] = bx; p[o + 4] = by; p[o + 5] = bz;
    p[o + 6] = cx; p[o + 7] = cy; p[o + 8] = cz;
    for (let k = 0; k < 9; k += 3) {
      q[o + k] = nx; q[o + k + 1] = ny; q[o + k + 2] = nz;
      c[o + k] = color.r; c[o + k + 1] = color.g; c[o + k + 2] = color.b;
    }
    this.n += 9;
    return ny;
  }

  quad(a, b, c, d, color) {
    // a,b,c,d are [x,y,z]; quad a-b-d-c (a,b on one edge, c,d on the next)
    this.tri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], color);
    this.tri(b[0], b[1], b[2], d[0], d[1], d[2], c[0], c[1], c[2], color);
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.slice(0, this.n), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.nor.slice(0, this.n), 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.col.slice(0, this.n), 3));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}
