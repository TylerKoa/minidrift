// Pro drift: the autopilot that slides the endless road flat out and stays on the asphalt.
//
// Four parts:
//  1. A line. In tight bends the car uses the whole road (wide in, clip the inside, wide out),
//     which is the smoothest path that fits and lets it keep its speed. In easy bends it stays
//     near the middle instead: a straightened easy bend would need almost no slide angle, and
//     the point is to go through it sideways. Solved a few hundred meters ahead, in blocks.
//  2. A pace plan along that line: how fast each bend can be taken sideways, and where the
//     slowing down has to happen (a car that is using all its turn cannot also slow down).
//  3. A driver that follows the line. In a drift the steering wheel sets the slide angle and
//     the slide angle sets how hard the car turns, so the wheel asks for the angle the line
//     needs a moment from now. The engine pushes along the nose, so the throttle trims the
//     turn instantly. A flick of the handbrake starts a slide before a bend.
//  4. A look ahead. A few times a second it test-drives the next seconds with the real car
//     physics (Car.step on a throwaway copy of the car) and takes the fastest pace that stays
//     on the road. That is what keeps it on the asphalt in rain and snow and with every body,
//     and it keeps working when the handling numbers in car.js are tuned.
//
// Numbers copied from Car.step (car.js). If they change there, the look ahead still keeps the
// car on the road, but update them here so the driver stays sharp: engine curve (0.82, 1.08),
// drag (0.35 + 0.0016 v^2), donut rule (wheel past 0.7 on more than half throttle), handbrake
// spin (wheel past 0.35 with the handbrake held).
//
// Checked by driving the real Road, Terrain and Car.step without drawing: every body, dry,
// rain and snow, at 30, 60 and 144 frames a second, hours of road with no trip off the asphalt.

import { ROAD } from './config.js';
import { CAR } from './car.js';
import { clamp, wrapAngle } from './noise.js';

const STEP = ROAD.step;
const HW = ROAD.halfWidth;
const NOOP = () => {};
const BASE_SPEC = { top: 1, accel: 1, offroad: 1 };

export const PRO = {
  // the line
  margin: 2.3, // how far from the middle the car's center may plan to go in a tight bend (m)
  marginEasy: 0.5, // ... and in easy bends and on straights
  rTight: 26, // road bends tighter than this radius (m) get the full margin
  rEasy: 40, // ... and gentler than this the small one
  block: 150, // road samples made final per solve (2 m each)
  ahead: 110, // extra samples solved past the block so its end is not a guess
  sweeps: 240,
  // the pace plan
  betaStar: 0.55, // a bend's speed is the one where it needs this slide angle on full throttle (rad)
  brakeDecel: 10, // the most it plans to slow down (m/s^2)
  betaBrake: 0.6, // slide angle it counts on while slowing into a bend
  brakeNose: 10, // braking it counts on along the nose (m/s^2)
  decelK: 0.85, // share of that slowing it trusts
  paceT: 0.45, // it reads the plan this far ahead (s), so it is early rather than late
  pushOver: 2, // it may add throttle to make a turn while less than this much over the plan (m/s)
  // following the line
  ffT: 0.25, // how far ahead (s) it reads the line's bend: the slide angle lags the wheel
  lead: 0.2, // and it corrects for where the car will be this much later (s)
  wn: 2.5, // how briskly it closes on the line (rad/s)
  steerCap: 0.68, // stays under the donut rule on more than half throttle
  maxAngle: 0.74, // more slide angle than this stops adding turn (rad)
  // starting a slide
  minDriftV: 9, // m/s
  initAngle: 0.2, // start one when the bend ahead needs at least this much angle (rad)
  initT: 0.45, // ... this far ahead (s)
  nudge: 1.1, // how far the player's steering moves it off its line (m)
  // the look ahead
  planEvery: 0.07, // seconds between test drives
  horizon: 3.2, // how far each one looks (s)
  simDt: 1 / 30,
  safeLat: 3.2, // a pace is safe when the test drive stays this close to the middle (asphalt ends at 3.6)
  speeds: [1.32, 1.16, 1.0, 0.87, 0.75, 0.62], // paces it can pick, as a share of the plan
  upWait: 0.3, // seconds before it tries a faster pace again after backing off
};

const _pt = {};

export class ProDrift {
  constructor(opts = {}) {
    this.P = { ...PRO, ...opts };
    this.useLookAhead = opts.useLookAhead !== false;
    this.road = null;
    this.out = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    this._o2 = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    this._tuneTmp = { speed: 1, shift: 0 };
    this.reset(null);
  }

