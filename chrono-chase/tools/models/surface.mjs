/* Details that sit ON a surface instead of being boxes placed near it.

   Every lofted body here is a stack of rings joined vertex to vertex, so the
   true surface at any z is just the two neighbouring rings blended. These
   helpers read that surface back, and `plate` builds a thin solid that hugs
   it: strips, seams, pillars, vents, lamp bands, louvres. Nothing floats over
   a curve or an arch, and nothing pokes through. */

import { Geo, fixWinding, rrect } from "../mesh.mjs";

// ── rings ────────────────────────────────────────────────────────────────
/* stations: [{ z, pts }] in ascending z, the same list handed to loft().
   loft() splits each quad (a = ring s vertex k, b = k+1, c = ring s+1 vertex
   k+1, d = ring s+1 vertex k) along a-c, so the true cut at z also has a
   point on every diagonal. Returning those makes details sit on the actual
   triangles, not on a smooth guess that dips in and out of them. */
function bracket(st, z) {
  if (z <= st[0].z) return [0, 0];
  if (z >= st[st.length - 1].z) return [st.length - 1, 0];
  for (let k = 0; k < st.length - 1; k++) if (z >= st[k].z && z <= st[k + 1].z) return [k, (z - st[k].z) / ((st[k + 1].z - st[k].z) || 1)];
  return [st.length - 1, 0];
}
export function ringAt(st, z) {
  const [s, t] = bracket(st, z);
  if (s >= st.length - 1 || t === 0) return st[s].pts;
  const A = st[s].pts, B = st[s + 1].pts, n = A.length, out = [];
  for (let k = 0; k < n; k++) {
    const a = A[k], d = B[k], c = B[(k + 1) % n];
    out.push([a[0] + (d[0] - a[0]) * t, a[1] + (d[1] - a[1]) * t]);
    out.push([a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t]);
  }
  return out;
}
/* Where a closed ring crosses the horizontal line y: the outermost x on the
   +x side (or -x side with side = -1). null if the line misses. */
