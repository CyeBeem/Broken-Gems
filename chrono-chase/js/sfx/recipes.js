/* The sound bank. Every sound is built from how the real thing makes
   noise, not from oscillators and envelopes:

     blasts      a Friedlander pressure wave (the near-vertical shock and the
                 suction behind it), brown-noise body that darkens as it rolls,
                 debris raining back down, then the street canyon throwing the
                 bang back from both sides, late and dark
     impacts     grains of buckling metal driving a body of inharmonic modes,
                 glass as hundreds of tiny ringing shards, loose parts
                 bouncing to rest on real bounce timing
     guns        a sharp muzzle crack and mostly echo, as in a city
     loops       rain, tyres, rotor slap, jet roar: noise with structure,
                 seamless

   Each entry renders n variants so nothing repeats exactly. Output is
   [L, R] Float32Arrays at the given sample rate. */

import {
  rng, Biquad, filt, sweep, modal, buf, white, pink, brown, wobble, blast, burst, expEnv, add, gain, softclip,
  normalize, fadeOut, dcBlock, echoes, reverb, loopify, reverse, scatter, bounces, TAU
} from "./dsp.js";

const logR = (r, a, b) => a * Math.pow(b / a, r());

/* A damped sinusoid: one shard, one ping. */
function ping(out, sr, at, f, decay, amp) {
  const i0 = Math.round(at * sr), n = Math.min(out.length - i0, Math.round(decay * 1.4 * sr)), w = TAU * f / sr, k = 6.9 / (decay * sr);
  for (let i = 0; i < n; i++) out[i0 + i] += Math.sin(w * i) * Math.exp(-k * i) * amp;
}
/* A single impulse into a few modes: something small and hard getting hit. */
function knock(out, sr, at, modes, amp) {
  const len = Math.max(...modes.map(m => m[1])) * 1.3, e = new Float32Array(Math.round(len * sr));
  e[0] = 1; e[1] = -0.4;
  add(out, modal(sr, e, modes), at, sr, amp);
}
/* Grains of crunching material: n tiny noise bursts over [t0, t1]. */
function grains(r, sr, out, n, t0, t1, bias, amp, len = [0.0004, 0.003]) {
  for (const t of scatter(r, n, t0, t1, bias)) {
    const d = r.range(len[0], len[1]), a = amp * r.range(0.25, 1) * (1 - 0.6 * (t - t0) / Math.max(1e-3, t1 - t0));
    burst(r, sr, out, t, d, tt => Math.sin(Math.PI * tt / d), a);
  }
}
/* Glass going: a crack, a burst of shards, then shards raining down. */
function shatter(r, sr, out, at, amt) {
  burst(r, sr, out, at, 0.03, expEnv(0.0004, 0.006), 0.5 * amt);
  for (let k = 0; k < 140 * amt; k++) ping(out, sr, at + Math.pow(r(), 2.5) * 0.07, logR(r, 2600, 12500), r.range(0.006, 0.05), r.range(0.03, 0.14) * amt);
  for (let k = 0; k < 70 * amt; k++) {
    const t = at + 0.08 + Math.pow(r(), 1.4) * 0.9 * amt;
    ping(out, sr, t, logR(r, 2000, 9000), r.range(0.005, 0.03), r.range(0.02, 0.08) * amt * (1 - (t - at) / 1.2));
  }
}
const hp = (sr, a, f, q) => filt(sr, a, "highpass", f, q);
const lp = (sr, a, f, q) => filt(sr, a, "lowpass", f, q);
const bp = (sr, a, f, q) => filt(sr, a, "bandpass", f, q);
function mix(n, ...parts) { const o = new Float32Array(n); for (const [a, g] of parts) for (let i = 0; i < n && i < a.length; i++) o[i] += a[i] * g; return o; }
/* Mono into a space: early reflections, optional canyon echoes, a hall. */
function place(sr, r, C, o = {}) {
  const L = Float32Array.from(C), R = Float32Array.from(C);
  const early = o.early ?? [[0.009, 0.28, 7000, -0.6], [0.017, 0.22, 5000, 0.7], [0.029, 0.14, 3500, -0.3]];
  echoes(sr, C, L, R, early.map(([d, g, f, p]) => [d * r.range(0.8, 1.25), g, f, p * r.sign()]));
  if (o.canyon) {
    // the street: walls on both sides and down the block, each bounce later and darker
    const taps = [];
    for (let k = 0; k < o.canyon; k++) {
      const d = (o.span || 1) * (0.05 + Math.pow((k + r()) / o.canyon, 1.5) * 1.1);
      taps.push([d, (o.echo || 0.4) * Math.pow(0.78, k) * r.range(0.7, 1.15), Math.max(500, 3200 - k * 330), r.range(-0.9, 0.9)]);
    }
    echoes(sr, C, L, R, taps);
  }
  if (o.wet) reverb(sr, L, R, { room: o.room ?? 0.82, damp: o.damp ?? 0.45, wet: o.wet, pre: o.pre ?? 0.02 });
  return [L, R];
}
function finish(sr, LR, peak = 0.92, fade = 0.15) {
  for (const a of LR) dcBlock(a);
  normalize(peak, ...LR);
  // cut the silence: end where both sides have fallen below -66 dB, with a short fade
  let end = 0; for (const a of LR) for (let i = a.length - 1; i > end; i--) if (Math.abs(a[i]) > 0.0005) { end = i; break; }
  const len = Math.min(LR[0].length, end + Math.round(0.02 * sr));
  return LR.map(a => fadeOut(sr, a.slice(0, len), Math.min(fade, len / sr * 0.3)));
}

