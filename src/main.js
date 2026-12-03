// Mini Drift: wires the world, car, sky, post, audio, input and UI together and runs the loop.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BIOMES, PAINTS, VIBES, TERRAIN, ROAD, GOOGLE_CLIENT_ID } from './config.js';
import { World } from './world.js';
import { RaceWorld } from './raceworld.js';
import { TRACKS, DIFFICULTIES, RIVALS } from './tracks.js';
import { Race, ordinal, fmtTime } from './race.js';
import { Online, lastRoom } from './online.js';
import { Quickplay, QUICKPLAY_SEED } from './quickplay.js';
import { seatChange, resumeRace } from './seats.js';
import { cleanLook, randomLook, DEFAULT_LOOK, setTruckTemplate } from './carmodels.js';
import { cleanCode } from './net.js';
import { PropLibrary } from './props.js';
import { Car, BOOST_COLORS, carSnow } from './car.js';
import { Sky } from './sky.js';
import { Post } from './post.js';
import { Skids, Puffs, Sparks, DriftSmoke } from './effects.js';
import { AudioSystem } from './audio.js';
import { Input } from './input.js';
import { DriftScore, tierFor } from './score.js';
import { UI } from './ui.js';
import { unlockId, unlockCost, isUnlocked, selectedUnlockIds, draftUnlockIds, draftUnlockCost } from './unlocks.js';
import { Weather } from './weather.js';
import { MiniMap } from './minimap.js';
import { ProDrift } from './prodrift.js';
import { clamp, damp, dampAngle, wrapAngle } from './noise.js';

const STEP = 1 / 120;
const DAY_LENGTH = 720; // seconds for a full day when the day cycle is on
const GAME_VERSION = 'v1.9.0';
// The loader in index.html stamps every file with one build id (never add ?v= tags to imports).
// BUILD is that id, read off this file's own address, and goes on the models so they match the code.
const mdBoot = window.mdBoot || null;
const BUILD = new URL(import.meta.url).searchParams.get('v') || '';
const stamped = (url) => (BUILD ? `${url}?v=${BUILD}` : url);
const SETTINGS_KEY = 'minidrift.settings';
const BEST_KEY = 'minidrift.best';
const RACE_BEST_KEY = 'minidrift.raceBest';

// ---- settings -----------------------------------------------------------------------------

const DEFAULTS = {
  paint: 'chicane', vibe: 'golden', weather: 'auto', autoCycle: false, camera: 'chase', tilt: 1, musicVol: 0.6, sfxVol: 0.8, music: true,
  mode: 'endless', track: 'woods', difficulty: 'normal', name: '',
  look: { ...DEFAULT_LOOK },
  glow: 'off', smoke: 'cloud',
  stunts: true, // toy room loops & jumps
  screws: 0, unlocked: {}, achievements: {}, account: null,
};
function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    const merged = { ...DEFAULTS, ...s };
    merged.screws = Math.max(0, Math.floor(Number(merged.screws) || 0));
    merged.unlocked = merged.unlocked && typeof merged.unlocked === 'object' ? { ...merged.unlocked } : {};
    merged.achievements = merged.achievements && typeof merged.achievements === 'object' ? { ...merged.achievements } : {};
    merged.account = merged.account && typeof merged.account === 'object' ? merged.account : null;
    // older saves predate screw unlocks: keep whatever setup they already had
    if (!s.unlocked) for (const id of selectedUnlockIds(merged)) if (unlockCost(id) > 0) merged.unlocked[id] = true;
    return merged;
  } catch {
    return { ...DEFAULTS, unlocked: {} };
  }
}
function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    if (settings.account && settings.account.sub) localStorage.setItem(`${SETTINGS_KEY}.google.${settings.account.sub}`, JSON.stringify(settings));
  } catch {
    /* private mode etc. */
  }
}

function unlockBiomeAchievement(bi) {
  const b = BIOMES[bi];
  if (!b) return;
  settings.achievements = settings.achievements || {};
  const id = `biome:${b.key}`;
  if (settings.achievements[id]) return;
  settings.achievements[id] = true;
  settings.screws += 5;
  ui.popup('achievement', `${b.name} found · +5 screws`, 'best');
  audio.chime(3);
  const found = BIOMES.filter((x) => settings.achievements[`biome:${x.key}`]).length;
  if (found === BIOMES.length && !settings.achievements['biome:all']) {
    settings.achievements['biome:all'] = true;
    settings.screws += 25;
    ui.popup('achievement', 'every biome found · +25 screws', 'best');
  }
  saveSettings();
  ui.renderAchievements(settings);
}

// Google sign-in (Google Identity Services). The ID token identifies the account for the
// local save slot; cross-device cloud sync would need a backend, so saves stay on-device.
function initGoogleSignIn() {
  const host = document.getElementById('google-signin');
  if (!host) return;
  if (!GOOGLE_CLIENT_ID) {
    host.innerHTML = '<button class="btn ghost small" id="btn-google-setup">sign in with google</button>';
    document.getElementById('btn-google-setup').addEventListener('click', () => ui.note('google sign-in needs a client id in config'));
    return;
  }
  const script = document.createElement('script');
  script.src = 'https://accounts.google.com/gsi/client';
  script.async = true;
  script.onload = () => {
    google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: (resp) => {
        try {
          const payload = JSON.parse(atob(resp.credential.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
          settings.account = { sub: payload.sub, name: payload.name, email: payload.email, picture: payload.picture };
          const slot = JSON.parse(localStorage.getItem(`${SETTINGS_KEY}.google.${payload.sub}`) || 'null');
          if (slot) {
            settings.achievements = { ...(slot.achievements || {}), ...settings.achievements };
            settings.unlocked = { ...(slot.unlocked || {}), ...settings.unlocked };
            settings.screws = Math.max(settings.screws || 0, slot.screws || 0);
          }
          saveSettings();
          syncUi();
          ui.note('signed in with google');
        } catch {
          ui.note('google sign-in failed');
        }
      },
    });
    google.accounts.id.renderButton(host, { theme: 'outline', size: 'medium', text: 'signin_with' });
  };
  document.head.appendChild(script);
}
function loadBest() {
  try {
    return Math.max(0, Number(localStorage.getItem(BEST_KEY)) || 0);
  } catch {
    return 0;
  }
}
function loadRaceBest() {
  try {
    return JSON.parse(localStorage.getItem(RACE_BEST_KEY) || '{}') || {};
  } catch {
    return {};
  }
}
function saveRaceBest(b) {
  try {
    localStorage.setItem(RACE_BEST_KEY, JSON.stringify(b));
  } catch {
    /* ignore */
  }
}
const raceBest = loadRaceBest();

function saveBest(v) {
  try {
    localStorage.setItem(BEST_KEY, String(Math.floor(v)));
  } catch {
    /* ignore */
  }
}

const settings = loadSettings();
if (!settings.name) settings.name = `racer${Math.floor(100 + Math.random() * 900)}`;
settings.look = cleanLook(settings.look);
if (!isUnlocked(settings, unlockId('paint', settings.paint))) settings.paint = 'chicane';
if (!isUnlocked(settings, unlockId('glow', settings.glow))) settings.glow = 'off';
if (!isUnlocked(settings, unlockId('smoke', settings.smoke))) settings.smoke = 'cloud';
if (!isUnlocked(settings, unlockId('vibe', settings.vibe))) settings.vibe = 'golden';
if (!isUnlocked(settings, unlockId('weather', settings.weather))) settings.weather = 'auto';
if (!isUnlocked(settings, unlockId('car', settings.look.body))) settings.look.body = 'coupe';
if (settings.look.kit && !isUnlocked(settings, unlockId('mod', `kit:${settings.look.kit}`))) settings.look.kit = 0;
if (settings.look.wing && !isUnlocked(settings, unlockId('mod', `wing:${settings.look.wing}`))) settings.look.wing = 0;
if (settings.look.pipes && !isUnlocked(settings, unlockId('mod', `pipes:${settings.look.pipes}`))) settings.look.pipes = 0;
if (settings.look.camber && !isUnlocked(settings, unlockId('mod', `camber:${settings.look.camber}`))) settings.look.camber = 0;

function syncUi() {
  ui.sync(garageDraft ? { ...settings, draft: garageDraft } : settings);
  ui.renderAchievements(settings);
}

function equippedDraft() {
  return { look: { ...settings.look }, paint: settings.paint, glow: settings.glow, smoke: settings.smoke };
}

function applyDraftPreview() {
  if (!car || !carTemplate || !garageDraft) return;
  car.setLook(carTemplate, garageDraft.look);
  car.setPaint((PAINTS.find((x) => x.key === garageDraft.paint) || PAINTS[0]).color);
  car.setGlow(garageDraft.glow || 'off');
}

