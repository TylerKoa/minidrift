// DOM side: title, HUD, pause menu, toasts and popups.

import { PAINTS, VIBES, BIOMES } from './config.js?v=reverse-fix-1';
import { tierFor } from './score.js?v=reverse-fix-1';
import { unlockId, unlockCost, isUnlocked, draftUnlockCost } from './unlocks.js?v=reverse-fix-1';
import { WEATHERS } from './weather.js?v=reverse-fix-1';
import { SMOKES } from './effects.js?v=reverse-fix-1';

export const GLOWS = [
  { key: 'off', name: 'no underglow' },
  { key: 'rainbow', name: 'rainbow' },
  { key: '#ff5fd2', name: 'pink' },
  { key: '#3ee6ff', name: 'cyan' },
  { key: '#9b6bff', name: 'purple' },
  { key: '#8cff5a', name: 'lime' },
  { key: '#ffa63d', name: 'orange' },
];

import { TRACKS, DIFFICULTIES } from './tracks.js?v=reverse-fix-1';
import { BODIES, KITS, WINGS, PIPES, CAMBERS } from './carmodels.js?v=reverse-fix-1';
import { ordinal, fmtTime } from './race.js?v=reverse-fix-1';

const TRACK_ICONS = {
  woods: 'linear-gradient(135deg, #5B9446 0 55%, #A07A52 55% 100%)',
  gp: 'repeating-linear-gradient(90deg, #E0413F 0 6px, #F4F1EA 6px 12px)',
  city: 'linear-gradient(180deg, #9FB7CF 0 40%, #F2D3A2 40% 70%, #3E414D 70% 100%)',
};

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
      screws: $('#screws'),
      cruise: $('#cruise-chip'),
      cruiseBtn: $('#btn-cruise'),
      proBtn: $('#btn-pro'),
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
        b.dataset.name = p.name;
        b.dataset.unlock = unlockId('paint', p.key);
        b.addEventListener('click', () => h.onPaint(p.key, !!b.closest('#garage')));
        box.appendChild(b);
      }
    }
    for (const box of document.querySelectorAll('[data-vibes]')) {
      for (const v of VIBES) {
        const b = document.createElement('button');
        b.textContent = v.name;
        b.dataset.v = v.key;
        b.dataset.name = v.name;
        b.dataset.unlock = unlockId('vibe', v.key);
        b.addEventListener('click', () => h.onVibe(v.key));
        box.appendChild(b);
      }
    }
    for (const box of document.querySelectorAll('[data-weathers]')) {
      for (const w of WEATHERS) {
        const b = document.createElement('button');
        b.textContent = w.name;
        b.dataset.v = w.key;
        b.dataset.name = w.name;
        b.dataset.unlock = unlockId('weather', w.key);
        b.addEventListener('click', () => h.onWeather(w.key));
        box.appendChild(b);
      }
    }
    const segFill = (sel, list, fn, kind) => {
      for (const box of document.querySelectorAll(sel)) {
        for (const it of list) {
          const b = document.createElement('button');
          b.textContent = it.name;
          b.dataset.v = it.key;
          b.dataset.name = it.name;
          if (kind) b.dataset.unlock = unlockId(kind, it.key);
          b.addEventListener('click', () => fn(it.key, !!b.closest('#garage')));
          box.appendChild(b);
        }
      }
    };
    segFill('[data-smokes]', SMOKES, (k, inGarage) => h.onSmoke(k, inGarage), 'smoke');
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
        b.dataset.name = g.name;
        b.dataset.unlock = unlockId('glow', g.key);
        b.addEventListener('click', () => h.onGlow(g.key, !!b.closest('#garage')));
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
    $('#btn-restart').addEventListener('click', () => h.onRestart());
    $('#btn-menu').addEventListener('click', () => h.onMenu());
    $('#btn-again').addEventListener('click', () => h.onRestart());
    $('#btn-next').addEventListener('click', () => h.onNextTrack());
    $('#btn-res-menu').addEventListener('click', () => h.onMenu());
    $('#mode-tabs').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => h.onMode(b.dataset.v)));
    // garage
    $('#btn-garage').addEventListener('click', () => h.onGarage(true));
    $('#btn-garage-done').addEventListener('click', () => h.onGarage(false));
    $('#btn-buy').addEventListener('click', () => h.onBuyDraft());
    const bar = (v, lo, hi) => Math.round(Math.max(0.08, Math.min(1, (v - lo) / (hi - lo))) * 100);
    for (const c of BODIES) {
      const b = document.createElement('button');
      b.className = 'car-btn';
      b.dataset.v = c.key;
      b.dataset.unlock = unlockId('car', c.key);
      b.dataset.blurb = c.blurb;
      b.innerHTML = `<span class="cn"></span><span class="stats">speed<span class="bar"><i></i></span>launch<span class="bar"><i></i></span>off-road<span class="bar"><i></i></span></span><span class="cb"></span>`;
      b.querySelector('.cn').textContent = c.name;
      b.querySelector('.cb').textContent = c.blurb;
      const bars = b.querySelectorAll('.bar i');
      bars[0].style.width = `${bar(c.stats.top, 0.93, 1.04)}%`;
      bars[1].style.width = `${bar(c.stats.accel, 0.86, 1.09)}%`;
      bars[2].style.width = `${bar(c.stats.offroad, 0.5, 1.8)}%`;
      b.addEventListener('click', () => h.onLook({ body: c.key }));
      $('#car-list').appendChild(b);
    }
    const lookSeg = (id, list, key) => {
      for (const o of list) {
        const b = document.createElement('button');
        b.textContent = o.name;
        b.dataset.v = o.v;
        b.dataset.name = o.name;
        b.dataset.unlock = unlockId('mod', `${key}:${o.v}`);
        b.addEventListener('click', () => h.onLook({ [key]: o.v }));
        $(id).appendChild(b);
      }
    };
    lookSeg('#seg-kit', KITS, 'kit');
    lookSeg('#seg-wing', WINGS, 'wing');
    lookSeg('#seg-pipes', PIPES, 'pipes');
    lookSeg('#seg-camber', CAMBERS, 'camber');
    // online
    $('#mp-quickplay').addEventListener('click', () => h.onQuickplay());
    $('#mp-name').addEventListener('change', (e) => h.onName(e.target.value));
    $('#mp-name').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') e.target.blur();
    });
    $('#mp-leave').addEventListener('click', () => h.onLeaveRoom());
    $('#seg-bots').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => h.onBots(b.dataset.v === 'on')));
    this.tagsEl = $('#tags');
    this.tags = new Map();
    for (const t of TRACKS) {
      const b = document.createElement('button');
      b.className = 'track-btn';
      b.dataset.v = t.key;
      b.innerHTML = `<span class="ic"></span><span><span class="tn"></span><span class="tb"></span></span>`;
      b.querySelector('.ic').style.background = TRACK_ICONS[t.key] || '#ccc';
      b.querySelector('.tn').textContent = t.name;
      b.querySelector('.tb').textContent = t.blurb;
      b.addEventListener('click', () => h.onTrack(t.key));
      $('#track-list').appendChild(b);
    }
    for (const d of DIFFICULTIES) {
      const b = document.createElement('button');
      b.textContent = d.name;
      b.dataset.v = d.key;
      b.addEventListener('click', () => h.onDifficulty(d.key));
      $('#seg-diff').appendChild(b);
    }
    this.race = {
      track: $('#race-track'),
      lap: $('#race-lap'),
      time: $('#race-time'),
      bestLap: $('#race-bestlap'),
      place: $('#place'),
      placeOf: $('#place-of'),
      placeCard: $('#place-card'),
      standings: $('#standings'),
      countdown: $('#countdown'),
      banner: $('#banner'),
      turbo: $('#turbo'),
    };
    const seg = (id, fn) =>
      $(id).querySelectorAll('button').forEach((b) => b.addEventListener('click', () => fn(b.dataset.v)));
    seg('#seg-cycle', (v) => h.onCycle(v === 'on'));
    seg('#seg-cam', (v) => h.onCamera(v));
    seg('#seg-tilt', (v) => h.onTilt(+v));
    $('#vol-music').addEventListener('input', (e) => h.onMusicVol(+e.target.value));
    $('#vol-sfx').addEventListener('input', (e) => h.onSfxVol(+e.target.value));
    $('#btn-update').addEventListener('click', () => h.onUpdateGame());
    $('#btn-google-signout').addEventListener('click', () => h.onGoogleSignOut());
    // keep keyboard focus off buttons so space/arrows go to the car
    document.addEventListener('click', (e) => {
      if (e.target.closest('button')) e.target.closest('button').blur();
    });
  }

  setBodyAvailable(key, ok) {
    document.querySelectorAll(`#car-list .car-btn[data-v="${key}"]`).forEach((b) => {
      b.disabled = !ok;
      b.classList.toggle('hidden', !ok);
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

  _syncUnlocks(s) {
    document.querySelectorAll('[data-screw-count]').forEach((el) => (el.textContent = String(s.screws || 0)));
    document.querySelectorAll('[data-unlock]').forEach((b) => {
      const id = b.dataset.unlock;
      const locked = !isUnlocked(s, id);
      const cost = unlockCost(id);
      b.classList.toggle('locked', locked);
      if (b.classList.contains('car-btn')) {
        const cb = b.querySelector('.cb');
        if (cb) cb.textContent = locked ? `${b.dataset.blurb} · ${cost} screws` : b.dataset.blurb;
      } else if (b.classList.contains('swatch')) {
        const label = locked ? `${b.dataset.name} · ${cost} screws` : b.dataset.name;
        b.title = label;
        b.setAttribute('aria-label', label);
      } else if (b.dataset.name) {
        b.textContent = locked ? `${b.dataset.name} · ${cost}` : b.dataset.name;
      }
    });
  }

  sync(s) {
    const draft = s.draft || { look: s.look, paint: s.paint, glow: s.glow, smoke: s.smoke };
    const mark = (sel, v) => document.querySelectorAll(sel).forEach((b) => b.classList.toggle('on', b.dataset.v === String(v)));
    mark('[data-swatches] .swatch', draft.paint);
    mark('[data-vibes] button', s.autoCycle ? '__none' : s.vibe);
    mark('[data-weathers] button', s.weather);
    mark('[data-glows] .swatch', draft.glow);
    mark('[data-smokes] button', draft.smoke);
    mark('#seg-cycle button', s.autoCycle ? 'on' : 'off');
    mark('#seg-cam button', s.camera);
    mark('#seg-tilt button', s.tilt);
    mark('#mode-tabs button', s.mode);
    const look = draft.look || {};
    mark('#car-list .car-btn', look.body);
    mark('#seg-kit button', look.kit || 0);
    mark('#seg-wing button', look.wing || 0);
    mark('#seg-pipes button', look.pipes || 0);
    mark('#seg-camber button', look.camber || 0);
    this._syncUnlocks(s);
    const body = BODIES.find((b) => b.key === look.body) || BODIES[0];
    // the truck doesn't take the bolt-on mods
    for (const id of ['#seg-kit', '#seg-wing', '#seg-pipes']) $(id).querySelectorAll('button').forEach((b) => (b.disabled = !!body.fixed));
    const equippedLook = s.look || {};
    const equippedBody = BODIES.find((b) => b.key === equippedLook.body) || BODIES[0];
    const mods = (equippedBody.fixed ? 0 : (equippedLook.kit ? 1 : 0) + (equippedLook.wing ? 1 : 0) + (equippedLook.pipes ? 1 : 0)) + (equippedLook.camber ? 1 : 0);
    $('#garage-sum').textContent = mods ? `${equippedBody.name} +${mods}` : equippedBody.name;
    const preview = $('#garage-preview');
    if (preview) preview.textContent = `${body.name} preview`;
    const total = draftUnlockCost(s, draft);
    const totalEl = $('#garage-total');
    if (totalEl) totalEl.textContent = `${total} screws`;
    const buy = $('#btn-buy');
    if (buy) {
      buy.textContent = total ? `buy · ${total}` : 'equip';
      buy.disabled = total > (s.screws || 0);
    }
    mark('#track-list .track-btn', s.track);
    mark('#seg-diff button', s.difficulty);
    $('#vol-music').value = s.musicVol;
    $('#vol-sfx').value = s.sfxVol;
    const race = s.mode === 'race';
    const online = s.mode === 'online';
    document.body.classList.toggle('title-race', race);
    document.body.classList.toggle('title-online', online);
    if (document.activeElement !== $('#mp-name')) $('#mp-name').value = s.name || '';
    $('#btn-start').textContent = race ? 'start race' : 'start driving';
    $('#title-tag').textContent = race ? 'tiny kart racing, big turbos' : online ? 'shared online cruise map' : 'a tiny, chill, endless drive';
    $('#title-foot').textContent = race || online
      ? 'hold space to drift, let go to boost. tap space off a jump to trick.'
      : document.body.classList.contains('touch-mode')
        ? 'tap start. arrows steer, hold drift to slide, let go to boost. gas is automatic.'
        : 'gamepad works too. new road every time.';
  }

  // ---- online lobby ---------------------------------------------------------------------

  renderAchievements(settings) {
    const list = $('#ach-list');
    if (!list) return;
    const ach = settings.achievements || {};
    const found = BIOMES.filter((b) => ach[`biome:${b.key}`]).length;
    $('#ach-count').textContent = `${found}/${BIOMES.length}`;
    list.innerHTML = '';
    for (const b of BIOMES) {
      const li = document.createElement('li');
      const done = !!ach[`biome:${b.key}`];
      li.className = done ? 'done' : 'locked';
      li.innerHTML = `<span class="ach-dot"></span><span class="ach-name"></span><span class="ach-season"></span>`;
      li.querySelector('.ach-dot').style.background = b.grass[2];
      li.querySelector('.ach-name').textContent = done ? b.name : '???';
      li.querySelector('.ach-season').textContent = done ? b.season : 'not found';
      list.appendChild(li);
    }
    const all = document.createElement('li');
    all.className = ach['biome:all'] ? 'done' : 'locked';
    all.innerHTML = `<span class="ach-dot"></span><span class="ach-name"></span><span class="ach-season"></span>`;
    all.querySelector('.ach-dot').style.background = '#FFD166';
    all.querySelector('.ach-name').textContent = ach['biome:all'] ? 'Every Biome Found' : '???';
    all.querySelector('.ach-season').textContent = ach['biome:all'] ? 'complete' : `${found}/${BIOMES.length}`;
    list.appendChild(all);
    const acct = settings.account;
    $('#account-status').textContent = acct ? `signed in as ${acct.name || acct.email || 'google account'}` : 'saving on this device';
    $('#btn-google-signout').classList.toggle('hidden', !acct);
  }

  setOnlineStatus(text, err = false) {
    const el = $('#mp-status');
    el.textContent = text || '';
    el.classList.toggle('err', !!err);
  }

  setOnlineBusy(busy) {
    for (const id of ['#mp-quickplay']) $(id).disabled = busy;
  }

  // st: { players, settings, inRace, code, host, me } or null when not in a room
  updateLobby(st) {
    const b = document.body.classList;
    b.toggle('mp-in-lobby', !!st);
    b.toggle('mp-host', !!(st && st.host));
    b.toggle('mp-guest', !!(st && !st.host));
    if (!st) return;
    $('#mp-room').textContent = 'shared cruise';
    const ul = $('#mp-players');
    ul.innerHTML = '';
    for (const p of st.players) {
      const li = document.createElement('li');
      if (p.id === st.me) li.classList.add('me');
      li.innerHTML = `<span class="d"></span><span class="nm"></span>`;
      li.querySelector('.d').style.background = p.paint;
      li.querySelector('.nm').textContent = p.name;
      if (true) {
        const t = document.createElement('span');
        t.className = 'badge';
        t.textContent = p.host ? 'host' : 'online';
        li.appendChild(t);
      }
      ul.appendChild(li);
    }
    $('#mp-guest').textContent = st.players.length > 1 ? `${st.players.length} drivers on the map` : 'you are first on the map. others can drop in';
  }

  // online race? hides restart, relabels leave buttons
  setOnlineRace(on, host) {
    document.body.classList.toggle('mode-online', on);
    $('#btn-menu').textContent = on ? 'leave race' : 'main menu';
    $('#btn-res-menu').textContent = on ? (host ? 'back to lobby' : 'leave room') : 'menu';
  }

  // floating name tags over other racers. list: [{ id, name, paint, x, y, visible }]
  updateTags(list) {
    const seen = new Set();
    for (const t of list) {
      seen.add(t.id);
      let el = this.tags.get(t.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'tag-name';
        el.innerHTML = '<i></i><span></span>';
        this.tagsEl.appendChild(el);
        this.tags.set(t.id, el);
      }
      if (el._name !== t.name) {
        el.querySelector('span').textContent = t.name;
        el.querySelector('i').style.background = t.paint;
        el._name = t.name;
      }
      el.style.display = t.visible ? '' : 'none';
      if (t.visible) {
        el.style.transform = `translate(${t.x.toFixed(1)}px, ${t.y.toFixed(1)}px) translate(-50%, -100%)`;
        el.style.opacity = t.alpha.toFixed(2);
      }
    }
    for (const [id, el] of this.tags) {
      if (!seen.has(id)) {
        el.remove();
        this.tags.delete(id);
      }
    }
  }

  showGarage(on) {
    $('#garage').classList.toggle('hidden', !on);
    document.body.classList.toggle('garage-open', on);
  }

  setBest(text) {
    $('#race-best').textContent = text;
  }

  // which HUD to show while driving
  setMode(mode) {
    document.body.classList.toggle('mode-race', mode === 'race');
  }

  // ---- race HUD -----------------------------------------------------------------------

  updateRace(d) {
    const e = this.race;
    const L = this._last;
    const set = (key, el, text) => {
      if (L[key] !== text) {
        el.textContent = text;
        L[key] = text;
      }
    };
    set('rtrack', e.track, d.track);
    set('rlap', e.lap, `lap ${Math.max(1, Math.min(d.lap, d.laps))}/${d.laps}`);
    set('rtime', e.time, fmtTime(d.time));
    set('rbest', e.bestLap, `best lap ${isFinite(d.bestLap) ? fmtTime(d.bestLap) : '--'}`);
    const pl = ordinal(d.place);
    if (L.rplace !== pl) {
      e.place.textContent = pl;
      e.placeCard.classList.remove('bump');
      void e.placeCard.offsetWidth;
      e.placeCard.classList.add('bump');
      L.rplace = pl;
    }
    set('rof', e.placeOf, `/ ${d.count}`);
    const sig = d.standings.map((r) => `${r.name}${r.finished ? '!' : ''}${r.away ? '~' : ''}`).join(',');
    if (L.rstand !== sig) {
      L.rstand = sig;
      e.standings.innerHTML = '';
      d.standings.forEach((r, k) => {
        const li = document.createElement('li');
        if (r.isPlayer) li.classList.add('me');
        if (r.finished) li.classList.add('done');
        li.innerHTML = `<span class="n">${k + 1}</span><span class="d"></span><span class="nm"></span>`;
        li.querySelector('.d').style.background = r.paint;
        li.querySelector('.nm').textContent = r.away ? `${r.name} (away)` : r.name;
        e.standings.appendChild(li);
      });
    }
  }

  // drift-turbo meter: level 0-3, or boosting
  turbo(level, boosting) {
    const k = boosting ? 'boost' : String(level);
    if (this._last.turbo === k) return;
    this._last.turbo = k;
    const t = this.race.turbo;
    t.className = 'turbo';
    if (boosting) t.classList.add('on', 'boosting');
    else if (level > 0) t.classList.add('on', `l${level}`);
  }

  countdown(text, go = false) {
    const c = this.race.countdown;
    c.textContent = text;
    c.classList.remove('on', 'go');
    void c.offsetWidth;
    c.classList.add('on');
    if (go) c.classList.add('go');
  }

  banner(text, warn = false, seconds = 1.6) {
    const b = this.race.banner;
    if (text === null) {
      b.classList.remove('on', 'warn');
      this._bannerText = null;
      return;
    }
    if (this._bannerText !== text) {
      b.textContent = text;
      this._bannerText = text;
    }
    b.classList.add('on');
    b.classList.toggle('warn', warn);
    clearTimeout(this._bannerT);
    if (seconds > 0) this._bannerT = setTimeout(() => this.banner(null), seconds * 1000);
  }

  showResults(r) {
    $('#res-title').textContent = r.title;
    $('#res-sub').textContent = r.sub;
    $('#res-note').textContent = r.note || '';
    const body = $('#res-body');
    body.innerHTML = '';
    for (const row of r.rows) {
      const tr = document.createElement('tr');
      if (row.isPlayer) tr.classList.add('me');
      tr.innerHTML = `<td>${row.place}</td><td><span class="d"></span><span class="nm"></span></td><td class="t"></td><td class="b"></td>`;
      tr.querySelector('.d').style.background = row.paint;
      tr.querySelector('.nm').textContent = row.name;
      tr.querySelector('.t').textContent = row.time;
      if (row.estimated) tr.querySelector('.t').classList.add('est');
      tr.querySelector('.b').textContent = row.best;
      body.appendChild(tr);
    }
    $('#results').classList.remove('hidden');
  }

  hideResults() {
    $('#results').classList.add('hidden');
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
    set('screws', e.screws, `screws ${d.screws || 0}`);
    set('biome', e.biome, d.biome);
    set('weather', e.weather, d.weather);
    set('spd', e.spd, String(Math.round(d.speed)));
    const g = Math.min(1, d.speed / 160);
    const off = (157 * (1 - g)).toFixed(1);
    if (L.g !== off) {
      e.gauge.style.strokeDashoffset = off;
      L.g = off;
    }
    const cruiseKey = d.pro ? 'pro' : d.cruise ? 'cruise' : '';
    if (L.cruise !== cruiseKey) {
      e.cruise.classList.toggle('hidden', !cruiseKey);
      e.cruise.textContent = d.pro ? 'pro drift on' : 'cruise on';
      if (e.cruiseBtn) e.cruiseBtn.classList.toggle('on', !!d.cruise);
      if (e.proBtn) e.proBtn.classList.toggle('on', !!d.pro);
      L.cruise = cruiseKey;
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

  toast(name, small = 'now entering') {
    const t = this.el.toast;
    this.el.toastBig.textContent = name;
    t.querySelector('.t-small').textContent = small;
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
