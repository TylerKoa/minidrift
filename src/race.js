// Race rules: grid, countdown (with a rocket start), lap counting along the loop, positions,
// respawns, wrong-way warnings, rubber-banding the bots, and the finish.

import { BotDriver } from './bots.js?v=reverse-fix-1';
import { clamp } from './noise.js?v=reverse-fix-1';

const COUNT = 3.6; // seconds of countdown
const HOLD = { throttle: 0, brake: 0, steer: 0, handbrake: false };

export class Race {
  // racers: [{ car, name, paint, isPlayer, human?, puppet?, id? }]
  //   isPlayer: you. human: any person (online). puppet: driven by network updates, not simulated here.
  // opts.online: wait for begin() before the countdown; finish rules for several people
  constructor(world, racers, def, difficulty, opts = {}) {
    this.world = world;
    this.track = world.track;
    this.def = def;
    this.diff = difficulty;
    this.laps = def.laps;
    this.online = !!opts.online;
    this.phase = this.online ? 'wait' : 'countdown'; // wait | countdown | race | done
    this.count = COUNT;
    this.t = 0;
    this.events = [];
    this.racers = racers.map((r, k) => this._record(r, k));
    this.player = this.racers.find((r) => r.isPlayer);
    let seed = 11;
    for (const r of this.racers) {
      if (!r.isPlayer && !r.puppet) {
        r.driver = new BotDriver(r.car, world, difficulty, seed++ * 7919);
        r.car.perf.top = difficulty.top;
        r.car.perf.accel = difficulty.accel;
      } else if (r.puppet) {
        r.car.perf.top = 1;
        r.car.perf.accel = 1;
      }
    }
    // the player also gets a driver: it takes over after the finish line
    this.player.driver = new BotDriver(this.player.car, world, { ...difficulty, corner: 0.95, boost: 0.6, mistakes: 0 }, 4242);
    this.lastLit = -1;
    this.throttleAt = null;
    this.impacts = [];
    this.placeShown = 0;
  }

  _record(r, k) {
    return {
      ...r,
      human: !!(r.human || r.isPlayer),
      puppet: !!r.puppet,
      fi: 0,
      lap: 0,
      prog: 0,
      place: k + 1,
      finished: false,
      finishTime: 0,
      lapStart: 0,
      bestLap: Infinity,
      lastLap: 0,
      stuckT: 0,
      wrongT: 0,
      wrongWay: false,
      driver: null,
      q: {},
      speedSum: 0,
      speedN: 0,
    };
  }

  // ---- online: seats changing hands mid-race --------------------------------------------

  // someone new on the track mid-race (their car moves from network updates)
  addRacer(info) {
    const r = this._record(info, this.racers.length);
    r.car.perf.top = 1;
    r.car.perf.accel = 1;
    this.racers.push(r);
    return r;
  }

  // a remote person takes this car over: from now on it moves from their updates
  toRemote(r) {
    r.driver = null;
    r.puppet = true;
    r.human = true;
    r.away = false;
    r.gone = false;
    r.car.perf.top = 1;
    r.car.perf.accel = 1;
  }

  // the host's bot takes this car over (its driver dropped out and may come back)
  toBot(r, seed = 1) {
    r.driver = new BotDriver(r.car, this.world, this.diff, 9973 * seed + 17);
    r.puppet = false;
    r.human = false;
    r.away = true;
    r.stuckT = 0;
    r.wrongT = 0;
    const car = r.car;
    car.perf.top = this.diff.top;
    car.perf.accel = this.diff.accel;
    car.lastG = null; // re-seat on the ground
    car.w = 0;
    car.hbPrev = false;
    car.phiPrev = Math.atan2(car.vx, car.vz);
  }

  // join a race that's already going: take the host's clock
  resumeAt(d) {
    this.t = d.t;
    this.count = d.count;
    if (d.phase === 'race' || d.phase === 'done') {
      this.phase = 'race';
      this.lastLit = 5;
      this.world.setStartLights(0);
    } else if (d.phase === 'countdown') this.phase = 'countdown';
  }

  // ...and your seat's place on the track (the lap you land in doesn't count for best lap)
  adoptProgress(r, p) {
    r.fi = p[0];
    r.lap = p[1];
    r.prog = (r.lap - 1) * this.track.n + r.fi;
    r.lapStart = this.t;
    r.partial = true;
    r.finished = false;
    r.stuckT = 0;
    r.wrongT = 0;
  }

