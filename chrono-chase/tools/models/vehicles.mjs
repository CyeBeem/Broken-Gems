/* The thirty pursuit vehicles. Every one faces +Z.

   Named nodes the game drives:
     wheel_*        spin about X (and the front pair steer)
     turret         yaw            barrel   pitch
     rotor_main     spin about Y   rotor_tail  spin about X
     rotor_1..4     spin about Y (drone)
     spotlight      helicopters aim it at you
   Materials named lightbar_red / lightbar_blue are flashed in game. */

import { Node, X, Geo, roundBox, box, cylinder, lathe, torus, loft, rrect, extrude } from "../mesh.mjs";
import { moto } from "./moto.mjs";
import { wheel, lowerBody, lowerBodyStations, archLiners, greenhouse, lightbar, headlamps, taillamps, mirrors, PI } from "./parts.mjs";
import { bodyKit, cabinKit, cabinTrim, doorMirror } from "./kit.mjs";
import { endZ, ringAt } from "./surface.mjs";

const lerp = (a, b, t) => a + (b - a) * t;

// ── shared builders ─────────────────────────────────────────────────────────
function sedanLower(L, W, hood, belt, deck, yb = 0.26, nose = 0.12) {
  const f = L / 2, r = -L / 2;
  return [
    [f,         W * 0.84, yb + nose, hood - 0.14, 0.06, 0.08, 0.02],
    [f - 0.07,  W * 0.95, yb + 0.05, hood - 0.05, 0.06, 0.1, 0.02],
    [f - 0.32,  W,        yb,        hood,        0.06, 0.12, 0.02],
    [f * 0.35,  W,        yb,        belt - 0.03, 0.06, 0.12, 0.03],
    [0,         W,        yb,        belt,        0.06, 0.12, 0.03],
    [r * 0.55,  W,        yb,        belt + 0.01, 0.06, 0.12, 0.03],
    [r + 0.34,  W,        yb,        deck,        0.06, 0.12, 0.02],
    [r + 0.07,  W * 0.96, yb + 0.05, deck - 0.03, 0.06, 0.1, 0.02],
    [r,         W * 0.9,  yb + 0.1,  deck - 0.1,  0.06, 0.06, 0.02]
  ];
}
function cabin(W, belt, roof, zA, zB, zC, zD, taper = 0.84) {
  const wb = W * 0.92, wt = W * taper;
  return [
    [zA, wb, wb * 0.97, belt, belt + 0.04],
    [zA - (zA - zB) * 0.5, wb, wt * 1.03, belt, belt + (roof - belt) * 0.62],
    [zB, wb, wt, belt, roof],
    [(zB + zC) / 2, wb, wt, belt, roof + 0.01],
    [zC, wb, wt, belt, roof],
    [zD + (zC - zD) * 0.45, wb, wt * 1.03, belt, belt + (roof - belt) * 0.6],
    [zD, wb, wb * 0.97, belt, belt + 0.04]
  ];
}
function roofSkin(W, roof, zB, zC, taper = 0.84) {
  const wt = W * taper + 0.02;
  return [[zB, wt, wt - 0.04, roof - 0.03, roof + 0.008], [zC, wt, wt - 0.04, roof - 0.03, roof + 0.008]];
}
function wheels(root, axles, track, r, w, o = {}) {
  o = Object.assign({ lite: true }, o);
  for (const [k, z] of axles.entries()) {
    for (const s of [1, -1]) wheel(root, `wheel_${k}${s > 0 ? "L" : "R"}`, s * track / 2, r, z, r, w, o);
  }
}
function pushbar(b, z, y, w) {
  b.put("plastic_black", roundBox(w, 0.08, 0.08, 0.03, 2), X().t(0, y, z));
  b.put("plastic_black", roundBox(w * 0.8, 0.07, 0.07, 0.03, 2), X().t(0, y + 0.28, z));
  for (const s of [-1, 1]) b.put("plastic_black", roundBox(0.08, 0.4, 0.08, 0.03, 2), X().t(s * w * 0.32, y + 0.14, z));
  b.put("plastic_black", box(0.06, 0.06, 0.25), X().t(0, y, z - 0.15));
}
/* Door panels and a reflective stripe: the cyberpunk patrol livery. */
function livery(b, W, z0, z1, y0, y1, mat = "paint_white", stripe = "emit_cyan") {
  for (const s of [-1, 1]) {
    b.put(mat, roundBox(0.012, y1 - y0, z0 - z1, 0.005, 1), X().t(s * (W / 2 + 0.004), (y0 + y1) / 2, (z0 + z1) / 2));
    if (stripe) b.put(stripe, box(0.01, 0.035, (z0 - z1) * 1.2), X().t(s * (W / 2 + 0.012), y0 + (y1 - y0) * 0.35, (z0 + z1) / 2 - 0.05));
  }
}
/* A windscreen lying on a raked face from (yTop, zTop) down to (yBot, zBot),
   with a black frame round it, set just proud of the body. */
function rakedGlass(b, w, yTop, zTop, yBot, zBot, out = 0.012) {
  const dy = yTop - yBot, dz = zTop - zBot, len = Math.hypot(dy, dz), ang = Math.atan2(dz, dy);
  const ny = -Math.sin(ang), nz = Math.cos(ang);          // face normal after rx(ang)
  const cy = (yTop + yBot) / 2, cz = (zTop + zBot) / 2;
  b.put("plastic_black", roundBox(w + 0.08, len * 0.94 + 0.08, 0.02, 0.03, 1), X().rx(ang).t(0, cy + ny * out * 0.5, cz + nz * out * 0.5));
  b.put("glass", roundBox(w, len * 0.94, 0.02, 0.03, 1), X().rx(ang).t(0, cy + ny * out, cz + nz * out));
}
function plate(b, z, y) { b.put("sign_white", box(0.34, 0.1, 0.01), X().t(0, y, z)); }

/* Generic road car: lower body, glass greenhouse with its trim, arches,
   wheels, and every detail laid on the body surface (./kit.mjs).
   Returns { root, b, f, r, axles, K, C, z, livery(), pushbar() }. */
function roadCar(id, o) {
  const root = new Node(id), b = root.child("body");
  const f = o.L / 2, r = -o.L / 2, W = o.W;
  const axles = o.axles || [f - o.ohF, r + o.ohR];
  const WY = o.wr, AR = o.wr + 0.07;
  const BS = lowerBodyStations({ axles, wheelY: WY, archR: AR, stations: o.lower });
  b.put(o.paint, loft(BS));
  archLiners(b, axles, WY, AR, W);
  const K = bodyKit(b, BS);
  const S = o.lower.slice().sort((p, q) => q[0] - p[0]), front = S[0], tail = S[S.length - 1];
  const archF = axles[0] - AR, archR = axles[axles.length - 1] + AR;     // where the flank between the arches starts and ends
  wheels(root, axles, o.track || W - 0.26, WY, o.ww || 0.24, o.wheel || { spokes: 5, rim: "metal" });

  let C = null, z = null;
  const belt = o.cab ? o.cab[0][3] : (o.belt || S[2][3]);
  const both = fn => { for (const s of [1, -1]) fn(s); };
  if (o.cab) {
    C = cabinKit(b, o.cab, 0.07);
    z = { A: o.cab[0][0], B: o.cab[2][0], C: o.cab[4][0], D: o.cab[6][0] };
  }
  const doors = o.doors ?? (o.cab ? 4 : 0);
  const bz = doors === 4 ? (o.bz ?? lerp(z.B, z.C, 0.42)) : null;
  if (C && o.trim !== false) cabinTrim(C, z, o.paint, { roofPaint: o.roofPaint, bz });

  // ── flanks: door shut lines, handles, sill skirt ──
  if (doors) both(s => {
    const zF = Math.min(z.A - 0.04, archF - 0.05);
    const zR = doors === 4 ? Math.max(z.D + 0.1, archR + 0.05) : lerp(z.B, z.C, 0.72);
    const lines = doors === 4 ? [zF, bz, zR] : [zF, zR];
    const yTop = belt - 0.03;
    let sill = 0;
    for (const zl of lines) sill = Math.max(sill, K.span(zl, s)[0] + 0.05);
    for (const zl of lines) K.seamV(s, zl, Math.max(sill, K.span(zl, s)[0] + 0.05), yTop);
    K.seamH(s, zR, zF, sill);
    for (const zl of lines.slice(1)) K.side("plastic_black", s, zl + 0.04, zl + 0.17, belt - 0.15, belt - 0.125, 0.007);   // handles
  });
  if (o.skirt !== false) both(s => {
    const z0 = archR + 0.04, z1 = archF - 0.04, lo = Math.max(K.span(z0 + 0.1, s)[0], K.span(z1 - 0.1, s)[0]);
    const taper = a => Math.min(1, Math.min(a, 1 - a) * 12);
    K.side("plastic_black", s, z0, z1, lo, lo + 0.07, 0.012, { taper: a => taper(a) });
  });

  // ── nose: lamp clusters, grille, intake ──
  if (o.lamps !== false) {
    const ly = o.lampY || o.lower[2][3] - 0.12, lw = o.lampW || 0.3, lh = o.lampH || 0.1, lx = o.lampX || W * 0.32;
    both(s => {
      const xi = s * lx - s * lw / 2, xo = s * lx + s * lw / 2, [a, c] = s > 0 ? [xi, xo] : [xo, xi];
      K.end("plastic_black", 1, a - 0.025, c + 0.025, ly - lh / 2 - 0.02, ly + lh / 2 + 0.02, 0.006);
      const [la, lc] = s > 0 ? [a, c - 0.075] : [a + 0.075, c], [ia, ic] = s > 0 ? [c - 0.065, c] : [a, a + 0.065];
      K.end("head_light", 1, la, lc, ly - lh / 2, ly + lh / 2, 0.015);
      K.end("signal_amber", 1, ia, ic, ly - lh / 2, ly + lh / 2, 0.014);
    });
    const gx = lx - lw / 2 - 0.05;
    if (o.grille !== false && gx > 0.12) {
      K.end("plastic_black", 1, -gx, gx, ly - lh / 2, ly + lh / 2, 0.006);
      for (let k = 1; k < 4; k++) { const y = ly - lh / 2 + lh * k / 4; K.end("metal_dark", 1, -gx + 0.015, gx - 0.015, y - 0.006, y + 0.006, 0.011); }
    }
    const iy = front[2] + 0.05;
    K.end("plastic_black", 1, -W * 0.3, W * 0.3, iy, iy + 0.09, 0.006);                   // lower intake
    for (let k = -2; k <= 2; k++) K.end("metal_dark", 1, k * W * 0.11 - 0.006, k * W * 0.11 + 0.006, iy + 0.008, iy + 0.082, 0.011);

    // ── tail: lamps with reverse segments, plate, bumper ──
    const ty = o.tailY || o.lower[6][3] - 0.12, tw = o.tailW || 0.32, th = o.tailH || 0.11, tx = W * 0.34;
    if (o.tailLamps !== false) both(s => {
      const xi = s * tx - s * tw / 2, xo = s * tx + s * tw / 2, [a, c] = s > 0 ? [xi, xo] : [xo, xi];
      K.end("plastic_black", -1, a - 0.02, c + 0.02, ty - th / 2 - 0.02, ty + th / 2 + 0.02, 0.006);
      const [ra, rc] = s > 0 ? [a, a + 0.07] : [c - 0.07, c];
      const [la, lc] = s > 0 ? [a + 0.075, c] : [a, c - 0.075];
      K.end("tail_light", -1, la, lc, ty - th / 2, ty + th / 2, 0.015);
      K.end("chrome", -1, ra, rc, ty - th / 2, ty + th / 2, 0.014);
    });
    const py = o.plateY || o.lower[7][2] + 0.18;
    K.end("plastic_black", -1, -0.19, 0.19, py - 0.065, py + 0.065, 0.005);
    K.end("sign_white", -1, -0.17, 0.17, py - 0.05, py + 0.05, 0.009);
    const by = tail[2] + 0.01;
    K.end("plastic_black", -1, -W * 0.42, W * 0.42, by, by + 0.08, 0.02);
  }

  // ── door mirrors, just behind the A-pillars ──
  if (C && o.mirrors !== false) both(s => {
    const mz = z.A - 0.1, x = K.sideAt(mz, belt - 0.05, s)[0] * s;
    doorMirror(b, s, x, belt - 0.02, mz, o.mirrorPaint || o.paint, o.mirrorSize || 1);
  });

  root.extras = { kind: "ground", length: o.L, width: W, height: o.H, wheelRadius: WY };
  const c = { root, b, f, r, axles, K, C, z, belt };
  /* reflective livery: a panel on the doors, a lit stripe along it */
  c.livery = (z0, z1, y0, y1, mat = "paint_white", stripe = "emit_cyan") => both(s => {
    // never over a wheel arch or up past the door top
    z0 = Math.min(z0, archF - 0.04); z1 = Math.max(z1, archR + 0.04); y1 = Math.min(y1, belt - 0.06);
    K.side(mat, s, z1, z0, y0, y1, 0.0035);
    const ys = y0 + (y1 - y0) * 0.35;
    if (stripe) K.side(stripe, s, z1 + 0.02, z0 - 0.02, ys - 0.016, ys + 0.016, 0.006);
  });
  /* push bar ahead of the nose, braced back to it */
  c.pushbar = (y, w) => {
    const zb = f + 0.14;
    b.put("plastic_black", roundBox(w, 0.08, 0.08, 0.03, 2), X().t(0, y, zb));
    b.put("plastic_black", roundBox(w * 0.8, 0.07, 0.07, 0.03, 2), X().t(0, y + 0.28, zb));
    both(s => {
      const x = s * w * 0.32;
      b.put("plastic_black", roundBox(0.08, 0.4, 0.08, 0.03, 2), X().t(x, y + 0.14, zb));
      const zs = endZ(BS, x, y, 1), len = zb - zs + 0.04;
      b.put("metal_dark", box(0.05, 0.05, len), X().t(x, y, zs - 0.04 + len / 2));
    });
  };
  return c;
}

