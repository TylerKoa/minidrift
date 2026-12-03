// All sound is synthesized live with WebAudio: tiny buzzy engine, tire squeal, wind, gravel,
// little UI blips, and a generative lofi radio (jazzy chords, soft drums, vinyl crackle).

import { clamp } from './noise.js?v=reverse-fix-1';

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

function noiseBuffer(ctx, seconds = 2) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

function crackleBuffer(ctx, seconds = 5) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let pop = 0;
  for (let i = 0; i < len; i++) {
    if (Math.random() < 0.00035) pop = (Math.random() < 0.5 ? -1 : 1) * (0.25 + Math.random() * 0.5);
    d[i] = (Math.random() * 2 - 1) * 0.012 + pop;
    pop *= 0.82;
  }
  return buf;
}

export class AudioSystem {
  constructor() {
    this.ctx = null;
    this.musicVol = 0.6;
    this.sfxVol = 0.8;
    this.musicOn = true;
    this.rpm = 0.2;
  }

  start() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 3;
    this.master.connect(comp).connect(ctx.destination);
    this.sfx = ctx.createGain();
    this.sfx.gain.value = this.sfxVol;
    this.sfx.connect(this.master);
    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = this.musicVol * 0.55;
    this.musicBus.connect(this.master);
    this.noise = noiseBuffer(ctx);
    this._buildEngine();
    this._buildTires();
    this._buildWeather();
    this.radio = new LofiRadio(ctx, this.musicBus, this.noise);
    if (this.musicOn) this.radio.start();
  }

  setMusicVolume(v) {
    this.musicVol = v;
    if (this.musicBus) this.musicBus.gain.setTargetAtTime(v * 0.55, this.ctx.currentTime, 0.1);
  }

  setSfxVolume(v) {
    this.sfxVol = v;
    if (this.sfx) this.sfx.gain.setTargetAtTime(v, this.ctx.currentTime, 0.1);
  }

  toggleMusic(on = !this.musicOn) {
    this.musicOn = on;
    if (!this.radio) return on;
    if (on) this.radio.start();
    else this.radio.stop();
    return on;
  }

  _loopNoise() {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    src.loopStart = Math.random();
    src.start(0, Math.random() * 1.5);
    return src;
  }

  _buildWeather() {
    const ctx = this.ctx;
    // rain: soft hiss
    const rn = this._loopNoise();
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 700;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 6500;
    const rainG = ctx.createGain();
    rainG.gain.value = 0;
    rn.connect(hp).connect(lp).connect(rainG).connect(this.sfx);
    // storm/snow wind: low whoosh with a slow swell
    const wn = this._loopNoise();
    const wlp = ctx.createBiquadFilter();
    wlp.type = 'lowpass';
    wlp.frequency.value = 380;
    wlp.Q.value = 2;
    const windG = ctx.createGain();
    windG.gain.value = 0;
    const swell = ctx.createOscillator();
    swell.frequency.value = 0.13;
    const swellG = ctx.createGain();
    swellG.gain.value = 140;
    swell.connect(swellG).connect(wlp.frequency);
    swell.start();
    wn.connect(wlp).connect(windG).connect(this.sfx);
    // wet tires: spray hiss that follows speed
    const sp = this._loopNoise();
    const sbp = ctx.createBiquadFilter();
    sbp.type = 'bandpass';
    sbp.frequency.value = 2600;
    sbp.Q.value = 0.8;
    const sprayG = ctx.createGain();
    sprayG.gain.value = 0;
    sp.connect(sbp).connect(sprayG).connect(this.sfx);
    this.wx = { rainG, windG, sprayG };
  }

  // weather sounds: v = weather values, speed in m/s
  updateWeather(v, speed) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.wx.rainG.gain.setTargetAtTime(Math.min(1.7, v.rain) * 0.05, t, 0.4);
    this.wx.windG.gain.setTargetAtTime(v.wind * 0.12 + v.snow * 0.03, t, 0.5);
    this.wx.sprayG.gain.setTargetAtTime(v.wet * clamp(speed / 25, 0, 1) * 0.05, t, 0.15);
  }

  thunder(strength = 1) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(900, t);
    lp.frequency.exponentialRampToValueAtTime(110, t + 1.2);
    const g = ctx.createGain();
    const v = 0.5 * strength;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + 0.06);
    g.gain.exponentialRampToValueAtTime(v * 0.5, t + 0.5);
    g.gain.exponentialRampToValueAtTime(v * 0.7, t + 0.9);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.6);
    src.connect(lp).connect(g).connect(this.sfx);
    src.start(t, Math.random());
    src.stop(t + 3.8);
  }

  _buildEngine() {
    const ctx = this.ctx;
    const o1 = ctx.createOscillator();
    o1.type = 'sawtooth';
    const o2 = ctx.createOscillator();
    o2.type = 'square';
    const o3 = ctx.createOscillator();
    o3.type = 'triangle';
    const g1 = ctx.createGain();
    g1.gain.value = 0.5;
    const g2 = ctx.createGain();
    g2.gain.value = 0.32;
    const g3 = ctx.createGain();
    g3.gain.value = 0.25;
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.Q.value = 3;
    filt.frequency.value = 600;
    // putt-putt amplitude wobble
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    const lfoG = ctx.createGain();
    lfoG.gain.value = 0.28;
    const am = ctx.createGain();
    am.gain.value = 0.72;
    lfo.connect(lfoG).connect(am.gain);
    const out = ctx.createGain();
    out.gain.value = 0;
    o1.connect(g1).connect(filt);
    o2.connect(g2).connect(filt);
    o3.connect(g3).connect(filt);
    filt.connect(am).connect(out).connect(this.sfx);
    for (const o of [o1, o2, o3, lfo]) o.start();
    this.eng = { o1, o2, o3, lfo, filt, out };
  }

  _buildTires() {
    const ctx = this.ctx;
    // squeal
    const sq = this._loopNoise();
    const bp1 = ctx.createBiquadFilter();
    bp1.type = 'bandpass';
    bp1.frequency.value = 1500;
    bp1.Q.value = 5;
    const bp2 = ctx.createBiquadFilter();
    bp2.type = 'bandpass';
    bp2.frequency.value = 2700;
    bp2.Q.value = 6;
    const sqG = ctx.createGain();
    sqG.gain.value = 0;
    sq.connect(bp1).connect(sqG);
    sq.connect(bp2).connect(sqG);
    sqG.connect(this.sfx);
    // gravel / grass rumble
    const gr = this._loopNoise();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 380;
    const grG = ctx.createGain();
    grG.gain.value = 0;
    gr.connect(lp).connect(grG).connect(this.sfx);
    // wind
    const wn = this._loopNoise();
    const wlp = ctx.createBiquadFilter();
    wlp.type = 'lowpass';
    wlp.frequency.value = 700;
    const wnG = ctx.createGain();
    wnG.gain.value = 0;
    wn.connect(wlp).connect(wnG).connect(this.sfx);
    this.tire = { sqG, bp1, bp2, grG, wnG, wlp };
  }

  updateCar(car, dt, active) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const speed = car.speed;
    const gears = [0, 6.5, 12, 17.5, 23, 31];
    let g = 1;
    while (g < gears.length - 1 && speed > gears[g]) g++;
    const lo = gears[g - 1];
    const hi = gears[g];
    let rpm = speed < 0.4 ? 0.16 : 0.28 + 0.72 * clamp((speed - lo) / (hi - lo), 0, 1);
    if (car.drifting) rpm += 0.18 * car.throttle;
    rpm += car.throttle * 0.06;
    rpm = clamp(rpm, 0.14, 1.12);
    this.rpm += (rpm - this.rpm) * (1 - Math.exp(-9 * dt));
    const f = 48 + this.rpm * 150;
    const e = this.eng;
    e.o1.frequency.setTargetAtTime(f, t, 0.03);
    e.o2.frequency.setTargetAtTime(f * 0.5, t, 0.03);
    e.o3.frequency.setTargetAtTime(f * 2.01, t, 0.03);
    e.lfo.frequency.setTargetAtTime(f * 0.25, t, 0.03);
    e.filt.frequency.setTargetAtTime(380 + this.rpm * 1500 + car.throttle * 700, t, 0.05);
    const vol = active ? 0.05 + car.throttle * 0.045 + this.rpm * 0.03 : 0.02;
    e.out.gain.setTargetAtTime(vol, t, 0.08);

    const ang = Math.abs(car.driftAngle);
    let squeal = 0;
    if (car.drifting && !car.offroad) squeal = clamp((ang - 0.08) * 1.6, 0, 1) * clamp(speed / 14, 0, 1);
    if (car.braking && speed > 10 && !car.offroad) squeal = Math.max(squeal, 0.25);
    if (car.airborne) squeal = 0;
    const tr = this.tire;
    tr.sqG.gain.setTargetAtTime(squeal * 0.075, t, 0.05);
    tr.bp1.frequency.setTargetAtTime(1300 + ang * 500 + speed * 10, t, 0.1);
    tr.grG.gain.setTargetAtTime(car.offroad ? clamp(speed / 18, 0, 1) * 0.22 : 0, t, 0.08);
    tr.wnG.gain.setTargetAtTime(clamp((speed - 4) / 26, 0, 1) ** 2 * 0.06, t, 0.2);
    tr.wlp.frequency.setTargetAtTime(400 + speed * 30, t, 0.2);
  }

  _blip(freq, dur, type = 'sine', vol = 0.15, slideTo = null, delay = 0) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.sfx);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  _noiseHit(freq, q, dur, vol, type = 'bandpass') {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.sfx);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  bonk(strength) {
    const s = clamp(strength / 10, 0.2, 1);
    this._blip(150, 0.22, 'sine', 0.35 * s, 60);
    this._noiseHit(500, 1, 0.12, 0.25 * s);
  }

  tok() {
    this._blip(620 + Math.random() * 120, 0.09, 'triangle', 0.16, 300);
    this._noiseHit(2400, 2, 0.05, 0.08);
  }

  chime(level = 1) {
    const base = [72, 76, 79, 84];
    const n = Math.min(base.length, 2 + level);
    for (let i = 0; i < n; i++) this._blip(mtof(base[i]), 0.5, 'sine', 0.09, null, i * 0.07);
    this._blip(mtof(base[n - 1] + 12), 0.7, 'triangle', 0.03, null, n * 0.07);
  }

  combo(mult) {
    this._blip(mtof(67 + mult * 2), 0.14, 'triangle', 0.07);
  }

  oops() {
    this._blip(mtof(64), 0.18, 'triangle', 0.08, null, 0);
    this._blip(mtof(60), 0.3, 'triangle', 0.08, null, 0.12);
  }

  click() {
    this._blip(880, 0.05, 'sine', 0.06);
  }

  // ---- kart bits ----------------------------------------------------------------------

  // turbo whoosh: a filtered noise sweep plus a rising tone; bigger levels, bigger whoosh
  boost(level = 1, vol = 1) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const dur = 0.45 + level * 0.15;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 1.2;
    f.frequency.setValueAtTime(500, t);
    f.frequency.exponentialRampToValueAtTime(2600 + level * 600, t + dur * 0.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.32 * vol, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.sfx);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
    this._blip(180 + level * 40, dur * 0.8, 'sawtooth', 0.05 * vol, 520 + level * 120);
  }

  // drift charge level reached: little rising sparkle
  charge(level) {
    const base = [0, 76, 81, 86][level] || 76;
    this._blip(mtof(base), 0.12, 'triangle', 0.06);
    this._blip(mtof(base + 7), 0.14, 'triangle', 0.04, null, 0.05);
  }

  trick() {
    this._blip(mtof(79), 0.1, 'square', 0.04);
    this._blip(mtof(84), 0.16, 'triangle', 0.07, null, 0.06);
    this._noiseHit(3200, 1.5, 0.15, 0.05);
  }

  land() {
    this._blip(110, 0.16, 'sine', 0.22, 60);
    this._noiseHit(700, 0.8, 0.1, 0.12);
  }

  countBeep(go = false) {
    if (go) {
      this._blip(mtof(84), 0.5, 'square', 0.07);
      this._blip(mtof(91), 0.5, 'triangle', 0.06);
    } else this._blip(mtof(72), 0.22, 'square', 0.06);
  }

  lap(final = false) {
    const notes = final ? [72, 76, 79, 84, 88] : [76, 79, 84];
    notes.forEach((n, i) => this._blip(mtof(n), 0.3, 'triangle', 0.07, null, i * 0.08));
  }

  finish(place) {
    const good = place <= 3;
    const notes = good ? [72, 76, 79, 84, 79, 84, 88] : [72, 71, 69, 67];
    notes.forEach((n, i) => this._blip(mtof(n), good ? 0.32 : 0.4, 'triangle', 0.08, null, i * (good ? 0.11 : 0.18)));
  }
}

