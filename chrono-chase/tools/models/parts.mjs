/* Shared vehicle parts: wheels, lofted bodies with wheel arches cut into
   them, greenhouses, light bars. */

import { X, Geo, roundBox, box, cylinder, lathe, torus, loft, rrect, extrude } from "../mesh.mjs";

const PI = Math.PI;

/* A wheel on its own node so the game can spin it and steer it.
   Axle runs along X. side = +1 left, -1 right (which way the face points). */
export function wheel(parent, name, x, y, z, r, w, opts = {}) {
  const n = parent.child(name, [x, y, z]);
  const side = Math.sign(x) || 1;
  const rim = opts.rim || "chrome";
  const spokes = opts.spokes ?? 6;
  const toAxle = X().rz(PI / 2);

  // tyre: rounded profile spun round the axle
  const tr = r, ri = r * 0.64, hw = w / 2;
  const prof = [];
  for (let k = 0; k <= 6; k++) {                       // tread, slightly crowned
    const t = k / 6, yy = -hw + t * w;
    prof.push([tr - 0.012 * Math.pow(2 * t - 1, 2) * 4, yy]);
  }
  /* Pursuit vehicles use the lite wheel: same silhouette, a fraction of the
     triangles. Only the hero car carries the full spoked, braked wheel. */
  const lite = !!opts.lite;
  const tp = lite ? [[ri, -hw * 0.9], [tr * 0.94, -hw], [tr, -hw * 0.5], [tr, hw * 0.5], [tr * 0.94, hw], [ri, hw * 0.9]]
                  : [[ri, -hw * 0.92], [tr * 0.93, -hw], ...prof, [tr * 0.93, hw], [ri, hw * 0.92]];
  n.put("rubber", lathe(tp, lite ? 12 : 22), toAxle);
  if (lite) {
    const fc = side * hw * 0.62;
    n.put(rim, cylinder(ri * 0.98, ri * 0.98, 0.03, 12), X().rz(PI / 2).t(fc * 0.7, 0, 0));
    for (let k = 0; k < Math.min(spokes, 6); k++) {
      const a = (k / Math.min(spokes, 6)) * PI;
      n.put("metal_dark", box(0.02, ri * 1.6, 0.05), X().rx(a).t(fc * 0.95, 0, 0));
    }
    n.put(rim, cylinder(ri * 0.25, ri * 0.25, 0.04, 8), X().rz(PI / 2).t(fc, 0, 0));
    return n;
  }

  // rim: a dish, then spokes, then a centre cap
  const face = side * hw * 0.62;
  const dish = lathe([[ri * 1.02, -hw * 0.7], [ri * 1.0, hw * 0.55], [ri * 0.86, hw * 0.62], [ri * 0.3, hw * 0.3], [0.001, hw * 0.25]], 20);
  // lathe Y becomes -X under rz(pi/2), so flip it to put the face outboard
  n.put(rim, dish, X().s(1, -side, 1).rz(PI / 2));
  for (let k = 0; k < spokes; k++) {
    const a = (k / spokes) * PI * 2 + (opts.spokeTwist || 0);
    const sp = roundBox(ri * 0.82, 0.045, 0.04, 0.012, 1);
    n.put(rim, sp, X().t(ri * 0.45, 0, 0).rz(a).ry(PI / 2).t(face * 0.85, 0, 0).ry(0));
  }
  n.put(rim, cylinder(ri * 0.22, ri * 0.24, 0.05, 14), X().rz(PI / 2).t(face * 0.95, 0, 0));
  // brake disc and calliper peeking through the spokes
  if (opts.brakes !== false) {
    n.put("metal", cylinder(ri * 0.78, ri * 0.78, 0.025, 20), X().rz(PI / 2).t(-side * hw * 0.1, 0, 0));
    n.put(opts.caliper || "caliper_red", roundBox(0.06, ri * 0.55, ri * 0.4, 0.015, 1), X().t(side * hw * 0.05, ri * 0.25, -ri * 0.32));
  }
  return n;
}

/* Lower body with wheel arches carved in. The section bottom rises around
   each axle along a circle, so from the side the arch is a real cut-out.
   spec: { stations: [[z, width, yBottom, yTop, rBottom, rTop, inset]],
           axles: [z, ...], wheelY, archR } */
export function lowerBody(spec) {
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
  return loft(st.reverse());
}

/* Dark liner inside each arch so you cannot see through the car. */
export function archLiners(node, axles, wheelY, archR, width) {
  for (const az of axles) {
    node.put("plastic_black", box(width - 0.3, archR * 0.9, archR * 1.7), X().t(0, wheelY + archR * 0.45, az));
  }
}

/* Trapezoid greenhouse: stations [[z, bottomWidth, topWidth, yBottom, yTop]] */
export function greenhouse(stations, rTop = 0.08) {
  const st = stations.map(([z, wb, wt, yb, yt]) => {
    const pts = [], seg = 3, hb = wb / 2, ht = wt / 2;
    pts.push([hb, yb]);
    for (let k = 0; k <= seg; k++) { const a = (k / seg) * (PI / 2); pts.push([ht - rTop + Math.cos(a) * rTop, yt - rTop + Math.sin(a) * rTop]); }
    for (let k = 0; k <= seg; k++) { const a = PI / 2 + (k / seg) * (PI / 2); pts.push([-ht + rTop + Math.cos(a) * rTop, yt - rTop + Math.sin(a) * rTop]); }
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
