// AI drivers for race mode. They drive the same car physics as you: steer toward a point on
// a racing line, brake for the bends ahead, dodge other cars and traffic, aim for boost pads
// and ramps, do tricks off jumps, and fire a turbo out of long corners (better bots, more often).

import { clamp, wrapAngle, mulberry32 } from './noise.js?v=reverse-fix-1';

const _p = {};

export class BotDriver {
  constructor(car, world, skill, seed) {
    this.car = car;
    this.world = world;
    this.track = world.track;
    this.skill = skill;
    this.rng = mulberry32(seed);
    this.bias = (this.rng() - 0.5) * 2.4; // personal lane preference
    this.cornerT = 0;
    this.wobble = 0;
    this.wobbleT = 0;
    this.lift = 0;
    this.mistakeClock = 2 + this.rng() * 6;
    this.trickT = 0;
    this.out = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    this.latSm = 0;
  }

  // ctx: { racers: [{ car, fi }], self: racer, traffic: [] }
  drive(dt, ctx) {
    const car = this.car;
    const tr = this.track;
    const sk = this.skill;
    const hw = tr.halfWidth;
    const fi = ctx.self.fi;
    const speed = car.speed;
    const rng = this.rng;

    // ---- where on the road to be -------------------------------------------------------
    // look ahead further when fast, but not so far that the aim cuts across a tight bend
    let kMax = 1e-4;
    for (let m = 0; m <= 24; m += 2) kMax = Math.max(kMax, Math.abs(tr.k[Math.floor(tr.wrap(fi + m / tr.step))]));
    const lookM = clamp(5 + speed * 0.45, 5, Math.sqrt(14 / kMax));
    const lookI = fi + lookM / tr.step;
    // racing line: lean to the inside of the bend coming up
    let kAhead = 0;
    for (let m = 0; m <= 24; m += 4) kAhead += tr.k[Math.floor(tr.wrap(lookI + m / tr.step))];
    kAhead /= 7;
    let lat = clamp(kAhead * 240, -hw * 0.55, hw * 0.55) + this.bias * (1 - Math.min(1, Math.abs(kAhead) * 40));

    // go for boost pads and ramps (better drivers more often)
    const W = this.world;
    for (const p of W.pads) {
      const d = tr.delta(fi, p.i0) * tr.step;
      if (d > 4 && d < 45 && this._wants(p, sk.boost) && tr.curvatureAhead(p.i0, 60) < 1 / 38) lat = p.lat;
    }
    for (const r of W.ramps) {
      const d = tr.delta(fi, r.i0) * tr.step;
      if (d > 4 && d < 50 && this._wants(r, 0.4 + sk.boost * 0.6)) lat = r.lat;
    }
    // stay out of the mud if you can
    for (const m of W.mud) {
      const d = tr.delta(fi, m.i0) * tr.step;
      if (d > -m.ra && d < 30 + m.ra && Math.abs(lat - m.lat) < m.rl + 1.2 && rng() < 0.97) {
        const side = lat >= m.lat ? 1 : -1;
        const cand = m.lat + side * (m.rl + 1.4);
        lat = Math.abs(cand) < hw - 1 ? cand : m.lat - side * (m.rl + 1.4);
      }
    }
    // dodge cars and traffic ahead
    const myLat = car.q.lateral ?? 0;
    let push = 0;
    const consider = (ofi, olat, len) => {
      const d = tr.delta(fi, ofi) * tr.step;
      if (d < 0.5 || d > 16 + len) return;
      const dl = lat - olat;
      const need = 2.5 + (len > 3 ? 0.6 : 0);
      if (Math.abs(dl) < need) {
        const side = Math.abs(dl) > 0.2 ? Math.sign(dl) : Math.sign(myLat - olat) || (this.bias > 0 ? 1 : -1);
        push += side * (need - Math.abs(dl)) * (1 - d / (20 + len));
      }
    };
    for (const r of ctx.racers) if (r !== ctx.self) consider(r.fi, r.car.q.lateral ?? 0, 0);
    for (const t of ctx.traffic) consider(t.fi, t.lat, t.hl * 2);
    lat += push * 1.6;
    lat = clamp(lat, -hw + 1.1, hw - 1.1);
    this.latSm += (lat - this.latSm) * (1 - Math.exp(-4 * dt));

    // ---- steering -------------------------------------------------------------------------
    tr.offsetPoint(lookI, this.latSm, _p);
    const want = Math.atan2(_p.x - car.x, _p.z - car.z);
    const err = wrapAngle(want - car.yaw);
    let steer = clamp(err * 2.3 - car.w * 0.06, -1, 1);

    // ---- speed ----------------------------------------------------------------------------
    const grip = car.surfaceGrip ?? 1;
    const aLat = 12 * sk.corner * grip;
    let target = 60;
    for (let m = 0; m <= 110; m += 4) {
      const k = Math.abs(tr.k[Math.floor(tr.wrap(fi + m / tr.step))]);
      if (k < 1e-4) continue;
      const vc = Math.sqrt(aLat / k);
      const va = Math.sqrt(vc * vc + 2 * 15 * Math.max(0, m - 4));
      if (va < target) target = va;
    }
    let throttle = speed < target - 0.4 ? 1 : speed < target + 1 ? 0.35 : 0;
    // feather a boost that would throw the car off at the next bend
    if (car.boost > 0 && speed > target + 3) car.boost = Math.min(car.boost, 0.05);
    let brake = speed > target + 2.2 ? clamp((speed - target - 2.2) * 0.35, 0, 1) : 0;
    if (car.vF < 0.5 && Math.abs(err) > 2.2) {
      // facing the wrong way: back up while turning
      throttle = 0;
      brake = 1;
      steer = -Math.sign(err);
    }

    // ---- little human mistakes ------------------------------------------------------------
    this.mistakeClock -= dt;
    if (this.mistakeClock <= 0) {
      this.mistakeClock = 3 + rng() * 8;
      if (rng() < sk.mistakes) {
        if (rng() < 0.5) {
          this.wobble = (rng() - 0.5) * 0.9;
          this.wobbleT = 0.4 + rng() * 0.4;
        } else this.lift = 0.5 + rng() * 0.6;
      }
    }
    if (this.wobbleT > 0) {
      this.wobbleT -= dt;
      steer = clamp(steer + this.wobble, -1, 1);
    }
    if (this.lift > 0) {
      this.lift -= dt;
      throttle *= 0.3;
    }

    // ---- turbos ---------------------------------------------------------------------------
    // long fast corners charge a turbo that fires on the way out (no real slide needed)
    const kHere = Math.abs(tr.k[Math.floor(tr.wrap(fi))]);
    if (kHere > 1 / 60 && speed > 12) this.cornerT += dt;
    else if (kHere < 1 / 110) {
      if (this.cornerT > 0.7 && rng() < sk.boost) car.fireBoost(this.cornerT > 1.8 && sk.boost > 0.5 ? 2 : 1);
      this.cornerT = 0;
    }
    car.botCharge = this.cornerT > 0.7 && sk.boost > 0.3 ? (this.cornerT > 1.8 ? 2 : 1) : 0;

    // tricks off ramps
    let handbrake = false;
    if (car.jumpAir && car.airborne && car.airTime > 0.06) {
      this.trickT -= dt;
      if (this.trickT <= 0 && car.tricks < (sk.boost > 0.6 ? 2 : 1) && rng() < 0.35 + sk.boost * 0.6) {
        handbrake = true;
        this.trickT = 0.35;
      }
    } else this.trickT = 0;

    const o = this.out;
    o.throttle = throttle;
    o.brake = brake;
    o.steer = steer;
    o.handbrake = handbrake;
    return o;
  }

  // a stable per-object coin flip so a bot doesn't dither between lines
  _wants(obj, chance) {
    if (!obj._pick) obj._pick = new Map();
    let v = obj._pick.get(this);
    if (v === undefined || this.rng() < 0.002) {
      v = this.rng() < chance;
      obj._pick.set(this, v);
    }
    return v;
  }
}
