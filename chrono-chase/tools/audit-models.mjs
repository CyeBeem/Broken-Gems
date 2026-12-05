/* Model audit: finds the mistakes that are easy to miss by eye.
     node tools/audit-models.mjs              every model
     node tools/audit-models.mjs player cop   just these

   For every part (each put() call) it reports:
     FLOAT   a thin detail (strip, seam, lens, louvre) with a stretch of it
             not sitting on anything -- e.g. a side strip running across a
             wheel arch, a vent hovering off the bonnet
     LOOSE   a chunky part touching nothing at all
     INSIDE  a closed part whose faces point inward (renders hollow)
     FLIP    single triangles turned the wrong way (show as holes/teeth)
   with the model-file line that made it. */

globalThis.__AUDIT = true;

const only = process.argv.slice(2);
const mods = [await import("./models/player.mjs"), await import("./models/vehicles.mjs"), await import("./models/props.mjs")];
const models = {};
for (const m of mods) Object.assign(models, m.buildAll ? m.buildAll() : { player: m.build() });

// ── maths ──
const qrot = (q, [x, y, z]) => {
  const [qx, qy, qz, qw] = q;
  const ix = qw * x + qy * z - qz * y, iy = qw * y + qz * x - qx * z, iz = qw * z + qx * y - qy * x, iw = -qx * x - qy * y - qz * z;
  return [ix * qw + iw * -qx + iy * -qz - iz * -qy, iy * qw + iw * -qy + iz * -qx - ix * -qz, iz * qw + iw * -qz + ix * -qy - iy * -qx];
};
function closest(p, a, b, c) {
  const sub = (u, v) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]], dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return [a[0] + ab[0] * v, a[1] + ab[1] * v, a[2] + ab[2] * v]; }
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return [a[0] + ac[0] * w, a[1] + ac[1] * w, a[2] + ac[2] * w]; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return [b[0] + (c[0] - b[0]) * w, b[1] + (c[1] - b[1]) * w, b[2] + (c[2] - b[2]) * w]; }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w];
}

// ── gather every part in world space ──
function parts(root) {
  const out = [];
  const walk = (node, T, R) => {
    const t = qrot(R, node.t).map((v, k) => v + T[k]);
    const r = node.r ? mulq(R, node.r) : R;
    for (const pt of node.audit || []) {
      const P = [];
      for (let k = 0; k < pt.g.p.length; k += 3) { const w = qrot(r, [pt.g.p[k], pt.g.p[k + 1], pt.g.p[k + 2]]); P.push([w[0] + t[0], w[1] + t[1], w[2] + t[2]]); }
      // a triangle pointing past the end of the vertex list is itself a bug
      const I = [], bad = [];
      for (let k = 0; k < pt.g.i.length; k += 3) {
        if (pt.g.i[k] < P.length && pt.g.i[k + 1] < P.length && pt.g.i[k + 2] < P.length) I.push(pt.g.i[k], pt.g.i[k + 1], pt.g.i[k + 2]);
        else bad.push(k / 3);
      }
      out.push({ node: node.name, mat: pt.mat, where: pt.where, P, I, badIdx: bad.length });
    }
    for (const c of node.children) walk(c, t, r);
  };
  walk(root, [0, 0, 0], [0, 0, 0, 1]);
  return out;
}
function mulq(a, b) {
  return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
          a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
}

