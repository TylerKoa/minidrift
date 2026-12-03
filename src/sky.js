// Gradient sky dome with sun/moon + stars, the light rig, fog, environment map and clouds.

import * as THREE from 'three';
import { SKY_KEYS } from './config.js';
import { lerp } from './noise.js';

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
  gl_Position.z = gl_Position.w * 0.99999;
}`;

const FRAG = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunColor;
uniform vec3 uSunDir;
uniform vec3 uGround;
uniform float uNight;
uniform float uTime;
uniform float uEnv;
uniform float uOvercast;
uniform float uFlash;
varying vec3 vDir;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  float t = pow(clamp(h, 0.0, 1.0), 0.5);
  vec3 col = mix(uHorizon, uZenith, t);
  float sd = max(dot(d, uSunDir), 0.0);
  float clear = 1.0 - smoothstep(0.0, 0.75, uOvercast) * 0.97;
  col += uSunColor * (pow(sd, 5.0) * 0.22 + pow(sd, 48.0) * 0.4) * (1.0 - uNight * 0.75) * clear;
  float disc = smoothstep(0.99935, 0.99965, sd);
  vec3 discCol = mix(uSunColor * 2.2 + 0.3, vec3(1.0, 0.98, 0.92) * 1.4, uNight);
  col = mix(col, discCol, disc * (1.0 - uEnv) * clear);
  if (uNight > 0.01 && h > 0.0) {
    vec3 g = floor(d * 170.0);
    float s = hash(g);
    float star = step(0.9962, s) * smoothstep(0.02, 0.3, h);
    float tw = 0.55 + 0.45 * sin(uTime * 1.7 + s * 90.0);
    col += vec3(star * tw * uNight * (1.0 - uEnv)) * 1.6 * (1.0 - uOvercast);
  }
  col += vec3(0.55, 0.6, 0.75) * uFlash * (0.4 + 0.6 * smoothstep(-0.1, 0.5, h));
  col = mix(col, uGround, uEnv * smoothstep(0.02, -0.25, h));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class Sky {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    const u = {
      uZenith: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uSunColor: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uGround: { value: new THREE.Color('#5d6b4a') },
      uNight: { value: 0 },
      uTime: { value: 0 },
      uOvercast: { value: 0 },
      uFlash: { value: 0 },
    };
    this.u = u;
    const makeMat = (env) =>
      new THREE.ShaderMaterial({
        uniforms: { ...u, uEnv: { value: env } },
        vertexShader: VERT,
        fragmentShader: FRAG,
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
      });
    const geo = new THREE.SphereGeometry(1, 48, 24);
    this.dome = new THREE.Mesh(geo, makeMat(0));
    this.dome.scale.setScalar(900);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -10;
    scene.add(this.dome);

    // environment capture scene
    this.envScene = new THREE.Scene();
    this.envScene.add(new THREE.Mesh(geo, makeMat(1)));
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envRT = null;
    this.envT = -1;

    this.sun = new THREE.DirectionalLight('#ffffff', 2.5);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    this.shadowSize = 42;
    sc.left = -this.shadowSize;
    sc.right = this.shadowSize;
    sc.top = this.shadowSize;
    sc.bottom = -this.shadowSize;
    sc.near = 1;
    sc.far = 320;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    scene.add(this.sun, this.sun.target);

    this.hemi = new THREE.HemisphereLight('#ffffff', '#555555', 0.9);
    scene.add(this.hemi);

    scene.fog = new THREE.Fog('#ffffff', 80, 450);
    this.state = {};
    this.sunDir = new THREE.Vector3();
    this.clouds = [];
    this.time = 0;
    this.night = 0;
    this.t = 0;
    this.w = { overcast: 0, fog: 0, flash: 0 };
    this.indoor = 0; // 0 outside .. 1 inside a toy room (no fog wall, warm room light)
    this.envO = 0;
    this._keys = SKY_KEYS.map((k) => ({
      ...k,
      zenithC: new THREE.Color(k.zenith),
      horizonC: new THREE.Color(k.horizon),
      sunC: new THREE.Color(k.sun),
      hemiSkyC: new THREE.Color(k.hemiSky),
      hemiGroundC: new THREE.Color(k.hemiGround),
    }));
  }

  setTime(t) {
    this.t = ((t % 1) + 1) % 1;
    this._apply();
  }

  // w: weather values { overcast, fog, flash } (see weather.js)
  setWeather(w) {
    this.w.overcast = w.overcast;
    this.w.fog = w.fog;
    this.w.flash = w.flash;
    this._apply();
  }

  setIndoor(v) {
    if (Math.abs(v - this.indoor) < 0.004 && !(v === 0 && this.indoor > 0)) return;
    this.indoor = v;
    for (const c of this.clouds) c.mesh.visible = v < 0.5;
    this._apply();
  }

  _apply() {
    const t = this.t;
    const K = this._keys;
    let i = 0;
    while (i < K.length - 2 && K[i + 1].t < t) i++;
    const a = K[i];
    const b = K[i + 1];
    const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
    const u = this.u;
    const o = this.w.overcast;
    const fogW = this.w.fog;
    const flash = this.w.flash;

    const grey = (c, amount, dark) => {
      const l = c.r * 0.3 + c.g * 0.55 + c.b * 0.15;
      _c.setRGB(l * 0.97, l, l * 1.06);
      return c.lerp(_c, amount).multiplyScalar(dark);
    };
    grey(u.uZenith.value.copy(a.zenithC).lerp(b.zenithC, f), o * 0.85, 1 - 0.38 * o);
    grey(u.uHorizon.value.copy(a.horizonC).lerp(b.horizonC, f), o * 0.75, 1 - 0.22 * o);
    u.uSunColor.value.copy(a.sunC).lerp(b.sunC, f);
    const elev = THREE.MathUtils.degToRad(lerp(a.elev, b.elev, f));
    const az = lerp(a.az, b.az, f);
    this.sunDir.set(Math.cos(elev) * Math.sin(az), Math.sin(elev), Math.cos(elev) * Math.cos(az)).normalize();
    u.uSunDir.value.copy(this.sunDir);
    this.night = lerp(a.night, b.night, f);
    u.uNight.value = this.night;
    u.uOvercast.value = o;
    u.uFlash.value = flash;

    this.sun.color.copy(u.uSunColor.value);
    this.sun.intensity = lerp(a.sunI, b.sunI, f) * (1 - 0.88 * o);
    grey(this.hemi.color.copy(a.hemiSkyC).lerp(b.hemiSkyC, f), o * 0.6, 1);
    this.hemi.groundColor.copy(a.hemiGroundC).lerp(b.hemiGroundC, f);
    this.hemi.intensity = lerp(a.hemiI, b.hemiI, f) * (1 + 0.12 * o) + flash * 2.6;
    if (flash > 0) this.hemi.color.lerp(_flashC, Math.min(1, flash));
    u.uGround.value.copy(this.hemi.groundColor).multiplyScalar(0.8);
    this.scene.fog.color.copy(u.uHorizon.value);
    this.scene.fog.near = lerp(a.fogNear, b.fogNear, f) * lerp(1, 0.05, fogW);
    this.scene.fog.far = lerp(a.fogFar, b.fogFar, f) * lerp(1, 0.16, fogW);
    this.scene.environmentIntensity = lerp(a.envI, b.envI, f) * (1 - 0.2 * o);

    // inside a toy room: the far wall should stay visible, and at night the room lights are on
    const ind = this.indoor;
    if (ind > 0) {
      const fog = this.scene.fog;
      _c.copy(_roomC).multiplyScalar(1 - 0.6 * this.night);
      fog.color.lerp(_c, ind);
      fog.near = lerp(fog.near, 320, ind);
      fog.far = lerp(fog.far, 2600, ind);
      const lamp = ind * this.night;
      this.hemi.color.lerp(_lampC, lamp * 0.8);
      this.hemi.groundColor.lerp(_lampGroundC, lamp * 0.7);
      this.hemi.intensity = lerp(this.hemi.intensity, Math.max(this.hemi.intensity, 1.45), ind);
      this.scene.environmentIntensity = lerp(this.scene.environmentIntensity, Math.max(this.scene.environmentIntensity, 0.7), lamp);
    }

    // refresh the environment map when the sky has changed enough
    if (this.envT < 0 || Math.abs(t - this.envT) > 0.004 || Math.abs(o - this.envO) > 0.04) {
      const keepFlash = u.uFlash.value;
      u.uFlash.value = 0;
      const rt = this.pmrem.fromScene(this.envScene, 0, 0.1, 10);
      u.uFlash.value = keepFlash;
      if (this.envRT) this.envRT.dispose();
      this.envRT = rt;
      this.scene.environment = rt.texture;
      this.envT = t;
      this.envO = o;
    }
  }

  // follow the camera / car
  update(dt, camera, focus) {
    this.time += dt;
    this.u.uTime.value = this.time;
    this.dome.position.copy(camera.position);

    // snap shadow camera to texels so shadows don't shimmer
    const d = this.sunDir;
    const texel = (this.shadowSize * 2) / this.sun.shadow.mapSize.x;
    const up = Math.abs(d.y) > 0.99 ? _X : _UP;
    _r.crossVectors(up, d).normalize();
    _u.crossVectors(d, _r).normalize();
    const fr = Math.round(focus.dot(_r) / texel) * texel;
    const fu = Math.round(focus.dot(_u) / texel) * texel;
    const fd = focus.dot(d);
    _t.copy(_r).multiplyScalar(fr).addScaledVector(_u, fu).addScaledVector(d, fd);
    this.sun.target.position.copy(_t);
    this.sun.position.copy(_t).addScaledVector(d, 150);
    this.sun.target.updateMatrixWorld();

    for (const c of this.clouds) {
      c.mesh.position.x += c.speed * dt;
      const dx = c.mesh.position.x - camera.position.x;
      const dz = c.mesh.position.z - camera.position.z;
      if (dx * dx + dz * dz > 700 * 700) this._placeCloud(c, camera.position, true);
    }
  }

  initClouds(geometry, material, center) {
    if (!geometry) return;
    for (let i = 0; i < 26; i++) {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      const c = { mesh, speed: 1.5 + Math.random() * 2 };
      this._placeCloud(c, center, false);
      this.scene.add(mesh);
      this.clouds.push(c);
    }
  }

  _placeCloud(c, center, edge) {
    const a = Math.random() * Math.PI * 2;
    const r = edge ? 560 + Math.random() * 100 : 60 + Math.random() * 580;
    c.mesh.position.set(center.x + Math.cos(a) * r, 70 + Math.random() * 60, center.z + Math.sin(a) * r);
    const s = 4 + Math.random() * 5;
    c.mesh.scale.set(s, s * (0.8 + Math.random() * 0.4), s);
    c.mesh.rotation.y = Math.random() * Math.PI * 2;
  }
}

const _UP = new THREE.Vector3(0, 1, 0);
const _X = new THREE.Vector3(1, 0, 0);
const _r = new THREE.Vector3();
const _u = new THREE.Vector3();
const _t = new THREE.Vector3();
const _c = new THREE.Color();
const _flashC = new THREE.Color('#dfe8ff');
const _roomC = new THREE.Color('#F4E6CF');
const _lampC = new THREE.Color('#FFE2B0');
const _lampGroundC = new THREE.Color('#B98A5A');
