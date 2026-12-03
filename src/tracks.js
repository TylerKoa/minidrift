// The three race tracks. Layouts are fixed (so lap times mean something); everything is in
// meters. Positions along a track ("at") are meters from the start line in racing direction.
// Lateral offsets ("lat") are + to the left of the racing direction.

import { makeSimplex } from './noise.js?v=reverse-fix-1';

// Polygon with rounded corners -> dense point list (straights + quadratic arcs).
function rounded(verts, radius, spacing = 14) {
  const n = verts.length;
  const out = [];
  const corners = [];
  for (let i = 0; i < n; i++) {
    const p = verts[(i - 1 + n) % n];
    const v = verts[i];
    const nx = verts[(i + 1) % n];
    const r = Array.isArray(radius) ? radius[i] : radius;
    const din = [v[0] - p[0], v[1] - p[1]];
    const dout = [nx[0] - v[0], nx[1] - v[1]];
    const li = Math.hypot(din[0], din[1]);
    const lo = Math.hypot(dout[0], dout[1]);
    const a = [v[0] - (din[0] / li) * r, v[1] - (din[1] / li) * r];
    const b = [v[0] + (dout[0] / lo) * r, v[1] + (dout[1] / lo) * r];
    corners.push({ a, v, b });
  }
  for (let i = 0; i < n; i++) {
    const c = corners[i];
    // arc
    for (let s = 0; s < 6; s++) {
      const t = s / 6;
      const u = 1 - t;
      out.push([u * u * c.a[0] + 2 * u * t * c.v[0] + t * t * c.b[0], u * u * c.a[1] + 2 * u * t * c.v[1] + t * t * c.b[1]]);
    }
    // straight to the next corner
    const d = corners[(i + 1) % n];
    const len = Math.hypot(d.a[0] - c.b[0], d.a[1] - c.b[1]);
    const m = Math.max(1, Math.round(len / spacing));
    for (let s = 0; s < m; s++) {
      const t = s / m;
      out.push([c.b[0] + (d.a[0] - c.b[0]) * t, c.b[1] + (d.a[1] - c.b[1]) * t]);
    }
  }
  return out;
}

const woodsNoise = makeSimplex(424242);