function buyDraft() {
  if (!garageDraft) return;
  const total = draftUnlockCost(settings, garageDraft);
  if (settings.screws < total) {
    ui.note(`need ${total} scrap screws for this build`);
    audio.click();
    syncUi();
    return;
  }
  settings.screws -= total;
  for (const id of draftUnlockIds(garageDraft)) if (unlockCost(id) > 0) settings.unlocked[id] = true;
  settings.look = cleanLook(garageDraft.look);
  settings.paint = garageDraft.paint;
  settings.glow = garageDraft.glow;
  settings.smoke = garageDraft.smoke;
  saveSettings();
  applyLook();
  applyPaint();
  garageDraft = equippedDraft();
  audio.start();
  audio.click();
  ui.note(total ? 'dream car bought and equipped' : 'dream car equipped');
  syncUi();
  if (online.active && !onlineRace) online.setProfile(profile());
    if (quickplay.active) quickplay.setProfile(profile());
}

function tryUnlock(id, label) {
  if (isUnlocked(settings, id)) return true;
  const cost = unlockCost(id);
  if (settings.screws < cost) {
    ui.note(`need ${cost} scrap screws for ${label}`);
    audio.click();
    return false;
  }
  settings.screws -= cost;
  settings.unlocked[id] = true;
  ui.note(`${label} unlocked`);
  return true;
}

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
const puffs = new Puffs(scene);
const sparks = new Sparks(scene);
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
  document.getElementById('title-foot').textContent = 'tap start. arrows steer, hold drift to slide, let go to boost. gas is automatic.';
}
if (COARSE) enableTouch();
window.addEventListener('touchstart', enableTouch, { once: true, passive: true });
const minimap = new MiniMap(document.getElementById('minimap'));
const score = new DriftScore(loadBest());

let world = null;
let car = null;
let lib = null;
let carTemplate = null; // untouched copy of the car model, cloned for rivals
const botCars = [];
let race = null;
let raceCars = [];
let resultsAt = 0;
let resultsShown = false;
let resultsRefresh = 0;
let mode = 'endless'; // what's running right now (settings.mode is what the title has picked)
let onlineRace = false; // the current race is an online one
let onlineMenu = false; // pause menu open during an online race (the race keeps going)
let pendingGo = false; // the host said go before this machine finished building the track
let garageOpen = false;
let garageDraft = null;
let garageSmokeT = 0;
const garage = { angle: 2.4, pitch: 0, drag: false, idle: 0, px: 0, py: 0 };
let state = 'loading'; // loading | title | play | pause | rebuilding
let cruise = false;
let proCruise = false;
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
  onRestart: () => {
    if (onlineRace) {
      if (online.isHost) online.startRace(world.def.key);
    } else if (race) startRace(world.def.key);
  },
  onMenu: () => {
    if (onlineRace) {
      const onResults = !document.getElementById('results').classList.contains('hidden');
      if (online.isHost && onResults) online.backToLobby();
      else online.leave();
      quitToMenu();
    } else quitToMenu();
  },
  onNextTrack: () => {
    const i = TRACKS.findIndex((t) => t.key === (race ? world.def.key : settings.track));
    const next = TRACKS[(i + 1) % TRACKS.length].key;
    if (onlineRace) {
      if (online.isHost) {
        online.setSettings({ track: next });
        online.startRace(next);
      }
      return;
    }
    settings.track = next;
    saveSettings();
    startRace(settings.track);
  },
  onGarage: (on) => openGarage(on),
  onBuyDraft: () => buyDraft(),
  onLook: (patch) => {
    if (garageOpen && garageDraft) {
      const before = garageDraft.look;
      garageDraft.look = cleanLook({ ...garageDraft.look, ...patch });
      audio.start();
      audio.click();
      applyDraftPreview();
      syncUi();
      if (garageDraft.look.pipes !== before.pipes) car.fireBoost(2, 0.9);
      return;
    }
    const next = cleanLook({ ...settings.look, ...patch });
    const checks = [];
    if (next.body !== settings.look.body) checks.push([unlockId('car', next.body), 'that car']);
    if (next.kit !== settings.look.kit && next.kit) checks.push([unlockId('mod', `kit:${next.kit}`), 'widebody']);
    if (next.wing !== settings.look.wing && next.wing) checks.push([unlockId('mod', `wing:${next.wing}`), next.wing === 2 ? 'XL wing' : 'spoiler']);
    if (next.pipes !== settings.look.pipes && next.pipes) checks.push([unlockId('mod', `pipes:${next.pipes}`), 'XL exhaust']);
    if (next.camber !== settings.look.camber && next.camber) checks.push([unlockId('mod', `camber:${next.camber}`), next.camber === 2 ? 'stance camber' : 'mild camber']);
    for (const [id, label] of checks) if (!tryUnlock(id, label)) { syncUi(); return; }
    const before = settings.look;
    settings.look = next;
    audio.start();
    audio.click();
    saveSettings();
    applyLook();
    syncUi();
    // show off new pipes with a little burst of flame
    if (settings.look.pipes !== before.pipes) car.fireBoost(2, 0.9);
    if (online.active && !onlineRace) online.setProfile(profile());
    if (quickplay.active) quickplay.setProfile(profile());
  },
  onQuickplay: () => startQuickplay(),
  onGoogleSignOut: () => { settings.account = null; saveSettings(); syncUi(); ui.note('signed out'); },
  onLeaveRoom: () => {
    audio.click();
    leaveQuickplay();
    ui.setOnlineStatus('left online');
  },
  onName: (name) => {
    settings.name = String(name || '').trim().slice(0, 14) || settings.name;
    saveSettings();
    syncUi();
    if (online.active) online.setProfile(profile());
    if (quickplay.active) quickplay.setProfile(profile());
  },
  onBots: (on) => {
    audio.click();
    online.setSettings({ bots: on });
  },
  onCopyLink: () => {
    const url = inviteLink();
    const done = () => ui.setOnlineStatus('invite link copied. send it to your friends');
    try {
      navigator.clipboard.writeText(url).then(done, () => ui.setOnlineStatus(url));
    } catch {
      ui.setOnlineStatus(url);
    }
  },
  onMode: (m) => {
    settings.mode = m;
    audio.start();
    audio.click();
    saveSettings();
    syncUi();
    showRaceBest();
  },
  onTrack: (k) => {
    settings.track = k;
    if (online.isHost) online.setSettings({ track: k });
    audio.start();
    audio.click();
    saveSettings();
    syncUi();
    showRaceBest();
  },
  onDifficulty: (k) => {
    settings.difficulty = k;
    if (online.isHost) online.setSettings({ difficulty: k });
    audio.start();
    audio.click();
    saveSettings();
    syncUi();
    showRaceBest();
  },
  onPaint: (key, inGarage) => {
    if (garageOpen && garageDraft && inGarage) {
      garageDraft.paint = key;
      audio.start();
      audio.click();
      applyDraftPreview();
      syncUi();
      return;
    }
    if (!tryUnlock(unlockId('paint', key), 'that paint')) { syncUi(); return; }
    settings.paint = key;
    applyPaint();
    if (online.active && !onlineRace) online.setProfile(profile());
    if (quickplay.active) quickplay.setProfile(profile());
    audio.start();
    audio.click();
    saveSettings();
    syncUi();
  },
  onVibe: (key) => {
    const v = VIBES.find((x) => x.key === key);
    if (!v) return;
    if (!tryUnlock(unlockId('vibe', key), 'that vibe')) { syncUi(); return; }
    settings.vibe = key;
    settings.autoCycle = false;
    skyT = v.t;
    sky.setTime(skyT);
    audio.start();
    audio.click();
    saveSettings();
    syncUi();
  },
  onCycle: (on) => {
    settings.autoCycle = on;
    audio.click();
    saveSettings();
    syncUi();
  },
  onStunts: (on) => {
    settings.stunts = on;
    if (world && world.setStunts) {
      world.cancelLoop(car);
      world.setStunts(on);
    }
    audio.click();
    saveSettings();
    syncUi();
  },
  onCamera: (mode) => {
    settings.camera = mode;
    audio.click();
    saveSettings();
    syncUi();
  },
  onTilt: (v) => {
    settings.tilt = v;
    audio.click();
    saveSettings();
    syncUi();
  },
  onMusicVol: (v) => {
    settings.musicVol = v;
    audio.setMusicVolume(v);
    saveSettings();
  },
  onGlow: (key, inGarage) => {
    if (garageOpen && garageDraft && inGarage) {
      garageDraft.glow = key;
      audio.start();
      audio.click();
      applyDraftPreview();
      syncUi();
      return;
    }
    if (!tryUnlock(unlockId('glow', key), 'that underglow')) { syncUi(); return; }
    settings.glow = key;
    applyPaint();
    audio.start();
    audio.click();
    saveSettings();
    syncUi();
  },
  onSmoke: (key, inGarage) => {
    if (garageOpen && garageDraft && inGarage) {
      garageDraft.smoke = key;
      audio.start();
      audio.click();
      syncUi();
      garageSmokeT = 1;
      if (car) {
        const bx = -Math.sin(car.yaw) * 2.2;
        const bz = -Math.cos(car.yaw) * 2.2;
        for (let i = 0; i < 2; i++) {
          car.rearWheelWorld(_wp, i);
          for (let j = 0; j < 5; j++) smoke.emit(key, _wp.x, _wp.y + 0.12, _wp.z, bx, bz, 0.85, sky.night);
        }
      }
      return;
    }
    if (!tryUnlock(unlockId('smoke', key), 'that smoke')) { syncUi(); return; }
    settings.smoke = key;
    audio.start();
    audio.click();
    saveSettings();
    syncUi();
    // little preview puff so you see the style right away
    if (car) for (let i = 0; i < 6; i++) smoke.emit(key, car.x, car.y + 0.3, car.z, car.vx, car.vz, 0.6, sky.night);
  },
  onWeather: (key) => {
    if (!tryUnlock(unlockId('weather', key), 'that weather')) { syncUi(); return; }
    settings.weather = key;
    weather.setMode(key, biomeKey());
    audio.start();
    audio.click();
    saveSettings();
    syncUi();
  },
  onUpdateGame: async () => {
    saveSettings();
    ui.note('updating game...');
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
    } catch {
      /* cache clearing is best effort; the fresh URL below still busts the page */
    }
    const url = new URL(location.href);
    url.searchParams.set('fresh', String(Date.now()));
    location.replace(url.href);
  },
  onSfxVol: (v) => {
    settings.sfxVol = v;
    audio.setSfxVolume(v);
    saveSettings();
  },
});
document.getElementById('loading-version').textContent = GAME_VERSION;
document.getElementById('btn-update').textContent = `update game · ${GAME_VERSION}`;
syncUi();
showRaceBest();

