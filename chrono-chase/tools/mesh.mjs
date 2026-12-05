/* A small modelling kit for Chrono Chase.

   Everything in models/ is built by the scripts in tools/models/ using this
   file, then written out as ordinary binary glTF (.glb) so the game, Blender
   or any other viewer can open them. Units are metres, Y is up, and every
   vehicle faces +Z.

   Geometry is gathered per material on each node, so a finished model is a
   handful of draw calls rather than one per part. */

import fs from "node:fs";
import path from "node:path";

// ── 4x4 matrices, column major like glTF ────────────────────────────────────
export function mat() { return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; }
function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}
const T = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const S = (x, y, z) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
const RX = a => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]; };
const RY = a => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; };
const RZ = a => { const c = Math.cos(a), s = Math.sin(a); return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; };

/* Fluent transform. Operations apply in the order they are called, so
   X().ry(0.3).t(0, 1, 0) turns the part in place and then moves it, while
   X().t(2, 0, 0).ry(a) moves it out and then swings it round the origin
   (how rotor blades and wheel spokes are laid out). */
export class Xf {
  constructor() { this.m = mat(); }
  t(x, y, z) { this.m = mul(T(x, y, z), this.m); return this; }
  s(x, y, z) { if (y === undefined) { y = x; z = x; } this.m = mul(S(x, y, z), this.m); return this; }
  rx(a) { this.m = mul(RX(a), this.m); return this; }
  ry(a) { this.m = mul(RY(a), this.m); return this; }
  rz(a) { this.m = mul(RZ(a), this.m); return this; }
}
export const X = () => new Xf();

function normalMatrix(m) {
  // inverse transpose of the upper 3x3
  const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], g = m[2], h = m[6], i = m[10];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C || 1e-9;
  return [A / det, B / det, C / det,
    -(b * i - c * h) / det, (a * i - c * g) / det, -(a * h - b * g) / det,
    (b * f - c * e) / det, -(a * f - c * d) / det, (a * e - b * d) / det];
}

// ── geometry ────────────────────────────────────────────────────────────────
export class Geo {
  constructor() { this.p = []; this.n = []; this.i = []; }
  get vcount() { return this.p.length / 3; }
  v(x, y, z, nx, ny, nz) { this.p.push(x, y, z); this.n.push(nx, ny, nz); return this.vcount - 1; }
  tri(a, b, c) { this.i.push(a, b, c); }
  quad(a, b, c, d) { this.i.push(a, b, c, a, c, d); }

  /* Copy another geometry in, through a transform. Flips winding when the
     transform mirrors, so mirrored parts still face outward. */
  add(g, xf) {
    const m = xf ? (xf.m || xf) : mat();
    const nm = normalMatrix(m);
    const det = m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
    const base = this.vcount;
    for (let k = 0; k < g.p.length; k += 3) {
      const x = g.p[k], y = g.p[k + 1], z = g.p[k + 2];
      this.p.push(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]);
      const a = g.n[k], b = g.n[k + 1], c = g.n[k + 2];
      let nx = nm[0] * a + nm[1] * b + nm[2] * c, ny = nm[3] * a + nm[4] * b + nm[5] * c, nz = nm[6] * a + nm[7] * b + nm[8] * c;
      const l = Math.hypot(nx, ny, nz) || 1;
      this.n.push(nx / l, ny / l, nz / l);
    }
    for (let k = 0; k < g.i.length; k += 3) {
      if (det < 0) this.i.push(base + g.i[k], base + g.i[k + 2], base + g.i[k + 1]);
      else this.i.push(base + g.i[k], base + g.i[k + 1], base + g.i[k + 2]);
    }
    return this;
  }

  /* Recompute smooth normals from the faces (used by lofts). */
  smooth() {
    const n = new Array(this.p.length).fill(0);
    for (let k = 0; k < this.i.length; k += 3) {
      const a = this.i[k] * 3, b = this.i[k + 1] * 3, c = this.i[k + 2] * 3;
      const ux = this.p[b] - this.p[a], uy = this.p[b + 1] - this.p[a + 1], uz = this.p[b + 2] - this.p[a + 2];
      const vx = this.p[c] - this.p[a], vy = this.p[c + 1] - this.p[a + 1], vz = this.p[c + 2] - this.p[a + 2];
      const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
      for (const o of [a, b, c]) { n[o] += fx; n[o + 1] += fy; n[o + 2] += fz; }
    }
    for (let k = 0; k < n.length; k += 3) {
      const l = Math.hypot(n[k], n[k + 1], n[k + 2]);
      // a point where the faces cancel out (a lathe tip, a seam) keeps the normal it had
      if (l < 1e-9) { if (Math.hypot(this.n[k], this.n[k + 1], this.n[k + 2]) < 1e-6) { this.n[k] = 0; this.n[k + 1] = 1; this.n[k + 2] = 0; } continue; }
      this.n[k] = n[k] / l; this.n[k + 1] = n[k + 1] / l; this.n[k + 2] = n[k + 2] / l;
    }
    return this;
  }
}