/* ── explosions ─────────────────────────────────────────────────────────── */
function explosion(sr, r, S) {
  const dur = 2.2 + 2.6 * S, n = Math.round(dur * sr);
  const shock = buf(sr, dur), crack = buf(sr, dur), body = brown(r, n), roar = pink(r, n), whoomph = white(r, n), debris = buf(sr, dur);
  // the shock front and its suction
  blast(sr, shock, 0.002, 0.004 + 0.014 * S, 1, 1.4);
  blast(sr, shock, 0.002 + r.range(0.004, 0.012), 0.003 + 0.006 * S, 0.35, 1.8);       // a second charge / tank going
  burst(r, sr, crack, 0.002, 0.05, expEnv(0.0002, 0.004 + 0.006 * S), 1);
  hp(sr, crack, 1400, 0.7);
  // the body: rolling low roar that goes darker as it travels
  const roll = wobble(r, sr, n, 6 + r() * 4), env1 = t => t < 0.004 ? t / 0.004 : 0.72 * Math.exp(-(t - 0.004) / (0.16 + 0.38 * S)) + 0.28 * Math.exp(-(t - 0.004) / (0.7 + 1.3 * S));
  for (let i = 0; i < n; i++) body[i] *= env1(i / sr) * (1 + 0.55 * roll[i]);
  sweep(sr, body, "lowpass", t => 90 + (1500 + 2500 * S) * Math.exp(-t / (0.12 + 0.25 * S)), 0.8);
  for (let i = 0; i < n; i++) { const t = i / sr; roar[i] *= (t < 0.003 ? t / 0.003 : Math.exp(-t / (0.07 + 0.22 * S))) * (1 + 0.4 * roll[i]); }
  sweep(sr, roar, "lowpass", t => 250 + 6000 * Math.exp(-t / 0.1), 0.6);
  // the fireball catching: a soft swelling whoomph under it
  for (let i = 0; i < n; i++) { const t = i / sr; whoomph[i] *= S > 0.6 ? (t < 0.06 ? t / 0.06 : Math.exp(-(t - 0.06) / (0.5 * S))) : 0; }
  bp(sr, whoomph, 260, 0.6); lp(sr, whoomph, 700);
  // debris: metal and concrete raining back, the bigger bits first
  const nd = Math.round(10 + 34 * S);
  for (const t of scatter(r, nd, 0.18, 0.5 + 2.1 * S, 1.6)) {
    const fade = Math.max(0.15, 1 - t / (0.8 + 2.4 * S));
    if (r() < 0.6) { const f = logR(r, 700, 5200); knock(debris, sr, t, [[f, r.range(0.03, 0.16), 1], [f * r.range(2.3, 2.9), r.range(0.02, 0.08), 0.5]], r.range(0.05, 0.16) * fade); }
    else knock(debris, sr, t, [[r.range(110, 280), r.range(0.04, 0.09), 1], [r.range(500, 900), 0.03, 0.4]], r.range(0.1, 0.25) * fade);
  }
  // fire left crackling
  if (S > 0.6) for (const t of scatter(r, Math.round(90 * S), 0.4, dur - 0.3, 1.1)) burst(r, sr, debris, t, 0.0006, () => 1, r.range(0.02, 0.1) * Math.max(0.1, 1 - t / dur));
  hp(sr, debris, 260, 0.7);
  const C = mix(n, [shock, 1.0], [crack, 0.35], [body, 1.25], [roar, 0.55], [whoomph, 0.5], [debris, 0.7]);
  normalize(1, C); softclip(C, 1.9);
  return finish(sr, place(sr, r, C, { canyon: 8, span: 0.6 + 0.6 * S, echo: 0.45, wet: 0.2, room: 0.86, damp: 0.5, pre: 0.03 }), 0.95, 0.3);
}

/* ── guns ───────────────────────────────────────────────────────────────── */
function gunshot(sr, r, kind) {
  const P = {
    rifle:  { dur: 1.1, T: 0.0007, crack: 0.002, body: [1600, 0.018], echo: 0.3, canyon: 6, span: 0.55, wet: 0.16 },
    cannon: { dur: 1.7, T: 0.0022, crack: 0.004, body: [900, 0.06], echo: 0.42, canyon: 7, span: 0.8, wet: 0.2 },
    tank:   { dur: 3.0, T: 0.009, crack: 0.008, body: [380, 0.24], echo: 0.48, canyon: 8, span: 1.1, wet: 0.24 }
  }[kind];
  const n = Math.round(P.dur * sr), shock = buf(sr, P.dur), crack = buf(sr, P.dur), body = brown(r, n);
  blast(sr, shock, 0.001, P.T * r.range(0.85, 1.15), 1, 1.5);
  burst(r, sr, crack, 0.001, P.crack * 6, expEnv(0.0001, P.crack), 1); hp(sr, crack, 2000, 0.7);
  const roll = wobble(r, sr, n, 9);
  for (let i = 0; i < n; i++) { const t = i / sr; body[i] *= (t < 0.002 ? t / 0.002 : Math.exp(-t / P.body[1])) * (1 + 0.3 * roll[i]); }
  lp(sr, body, P.body[0], 0.7);
  const C = mix(n, [shock, 1], [crack, 0.4], [body, 1.1]);
  normalize(1, C); softclip(C, 1.6);
  return finish(sr, place(sr, r, C, { canyon: P.canyon, span: P.span, echo: P.echo, wet: P.wet, room: 0.84 }), 0.92, 0.2);
}
/* The fighter's cannon: shots so close together they fuse into one tearing
   growl, heard from a long way off. */