export const TRACKS = [
  {
    key: 'woods',
    name: 'Mudwood Trail',
    blurb: 'muddy dirt road through the pines. jumps, puddles, hills',
    style: 'dirt',
    weatherKey: 'autumn',
    halfWidth: 5.6,
    laps: 3,
    startShift: 50,
    points: [
      [0, -40], [0, 60], [8, 130], [40, 190], [100, 215], [160, 195], [185, 140], [215, 90],
      [275, 80], [325, 115], [345, 185], [320, 255], [255, 295], [175, 310], [95, 330],
      [20, 345], [-60, 320], [-110, 260], [-105, 190], [-140, 130], [-185, 80], [-190, 10],
      [-160, -55], [-100, -95], [-40, -90],
    ],
    elevation: (x, z) => 7 * woodsNoise(x / 210, z / 210) + 2.5 * woodsNoise(x / 90 + 3, z / 90),
    smoothY: 34,
    ground: { grass: ['#6E9A4A', '#668F45', '#76A250', '#5F8840'], dirt: '#A07A52', dirt2: '#8E6A45', edge: '#7D6A43', mud: '#5A3F2A' },
    ramps: [
      { at: 70, lat: 0, hw: 2.6, len: 5, h: 1.5 },
      { at: 790, lat: 1.0, hw: 2.6, len: 5, h: 1.5 },
      { at: 1440, lat: -0.8, hw: 2.6, len: 5, h: 1.5 },
    ],
    pads: [
      { at: 25, lat: -2.6 },
      { at: 745, lat: -2.4 },
      { at: 950, lat: -2.2 },
      { at: 1050, lat: 2.4 },
    ],
    mud: [
      { at: 250, lat: 1.5, ra: 7, rl: 2.6 },
      { at: 420, lat: -2.0, ra: 8, rl: 2.4 },
      { at: 640, lat: 0, ra: 6, rl: 3.2 },
      { at: 870, lat: 2.2, ra: 9, rl: 2.2 },
      { at: 1100, lat: -1.4, ra: 7, rl: 2.8 },
      { at: 1360, lat: 1.8, ra: 8, rl: 2.4 },
      { at: 1600, lat: -2.2, ra: 6, rl: 2.4 },
    ],
  },
  {
    key: 'gp',
    name: 'Sunset Grand Prix',
    blurb: 'wide, fast circuit with kerbs, a hairpin and long straights',
    style: 'circuit',
    weatherKey: 'meadow',
    halfWidth: 7.2,
    laps: 3,
    startShift: 60,
    points: [
      [0, -170], [0, -60], [0, 60], [0, 170], [12, 240], [60, 272], [140, 275], [200, 252],
      [235, 205], [282, 190], [330, 215], [378, 200], [400, 150], [402, 40], [402, -80],
      [398, -180], [372, -238], [322, -248], [290, -212], [292, -150], [270, -95], [215, -78],
      [170, -105], [150, -160], [118, -210], [70, -250], [22, -236],
    ],
    ground: { grass: ['#79B84E', '#71B048', '#80BF55', '#6CA944'], gravel: '#D8C79C', asphalt: '#454856' },
    ramps: [
      { at: 440, lat: 0, hw: 3, len: 5.5, h: 1.6 },
      { at: 950, lat: 0, hw: 3, len: 5.5, h: 1.6 },
    ],
    pads: [
      { at: 130, lat: 3.2 },
      { at: 160, lat: -3.2 },
      { at: 840, lat: 0 },
      { at: 1080, lat: 3 },
      { at: 1835, lat: -2.8 },
    ],
    mud: [],
  },
  {
    key: 'city',
    name: 'Downtown Rush',
    blurb: 'busy city streets. dodge the traffic, jump the plazas',
    style: 'city',
    weatherKey: 'lavender',
    halfWidth: 8,
    laps: 3,
    startShift: 100,
    points: rounded(
      [
        [0, -100], [0, 190], [115, 190], [115, 95], [225, 95], [225, 265], [340, 265],
        [340, -100], [210, -100], [210, 0], [110, 0], [110, -100],
      ],
      [22, 24, 20, 20, 20, 22, 24, 26, 20, 18, 18, 20],
    ),
    ground: { asphalt: '#3E414D', sidewalk: '#B9B4AE', curb: '#8E8A86', grass: ['#7FB65A', '#78AE52'] },
    ramps: [
      { at: 95, lat: 0, hw: 2.8, len: 5.5, h: 1.5 },
      { at: 870, lat: 0, hw: 2.8, len: 5.5, h: 1.5 },
    ],
    pads: [
      { at: 20, lat: 2.6 },
      { at: 525, lat: -2.4 },
      { at: 800, lat: 2.4 },
      { at: 960, lat: -2.4 },
    ],
    mud: [],
    traffic: { count: 16, lanes: [-6, 6], speed: [7, 11] },
  },
];

export const DIFFICULTIES = [
  { key: 'easy', name: 'easy', top: 0.86, accel: 0.85, corner: 0.8, boost: 0.15, mistakes: 0.6, band: 0.05 },
  { key: 'normal', name: 'normal', top: 0.95, accel: 0.95, corner: 0.92, boost: 0.45, mistakes: 0.3, band: 0.04 },
  { key: 'hard', name: 'hard', top: 1.01, accel: 1.0, corner: 1.0, boost: 0.85, mistakes: 0.08, band: 0.035 },
];

export const RIVALS = [
  { name: 'Pip', paint: '#7FD6B3' },
  { name: 'Biscuit', paint: '#F59BB8' },
  { name: 'Noodle', paint: '#6FB5F0' },
  { name: 'Maple', paint: '#E0413F' },
  { name: 'Zippy', paint: '#3B4A8C' },
  { name: 'Tofu', paint: '#F4F1EA' },
  { name: 'Clementine', paint: '#FF7A45' },
  { name: 'Waffles', paint: '#F2B33D' },
];
