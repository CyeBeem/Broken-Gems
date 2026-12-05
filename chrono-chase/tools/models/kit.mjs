/* Detailing kit for lofted vehicles: every trim, lamp, seam and panel is
   built ON the body or glass surface, read back from the same rings the
   loft is made of, so nothing floats over a curve or across an arch.

     const K = bodyKit(node, stations)       // lowerBodyStations(...) or any loft rings
     K.side(mat, s, z0, z1, y0, y1, t)       // on the flank, s = +1 left / -1 right
     K.end(mat, dir, x0, x1, y0, y1, t)      // on the nose (dir +1) or tail (dir -1)
     K.top(mat, z0, z1, x0, x1, t)           // on the bonnet / deck

     const C = cabinKit(node, cab, rTop)     // greenhouse stations [z, wb, wt, yb, yt]
     C.on(mat, z0, z1, u0, u1, t)            // on the glass; u runs round the ring:
                                             // 0 = left sill, 1..4 the left roof
                                             // corner, 5..8 the right, 9 right sill
*/

import { X, roundBox, loft } from "../mesh.mjs";
import { ringAt, ringX, ringY, endZ, ringPoint, plate, densify } from "./surface.mjs";

const PI = Math.PI;
const lerp = (a, b, t) => a + (b - a) * t;
const steps = (d, per) => Math.max(1, Math.ceil(Math.abs(d) / per));
/* Grid lines for a plate on S: start with the two edges and split any
   span whose chord sags more than tol from the surface (checked along
   b = 0, 0.5, 1). Flat runs stay one cell; a bend gets cut where it bends,
   so a crease (a lamp wrapping off the flat nose cap) lands on a grid line. */
function breaks(S, alongA, tol, depth = 7) {
  const P = (u, v) => alongA ? S(u, v) : S(v, u);
  const out = [0];
  const sag = (u0, u1) => {
    for (const v of [0, 0.5, 1]) {
      const p0 = P(u0, v), p1 = P(u1, v);
      for (const f of [0.25, 0.5, 0.75]) {
        const q = P(u0 + (u1 - u0) * f, v), m = [p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f, p0[2] + (p1[2] - p0[2]) * f];
        if (Math.hypot(q[0] - m[0], q[1] - m[1], q[2] - m[2]) > tol) return true;
      }
    }
    return false;
  };
  const rec = (u0, u1, d) => {
    if (d < depth && sag(u0, u1)) { const m = (u0 + u1) / 2; rec(u0, m, d + 1); rec(m, u1, d + 1); }
    else out.push(u1);
  };
  rec(0, 1, 0);
  return out;
}
// piecewise-linear remap of 0..1 onto the break list, so grid lines land on it
const remap = B => a => { const x = a * (B.length - 1), k = Math.min(B.length - 2, Math.floor(x)); return B[k] + (B[k + 1] - B[k]) * (x - k); };
// a plate on S with its grid fitted to the surface: sag held under a third of its thickness
function fitted(node, mat, S, t, o) {
  const tol = Math.max(0.0008, t * 0.3);
  const A = breaks(S, true, tol), B = breaks(S, false, tol), ma = remap(A), mb = remap(B);
  return node.put(mat, plate((a, b) => S(ma(a), mb(b)), A.length - 1, B.length - 1, t, o));
}

export function bodyKit(node, BS) {
  // the flank's lowest and highest y at z on side s (the arches lift the bottom)
  const span = (z, s) => {
    const pts = ringAt(BS, z);
    let mx = 0; for (const [x] of pts) mx = Math.max(mx, x * s);
    let lo = 1e9, hi = -1e9;
    for (const [x, y] of pts) if (x * s > mx * 0.8) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
    return [lo, hi];
  };
  const sideAt = (z, y, s) => {
    const [lo, hi] = span(z, s), yy = Math.min(hi - 1e-4, Math.max(lo + 1e-4, y));
    return [ringX(ringAt(BS, z), yy, s), yy, z];
  };
  const topAt = (z, x) => [x, ringY(ringAt(BS, z), x), z];
  const K = {
    BS, span, sideAt, topAt,
    side: (mat, s, z0, z1, y0, y1, t, o = {}) =>
      fitted(node, mat, (a, b) => sideAt(lerp(z0, z1, a), lerp(y0, y1, b), s), t, Object.assign({ out: () => [s, 0, 0] }, o)),
    top: (mat, z0, z1, x0, x1, t, o = {}) =>
      fitted(node, mat, (a, b) => topAt(lerp(z0, z1, a), lerp(x0, x1, b)), t, Object.assign({ out: () => [0, 1, 0] }, o)),
    // on the nose / tail over any (x, y) patch F(a, b): canopies and the like
    endOn: (mat, dir, F, t, o = {}) =>
      fitted(node, mat, (a, b) => { const [x, y] = F(a, b); return [x, y, endZ(BS, x, y, dir, o.depth)]; }, t, Object.assign({ out: () => [0, 0, dir] }, o)),
    end: (mat, dir, x0, x1, y0, y1, t, o = {}) =>
      fitted(node, mat, (a, b) => { const x = lerp(x0, x1, a), y = lerp(y0, y1, b); return [x, y, endZ(BS, x, y, dir)]; }, t, Object.assign({ out: () => [0, 0, dir] }, o)),
    // a thin seam line: door shut lines and the like
    // (raised just past a livery panel, so they show through it too)
    seamV: (s, z, y0, y1) => K.side("plastic_black", s, z - 0.003, z + 0.003, y0, y1, 0.0045, { walls: false }),
    seamH: (s, z0, z1, y) => K.side("plastic_black", s, z0, z1, y - 0.003, y + 0.003, 0.0045, { walls: false })
  };
  return K;
}