  // forget everything about the road (new road, or pro drift switched on again)
  reset(road = this.road) {
    this.road = road;
    this.off = []; // line offset from the road middle (+ = left), per road sample
    this.lh = []; // direction the line points (rad)
    this.kap = []; // line curvature (+ = left); runs a bit past `done`
    this.vlim = []; // pace plan (m/s) for this car on this surface
    this.done = 0; // samples below this are final
    this.kapEnd = 0;
    this.paceKey = '';
    this.paceFrom = 0;
    this.level = this._levelNear(1); // index into P.speeds
    this.tune = { speed: this.P.speeds[this.level], shift: 0 }; // shift: meters left of the line (the player's nudge)
    this.planT = 1e9;
    this.upT = 0;
    this.stuckT = 0;
    this.backT = 0;
    this._g = null;
    this._gCar = null;
    this._gAge = 0;
    this.failed = 0;
  }

  _levelNear(x) {
    const S = this.P.speeds;
    let best = 0;
    for (let i = 1; i < S.length; i++) if (Math.abs(S[i] - x) < Math.abs(S[best] - x)) best = i;
    return best;
  }

  // ---- 1. the line --------------------------------------------------------------------------

  _ensure(road, iNeed) {
    let guard = 0;
    while (this.done < iNeed && guard++ < 8) if (!this._solve(road)) break;
  }

  // Solve the next block: offsets from the middle of the road that make the path through them
  // as smooth as possible (least total bending) while staying inside the allowed strip.
  _solve(road) {
    const P = this.P;
    const n = road.count;
    const a = this.done;
    const e = Math.min(n - 3, a + P.block + P.ahead);
    if (e - a < 24) return false;
    const b = Math.min(e - Math.min(P.ahead, Math.floor((e - a) / 2)), a + P.block);
    const lo = Math.max(0, a - 8);
    const hi = e + 8 < n ? e + 8 : n; // exclusive
    const N = hi - lo;
    const cx = new Float64Array(N), cz = new Float64Array(N), nx = new Float64Array(N), nz = new Float64Array(N);
    const o = new Float64Array(N), px = new Float64Array(N), pz = new Float64Array(N);
    for (let j = 0; j < N; j++) {
      const i = lo + j;
      cx[j] = road.x[i];
      cz[j] = road.z[i];
      nx[j] = Math.cos(road.h[i]);
      nz[j] = -Math.sin(road.h[i]);
      o[j] = i < a ? this.off[i] || 0 : 0;
      px[j] = cx[j] + o[j] * nx[j];
      pz[j] = cz[j] + o[j] * nz[j];
    }
    // how much of the road the line may use at each sample: all of it in tight bends, little in
    // easy ones (see the top of the file), blended over about 30 m
    const mw = new Float64Array(N);
    const tmp = new Float64Array(N);
    for (let j = 0; j < N; j++) {
      let kR = 0;
      for (let d = -6; d <= 6; d++) {
        const k = Math.abs(road.k[clamp(lo + j + d, 0, n - 1)]);
        if (k > kR) kR = k;
      }
      const t = clamp((1 / Math.max(kR, 1e-4) - P.rTight) / (P.rEasy - P.rTight), 0, 1);
      tmp[j] = P.margin + (P.marginEasy - P.margin) * t * t * (3 - 2 * t);
    }
    for (let j = 0; j < N; j++) {
      let sum = 0;
      let cnt = 0;
      for (let d = -8; d <= 8; d++) {
        const jj = j + d;
        if (jj < 0 || jj >= N) continue;
        sum += tmp[jj];
        cnt++;
      }
      mw[j] = sum / cnt;
    }
    const j0 = Math.max(8, a - lo); // first free point (everything before it is already final)
    const jEnd = e - lo; // free points stop here; past it the line sits on the middle of the road
    // coarse to fine: the smoothest path through points 8 m apart, then 4 m, then 2 m
    for (const stride of [4, 2, 1]) {
      const s2 = stride * 2;
      const sweeps = stride === 4 ? P.sweeps : stride === 2 ? P.sweeps >> 1 : P.sweeps >> 2;
      const w = 1.6;
      for (let it = 0; it < sweeps; it++) {
        for (let j = j0; j < jEnd && j + s2 < N; j += stride) {
          const sx = 8 * (px[j - stride] + px[j + stride]) - 2 * (px[j - s2] + px[j + s2]) - 12 * cx[j];
          const sz = 8 * (pz[j - stride] + pz[j + stride]) - 2 * (pz[j - s2] + pz[j + s2]) - 12 * cz[j];
          let v = (nx[j] * sx + nz[j] * sz) / 12;
          v = o[j] + w * (v - o[j]);
          const m = mw[j];
          v = v > m ? m : v < -m ? -m : v;
          o[j] = v;
          px[j] = cx[j] + v * nx[j];
          pz[j] = cz[j] + v * nz[j];
        }
      }
      if (stride > 1) {
        // fill the points in between before the finer pass
        const h = stride >> 1;
        for (let j = j0 + h; j < jEnd && j + h < N; j += stride) {
          const v = (o[j - h] + o[j + h]) / 2;
          o[j] = v;
          px[j] = cx[j] + v * nx[j];
          pz[j] = cz[j] + v * nz[j];
        }
      }
    }
    for (let i = a; i < b; i++) {
      const j = i - lo;
      this.off[i] = o[j];
      this.lh[i] = Math.atan2(px[j + 1] - px[j - 1], pz[j + 1] - pz[j - 1]);
    }
    // curvature is kept past the block too (not final yet) so the pace plan can see what comes next
    for (let i = a; i < e; i++) {
      const j = i - lo;
      const ax = px[j] - px[j - 1], az = pz[j] - pz[j - 1];
      const bx = px[j + 1] - px[j], bz = pz[j + 1] - pz[j];
      const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
      this.kap[i] = wrapAngle(Math.atan2(bx, bz) - Math.atan2(ax, az)) / Math.max(0.5, (la + lb) / 2);
    }
    this.kapEnd = e;
    this.done = b;
    this.paceKey = ''; // the pace plan has to be redone
    return b > a;
  }

