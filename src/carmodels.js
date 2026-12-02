// The garage: car bodies and bolt-on mods.
//
// The Pocket Coupe is the Blender model (car.glb). The other bodies are modelled right here
// from side silhouettes pushed out to the car's width, plus boxes and cylinders for the
// details. Mods (widebody kit, wings, big exhausts) are built to fit any body from a few
// anchor points each body provides. Everything is merged to one mesh per material and wears
// the same materials as the coupe, so paint, lights and glass behave the same on every car.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// stats multiply the base car: top speed, acceleration, and how well it copes off the road
export const BODIES = [
  { key: 'coupe', name: 'Pocket Coupe', blurb: 'the all-rounder', stats: { top: 1, accel: 1, offroad: 1 } },
  { key: 'gt', name: 'Kaiju GT', blurb: 'a big-power bruiser. fastest flat out', stats: { top: 1.03, accel: 0.93, offroad: 0.85 } },
  { key: 'trail', name: 'Trail Buddy', blurb: 'boxy 4x4. shrugs off grass and mud', stats: { top: 0.975, accel: 1.07, offroad: 1.7 } },
  // the Blender pickup (truck.glb). grip / drift / bounce tweak the feel: floaty, slidey, bouncy
  { key: 'truck', name: 'Mini Pickup', blurb: 'lifted toy truck. floaty and bouncy', fixed: true, stats: { top: 0.96, accel: 0.97, offroad: 1.5, grip: 0.95, drift: 1.12, bounce: 1.5 } },
  { key: 'f1', name: 'Pocket F1', blurb: 'open-wheel rocket. grippy, low, hates grass', fixed: true, stats: { top: 1.08, accel: 1.08, offroad: 0.55, grip: 1.12, drift: 0.9, bounce: 0.7 } },
];

// truck.glb, set by main.js once it has loaded (null = the truck isn't available)
let truckTemplate = null;
export function setTruckTemplate(t) {
  truckTemplate = t;
}
export function bodyAvailable(key) {
  return key !== 'truck' || !!truckTemplate;
}
export const KITS = [
  { v: 0, name: 'stock' },
  { v: 1, name: 'widebody' },
];
export const WINGS = [
  { v: 0, name: 'none' },
  { v: 1, name: 'spoiler' },
  { v: 2, name: 'XL wing' },
];
export const PIPES = [
  { v: 0, name: 'stock' },
  { v: 1, name: 'XL exhaust' },
];
export const CAMBERS = [
  { v: 0, name: 'stock' },
  { v: 1, name: 'mild' },
  { v: 2, name: 'stance' },
];

export const DEFAULT_LOOK = { body: 'coupe', kit: 0, wing: 0, pipes: 0, camber: 0 };

// anything from storage or the network becomes a valid look
export function cleanLook(l) {
  const o = l && typeof l === 'object' ? l : {};
  return {
    body: BODIES.some((b) => b.key === o.body) ? o.body : 'coupe',
    kit: o.kit ? 1 : 0,
    wing: o.wing === 2 ? 2 : o.wing ? 1 : 0,
    pipes: o.pipes ? 1 : 0,
    camber: o.camber === 2 ? 2 : o.camber ? 1 : 0,
  };
}

export function randomLook(rng = Math.random) {
  const bodies = BODIES.filter((b) => bodyAvailable(b.key));
  return {
    body: bodies[Math.floor(rng() * bodies.length)].key,
    kit: rng() < 0.35 ? 1 : 0,
    wing: rng() < 0.45 ? (rng() < 0.3 ? 2 : 1) : 0,
    pipes: rng() < 0.3 ? 1 : 0,
    camber: rng() < 0.35 ? (rng() < 0.4 ? 2 : 1) : 0,
  };
}

export function bodyStats(key) {
  return (BODIES.find((b) => b.key === key) || BODIES[0]).stats;
}

// ---- geometry helpers -----------------------------------------------------------------------

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _s2 = new THREE.Vector3();

// flat-shaded, position + normal only (so everything can merge)
function clean(g) {
  let n = g.index ? g.toNonIndexed() : g;
  if (n.attributes.uv) n.deleteAttribute('uv');
  n.computeVertexNormals();
  return n;
}

