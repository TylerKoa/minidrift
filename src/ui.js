// DOM side: title, HUD, pause menu, toasts and popups.

import { PAINTS, VIBES } from './config.js';
import { tierFor } from './score.js';
import { WEATHERS } from './weather.js';
import { SMOKES } from './effects.js';

export const GLOWS = [
  { key: 'off', name: 'no underglow' },
  { key: 'rainbow', name: 'rainbow' },
  { key: '#ff5fd2', name: 'pink' },
  { key: '#3ee6ff', name: 'cyan' },
  { key: '#9b6bff', name: 'purple' },
  { key: '#8cff5a', name: 'lime' },
  { key: '#ffa63d', name: 'orange' },
];
export const RIDES = [
  { key: 'car', name: 'coupe' },
  { key: 'truck', name: 'truck' },
];

const $ = (s) => document.querySelector(s);
const fmt = (n) => Math.floor(n).toLocaleString('en-US');

export class UI {
  constructor(h) {
    this.h = h;
    this.el = {
      loading: $('#loading'),
      loadFill: $('#load-fill'),
      title: $('#title'),
      hud: $('#hud'),
      pause: $('#pause'),
      biome: $('#biome-chip'),
      dist: $('#dist'),
      cruise: $('#cruise-chip'),
      score: $('#score'),
      best: $('#best'),
      drift: $('#drift'),
      driftWord: $('#drift-word'),
      driftPts: $('#drift-pts'),
      driftMult: $('#drift-mult'),
      driftBar: $('#drift-bar'),
      spd: $('#spd'),
      gauge: $('#gauge-fg'),
      hints: $('#hints'),
      toast: $('#toast'),
      toastBig: $('#toast-big'),
      popups: $('#popups'),
      note: $('#note'),
      weather: $('#weather-chip'),
    };
    this._last = {};

    for (const box of document.querySelectorAll('[data-swatches]')) {
      for (const p of PAINTS) {
        const b = document.createElement('button');
        b.className = 'swatch';
        b.style.background = p.color;
        b.title = p.name;
        b.setAttribute('aria-label', p.name);
        b.dataset.v = p.key;
        b.addEventListener('click', () => h.onPaint(p.key));
        box.appendChild(b);
      }
    }
    for (const box of document.querySelectorAll('[data-vibes]')) {
      for (const v of VIBES) {
        const b = document.createElement('button');
        b.textContent = v.name;
        b.dataset.v = v.key;
        b.addEventListener('click', () => h.onVibe(v.key));
        box.appendChild(b);
      }
    }
    for (const box of document.querySelectorAll('[data-weathers]')) {
      for (const w of WEATHERS) {
        const b = document.createElement('button');
        b.textContent = w.name;
        b.dataset.v = w.key;
        b.addEventListener('click', () => h.onWeather(w.key));
        box.appendChild(b);
      }
    }
    const segFill = (sel, list, fn) => {
      for (const box of document.querySelectorAll(sel)) {
        for (const it of list) {
          const b = document.createElement('button');
          b.textContent = it.name;
          b.dataset.v = it.key;
          b.addEventListener('click', () => fn(it.key));
          box.appendChild(b);
        }
      }
    };
    segFill('[data-rides]', RIDES, (k) => h.onVehicle(k));
    segFill('[data-smokes]', SMOKES, (k) => h.onSmoke(k));
    for (const box of document.querySelectorAll('[data-glows]')) {
      for (const g of GLOWS) {
        const b = document.createElement('button');
        b.className = 'swatch';
        if (g.key === 'off') b.classList.add('glow-off');
        else if (g.key === 'rainbow') b.classList.add('glow-rainbow');
        else b.style.background = g.key;
        b.title = g.name;
        b.setAttribute('aria-label', g.name);
        b.dataset.v = g.key;
        b.addEventListener('click', () => h.onGlow(g.key));
        box.appendChild(b);
      }
    }
    // tabs: each card switches its own panels
    for (const tabs of document.querySelectorAll('[data-tabs]')) {
      const card = tabs.parentElement;
      for (const b of tabs.querySelectorAll('button')) {
        b.addEventListener('click', () => {
          for (const o of tabs.querySelectorAll('button')) o.classList.toggle('on', o === b);
          for (const panel of card.querySelectorAll('[data-panel]')) panel.classList.toggle('hidden', panel.dataset.panel !== b.dataset.tab);
        });
      }
    }
    $('#btn-start').addEventListener('click', () => h.onStart());
    $('#btn-resume').addEventListener('click', () => h.onResume());
    $('#btn-newroad').addEventListener('click', () => h.onNewRoad());
    const seg = (id, fn) =>
      $(id).querySelectorAll('button').forEach((b) => b.addEventListener('click', () => fn(b.dataset.v)));
    seg('#seg-cycle', (v) => h.onCycle(v === 'on'));
    seg('#seg-cam', (v) => h.onCamera(v));
    seg('#seg-tilt', (v) => h.onTilt(+v));
    $('#vol-music').addEventListener('input', (e) => h.onMusicVol(+e.target.value));
    $('#vol-sfx').addEventListener('input', (e) => h.onSfxVol(+e.target.value));
    // keep keyboard focus off buttons so space/arrows go to the car
    document.addEventListener('click', (e) => {
      if (e.target.closest('button')) e.target.closest('button').blur();
    });
  }

