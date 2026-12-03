// Online session: the lobby (who's here, which track) and keeping a race in sync.
//
// Everyone drives their own car on their own machine (so steering always feels instant) and
// sends its state ~20 times a second. The host also drives the bots and relays everything to
// everyone in one snapshot. Other cars are drawn a tenth of a second in the past, smoothly
// interpolated between updates, so they glide instead of teleport.
//
// A race is a set of seats (s0, s1, ...). A seat is driven by a person or by the host's bots,
// and can change hands mid-race: a late joiner takes over a bot's seat, a bot keeps a dropped
// player's seat warm, and a returning player gets their seat back.

import { Room, PROTOCOL, MAX_PLAYERS, cleanCode } from './net.js?v=reverse-fix-1';
import { cleanLook, randomLook } from './carmodels.js?v=reverse-fix-1';

const SEND_HZ = 20;
const DELAY = 110; // ms of interpolation buffer
const BEAT = 2000; // heartbeat interval (ms)
const HOST_SILENT = 10000; // a guest starts reconnecting after this much silence from the host
const GUEST_SILENT = 14000; // the host gives a silent guest's seat to a bot after this
const RECONNECT_FOR = 40000; // how long a guest keeps trying to get back in
const now = () => performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// per-tab memory (survives a refresh, so you can rejoin)
const store = {
  get(k) {
    try {
      return sessionStorage.getItem(`minidrift.${k}`);
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      if (v === null) sessionStorage.removeItem(`minidrift.${k}`);
      else sessionStorage.setItem(`minidrift.${k}`, v);
    } catch {
      /* no storage: rejoin after refresh just won't work */
    }
  },
};

function myToken() {
  let t = store.get('token');
  if (!t) {
    t = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    store.set('token', t);
  }
  return t;
}

// the room this tab was in before a refresh, if any: { code, role }
export function lastRoom() {
  const code = cleanCode(store.get('room'));
  return code.length === 5 ? { code, role: store.get('role') === 'host' ? 'host' : 'client' } : null;
}

const pubSeat = (s) => ({ id: s.id, name: s.name, paint: s.paint, look: s.look, bot: !!s.bot, pid: s.pid || null, away: !!s.away, gone: !!s.gone });

export class Online {
  // hooks (all from main.js):
  //   lobby(state), start(cfg, joining), go(), resume(data), seat(seat, kind, s, p, was) -> resume data on the host,
  //   canJoin(), pickSeat(ids), clock(), closed(reason), lobbyBack(), reconnecting(on), note(text), status(text)
  constructor(hooks) {
    this.hooks = hooks;
    this.room = null;
    this.roomCode = null;
    this.pid = null; // my player id in this room ('h' for the host)
    this.profile = { name: 'player', paint: '#F2B33D', look: cleanLook(null) };
    this.players = []; // [{ id, name, paint, look, host, waiting, away }]
    this.settings = { track: 'woods', difficulty: 'normal', bots: true };
    this.inRace = false;
    this.cfg = null;
    this.buffers = new Map(); // seat id -> { off, list: [{ ts, s, p }] }
    this.sendAcc = 0;
    this.traffic = null;
    this.lastBeat = 0;
    this.epoch = 0; // bumps whenever we leave, to cancel anything still in flight
    // host only
    this.tokens = new Map(); // pid -> token
    this.peers = new Map(); // pid -> peer id
    this.pids = new Map(); // peer id -> pid
    this.lastSeen = new Map(); // peer id -> time
    this.latest = new Map(); // seat id -> [ts, s, p] from its remote driver
    this.loaded = new Set(); // pids ready for the lights
    this.queued = new Set(); // pids waiting for the host's own track to finish building
    this.hostReady = false;
    this.pidSeq = 0;
    this.goTimer = null;
    // guest only
    this.lastHost = 0;
    this.reconnecting = false;
    this.gotBye = false;
    this.token = null; // set to override the per-tab token (tests)
    this.reconnectFor = RECONNECT_FOR;
    this.lastPump = 0;
  }

