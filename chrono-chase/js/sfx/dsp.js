/* Sample-level DSP for baking the sound bank: seeded noise, filters,
   resonators, the blast pressure wave, echoes and a hall reverb. Pure JS
   on Float32Arrays, so it runs the same in a worker, on the page or in
   Node (tools/render-sfx.mjs writes WAVs from it for checking). */

export const TAU = Math.PI * 2;

export function rng(seed) {
  let s = (seed * 2654435761) >>> 0 || 1;
  const r = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  r.range = (a, b) => a + (b - a) * r();
  r.sign = () => (r() < 0.5 ? -1 : 1);
  r.pick = a => a[Math.floor(r() * a.length)];
  // gaussian-ish: sum of three uniforms
  r.g = () => (r() + r() + r() - 1.5) * 1.15;
  return r;
}

/* RBJ cookbook biquad. Retune with set() as often as needed. */
export class Biquad {
  constructor(sr, type = "lowpass", f = 1000, q = 0.707, db = 0) { this.sr = sr; this.x1 = this.x2 = this.y1 = this.y2 = 0; this.set(type, f, q, db); }
  set(type, f, q = 0.707, db = 0) {
    f = Math.min(Math.max(f, 5), this.sr * 0.49);
    const w = TAU * f / this.sr, c = Math.cos(w), s = Math.sin(w), a = s / (2 * q), A = Math.pow(10, db / 40);
    let b0, b1, b2, a0, a1, a2;
    switch (type) {
      case "highpass": b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; a0 = 1 + a; a1 = -2 * c; a2 = 1 - a; break;
      case "bandpass": b0 = a; b1 = 0; b2 = -a; a0 = 1 + a; a1 = -2 * c; a2 = 1 - a; break;
      case "peak": b0 = 1 + a * A; b1 = -2 * c; b2 = 1 - a * A; a0 = 1 + a / A; a1 = -2 * c; a2 = 1 - a / A; break;
      case "lowshelf": { const sq = 2 * Math.sqrt(A) * a;
        b0 = A * ((A + 1) - (A - 1) * c + sq); b1 = 2 * A * ((A - 1) - (A + 1) * c); b2 = A * ((A + 1) - (A - 1) * c - sq);
        a0 = (A + 1) + (A - 1) * c + sq; a1 = -2 * ((A - 1) + (A + 1) * c); a2 = (A + 1) + (A - 1) * c - sq; break; }
      case "highshelf": { const sq = 2 * Math.sqrt(A) * a;
        b0 = A * ((A + 1) + (A - 1) * c + sq); b1 = -2 * A * ((A - 1) + (A + 1) * c); b2 = A * ((A + 1) + (A - 1) * c - sq);
        a0 = (A + 1) - (A - 1) * c + sq; a1 = 2 * ((A - 1) - (A + 1) * c); a2 = (A + 1) - (A - 1) * c - sq; break; }
      default: b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; a0 = 1 + a; a1 = -2 * c; a2 = 1 - a;
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
    return this;
  }
  run(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}
export const filt = (sr, a, type, f, q, db) => { const b = new Biquad(sr, type, f, q, db); for (let i = 0; i < a.length; i++) a[i] = b.run(a[i]); return a; };
/* A filter whose cutoff moves: f(t) in Hz, retuned every 32 samples. */
export function sweep(sr, a, type, f, q = 0.707, from = 0) {
  const b = new Biquad(sr, type, f(0), q);
  for (let i = from; i < a.length; i++) { if (((i - from) & 31) === 0) b.set(type, f((i - from) / sr), q); a[i] = b.run(a[i]); }
  return a;
}

/* A struck mode: a two-pole resonator ringing at f, dying away in `decay` s (to -60 dB). */
export class Mode {
  constructor(sr, f, decay, gain = 1) {
    const r = Math.exp(-6.9 / (decay * sr));
    this.a1 = -2 * r * Math.cos(TAU * f / sr); this.a2 = r * r; this.g = gain * Math.sin(TAU * f / sr); this.y1 = this.y2 = 0;   // a unit impulse rings at amplitude ~gain
  }
  run(x) { const y = this.g * x - this.a1 * this.y1 - this.a2 * this.y2; this.y2 = this.y1; this.y1 = y; return y; }
}
/* A body of modes struck by an excitation signal. */
export function modal(sr, exc, modes) {
  const M = modes.map(([f, d, g]) => new Mode(sr, f, d, g)), out = new Float32Array(exc.length);
  for (let i = 0; i < exc.length; i++) { let s = 0; const x = exc[i]; for (const m of M) s += m.run(x); out[i] = s; }
  return out;
}

export const buf = (sr, sec) => new Float32Array(Math.max(1, Math.round(sr * sec)));
export function white(r, n) { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = r() * 2 - 1; return a; }
export function pink(r, n) {
  const a = new Float32Array(n); let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = r() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    a[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
  }
  return a;
}
export function brown(r, n) {
  const a = new Float32Array(n); let y = 0;
  for (let i = 0; i < n; i++) { y = (y + (r() * 2 - 1) * 0.02) * 0.998; a[i] = y * 3.5; }
  return a;
}
/* Slow random wobble, 0-centred, about +-1: for rumble and gusts. */
export function wobble(r, sr, n, hz) {
  const a = new Float32Array(n), step = Math.max(1, Math.round(sr / hz));
  let p0 = r.g(), p1 = r.g();
  for (let i = 0; i < n; i++) {
    const k = i % step; if (k === 0 && i) { p0 = p1; p1 = r.g(); }
    const t = k / step, s = t * t * (3 - 2 * t); a[i] = p0 + (p1 - p0) * s;
  }
  return a;
}

/* The pressure wave of a blast: a near-instant rise, the positive phase
   falling through zero at T, then the long shallow suction behind it.
   This shape, not a tone, is what makes an explosion thump. */
export function friedlander(t, T, b = 1.6) { return t < 0 ? 0 : (1 - t / T) * Math.exp(-b * t / T); }
export function blast(sr, out, at, T, amp, b = 1.6) {
  const i0 = Math.round(at * sr), n = Math.min(out.length - i0, Math.round(T * 9 * sr));
  for (let i = 0; i < n; i++) { const t = i / sr, rise = Math.min(1, t / 0.00012); out[i0 + i] += amp * rise * friedlander(t, T, b); }
}
/* A shaped noise burst written into out at `at`: env(t) gives the amplitude. */
export function burst(r, sr, out, at, dur, env, amp = 1) {
  const i0 = Math.round(at * sr), n = Math.min(out.length - i0, Math.round(dur * sr));
  for (let i = 0; i < n; i++) out[i0 + i] += (r() * 2 - 1) * env(i / sr) * amp;
}
export const expEnv = (atk, tau) => t => (t < atk ? t / atk : Math.exp(-(t - atk) / tau));

export function add(out, src, at, sr, gain = 1) {
  const i0 = Math.round(at * sr);
  for (let i = 0; i < src.length && i0 + i < out.length; i++) if (i0 + i >= 0) out[i0 + i] += src[i] * gain;
}
export function gain(a, g) { for (let i = 0; i < a.length; i++) a[i] *= g; return a; }
export function softclip(a, drive = 1) { const k = Math.tanh(drive); for (let i = 0; i < a.length; i++) a[i] = Math.tanh(a[i] * drive) / k; return a; }
export function peakOf(...ch) { let p = 0; for (const a of ch) for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (v > p) p = v; } return p; }
export function normalize(peak, ...ch) { const p = peakOf(...ch) || 1; for (const a of ch) gain(a, peak / p); }
export function fadeOut(sr, a, sec) { const n = Math.min(a.length, Math.round(sec * sr)); for (let i = 0; i < n; i++) a[a.length - 1 - i] *= i / n; return a; }
export function dcBlock(a) { let x1 = 0, y1 = 0; for (let i = 0; i < a.length; i++) { const y = a[i] - x1 + 0.997 * y1; x1 = a[i]; y1 = y; a[i] = y; } return a; }

/* Reflections off the street canyon: each tap a later, darker, quieter copy,
   off to one side. taps: [delay s, gain, lowpass Hz, pan -1..1]. */
export function echoes(sr, src, L, R, taps) {
  for (const [d, g, lp, pan] of taps) {
    const c = filt(sr, Float32Array.from(src), "lowpass", lp, 0.6);
    add(L, c, d, sr, g * Math.min(1, 1 - pan)); add(R, c, d + Math.abs(pan) * 0.0006, sr, g * Math.min(1, 1 + pan));
  }
}

/* Freeverb: eight damped combs and four allpasses per side. */
const COMB = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617], AP = [556, 441, 341, 225];
export function reverb(sr, L, R, { room = 0.84, damp = 0.4, wet = 0.3, pre = 0.02, width = 1 } = {}) {
  const k = sr / 44100, side = (src, spread) => {
    const out = new Float32Array(src.length), pd = Math.round(pre * sr);
    const combs = COMB.map(n => ({ b: new Float32Array(Math.round((n + spread) * k)), i: 0, f: 0 }));
    const aps = AP.map(n => ({ b: new Float32Array(Math.round((n + spread) * k)), i: 0 }));
    for (let s = 0; s < src.length; s++) {
      const x = (s >= pd ? src[s - pd] : 0) * 0.015;
      let y = 0;
      for (const c of combs) { const o = c.b[c.i]; c.f = o * (1 - damp) + c.f * damp; c.b[c.i] = x + c.f * room; if (++c.i >= c.b.length) c.i = 0; y += o; }
      for (const a of aps) { const o = a.b[a.i]; a.b[a.i] = y + o * 0.5; if (++a.i >= a.b.length) a.i = 0; y = o - y; }
      out[s] = y;
    }
    return out;
  };
  const mono = new Float32Array(L.length); for (let i = 0; i < L.length; i++) mono[i] = (L[i] + R[i]) * 0.5;
  const wl = side(mono, 0), wr = side(mono, 23);
  const a = wet * (1 + width) / 2, b = wet * (1 - width) / 2;
  for (let i = 0; i < L.length; i++) { const l = wl[i], r = wr[i]; L[i] += l * a + r * b; R[i] += r * a + l * b; }
}

/* Make a buffer loop with no click: the tail crossfades into the head. */
export function loopify(sr, a, xf = 0.25) {
  const n = Math.round(xf * sr), len = a.length - n, out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = a[i];
  for (let i = 0; i < n; i++) { const t = i / n, g0 = Math.sqrt(t), g1 = Math.sqrt(1 - t); out[i] = a[i] * g0 + a[len + i] * g1; }
  return out;
}
export function reverse(a) { return Float32Array.from(a).reverse(); }

/* Scatter: n short events over [t0, t1], denser at the start. */
export function scatter(r, n, t0, t1, bias = 2) { const t = []; for (let k = 0; k < n; k++) t.push(t0 + (t1 - t0) * Math.pow(r(), bias)); return t.sort((a, b) => a - b); }
/* Something dropped bouncing to rest: hit times and strengths. */
export function bounces(r, t0, first = 0.22, e = 0.62, n = 7) {
  const out = []; let t = t0, dt = first, a = 1;
  for (let k = 0; k < n && dt > 0.012; k++) { out.push([t, a]); t += dt; dt *= e * r.range(0.9, 1.1); a *= e * r.range(0.8, 1.05); }
  return out;
}
