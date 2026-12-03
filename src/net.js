// Online rooms, peer to peer. One player hosts: their browser is the hub every other player
// connects to over WebRTC. PeerJS (vendored, loaded only when you go online) does the
// introductions through its free public broker. Messages are small JSON objects { t: type, ... }.
//
// For local testing, ?net=local swaps WebRTC for a BroadcastChannel between tabs.

import { ICE_SERVERS } from './netconfig.js?v=reverse-fix-1';

export const PROTOCOL = 3;
const PREFIX = 'minidrift-v1-';
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const MAX_PLAYERS = 6;

export function makeCode() {
  let s = '';
  for (let i = 0; i < 5; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return s;
}

export function cleanCode(s) {
  return String(s || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 5);
}

let peerLib = null;
function loadPeerJS() {
  if (peerLib) return peerLib;
  peerLib = new Promise((resolve, reject) => {
    if (window.peerjs) return resolve(window.peerjs);
    const s = document.createElement('script');
    s.src = './vendor/peerjs/peerjs.min.js';
    s.onload = () => (window.peerjs ? resolve(window.peerjs) : reject(new Error('PeerJS did not load')));
    s.onerror = () => {
      peerLib = null;
      reject(new Error('PeerJS did not load'));
    };
    document.head.appendChild(s);
  });
  return peerLib;
}

// ---- transports ---------------------------------------------------------------------------
// A transport gives: open(id) -> my id, connect(id) -> conn, onConnection(fn), close().
// A conn gives: send(obj), on('data'|'close'|'open', fn), close(), peer (remote id).

class PeerTransport {
  async open(id, timeout = 15000) {
    const { Peer } = await loadPeerJS();
    return new Promise((resolve, reject) => {
      const opts = { debug: 0, config: { iceServers: ICE_SERVERS, sdpSemantics: 'unified-plan' } };
      const peer = id ? new Peer(id, opts) : new Peer(opts);
      this.peer = peer;
      let opened = false;
      const t = setTimeout(() => {
        if (!opened) reject(new Error('server-timeout'));
      }, timeout);
      peer.on('open', (pid) => {
        opened = true;
        clearTimeout(t);
        resolve(pid);
      });
      peer.on('error', (err) => {
        if (!opened) {
          clearTimeout(t);
          reject(err);
        } else if (this.onError) this.onError(err);
      });
      peer.on('connection', (c) => this._onConn && this._onConn(wrapPeerConn(c)));
      peer.on('disconnected', () => {
        // lost the broker (not the players): try to stay reachable for new joiners
        try {
          if (!peer.destroyed) peer.reconnect();
        } catch {
          /* ignore */
        }
      });
    });
  }

  onConnection(fn) {
    this._onConn = fn;
  }

  connect(id, timeout = 15000) {
    return new Promise((resolve, reject) => {
      const c = this.peer.connect(id, { reliable: true, serialization: 'json' });
      const conn = wrapPeerConn(c);
      let done = false;
      const fail = (why) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        clearInterval(watch);
        reject(new Error(why));
      };
      // the server answered (or we'd have "not-found") but no path to the host opened:
      // that's a network that blocks peer-to-peer traffic
      const t = setTimeout(() => fail('p2p-blocked'), timeout);
      const watch = setInterval(() => {
        const pc = c.peerConnection;
        if (pc && pc.iceConnectionState === 'failed') fail('p2p-blocked');
      }, 500);
      c.on('open', () => {
        if (done) return;
        done = true;
        clearTimeout(t);
        clearInterval(watch);
        resolve(conn);
      });
      c.on('error', (e) => fail((e && e.type) || 'error'));
      this.peer.on('error', (e) => {
        if (e && e.type === 'peer-unavailable') fail('not-found');
      });
    });
  }

  close() {
    try {
      this.peer && this.peer.destroy();
    } catch {
      /* ignore */
    }
  }
}

function wrapPeerConn(c) {
  return {
    peer: c.peer,
    send: (o) => {
      try {
        if (c.open) c.send(o);
      } catch {
        /* dropped */
      }
    },
    on: (ev, fn) => c.on(ev, fn),
    close: () => {
      try {
        c.close();
      } catch {
        /* ignore */
      }
    },
  };
}

// Same-origin tabs talking over a BroadcastChannel (tests and local play).
class LocalTransport {
  async open(id) {
    this.id = id || `p${Math.random().toString(36).slice(2, 9)}`;
    this.bc = new BroadcastChannel('minidrift-net');
    this.conns = new Map();
    if (id) {
      // one host per code, like the real server
      const taken = await new Promise((resolve) => {
        const probe = new BroadcastChannel('minidrift-net');
        const t = setTimeout(() => {
          probe.close();
          resolve(false);
        }, 150);
        probe.onmessage = (e) => {
          if (e.data.k === 'here' && e.data.from === id) {
            clearTimeout(t);
            probe.close();
            resolve(true);
          }
        };
        probe.postMessage({ k: 'who', to: id });
      });
      if (taken) {
        this.bc.close();
        this.bc = null;
        const err = new Error('unavailable-id');
        err.type = 'unavailable-id';
        throw err;
      }
    }
    this.bc.onmessage = (e) => {
      const m = e.data;
      if (m.to !== this.id) return;
      if (m.k === 'who') {
        this.bc.postMessage({ k: 'here', from: this.id });
      } else if (m.k === 'syn') {
        if (!this._onConn) return;
        const conn = this._mk(m.from);
        this._onConn(conn);
        conn._emit('open'); // open before any data can arrive, like the real thing
        this.bc.postMessage({ k: 'ack', to: m.from, from: this.id });
      } else if (m.k === 'ack') {
        const p = this._pending && this._pending.get(m.from);
        if (p) {
          this._pending.delete(m.from);
          p(this._mk(m.from));
        }
      } else if (m.k === 'msg') {
        const c = this.conns.get(m.from);
        if (c) c._emit('data', m.d);
      } else if (m.k === 'fin') {
        const c = this.conns.get(m.from);
        if (c) {
          this.conns.delete(m.from);
          c._emit('close');
        }
      }
    };
    // tell everyone we're gone when the tab closes
    window.addEventListener('pagehide', () => this.close());
    return this.id;
  }