/* Box with rounded edges. r = edge radius, seg = steps around each edge.
   A rounded cube: each face carries its flat part plus half of every
   rounding next to it (out to 45 deg), so the six faces meet without
   overlapping and every quad winds outward by construction. */
export function roundBox(w, h, d, r = 0, seg = 2) {
  const g = new Geo();
  const H = [w / 2, h / 2, d / 2];
  r = Math.min(r, H[0], H[1], H[2]);
  if (r <= 1e-4) return box(w, h, d);
  const inner = H.map(v => v - r);
  // plane coordinates from -H to H; inside the rounding they are spaced so
  // the projected points step evenly in angle
  const coords = ax => {
    const c = [];
    for (let k = 0; k <= seg; k++) c.push(-(inner[ax] + r * Math.tan((Math.PI / 4) * (1 - k / seg))));
    for (let k = inner[ax] > 1e-6 ? 0 : 1; k <= seg; k++) c.push(inner[ax] + r * Math.tan((Math.PI / 4) * (k / seg)));
    return c;
  };
  for (const ax of [0, 1, 2]) {
    const u = (ax + 1) % 3, v = (ax + 2) % 3, cu = coords(u), cv = coords(v);
    for (const sgn of [1, -1]) {
      const base = g.vcount;
      for (let a = 0; a < cu.length; a++) for (let b = 0; b < cv.length; b++) {
        const p = [0, 0, 0];
        p[ax] = sgn * H[ax]; p[u] = cu[a]; p[v] = cv[b];
        const q = p.map((val, k) => Math.max(-inner[k], Math.min(inner[k], val)));
        let o = p.map((val, k) => val - q[k]);
        const l = Math.hypot(o[0], o[1], o[2]) || 1;
        o = o.map(x => x / l);
        g.v(q[0] + o[0] * r, q[1] + o[1] * r, q[2] + o[2] * r, o[0], o[1], o[2]);
      }
      // u x v = the face axis, so this order faces +ax; mirror it for -ax
      const n = cv.length;
      for (let a = 0; a < cu.length - 1; a++) for (let b = 0; b < n - 1; b++) {
        const i0 = base + a * n + b, i1 = i0 + n, i2 = i1 + 1, i3 = i0 + 1;
        if (sgn > 0) g.quad(i0, i1, i2, i3); else g.quad(i0, i3, i2, i1);
      }
    }
  }
  return g;
}

/* Plain box with flat faces. */
export function box(w, h, d) {
  const g = new Geo(), x = w / 2, y = h / 2, z = d / 2;
  const F = [
    [[1, 0, 0], [[x, -y, -z], [x, y, -z], [x, y, z], [x, -y, z]]],
    [[-1, 0, 0], [[-x, -y, z], [-x, y, z], [-x, y, -z], [-x, -y, -z]]],
    [[0, 1, 0], [[-x, y, -z], [-x, y, z], [x, y, z], [x, y, -z]]],
    [[0, -1, 0], [[-x, -y, z], [-x, -y, -z], [x, -y, -z], [x, -y, z]]],
    [[0, 0, 1], [[x, -y, z], [x, y, z], [-x, y, z], [-x, -y, z]]],
    [[0, 0, -1], [[-x, -y, -z], [-x, y, -z], [x, y, -z], [x, -y, -z]]]
  ];
  for (const [nn, q] of F) {
    const b = g.vcount;
    for (const v of q) g.v(v[0], v[1], v[2], nn[0], nn[1], nn[2]);
    g.quad(b, b + 1, b + 2, b + 3);
  }
  return fixWinding(g);
}