function brrt(sr, r) {
  const dur = 3.4, n = Math.round(dur * sr), C = buf(sr, dur), rate = r.range(52, 60), len = r.range(1.1, 1.4);
  let t = 0.01, k = 0;
  while (t < len) {
    const spin = Math.min(1, t / 0.08);
    blast(sr, C, t, 0.0011, r.range(0.7, 1) * spin, 1.5);
    burst(r, sr, C, t, 0.004, expEnv(0.0001, 0.0008), 0.25 * spin);
    t += (1 / rate) * r.range(0.97, 1.03); k++;
  }
  lp(sr, C, 2600, 0.7);
  const rumble = brown(r, n);
  for (let i = 0; i < n; i++) { const tt = i / sr; rumble[i] *= tt < len ? Math.min(1, tt / 0.1) : Math.exp(-(tt - len) / 0.25); }
  lp(sr, rumble, 260);
  const M = mix(n, [C, 1], [rumble, 0.9]);
  normalize(1, M); softclip(M, 1.5);
  return finish(sr, place(sr, r, M, { canyon: 7, span: 1.2, echo: 0.4, wet: 0.32, room: 0.88 }), 0.92, 0.3);
}
/* A cannon round hitting the street: a crack, grit thrown up, sometimes a
   ricochet tumbling away. */
function impact(sr, r, k) {
  const dur = 0.9, n = Math.round(dur * sr), C = buf(sr, dur), grit = buf(sr, dur), thump = white(r, n);
  blast(sr, C, 0.001, r.range(0.0004, 0.0009), 1, 1.6);
  grains(r, sr, grit, 26, 0.002, 0.06, 1.8, 0.5);
  bp(sr, grit, r.range(2500, 4500), 0.8);
  for (let i = 0; i < n; i++) { const t = i / sr; thump[i] *= Math.exp(-t / 0.025); }
  lp(sr, thump, 320);
  // falling grit
  grains(r, sr, grit, 14, 0.08, 0.45, 1.4, 0.12, [0.0003, 0.001]);
  const M = mix(n, [C, 0.9], [grit, 0.8], [thump, 0.7]);
  if (k % 3 === 2) {
    const ric = white(r, n);
    for (let i = 0; i < n; i++) { const t = i / sr; ric[i] *= t < 0.01 ? 0 : Math.exp(-(t - 0.01) / 0.16) * 0.5; }
    sweep(sr, ric, "bandpass", t => 3200 * Math.exp(-t / 0.5) + 900, 14);
    for (let i = 0; i < n; i++) M[i] += ric[i] * 3;
  }
  normalize(1, M);
  return finish(sr, place(sr, r, M, { canyon: 3, span: 0.4, echo: 0.25, wet: 0.1 }), 0.9, 0.1);
}

/* ── collisions ─────────────────────────────────────────────────────────── */
function crash(sr, r, tier, k) {
  const dur = [0.7, 1.3, 2.4][tier], n = Math.round(dur * sr);
  const thud = buf(sr, dur), G = buf(sr, dur), extra = buf(sr, dur);
  // the body blow: mass meeting mass
  blast(sr, thud, 0.001, 0.003 + 0.004 * tier, 1, 1.3);
  lp(sr, thud, 320, 0.8);
  knock(thud, sr, 0.001, [[r.range(55, 85), 0.1 + 0.08 * tier, 1], [r.range(110, 170), 0.07, 0.5]], 0.8);
  // panels buckling: crunch grains ringing a body of inharmonic sheet-metal modes
  grains(r, sr, G, [16, 50, 120][tier], 0.001, [0.05, 0.15, 0.32][tier], 1.5, 1);
  const modes = []; for (let m = 0; m < 10; m++) { const f = logR(r, 170, 3400); modes.push([f, r.range(0.05, 0.28) * (tier ? 1 : 0.6), 1 / Math.sqrt(f / 200)]); }
  const ring = modal(sr, G, modes);
  hp(sr, G, 900, 0.7);
  // plastic trim cracking
  for (let c = 0; c < 2 + tier * 2; c++) burst(r, sr, extra, r.range(0.002, 0.06 + tier * 0.05), 0.002, expEnv(0.00005, 0.0006), r.range(0.3, 0.7));
  hp(sr, extra, 2200, 0.7);
  if (tier === 2 || (tier === 1 && k === 2)) shatter(r, sr, extra, r.range(0.005, 0.03), tier === 2 ? 0.8 : 0.45);
  // bits coming off and bouncing to rest
  if (tier > 0) for (let b = 0; b < tier; b++) {
    const f = logR(r, 800, 2600);
    for (const [t, a] of bounces(r, r.range(0.25, 0.5), r.range(0.12, 0.25), 0.6)) knock(extra, sr, t, [[f, 0.09, 1], [f * 2.76, 0.05, 0.5]], 0.14 * a);
  }
  const C = mix(n, [thud, 1.2], [G, 0.35], [ring, 0.035 + tier * 0.012], [extra, 0.8]);
  normalize(1, C); softclip(C, 1.4);
  const LR = finish(sr, place(sr, r, C, { wet: 0.08 + tier * 0.03, room: 0.72 }), 0.92, 0.12);
  gain(LR[0], [0.5, 0.78, 1][tier]); gain(LR[1], [0.5, 0.78, 1][tier]);
  return LR;
}

