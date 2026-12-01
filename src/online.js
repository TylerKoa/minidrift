// Online session: the lobby (who's here, which track) and keeping a race in sync.
//
// Everyone drives their own car on their own machine (so steering always feels instant) and
// sends its state ~20 times a second. The host also drives the bots and relays everything to
// everyone in one snapshot. Other cars are drawn a tenth of a second in the past, smoothly
// interpolated between updates, so they glide instead of teleport.

import { Room, PROTOCOL, MAX_PLAYERS, cleanCode } from './net.js';

const SEND_HZ = 20;
const DELAY = 110; // ms of interpolation buffer
const BOT_IDS = ['b0', 'b1', 'b2', 'b3', 'b4'];

export class Online {
  // hooks: { lobby(state), start(cfg), go(), left(id, name), closed(reason), note(text), status(text) }
  constructor(hooks) {
    this.hooks = hooks;
    this.room = null;
    this.profile = { name: 'player', paint: '#F2B33D' };
    this.players = []; // [{ id, name, paint, host, waiting }]
    this.settings = { track: 'woods', difficulty: 'normal', bots: true };
    this.inRace = false;
    this.cfg = null;
    this.raceId = 0;
    this.loaded = new Set();
    this.goTimer = null;
    this.buffers = new Map(); // racer id -> { off, list: [{ ts, s, p }] }
    this.latest = new Map(); // host: client id -> [ts, s, p]
    this.sendAcc = 0;
    this.traffic = null;
  }

  get active() {
    return !!(this.room && this.room.role);
  }

  get isHost() {
    return !!(this.room && this.room.isHost);
  }

  get myId() {
    return this.room ? this.room.id : null;
  }

  get code() {
    return this.room ? this.room.code : null;
  }

  // ---- joining ----------------------------------------------------------------------------

  async create(profile) {
    this.profile = { ...profile };
    this._newRoom();
    await this.room.host();
    this.players = [{ id: this.room.id, name: this.profile.name, paint: this.profile.paint, host: true }];
    this.inRace = false;
    this._lobbyChanged();
  }

  async join(code, profile) {
    this.profile = { ...profile };
    this._newRoom();
    await this.room.join(cleanCode(code));
    this.room.toHost({ t: 'hello', v: PROTOCOL, name: this.profile.name, paint: this.profile.paint });
  }

  _newRoom() {
    if (this.room) this.room.leave();
    const room = new Room();
    this.room = room;
    room.on('message', (m, from) => this._onMessage(m, from));
    room.on('join', () => {});
    room.on('leave', (id) => this._onLeave(id));
    room.on('closed', () => {
      if (this.room !== room) return;
      this._reset();
      this.hooks.closed('the host left the room');
    });
    room.on('error', () => {});
  }

  // update my name / paint
  setProfile(profile) {
    this.profile = { ...profile };
    if (!this.active) return;
    if (this.isHost) {
      const me = this.players.find((p) => p.id === this.myId);
      if (me) Object.assign(me, this.profile);
      this._lobbyChanged();
    } else this.room.toHost({ t: 'hello', v: PROTOCOL, name: this.profile.name, paint: this.profile.paint });
  }

  // host: change race settings
  setSettings(patch) {
    if (!this.isHost) return;
    Object.assign(this.settings, patch);
    this._lobbyChanged();
  }

  leave() {
    if (this.room) this.room.leave();
    this._reset();
  }

  _reset() {
    this.room = null;
    this.players = [];
    this.inRace = false;
    this.cfg = null;
    this.buffers.clear();
    this.latest.clear();
    this.traffic = null;
    clearTimeout(this.goTimer);
  }

  _lobbyState() {
    return { players: this.players, settings: this.settings, inRace: this.inRace, code: this.code, host: this.isHost, me: this.myId };
  }

  _lobbyChanged() {
    if (this.isHost) this.room.broadcast({ t: 'lobby', players: this.players, settings: this.settings, inRace: this.inRace });
    this.hooks.lobby(this._lobbyState());
  }

  // ---- messages ---------------------------------------------------------------------------

  _onMessage(m, from) {
    if (!m || typeof m !== 'object') return;
    if (this.isHost) this._hostMessage(m, from);
    else this._clientMessage(m);
  }