// ------------------------------------------------------------------------------------------

const PROGS = [
  [
    { bass: 46, notes: [57, 62, 65, 69, 72] }, // Bbmaj9
    { bass: 45, notes: [55, 60, 64, 67] }, // Am7
    { bass: 43, notes: [58, 62, 65, 69] }, // Gm9
    { bass: 48, notes: [58, 62, 64, 69] }, // C13
  ],
  [
    { bass: 41, notes: [57, 60, 64, 67] }, // Fmaj9
    { bass: 38, notes: [53, 57, 60, 64] }, // Dm9
    { bass: 43, notes: [58, 62, 65, 69] }, // Gm9
    { bass: 48, notes: [58, 62, 64, 67, 69] }, // C9sus
  ],
];
const PENTA = [65, 67, 69, 72, 74, 77, 79, 81];

class LofiRadio {
  constructor(ctx, out, noise) {
    this.ctx = ctx;
    this.noise = noise;
    this.bus = ctx.createGain();
    this.bus.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3200;
    this.bus.connect(lp).connect(out);
    this.keysBus = ctx.createGain();
    this.keysBus.gain.value = 0.5;
    const klp = ctx.createBiquadFilter();
    klp.type = 'lowpass';
    klp.frequency.value = 2100;
    this.keysBus.connect(klp).connect(this.bus);
    // tape wobble
    this.wow = ctx.createOscillator();
    this.wow.frequency.value = 0.35;
    this.wowG = ctx.createGain();
    this.wowG.gain.value = 9;
    this.wow.connect(this.wowG);
    this.wow.start();
    // melody echo
    this.delay = ctx.createDelay(2);
    this.fb = ctx.createGain();
    this.fb.gain.value = 0.38;
    const dlp = ctx.createBiquadFilter();
    dlp.type = 'lowpass';
    dlp.frequency.value = 1700;
    this.delay.connect(dlp).connect(this.fb).connect(this.delay);
    dlp.connect(this.bus);
    this.melBus = ctx.createGain();
    this.melBus.gain.value = 1;
    this.melBus.connect(this.bus);
    this.melBus.connect(this.delay);
    // crackle
    const cr = ctx.createBufferSource();
    cr.buffer = crackleBuffer(ctx);
    cr.loop = true;
    const crG = ctx.createGain();
    crG.gain.value = 0.22;
    const crF = ctx.createBiquadFilter();
    crF.type = 'highpass';
    crF.frequency.value = 900;
    cr.connect(crF).connect(crG).connect(this.bus);
    cr.start();

    this.bpm = 74;
    this.swing = 0.6;
    this.step = 0;
    this.playing = false;
    this.timer = null;
    this.delay.delayTime.value = (60 / this.bpm) * 0.75;
  }