/* Make every triangle face the way its vertex normals point. Lets the
   generators above worry about shape and not about winding. */
export function fixWinding(g) {
  for (let k = 0; k < g.i.length; k += 3) {
    const a = g.i[k] * 3, b = g.i[k + 1] * 3, c = g.i[k + 2] * 3;
    const ux = g.p[b] - g.p[a], uy = g.p[b + 1] - g.p[a + 1], uz = g.p[b + 2] - g.p[a + 2];
    const vx = g.p[c] - g.p[a], vy = g.p[c + 1] - g.p[a + 1], vz = g.p[c + 2] - g.p[a + 2];
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    const nx = g.n[a] + g.n[b] + g.n[c], ny = g.n[a + 1] + g.n[b + 1] + g.n[c + 1], nz = g.n[a + 2] + g.n[b + 2] + g.n[c + 2];
    if (fx * nx + fy * ny + fz * nz < 0) { const t = g.i[k + 1]; g.i[k + 1] = g.i[k + 2]; g.i[k + 2] = t; }
  }
  return g;
}

/* Cylinder along Y, centred. */
export function cylinder(rt, rb, h, seg = 16, opts = {}) {
  const g = new Geo(), caps = opts.caps !== false, smooth = opts.smooth !== false;
  const slope = (rb - rt) / h;
  for (let k = 0; k <= seg; k++) {
    const a = (k / seg) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    const l = Math.hypot(1, slope);
    g.v(rb * c, -h / 2, rb * s, c / l, slope / l, s / l);
    g.v(rt * c, h / 2, rt * s, c / l, slope / l, s / l);
  }
  for (let k = 0; k < seg; k++) g.quad(k * 2, k * 2 + 1, k * 2 + 3, k * 2 + 2);
  if (!smooth) flatten(g);
  if (caps) {
    for (const [y, r, ny] of [[h / 2, rt, 1], [-h / 2, rb, -1]]) {
      if (r <= 0) continue;
      const c0 = g.v(0, y, 0, 0, ny, 0);
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * Math.PI * 2;
        g.v(r * Math.cos(a), y, r * Math.sin(a), 0, ny, 0);
      }
      for (let k = 0; k < seg; k++) g.tri(c0, c0 + 1 + k, c0 + 2 + k);
    }
  }
  return fixWinding(g);
}

/* Spin a profile [[radius, y], ...] around Y. */
export function lathe(profile, seg = 20, opts = {}) {
  const g = new Geo(), n = profile.length;
  for (let k = 0; k <= seg; k++) {
    const a = (k / seg) * Math.PI * 2 + (opts.phase || 0), c = Math.cos(a), s = Math.sin(a);
    for (const [r, y] of profile) g.v(r * c, y, r * s, c, 0, s);
  }
  for (let k = 0; k < seg; k++) for (let j = 0; j < n - 1; j++) {
    const a = k * n + j, b = a + n;
    g.quad(a, b, b + 1, a + 1);
  }
  g.smooth();
  // smooth() takes its normals from the winding, which depends on which way
  // the profile runs: vote on the whole surface pointing away from the axis
  // and turn it all round if it points in (else it renders inside out)
  let vote = 0;
  for (let k = 0; k < g.p.length; k += 3) vote += g.n[k] * g.p[k] + g.n[k + 2] * g.p[k + 2];
  if (vote < 0) {
    for (let k = 0; k < g.n.length; k++) g.n[k] = -g.n[k];
    for (let k = 0; k < g.i.length; k += 3) { const t = g.i[k + 1]; g.i[k + 1] = g.i[k + 2]; g.i[k + 2] = t; }
  }
  if (opts.flat) flatten(g);
  return fixWinding(g);
}

/* Torus around Y. arc < 2pi gives a partial ring (wheel arches). */
export function torus(R, r, segR = 24, segr = 8, arc = Math.PI * 2, start = 0) {
  const g = new Geo();
  for (let i = 0; i <= segR; i++) {
    const u = start + (i / segR) * arc, cu = Math.cos(u), su = Math.sin(u);
    for (let j = 0; j <= segr; j++) {
      const v = (j / segr) * Math.PI * 2, cv = Math.cos(v), sv = Math.sin(v);
      g.v((R + r * cv) * cu, r * sv, (R + r * cv) * su, cv * cu, sv, cv * su);
    }
  }
  const m = segr + 1;
  for (let i = 0; i < segR; i++) for (let j = 0; j < segr; j++) {
    const a = i * m + j;
    g.quad(a, a + m, a + m + 1, a + 1);
  }
  return fixWinding(g);
}

