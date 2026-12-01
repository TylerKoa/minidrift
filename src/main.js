// Mini Drift: wires the world, car, sky, post, audio, input and UI together and runs the loop.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BIOMES, PAINTS, VIBES, TERRAIN, ROAD } from './config.js';
import { World } from './world.js';
import { PropLibrary } from './props.js';
import { Car, VEHICLES, carSnow } from './car.js';
import { Sky } from './sky.js';
import { Post } from './post.js';
import { Skids, DriftSmoke } from './effects.js';
import { AudioSystem } from './audio.js';
import { Input } from './input.js';
import { DriftScore, tierFor } from './score.js';
import { UI } from './ui.js';
import { Weather } from './weather.js';
import { MiniMap } from './minimap.js';
import { clamp, damp, dampAngle, wrapAngle } from './noise.js';

const STEP = 1 / 120;
const DAY_LENGTH = 720; // seconds for a full day when the day cycle is on
const SETTINGS_KEY = 'minidrift.settings';
const BEST_KEY = 'minidrift.best';

// ---- settings -----------------------------------------------------------------------------

const DEFAULTS = { vehicle: 'car', glow: 'rainbow', smoke: 'cloud', paint: 'chicane', vibe: 'golden', weather: 'auto', autoCycle: false, camera: 'chase', tilt: 1, musicVol: 0.6, sfxVol: 0.8, music: true };
function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    return { ...DEFAULTS, ...s };
  } catch {
    return { ...DEFAULTS };
  }
}
function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* private mode etc. */
  }
}
function loadBest() {
  try {
    return Math.max(0, Number(localStorage.getItem(BEST_KEY)) || 0);
  } catch {
    return 0;
  }
}
function saveBest(v) {
  try {
    localStorage.setItem(BEST_KEY, String(Math.floor(v)));
  } catch {
    /* ignore */
  }
}

const settings = loadSettings();

// ---- renderer / scene ---------------------------------------------------------------------

const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.25, 1500);
camera.position.set(0, 4, -10);

// phones/tablets get touch buttons and a lighter render
const COARSE = matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches;

function pixelRatio() {
  let pr = Math.min(devicePixelRatio || 1, COARSE ? 1.5 : 2);
  const px = innerWidth * innerHeight * pr * pr;
  const cap = COARSE ? 2.0e6 : 4.2e6;
  if (px > cap) pr *= Math.sqrt(cap / px);
  return Math.max(0.75, pr);
}
renderer.setPixelRatio(pixelRatio());
renderer.setSize(innerWidth, innerHeight);

const sky = new Sky(scene, renderer);
if (COARSE) sky.sun.shadow.mapSize.set(1024, 1024);
const post = new Post(renderer, scene, camera);
post.setSize(innerWidth, innerHeight, renderer.getPixelRatio());

const skids = new Skids(scene);
const smoke = new DriftSmoke(scene);
// tracks pressed into snow: bluish grey, long lasting, faded by the amount of snow cover
const tracks = new Skids(scene, 6000, { tint: '#7E8AA3', hold: 40, fade: 20, minSeg: 0.5, alpha: 0.55 });
const audio = new AudioSystem();
audio.musicOn = settings.music;
audio.setMusicVolume(settings.musicVol);
audio.setSfxVolume(settings.sfxVol);
const input = new Input();
const weather = new Weather(scene);
input.bindTouch(document.getElementById('touch'));
const touchEl = document.getElementById('touch');
let touchMode = false;
let touchShown = false;
function enableTouch() {
  if (touchMode) return;
  touchMode = true;
  input.touchMode = true;
  document.body.classList.add('touch-mode');
  document.getElementById('title-foot').textContent = 'tap start. arrows steer, hold drift to slide. gas is automatic.';
}
if (COARSE) enableTouch();
window.addEventListener('touchstart', enableTouch, { once: true, passive: true });
const minimap = new MiniMap(document.getElementById('minimap'));
const score = new DriftScore(loadBest());

