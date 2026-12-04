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
import { wheel, lowerBody, archLiners, greenhouse, lightbar, headlamps, taillamps, mirrors, PI } from "./parts.mjs";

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

/* Generic road car: lower body, cabin, roof skin, arches, wheels, lamps. */
function roadCar(id, o) {
  const root = new Node(id), b = root.child("body");
  const f = o.L / 2, r = -o.L / 2;
  const axles = o.axles || [f - o.ohF, r + o.ohR];
  const WY = o.wr, AR = o.wr + 0.07;
  b.put(o.paint, lowerBody({ axles, wheelY: WY, archR: AR, stations: o.lower }));
  archLiners(b, axles, WY, AR, o.W);
  if (o.cab) {
    b.put("glass", greenhouse(o.cab, 0.07));
    if (o.roof) b.put(o.roofPaint || o.paint, greenhouse(o.roof, 0.05));
  }
  wheels(root, axles, o.track || o.W - 0.26, WY, o.ww || 0.24, o.wheel || { spokes: 5, rim: "metal" });
  if (o.lamps !== false) {
    headlamps(b, f - 0.02, o.lampY || o.lower[2][3] - 0.12, [o.W * 0.32, -o.W * 0.32], o.lampKind || "rect", o.lampW || 0.3, 0.1);
    taillamps(b, r + 0.01, o.tailY || o.lower[6][3] - 0.12, [o.W * 0.34, -o.W * 0.34], o.tailW || 0.32, 0.11);
    plate(b, r - 0.005, o.lower[7][2] + 0.18);
  }
  root.extras = { kind: "ground", length: o.L, width: o.W, height: o.H, wheelRadius: WY };
  return { root, b, f, r, axles };
}

