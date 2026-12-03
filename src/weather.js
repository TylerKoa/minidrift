// Weather: clear, rain, storm, snow, fog, or auto (changes on its own, snows in Frosty Pass).
// Owns the smoothly blended weather values plus the rain/snow particles and lightning timing.
// Other systems read `weather.v` (overcast, rain, snow, fog, wet, cover, grip, wind, flash).

import * as THREE from 'three';
import { damp } from './noise.js';

export const WEATHERS = [
  { key: 'auto', name: 'auto' },
  { key: 'clear', name: 'clear' },
  { key: 'rain', name: 'rain' },
  { key: 'storm', name: 'storm' },
  { key: 'snow', name: 'snow' },
  { key: 'fog', name: 'fog' },
];

// target values per weather type
const TYPES = {
  clear: { overcast: 0, rain: 0, snow: 0, fog: 0, wind: 0, grip: 1, wetT: 0, coverT: 0 },
  rain: { overcast: 0.72, rain: 1, snow: 0, fog: 0.3, wind: 0.25, grip: 0.86, wetT: 1, coverT: 0 },
  storm: { overcast: 1, rain: 1.7, snow: 0, fog: 0.5, wind: 1, grip: 0.8, wetT: 1, coverT: 0 },
  snow: { overcast: 0.55, rain: 0, snow: 1, fog: 0.42, wind: 0.2, grip: 0.74, wetT: 0.25, coverT: 1 },
  fog: { overcast: 0.4, rain: 0, snow: 0, fog: 1, wind: 0, grip: 0.97, wetT: 0.15, coverT: 0 },
};

const AUTO_POOL = ['clear', 'clear', 'clear', 'rain', 'fog', 'clear', 'storm', 'rain', 'snow'];
const AUTO_NOTES = {
  clear: 'skies clearing up',
  rain: 'rain rolling in',
  storm: 'storm incoming',
  snow: 'snow is falling',
  fog: 'fog settling in',
};

const _indoorT = {};
function indoorTargets(T, ind) {
  const o = _indoorT;
  for (const key in T) o[key] = T[key] * (1 - ind);
  o.grip = T.grip + (1 - T.grip) * ind;
  return o;
}

// ---- particles ----------------------------------------------------------------------------

const PRECIP_VERT = /* glsl */ `
attribute vec4 aSeed;
uniform vec3 uCam;
uniform vec3 uBox;
uniform vec3 uVel;
uniform float uTime;
uniform float uLen;
uniform float uSize;
varying float vAlpha;
#include <fog_pars_vertex>
void main() {
  vec3 boxMin = uCam - uBox * 0.5;
  vec3 drift = uVel * uTime;
  #ifdef SNOW
    drift.x += sin(uTime * (0.6 + aSeed.w) + aSeed.w * 40.0) * 0.8;
    drift.z += cos(uTime * (0.5 + aSeed.w * 0.7) + aSeed.w * 25.0) * 0.8;
  #endif
  vec3 p = boxMin + mod(aSeed.xyz * uBox + drift - boxMin, uBox);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  #ifdef SNOW
    float s = uSize * (0.6 + aSeed.w * 0.8);
    mv.xy += position.xy * s;
  #else
    vec4 mv2 = modelViewMatrix * vec4(p + normalize(uVel) * uLen, 1.0);
    vec2 d = mv2.xy - mv.xy;
    vec2 n = normalize(vec2(-d.y, d.x) + 1e-5);
    mv = mix(mv, mv2, position.y + 0.5);
    mv.xy += n * position.x * uSize;
  #endif
  vec4 mvPosition = mv;
  gl_Position = projectionMatrix * mvPosition;
  // fade near the box edges and very close to the lens
  vec3 rel = abs(p - uCam) / (uBox * 0.5);
  float edge = 1.0 - smoothstep(0.7, 1.0, max(rel.x, max(rel.y, rel.z)));
  #ifdef SNOW
    vAlpha = edge * smoothstep(1.0, 3.2, -mv.z);
  #else
    vAlpha = edge * smoothstep(1.4, 4.5, -mv.z);
  #endif
  #include <fog_vertex>
}`;