let world = null;
let car = null;
let lib = null;
let state = 'loading'; // loading | title | play | pause | rebuilding
let cruise = false;
let hudOn = true;
let skyT = (VIBES.find((v) => v.key === settings.vibe) || VIBES[2]).t;
let playTime = 0;
let biomeShown = -1;
let shake = 0;
let lastHint = 0;

const ui = new UI({
  onStart: () => startPlay(),
  onResume: () => setPause(false),
  onNewRoad: () => newRoad(),
  onPaint: (key) => {
    settings.paint = key;
    applyPaint();
    audio.start();
    audio.click();
    saveSettings();
    ui.sync(settings);
  },
  onVibe: (key) => {
    const v = VIBES.find((x) => x.key === key);
    if (!v) return;
    settings.vibe = key;
    settings.autoCycle = false;
    skyT = v.t;
    sky.setTime(skyT);
    audio.start();
    audio.click();
    saveSettings();
    ui.sync(settings);
  },
  onCycle: (on) => {
    settings.autoCycle = on;
    audio.click();
    saveSettings();
    ui.sync(settings);
  },
  onCamera: (mode) => {
    settings.camera = mode;
    audio.click();
    saveSettings();
    ui.sync(settings);
  },
  onTilt: (v) => {
    settings.tilt = v;
    audio.click();
    saveSettings();
    ui.sync(settings);
  },
  onMusicVol: (v) => {
    settings.musicVol = v;
    audio.setMusicVolume(v);
    saveSettings();
  },
  onVehicle: (key) => {
    if (!rides[key]) return;
    settings.vehicle = key;
    switchVehicle(key);
    audio.start();
    audio.click();
    saveSettings();
    ui.sync(settings);
  },
  onGlow: (key) => {
    settings.glow = key;
    applyPaint();
    audio.start();
    audio.click();
    saveSettings();
    ui.sync(settings);
  },
  onSmoke: (key) => {
    settings.smoke = key;
    audio.start();
    audio.click();
    saveSettings();
    ui.sync(settings);
    // little preview puff so you see the style right away
    if (car) for (let i = 0; i < 6; i++) smoke.emit(key, car.x, car.y + 0.3, car.z, car.vx, car.vz, 0.6, sky.night);
  },
  onWeather: (key) => {
    settings.weather = key;
    weather.setMode(key, biomeKey());
    audio.start();
    audio.click();
    saveSettings();
    ui.sync(settings);
  },
  onSfxVol: (v) => {
    settings.sfxVol = v;
    audio.setSfxVolume(v);
    saveSettings();
  },
});
ui.sync(settings);

// Audio needs a user gesture; start it on the first one anywhere.
const wake = () => audio.start();
window.addEventListener('pointerdown', wake);
window.addEventListener('keydown', wake);

function applyPaint() {
  const p = PAINTS.find((x) => x.key === settings.paint) || PAINTS[0];
  if (!car) return;
  car.setPaint(p.color);
  car.setGlow(settings.glow || 'off');
}

// vehicles: GLB scenes kept as templates; each spawn gets its own clone
const rides = { car: null, truck: null };
function makeVehicle(key) {
  const k = rides[key] ? key : 'car';
  return new Car(rides[k] ? rides[k].clone(true) : null, VEHICLES[k]);
}
function switchVehicle(key) {
  const old = car;
  car = makeVehicle(key);
  scene.add(car.root);
  if (old) {
    car.copyStateFrom(old);
    old.dispose();
  }
  applyPaint();
  car.updateVisual(0.016, world, sky.night);
  skids.breakTrail(0);
  skids.breakTrail(1);
  for (let i = 0; i < 4; i++) tracks.breakTrail(i);
}

// ---- loading ------------------------------------------------------------------------------

function loadGLB(url) {
  return new Promise((resolve) => {
    new GLTFLoader().load(
      url,
      (g) => resolve(g.scene),
      undefined,
      (err) => {
        console.warn(`Could not load ${url}, using a fallback.`, err);
        resolve(null);
      },
    );
  });
}