// ── police ground ───────────────────────────────────────────────────────────
function cruiser() {
  const L = 4.95, W = 1.9, belt = 0.98, roof = 1.47;
  const c = roadCar("cruiser", { L, W, H: roof + 0.12, wr: 0.34, ohF: 1.0, ohR: 1.1, paint: "paint_navy",
    lower: sedanLower(L, W, 0.88, belt, 0.96), cab: cabin(W, belt - 0.02, roof, 1.05, 0.35, -0.85, -1.55),
    roof: roofSkin(W, roof, 0.36, -0.86) });
  livery(c.b, W, 0.95, -0.9, 0.46, 0.92);
  lightbar(c.b, roof + 0.04, -0.2, 1.2);
  pushbar(c.b, c.f + 0.12, 0.42, 1.2);
  mirrors(c.b, W / 2, 1.0, 0.85, "paint_navy");
  return c.root;
}
function interceptor() {
  const L = 4.85, W = 1.92, belt = 0.92, roof = 1.36;
  const c = roadCar("interceptor", { L, W, H: roof + 0.1, wr: 0.35, ohF: 0.95, ohR: 1.0, paint: "paint_black",
    lower: sedanLower(L, W, 0.82, belt, 0.9, 0.24, 0.1), cab: cabin(W, belt - 0.02, roof, 1.0, 0.3, -0.75, -1.75, 0.8),
    roof: roofSkin(W, roof, 0.31, -0.76, 0.8), wheel: { spokes: 10, rim: "metal_dark", caliper: "caliper_red" } });
  livery(c.b, W, 0.95, -0.95, 0.5, 0.86, "paint_white", "emit_magenta");
  lightbar(c.b, roof + 0.03, -0.2, 0.95);
  c.b.put("paint_black", box(1.5, 0.04, 0.22), X().t(0, 0.95, -2.3));                      // spoiler
  for (const s of [-1, 1]) c.b.put("paint_black", box(0.04, 0.1, 0.12), X().t(s * 0.65, 0.89, -2.3));
  mirrors(c.b, W / 2, 0.95, 0.8, "paint_black");
  return c.root;
}
function suv() {
  const L = 5.05, W = 2.0, belt = 1.22, roof = 1.88;
  const c = roadCar("suv", { L, W, H: roof + 0.1, wr: 0.4, ohF: 0.95, ohR: 1.0, paint: "paint_navy",
    lower: sedanLower(L, W, 1.12, belt, 1.2, 0.36, 0.08), cab: cabin(W, belt - 0.02, roof, 1.1, 0.55, -1.9, -2.38, 0.88),
    roof: roofSkin(W, roof, 0.56, -1.95, 0.88), wheel: { spokes: 6, rim: "metal" } });
  livery(c.b, W, 1.05, -1.2, 0.6, 1.16);
  lightbar(c.b, roof + 0.04, 0.0, 1.3);
  pushbar(c.b, c.f + 0.12, 0.55, 1.3);
  for (const s of [-1, 1]) c.b.put("plastic_black", box(0.06, 0.05, 2.2), X().t(s * 0.72, roof + 0.03, -0.7)); // roof rails
  mirrors(c.b, W / 2, 1.25, 0.95, "paint_navy");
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
    lower, cab: cabin(W, belt - 0.02, roof, 1.15, 0.5, -0.55, -0.8, 0.9), roof: roofSkin(W, roof, 0.51, -0.6, 0.9),
    wheel: { spokes: 6, rim: "metal" }, tailY: 1.0 });
  // open bed: low floor, body-coloured sides, a tailgate, a black liner
  const bedH = belt - 0.86;
  c.b.put("plastic_black", box(W - 0.14, 0.02, 1.9), X().t(0, 0.875, -1.86));
  for (const s of [-1, 1]) {
    c.b.put("paint_white", roundBox(0.07, bedH, 1.95, 0.02, 1), X().t(s * (W / 2 - 0.035), 0.86 + bedH / 2, -1.86));
    c.b.put("plastic_black", box(0.08, 0.03, 1.95), X().t(s * (W / 2 - 0.035), belt + 0.01, -1.86));   // rail cap
  }
  c.b.put("paint_white", roundBox(W, bedH, 0.07, 0.02, 1), X().t(0, 0.86 + bedH / 2, -2.81));          // tailgate
  c.b.put("plastic_black", box(W - 0.14, 0.32, 0.05), X().t(0, belt - 0.16, -0.95));
  livery(c.b, W, 1.1, -0.75, 0.62, 1.15, "paint_navy");
  lightbar(c.b, roof + 0.04, 0.0, 1.3);
  pushbar(c.b, c.f + 0.12, 0.6, 1.3);
  mirrors(c.b, W / 2, 1.3, 0.95, "paint_white");
  return c.root;
}
function van() {
  const L = 5.5, W = 2.05, f = L / 2, r = -L / 2;
  const lower = [
    [f, W * 0.9, 0.42, 0.95, 0.06, 0.1, 0.02], [f - 0.1, W * 0.97, 0.36, 1.08, 0.06, 0.12, 0.02],
    [f - 0.45, W, 0.34, 1.2, 0.06, 0.12, 0.02], [f - 1.0, W, 0.34, 1.25, 0.06, 0.12, 0.02],
    [0, W, 0.34, 1.25, 0.06, 0.12, 0.02], [-1.5, W, 0.34, 1.25, 0.06, 0.12, 0.02],
    [r + 0.3, W, 0.34, 1.25, 0.06, 0.12, 0.02], [r + 0.05, W, 0.38, 1.24, 0.06, 0.1, 0.01], [r, W * 0.98, 0.44, 1.22, 0.05, 0.08, 0.01]
  ];
  const c = roadCar("van", { L, W, H: 2.45, wr: 0.38, axles: [1.85, -1.75], paint: "paint_white", lower, lamps: true, tailY: 1.05 });
  // one tall body: box behind, the front raked down to the bonnet
  c.b.put("paint_white", loft([
    { z: r + 0.02, pts: rrect(W - 0.02, 1.2, 2.35, 0.02, 0.14, 3) },
    { z: 1.55, pts: rrect(W - 0.02, 1.2, 2.35, 0.02, 0.14, 3) },
    { z: 1.75, pts: rrect(W - 0.03, 1.2, 2.3, 0.02, 0.12, 3) },
    { z: f - 0.42, pts: rrect(W * 0.97, 1.2, 1.27, 0.02, 0.05, 3) }
  ]));
  rakedGlass(c.b, W * 0.86, 2.24, 1.8, 1.32, 2.28);
  for (const s of [-1, 1]) {
    c.b.put("glass", roundBox(0.02, 0.5, 0.62, 0.04, 1), X().t(s * (W / 2 - 0.003), 1.78, 1.25));     // cab door window
    c.b.put("plastic_black", box(0.02, 0.6, 0.06), X().t(s * (W / 2 - 0.004), 1.78, 0.9));           // B-pillar
  }
  livery(c.b, W, 1.4, -2.15, 0.6, 1.3, "paint_navy");
  for (const s of [-1, 1]) c.b.put("emit_cyan", box(0.012, 0.04, 3.5), X().t(s * (W / 2 + 0.012), 1.55, -0.45));
  lightbar(c.b, 2.39, 1.2, 1.3);
  pushbar(c.b, f + 0.12, 0.55, 1.3);
  c.b.put("glass", box(1.6, 0.6, 0.02), X().t(0, 1.75, r - 0.002));
  mirrors(c.b, W / 2, 1.45, 1.3, "paint_white");
  c.root.extras.height = 2.45;
  return c.root;
}
function unmarked() {
  const L = 4.9, W = 1.88, belt = 0.97, roof = 1.45;
  const c = roadCar("unmarked", { L, W, H: roof + 0.05, wr: 0.34, ohF: 1.0, ohR: 1.1, paint: "paint_gray",
    lower: sedanLower(L, W, 0.88, belt, 0.95), cab: cabin(W, belt - 0.02, roof, 1.05, 0.35, -0.85, -1.55),
    roof: roofSkin(W, roof, 0.36, -0.86), wheel: { spokes: 7, rim: "metal_dark" } });
  lightbar(c.b, 0.6, c.f - 0.01, 1.0, "dash");                                                // grille strobes
  lightbar(c.b, 1.25, -1.5, 1.0, "dash");                                                     // rear deck
  mirrors(c.b, W / 2, 1.0, 0.85, "paint_gray");
  return c.root;
}
function hatchback() {
  const L = 4.05, W = 1.78, belt = 0.98, roof = 1.5, f = L / 2, r = -L / 2;
  const lower = sedanLower(L, W, 0.9, belt, 1.0, 0.25, 0.1);
  lower[6][3] = 1.02; lower[7][3] = 1.0; lower[8][3] = 0.96;
  const c = roadCar("hatchback", { L, W, H: roof + 0.1, wr: 0.32, ohF: 0.8, ohR: 0.65, paint: "paint_white",
    lower, cab: cabin(W, belt - 0.02, roof, 0.85, 0.25, -1.2, -1.95, 0.86), roof: roofSkin(W, roof, 0.26, -1.25, 0.86) });
  livery(c.b, W, 0.75, -1.15, 0.45, 0.9, "paint_navy", "emit_cyan");
  lightbar(c.b, roof + 0.03, -0.4, 1.0);
  mirrors(c.b, W / 2, 1.0, 0.7, "paint_white");
  return c.root;
}
function highway() {
  // long-hooded muscle pursuit car
  const L = 5.0, W = 1.95, belt = 0.94, roof = 1.34;
  const lower = sedanLower(L, W, 0.86, belt, 0.92, 0.24, 0.1);
  const c = roadCar("highway", { L, W, H: roof + 0.1, wr: 0.36, ohF: 0.9, ohR: 1.05, paint: "paint_black",
    lower, cab: cabin(W, belt - 0.02, roof, 0.5, -0.1, -0.95, -1.7, 0.8), roof: roofSkin(W, roof, -0.09, -0.96, 0.8),
    wheel: { spokes: 5, rim: "chrome" } });
  c.b.put("paint_white", box(0.28, 0.012, 2.6), X().t(0.18, 0.87, 1.1));                      // twin hood stripes
  c.b.put("paint_white", box(0.28, 0.012, 2.6), X().t(-0.18, 0.87, 1.1));
  c.b.put("paint_black", roundBox(0.7, 0.1, 0.8, 0.04, 2), X().t(0, 0.9, 1.0));               // hood scoop
  c.b.put("plastic_black", box(0.6, 0.06, 0.02), X().t(0, 0.92, 1.4));
  lightbar(c.b, roof + 0.02, -0.5, 1.0, "pods");
  livery(c.b, W, 0.4, -1.0, 0.48, 0.88, "paint_white", "emit_magenta");
  mirrors(c.b, W / 2, 0.96, 0.4, "paint_black");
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
    { z: f + 0.08, pts: rrect(W * 0.9, 1.06, 1.38, 0.05, 0.06, 2) }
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
  for (const s of [-1, 1]) {
    b.put("paint_black", roundBox(0.1, 0.42, 1.9, 0.04, 2), X().t(s * (W / 2 - 0.05), 0.82, -0.3)); // armour skirt between the axles
    b.put("emit_cyan", box(0.012, 0.05, 4.15), X().t(s * (W / 2 + 0.035), 1.55, r + 2.15));
    b.put("plastic_gray", box(0.3, 0.05, 0.9), X().t(s * (W / 2 + 0.02), 0.62, f - 1.6));          // step
    for (const z of [-0.2, -1.6]) {
      b.put("metal_dark", roundBox(0.03, 0.34, 0.56, 0.04, 1), X().t(s * (W / 2 + 0.035), 2.25, z));
      b.put("glass", box(0.02, 0.1, 0.36), X().t(s * (W / 2 + 0.05), 2.28, z));                  // gun ports
    }
  }
  b.put("metal_dark", box(0.02, 1.7, 0.02), X().t(0, 2.0, r - 0.02));                            // rear door split
  for (let k = 0; k < 6; k++) b.put("metal", box(0.42, 0.03, 0.04), X().t(0.75, 1.3 + k * 0.25, r - 0.04)); // ladder rungs
  for (const s of [-1, 1]) b.put("metal", box(0.03, 1.5, 0.04), X().t(0.75 + s * 0.21, 1.9, r - 0.04));
  b.put("metal_dark", roundBox(0.8, 0.12, 0.8, 0.05, 2), X().t(-0.3, 3.04, -0.9));              // roof hatch
  for (const s of [-1, 1]) b.put("metal", box(0.04, 0.06, 3.8), X().t(s * (W / 2 - 0.12), 3.05, r + 2.15)); // roof rails
  headlamps(b, f + 0.09, 1.22, [0.78, -0.78], "rect", 0.3, 0.1);
  pushbar(b, f + 0.32, 0.6, 2.1);
  taillamps(b, r - 0.03, 1.3, [0.95, -0.95], 0.2, 0.18);
  lightbar(b, 2.56, f - 1.75, 1.6);
  mirrors(b, W / 2, 2.0, f - 1.2, "paint_black");
  wheels(root, [f - 1.15, r + 1.3], W - 0.3, 0.52, 0.36, { spokes: 8, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L, width: W, height: 2.95, wheelRadius: 0.52 };
  return root;
}
function armored() {
  // angular armoured rescue vehicle
  const root = new Node("armored"), b = root.child("body");
  const L = 6.1, W = 2.45, f = L / 2;
  const hull = [[W / 2, 0.55], [W / 2, 1.7], [W / 2 - 0.25, 2.55], [-W / 2 + 0.25, 2.55], [-W / 2, 1.7], [-W / 2, 0.55]];
  b.put("paint_navy", extrude(hull, L - 1.2), X().t(0, 0, -0.45));
  // sloped armoured nose
  b.put("paint_navy", loft([
    { z: f - 1.05, pts: [[W / 2, 0.55], [W / 2, 1.7], [W / 2 - 0.25, 2.3], [-W / 2 + 0.25, 2.3], [-W / 2, 1.7], [-W / 2, 0.55]] },
    { z: f, pts: [[W / 2 - 0.1, 0.62], [W / 2 - 0.1, 1.15], [W / 2 - 0.3, 1.35], [-W / 2 + 0.3, 1.35], [-W / 2 + 0.1, 1.15], [-W / 2 + 0.1, 0.62]] }
  ]));
  b.put("glass", box(1.7, 0.3, 0.05), X().rx(-0.5).t(0, 1.95, f - 1.0));
  for (const s of [-1, 1]) {
    b.put("glass", box(0.04, 0.3, 0.4), X().t(s * (W / 2 + 0.01), 1.95, 0.6));
    b.put("emit_cyan", box(0.012, 0.05, 4.4), X().t(s * (W / 2 + 0.012), 1.25, -0.4));
    for (let k = 0; k < 4; k++) b.put("metal_dark", box(0.03, 0.03, 0.03), X().t(s * (W / 2 + 0.02), 1.6, -2 + k * 1.2));
  }
  b.put("metal_dark", roundBox(0.7, 0.4, 0.7, 0.08, 2), X().t(0, 2.75, -0.4));                 // roof hatch
  headlamps(b, f + 0.01, 0.95, [0.75, -0.75], "rect", 0.25, 0.1);
  pushbar(b, f + 0.15, 0.6, 2.0);
  taillamps(b, -f + 0.6 - 0.02, 1.3, [0.95, -0.95], 0.18, 0.18);
  lightbar(b, 2.6, 0.6, 1.5);
  wheels(root, [f - 1.2, -f + 1.3], W - 0.25, 0.55, 0.38, { spokes: 6, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L, width: W, height: 2.95, wheelRadius: 0.55 };
  return root;
}
function ramtruck() {
  const root = new Node("ramtruck"), b = root.child("body");
  const L = 7.0, W = 2.55, f = L / 2, r = -L / 2;
  b.put("paint_navy", roundBox(W, 1.6, 2.2, 0.1, 2), X().t(0, 1.55, f - 1.6));
  b.put("glass", box(W * 0.86, 0.6, 0.05), X().t(0, 2.0, f - 0.5));
  b.put("paint_navy", roundBox(W, 1.0, 1.2, 0.08, 2), X().t(0, 1.0, f - 0.35));
  b.put("metal_dark", box(W, 0.3, L - 1.2), X().t(0, 0.75, -0.6));
  b.put("paint_navy", roundBox(W, 1.4, 3.6, 0.08, 2), X().t(0, 1.7, r + 1.9));               // ballast body
  // plough
  b.put("metal", loft([
    { z: f + 0.25, pts: [[1.55, 0.2], [1.55, 1.25], [-1.55, 1.25], [-1.55, 0.2]] },
    { z: f + 0.75, pts: [[1.7, 0.2], [1.7, 1.05], [-1.7, 1.05], [-1.7, 0.2]] }
  ]));
  for (let k = -3; k <= 3; k++) b.put("stripe_orange", box(0.22, 0.85, 0.02), X().rz(k % 2 ? 0.0 : 0.0).t(k * 0.45, 0.65, f + 0.77));
  for (const s of [-1, 1]) b.put("emit_cyan", box(0.012, 0.05, 3.4), X().t(s * (W / 2 + 0.012), 1.5, r + 1.9));
  headlamps(b, f + 0.26, 1.15, [0.85, -0.85], "rect", 0.3, 0.12);
  taillamps(b, r - 0.02, 1.2, [1.0, -1.0], 0.22, 0.16);
  lightbar(b, 2.42, f - 1.6, 1.8);
  mirrors(b, W / 2, 2.0, f - 0.8, "paint_navy");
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
function rotor(node, name, y, R, blades, mat = "metal_dark", chord = 0.25) {
  const rn = node.child(name, [0, y, 0]);
  rn.put("metal_dark", cylinder(0.12, 0.16, 0.25, 12));
  for (let k = 0; k < blades; k++) {
    const a = (k / blades) * PI * 2;
    rn.put(mat, box(R, 0.03, chord), X().t(R / 2, 0.08, 0).rx(0.06).ry(a));
  }
  return rn;
}
function heli(id = "heli", o = {}) {
  const root = new Node(id), b = root.child("body");
  const P = o.paint || "paint_navy", s = o.scale || 1;
  const fus = [
    { z: 2.3 * s, pts: rrect(0.4 * s, 1.0 * s, 1.6 * s, 0.15, 0.15, 3) },
    { z: 1.8 * s, pts: rrect(1.5 * s, 0.6 * s, 2.3 * s, 0.35, 0.45, 3) },
    { z: 0.8 * s, pts: rrect(1.8 * s, 0.5 * s, 2.5 * s, 0.4, 0.5, 3) },
    { z: -0.6 * s, pts: rrect(1.7 * s, 0.55 * s, 2.5 * s, 0.4, 0.5, 3) },
    { z: -1.5 * s, pts: rrect(1.0 * s, 1.1 * s, 2.3 * s, 0.3, 0.35, 3) },
    { z: -2.1 * s, pts: rrect(0.4 * s, 1.6 * s, 2.1 * s, 0.15, 0.15, 3) }
  ];
  b.put(P, loft(fus.reverse()));
  b.put("glass", greenhouse([[2.35 * s, 0.5 * s, 0.4 * s, 1.0 * s, 1.1 * s], [1.85 * s, 1.5 * s, 1.1 * s, 1.0 * s, 2.15 * s], [1.0 * s, 1.75 * s, 1.4 * s, 1.0 * s, 2.35 * s]], 0.2));
  b.put(P, cylinder(0.22 * s, 0.32 * s, 5.2 * s, 12), X().rx(PI / 2).t(0, 1.9 * s, -4.4 * s));     // tail boom
  b.put(P, extrude([[0, 0], [0.9, 1.6], [1.4, 1.6], [0.9, 0]].map(([z, y]) => [z * s, y * s]), 0.12 * s), X().ry(PI / 2).t(0, 1.9 * s, -6.6 * s));
  b.put(P, box(2.0 * s, 0.08 * s, 0.6 * s), X().t(0, 1.95 * s, -5.8 * s));
  if (o.stripe !== false) for (const k of [-1, 1]) b.put("emit_cyan", box(0.01, 0.06 * s, 3.2 * s), X().t(k * 0.9 * s, 1.4 * s, 0.1));
  // skids
  for (const k of [-1, 1]) {
    b.put("metal_dark", cylinder(0.05 * s, 0.05 * s, 3.6 * s, 8), X().rx(PI / 2).t(k * 1.1 * s, 0.05, 0.2 * s));
    for (const z of [1.0, -0.6]) b.put("metal_dark", cylinder(0.04 * s, 0.04 * s, 0.75 * s, 6), X().rz(k * 0.5).t(k * 1.0 * s, 0.35 * s, z * s));
  }
  b.put("lightbar_red", box(0.14 * s, 0.08 * s, 0.14 * s), X().t(0.3 * s, 0.5 * s, 0.5 * s));
  b.put("lightbar_blue", box(0.14 * s, 0.08 * s, 0.14 * s), X().t(-0.3 * s, 0.5 * s, 0.5 * s));
  b.put("emit_red", box(0.12, 0.12, 0.12), X().t(0, 2.0 * s, -7.0 * s));
  rotor(root, "rotor_main", 2.75 * s, 5.2 * s, o.blades || 4, "metal_dark", 0.32 * s);
  b.put("metal_dark", cylinder(0.25 * s, 0.4 * s, 0.4 * s, 12), X().t(0, 2.5 * s, 0));
  const tr = root.child("rotor_tail", [0.18 * s, 2.2 * s, -6.7 * s]);
  for (let k = 0; k < 2; k++) tr.put("metal_dark", box(0.04, 1.4 * s, 0.14 * s), X().rx(k * PI / 2));
  const sp = root.child("spotlight", [0, 0.45 * s, 1.7 * s]);
  sp.put("metal_dark", cylinder(0.16 * s, 0.2 * s, 0.35 * s, 12), X().rx(PI / 2));
  sp.put("emit_white", cylinder(0.14 * s, 0.14 * s, 0.02, 12), X().rx(PI / 2).t(0, 0, 0.18 * s));
  if (o.extra) o.extra(b, s);
  root.extras = { kind: "air", length: 9.5 * s, width: 2.2 * s, height: 3.0 * s };
  return root;
}
function drone() {
  const root = new Node("drone"), b = root.child("body");
  b.put("paint_black", roundBox(0.55, 0.16, 0.55, 0.06, 2));
  b.put("plastic_black", roundBox(0.3, 0.08, 0.3, 0.03, 2), X().t(0, -0.11, 0));
  b.put("glass", lathe([[0.001, -0.12], [0.07, -0.1], [0.09, -0.04], [0.08, 0]], 12), X().t(0, -0.13, 0.12));
  b.put("emit_red", cylinder(0.035, 0.035, 0.01, 10), X().rx(PI / 2).t(0, -0.2, 0.2));
  for (let k = 0; k < 4; k++) {
    const a = PI / 4 + k * PI / 2, x = Math.cos(a) * 0.55, z = Math.sin(a) * 0.55;
    b.put("paint_black", box(0.62, 0.05, 0.06), X().ry(-a).t(x / 2, 0, z / 2));
    b.put("metal_dark", cylinder(0.05, 0.06, 0.1, 10), X().t(x, 0.04, z));
    b.put(k % 2 ? "lightbar_red" : "lightbar_blue", box(0.06, 0.03, 0.06), X().t(x, -0.04, z));
    const r = root.child("rotor_" + (k + 1), [x, 0.1, z]);
    r.put("plastic_black", box(0.44, 0.012, 0.05));
    r.put("plastic_black", box(0.05, 0.012, 0.44));
    b.put("plastic_gray", torus(0.24, 0.015, 18, 4), X().t(x, 0.1, z));
  }
  root.extras = { kind: "drone", length: 1.3, width: 1.3, height: 0.4 };
  return root;
}

// ── military ground ─────────────────────────────────────────────────────────
function jeep() {
  const root = new Node("jeep"), b = root.child("body");
  const L = 4.1, W = 1.9, f = L / 2, r = -L / 2;
  b.put("paint_olive", lowerBody({ axles: [1.3, -1.25], wheelY: 0.42, archR: 0.5, stations: [
    [f, W * 0.9, 0.5, 1.0, 0.04, 0.06, 0], [f - 0.08, W, 0.45, 1.08, 0.04, 0.06, 0], [0.9, W, 0.45, 1.12, 0.04, 0.06, 0],
    [0.4, W, 0.45, 1.0, 0.04, 0.04, 0], [-1.6, W, 0.45, 1.0, 0.04, 0.04, 0], [r, W, 0.5, 1.0, 0.04, 0.04, 0]] }));
  archLiners(b, [1.3, -1.25], 0.42, 0.5, W);
  // windscreen: a thin frame round the glass, leaning back a little
  // windscreen folded down flat onto the bonnet, the way they run them
  const fold = (ox, oy) => X().t(ox, oy + 0.27, 0).rx(1.42).t(0, 1.13, 0.62);
  b.put("glass", box(1.5, 0.44, 0.015), fold(0, 0));
  b.put("metal_dark", box(1.62, 0.05, 0.05), fold(0, 0.245));
  b.put("metal_dark", box(1.62, 0.05, 0.05), fold(0, -0.245));
  for (const s of [-1, 1]) b.put("metal_dark", box(0.05, 0.54, 0.05), fold(s * 0.785, 0));
  b.put("metal_dark", roundBox(1.75, 0.06, 0.06, 0.02, 1), X().t(0, 1.95, -0.6));             // roll bar
  for (const s of [-1, 1]) b.put("metal_dark", cylinder(0.03, 0.03, 0.95, 8), X().t(s * 0.85, 1.48, -0.6));
  b.put("interior", roundBox(0.5, 0.5, 0.45, 0.05, 2), X().t(0.42, 1.05, -0.1));
  b.put("interior", roundBox(0.5, 0.5, 0.45, 0.05, 2), X().t(-0.42, 1.05, -0.1));
  b.put("rubber", cylinder(0.32, 0.32, 0.22, 16), X().rx(PI / 2).t(0, 0.95, r - 0.13));      // spare, on the tailgate
  b.put("metal_dark", cylinder(0.2, 0.2, 0.24, 12), X().rx(PI / 2).t(0, 0.95, r - 0.13));
  headlamps(b, f + 0.01, 0.85, [0.6, -0.6], "round", 0.2, 0.09);
  taillamps(b, r - 0.01, 0.8, [0.75, -0.75], 0.1, 0.1);
  b.put("lightbar_red", roundBox(0.16, 0.08, 0.1, 0.03, 1), X().t(0.45, 2.02, -0.6));
  b.put("lightbar_blue", roundBox(0.16, 0.08, 0.1, 0.03, 1), X().t(-0.45, 2.02, -0.6));
  wheels(root, [1.3, -1.25], W - 0.22, 0.42, 0.3, { spokes: 5, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L, width: W, height: 1.95, wheelRadius: 0.42 };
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
function humvee() {
  const root = new Node("humvee"), b = root.child("body");
  const L = 4.9, W = 2.2, f = L / 2, r = -L / 2;
  b.put("paint_sand", lowerBody({ axles: [1.6, -1.65], wheelY: 0.46, archR: 0.55, stations: [
    [f, W * 0.92, 0.55, 1.05, 0.04, 0.06, 0], [f - 0.12, W, 0.5, 1.12, 0.04, 0.08, 0], [1.0, W, 0.5, 1.15, 0.04, 0.08, 0],
    [0, W, 0.5, 1.15, 0.04, 0.06, 0], [-1.9, W, 0.5, 1.15, 0.04, 0.06, 0], [r, W, 0.55, 1.12, 0.04, 0.06, 0]] }));
  archLiners(b, [1.6, -1.65], 0.46, 0.55, W);
  b.put("paint_sand", extrude([[1.0, 1.12], [1.0, 1.25], [0.5, 1.85], [-1.6, 1.85], [-1.6, 1.12]], W - 0.1), X().ry(-PI / 2).t(0, 0, -0.1));
  b.put("glass", box(W * 0.8, 0.45, 0.02), X().rx(-0.6).t(0, 1.55, 0.8));
  for (const s of [-1, 1]) for (const z of [0.3, -0.8]) b.put("glass", box(0.02, 0.35, 0.6), X().t(s * (W / 2 - 0.04), 1.55, z));
  headlamps(b, f + 0.01, 0.95, [0.7, -0.7], "rect", 0.2, 0.1);
  taillamps(b, r - 0.01, 0.95, [0.85, -0.85], 0.12, 0.12);
  turretGun(root, "turret", 1.9, -0.6, { ring: true, paint: "paint_sand",
    house: extrude([[-0.45, 0], [0.45, 0], [0.38, 0.5], [-0.38, 0.5]], 0.15).add(box(0.1, 0.1, 0.1), X().t(0, 0, 0)),
    bl: 1.1, br: 0.05, barrelY: 0.3, barrelZ: 0.2 });
  wheels(root, [1.6, -1.65], W - 0.3, 0.46, 0.36, { spokes: 6, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L, width: W, height: 2.4, wheelRadius: 0.46 };
  return root;
}
function mrap() {
  const root = new Node("mrap"), b = root.child("body");
  const L = 6.6, W = 2.5, f = L / 2;
  const hull = [[0, 0.7], [W / 2, 1.05], [W / 2, 2.2], [W / 2 - 0.2, 2.9], [-W / 2 + 0.2, 2.9], [-W / 2, 2.2], [-W / 2, 1.05]];
  b.put("paint_sand", extrude(hull, L - 1.6), X().t(0, 0, -0.6));
  b.put("paint_sand", roundBox(W - 0.2, 0.9, 1.6, 0.1, 2), X().t(0, 1.4, f - 0.9));           // engine
  b.put("metal_dark", box(W - 0.4, 0.5, 0.2), X().t(0, 1.4, f));                                // grille
  b.put("glass", box(W - 0.4, 0.55, 0.05), X().rx(-0.15).t(0, 2.45, f - 1.62));
  for (const s of [-1, 1]) {
    b.put("glass", box(0.05, 0.45, 0.6), X().t(s * (W / 2 + 0.01), 2.4, f - 2.2));
    b.put("glass", box(0.05, 0.35, 0.4), X().t(s * (W / 2 + 0.01), 2.4, -0.8));
    b.put("metal_dark", box(0.08, 0.06, 4.5), X().t(s * (W / 2 + 0.04), 1.8, -0.6));
  }
  headlamps(b, f + 0.11, 1.65, [0.85, -0.85], "rect", 0.25, 0.12);
  taillamps(b, -f + 0.8 - 0.01, 1.5, [1.0, -1.0], 0.15, 0.15);
  turretGun(root, "turret", 2.95, -0.3, { ring: true, paint: "paint_sand",
    house: extrude([[-0.5, 0], [0.5, 0], [0.42, 0.55], [-0.42, 0.55]], 0.18), bl: 1.3, br: 0.055 });
  wheels(root, [f - 1.4, -f + 1.6], W - 0.25, 0.6, 0.45, { spokes: 6, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L, width: W, height: 3.4, wheelRadius: 0.6 };
  return root;
}
function apc() {
  const root = new Node("apc"), b = root.child("body");
  const L = 7.6, W = 2.75, f = L / 2;
  const hull = [[W / 2 - 0.25, 0.65], [W / 2, 1.2], [W / 2, 2.0], [W / 2 - 0.35, 2.45], [-W / 2 + 0.35, 2.45], [-W / 2, 2.0], [-W / 2, 1.2], [-W / 2 + 0.25, 0.65]];
  b.put("paint_olive", extrude(hull, L - 1.2), X().t(0, 0, -0.5));
  b.put("paint_olive", loft([
    { z: f - 1.1, pts: hull },
    { z: f, pts: hull.map(([x, y]) => [x * 0.85, 0.75 + (y - 0.65) * 0.55]) }
  ]));
  for (const s of [-1, 1]) {
    b.put("metal_dark", box(0.05, 0.08, 5.8), X().t(s * (W / 2 + 0.02), 1.55, -0.5));
    for (let k = 0; k < 3; k++) b.put("glass", box(0.04, 0.12, 0.25), X().t(s * (W / 2 + 0.005), 1.8, -1.5 + k * 1.0));
  }
  headlamps(b, f - 0.05, 1.25, [0.9, -0.9], "rect", 0.18, 0.1);
  taillamps(b, -f + 0.6 - 0.01, 1.6, [1.0, -1.0], 0.15, 0.12);
  turretGun(root, "turret", 2.45, 0.6, { ring: true, house: roundBox(1.2, 0.5, 1.3, 0.1, 2).add(new Geo(), null), bl: 1.8, br: 0.06, barrelY: 0.2, barrelZ: 0.5 });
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
      b.put("metal_dark", box(tw + 0.04, 0.05, 0.14), X().t(x, 0.02, z));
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
    b.put("metal_dark", roundBox(0.06, 0.3, 4.0, 0.02, 1), X().t(s * (W / 2 + 0.03), 1.6, -0.6)); // side armour lip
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
    b.put(P, roundBox(0.5, 0.4, 1.5, 0.05, 1), X().t(s * (W / 2 - 0.3), shelf + 0.26, -1.9));
    b.put(P, roundBox(0.5, 0.32, 1.0, 0.05, 1), X().t(s * (W / 2 - 0.3), shelf + 0.22, 1.6));
    b.put("metal_dark", box(0.12, 0.12, 0.2), X().t(s * 1.0, 0.95, f + 0.02));
    b.put("metal_dark", box(0.12, 0.12, 0.2), X().t(s * 1.0, 1.1, r - 0.05));
  }
  b.put("metal_dark", box(0.6, 0.08, 0.1), X().t(0, 1.5, f - 0.9));                           // driver's periscope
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
    { z: f + 0.05, pts: rrect(W * 0.94, 1.0, 1.55, 0.05, 0.08, 2) }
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
  b.put("metal_dark", box(2.0, 0.03, 0.5), X().t(0, 1.73, f - 0.8));                          // engine grille (front-engined)
  for (const s of [-1, 1]) b.put(P, roundBox(0.5, 0.36, 1.6, 0.05, 1), X().t(s * (W / 2 - 0.3), shelf + 0.24, 1.5));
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
  const root = new Node("transport"), b = root.child("body");
  const L = 7.8, W = 2.5, f = L / 2, r = -L / 2;
  b.put("paint_olive", roundBox(W, 1.5, 1.8, 0.1, 2), X().t(0, 1.55, f - 1.0));
  b.put("paint_olive", roundBox(W - 0.1, 0.8, 1.1, 0.08, 2), X().t(0, 0.95, f - 0.3));
  b.put("glass", box(W * 0.84, 0.55, 0.05), X().t(0, 1.95, f - 0.08));
  b.put("metal_dark", box(W - 0.3, 0.3, L - 0.6), X().t(0, 0.85, -0.4));
  b.put("paint_olive", box(W, 0.2, 4.9), X().t(0, 1.1, r + 2.55));
  // canvas cover over hoops
  b.put("cloth_dark", loft([
    { z: r + 0.1, pts: rrect(W, 1.2, 3.1, 0.02, 0.7, 4) },
    { z: r + 5.0, pts: rrect(W, 1.2, 3.1, 0.02, 0.7, 4) }
  ]), X());
  for (let k = 0; k < 4; k++) b.put("paint_olive", box(W + 0.02, 0.05, 0.06), X().t(0, 1.25, r + 0.4 + k * 1.4));
  headlamps(b, f + 0.26, 1.05, [0.9, -0.9], "round", 0.2, 0.11);
  taillamps(b, r - 0.01, 1.0, [1.0, -1.0], 0.15, 0.12);
  b.put("signal_amber", box(0.6, 0.12, 0.2), X().t(0, 2.35, f - 1.0));
  wheels(root, [f - 0.9, r + 2.0, r + 0.75], W - 0.3, 0.55, 0.42, { spokes: 8, rim: "metal_dark", brakes: false });
  root.extras = { kind: "ground", length: L, width: W, height: 3.2, wheelRadius: 0.55 };
  return root;
}

// ── military air ────────────────────────────────────────────────────────────
function attackheli() {
  return heli("attackheli", { paint: "paint_charcoal", scale: 1.05, blades: 4, stripe: false, extra: (b, s) => {
    // stub wings with rocket pods, chin gun
    b.put("paint_charcoal", box(3.6 * s, 0.1, 0.7 * s), X().t(0, 1.2 * s, -0.3 * s));
    for (const k of [-1, 1]) {
      b.put("metal_dark", cylinder(0.2 * s, 0.2 * s, 1.3 * s, 10), X().rx(PI / 2).t(k * 1.6 * s, 1.0 * s, -0.2 * s));
      b.put("emit_red", cylinder(0.12 * s, 0.12 * s, 0.01, 8), X().rx(PI / 2).t(k * 1.6 * s, 1.0 * s, 0.46 * s));
    }
    b.put("metal_dark", cylinder(0.05, 0.05, 1.1 * s, 8), X().rx(PI / 2).t(0, 0.35 * s, 2.4 * s));
  } });
}
function jet() {
  const root = new Node("jet"), b = root.child("body");
  const P = "paint_gray";
  b.put(P, loft([
    { z: 8.0, pts: rrect(0.05, 1.18, 1.22, 0.02, 0.02, 2) },
    { z: 6.5, pts: rrect(0.9, 0.9, 1.75, 0.3, 0.35, 3) },
    { z: 4.5, pts: rrect(1.5, 0.75, 2.1, 0.4, 0.5, 3) },
    { z: 1.0, pts: rrect(2.6, 0.7, 2.05, 0.4, 0.4, 3) },
    { z: -3.5, pts: rrect(2.7, 0.75, 2.0, 0.4, 0.35, 3) },
    { z: -6.2, pts: rrect(2.4, 0.85, 1.85, 0.4, 0.3, 3) }
  ].reverse()));
  b.put("glass", greenhouse([[6.0, 0.8, 0.6, 1.65, 1.7], [4.8, 0.95, 0.7, 1.75, 2.35], [3.4, 0.9, 0.55, 1.85, 2.2]], 0.25));
  // delta wings as flat plates
  for (const s of [-1, 1]) {
    b.put(P, extrude([[0, 0], [5.6, -4.2], [5.6, -5.6], [0, -5.8]], 0.16), X().rx(PI / 2).s(s, 1, 1).t(s * 1.0, 1.25, 1.8));
    b.put(P, extrude([[0, 0], [0.4, 2.6], [1.7, 2.6], [2.4, 0]], 0.1), X().ry(PI / 2).rz(s * 0.32).t(s * 0.9, 1.9, -3.7));
    b.put(P, extrude([[0, 0], [2.4, -1.6], [2.4, -2.3], [0, -2.5]], 0.1), X().rx(PI / 2).s(s, 1, 1).t(s * 1.0, 1.05, -4.0));
    b.put("metal_dark", cylinder(0.45, 0.5, 0.6, 14), X().rx(PI / 2).t(s * 0.55, 1.0, -6.4));
    b.put("afterburner", cylinder(0.36, 0.36, 0.02, 14), X().rx(PI / 2).t(s * 0.55, 1.0, -6.72));
    b.put("emit_red", box(0.1, 0.06, 0.12), X().t(s * 6.55, 1.25, -2.6));
  }
  for (const s of [-1, 1]) b.put("metal_dark", roundBox(0.25, 0.25, 2.8, 0.08, 2), X().t(s * 2.8, 0.95, -0.4));
  root.extras = { kind: "jet", length: 14.5, width: 13, height: 3.5 };
  return root;
}
function gunship() {
  const root = new Node("gunship"), b = root.child("body");
  const P = "paint_charcoal";
  b.put(P, loft([
    { z: 12, pts: rrect(0.6, 2.0, 3.0, 0.25, 0.25, 3) },
    { z: 10, pts: rrect(3.2, 0.8, 4.1, 1.2, 1.4, 4) },
    { z: 2, pts: rrect(3.8, 0.6, 4.4, 1.4, 1.6, 4) },
    { z: -6, pts: rrect(3.6, 0.9, 4.3, 1.4, 1.5, 4) },
    { z: -11, pts: rrect(1.2, 2.6, 4.1, 0.5, 0.5, 3) }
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
  b.put(P, loft(o.sections.reverse()));
  if (o.cab) b.put("glass", greenhouse(o.cab, 0.15));
  for (const [x, z] of o.pads) {
    b.put("metal_dark", cylinder(0.42, 0.5, 0.22, 16), X().t(x, 0.32, z));
    b.put("hover_glow", cylinder(0.36, 0.36, 0.02, 16), X().t(x, 0.2, z));
    b.put(o.seam || "emit_cyan", torus(0.47, 0.02, 18, 4), X().t(x, 0.34, z));
  }
  root.extras = { kind: "hover", length: L, width: W, height: o.H };
  return { root, b };
}
function hovercruiser() {
  const W = 2.0;
  const { root, b } = hoverBody("hovercruiser", { L: 5.0, W, H: 1.5, paint: "paint_navy", sections: [
    { z: 2.5, pts: rrect(1.2, 0.55, 0.8, 0.1, 0.1, 3) },
    { z: 2.0, pts: rrect(1.9, 0.45, 0.95, 0.15, 0.2, 3) },
    { z: 0.6, pts: rrect(2.0, 0.42, 1.05, 0.15, 0.25, 3) },
    { z: -1.5, pts: rrect(2.0, 0.42, 1.05, 0.15, 0.25, 3) },
    { z: -2.5, pts: rrect(1.7, 0.5, 1.0, 0.12, 0.2, 3) }
  ], cab: [[1.5, 1.6, 1.3, 1.0, 1.05], [0.6, 1.8, 1.4, 1.02, 1.45], [-0.9, 1.8, 1.4, 1.03, 1.45], [-1.9, 1.7, 1.4, 1.02, 1.08]],
    pads: [[0.75, 1.5], [-0.75, 1.5], [0.75, -1.6], [-0.75, -1.6]] });
  livery(b, W, 1.0, -1.2, 0.45, 0.98, "paint_white", "emit_cyan");
  lightbar(b, 1.5, -0.2, 1.1);
  headlamps(b, 2.5, 0.68, [0.4, -0.4], "rect", 0.3, 0.06);
  taillamps(b, -2.52, 0.75, [0.55, -0.55], 0.4, 0.06);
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
  const { root, b } = hoverBody("chrono", { L: 5.2, W, H: 1.2, paint: "paint_black", seam: "emit_magenta", sections: [
    { z: 2.6, pts: rrect(0.5, 0.45, 0.6, 0.05, 0.05, 2) },
    { z: 2.0, pts: rrect(1.8, 0.35, 0.75, 0.12, 0.15, 3) },
    { z: 0.4, pts: rrect(2.1, 0.3, 0.95, 0.15, 0.25, 3) },
    { z: -1.8, pts: rrect(2.05, 0.32, 0.92, 0.15, 0.22, 3) },
    { z: -2.6, pts: rrect(1.5, 0.45, 0.8, 0.1, 0.12, 3) }
  ], cab: [[1.2, 1.4, 1.1, 0.9, 0.95], [0.2, 1.6, 1.1, 0.92, 1.22], [-1.2, 1.55, 1.0, 0.92, 1.0]],
    pads: [[0.8, 1.4], [-0.8, 1.4], [0.8, -1.7], [-0.8, -1.7]] });
  for (const s of [-1, 1]) {
    b.put("emit_magenta", box(0.012, 0.03, 4.2), X().t(s * 1.045, 0.62, 0));
    b.put("emit_cyan", box(0.012, 0.02, 3.0), X().t(s * 1.04, 0.5, -0.3));
    b.put("paint_black", box(0.05, 0.22, 0.3), X().rx(-0.35).t(s * 0.62, 1.0, -2.25));      // wing struts
  }
  b.put("emit_magenta", box(1.4, 0.05, 0.02), X().t(0, 0.62, -2.61));
  b.put("paint_black", roundBox(1.9, 0.05, 0.42, 0.02, 1), X().rx(-0.08).t(0, 1.12, -2.35)); // rear wing
  b.put("emit_magenta", box(1.86, 0.015, 0.02), X().t(0, 1.12, -2.56));
  b.put("emit_cyan", box(1.2, 0.04, 0.02), X().t(0, 0.55, 2.4));
  lightbar(b, 1.25, -0.4, 0.8, "pods");
  return root;
}

const BUILDERS = {
  cruiser, interceptor, suv, pickup, van, moto, unmarked, hatchback, highway, swat, armored, ramtruck,
  heli: () => heli(), drone, heavyheli: () => heli("heavyheli", { paint: "paint_black", scale: 1.35, blades: 5 }),
  jeep, humvee, mrap, apc, ifv, tank, mlrs, howitzer, transport,
  attackheli, jet, gunship,
  hovercruiser, hovertank, chrono
};

export function buildAll() {
  const out = {};
  for (const [id, fn] of Object.entries(BUILDERS)) out[id] = fn();
  return out;
}