function showRaceBest() {
  const t = raceBest[`${settings.track}.${settings.difficulty}`];
  ui.setBest(t ? `your best here: ${fmtTime(t.time)} (${ordinal(t.place)})` : '3 laps against 5 rivals');
}

// ---- quickplay shared cruise -----------------------------------------------------------------

const cruisePool = [];
const cruiseCars = new Map(); // id -> { car, profile, buf, seen }
const quickplay = new Quickplay({
  onPlayers: (players, me, host) => {
    ui.updateLobby({ players: players.map((p) => ({ ...p, host: p.id === 'h' })), me, host, code: 'shared cruise', settings: online.settings });
    ui.setOnlineStatus(players.length > 1 ? `${players.length} drivers on the shared map` : 'on the shared map. others can drop in');
    for (const p of players) {
      const e = cruiseCars.get(p.id);
      if (e) { e.profile = p; setCarLook(e.car, p.look); e.car.setPaint(p.paint); }
    }
  },
  onSnap: (list) => {
    const nowMs = performance.now();
    for (const it of list) {
      if (it.id === quickplay.myId) continue;
      let e = cruiseCars.get(it.id);
      if (!e) {
        const c = cruisePool.pop() || new Car(carTemplate ? carTemplate.clone(true) : null, { lights: false });
        scene.add(c.root);
        e = { car: c, profile: quickplay.players.find((p) => p.id === it.id) || { name: 'driver', paint: '#F2B33D' }, buf: [], seen: nowMs };
        cruiseCars.set(it.id, e);
        setCarLook(c, e.profile.look);
        c.setPaint(e.profile.paint);
      }
      e.buf.push({ t: nowMs, s: it.s });
      if (e.buf.length > 5) e.buf.shift();
      e.seen = nowMs;
      e.car.root.visible = true;
    }
  },
  onClosed: () => {
    ui.setOnlineStatus('host left. hit quickplay to rejoin the map', true);
    ui.note('online host left');
    clearCruiseCars();
    ui.updateLobby(null);
  },
  onFull: () => ui.setOnlineStatus('the shared map is full right now', true),
});

function clearCruiseCars() {
  for (const e of cruiseCars.values()) {
    e.car.root.removeFromParent();
    cruisePool.push(e.car);
  }
  cruiseCars.clear();
  ui.updateTags([]);
}

function leaveQuickplay() {
  quickplay.leave();
  clearCruiseCars();
  ui.updateLobby(null);
}

function updateCruiseCars(dt) {
  if (!world || world.isRace) return;
  const nowMs = performance.now();
  const target = nowMs - 120;
  for (const [id, e] of cruiseCars) {
    if (nowMs - e.seen > 4000) {
      e.car.root.removeFromParent();
      cruisePool.push(e.car);
      cruiseCars.delete(id);
      continue;
    }
    const b = e.buf;
    if (!b.length) continue;
    let s = b[b.length - 1].s;
    for (let i = 0; i < b.length - 1; i++) {
      if (target >= b[i].t && target <= b[i + 1].t) {
        const f = (target - b[i].t) / Math.max(1, b[i + 1].t - b[i].t);
        s = b[i + 1].s.slice();
        s[0] = b[i].s[0] + (b[i + 1].s[0] - b[i].s[0]) * f;
        s[1] = b[i].s[1] + (b[i + 1].s[1] - b[i].s[1]) * f;
        s[2] = b[i].s[2] + (b[i + 1].s[2] - b[i].s[2]) * f;
        s[3] = b[i].s[3] + wrapAngle(b[i + 1].s[3] - b[i].s[3]) * f;
        break;
      }
    }
    e.car.applyState(s, dt);
  }
}

function updateCruiseTags() {
  _tags.length = 0;
  const w = innerWidth;
  const h = innerHeight;
  for (const [id, e] of cruiseCars) {
    const c = e.car;
    const d = Math.hypot(c.x - camera.position.x, c.z - camera.position.z);
    _tagV.set(c.x, c.y + 1.45, c.z).project(camera);
    const visible = c.root.visible && d < 140 && _tagV.z < 1 && Math.abs(_tagV.x) < 1.1 && Math.abs(_tagV.y) < 1.1;
    _tags.push({ id, name: e.profile.name || 'driver', paint: e.profile.paint, visible, x: ((_tagV.x + 1) / 2) * w, y: ((1 - _tagV.y) / 2) * h, alpha: clamp(1.4 - d / 110, 0.3, 1) });
  }
  ui.updateTags(_tags);
}

async function startQuickplay() {
  if (quickplay.active || state === 'loading' || state === 'rebuilding') return;
  audio.start();
  ui.setOnlineBusy(true);
  ui.setOnlineStatus('finding the shared map...');
  try {
    await quickplay.connect(profile());
    // everyone drives the same seeded endless map
    state = 'rebuilding';
    showLoadingScreen();
    await frame();
    world.dispose();
    skids.clear();
    tracks.clear();
    score._reset();
    const idx = makeWorld(QUICKPLAY_SEED);
    car.resetTo(world.road, idx + (quickplay.slot || 0) * 15);
    car.step(STEP, { throttle: 0, brake: 0, steer: 0, handbrake: false }, world);
    await buildAround(car.x, car.z, idx, 0.05, 1);
    placeCamera(1, true);
    ui.hideLoading();
    state = 'title';
    ui.setOnlineBusy(false);
    ui.setOnlineStatus(quickplay.isHost ? 'you are hosting the shared map' : 'joined the shared map');
    startPlay();
    ui.toast('shared cruise', 'same map for everyone online');
  } catch (e) {
    ui.setOnlineBusy(false);
    quickplay.leave();
    ui.setOnlineStatus(netError(e), true);
  }
}

// ---- online ---------------------------------------------------------------------------------

const online = new Online({
  lobby: (st) => {
    ui.updateLobby(st);
    // keep the host's pickers showing the room's settings
    if (st.host) {
      settings.track = st.settings.track;
      settings.difficulty = st.settings.difficulty;
      syncUi();
    }
  },
  start: (cfg, joining) => startRace(cfg.track, cfg, joining),
  go: () => {
    if (race && onlineRace && state !== 'rebuilding') beginOnline();
    else pendingGo = true;
  },
  resume: (d) => applyResume(d),
  seat: (seat, kind, s, p, was) => applySeat(seat, kind, s, p, was),
  // can someone still drop into the race the host is running?
  canJoin: () => !!(race && onlineRace && state === 'play' && race.phase !== 'done'),
  // which of these (bot) seats should a late joiner take over: the one furthest back
  pickSeat: (ids) => {
    if (!race) return null;
    const c = race.racers.filter((r) => ids.includes(r.id) && !r.finished && !r.gone && !r.isPlayer);
    c.sort((x, y) => x.prog - y.prog);
    return c.length ? c[0].id : null;
  },
  clock: () => ({ t: race.t, phase: race.phase, count: race.count, s: null, p: null }),
  reconnecting: (on) => {
    if (on) {
      ui.setOnlineStatus('lost the connection. reconnecting...');
      if (onlineRace && state === 'play') ui.banner('reconnecting...', true, 0);
    } else {
      ui.setOnlineStatus('reconnected');
      if (ui._bannerText === 'reconnecting...') ui.banner(null);
    }
  },
  closed: (reason) => {
    ui.updateLobby(null);
    ui.setOnlineStatus(reason, true);
    if (ui._bannerText === 'reconnecting...') ui.banner(null);
    if (onlineRace) {
      quitToMenu();
      setTimeout(() => ui.note(reason), 900);
    }
  },
  lobbyBack: () => {
    if (onlineRace) quitToMenu();
  },
  note: (text) => ui.note(text),
  status: (text) => ui.setOnlineStatus(text),
});
online.botPool = RIVALS;