const frame = () => new Promise((r) => requestAnimationFrame(() => r()));

// Build all chunks around the car before showing it. Progress goes from p0 to p1.
async function buildAround(x, z, idx, p0, p1) {
  let guess = 220;
  for (let i = 0; i < 400; i++) {
    const before = world.terrainChunks.size + world.propChunks.size + world.roadChunks.size;
    world.update(0, x, z, idx, 10);
    const after = world.terrainChunks.size + world.propChunks.size + world.roadChunks.size;
    ui.setLoading(p0 + (p1 - p0) * Math.min(1, after / guess));
    if (after === before) break;
    if (after > guess) guess = after + 20;
    await frame();
  }
  ui.setLoading(p1);
}

function makeWorld(seed) {
  world = new World(scene, seed, lib);
  const startIdx = world.road.indexAtZ(-150);
  car.resetTo(world.road, startIdx);
  car.step(STEP, { throttle: 0, brake: 0, steer: 0, handbrake: false }, world);
  car.updateVisual(STEP, world, sky.night);
  // start rolling so the title screen has motion
  const s = Math.sin(car.yaw);
  const c = Math.cos(car.yaw);
  car.vx = s * 12;
  car.vz = c * 12;
  return startIdx;
}

let cloudMat = null;

async function boot() {
  ui.setLoading(0.04);
  const [carRoot, truckRoot, propsRoot] = await Promise.all([
    loadGLB('./assets/models/car.glb'),
    loadGLB('./assets/models/truck.glb'),
    loadGLB('./assets/models/props.glb'),
  ]);
  ui.setLoading(0.2);
  rides.car = carRoot;
  rides.truck = truckRoot;
  ui.setRideAvailable('truck', !!truckRoot);
  if (!rides[settings.vehicle]) settings.vehicle = 'car';
  ui.sync(settings);

  lib = new PropLibrary(propsRoot);
  car = makeVehicle(settings.vehicle);
  scene.add(car.root);
  applyPaint();

  sky.setTime(skyT);
  const seed = (Math.random() * 1e9) >>> 0;
  const startIdx = makeWorld(seed);
  await buildAround(car.x, car.z, startIdx, 0.2, 0.92);

  if (lib.has('Cloud')) {
    cloudMat = new THREE.MeshStandardMaterial({
      vertexColors: true, flatShading: true, roughness: 1, fog: false, emissive: '#ffffff', emissiveIntensity: 0.3,
    });
    sky.initClouds(lib.geometry('Cloud'), cloudMat, new THREE.Vector3(car.x, 0, car.z));
  }

  weather.setMode(settings.weather, biomeKey());
  weather.snap();
  weather.update(0, camera.position, biomeKey());
  applyWeather(0);
  placeCamera(1, true);
  renderer.compile(scene, camera);
  post.render(0);
  ui.setLoading(1);
  await frame();

  state = 'title';
  ui.hideLoading();
  ui.show('title', true);
  last = performance.now();
  requestAnimationFrame(loop);
}

// ---- weather glue -------------------------------------------------------------------------

function biomeKey() {
  if (!world || !car) return 'meadow';
  return BIOMES[world.terrain.biomeIndex(car.x, car.z)].key;
}

const _cloudC = new THREE.Color();
function applyWeather(dt) {
  const v = weather.v;
  sky.setWeather(v);
  world.setWeather(v.wet, v.cover);
  car.surfaceGrip = v.grip;
  carSnow.value = v.cover * 0.9;
  if (cloudMat) cloudMat.color.copy(_cloudC.setScalar(1 - 0.3 * v.overcast));
  audio.updateWeather(v, car.speed);
  // thunder rolls in a moment after each flash
  const th = weather.thunder;
  for (let i = th.length - 1; i >= 0; i--) {
    th[i] -= dt;
    if (th[i] <= 0) {
      audio.thunder(0.7 + Math.random() * 0.5);
      shake = Math.max(shake, 0.05);
      th.splice(i, 1);
    }
  }
  const note = weather.takeNote();
  if (note && state === 'play') ui.note(note);
}

