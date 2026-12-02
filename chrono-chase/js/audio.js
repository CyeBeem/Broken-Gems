/* All sound is synthesised here -- no samples, so nothing generic and
   nothing borrowed.

   The engine is a little model of a turbo inline-four: rpm comes from road
   speed through a six-speed box, gear changes cut the throttle and dump the
   wastegate, lifting off makes it burble. Sirens get doppler and panning.
   The time-stop is its own piece: a reversed swell, a heavy hit, a metal
   ring, the ticking of stopped time, and a sigh as it lets go. */

import { clamp, lerp, smooth } from "./util.js";

const GEARS = [14, 24, 33, 41, 48, 56];      // m/s at the redline in each gear

export class Audio {
  constructor() {
    this.ok = false;
    this.vol = { master: 0.8, music: 0.55, sfx: 0.9 };
    try { Object.assign(this.vol, JSON.parse(localStorage.getItem("cc.vol") || "{}")); } catch (e) {}
    this.muted = false;
    this.gear = 1; this.rpm = 900; this.shiftCut = 0; this.boostP = 0; this.lastThrottle = 0;
    this.listener = { x: 0, z: 0, yaw: 0 };
  }

  /* Must be called from a user gesture. */
  start() {
    if (this.ok) { this.ctx.resume(); return; }
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return;
    const ctx = this.ctx = new C({ latencyHint: "interactive" });
    this.master = ctx.createGain();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2;
    this.master.connect(comp).connect(ctx.destination);
    this.sfx = ctx.createGain(); this.sfx.connect(this.master);
    this.musicBus = ctx.createGain(); this.musicBus.connect(this.master);
    // shared reverb: a long dark hall for the city canyons
    this.verb = ctx.createConvolver(); this.verb.buffer = this.impulse(2.6, 2.2);
    this.verbSend = ctx.createGain(); this.verbSend.gain.value = 0.35;
    this.verbSend.connect(this.verb).connect(this.master);
    this.noiseBuf = this.makeNoise(2);
    this.applyVolume();
    this.buildEngine();
    this.buildLoops();
    this.sirens = [0, 1, 2].map(() => this.buildSiren());
    this.ok = true;
  }
  applyVolume() {
    if (!this.master) return;
    const m = this.muted ? 0 : this.vol.master;
    this.master.gain.setTargetAtTime(m, this.ctx.currentTime, 0.05);
    this.sfx.gain.value = this.vol.sfx;
    this.musicBus.gain.value = this.vol.music;
    try { localStorage.setItem("cc.vol", JSON.stringify(this.vol)); } catch (e) {}
  }
  toggleMute() { this.muted = !this.muted; this.applyVolume(); return this.muted; }