const PRECIP_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying float vAlpha;
#include <fog_pars_fragment>
void main() {
  gl_FragColor = vec4(uColor, uOpacity * vAlpha);
  #include <fog_fragment>
}`;

function makePrecip(count, snow) {
  const quad = new THREE.BufferGeometry();
  if (snow) {
    // little diamond flake
    quad.setAttribute('position', new THREE.Float32BufferAttribute([0, 0.5, 0, -0.5, 0, 0, 0.5, 0, 0, -0.5, 0, 0, 0, -0.5, 0, 0.5, 0, 0], 3));
  } else {
    quad.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = null;
  geo.setAttribute('position', quad.attributes.position);
  const seeds = new Float32Array(count * 4);
  for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  geo.instanceCount = 0;
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uCam: { value: new THREE.Vector3() },
      uBox: { value: snow ? new THREE.Vector3(46, 26, 46) : new THREE.Vector3(36, 22, 36) },
      uVel: { value: snow ? new THREE.Vector3(0.4, -2.2, 0.2) : new THREE.Vector3(0, -24, 0) },
      uTime: { value: 0 },
      uLen: { value: 0.7 },
      uSize: { value: snow ? 0.09 : 0.022 },
      uColor: { value: snow ? new THREE.Color('#ffffff') : new THREE.Color('#d8e6f5') },
      uOpacity: { value: 0 },
    },
  ]);
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: PRECIP_VERT,
    fragmentShader: PRECIP_FRAG,
    defines: snow ? { SNOW: 1 } : {},
    transparent: true,
    depthWrite: false,
    fog: true,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return { mesh, geo, mat, count };
}

// ---- weather ------------------------------------------------------------------------------

export class Weather {
  constructor(scene) {
    this.mode = 'auto';
    this.type = 'clear'; // what's actually happening right now
    this.v = { overcast: 0, rain: 0, snow: 0, fog: 0, wind: 0, grip: 1, wet: 0, cover: 0, flash: 0 };
    this.rain = makePrecip(9000, false);
    this.snow = makePrecip(5000, true);
    scene.add(this.rain.mesh, this.snow.mesh);
    this.time = 0;
    this.autoTimer = 70; // first auto change after a calm start
    this.autoNote = null;
    this.bolt = 8;
    this.flashSeq = [];
    this.thunder = []; // delays (s) until thunder sounds, consumed by main
    this.snapNext = true;
    this.indoor = 0; // set by main: 0 outside .. 1 inside a toy room (no rain indoors)
  }

  setMode(mode, biomeKey) {
    this.mode = mode;
    if (mode === 'auto') {
      this.type = biomeKey === 'snow' ? 'snow' : 'clear';
      this.autoTimer = 70 + Math.random() * 50;
    } else this.type = mode;
  }

  // instantly jump to the current targets (used on load so you don't start mid-transition)
  snap() {
    this.snapNext = true;
  }

  update(dt, camPos, biomeKey) {
    this.time += dt;
    const v = this.v;

    const ind = this.indoor;
    if (this.mode === 'auto') {
      if (ind < 0.5) this.autoTimer -= dt;
      let next = null;
      if (biomeKey === 'snow' && this.type !== 'snow') next = 'snow';
      else if (biomeKey !== 'snow' && this.type === 'snow') next = 'clear';
      else if (this.autoTimer <= 0 && biomeKey !== 'snow') {
        const pool = AUTO_POOL.filter((k) => k !== this.type && (k !== 'snow' || biomeKey === 'snow'));
        next = pool[Math.floor(Math.random() * pool.length)];
      }
      if (next) {
        this.type = next;
        this.autoTimer = 80 + Math.random() * 90;
        this.autoNote = AUTO_NOTES[next];
      }
    }

    const T = ind > 0.02 ? indoorTargets(TYPES[this.type] || TYPES.clear, ind) : TYPES[this.type] || TYPES.clear;
    const k = (this.snapNext ? 1e6 : 1) * (1 + ind * 3);
    v.overcast = damp(v.overcast, T.overcast, 0.35 * k, dt);
    v.rain = damp(v.rain, T.rain, 0.45 * k, dt);
    v.snow = damp(v.snow, T.snow, 0.4 * k, dt);
    v.fog = damp(v.fog, T.fog, 0.3 * k, dt);
    v.wind = damp(v.wind, T.wind, 0.4 * k, dt);
    v.grip = damp(v.grip, T.grip, 0.5 * k, dt);
    // the road gets wet fast and dries slowly; snow piles up slowly and melts a bit faster
    v.wet = damp(v.wet, Math.max(T.wetT, Math.min(1, v.rain)), (T.wetT > v.wet ? 0.5 : 0.08) * k, dt);
    v.cover = damp(v.cover, T.coverT, (T.coverT > v.cover ? 0.12 : 0.1) * k, dt);
    this.snapNext = false;

    // lightning (storms only)
    v.flash = 0;
    if (this.type === 'storm' && v.overcast > 0.8 && ind < 0.5) {
      this.bolt -= dt;
      if (this.bolt <= 0) {
        this.bolt = 6 + Math.random() * 11;
        const t0 = this.time;
        this.flashSeq = [
          { t: t0, a: 1 },
          { t: t0 + 0.09, a: 0.25 },
          { t: t0 + 0.16, a: 0.85 },
          { t: t0 + 0.42, a: 0 },
        ];
        this.thunder.push(0.4 + Math.random() * 1.6);
      }
    }
    if (this.flashSeq.length) {
      const s = this.flashSeq;
      const t = this.time;
      if (t > s[s.length - 1].t) this.flashSeq = [];
      else {
        for (let i = 0; i < s.length - 1; i++) {
          if (t >= s[i].t && t < s[i + 1].t) {
            const f = (t - s[i].t) / (s[i + 1].t - s[i].t);
            v.flash = s[i].a + (s[i + 1].a - s[i].a) * f;
            break;
          }
        }
      }
    }

    // particles
    const r = this.rain;
    const ru = r.mat.uniforms;
    ru.uCam.value.copy(camPos);
    ru.uTime.value = this.time % 1000;
    ru.uVel.value.set(v.wind * 7, -24, v.wind * 2.5);
    ru.uOpacity.value = Math.min(1, v.rain) * 0.42;
    r.geo.instanceCount = Math.floor(r.count * Math.min(1, v.rain / 1.7) * (v.rain > 0.02 ? 1 : 0));
    r.mesh.visible = r.geo.instanceCount > 0;

    const sn = this.snow;
    const su = sn.mat.uniforms;
    su.uCam.value.copy(camPos);
    su.uTime.value = this.time % 1000;
    su.uVel.value.set(0.4 + v.wind * 4, -2.2, 0.2 + v.wind * 1.5);
    su.uOpacity.value = Math.min(1, v.snow) * 0.9;
    sn.geo.instanceCount = Math.floor(sn.count * Math.min(1, v.snow) * (v.snow > 0.02 ? 1 : 0));
    sn.mesh.visible = sn.geo.instanceCount > 0;
  }

  takeNote() {
    const n = this.autoNote;
    this.autoNote = null;
    return n;
  }
}