  get active() {
    return !!(this.room && this.room.role);
  }

  get isHost() {
    return !!(this.room && this.room.isHost);
  }

  get myId() {
    return this.pid;
  }

  get code() {
    return this.roomCode;
  }

  get mySeat() {
    const s = this.cfg && this.cfg.racers.find((r) => r.pid === this.pid);
    return s ? s.id : null;
  }

  // ---- joining ----------------------------------------------------------------------------

  async create(profile, reuseCode = null) {
    this.profile = { ...profile };
    const room = this._newRoom();
    const code = await room.host(reuseCode);
    if (this.room !== room) {
      room.leave(); // left again while it was opening
      return;
    }
    this.roomCode = code;
    this.pid = 'h';
    this.players = [{ id: 'h', name: this.profile.name, paint: this.profile.paint, look: cleanLook(this.profile.look), host: true }];
    this.inRace = false;
    store.set('room', code);
    store.set('role', 'host');
    this._lobbyChanged();
  }

  async join(code, profile, timeout) {
    this.profile = { ...profile };
    code = cleanCode(code);
    const room = this._newRoom();
    await room.join(code, timeout);
    if (this.room !== room) {
      room.leave();
      return;
    }
    this.roomCode = code;
    this.lastHost = now();
    this.gotBye = false;
    store.set('room', code);
    store.set('role', 'client');
    this._hello();
  }

  _hello() {
    this.room.toHost({ t: 'hello', v: PROTOCOL, name: this.profile.name, paint: this.profile.paint, look: this.profile.look, token: this.token || myToken() });
  }

  _newRoom() {
    if (this.room) this.room.leave();
    const room = new Room();
    this.room = room;
    room.on('message', (m, from) => {
      if (this.room === room) this._onMessage(m, from);
    });
    room.on('join', (peer) => this.lastSeen.set(peer, now()));
    room.on('leave', (peer) => {
      if (this.room === room) this._onLeave(peer, false);
    });
    room.on('closed', () => {
      if (this.room !== room) return;
      if (this.gotBye) this._closed('the host left the room');
      else this._reconnect();
    });
    room.on('error', () => {});
    return room;
  }

  // update my name / paint
  setProfile(profile) {
    this.profile = { ...profile };
    if (!this.active) return;
    if (this.isHost) {
      const me = this.players.find((p) => p.id === 'h');
      if (me) Object.assign(me, { name: this.profile.name, paint: this.profile.paint, look: cleanLook(this.profile.look) });
      this._lobbyChanged();
    } else this._hello();
  }

  // host: change race settings
  setSettings(patch) {
    if (!this.isHost) return;
    Object.assign(this.settings, patch);
    this._lobbyChanged();
  }

  // leave on purpose
  leave() {
    const room = this.room;
    if (room && room.role) {
      if (this.isHost) room.broadcast({ t: 'bye' });
      else room.toHost({ t: 'bye' });
    }
    this._reset();
    store.set('room', null);
    store.set('role', null);
    // give the goodbye a moment to go out
    if (room) setTimeout(() => room.leave(), 200);
  }

  _closed(reason) {
    const room = this.room;
    this._reset();
    store.set('room', null);
    store.set('role', null);
    if (room) room.leave();
    this.hooks.closed(reason);
  }

  _reset() {
    this.epoch++;
    this.room = null;
    this.roomCode = null;
    this.pid = null;
    this.players = [];
    this.inRace = false;
    this.cfg = null;
    this.buffers.clear();
    this.latest.clear();
    this.tokens.clear();
    this.peers.clear();
    this.pids.clear();
    this.lastSeen.clear();
    this.loaded.clear();
    this.queued.clear();
    this.traffic = null;
    this.reconnecting = false;
    clearTimeout(this.goTimer);
  }

