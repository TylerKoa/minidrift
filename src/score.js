// Drift chains: points build while sliding, the multiplier grows with drift time, and a chain
// banks after a short calm. Leaving the road or bonking something drops the chain.

import { DRIFT_TIERS, ROAD } from './config.js';

export function tierFor(points) {
  let w = DRIFT_TIERS[0];
  for (const t of DRIFT_TIERS) if (points >= t.min) w = t;
  return w;
}

export class DriftScore {
  constructor(best = 0) {
    this.total = 0;
    this.best = best;
    this.chain = 0;
    this.mult = 1;
    this.driftTime = 0;
    this.idle = 0;
    this.offroadT = 0;
    this.active = false;
    this.angle = 0;
    this.km = 0;
    this.screws = 0;
  }

  // returns an array of events: {type:'bank'|'fail'|'mult'|'cone'|'screw', ...}
  update(dt, car, opts = {}) {
    const ev = [];
    const roadDist = car.q.dist;
    if (roadDist < ROAD.halfWidth + 1.5) this.km += (car.speed * dt) / 1000;

    const sliding = car.drifting && car.speed > 6.5 && Math.abs(car.driftAngle) > 0.16 && !car.airborne;
    const offroad = roadDist > ROAD.halfWidth + 1.2;
    this.angle = Math.abs(car.driftAngle);

    if (this.active && opts.crash) {
      ev.push({ type: 'fail', points: Math.floor(this.chain), reason: 'bonk' });
      this._reset();
      return ev;
    }
    // off-road grace: brief excursions don't kill the chain, sustained off-road does
    if (this.active && offroad) {
      this.offroadT += dt;
      if (this.offroadT > 1.6) {
        ev.push({ type: 'fail', points: Math.floor(this.chain), reason: 'off road' });
        this._reset();
        return ev;
      }
    } else this.offroadT = 0;

    if (sliding && !offroad) {
      if (!this.active) {
        this.active = true;
        this.chain = 0;
        this.mult = 1;
        this.driftTime = 0;
      }
      this.idle = 0;
      this.driftTime += dt;
      const newMult = Math.min(6, 1 + Math.floor(this.driftTime / 2.2));
      if (newMult > this.mult) {
        this.mult = newMult;
        ev.push({ type: 'mult', mult: newMult });
      }
      const ang = Math.min(this.angle, 1.1);
      this.chain += dt * car.speed * ang * 22 * this.mult;
    } else if (this.active) {
      this.idle += dt;
      if (this.idle > 1.0) {
        const pts = Math.floor(this.chain);
        if (pts >= 50) {
          this.total += pts;
          const isBest = pts > this.best;
          if (isBest) this.best = pts;
          ev.push({ type: 'bank', points: pts, word: tierFor(pts).word, best: isBest });
        }
        this._reset();
      }
    }
    if (opts.cones && this.active) {
      const bonus = 150 * opts.cones * this.mult;
      this.chain += bonus;
      ev.push({ type: 'cone', points: bonus });
    } else if (opts.cones) {
      this.total += 50 * opts.cones;
      ev.push({ type: 'cone', points: 50 * opts.cones });
    }
    if (opts.breaks && opts.breaks.length) {
      for (const kind of opts.breaks) {
        if (kind === 'block') {
          // toy blocks are meant to be knocked over
          const bonus = this.active ? 100 * this.mult : 40;
          if (this.active) this.chain += bonus;
          else this.total += bonus;
          ev.push({ type: 'block', points: bonus });
          continue;
        }
        const loss = kind === 'tree' ? 150 : 75;
        if (this.active) this.chain = Math.max(0, this.chain - loss);
        else this.total = Math.max(0, this.total - loss);
        ev.push({ type: 'break', kind, points: -loss });
      }
    }
    if (opts.screws) {
      this.screws += opts.screws;
      if (this.active) {
        const bonus = 40 * opts.screws * this.mult;
        this.chain += bonus;
        ev.push({ type: 'screw', points: bonus });
      } else {
        this.total += 10 * opts.screws;
        ev.push({ type: 'screw', points: 10 * opts.screws });
      }
    }
    return ev;
  }

  _reset() {
    this.active = false;
    this.chain = 0;
    this.mult = 1;
    this.driftTime = 0;
    this.idle = 0;
    this.offroadT = 0;
  }

  get idleFrac() {
    return this.active ? Math.min(1, this.idle / 1.0) : 0;
  }
}