/* Street furniture going down. */
function smash(sr, r, kind) {
  const dur = { pole: 2.6, box: 1.7, hydrant: 2.8, glass: 2.4, plastic: 1.1, concrete: 1.8, wood: 1.5 }[kind], n = Math.round(dur * sr);
  const C = buf(sr, dur), x = buf(sr, dur);
  blast(sr, C, 0.001, 0.002, 0.8, 1.4);
  burst(r, sr, x, 0.001, 0.01, expEnv(0.0002, 0.002), 0.6);
  const hitWith = (modes, at, amp) => { const e = buf(sr, 0.02); burst(r, sr, e, 0, 0.006, expEnv(0.0001, 0.0012), 1); e[0] += 1; add(C, modal(sr, e, modes), at, sr, amp); };
  if (kind === "pole") {
    // a hollow steel pole: a free bar's partials, long ring; then it lands
    const f0 = r.range(170, 380), ratios = [1, 2.756, 5.404, 8.933, 13.34], dec = [1.5, 1.0, 0.65, 0.42, 0.26];
    const modes = ratios.map((q, i) => [f0 * q * r.range(0.98, 1.02), dec[i] * r.range(0.7, 1.2), [1, 0.7, 0.5, 0.32, 0.2][i]]);
    hitWith(modes, 0.001, 0.25);
    const land = r.range(0.45, 0.85);
    for (const [t, a] of bounces(r, land, r.range(0.14, 0.22), 0.5, 4)) { hitWith(modes.map(([f, d, g]) => [f, d * 0.5, g]), t, 0.18 * a); blast(sr, C, t, 0.003, 0.4 * a); }
  } else if (kind === "box" || kind === "hydrant") {
    const heavy = kind === "hydrant";
    const f0 = heavy ? r.range(260, 360) : r.range(130, 260), ratios = heavy ? [1, 2.31, 3.92] : [1, 1.59, 2.14, 2.65, 3.6, 4.1];
    const modes = ratios.map((q, i) => [f0 * q * r.range(0.97, 1.03), (heavy ? 0.4 : 0.22) * r.range(0.7, 1.2) / (1 + i * 0.25), 1 / (1 + i * 0.4)]);
    blast(sr, C, 0.001, heavy ? 0.007 : 0.003, heavy ? 1.2 : 0.7);
    hitWith(modes, 0.001, 0.3);
    grains(r, sr, x, 18, 0.01, 0.2, 1.5, 0.3);                                    // the contents rattling
    if (!heavy) for (const [t, a] of bounces(r, r.range(0.25, 0.4), r.range(0.15, 0.22), 0.55, 5)) hitWith(modes.map(([f, d, g]) => [f, d * 0.4, g]), t, 0.2 * a);
    else {
      // the main gives way: water bursting out under pressure
      const w = white(r, n), wob = wobble(r, sr, n, 14);
      for (let i = 0; i < n; i++) { const t = i / sr; w[i] *= (t < 0.04 ? 0 : t < 0.12 ? (t - 0.04) / 0.08 : Math.exp(-(t - 0.12) / 1.6)) * (0.8 + 0.3 * wob[i]); }
      hp(sr, w, 500); lp(sr, w, 5500);
      for (let i = 0; i < n; i++) x[i] += w[i] * 0.5;
    }
  } else if (kind === "glass") {
    shatter(r, sr, x, 0.003, 1.2);
    const f0 = r.range(220, 380);
    hitWith([[f0, 0.3, 1], [f0 * 1.71, 0.2, 0.6], [f0 * 2.9, 0.12, 0.4]], 0.001, 0.2);       // the frame
  } else if (kind === "plastic") {
    blast(sr, C, 0.001, 0.004, 0.6);
    const f0 = r.range(180, 420), modes = [[f0, 0.07, 1], [f0 * 1.8, 0.05, 0.6], [f0 * 3.1, 0.03, 0.3]];
    hitWith(modes, 0.001, 0.4);
    for (const [t, a] of bounces(r, r.range(0.18, 0.3), r.range(0.12, 0.18), 0.5, 5)) hitWith(modes, t, 0.3 * a);
  } else if (kind === "concrete") {
    blast(sr, C, 0.001, 0.009, 1.3);
    grains(r, sr, x, 70, 0.002, 0.28, 1.6, 0.6);
    grains(r, sr, x, 50, 0.2, 1.1, 1.2, 0.18, [0.0003, 0.0012]);                    // gravel settling
    bp(sr, x, 2400, 0.6);
  } else {
    // wood: splinter, then planks clattering
    grains(r, sr, x, 34, 0.001, 0.07, 1.5, 0.8); bp(sr, x, 1600, 0.7);
    const modes = [[r.range(170, 220), 0.12, 1], [r.range(390, 450), 0.08, 0.6], [r.range(700, 780), 0.05, 0.4]];
    hitWith(modes, 0.001, 0.5);
    for (const [t, a] of bounces(r, r.range(0.2, 0.35), r.range(0.1, 0.16), 0.55, 5)) hitWith(modes, t, 0.35 * a);
  }
  const M = mix(n, [C, 1], [x, 0.8]);
  normalize(1, M); softclip(M, 1.3);
  return finish(sr, place(sr, r, M, { wet: 0.12, room: 0.75 }), 0.9, 0.2);
}