// ---- game states --------------------------------------------------------------------------

function startPlay() {
  if (state !== 'title') return;
  audio.start();
  audio.click();
  state = 'play';
  playTime = 0;
  ui.show('title', false);
  ui.show('hud', true);
  ui.setHudVisible(hudOn);
  ui.fadeHints(false);
  minimap.resize();
  biomeShown = world.terrain.biomeIndex(car.x, car.z);
  minimap.setBiomeColor(BIOMES[biomeShown].grass[2]);
  ui.toast(BIOMES[biomeShown].name);
  input.clearQueue();
}

function setPause(on) {
  if (on && state === 'play') {
    state = 'pause';
    ui.show('pause', true);
    ui.sync(settings);
  } else if (!on && state === 'pause') {
    state = 'play';
    ui.show('pause', false);
    audio.click();
    last = performance.now();
  }
  input.clearQueue();
}

async function newRoad() {
  if (state !== 'pause' && state !== 'play') return;
  state = 'rebuilding';
  ui.show('pause', false);
  const ld = document.getElementById('loading');
  ld.classList.remove('hidden', 'fade');
  ui.setLoading(0);
  await frame();
  world.dispose();
  skids.clear();
  tracks.clear();
  score.km = 0;
  score._reset();
  const seed = (Math.random() * 1e9) >>> 0;
  const idx = makeWorld(seed);
  await buildAround(car.x, car.z, idx, 0.05, 1);
  placeCamera(1, true);
  ui.hideLoading();
  state = 'play';
  biomeShown = world.terrain.biomeIndex(car.x, car.z);
  minimap.setBiomeColor(BIOMES[biomeShown].grass[2]);
  applyWeather(0);
  ui.toast(BIOMES[biomeShown].name);
  last = performance.now();
  input.clearQueue();
}

function resetCar() {
  const idx = Math.max(2, Math.floor(car.q.index ?? world.road.indexAtZ(car.z)));
  car.resetTo(world.road, idx);
  skids.breakTrail(0);
  skids.breakTrail(1);
  for (let i = 0; i < 4; i++) tracks.breakTrail(i);
  car.step(STEP, { throttle: 0, brake: 0, steer: 0, handbrake: false }, world);
}

// ---- autopilot (title screen + cruise) ----------------------------------------------------

const _pt = {};
function autopilot(maxSpeed) {
  const road = world.road;
  const q = car.q;
  const fi = q.index ?? road.indexAtZ(car.z);
  const look = 5 + car.speed * 0.55;
  const p = road.pointAt(fi + look / ROAD.step, _pt);
  const lane = -1.55; // keep to the right lane
  const tx = p.x + Math.cos(p.h) * lane;
  const tz = p.z - Math.sin(p.h) * lane;
  const want = Math.atan2(tx - car.x, tz - car.z);
  const err = wrapAngle(want - car.yaw);
  const steer = clamp(err * 2.4, -1, 1);
  const k = road.curvatureAhead(fi, 30 + car.speed * 1.4);
  const vTarget = Math.min(maxSpeed, Math.sqrt(7.5 / Math.max(k, 1e-4)));
  const throttle = car.speed < vTarget ? clamp((vTarget - car.speed) * 0.45, 0.15, 1) : 0;
  const brake = car.speed > vTarget + 1.5 ? clamp((car.speed - vTarget - 1.5) * 0.3, 0, 1) : 0;
  return { throttle, brake, steer, handbrake: false };
}

// ---- camera -------------------------------------------------------------------------------

const CAMS = {
  chase: { dist: 5.0, height: 1.85, ahead: 2.6, lookY: 0.55, fov: 55, band: 0.15, tilt: [0, 1.0, 2.0] },
  far: { dist: 15.5, height: 10.5, ahead: 1.5, lookY: 0.2, fov: 36, band: 0.1, tilt: [0, 1.7, 3.2] },
  low: { dist: 3.5, height: 0.8, ahead: 3.2, lookY: 0.5, fov: 62, band: 0.16, tilt: [0, 0.8, 1.5] },
};
const CAM_ORDER = ['chase', 'far', 'low'];
const CAM_NAMES = { chase: 'chase cam', far: 'diorama cam', low: 'low cam' };