/* Loft through closed cross-sections along Z.
   sections: [{ z, pts: [[x, y], ...] }], each ring with the same count,
   listed anticlockwise seen from +Z. Ends are capped flat. */
export function loft(sections, opts = {}) {
  const g = new Geo(), n = sections[0].pts.length;
  // every ring must have the same number of points, or the quads join the wrong vertices
  for (const sec of sections) if (sec.pts.length !== n) throw new Error(`loft: ring at z=${sec.z} has ${sec.pts.length} points, expected ${n}`);
  // A ring corner sharper than opts.crease (radians, default ~55 deg) on any
  // section stays a hard edge: its vertex is split so the smoothing does not
  // smear one face into the next (a glass side shading grey from the sill).
  const crease = opts.crease ?? 0.95, sharp = new Array(n).fill(false);
  for (const sec of sections) for (let k = 0; k < n; k++) {
    const P = sec.pts, p = P[k];
    let i = 1; while (i < n && Math.hypot(P[(k - i + n) % n][0] - p[0], P[(k - i + n) % n][1] - p[1]) < 1e-6) i++;
    let j = 1; while (j < n && Math.hypot(P[(k + j) % n][0] - p[0], P[(k + j) % n][1] - p[1]) < 1e-6) j++;
    const q = P[(k - i + n) % n], r = P[(k + j) % n];
    const ax = p[0] - q[0], ay = p[1] - q[1], bx = r[0] - p[0], by = r[1] - p[1], l = Math.hypot(ax, ay) * Math.hypot(bx, by);
    if (l > 1e-12 && Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / l))) > crease) sharp[k] = true;
  }
  const inC = [], outC = [];
  let m = 0;
  for (let k = 0; k < n; k++) { inC.push(m++); outC.push(sharp[k] ? m++ : inC[k]); }
  for (const sec of sections) for (let k = 0; k < n; k++) { const [x, y] = sec.pts[k]; g.v(x, y, sec.z, 0, 0, 0); if (sharp[k]) g.v(x, y, sec.z, 0, 0, 0); }
  for (let s = 0; s < sections.length - 1; s++) for (let k = 0; k < n; k++) {
    const a = s * m + outC[k], b = s * m + inC[(k + 1) % n], c = b + m, d = a + m;
    g.quad(a, b, c, d);
  }
  g.smooth();
  // The quads all wind the same way, so the side faces either all point out
  // or all point in: decide once, for the whole surface, by a vote of every
  // vertex against its ring's centre. Deciding per vertex (as this used to)
  // flips single triangles wherever a ring is not convex around its centre,
  // and they show as a row of teeth.
  const cz = sections.map(sec => centroid(sec.pts));
  let vote = 0;
  for (let k = 0; k < g.vcount; k++) { const c = cz[Math.floor(k / m)]; vote += (g.p[k * 3] - c[0]) * g.n[k * 3] + (g.p[k * 3 + 1] - c[1]) * g.n[k * 3 + 1]; }
  if (vote < 0) {
    for (let k = 0; k < g.n.length; k++) g.n[k] = -g.n[k];
    for (let k = 0; k < g.i.length; k += 3) { const t = g.i[k + 1]; g.i[k + 1] = g.i[k + 2]; g.i[k + 2] = t; }
  }
  // keep sharp creases where a section is repeated (z equal) by design
  for (const [si, nz] of [[0, -1], [sections.length - 1, 1]]) {
    if ((si === 0 && opts.capStart === false) || (si > 0 && opts.capEnd === false)) continue;
    const sec = sections[si], c = g.v(...centroid(sec.pts), sec.z, 0, 0, nz);
    const base = g.vcount;
    for (const [x, y] of sec.pts) g.v(x, y, sec.z, 0, 0, nz);
    // a cap faces along z: wind each fan triangle to match (the sides are
    // already right, and must not be re-judged by their smoothed normals)
    for (let k = 0; k < n; k++) {
      const p = sec.pts[k], q = sec.pts[(k + 1) % n], [cx, cy] = centroid(sec.pts);
      const fz = (p[0] - cx) * (q[1] - cy) - (p[1] - cy) * (q[0] - cx);
      if (fz * nz >= 0) g.tri(c, base + k, base + (k + 1) % n); else g.tri(c, base + (k + 1) % n, base + k);
    }
  }
  return g;
}
function centroid(pts) { let x = 0, y = 0; for (const p of pts) { x += p[0]; y += p[1]; } return [x / pts.length, y / pts.length]; }
/* Rounded rectangle ring, for car cross-sections. */
export function rrect(w, yBottom, yTop, rb, rt, seg = 3, inset = 0) {
  const pts = [], hw = w / 2;
  const arc = (cx, cy, r, a0, a1) => { for (let k = 0; k <= seg; k++) { const a = a0 + (a1 - a0) * k / seg; pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); } };
  rb = Math.min(rb, hw, (yTop - yBottom) / 2); rt = Math.min(rt, hw, (yTop - yBottom) / 2);
  arc(hw - rb, yBottom + rb, rb, -Math.PI / 2, 0);
  arc(hw - rt - inset, yTop - rt, rt, 0, Math.PI / 2);
  arc(-hw + rt + inset, yTop - rt, rt, Math.PI / 2, Math.PI);
  arc(-hw + rb, yBottom + rb, rb, Math.PI, Math.PI * 1.5);
  return pts;
}