/* A car landing a jump: the bump stops bottoming out, a tyre chirp. */
function land(sr, r) {
  const dur = 0.9, n = Math.round(dur * sr), C = buf(sr, dur), chirp = white(r, n);
  blast(sr, C, 0.001, 0.006, 1, 1.3); lp(sr, C, 260);
  knock(C, sr, 0.004, [[r.range(60, 80), 0.16, 1], [r.range(420, 600), 0.05, 0.35], [r.range(1400, 1900), 0.03, 0.15]], 0.9);
  for (let i = 0; i < n; i++) { const t = i / sr; chirp[i] *= t < 0.01 ? 0 : Math.exp(-(t - 0.01) / 0.04); }
  bp(sr, chirp, r.range(900, 1200), 7);
  const M = mix(n, [C, 1], [chirp, 0.7]);
  normalize(1, M);
  return finish(sr, place(sr, r, M, { wet: 0.06 }), 0.9, 0.1);
}

/* ── air, passes and incoming ───────────────────────────────────────────── */
function whoosh(sr, r) {
  const dur = 0.95, n = Math.round(dur * sr), N = pink(r, n), B = brown(r, n), peak = r.range(0.33, 0.43), w = r.range(0.11, 0.16);
  const bump = t => Math.exp(-Math.pow((t - peak) / w, 2));
  sweep(sr, N, "bandpass", t => 350 + 1900 * bump(t), 1.1);
  lp(sr, B, 260);
  const C = new Float32Array(n); for (let i = 0; i < n; i++) { const b = bump(i / sr); C[i] = (N[i] * 2.2 + B[i] * 0.8) * Math.pow(b, 1.2); }
  normalize(1, C);
  const L = new Float32Array(n), R = new Float32Array(n), dir = r.sign();
  for (let i = 0; i < n; i++) { const th = Math.PI / 4 + dir * 0.6 * Math.tanh((i / sr - peak) / w); L[i] = C[i] * Math.cos(th); R[i] = C[i] * Math.sin(th); }
  return finish(sr, [L, R], 0.85, 0.1);
}
/* A shell coming in: the tearing rush that says get out of the way. */
function incoming(sr, r) {
  const dur = 1.15, n = Math.round(dur * sr), N = white(r, n), rough = wobble(r, sr, n, 70);
  for (let i = 0; i < n; i++) { const t = i / sr, g = t < 1.1 ? Math.pow(t / 1.1, 2.2) : Math.max(0, 1 - (t - 1.1) / 0.03); N[i] *= g * (0.6 + 0.5 * rough[i]); }
  sweep(sr, N, "bandpass", t => 1500 * Math.exp(-t / 0.8) + 380, 2.2);
  normalize(1, N);
  return finish(sr, place(sr, r, N, { wet: 0.1 }), 0.85, 0.02);
}

/* ── engine accents ─────────────────────────────────────────────────────── */
function backfire(sr, r) {
  const dur = 0.45, n = Math.round(dur * sr), C = buf(sr, dur);
  blast(sr, C, 0.001, r.range(0.001, 0.002), 1, 1.5);
  const pipe = modal(sr, C, [[r.range(85, 130), 0.08, 1], [r.range(320, 420), 0.05, 0.6], [r.range(900, 1300), 0.02, 0.3]]);
  const cr = buf(sr, dur); grains(r, sr, cr, r.range(3, 9) | 0, 0.01, 0.1, 1.3, 0.4, [0.0002, 0.0008]); hp(sr, cr, 2500);
  const M = mix(n, [C, 0.6], [pipe, 0.05], [cr, 0.5]);
  normalize(1, M); softclip(M, 1.6);
  return finish(sr, place(sr, r, M, { wet: 0.07 }), 0.9, 0.05);
}
function blowoff(sr, r, k) {
  const dur = 0.6, n = Math.round(dur * sr), N = white(r, n);
  for (let i = 0; i < n; i++) {
    const t = i / sr; let g = t < 0.008 ? t / 0.008 : Math.exp(-(t - 0.008) / r.range(0.2, 0.3));
    if (k === 2) g *= 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.cos(TAU * 23 * t), 2) * Math.exp(-t / 0.4);       // the flutter kind
    N[i] *= g;
  }
  hp(sr, N, 900); sweep(sr, N, "bandpass", t => 1600 + 1900 * Math.exp(-t / 0.15), 0.9);
  normalize(1, N);
  return finish(sr, place(sr, r, N, { wet: 0.05 }), 0.85, 0.06);
}
function spark(sr, r) {
  const dur = 0.3, n = Math.round(dur * sr), C = buf(sr, dur);
  grains(r, sr, C, r.range(14, 30) | 0, 0.001, 0.09, 1.6, 1, [0.0001, 0.0006]);
  hp(sr, C, 2500);
  const hum = buf(sr, dur); for (let i = 0; i < n; i++) { const t = i / sr; hum[i] = Math.sign(Math.sin(TAU * 120 * t)) * Math.exp(-t / 0.05) * 0.06; }
  lp(sr, hum, 1500);
  const M = mix(n, [C, 1], [hum, 1]); normalize(1, M);
  return finish(sr, place(sr, r, M, {}), 0.8, 0.05);
}
function zap(sr, r) {
  const dur = 0.7, n = Math.round(dur * sr), C = buf(sr, dur), f = r.range(100, 140);
  blast(sr, C, 0.001, 0.0006, 1);
  let t = 0.002;
  while (t < 0.45) { burst(r, sr, C, t, 0.0015, expEnv(0.00005, 0.0004), r.range(0.3, 1) * Math.exp(-t / 0.3)); t += (1 / f) * r.range(0.6, 1.4); }
  grains(r, sr, C, 30, 0.0, 0.4, 1.3, 0.6, [0.0001, 0.0005]);
  hp(sr, C, 1000);
  normalize(1, C); softclip(C, 1.4);
  return finish(sr, place(sr, r, C, { wet: 0.08 }), 0.85, 0.08);
}