export function ringX(pts, y, side = 1) {
  let best = null;
  for (let k = 0; k < pts.length; k++) {
    const [x0, y0] = pts[k], [x1, y1] = pts[(k + 1) % pts.length];
    if ((y0 - y) * (y1 - y) > 0 || y0 === y1) continue;
    const x = x0 + (x1 - x0) * (y - y0) / (y1 - y0);
    if (best === null || x * side > best * side) best = x;
  }
  return best;
}
/* Highest point of the ring above x. */
export function ringY(pts, x) {
  let best = null;
  for (let k = 0; k < pts.length; k++) {
    const [x0, y0] = pts[k], [x1, y1] = pts[(k + 1) % pts.length];
    if ((x0 - x) * (x1 - x) > 0 || x0 === x1) continue;
    const y = y0 + (y1 - y0) * (x - x0) / (x1 - x0);
    if (best === null || y > best) best = y;
  }
  return best;
}
export function ringInside(pts, x, y) {
  let c = false;
  for (let k = 0, j = pts.length - 1; k < pts.length; j = k++) {
    const [xi, yi] = pts[k], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
/* The front-most (dir = 1) or rear-most (dir = -1) z where the solid covers
   (x, y): the nose or tail surface. */
export function endZ(st, x, y, dir = 1, depth = 0.8) {
  const end = dir > 0 ? st[st.length - 1].z : st[0].z;
  if (ringInside(ringAt(st, end), x, y)) return end;
  let out = end, inn = end - dir * (depth || 0.8);
  for (let k = 0; k < 28; k++) {
    const m = (out + inn) / 2;
    if (ringInside(ringAt(st, m), x, y)) inn = m; else out = m;
  }
  return (out + inn) / 2;
}

/* Point on a ring stack at z, a fractional index u along the ring, on the
   loft's own triangles. */
export function ringPoint(st, z, u) {
  const [s, t] = bracket(st, z), A = st[s].pts, n = A.length;
  const k = Math.max(0, Math.min(n - 1, Math.floor(u))), f = Math.max(0, Math.min(1, u - k));
  const at = (P, i) => P[((i % n) + n) % n];
  if (s >= st.length - 1 || t === 0) { const a = at(A, k), b = at(A, k + 1); return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, z]; }
  const B = st[s + 1].pts, a = at(A, k), b = at(A, k + 1), c = at(B, k + 1), d = at(B, k);
  // triangle a-b-c when f >= t, else a-c-d
  const p = f >= t
    ? [a[0] + (b[0] - a[0]) * f + (c[0] - b[0]) * t, a[1] + (b[1] - a[1]) * f + (c[1] - b[1]) * t]
    : [a[0] + (d[0] - a[0]) * t + (c[0] - d[0]) * f, a[1] + (d[1] - a[1]) * t + (c[1] - d[1]) * f];
  return [p[0], p[1], z];
}

// ── a thin solid lying on a surface ─────────────────────────────────────
/* S(a, b) -> [x, y, z] on the surface for a, b in [0, 1]. The plate runs
   from `sink` below the surface to t above it (t may vary: opts.taper(a, b)
   scales it), split na x nb. opts.out(p) points to the outside, so the
   normals are known to face out. */
export function plate(S, na, nb, t, opts = {}) {
  const sink = opts.sink ?? 0.002, taper = opts.taper || (() => 1);
  // the underside is buried in the surface unless the plate is lifted off it
  const bottom = opts.bottom ?? sink < 0;
  const out = opts.out || (p => p);
  const e = 1e-3;
  const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  const nrm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const P = [], N = [], DA = [], DB = [];
  let vote = 0;
  for (let i = 0; i <= na; i++) {
    P.push([]); N.push([]); DA.push([]); DB.push([]);
    for (let j = 0; j <= nb; j++) {
      const a = i / na, b = j / nb, p = S(a, b);
      const da = sub(S(Math.min(1, a + e), b), S(Math.max(0, a - e), b));
      const db = sub(S(a, Math.min(1, b + e)), S(a, Math.max(0, b - e)));
      const n = nrm(cross(da, db)), o = out(p);
      vote += n[0] * o[0] + n[1] * o[1] + n[2] * o[2];
      P[i].push(p); N[i].push(n); DA[i].push(nrm(da)); DB[i].push(nrm(db));
    }
  }
  // one side for the whole plate: the grid's own orientation is consistent,
  // so a per-vertex guess (which can point the wrong way where the outward
  // hint is poor) would only fold single cells over and show as teeth
  if (vote < 0) for (const row of N) for (let j = 0; j < row.length; j++) row[j] = row[j].map(v => -v);
  const g = new Geo();
  const up = (i, j) => { const p = P[i][j], n = N[i][j], h = t * taper(i / na, j / nb); return [p[0] + n[0] * h, p[1] + n[1] * h, p[2] + n[2] * h]; };
  const dn = (i, j) => { const p = P[i][j], n = N[i][j]; return [p[0] - n[0] * sink, p[1] - n[1] * sink, p[2] - n[2] * sink]; };
  // top and bottom faces
  for (const [f, s] of bottom ? [[up, 1], [dn, -1]] : [[up, 1]]) {
    const base = g.vcount;
    for (let i = 0; i <= na; i++) for (let j = 0; j <= nb; j++) { const q = f(i, j), n = N[i][j]; g.v(q[0], q[1], q[2], n[0] * s, n[1] * s, n[2] * s); }
    for (let i = 0; i < na; i++) for (let j = 0; j < nb; j++) {
      const a = base + i * (nb + 1) + j;
      g.quad(a, a + nb + 1, a + nb + 2, a + 1);
    }
  }
  // four walls, each facing away from the plate
  const wall = (cells, dir) => {
    const base = g.vcount;
    for (const [i, j] of cells) {
      const d = dir(i, j), q0 = dn(i, j), q1 = up(i, j);
      g.v(q0[0], q0[1], q0[2], d[0], d[1], d[2]); g.v(q1[0], q1[1], q1[2], d[0], d[1], d[2]);
    }
    for (let k = 0; k < cells.length - 1; k++) { const a = base + k * 2; g.quad(a, a + 2, a + 3, a + 1); }
  };
  // edges under ~5 mm tall are not worth their triangles: from any distance
  // a seam or a decal reads the same without them
  if (opts.walls ?? (t + Math.max(0, sink) >= 0.005)) {
    const neg = v => v.map(x => -x);
    wall([...Array(na + 1).keys()].map(i => [i, 0]), (i, j) => neg(DB[i][j]));
    wall([...Array(na + 1).keys()].map(i => [i, nb]), (i, j) => DB[i][j]);
    wall([...Array(nb + 1).keys()].map(j => [0, j]), (i, j) => neg(DA[i][j]));
    wall([...Array(nb + 1).keys()].map(j => [na, j]), (i, j) => DA[i][j]);
  }
  return fixWinding(g);
}

/* Rounded-rectangle outline, anticlockwise, for extrude(). */
export function rrPoly(w, h, r, seg = 4) {
  r = Math.min(r, w / 2, h / 2);
  const pts = [], cx = w / 2 - r, cy = h / 2 - r;
  for (const [ox, oy, a0] of [[cx, -cy, -Math.PI / 2], [cx, cy, 0], [-cx, cy, Math.PI / 2], [-cx, -cy, Math.PI]])
    for (let k = 0; k <= seg; k++) { const a = a0 + (k / seg) * (Math.PI / 2); pts.push([ox + Math.cos(a) * r, oy + Math.sin(a) * r]); }
  return pts;
}

/* Closed solids: make sure the faces point out (signed volume positive). */
export function solidOut(g) {
  let vol = 0;
  for (let k = 0; k < g.i.length; k += 3) {
    const a = g.i[k] * 3, b = g.i[k + 1] * 3, c = g.i[k + 2] * 3, p = g.p;
    vol += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  if (vol < 0) {
    for (let k = 0; k < g.i.length; k += 3) { const t = g.i[k + 1]; g.i[k + 1] = g.i[k + 2]; g.i[k + 2] = t; }
    for (let k = 0; k < g.n.length; k++) g.n[k] = -g.n[k];
  }
  return g;
}

/* Closed lathe: profile [[r, y], ...] traced round once (first point is not
   repeated), spun about Y. Smooth where the profile is smooth, creased where
   it turns sharply (crease angle in radians). */
export function latheSolid(profile, seg = 24, crease = 0.6) {
  const g = new Geo(), n = profile.length;
  // per profile vertex: split into two if the turn there is sharp
  const segs = [];
  for (let j = 0; j < n; j++) {
    const p = profile[j], q = profile[(j + 1) % n];
    const dr = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dr, dy) || 1;
    segs.push([dy / l, -dr / l]);                  // 2D normal of edge j (r, y)
  }
  const corners = [];
  for (let j = 0; j < n; j++) {
    const a = segs[(j - 1 + n) % n], b = segs[j];
    const turn = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1])));
    if (turn > crease) corners.push({ j, normals: [a, b] });
    else { const m = [a[0] + b[0], a[1] + b[1]], l = Math.hypot(m[0], m[1]) || 1; corners.push({ j, normals: [[m[0] / l, m[1] / l]] }); }
  }
  // a ring of vertices per (profile vertex, normal) pair
  const col = [];                                   // for each edge j: [start column, end column]
  const ringStart = [];
  for (const c of corners) {
    ringStart.push([]);
    for (const nn of c.normals) {
      const base = g.vcount;
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        const [r, y] = profile[c.j];
        g.v(r * ca, y, r * sa, nn[0] * ca, nn[1], nn[0] * sa);
      }
      ringStart[ringStart.length - 1].push(base);
    }
  }
  for (let j = 0; j < n; j++) {
    const A = ringStart[j], B = ringStart[(j + 1) % n];
    const a0 = A[A.length - 1], b0 = B[0];
    for (let k = 0; k < seg; k++) g.quad(a0 + k, b0 + k, b0 + k + 1, a0 + k + 1);
  }
  return solidOut(fixWinding(g));
}