/* Extrude a 2D polygon [[x, y], ...] along Z, centred, flat shaded. */
export function extrude(poly, depth, opts = {}) {
  const g = new Geo(), d = depth / 2;
  const tris = earcut(poly);
  for (const [z, nz] of [[d, 1], [-d, -1]]) {
    const b = g.vcount;
    for (const [x, y] of poly) g.v(x, y, z, 0, 0, nz);
    for (let k = 0; k < tris.length; k += 3) g.tri(b + tris[k], b + tris[k + 1], b + tris[k + 2]);
  }
  for (let k = 0; k < poly.length; k++) {
    const [x0, y0] = poly[k], [x1, y1] = poly[(k + 1) % poly.length];
    let nx = y1 - y0, ny = -(x1 - x0);
    const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
    const b = g.vcount;
    g.v(x0, y0, -d, nx, ny, 0); g.v(x1, y1, -d, nx, ny, 0); g.v(x1, y1, d, nx, ny, 0); g.v(x0, y0, d, nx, ny, 0);
    g.quad(b, b + 1, b + 2, b + 3);
  }
  // side normals assume anticlockwise; flip if the polygon was clockwise
  if (area(poly) < 0) for (let k = 0; k < g.n.length; k += 3) if (Math.abs(g.n[k + 2]) < 0.5) { g.n[k] *= -1; g.n[k + 1] *= -1; }
  return fixWinding(g);
}
function area(poly) { let a = 0; for (let k = 0; k < poly.length; k++) { const [x0, y0] = poly[k], [x1, y1] = poly[(k + 1) % poly.length]; a += x0 * y1 - x1 * y0; } return a / 2; }
function earcut(poly) {
  const idx = poly.map((_, k) => k), out = [];
  const ccw = area(poly) > 0;
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p, a, b, c) => { const d1 = cross(p, a, b), d2 = cross(p, b, c), d3 = cross(p, c, a); return (d1 > 0 && d2 > 0 && d3 > 0) || (d1 < 0 && d2 < 0 && d3 < 0); };
  let guard = 0;
  while (idx.length > 3 && guard++ < 5000) {
    let cut = false;
    for (let k = 0; k < idx.length; k++) {
      const a = poly[idx[(k + idx.length - 1) % idx.length]], b = poly[idx[k]], c = poly[idx[(k + 1) % idx.length]];
      const cr = cross(a, b, c);
      if (ccw ? cr <= 0 : cr >= 0) continue;
      let ok = true;
      for (const j of idx) { const p = poly[j]; if (p === a || p === b || p === c) continue; if (inside(p, a, b, c)) { ok = false; break; } }
      if (!ok) continue;
      out.push(idx[(k + idx.length - 1) % idx.length], idx[k], idx[(k + 1) % idx.length]);
      idx.splice(k, 1); cut = true; break;
    }
    if (!cut) break;
  }
  if (idx.length === 3) out.push(idx[0], idx[1], idx[2]);
  return out;
}