// ── police ground ───────────────────────────────────────────────────────────
function cruiser() {
  const L = 4.95, W = 1.9, belt = 0.98, roof = 1.47;
  const c = roadCar("cruiser", { L, W, H: roof + 0.12, wr: 0.34, ohF: 1.0, ohR: 1.1, paint: "paint_navy",
    lower: sedanLower(L, W, 0.88, belt, 0.96), cab: cabin(W, belt - 0.02, roof, 1.05, 0.35, -0.85, -1.55),
    roof: roofSkin(W, roof, 0.36, -0.86) });
  c.livery(0.95, -0.9, 0.46, 0.92);
  lightbar(c.b, roof + 0.04, -0.2, 1.2);
  c.pushbar(0.42, 1.2);
  return c.root;
}
function interceptor() {
  const L = 4.85, W = 1.92, belt = 0.92, roof = 1.36;
  const c = roadCar("interceptor", { L, W, H: roof + 0.1, wr: 0.35, ohF: 0.95, ohR: 1.0, paint: "paint_black",
    lower: sedanLower(L, W, 0.82, belt, 0.9, 0.24, 0.1), cab: cabin(W, belt - 0.02, roof, 1.0, 0.3, -0.75, -1.75, 0.8),
    roof: roofSkin(W, roof, 0.31, -0.76, 0.8), wheel: { spokes: 10, rim: "metal_dark", caliper: "caliper_red" } });
  c.livery(0.95, -0.95, 0.5, 0.86, "paint_white", "emit_magenta");
  lightbar(c.b, roof + 0.03, -0.2, 0.95);
  // spoiler: a wing on two posts that stand on the boot lid
  const wz = -2.2, dy = Math.max(c.K.topAt(wz, 0.62)[1], c.K.topAt(wz, -0.62)[1]);
  for (const s of [-1, 1]) c.b.put("paint_black", roundBox(0.05, 0.13, 0.12, 0.015, 1), X().t(s * 0.62, c.K.topAt(wz, s * 0.62)[1] + 0.055, wz));
  c.b.put("paint_black", roundBox(1.55, 0.04, 0.26, 0.015, 1), X().rx(-0.08).t(0, dy + 0.13, wz - 0.02));
  for (const s of [-1, 1]) c.b.put("paint_black", roundBox(0.025, 0.12, 0.3, 0.01, 1), X().t(s * 0.77, dy + 0.13, wz - 0.02));
  return c.root;
}
function suv() {
  const L = 5.05, W = 2.0, belt = 1.22, roof = 1.88;
  const c = roadCar("suv", { L, W, H: roof + 0.1, wr: 0.4, ohF: 0.95, ohR: 1.0, paint: "paint_navy",
    lower: sedanLower(L, W, 1.12, belt, 1.2, 0.36, 0.08), cab: cabin(W, belt - 0.02, roof, 1.1, 0.55, -1.9, -2.38, 0.88),
    roof: roofSkin(W, roof, 0.56, -1.95, 0.88), wheel: { spokes: 6, rim: "metal" } });
  c.livery(1.05, -1.2, 0.6, 1.16);
  lightbar(c.b, roof + 0.04, 0.0, 1.3);
  c.pushbar(0.55, 1.3);
  for (const s of [-1, 1]) c.b.put("plastic_black", box(0.06, 0.05, 2.2), X().t(s * 0.72, roof + 0.03, -0.7)); // roof rails
  return c.root;
}
function pickup() {
  const L = 5.7, W = 2.02, belt = 1.22, roof = 1.92, f = L / 2;
  const lower = [
    [f, W * 0.86, 0.5, 1.02, 0.06, 0.08, 0.02], [f - 0.08, W * 0.96, 0.42, 1.1, 0.06, 0.1, 0.02],
    [f - 0.35, W, 0.38, 1.16, 0.06, 0.12, 0.02], [1.2, W, 0.38, belt, 0.06, 0.12, 0.02],
    [0, W, 0.38, belt, 0.06, 0.12, 0.02], [-0.86, W, 0.38, belt, 0.06, 0.06, 0.0],
    [-0.9, W, 0.38, 0.86, 0.06, 0.02, 0.0], [-2.5, W, 0.38, 0.86, 0.06, 0.02, 0.0], [-2.8, W, 0.42, 0.86, 0.06, 0.02, 0.0], [-2.85, W * 0.98, 0.46, 0.84, 0.05, 0.02, 0.0]
  ];
  const c = roadCar("pickup", { L, W, H: roof + 0.1, wr: 0.42, axles: [1.75, -1.95], paint: "paint_white",
    lower, cab: cabin(W, belt - 0.02, roof, 1.15, 0.5, -0.55, -0.8, 0.9),
    wheel: { spokes: 6, rim: "metal" }, tailLamps: false });
  // open bed: body-coloured sides and tailgate standing on the deck (their
  // feet sunk into it), a black liner on the floor and against the cab
  const bedH = belt - 0.86, yb = 0.82, hb = belt - yb;
  c.b.put("plastic_black", box(W - 0.14, 0.02, 1.9), X().t(0, 0.868, -1.86));
  for (const s of [-1, 1]) {
    c.b.put("paint_white", roundBox(0.07, hb, 1.95, 0.02, 1), X().t(s * (W / 2 - 0.035), yb + hb / 2, -1.86));
    c.b.put("plastic_black", box(0.08, 0.03, 1.95), X().t(s * (W / 2 - 0.035), belt + 0.01, -1.86));   // rail cap
    c.b.put("tail_light", roundBox(0.05, 0.24, 0.03, 0.01, 1), X().t(s * (W / 2 - 0.04), 1.03, -2.848)); // upright lamps on the bed ends
  }
  c.b.put("paint_white", roundBox(W - 0.14, hb, 0.07, 0.02, 1), X().t(0, yb + hb / 2, -2.8));         // tailgate between the bed sides
  c.b.put("plastic_black", box(0.4, 0.03, 0.01), X().t(0, 1.1, -2.838));                               // tailgate handle
  c.b.put("plastic_black", box(W - 0.14, 0.34, 0.04), X().t(0, 0.86 + 0.17, -0.915));                  // liner against the cab
  c.livery(1.1, -0.75, 0.62, 1.15, "paint_navy");
  lightbar(c.b, roof + 0.04, 0.0, 1.3);
  c.pushbar(0.6, 1.3);
  return c.root;
}
function van() {
  const L = 5.5, W = 2.05, f = L / 2, r = -L / 2, P = "paint_white";
  // the flank runs straight up into the box body: no shoulder on the lower body behind the bonnet
  const lower = [
    [f, W * 0.9, 0.42, 0.95, 0.06, 0.1, 0.02], [f - 0.1, W * 0.97, 0.36, 1.08, 0.06, 0.12, 0.02],
    [f - 0.45, W, 0.34, 1.2, 0.06, 0.12, 0.02], [f - 0.6, W, 0.34, 1.25, 0.06, 0.02, 0.0], [f - 1.0, W, 0.34, 1.25, 0.06, 0.02, 0.0],
    [0, W, 0.34, 1.25, 0.06, 0.02, 0.0], [-1.5, W, 0.34, 1.25, 0.06, 0.02, 0.0],
    [r + 0.3, W, 0.34, 1.25, 0.06, 0.02, 0.0], [r + 0.05, W, 0.38, 1.24, 0.06, 0.02, 0.0], [r, W * 0.98, 0.44, 1.22, 0.05, 0.02, 0.0]
  ];
  const c = roadCar("van", { L, W, H: 2.45, wr: 0.38, axles: [1.85, -1.75], paint: P, lower, tailY: 1.05, belt: 1.2 });
  // one tall body: box behind, the front raked down to the bonnet
  const US = [
    { z: r + 0.02, pts: rrect(W * 0.98, 1.2, 2.35, 0.02, 0.14, 3) },
    { z: r + 0.06, pts: rrect(W, 1.2, 2.35, 0.02, 0.14, 3) },
    { z: 1.55, pts: rrect(W, 1.2, 2.35, 0.02, 0.14, 3) },
    { z: 1.75, pts: rrect(W - 0.01, 1.2, 2.3, 0.02, 0.12, 3) },
    { z: f - 0.42, pts: rrect(W * 0.97, 1.2, 1.27, 0.02, 0.05, 3) }
  ];
  c.b.put(P, loft(US));
  const V = bodyKit(c.b, US), both = fn => { for (const s of [1, -1]) fn(s); };
  // windscreen in a black surround, on the raked front
  V.top("plastic_black", 1.74, 2.25, -0.9, 0.9, 0.006);
  V.top("glass", 1.77, 2.22, -0.86, 0.86, 0.011);
  both(s => {
    V.side("plastic_black", s, 0.92, 1.58, 1.46, 2.06, 0.006);                 // cab door window
    V.side("glass", s, 0.95, 1.55, 1.49, 2.03, 0.011);
    for (const zl of [0.9]) { V.seamV(s, zl, 1.2, 2.08); c.K.seamV(s, zl, 0.4, 1.2); }
    c.K.seamV(s, 1.38, 0.62, 1.2);                                              // door front edge, behind the arch
    V.side("plastic_black", s, 0.7, 0.84, 1.32, 1.35, 0.007);                    // handle
    V.side("emit_cyan", s, -2.62, 0.82, 1.53, 1.57, 0.006);                       // lit stripe along the box
  });
  // sliding door on the kerb side
  for (const zl of [0.84, -0.4]) { V.seamV(-1, zl, 1.2, 2.06); c.K.seamV(-1, zl, 0.4, 1.2); }
  V.seamH(-1, -0.4, 0.84, 2.06);
  V.side("plastic_black", -1, -0.36, -0.22, 1.32, 1.35, 0.007);
  // rear: twin doors with windows
  V.end("glass", -1, -0.86, -0.06, 1.55, 2.12, 0.009);
  V.end("glass", -1, 0.06, 0.86, 1.55, 2.12, 0.009);
  V.end("plastic_black", -1, -0.005, 0.005, 1.22, 2.2, 0.006);
  V.end("plastic_black", -1, 0.3, 0.42, 1.38, 1.41, 0.008);                     // handle
  c.livery(1.4, -2.15, 0.6, 1.3, "paint_navy");
  lightbar(c.b, 2.39, 1.2, 1.3);
  c.pushbar(0.55, 1.3);
  both(s => doorMirror(c.b, s, W / 2 - 0.01, 1.42, 1.5, P, 1.3));
  c.root.extras.height = 2.45;
  return c.root;
}
function unmarked() {
  const L = 4.9, W = 1.88, belt = 0.97, roof = 1.45;
  const c = roadCar("unmarked", { L, W, H: roof + 0.05, wr: 0.34, ohF: 1.0, ohR: 1.1, paint: "paint_gray",
    lower: sedanLower(L, W, 0.88, belt, 0.95), cab: cabin(W, belt - 0.02, roof, 1.05, 0.35, -0.85, -1.55),
    roof: roofSkin(W, roof, 0.36, -0.86), wheel: { spokes: 7, rim: "metal_dark" } });
  // strobes hidden in the grille and on the parcel shelf under the rear screen
  for (const [m, x] of [["lightbar_red", -0.2], ["lightbar_blue", 0.2]]) c.K.end(m, 1, x - 0.08, x + 0.08, 0.738, 0.782, 0.014);
  const gy = c.C.at(-1.42, 4.5)[1];
  lightbar(c.b, gy - 0.05, -1.42, 1.0, "dash");
  c.b.put("interior", box(W * 0.8, 0.02, 0.34), X().t(0, gy - 0.085, -1.4));                // parcel shelf
  return c.root;
}
function hatchback() {
  const L = 4.05, W = 1.78, belt = 0.98, roof = 1.5, f = L / 2, r = -L / 2;
  const lower = sedanLower(L, W, 0.9, belt, 1.0, 0.25, 0.1);
  lower[6][3] = 1.02; lower[7][3] = 1.0; lower[8][3] = 0.96;
  const c = roadCar("hatchback", { L, W, H: roof + 0.1, wr: 0.32, ohF: 0.8, ohR: 0.65, paint: "paint_white",
    lower, cab: cabin(W, belt - 0.02, roof, 0.85, 0.25, -1.2, -1.95, 0.86), roof: roofSkin(W, roof, 0.26, -1.25, 0.86) });
  c.livery(0.75, -1.15, 0.45, 0.9, "paint_navy", "emit_cyan");
  lightbar(c.b, roof + 0.03, -0.4, 1.0);
  return c.root;
}
function highway() {
  // long-hooded muscle pursuit car
  const L = 5.0, W = 1.95, belt = 0.94, roof = 1.34;
  const lower = sedanLower(L, W, 0.86, belt, 0.92, 0.24, 0.1);
  const c = roadCar("highway", { L, W, H: roof + 0.1, wr: 0.36, ohF: 0.9, ohR: 1.05, paint: "paint_black",
    lower, cab: cabin(W, belt - 0.02, roof, 0.5, -0.1, -0.95, -1.7, 0.8), roof: roofSkin(W, roof, -0.09, -0.96, 0.8),
    wheel: { spokes: 5, rim: "chrome" } });
  for (const s of [-1, 1]) c.K.top("paint_white", 0.55, c.f - 0.12, s * 0.06, s * 0.32, 0.003);   // twin stripes over the bonnet
  const hy = c.K.topAt(1.0, 0)[1];
  c.b.put("paint_black", roundBox(0.7, 0.14, 0.8, 0.05, 2), X().t(0, hy + 0.03, 1.0));          // hood scoop, sat on the bonnet
  c.b.put("plastic_black", roundBox(0.56, 0.06, 0.03, 0.01, 1), X().t(0, hy + 0.055, 1.395));
  lightbar(c.b, roof + 0.02, -0.5, 1.0, "pods");
  c.livery(0.4, -1.0, 0.48, 0.88, "paint_white", "emit_magenta");
  return c.root;
}
function swat() {
  // armoured box truck
  const root = new Node("swat"), b = root.child("body");
  const L = 6.6, W = 2.45, f = L / 2, r = -L / 2;
  // cab: one loft from the back wall over the roof, down the screen, along the bonnet
  b.put("paint_black", loft([
    { z: f - 2.05, pts: rrect(W, 1.02, 2.5, 0.06, 0.16, 3) },
    { z: f - 1.45, pts: rrect(W, 1.02, 2.5, 0.06, 0.16, 3) },
    { z: f - 1.18, pts: rrect(W - 0.02, 1.02, 2.44, 0.06, 0.14, 3) },
    { z: f - 0.76, pts: rrect(W * 0.98, 1.02, 1.6, 0.06, 0.08, 3) },
    { z: f - 0.08, pts: rrect(W * 0.96, 1.02, 1.48, 0.06, 0.08, 3) },
    { z: f + 0.08, pts: rrect(W * 0.9, 1.06, 1.38, 0.05, 0.06, 3) }
  ]));
  rakedGlass(b, W * 0.84, 2.38, f - 1.14, 1.66, f - 0.8);
  b.put("paint_black", roundBox(W * 0.92, 0.56, 0.5, 0.06, 2), X().t(0, 0.82, f - 0.12));   // grille block, ahead of the wheels
  for (let k = 0; k < 5; k++) b.put("metal_dark", box(1.1, 0.03, 0.02), X().t(0, 0.66 + k * 0.08, f + 0.135));
  for (const s of [-1, 1]) {
    b.put("glass", roundBox(0.02, 0.42, 0.55, 0.04, 1), X().t(s * (W / 2 - 0.004), 1.98, f - 1.62));   // door glass
    b.put("plastic_black", roundBox(0.12, 0.1, 1.25, 0.04, 2), X().t(s * (W / 2 - 0.02), 1.08, f - 1.15)); // wheel flare
  }
  // armoured box: sits on the chassis, clear of the wheels
  b.put("paint_black", roundBox(W + 0.06, 1.95, 4.35, 0.1, 2), X().t(0, 2.03, r + 2.15));
  b.put("metal_dark", box(W - 0.4, 0.25, L - 0.4), X().t(0, 0.78, -0.1));                       // chassis rail
  b.put("metal_dark", box(W - 0.5, 0.2, 4.2), X().t(0, 0.98, r + 2.15));                         // subframe the box sits on
  b.put("metal_dark", roundBox(W - 0.2, 0.16, 0.14, 0.03, 1), X().t(0, 0.78, r + 0.04));         // rear bumper
  for (const s of [-1, 1]) {
    b.put("paint_black", roundBox(0.1, 0.42, 1.9, 0.04, 2), X().t(s * (W / 2 - 0.05), 0.845, -0.3)); // armour skirt between the axles
    b.put("emit_cyan", box(0.012, 0.05, 4.15), X().t(s * (W / 2 + 0.035), 1.55, r + 2.15));
    b.put("plastic_gray", box(0.26, 0.05, 0.42), X().t(s * (W / 2 - 0.1), 0.6, 1.36));            // step, between the front wheel and the box
    b.put("metal_dark", box(0.05, 0.36, 0.05), X().t(s * (W / 2 - 0.2), 0.78, 1.36));
    for (const z of [-0.2, -1.6]) {
      b.put("metal_dark", roundBox(0.03, 0.34, 0.56, 0.04, 1), X().t(s * (W / 2 + 0.035), 2.25, z));
      b.put("glass", box(0.02, 0.1, 0.36), X().t(s * (W / 2 + 0.05), 2.28, z));                  // gun ports
    }
  }
  b.put("metal_dark", box(0.02, 1.7, 0.02), X().t(0, 2.0, r - 0.02));                            // rear door split
  for (let k = 0; k < 6; k++) b.put("metal", box(0.42, 0.03, 0.04), X().t(0.75, 1.3 + k * 0.25, r - 0.04)); // ladder rungs
  for (const s of [-1, 1]) b.put("metal", box(0.03, 1.5, 0.04), X().t(0.75 + s * 0.21, 1.9, r - 0.04));
  b.put("metal_dark", roundBox(0.8, 0.12, 0.8, 0.05, 2), X().t(-0.3, 3.04, -0.9));              // roof hatch
  for (const s of [-1, 1]) b.put("metal", box(0.04, 0.06, 3.8), X().t(s * (W / 2 - 0.12), 3.03, r + 2.15)); // roof rails
  headlamps(b, f + 0.09, 1.22, [0.78, -0.78], "rect", 0.3, 0.1);
  pushbar(b, f + 0.32, 0.6, 2.1);
  taillamps(b, r - 0.03, 1.3, [0.95, -0.95], 0.2, 0.18);
  lightbar(b, 2.56, f - 1.75, 1.6);
  for (const s of [-1, 1]) doorMirror(b, s, W / 2, 1.72, f - 1.25, "paint_black", 1.4);
  wheels(root, [f - 1.15, r + 1.3], W - 0.3, 0.52, 0.36, { spokes: 8, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L, width: W, height: 2.95, wheelRadius: 0.52 };
  return root;
}
function armored() {
  // angular armoured rescue vehicle
  const root = new Node("armored"), b = root.child("body");
  const L = 6.1, W = 2.45, f = L / 2;
  // the hull rides above the wheels on a chassis, armour skirts between the axles
  const HB = 1.13;
  const hull = [[W / 2, HB], [W / 2, 1.8], [W / 2 - 0.25, 2.55], [-W / 2 + 0.25, 2.55], [-W / 2, 1.8], [-W / 2, HB]];
  b.put("paint_navy", extrude(hull, L - 1.2), X().t(0, 0, -0.45));
  b.put("metal_dark", box(W - 0.75, 0.5, L - 0.6), X().t(0, 0.9, -0.1));
  for (const s of [-1, 1]) b.put("paint_navy", roundBox(0.1, 0.55, 1.6, 0.03, 1), X().t(s * (W / 2 - 0.06), HB - 0.24, -0.15));
  // sloped armoured nose, its screen laid on the slope
  const NS = [
    { z: f - 1.05, pts: [[W / 2, HB], [W / 2, 1.8], [W / 2 - 0.25, 2.3], [-W / 2 + 0.25, 2.3], [-W / 2, 1.8], [-W / 2, HB]] },
    { z: f, pts: [[W / 2 - 0.1, 1.0], [W / 2 - 0.1, 1.15], [W / 2 - 0.3, 1.35], [-W / 2 + 0.3, 1.35], [-W / 2 + 0.1, 1.15], [-W / 2 + 0.1, 1.0]] }
  ];
  b.put("paint_navy", loft(NS));
  const NK = bodyKit(b, NS);
  NK.top("plastic_black", f - 0.98, f - 0.42, -0.86, 0.86, 0.006);
  NK.top("glass", f - 0.95, f - 0.45, -0.82, 0.82, 0.011);
  NK.top("metal_dark", f - 0.71, f - 0.68, -0.82, 0.82, 0.014);                    // split bar
  for (const s of [-1, 1]) {
    const th = Math.atan2(0.25, 0.75);                                            // side window laid on the sloped upper flank
    b.put("glass", box(0.02, 0.3, 0.4), X().rz(s * th).t(s * (W / 2 - 0.1 + 0.008 * Math.cos(th)), 2.1 + 0.008 * Math.sin(th), 0.6));
    b.put("emit_cyan", box(0.012, 0.05, 4.4), X().t(s * (W / 2 + 0.012), 1.25, -0.4));
    for (let k = 0; k < 4; k++) b.put("metal_dark", box(0.03, 0.03, 0.03), X().t(s * (W / 2 + 0.02), 1.6, -2 + k * 1.2));
  }
  b.put("metal_dark", roundBox(0.7, 0.4, 0.7, 0.08, 2), X().t(0, 2.75, -0.4));                 // roof hatch
  headlamps(b, f + 0.01, 1.1, [0.75, -0.75], "rect", 0.25, 0.08);
  pushbar(b, f + 0.15, 0.78, 2.0);
  b.put("metal_dark", box(0.5, 0.2, 0.62), X().t(0, 0.8, f - 0.12));                          // pushbar mount off the chassis
  taillamps(b, -0.45 - (L - 1.2) / 2 - 0.012, 1.5, [0.95, -0.95], 0.18, 0.18);     // on the hull's back face
  lightbar(b, 2.6, 0.6, 1.5);
  wheels(root, [f - 1.2, -f + 1.3], W - 0.25, 0.55, 0.38, { spokes: 6, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L, width: W, height: 2.95, wheelRadius: 0.55 };
  return root;
}
function ramtruck() {
  const root = new Node("ramtruck"), b = root.child("body");
  const L = 7.0, W = 2.55, f = L / 2, r = -L / 2, P = "paint_navy";
  // cab-over: the cab rides above the front wheels, the engine nose sits ahead of them
  b.put(P, roundBox(W, 1.2, 2.2, 0.1, 2), X().t(0, 1.75, f - 1.6));                          // cab, z 0.8..3.0
  b.put("plastic_black", roundBox(W * 0.9, 0.66, 0.02, 0.02, 1), X().t(0, 2.0, f - 0.5 + 0.002));
  b.put("glass", roundBox(W * 0.86, 0.6, 0.02, 0.02, 1), X().t(0, 2.0, f - 0.5 + 0.006));
  for (const s of [-1, 1]) {
    b.put("glass", roundBox(0.02, 0.45, 0.7, 0.02, 1), X().t(s * (W / 2 + 0.002), 1.98, f - 1.05));   // door windows
    b.put("plastic_black", box(0.02, 0.6, 0.02), X().t(s * (W / 2 + 0.003), 1.6, f - 1.5));           // door line
    b.put("plastic_black", roundBox(0.32, 0.1, 1.3, 0.03, 1), X().t(s * (W / 2 - 0.12), 1.16, f - 1.2)); // fender over the front wheel
    b.put("plastic_gray", box(0.3, 0.05, 0.4), X().t(s * (W / 2 - 0.12), 0.62, f - 2.15));            // step behind the wheel
    b.put("metal_dark", box(0.05, 0.56, 0.05), X().t(s * (W / 2 - 0.22), 0.87, f - 2.15));
  }
  b.put(P, roundBox(W - 0.1, 0.9, 0.85, 0.08, 2), X().t(0, 1.0, f - 0.175));                // engine nose, z 2.9..3.75
  for (let k = 0; k < 5; k++) b.put("metal_dark", box(1.4, 0.035, 0.02), X().t(0, 0.78 + k * 0.09, f + 0.253));   // grille
  b.put("metal_dark", box(W - 1.0, 0.3, L - 1.2), X().t(0, 0.75, -0.6));                     // chassis, inside the wheels
  b.put(P, roundBox(W, 1.25, 3.6, 0.08, 2), X().t(0, 1.775, r + 1.9));                       // ballast body, clear of the tyres
  b.put("metal_dark", roundBox(W - 0.2, 0.16, 0.14, 0.03, 1), X().t(0, 0.78, r + 0.06));     // rear bumper
  // plough
  b.put("metal", loft([
    { z: f + 0.25, pts: [[1.55, 0.2], [1.55, 1.25], [-1.55, 1.25], [-1.55, 0.2]] },
    { z: f + 0.75, pts: [[1.7, 0.2], [1.7, 1.05], [-1.7, 1.05], [-1.7, 0.2]] }
  ]));
  for (let k = -3; k <= 3; k++) b.put("stripe_orange", box(0.22, 0.78, 0.012), X().t(k * 0.45, 0.63, f + 0.755));   // on the plough face
  for (const s of [-1, 1]) b.put("emit_cyan", box(0.012, 0.05, 3.4), X().t(s * (W / 2 + 0.005), 1.6, r + 1.9));
  headlamps(b, f + 0.26, 1.25, [0.85, -0.85], "rect", 0.3, 0.12);
  taillamps(b, r + 0.1 - 0.012, 1.45, [1.0, -1.0], 0.22, 0.16);
  lightbar(b, 2.42, f - 1.6, 1.8);
  for (const s of [-1, 1]) doorMirror(b, s, W / 2, 1.75, f - 0.75, P, 1.5);
  wheels(root, [f - 1.2, r + 2.2, r + 0.95], W - 0.3, 0.55, 0.4, { spokes: 8, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L + 0.7, width: W + 0.8, height: 2.6, wheelRadius: 0.55 };
  return root;
}
function motoOld() {
  const root = new Node("moto"), b = root.child("body");
  // frame and fairing
  b.put("paint_white", loft([
    { z: 0.95, pts: rrect(0.12, 0.65, 0.8, 0.04, 0.04, 2) },
    { z: 0.75, pts: rrect(0.46, 0.5, 1.05, 0.08, 0.16, 2) },
    { z: 0.35, pts: rrect(0.5, 0.42, 1.0, 0.08, 0.16, 2) },
    { z: -0.1, pts: rrect(0.36, 0.45, 0.85, 0.06, 0.12, 2) },
    { z: -0.6, pts: rrect(0.26, 0.6, 0.9, 0.05, 0.08, 2) },
    { z: -0.9, pts: rrect(0.16, 0.7, 0.85, 0.04, 0.04, 2) }
  ]));
  b.put("glass", box(0.42, 0.28, 0.02), X().rx(-0.55).t(0, 1.13, 0.68));
  b.put("metal_dark", roundBox(0.22, 0.3, 0.7, 0.05, 2), X().t(0, 0.42, 0.0));                 // engine
  b.put("chrome", cylinder(0.04, 0.05, 0.7, 10), X().rx(PI / 2 - 0.12).t(0.18, 0.38, -0.55));
  b.put("metal", cylinder(0.025, 0.025, 0.7, 8), X().rx(-0.45).t(0.11, 0.62, 0.62));           // forks
  b.put("metal", cylinder(0.025, 0.025, 0.7, 8), X().rx(-0.45).t(-0.11, 0.62, 0.62));
  b.put("head_light", cylinder(0.08, 0.08, 0.04, 14), X().rx(PI / 2).t(0, 0.88, 0.96));
  b.put("tail_light", box(0.16, 0.05, 0.02), X().t(0, 0.86, -0.92));
  b.put("lightbar_red", box(0.08, 0.06, 0.06), X().t(0.2, 1.0, 0.82));
  b.put("lightbar_blue", box(0.08, 0.06, 0.06), X().t(-0.2, 1.0, 0.82));
  b.put("lightbar_red", box(0.06, 0.06, 0.06), X().t(0.12, 0.95, -0.85));
  b.put("lightbar_blue", box(0.06, 0.06, 0.06), X().t(-0.12, 0.95, -0.85));
  for (const s of [-1, 1]) b.put("paint_white", roundBox(0.22, 0.35, 0.5, 0.06, 2), X().t(s * 0.3, 0.62, -0.45)); // panniers
  // rider
  b.put("cloth_dark", roundBox(0.42, 0.55, 0.32, 0.12, 2), X().rx(0.45).t(0, 1.25, -0.1));
  b.put("cloth_dark", roundBox(0.18, 0.5, 0.18, 0.07, 2), X().rx(-1.0).t(0.18, 0.85, 0.05));
  b.put("cloth_dark", roundBox(0.18, 0.5, 0.18, 0.07, 2), X().rx(-1.0).t(-0.18, 0.85, 0.05));
  b.put("cloth_dark", roundBox(0.12, 0.45, 0.12, 0.05, 2), X().rx(-1.1).t(0.24, 1.22, 0.28));
  b.put("cloth_dark", roundBox(0.12, 0.45, 0.12, 0.05, 2), X().rx(-1.1).t(-0.24, 1.22, 0.28));
  b.put("paint_white", lathe([[0.001, 0.25], [0.11, 0.22], [0.15, 0.12], [0.15, 0.0], [0.12, -0.08]], 14), X().t(0, 1.55, 0.08));
  b.put("glass", box(0.24, 0.08, 0.05), X().t(0, 1.6, 0.2));
  wheel(root, "wheel_0C", 0, 0.32, 0.78, 0.32, 0.14, { spokes: 5, rim: "metal_dark", lite: true });
  wheel(root, "wheel_1C", 0, 0.32, -0.72, 0.32, 0.17, { spokes: 5, rim: "metal_dark", lite: true });
  root.extras = { kind: "moto", length: 2.2, width: 0.8, height: 1.7, wheelRadius: 0.32 };
  return root;
}

// ── air (police) ────────────────────────────────────────────────────────────
function rotor(node, name, y, R, blades, mat = "metal_dark", chord = 0.25, z = 0) {
  const rn = node.child(name, [0, y, z]);
  rn.put("metal_dark", cylinder(0.12 * chord / 0.25, 0.16 * chord / 0.25, 0.22, 12));
  for (let k = 0; k < blades; k++) {
    const a = (k / blades) * PI * 2;
    // root grip, then a blade that narrows a little toward the tip
    rn.put("metal_dark", roundBox(0.5 * chord / 0.25, 0.07, chord * 0.55, 0.02, 1), X().t(0.3 * chord / 0.25, 0.04, 0).ry(a));
    rn.put(mat, loft([
      { z: 0.35, pts: [[chord / 2, 0.025], [-chord / 2, 0.035], [-chord / 2, 0.055], [chord / 2, 0.045]] },
      { z: R, pts: [[chord * 0.35, 0.03], [-chord * 0.4, 0.04], [-chord * 0.4, 0.052], [chord * 0.35, 0.045]] }
    ]), X().ry(PI / 2).ry(a));
  }
  return rn;
}
// a round tube between two points
function tube(node, mat, p0, p1, r0, r1 = r0, seg = 8) {
  const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], L = Math.hypot(d[0], d[1], d[2]);
  const phi = Math.acos(d[1] / L), psi = Math.atan2(d[0], d[2]);
  node.put(mat, cylinder(r1, r0, L, seg), X().rx(phi).ry(psi).t((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2));
}
const circ = (r, cy, n = 12, cx = 0) => Array.from({ length: n }, (_, k) => { const a = -PI / 2 + k / n * PI * 2; return [cx + Math.cos(a) * r, cy + Math.sin(a) * r]; });
// tail boom, fin with the tail rotor on its left, stabiliser and beacon
function heliTail(root, b, P, S, o) {
  const { z0, z1, y0, y1, r0, r1 } = o;
  b.put(P, loft([{ z: S(z1), pts: circ(S(r1), S(y1)) }, { z: S(z0), pts: circ(S(r0), S(y0)) }]));
  const fz = z1 + 0.55;                                                           // fin root starts just ahead of the boom end
  b.put(P, extrude([[0, -0.08], [0.55, 1.2], [0.98, 1.28], [0.85, 0.05], [0.62, -0.5], [0.38, -0.5]].map(([u, v]) => [S(u), S(v)]), S(0.1)),
    X().ry(PI / 2).t(0, S(y1), S(fz)));
  b.put(P, roundBox(S(1.9), S(0.06), S(0.4), S(0.02), 1), X().t(0, S(y1 + 0.02), S(z1 + 1.35)));
  for (const k of [-1, 1]) b.put(P, roundBox(S(0.05), S(0.4), S(0.36), S(0.02), 1), X().t(k * S(0.95), S(y1 + 0.1), S(z1 + 1.33)));
  b.put("emit_red", roundBox(S(0.09), S(0.07), S(0.12), S(0.02), 1), X().t(0, S(y1 + 1.3), S(fz - 0.92)));
  b.put("metal_dark", cylinder(S(0.07), S(0.07), S(0.12), 10), X().rz(PI / 2).t(S(0.1), S(y1 + 0.45), S(fz - 0.75)));
  const tr = root.child("rotor_tail", [S(0.17), S(y1 + 0.45), S(fz - 0.75)]);
  for (let k = 0; k < 2; k++) tr.put("metal_dark", roundBox(0.035, S(1.3), S(0.13), 0.01, 1), X().rx(k * PI / 2));
}
function heli(id = "heli", o = {}) {
  const root = new Node(id), b = root.child("body");
  const P = o.paint || "paint_navy", s = o.scale || 1, S = v => v * s;
  const st = (z, w, yb, yt, rb, rt) => ({ z: S(z), pts: rrect(S(w), S(yb), S(yt), S(rb), S(rt), 5) });
  // a rounded pod: chin and canopy forward, the cabin, the engine deck tapering into the boom
  const FS = [
    st(-2.45, 0.42, 1.7, 2.12, 0.2, 0.2),
    st(-1.9, 0.92, 1.3, 2.3, 0.42, 0.42),
    st(-1.2, 1.46, 0.8, 2.42, 0.6, 0.62),
    st(-0.5, 1.74, 0.56, 2.5, 0.52, 0.7),
    st(0.6, 1.8, 0.5, 2.5, 0.5, 0.75),
    st(1.5, 1.66, 0.54, 2.36, 0.5, 0.75),
    st(2.05, 1.32, 0.66, 2.05, 0.5, 0.62),
    st(2.4, 0.84, 0.86, 1.62, 0.36, 0.36),
    st(2.56, 0.3, 1.05, 1.3, 0.12, 0.12)
  ];
  b.put(P, loft(FS));
  const K = bodyKit(b, FS);
  // canopy: one wrapped screen over the nose and up onto the roof, framed
  const yTop = x => K.topAt(S(1.05), x)[1] - S(0.08);
  const canopy = (x0, x1, y0, dy) => (a, c) => { const x = S(lerp(x0, x1, a)); return [x, lerp(S(y0), yTop(x) + S(dy), c)]; };
  K.endOn("plastic_black", 1, canopy(-0.66, 0.66, 1.1, 0.04), 0.007, { depth: S(1.8) });
  K.endOn("glass", 1, canopy(-0.62, 0.62, 1.15, 0), 0.014, { depth: S(1.8) });
  K.endOn("plastic_black", 1, canopy(-0.025, 0.025, 1.12, 0.03), 0.02, { depth: S(1.8) });      // centre post
  for (const k of [-1, 1]) {
    // door windows with their frames, door shut lines, a handle
    for (const [z0, z1] of [[0.88, 1.5], [-0.42, 0.72]]) {
      K.side("plastic_black", k, S(z0 - 0.04), S(z1 + 0.04), S(1.38), S(2.12), 0.006);
      K.side("glass", k, S(z0), S(z1), S(1.42), S(2.08), 0.013);
    }
    for (const z of [1.62, 0.8, -0.55]) K.seamV(k, S(z), S(0.66), S(2.2));
    K.side("chrome", k, S(0.55), S(0.68), S(1.3), S(1.34), 0.012);
    if (o.stripe !== false) {
      K.side("paint_white", k, S(-0.85), S(1.9), S(0.92), S(1.3), 0.004);
      K.side("emit_cyan", k, S(-0.78), S(1.82), S(1.08), S(1.14), 0.007);
    }
  }
  // engine deck: cowl on the roof, intakes, exhausts, mast
  const ES = [
    st(-1.75, 0.5, 2.15, 2.5, 0.1, 0.2), st(-1.2, 0.95, 2.3, 2.88, 0.15, 0.34),
    st(-0.2, 1.05, 2.35, 2.98, 0.15, 0.4), st(0.5, 0.95, 2.35, 2.92, 0.15, 0.38), st(0.9, 0.42, 2.38, 2.62, 0.1, 0.14)
  ];
  b.put(P, loft(ES));
  const EK = bodyKit(b, ES);
  for (const k of [-1, 1]) {
    EK.side("metal_dark", k, S(-0.5), S(0.25), S(2.55), S(2.72), 0.008);
    tube(b, "metal_dark", [k * S(0.22), S(2.6), S(-1.2)], [k * S(0.34), S(2.72), S(-1.75)], S(0.09), S(0.1));
  }
  b.put("metal_dark", cylinder(S(0.1), S(0.14), S(0.4), 12), X().t(0, S(3.12), 0));
  rotor(root, "rotor_main", S(3.34), S(5.2), o.blades || 4, "metal_dark", S(0.3));
  heliTail(root, b, P, S, { z0: -2.2, z1: -6.55, y0: 1.92, y1: 2.08, r0: 0.25, r1: 0.14 });
  // skids on swept cross tubes
  for (const k of [-1, 1]) {
    for (const z of [1.15, -0.7]) tube(b, "metal_dark", [k * S(0.5), S(0.66), S(z)], [k * S(1.08), S(0.06), S(z)], S(0.045));
    tube(b, "metal_dark", [k * S(1.1), S(0.06), S(-1.35)], [k * S(1.1), S(0.06), S(1.7)], S(0.05));
    tube(b, "metal_dark", [k * S(1.1), S(0.06), S(1.68)], [k * S(1.1), S(0.3), S(2.02)], S(0.05));
  }
  // belly: strobes, aerials, the spotlight on a short mount
  b.put("lightbar_red", roundBox(S(0.3), S(0.08), S(0.16), S(0.03), 1), X().t(S(0.28), S(0.53), S(0.3)));
  b.put("lightbar_blue", roundBox(S(0.3), S(0.08), S(0.16), S(0.03), 1), X().t(S(-0.28), S(0.53), S(0.3)));
  b.put("metal_dark", cylinder(S(0.01), S(0.02), S(0.35), 6), X().rx(-0.6).t(0, S(0.56), S(-0.9)));
  b.put("metal_dark", cylinder(S(0.07), S(0.09), S(0.18), 10), X().t(0, S(0.6), S(1.85)));
  const sp = root.child("spotlight", [0, S(0.45), S(1.85)]);
  sp.put("metal_dark", cylinder(S(0.16), S(0.2), S(0.35), 12), X().rx(PI / 2));
  sp.put("emit_white", cylinder(S(0.14), S(0.14), 0.02, 12), X().rx(PI / 2).t(0, 0, S(0.18)));
  if (o.extra) o.extra(b, S, K);
  root.extras = { kind: "air", length: 9.5 * s, width: 2.2 * s, height: 3.0 * s };
  return root;
}
function drone() {
  // police quadcopter: a tapered shell, camera gimbal, four guarded props, skids
  const root = new Node("drone"), b = root.child("body");
  const DS = [
    { z: -0.3, pts: rrect(0.2, -0.035, 0.05, 0.03, 0.035, 3) }, { z: -0.2, pts: rrect(0.38, -0.075, 0.085, 0.05, 0.065, 3) },
    { z: 0.12, pts: rrect(0.44, -0.085, 0.1, 0.05, 0.08, 3) }, { z: 0.26, pts: rrect(0.34, -0.07, 0.08, 0.04, 0.06, 3) },
    { z: 0.34, pts: rrect(0.16, -0.03, 0.04, 0.02, 0.03, 3) }
  ];
  b.put("paint_black", loft(DS));
  const K = bodyKit(b, DS);
  K.top("emit_cyan", -0.18, 0.2, -0.012, 0.012, 0.004);                                  // spine light
  for (const s of [-1, 1]) K.side("paint_white", s, -0.16, 0.2, -0.02, 0.035, 0.003);
  K.end("plastic_black", 1, -0.06, 0.06, -0.015, 0.035, 0.004);
  K.end("glass", 1, -0.05, 0.05, -0.008, 0.028, 0.008);                                  // obstacle sensor
  b.put("plastic_gray", roundBox(0.2, 0.05, 0.24, 0.015, 1), X().t(0, 0.11, -0.04));       // battery
  // gimbal camera under the nose
  b.put("metal_dark", cylinder(0.03, 0.03, 0.05, 10), X().t(0, -0.1, 0.18));
  b.put("plastic_gray", lathe([[0.001, -0.06], [0.045, -0.05], [0.06, 0], [0.045, 0.05], [0.001, 0.06]], 12), X().t(0, -0.17, 0.18));
  b.put("glass", cylinder(0.025, 0.025, 0.012, 10), X().rx(PI / 2).t(0, -0.17, 0.239));
  b.put("emit_red", cylinder(0.012, 0.012, 0.006, 8), X().rx(PI / 2).t(0.04, -0.14, 0.225));
  // landing skids
  for (const s of [-1, 1]) {
    tube(b, "plastic_black", [s * 0.16, -0.22, -0.2], [s * 0.16, -0.22, 0.2], 0.012);
    for (const z of [-0.12, 0.12]) tube(b, "plastic_black", [s * 0.1, -0.06, z], [s * 0.16, -0.22, z], 0.01);
  }
  for (let k = 0; k < 4; k++) {
    const a = PI / 4 + k * PI / 2, c = Math.cos(a), sn = Math.sin(a), x = c * 0.5, z = sn * 0.5;
    tube(b, "paint_black", [c * 0.13, 0.0, sn * 0.13], [x, 0.03, z], 0.028, 0.02);                 // arm
    b.put("metal_dark", cylinder(0.05, 0.055, 0.08, 14), X().t(x, 0.04, z));                       // motor
    b.put(k % 2 ? "lightbar_red" : "lightbar_blue", roundBox(0.06, 0.025, 0.06, 0.01, 1), X().t(x, -0.005, z));
    // prop guard on three struts
    b.put("plastic_gray", torus(0.25, 0.012, 24, 6), X().t(x, 0.1, z));
    for (const d of [a - PI / 2, a, a + PI / 2]) tube(b, "plastic_gray", [x, 0.05, z], [x + Math.cos(d) * 0.245, 0.1, z + Math.sin(d) * 0.245], 0.008);
    const r = root.child("rotor_" + (k + 1), [x, 0.1, z]);
    r.put("metal", cylinder(0.025, 0.03, 0.03, 10));
    for (const sgn of [0, PI]) r.put("plastic_black", loft([
      { z: 0.02, pts: [[0.022, -0.004], [-0.022, 0.004], [-0.022, 0.01], [0.022, 0.002]] },
      { z: 0.22, pts: [[0.012, 0.0], [-0.016, 0.004], [-0.016, 0.008], [0.012, 0.004]] }
    ]), X().ry(sgn));
  }
  root.extras = { kind: "drone", length: 1.3, width: 1.3, height: 0.4 };
  return root;
}

// ── military ground ─────────────────────────────────────────────────────────
// a black flare round each wheel arch, on the flank
function archFlares(b, axles, wheelY, archR, W, r = 0.045) {
  for (const az of axles) for (const s of [-1, 1])
    b.put("plastic_black", torus(archR + 0.02, r, 18, 6, PI * 0.92, -PI * 0.46), X().rz(PI / 2).t(s * (W / 2 - 0.01), wheelY, az));
}
// a seat: cushion and a backrest leaning back
function seat(b, x, y, z, w = 0.46) {
  b.put("interior", roundBox(w, 0.12, 0.46, 0.04, 2), X().t(x, y + 0.06, z));
  b.put("interior", roundBox(w - 0.02, 0.52, 0.1, 0.04, 2), X().rx(-0.16).t(x, y + 0.36, z - 0.24));
}
// round headlamp: chrome bezel ring set into the nose, lens dome inside it
function roundLamp(b, BS, x, y, r) {
  const z = endZ(BS, x, y, 1);
  b.put("chrome", cylinder(r + 0.02, r + 0.025, 0.06, 18), X().rx(PI / 2).t(x, y, z));
  b.put("head_light", lathe([[0.001, 0.035], [r * 0.6, 0.03], [r, 0.0], [r, -0.02]], 16), X().rx(PI / 2).t(x, y, z + 0.012));
}
function jeep() {
  const root = new Node("jeep"), b = root.child("body"), P = "paint_olive";
  const L = 4.1, W = 1.9, f = L / 2, r = -L / 2, AX = [1.3, -1.25], WY = 0.42, AR = 0.5;
  const BS = lowerBodyStations({ axles: AX, wheelY: WY, archR: AR, stations: [
    [f, W * 0.9, 0.5, 1.0, 0.04, 0.06, 0], [f - 0.08, W, 0.45, 1.08, 0.04, 0.06, 0], [0.9, W, 0.45, 1.12, 0.04, 0.06, 0],
    [0.4, W, 0.45, 1.0, 0.04, 0.04, 0], [-1.6, W, 0.45, 1.0, 0.04, 0.04, 0], [r, W, 0.5, 1.0, 0.04, 0.04, 0]] });
  b.put(P, loft(BS));
  archLiners(b, AX, WY, AR, W);
  archFlares(b, AX, WY, AR, W);
  const K = bodyKit(b, BS);
  // open tub: dark floor, a rolled rim round it, seats, dash and wheel
  K.top("interior", -1.9, 0.5, -W / 2 + 0.1, W / 2 - 0.1, 0.004);
  for (const s of [-1, 1]) b.put(P, roundBox(0.1, 0.08, 2.5, 0.035, 2), X().t(s * (W / 2 - 0.05), 1.03, -0.7));
  b.put(P, roundBox(W, 0.08, 0.1, 0.035, 2), X().t(0, 1.03, r + 0.08));
  seat(b, 0.42, 1.0, -0.05); seat(b, -0.42, 1.0, -0.05); seat(b, 0, 1.0, -1.25, 1.4);
  b.put("interior", roundBox(W - 0.24, 0.2, 0.22, 0.05, 2), X().t(0, 1.12, 0.5));
  tube(b, "plastic_black", [0.42, 1.12, 0.44], [0.42, 1.32, 0.28], 0.022);
  b.put("plastic_black", torus(0.16, 0.018, 20, 6), X().rx(1.0).t(0.42, 1.35, 0.26));
  // upright windscreen in a tube frame, leaning back a little
  for (const s of [-1, 1]) tube(b, "metal_dark", [s * 0.8, 1.06, 0.64], [s * 0.8, 1.66, 0.5], 0.03);
  tube(b, "metal_dark", [-0.83, 1.64, 0.505], [0.83, 1.64, 0.505], 0.03);
  tube(b, "metal_dark", [-0.83, 1.12, 0.63], [0.83, 1.12, 0.63], 0.025);
  b.put("glass", box(1.56, 0.5, 0.012), X().rx(-0.23).t(0, 1.38, 0.57));
  // nose: slotted grille, round lamps, bumper, bonnet latches
  for (let k = -3; k <= 3; k++) K.end("plastic_black", 1, k * 0.1 - 0.03, k * 0.1 + 0.03, 0.6, 0.92, 0.006);
  for (const s of [-1, 1]) {
    roundLamp(b, BS, s * 0.6, 0.82, 0.1);
    K.end("signal_amber", 1, s * 0.6 - 0.05, s * 0.6 + 0.05, 0.62, 0.67, 0.012);
    b.put("metal_dark", roundBox(0.06, 0.1, 0.04, 0.015, 1), X().t(s * 0.65, 1.0, f - 0.02));
    K.end("tail_light", -1, s * 0.78 - 0.06, s * 0.78 + 0.06, 0.78, 0.88, 0.014);
  }
  b.put("metal_dark", roundBox(W + 0.06, 0.14, 0.14, 0.03, 1), X().t(0, 0.55, f + 0.06));
  for (const s of [-1, 1]) b.put("metal_dark", roundBox(0.3, 0.12, 0.14, 0.03, 1), X().t(s * 0.75, 0.56, r - 0.06));
  K.top("plastic_black", 1.3, 1.75, -0.32, -0.3, 0.006); K.top("plastic_black", 1.3, 1.75, 0.3, 0.32, 0.006);
  // roll bar braced back to the tub corners, lights on top
  for (const s of [-1, 1]) {
    tube(b, "metal_dark", [s * 0.85, 1.0, -0.6], [s * 0.85, 1.95, -0.6], 0.035);
    tube(b, "metal_dark", [s * 0.85, 1.85, -0.62], [s * 0.85, 1.04, -1.9], 0.03);
  }
  tube(b, "metal_dark", [-0.88, 1.95, -0.6], [0.88, 1.95, -0.6], 0.035);
  b.put("lightbar_red", roundBox(0.16, 0.08, 0.1, 0.03, 1), X().t(0.45, 2.02, -0.6));
  b.put("lightbar_blue", roundBox(0.16, 0.08, 0.1, 0.03, 1), X().t(-0.45, 2.02, -0.6));
  // spare on the tail, jerry can, whip aerial
  b.put("rubber", cylinder(0.32, 0.32, 0.22, 18), X().rx(PI / 2).t(0, 0.95, r - 0.13));
  b.put("metal_dark", cylinder(0.2, 0.2, 0.24, 12), X().rx(PI / 2).t(0, 0.95, r - 0.13));
  b.put(P, roundBox(0.14, 0.4, 0.3, 0.03, 1), X().t(-0.75, 1.2, -1.75));
  tube(b, "metal_dark", [0.85, 1.02, -1.85], [0.92, 2.9, -2.1], 0.012, 0.006);
  wheels(root, AX, W - 0.22, WY, 0.3, { spokes: 5, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L, width: W, height: 1.95, wheelRadius: WY };
  return root;
}
function turretGun(root, name, y, z, o = {}) {
  const t = root.child("turret", [0, y, z]);
  const s = o.scale || 1, P = o.paint || "paint_olive";
  if (o.ring) t.put("metal_dark", cylinder(0.45 * s, 0.5 * s, 0.2 * s, 16));
  if (o.house) t.put(P, o.house);
  const bn = t.child("barrel", [0, o.barrelY || 0.25 * s, o.barrelZ || 0.3 * s]);
  bn.put("metal_dark", cylinder(o.br || 0.06 * s, o.br || 0.06 * s, o.bl || 1.2 * s, 10), X().rx(PI / 2).t(0, 0, (o.bl || 1.2 * s) / 2));
  if (o.muzzle) bn.put("metal_dark", cylinder((o.br || 0.06) * 1.5, (o.br || 0.06) * 1.5, 0.35 * s, 10), X().rx(PI / 2).t(0, 0, o.bl - 0.15));
  return t;
}
// gunner's ring with a curved shield and a machine gun
function shieldTurret(root, y, z, P) {
  const t = root.child("turret", [0, y, z]);
  t.put("metal_dark", cylinder(0.48, 0.5, 0.16, 18));
  const arc = [];
  for (let k = 0; k <= 8; k++) { const a = -0.9 + k / 8 * 1.8; arc.push([Math.sin(a) * 0.5, Math.cos(a) * 0.5]); }
  const inner = arc.map(([x, z]) => [x * 0.92, z * 0.92]).reverse();
  t.put(P, extrude([...arc, ...inner].map(([x, z]) => [x, z]).reverse(), 0.5), X().rx(PI / 2).t(0, 0.33, 0));
  t.put("glass", box(0.18, 0.1, 0.02), X().t(0, 0.42, 0.5));
  const bn = t.child("barrel", [0, 0.32, 0.3]);
  bn.put("metal_dark", roundBox(0.14, 0.14, 0.42, 0.03, 1), X().t(0, 0, 0.05));
  bn.put("metal_dark", cylinder(0.035, 0.035, 0.95, 10), X().rx(PI / 2).t(0, 0.02, 0.7));
  bn.put("metal_dark", roundBox(0.1, 0.12, 0.14, 0.02, 1), X().t(0.12, -0.04, 0.0));
  return t;
}
function humvee() {
  const root = new Node("humvee"), b = root.child("body"), P = "paint_sand";
  const L = 4.9, W = 2.2, f = L / 2, r = -L / 2, AX = [1.6, -1.65], WY = 0.46, AR = 0.55;
  const BS = lowerBodyStations({ axles: AX, wheelY: WY, archR: AR, stations: [
    [f, W * 0.92, 0.55, 1.05, 0.04, 0.06, 0], [f - 0.12, W, 0.5, 1.12, 0.04, 0.08, 0], [1.0, W, 0.5, 1.15, 0.04, 0.08, 0],
    [0, W, 0.5, 1.15, 0.04, 0.06, 0], [-1.9, W, 0.5, 1.15, 0.04, 0.06, 0], [r, W, 0.55, 1.12, 0.04, 0.06, 0]] });
  b.put(P, loft(BS));
  archLiners(b, AX, WY, AR, W);
  archFlares(b, AX, WY, AR, W, 0.05);
  const K = bodyKit(b, BS);
  // armoured cab: a steep split screen, flat flanks, a sloped hard top behind
  const cs = (z, w, yt) => ({ z, pts: rrect(w, 1.05, yt, 0.02, 0.07, 2) });
  const CS = [cs(-2.4, W - 0.2, 1.5), cs(-1.75, W - 0.14, 1.64), cs(-1.6, W - 0.14, 1.88), cs(0.74, W - 0.14, 1.88), cs(1.04, W - 0.12, 1.22)];
  b.put(P, loft(CS));
  const CK = bodyKit(b, CS);
  CK.end("plastic_black", 1, -0.98, 0.98, 1.26, 1.84, 0.006);
  for (const s of [-1, 1]) {
    const [a, c] = s > 0 ? [0.035, 0.94] : [-0.94, -0.035];
    CK.end("glass", 1, a, c, 1.3, 1.8, 0.016);
    for (const [z0, z1] of [[0.05, 0.62], [-1.12, -0.45]]) {
      CK.side("metal_dark", s, z0 - 0.05, z1 + 0.05, 1.33, 1.8, 0.008);
      CK.side("glass", s, z0, z1, 1.38, 1.76, 0.016);
    }
    for (const z of [0.7, -0.06, -0.38, -1.2]) { CK.seamV(s, z, 1.2, 1.84); K.seamV(s, z, K.span(z, s)[0] + 0.06, 1.13); }
    for (const z of [-0.2, -1.36]) K.side("plastic_black", s, z, z + 0.13, 1.0, 1.04, 0.012);
    doorMirror(b, s, W / 2 - 0.07, 1.6, 0.85, P, 1.3);
  }
  shieldTurret(root, 1.95, -0.6, P);
  // nose: grille slots between the lamps, lamps in bezels, brush bar, tow eyes
  for (let k = -4; k <= 4; k++) K.end("plastic_black", 1, k * 0.085 - 0.025, k * 0.085 + 0.025, 0.66, 0.98, 0.006);
  for (const s of [-1, 1]) {
    const [a, c] = s > 0 ? [0.6, 0.9] : [-0.9, -0.6];
    K.end("plastic_black", 1, a - 0.02, c + 0.02, 0.84, 0.98, 0.006);
    K.end("head_light", 1, a, c, 0.86, 0.96, 0.015);
    K.end("signal_amber", 1, a + 0.08, c - 0.08, 0.7, 0.76, 0.012);
    K.end("plastic_black", -1, a - 0.02, c + 0.02, 0.88, 1.02, 0.006);
    K.end("tail_light", -1, a, c, 0.9, 1.0, 0.015);
    b.put("metal_dark", torus(0.05, 0.015, 10, 5), X().rx(PI / 2).t(s * 0.5, 0.55, f + 0.03));
  }
  K.top("plastic_black", 1.35, 1.9, -0.4, 0.4, 0.006);
  for (let k = 0; k < 5; k++) K.top("metal_dark", 1.4 + k * 0.1, 1.44 + k * 0.1, -0.38, 0.38, 0.011);
  b.put("metal_dark", roundBox(W * 0.94, 0.16, 0.18, 0.04, 2), X().t(0, 0.6, f + 0.06));
  b.put("metal_dark", roundBox(W * 0.9, 0.16, 0.16, 0.04, 2), X().t(0, 0.62, r - 0.05));
  tube(b, "metal_dark", [-0.95, 1.5, -2.2], [-1.0, 3.2, -2.35], 0.012, 0.006);
  wheels(root, AX, W - 0.3, WY, 0.36, { spokes: 6, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L, width: W, height: 2.4, wheelRadius: WY };
  return root;
}
// a framed window flush on a vertical flank at x = s * xf
function flankWindow(b, s, xf, y, z, h, d) {
  b.put("metal_dark", roundBox(0.03, h + 0.08, d + 0.08, 0.015, 1), X().t(s * (xf + 0.005), y, z));
  b.put("glass", roundBox(0.03, h, d, 0.012, 1), X().t(s * (xf + 0.012), y, z));
}
function mrap() {
  const root = new Node("mrap"), b = root.child("body"), P = "paint_sand";
  const L = 6.6, W = 2.5, f = L / 2, r = -f;
  // V-hull: the sides start above the tyres, the V runs down between them
  const hull = [[0, 0.9], [W / 2, 1.32], [W / 2, 2.55], [W / 2 - 0.18, 2.95], [-W / 2 + 0.18, 2.95], [-W / 2, 2.55], [-W / 2, 1.32]];
  b.put(P, extrude(hull, L - 1.6), X().t(0, 0, -0.8));
  // cab nose: the roof drops onto a raked screen
  const NS = [
    { z: 1.7, pts: hull.slice().reverse() },
    { z: 2.25, pts: [[0, 1.0], [W / 2 - 0.06, 1.34], [W / 2 - 0.06, 2.15], [W / 2 - 0.3, 2.4], [-W / 2 + 0.3, 2.4], [-W / 2 + 0.06, 2.15], [-W / 2 + 0.06, 1.34]].reverse() }
  ];
  b.put(P, loft(NS));
  const NK = bodyKit(b, NS);
  NK.top("metal_dark", 1.76, 2.2, -0.98, 0.98, 0.008);
  NK.top("glass", 1.79, 2.17, -0.94, -0.03, 0.016);
  NK.top("glass", 1.79, 2.17, 0.03, 0.94, 0.016);
  // engine bay ahead of the cab, above the front tyres; chassis under it
  b.put(P, roundBox(W - 0.3, 0.72, 1.25, 0.08, 2), X().t(0, 1.6, 2.82));
  b.put("metal_dark", box(1.5, 0.45, 1.6), X().t(0, 1.05, 2.6));
  for (let k = 0; k < 6; k++) b.put("metal_dark", box(1.3, 0.035, 0.03), X().t(0, 1.4 + k * 0.08, 3.448));
  for (const s of [-1, 1]) {
    b.put("plastic_black", roundBox(0.34, 0.16, 0.03, 0.02, 1), X().t(s * 0.85, 1.78, 3.448));
    b.put("head_light", roundBox(0.3, 0.12, 0.03, 0.02, 1), X().t(s * 0.85, 1.78, 3.458));
    b.put("plastic_black", roundBox(0.62, 0.07, 1.5, 0.03, 1), X().t(s * 1.12, 1.36, 1.9));        // fenders over the tyres
    b.put("plastic_black", roundBox(0.62, 0.07, 1.5, 0.03, 1), X().t(s * 1.12, 1.36, -1.7));
    // windows, door shut lines, handles, steps
    flankWindow(b, s, W / 2, 2.2, 1.2, 0.48, 0.58);
    flankWindow(b, s, W / 2, 2.25, -0.2, 0.36, 0.42);
    flankWindow(b, s, W / 2, 2.25, -1.4, 0.36, 0.42);
    for (const z of [1.62, 0.6, -0.9]) b.put("metal_dark", box(0.012, 1.25, 0.025), X().t(s * (W / 2 + 0.004), 1.95, z));
    b.put("metal_dark", roundBox(0.04, 0.05, 0.2, 0.015, 1), X().t(s * (W / 2 + 0.02), 1.9, 0.82));
    b.put("metal_dark", box(0.08, 0.06, 4.3), X().t(s * (W / 2 + 0.03), 2.6, -0.7));
    for (const y of [0.95, 0.6]) b.put("metal_dark", box(0.3, 0.04, 0.55), X().t(s * (W / 2 - 0.12), y, 0.95));
    for (const z of [0.72, 1.18]) tube(b, "metal_dark", [s * (W / 2 - 0.05), 1.35, z], [s * (W / 2 - 0.05), 0.58, z], 0.02);
    b.put("plastic_black", roundBox(0.2, 0.18, 0.03, 0.02, 1), X().t(s * 0.95, 1.7, r - 0.008));
    b.put("tail_light", roundBox(0.16, 0.14, 0.03, 0.02, 1), X().t(s * 0.95, 1.7, r - 0.016));
  }
  // rear door with its window, spare wheel beside it
  b.put("metal_dark", box(0.025, 1.4, 0.012), X().t(0.35, 2.0, r - 0.004));
  b.put("metal_dark", box(0.9, 0.025, 0.012), X().t(-0.1, 2.7, r - 0.004));
  flankWindowRear(b, -0.1, 2.35, r, 0.3, 0.4);
  b.put("rubber", cylinder(0.5, 0.5, 0.3, 18), X().rx(PI / 2).t(0.78, 1.95, r - 0.17));
  b.put("metal_dark", cylinder(0.3, 0.3, 0.32, 12), X().rx(PI / 2).t(0.78, 1.95, r - 0.17));
  b.put("metal_dark", roundBox(W * 0.9, 0.2, 0.25, 0.04, 1), X().t(0, 1.25, r - 0.05));
  b.put("metal_dark", roundBox(W, 0.25, 0.25, 0.05, 2), X().t(0, 0.95, 3.5));
  shieldTurret(root, 2.95, -0.3, P);
  tube(b, "metal_dark", [-1.0, 2.9, -2.7], [-1.05, 4.4, -2.85], 0.014, 0.007);
  wheels(root, [1.9, -1.7], W - 0.25, 0.6, 0.45, { spokes: 6, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L, width: W, height: 3.4, wheelRadius: 0.6 };
  return root;
}
function flankWindowRear(b, x, y, z, h, w) {
  b.put("metal_dark", roundBox(w + 0.08, h + 0.08, 0.03, 0.015, 1), X().t(x, y, z - 0.005));
  b.put("glass", roundBox(w, h, 0.03, 0.012, 1), X().t(x, y, z - 0.012));
}
function apc() {
  const root = new Node("apc"), b = root.child("body"), P = "paint_olive";
  const L = 7.6, W = 2.75, f = L / 2, r = -f + 0.6;
  const hull = [[W / 2 - 0.25, 0.65], [W / 2, 1.2], [W / 2, 2.0], [W / 2 - 0.35, 2.45], [-W / 2 + 0.35, 2.45], [-W / 2, 2.0], [-W / 2, 1.2], [-W / 2 + 0.25, 0.65]];
  b.put(P, extrude(hull, L - 1.2), X().t(0, 0, -0.5));
  const NS = [{ z: f - 1.1, pts: hull.slice().reverse() }, { z: f, pts: hull.map(([x, y]) => [x * 0.85, 0.75 + (y - 0.65) * 0.55]).reverse() }];
  b.put(P, loft(NS));
  const NK = bodyKit(b, NS);
  NK.top("metal_dark", f - 0.85, f - 0.25, -0.9, 0.9, 0.03);                               // trim vane on the glacis
  for (const s of [-1, 1]) {
    // lamps in cages on the nose
    const lx = s * 0.9, ly = 1.25, lz = endZ(NS, lx, ly, 1);
    b.put("plastic_black", roundBox(0.24, 0.14, 0.06, 0.02, 1), X().t(lx, ly, lz));
    b.put("head_light", roundBox(0.2, 0.1, 0.04, 0.02, 1), X().t(lx, ly, lz + 0.02));
    for (const dx of [-0.1, 0.1]) tube(b, "metal_dark", [lx + dx, ly - 0.09, lz], [lx + dx, ly - 0.09, lz + 0.16], 0.012);
    tube(b, "metal_dark", [lx - 0.13, ly + 0.09, lz + 0.15], [lx + 0.13, ly + 0.09, lz + 0.15], 0.012);
    for (const dx of [-0.1, 0.1]) tube(b, "metal_dark", [lx + dx, ly + 0.09, lz - 0.02], [lx + dx, ly + 0.09, lz + 0.16], 0.012);
    // flank: rail, vision blocks, side door, exhaust grille, stowage bin
    b.put("metal_dark", box(0.06, 0.08, 5.8), X().t(s * (W / 2 + 0.02), 1.55, -0.5));
    for (let k = 0; k < 3; k++) flankWindow(b, s, W / 2, 1.82, -1.5 + k * 1.0, 0.12, 0.26);
    for (const z of [0.35, -0.6]) b.put("metal_dark", box(0.012, 0.7, 0.025), X().t(s * (W / 2 + 0.004), 1.62, z));
    b.put("metal_dark", box(0.012, 0.025, 0.95), X().t(s * (W / 2 + 0.004), 1.98, -0.125));
    b.put("metal_dark", roundBox(0.03, 0.3, 0.6, 0.01, 1), X().t(s * (W / 2 + 0.005), 1.75, 2.1));
    for (let k = 0; k < 5; k++) b.put("plastic_black", box(0.02, 0.02, 0.56), X().t(s * (W / 2 + 0.018), 1.63 + k * 0.06, 2.1));
    b.put(P, roundBox(0.3, 0.4, 0.9, 0.04, 1), X().t(s * (W / 2 - 0.05), 2.2, -2.5));
    // tail: lamps, ramp seams
    b.put("plastic_black", roundBox(0.2, 0.16, 0.03, 0.02, 1), X().t(s * 1.0, 1.6, -f + 0.6 - 0.008));
    b.put("tail_light", roundBox(0.16, 0.12, 0.03, 0.02, 1), X().t(s * 1.0, 1.6, -f + 0.6 - 0.016));
    b.put("metal_dark", box(0.025, 1.2, 0.012), X().t(s * 0.7, 1.55, -f + 0.6 - 0.004));
  }
  b.put("metal_dark", box(1.42, 0.025, 0.012), X().t(0, 2.15, -f + 0.6 - 0.004));
  // roof hatches
  for (const [x, z] of [[-0.6, -1.0], [0.6, -1.0], [0, -2.3]]) {
    b.put("metal_dark", cylinder(0.36, 0.38, 0.08, 16), X().t(x, 2.47, z));
    b.put(P, cylinder(0.32, 0.34, 0.08, 16), X().t(x, 2.52, z));
  }
  tube(b, "metal_dark", [-1.0, 2.4, -2.6], [-1.05, 4.0, -2.75], 0.014, 0.007);
  tube(b, "metal_dark", [1.0, 2.4, -2.6], [1.05, 3.6, -2.75], 0.014, 0.007);
  const tt = turretGun(root, "turret", 2.45, 0.6, { ring: true, house: roundBox(1.2, 0.5, 1.3, 0.1, 2), bl: 1.8, br: 0.06, barrelY: 0.2, barrelZ: 0.5 });
  tt.put("glass", box(0.3, 0.08, 0.02), X().t(0.3, 0.12, 0.66));
  smokeLaunchers(tt, 0.45, 0.2, 0.55, 0.5); smokeLaunchers(tt, -0.45, 0.2, 0.55, -0.5);
  wheels(root, [2.6, 1.3, -1.4, -2.7], W - 0.3, 0.55, 0.4, { spokes: 6, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L, width: W, height: 3.0, wheelRadius: 0.55 };
  return root;
}
/* Tracked hull: track runs, road wheels named wheel_* so they spin. */
function tracks(root, b, L, W, wr, n, paint = "paint_olive") {
  const tw = 0.62, R = wr * 1.05;
  // the belt seen from the side: a loop round the sprocket (front, raised a
  // little) and the idler (rear), extruded across its width
  const zf = L / 2 - R, zr = -L / 2 + R, lift = R * 0.25, poly = [];
  for (let k = 0; k <= 10; k++) { const a = -PI / 2 + k / 10 * PI; poly.push([-(zf + Math.cos(a) * R), R + lift + Math.sin(a) * R]); }
  for (let k = 0; k <= 10; k++) { const a = PI / 2 + k / 10 * PI; poly.push([-(zr + Math.cos(a) * R), R + Math.sin(a) * R]); }
  poly.reverse();
  for (const s of [-1, 1]) {
    const x = s * (W / 2 - tw / 2 - 0.03), face = x + s * tw / 2;
    b.put("rubber", extrude(poly, tw), X().ry(PI / 2).t(x, 0, 0));
    // tread plates on the ground run and the return run
    for (let z = zr; z <= zf + 0.01; z += 0.34) {
      b.put("metal_dark", box(tw + 0.04, 0.05, 0.14), X().t(x, 0.015 + lift * ((z - zr) / (zf - zr)), z));
      b.put("metal_dark", box(tw + 0.04, 0.05, 0.14), X().t(x, 2 * R + lift * ((z - zr) / (zf - zr)) - 0.01, z));
    }
    // sprocket and idler hubs on the outer face
    b.put("metal_dark", cylinder(R * 0.78, R * 0.78, 0.06, 12), X().rz(PI / 2).t(face + s * 0.02, R + lift, zf));
    b.put("metal", cylinder(R * 0.3, R * 0.3, 0.08, 10), X().rz(PI / 2).t(face + s * 0.04, R + lift, zf));
    b.put("metal_dark", cylinder(R * 0.72, R * 0.72, 0.06, 12), X().rz(PI / 2).t(face + s * 0.02, R, zr));
    // side skirt over the top of the run, and the fender shelf above it
    b.put(paint, roundBox(0.06, R * 0.85, L - R * 1.2, 0.02, 1), X().t(face + s * 0.05, 2 * R - R * 0.25, 0.05));
    b.put(paint, box(tw + 0.12, 0.06, L + 0.05), X().t(x, 2 * R + lift + 0.06, 0));
    for (let k = 0; k < n; k++) {
      const z = zr + 0.15 + k * ((zf - zr - 0.3) / (n - 1));
      wheel(root, `wheel_${k}${s > 0 ? "L" : "R"}`, face - s * 0.12, wr * 0.78, z, wr * 0.74, 0.3, { spokes: 0, rim: "metal_dark", brakes: false, lite: true });
    }
  }
  return 2 * R + lift + 0.09;                      // height of the fender shelf
}
/* A flat-shaded slab from a side profile [[z, y], ...], extruded across x.
   Gives hard armour facets: glacis, engine deck, rear plate. */
function sideSlab(b, mat, prof, width, x = 0) {
  let pts = prof.map(([z, y]) => [-z, y]);
  let area = 0;
  for (let k = 0; k < pts.length; k++) { const [x0, y0] = pts[k], [x1, y1] = pts[(k + 1) % pts.length]; area += x0 * y1 - x1 * y0; }
  if (area < 0) pts = pts.reverse();
  b.put(mat, extrude(pts, width), X().ry(PI / 2).t(x, 0, 0));
}
/* Tracked hull: narrow lower hull between the tracks, full-width upper hull
   over them with a sloped glacis and rear plate. */
function armourHull(b, P, L, W, shelf, top, o = {}) {
  const f = L / 2, r = -L / 2, tw = 0.62;
  sideSlab(b, P, [[r + 0.25, 0.42], [r + 0.05, shelf], [f - 0.15, shelf], [f - 0.75, 0.42]], W - 2 * tw - 0.1);
  sideSlab(b, P, o.prof || [[r, shelf - 0.05], [r, top - 0.2], [r + 0.3, top], [f - (o.glacis || 1.6), top], [f, shelf + 0.05]], W);
}
function smokeLaunchers(t, x, y, z, yaw) {
  for (let k = 0; k < 3; k++) t.put("metal_dark", cylinder(0.06, 0.06, 0.28, 8), X().rx(PI / 2 - 0.4).ry(yaw).t(x + k * 0.13 * Math.sign(x), y, z));
}
function ifv() {
  const root = new Node("ifv"), b = root.child("body");
  const L = 6.9, W = 3.1, f = L / 2, r = -L / 2, P = "paint_olive";
  const shelf = tracks(root, b, L, W, 0.38, 6, P);
  armourHull(b, P, L, W, shelf, 2.05, { glacis: 2.2 });
  for (const s of [-1, 1]) {
    b.put("metal_dark", roundBox(0.5, 0.18, 0.5, 0.04, 1), X().t(s * 0.8, 2.12, -1.6));     // troop hatches
    b.put("metal_dark", box(0.16, 0.1, 0.12), X().t(s * 0.55, 2.1, 1.0));                     // periscopes
    for (let k = 0; k < 4; k++) b.put(P, roundBox(0.07, 0.4, 0.98, 0.02, 1), X().t(s * (W / 2 + 0.03), 1.6, -2.1 + k * 1.02)); // bolt-on armour panels
  }
  b.put("metal_dark", roundBox(1.6, 1.15, 0.08, 0.03, 1), X().t(0, 1.45, r - 0.02));          // rear ramp
  b.put("metal", box(0.06, 0.06, 0.06), X().t(0.6, 1.0, r - 0.07));
  b.put("metal_dark", box(1.3, 0.04, 0.3), X().t(0.6, 2.08, -0.2));                            // engine grille
  headlamps(b, f - 0.2, 1.25, [1.1, -1.1], "rect", 0.15, 0.08);
  taillamps(b, r - 0.03, 1.85, [1.2, -1.2], 0.12, 0.08);
  // two-man turret, offset, autocannon and a missile box
  const house = extrude([[-0.85, 0], [0.85, 0], [0.75, 0.45], [0.45, 0.62], [-0.45, 0.62], [-0.75, 0.45]], 1.7);
  const t = turretGun(root, "turret", 2.05, -0.3, { house, bl: 2.4, br: 0.07, barrelY: 0.3, barrelZ: 0.85, muzzle: true });
  t.put("metal_dark", roundBox(0.5, 0.35, 0.3, 0.05, 1), X().t(0, 0.3, 0.9));                // mantlet
  t.put(P, roundBox(0.32, 0.3, 1.1, 0.04, 1), X().t(-1.0, 0.45, -0.1));                     // ATGM box
  t.put("metal_dark", cylinder(0.1, 0.1, 0.02, 8), X().rx(PI / 2).t(-1.0, 0.45, 0.46));
  t.put("metal_dark", cylinder(0.22, 0.24, 0.12, 10), X().t(0.4, 0.68, -0.3));              // commander sight
  t.put("metal_dark", cylinder(0.015, 0.015, 1.4, 4), X().t(-0.5, 1.3, -0.7));               // antenna
  smokeLaunchers(t, 0.6, 0.35, 0.75, 0.3); smokeLaunchers(t, -0.6, 0.35, 0.75, -0.3);
  root.extras = { kind: "ground", length: L + 0.6, width: W, height: 2.9, wheelRadius: 0.3 };
  return root;
}
function tank() {
  const root = new Node("tank"), b = root.child("body");
  const L = 7.8, W = 3.6, f = L / 2, r = -L / 2, P = "paint_olive";
  const shelf = tracks(root, b, L, W, 0.45, 7, P);
  armourHull(b, P, L, W, shelf, 1.62, { glacis: 1.9 });
  // engine deck grilles, stowage on the fenders, tow hooks
  for (let k = 0; k < 3; k++) b.put("metal_dark", box(2.2, 0.03, 0.32), X().t(0, 1.63, r + 0.7 + k * 0.45));
  for (const s of [-1, 1]) {
    b.put(P, roundBox(0.5, 0.4, 1.5, 0.05, 1), X().t(s * (W / 2 - 0.3), shelf + 0.19, -1.9));
    b.put(P, roundBox(0.5, 0.32, 1.0, 0.05, 1), X().t(s * (W / 2 - 0.3), shelf + 0.15, 1.6));
    b.put("metal_dark", box(0.12, 0.12, 0.2), X().t(s * 1.0, 0.95, f - 0.28));
    b.put("metal_dark", box(0.12, 0.12, 0.2), X().t(s * 1.0, 1.1, r - 0.05));
  }
  b.put("metal_dark", box(0.6, 0.08, 0.1), X().t(0, 1.42, f - 0.9));                           // driver's periscope
  headlamps(b, f - 0.05, 1.3, [1.3, -1.3], "rect", 0.15, 0.08);
  taillamps(b, r - 0.02, 1.35, [1.4, -1.4], 0.12, 0.08);
  const house = loft([
    { z: 1.6, pts: [[0.9, 0], [1.1, 0.4], [0.7, 0.85], [-0.7, 0.85], [-1.1, 0.4], [-0.9, 0]] },
    { z: 0.4, pts: [[1.55, 0], [1.7, 0.45], [1.4, 0.9], [-1.4, 0.9], [-1.7, 0.45], [-1.55, 0]] },
    { z: -1.7, pts: [[1.5, 0], [1.6, 0.45], [1.35, 0.85], [-1.35, 0.85], [-1.6, 0.45], [-1.5, 0]] }
  ].reverse());
  const t = turretGun(root, "turret", 1.6, -0.4, { house, bl: 5.0, br: 0.1, barrelY: 0.45, barrelZ: 1.5, muzzle: true });
  t.put("metal_dark", cylinder(0.3, 0.32, 0.25, 12), X().t(0.6, 0.98, -0.5));                  // commander cupola
  t.put("metal_dark", cylinder(0.26, 0.26, 0.06, 12), X().t(0.6, 1.13, -0.5));
  t.put("metal_dark", roundBox(0.5, 0.3, 0.3, 0.04, 1), X().t(-0.7, 1.0, 0.6));                // gunner sight
  t.put("metal_dark", roundBox(1.05, 0.65, 0.4, 0.06, 1), X().t(0, 0.45, 1.75));               // mantlet
  t.put("metal_dark", box(2.6, 0.5, 0.06), X().t(0, 0.5, -1.95));                             // bustle rack
  for (const s of [-1, 1]) t.put("metal_dark", box(0.06, 0.5, 0.6), X().t(s * 1.3, 0.5, -1.65));
  t.put("metal_dark", cylinder(0.015, 0.015, 1.8, 4), X().t(-1.0, 1.7, -1.2));                 // antennae
  t.put("metal_dark", cylinder(0.015, 0.015, 1.4, 4), X().t(1.0, 1.5, -1.3));
  smokeLaunchers(t, 1.25, 0.6, 0.9, 0.5); smokeLaunchers(t, -1.25, 0.6, 0.9, -0.5);
  const bn = t.children.find(c => c.name === "barrel");
  bn.put("metal_dark", cylinder(0.17, 0.17, 0.7, 12), X().rx(PI / 2).t(0, 0, 2.4));           // fume extractor
  root.extras = { kind: "ground", length: L + 2.5, width: W, height: 3.0, wheelRadius: 0.36 };
  return root;
}
function mlrs() {
  const root = new Node("mlrs"), b = root.child("body");
  const L = 7.4, W = 2.55, f = L / 2, r = -L / 2, P = "paint_olive";
  // cab: one loft, short bonnet, flat armoured screen
  b.put(P, loft([
    { z: f - 1.95, pts: rrect(W, 1.0, 2.5, 0.06, 0.14, 3) },
    { z: f - 0.55, pts: rrect(W, 1.0, 2.5, 0.06, 0.14, 3) },
    { z: f - 0.25, pts: rrect(W * 0.98, 1.0, 1.7, 0.06, 0.1, 3) },
    { z: f + 0.05, pts: rrect(W * 0.94, 1.0, 1.55, 0.05, 0.08, 3) }
  ]));
  rakedGlass(b, W * 0.8, 2.42, f - 0.53, 1.8, f - 0.31);
  b.put(P, roundBox(W, 1.5, 0.1, 0.05, 1), X().t(0, 1.75, f - 1.98));
  b.put(P, roundBox(W * 0.92, 0.5, 0.45, 0.05, 2), X().t(0, 0.8, f - 0.15));                 // bumper block
  for (const s of [-1, 1]) {
    b.put("glass", roundBox(0.02, 0.45, 0.6, 0.04, 1), X().t(s * (W / 2 - 0.003), 2.0, f - 1.2));
    b.put("plastic_black", roundBox(0.14, 0.1, 1.3, 0.04, 2), X().t(s * (W / 2 - 0.02), 1.1, f - 1.2)); // wheel flare
  }
  b.put("metal_dark", box(W - 0.6, 0.35, L - 0.6), X().t(0, 0.85, -0.3));                     // chassis
  b.put(P, box(W, 0.2, 3.6), X().t(0, 1.15, r + 2.0));                                        // launcher deck
  for (const s of [-1, 1]) b.put("metal_dark", box(0.08, 0.25, 3.4), X().t(s * (W / 2 - 0.05), 1.0, r + 2.0));
  headlamps(b, f + 0.06, 1.2, [0.9, -0.9], "rect", 0.25, 0.1);
  taillamps(b, r + 0.18, 1.05, [1.0, -1.0], 0.15, 0.1);
  // launcher: turntable on the deck, pod on a hinge; the game raises it to fire
  const t = root.child("turret", [0, 1.35, -1.6]);
  t.put("metal_dark", cylinder(0.85, 0.9, 0.3, 16), X().t(0, 0.05, 0));
  t.put("metal_dark", box(0.5, 0.4, 0.6), X().t(0, 0.2, 1.1));                                // hinge block
  const bn = t.child("barrel", [0, 0.2, 1.2]);
  bn.put(P, roundBox(2.1, 1.0, 3.2, 0.05, 1), X().t(0, 0.5, -1.6));
  bn.put("metal_dark", box(2.14, 0.06, 3.0), X().t(0, 0.5, -1.6));                             // pod seam
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) {
    bn.put("metal_dark", cylinder(0.19, 0.19, 0.04, 12), X().rx(PI / 2).t(-0.75 + i * 0.5, 0.25 + j * 0.5, 0.0));
    bn.put("rubber", cylinder(0.14, 0.14, 0.04, 10), X().rx(PI / 2).t(-0.75 + i * 0.5, 0.25 + j * 0.5, 0.012));
  }
  wheels(root, [f - 1.2, -0.9, -2.4], W - 0.3, 0.55, 0.4, { spokes: 8, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L, width: W, height: 3.2, wheelRadius: 0.55 };
  return root;
}
function howitzer() {
  const root = new Node("howitzer"), b = root.child("body");
  const L = 7.2, W = 3.3, f = L / 2, r = -L / 2, P = "paint_sand";
  const shelf = tracks(root, b, L, W, 0.42, 6, P);
  armourHull(b, P, L, W, shelf, 1.72, { glacis: 1.7 });
  b.put("metal_dark", box(2.0, 0.03, 0.5), X().t(0, 1.73, 1.3));                          // engine grille (front-engined)
  for (const s of [-1, 1]) b.put(P, roundBox(0.5, 0.36, 1.6, 0.05, 1), X().t(s * (W / 2 - 0.3), shelf + 0.17, 1.5));
  // travel lock that cradles the barrel over the glacis
  b.put("metal_dark", box(0.12, 0.7, 0.12), X().t(0.35, 2.0, f - 0.5));
  b.put("metal_dark", box(0.12, 0.7, 0.12), X().t(-0.35, 2.0, f - 0.5));
  b.put("metal_dark", box(0.82, 0.1, 0.14), X().t(0, 2.35, f - 0.5));
  // big rear turret: flat sides, sloped front, overhang at the back
  const house = new Geo();
  const hp = [[-2.0, 0], [-2.0, 1.3], [0.9, 1.3], [1.7, 0.75], [1.7, 0]].map(([z, y]) => [-z, y]);
  house.add(extrude(hp.reverse(), 3.0), X().ry(PI / 2));
  const t = turretGun(root, "turret", 1.72, -1.0, { house, bl: 6.2, br: 0.12, barrelY: 0.7, barrelZ: 1.7, muzzle: true, paint: P });
  t.put("metal_dark", roundBox(0.9, 0.8, 0.3, 0.05, 1), X().t(0, 0.7, 1.75));                // mantlet
  t.put("metal_dark", roundBox(0.6, 0.25, 0.6, 0.05, 1), X().t(0.8, 1.42, -0.6));             // cupola
  t.put("metal_dark", roundBox(0.9, 0.06, 1.8, 0.02, 1), X().t(-0.6, 1.33, -0.8));            // roof hatch
  for (const s of [-1, 1]) t.put("metal_dark", roundBox(0.04, 0.5, 0.9, 0.02, 1), X().t(s * 1.52, 0.75, -0.8)); // side doors
  const bn = t.children.find(c => c.name === "barrel");
  for (const k of [0, 1]) bn.put("metal_dark", box(0.5, 0.12, 0.12), X().t(0, 0, 6.05 + k * 0.2)); // muzzle brake baffles
  root.extras = { kind: "ground", length: L + 3, width: W, height: 3.2, wheelRadius: 0.34 };
  return root;
}
function transport() {
  const root = new Node("transport"), b = root.child("body"), P = "paint_olive";
  const L = 7.8, W = 2.5, f = L / 2, r = -L / 2, AX = [f - 0.9, r + 2.0, r + 0.75], WR = 0.55;
  // cab: square, the screen leaning back a touch, a short bonnet ahead
  const cs = (z, w, yb, yt) => ({ z, pts: rrect(w, yb, yt, 0.05, 0.12, 2) });
  const CS = [cs(f - 1.95, W, 1.05, 2.55), cs(f - 0.95, W, 1.05, 2.55), cs(f - 0.7, W - 0.02, 1.05, 1.7)];
  b.put(P, loft(CS));
  const CK = bodyKit(b, CS);
  CK.end("plastic_black", 1, -1.08, 1.08, 1.78, 2.5, 0.006);
  for (const s of [-1, 1]) {
    CK.end("glass", 1, s > 0 ? 0.03 : -1.04, s > 0 ? 1.04 : -0.03, 1.82, 2.46, 0.014);
    CK.side("metal_dark", s, f - 1.65, f - 1.05, 1.78, 2.42, 0.007);
    CK.side("glass", s, f - 1.61, f - 1.09, 1.82, 2.38, 0.014);
    CK.seamV(s, f - 1.85, 1.15, 2.45); CK.seamV(s, f - 0.98, 1.15, 2.45);
    CK.side("plastic_black", s, f - 1.8, f - 1.68, 1.68, 1.72, 0.01);
    doorMirror(b, s, W / 2, 2.0, f - 0.85, P, 1.5);
  }
  const BN = [cs(f - 0.75, W - 0.3, 0.95, 1.68), cs(f - 0.05, W - 0.36, 0.95, 1.62), cs(f + 0.08, W - 0.44, 1.0, 1.55)];
  b.put(P, loft(BN));
  const NK = bodyKit(b, BN);
  for (let k = -5; k <= 5; k++) NK.end("plastic_black", 1, k * 0.08 - 0.025, k * 0.08 + 0.025, 1.1, 1.48, 0.006);
  NK.top("plastic_black", f - 0.55, f - 0.15, -0.5, -0.46, 0.006); NK.top("plastic_black", f - 0.55, f - 0.15, 0.46, 0.5, 0.006);
  for (const s of [-1, 1]) {
    // front wings over the wheels, lamps on them, steps under the doors
    b.put(P, roundBox(0.42, 0.1, 1.5, 0.04, 2), X().t(s * (W / 2 - 0.17), 1.22, f - 0.85));
    b.put(P, roundBox(0.06, 0.32, 1.5, 0.03, 1), X().t(s * (W / 2 - 0.02), 1.1, f - 0.85));
    b.put("chrome", cylinder(0.13, 0.14, 0.08, 16), X().rx(PI / 2).t(s * 1.0, 1.42, f - 0.12));
    b.put("head_light", lathe([[0.001, 0.03], [0.07, 0.025], [0.11, 0], [0.11, -0.02]], 14), X().rx(PI / 2).t(s * 1.0, 1.42, f - 0.07));
    b.put("signal_amber", roundBox(0.12, 0.06, 0.04, 0.015, 1), X().t(s * 1.0, 1.29, f - 0.1));
    b.put("metal_dark", box(0.32, 0.04, 0.42), X().t(s * (W / 2 - 0.12), 0.75, f - 1.45));
    tube(b, "metal_dark", [s * (W / 2 - 0.12), 0.75, f - 1.45], [s * (W / 2 - 0.12), 1.08, f - 1.45], 0.02);
    b.put("metal_dark", cylinder(0.22, 0.22, 0.9, 14), X().rx(PI / 2).t(s * 0.95, 0.85, f - 2.6));    // fuel tanks
    b.put("rubber", box(0.5, 0.45, 0.02), X().t(s * 0.95, 0.55, r + 0.2));                          // mud flaps
    b.put("plastic_black", roundBox(0.2, 0.14, 0.03, 0.02, 1), X().t(s * 1.0, 1.0, r - 0.04));
    b.put("tail_light", roundBox(0.16, 0.1, 0.03, 0.02, 1), X().t(s * 1.0, 1.0, r - 0.05));
  }
  b.put("metal_dark", roundBox(W + 0.04, 0.18, 0.18, 0.04, 2), X().t(0, 0.92, f + 0.12));
  for (const s of [-1, 1]) b.put("metal_dark", box(0.12, 0.14, 0.9), X().t(s * 0.6, 0.88, f - 0.38));
  b.put("metal_dark", box(W - 0.3, 0.3, L - 0.6), X().t(0, 0.85, -0.4));                            // chassis
  // bed: deck, plank sides, canvas over hoops with ribs and tie-downs
  b.put(P, box(W, 0.2, 4.9), X().t(0, 1.1, r + 2.55));
  for (const s of [-1, 1]) {
    b.put(P, box(0.06, 0.5, 4.9), X().t(s * (W / 2 - 0.03), 1.45, r + 2.55));
    for (let k = 0; k < 3; k++) b.put("metal_dark", box(0.075, 0.02, 4.9), X().t(s * (W / 2 - 0.03), 1.28 + k * 0.15, r + 2.55));
  }
  b.put(P, box(W, 0.5, 0.06), X().t(0, 1.45, r + 0.13));
  const cover = [];
  for (let k = 0; k <= 6; k++) cover.push({ z: r + 0.12 + k * 4.86 / 6, pts: rrect(W + 0.02, 1.62, 3.1, 0.02, 0.7, 4) });
  b.put("cloth_dark", loft(cover));
  for (let k = 0; k < 4; k++) {
    const z = r + 0.6 + k * 1.3, R = rrect(W + 0.05, 1.62, 3.13, 0.02, 0.72, 4);
    b.put("cloth_dark", loft([{ z: z - 0.05, pts: R }, { z: z + 0.05, pts: R }]));
  }
  b.put("metal_dark", roundBox(W - 0.2, 0.16, 0.16, 0.04, 1), X().t(0, 0.8, r - 0.02));
  b.put("signal_amber", roundBox(0.6, 0.12, 0.2, 0.03, 1), X().t(0, 2.61, f - 1.4));
  wheels(root, AX, W - 0.3, WR, 0.42, { spokes: 8, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L, width: W, height: 3.2, wheelRadius: WR };
  return root;
}

// ── military air ────────────────────────────────────────────────────────────
function attackheli() {
  // a narrow gunship: stepped tandem canopy, stub wings with pods, chin gun, wheels
  const root = new Node("attackheli"), b = root.child("body");
  const P = "paint_charcoal", S = v => v * 1.05;
  const st = (z, w, yb, yt, rb, rt) => ({ z: S(z), pts: rrect(S(w), S(yb), S(yt), S(rb), S(rt), 5) });
  const FS = [
    st(-2.4, 0.38, 1.72, 2.12, 0.18, 0.18), st(-1.6, 0.86, 1.2, 2.32, 0.36, 0.36), st(-0.5, 1.06, 0.74, 2.42, 0.4, 0.4),
    st(0.6, 1.0, 0.66, 2.16, 0.4, 0.36), st(1.5, 0.9, 0.7, 1.9, 0.4, 0.32), st(2.3, 0.68, 0.82, 1.6, 0.3, 0.26), st(2.75, 0.26, 0.98, 1.28, 0.1, 0.1)
  ];
  b.put(P, loft(FS));
  const K = bodyKit(b, FS);
  // tandem canopy: gunner low in front, pilot raised behind
  const CS = [
    st(-0.6, 0.5, 2.1, 2.46, 0.12, 0.2), st(-0.2, 0.76, 2.0, 2.66, 0.12, 0.3), st(0.45, 0.8, 1.9, 2.62, 0.12, 0.3),
    st(0.95, 0.78, 1.78, 2.4, 0.12, 0.28), st(1.4, 0.76, 1.7, 2.24, 0.12, 0.26), st(1.95, 0.6, 1.55, 2.0, 0.1, 0.2), st(2.3, 0.26, 1.45, 1.62, 0.06, 0.06)
  ];
  b.put("glass", loft(CS));
  const CK = bodyKit(b, CS);
  // canopy frame hoops: the canopy ring at z, grown a touch, as a short band
  for (const z of [1.95, 1.0, 0.0]) {
    const R = ringAt(CS, S(z)), yc = R.reduce((m, p) => m + p[1], 0) / R.length;
    const hoop = R.map(([x, y]) => [x * 1.04, yc + (y - yc) * 1.04]);
    b.put("plastic_black", loft([{ z: S(z - 0.035), pts: hoop }, { z: S(z + 0.035), pts: hoop }]));
  }
  CK.top("plastic_black", S(-0.5), S(2.15), S(-0.02), S(0.02), 0.012);
  // engine pods either side of the rotor mast, exhausts turned out
  for (const k of [-1, 1]) {
    b.put(P, loft([
      { z: S(-1.55), pts: circ(S(0.17), S(2.3), 12, k * S(0.48)) }, { z: S(-1.2), pts: circ(S(0.24), S(2.3), 12, k * S(0.48)) },
      { z: S(-0.1), pts: circ(S(0.24), S(2.3), 12, k * S(0.48)) }, { z: S(0.1), pts: circ(S(0.2), S(2.3), 12, k * S(0.48)) }
    ]));
    b.put("metal_dark", cylinder(S(0.15), S(0.15), 0.02, 12), X().rx(PI / 2).t(k * S(0.48), S(2.3), S(0.1)));
    tube(b, "metal_dark", [k * S(0.5), S(2.3), S(-1.4)], [k * S(0.72), S(2.38), S(-1.7)], S(0.12), S(0.13));
    // stub wing, rocket pod under the tip, missile rail inboard
    b.put(P, roundBox(S(1.25), S(0.1), S(0.72), S(0.03), 1), X().rz(k * -0.06).t(k * S(1.0), S(1.4), S(-0.35)));
    b.put("metal_dark", box(S(0.08), S(0.16), S(0.4)), X().t(k * S(1.35), S(1.28), S(-0.35)));
    b.put("metal_dark", cylinder(S(0.19), S(0.19), S(1.2), 12), X().rx(PI / 2).t(k * S(1.35), S(1.04), S(-0.3)));
    b.put("plastic_black", cylinder(S(0.15), S(0.15), 0.02, 12), X().rx(PI / 2).t(k * S(1.35), S(1.04), S(0.31)));
    for (const dx of [-0.07, 0.07]) {
      b.put("metal", cylinder(S(0.05), S(0.05), S(0.9), 8), X().rx(PI / 2).t(k * S(0.85 + dx), S(1.23), S(-0.3)));
      b.put("emit_red", lathe([[0.001, S(0.1)], [S(0.035), S(0.05)], [S(0.05), 0]], 8), X().rx(PI / 2).t(k * S(0.85 + dx), S(1.23), S(0.15)));
    }
    // main gear: strut down from the wing root to a small wheel
    tube(b, "metal_dark", [k * S(0.45), S(0.85), S(0.85)], [k * S(0.8), S(0.22), S(0.85)], S(0.045));
    b.put("plastic_black", cylinder(S(0.2), S(0.2), S(0.13), 14), X().rz(PI / 2).t(k * S(0.86), S(0.2), S(0.85)));
    b.put("metal_dark", cylinder(S(0.1), S(0.1), S(0.135), 10), X().rz(PI / 2).t(k * S(0.86), S(0.2), S(0.85)));
  }
  // chin turret and gun
  b.put("metal_dark", lathe([[0.001, S(-0.2)], [S(0.16), S(-0.17)], [S(0.21), S(-0.05)], [S(0.18), S(0.1)], [S(0.12), S(0.16)]], 14), X().t(0, S(0.7), S(2.05)));
  tube(b, "metal_dark", [0, S(0.6), S(2.15)], [0, S(0.58), S(3.05)], S(0.045), S(0.035));
  b.put("metal_dark", roundBox(S(0.36), S(0.3), S(0.3), S(0.06), 1), X().t(0, S(1.0), S(2.6)));   // nose sensor
  b.put("glass", roundBox(S(0.26), S(0.18), 0.02, 0.01, 1), X().t(0, S(1.0), S(2.755)));
  b.put("metal_dark", cylinder(S(0.1), S(0.14), S(0.4), 12), X().t(0, S(2.62), S(-0.3)));
  rotor(root, "rotor_main", S(2.88), S(5.2), 4, "metal_dark", S(0.32), S(-0.3));
  heliTail(root, b, P, S, { z0: -2.2, z1: -6.6, y0: 1.92, y1: 2.0, r0: 0.24, r1: 0.14 });
  b.put("emit_red", roundBox(0.1, 0.06, 0.1, 0.02, 1), X().t(0, S(0.72), S(0.0)));
  root.extras = { kind: "air", length: 9.5 * 1.05, width: 3.0, height: 3.0 };
  return root;
}
// a lifting surface lofted out along the span: sec(span) -> [le, te, y, thick]
function wing(b, mat, s, spans, sec, x0 = 0) {
  const st = spans.map(sp => {
    const [le, te, y, th] = sec(sp), mid = le + (te - le) * 0.42;
    const pts = [[le, y], [mid, y + th / 2], [te, y], [mid, y - th / 2]];
    // ry(+90) sends local x to world -z, ry(-90) to +z
    return { z: sp, pts: pts.map(([zw, yy]) => [s > 0 ? -zw : zw, yy]) };
  });
  b.put(mat, loft(st), X().ry(s * PI / 2).t(s * x0, 0, 0));
}
function jet() {
  const root = new Node("jet"), b = root.child("body");
  const P = "paint_gray";
  const FS = [
    { z: -6.5, pts: rrect(1.9, 0.86, 1.6, 0.3, 0.25, 4) }, { z: -5.8, pts: rrect(2.0, 0.82, 1.7, 0.35, 0.3, 4) },
    { z: -3.5, pts: rrect(2.6, 0.78, 1.85, 0.35, 0.35, 4) }, { z: 0.0, pts: rrect(2.7, 0.72, 1.95, 0.35, 0.4, 4) },
    { z: 3.0, pts: rrect(2.0, 0.74, 2.0, 0.35, 0.45, 4) }, { z: 5.0, pts: rrect(1.25, 0.82, 1.95, 0.35, 0.5, 4) },
    { z: 6.6, pts: rrect(0.7, 0.98, 1.6, 0.25, 0.3, 4) }, { z: 7.6, pts: rrect(0.08, 1.22, 1.28, 0.03, 0.03, 4) }
  ];
  b.put(P, loft(FS));
  // bubble canopy with a frame hoop and a sill
  const CS = [
    { z: 2.3, pts: rrect(0.3, 1.85, 2.02, 0.05, 0.1, 4) }, { z: 3.0, pts: rrect(0.72, 1.82, 2.3, 0.1, 0.32, 4) },
    { z: 4.0, pts: rrect(0.8, 1.78, 2.42, 0.1, 0.36, 4) }, { z: 5.0, pts: rrect(0.7, 1.74, 2.24, 0.1, 0.32, 4) },
    { z: 5.75, pts: rrect(0.28, 1.72, 1.8, 0.05, 0.1, 4) }
  ];
  b.put("glass", loft(CS));
  for (const z of [4.6]) {
    const R = ringAt(CS, z), yc = R.reduce((m, p) => m + p[1], 0) / R.length;
    b.put("plastic_black", loft([{ z: z - 0.05, pts: R.map(([x, y]) => [x * 1.05, yc + (y - yc) * 1.05]) }, { z: z + 0.05, pts: R.map(([x, y]) => [x * 1.05, yc + (y - yc) * 1.05]) }]));
  }
  // intakes either side under the canopy, dark mouths
  for (const s of [-1, 1]) {
    const IS = [
      { z: 0.4, pts: rrect(0.62, 0.8, 1.6, 0.18, 0.18, 3).map(([x, y]) => [x + s * 0.95, y]) },
      { z: 3.5, pts: rrect(0.66, 0.82, 1.6, 0.18, 0.18, 3).map(([x, y]) => [x + s * 1.0, y]) }
    ];
    b.put(P, loft(IS));
    bodyKit(b, IS).end("plastic_black", 1, s * 1.0 - 0.24, s * 1.0 + 0.24, 0.9, 1.5, 0.006);
  }
  // wings, tailplanes, twin canted fins
  for (const s of [-1, 1]) {
    wing(b, P, s, [0.6, 3.5, 6.4], sp => { const k = (sp - 0.6) / 5.8; return [lerp(2.4, -1.7, k), lerp(-2.7, -3.0, k), lerp(1.28, 1.16, k), lerp(0.22, 0.05, k)]; });
    wing(b, P, s, [0.6, 3.3], sp => { const k = (sp - 0.6) / 2.7; return [lerp(-4.3, -5.8, k), lerp(-6.6, -6.85, k), 1.2, lerp(0.12, 0.04, k)]; });
    b.put(P, extrude([[3.6, 0], [5.15, 2.3], [5.95, 2.3], [6.35, 0]], 0.1), X().ry(PI / 2).rz(-s * 0.36).t(s * 0.82, 1.72, 0));
    // engine nozzles: flared cans with the burner inside
    b.put("metal_dark", lathe([[0.42, 0.0], [0.44, -0.25], [0.4, -0.55], [0.36, -0.56]], 16), X().rx(-PI / 2).t(s * 0.5, 1.22, -6.45));
    b.put("afterburner", cylinder(0.34, 0.34, 0.02, 16), X().rx(PI / 2).t(s * 0.5, 1.22, -6.75));
    // a missile under each wing on a pylon, a light on each tip
    b.put("metal_dark", box(0.06, 0.16, 1.2), X().t(s * 3.2, 1.05, -0.9));
    b.put("paint_white", cylinder(0.08, 0.08, 2.6, 10), X().rx(PI / 2).t(s * 3.2, 0.9, -0.8));
    b.put("paint_white", lathe([[0.001, 0.28], [0.06, 0.12], [0.08, 0]], 10), X().rx(PI / 2).t(s * 3.2, 0.9, 0.5));
    for (const a of [0, PI / 2]) b.put("metal_dark", box(0.3, 0.015, 0.25), X().rz(a + PI / 4).t(s * 3.2, 0.9, -1.95));
    b.put(s > 0 ? "emit_red" : "emit_green", roundBox(0.08, 0.05, 0.16, 0.02, 1), X().t(s * 6.42, 1.16, -2.6));
  }
  b.put("metal_dark", cylinder(0.02, 0.04, 0.9, 6), X().rx(PI / 2).t(0, 1.25, 8.0));            // pitot
  root.extras = { kind: "jet", length: 14.5, width: 13, height: 3.5 };
  return root;
}
function gunship() {
  const root = new Node("gunship"), b = root.child("body");
  const P = "paint_charcoal";
  b.put(P, loft([
    { z: 12, pts: rrect(0.6, 2.0, 3.0, 0.25, 0.25, 4) },
    { z: 10, pts: rrect(3.2, 0.8, 4.1, 1.2, 1.4, 4) },
    { z: 2, pts: rrect(3.8, 0.6, 4.4, 1.4, 1.6, 4) },
    { z: -6, pts: rrect(3.6, 0.9, 4.3, 1.4, 1.5, 4) },
    { z: -11, pts: rrect(1.2, 2.6, 4.1, 0.5, 0.5, 4) }
  ].reverse()));
  b.put("glass", greenhouse([[11.6, 1.4, 1.1, 3.3, 3.35], [10.6, 2.6, 1.8, 3.3, 4.05]], 0.3));
  b.put(P, box(36, 0.35, 3.4), X().t(0, 4.3, 2.0));
  b.put(P, extrude([[0, 0], [3.5, 5.5], [5.5, 5.5], [5.0, 0]], 0.25), X().ry(PI / 2).t(0, 3.8, -11.5));
  b.put(P, box(12, 0.25, 2.4), X().t(0, 4.0, -11.3));
  for (const x of [-12, -6.5, 6.5, 12]) {
    b.put("paint_gray", lathe([[0.001, -2.6], [0.45, -2.4], [0.78, -1.2], [0.8, 1.2], [0.7, 1.9], [0.5, 2.1]], 14), X().rx(PI / 2).t(x, 3.95, 3.4));
    b.put("metal_dark", cylinder(0.55, 0.55, 0.06, 12), X().rx(PI / 2).t(x, 3.95, 5.52));
    const pr = root.child("rotor_" + (x < 0 ? "L" : "R") + Math.abs(x), [x, 3.95, 5.62]);
    pr.put("paint_gray", lathe([[0.001, 0.65], [0.25, 0.4], [0.38, 0.05], [0.38, 0]], 12), X().rx(PI / 2));
    for (let k = 0; k < 4; k++) pr.put("metal_dark", roundBox(0.32, 2.1, 0.05, 0.02, 1), X().t(0, 1.15, 0).rx(0.35).rz(k * PI / 2 + PI / 4));
  }
  for (const z of [0, -3]) b.put("metal_dark", cylinder(0.18, 0.18, 1.6, 10), X().rz(PI / 2).t(-2.5, 1.6, z));
  b.put("emit_red", box(0.2, 0.2, 0.2), X().t(-18, 4.3, 2.0));
  b.put("emit_green", box(0.2, 0.2, 0.2), X().t(18, 4.3, 2.0));
  root.extras = { kind: "gunship", length: 24, width: 36, height: 7 };
  return root;
}

// ── cyber elite ─────────────────────────────────────────────────────────────
function hoverBody(id, o) {
  const root = new Node(id), b = root.child("body");
  const L = o.L, W = o.W, P = o.paint;
  const S = o.sections.slice().sort((p, q) => p.z - q.z);
  b.put(P, loft(S));
  const K = bodyKit(b, S);
  if (o.cab) b.put("glass", greenhouse(o.cab, 0.15));
  for (const [x, z] of o.pads) {
    b.put("metal_dark", cylinder(0.42, 0.5, 0.22, 16), X().t(x, 0.32, z));
    b.put("hover_glow", cylinder(0.36, 0.36, 0.02, 16), X().t(x, 0.2, z));
    b.put(o.seam || "emit_cyan", torus(0.47, 0.02, 18, 4), X().t(x, 0.34, z));
  }
  root.extras = { kind: "hover", length: L, width: W, height: o.H };
  return { root, b, K };
}
function hovercruiser() {
  const W = 2.0;
  const { root, b, K } = hoverBody("hovercruiser", { L: 5.0, W, H: 1.5, paint: "paint_navy", sections: [
    { z: 2.5, pts: rrect(1.2, 0.55, 0.8, 0.1, 0.1, 3) },
    { z: 2.0, pts: rrect(1.9, 0.45, 0.95, 0.15, 0.2, 3) },
    { z: 0.6, pts: rrect(2.0, 0.42, 1.05, 0.15, 0.25, 3) },
    { z: -1.5, pts: rrect(2.0, 0.42, 1.05, 0.15, 0.25, 3) },
    { z: -2.5, pts: rrect(1.7, 0.5, 1.0, 0.12, 0.2, 3) }
  ], cab: [[1.5, 1.6, 1.3, 1.0, 1.05], [0.6, 1.8, 1.4, 1.02, 1.45], [-0.9, 1.8, 1.4, 1.03, 1.45], [-1.9, 1.7, 1.4, 1.02, 1.08]],
    pads: [[0.75, 1.5], [-0.75, 1.5], [0.75, -1.6], [-0.75, -1.6]] });
  for (const s of [-1, 1]) {
    K.side("paint_white", s, -1.2, 1.0, 0.5, 0.9, 0.0035);
    K.side("emit_cyan", s, -1.15, 0.95, 0.62, 0.65, 0.006);
    const [a, c] = s > 0 ? [0.25, 0.55] : [-0.55, -0.25];
    K.end("plastic_black", 1, a - 0.02, c + 0.02, 0.63, 0.73, 0.006);
    K.end("head_light", 1, a, c, 0.65, 0.71, 0.015);
    const [ta, tc] = s > 0 ? [0.35, 0.75] : [-0.75, -0.35];
    K.end("plastic_black", -1, ta - 0.02, tc + 0.02, 0.7, 0.8, 0.006);
    K.end("tail_light", -1, ta, tc, 0.72, 0.78, 0.015);
  }
  lightbar(b, 1.5, -0.2, 1.1);
  return root;
}
function hovertank() {
  const { root, b } = hoverBody("hovertank", { L: 7.2, W: 3.6, H: 3.0, paint: "paint_charcoal", seam: "emit_magenta", sections: [
    { z: 3.6, pts: [[1.4, 0.5], [1.5, 1.0], [-1.5, 1.0], [-1.4, 0.5]] },
    { z: 2.6, pts: [[1.8, 0.4], [1.8, 1.6], [-1.8, 1.6], [-1.8, 0.4]] },
    { z: -3.0, pts: [[1.8, 0.4], [1.8, 1.7], [-1.8, 1.7], [-1.8, 0.4]] },
    { z: -3.6, pts: [[1.5, 0.6], [1.5, 1.5], [-1.5, 1.5], [-1.5, 0.6]] }
  ], pads: [[1.3, 2.4], [-1.3, 2.4], [1.3, 0], [-1.3, 0], [1.3, -2.5], [-1.3, -2.5]] });
  for (const s of [-1, 1]) b.put("emit_magenta", box(0.02, 0.06, 6.0), X().t(s * 1.81, 1.2, -0.2));
  const house = loft([
    { z: 1.4, pts: [[0.8, 0], [1.0, 0.45], [0.6, 0.8], [-0.6, 0.8], [-1.0, 0.45], [-0.8, 0]] },
    { z: -1.6, pts: [[1.3, 0], [1.4, 0.45], [1.1, 0.85], [-1.1, 0.85], [-1.4, 0.45], [-1.3, 0]] }
  ].reverse());
  const t = turretGun(root, "turret", 1.7, -0.5, { house, bl: 3.6, br: 0.12, barrelY: 0.4, barrelZ: 1.3, paint: "paint_charcoal" });
  return root;
}
function chrono() {
  const W = 2.1;
  const { root, b, K } = hoverBody("chrono", { L: 5.2, W, H: 1.2, paint: "paint_black", seam: "emit_magenta", sections: [
    { z: 2.6, pts: rrect(0.5, 0.45, 0.6, 0.05, 0.05, 3) },
    { z: 2.0, pts: rrect(1.8, 0.35, 0.75, 0.12, 0.15, 3) },
    { z: 0.4, pts: rrect(2.1, 0.3, 0.95, 0.15, 0.25, 3) },
    { z: -1.8, pts: rrect(2.05, 0.32, 0.92, 0.15, 0.22, 3) },
    { z: -2.6, pts: rrect(1.5, 0.45, 0.8, 0.1, 0.12, 3) }
  ], cab: [[1.2, 1.4, 1.1, 0.9, 0.95], [0.2, 1.6, 1.1, 0.92, 1.22], [-1.2, 1.55, 1.0, 0.92, 1.0]],
    pads: [[0.8, 1.4], [-0.8, 1.4], [0.8, -1.7], [-0.8, -1.7]] });
  for (const s of [-1, 1]) {
    K.side("emit_magenta", s, -2.0, 2.0, 0.605, 0.635, 0.006);
    K.side("emit_cyan", s, -1.8, 1.2, 0.49, 0.51, 0.006);
    b.put("paint_black", box(0.05, 0.36, 0.3), X().rx(-0.35).t(s * 0.62, 0.95, -2.25));      // wing struts
  }
  K.end("emit_magenta", -1, -0.68, 0.68, 0.6, 0.64, 0.006);
  b.put("paint_black", roundBox(1.9, 0.05, 0.42, 0.02, 1), X().rx(-0.08).t(0, 1.12, -2.35)); // rear wing
  b.put("emit_magenta", box(1.86, 0.015, 0.02), X().t(0, 1.12, -2.56));
  K.end("emit_cyan", 1, -0.6, 0.6, 0.53, 0.56, 0.006);
  lightbar(b, 1.25, -0.4, 0.8, "pods");
  return root;
}

const BUILDERS = {
  cruiser, interceptor, suv, pickup, van, moto, unmarked, hatchback, highway, swat, armored, ramtruck,
  heli: () => heli(), drone, heavyheli: () => heli("heavyheli", { paint: "paint_black", scale: 1.35, blades: 5, extra: (b, S) => {
    // fuel sponsons low on each flank, a rescue winch over the right door
    for (const k of [-1, 1]) b.put("paint_black", roundBox(S(0.46), S(0.42), S(1.9), S(0.18), 2), X().t(k * S(0.92), S(0.86), S(-0.15)));
    b.put("metal_dark", roundBox(S(0.5), S(0.12), S(0.12), S(0.03), 1), X().t(S(-1.0), S(2.28), S(0.1)));
    b.put("metal_dark", roundBox(S(0.16), S(0.16), S(0.22), S(0.04), 1), X().t(S(-1.22), S(2.2), S(0.1)));
  } }),
  jeep, humvee, mrap, apc, ifv, tank, mlrs, howitzer, transport,
  attackheli, jet, gunship,
  hovercruiser, hovertank, chrono
};

export function buildAll() {
  const out = {};
  for (const [id, fn] of Object.entries(BUILDERS)) out[id] = fn();
  return out;
}
