// Quickplay cruise: one shared endless map, no room codes.
// The first player online becomes the hub (a fixed public PeerJS id); everyone else joins
// that hub. The host relays car states. This is MMO-style drop-in cruising, not a race.

import { Room } from './net.js?v=reverse-fix-1';

export const QUICKPLAY_SEED = 20261202;
const CODE = 'QPLAY';
const MAX_CRUISE = 12;
const SEND_EVERY = 1 / 15;

export class Quickplay {
  constructor(hooks) {
    this.hooks = hooks;
    this.room = null;
    this.myId = null;
    this.slot = 0;
    this.players = [];
    this.states = new Map(); // host: id -> packed car state
    this.peers = new Map(); // host: peer id -> player id
    this.seq = 0;
    this.acc = 0;
    this.profile = null;
    this.closedByMe = false;
  }

  get active() {
    return !!(this.room && this.room.role);
  }

  get isHost() {
    return !!(this.room && this.room.isHost);
  }

  async connect(profile) {
    this.profile = profile;
    this.closedByMe = false;
    // join the shared map if someone is already hosting it
    try {
      const room = this._room();
      await room.join(CODE, 7000);
      this.room = room;
      room.toHost({ t: 'hello', profile });
      return;
    } catch (e) {
      if (!/not-found|peer-unavailable/.test(String(e && e.message))) throw e;
    }
    // nobody there: become the hub
    const room = this._room();
    await room.host(CODE);
    this.room = room;
    this.myId = 'h';
    this.slot = 0;
    this.players = [{ id: 'h', ...profile }];
    this.hooks.onPlayers(this.players, this.myId, true);
  }

  _room() {
    if (this.room) this.room.leave();
    const room = new Room();
    room.on('message', (m, from) => this._msg(m, from));
    room.on('leave', (peer) => {
      const id = this.peers.get(peer);
      if (!id) return;
      this.peers.delete(peer);
      this.states.delete(id);
      this.players = this.players.filter((p) => p.id !== id);
      this._broadcastPlayers();
    });
    room.on('closed', () => {
      if (this.closedByMe) return;
      this.room = null;
      this.myId = null;
      this.players = [];
      this.hooks.onClosed();
    });
    room.on('error', () => {});
    return room;
  }

  _msg(m, from) {
    if (!m || !m.t) return;
    if (this.isHost) {
      if (m.t === 'hello') {
        if (this.players.length >= MAX_CRUISE) {
          const c = this.room.conns.get(from);
          if (c) c.send({ t: 'full' });
          return;
        }
        const id = `p${++this.seq}`;
        this.peers.set(from, id);
        this.players.push({ id, ...m.profile });
        this.room.to(from, { t: 'welcome', id, slot: this.players.length - 1, players: this.players });
        this._broadcastPlayers();
      } else if (m.t === 'state') {
        const id = this.peers.get(from);
        if (id) this.states.set(id, m.s);
      } else if (m.t === 'profile') {
        const id = this.peers.get(from);
        const p = this.players.find((x) => x.id === id);
        if (p) Object.assign(p, m.profile);
        this._broadcastPlayers();
      }
      return;
    }
    if (m.t === 'welcome') {
      this.myId = m.id;
      this.slot = m.slot || 0;
      this.players = m.players || [];
      this.hooks.onPlayers(this.players, this.myId, false);
    } else if (m.t === 'players') {
      this.players = m.players || [];
      this.hooks.onPlayers(this.players, this.myId, false);
    } else if (m.t === 'snap') {
      this.hooks.onSnap(m.list || []);
    } else if (m.t === 'full') {
      this.hooks.onFull();
    }
  }

  _broadcastPlayers() {
    this.hooks.onPlayers(this.players, this.myId, true);
    this.room.broadcast({ t: 'players', players: this.players });
  }

  setProfile(profile) {
    this.profile = profile;
    if (!this.active) return;
    if (this.isHost) {
      const me = this.players.find((p) => p.id === 'h');
      if (me) Object.assign(me, profile);
      this._broadcastPlayers();
    } else this.room.toHost({ t: 'profile', profile });
  }

  // call every frame with my packed car state
  tick(dt, myState) {
    if (!this.active || !myState) return;
    this.acc += dt;
    if (this.acc < SEND_EVERY) return;
    this.acc = 0;
    if (this.isHost) {
      this.states.set('h', myState);
      const list = [...this.states.entries()].map(([id, s]) => ({ id, s }));
      this.room.broadcast({ t: 'snap', list });
      this.hooks.onSnap(list);
    } else {
      this.room.toHost({ t: 'state', s: myState });
    }
  }

  leave() {
    this.closedByMe = true;
    if (this.room) this.room.leave();
    this.room = null;
    this.myId = null;
    this.players = [];
    this.states.clear();
    this.peers.clear();
  }
}