  _mk(other) {
    const handlers = {};
    const conn = {
      peer: other,
      send: (o) => this.bc && this.bc.postMessage({ k: 'msg', to: other, from: this.id, d: JSON.parse(JSON.stringify(o)) }),
      on: (ev, fn) => ((handlers[ev] = handlers[ev] || []).push(fn)),
      close: () => {
        if (this.bc) this.bc.postMessage({ k: 'fin', to: other, from: this.id });
        this.conns.delete(other);
      },
      _emit: (ev, d) => (handlers[ev] || []).forEach((f) => f(d)),
    };
    this.conns.set(other, conn);
    return conn;
  }

  onConnection(fn) {
    this._onConn = fn;
  }

  connect(id) {
    return new Promise((resolve, reject) => {
      this._pending = this._pending || new Map();
      const t = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error('not-found'));
      }, 2500);
      this._pending.set(id, (conn) => {
        clearTimeout(t);
        resolve(conn);
      });
      this.bc.postMessage({ k: 'syn', to: id, from: this.id });
    });
  }

  close() {
    if (!this.bc) return;
    for (const other of [...this.conns.keys()]) this.bc.postMessage({ k: 'fin', to: other, from: this.id });
    this.conns.clear();
    this.bc.close();
    this.bc = null;
  }
}

// ---- room ---------------------------------------------------------------------------------

export class Room {
  constructor() {
    this.local = /[?&]net=local\b/.test(location.search);
    this.role = null; // 'host' | 'client'
    this.code = null;
    this.id = null;
    this.handlers = {};
    this.conns = new Map(); // host: peer id -> conn
    this.hostConn = null;
  }

  on(type, fn) {
    this.handlers[type] = fn;
  }

  _emit(type, ...a) {
    const h = this.handlers[type];
    if (h) h(...a);
  }

  _transport() {
    return this.local ? new LocalTransport() : new PeerTransport();
  }

  // become the host of a new room (or reopen one of ours after a page refresh). returns the code
  async host(reuse = null) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const code = reuse || makeCode();
      const tr = this._transport();
      try {
        await tr.open(PREFIX + code);
      } catch (e) {
        tr.close();
        if (e && e.type === 'unavailable-id') {
          // a fresh code: roll another. our old code: the server may need a moment to let go of it
          if (reuse) await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        throw e;
      }
      this.tr = tr;
      this.code = code;
      this.id = PREFIX + code;
      this.role = 'host';
      tr.onConnection((conn) => this._accept(conn));
      tr.onError = (e) => this._emit('error', e);
      return code;
    }
    throw new Error('no-code');
  }

  _accept(conn) {
    conn.on('open', () => {
      this.conns.set(conn.peer, conn);
      this._emit('join', conn.peer);
    });
    conn.on('data', (m) => this._emit('message', m, conn.peer));
    conn.on('close', () => {
      if (this.conns.get(conn.peer) === conn) {
        this.conns.delete(conn.peer);
        this._emit('leave', conn.peer);
      }
    });
  }

  async join(code, timeout = 15000) {
    const tr = this._transport();
    this.tr = tr;
    let conn;
    try {
      this.id = await tr.open(null, timeout);
      conn = await tr.connect(PREFIX + code, timeout);
    } catch (e) {
      tr.close();
      this.tr = null;
      throw e;
    }
    this.role = 'client';
    this.code = code;
    this.hostConn = conn;
    conn.on('data', (m) => this._emit('message', m, PREFIX + code));
    conn.on('close', () => {
      if (this.hostConn === conn) {
        this.hostConn = null;
        this._emit('closed');
      }
    });
  }

  get isHost() {
    return this.role === 'host';
  }

  // client -> host
  toHost(m) {
    if (this.hostConn) this.hostConn.send(m);
  }

  // host -> one player
  to(id, m) {
    const c = this.conns.get(id);
    if (c) c.send(m);
  }

  // host -> everyone (optionally except one)
  broadcast(m, except = null) {
    for (const [id, c] of this.conns) if (id !== except) c.send(m);
  }

  kick(id) {
    const c = this.conns.get(id);
    if (c) {
      this.conns.delete(id);
      c.close();
    }
  }

  leave() {
    if (this.hostConn) this.hostConn.close();
    for (const c of this.conns.values()) c.close();
    this.conns.clear();
    this.hostConn = null;
    if (this.tr) this.tr.close();
    this.tr = null;
    this.role = null;
    this.code = null;
  }
}