// Collects geometry per material name; x is across the car (+ = left), y up, z forward.
class Parts {
  constructor() {
    this.by = new Map();
  }

  add(mat, geo) {
    let list = this.by.get(mat);
    if (!list) this.by.set(mat, (list = []));
    list.push(clean(geo));
  }

  // a box centered at (x, y, z), optionally rotated (rx, ry, rz)
  box(mat, sx, sy, sz, x, y, z, rx = 0, ry = 0, rz = 0) {
    const g = new THREE.BoxGeometry(sx, sy, sz);
    g.applyMatrix4(_m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s));
    this.add(mat, g);
  }

  // the same box on both sides of the car
  box2(mat, sx, sy, sz, x, y, z, rx = 0, ry = 0, rz = 0) {
    this.box(mat, sx, sy, sz, x, y, z, rx, ry, rz);
    this.box(mat, sx, sy, sz, -x, y, z, rx, -ry, -rz);
  }

  // a cylinder along an axis ('x' across, 'y' up, 'z' along the car), optionally tilted
  cyl(mat, r, len, x, y, z, axis = 'z', sides = 10, r2 = r, rx = 0, ry = 0, rz = 0) {
    const g = new THREE.CylinderGeometry(r2, r, len, sides);
    if (axis === 'z') g.rotateX(Math.PI / 2);
    else if (axis === 'x') g.rotateZ(Math.PI / 2);
    g.applyMatrix4(_m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s));
    this.add(mat, g);
  }

  cyl2(mat, r, len, x, y, z, axis = 'z', sides = 10, r2 = r, rx = 0, ry = 0, rz = 0) {
    this.cyl(mat, r, len, x, y, z, axis, sides, r2, rx, ry, rz);
    this.cyl(mat, r, len, -x, y, z, axis, sides, r2, rx, -ry, -rz);
  }

  // a side silhouette ([z, y] points) pushed out to half-width hw each side, edges chamfered
  extrude(mat, pts, hw, bevel = 0.02, xc = 0) {
    const shape = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y)));
    const b = Math.min(bevel, hw * 0.45);
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: 2 * hw - 2 * b, bevelEnabled: b > 0, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 1, curveSegments: 1, steps: 1,
    });
    // shape (x, y) -> car (z, y); extrusion -> across the car
    g.translate(0, 0, b);
    g.applyMatrix4(_m.set(0, 0, -1, hw + xc, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1));
    this.add(mat, g);
  }

  // a thin plate lying on the line between two silhouette points (give them rear to front and
  // it faces up/outward), half-width hw, lifted off the surface a little
  slab(mat, a, b, hw, thick = 0.02, lift = 0.012, xc = 0) {
    const dz = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dz, dy);
    const th = Math.atan2(-dy, dz);
    const y = (a[1] + b[1]) / 2 + Math.cos(th) * lift;
    const z = (a[0] + b[0]) / 2 + Math.sin(th) * lift;
    this.box(mat, hw * 2, thick, len, xc, y, z, th, 0, 0);
  }

  group(materials, name) {
    const g = new THREE.Group();
    g.name = name;
    for (const [mat, list] of this.by) {
      const geo = mergeGeometries(list, false);
      for (const l of list) l.dispose();
      const mesh = new THREE.Mesh(geo, materials[mat] || materials.Trim);
      mesh.name = `${name}_${mat}`;
      g.add(mesh);
    }
    return g;
  }
}