  _hostMessage(m, from) {
    if (m.t === 'hello') {
      if (m.v !== PROTOCOL) {
        this.room.to(from, { t: 'nope', why: 'different game version. refresh the page' });
        setTimeout(() => this.room && this.room.kick(from), 300);
        return;
      }
      let name = String(m.name || 'player').slice(0, 14).trim() || 'player';
      // two of the same name? number the newcomer
      const base = name;
      for (let k = 2; this.players.some((p) => p.id !== from && p.name === name); k++) name = `${base.slice(0, 11)} ${k}`;
      const paint = /^#[0-9a-fA-F]{6}$/.test(m.paint) ? m.paint : '#F2B33D';
      const known = this.players.find((p) => p.id === from);
      if (known) Object.assign(known, { name, paint });
      else {
        if (this.players.length >= MAX_PLAYERS) {
          this.room.to(from, { t: 'nope', why: 'that room is full' });
          setTimeout(() => this.room && this.room.kick(from), 300);
          return;
        }
        this.players.push({ id: from, name, paint, host: false, waiting: this.inRace });
        this.room.to(from, { t: 'welcome', id: from });
        this.hooks.note(`${name} joined`);
      }
      this._lobbyChanged();
    } else if (m.t === 'loaded') {
      if (this.cfg && m.raceId === this.cfg.raceId) {
        this.loaded.add(from);
        this._maybeGo();
      }
    } else if (m.t === 'st') {
      if (!this.cfg || m.raceId !== this.cfg.raceId) return;
      this.latest.set(from, [m.ts, m.s, m.p]);
      this._buffer(from, m.ts, m.s, m.p);
    }
  }

  _clientMessage(m) {
    if (m.t === 'welcome') {
      this.room.id = m.id || this.room.id;
    } else if (m.t === 'nope') {
      const why = m.why;
      this.leave();
      this.hooks.closed(why);
    } else if (m.t === 'lobby') {
      this.players = m.players;
      this.settings = m.settings;
      this.inRace = m.inRace;
      this.hooks.lobby(this._lobbyState());
    } else if (m.t === 'start') {
      this.cfg = m.cfg;
      this.buffers.clear();
      this.traffic = null;
      if (m.cfg.racers.some((r) => r.id === this.myId)) this.hooks.start(m.cfg);
      else this.hooks.status('race in progress. you will be in the next one');
    } else if (m.t === 'go') {
      if (this.cfg && m.raceId === this.cfg.raceId) this.hooks.go();
    } else if (m.t === 'sn') {
      if (!this.cfg || m.raceId !== this.cfg.raceId) return;
      for (const [id, ts, s, p] of m.c) if (id !== this.myId) this._buffer(id, ts, s, p);
      if (m.tr) this.traffic = { fi: m.tr, at: performance.now() };
    } else if (m.t === 'left') {
      this.hooks.left(m.id, m.name);
    } else if (m.t === 'lobbyback') {
      this.cfg = null;
      this.inRace = false;
      this.hooks.lobbyBack();
    }
  }

  _onLeave(id) {
    const p = this.players.find((x) => x.id === id);
    this.players = this.players.filter((x) => x.id !== id);
    this.latest.delete(id);
    if (p) {
      this.hooks.note(`${p.name} left`);
      this.room.broadcast({ t: 'left', id, name: p.name });
      this.hooks.left(id, p.name);
    }
    if (this.cfg) {
      this.loaded.delete(id);
      this._maybeGo();
    }
    this._lobbyChanged();
  }

  // ---- race flow --------------------------------------------------------------------------

  // host: everyone in the lobby races; bots fill the empty grid spots
  startRace(trackKey) {
    if (!this.isHost) return null;
    if (trackKey) this.settings.track = trackKey;
    for (const p of this.players) p.waiting = false;
    const humans = this.players.map((p) => ({ id: p.id, name: p.name, paint: p.paint, bot: false }));
    const racers = [...humans];
    if (this.settings.bots) {
      const taken = new Set(humans.map((h) => h.paint.toLowerCase()));
      const pool = this.botPool.filter((b) => !taken.has(b.paint.toLowerCase()));
      for (let k = 0; racers.length < MAX_PLAYERS && k < pool.length; k++) racers.push({ id: BOT_IDS[k], name: pool[k].name, paint: pool[k].paint, bot: true });
    }
    // shuffle the grid
    for (let i = racers.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [racers[i], racers[j]] = [racers[j], racers[i]];
    }
    this.raceId++;
    this.cfg = { raceId: this.raceId, track: this.settings.track, difficulty: this.settings.difficulty, racers };
    this.inRace = true;
    this.loaded = new Set();
    this.buffers.clear();
    this.latest.clear();
    this.room.broadcast({ t: 'start', cfg: this.cfg });
    this._lobbyChanged();
    this.hooks.start(this.cfg);
    return this.cfg;
  }

  // my world is built and my car is on the grid
  markLoaded() {
    if (!this.cfg) return;
    if (this.isHost) {
      this.loaded.add(this.myId);
      this._maybeGo();
      clearTimeout(this.goTimer);
      // don't wait forever for a slow loader
      this.goTimer = setTimeout(() => this._go(), 15000);
    } else this.room.toHost({ t: 'loaded', raceId: this.cfg.raceId });
  }