/* Split shared vertices so every triangle is flat shaded. */
export function flatten(g) {
  const p = [], n = [], i = [];
  for (let k = 0; k < g.i.length; k += 3) {
    const a = g.i[k] * 3, b = g.i[k + 1] * 3, c = g.i[k + 2] * 3;
    const ux = g.p[b] - g.p[a], uy = g.p[b + 1] - g.p[a + 1], uz = g.p[b + 2] - g.p[a + 2];
    const vx = g.p[c] - g.p[a], vy = g.p[c + 1] - g.p[a + 1], vz = g.p[c + 2] - g.p[a + 2];
    let fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    // keep the original facing
    const sx = g.n[a] + g.n[b] + g.n[c], sy = g.n[a + 1] + g.n[b + 1] + g.n[c + 1], sz = g.n[a + 2] + g.n[b + 2] + g.n[c + 2];
    if (fx * sx + fy * sy + fz * sz < 0) { fx = -fx; fy = -fy; fz = -fz; }
    const l = Math.hypot(fx, fy, fz) || 1;
    for (const o of [a, b, c]) { p.push(g.p[o], g.p[o + 1], g.p[o + 2]); n.push(fx / l, fy / l, fz / l); i.push(i.length); }
  }
  g.p = p; g.n = n; g.i = i;
  return g;
}

// ── scene graph ─────────────────────────────────────────────────────────────
export class Node {
  constructor(name, t = [0, 0, 0]) { this.name = name; this.t = t; this.r = null; this.children = []; this.parts = new Map(); this.extras = null; }
  /* Add geometry in a material, through an optional transform. */
  put(matName, geo, xf) {
    if (!this.parts.has(matName)) this.parts.set(matName, new Geo());
    this.parts.get(matName).add(geo, xf);
    // tools/audit-models.mjs keeps every part apart, with the line that made it
    if (globalThis.__AUDIT) {
      const where = new Error().stack.split("\n").filter(l => /tools[\\/]models[\\/]/.test(l)).map(l => (l.match(/models[\\/]([\w.]+:\d+)/) || [])[1]).filter(Boolean);
      (this.audit || (this.audit = [])).push({ mat: matName, g: new Geo().add(geo, xf), where });
    }
    return this;
  }
  child(name, t = [0, 0, 0]) { const c = new Node(name, t); this.children.push(c); return c; }
  rotY(a) { this.r = [0, Math.sin(a / 2), 0, Math.cos(a / 2)]; return this; }
  rotX(a) { this.r = [Math.sin(a / 2), 0, 0, Math.cos(a / 2)]; return this; }
}

// ── materials ───────────────────────────────────────────────────────────────
/* Shared library. The game swaps the special ones (paint, glass, emissive
   lights, flashing light bars) for its own materials by name, but these
   values are what any other viewer will show. */