  start() {
    if (this.playing) return;
    this.playing = true;
    const t = this.ctx.currentTime;
    this.bus.gain.cancelScheduledValues(t);
    this.bus.gain.setTargetAtTime(1, t, 0.6);
    this.nextTime = t + 0.15;
    this.timer = setInterval(() => this._schedule(), 40);
  }

  stop() {
    if (!this.playing) return;
    this.playing = false;
    clearInterval(this.timer);
    const t = this.ctx.currentTime;
    this.bus.gain.cancelScheduledValues(t);
    this.bus.gain.setTargetAtTime(0, t, 0.25);
  }

  _schedule() {
    const now = this.ctx.currentTime;
    if (this.nextTime < now - 0.2) this.nextTime = now + 0.05;
    while (this.nextTime < now + 0.3) {
      this._play(this.step, this.nextTime);
      const beat = 60 / this.bpm;
      this.nextTime += this.step % 2 === 0 ? beat * this.swing : beat * (1 - this.swing);
      this.step++;
    }
  }

  _play(s, t) {
    const bar = Math.floor(s / 8);
    const pos = s % 8;
    const prog = PROGS[Math.floor(bar / 8) % PROGS.length];
    const chord = prog[bar % prog.length];
    const beat = 60 / this.bpm;
    const R = Math.random;

    if (pos === 0) {
      chord.notes.forEach((n, i) => this._key(n, t + i * 0.018 + R() * 0.01, 0.07 + R() * 0.03, beat * 3.6));
      this._bass(chord.bass, t, beat * 1.7);
    }
    if (pos === 3 && R() < 0.55) chord.notes.slice(1).forEach((n, i) => this._key(n, t + i * 0.012, 0.035 + R() * 0.02, beat * 1.2));
    if (pos === 4 && R() < 0.7) this._bass(chord.bass + (R() < 0.5 ? 7 : 12), t, beat * 1.2);
    if (pos === 6 && R() < 0.3) this._bass(chord.bass + 10, t, beat * 0.6);

    // drums (boom bap)
    if (pos === 0 || (pos === 5 && R() < 0.75) || (pos === 3 && R() < 0.15)) this._kick(t, pos === 0 ? 1 : 0.75);
    if (pos === 2 || pos === 6) this._snare(t);
    this._hat(t, pos % 2 === 0 ? 0.9 : 0.5 + R() * 0.3);

    // little pentatonic noodles
    if (bar % 4 >= 2 && R() < 0.24) {
      const n = PENTA[Math.floor(R() * PENTA.length)];
      this._mel(n, t, beat * (R() < 0.5 ? 0.5 : 1));
    }
  }