  // ---- 2. the pace plan ---------------------------------------------------------------------

  // vlim[i]: the speed to be doing at road sample i. Worked backwards from far ahead: never
  // faster than the bend allows, and never faster than the car can still slow down from.
  // Redone when the surface grip or the car changes.
  _pace(car, from) {
    const P = this.P;
    const sp = car.spec || BASE_SPEC;
    const gq = Math.round((car.surfaceGrip ?? 1) * (sp.grip ?? 1) * 40) / 40;
    const key = `${gq}|${sp.top ?? 1}|${sp.accel ?? 1}`;
    if (key === this.paceKey && from >= this.paceFrom) return;
    this.paceKey = key;
    this.paceFrom = from;
    const gD = CAR.gripDrift * gq;
    const sd = Math.sin(P.betaBrake), cd = Math.cos(P.betaBrake);
    let next = 99;
    for (let i = this.kapEnd - 2; i >= from; i--) {
      const k = Math.abs(this.kap[i] || 0);
      const vc = this._cornerSpeed(k, gD, sp);
      let v = Math.min(vc, next + 1);
      for (let it = 0; it < 2; it++) {
        // The slowing available here at speed v with the car held at an angle of betaBrake.
        // `an` is the push along the nose the turn needs: engine if positive, brake if negative.
        const vF = v * cd;
        const drag = 0.35 + 0.0016 * vF * vF;
        const an = clamp(((k * v - gD * sd * cd) * v) / sd, -P.brakeNose, this._engine(vF, sp));
        const dec = Math.min(P.brakeDecel, (gD * v * sd * sd) / 2 + (drag - an) * cd) * P.decelK;
        v = Math.min(vc, Math.sqrt(Math.max(9, next * next + 2 * dec * STEP)));
      }
      this.vlim[i] = v;
      next = v;
    }
  }

  // engine push at full throttle in a slide (m/s^2), before drag
  _engine(vF, sp) {
    const r = Math.max(0, vF) / (CAR.topSpeed * (sp.top ?? 1));
    return Math.max(0.5, CAR.accelChill * (sp.accel ?? 1) * (1 - r * r * 0.82) * 1.08);
  }

  // How hard the path turns (rad/s) in a slide of angle b at speed v, with push `a` along the nose:
  //   turn = grip * sin b * cos b + (a / v) * sin b
  // The first part is the tires dragging the car round, the second is the engine pushing it.