const hex = h => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];
export const MATS = {
  paint_red:     { c: hex(0xB3121E), m: 0.55, r: 0.22 },
  paint_navy:    { c: hex(0x141B2E), m: 0.5, r: 0.3 },
  paint_white:   { c: hex(0xE6E8EC), m: 0.35, r: 0.28 },
  paint_black:   { c: hex(0x0C0D10), m: 0.55, r: 0.25 },
  paint_gray:    { c: hex(0x3A3F48), m: 0.5, r: 0.35 },
  paint_olive:   { c: hex(0x3D4426), m: 0.15, r: 0.7 },
  paint_sand:    { c: hex(0x8C7A55), m: 0.1, r: 0.75 },
  paint_charcoal:{ c: hex(0x22252B), m: 0.3, r: 0.55 },
  paint_yellow:  { c: hex(0xD9A21B), m: 0.3, r: 0.4 },
  glass:         { c: hex(0x0A0E14), m: 0.9, r: 0.05 },
  chrome:        { c: hex(0xC9CED6), m: 1.0, r: 0.12 },
  metal:         { c: hex(0x6B7078), m: 0.85, r: 0.38 },
  metal_dark:    { c: hex(0x2B2E33), m: 0.8, r: 0.45 },
  rubber:        { c: hex(0x111113), m: 0.0, r: 0.92 },
  plastic_black: { c: hex(0x16171A), m: 0.05, r: 0.6 },
  plastic_gray:  { c: hex(0x52565C), m: 0.05, r: 0.55 },
  interior:      { c: hex(0x1A1B1F), m: 0.0, r: 0.8 },
  caliper_red:   { c: hex(0xC4141E), m: 0.3, r: 0.4 },
  concrete:      { c: hex(0x5E6066), m: 0.0, r: 0.9 },
  asphalt:       { c: hex(0x1C1D21), m: 0.0, r: 0.85 },
  wood:          { c: hex(0x5A3D26), m: 0.0, r: 0.8 },
  sign_red:      { c: hex(0xB0141C), m: 0.1, r: 0.45, e: hex(0x6A0A12), s: 0.7 },   // retroreflective
  sign_white:    { c: hex(0xF2F2F2), m: 0.05, r: 0.4, e: hex(0x8A8A8A), s: 0.5 },
  sign_yellow:   { c: hex(0xE8B21C), m: 0.05, r: 0.45 },
  sign_blue:     { c: hex(0x1E4FA8), m: 0.05, r: 0.45 },
  sign_green:    { c: hex(0x1C6B3A), m: 0.05, r: 0.45 },
  stripe_orange: { c: hex(0xE8601C), m: 0.05, r: 0.5 },
  cloth_dark:    { c: hex(0x22262E), m: 0.0, r: 0.95 },
  // emissive -- e is the glow colour, s its strength
  head_light:    { c: hex(0xFFF6E0), m: 0, r: 0.2, e: hex(0xFFF1D6), s: 2.4 },
  tail_light:    { c: hex(0x5A0006), m: 0, r: 0.3, e: hex(0xFF1020), s: 4 },
  signal_amber:  { c: hex(0x5A3000), m: 0, r: 0.3, e: hex(0xFF9A1A), s: 3 },
  lightbar_red:  { c: hex(0x400008), m: 0, r: 0.3, e: hex(0xFF1030), s: 8 },
  lightbar_blue: { c: hex(0x000A40), m: 0, r: 0.3, e: hex(0x1050FF), s: 8 },
  emit_cyan:     { c: hex(0x003038), m: 0, r: 0.3, e: hex(0x22E8FF), s: 5 },
  emit_magenta:  { c: hex(0x380030), m: 0, r: 0.3, e: hex(0xFF2AD4), s: 5 },
  emit_amber:    { c: hex(0x402000), m: 0, r: 0.3, e: hex(0xFFB040), s: 5 },
  emit_white:    { c: hex(0x404040), m: 0, r: 0.3, e: hex(0xFFFFFF), s: 5 },
  emit_green:    { c: hex(0x003010), m: 0, r: 0.3, e: hex(0x30FF70), s: 5 },
  emit_red:      { c: hex(0x400006), m: 0, r: 0.3, e: hex(0xFF2030), s: 5 },
  lamp_warm:     { c: hex(0x806040), m: 0, r: 0.3, e: hex(0xFFC98A), s: 7 },
  lamp_cool:     { c: hex(0x406080), m: 0, r: 0.3, e: hex(0xB8E4FF), s: 7 },
  hover_glow:    { c: hex(0x003040), m: 0, r: 0.3, e: hex(0x30C8FF), s: 7 },
  afterburner:   { c: hex(0x402010), m: 0, r: 0.3, e: hex(0xFF8A30), s: 7 },
  screen_dark:   { c: hex(0x050608), m: 0.2, r: 0.2 }
};

