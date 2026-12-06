/* All of the game's sound.

   Effects are real recordings (CC0, from freesound.org -- see sfx/CREDITS.txt),
   cut, looped and levelled into /sfx and listed in js/sfx/samples.js: several
   takes of each so nothing repeats exactly. Anything without a recording
   falls back to the procedural bank (js/sfx/recipes.js, baked in a worker).
   In the world they behave like sound does: quieter and darker with
   distance, panned, and LATE -- a shell going off 300 m away is seen first
   and heard a beat after; a jet is heard from where it was, not where it
   is, with doppler. Big blasts close by squeeze everything else for a moment.

   The engine is a V8 recorded at three steady revs (idle, mid, high),
   crossfaded and re-pitched with the tacho, opened up by the throttle;
   lifting off at high revs crackles and pops in the pipes. */

import { clamp, lerp, smooth } from "./util.js";
import { SAMPLES, LOOPS } from "./sfx/samples.js";

const GEARS = [14, 24, 33, 41, 48, 56];      // m/s at the redline in each gear
const SOUND = 343;
const SMASH = {
  streetlamp: "pole", traffic_light: "pole", stop_sign: "pole", street_sign: "pole", parking_meter: "pole", bollard: "pole", antenna: "pole",
  hydrant: "hydrant", mailbox: "box", newspaper_box: "box", trash_can: "box", ac_unit: "box", water_tank: "box", roof_vent: "box",
  bus_stop: "glass", phone_booth: "glass", vending: "glass", cone: "plastic", barrier: "plastic",
  jersey: "concrete", planter_tree: "concrete", bench: "wood"
};

export class Audio {
  constructor() {
    this.ok = false;
    this.vol = { master: 0.8, music: 0.55, sfx: 0.9 };
    try { Object.assign(this.vol, JSON.parse(localStorage.getItem("cc.vol") || "{}")); } catch (e) {}
    this.muted = false;
    this.gear = 1; this.rpm = 900; this.shiftCut = 0; this.boostP = 0; this.lastThrottle = 0;
    this.listener = { x: 0, z: 0, yaw: 0 };
    this.bank = {}; this.onBank = {}; this.lastPick = {}; this.live = {}; this.total = 0;
    this.jetHist = new Map(); this.airT = 0; this.fallV = 0; this.impT = 0;
  }