const CELL = 0.1, REACH = 0.1;
function grid(all) {
  const g = new Map();
  all.forEach((pt, pi) => {
    for (let k = 0; k < pt.I.length; k += 3) {
      const a = pt.P[pt.I[k]], b = pt.P[pt.I[k + 1]], c = pt.P[pt.I[k + 2]];
      const lo = [0, 1, 2].map(i => Math.floor((Math.min(a[i], b[i], c[i]) - REACH) / CELL));
      const hi = [0, 1, 2].map(i => Math.floor((Math.max(a[i], b[i], c[i]) + REACH) / CELL));
      for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
        const key = x + "," + y + "," + z;
        if (!g.has(key)) g.set(key, []);
        g.get(key).push([pi, a, b, c]);
      }
    }
  });
  return g;
}
function distTo(g, p, skip, cap) {
  const key = Math.floor(p[0] / CELL) + "," + Math.floor(p[1] / CELL) + "," + Math.floor(p[2] / CELL);
  let best = cap;
  for (const [pi, a, b, c] of g.get(key) || []) {
    if (pi === skip) continue;
    const q = closest(p, a, b, c), d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    if (d < best) best = d;
  }
  return best;
}
function samples(pt) {
  const S = [];
  for (let k = 0; k < pt.I.length; k += 3) {
    const a = pt.P[pt.I[k]], b = pt.P[pt.I[k + 1]], c = pt.P[pt.I[k + 2]];
    const e = Math.max(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]), Math.hypot(b[0] - c[0], b[1] - c[1], b[2] - c[2]));
    const n = Math.min(40, Math.max(1, Math.ceil(e / 0.03)));
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) {
      const u = i / n, v = j / n, w = 1 - u - v;
      S.push([a[0] * w + b[0] * u + c[0] * v, a[1] * w + b[1] * u + c[1] * v, a[2] * w + b[2] * u + c[2] * v]);
    }
  }
  return S;
}
function closedAndVolume(pt) {
  const key = p => p.map(v => Math.round(v * 1e4)).join(",");
  const id = new Map(), w = pt.P.map(p => { const k = key(p); if (!id.has(k)) id.set(k, id.size); return id.get(k); });
  const edges = new Map(), dir = new Map();
  let vol = 0;
  for (let k = 0; k < pt.I.length; k += 3) {
    const ids = [w[pt.I[k]], w[pt.I[k + 1]], w[pt.I[k + 2]]];
    if (ids[0] === ids[1] || ids[1] === ids[2] || ids[0] === ids[2]) continue;
    for (let e = 0; e < 3; e++) {
      const a = ids[e], b = ids[(e + 1) % 3], ek = a < b ? a + "_" + b : b + "_" + a;
      edges.set(ek, (edges.get(ek) || 0) + 1);
      dir.set(a + ">" + b, (dir.get(a + ">" + b) || 0) + 1);
    }
    const [a, b, c] = [pt.P[pt.I[k]], pt.P[pt.I[k + 1]], pt.P[pt.I[k + 2]]];
    vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  let open = 0; for (const n of edges.values()) if (n !== 2) open++;
  // two triangles crossing a shared edge the same way: one of them is flipped
  let flipped = 0, fp = [0, 0, 0];
  const pos = []; pt.P.forEach((p, k) => { pos[w[k]] = p; });
  for (const [k, n] of dir) {
    const [a, b] = k.split(">");
    if (n > 1 && edges.get(+a < +b ? a + "_" + b : b + "_" + a) === 2) { flipped++; for (let i = 0; i < 3; i++) fp[i] += pos[+a][i]; }
  }
  return { closed: open === 0, open, vol, flipped, fp: fp.map(v => (v / (flipped || 1)).toFixed(2)) };
}

let total = 0;
for (const [name, root] of Object.entries(models)) {
  if (only.length && !only.includes(name)) continue;
  const all = parts(root), g = grid(all), lines = [];
  all.forEach((pt, pi) => {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (const p of pt.P) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i]); hi[i] = Math.max(hi[i], p[i]); }
    const ext = hi.map((v, i) => v - lo[i]), thin = Math.min(...ext);
    const where = pt.where.slice(0, 2).join(" < ");
    const at = `@(${((lo[0] + hi[0]) / 2).toFixed(2)},${((lo[1] + hi[1]) / 2).toFixed(2)},${((lo[2] + hi[2]) / 2).toFixed(2)})`;
    if (pt.badIdx) lines.push(`BADIDX ${pt.badIdx} triangles  ${pt.mat.padEnd(14)} ${where}`);
    if (!pt.I.length) return;
    const S = samples(pt);
    if (thin < 0.08) {
      const tol = thin + 0.008;
      let bad = 0, bx = 0, by = 0, bz = 0;
      for (const p of S) if (distTo(g, p, pi, REACH) > tol) { bad++; bx += p[0]; by += p[1]; bz += p[2]; }
      const f = bad / S.length;
      if (f > 0.06) lines.push(`FLOAT  ${(f * 100).toFixed(0).padStart(3)}%  ${pt.mat.padEnd(14)} ${where}  ${at}  loose near (${(bx / bad).toFixed(2)},${(by / bad).toFixed(2)},${(bz / bad).toFixed(2)})`);
    } else {
      let min = REACH;
      for (const p of S) { min = Math.min(min, distTo(g, p, pi, REACH)); if (min < 0.004) break; }
      if (min > 0.01) lines.push(`LOOSE  gap ${min >= REACH ? ">10cm" : (min * 100).toFixed(1) + "cm"}  ${pt.mat.padEnd(14)} ${where}  ${at}`);
    }
    const cv = closedAndVolume(pt);
    if (cv.flipped) lines.push(`FLIP   ${String(cv.flipped).padStart(3)} edges  ${pt.mat.padEnd(14)} ${where}  ${at}  near (${cv.fp.join(",")})`);
    if (cv.closed && cv.vol < -1e-7) lines.push(`INSIDE ${pt.mat.padEnd(14)} ${where}  ${at}`);
  });
  if (lines.length) { console.log(`\n== ${name} (${lines.length})`); for (const l of lines) console.log("  " + l); total += lines.length; }
}
console.log(`\n${total} findings`);
