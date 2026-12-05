/* Shared vehicle parts: wheels, lofted bodies with wheel arches cut into
   them, greenhouses, light bars. */

import { X, Geo, roundBox, box, cylinder, lathe, torus, loft, rrect, extrude, fixWinding } from "../mesh.mjs";
import { latheSolid, beam } from "./surface.mjs";

const PI = Math.PI;

/* A wheel on its own node so the game can spin it and steer it.
   Axle runs along X. x > 0 is the left wheel, its face pointing +X.

   Everything is a closed solid: a tyre with real sidewalls, bead and tread
   grooves; a rim barrel, a rolled lip and a recessed spoke face; a hub with
   lug nuts; a disc behind. Pursuit vehicles get the lite wheel (a solid dished
   face, no see-through spokes) to keep their triangle count down.
   opts.caliperNode: put the calliper on that node instead (so it doesn't
   spin with the wheel). */
export function wheel(parent, name, x, y, z, r, w, opts = {}) {
  const n = parent.child(name, [x, y, z]);
  const side = Math.sign(x) || 1;
  const rimMat = opts.rim || "chrome";
  const spokes = opts.spokes ?? 5;
  const lite = !!opts.lite;
  const hw = w / 2, rr = r * (opts.rimRatio || 0.64);
  // build with +Y = outboard along the axle, then turn Y onto X (and mirror for the right side)
  const toAxle = () => X().rz(-PI / 2).s(side, 1, 1);
  const put = (mat, g, xf) => n.put(mat, g, xf ? xf.rz(-PI / 2).s(side, 1, 1) : toAxle());
  const sw = r - rr;

  // ── tyre ──
  const tread = lite
    ? [[r - 0.004, hw * 0.62], [r, hw * 0.3], [r, -hw * 0.3], [r - 0.004, -hw * 0.62]]
    : [[r - 0.003, hw * 0.66], [r, hw * 0.5], [r, hw * 0.34], [r - 0.009, hw * 0.31], [r - 0.009, hw * 0.21], [r, hw * 0.18],
       [r, -hw * 0.18], [r - 0.009, -hw * 0.21], [r - 0.009, -hw * 0.31], [r, -hw * 0.34], [r, -hw * 0.5], [r - 0.003, -hw * 0.66]];
  const wall = sgn => lite
    ? [[rr + 0.006, hw * 0.84 * sgn], [rr + sw * 0.45, hw * sgn], [r - sw * 0.12, hw * 0.9 * sgn]]
    : [[rr + 0.005, hw * 0.82 * sgn], [rr + 0.018, hw * 0.94 * sgn], [rr + sw * 0.45, hw * sgn], [r - sw * 0.2, hw * 0.97 * sgn], [r - sw * 0.07, hw * 0.86 * sgn]];
  const tyre = [...wall(1), ...tread, ...wall(-1).reverse()];
  put("rubber", latheSolid(tyre, lite ? 14 : 26, 0.5));

  // ── rim: barrel (dark inside) and the rolled outer lip ──
  put("metal_dark", latheSolid([[rr + 0.004, hw * 0.8], [rr - 0.012, hw * 0.8], [rr - 0.012, -hw * 0.8], [rr + 0.004, -hw * 0.8]], lite ? 12 : 18, 0.5));
  put(rimMat, latheSolid([[rr + 0.012, hw * 0.8], [rr + 0.013, hw * 0.87], [rr + 0.004, hw * 0.93], [rr - 0.014, hw * 0.91], [rr - 0.022, hw * 0.84], [rr - 0.02, hw * 0.78]], lite ? 14 : 24, 0.5));

  if (lite) {
    // pressed dish: flat ring, a step down, the hub boss -- solid, nothing to see through
    put(rimMat, latheSolid([[0, hw * 0.66], [rr * 0.24, hw * 0.66], [rr * 0.32, hw * 0.6], [rr * 0.62, hw * 0.58], [rr * 0.72, hw * 0.66], [rr - 0.016, hw * 0.8], [rr - 0.016, hw * 0.4], [0, hw * 0.4]], 14, 0.4));
    // vents round the dish, so you can see it turn
    const nv = Math.max(4, Math.min(spokes || 5, 6));
    for (let k = 0; k < nv; k++) {
      const a = (k / nv) * PI * 2, rm = rr * 0.47;
      put("metal_dark", box(0.05, 0.012, 0.03), X().ry(-a).t(rm * Math.cos(a), hw * 0.59, rm * Math.sin(a)));
    }
    return n;
  }

  // ── spoke face, recessed: spokes run from the hub out and forward to the lip ──
  const hubA = hw * 0.5, lipA = hw * 0.8, hubR = 0.068;
  const ns = spokes || 5;
  for (let k = 0; k < ns; k++) {
    for (const off of (opts.split === false ? [0] : [-0.11, 0.11])) {
      const a = (k / ns) * PI * 2 + off + (opts.spokeTwist || 0);
      const ca = Math.cos(a), sa = Math.sin(a);
      const ba = (k / ns) * PI * 2 + off * 0.35;
      const p0 = [hubR * 0.9 * Math.cos(ba), hubA, hubR * 0.9 * Math.sin(ba)];
      const p1 = [(rr - 0.016) * ca, lipA, (rr - 0.016) * sa];
      put(rimMat, beam(p0, p1, 0.026, 0.018, 0.024, 0.018, [0, 1, 0]));
    }
  }
  // hub with a centre cap and five lug nuts
  put(rimMat, latheSolid([[0, hw * 0.4], [hubR + 0.004, hw * 0.4], [hubR + 0.004, hw * 0.56], [hubR - 0.002, hw * 0.6], [0.034, hw * 0.6], [0.03, hw * 0.66], [0.018, hw * 0.7], [0, hw * 0.71]], 16, 0.5));
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * PI * 2 + PI / 10;
    put("metal", cylinder(0.0085, 0.0085, 0.016, 8), X().t(0.051 * Math.cos(a), hw * 0.6 + 0.006, 0.051 * Math.sin(a)));
  }
  // ── brake: disc on a hat to the hub, calliper over the top rear ──
  if (opts.brakes !== false) {
    put("metal", latheSolid([[rr * 0.42, -hw * 0.22], [rr * 0.84, -hw * 0.22], [rr * 0.84, -hw * 0.02], [rr * 0.42, -hw * 0.02]], 20, 0.5));
    put("metal_dark", latheSolid([[0.05, -hw * 0.22], [0.075, -hw * 0.22], [0.075, hw * 0.42], [0.05, hw * 0.42]], 12, 0.5));
    const cal = opts.caliperNode;
    const cx = side * (-hw * 0.12), cy = rr * 0.62 * Math.sin(PI * 0.62), cz = rr * 0.62 * Math.cos(PI * 0.62);
    const geo = roundBox(0.08, 0.06, 0.13, 0.015, 1);
    if (cal) cal.put(opts.caliper || "caliper_red", geo, X().rx(-PI * 0.12).t(x + cx, y + cy, z + cz));
    else n.put(opts.caliper || "caliper_red", geo, X().rx(-PI * 0.12).t(cx, cy, cz));
  }
  return n;
}