const cam = { yaw: 0, pos: new THREE.Vector3(), look: new THREE.Vector3(), off: new THREE.Vector3(), orbit: 0, fov: 55 };
const _off = new THREE.Vector3();
const _desired = new THREE.Vector3();
const _lookT = new THREE.Vector3();
const _proj = new THREE.Vector3();
const _cq = {};

function placeCamera(dt, snap = false) {
  const titleMode = state === 'title' || state === 'loading';
  const c = titleMode ? null : CAMS[settings.camera] || CAMS.chase;
  const speed = car.speed;
  const phi = Math.atan2(car.vx, car.vz);
  let yawT = car.yaw;
  if (speed > 2.5 && car.vF > 0) yawT = car.yaw + wrapAngle(phi - car.yaw) * 0.62;
  cam.yaw = snap ? yawT : dampAngle(cam.yaw, yawT, car.drifting ? 3.2 : 4.2, dt);

  let fovT;
  let band;
  let tilt;
  if (titleMode) {
    // title: swing around the front so you can see the car's face
    cam.orbit += dt * 0.11;
    const a = cam.yaw + 0.62 + Math.sin(cam.orbit) * 0.5;
    const r = 5.6;
    _desired.set(car.x + Math.sin(a) * r, car.y + 1.45 + Math.sin(cam.orbit * 0.7) * 0.3, car.z + Math.cos(a) * r);
    _lookT.set(car.x + Math.sin(car.yaw) * 0.8, car.y + 0.45, car.z + Math.cos(car.yaw) * 0.8);
    fovT = 42;
    band = 0.13;
    tilt = [0, 1.3, 2.4][settings.tilt] ?? 1.3;
  } else {
    const s = Math.sin(cam.yaw);
    const co = Math.cos(cam.yaw);
    const tall = clamp(car.height / 0.96, 1, 1.35);
    _desired.set(car.x - s * c.dist * (0.6 + 0.4 * tall), car.y + c.height * tall, car.z - co * c.dist * (0.6 + 0.4 * tall));
    _lookT.set(car.x + s * c.ahead, car.y + c.lookY, car.z + co * c.ahead);
    fovT = c.fov + (settings.camera === 'far' ? speed * 0.06 : speed * 0.32);
    band = c.band;
    tilt = c.tilt[settings.tilt] ?? c.tilt[1];
  }

  // keep the camera above the ground
  world.road.query(_desired.x, _desired.z, _cq);
  const g = world.terrain.ground(_desired.x, _desired.z, _cq);
  if (_desired.y < g + 0.45) _desired.y = g + 0.45;

  if (titleMode) {
    // orbit is smoothed relative to the car, so the camera never lags behind it
    _off.set(_desired.x - car.x, _desired.y - car.y, _desired.z - car.z);
    if (snap) cam.off.copy(_off);
    else cam.off.lerp(_off, 1 - Math.exp(-2.5 * dt));
    cam.pos.set(car.x + cam.off.x, Math.max(car.y + cam.off.y, g + 0.45), car.z + cam.off.z);
    cam.look.copy(_lookT);
    cam.fov = fovT;
  } else if (snap) {
    cam.pos.copy(_desired);
    cam.look.copy(_lookT);
    cam.fov = fovT;
  } else {
    const rate = 7;
    cam.pos.x = damp(cam.pos.x, _desired.x, rate, dt);
    cam.pos.y = damp(cam.pos.y, _desired.y, rate * 0.8, dt);
    cam.pos.z = damp(cam.pos.z, _desired.z, rate, dt);
    cam.look.x = damp(cam.look.x, _lookT.x, rate * 1.6, dt);
    cam.look.y = damp(cam.look.y, _lookT.y, rate * 1.6, dt);
    cam.look.z = damp(cam.look.z, _lookT.z, rate * 1.6, dt);
    cam.fov = damp(cam.fov, fovT, 3, dt);
  }
  camera.position.copy(cam.pos);
  if (shake > 0.001) {
    camera.position.x += (Math.random() - 0.5) * shake;
    camera.position.y += (Math.random() - 0.5) * shake;
    camera.position.z += (Math.random() - 0.5) * shake;
  }
  camera.lookAt(cam.look);
  if (Math.abs(camera.fov - cam.fov) > 0.01) {
    camera.fov = cam.fov;
    camera.updateProjectionMatrix();
  }
  camera.updateMatrixWorld();

  // tilt-shift focus band follows the car on screen
  _proj.set(car.x, car.y + 0.35, car.z).project(camera);
  const focus = clamp((_proj.y + 1) / 2, 0.15, 0.85);
  post.setTilt(focus, band, tilt);
}