// points along a wheel-arch cut: over the top of the wheel from the rear side to the front,
// starting and ending at height y (or clipped at zMin for an arch that runs off the tail)
function arch(cz, cy, r, y, n = 8, zMin = -Infinity) {
  const a0 = Math.PI - Math.asin(clampUnit((y - cy) / r));
  const a1 = Math.asin(clampUnit((y - cy) / r));
  let start = a0;
  if (cz - r * Math.cos(Math.PI - a0) < zMin) start = Math.acos(clampUnit((zMin - cz) / r));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = start + ((a1 - start) * i) / n;
    out.push([cz + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return out;
}
const clampUnit = (v) => Math.max(-1, Math.min(1, v));

// ---- bodies ---------------------------------------------------------------------------------
// Each returns anchors the mods and the rest of the game need:
//   side: body side (x) at the arches. wheels: { fz, rz, x, s (radius scale), w (width scale) }
//   deck: where a wing bolts on { z, y, w }. pipes: stock exhaust tips. sill / nose / tail: kit bits

const WHEEL_R = 0.26;
const WHEEL_Y = 0.272;

function coupeAnchors() {
  return {
    side: 0.575,
    wheels: { fz: 0.54, rz: -0.54, fx: 0.452, rx: 0.462, s: 1, w: 1 },
    deck: { z: -0.79, y: 0.7, w: 0.47 },
    pipes: [{ x: 0.25, y: 0.2, z: -0.9 }, { x: -0.25, y: 0.2, z: -0.9 }],
    sill: 0.15,
    nose: { z: 0.9, y: 0.16, w: 0.47 },
    tail: { z: -0.9, y: 0.17, w: 0.45 },
  };
}

// A long-hood, fastback coupe with four round tail lights and a square jaw.
function buildGT(P) {
  const hw = 0.565;
  const wz = 0.56;
  const r = 0.27;
  const cy = WHEEL_Y * (r / WHEEL_R);
  const ar = r + 0.055;
  const bottom = 0.19;
  // lower body: nose, hood, belt line, tail, and the underside with both arches cut out
  P.extrude('Paint', [
    [0.945, 0.23], [0.955, 0.43], [0.9, 0.535], [0.36, 0.6], [-0.72, 0.625], [-0.9, 0.648], [-0.955, 0.61], [-0.96, 0.4], [-0.93, bottom],
    ...arch(-wz, cy, ar, bottom), ...arch(wz, cy, ar, bottom), [0.925, bottom],
  ], hw, 0.03);
  // cabin: steep screen, roof that peaks early, then the long drop to the tail
  const cab = 0.468;
  P.extrude('Paint', [[0.36, 0.58], [0.07, 0.885], [-0.26, 0.915], [-0.55, 0.8], [-0.76, 0.63], [-0.76, 0.58]], cab, 0.035);
  P.extrude('Glass', [[0.255, 0.64], [0.055, 0.845], [-0.245, 0.872], [-0.5, 0.772], [-0.62, 0.652], [-0.2, 0.638]], cab + 0.006, 0);
  P.slab('Glass', [0.105, 0.845], [0.33, 0.61], 0.4, 0.02, 0.014);
  P.slab('Glass', [-0.53, 0.805], [-0.31, 0.89], 0.385, 0.02, 0.014);
  P.box2('Trim', 0.012, 0.22, 0.03, cab + 0.004, 0.75, -0.1, 0.12);
  // dark underbody so you can't see through the arches
  P.box('Trim', 0.7, 0.2, 1.7, 0, 0.3, 0);
  // face: big grille, corner intakes, lip, swept lights
  P.box('Trim', 0.5, 0.17, 0.03, 0, 0.32, 0.952, 0.05);
  P.box2('Trim', 0.15, 0.1, 0.03, 0.4, 0.29, 0.948, 0.05);
  P.box('Trim', 1.04, 0.03, 0.12, 0, 0.21, 0.92);
  P.box2('HeadLight', 0.15, 0.07, 0.16, 0.4, 0.5, 0.875, -0.42, 0.18, 0);
  P.box2('Trim', 0.06, 0.012, 0.16, 0.17, 0.598, 0.56, -0.115);
  // tail: dark panel, four round lights, diffuser, quad pipes, a little lip on the lid
  P.box('Trim', 0.98, 0.17, 0.02, 0, 0.5, -0.955);
  P.cyl2('TailLight', 0.06, 0.04, 0.24, 0.5, -0.965, 'z', 10);
  P.cyl2('TailLight', 0.06, 0.04, 0.41, 0.5, -0.96, 'z', 10);
  P.box('Trim', 0.82, 0.1, 0.06, 0, 0.24, -0.94);
  P.cyl2('Chrome', 0.04, 0.08, 0.23, 0.22, -0.965, 'z', 8);
  P.cyl2('Chrome', 0.04, 0.08, 0.33, 0.22, -0.965, 'z', 8);
  P.box('Paint', 1.0, 0.028, 0.08, 0, 0.662, -0.915, 0.12);
  // sides: mirrors, vent behind the front wheel, sill
  P.box2('Paint', 0.1, 0.05, 0.07, 0.535, 0.665, 0.21);
  P.box2('Trim', 0.012, 0.07, 0.11, hw + 0.002, 0.44, 0.2);
  P.box2('Trim', 0.02, 0.05, 0.46, hw, 0.215, 0);
  return {
    side: hw,
    wheels: { fz: wz, rz: -wz, fx: 0.475, rx: 0.475, s: r / WHEEL_R, w: 1.08 },
    deck: { z: -0.85, y: 0.655, w: 0.49 },
    pipes: [{ x: 0.28, y: 0.22, z: -1.0 }, { x: -0.28, y: 0.22, z: -1.0 }],
    sill: 0.19,
    nose: { z: 0.95, y: 0.2, w: 0.5 },
    tail: { z: -0.95, y: 0.2, w: 0.42 },
  };
}

// An upright little 4x4: flat hood between the front wheels, slab sides, big tires, spare on the back.
function buildTrail(P) {
  const hw = 0.49;
  const wz = 0.54;
  const r = 0.31;
  const cy = WHEEL_Y * (r / WHEEL_R);
  const ar = r + 0.035;
  const bottom = 0.3;
  const belt = 0.775;
  // tub: full width from the firewall back, rear arch cut out (it runs off the tail)
  P.extrude('Paint', [[0.19, bottom], [0.19, belt], [-0.88, belt], ...arch(-wz, cy, ar, bottom, 8, -0.88)], hw, 0.02);
  // hood and grille, narrow enough to sit between the front wheels
  const hood = 0.335;
  P.extrude('Paint', [[0.2, 0.37], [0.8, 0.37], [0.83, 0.7], [0.79, 0.745], [0.2, 0.775]], hood, 0.02);
  for (let i = -2; i <= 2; i++) P.box('Trim', 0.036, 0.2, 0.02, i * 0.066, 0.565, 0.826, -0.09);
  P.cyl2('HeadLight', 0.072, 0.04, 0.25, 0.585, 0.832, 'z', 10);
  P.cyl2('TailLight', 0.03, 0.03, 0.25, 0.44, 0.83, 'z', 8); // little amber-ish markers
  // hardtop cabin: upright screen, flat roof, square back
  const cab = 0.468;
  P.extrude('Paint', [[0.19, 0.76], [0.115, 1.1], [-0.86, 1.12], [-0.88, 0.76]], cab, 0.025);
  P.slab('Glass', [0.122, 1.065], [0.182, 0.81], 0.4, 0.02, 0.014);
  P.extrude('Glass', [[0.1, 0.825], [0.058, 1.045], [-0.22, 1.055], [-0.22, 0.825]], cab + 0.006, 0);
  P.extrude('Glass', [[-0.29, 0.825], [-0.29, 1.055], [-0.79, 1.065], [-0.81, 0.825]], cab + 0.006, 0);
  P.box('Glass', 0.62, 0.2, 0.012, 0, 0.965, -0.876);
  // chassis rails and a dark underbody
  P.box('Trim', 0.56, 0.12, 1.6, 0, 0.33, 0);
  // flat fenders over the wheels
  const fy = cy + ar + 0.02;
  P.box2('Trim', 0.285, 0.035, 0.68, 0.487, fy, wz + 0.005);
  P.box2('Trim', 0.285, 0.2, 0.035, 0.487, fy - 0.09, 0.205, 0.25);
  P.box2('Trim', 0.285, 0.1, 0.035, 0.487, fy - 0.035, wz + 0.36, -0.6);
  P.box2('Trim', 0.14, 0.035, 0.7, 0.555, fy, -wz);
  P.box2('Trim', 0.14, 0.2, 0.035, 0.555, fy - 0.09, -0.2, -0.25);
  P.box2('Trim', 0.14, 0.14, 0.035, 0.555, fy - 0.06, -0.89, 0.3);
  // bumpers, steps, mirrors
  P.box('Trim', 1.12, 0.11, 0.1, 0, 0.41, 0.885);
  P.box('Trim', 1.06, 0.1, 0.08, 0, 0.39, -0.915);
  P.box2('Trim', 0.11, 0.04, 0.3, 0.52, 0.3, 0);
  P.box2('Trim', 0.05, 0.09, 0.06, 0.525, 0.87, 0.15);
  // tail lights, spare tire, roof light bar, one stubby pipe
  P.box2('TailLight', 0.07, 0.13, 0.03, 0.42, 0.63, -0.882);
  P.cyl('Tire', 0.25, 0.15, 0, 0.67, -0.965, 'z', 12);
  P.cyl('Rim', 0.12, 0.16, 0, 0.67, -0.97, 'z', 8);
  P.box('Trim', 0.72, 0.035, 0.05, 0, 1.145, 0.02);
  for (const x of [-0.26, -0.09, 0.09, 0.26]) P.box('HeadLight', 0.12, 0.07, 0.035, x, 1.17, 0.05);
  P.cyl('Chrome', 0.035, 0.1, -0.3, 0.34, -0.93, 'z', 8);
  return {
    side: 0.625,
    wheels: { fz: wz, rz: -wz, fx: 0.5, rx: 0.5, s: r / WHEEL_R, w: 1.25 },
    deck: { z: -0.72, y: 1.12, w: 0.42, roof: true },
    pipes: [{ x: -0.3, y: 0.34, z: -0.97 }],
    sill: 0.3,
    nose: { z: 0.93, y: 0.37, w: 0.52 },
    tail: { z: -0.95, y: 0.36, w: 0.44 },
    flat: { fy, wz }, // flat fenders: the widebody kit widens these instead of adding round flares
  };
}


// A tiny open-wheel F1 car: low nose, wide front wing, sidepods, halo, airbox and rear wing.
function buildF1(P) {
  const wz = 0.62;
  const r = 0.3;
  // floor and diffuser
  P.box('Trim', 0.86, 0.05, 1.9, 0, 0.17, -0.02);
  P.box('Trim', 0.72, 0.08, 0.24, 0, 0.22, -0.98, -0.18);
  for (const x of [-0.24, -0.08, 0.08, 0.24]) P.box('Trim', 0.02, 0.12, 0.2, x, 0.24, -0.99, -0.18);
  // nose cone down to the front wing
  P.extrude('Paint', [[1.08, 0.22], [1.02, 0.34], [0.62, 0.43], [0.24, 0.5], [0.08, 0.42], [0.12, 0.24], [0.72, 0.2]], 0.16, 0.015);
  P.box('Trim', 1.28, 0.045, 0.2, 0, 0.16, 1.04, 0.08);
  P.box('Paint', 1.12, 0.03, 0.12, 0, 0.23, 0.98, 0.22);
  P.box2('Trim', 0.03, 0.16, 0.24, 0.64, 0.22, 1.02, 0.08);
  // monocoque and cockpit
  P.extrude('Paint', [[0.28, 0.24], [0.24, 0.52], [-0.05, 0.62], [-0.42, 0.58], [-0.58, 0.34], [-0.3, 0.22]], 0.3, 0.025);
  P.box('Trim', 0.34, 0.05, 0.42, 0, 0.6, -0.08);
  P.cyl('Glass', 0.11, 0.05, 0, 0.63, -0.05, 'y', 10); // helmet-ish cockpit top
  // halo: front post plus side bars
  P.cyl('Trim', 0.025, 0.34, 0, 0.66, 0.13, 'z', 6, 0.025, 0.55);
  P.cyl2('Trim', 0.022, 0.42, 0.2, 0.7, -0.06, 'z', 6);
  P.cyl('Trim', 0.022, 0.4, 0, 0.72, -0.26, 'x', 6);
  // sidepods and cooling inlets
  P.box2('Paint', 0.24, 0.24, 0.72, 0.38, 0.36, -0.18, 0, 0.06, 0);
  P.box2('Trim', 0.03, 0.13, 0.3, 0.505, 0.4, 0.08);
  P.box2('Trim', 0.2, 0.03, 0.5, 0.42, 0.24, -0.28, 0, 0.12, 0); // floor edge wing
  // engine cover, shark fin and airbox
  P.extrude('Paint', [[-0.18, 0.55], [-0.3, 0.82], [-0.58, 0.86], [-0.82, 0.62], [-0.86, 0.42], [-0.45, 0.4]], 0.13, 0.015);
  P.box('Trim', 0.16, 0.1, 0.05, 0, 0.86, -0.42);
  P.box('Paint', 0.025, 0.3, 0.42, 0, 0.72, -0.62, -0.08);
  P.cyl('Chrome', 0.035, 0.08, 0, 0.55, -0.88, 'z', 8); // exhaust
  // rear wing
  P.box2('Trim', 0.03, 0.34, 0.08, 0.2, 0.68, -0.9, -0.12);
  P.box('Paint', 0.98, 0.035, 0.2, 0, 0.88, -0.94, 0.18);
  P.box('Paint', 0.9, 0.025, 0.12, 0, 0.97, -1.0, 0.34);
  P.box2('Trim', 0.025, 0.22, 0.26, 0.49, 0.9, -0.96, 0.18);
  P.box('TailLight', 0.07, 0.05, 0.02, 0, 0.62, -1.02);
  // suspension arms to the exposed wheels
  for (const z of [wz, -wz]) {
    P.cyl2('Trim', 0.016, 0.34, 0.42, 0.34, z + 0.08, 'x', 5);
    P.cyl2('Trim', 0.016, 0.34, 0.42, 0.27, z - 0.08, 'x', 5);
  }
  P.box2('Paint', 0.08, 0.04, 0.05, 0.34, 0.58, 0.16); // mirrors
  return {
    side: 0.52,
    wheels: { fz: wz, rz: -wz, fx: 0.56, rx: 0.57, s: r / WHEEL_R, w: 1.35 },
    deck: { z: -0.9, y: 0.82, w: 0.42 },
    pipes: [{ x: 0, y: 0.55, z: -0.94 }],
    sill: 0.2,
    nose: { z: 1.08, y: 0.18, w: 0.62 },
    tail: { z: -1.02, y: 0.24, w: 0.44 },
  };
}

// ---- mods -----------------------------------------------------------------------------------

function addWidebody(P, A) {
  const W = A.wheels;
  const out = 0.1;
  if (A.flat) {
    // 4x4: wider flat fenders with marker lights, and chunkier steps
    const { fy, wz } = A.flat;
    P.box2('Trim', 0.2, 0.045, 0.72, A.side + 0.06, fy + 0.005, wz + 0.005);
    P.box2('Trim', 0.2, 0.045, 0.74, A.side + 0.06, fy + 0.005, -wz);
    P.box2('Trim', 0.2, 0.16, 0.04, A.side + 0.06, fy - 0.07, wz + 0.37, -0.6);
    P.box2('Trim', 0.2, 0.16, 0.04, A.side + 0.06, fy - 0.07, -wz - 0.37, 0.6);
    P.box2('HeadLight', 0.05, 0.03, 0.05, A.side + 0.12, fy - 0.01, wz + 0.37);
    P.box2('Trim', 0.2, 0.05, 0.34, 0.6, A.sill, 0);
    P.box('Chrome', 0.9, 0.03, 0.04, 0, A.nose.y + 0.11, A.nose.z + 0.02);
  } else {
    // bolt-on flares: an arc of chunky segments over each wheel
    const r = WHEEL_R * W.s + 0.085;
    const cy = WHEEL_Y * W.s;
    for (const z of [W.fz, W.rz]) {
      const n = 6;
      for (let i = 0; i < n; i++) {
        const a = (0.12 + (0.76 * (i + 0.5)) / n) * Math.PI;
        const chord = 2 * r * Math.sin((0.76 * Math.PI) / n / 2) + 0.03;
        P.box2('Paint', 0.17, 0.075, chord, A.side + 0.02, cy + Math.sin(a) * r, z + Math.cos(a) * r, Math.PI / 2 - a, 0, 0);
      }
    }
    // skirts, splitter with canards, diffuser fins
    const len = W.fz - W.rz - 2 * (WHEEL_R * W.s + 0.1);
    P.box2('Paint', 0.1, 0.085, len, A.side + 0.045, A.sill + 0.045, (W.fz + W.rz) / 2);
    P.box('Trim', A.nose.w * 2 + 0.3, 0.025, 0.2, 0, A.nose.y, A.nose.z);
    P.box2('Trim', 0.14, 0.02, 0.1, A.nose.w + 0.07, A.nose.y + 0.16, A.nose.z - 0.06, -0.35, 0, 0.3);
    for (const x of [-0.24, -0.08, 0.08, 0.24]) P.box('Trim', 0.02, 0.09, 0.14, x, A.tail.y + 0.02, A.tail.z + 0.02);
    P.box('Trim', A.tail.w * 2 + 0.2, 0.025, 0.14, 0, A.tail.y - 0.02, A.tail.z + 0.03);
  }
  return out;
}

function addWing(P, A, size) {
  const D = A.deck;
  if (size === 1) {
    // a tidy sports spoiler
    const h = 0.15;
    const span = D.w + 0.04;
    P.box2('Trim', 0.03, h, 0.09, D.w * 0.62, D.y + h / 2, D.z, -0.12);
    P.box('Paint', span * 2, 0.03, 0.2, 0, D.y + h + 0.01, D.z - 0.02, 0.14);
    P.box2('Paint', 0.022, 0.1, 0.22, span, D.y + h + 0.015, D.z - 0.02, 0.14);
    return;
  }
  // the XL: wider than the car, taller than the roof, two elements and big end plates
  const h = D.roof ? 0.42 : 0.56;
  const span = A.side + 0.2;
  const z = D.z - (D.roof ? 0.04 : 0.1);
  const lean = -0.32;
  P.box2('Trim', 0.035, h + 0.06, 0.13, D.w * 0.55, D.y + h / 2 - 0.02, z + 0.07, lean);
  P.cyl2('Chrome', 0.014, h * 1.25, D.w * 0.55, D.y + h * 0.5, z + 0.22, 'y', 6, 0.014, -0.75);
  P.box('Paint', span * 2, 0.04, 0.36, 0, D.y + h, z - 0.03, 0.2);
  P.box('Paint', span * 2 - 0.1, 0.03, 0.2, 0, D.y + h + 0.13, z - 0.17, 0.42);
  P.box('Trim', span * 2 - 0.04, 0.035, 0.03, 0, D.y + h + 0.052, z - 0.2, 0.2); // gurney strip
  P.box2('Paint', 0.028, 0.36, 0.48, span, D.y + h + 0.03, z - 0.05, 0.2);
  P.box2('Trim', 0.032, 0.1, 0.48, span, D.y + h - 0.12, z - 0.05, 0.2);
}

// returns the new pipe tips (where the flames come from)
function addPipes(P, A) {
  const tips = [];
  const src = A.pipes.length > 1 ? A.pipes : [{ ...A.pipes[0], x: Math.abs(A.pipes[0].x) }, { ...A.pipes[0], x: -Math.abs(A.pipes[0].x) }];
  for (const t of src) {
    const tilt = 0.26; // kicked up at the back
    const len = 0.4;
    const r = 0.078;
    const cz = t.z - 0.02;
    const cy = t.y + 0.035;
    // the rear end of the pipe sits at center + e * distance
    const ey = Math.sin(tilt);
    const ez = -Math.cos(tilt);
    P.cyl('Chrome', r, len, t.x, cy, cz, 'z', 10, r * 0.9, tilt);
    P.cyl('Chrome', r * 1.18, 0.05, t.x, cy + ey * (len / 2 - 0.02), cz + ez * (len / 2 - 0.02), 'z', 10, r * 1.18, tilt);
    P.cyl('Trim', r * 0.82, 0.012, t.x, cy + ey * (len / 2 + 0.004), cz + ez * (len / 2 + 0.004), 'z', 10, r * 0.82, tilt);
    P.box('Trim', 0.03, 0.09, 0.03, t.x, cy + 0.06, cz + 0.08); // hanger
    tips.push({ x: t.x, y: cy + ey * (len / 2), z: cz + ez * (len / 2) });
  }
  return tips;
}

// ---- putting a car together -----------------------------------------------------------------

// template: the loaded car.glb scene (untouched). Returns { root, pipes, flame, stats }.
// root has the same layout the Car class expects: a 'Car' node with 'Body' and four wheels.
export function buildCarModel(template, lookIn) {
  const look = cleanLook(lookIn);
  if (look.body === 'truck' && truckTemplate) return buildTruck(look);
  if (look.body === 'truck') look.body = 'coupe';
  template.updateMatrixWorld(true);
  const src = template.getObjectByName('Car') || template;
  // a copy of a template part, placed where it sits in the world (our root has no transform)
  const worldClone = (name) => {
    const o = src.getObjectByName(name);
    const c = o.clone(true);
    o.matrixWorld.decompose(c.position, c.quaternion, c.scale);
    return c;
  };
  const materials = {};
  src.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      const name = (m.name || '').replace(/\.\d+$/, '');
      if (!materials[name]) materials[name] = m;
    }
  });
  const root = new THREE.Group();
  root.name = 'Car';
  const P = new Parts();
  let A;
  if (look.body === 'gt') A = buildGT(P);
  else if (look.body === 'trail') A = buildTrail(P);
  else if (look.body === 'f1') { A = buildF1(P); look.kit = 0; look.wing = 0; look.pipes = 0; }
  else {
    const body = worldClone('Body');
    body.name = 'Body';
    root.add(body);
    A = coupeAnchors();
  }
  let track = 0;
  let width = 1;
  if (look.kit) {
    track = addWidebody(P, A);
    width = 1.28;
  }
  if (look.wing) addWing(P, A, look.wing);
  const pipes = look.pipes ? addPipes(P, A) : A.pipes.map((p) => ({ ...p }));
  if (P.by.size) {
    const g = P.group(materials, look.body === 'coupe' ? 'Mods' : 'Body');
    g.userData.own = true; // built here: safe to dispose when the look changes
    root.add(g);
  }
  // wheels: the coupe's, moved and scaled to suit
  const W = A.wheels;
  for (const [name, from, sx, z, x] of [
    ['Wheel_FL', 'Wheel_FL', 1, W.fz, W.fx], ['Wheel_FR', 'Wheel_FR', -1, W.fz, W.fx],
    ['Wheel_RL', 'Wheel_RL', 1, W.rz, W.rx], ['Wheel_RR', 'Wheel_RR', -1, W.rz, W.rx],
  ]) {
    const w = worldClone(from);
    w.name = name;
    w.position.set(sx * (x + track + (W.w * width - 1) * 0.06), WHEEL_Y * W.s, z);
    w.scale.multiply(_s2.set(W.w * width, W.s, W.s));
    root.add(w);
  }
  root.updateMatrixWorld(true);
  // tall builds get a slightly higher chase camera so they don't block the road
  const camLift = (look.wing === 2 ? 0.45 : 0) + (look.body === 'trail' ? 0.2 : 0);
  return { root, pipes, flame: look.pipes ? 1.7 : 1, stats: bodyStats(look.body), look, camLift };
}

// The Blender pickup as-is (no bolt-on mods: they're shaped for the cars).
function buildTruck(lookIn) {
  const look = { ...lookIn, kit: 0, wing: 0, pipes: 0, camber: lookIn.camber || 0 };
  const t = truckTemplate;
  t.updateMatrixWorld(true);
  const src = t.getObjectByName('Truck') || t;
  const root = new THREE.Group();
  root.name = 'Car';
  for (const name of ['Body', 'Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR']) {
    const o = src.getObjectByName(name);
    if (!o) continue;
    const c = o.clone(true);
    o.matrixWorld.decompose(c.position, c.quaternion, c.scale);
    c.name = name;
    root.add(c);
  }
  root.updateMatrixWorld(true);
  const pipes = [{ x: 0.3, y: 0.36, z: -1.0 }, { x: -0.3, y: 0.36, z: -1.0 }];
  return { root, pipes, flame: 1.1, stats: bodyStats('truck'), look, camLift: 0.32 };
}