/* The glass greenhouse, cut fine so trims can lie on it, plus the trims
   every car shares. Rings match parts.greenhouse(): seg 3 corners. */
export function cabinKit(node, cab, rTop = 0.07, fine = { dz: 0.1, sub: 2 }) {
  const SUB = fine.sub;
  const GS = cab.map(([z, wb, wt, yb, yt]) => {
    const pts = [], hb = wb / 2, ht = wt / 2, r = Math.min(rTop, (yt - yb) * 0.6, ht);
    pts.push([hb, yb]);
    for (let k = 0; k <= 3; k++) { const a = (k / 3) * (PI / 2); pts.push([ht - r + Math.cos(a) * r, yt - r + Math.sin(a) * r]); }
    for (let k = 0; k <= 3; k++) { const a = PI / 2 + (k / 3) * (PI / 2); pts.push([-ht + r + Math.cos(a) * r, yt - r + Math.sin(a) * r]); }
    pts.push([-hb, yb]);
    return { z, pts };
  }).sort((a, b) => a.z - b.z);
  const GD = densify(GS, fine.dz, SUB);
  node.put("glass", loft(GD));
  const yMid = cab.reduce((m, c) => m + (c[3] + c[4]) / 2, 0) / cab.length;
  const out = p => [p[0], p[1] - yMid, 0];
  const C = {
    GS, GD,
    mirrorU: u => 9 - u,
    at: (z, u) => ringPoint(GD, z, u * SUB),
    on: (mat, z0, z1, u0, u1, t, o = {}) => {
      const zf = typeof z0 === "function" ? z0 : () => z0, zb = typeof z1 === "function" ? z1 : () => z1;
      node.put(mat, plate((a, b) => ringPoint(GD, lerp(zf(b), zb(b), a), lerp(u0, u1, b) * SUB),
        Math.max(2, steps(zb(0.5) - zf(0.5), fine.dz)), Math.max(1, steps(u1 - u0, 1 / SUB)), t, Object.assign({ out, sink: 0.001 }, o)));
    },
    both: (fn) => { for (const s of [1, -1]) fn(s, s > 0 ? (a, b) => [a, b] : (a, b) => [9 - b, 9 - a]); }
  };
  return C;
}

/* The standard trim on a car greenhouse from cabin(): body-colour roof and
   C-pillars, black A/B-pillars, screen surround, drip rails and sills.
   z: { A: screen base, B: screen top, C: roof back, D: rear base }. */
export function cabinTrim(C, z, paint, o = {}) {
  const { A, B, Cz, D } = { A: z.A, B: z.B, Cz: z.C, D: z.D };
  C.on(o.roofPaint || paint, Cz - 0.02, B + 0.02, 0.95, 8.05, 0.005);                  // roof panel over both corners
  C.on("plastic_black", A - 0.07, A, 0.9, 8.1, 0.006);                                  // cowl under the screen
  C.on("plastic_black", B, B + 0.05, 1.5, 7.5, 0.006);                                  // screen header
  C.both((s, U) => {
    C.on("plastic_black", B, A, ...U(0.9, 2.2), 0.006);                                 // A-pillar
    C.on("plastic_black", D, A, ...U(0, 0.09), 0.006);                                  // window sill
    C.on("plastic_black", Cz, B, ...U(0.86, 1.02), 0.008);                              // drip rail
    if (o.bz != null) C.on("plastic_black", o.bz - 0.045, o.bz + 0.045, ...U(0, 1.0), 0.006);   // B-pillar
    // C-pillar in body colour, its front edge raked forward at the top
    const cb = o.cBot ?? lerp(D, Cz, 0.62), ct = o.cTop ?? Cz - 0.04;
    C.on(paint, b => lerp(cb, ct, s > 0 ? b : 1 - b), D, ...U(0, 1.02), 0.005);
    // rear screen surround up the pillar edge
    C.on("plastic_black", D, Cz, ...U(1.6, 2.2), 0.006);
  });
  C.on("plastic_black", D, D + 0.05, 1.6, 7.4, 0.006);                                  // under the rear screen
}

/* Door mirror on the door top just behind the A-pillar: sail, arm,
   housing, glass. y is the door-top height there, x the flank. */
export function doorMirror(node, s, x, y, z, paint, size = 1) {
  const k = size;
  node.put(paint, roundBox(0.035, 0.1 * k, 0.09 * k, 0.012, 1), X().t(s * (x - 0.005), y + 0.035 * k, z));
  node.put(paint, roundBox(0.11 * k, 0.034 * k, 0.05 * k, 0.014, 1), X().t(s * (x + 0.05 * k), y + 0.07 * k, z - 0.01));
  node.put(paint, roundBox(0.16 * k, 0.09 * k, 0.1 * k, 0.024 * k, 2), X().t(s * (x + 0.14 * k), y + 0.08 * k, z - 0.015));
  node.put("chrome", roundBox(0.126 * k, 0.06 * k, 0.006, 0.002, 1), X().t(s * (x + 0.14 * k), y + 0.08 * k, z - 0.015 - 0.05 * k + 0.0005));
}