// ── GLB writer ──────────────────────────────────────────────────────────────
export function writeGLB(file, root) {
  const json = { asset: { version: "2.0", generator: "Chrono Chase mesh.mjs" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [], meshes: [], materials: [], accessors: [], bufferViews: [], buffers: [] };
  const chunks = []; let offset = 0;
  const matIndex = new Map();
  const pushView = (typed, target) => {
    const bytes = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad; }
    chunks.push(bytes);
    json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target });
    offset += bytes.length;
    return json.bufferViews.length - 1;
  };
  const material = name => {
    if (matIndex.has(name)) return matIndex.get(name);
    const m = MATS[name] || { c: [1, 0, 1], m: 0, r: 0.5 };
    const out = { name, pbrMetallicRoughness: { baseColorFactor: [...m.c, 1], metallicFactor: m.m, roughnessFactor: m.r } };
    if (m.e) { out.emissiveFactor = m.e; out.extensions = { KHR_materials_emissive_strength: { emissiveStrength: m.s || 1 } }; }
    json.materials.push(out);
    matIndex.set(name, json.materials.length - 1);
    return json.materials.length - 1;
  };
  let tris = 0;
  const visit = node => {
    const out = { name: node.name };
    if (node.t.some(v => v)) out.translation = node.t;
    if (node.r) out.rotation = node.r;
    if (node.extras) out.extras = node.extras;
    const idx = json.nodes.length; json.nodes.push(out);
    if (node.parts.size) {
      const prims = [];
      for (const [mn, g] of node.parts) {
        if (!g.i.length) continue;
        const pos = new Float32Array(g.p), nrm = new Float32Array(g.n);
        const big = g.vcount > 65535;
        const ind = big ? new Uint32Array(g.i) : new Uint16Array(g.i);
        const mn3 = [Infinity, Infinity, Infinity], mx3 = [-Infinity, -Infinity, -Infinity];
        for (let k = 0; k < pos.length; k += 3) for (let a = 0; a < 3; a++) { mn3[a] = Math.min(mn3[a], pos[k + a]); mx3[a] = Math.max(mx3[a], pos[k + a]); }
        json.accessors.push({ bufferView: pushView(pos, 34962), componentType: 5126, count: g.vcount, type: "VEC3", min: mn3, max: mx3 });
        const pa = json.accessors.length - 1;
        /* normals as signed bytes, padded to 4 per vertex: a quarter of the
           size of floats and indistinguishable on screen */
        const q = new Int8Array(g.vcount * 4);
        for (let k = 0; k < g.vcount; k++) {
          let x = nrm[k * 3], y = nrm[k * 3 + 1], z = nrm[k * 3 + 2], l = Math.hypot(x, y, z);
          // never ship a zero-length normal: it turns into NaN light and a white blot on screen
          if (!(l > 1e-6)) { x = 0; y = 1; z = 0; l = 1; }
          q[k * 4] = Math.round(x / l * 127); q[k * 4 + 1] = Math.round(y / l * 127); q[k * 4 + 2] = Math.round(z / l * 127);
        }
        const nv = pushView(q, 34962); json.bufferViews[nv].byteStride = 4;
        json.accessors.push({ bufferView: nv, componentType: 5120, normalized: true, count: g.vcount, type: "VEC3" });
        const na = json.accessors.length - 1;
        json.accessors.push({ bufferView: pushView(ind, 34963), componentType: big ? 5125 : 5123, count: ind.length, type: "SCALAR" });
        prims.push({ attributes: { POSITION: pa, NORMAL: na }, indices: json.accessors.length - 1, material: material(mn) });
        tris += ind.length / 3;
      }
      if (prims.length) { json.meshes.push({ name: node.name, primitives: prims }); out.mesh = json.meshes.length - 1; }
    }
    if (node.children.length) out.children = node.children.map(visit);
    return idx;
  };
  visit(root);
  json.extensionsUsed = ["KHR_mesh_quantization"];
  json.extensionsRequired = ["KHR_mesh_quantization"];
  if (json.materials.some(m => m.extensions)) json.extensionsUsed.push("KHR_materials_emissive_strength");
  const bin = Buffer.concat(chunks);
  const binPad = Buffer.alloc((4 - (bin.length % 4)) % 4);
  json.buffers.push({ byteLength: bin.length + binPad.length });
  let js = Buffer.from(JSON.stringify(json));
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(12); head.writeUInt32LE(0x46546C67, 0); head.writeUInt32LE(2, 4);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(js.length, 0); jh.writeUInt32LE(0x4E4F534A, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bin.length + binPad.length, 0); bh.writeUInt32LE(0x004E4942, 4);
  const all = Buffer.concat([head, jh, js, bh, bin, binPad]);
  all.writeUInt32LE(all.length, 8);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, all);
  return { bytes: all.length, tris };
}