  // guest: the line to the host went quiet or dropped. try to get back in
  async _reconnect() {
    if (this.reconnecting || !this.room || this.isHost) return;
    const epoch = this.epoch;
    const code = this.roomCode;
    this.reconnecting = true;
    this.hooks.reconnecting(true);
    const old = this.room;
    this.room = null;
    old.leave();
    // keep trying for a while: long enough for a host who refreshed their page to be back
    const deadline = Date.now() + this.reconnectFor;
    for (let attempt = 0; attempt === 0 || Date.now() < deadline; attempt++) {
      if (attempt) await sleep(1500);
      if (this.epoch !== epoch) return;
      try {
        await this.join(code, this.profile, 7000);
        if (this.epoch !== epoch) return;
        this.reconnecting = false;
        this.hooks.reconnecting(false);
        return;
      } catch {
        if (this.epoch !== epoch) return;
        this.roomCode = code; // keep trying the same room
      }
    }
    if (this.epoch !== epoch) return;
    this.reconnecting = false;
    this.hooks.reconnecting(false);
    this._closed('lost the connection to the room');
  }

  _lobbyState() {
    return { players: this.players, settings: this.settings, inRace: this.inRace, code: this.roomCode, host: this.isHost, me: this.pid };
  }

  _lobbyChanged() {
    if (this.isHost) this.room.broadcast({ t: 'lobby', players: this.players, settings: this.settings, inRace: this.inRace });
    this.hooks.lobby(this._lobbyState());
  }

  _to(pid, m) {
    const peer = this.peers.get(pid);
    if (peer) this.room.to(peer, m);
  }

  // ---- messages ---------------------------------------------------------------------------

  _onMessage(m, from) {
    if (!m || typeof m !== 'object') return;
    if (this.isHost) {
      this.lastSeen.set(from, now());
      this._hostMessage(m, from);
    } else {
      this.lastHost = now();
      this._clientMessage(m);
    }
  }

  _hostMessage(m, from) {
    if (m.t === 'hello') this._hostHello(m, from);
    else if (m.t === 'bye') {
      this._onLeave(from, true);
      this.room.kick(from);
    } else if (m.t === 'loaded') this._hostLoaded(m, from);
    else if (m.t === 'st') {
      if (!this.cfg || m.raceId !== this.cfg.raceId) return;
      const pid = this.pids.get(from);
      const seat = pid && this.cfg.racers.find((s) => s.pid === pid && !s.bot && !s.pending && !s.gone);
      if (!seat) return;
      this.latest.set(seat.id, [m.ts, m.s, m.p]);
      this._buffer(seat.id, m.ts, m.s, m.p);
    }
  }

  _hostHello(m, from) {
    if (m.v !== PROTOCOL) {
      this.room.to(from, { t: 'nope', why: 'different game version. refresh the page' });
      setTimeout(() => this.room && this.room.kick(from), 300);
      return;
    }
    let name = String(m.name || 'player').slice(0, 14).trim() || 'player';
    const paint = /^#[0-9a-fA-F]{6}$/.test(m.paint) ? m.paint : '#F2B33D';
    const look = cleanLook(m.look);
    const token = typeof m.token === 'string' ? m.token.slice(0, 64) : null;
    let pid = this.pids.get(from);
    const update = !!pid; // same connection: just a new name or paint
    if (!pid) {
      // someone coming back? same tab token, or the same name as a seat a bot is keeping warm
      let rec = token && this.players.find((p) => !p.host && this.tokens.get(p.id) === token);
      if (!rec) rec = this.players.find((p) => p.away && p.name === name);
      if (rec) {
        pid = rec.id;
        const oldPeer = this.peers.get(pid);
        if (oldPeer && oldPeer !== from) {
          // their old connection is stale: this one replaces it
          this.pids.delete(oldPeer);
          this.lastSeen.delete(oldPeer);
          this.room.kick(oldPeer);
        }
        rec.away = false;
      } else {
        if (this.players.filter((p) => !p.away).length >= MAX_PLAYERS) {
          this.room.to(from, { t: 'nope', why: 'that room is full' });
          setTimeout(() => this.room && this.room.kick(from), 300);
          return;
        }
        pid = `c${++this.pidSeq}`;
        this.players.push({ id: pid, name, paint, look, host: false, waiting: false });
        this.hooks.note(`${name} joined`);
      }
      this.pids.set(from, pid);
      this.peers.set(pid, from);
      this.tokens.set(pid, token);
      this.room.to(from, { t: 'welcome', id: pid, raceId: this.cfg ? this.cfg.raceId : null });
    }
    // two of the same name? number the newcomer
    const base = name;
    for (let k = 2; this.players.some((p) => p.id !== pid && p.name === name); k++) name = `${base.slice(0, 11)} ${k}`;
    const p = this.players.find((x) => x.id === pid);
    p.name = name;
    p.paint = paint;
    p.look = look;
    if (this.cfg && !update) this._joinRace(pid);
    this._lobbyChanged();
  }