/* Lower body with wheel arches carved in. The section bottom rises around
   each axle along a circle, so from the side the arch is a real cut-out.
   spec: { stations: [[z, width, yBottom, yTop, rBottom, rTop, inset]],
           axles: [z, ...], wheelY, archR }
   lowerBodyStations gives the rings themselves (ascending z), so details can
   be built on the exact surface with ./surface.mjs. */
export function lowerBodyStations(spec) {
  const st = [];
  const zs = new Set(spec.stations.map(s => s[0]));
  // add dense stations around each arch so the curve is smooth
  for (const az of spec.axles) for (let k = -8; k <= 8; k++) zs.add(+(az + (k / 8) * spec.archR * 1.06).toFixed(4));
  const sorted = [...zs].sort((a, b) => b - a);           // front (+z) to back
  const S = spec.stations.slice().sort((a, b) => b[0] - a[0]);
  const lerpSt = z => {
    for (let k = 0; k < S.length - 1; k++) {
      const a = S[k], b = S[k + 1];
      if (z <= a[0] && z >= b[0]) {
        const t = (a[0] - z) / ((a[0] - b[0]) || 1);
        return a.map((v, j) => j === 0 ? z : v + (b[j] - v) * t);
      }
    }
    return z > S[0][0] ? S[0].slice() : S[S.length - 1].slice();
  };
  for (const z of sorted) {
    if (z > S[0][0] || z < S[S.length - 1][0]) continue;
    const s = lerpSt(z);
    let yb = s[2];
    for (const az of spec.axles) {
      const d = Math.abs(z - az);
      if (d < spec.archR) yb = Math.max(yb, spec.wheelY + Math.sqrt(spec.archR * spec.archR - d * d));
    }
    yb = Math.min(yb, s[3] - 0.08);
    st.push({ z, pts: rrect(s[1], yb, s[3], Math.min(s[4], (s[3] - yb) * 0.4), s[5], 3, s[6] || 0) });
  }
  return st.reverse();
}
export function lowerBody(spec) { return loft(lowerBodyStations(spec)); }

