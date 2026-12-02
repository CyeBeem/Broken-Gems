/* Small maths and randomness helpers used everywhere. */

export const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
/* Frame-rate independent approach: moves `a` toward `b` with a half life. */
export const damp = (a, b, rate, dt) => b + (a - b) * Math.exp(-rate * dt);
export const wrapAngle = a => { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; };
export const angleTo = (from, to) => wrapAngle(to - from);
export const dist2 = (ax, az, bx, bz) => { const dx = ax - bx, dz = az - bz; return dx * dx + dz * dz; };
export const sign = v => v < 0 ? -1 : 1;

/* Integer hash -> [0, 1). Stable across runs, so the city rebuilds
   identically from its seed. */
export function hash2(x, y, s = 0) {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
export function hash1(x, s = 0) { return hash2(x, 0x9e37, s); }

/* Seeded generator for anything that must replay the same way. */
export function rng(seed) {
  let s = seed >>> 0 || 1;
  const f = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
  f.range = (a, b) => a + (b - a) * f();
  f.int = (a, b) => Math.floor(a + (b - a + 1) * f());
  f.pick = arr => arr[Math.floor(f() * arr.length)];
  f.chance = p => f() < p;
  return f;
}

/* Critically damped spring on a scalar, for camera and HUD motion. */
export class Spring {
  constructor(v = 0, freq = 4) { this.v = v; this.vel = 0; this.freq = freq; }
  step(target, dt) {
    const w = this.freq * Math.PI * 2, x = this.v - target;
    const e = Math.exp(-w * dt);
    const nv = (this.vel + w * x) * dt;
    this.v = target + (x + nv) * e;
    this.vel = (this.vel - w * nv) * e;
    return this.v;
  }
}

export const fmtInt = n => Math.round(n).toLocaleString("en-US");
export const now = () => performance.now() / 1000;