  // a player arrived while a race is on: find them a seat
  _joinRace(pid) {
    const cfg = this.cfg;
    const p = this.players.find((x) => x.id === pid);
    if (!p) return;
    if (!this.hostReady) {
      this.queued.add(pid); // our own track is still building; seat them in a moment
      return;
    }
    if (!this.hooks.canJoin()) {
      p.waiting = true;
      return;
    }
    let seat = cfg.racers.find((s) => s.pid === pid && !s.gone);
    let kind = 'back';
    if (!seat) {
      // take over a bot (the one furthest back), or line up behind the pack
      const id = this.hooks.pickSeat(cfg.racers.filter((s) => s.bot && !s.pid && !s.gone).map((s) => s.id));
      if (id) {
        seat = cfg.racers.find((s) => s.id === id);
        kind = 'takeover';
      } else if (cfg.racers.filter((s) => !s.gone).length < MAX_PLAYERS) {
        seat = { id: `s${cfg.seatSeq++}`, name: p.name, paint: p.paint, look: p.look, bot: true, pid: null };
        cfg.racers.push(seat);
        kind = 'new';
      } else {
        p.waiting = true;
        return;
      }
    }
    seat.pid = pid;
    seat.pending = kind;
    p.waiting = false;
    this.loaded.delete(pid);
    // their copy of the grid already shows the seat as theirs
    const racers = cfg.racers.map((s) => (s === seat ? { ...pubSeat(s), name: p.name, paint: p.paint, look: p.look, bot: false, away: false } : pubSeat(s)));
    this._to(pid, { t: 'start', joining: true, cfg: { raceId: cfg.raceId, track: cfg.track, difficulty: cfg.difficulty, racers } });
  }

  _hostLoaded(m, from) {
    const cfg = this.cfg;
    const pid = this.pids.get(from);
    if (!cfg || !pid || m.raceId !== cfg.raceId) return;
    const seat = cfg.racers.find((s) => s.pid === pid && !s.gone);
    const p = this.players.find((x) => x.id === pid);
    if (seat && seat.pending && p) {
      // their track is built: hand the seat over right now, from wherever the car is
      const kind = seat.pending;
      const was = seat.name;
      seat.pending = null;
      seat.name = p.name;
      seat.paint = p.paint;
      seat.look = p.look;
      seat.bot = false;
      seat.away = false;
      const res = this.hooks.seat(pubSeat(seat), kind, null, null, was);
      this.buffers.delete(seat.id);
      this.latest.delete(seat.id);
      this.room.broadcast({ t: 'seat', raceId: cfg.raceId, seat: pubSeat(seat), kind, was, s: res.s, p: res.p }, from);
      this._to(pid, { t: 'resume', raceId: cfg.raceId, d: res });
      this.hooks.note(kind === 'back' ? `${p.name} is back` : kind === 'takeover' ? `${p.name} joined (took over from ${was})` : `${p.name} joined the race`);
    } else if (cfg.went) {
      // loaded late (the lights didn't wait): sync their clock
      this._to(pid, { t: 'resume', raceId: cfg.raceId, d: this.hooks.clock() });
    }
    this.loaded.add(pid);
    this._maybeGo();
  }