  // the speed at which a bend of curvature k needs the slide angle betaStar on full throttle
  _cornerSpeed(k, g, sp) {
    if (k < 1e-4) return 99;
    const s = Math.sin(this.P.betaStar), c = Math.cos(this.P.betaStar);
    let lo = 4, hi = 60;
    for (let it = 0; it < 14; it++) {
      const v = (lo + hi) / 2;
      const vF = v * c;
      const push = Math.max(0, this._engine(vF, sp) - 0.35 - 0.0016 * vF * vF);
      if (k * v * v - v * g * s * c - push * s > 0) hi = v;
      else lo = v;
    }
    return lo;
  }

  // the slide angle that turns the path at `turn` rad/s (g = drift grip, pv = push along the nose / speed)
  _angleFor(turn, g, pv) {
    const lim = this.P.maxAngle;
    let b = clamp(turn / Math.max(0.5, g + pv), -lim, lim);
    for (let it = 0; it < 2; it++) {
      const sb = Math.sin(b), cb = Math.cos(b);
      const dG = Math.max(0.4, g * (cb * cb - sb * sb) + pv * cb);
      b = clamp(b - (g * sb * cb + pv * sb - turn) / dG, -lim, lim);
    }
    return b;
  }

  // ---- 3. the driver ------------------------------------------------------------------------

  // One decision. Reads only the car, the road and `tune`, so the look ahead can run it on a copy.
  policy(car, road, tune, o) {
    const P = this.P;
    const q = car.q;
    const fi = q.index ?? road.indexAtZ(car.z);
    const v = car.speed;
    const vF = car.vF;
    const sp = car.spec || BASE_SPEC;
    const lat = q.lateral ?? 0;
    const headErr = wrapAngle(car.yaw - (q.heading ?? car.yaw));

    // lost it (backwards, crawling, or out in the grass): drive calmly back to the road
    if (v < 4.5 || Math.abs(headErr) > 2.0 || Math.abs(lat) > HW + 1.6 || vF < 0) {
      return this._recover(car, road, o);
    }

    const phi = Math.atan2(car.vx, car.vz); // direction of travel
    const beta = car.driftAngle; // nose left of travel = positive
    const gD = CAR.gripDrift * (car.surfaceGrip ?? 1) * (sp.grip ?? 1);
    const kap = this.kap;

    // where the car is against the line: e = meters left of it, th = traveling left of it
    const nMax = Math.max(0, Math.min(this.done, road.count) - 2);
    const i0 = clamp(Math.floor(fi), 0, nMax);
    const tf = clamp(fi - i0, 0, 1);
    const offL = clamp((this.off[i0] || 0) * (1 - tf) + (this.off[i0 + 1] || 0) * tf + (tune.shift || 0), -P.margin, P.margin);
    const h0 = this.lh[i0] ?? q.heading ?? car.yaw;
    const hL = h0 + wrapAngle((this.lh[i0 + 1] ?? h0) - h0) * tf;
    const kHere = (kap[i0] || 0) * (1 - tf) + (kap[i0 + 1] || 0) * tf;
    const e = lat - offL;
    const th = wrapAngle(phi - hL);
    // the slide angle follows the wheel with a lag, so steer for where the car will be by then
    const thP = th + ((car.phiDot || 0) - kHere * v) * P.lead;
    const eP = e + v * Math.sin((th + thP) / 2) * P.lead;
    // the bend the line makes a little further on
    const fa = clamp(fi + (v * P.ffT) / STEP, 0, nMax);
    const ia = Math.floor(fa);
    const kFF = (kap[ia] || 0) * (1 - (fa - ia)) + (kap[ia + 1] || 0) * (fa - ia);
    // rad/s the path has to turn: follow the line's bend, and close the gap to the line smoothly
    const turnDes = kFF * v - 2 * P.wn * Math.sin(clamp(thP, -1.2, 1.2)) - (P.wn * P.wn * clamp(eP, -4, 4)) / Math.max(v, 8);

    // pace: the plan a little ahead, times the pace the look ahead picked
    const fp = clamp(fi + (v * P.paceT) / STEP, 0, nMax);
    const ip = Math.floor(fp);
    const vPlan = (this.vlim[ip] ?? 99) * (1 - (fp - ip)) + (this.vlim[ip + 1] ?? 99) * (fp - ip);
    const over = v - Math.min(CAR.topSpeed * (sp.top ?? 1) + 2, vPlan * tune.speed);
    let throttle = clamp((0.3 - over) / 0.6, 0, 1);
    let brake = over > 0.3 ? clamp(over * 0.5, 0, 1) : 0;
    const eng = this._engine(vF, sp);
    const drag = 0.35 + 0.0016 * vF * vF;

    let steer;
    let handbrake = false;
    if (car.drifting) {
      // slow hand: the wheel sets the slide angle the line will need a moment from now
      const b = this._angleFor(turnDes, gD, (throttle * eng - drag - CAR.brake * brake * 0.4) / Math.max(v, 6));
      // quick foot: at an angle, more throttle tightens the turn at once and braking opens it.
      // Feather both so the turn is right for the angle the car has this instant, and slow down
      // only as hard as the turn allows.
      const sb = Math.sin(beta);
      const asb = Math.abs(sb);
      if (asb > 0.1) {
        const turnNow = kHere * v - 2 * P.wn * Math.sin(clamp(th, -1.2, 1.2)) - (P.wn * P.wn * clamp(e, -4, 4)) / Math.max(v, 8);
        const w = clamp((asb - 0.1) / 0.2, 0, 1); // small angles: the pace decides. big ones: the turn does
        let thrT = 0;
        let brkT = 0;
        if (sb * turnNow > 0) {
          const aNeed = ((turnNow - gD * sb * Math.cos(beta)) * v) / sb;
          if (aNeed > -drag) thrT = clamp((aNeed + drag) / eng, 0, 1);
          else brkT = clamp((-aNeed - drag) / CAR.brake, 0, brake > 0 ? 1 : 0.3);
          if (over > P.pushOver) thrT = Math.min(thrT, throttle);
        } else brkT = brake; // nose on the wrong side for this turn: the engine would push it wider
        throttle += (thrT - throttle) * w;
        brake += (brkT - brake) * w;
      }
      if (brake > 0.02) throttle = 0;
      const reach = (CAR.driftAngle + CAR.driftThrottleAngle * throttle) * (sp.drift ?? 1);
      steer = clamp(b / reach, -1, 1);
      if (throttle > 0.5) steer = clamp(steer, -P.steerCap, P.steerCap); // no donuts
      if (Math.abs(beta) > 1.15) {
        // spinning: ease off and unwind
        throttle = 0;
        steer = clamp(-beta, -1, 1) * 0.5;
      }
    } else {
      steer = clamp((Math.atan((turnDes * car.wheelBase) / Math.max(vF, 3)) * (1 + v * 0.05)) / CAR.steerMax, -1, 1);
      // a bend that needs a real slide is coming: a little wheel, then one flick of the handbrake
      const fl = clamp(fi + (v * P.initT) / STEP, 0, nMax);
      const il = Math.floor(fl);
      const kL = (kap[il] || 0) * (1 - (fl - il)) + (kap[il + 1] || 0) * (fl - il);
      const bL = this._angleFor(kL * v, gD, (eng - drag) / Math.max(v, 6));
      if (v > P.minDriftV && Math.abs(bL) >= P.initAngle && turnDes * bL > -0.05) {
        const dir = Math.sign(bL);
        steer = dir * 0.33; // under the handbrake-spin rule
        if (car.steer * dir > 0.16) handbrake = true;
      }
    }
    o.throttle = throttle;
    o.brake = brake;
    o.steer = steer;
    o.handbrake = handbrake;
    return o;
  }