/* ── stopped time ───────────────────────────────────────────────────────── */
function bell(sr, out, at, f0, amp, dec = 1) {
  // a struck bell: hum, prime, tierce, quint, nominal and the upper partials
  const P = [[0.5, 3.2], [1, 2.4], [1.183, 1.8], [1.506, 1.4], [2, 1.1], [2.514, 0.8], [2.662, 0.7], [3.011, 0.5]];
  P.forEach(([q, d], i) => ping(out, sr, at, f0 * q, d * dec, amp * (i === 1 ? 1 : 0.55 / (1 + i * 0.2))));
}
function stopHit(sr, r, kind) {
  const dur = 3.4, n = Math.round(dur * sr), hit = kind === "warp" ? 0 : 0.22, C = buf(sr, dur);
  const big = kind !== "warp";
  blast(sr, C, hit, big ? 0.022 : 0.008, 1, 1.3);
  const B = brown(r, n);
  for (let i = 0; i < n; i++) { const t = i / sr - hit; B[i] *= t < 0 ? 0 : (t < 0.004 ? t / 0.004 : Math.exp(-t / (big ? 0.45 : 0.2))); }
  lp(sr, B, 150);
  const sh = buf(sr, dur), f0 = kind === "rewind" ? 430 : kind === "warp" ? 610 : 340;
  bell(sr, sh, hit, f0, 0.25, big ? 1 : 0.45);
  bell(sr, sh, hit + 0.002, f0 * 1.007, 0.15, big ? 1 : 0.45);                 // two near-identical: they beat slowly
  // the inhale before it: the hit's own reverb, reversed
  if (hit > 0) {
    const pre = buf(sr, 1.2); bell(sr, pre, 0, f0 * 2, 0.2, 0.5); burst(r, sr, pre, 0, 0.6, t => Math.exp(-t / 0.15), 0.3);
    const [pl, pr] = place(sr, r, pre, { wet: 0.8, room: 0.9 }), rv = reverse(pl.map((v, i) => (v + pr[i]) / 2));
    const m = Math.round(hit * sr), off = rv.length - m;
    for (let i = 0; i < m; i++) C[i] += rv[off + i] * 1.6 * Math.pow(i / m, 1.5);
  }
  if (kind === "rewind") {
    // tape dragged backwards
    const w = white(r, n); for (let i = 0; i < n; i++) { const t = i / sr - hit; w[i] *= t < 0 || t > 0.5 ? 0 : Math.sin(Math.PI * t / 0.5) * 0.4; }
    sweep(sr, w, "bandpass", t => 3000 * Math.exp(-Math.max(0, t - hit) / 0.2) + 300, 3);
    for (let i = 0; i < n; i++) C[i] += w[i];
  }
  const M = mix(n, [C, 1], [B, 1.2], [sh, 1]);
  normalize(1, M); softclip(M, 1.3);
  return finish(sr, place(sr, r, M, { wet: 0.38, room: 0.92, damp: 0.35, pre: 0.03 }), 0.92, 0.4);
}
function stopOut(sr, r, kind) {
  const dur = 0.75, n = Math.round(dur * sr), N = pink(r, n);
  for (let i = 0; i < n; i++) { const t = i / sr; N[i] *= t < 0.06 ? t / 0.06 : Math.exp(-(t - 0.06) / 0.17); }
  sweep(sr, N, "bandpass", kind === "rewind" ? t => 500 + 3200 * (1 - Math.exp(-t / 0.2)) : t => 300 + 3800 * Math.exp(-t / 0.15), 1.1);
  normalize(1, N);
  return finish(sr, place(sr, r, N, { wet: 0.2 }), 0.85, 0.1);
}
function tick(sr, r) {
  const dur = 0.25, C = buf(sr, dur);
  knock(C, sr, 0.001, [[r.range(2900, 3300), 0.03, 1], [r.range(4500, 5000), 0.02, 0.6], [r.range(7600, 8200), 0.012, 0.3], [r.range(560, 640), 0.04, 0.5]], 1);
  normalize(1, C);
  return finish(sr, place(sr, r, C, { wet: 0.2, room: 0.9 }), 0.8, 0.05);
}