  _clientMessage(m) {
    if (m.t === 'welcome') {
      this.pid = m.id;
      // the room has moved on without us (say the host refreshed): drop back to the lobby
      if (this.cfg && m.raceId !== this.cfg.raceId) {
        this.cfg = null;
        this.inRace = false;
        this.hooks.lobbyBack();
      }
    } else if (m.t === 'nope') {
      this._closed(m.why);
    } else if (m.t === 'bye') {
      this.gotBye = true;
      this._closed('the host left the room');
    } else if (m.t === 'lobby') {
      this.players = m.players;
      this.settings = m.settings;
      this.inRace = m.inRace;
      this.hooks.lobby(this._lobbyState());
    } else if (m.t === 'start') {
      this.cfg = m.cfg;
      this.buffers.clear();
      this.traffic = null;
      if (m.cfg.racers.some((r) => r.pid === this.pid)) this.hooks.start(m.cfg, !!m.joining);
      else this.hooks.status('a race is on. you will be in the next one');
    } else if (m.t === 'go') {
      if (this.cfg && m.raceId === this.cfg.raceId) this.hooks.go();
    } else if (m.t === 'resume') {
      if (this.cfg && m.raceId === this.cfg.raceId && m.d) this.hooks.resume(m.d);
    } else if (m.t === 'seat') {
      if (!this.cfg || m.raceId !== this.cfg.raceId) return;
      const i = this.cfg.racers.findIndex((r) => r.id === m.seat.id);
      if (i >= 0) this.cfg.racers[i] = m.seat;
      else this.cfg.racers.push(m.seat);
      this.buffers.delete(m.seat.id); // its updates now come stamped by a different clock
      this.hooks.seat(m.seat, m.kind, m.s, m.p, m.was);
    } else if (m.t === 'sn') {
      if (!this.cfg || m.raceId !== this.cfg.raceId) return;
      const mine = this.mySeat;
      for (const [id, ts, s, p] of m.c) if (id !== mine) this._buffer(id, ts, s, p);
      if (m.tr) this.traffic = { fi: m.tr, at: now() };
    } else if (m.t === 'lobbyback') {
      this.cfg = null;
      this.inRace = false;
      this.hooks.lobbyBack();
    }
  }

  // host: a guest's connection closed (or they said goodbye, or went silent)
  _onLeave(peer, bye) {
    const pid = this.pids.get(peer);
    if (!pid) return;
    this.pids.delete(peer);
    this.peers.delete(pid);
    this.lastSeen.delete(peer);
    this.loaded.delete(pid);
    this.queued.delete(pid);
    const p = this.players.find((x) => x.id === pid);
    const cfg = this.cfg;
    let seat = cfg && cfg.racers.find((s) => s.pid === pid && !s.gone);
    if (seat && seat.pending && seat.pending !== 'back') {
      // left before they finished loading in: the seat goes back to how it was
      if (seat.pending === 'new') cfg.racers.splice(cfg.racers.indexOf(seat), 1);
      else seat.pid = null;
      seat.pending = null;
      seat = null;
    }
    if (seat) seat.pending = null;
    if (seat && !bye && this.hostReady && this.hooks.canJoin()) {
      // dropped mid-race: a bot keeps their seat warm in case they come back
      if (!seat.away) {
        seat.away = true;
        seat.bot = true;
        this.hooks.seat(pubSeat(seat), 'away', null, null, seat.name);
        this.buffers.delete(seat.id);
        this.latest.delete(seat.id);
        this.room.broadcast({ t: 'seat', raceId: cfg.raceId, seat: pubSeat(seat), kind: 'away', was: seat.name });
        this.hooks.note(`${seat.name} dropped out. a bot has their car until they're back`);
      }
      if (p) p.away = true;
    } else {
      if (seat) {
        if (seat.away) {
          // (already bot-driven; it just stops being theirs)
          seat.pid = null;
        } else {
          seat.gone = true;
          seat.pid = null;
          seat.bot = true;
          this.hooks.seat(pubSeat(seat), 'gone', null, null, seat.name);
          this.latest.delete(seat.id);
          this.room.broadcast({ t: 'seat', raceId: cfg.raceId, seat: pubSeat(seat), kind: 'gone', was: seat.name });
        }
      }
      this.players = this.players.filter((x) => x.id !== pid);
      this.tokens.delete(pid);
      if (p) this.hooks.note(`${p.name} left`);
    }
    if (cfg) this._maybeGo();
    this._lobbyChanged();
  }