  _maybeGo() {
    if (!this.isHost || !this.cfg || this.cfg.went) return;
    const need = this.cfg.racers.filter((r) => !r.bot && this.players.some((p) => p.id === r.id));
    if (need.every((r) => this.loaded.has(r.id))) this._go();
  }

  _go() {
    if (!this.cfg || this.cfg.went) return;
    clearTimeout(this.goTimer);
    this.cfg.went = true;
    this.room.broadcast({ t: 'go', raceId: this.cfg.raceId });
    this.hooks.go();
  }

  // host: everyone back to the lobby
  backToLobby() {
    if (!this.isHost) return;
    this.cfg = null;
    this.inRace = false;
    this.room.broadcast({ t: 'lobbyback' });
    this._lobbyChanged();
  }

  // ---- state sync -------------------------------------------------------------------------

  _buffer(id, ts, s, p) {
    let b = this.buffers.get(id);
    const now = performance.now();
    if (!b) this.buffers.set(id, (b = { off: now - ts, list: [] }));
    const sample = now - ts;
    // track the low edge of the delay; creep up slowly if the network gets slower
    b.off = sample < b.off ? sample : b.off + (sample - b.off) * 0.01;
    const L = b.list;
    if (L.length && ts <= L[L.length - 1].ts) return; // old or duplicate
    L.push({ ts, s, p });
    if (L.length > 30) L.shift();
  }

  // call every frame during an online race
  tick(dt, race, world) {
    if (!this.cfg || !race) return;
    this.sendAcc += dt;
    if (this.sendAcc >= 1 / SEND_HZ) {
      this.sendAcc = 0;
      const ts = performance.now();
      const me = race.player;
      if (this.isHost) {
        const c = [[this.myId, ts, me.car.packState(), race.progressOf(me)]];
        for (const r of race.racers) {
          if (r.isPlayer) continue;
          if (r.driver && !r.puppet) c.push([r.id, ts, r.car.packState(), race.progressOf(r)]);
          else {
            const l = this.latest.get(r.id);
            if (l) c.push([r.id, l[0], l[1], l[2]]);
          }
        }
        const msg = { t: 'sn', raceId: this.cfg.raceId, c };
        if (world.traffic.length) msg.tr = world.traffic.map((t) => Math.round(t.fi * 100) / 100);
        this.room.broadcast(msg);
      } else {
        this.room.toHost({ t: 'st', raceId: this.cfg.raceId, ts, s: me.car.packState(), p: race.progressOf(me) });
      }
    }
    this._applyPuppets(dt, race, world);
  }

  _applyPuppets(dt, race, world) {
    const now = performance.now();
    for (const r of race.racers) {
      if (!r.puppet || r.gone) continue;
      const b = this.buffers.get(r.id);
      if (!b || !b.list.length) continue;
      const L = b.list;
      const rt = now - b.off - DELAY;
      let s;
      let p = L[L.length - 1].p;
      if (rt >= L[L.length - 1].ts) {
        // ran out of updates: carry on along the last velocity for a moment
        const last = L[L.length - 1];
        const ahead = Math.min(250, rt - last.ts) / 1000;
        s = last.s.slice();
        s[0] += s[4] * ahead;
        s[2] += s[5] * ahead;
      } else if (rt <= L[0].ts) {
        s = L[0].s;
        p = L[0].p;
      } else {
        let i = L.length - 2;
        while (i > 0 && L[i].ts > rt) i--;
        const a = L[i], c = L[i + 1];
        const f = (rt - a.ts) / Math.max(1, c.ts - a.ts);
        s = c.s.slice();
        for (const k of [0, 1, 2, 4, 5, 7, 8]) s[k] = a.s[k] + (c.s[k] - a.s[k]) * f;
        let dy = c.s[3] - a.s[3];
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        s[3] = a.s[3] + dy * f;
        p = f < 0.5 ? a.p : c.p;
        // drop what we've passed
        if (i > 2) L.splice(0, i - 1);
      }
      r.car.applyState(s, dt);
      race.applyProgress(r, p);
    }
    // city traffic follows the host's
    if (!this.isHost && this.traffic && world.traffic.length) {
      const age = (now - this.traffic.at) / 1000;
      const tr = world.track;
      world.traffic.forEach((t, k) => {
        const target = this.traffic.fi[k];
        if (target === undefined) return;
        const want = target + (t.cur * age) / tr.step;
        const d = tr.delta(t.fi, tr.wrap(want));
        t.fi = Math.abs(d) > 20 ? tr.wrap(want) : tr.wrap(t.fi + d * Math.min(1, dt * 3));
      });
    }
  }
}

Online.prototype.botPool = [];