function profile() {
  return { name: settings.name, paint: paintColor(), look: cleanLook(settings.look) };
}

function inviteLink() {
  const u = new URL(location.href);
  u.search = '';
  u.hash = '';
  u.searchParams.set('room', online.code || '');
  if (online.room && online.room.local) u.searchParams.set('net', 'local');
  return u.toString();
}

function netError(e) {
  const m = String((e && (e.type || e.message)) || e);
  if (/p2p-blocked/.test(m)) return 'found the room, but this network is blocking the link to the host. try another wifi or a phone hotspot';
  if (/not-found|peer-unavailable/.test(m)) return 'no room with that code. check it and try again';
  if (/no-code|unavailable-id/.test(m)) return "couldn't open the room. try again";
  if (/network|server|socket|timeout|unavailable|load/i.test(m)) return "couldn't reach the online server. check your connection";
  if (/browser-incompatible/.test(m)) return "this browser can't do online play";
  return `couldn't connect (${m})`;
}

// reuse: reopen our own room under the same code (after a page refresh)
async function createRoom(reuse = null) {
  if (online.active) return;
  audio.start();
  if (!reuse) audio.click();
  ui.setOnlineBusy(true);
  ui.setOnlineStatus(reuse ? `reopening room ${reuse}...` : 'opening a room...');
  try {
    online.settings = { track: settings.track, difficulty: settings.difficulty, bots: online.settings.bots };
    await online.create(profile(), reuse);
    ensureTicker();
    ui.setOnlineStatus(reuse ? 'room reopened. anyone who was here can hop back in' : 'room open. copy the invite link or share the code');
  } catch (e) {
    online.leave();
    ui.updateLobby(null);
    ui.setOnlineStatus(netError(e), true);
  }
  ui.setOnlineBusy(false);
}

async function joinRoom(code, again = false) {
  code = cleanCode(code);
  if (online.active) return;
  if (code.length < 5) {
    ui.setOnlineStatus('room codes have 5 letters', true);
    return;
  }
  audio.start();
  if (!again) audio.click();
  ui.setOnlineBusy(true);
  ui.setOnlineStatus(again ? `rejoining ${code}...` : `joining ${code}...`);
  try {
    await online.join(code, profile());
    ensureTicker();
    ui.setOnlineStatus('joined! waiting for the host to start');
  } catch (e) {
    online.leave();
    ui.updateLobby(null);
    ui.setOnlineStatus(again ? 'that room is gone' : netError(e), !again);
  }
  ui.setOnlineBusy(false);
}

function beginOnline() {
  pendingGo = false;
  race.begin();
  ui.banner(null);
}

// The host's clock, and (when dropping into a race that's already going) my seat's car.
function applyResume(d) {
  if (!race || !onlineRace) return;
  const handed = resumeRace(race, car, d);
  if (d.phase !== 'wait') {
    pendingGo = false;
    ui.banner(null);
  }
  if (!handed) return;
  skids.breakTrail(0);
  skids.breakTrail(1);
  placeCamera(1, true);
  if (race.started) ui.toast(world.def.name, "you're in. go go go!");
}

// A seat changed hands mid-race (see seats.js).
function applySeat(seat, kind, s, p, was) {
  if (!race || !onlineRace) return null;
  const ctx = {
    race,
    world,
    host: online.isHost,
    newCar: () => {
      const c = getBotCar(raceCars.length);
      c.root.visible = true;
      scene.add(c.root);
      raceCars.push(c);
      c.surfaceGrip = car.surfaceGrip;
      return c;
    },
    setLook: (c, look) => setCarLook(c, look),
    note: (text) => {
      if (state === 'play') ui.note(text);
    },
  };
  return seatChange(ctx, seat, kind, s, p, was);
}

// ---- staying alive in the background ------------------------------------------------------
// Browsers stop drawing hidden tabs, which used to freeze an online race (and, on the host,
// everyone's bots). A worker's timer keeps ticking in the background, so the race carries on.

let ticker = null;
function ensureTicker() {
  if (ticker) return;
  try {
    const src = 'setInterval(function () { postMessage(0); }, 33);';
    ticker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    ticker.onmessage = backgroundTick;
  } catch {
    ticker = setInterval(backgroundTick, 250);
  }
}

function backgroundTick() {
  if (!document.hidden) return; // the normal loop is running
  online.pump();
  if (!onlineRace || !race || state !== 'play') return;
  const t = performance.now();
  const dt = Math.min(0.1, (t - last) / 1000);
  last = t;
  if (!(dt > 0)) return;
  stepRace(dt);
  raceEvents();
  car.events.length = 0;
  for (const c of raceCars) c.events.length = 0;
}

let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = performance.now();
    return;
  }
  last = performance.now();
  if (onlineRace && race) {
    holdScreen(true);
    if (race.started && !race.player.finished && performance.now() - hiddenAt > 1500) ui.note('autopilot drove while you were away');
  }
});

// keep a phone's screen from dimming mid-race
let wakeLock = null;
async function holdScreen(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock && !document.hidden) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => (wakeLock = null));
    } else if (!on && wakeLock) {
      const w = wakeLock;
      wakeLock = null;
      await w.release();
    }
  } catch {
    /* not supported or not allowed: no harm */
  }
}

// Audio needs a user gesture; start it on the first one anywhere.
const wake = () => audio.start();
window.addEventListener('pointerdown', wake);
window.addEventListener('keydown', wake);

function paintColor() {
  return (PAINTS.find((x) => x.key === settings.paint) || PAINTS[0]).color;
}
function applyPaint() {
  if (!car) return;
  car.setPaint(paintColor());
  car.setGlow(settings.glow || 'off');
}
// put the player's garage build on their car
function applyLook() {
  if (!car || !carTemplate) return;
  car.setLook(carTemplate, settings.look);
  car.setPaint(paintColor());
}

function openGarage(on) {
  if (on && state !== 'title') return;
  if (on === garageOpen) return;
  garageOpen = on;
  audio.start();
  audio.click();
  if (on) {
    garageDraft = equippedDraft();
    applyDraftPreview();
  } else {
    garageDraft = null;
    applyLook();
    applyPaint();
  }
  ui.show('title', !on && state === 'title');
  ui.showGarage(on);
  syncUi();
  garage.idle = 0;
  if (on) garage.angle = 2.4;
}

// drag on the scene to spin the car around in the garage
{
  const el = document.getElementById('game');
  el.addEventListener('pointerdown', (e) => {
    if (!garageOpen) return;
    garage.drag = true;
    garage.px = e.clientX;
    garage.py = e.clientY;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  });
  el.addEventListener('pointermove', (e) => {
    if (!garage.drag) return;
    garage.angle -= (e.clientX - garage.px) * 0.009;
    garage.pitch = clamp(garage.pitch + (e.clientY - garage.py) * 0.004, -0.35, 0.9);
    garage.px = e.clientX;
    garage.py = e.clientY;
    garage.idle = 0;
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(ev, () => (garage.drag = false));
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

// next frame (or shortly, if the tab is hidden and frames aren't coming)
const frame = () =>
  new Promise((r) => {
    let done = false;
    const go = () => {
      if (!done) {
        done = true;
        r();
      }
    };
    requestAnimationFrame(go);
    setTimeout(go, 150);
  });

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
  world.setStunts(settings.stunts !== false);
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
    loadGLB(stamped('./assets/models/car.glb')),
    loadGLB(stamped('./assets/models/truck.glb')),
    loadGLB(stamped('./assets/models/props.glb')),
  ]);
  ui.setLoading(0.2);
  setTruckTemplate(truckRoot);
  ui.setBodyAvailable('truck', !!truckRoot);
  if (settings.look && settings.look.body === 'truck' && !truckRoot) settings.look.body = 'coupe';
  syncUi();
  initGoogleSignIn();

  lib = new PropLibrary(propsRoot);
  carTemplate = carRoot ? carRoot.clone(true) : null;
  car = new Car(carRoot);
  scene.add(car.root);
  applyPaint();
  if (JSON.stringify(settings.look) !== JSON.stringify(DEFAULT_LOOK)) applyLook();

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
  if (mdBoot) mdBoot.ready();
  last = performance.now();
  requestAnimationFrame(loop);

  if (new URLSearchParams(location.search).has('quickplay')) {
    settings.mode = 'online';
    syncUi();
    startQuickplay();
  }
}

// ---- weather glue -------------------------------------------------------------------------

function biomeKey() {
  if (!world || !car) return 'meadow';
  if (world.isRace) return world.def.weatherKey;
  return BIOMES[world.terrain.biomeIndex(car.x, car.z)].key;
}