/* ── interface ──────────────────────────────────────────────────────────── */
function ui(sr, r, kind) {
  const dur = { click: 0.12, back: 0.14, denied: 0.3, count: 0.5, go: 0.9 }[kind], C = buf(sr, dur);
  if (kind === "click") knock(C, sr, 0, [[2350, 0.014, 1], [5100, 0.007, 0.4], [900, 0.01, 0.3]], 1);
  if (kind === "back") knock(C, sr, 0, [[1500, 0.018, 1], [3300, 0.009, 0.4]], 1);
  if (kind === "denied") { knock(C, sr, 0, [[210, 0.06, 1], [470, 0.03, 0.5]], 1); knock(C, sr, 0.09, [[190, 0.07, 1], [430, 0.03, 0.5]], 1); }
  if (kind === "count" || kind === "go") {
    const f = kind === "go" ? 1760 : 880, len = kind === "go" ? 0.42 : 0.15;
    for (let i = 0; i < C.length; i++) {
      const t = i / sr, e = t < 0.004 ? t / 0.004 : t < len ? 1 : Math.exp(-(t - len) / 0.02);
      C[i] = (Math.sin(TAU * f * t) + 0.18 * Math.sin(TAU * f * 2 * t) + 0.08 * Math.sin(TAU * f * 3 * t)) * e * 0.5;
    }
  }
  normalize(1, C);
  return finish(sr, place(sr, r, C, { early: [], wet: kind === "go" || kind === "count" ? 0.12 : 0.04 }), 0.75, 0.03);
}
function chime(sr, r, kind) {
  const dur = kind === "star" ? 3.2 : 2.6, n = Math.round(dur * sr), C = buf(sr, dur);
  if (kind === "star") {
    // the heat going up a notch: a deep struck thud, a low gong, sizzle
    blast(sr, C, 0.001, 0.014, 0.7, 1.3); lp(sr, C, 200);
    for (const [f, d, a] of [[55, 2.0, 0.5], [110.6, 1.4, 0.35], [165.3, 1.0, 0.22], [222, 0.7, 0.15], [331, 0.5, 0.08]]) ping(C, sr, 0.002, f, d, a);
    const s = white(r, n); for (let i = 0; i < n; i++) s[i] *= Math.exp(-i / sr / 0.35) * 0.06; hp(sr, s, 4000);
    for (let i = 0; i < n; i++) C[i] += s[i];
  } else {
    const notes = kind === "mission" ? [587.3, 880, 1174.7, 1760] : [740, 988];
    notes.forEach((f, k) => bell(sr, C, k * 0.075, f, 0.3, 0.7));
  }
  normalize(1, C);
  return finish(sr, place(sr, r, C, { wet: 0.3, room: 0.88 }), 0.8, 0.3);
}

/* ── loops ──────────────────────────────────────────────────────────────── */
function rain(sr, r) {
  const dur = 8.25, n = Math.round(dur * sr), out = [];
  for (let c = 0; c < 2; c++) {
    const bed = pink(r, n); hp(sr, bed, 400); lp(sr, bed, 7000); gain(bed, 0.22);
    const wash = brown(r, n); lp(sr, wash, 350); gain(wash, 0.02);
    const d = new Float32Array(n);
    for (let k = 0; k < 1500 * dur; k++) ping(d, sr, r() * (dur - 0.01), logR(r, 2000, 9000), r.range(0.001, 0.005), Math.pow(r(), 3) * 0.12);
    for (let k = 0; k < 3 * dur; k++) ping(d, sr, r() * (dur - 0.05), r.range(500, 1400), r.range(0.02, 0.04), r.range(0.03, 0.09));     // gutters dripping
    out.push(loopify(sr, mix(n, [bed, 1], [wash, 1], [d, 1]), 0.25));
  }
  normalize(0.7, ...out); return out;
}
function city(sr, r) {
  const dur = 10.4, n = Math.round(dur * sr), out = [];
  for (let c = 0; c < 2; c++) {
    const B = brown(r, n), w = wobble(r, sr, n, 0.35), P = pink(r, n);
    lp(sr, B, 170); lp(sr, P, 900); hp(sr, P, 120);
    for (let i = 0; i < n; i++) B[i] *= 1 + 0.35 * w[i];
    out.push(loopify(sr, mix(n, [B, 1], [P, 0.12]), 0.4));
  }
  normalize(0.7, ...out); return out;
}
function road(sr, r) {
  const dur = 4.25, n = Math.round(dur * sr), P = pink(r, n), B = brown(r, n), g = buf(sr, dur);
  bp(sr, P, 520, 0.5); lp(sr, B, 170);
  grains(r, sr, g, Math.round(140 * dur), 0, dur - 0.01, 1, 0.3, [0.0005, 0.002]); lp(sr, g, 1200);
  const M = loopify(sr, mix(n, [P, 1], [B, 0.9], [g, 0.6]), 0.25);
  normalize(0.7, M); return [M];
}
/* Tyre squeal: rubber sticking and slipping a thousand times a second, the
   rate wandering as the load does. */
function skid(sr, r) {
  const dur = 3.25, n = Math.round(dur * sr), S = new Float32Array(n), w = wobble(r, sr, n, 9), am = wobble(r, sr, n, 13);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const f = 960 + 120 * w[i]; ph += f / sr; if (ph >= 1) ph -= 1;
    S[i] = (Math.pow(ph, 3) * 2 - 0.5) * (1 + 0.35 * am[i]) + (r() - 0.5) * 0.35;
  }
  bp(sr, S, 1150, 1.3); filt(sr, S, "peak", 2300, 2, 4);
  const G = white(r, n); bp(sr, G, 420, 0.8); gain(G, 0.25);
  const M = loopify(sr, mix(n, [S, 1], [G, 1]), 0.25);
  normalize(0.7, M); return [M];
}
/* Rocket / afterburner: broadband roar, and the crackle -- sharp one-sided
   pressure spikes -- that makes it sound like burning rather than hiss. */