// ---- effects ------------------------------------------------------------------------------

const _wp = new THREE.Vector3();
const _dust = new THREE.Color();
const _snowDust = new THREE.Color('#F4F7FC');
const _tq = {};
let puffAcc = 0;
let dustAcc = 0;

function updateEffects(dt) {
  const sliding = car.drifting && !car.airborne && car.speed > 4 && Math.abs(car.driftAngle) > 0.12 && !car.offroad;
  const hardBrake = car.braking && car.speed > 9 && !car.offroad && !car.airborne;
  for (let i = 0; i < 2; i++) {
    car.rearWheelWorld(_wp, i);
    if (sliding || hardBrake) {
      const strength = sliding ? clamp(Math.abs(car.driftAngle) * 1.3, 0.25, 0.85) : 0.3;
      skids.add(i, _wp.x, _wp.y, _wp.z, strength, 0.16);
    } else skids.breakTrail(i);
  }

  // snow: every wheel presses a track into the snow
  const cover = weather.v.cover;
  tracks.material.opacity = clamp((cover - 0.15) * 2, 0, 1);
  if (cover > 0.2 && !car.airborne && car.speed > 0.3) {
    for (let i = 0; i < car.wheels.length; i++) {
      car.wheelWorld(_wp, i);
      world.road.query(_wp.x, _wp.z, _tq);
      _wp.y = world.terrain.ground(_wp.x, _wp.z, _tq);
      tracks.add(i, _wp.x, _wp.y, _wp.z, 1, car.tireWidth);
    }
  } else for (let i = 0; i < 4; i++) tracks.breakTrail(i);

  if (sliding) {
    const style = settings.smoke;
    puffAcc += dt * (12 + Math.abs(car.driftAngle) * 40) * clamp(car.speed / 14, 0.4, 1.3) * smoke.rate(style);
    while (puffAcc >= 1) {
      puffAcc -= 1;
      car.rearWheelWorld(_wp, Math.random() < 0.5 ? 0 : 1);
      smoke.emit(style, _wp.x, _wp.y, _wp.z, car.vx, car.vz, Math.abs(car.driftAngle), sky.night);
      // in snow, drifting also throws up powder
      if (cover > 0.4 && Math.random() < 0.6) smoke.dust(_wp.x, _wp.y, _wp.z, car.vx, car.vz, _snowDust);
    }
  } else puffAcc = 0;

  if (car.offroad && !car.airborne && car.speed > 3) {
    dustAcc += dt * clamp(car.speed / 16, 0, 1) * 18;
    const b = BIOMES[world.terrain.biomeIndex(car.x, car.z)];
    _dust.set(b.dirt).lerp(_snowDust, clamp(cover * 1.4, 0, 1));
    while (dustAcc >= 1) {
      dustAcc -= 1;
      car.rearWheelWorld(_wp, Math.random() < 0.5 ? 0 : 1);
      smoke.dust(_wp.x, _wp.y, _wp.z, car.vx, car.vz, _dust);
    }
  } else dustAcc = 0;

  skids.update(dt);
  tracks.update(dt);
  smoke.update(dt, camera.position, sky.night);
}