  _key(m, t, vel, dur) {
    const ctx = this.ctx;
    const f = mtof(m);
    const o1 = ctx.createOscillator();
    o1.type = 'sine';
    o1.frequency.value = f;
    const o2 = ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.value = f * 2;
    const o3 = ctx.createOscillator();
    o3.type = 'triangle';
    o3.frequency.value = f;
    this.wowG.connect(o1.detune);
    this.wowG.connect(o2.detune);
    this.wowG.connect(o3.detune);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vel, t + 0.012);
    g.gain.exponentialRampToValueAtTime(vel * 0.35, t + 0.6);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0.5, t);
    g2.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    const g3 = ctx.createGain();
    g3.gain.value = 0.18;
    o1.connect(g);
    o2.connect(g2).connect(g);
    o3.connect(g3).connect(g);
    g.connect(this.keysBus);
    for (const o of [o1, o2, o3]) {
      o.start(t);
      o.stop(t + dur + 0.05);
    }
    o3.onended = () => {
      try {
        this.wowG.disconnect(o1.detune);
        this.wowG.disconnect(o2.detune);
        this.wowG.disconnect(o3.detune);
      } catch (e) {
        /* already gone */
      }
    };
  }

  _bass(m, t, dur) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = mtof(m);
    const o2 = ctx.createOscillator();
    o2.type = 'triangle';
    o2.frequency.value = mtof(m);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.2, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.1, t + dur * 0.6);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const g2 = ctx.createGain();
    g2.gain.value = 0.25;
    o.connect(g);
    o2.connect(g2).connect(g);
    g.connect(this.bus);
    o.start(t);
    o2.start(t);
    o.stop(t + dur + 0.05);
    o2.stop(t + dur + 0.05);
  }

  _kick(t, v) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(115, t);
    o.frequency.exponentialRampToValueAtTime(44, t + 0.13);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.42 * v, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.38);
    o.connect(g).connect(this.bus);
    o.start(t);
    o.stop(t + 0.42);
  }

  _snare(t) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 1900;
    f.Q.value = 0.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.16, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    src.connect(f).connect(g).connect(this.bus);
    src.start(t, Math.random());
    src.stop(t + 0.25);
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(200, t);
    o.frequency.exponentialRampToValueAtTime(140, t + 0.08);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.08, t);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
    o.connect(og).connect(this.bus);
    o.start(t);
    o.stop(t + 0.12);
  }

  _hat(t, v) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 7200;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.045 * v, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
    src.connect(f).connect(g).connect(this.bus);
    src.start(t, Math.random());
    src.stop(t + 0.06);
  }

  _mel(m, t, dur) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = mtof(m);
    this.wowG.connect(o.detune);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.045, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.4);
    o.connect(g).connect(this.melBus);
    o.start(t);
    o.stop(t + dur + 0.45);
    o.onended = () => {
      try {
        this.wowG.disconnect(o.detune);
      } catch (e) {
        /* gone */
      }
    };
  }
}