function roar(sr, r, crack, peakF, bw = 1) {
  const dur = 4.25, n = Math.round(dur * sr), out = [];
  for (let c = 0; c < 2; c++) {
    const P = pink(r, n), B = brown(r, n), K = buf(sr, dur), w = wobble(r, sr, n, 0.5);
    bp(sr, P, peakF, 0.45); lp(sr, B, 280);
    for (let k = 0; k < crack * dur; k++) { const t = r() * (dur - 0.01); burst(r, sr, K, t, 0.0012, tt => Math.exp(-tt / 0.0003) * (1 + r()), Math.pow(r(), 2) * 0.9); }
    for (let i = 0; i < n; i++) K[i] = Math.abs(K[i]);
    hp(sr, K, 1000);
    const M = mix(n, [P, 1.3], [B, bw], [K, 0.7]); for (let i = 0; i < n; i++) M[i] *= 1 + 0.15 * w[i];
    out.push(loopify(sr, M, 0.25));
  }
  normalize(0.7, ...out); return out;
}
function jetLoop(sr, r) {
  const [L, R] = roar(sr, r, 160, 1100, 0.35), n = L.length;
  // the fan: blade-passing tones, buzzing as they beat
  for (let i = 0; i < n; i++) { const t = i / sr; const v = 0.03 * Math.sin(TAU * 1840 * t) + 0.018 * Math.sin(TAU * 3680 * t + 0.4) + 0.01 * Math.sin(TAU * 1846 * t); L[i] += v; R[i] += v; }
  normalize(0.7, L, R); return [L, R];
}
/* Rotor: four blades at 4.5 rev/s slap the air 18 times a second; tail
   rotor buzzing over it; the turbine whining at the top. Exactly 2 s, so
   every periodic part loops on itself. */
function heli(sr, r) {
  const dur = 2.25, n = Math.round(dur * sr), C = buf(sr, dur), tail = buf(sr, dur), wash = pink(r, n);
  for (let k = 0; k < 18 * dur; k++) {
    const t = k / 18, a = 1 + 0.12 * r.g();
    blast(sr, C, t, 0.0032, a, 1.4);
    burst(r, sr, C, t, 0.014, tt => Math.sin(Math.PI * tt / 0.014), 0.35 * a);
  }
  lp(sr, C, 900, 0.7);
  for (let k = 0; k < 92 * dur; k++) blast(sr, tail, k / 92, 0.0012, 0.6, 1.5);
  lp(sr, tail, 700);
  for (let i = 0; i < n; i++) { const t = i / sr; wash[i] *= 0.6 + 0.4 * Math.pow(Math.cos(Math.PI * 18 * t), 2); }
  lp(sr, wash, 520);
  const M = mix(n, [C, 1], [tail, 0.35], [wash, 0.6]);
  for (let i = 0; i < n; i++) { const t = i / sr; M[i] += 0.012 * Math.sin(TAU * 6150 * t) + 0.008 * Math.sin(TAU * 3075 * t); }
  const L = loopify(sr, M, 0.25);
  normalize(0.75, L); return [L];
}

/* name -> [variants, render(sr, r, k), rate] in the order they're needed.
   rate 0.5: dark sounds with nothing up top, baked at half the sample rate
   (half the memory; the browser resamples on play). */
export const BANK = {
  crash0: [3, (sr, r, k) => crash(sr, r, 0, k)], crash1: [3, (sr, r, k) => crash(sr, r, 1, k)], crash2: [3, (sr, r, k) => crash(sr, r, 2, k)],
  ui_click: [1, (sr, r) => ui(sr, r, "click")], ui_back: [1, (sr, r) => ui(sr, r, "back")], ui_denied: [1, (sr, r) => ui(sr, r, "denied")],
  ui_count: [1, (sr, r) => ui(sr, r, "count")], ui_go: [1, (sr, r) => ui(sr, r, "go")],
  road: [1, road, 0.5], skid: [1, skid], rain: [1, rain], city: [1, city, 0.5],
  backfire: [6, backfire], blowoff: [3, blowoff], land: [3, land, 0.5], whoosh: [4, whoosh],
  boomM: [3, (sr, r) => explosion(sr, r, 0.72), 0.5], boomL: [3, (sr, r) => explosion(sr, r, 1), 0.5], boomS: [3, (sr, r) => explosion(sr, r, 0.45), 0.5],
  smash_pole: [3, (sr, r) => smash(sr, r, "pole")], smash_box: [3, (sr, r) => smash(sr, r, "box")], smash_glass: [2, (sr, r) => smash(sr, r, "glass")],
  smash_plastic: [3, (sr, r) => smash(sr, r, "plastic")], smash_concrete: [2, (sr, r) => smash(sr, r, "concrete")],
  smash_wood: [2, (sr, r) => smash(sr, r, "wood")], smash_hydrant: [2, (sr, r) => smash(sr, r, "hydrant")],
  gun_rifle: [5, (sr, r) => gunshot(sr, r, "rifle")], gun_cannon: [4, (sr, r) => gunshot(sr, r, "cannon")], gun_tank: [3, (sr, r) => gunshot(sr, r, "tank"), 0.5],
  impact: [6, impact], incoming: [3, incoming], brrt: [2, brrt, 0.5],
  heli: [1, heli, 0.5], rocket: [1, (sr, r) => roar(sr, r, 260, 650, 0.7), 0.5], jet: [1, jetLoop],
  spark: [6, spark], zap: [3, zap],
  stop_freeze: [1, (sr, r) => stopHit(sr, r, "freeze")], stop_rewind: [1, (sr, r) => stopHit(sr, r, "rewind")], stop_warp: [2, (sr, r) => stopHit(sr, r, "warp")],
  stopOut_freeze: [1, (sr, r) => stopOut(sr, r, "freeze")], stopOut_rewind: [1, (sr, r) => stopOut(sr, r, "rewind")], tick: [2, tick],
  chime_star: [1, (sr, r) => chime(sr, r, "star")], chime_mission: [1, (sr, r) => chime(sr, r, "mission")], chime_other: [1, (sr, r) => chime(sr, r, "other")]
};
export const rateOf = (name, sr) => Math.round(sr * (BANK[name][2] || 1));
export function render(name, sr, k) {
  const fn = BANK[name][1]; sr = rateOf(name, sr);
  let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return fn(sr, rng(h + k * 7919 + 1), k);
}