  _recover(car, road, o) {
    const q = car.q;
    const fi = q.index ?? road.indexAtZ(car.z);
    road.pointAt(fi + (6 + car.speed * 0.5) / STEP, _pt);
    const err = wrapAngle(Math.atan2(_pt.x - car.x, _pt.z - car.z) - car.yaw);
    o.handbrake = false;
    if (Math.abs(err) > 1.9 && car.vF < 3) {
      // facing the wrong way: back up while turning
      o.throttle = 0;
      o.brake = 1;
      o.steer = -Math.sign(err);
      return o;
    }
    o.steer = clamp(err * 2.4, -1, 1);
    const vt = Math.abs(q.lateral ?? 0) > HW ? 9 : 14;
    o.throttle = car.vF < vt ? 1 : 0;
    o.brake = car.vF > vt + 4 ? 0.6 : 0;
    return o;
  }

  // ---- 4. the look ahead --------------------------------------------------------------------

  // A throwaway copy of the car that runs the real Car.step: same class, the numbers copied
  // over, and its own scratch objects so nothing it does reaches the real car or the screen.
  _ghost(car) {
    let g = this._g;
    if (!g || this._gCar !== car || this._gAge++ > 600) {
      g = this._g = Object.create(Object.getPrototypeOf(car));
      this._gCar = car;
      this._gAge = 0;
      this._gKeys = Object.keys(car).filter((k) => typeof car[k] === 'number' || typeof car[k] === 'boolean');
      g.q = {};
      g.events = [];
      g.leanP = { x: 0, v: 0 };
      g.leanR = { x: 0, v: 0 };
      g.trickAngle = { x: 0, y: 0, z: 0 };
      g.fireBoost = NOOP; // the real one touches the flame materials
    }
    const keys = this._gKeys;
    for (let i = 0; i < keys.length; i++) g[keys[i]] = car[keys[i]];
    g.spec = car.spec;
    g.perf = car.perf;
    g.trick = null;
    g.lastG = car.lastG;
    g.events.length = 0;
    Object.assign(g.q, car.q);
    return g;
  }