  /* Must be called from a user gesture. */
  start() {
    if (this.ok) { this.ctx.resume(); return; }
    // one bad number (a unit with no velocity yet, say) must never throw out of
    // the audio graph: a throw mid-update left sirens and engines stuck
    if (!AudioParam.prototype._ccSafe) {
      const sta = AudioParam.prototype.setTargetAtTime, svt = AudioParam.prototype.setValueAtTime;
      AudioParam.prototype.setTargetAtTime = function (v, t, c) { return Number.isFinite(v) && Number.isFinite(t) && Number.isFinite(c) ? sta.call(this, v, t, c) : this; };
      AudioParam.prototype.setValueAtTime = function (v, t) { return Number.isFinite(v) && Number.isFinite(t) ? svt.call(this, v, t) : this; };
      AudioParam.prototype._ccSafe = true;
    }
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return;
    const ctx = this.ctx = new C({ latencyHint: "interactive" });
    this.master = ctx.createGain();
    // glue, then a hard ceiling so a stack of blasts never clips
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 12; comp.ratio.value = 4; comp.attack.value = 0.003; comp.release.value = 0.25;
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -2; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.12;
    this.master.connect(comp).connect(lim).connect(ctx.destination);
    this.sfx = ctx.createGain(); this.sfx.connect(this.master);
    // the bed: engine, tyres, sirens, rain -- what a big blast nearby pushes down
    this.bed = ctx.createGain(); this.bed.connect(this.sfx);
    this.musicBus = ctx.createGain(); this.musicBus.connect(this.master);
    // a long dark hall for the city canyons
    this.verb = ctx.createConvolver(); this.verb.buffer = this.impulse(2.8, 2.4);
    this.verbSend = ctx.createGain(); this.verbSend.gain.value = 0.5;
    this.verbSend.connect(this.verb).connect(this.master);
    // the street's slapback: the building fronts either side throwing sound back
    this.slap = ctx.createGain(); this.slap.gain.value = 1;
    const slapLp = ctx.createBiquadFilter(); slapLp.type = "lowpass"; slapLp.frequency.value = 2400;
    const slapOut = ctx.createGain(); slapOut.gain.value = 0.32;
    this.slap.connect(slapLp);
    for (const [d, p] of [[0.083, -0.7], [0.191, 0.6], [0.31, -0.2]]) {
      const dl = ctx.createDelay(1); dl.delayTime.value = d;
      const pn = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain(); if (pn.pan) pn.pan.value = p;
      slapLp.connect(dl).connect(pn).connect(slapOut);
    }
    slapOut.connect(this.sfx);
    this.noiseBuf = this.makeNoise(2);
    this.applyVolume();
    this.loadBank();
    this.buildEngine();
    this.buildLoops();
    this.sirens = [0, 1, 2].map(() => this.buildSiren());
    this.voices = [];
    // Windows switching output device, a Bluetooth headset dropping out, the
    // browser parking the tab: the context gets suspended and stays silent
    // until someone resumes it
    const wake = () => { if (this.ctx.state !== "running" && this.ctx.state !== "closed") this.ctx.resume().catch(() => {}); };
    for (const ev of ["pointerdown", "keydown", "focus", "visibilitychange"]) window.addEventListener(ev, wake, true);
    ctx.onstatechange = () => { if (ctx.state === "suspended" || ctx.state === "interrupted") setTimeout(wake, 250); };
    this.wakeT = setInterval(wake, 2000);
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
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c); let lp = 0;
      // dark: high end dies faster than the low
      for (let k = 0; k < n; k++) { const t = k / n, a = 0.35 + 0.6 * Math.exp(-t * 6); lp += ((Math.random() * 2 - 1) - lp) * a; d[k] = lp * Math.pow(1 - t, decay) * (k < 400 ? k / 400 : 1); }
    }
    return b;
  }
  noise(loop = true) { const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf; s.loop = loop; return s; }
  shaper(amount) {
    const ws = this.ctx.createWaveShaper(), n = 1024, c = new Float32Array(n);
    for (let k = 0; k < n; k++) { const x = k / n * 2 - 1; c[k] = Math.tanh(x * amount) / Math.tanh(amount); }
    ws.curve = c; ws.oversample = "2x"; return ws;
  }
  filter(type, f, q = 0.7) { const b = this.ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; }
  panner() { return this.ctx.createStereoPanner ? this.ctx.createStereoPanner() : this.ctx.createGain(); }

  // ── the bank ──────────────────────────────────────────────────────────────
  loadBank() {
    const sr = this.ctx.sampleRate;
    const take = d => {
      if (d.done || !d.ch) return;
      const b = this.ctx.createBuffer(d.ch.length, d.ch[0].length, d.rate);
      d.ch.forEach((a, i) => b.copyToChannel(a, i));
      (this.bank[d.name] = this.bank[d.name] || [])[d.k] = b;
      if (this.onBank[d.name]) { for (const fn of this.onBank[d.name]) fn(b); delete this.onBank[d.name]; }
    };
    const local = async () => {
      if (this.localBank) return; this.localBank = true;
      const { BANK, render, rateOf } = await import("./sfx/recipes.js");
      const jobs = []; for (const [name, [n]] of Object.entries(BANK)) if (!(name in SAMPLES) && !(name in LOOPS)) for (let k = 0; k < n; k++) jobs.push([name, k]);
      const step = () => {
        const j = jobs.shift(); if (!j) return;
        if (!(this.bank[j[0]] && this.bank[j[0]][j[1]])) take({ name: j[0], k: j[1], rate: rateOf(j[0], sr), ch: render(j[0], sr, j[1]) });
        setTimeout(step, 0);
      };
      step();
    };
    // the recordings: engine first, then the loops, then everything else
    const have = new Set([...Object.keys(SAMPLES), ...Object.keys(LOOPS)]);
    const base = new URL("../sfx/", import.meta.url);
    const fetchBuf = f => fetch(new URL(f, base)).then(r => { if (!r.ok) throw new Error(f); return r.arrayBuffer(); })
      .then(a => new Promise((ok, no) => this.ctx.decodeAudioData(a, ok, no)));
    const put = (name, k, b) => {
      (this.bank[name] = this.bank[name] || [])[k] = b;
      if (this.onBank[name]) { for (const fn of this.onBank[name]) fn(b); delete this.onBank[name]; }
    };
    const loopNames = Object.keys(LOOPS).sort((a, b) => (b.startsWith("eng") ? 1 : 0) - (a.startsWith("eng") ? 1 : 0));
    const jobs = [
      ...loopNames.map(n => () => fetchBuf(LOOPS[n].f).then(b => { b.loopA = LOOPS[n].a; b.loopB = LOOPS[n].b; put(n, 0, b); })),
      ...Object.entries(SAMPLES).flatMap(([n, fs]) => fs.map((f, k) => () => fetchBuf(f).then(b => put(n, k, b))))
    ];
    let next = 0;
    const run = () => { const j = jobs[next++]; if (j) j().catch(e => console.warn("sfx", e.message)).then(run); };
    for (let k = 0; k < 6; k++) run();
    try {
      const w = this.worker = new Worker(new URL("./sfx/worker.js", import.meta.url), { type: "module" });
      w.onmessage = e => { take(e.data); if (e.data.done) w.terminate(); };
      w.onerror = () => { w.terminate(); local(); };
      w.postMessage({ sr, skip: [...have] });
    } catch (e) { local(); }
  }
  pick(name) {
    const v = this.bank[name];
    if (!v) return null;
    let k = Math.floor(Math.random() * v.length);
    if (v.length > 1 && k === this.lastPick[name]) k = (k + 1) % v.length;
    if (!v[k]) { k = v.findIndex(Boolean); if (k < 0) return null; }
    this.lastPick[name] = k;
    return v[k];
  }

  // ── positional helpers ────────────────────────────────────────────────────
  setListener(x, z, yaw) { this.listener = { x, z, yaw }; }
  spatial(x, z, ref = 25, y = 0) {
    const L = this.listener, dx = x - L.x, dz = z - L.z, d = Math.hypot(dx, dz, y);
    const ang = Math.atan2(dx, dz) - L.yaw;
    return { gain: 1 / (1 + Math.max(0, d - 4) / ref), pan: clamp(-Math.sin(ang), -1, 1) * 0.85, d };
  }
  /* Air soaks up the top end over distance. */
  airCut(d) { return clamp(22000 * Math.exp(-d / 230), 600, 20000); }
  /* A one-shot, placed in the world when x is given. Returns null if it was
     dropped (not loaded yet, too many of it playing, or too far to hear). */
  play(name, o = {}) {
    if (!this.ok) return null;
    const b = this.pick(name); if (!b) return null;
    const c = this.ctx;
    // what is still sounding, counted from when each one ends (not from
    // onended, which never comes for a voice that didn't get to play)
    const now = c.currentTime;
    if (this.voices.length && this.voices[0].end < now) {
      this.voices = this.voices.filter(v => v.end >= now);
      this.live = {}; for (const v of this.voices) this.live[v.name] = (this.live[v.name] || 0) + 1;
      this.total = this.voices.length;
    }
    const live = this.live[name] || 0;
    if (live >= (o.cap || 6) || this.total >= 56) return null;
    let t = now + (o.delay || 0);
    let vol = o.vol ?? 1, head;
    if (!Number.isFinite(vol) || (o.x !== undefined && !(Number.isFinite(o.x) && Number.isFinite(o.z)))) return null;
    const src = c.createBufferSource(); src.buffer = b;
    src.playbackRate.value = (o.rate || 1) * (1 + (Math.random() - 0.5) * (o.vary ?? 0.08));
    const g = c.createGain();
    if (o.x !== undefined) {
      const s = this.spatial(o.x, o.z, o.ref || 30, o.y || 0);
      vol *= s.gain;
      if (vol < 0.003) return null;
      head = src;
      if (s.d > 12) { const f = this.filter("lowpass", this.airCut(s.d), 0.5); src.connect(f); head = f; }
      if (o.travel !== false && s.d > 35) t += Math.min(1.2, s.d / SOUND);
      const p = this.panner(); if (p.pan) p.pan.value = s.pan;
      head.connect(g).connect(p).connect(o.bus || this.sfx);
      // further away, more of it is the city answering back
      const sg = c.createGain(); sg.gain.value = Math.min(0.7, 0.1 + s.d / 350) * (o.verb ?? 1);
      p.connect(sg).connect(this.verbSend);
    } else {
      src.connect(g).connect(o.bus || this.sfx);
      if (o.verb) { const sg = c.createGain(); sg.gain.value = o.verb; g.connect(sg).connect(this.verbSend); }
    }
    g.gain.value = vol;
    src.start(t, o.offset || 0);
    const end = t + (b.duration - (o.offset || 0)) / Math.max(0.05, src.playbackRate.value) + 0.05;
    let i = this.voices.length; while (i > 0 && this.voices[i - 1].end > end) i--;
    this.voices.splice(i, 0, { name, end });
    this.live[name] = live + 1; this.total = this.voices.length;
    return { src, g, at: t };
  }
  /* Everything else ducks under a big bang close by, and recovers. */
  duck(amount, hold = 0.12) {
    const g = this.bed.gain, t = this.ctx.currentTime;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t);
    g.setTargetAtTime(1 - amount, t, 0.01); g.setTargetAtTime(1, t + hold, 0.7);
  }

  // ── engine ────────────────────────────────────────────────────────────────
  buildEngine() {
    const c = this.ctx;
    this.engBus = c.createGain(); this.engBus.connect(this.bed);
    const send = c.createGain(); send.gain.value = 0.12; this.engBus.connect(send).connect(this.slap);
    this.buildEngineOld();                              // runs until the recordings are in
    // the recorded V8: each layer is a steady-rev loop and the rev it was taken at
    const layers = [["eng_idle", 1080], ["eng_mid", 3000], ["eng_high", 5440]];
    let got = 0;
    const S = { lp: this.filter("lowpass", 2000, 0.6), out: c.createGain(), layers: [] };
    const body = this.filter("lowshelf", 140); body.gain.value = 3;
    S.out.gain.value = 0;
    S.lp.connect(body).connect(S.out).connect(this.engBus);
    for (const [name, rpm] of layers) {
      const L = { rpm, g: c.createGain(), src: null };
      L.g.gain.value = 0; L.g.connect(S.lp);
      S.layers.push(L);
      const go = b => {
        const s = c.createBufferSource(); s.buffer = b; s.loop = true; s.loopStart = b.loopA; s.loopEnd = b.loopB;
        s.connect(L.g); s.start(0, b.loopA + Math.random() * (b.loopB - b.loopA)); L.src = s;
        if (++got === layers.length) {
          this.engS = S;
          const e = this.eng, t = c.currentTime;
          e.out.gain.setTargetAtTime(0, t, 0.05); e.tg.gain.setTargetAtTime(0, t, 0.05);
          setTimeout(() => { for (const x of [e.src, e.sub, e.n, e.tn]) try { x.stop(); } catch (q) {} }, 300);
          this.eng = null;
        }
      };
      if (this.bank[name] && this.bank[name][0]) go(this.bank[name][0]); else (this.onBank[name] = this.onBank[name] || []).push(go);
    }
  }
  /* The recorded engine, per frame: pitch every layer to the tacho, blend
     the two nearest (equal power, on a log scale of revs), and let the
     throttle open it up -- on the gas it's loud and bright, lifting off
     it drops to a muffled burble. */
  engineSamples(t, rpm, thr, boost) {
    if (!(rpm > 0) || !Number.isFinite(rpm + thr + boost)) return;     // never hand the audio graph a NaN
    const S = this.engS, n = S.layers.length, lr = Math.log(rpm);
    let w = S.layers.map(() => 0);
    if (rpm <= S.layers[0].rpm) w[0] = 1;
    else if (rpm >= S.layers[n - 1].rpm) w[n - 1] = 1;
    else for (let k = 0; k < n - 1; k++) {
      const a = S.layers[k].rpm, b = S.layers[k + 1].rpm;
      if (rpm >= a && rpm <= b) { const u = (lr - Math.log(a)) / (Math.log(b) - Math.log(a)); w[k] = Math.cos(u * Math.PI / 2); w[k + 1] = Math.sin(u * Math.PI / 2); }
    }
    S.layers.forEach((L, k) => {
      L.g.gain.setTargetAtTime(w[k], t, 0.03);
      if (L.src) L.src.playbackRate.setTargetAtTime(clamp(rpm / L.rpm, 0.5, 2), t, 0.015);
    });
    S.lp.frequency.setTargetAtTime(700 + thr * 5200 + rpm * 0.35 + boost * 2000, t, 0.04);
    S.out.gain.setTargetAtTime((0.26 + thr * 0.3) * (0.85 + 0.25 * clamp(rpm / 6000, 0, 1)), t, 0.05);
  }
  /* Lifting off at high revs: unburnt fuel lighting off in the hot pipes --
     a short ragged run of small pops, once in a while a proper bang. Kept
     down in the mix: there, not a show. */
  overrun(rpm) {
    if (!this.ok || rpm < 3200) return;
    const n = 2 + Math.floor(Math.random() * (2 + (rpm - 3200) / 900));
    let at = 0.04 + Math.random() * 0.08;
    for (let k = 0; k < n; k++) {
      const big = Math.random() < 0.12;
      this.play(big ? "backfire" : "crackle", { vol: big ? 0.2 + Math.random() * 0.08 : 0.16 + Math.random() * 0.12, bus: this.engBus, cap: 6, delay: at, vary: 0.15, verb: 0.12 });
      at += 0.045 + Math.random() * Math.random() * 0.22;
    }
  }
  /* Fallback: one recorded-style cycle of eight firing pulses, looped and
     played faster as the revs rise. */
  engineCycle() {
    const c = this.ctx, sr = c.sampleRate, fire = 40, n = 8, len = Math.round(sr * n / fire);
    const b = c.createBuffer(1, len, sr), d = b.getChannelData(0);
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let k = 0; k < n; k++) {
      const t0 = Math.round((k / fire + (rnd() - 0.5) * 0.0016) * sr), amp = 0.75 + rnd() * 0.35;
      const ring = 95 + rnd() * 30, body = 48 + rnd() * 8;
      for (let i = 0; i < sr * 0.045; i++) {
        const t = i / sr, idx = (t0 + i) % len;
        const crack = (rnd() * 2 - 1) * Math.exp(-t / 0.0025);
        const pipe = Math.sin(2 * Math.PI * ring * t + rnd() * 0.3) * Math.exp(-t / 0.009);
        const thump = Math.sin(2 * Math.PI * body * t) * Math.exp(-t / 0.016);
        const hiss = (rnd() * 2 - 1) * Math.exp(-t / 0.012) * 0.35;
        d[idx] += amp * (crack * 0.55 + pipe * 0.45 + thump * 0.7 + hiss);
      }
    }
    let peak = 0; for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(d[i]));
    for (let i = 0; i < len; i++) d[i] /= peak;
    return b;
  }
  buildEngineOld() {
    const c = this.ctx, e = this.eng = {};
    e.out = c.createGain(); e.out.gain.value = 0; e.out.connect(this.engBus);
    e.lp = this.filter("lowpass", 1000, 0.8);
    e.drive = this.shaper(1.8);
    e.drive.connect(e.lp).connect(e.out);
    e.buf = this.engineCycle();
    e.src = c.createBufferSource(); e.src.buffer = e.buf; e.src.loop = true;
    e.sub = c.createBufferSource(); e.sub.buffer = e.buf; e.sub.loop = true;
    const subLp = this.filter("lowpass", 160);
    e.subG = c.createGain(); e.subG.gain.value = 0.6;
    e.src.connect(e.drive);
    e.sub.connect(subLp).connect(e.subG).connect(e.out);
    e.n = this.noise(); e.nbp = this.filter("bandpass", 1000, 0.7);
    e.ng = c.createGain(); e.ng.gain.value = 0;
    e.n.connect(e.nbp).connect(e.ng).connect(e.out);
    e.tn = this.noise(); e.tbp = this.filter("bandpass", 1200, 4);
    e.tg = c.createGain(); e.tg.gain.value = 0;
    e.tn.connect(e.tbp).connect(e.tg).connect(this.engBus);
    e.src.start(); e.sub.start(0, 0.013); e.n.start(); e.tn.start();
  }

  // ── loops ─────────────────────────────────────────────────────────────────
  /* A looping bank sound through filter -> gain -> pan, starting whenever
     its buffer arrives. */
  bankLoop(name, bus, ftype = "lowpass", f = 20000) {
    const c = this.ctx, L = { f: this.filter(ftype, f, 0.6), g: c.createGain(), p: this.panner(), src: null };
    L.g.gain.value = 0;
    L.f.connect(L.g).connect(L.p).connect(bus);
    const go = b => {
      const s = c.createBufferSource(); s.buffer = b; s.loop = true;
      const a = b.loopA ?? 0, e = b.loopB ?? b.duration;
      if (b.loopB) { s.loopStart = a; s.loopEnd = e; }
      s.connect(L.f); s.start(0, a + Math.random() * (e - a)); L.src = s;
    };
    if (this.bank[name] && this.bank[name][0]) go(this.bank[name][0]); else (this.onBank[name] = this.onBank[name] || []).push(go);
    return L;
  }
  buildLoops() {
    const c = this.ctx;
    this.road = this.bankLoop("road", this.bed, "lowpass", 800);
    this.skid = this.bankLoop("skid", this.bed, "highpass", 300);
    this.rocket = this.bankLoop("rocket", this.bed, "lowpass", 800);
    this.heli = this.bankLoop("heli", this.bed, "lowpass", 4000);
    // the gunship's four turboprops
    this.props = this.bankLoop("props", this.bed, "lowpass", 2500);
    const amb = this.amb = c.createGain(); amb.gain.value = 1; amb.connect(this.bed);
    this.rain = this.bankLoop("rain", amb, "lowpass", 14000);
    this.city = this.bankLoop("city", amb, "lowpass", 2000);
    this.rain.g.gain.value = 0.16; this.city.g.gain.value = 0.12;
    this.jetV = [0, 1].map(() => this.bankLoop("jet", this.sfx, "lowpass", 8000));
    for (const v of this.jetV) { const s = c.createGain(); s.gain.value = 0.25; v.p.connect(s).connect(this.verbSend); }
    // wind round the car: live noise, gusting
    const w = this.wind = { s: this.noise(), b: this.filter("lowpass", 500, 0.5), g: c.createGain() };
    w.g.gain.value = 0; w.s.connect(w.b).connect(w.g).connect(this.bed); w.s.start();
    this.gust = 0;
  }

  /* Per frame. car: { speed, throttle, drift, onGround, boost, rocket, vy }
     world: { sirens, heli: {d, x, z}, jets: [{id, x, y, z, vx, vy, vz}], rain } */
  update(dt, car, world) {
    if (!this.ok) return;
    try { this.updateInner(dt, car, world); }
    catch (e) { if (!this.warned) { this.warned = true; console.warn("audio update", e); } }
  }
  updateInner(dt, car, world) {
    const t = this.ctx.currentTime;
    const v = Math.max(0, car.speed);
    // ── gearbox ──
    const top = GEARS[this.gear - 1], bottom = this.gear > 1 ? GEARS[this.gear - 2] : 0;
    let frac = (v - bottom * 0.55) / (top - bottom * 0.55);
    if (this.gear === 1) frac = v / top;
    let rpm = 1000 + clamp(frac, 0, 1.18) * 6800;
    if (car.onGround === false || car.drift > 0.5) rpm += car.throttle * 900;          // wheelspin flare
    if (this.gear < 6 && rpm > 7500 && car.throttle > 0.1) { this.gear++; this.shiftCut = 0.12; if (Math.random() < 0.4) this.play("crackle", { vol: 0.22, bus: this.engBus, cap: 4, delay: 0.03, vary: 0.15 }); }
    else if (this.gear > 1 && rpm < 3600) this.gear--;
    if (v < 1) this.gear = 1;
    this.shiftCut = Math.max(0, this.shiftCut - dt);
    const thr = this.shiftCut > 0 ? 0.04 : car.throttle;
    this.rpm += (rpm - this.rpm) * Math.min(1, dt * (this.shiftCut > 0 ? 22 : 9));
    this.boostP += ((thr > 0.5 && this.rpm > 3500 ? 1 : 0) - this.boostP) * Math.min(1, dt * (thr > 0.5 ? 1.4 : 5));
    if (this.lastThrottle > 0.5 && car.throttle < 0.2) { if (this.boostP > 0.5) this.blowOff(this.boostP); this.overrun(this.rpm); }
    this.lastThrottle = car.throttle;
    // coasting down from high revs keeps spitting now and then
    if (car.throttle < 0.1 && this.rpm > 3600 && Math.random() < dt * 2.2) this.play("crackle", { vol: 0.12 + Math.random() * 0.1, bus: this.engBus, cap: 4, vary: 0.15 });
    if (car.engineOff) { if (this.engS) this.engS.out.gain.setTargetAtTime(0, t, 0.08); if (this.eng) this.eng.out.gain.setTargetAtTime(0, t, 0.08); }
    else if (this.engS) this.engineSamples(t, this.rpm, car.boost ? 1 : thr, this.boostP);
    else if (this.eng) {
      const e = this.eng, rate = this.rpm / 1200;
      e.src.playbackRate.setTargetAtTime(rate, t, 0.02);
      e.sub.playbackRate.setTargetAtTime(rate * 0.5, t, 0.02);
      e.lp.frequency.setTargetAtTime(380 + this.rpm * 0.32 + thr * 1800, t, 0.03);
      e.out.gain.setTargetAtTime(0.3 + thr * 0.3 + this.rpm / 8000 * 0.15, t, 0.04);
      e.subG.gain.setTargetAtTime(0.5 + thr * 0.4, t, 0.05);
      e.nbp.frequency.setTargetAtTime(600 + this.rpm * 0.25, t, 0.05);
      e.ng.gain.setTargetAtTime(thr * 0.06 + 0.01, t, 0.05);
      e.tbp.frequency.setTargetAtTime(1200 + this.boostP * 2600, t, 0.05);
      e.tg.gain.setTargetAtTime(this.boostP * 0.035, t, 0.05);
    }

    // ── the car on the road ──
    const ss = smooth(6, 30, v), ground = car.onGround !== false;
    this.road.g.gain.setTargetAtTime(ground ? Math.pow(Math.min(1.4, v / 50), 1.4) * 0.32 : 0, t, 0.08);
    if (this.road.src) this.road.src.playbackRate.setTargetAtTime(0.7 + Math.min(1, v / 60) * 0.55, t, 0.1);
    this.road.f.frequency.setTargetAtTime(350 + v * 32, t, 0.1);
    this.skid.g.gain.setTargetAtTime(ground ? clamp(car.drift, 0, 1.2) * ss * 0.42 : 0, t, 0.05);
    if (this.skid.src) this.skid.src.playbackRate.setTargetAtTime(0.9 + clamp(car.drift, 0, 1) * 0.12 + v / 600, t, 0.08);
    this.gust += ((Math.random() - 0.5) * 3 - this.gust * 0.8) * dt;
    this.wind.g.gain.setTargetAtTime(Math.pow(v / 60, 2) * 0.2 * (1 + this.gust * 0.3) + (ground ? 0 : 0.05), t, 0.1);
    this.wind.b.frequency.setTargetAtTime(300 + v * 12 + this.gust * 120, t, 0.1);
    const rk = car.rocket || 0;
    this.rocket.g.gain.setTargetAtTime(rk * 0.75, t, 0.04);
    this.rocket.f.frequency.setTargetAtTime(400 + rk * 4000, t, 0.04);
    if (this.rocket.src) this.rocket.src.playbackRate.setTargetAtTime(0.8 + rk * 0.35, t, 0.05);
    if (car.boost && Math.random() < dt * 20) this.crackle(0.07);
    // landing a jump
    if (!ground) { this.airT += dt; this.fallV = Math.min(this.fallV, car.vy || 0); }
    else { if (this.airT > 0.2 && this.fallV < -4) this.land(Math.min(1.2, -this.fallV / 16)); this.airT = 0; this.fallV = 0; }

    // ── the weather: slowed time slows the rain, and its sound with it ──
    const rr = world.rain ?? 1;
    if (this.rain.src) this.rain.src.playbackRate.setTargetAtTime(0.35 + 0.65 * rr, t, 0.15);
    this.rain.f.frequency.setTargetAtTime(1500 + 12500 * rr * rr, t, 0.15);

    // ── aircraft ──
    const h = world.heli;
    if (h && h.d) {
      const s = this.spatial(h.x, h.z, 45, 25);
      this.heli.g.gain.setTargetAtTime(0.55 * s.gain, t, 0.15);
      this.heli.f.frequency.setTargetAtTime(this.airCut(s.d) * 0.6, t, 0.15);
      if (this.heli.p.pan) this.heli.p.pan.setTargetAtTime(s.pan, t, 0.15);
    } else this.heli.g.gain.setTargetAtTime(0, t, 0.3);
    const gs = world.gunship;
    if (gs) {
      const s = this.spatial(gs.x, gs.z, 80, gs.y || 90);
      this.props.g.gain.setTargetAtTime(0.7 * s.gain, t, 0.2);
      this.props.f.frequency.setTargetAtTime(this.airCut(s.d) * 0.3, t, 0.2);
      if (this.props.p.pan) this.props.p.pan.setTargetAtTime(s.pan, t, 0.2);
    } else this.props.g.gain.setTargetAtTime(0, t, 0.4);
    this.updateJets(world.jets || [], t);
    this.updateSirens(world.sirens || []);
  }

  /* Jets are heard from where they were: walk back through each one's
     track to the point whose sound is only now arriving. */
  updateJets(list, t) {
    const L = this.listener, now = t;
    for (const j of list) {
      let H = this.jetHist.get(j.id);
      if (!H) this.jetHist.set(j.id, H = []);
      H.push({ t: now, x: j.x, y: j.y, z: j.z, vx: j.vx, vy: j.vy, vz: j.vz });
      while (H.length > 2 && now - H[1].t > 4) H.shift();
    }
    for (const id of [...this.jetHist.keys()]) if (!list.some(j => j.id === id)) this.jetHist.delete(id);
    const heard = [];
    for (const [id, H] of this.jetHist) {
      let e = H[0];
      for (let k = H.length - 1; k >= 0; k--) {
        const P = H[k], d = Math.hypot(P.x - L.x, P.y, P.z - L.z);
        if (now - P.t >= d / SOUND) { e = P; break; }
      }
      const dx = e.x - L.x, dz = e.z - L.z, d = Math.hypot(dx, e.y, dz) || 1;
      const vr = (e.vx * dx + e.vy * e.y + e.vz * dz) / d;               // + going away
      heard.push({ id, e, d, vr });
    }
    heard.sort((a, b) => a.d - b.d);
    this.jetV.forEach((V, k) => {
      const J = heard[k];
      if (!J || !V.src) { V.g.gain.setTargetAtTime(0, t, 0.3); return; }
      const s = this.spatial(J.e.x, J.e.z, 90, J.e.y);
      V.g.gain.setTargetAtTime(1.3 * s.gain, t, 0.05);
      V.f.frequency.setTargetAtTime(this.airCut(J.d), t, 0.05);
      V.src.playbackRate.setTargetAtTime(clamp(SOUND / (SOUND + clamp(J.vr, -300, 300)), 0.45, 2.2), t, 0.05);
      if (V.p.pan) V.p.pan.setTargetAtTime(s.pan, t, 0.05);
    });
  }

  // ── engine accents ────────────────────────────────────────────────────────
  blowOff(amount) { this.play("blowoff", { vol: 0.1 + 0.16 * amount, bus: this.engBus, cap: 1 }); }
  pop() { this.play("backfire", { vol: 0.3 + Math.random() * 0.2, bus: this.engBus, cap: 3, verb: 0.15 }); }
  crackle(amt) { this.play("spark", { vol: Math.min(0.6, amt * 6), cap: 3, vary: 0.2 }); }
  land(k) { this.play("land", { vol: 0.35 + 0.5 * k, cap: 2 }); }

  // ── one-shots ─────────────────────────────────────────────────────────────
  crash(intensity, x, z) {
    if (!this.ok) return;
    const k = clamp(intensity, 0.05, 1.5), tier = k < 0.35 ? 0 : k < 0.8 ? 1 : 2;
    this.play("crash" + tier, { x, z, ref: 30, vol: 0.55 + 0.45 * Math.min(1, k), cap: 4, travel: false });
  }
  smash(kind, x, z) {
    if (!this.ok) return;
    this.play("smash_" + (SMASH[kind] || "box"), { x, z, ref: 22, vol: 0.75, cap: 4 });
  }
  explode(x, z, size = 1) {
    if (!this.ok) return;
    const name = size >= 1.1 ? "boomL" : size >= 0.75 ? "boomM" : "boomS";
    const v = this.play(name, { x, z, ref: 70, vol: Math.min(1.5, 0.75 + 0.4 * size), cap: 5, vary: 0.1 });
    if (v) {
      const d = this.spatial(x, z).d;
      if (d < 90) setTimeout(() => this.duck(clamp((1 - d / 90) * 0.55 * size, 0, 0.6)), Math.max(0, (v.at - this.ctx.currentTime) * 1000));
    }
  }
  cannon(x, z, big) {
    if (!this.ok) return;
    this.play(big ? "gun_tank" : "gun_cannon", { x, z, ref: 60, vol: big ? 1 : 0.75, cap: 5 });
  }
  /* A machine-gun burst, about n shots long: a recorded burst, cut off
     after n rounds with its echo left to ring. */
  gunBurst(x, z, n = 6, rate = 0.075) {
    if (!this.ok) return;
    const v = this.play("gun_burst", { x, z, ref: 50, vol: 0.6, cap: 4, vary: 0.06 });
    if (v) v.g.gain.setTargetAtTime(0, v.at + n * rate, 0.06);
  }
  /* A building coming down: the blast, then the floors going. */
  collapse(x, z) {
    if (!this.ok) return;
    this.explode(x, z, 1.4);
    this.play("collapse", { x, z, ref: 90, vol: 1.1, cap: 2, delay: 0.15, vary: 0.05 });
  }
  /* The fighter's cannon, heard from the jet -- after its rounds land. */
  gunRun(u) { this.play("brrt", { x: u.x, z: u.z, y: u.y, ref: 140, vol: 1.2, cap: 2, vary: 0.04 }); }
  impact(x, z) {
    if (!this.ok) return;
    const t = this.ctx.currentTime;
    if (t - this.impT < 0.035) return;
    this.impT = t;
    this.play("impact", { x, z, ref: 22, vol: 0.45, cap: 8, vary: 0.15 });
  }
  /* A shell's rush, timed to end as it lands (tLeft seconds from now). */
  incoming(x, z, tLeft) {
    if (!this.ok) return;
    this.play("incoming", { x, z, ref: 40, vol: 0.55, offset: Math.max(0, 1.1 - tLeft), travel: false, cap: 4 });
  }
  zap() { this.play("zap", { vol: 0.6, cap: 3 }); }
  /* A cockpit tone: lock-on beeps, the pull-up warning. */
  beep(f = 1000, dur = 0.06, vol = 0.3) {
    if (!this.ok || !Number.isFinite(f + dur + vol)) return;
    const c = this.ctx, t = c.currentTime, o = c.createOscillator(), g = c.createGain(), lp = this.filter("lowpass", 3400);
    o.type = "square"; o.frequency.value = f;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol * 0.22, t + 0.004); g.gain.setTargetAtTime(0, t + dur, 0.012);
    o.connect(lp).connect(g).connect(this.sfx);
    o.start(t); o.stop(t + dur + 0.1);
  }
  whoosh(x, z, amt = 1) { this.play("whoosh", { x, z, ref: 12, vol: 0.55 * amt, travel: false, cap: 3 }); }

  /* Stopped time: the inhale, the hit, the clock, and time letting go.
     rewind = the backwards version; instant = a warp. */
  timeStop(rewind, freeze = 0.42, instant = false) {
    if (!this.ok) return;
    if (instant) { this.play("stop_warp", { vol: 0.8, verb: 0.2 }); return; }
    this.play(rewind ? "stop_rewind" : "stop_freeze", { vol: 0.9, verb: 0.25, vary: 0 });
    const hit = 0.22;
    for (let k = 0; k < 3; k++) this.play("tick", { vol: 0.45, delay: hit + 0.09 + k * (freeze / 3.2), cap: 4 });
    this.play(rewind ? "stopOut_rewind" : "stopOut_freeze", { vol: 0.55, delay: hit + freeze });
  }
  ui(kind) { this.play("ui_" + kind, { vol: 0.5, cap: 3, vary: 0 }) || this.play("ui_click", { vol: 0.5, cap: 3, vary: 0 }); }
  chime(kind) { this.play("chime_" + (kind === "mission" || kind === "star" ? kind : "other"), { vol: 0.6, vary: 0, cap: 2 }); }

  // ── sirens ────────────────────────────────────────────────────────────────
  /* A recorded police siren (wail, and the yelp for close in), one voice
     per nearby car, each running at its own point in the cycle; doppler
     bends its pitch, distance dulls it, the street echoes it back. */
  buildSiren() {
    const c = this.ctx;
    const air = this.filter("lowpass", 12000, 0.5), g = c.createGain(), p = this.panner();
    g.gain.value = 0;
    air.connect(g).connect(p).connect(this.bed);
    const vs = c.createGain(); vs.gain.value = 0.5; g.connect(vs).connect(this.verbSend);
    const ss = c.createGain(); ss.gain.value = 0.6; g.connect(ss).connect(this.slap);
    const S = { g, p, air, wail: null, yelp: null, wg: c.createGain(), yg: c.createGain() };
    S.wg.connect(air); S.yg.connect(air); S.yg.gain.value = 0;
    const loopIn = (name, gain, key) => {
      const go = b => {
        const s = c.createBufferSource(); s.buffer = b; s.loop = true; s.loopStart = b.loopA; s.loopEnd = b.loopB;
        s.connect(gain); s.start(0, b.loopA + Math.random() * (b.loopB - b.loopA)); S[key] = s;
      };
      if (this.bank[name] && this.bank[name][0]) go(this.bank[name][0]); else (this.onBank[name] = this.onBank[name] || []).push(go);
    };
    loopIn("siren_wail", S.wg, "wail"); loopIn("siren_yelp", S.yg, "yelp");
    return S;
  }
  /* list of { x, z, vx, vz, id, d } nearest first */
  updateSirens(list) {
    const t = this.ctx.currentTime, L = this.listener;
    this.sirens.forEach((s, k) => {
      const u = list[k];
      if (!u) { s.g.gain.setTargetAtTime(0, t, 0.3); return; }
      const yelp = u.d < 35 && (u.id % 3 === 0);
      s.wg.gain.setTargetAtTime(yelp ? 0 : 1, t, 0.05); s.yg.gain.setTargetAtTime(yelp ? 1 : 0, t, 0.05);
      const dx = u.x - L.x, dz = u.z - L.z, d = Math.hypot(dx, dz) || 1;
      const vr = ((u.vx - (L.vx || 0)) * dx + (u.vz - (L.vz || 0)) * dz) / d;
      const rate = SOUND / (SOUND + clamp(vr, -120, 120));
      for (const src of [s.wail, s.yelp]) if (src) src.playbackRate.setTargetAtTime(rate, t, 0.05);
      const sp = this.spatial(u.x, u.z, 35);
      s.g.gain.setTargetAtTime(sp.gain * 0.3, t, 0.1);
      s.air.frequency.setTargetAtTime(this.airCut(d), t, 0.1);
      if (s.p.pan) s.p.pan.setTargetAtTime(sp.pan, t, 0.1);
    });
  }
  silence() {
    if (!this.ok) return;
    const t = this.ctx.currentTime;
    if (this.engS) this.engS.out.gain.setTargetAtTime(0, t, 0.1);
    if (this.eng) this.eng.out.gain.setTargetAtTime(0, t, 0.1);
    for (const l of [this.road, this.skid, this.wind, this.rocket, this.heli, this.props, ...this.jetV]) l.g.gain.setTargetAtTime(0, t, 0.1);
    this.sirens.forEach(s => s.g.gain.setTargetAtTime(0, t, 0.2));
  }
}