  makeNoise(sec) {
    const b = this.ctx.createBuffer(1, this.ctx.sampleRate * sec, this.ctx.sampleRate), d = b.getChannelData(0);
    for (let k = 0; k < d.length; k++) d[k] = Math.random() * 2 - 1;
    return b;
  }
  impulse(sec, decay) {
    const n = this.ctx.sampleRate * sec, b = this.ctx.createBuffer(2, n, this.ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let k = 0; k < n; k++) d[k] = (Math.random() * 2 - 1) * Math.pow(1 - k / n, decay) * (k < 200 ? k / 200 : 1); }
    return b;
  }
  noise(loop = true) { const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf; s.loop = loop; return s; }
  shaper(amount) {
    const ws = this.ctx.createWaveShaper(), n = 1024, c = new Float32Array(n);
    for (let k = 0; k < n; k++) { const x = k / n * 2 - 1; c[k] = Math.tanh(x * amount) / Math.tanh(amount); }
    ws.curve = c; ws.oversample = "2x"; return ws;
  }

  // ── engine ────────────────────────────────────────────────────────────────
  /* The engine is not an oscillator. It is one recorded-style cycle of an
     inline-four -- eight firing pulses, each a short burst of combustion
     noise ringing through the exhaust -- looped and played faster as the
     revs rise. Slight jitter in every pulse keeps it from sounding clean. */
  engineCycle() {
    const c = this.ctx, sr = c.sampleRate, fire = 40, n = 8, len = Math.round(sr * n / fire);
    const b = c.createBuffer(1, len, sr), d = b.getChannelData(0);
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let k = 0; k < n; k++) {
      const t0 = Math.round((k / fire + (rnd() - 0.5) * 0.0016) * sr), amp = 0.75 + rnd() * 0.35;
      const ring = 95 + rnd() * 30, body = 48 + rnd() * 8;
      for (let i = 0; i < sr * 0.045; i++) {
        const t = i / sr, idx = (t0 + i) % len;
        const crack = (rnd() * 2 - 1) * Math.exp(-t / 0.0025);                 // the bang
        const pipe = Math.sin(2 * Math.PI * ring * t + rnd() * 0.3) * Math.exp(-t / 0.009);   // exhaust ring
        const thump = Math.sin(2 * Math.PI * body * t) * Math.exp(-t / 0.016);
        const hiss = (rnd() * 2 - 1) * Math.exp(-t / 0.012) * 0.35;
        d[idx] += amp * (crack * 0.55 + pipe * 0.45 + thump * 0.7 + hiss);
      }
    }
    let peak = 0; for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(d[i]));
    for (let i = 0; i < len; i++) d[i] /= peak;
    return b;
  }
  buildEngine() {
    const c = this.ctx;
    const e = this.eng = {};
    e.out = c.createGain(); e.out.gain.value = 0; e.out.connect(this.sfx);
    e.lp = c.createBiquadFilter(); e.lp.type = "lowpass"; e.lp.Q.value = 0.8;
    e.drive = this.shaper(1.8);
    e.drive.connect(e.lp).connect(e.out);
    e.buf = this.engineCycle();
    // main voice, and the same cycle an octave down for the exhaust boom
    e.src = c.createBufferSource(); e.src.buffer = e.buf; e.src.loop = true;
    e.sub = c.createBufferSource(); e.sub.buffer = e.buf; e.sub.loop = true;
    const subLp = c.createBiquadFilter(); subLp.type = "lowpass"; subLp.frequency.value = 160;
    e.subG = c.createGain(); e.subG.gain.value = 0.6;
    e.src.connect(e.drive);
    e.sub.connect(subLp).connect(e.subG).connect(e.out);
    // intake roar under load
    e.n = this.noise(); e.nbp = c.createBiquadFilter(); e.nbp.type = "bandpass"; e.nbp.Q.value = 0.7;
    e.ng = c.createGain(); e.ng.gain.value = 0;
    e.n.connect(e.nbp).connect(e.ng).connect(e.out);
    // turbo: a breathy whoosh that rises, not a whistle
    e.tn = this.noise(); e.tbp = c.createBiquadFilter(); e.tbp.type = "bandpass"; e.tbp.Q.value = 4;
    e.tg = c.createGain(); e.tg.gain.value = 0;
    e.tn.connect(e.tbp).connect(e.tg).connect(this.sfx);
    e.src.start(); e.sub.start(0, 0.013); e.n.start(); e.tn.start();
  }

  buildLoops() {
    const c = this.ctx, mk = (type, f, q) => { const s = this.noise(), b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; const g = c.createGain(); g.gain.value = 0; s.connect(b).connect(g).connect(this.sfx); s.start(); return { s, b, g }; };
    this.tyre = mk("bandpass", 1100, 2.2);
    this.tyreLfo = c.createOscillator(); this.tyreLfo.frequency.value = 7; const lg = c.createGain(); lg.gain.value = 180;
    this.tyreLfo.connect(lg).connect(this.tyre.b.frequency); this.tyreLfo.start();
    this.wind = mk("lowpass", 500, 0.5);
    this.rocket = mk("lowpass", 600, 0.8);
    this.rocketRumble = c.createOscillator(); this.rocketRumble.frequency.value = 42; this.rrg = c.createGain(); this.rrg.gain.value = 0;
    this.rocketRumble.connect(this.rrg).connect(this.sfx); this.rocketRumble.start();
    this.hum = c.createOscillator(); this.hum.type = "sawtooth"; this.hum.frequency.value = 118;
    this.humF = c.createBiquadFilter(); this.humF.type = "bandpass"; this.humF.frequency.value = 900; this.humF.Q.value = 3;
    this.humG = c.createGain(); this.humG.gain.value = 0;
    this.hum.connect(this.humF).connect(this.humG).connect(this.sfx); this.hum.start();
    this.heli = mk("lowpass", 260, 0.7);
    this.heliLfo = c.createOscillator(); this.heliLfo.frequency.value = 15; this.heliLfoG = c.createGain(); this.heliLfoG.gain.value = 0;
    this.heliLfo.connect(this.heliLfoG).connect(this.heli.g.gain); this.heliLfo.start();
  }

  /* Per frame. car: { speed, throttle, drift, air, boost, rocket, onGround } */
  update(dt, car, world) {
    if (!this.ok) return;
    const t = this.ctx.currentTime, e = this.eng;
    const v = Math.max(0, car.speed);
    // ── gearbox ──
    const top = GEARS[this.gear - 1], bottom = this.gear > 1 ? GEARS[this.gear - 2] : 0;
    let frac = (v - bottom * 0.55) / (top - bottom * 0.55);
    if (this.gear === 1) frac = v / top;
    let rpm = 1000 + clamp(frac, 0, 1.18) * 6800;
    if (car.onGround === false || car.drift > 0.5) rpm += car.throttle * 900;          // wheelspin flare
    if (this.gear < 6 && rpm > 7500 && car.throttle > 0.1) { this.gear++; this.shiftCut = 0.12; this.blowOff(0.5); }
    else if (this.gear > 1 && rpm < 3600) this.gear--;
    if (v < 1) this.gear = 1;
    this.shiftCut = Math.max(0, this.shiftCut - dt);
    const thr = this.shiftCut > 0 ? 0.15 : car.throttle;
    this.rpm += (rpm - this.rpm) * Math.min(1, dt * (this.shiftCut > 0 ? 22 : 9));
    const rate = this.rpm / 1200;
    e.src.playbackRate.setTargetAtTime(rate, t, 0.02);
    e.sub.playbackRate.setTargetAtTime(rate * 0.5, t, 0.02);
    e.lp.frequency.setTargetAtTime(380 + this.rpm * 0.32 + thr * 1800, t, 0.03);
    e.out.gain.setTargetAtTime(0.3 + thr * 0.3 + this.rpm / 8000 * 0.15, t, 0.04);
    e.subG.gain.setTargetAtTime(0.5 + thr * 0.4, t, 0.05);
    e.nbp.frequency.setTargetAtTime(600 + this.rpm * 0.25, t, 0.05);
    e.ng.gain.setTargetAtTime(thr * 0.06 + 0.01, t, 0.05);
    // turbo: spool on throttle, blow off when you lift
    this.boostP += ((thr > 0.5 && this.rpm > 3500 ? 1 : 0) - this.boostP) * Math.min(1, dt * (thr > 0.5 ? 1.4 : 5));
    e.tbp.frequency.setTargetAtTime(1200 + this.boostP * 2600, t, 0.05);
    e.tg.gain.setTargetAtTime(this.boostP * 0.035, t, 0.05);
    if (this.lastThrottle > 0.5 && car.throttle < 0.2 && this.boostP > 0.5) this.blowOff(this.boostP);
    // overrun crackle
    if (car.throttle < 0.1 && this.rpm > 3800 && Math.random() < dt * 9) this.pop();
    this.lastThrottle = car.throttle;

    const ss = smooth(6, 30, v);
    this.tyre.g.gain.setTargetAtTime(car.onGround ? car.drift * ss * 0.2 : 0, t, 0.05);
    this.tyre.b.frequency.setTargetAtTime(1300 + car.drift * 500, t, 0.1);
    this.wind.g.gain.setTargetAtTime(Math.pow(v / 60, 2) * 0.22 + (car.onGround ? 0 : 0.05), t, 0.1);
    this.wind.b.frequency.setTargetAtTime(300 + v * 12, t, 0.1);
    this.rocket.g.gain.setTargetAtTime(car.rocket * 0.5, t, 0.04);
    this.rocket.b.frequency.setTargetAtTime(300 + car.rocket * 1500, t, 0.04);
    this.rrg.gain.setTargetAtTime(car.rocket * 0.3, t, 0.05);
    this.humG.gain.setTargetAtTime(0, t, 0.04);
    if (car.boost && Math.random() < dt * 40) this.crackle(0.07);

    // helicopter rotor thump: nearest one
    const hv = world.heli ? clamp(1 - world.heli / 120, 0, 1) : 0;
    this.heli.g.gain.setTargetAtTime(hv * 0.18, t, 0.2);
    this.heliLfoG.gain.setTargetAtTime(hv * 0.16, t, 0.2);
    this.updateSirens(world.sirens || []);
  }

  blowOff(amount) {
    const c = this.ctx, t = c.currentTime, s = this.noise(false), b = c.createBiquadFilter(), g = c.createGain();
    b.type = "bandpass"; b.frequency.setValueAtTime(3200, t); b.frequency.exponentialRampToValueAtTime(1400, t + 0.3); b.Q.value = 1.2;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.16 * amount + 0.02, t + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.38);
    s.connect(b).connect(g).connect(this.sfx); s.start(t, Math.random()); s.stop(t + 0.4);
  }
  pop() {
    const c = this.ctx, t = c.currentTime, s = this.noise(false), b = c.createBiquadFilter(), g = c.createGain();
    b.type = "lowpass"; b.frequency.value = 900 + Math.random() * 800;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12 + Math.random() * 0.08, t + 0.003); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
    s.connect(b).connect(g).connect(this.sfx); s.start(t, Math.random()); s.stop(t + 0.08);
  }
  crackle(amt) {
    const c = this.ctx, t = c.currentTime, s = this.noise(false), b = c.createBiquadFilter(), g = c.createGain();
    b.type = "highpass"; b.frequency.value = 2500 + Math.random() * 3000;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(amt + Math.random() * amt, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.03 + Math.random() * 0.04);
    s.connect(b).connect(g).connect(this.sfx); s.start(t, Math.random()); s.stop(t + 0.1);
  }

  // ── positional helper ─────────────────────────────────────────────────────
  setListener(x, z, yaw) { this.listener = { x, z, yaw }; }
  spatial(x, z, ref = 25) {
    const L = this.listener, dx = x - L.x, dz = z - L.z, d = Math.hypot(dx, dz);
    const ang = Math.atan2(dx, dz) - L.yaw;
    return { gain: 1 / (1 + Math.max(0, d - 4) / ref), pan: clamp(-Math.sin(ang), -1, 1) * 0.85, d };
  }
  out(x, z, ref) {
    const c = this.ctx, g = c.createGain(), p = c.createStereoPanner ? c.createStereoPanner() : null;
    if (x !== undefined) { const s = this.spatial(x, z, ref); g.gain.value = s.gain; if (p) p.pan.value = s.pan; }
    if (p) { g.connect(p).connect(this.sfx); p.connect(this.verbSend); } else { g.connect(this.sfx); g.connect(this.verbSend); }
    return g;
  }

  // ── one-shots ─────────────────────────────────────────────────────────────
  /* A short burst of noise through a narrow band: metal, glass, impacts --
     ringing without any pure tone in it. */
  ring(o, at, f, q, peak, dur) {
    const c = this.ctx, s = this.noise(false), b = c.createBiquadFilter(), g = c.createGain();
    b.type = "bandpass"; b.frequency.value = f; b.Q.value = q;
    g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(peak, at + 0.003); g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    s.connect(b).connect(g).connect(o); s.start(at, Math.random()); s.stop(at + dur + 0.02);
  }
  crash(intensity, x, z) {
    if (!this.ok) return;
    const c = this.ctx, t = c.currentTime, o = this.out(x, z, 30);
    const k = clamp(intensity, 0.1, 1.5);
    // the body hit: low, short, felt more than heard
    const th = this.noise(false), tl = c.createBiquadFilter(), tg = c.createGain();
    tl.type = "lowpass"; tl.frequency.setValueAtTime(320, t); tl.frequency.exponentialRampToValueAtTime(80, t + 0.25);
    tg.gain.setValueAtTime(0.0001, t); tg.gain.exponentialRampToValueAtTime(1.2 * k, t + 0.006); tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    th.connect(tl).connect(tg).connect(o); th.start(t, Math.random()); th.stop(t + 0.4);
    // crunch of panels
    const n = this.noise(false), b = c.createBiquadFilter(), ng = c.createGain();
    b.type = "bandpass"; b.frequency.value = 1400 + Math.random() * 600; b.Q.value = 0.6;
    ng.gain.setValueAtTime(0.0001, t); ng.gain.exponentialRampToValueAtTime(0.45 * k, t + 0.004); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    n.connect(b).connect(ng).connect(o); n.start(t, Math.random()); n.stop(t + 0.25);
    // sheet metal settling: a few narrow noisy rings, staggered
    for (const [f, d] of [[420, 0.35], [980, 0.25], [2300, 0.18]]) this.ring(o, t + Math.random() * 0.03, f * (0.9 + Math.random() * 0.2), 14, 0.08 * k, d);
    if (k > 0.6) for (let i = 0; i < 4; i++) this.ring(o, t + 0.05 + Math.random() * 0.25, 2500 + Math.random() * 3000, 8, 0.03 * k, 0.06);   // debris ticks
  }

  smash(kind, x, z) {
    if (!this.ok) return;
    const c = this.ctx, t = c.currentTime, o = this.out(x, z, 20);
    const metal = /sign|light|lamp|meter|pole|hydrant|bollard|mailbox|box/.test(kind);
    const n = this.noise(false), b = c.createBiquadFilter(), g = c.createGain();
    b.type = "lowpass"; b.frequency.value = metal ? 3000 : 1400;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.45, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    n.connect(b).connect(g).connect(o); n.start(t, Math.random()); n.stop(t + 0.2);
    if (metal) { this.ring(o, t, 600 + Math.random() * 300, 18, 0.12, 0.45); this.ring(o, t + 0.01, 1700 + Math.random() * 500, 16, 0.06, 0.3); }
    if (/glass|booth|stop|vending/.test(kind)) this.glass(o, t);
    // it lands a moment later
    this.ring(o, t + 0.35 + Math.random() * 0.2, 300, 3, 0.15, 0.12);
  }

  glass(o, t) {
    for (let k = 0; k < 9; k++) this.ring(o, t + Math.random() * 0.18, 3000 + Math.random() * 5000, 10, 0.05, 0.05 + Math.random() * 0.08);
  }

  explode(x, z, size = 1) {
    if (!this.ok) return;
    const c = this.ctx, t = c.currentTime, o = this.out(x, z, 60);
    const n = this.noise(false), b = c.createBiquadFilter(), g = c.createGain();
    b.type = "lowpass"; b.frequency.setValueAtTime(5000, t); b.frequency.exponentialRampToValueAtTime(160, t + 1.4);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.9 * size, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.8);
    n.connect(b).connect(g).connect(o); n.start(t, Math.random()); n.stop(t + 1.9);
    const s = c.createOscillator(), sg = c.createGain();
    s.frequency.setValueAtTime(90, t); s.frequency.exponentialRampToValueAtTime(28, t + 0.8);
    sg.gain.setValueAtTime(0.0001, t); sg.gain.exponentialRampToValueAtTime(1.0 * size, t + 0.01); sg.gain.exponentialRampToValueAtTime(0.0001, t + 1.0);
    s.connect(sg).connect(o); s.start(t); s.stop(t + 1.05);
  }
  cannon(x, z, big) {
    if (!this.ok) return;
    const c = this.ctx, t = c.currentTime, o = this.out(x, z, 50);
    const n = this.noise(false), b = c.createBiquadFilter(), g = c.createGain();
    b.type = "lowpass"; b.frequency.value = big ? 900 : 1800;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(big ? 0.8 : 0.4, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + (big ? 0.9 : 0.35));
    n.connect(b).connect(g).connect(o); n.start(t, Math.random()); n.stop(t + 1);
  }
  zap() {
    if (!this.ok) return;
    const c = this.ctx, t = c.currentTime, o = this.out();
    // an arc: a dense crackle with a snap at the front
    this.ring(o, t, 4200, 1.5, 0.35, 0.03);
    for (let k = 0; k < 10; k++) this.ring(o, t + Math.random() * 0.16, 1800 + Math.random() * 5000, 2, 0.08 + Math.random() * 0.06, 0.012 + Math.random() * 0.02);
    const th = this.noise(false), tl = c.createBiquadFilter(), tg = c.createGain();
    tl.type = "lowpass"; tl.frequency.value = 250;
    tg.gain.setValueAtTime(0.0001, t); tg.gain.exponentialRampToValueAtTime(0.4, t + 0.005); tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    th.connect(tl).connect(tg).connect(o); th.start(t, Math.random()); th.stop(t + 0.15);
  }

  whoosh(x, z, amt = 1) {
    if (!this.ok) return;
    const c = this.ctx, t = c.currentTime, o = this.out(x, z, 12);
    const n = this.noise(false), b = c.createBiquadFilter(), g = c.createGain();
    b.type = "bandpass"; b.Q.value = 1.5; b.frequency.setValueAtTime(400, t); b.frequency.exponentialRampToValueAtTime(2200, t + 0.15); b.frequency.exponentialRampToValueAtTime(500, t + 0.4);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.4 * amt, t + 0.12); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    n.connect(b).connect(g).connect(o); n.start(t, Math.random()); n.stop(t + 0.5);
  }

  /* Stopped time. rewind = the tape-run-backwards version. */
  /* Stopped time: an inhaled swell of air, a deep hit that blooms into a
     huge room, a bell-like shimmer made of noise, the clock ticking, and the
     air rushing back. Rewind runs the swell backwards and adds tape flutter. */
  timeStop(rewind, freeze = 0.42, instant = false) {
    if (!this.ok) return;
    const c = this.ctx, t = c.currentTime, o = this.out();
    const send = c.createGain(); send.gain.value = 1.2; send.connect(this.verbSend);
    const hit = t + (instant ? 0 : 0.22);
    if (instant) freeze = 0.16;
    if (!instant) {
      const n = this.noise(false), b = c.createBiquadFilter(), g = c.createGain();
      b.type = "bandpass"; b.Q.value = 0.8;
      b.frequency.setValueAtTime(rewind ? 3000 : 300, t); b.frequency.exponentialRampToValueAtTime(rewind ? 400 : 4000, hit);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5, hit - 0.01); g.gain.exponentialRampToValueAtTime(0.0001, hit + 0.02);
      n.connect(b).connect(g).connect(o); n.start(t, Math.random()); n.stop(hit + 0.05);
    }
    // the hit: a heavy low thud (filtered noise, pitched down), into the hall
    const th = this.noise(false), tl = c.createBiquadFilter(), tg = c.createGain();
    tl.type = "lowpass"; tl.Q.value = 3; tl.frequency.setValueAtTime(220, hit); tl.frequency.exponentialRampToValueAtTime(45, hit + 0.7);
    tg.gain.setValueAtTime(0.0001, hit); tg.gain.exponentialRampToValueAtTime(instant ? 1.0 : 1.4, hit + 0.006); tg.gain.exponentialRampToValueAtTime(0.0001, hit + (instant ? 0.5 : 1.1));
    th.connect(tl).connect(tg); tg.connect(o); tg.connect(send); th.start(hit, Math.random()); th.stop(hit + 1.2);
    // shimmer: narrow bands of noise, like a struck plate heard far away
    const base = rewind ? 520 : 410;
    for (const [r, d, a] of [[1, 1.6, 0.1], [2.7, 1.1, 0.06], [5.1, 0.8, 0.04], [8.3, 0.5, 0.03]])
      { const g = c.createGain(); g.connect(o); g.connect(send); this.ring(g, hit, base * r, 40, a * (instant ? 0.6 : 1), d * (instant ? 0.5 : 1)); }
    // the stopped clock
    for (let k = 0; k < (instant ? 0 : 3); k++) this.ring(o, hit + 0.09 + k * (freeze / 3.2), k % 2 ? 3200 : 2600, 8, 0.3, 0.04);
    if (rewind) for (let k = 0; k < 6; k++) this.ring(o, hit + k * 0.06, 700 + k * 180, 3, 0.05, 0.08);   // tape flutter
    // time lets go
    const end = hit + freeze, w = this.noise(false), wf = c.createBiquadFilter(), wg = c.createGain();
    wf.type = "bandpass"; wf.Q.value = 1.1; wf.frequency.setValueAtTime(rewind ? 600 : 4200, end); wf.frequency.exponentialRampToValueAtTime(rewind ? 3600 : 320, end + 0.38);
    wg.gain.setValueAtTime(0.0001, end); wg.gain.exponentialRampToValueAtTime(0.4, end + 0.06); wg.gain.exponentialRampToValueAtTime(0.0001, end + 0.42);
    w.connect(wf).connect(wg).connect(o); w.start(end, Math.random()); w.stop(end + 0.45);
  }

  ui(kind) {
    if (!this.ok) return;
    const c = this.ctx, t = c.currentTime, o = this.out();
    const seq = { click: [[880, 0.04]], back: [[520, 0.05]], denied: [[180, 0.08], [150, 0.1]], count: [[660, 0.12]], go: [[990, 0.25]] }[kind] || [[700, 0.05]];
    let at = t;
    for (const [f, d] of seq) {
      const m = c.createOscillator(), g = c.createGain(); m.type = "square"; m.frequency.value = f;
      const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 2400;
      g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.08, at + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, at + d);
      m.connect(lp).connect(g).connect(o); m.start(at); m.stop(at + d + 0.02); at += d * 0.9;
    }
  }
  chime(kind) {
    if (!this.ok) return;
    const c = this.ctx, t = c.currentTime, o = this.out();
    const notes = kind === "mission" ? [587.3, 880, 1174.7, 1760] : kind === "star" ? [220, 277.2, 329.6] : [740, 988];
    notes.forEach((f, k) => {
      const at = t + (kind === "star" ? 0 : k * 0.07);
      const m = c.createOscillator(), m2 = c.createOscillator(), g = c.createGain(), lp = c.createBiquadFilter();
      m.type = kind === "star" ? "sawtooth" : "triangle"; m2.type = "sine"; m.frequency.value = f; m2.frequency.value = f * 2.003;
      lp.type = "lowpass"; lp.frequency.value = kind === "star" ? 1400 : 5000;
      g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(kind === "star" ? 0.09 : 0.07, at + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, at + (kind === "star" ? 1.4 : 0.7));
      m.connect(lp); m2.connect(lp); lp.connect(g).connect(o); g.connect(this.verbSend);
      m.start(at); m2.start(at); m.stop(at + 1.5); m2.stop(at + 1.5);
    });
  }

  // ── sirens ────────────────────────────────────────────────────────────────
  buildSiren() {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain(), f = c.createBiquadFilter(), p = c.createStereoPanner ? c.createStereoPanner() : c.createGain();
    o.type = "triangle"; f.type = "bandpass"; f.frequency.value = 1000; f.Q.value = 0.8;
    const sh = this.shaper(1.6);
    g.gain.value = 0;
    o.connect(sh).connect(f).connect(g).connect(p).connect(this.sfx);
    g.connect(this.verbSend);
    o.start();
    return { o, g, p, t: Math.random() * 10 };
  }
  /* list of { x, z, vx, vz, id, d } nearest first */
  updateSirens(list) {
    const t = this.ctx.currentTime, L = this.listener;
    this.sirens.forEach((s, k) => {
      const u = list[k];
      if (!u) { s.g.gain.setTargetAtTime(0, t, 0.3); return; }
      s.t += 1 / 60;
      const yelp = u.d < 35 && (u.id % 3 === 0);
      const ph = yelp ? (s.t * 3.6) % 1 : (s.t / 2.8 + u.id * 0.37) % 1;
      const sweep = yelp ? Math.abs(ph * 2 - 1) : 0.5 - 0.5 * Math.cos(ph * Math.PI * 2);
      let f = 640 + sweep * 760;
      // doppler from how fast it is closing
      const dx = u.x - L.x, dz = u.z - L.z, d = Math.hypot(dx, dz) || 1;
      const vr = ((u.vx - (L.vx || 0)) * dx + (u.vz - (L.vz || 0)) * dz) / d;
      f *= 343 / (343 + clamp(vr, -120, 120));
      s.o.frequency.setTargetAtTime(f, t, 0.02);
      const sp = this.spatial(u.x, u.z, 35);
      s.g.gain.setTargetAtTime(sp.gain * 0.09, t, 0.1);
      if (s.p.pan) s.p.pan.setTargetAtTime(sp.pan, t, 0.1);
    });
  }
  silence() {
    if (!this.ok) return;
    const t = this.ctx.currentTime;
    this.eng.out.gain.setTargetAtTime(0, t, 0.1);
    for (const l of [this.tyre, this.wind, this.rocket, this.heli]) l.g.gain.setTargetAtTime(0, t, 0.1);
    this.rrg.gain.setTargetAtTime(0, t, 0.1); this.humG.gain.setTargetAtTime(0, t, 0.1);
    this.sirens.forEach(s => s.g.gain.setTargetAtTime(0, t, 0.2));
  }
}