  // put everyone on the grid. order: array of racer indices, pole first
  grid(order) {
    order.forEach((ri, slot) => {
      const r = this.racers[ri];
      const g = this.world.gridSlot(slot);
      const car = r.car;
      car.resetTo(this.track, g.fi);
      const p = this.track.offsetPoint(g.fi, g.lat, {});
      car.x = p.x;
      car.z = p.z;
      car.yaw = p.h;
      car.phiPrev = p.h;
      r.fi = g.fi;
      r.lap = 0;
      r.prog = -this.track.n + g.fi;
      r.place = slot + 1;
    });
    this.world.setStartLights(0);
  }

  // online: everyone's loaded, start the lights
  begin() {
    if (this.phase === 'wait') this.phase = 'countdown';
  }

  // input for a racer this frame
  inputFor(r, playerInput, dt) {
    if (r.puppet || this.phase === 'wait') return HOLD;
    if (this.phase === 'countdown') {
      if (r.isPlayer) {
        // rocket start: press the gas during the last light
        if (playerInput.throttle > 0.5 && this.throttleAt === null) this.throttleAt = this.count;
        if (playerInput.throttle < 0.1) this.throttleAt = null;
      }
      return HOLD;
    }
    if (r.isPlayer && !r.finished) return playerInput;
    return r.driver.drive(dt, { racers: this.racers, self: r, traffic: this.world.traffic });
  }

  get started() {
    return this.phase === 'race' || this.phase === 'done';
  }

  // per frame, after physics
  update(dt) {
    const tr = this.track;
    const n = tr.n;
    if (this.phase === 'wait') {
      for (const r of this.racers) {
        if (r.puppet) continue;
        r.car.vx = r.car.vz = 0;
        r.car.w = 0;
      }
      return;
    }
    if (this.phase === 'countdown') {
      this.count -= dt;
      const c = this.count;
      const lit = c > 3 ? 0 : c > 2 ? 1 : c > 1 ? 3 : 5;
      if (lit !== this.lastLit) {
        this.lastLit = lit;
        this.world.setStartLights(lit);
        if (lit > 0) this.events.push({ type: 'count', n: lit === 1 ? 3 : lit === 3 ? 2 : 1 });
      }
      // hold everyone still on the grid
      for (const r of this.racers) {
        if (r.puppet) continue;
        r.car.vx = r.car.vz = 0;
        r.car.w = 0;
      }
      if (c <= 0) {
        this.phase = 'race';
        this.world.setStartLights(5, true);
        this.events.push({ type: 'go' });
        // rocket start for well-timed gas
        if (this.throttleAt !== null && this.throttleAt < 1.05) {
          this.player.car.fireBoost('start', 1.0);
          this.events.push({ type: 'rocket' });
        }
        for (const r of this.racers) {
          if (r.driver && !r.isPlayer && r.driver.rng() < this.diff.boost * 0.8) r.car.fireBoost('start', 0.6 + r.driver.rng() * 0.4);
        }
      }
      return;
    }
    this.t += dt;
    if (this.t > 1.2) this.world.setStartLights(0);

    // progress along the loop
    for (const r of this.racers) {
      const car = r.car;
      if (!r.finished) {
        r.speedSum += car.speed * dt;
        r.speedN += dt;
      }
      if (r.puppet) continue; // progress comes over the network
      const q = tr.queryNear(car.x, car.z, r.fi, 30, r.q);
      const raw = q.index - r.fi;
      if (raw < -n / 2) this._lapUp(r);
      else if (raw > n / 2) r.lap--;
      r.fi = q.index;
      r.prog = (r.lap - 1) * n + r.fi;

      // wrong way?
      const p = tr.pointAt(r.fi, {});
      const along = (car.vx * Math.sin(p.h) + car.vz * Math.cos(p.h)) / Math.max(1, car.speed);
      if (car.speed > 3 && along < -0.3) r.wrongT += dt;
      else r.wrongT = Math.max(0, r.wrongT - dt * 2);
      r.wrongWay = r.wrongT > 1.0;

      // off in the weeds / stuck / shortcut: back on the track
      const limit = tr.halfWidth + (this.def.style === 'city' ? 9 : 22);
      if (car.speed < 1.2 && this.phase === 'race') r.stuckT += dt;
      else r.stuckT = 0;
      const lost = q.dist > limit || car.y < -30;
      if (lost || r.stuckT > (r.isPlayer ? 4 : 2.2) || (!r.isPlayer && r.wrongT > 2.5)) {
        const back = r.fi >= 2 ? r.fi - 2 : r.fi;
        this.world.respawn(car, back);
        r.fi = back;
        r.stuckT = 0;
        r.wrongT = 0;
        if (r.isPlayer) this.events.push({ type: 'respawn', why: lost ? 'lost' : 'stuck' });
      }
    }

    // rubber band the bots a little around the people (online: their average)
    const people = this.racers.filter((r) => r.human && !r.finished);
    const pp = people.length ? people.reduce((a, r) => a + r.prog, 0) / people.length : this.player.prog;
    for (const r of this.racers) {
      if (!r.driver || r.isPlayer || r.finished) continue;
      const gap = (r.prog - pp) * tr.step; // + = bot ahead
      let f = 1;
      if (gap < -40) f += this.diff.band * clamp((-gap - 40) / 200, 0, 1) * 2;
      else if (gap > 60) f -= this.diff.band * clamp((gap - 60) / 260, 0, 1) * 1.5;
      r.car.perf.top = this.diff.top * f;
    }

    // positions
    const ft = (r) => (r.dnf || !isFinite(r.finishTime) ? 1e9 : r.finishTime);
    const order = [...this.racers].sort((a, b) => {
      if (a.finished && b.finished) return ft(a) - ft(b);
      if (a.finished) return ft(a) < 1e9 ? -1 : 1;
      if (b.finished) return ft(b) < 1e9 ? 1 : -1;
      return b.prog - a.prog;
    });
    order.forEach((r, k) => (r.place = k + 1));

    // wrap up a while after the player finishes (online: once every person is in, or after a wait)
    if (this.player.finished && this.phase === 'race') {
      const all = this.online ? this.racers.every((r) => r.finished || !r.human) : this.racers.every((r) => r.finished);
      const wait = this.online ? 40 : 14;
      if (all || this.t - this.player.finishTime > wait) {
        for (const r of this.racers) {
          if (r.finished) continue;
          r.finished = true;
          if (r.human) {
            r.dnf = true;
            r.finishTime = Infinity;
            continue;
          }
          const left = (this.laps * n - r.prog) * tr.step;
          const avg = Math.max(8, r.speedSum / Math.max(1, r.speedN));
          r.finishTime = this.t + left / avg;
          r.estimated = true;
        }
        this.phase = 'done';
        this.events.push({ type: 'done' });
      }
    }
  }