/* Wheel-arch tunnels: a half-pipe over each wheel, open to the outside, so
   you see a dark curved arch behind the tyre and never through the car.
   Faces point in, toward the wheel. */
export function archLiners(node, axles, wheelY, archR, width, opts = {}) {
  const R = archR - 0.004, xo = width / 2 - 0.006, xi = Math.max(0.12, xo - (opts.depth || 0.44));
  const yFloor = opts.yFloor ?? (wheelY - archR * 0.35);
  const th0 = Math.asin(Math.max(-1, Math.min(1, (yFloor - wheelY) / R)));
  const seg = 14;
  for (const az of axles) for (const s of [-1, 1]) {
    const g = new Geo();
    for (let k = 0; k <= seg; k++) {
      const th = th0 + (k / seg) * (PI - 2 * th0), c = Math.cos(th), sn = Math.sin(th);
      for (const x of [xi, xo]) g.v(s * x, wheelY + R * sn, az + R * c, 0, -sn, -c);
    }
    for (let k = 0; k < seg; k++) g.quad(k * 2, k * 2 + 1, k * 2 + 3, k * 2 + 2);
    // inner wall closing the tunnel toward the middle of the car
    const c0 = g.v(s * xi, wheelY, az, s, 0, 0);
    for (let k = 0; k <= seg; k++) {
      const th = th0 + (k / seg) * (PI - 2 * th0);
      g.v(s * xi, wheelY + R * Math.sin(th), az + R * Math.cos(th), s, 0, 0);
    }
    for (let k = 0; k < seg; k++) g.tri(c0, c0 + 1 + k, c0 + 2 + k);
    node.put(opts.mat || "plastic_black", fixWinding(g));
  }
}

/* Trapezoid greenhouse: stations [[z, bottomWidth, topWidth, yBottom, yTop]] */
export function greenhouse(stations, rTop = 0.08) {
  const st = stations.map(([z, wb, wt, yb, yt]) => {
    // the corner never rounds further than the station is tall, or the ring folds over itself
    const pts = [], seg = 3, hb = wb / 2, ht = wt / 2, r = Math.min(rTop, (yt - yb) * 0.6, ht);
    pts.push([hb, yb]);
    for (let k = 0; k <= seg; k++) { const a = (k / seg) * (PI / 2); pts.push([ht - r + Math.cos(a) * r, yt - r + Math.sin(a) * r]); }
    for (let k = 0; k <= seg; k++) { const a = PI / 2 + (k / seg) * (PI / 2); pts.push([-ht + r + Math.cos(a) * r, yt - r + Math.sin(a) * r]); }
    pts.push([-hb, yb]);
    return { z, pts };
  });
  return loft(st.slice().sort((a, b) => a.z - b.z));
}