// ---- main loop ----------------------------------------------------------------------------

let last = performance.now();
let acc = 0;
const IDLE = { throttle: 0, brake: 0, steer: 0, handbrake: false };

function handleActions() {
  if (input.take('blur') && state === 'play') setPause(true);
  if (state === 'title') {
    if (input.take('start') || input.take('padA')) startPlay();
  } else if (state === 'play') {
    if (input.take('pause')) setPause(true);
    if (input.take('reset')) {
      resetCar();
      ui.note('back on the road');
    }
    if (input.take('cruise')) {
      cruise = !cruise;
      ui.note(cruise ? 'cruise on. steer any time' : 'cruise off');
    }
  } else if (state === 'pause') {
    if (input.take('pause')) setPause(false);
  }
  if (state === 'play' || state === 'pause') {
    if (input.take('camera')) {
      const i = CAM_ORDER.indexOf(settings.camera);
      settings.camera = CAM_ORDER[(i + 1) % CAM_ORDER.length];
      ui.note(CAM_NAMES[settings.camera]);
      ui.sync(settings);
      saveSettings();
    }
    if (input.take('hud') && state === 'play') {
      hudOn = !hudOn;
      ui.setHudVisible(hudOn);
    }
  }
  if (input.take('music')) {
    audio.start();
    settings.music = audio.toggleMusic();
    ui.note(settings.music ? 'radio on' : 'radio off');
    saveSettings();
  }
  // leftovers that don't apply in this state
  input.take('padA');
  input.take('start');
}

const debug = { driver: null }; // test hook: debug.driver(car, road) -> input

function driveInput() {
  const raw = input.poll();
  if (debug.driver && state === 'play') return debug.driver(car, world.road);
  if (state === 'title') return autopilot(14);
  if (state !== 'play') return IDLE;
  // touch: gas is automatic (eases off at a comfy speed) unless braking
  if (touchMode && !raw.brake && raw.throttle === 0) raw.throttle = car.speed < 21 ? 1 : car.drifting ? 0.7 : 0.25;
  if (!cruise) return raw;
  const ap = autopilot(19);
  // player input overrides the autopilot axis by axis
  const touched = raw.throttle > 0 || raw.brake > 0;
  return {
    throttle: touched ? raw.throttle : ap.throttle,
    brake: touched ? raw.brake : ap.brake,
    steer: Math.abs(raw.steer) > 0.05 ? raw.steer : ap.steer,
    handbrake: raw.handbrake,
  };
}