const _cloudC = new THREE.Color();
function applyWeather(dt) {
  const v = weather.v;
  sky.setWeather(v);
  world.setWeather(v.wet, v.cover);
  car.surfaceGrip = v.grip;
  carSnow.value = v.cover * 0.9;
  for (const c of raceCars) c.surfaceGrip = v.grip;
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
  if (settings.mode === 'race') {
    startRace(settings.track);
    return;
  }
  if (settings.mode === 'online' && !quickplay.active) {
    startQuickplay();
    return;
  }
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
  if (onlineRace) {
    // online races can't stop: the menu opens over the running race
    if (on && state === 'play' && !onlineMenu) {
      onlineMenu = true;
      ui.show('pause', true);
      syncUi();
    } else if (!on && onlineMenu) {
      onlineMenu = false;
      ui.show('pause', false);
      audio.click();
    }
    input.clearQueue();
    return;
  }
  if (on && state === 'play') {
    state = 'pause';
    ui.show('pause', true);
    syncUi();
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
  if (race) return;
  if (quickplay.active) { ui.note('shared map stays the same for everyone'); return; }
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
  score.screws = 0;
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
  if (race) {
    race.world.respawn(car, race.player.fi);
    return;
  }
  const idx = Math.max(2, Math.floor(car.q.index ?? world.road.indexAtZ(car.z)));
  car.resetTo(world.road, idx);
  skids.breakTrail(0);
  skids.breakTrail(1);
  for (let i = 0; i < 4; i++) tracks.breakTrail(i);
  car.step(STEP, { throttle: 0, brake: 0, steer: 0, handbrake: false }, world);
}

// ---- race mode ----------------------------------------------------------------------------

function showLoadingScreen() {
  const ld = document.getElementById('loading');
  ld.classList.remove('hidden', 'fade');
  ui.setLoading(0);
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// give a (rival / remote) car a build, skipping the rebuild if it already has it
function setCarLook(c, look) {
  const l = cleanLook(look);
  if (!carTemplate || JSON.stringify(c.look) === JSON.stringify(l)) return;
  c.setLook(carTemplate, l);
}

function getBotCar(k) {
  while (botCars.length <= k) {
    const c = new Car(carTemplate ? carTemplate.clone(true) : null, { lights: false });
    botCars.push(c);
  }
  return botCars[k];
}

function clearRace() {
  for (const c of botCars) c.root.removeFromParent();
  raceCars = [];
  race = null;
  resultsShown = false;
  resultsAt = 0;
  car.perf.top = 1;
  car.perf.accel = 1;
  ui.hideResults();
  ui.banner(null);
}

async function startRace(trackKey, cfg = null, joining = false) {
  if (state === 'rebuilding' || state === 'loading') {
    if (cfg) setTimeout(() => startRace(trackKey, cfg, joining), 400);
    return;
  }
  audio.start();
  audio.click();
  const def = TRACKS.find((t) => t.key === trackKey) || TRACKS[0];
  const diff = DIFFICULTIES.find((d) => d.key === (cfg ? cfg.difficulty : settings.difficulty)) || DIFFICULTIES[1];
  pendingGo = false;
  onlineMenu = false;
  if (garageOpen) openGarage(false);
  const sameTrack = world && world.isRace && world.def.key === def.key;
  state = 'rebuilding';
  ui.show('title', false);
  ui.show('pause', false);
  clearRace();
  if (!sameTrack) {
    showLoadingScreen();
    await frame();
    world.dispose();
    skids.clear();
    sparks.clear();
    world = new RaceWorld(scene, def, lib);
    await world.build((f) => ui.setLoading(f));
  } else {
    skids.clear();
    sparks.clear();
  }

  onlineRace = !!cfg;
  ui.setOnlineRace(onlineRace, online.isHost);
  if (cfg) {
    // online: the host's grid, in the host's order. each seat is a person or a bot
    const racers = [];
    let k = 0;
    for (const r of cfg.racers) {
      if (r.pid && r.pid === online.myId) {
        car.setPaint(r.paint);
        racers.push({ car, id: r.id, name: r.name, paint: r.paint, isPlayer: true, human: true });
      } else {
        const c = getBotCar(k++);
        setCarLook(c, r.look);
        c.setPaint(r.paint);
        c.root.visible = !r.gone;
        scene.add(c.root);
        racers.push({ car: c, id: r.id, name: r.name, paint: r.paint, isPlayer: false, human: !r.bot, away: !!r.away, puppet: !(r.bot && online.isHost) });
      }
    }
    if (!racers.some((r) => r.isPlayer)) {
      // no seat for us after all (the room moved on while we were loading)
      for (const r of racers) r.car.root.removeFromParent();
      state = 'play';
      onlineRace = true;
      quitToMenu();
      return;
    }
    raceCars = racers.filter((r) => !r.isPlayer).map((r) => r.car);
    race = new Race(world, racers, def, diff, { online: true });
    race.raceId = cfg.raceId;
    race.grid(racers.map((_, i) => i));
    for (const r of cfg.racers) if (r.gone) race.drop(r.id);
  } else {
    // racers: you + five rivals in other paints
    applyPaint();
    const mine = paintColor().toLowerCase();
    const rivals = shuffle(RIVALS.filter((r) => r.paint.toLowerCase() !== mine)).slice(0, 5);
    const racers = [{ car, name: 'you', paint: paintColor(), isPlayer: true }];
    rivals.forEach((r, k) => {
      const c = getBotCar(k);
      setCarLook(c, randomLook());
      c.setPaint(r.paint);
      c.root.visible = true;
      scene.add(c.root);
      racers.push({ car: c, name: r.name, paint: r.paint, isPlayer: false });
    });
    raceCars = racers.slice(1).map((r) => r.car);
    race = new Race(world, racers, def, diff);
    // you start further back on the harder settings
    const slot = { easy: 2, normal: 4, hard: 5 }[diff.key] ?? 4;
    const order = [1, 2, 3, 4, 5];
    order.splice(slot, 0, 0);
    race.grid(order);
  }
  for (const r of race.racers) {
    r.car.step(STEP, IDLE, world);
    r.car.vx = r.car.vz = 0;
    r.car.updateVisual(STEP, world, sky.night);
    r.car.events.length = 0;
  }

  mode = 'race';
  ui.setMode('race');
  minimap.setTrack(world.track);
  weather.setMode(settings.weather, biomeKey());
  weather.snap();
  weather.update(0, camera.position, biomeKey());
  applyWeather(0);
  placeCamera(1, true);
  if (!sameTrack) {
    renderer.compile(scene, camera);
    ui.hideLoading();
  }
  cruise = false;
  proCruise = false;
  state = 'play';
  playTime = 0;
  ui.show('hud', true);
  ui.setHudVisible(hudOn);
  ui.fadeHints(false);
  minimap.resize();
  if (cfg) {
    if (!online.cfg || online.cfg.raceId !== cfg.raceId) {
      // the room closed or moved on while this track was loading
      quitToMenu();
      return;
    }
    const people = cfg.racers.filter((r) => !r.bot && !r.gone).length;
    ui.toast(def.name, joining ? 'joining the race...' : `online race · ${people} ${people === 1 ? 'player' : 'players'} · ${def.laps} laps`);
    holdScreen(true);
    online.markLoaded();
    if (pendingGo) beginOnline();
    else ui.banner(joining ? 'joining the race...' : 'waiting for everyone...', false, 0);
  } else ui.toast(def.name, `${diff.name} race · ${def.laps} laps`);
  last = performance.now();
  input.clearQueue();
}

async function quitToMenu() {
  if (state === 'rebuilding' || state === 'loading') return;
  audio.click();
  const wasRace = !!race || (world && world.isRace);
  state = 'rebuilding';
  ui.show('pause', false);
  ui.show('hud', false);
  clearRace();
  const wasOnline = onlineRace;
  if (quickplay.active) leaveQuickplay();
  onlineRace = false;
  onlineMenu = false;
  pendingGo = false;
  ui.setOnlineRace(false, false);
  ui.updateTags([]);
  holdScreen(false);
  mode = 'endless';
  ui.setMode('endless');
  cruise = false;
  proCruise = false;
  if (wasOnline) settings.mode = 'online';
  if (wasRace) {
    showLoadingScreen();
    await frame();
    world.dispose();
    skids.clear();
    sparks.clear();
    const seed = (Math.random() * 1e9) >>> 0;
    const idx = makeWorld(seed);
    await buildAround(car.x, car.z, idx, 0.05, 1);
    ui.hideLoading();
  }
  score.km = 0;
  score.screws = 0;
  score._reset();
  state = 'title';
  weather.setMode(settings.weather, biomeKey());
  applyWeather(0);
  placeCamera(1, true);
  ui.show('title', true);
  syncUi();
  ui.updateLobby(online.active ? online._lobbyState() : null);
  showRaceBest();
  last = performance.now();
  input.clearQueue();
}

function raceEvents() {
  for (const e of race.takeEvents()) {
    if (e.type === 'count') {
      ui.countdown(String(e.n));
      audio.countBeep(false);
    } else if (e.type === 'go') {
      ui.countdown('GO!', true);
      audio.countBeep(true);
    } else if (e.type === 'rocket') {
      ui.popup('rocket start!', 'boost', 'best');
    } else if (e.type === 'lap') {
      if (e.lap >= 2) {
        ui.banner(e.final ? 'final lap!' : `lap ${e.lap}/${race.laps}`, false, 2);
        audio.lap(e.final);
        if (e.time) ui.popup('lap', fmtTime(e.time), 'small');
      }
    } else if (e.type === 'finish') {
      ui.banner(`${ordinal(e.place)} place!`, false, 2.6);
      audio.finish(e.place);
      resultsAt = race.t + 2.8;
      const k = `${world.def.key}.${race.diff.key}`;
      const prev = raceBest[k];
      const p = race.player;
      if (!onlineRace && (!prev || p.finishTime < prev.time)) {
        raceBest[k] = { time: p.finishTime, place: p.place };
        race.newBest = true;
        saveRaceBest(raceBest);
      }
    } else if (e.type === 'done') {
      if (resultsShown) showResults();
    } else if (e.type === 'respawn') {
      ui.note(e.why === 'lost' ? 'back on the track' : 'unstuck. back on the track');
    }
  }
  if (race.player.finished && !resultsShown && race.t >= resultsAt) {
    resultsShown = true;
    showResults();
  }
  // online: keep the table fresh while others are still racing
  if (resultsShown && onlineRace && race.phase !== 'done') {
    resultsRefresh = (resultsRefresh || 0) + 1;
    if (resultsRefresh % 30 === 0) showResults();
  }
  const ww = race.player.wrongWay && !race.player.finished;
  if (ww) ui.banner('wrong way!', true, 0);
  else if (ui._bannerText === 'wrong way!') ui.banner(null);
}

function showResults() {
  const p = race.player;
  const rows = race.standings().map((r) => ({
    place: r.place,
    name: r.away ? `${r.name} (away)` : r.name,
    paint: r.paint,
    isPlayer: r.isPlayer,
    time: r.dnf ? (r.gone ? 'left' : 'DNF') : r.finished ? fmtTime(r.finishTime) : 'racing...',
    estimated: r.estimated,
    best: isFinite(r.bestLap) ? fmtTime(r.bestLap) : '--',
  }));
  const cheers = ['', 'champion!', 'so close!', 'on the podium!'];
  ui.showResults({
    title: `${ordinal(p.place)} place${p.place === 1 ? '!' : ''}`,
    sub: onlineRace ? `${world.def.name} · online` : `${world.def.name} · ${race.diff.name}`,
    note: race.newBest ? `new best time: ${fmtTime(p.finishTime)}  ${cheers[p.place] || ''}` : cheers[p.place] || 'press race again for a rematch',
    rows,
  });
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

// pro drift: slides the road flat out on a racing line and stays on the asphalt (see prodrift.js)
const proDriver = new ProDrift();
let frameDt = 1 / 60;
function proAutopilot(nudge) {
  return proDriver.drive(car, world, frameDt, nudge);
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
const view = { x: 0, y: 0, w: 0, h: 0 };

function placeCamera(dt, snap = false) {
  const titleMode = state === 'title' || state === 'loading';
  const c = titleMode ? null : CAMS[settings.camera] || CAMS.chase;
  const speed = car.speed;
  const phi = Math.atan2(car.vx, car.vz);
  let yawT = car.yaw;
  if (speed > 2.5 && car.vF > 0) yawT = car.yaw + wrapAngle(phi - car.yaw) * 0.62;
  if (car.loopRide) yawT = car.loopRide.lp.base.h;
  cam.yaw = snap ? yawT : dampAngle(cam.yaw, yawT, car.drifting ? 3.2 : 4.2, dt);

  let fovT;
  let band;
  let tilt;
  if (titleMode && garageOpen) {
    // garage: a slow turntable you can grab and spin
    garage.idle += dt;
    if (!garage.drag && garage.idle > 2.5) garage.angle += dt * 0.3;
    const a = car.yaw + garage.angle;
    const r = 4.7 + car.camLift;
    _desired.set(car.x + Math.sin(a) * r, car.y + 1.15 + car.camLift * 0.5 + garage.pitch * 2.2, car.z + Math.cos(a) * r);
    _lookT.set(car.x, car.y + 0.5 + car.camLift * 0.6, car.z);
    fovT = 40;
    band = 0.16;
    tilt = [0, 1.0, 1.8][settings.tilt] ?? 1.0;
  } else if (titleMode) {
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
    const lift = settings.camera === 'far' ? 0 : car.camLift;
    _desired.set(car.x - s * (c.dist + lift * 0.8), car.y + c.height + lift, car.z - co * (c.dist + lift * 0.8));
    _lookT.set(car.x + s * c.ahead, car.y + c.lookY + lift * 0.45, car.z + co * c.ahead);
    fovT = c.fov + (settings.camera === 'far' ? speed * 0.06 : speed * 0.32);
    if (car.boost > 0) fovT += settings.camera === 'far' ? 2 : 5;
    band = c.band;
    tilt = c.tilt[settings.tilt] ?? c.tilt[1];
    if (car.loopRide) {
      // swing out to the side so the whole loop is in view
      const lp = car.loopRide.lp;
      _desired.copy(lp.cam);
      _lookT.set(lp.base.x, lp.base.y + lp.R * 0.85, lp.base.z).lerp(car.root.position, 0.25);
      fovT = 54;
    }
  }

  // keep the camera above the ground
  world.road.query(_desired.x, _desired.z, _cq);
  const g = world.terrain.ground(_desired.x, _desired.z, _cq);
  if (_desired.y < g + 0.45) _desired.y = g + 0.45;

  if (titleMode) {
    // orbit is smoothed relative to the car, so the camera never lags behind it
    _off.set(_desired.x - car.x, _desired.y - car.y, _desired.z - car.z);
    if (snap) cam.off.copy(_off);
    else cam.off.lerp(_off, 1 - Math.exp(-(garageOpen ? 9 : 2.5) * dt));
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
  // garage: slide the view over so the car sits clear of the panel
  const vx = garageOpen && innerWidth > 720 ? Math.round(Math.min(200, innerWidth * 0.15)) : 0;
  const vy = garageOpen && innerWidth <= 720 ? Math.round(innerHeight * 0.2) : 0;
  if (vx !== view.x || vy !== view.y || innerWidth !== view.w || innerHeight !== view.h) {
    view.x = vx;
    view.y = vy;
    view.w = innerWidth;
    view.h = innerHeight;
    if (vx || vy) camera.setViewOffset(innerWidth, innerHeight, -vx, vy, innerWidth, innerHeight);
    else camera.clearViewOffset();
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
const _ex = new THREE.Vector3();
const _spk = new THREE.Color();
const CHARGE_COLORS = [null, new THREE.Color('#4FA8FF'), new THREE.Color('#FF9A3A'), new THREE.Color('#D45BFF')];
const fx = new Map(); // per-car effect accumulators

function snowCover() {
  return world && !world.isRace ? weather.v.cover : 0;
}

function updateCarEffects(c, k, dt, near) {
  let a = fx.get(c);
  if (!a) fx.set(c, (a = { puff: 0, dust: 0, spark: 0, ember: 0, mud: 0 }));
  const sliding = c.drifting && !c.airborne && c.speed > 4 && Math.abs(c.driftAngle) > 0.12 && !c.offroad;
  const burnout = !!c.burnout && !c.offroad;
  const hardBrake = c.braking && c.speed > 9 && !c.offroad && !c.airborne;
  for (let i = 0; i < 2; i++) {
    c.rearWheelWorld(_wp, i);
    if ((sliding || hardBrake || burnout) && near) {
      const strength = sliding ? clamp(Math.abs(c.driftAngle) * 1.3, 0.25, 0.85) : 0.3;
      skids.add(k * 2 + i, _wp.x, _wp.y, _wp.z, strength, 0.16);
    } else skids.breakTrail(k * 2 + i);
  }
  if (!near) return;

  // snow: every wheel of the player's car presses a track into the snow
  const cover = snowCover();
  if (k === 0) {
    if (cover > 0.2 && !c.airborne && c.speed > 0.3) {
      for (let i = 0; i < c.wheels.length; i++) {
        c.wheelWorld(_wp, i);
        world.road.query(_wp.x, _wp.z, _tq);
        _wp.y = world.terrain.ground(_wp.x, _wp.z, _tq);
        tracks.add(i, _wp.x, _wp.y, _wp.z, 1, c.tireWidth);
      }
    } else for (let i = 0; i < 4; i++) tracks.breakTrail(i);
  }

  // drift smoke: the player's chosen style; rivals puff plain cloud smoke at half rate
  if (sliding || burnout) {
    const style = k === 0 ? settings.smoke : 'cloud';
    a.puff += dt * (burnout ? 26 : (12 + Math.abs(c.driftAngle) * 40) * clamp(c.speed / 14, 0.4, 1.3)) * (k ? 0.5 : 1) * smoke.rate(style);
    while (a.puff >= 1) {
      a.puff -= 1;
      c.rearWheelWorld(_wp, Math.random() < 0.5 ? 0 : 1);
      smoke.emit(style, _wp.x, _wp.y, _wp.z, c.vx, c.vz, Math.abs(c.driftAngle), sky.night);
      // in snow, drifting also throws up powder
      if (cover > 0.4 && Math.random() < 0.6) smoke.dust(_wp.x, _wp.y, _wp.z, c.vx, c.vz, _snowDust);
    }
  } else a.puff = 0;

  // drift-turbo sparks under the rear wheels, colored by charge level (race mode)
  const lvl = c.drifting ? c.chargeLevel : c.botCharge || 0;
  if (lvl > 0 && !c.airborne && c.speed > 5) {
    a.spark += dt * (lvl === 3 ? 60 : 40);
    const col = CHARGE_COLORS[lvl];
    while (a.spark >= 1) {
      a.spark -= 1;
      c.rearWheelWorld(_wp, Math.random() < 0.5 ? 0 : 1);
      const side = (Math.random() - 0.5) * 5;
      _spk.copy(col).offsetHSL(0, 0, (Math.random() - 0.3) * 0.2);
      sparks.spawn(
        _wp.x, _wp.y + 0.06, _wp.z,
        c.vx * 0.55 + Math.cos(c.yaw) * side, 1.5 + Math.random() * 2.5, c.vz * 0.55 - Math.sin(c.yaw) * side,
        0.05 + Math.random() * 0.05, 0.22 + Math.random() * 0.2, _spk,
      );
    }
  } else a.spark = 0;

  // boost embers out of the exhaust
  if (c.boost > 0) {
    a.ember += dt * 50;
    const bc = BOOST_COLORS[c.boostKind] || BOOST_COLORS[2];
    const s = Math.sin(c.yaw), co = Math.cos(c.yaw);
    while (a.ember >= 1) {
      a.ember -= 1;
      const tip = c.pipes[Math.random() < 0.5 ? 0 : c.pipes.length - 1];
      _ex.set(c.x + co * tip.x + s * (tip.z - 0.05), c.y + tip.y + 0.02, c.z - s * tip.x + co * (tip.z - 0.05));
      _spk.set(Math.random() < 0.4 ? bc.core : bc.flame);
      sparks.spawn(
        _ex.x, _ex.y, _ex.z,
        c.vx * 0.6 - s * (3 + Math.random() * 3) + (Math.random() - 0.5), 0.6 + Math.random() * 1.2, c.vz * 0.6 - co * (3 + Math.random() * 3) + (Math.random() - 0.5),
        (0.07 + Math.random() * 0.07) * c.flameSize, 0.18 + Math.random() * 0.18, _spk, -2,
      );
    }
  } else a.ember = 0;

  // dirt / grass / snow dust, and mud splashes
  if ((c.offroad || c.mud > 0.15 || (world.isRace && world.style === 'dirt')) && !c.airborne && c.speed > 3) {
    const mud = c.mud > 0.15;
    a.dust += dt * clamp(c.speed / 16, 0, 1) * (mud ? 34 : c.offroad ? 18 : 7) * (k ? 0.5 : 1);
    if (mud) _dust.set(world.def.ground.mud || '#5A3F2A');
    else if (world.isRace) world.dustColor(_dust);
    else _dust.set(BIOMES[world.terrain.biomeIndex(c.x, c.z)].dirt).lerp(_snowDust, clamp(cover * 1.4, 0, 1));
    while (a.dust >= 1) {
      a.dust -= 1;
      c.rearWheelWorld(_wp, Math.random() < 0.5 ? 0 : 1);
      puffs.spawn(
        _wp.x, _wp.y + 0.1, _wp.z,
        c.vx * 0.15 + (Math.random() - 0.5), (mud ? 1.2 : 0.4) + Math.random() * 0.6, c.vz * 0.15 + (Math.random() - 0.5),
        (mud ? 0.22 : 0.18) + Math.random() * 0.18, (mud ? 0.5 : 0.6) + Math.random() * 0.4, _dust,
      );
    }
  } else a.dust = 0;
}

function updateEffects(dt) {
  updateCarEffects(car, 0, dt, true);
  raceCars.forEach((c, i) => {
    const d2 = (c.x - camera.position.x) ** 2 + (c.z - camera.position.z) ** 2;
    updateCarEffects(c, i + 1, dt, d2 < 90 * 90);
  });
  tracks.material.opacity = clamp((snowCover() - 0.15) * 2, 0, 1);
  skids.update(dt);
  tracks.update(dt);
  if (garageOpen && garageDraft && car) {
    garageSmokeT += dt;
    if (garageSmokeT > 0.28) {
      garageSmokeT = 0;
      const bx = -Math.sin(car.yaw) * 2.2;
      const bz = -Math.cos(car.yaw) * 2.2;
      for (let i = 0; i < 2; i++) {
        car.rearWheelWorld(_wp, i);
        smoke.emit(garageDraft.smoke, _wp.x, _wp.y + 0.12, _wp.z, bx, bz, 0.85, sky.night);
      }
    }
  }
  smoke.update(dt, camera.position, sky.night);
  puffs.update(dt, camera.position);
  sparks.update(dt);
}

// player car events: turbo, tricks
function carEvents() {
  for (const e of car.events) {
    if (state !== 'play') continue;
    if (e.type === 'charge') audio.charge(e.level);
    else if (e.type === 'boost') {
      const lvl = typeof e.kind === 'number' ? e.kind : e.kind === 'pad' ? 2 : 2;
      audio.boost(lvl);
      shake = Math.max(shake, 0.04 + lvl * 0.02);
      if (e.kind === 2) ui.popup('super turbo!', 'boost', 'small');
      else if (e.kind === 3) ui.popup('ultra turbo!', 'boost', 'best');
      else if (e.kind === 'pad') ui.note('boost pad!');
    } else if (e.type === 'trick') {
      audio.trick();
    } else if (e.type === 'land') {
      audio.land();
      ui.popup(e.tricks > 1 ? `trick x${e.tricks}!` : 'trick!', 'boost', e.tricks > 1 ? 'best' : 'small');
      if (!race) score.total += 250 * e.tricks;
    }
  }
  car.events.length = 0;
  for (const c of raceCars) c.events.length = 0;
}

// ---- main loop ----------------------------------------------------------------------------

let last = performance.now();
let acc = 0;
const carHits = [];
const IDLE = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const toyEvents = []; // 'boost' | 'loop' | 'loopdone' from the toy room track

function handleActions() {
  if (input.take('blur') && state === 'play' && !onlineRace) setPause(true);
  if (state === 'title' && garageOpen) {
    if (input.take('pause') || input.take('start') || input.take('padA')) openGarage(false);
  } else if (state === 'title') {
    if (input.take('start') || input.take('padA')) startPlay();
  } else if (state === 'play') {
    if (input.take('pause')) setPause(!onlineMenu);
    if (input.take('reset') && (!race || race.started)) {
      resetCar();
      ui.note(race ? 'back on the track' : 'back on the road');
    }
    if (input.take('cruise')) {
      if (race) ui.note('no cruise control in a race!');
      else {
        cruise = !cruise;
        if (cruise) proCruise = false;
        ui.note(cruise ? 'cruise on. steer any time' : 'cruise off');
      }
    }
    if (input.take('pro')) {
      if (race) ui.note('no pro drift in a race!');
      else {
        proCruise = !proCruise;
        if (proCruise) {
          cruise = false;
          proDriver.reset();
        }
        ui.note(proCruise ? 'pro drift on' : 'pro drift off');
      }
    }
    if (race && resultsShown && !onlineRace && (input.take('start') || input.take('padA'))) startRace(world.def.key);
  } else if (state === 'pause') {
    if (input.take('pause')) setPause(false);
  }
  if (state === 'play' || state === 'pause') {
    if (input.take('camera')) {
      const i = CAM_ORDER.indexOf(settings.camera);
      settings.camera = CAM_ORDER[(i + 1) % CAM_ORDER.length];
      ui.note(CAM_NAMES[settings.camera]);
      syncUi();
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

// test hooks: debug.driver(car, road) -> input; debug.fastForward(seconds) runs a race without drawing
const debug = {
  driver: null,
  fastForward(seconds) {
    if (!race) return;
    for (let t = 0; t < seconds; t += 1 / 60) {
      stepRace(1 / 60);
      for (const c of [car, ...raceCars]) c.events.length = 0;
      if (race.phase === 'done') break;
    }
  },
};

function driveInput() {
  const raw = input.poll();
  if (debug.driver && state === 'play') return debug.driver(car, world.road);
  // title: cruise along. in the garage: pull over (unless mid-ramp) so you can look the car over
  if (state === 'title') return autopilot(garageOpen && car.rampT <= 0 && !car.airborne ? 0 : 14);
  if (state !== 'play' || onlineMenu) return IDLE;
  // online and tabbed away: autopilot holds the wheel so the car isn't a parked obstacle
  if (onlineRace && race && document.hidden && race.started) {
    const me = race.player;
    return me.driver.drive(1 / 30, { racers: race.racers, self: me, traffic: world.traffic });
  }
  if (proCruise) {
    // the player's steering moves the car to that side of its line (it still stays on the road)
    const ap = proAutopilot(raw.steer);
    return {
      throttle: raw.brake ? 0 : ap.throttle,
      brake: raw.brake ? raw.brake : ap.brake,
      steer: ap.steer,
      handbrake: ap.handbrake || raw.handbrake,
    };
  }
  if (cruise) {
    // same autopilot as the title/menu drive; steering and braking still let the player take over
    const ap = autopilot(14);
    return {
      throttle: raw.brake ? 0 : ap.throttle,
      brake: raw.brake ? raw.brake : ap.brake,
      steer: Math.abs(raw.steer) > 0.05 ? raw.steer : ap.steer,
      handbrake: raw.handbrake,
    };
  }
  // touch: gas is automatic (eases off at a comfy speed) unless braking
  if (touchMode && !raw.brake && raw.throttle === 0) {
    if (race) raw.throttle = 1;
    else raw.throttle = car.speed < 21 ? 1 : car.drifting ? 0.7 : 0.25;
  }
  return raw;
}

// one frame of race simulation (all racers); returns the player's hardest hit
function stepRace(dt) {
  let impact = 0;
  const raw = driveInput();
  const R = race.racers;
  // other players (and, on a guest, the bots) move from network updates
  if (onlineRace) online.tick(dt, race, world);
  const inputs = R.map((r) => {
    const i = race.inputFor(r, raw, dt);
    return { throttle: i.throttle, brake: i.brake, steer: i.steer, handbrake: i.handbrake };
  });
  const cars = R.map((r) => r.car);
  const fixed = R.map((r) => r.puppet || !!r.gone);
  const me = R.indexOf(race.player);
  acc += dt;
  let n = 0;
  while (acc >= STEP && n < 12) {
    for (let k = 0; k < cars.length; k++) {
      if (fixed[k]) continue;
      cars[k].step(STEP, inputs[k], world);
      const hit = world.collideCar(cars[k]);
      if (R[k].isPlayer) impact = Math.max(impact, hit);
      world.checkPads(cars[k]);
    }
    world.collideCars(cars, carHits, fixed);
    impact = Math.max(impact, carHits[me] * 0.6);
    acc -= STEP;
    n++;
  }
  if (n >= 12) acc = 0;
  race.update(dt);
  world.update(dt, car.x, car.z, car.q.index ?? 0, 2);
  return impact;
}

function loop(now) {
  requestAnimationFrame(loop);
  let dt = (now - last) / 1000;
  last = now;
  if (!(dt > 0)) dt = 1 / 60;
  dt = Math.min(dt, 0.1);
  frameDt = dt;
  online.pump(); // keep the line to the room alive, even while a track is loading
  if (quickplay.active && state === 'play' && !race) quickplay.tick(dt, car.packState());
  updateCruiseCars(dt);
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
  let screws = 0;
  let breaks = [];
  if (simulating && race) {
    impact = stepRace(dt);
    updateEffects(dt);
  } else if (simulating) {
    const inp = driveInput();
    acc += dt;
    let n = 0;
    while (acc >= STEP && n < 12) {
      if (car.loopRide) {
        // toy room loop: the car rides the loop on rails
        if (world.rideLoop(car, STEP)) toyEvents.push('loopdone');
        world.road.query(car.x, car.z, car.q);
      } else {
        car.step(STEP, inp, world);
        impact = Math.max(impact, world.collideCar(car));
        if (world.takeBreaks) breaks.push(...world.takeBreaks());
        cones += world.hitCones(car);
        screws += world.checkScrews(car);
        const t = world.toyTriggers ? world.toyTriggers(car) : null;
        if (t) toyEvents.push(t);
      }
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
  if (simulating && !race && (car.y < TERRAIN.waterLevel + 0.15 || car.q.dist > 140)) {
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
    if (screws) { settings.screws += screws; saveSettings(); audio.tok(); }
    for (const t of toyEvents) {
      if (t === 'loop') audio.boost(1);
      else if (t === 'loopdone') {
        audio.land();
        ui.popup('loop!', '+300', 'best');
        score.total += 300;
      }
    }
  }
  toyEvents.length = 0;
  carEvents();
  if (state === 'play' && race) {
    raceEvents();
    const p = race.player;
    ui.updateRace({
      track: world.def.name,
      lap: p.lap,
      laps: race.laps,
      time: p.finished ? p.finishTime : race.t,
      bestLap: p.bestLap,
      place: p.place,
      count: race.racers.length,
      standings: race.standings(),
    });
    ui.turbo(car.drifting ? car.chargeLevel : 0, car.boost > 0);
    ui.updateHud({
      score: score.total, best: score.best, km: score.km, speed: car.speed * 3.6, biome: '', weather: '', cruise: false, dt,
      drift: { active: false, chain: 0, mult: 1, idleFrac: 0 },
    });
  } else if (state === 'play') {
    ui.turbo(car.drifting ? car.chargeLevel : 0, car.boost > 0);
    const ev = score.update(dt, car, { crash: impact > 4.5, cones, screws, breaks });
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
      } else if (e.type === 'screw') {
        ui.popup('scrap screw', `+${e.points}`, 'small');
      } else if (e.type === 'block') {
        ui.popup('blocks!', `+${e.points}`, 'small');
        audio.tok();
      } else if (e.type === 'break') {
        ui.popup(e.kind, `${e.points}`, 'fail');
        audio.oops();
      }
    }

    const bi = world.terrain.biomeIndex(car.x, car.z);
    if (bi !== biomeShown) {
      biomeShown = bi;
      minimap.setBiomeColor(BIOMES[bi].grass[2]);
      if (BIOMES[bi].key === 'toyroom') ui.toast(BIOMES[bi].name, settings.stunts !== false ? 'loops & jumps ahead · turn them off in settings' : "you're a tiny toy car now");
      else ui.toast(BIOMES[bi].name);
      unlockBiomeAchievement(bi);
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
      screws: settings.screws,
      speed: car.speed * 3.6,
      biome: BIOMES[biomeShown].name,
      weather: settings.weather === 'auto' ? `auto: ${weather.type}` : weather.type,
      cruise,
      pro: proCruise,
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
  const indoor = !race && world.indoor ? world.indoor(camera.position.x, camera.position.z) : 0;
  weather.indoor = indoor;
  sky.setIndoor(indoor);
  weather.update(dt, camera.position, biomeKey());
  applyWeather(dt);
  const gloom = Math.max(sky.night, weather.v.overcast * 0.55);
  car.updateVisual(dt, world, gloom);
  for (const c of raceCars) c.updateVisual(dt, world, gloom);
  for (const e of cruiseCars.values()) if (e.car.root.visible) e.car.updateVisual(dt, world, gloom);
  if (world.setNight) world.setNight(gloom);
  placeCamera(dt);
  if (onlineRace && race && (state === 'play' || state === 'pause')) updateNameTags();
  else if (quickplay.active && state === 'play') updateCruiseTags();
  sky.update(dt, camera, car.root.position);
  if (cloudMat) cloudMat.emissiveIntensity = 0.3 * (1 - sky.night) * (1 - weather.v.overcast * 0.8);
  post.setNight(gloom);
  if ((state === 'play' || state === 'pause') && race) minimap.drawRace(world.track, race.racers);
  else if (state === 'play' || state === 'pause') minimap.draw(car, world, cam.yaw);
  audio.updateCar(car, dt, state === 'play');
  post.render(dt);
}

const _tagV = new THREE.Vector3();
const _tags = [];
function updateNameTags() {
  _tags.length = 0;
  const w = innerWidth;
  const h = innerHeight;
  for (const r of race.racers) {
    if (r.isPlayer) continue;
    const c = r.car;
    const d = Math.hypot(c.x - camera.position.x, c.z - camera.position.z);
    _tagV.set(c.x, c.y + 1.45, c.z).project(camera);
    // people are tagged from far away, bots only up close (so a bunched pack stays readable)
    const range = r.human ? 120 : 28;
    const visible = !r.gone && c.root.visible && d < range && _tagV.z < 1 && Math.abs(_tagV.x) < 1.1 && Math.abs(_tagV.y) < 1.1;
    _tags.push({
      id: r.id || r.name,
      name: r.away ? `${r.name} (away)` : r.name,
      paint: r.paint,
      visible,
      x: ((_tagV.x + 1) / 2) * w,
      y: ((1 - _tagV.y) / 2) * h,
      alpha: clamp(1.4 - d / (r.human ? 100 : 30), 0.3, 1),
    });
  }
  ui.updateTags(_tags);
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

// A failed start goes to the loader in index.html: it retries once with a clean reload, then shows
// a card with a reload button. (It also catches errors thrown before this line is ever reached.)
function bootFailed(err) {
  if (mdBoot) mdBoot.fail(err);
  else ui.showError(err && err.stack ? err.stack : String(err));
}
if (!mdBoot) {
  window.addEventListener('error', (e) => {
    if (state === 'loading') bootFailed(e.error || e.message || e);
  });
}

boot().catch((err) => {
  console.error(err);
  bootFailed(err);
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
  get race() {
    return race;
  },
  online,
  startRace,
  quitToMenu,
  get mode() {
    return mode;
  },
  openGarage,
  garage,
};