/* Police light bar: housing plus separate red and blue emitters the game
   flashes. Centred at (0, y, z). */
export function lightbar(node, y, z, w = 1.15, style = "bar") {
  if (style === "bar") {
    node.put("plastic_black", roundBox(w, 0.06, 0.3, 0.02, 1), X().t(0, y, z));
    node.put("chrome", box(0.06, 0.05, 0.12), X().t(w * 0.3, y - 0.05, z));
    node.put("chrome", box(0.06, 0.05, 0.12), X().t(-w * 0.3, y - 0.05, z));
    const seg = 4, sw = (w - 0.1) / (seg * 2);
    for (let k = 0; k < seg; k++) {
      const xL = -w / 2 + 0.05 + sw * (k + 0.5), xR = w / 2 - 0.05 - sw * (k + 0.5);
      node.put("lightbar_red", roundBox(sw * 0.9, 0.08, 0.26, 0.02, 1), X().t(xL, y + 0.06, z));
      node.put("lightbar_blue", roundBox(sw * 0.9, 0.08, 0.26, 0.02, 1), X().t(xR, y + 0.06, z));
    }
    node.put("emit_white", box(0.1, 0.05, 0.03), X().t(0, y + 0.06, z + 0.14));
  } else if (style === "dash") {
    // unmarked: lights hidden behind the grille and in the rear window
    node.put("lightbar_red", box(0.18, 0.05, 0.03), X().t(-0.25, y, z));
    node.put("lightbar_blue", box(0.18, 0.05, 0.03), X().t(0.25, y, z));
  } else if (style === "pods") {
    node.put("plastic_black", cylinder(0.1, 0.11, 0.04, 14), X().t(-w / 2, y, z));
    node.put("plastic_black", cylinder(0.1, 0.11, 0.04, 14), X().t(w / 2, y, z));
    node.put("lightbar_red", lathe([[0.001, 0.14], [0.06, 0.12], [0.085, 0.05], [0.09, 0]], 14), X().t(-w / 2, y + 0.02, z));
    node.put("lightbar_blue", lathe([[0.001, 0.14], [0.06, 0.12], [0.085, 0.05], [0.09, 0]], 14), X().t(w / 2, y + 0.02, z));
  }
}

/* Simple pair of round headlights / rectangular lamps on a front face. */
export function headlamps(node, z, y, xs, kind = "rect", w = 0.3, h = 0.12) {
  for (const x of xs) {
    if (kind === "round") {
      node.put("chrome", cylinder(h, h, 0.04, 16), X().rx(PI / 2).t(x, y, z));
      node.put("head_light", cylinder(h * 0.8, h * 0.8, 0.03, 16), X().rx(PI / 2).t(x, y, z + 0.015));
    } else {
      node.put("plastic_black", roundBox(w + 0.03, h + 0.03, 0.04, 0.012, 1), X().t(x, y, z - 0.01));
      node.put("head_light", roundBox(w, h, 0.04, 0.015, 1), X().t(x, y, z));
    }
  }
}

export function taillamps(node, z, y, xs, w = 0.3, h = 0.1) {
  for (const x of xs) {
    node.put("plastic_black", roundBox(w + 0.03, h + 0.03, 0.04, 0.012, 1), X().t(x, y, z + 0.01));
    node.put("tail_light", roundBox(w, h, 0.04, 0.015, 1), X().t(x, y, z));
  }
}

export function mirrors(node, x, y, z, mat) {
  for (const s of [-1, 1]) {
    node.put("plastic_black", box(0.12, 0.03, 0.05), X().t(s * (x - 0.05), y, z));
    node.put(mat, roundBox(0.1, 0.09, 0.14, 0.03, 2), X().t(s * (x + 0.03), y + 0.02, z - 0.02));
    node.put("chrome", box(0.005, 0.07, 0.11), X().t(s * (x + 0.035) - s * 0.05, y + 0.02, z - 0.02));
  }
}

export { PI };