  // ---- race flow --------------------------------------------------------------------------

  _purgeAway() {
    for (const p of this.players) if (p.away) this.tokens.delete(p.id);
    this.players = this.players.filter((p) => !p.away);
  }

  // host: everyone in the lobby races; bots fill the empty grid spots
  startRace(trackKey) {
    if (!this.isHost) return null;
    if (trackKey) this.settings.track = trackKey;
    this._purgeAway();
    for (const p of this.players) p.waiting = false;
    const racers = this.players.map((p) => ({ name: p.name, paint: p.paint, look: p.look, bot: false, pid: p.id }));
    if (this.settings.bots) {
      const taken = new Set(racers.map((h) => h.paint.toLowerCase()));
      const pool = this.botPool.filter((b) => !taken.has(b.paint.toLowerCase()));
      for (let k = 0; racers.length < MAX_PLAYERS && k < pool.length; k++) racers.push({ name: pool[k].name, paint: pool[k].paint, look: randomLook(), bot: true, pid: null });
    }
    // shuffle the grid
    for (let i = racers.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [racers[i], racers[j]] = [racers[j], racers[i]];
    }
    racers.forEach((r, k) => (r.id = `s${k}`));
    this.cfg = { raceId: 1 + Math.floor(Math.random() * 1e9), track: this.settings.track, difficulty: this.settings.difficulty, racers, seatSeq: racers.length };
    this.inRace = true;
    this.hostReady = false;
    this.loaded = new Set();
    this.queued.clear();
    this.buffers.clear();
    this.latest.clear();
    const cfg = this.cfg;
    const pub = { raceId: cfg.raceId, track: cfg.track, difficulty: cfg.difficulty, racers: racers.map(pubSeat) };
    this.room.broadcast({ t: 'start', cfg: pub });
    this._lobbyChanged();
    this.hooks.start(pub, false);
    return this.cfg;
  }

  // my world is built and my car is on the grid
  markLoaded() {
    if (!this.cfg) return;
    if (this.isHost) {
      this.hostReady = true;
      this.loaded.add('h');
      // anyone who showed up while we were building
      for (const pid of [...this.queued]) {
        this.queued.delete(pid);
        this._joinRace(pid);
      }
      this._maybeGo();
      clearTimeout(this.goTimer);
      // don't wait forever for a slow loader
      this.goTimer = setTimeout(() => this._go(), 15000);
    } else this.room.toHost({ t: 'loaded', raceId: this.cfg.raceId });
  }

  _maybeGo() {
    if (!this.isHost || !this.cfg || this.cfg.went || !this.hostReady) return;
    const need = this.cfg.racers.filter((r) => r.pid && !r.bot && !r.gone && this.peers.has(r.pid));
    if (need.every((r) => this.loaded.has(r.pid))) this._go();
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
    clearTimeout(this.goTimer);
    this.cfg = null;
    this.inRace = false;
    this._purgeAway();
    this.room.broadcast({ t: 'lobbyback' });
    this._lobbyChanged();
  }

