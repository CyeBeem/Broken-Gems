/* The car's engine, modelled rather than looped.

   A turbo inline-four: every 180 degrees of crank a cylinder's exhaust valve
   opens and dumps a pulse of hot gas -- a near-instant pressure rise that
   bleeds away over a couple of milliseconds, rough with turbulence. The
   pulses run down a header and a tailpipe, each a delay line that reflects
   off its open end, so the pipes ring at their own fixed pitches whatever
   the revs (a looped sample can't do that: its "pipes" slide up and down
   with the playback rate). Under load the pulses are fat and the intake
   roars; off throttle they thin out, and at high revs unburnt fuel goes
   off in the pipe now and then -- the pops and crackle on the overrun.
   A turbo whistles and whooshes above it all.

   Parameters (k-rate): rpm, load 0..1, boost 0..1, vol. */

const TAU = Math.PI * 2;

export class EngineCore {
  constructor(sr) {
    this.sr = sr;
    this.ph = 0;                                   // crank cycle, 0..1 per 720 degrees
    this.next = 0;                                 // which cylinder fires next
    this.cylAmp = [1, 0.94, 1.05, 0.97];           // no two cylinders quite alike
    this.cylTau = [1, 1.06, 0.95, 1.02];
    this.pulses = [];                              // { t, a, tau, n }
    this.seed = 12345;
    // pipes: header (short) into tailpipe (long), each with a lossy open end
    this.pipe = [this.line(0.0036), this.line(0.0118)];
    this.intake = this.line(0.0028);
    this.mufLp = 0; this.mufLp2 = 0; this.hp1 = 0; this.hpx = 0; this.lpI = 0; this.nb = [0, 0, 0, 0];
    this.turboPh = 0; this.tlp = 0; this.tbp = [0, 0];
    this.overrunPop = 0;
  }
  line(sec) { const n = Math.max(2, Math.round(sec * this.sr)); return { b: new Float32Array(n), i: 0, lp: 0 }; }
  rnd() { this.seed = (this.seed * 16807) % 2147483647; return this.seed / 2147483647; }
  /* one pass down a pipe: what comes back off the open end is inverted, dulled and weaker */
  wg(p, x, refl, damp) {
    const o = p.b[p.i];
    p.lp += (o - p.lp) * damp;
    const y = x + refl * p.lp;
    p.b[p.i] = y; if (++p.i >= p.b.length) p.i = 0;
    return y;
  }
  fire(load, rpm) {
    const k = this.next; this.next = (this.next + 1) & 3;
    let a = (0.3 + 0.7 * load) * this.cylAmp[k] * (1 + (this.rnd() - 0.5) * 0.12);
    let tau = (0.0016 + 0.0012 * load) * this.cylTau[k], n = 0.35 + 0.25 * load;
    if (load < 0.08 && rpm > 2600) {
      // overrun: thin, uneven, and now and then a bang in the pipe
      const r = this.rnd();
      if (r < 0.03 * Math.min(1, (rpm - 2600) / 2500)) { a = 1.7 + this.rnd(); tau = 0.0009; n = 1.4; this.overrunPop = 1; }
      else if (r < 0.25) a *= 0.08;
      else a *= 0.22;
    }
    this.pulses.push({ t: 0, a, tau, n });
  }
  process(out, rpm, load, boost, vol) {
    const sr = this.sr, inc = rpm / 120 / sr;        // 720 degrees = two revolutions
    const mufA = 1 - Math.exp(-TAU * (1400 + 2600 * load) / sr), lpIA = 1 - Math.exp(-TAU * 900 / sr);
    for (let s = 0; s < out.length; s++) {
      this.ph += inc;
      if (this.ph >= 0.25) { this.ph -= 0.25; this.fire(load, rpm); }
      // the exhaust: every live pulse, a sharp rise then the blowdown
      let x = 0;
      for (let k = this.pulses.length - 1; k >= 0; k--) {
        const P = this.pulses[k], t = P.t / sr;
        const env = (1 - Math.exp(-t / 0.00022)) * Math.exp(-t / P.tau);
        x += P.a * env * (1 + P.n * (this.rnd() * 2 - 1));
        if (++P.t > P.tau * sr * 7) this.pulses.splice(k, 1);
      }
      // header, then tailpipe
      let y = this.wg(this.pipe[0], x, -0.55, 0.55);
      y = this.wg(this.pipe[1], y * 0.8, -0.72, 0.35);
      // silencer: a soft low-pass that opens up on throttle
      this.mufLp += (y - this.mufLp) * mufA; this.mufLp2 += (this.mufLp - this.mufLp2) * mufA;
      let e = this.mufLp2 * 0.8 + (y - this.mufLp2) * 0.12;
      // the intake: same pulses, sucked in through a short trumpet, roaring under load
      const w = this.rnd() * 2 - 1;
      this.lpI += (w - this.lpI) * lpIA;
      const ia = this.wg(this.intake, x * 0.4 + this.lpI * 0.5 * Math.min(1, rpm / 6000), -0.6, 0.5);
      e += ia * load * 0.32;
      // turbo: whistle on the shaft, rush of air
      this.turboPh += (1800 + boost * 5200) / sr; if (this.turboPh > 1) this.turboPh -= 1;
      this.tlp += (w - this.tlp) * 0.25;
      e += boost * (Math.sin(TAU * this.turboPh) * 0.035 + (w - this.tlp) * 0.05);
      // DC out, a little drive
      const d = e - this.hpx + 0.995 * this.hp1; this.hpx = e; this.hp1 = d;
      out[s] = Math.tanh(d * 0.9) * vol;
    }
  }
}

if (typeof registerProcessor === "function") {
  registerProcessor("engine", class extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        { name: "rpm", defaultValue: 900, minValue: 200, maxValue: 12000, automationRate: "k-rate" },
        { name: "load", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "boost", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "vol", defaultValue: 0, minValue: 0, maxValue: 4, automationRate: "k-rate" }
      ];
    }
    constructor() { super(); this.core = new EngineCore(sampleRate); this.port.onmessage = () => {}; }
    process(inputs, outputs, p) {
      const o = outputs[0][0];
      if (o) this.core.process(o, p.rpm[0], p.load[0], p.boost[0], p.vol[0]);
      if (this.core.overrunPop) { this.core.overrunPop = 0; this.port.postMessage("pop"); }
      return true;
    }
  });
}