function loop(now) {
  requestAnimationFrame(loop);
  let dt = (now - last) / 1000;
  last = now;
  if (!(dt > 0)) dt = 1 / 60;
  dt = Math.min(dt, 0.1);
  if (state === 'rebuilding') {
    post.render(dt);
    return;
  }

  handleActions();
  const simulating = state === 'title' || state === 'play';
  const wantTouch = touchMode && state === 'play';
  if (wantTouch !== touchShown) {
    touchShown = wantTouch;
    touchEl.classList.toggle('hidden', !wantTouch);
  }

  let impact = 0;
  let cones = 0;
  if (simulating) {
    const inp = driveInput();
    acc += dt;
    let n = 0;
    while (acc >= STEP && n < 12) {
      car.step(STEP, inp, world);
      impact = Math.max(impact, world.collideCar(car));
      cones += world.hitCones(car);
      acc -= STEP;
      n++;
    }
    if (n >= 12) acc = 0;
    world.update(dt, car.x, car.z, car.q.index ?? 0, 2);
    updateEffects(dt);
  } else {
    input.poll(); // keep gamepad edge detection alive while paused
  }

  // fell in a lake or wandered off too far: hop back to the road
  if (simulating && (car.y < TERRAIN.waterLevel + 0.15 || car.q.dist > 140)) {
    resetCar();
    if (state === 'play') ui.note(car.q.dist > 140 ? 'a bit lost. back to the road' : 'splash! back to the road');
  }

  if (state === 'play') {
    playTime += dt;
    if (playTime > 25) ui.fadeHints(true);

    if (impact > 1.5) {
      audio.bonk(impact);
      shake = Math.min(0.35, shake + impact * 0.03);
    }
    for (let i = 0; i < cones; i++) audio.tok();
    const ev = score.update(dt, car, { crash: impact > 4.5, cones });
    for (const e of ev) {
      if (e.type === 'bank') {
        const lvl = Math.max(1, DRIFT_LEVEL(e.points));
        ui.popup(e.best ? 'new best!' : e.word, `+${e.points.toLocaleString('en-US')}`, e.best ? 'best' : '');
        audio.chime(lvl);
        if (e.best) saveBest(score.best);
      } else if (e.type === 'fail') {
        ui.failDrift(e.points);
        if (e.points > 150) {
          audio.oops();
          ui.popup(e.reason, 'chain lost', 'fail');
        }
      } else if (e.type === 'mult') {
        audio.combo(e.mult);
      } else if (e.type === 'cone') {
        ui.popup('cone', `+${e.points}`, 'small');
      }
    }

    const bi = world.terrain.biomeIndex(car.x, car.z);
    if (bi !== biomeShown) {
      biomeShown = bi;
      minimap.setBiomeColor(BIOMES[bi].grass[2]);
      ui.toast(BIOMES[bi].name);
    }

    // gentle nudge when the car sits stuck off-road
    if (car.q.dist > ROAD.halfWidth + 6 && car.speed < 1.5 && playTime - lastHint > 8) {
      lastHint = playTime;
      ui.note('press R to hop back on the road');
    }

    ui.updateHud({
      score: score.total,
      best: score.best,
      km: score.km,
      speed: car.speed * 3.6,
      biome: BIOMES[biomeShown].name,
      weather: settings.weather === 'auto' ? `auto: ${weather.type}` : weather.type,
      cruise,
      dt,
      drift: { active: score.active, chain: score.chain, mult: score.mult, idleFrac: score.idleFrac },
    });
  }
  shake = damp(shake, 0, 6, dt);

  // sky
  if (settings.autoCycle && state !== 'pause') {
    skyT = (skyT + dt / DAY_LENGTH) % 1;
    sky.setTime(skyT);
  }
  weather.update(dt, camera.position, biomeKey());
  applyWeather(dt);
  const gloom = Math.max(sky.night, weather.v.overcast * 0.55);
  car.updateVisual(dt, world, gloom);
  placeCamera(dt);
  sky.update(dt, camera, car.root.position);
  if (cloudMat) cloudMat.emissiveIntensity = 0.3 * (1 - sky.night) * (1 - weather.v.overcast * 0.8);
  post.setNight(gloom);
  if (state === 'play' || state === 'pause') minimap.draw(car, world, cam.yaw);
  audio.updateCar(car, dt, state === 'play');
  post.render(dt);
}

function DRIFT_LEVEL(points) {
  const w = tierFor(points);
  return ['drift', 'nice', 'smooth', 'dreamy', 'legendary', 'cosmic'].indexOf(w.word);
}

// ---- resize / errors ----------------------------------------------------------------------

window.addEventListener('resize', () => {
  const pr = pixelRatio();
  renderer.setPixelRatio(pr);
  renderer.setSize(innerWidth, innerHeight);
  post.setSize(innerWidth, innerHeight, pr);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});

window.addEventListener('error', (e) => {
  if (state === 'loading') ui.showError(String(e.message || e));
});

boot().catch((err) => {
  console.error(err);
  ui.showError(err && err.stack ? err.stack : String(err));
});

// handy for debugging from the console
window.minidrift = {
  get car() {
    return car;
  },
  get world() {
    return world;
  },
  get state() {
    return state;
  },
  sky,
  score,
  audio,
  weather,
  smoke,
  debug,
  settings,
  startPlay,
  setPause,
  newRoad,
  setCruise: (on) => (cruise = on),
};