  // ---- keeping the line alive -------------------------------------------------------------

  // call often (every frame, and from the background ticker while the tab is hidden)
  pump() {
    if (!this.active) return;
    const t = now();
    // this tab was frozen for a while (phone in a pocket, laptop lid): everyone else looks
    // silent from here, but it was us. give the line a fresh start before judging anyone
    if (this.lastPump && t - this.lastPump > 4000) {
      for (const peer of this.lastSeen.keys()) this.lastSeen.set(peer, t);
      this.lastHost = t;
    }
    this.lastPump = t;
    if (t - this.lastBeat > BEAT) {
      this.lastBeat = t;
      if (this.isHost) this.room.broadcast({ t: 'hb' });
      else this.room.toHost({ t: 'hb' });
    }
    if (this.isHost) {
      for (const [peer, seen] of [...this.lastSeen]) {
        if (t - seen <= GUEST_SILENT) continue;
        if (this.pids.has(peer)) this._onLeave(peer, false);
        this.lastSeen.delete(peer);
        this.room.kick(peer);
      }
    } else if (!this.reconnecting && t - this.lastHost > HOST_SILENT) this._reconnect();
  }

  // ---- state sync -------------------------------------------------------------------------

  _buffer(id, ts, s, p) {
    let b = this.buffers.get(id);
    const t = now();
    if (!b) this.buffers.set(id, (b = { off: t - ts, list: [] }));
    const sample = t - ts;
    // track the low edge of the delay; creep up slowly if the network gets slower
    b.off = sample < b.off ? sample : b.off + (sample - b.off) * 0.01;
    const L = b.list;
    if (L.length && ts <= L[L.length - 1].ts) return; // old or duplicate
    L.push({ ts, s, p });
    if (L.length > 30) L.shift();
  }

  // call every frame during an online race
  tick(dt, race, world) {
    if (!this.cfg || !race || !this.room) return;
    this.sendAcc += dt;
    if (this.sendAcc >= 1 / SEND_HZ) {
      this.sendAcc = 0;
      const ts = now();
      const me = race.player;
      if (this.isHost) {
        const c = [[me.id, ts, me.car.packState(), race.progressOf(me)]];
        for (const r of race.racers) {
          if (r.isPlayer || r.gone) continue;
          if (r.driver && !r.puppet) c.push([r.id, ts, r.car.packState(), race.progressOf(r)]);
          else {
            const l = this.latest.get(r.id);
            if (l) c.push([r.id, l[0], l[1], l[2]]);
          }
        }
        const msg = { t: 'sn', raceId: this.cfg.raceId, c };
        if (world.traffic.length) msg.tr = world.traffic.map((t) => Math.round(t.fi * 100) / 100);
        this.room.broadcast(msg);
        this.lastBeat = ts;
      } else if (!this.reconnecting) {
        this.room.toHost({ t: 'st', raceId: this.cfg.raceId, ts, s: me.car.packState(), p: race.progressOf(me) });
        this.lastBeat = ts;
      }
    }
    this._applyPuppets(dt, race, world);
  }

  _applyPuppets(dt, race, world) {
    const t = now();
    for (const r of race.racers) {
      if (!r.puppet || r.gone) continue;
      const b = this.buffers.get(r.id);
      if (!b || !b.list.length) continue;
      const L = b.list;
      const rt = t - b.off - DELAY;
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
      const age = (t - this.traffic.at) / 1000;
      const tr = world.track;
      world.traffic.forEach((v, k) => {
        const target = this.traffic.fi[k];
        if (target === undefined) return;
        const want = target + (v.cur * age) / tr.step;
        const d = tr.delta(v.fi, tr.wrap(want));
        v.fi = Math.abs(d) > 20 ? tr.wrap(want) : tr.wrap(v.fi + d * Math.min(1, dt * 3));
      });
    }
  }
}

Online.prototype.botPool = [];