  setRideAvailable(key, ok) {
    document.querySelectorAll(`[data-rides] button[data-v="${key}"]`).forEach((b) => {
      b.disabled = !ok;
      b.title = ok ? '' : 'model missing';
    });
  }

  setLoading(f) {
    this.el.loadFill.style.width = `${Math.round(f * 100)}%`;
  }

  hideLoading() {
    this.el.loading.classList.add('fade');
    setTimeout(() => this.el.loading.classList.add('hidden'), 700);
  }

  showError(msg) {
    $('#error').classList.remove('hidden');
    $('#error-text').textContent = msg;
  }

  show(name, on) {
    this.el[name].classList.toggle('hidden', !on);
  }

  setHudVisible(on) {
    this.el.hud.classList.toggle('hud-off', !on);
  }

  sync(s) {
    const mark = (sel, v) => document.querySelectorAll(sel).forEach((b) => b.classList.toggle('on', b.dataset.v === String(v)));
    mark('[data-swatches] .swatch', s.paint);
    mark('[data-vibes] button', s.autoCycle ? '__none' : s.vibe);
    mark('[data-weathers] button', s.weather);
    mark('[data-rides] button', s.vehicle);
    mark('[data-glows] .swatch', s.glow);
    mark('[data-smokes] button', s.smoke);
    mark('#seg-cycle button', s.autoCycle ? 'on' : 'off');
    mark('#seg-cam button', s.camera);
    mark('#seg-tilt button', s.tilt);
    $('#vol-music').value = s.musicVol;
    $('#vol-sfx').value = s.sfxVol;
  }

  updateHud(d) {
    const e = this.el;
    const L = this._last;
    const set = (key, el, text) => {
      if (L[key] !== text) {
        el.textContent = text;
        L[key] = text;
      }
    };
    set('score', e.score, fmt(d.score));
    set('best', e.best, fmt(d.best));
    set('dist', e.dist, `${d.km.toFixed(1)} km`);
    set('biome', e.biome, d.biome);
    set('weather', e.weather, d.weather);
    set('spd', e.spd, String(Math.round(d.speed)));
    const g = Math.min(1, d.speed / 125);
    const off = (157 * (1 - g)).toFixed(1);
    if (L.g !== off) {
      e.gauge.style.strokeDashoffset = off;
      L.g = off;
    }
    if (L.cruise !== d.cruise) {
      e.cruise.classList.toggle('hidden', !d.cruise);
      L.cruise = d.cruise;
    }
    const dr = d.drift;
    const on = dr.active || this._failHold > 0;
    if (L.dOn !== on) {
      e.drift.classList.toggle('on', on);
      L.dOn = on;
    }
    if (dr.active) {
      set('dpts', e.driftPts, fmt(dr.chain));
      set('dword', e.driftWord, tierFor(dr.chain).word);
      const m = `x${dr.mult}`;
      if (L.dmult !== m) {
        e.driftMult.textContent = m;
        e.driftMult.classList.remove('bump');
        void e.driftMult.offsetWidth;
        if (dr.mult > 1) e.driftMult.classList.add('bump');
        L.dmult = m;
      }
      e.driftBar.style.transform = `scaleX(${(1 - dr.idleFrac).toFixed(3)})`;
      if (this._failHold <= 0) e.drift.classList.remove('fail');
    }
    if (this._failHold > 0) this._failHold -= d.dt;
  }

  failDrift(points) {
    this.el.driftPts.textContent = fmt(points);
    this.el.driftWord.textContent = 'oops';
    this.el.drift.classList.add('fail');
    this._failHold = 0.9;
    this._last.dpts = null;
    this._last.dword = null;
  }

  toast(name) {
    const t = this.el.toast;
    this.el.toastBig.textContent = name;
    t.classList.add('on');
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => t.classList.remove('on'), 3400);
  }

  popup(word, points, cls = '') {
    const p = document.createElement('div');
    p.className = `popup ${cls}`;
    p.innerHTML = `<span class="pw"></span><span class="pp"></span>`;
    p.querySelector('.pw').textContent = word;
    p.querySelector('.pp').textContent = points;
    this.el.popups.appendChild(p);
    setTimeout(() => p.remove(), 2000);
  }

  note(text) {
    const n = this.el.note;
    n.textContent = text;
    n.classList.add('on');
    clearTimeout(this._noteT);
    this._noteT = setTimeout(() => n.classList.remove('on'), 1500);
  }

  fadeHints(on) {
    this.el.hints.classList.toggle('faded', on);
  }
}

UI.prototype._failHold = 0;