/* A straight bar from p0 to p1: w0/w1 wide at each end (across `side`),
   h0/h1 deep (along `up`). Flat faces, for spokes, struts and stalks. */
export function beam(p0, p1, w0, w1, h0, h1, up = [0, 1, 0]) {
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const nrm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const f = nrm(sub(p1, p0)), s = nrm(cross(f, up)), u = cross(s, f);
  const corner = (p, w, h, a, b) => [p[0] + s[0] * w / 2 * a + u[0] * h / 2 * b, p[1] + s[1] * w / 2 * a + u[1] * h / 2 * b, p[2] + s[2] * w / 2 * a + u[2] * h / 2 * b];
  const A = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => corner(p0, w0, h0, a, b));
  const B = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => corner(p1, w1, h1, a, b));
  const g = new Geo();
  const face = (q, n) => { const b = g.vcount; for (const v of q) g.v(v[0], v[1], v[2], n[0], n[1], n[2]); g.quad(b, b + 1, b + 2, b + 3); };
  const nOf = (a, b, c) => nrm(cross(sub(b, a), sub(c, a)));
  const quads = [[A[0], A[1], A[2], A[3]], [B[3], B[2], B[1], B[0]], [A[0], B[0], B[1], A[1]], [A[1], B[1], B[2], A[2]], [A[2], B[2], B[3], A[3]], [A[3], B[3], B[0], A[0]]];
  const c = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2];
  for (const q of quads) {
    let n = nOf(q[0], q[1], q[2]);
    const m = [(q[0][0] + q[2][0]) / 2 - c[0], (q[0][1] + q[2][1]) / 2 - c[1], (q[0][2] + q[2][2]) / 2 - c[2]];
    if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < 0) n = n.map(v => -v);
    face(q, n);
  }
  return fixWinding(g);
}

/* The same lofted surface, cut finer: every ring edge split into `sub`
   pieces and extra rings every <= dz between stations, all lying on the
   original bilinear patches. Details laid on a coarse, twisted loft cut
   chords through its folds and show as a sawtooth; on the fine one the
   folds are under a millimetre. A point at u on the coarse rings is at
   u * sub on these. */
export function densify(st, dz, sub) {
  const ring = pts => {
    const n = pts.length, out = [];
    for (let k = 0; k < n; k++) {
      const a = pts[k], b = pts[(k + 1) % n];
      for (let j = 0; j < sub; j++) out.push([a[0] + (b[0] - a[0]) * j / sub, a[1] + (b[1] - a[1]) * j / sub]);
    }
    return out;
  };
  const out = [];
  for (let s = 0; s < st.length; s++) {
    const A = ring(st[s].pts);
    out.push({ z: st[s].z, pts: A });
    if (s === st.length - 1) break;
    const B = ring(st[s + 1].pts), m = Math.max(1, Math.ceil(Math.abs(st[s + 1].z - st[s].z) / dz));
    for (let i = 1; i < m; i++) {
      const t = i / m;
      out.push({ z: st[s].z + (st[s + 1].z - st[s].z) * t, pts: A.map((p, k) => [p[0] + (B[k][0] - p[0]) * t, p[1] + (B[k][1] - p[1]) * t]) });
    }
  }
  return out;
}