  _lapUp(r) {
    r.lap++;
    const partial = !!r.partial;
    if (r.lap >= 2 && !r.finished) {
      r.partial = false;
      if (!partial) {
        const lt = this.t - r.lapStart;
        r.lastLap = lt;
        if (lt < r.bestLap) r.bestLap = lt;
      }
    }
    r.lapStart = this.t;
    if (r.lap > this.laps && !r.finished) {
      r.finished = true;
      r.finishTime = this.t;
      if (r.isPlayer) this.events.push({ type: 'finish', place: r.place });
    } else if (r.isPlayer && r.lap >= 1) {
      this.events.push({ type: 'lap', lap: r.lap, final: r.lap === this.laps, time: r.lap >= 2 && !partial ? r.lastLap : 0 });
    }
  }

  // what other players need to know about a racer's progress
  progressOf(r) {
    const fin = r.finished && !r.dnf ? (r.estimated ? 2 : 1) : 0;
    return [Math.round(r.fi * 100) / 100, r.lap, fin, fin ? Math.round(r.finishTime * 1000) / 1000 : 0, isFinite(r.bestLap) ? Math.round(r.bestLap * 1000) / 1000 : 0];
  }

  applyProgress(r, p) {
    if (!p) return;
    r.fi = p[0];
    r.lap = p[1];
    r.prog = (r.lap - 1) * this.track.n + r.fi;
    // 1 = finished, 2 = the sender's estimate (a bot that hadn't finished when the race ended)
    if (p[2] && (!r.finished || r.estimated)) {
      r.finished = true;
      r.dnf = false;
      r.estimated = p[2] === 2;
      r.finishTime = p[3];
    }
    if (p[4]) r.bestLap = p[4];
  }

  // a person left mid-race for good
  drop(id) {
    const r = this.racers.find((x) => x.id === id);
    if (!r || r.isPlayer) return;
    r.gone = true;
    r.human = false;
    r.driver = null;
    r.puppet = true;
    if (!r.finished) {
      r.finished = true;
      r.dnf = true;
      r.finishTime = Infinity;
    }
  }

  standings() {
    return [...this.racers].sort((a, b) => a.place - b.place);
  }

  takeEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }
}

export function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export function fmtTime(t) {
  if (!isFinite(t)) return '--:--.--';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(2)}`;
}