  // test-drive one pace. Returns how far outside the safe strip it got (0 or less = fine).
  _risk(car, world, tune) {
    const P = this.P;
    const road = world.road;
    const g = this._ghost(car);
    const o = this._o2;
    const dt = P.simDt;
    const steps = Math.round(P.horizon / dt);
    let worst = 0;
    for (let s = 0; s < steps; s++) {
      this.policy(g, road, tune, o);
      g.step(dt, o, world);
      g.events.length = 0;
      const al = Math.abs(g.q.lateral) - P.safeLat;
      if (al > worst) worst = al;
      const ab = (Math.abs(g.driftAngle) - 1.2) * 3; // a spin counts as trouble too
      if (ab > worst && g.speed > 5) worst = ab;
    }
    return worst;
  }

  // pick the pace: fine as it is -> try one faster. heading off -> slow down until it is not.
  _plan(car, world) {
    const P = this.P;
    const S = P.speeds;
    const tune = this._tuneTmp;
    let lvl = clamp(this.level, 0, S.length - 1);
    tune.shift = this.tune.shift;
    tune.speed = S[lvl];
    let risk = this._risk(car, world, tune);
    if (risk <= 0) {
      if (lvl > 0 && this.upT <= 0) {
        tune.speed = S[lvl - 1];
        if (this._risk(car, world, tune) <= 0) lvl--;
      }
    } else {
      let best = lvl;
      let bestRisk = risk;
      while (lvl < S.length - 1) {
        lvl++;
        tune.speed = S[lvl];
        risk = this._risk(car, world, tune);
        if (risk < bestRisk - 0.05) {
          bestRisk = risk;
          best = lvl;
        }
        if (risk <= 0) break;
      }
      lvl = best; // nothing was clean: the least bad one
      this.upT = P.upWait;
    }
    this.level = lvl;
    this.tune.speed = S[lvl];
  }

  // ---- entry point --------------------------------------------------------------------------

  // Call once per frame while pro drift is on. Returns { throttle, brake, steer, handbrake }.
  // nudge: the player's own steering (-1..1, + = left). It moves the car to that side of its
  // line instead of fighting the wheel, so the player can pick a side and it still stays on.
  drive(car, world, dt, nudge = 0) {
    const road = world.road;
    if (road !== this.road) this.reset(road);
    this.tune.shift += (clamp(nudge, -1, 1) * this.P.nudge - this.tune.shift) * (1 - Math.exp(-3 * dt));
    const fi = car.q.index ?? road.indexAtZ(car.z);
    if (fi + 140 > this.done) this._ensure(road, Math.floor(fi) + 140);
    this._pace(car, Math.max(0, Math.floor(fi) - 4));
    if (this.useLookAhead && this.failed < 3) {
      this.planT += dt;
      this.upT -= dt;
      if (this.planT >= this.P.planEvery) {
        this.planT = 0;
        try {
          this._plan(car, world);
        } catch (err) {
          // the car changed in a way the copy trick does not survive: drive on a careful fixed pace
          this.failed++;
          this._g = null;
          this.level = this._levelNear(0.8);
          this.tune.speed = this.P.speeds[this.level];
          if (this.failed === 3) console.warn('pro drift: look ahead switched off', err);
        }
      }
    }
    const o = this.policy(car, road, this.tune, this.out);
    // wedged against something (a tree after a knock off the road): back out, then try again
    if (car.speed < 1.2 && o.throttle > 0.5) this.stuckT += dt;
    else this.stuckT = Math.max(0, this.stuckT - dt * 2);
    if (this.stuckT > 1.3) {
      this.stuckT = 0;
      this.backT = 1.1;
    }
    if (this.backT > 0) {
      this.backT -= dt;
      o.throttle = 0;
      o.brake = 1;
      o.steer = -o.steer;
      o.handbrake = false;
    }
    return o;
  }
}
