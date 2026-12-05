/* Street furniture, roadblock pieces, the ramp, and rooftop clutter.
   Origin sits at the base of each prop, on the pavement. Props face +Z
   (towards the road they serve). Kept light: these are instanced by the
   hundred. */

import { Node, X, roundBox, box, cylinder, lathe, torus, loft, extrude } from "../mesh.mjs";

const PI = Math.PI;
const octagon = r => Array.from({ length: 8 }, (_, k) => { const a = PI / 8 + k * PI / 4; return [Math.cos(a) * r, Math.sin(a) * r]; });

function pole(n, h, r = 0.05, mat = "metal_dark") { n.put(mat, cylinder(r, r * 1.15, h, 10), X().t(0, h / 2, 0)); }

function stop_sign() {
  const n = new Node("stop_sign");
  pole(n, 2.4, 0.035, "metal");
  n.put("sign_red", extrude(octagon(0.38), 0.025), X().t(0, 2.3, 0.04));
  n.put("sign_white", extrude(octagon(0.41), 0.02), X().t(0, 2.3, 0.025));
  n.put("metal", extrude(octagon(0.412), 0.006), X().t(0, 2.3, 0.012));          // bare metal back
  // S T O P from strokes: each letter 0.1 wide, 0.17 tall
  const W = 0.1, H = 0.17, th = 0.022, z = 0.058, y0 = 2.3;
  const hbar = (cx, y) => n.put("sign_white", box(W, th, 0.01), X().t(cx, y0 + y, z));
  const vbar = (cx, y, h) => n.put("sign_white", box(th, h, 0.01), X().t(cx, y0 + y, z));
  const xs = [-0.195, -0.065, 0.065, 0.195];
  // S
  hbar(xs[0], H / 2 - th / 2); hbar(xs[0], 0); hbar(xs[0], -H / 2 + th / 2);
  vbar(xs[0] - W / 2 + th / 2, H / 4, H / 2); vbar(xs[0] + W / 2 - th / 2, -H / 4, H / 2);
  // T
  hbar(xs[1], H / 2 - th / 2); vbar(xs[1], -th / 2, H - th);
  // O
  hbar(xs[2], H / 2 - th / 2); hbar(xs[2], -H / 2 + th / 2);
  vbar(xs[2] - W / 2 + th / 2, 0, H); vbar(xs[2] + W / 2 - th / 2, 0, H);
  // P
  hbar(xs[3], H / 2 - th / 2); hbar(xs[3], 0);
  vbar(xs[3] - W / 2 + th / 2, 0, H); vbar(xs[3] + W / 2 - th / 2, H / 4, H / 2);
  n.extras = { kind: "prop", mass: 1, size: [0.8, 2.7, 0.2], name: "stop sign" };
  return n;
}
function traffic_light() {
  const n = new Node("traffic_light");
  pole(n, 5.6, 0.1);
  n.put("metal_dark", cylinder(0.14, 0.16, 0.5, 10), X().t(0, 0.25, 0));
  // mast arm out over the carriageway (towards +x)
  n.put("metal_dark", cylinder(0.06, 0.08, 5.0, 8), X().rz(PI / 2).t(2.5, 5.45, 0));
  n.put("metal_dark", cylinder(0.025, 0.025, 1.7, 6), X().rz(0.95).t(0.6, 4.95, 0));
  for (const [hx, nm] of [[3.4, "a"], [5.0, "b"]]) {
    n.put("plastic_black", roundBox(0.38, 1.05, 0.32, 0.06, 1), X().t(hx, 4.85, 0));
    for (let k = 0; k < 3; k++) {
      n.put("plastic_black", box(0.32, 0.04, 0.18), X().t(hx, 5.24 - k * 0.32, 0.22));     // visors
      n.put("metal_dark", cylinder(0.12, 0.12, 0.02, 12), X().rx(PI / 2).t(hx, 5.15 - k * 0.32, 0.165));
    }
  }
  // lamps are their own nodes so the game can cycle them
  const lamp = (name, mat, y) => {
    const l = n.child(name);
    for (const hx of [3.4, 5.0]) l.put(mat, cylinder(0.1, 0.1, 0.02, 12), X().rx(PI / 2).t(hx, y, 0.175));
  };
  lamp("tl_red", "emit_red", 5.15); lamp("tl_amber", "emit_amber", 4.83); lamp("tl_green", "emit_green", 4.51);
  // pedestrian signal on the post
  n.put("plastic_black", box(0.3, 0.3, 0.2), X().t(0, 2.8, 0.15));
  n.put("emit_amber", box(0.22, 0.22, 0.01), X().t(0, 2.8, 0.255));
  n.extras = { kind: "prop", mass: 4, size: [0.4, 5.8, 0.4], name: "traffic light" };
  return n;
}
function streetlamp() {
  const n = new Node("streetlamp");
  pole(n, 7.2, 0.09);
  n.put("metal_dark", cylinder(0.16, 0.2, 0.9, 10), X().t(0, 0.45, 0));
  // curved arm
  n.put("metal_dark", torus(1.0, 0.05, 10, 6, PI / 2, PI / 2), X().rx(-PI / 2).t(1.0, 7.2, 0)); // arm curving up and over
  n.put("metal_dark", roundBox(0.9, 0.16, 0.42, 0.06, 1), X().t(1.35, 8.2, 0));
  n.put("lamp_warm", box(0.75, 0.03, 0.32), X().t(1.35, 8.11, 0));
  n.extras = { kind: "prop", mass: 3, size: [0.3, 8.4, 0.3], name: "streetlamp", light: [1.35, 8.05, 0] };
  return n;
}
function hydrant() {
  const n = new Node("hydrant");
  n.put("sign_red", lathe([[0.16, 0], [0.16, 0.08], [0.12, 0.1], [0.12, 0.55], [0.15, 0.58], [0.15, 0.62], [0.11, 0.66], [0.06, 0.74], [0.001, 0.76]], 12));
  n.put("sign_red", cylinder(0.06, 0.06, 0.4, 8), X().rz(PI / 2).t(0, 0.45, 0));
  n.put("chrome", cylinder(0.05, 0.05, 0.06, 8), X().rx(PI / 2).t(0, 0.42, 0.14));
  for (const s of [-1, 1]) n.put("metal_dark", cylinder(0.068, 0.068, 0.04, 8), X().rz(PI / 2).t(s * 0.2, 0.45, 0));   // outlet caps
  n.put("metal_dark", cylinder(0.028, 0.028, 0.05, 5), X().t(0, 0.77, 0));                                      // bonnet nut
  for (let k = 0; k < 6; k++) { const a = k / 6 * PI * 2; n.put("metal_dark", cylinder(0.012, 0.012, 0.025, 6), X().t(Math.cos(a) * 0.145, 0.09, Math.sin(a) * 0.145)); }
  n.extras = { kind: "prop", mass: 2, size: [0.4, 0.8, 0.35], name: "hydrant", spray: true };
  return n;
}
function bench() {
  const n = new Node("bench");
  for (let k = 0; k < 4; k++) n.put("wood", box(1.8, 0.04, 0.11), X().t(0, 0.46, -0.18 + k * 0.12));
  for (let k = 0; k < 3; k++) n.put("wood", box(1.8, 0.1, 0.035), X().rx(-0.25).t(0, 0.68 + k * 0.13, -0.28 + k * 0.03));
  for (const s of [-1, 1]) {
    n.put("metal_dark", box(0.06, 0.46, 0.06), X().t(s * 0.75, 0.23, 0.15));
    n.put("metal_dark", box(0.06, 0.9, 0.06), X().rx(-0.2).t(s * 0.75, 0.45, -0.25));
    n.put("metal_dark", box(0.06, 0.04, 0.5), X().t(s * 0.75, 0.42, -0.02));                  // seat rail under the slats
  }
  n.extras = { kind: "prop", mass: 2, size: [1.9, 1.0, 0.6], name: "bench" };
  return n;
}
function trash_can() {
  const n = new Node("trash_can");
  n.put("metal_dark", lathe([[0.26, 0], [0.28, 0.9], [0.3, 0.92], [0.3, 0.98], [0.001, 1.0]], 14));
  n.put("plastic_black", torus(0.29, 0.02, 14, 4), X().t(0, 0.45, 0));
  n.extras = { kind: "prop", mass: 1, size: [0.6, 1.0, 0.6], name: "trash can" };
  return n;
}
function newspaper_box() {
  const n = new Node("newspaper_box");
  n.put("sign_blue", roundBox(0.5, 0.9, 0.45, 0.04, 1), X().t(0, 0.75, 0));
  // framed window with a newspaper behind it, coin box, legs on a foot plate
  n.put("metal_dark", roundBox(0.4, 0.27, 0.02, 0.01, 1), X().t(0, 0.95, 0.228));
  n.put("sign_white", box(0.32, 0.19, 0.01), X().t(0, 0.95, 0.236));
  for (let k = 0; k < 3; k++) n.put("plastic_black", box(0.26 - k * 0.06, 0.012, 0.004), X().t(-0.01, 1.01 - k * 0.045, 0.242));
  n.put("glass", box(0.34, 0.21, 0.006), X().t(0, 0.95, 0.246));
  n.put("metal_dark", roundBox(0.16, 0.12, 0.08, 0.02, 1), X().t(0.12, 1.25, 0.12));
  n.put("metal_dark", roundBox(0.42, 0.05, 0.02, 0.01, 1), X().t(0, 0.7, 0.231));
  for (const s of [-1, 1]) n.put("metal_dark", box(0.04, 0.3, 0.04), X().t(s * 0.2, 0.15, 0));
  n.put("metal_dark", box(0.5, 0.02, 0.36), X().t(0, 0.01, 0));
  n.extras = { kind: "prop", mass: 1, size: [0.5, 1.2, 0.45], name: "newspaper box" };
  return n;
}
function parking_meter() {
  const n = new Node("parking_meter");
  pole(n, 1.1, 0.035, "metal");
  n.put("metal_dark", roundBox(0.2, 0.32, 0.16, 0.05, 1), X().t(0, 1.25, 0));
  n.put("emit_green", box(0.12, 0.06, 0.01), X().t(0, 1.3, 0.081));
  n.extras = { kind: "prop", mass: 1, size: [0.25, 1.45, 0.2], name: "parking meter" };
  return n;
}
function mailbox() {
  const n = new Node("mailbox");
  n.put("sign_blue", roundBox(0.55, 0.9, 0.5, 0.05, 1), X().t(0, 0.65, 0));
  n.put("sign_blue", cylinder(0.27, 0.27, 0.5, 12, { caps: true }), X().rx(PI / 2).t(0, 1.1, 0));
  for (const s of [-1, 1]) n.put("metal_dark", box(0.05, 0.2, 0.45), X().t(s * 0.22, 0.1, 0));
  n.extras = { kind: "prop", mass: 2, size: [0.55, 1.4, 0.5], name: "mailbox" };
  return n;
}
function cone() {
  const n = new Node("cone");
  n.put("stripe_orange", cylinder(0.04, 0.17, 0.7, 12), X().t(0, 0.37, 0));
  // reflective bands lying on the cone (its radius at y is 0.17 - 0.13 (y - 0.02) / 0.7)
  const cr = y => 0.17 - 0.13 * (y - 0.02) / 0.7 + 0.003;
  n.put("sign_white", cylinder(cr(0.48), cr(0.36), 0.12, 16, { caps: false }), X().t(0, 0.42, 0));
  n.put("sign_white", cylinder(cr(0.27), cr(0.22), 0.05, 16, { caps: false }), X().t(0, 0.245, 0));
  n.put("plastic_black", box(0.42, 0.03, 0.42), X().t(0, 0.015, 0));
  n.extras = { kind: "prop", mass: 0.3, size: [0.42, 0.72, 0.42], name: "cone" };
  return n;
}
function barrier() {
  // police sawhorse with a blinking amber lamp
  const n = new Node("barrier");
  for (let k = 0; k < 2; k++) {
    const y = 0.55 + k * 0.38;
    n.put("sign_white", box(2.4, 0.22, 0.04), X().t(0, y, 0.05));
    for (let j = 0; j < 6; j++) n.put("stripe_orange", box(0.2, 0.22, 0.045), X().rz(0.6).t(-1.0 + j * 0.4, y, 0.055));
  }
  for (const s of [-1, 1]) {
    n.put("metal", box(0.06, 1.15, 0.06), X().rx(0.3).t(s * 1.05, 0.55, 0.12));
    n.put("metal", box(0.06, 1.15, 0.06), X().rx(-0.3).t(s * 1.05, 0.55, -0.12));
  }
  n.put("plastic_black", cylinder(0.08, 0.09, 0.08, 10), X().t(-1.05, 1.18, 0.05));
  n.put("signal_amber", lathe([[0.001, 0.14], [0.06, 0.12], [0.075, 0.04], [0.075, 0]], 10), X().t(-1.05, 1.21, 0.05));
  n.extras = { kind: "prop", mass: 2, size: [2.5, 1.3, 0.6], name: "barrier", roadblock: true };
  return n;
}
function jersey() {
  const n = new Node("jersey");
  n.put("concrete", extrude([[0.3, 0], [0.3, 0.08], [0.12, 0.3], [0.08, 0.81], [-0.08, 0.81], [-0.12, 0.3], [-0.3, 0.08], [-0.3, 0]], 3.0), X().ry(PI / 2));
  n.put("stripe_orange", box(0.01, 0.12, 2.9), X().ry(PI / 2).t(0, 0.6, 0.105));
  n.extras = { kind: "prop", mass: 8, size: [3.0, 0.81, 0.6], name: "concrete barrier", roadblock: true };
  return n;
}
function spike_strip() {
  const n = new Node("spike_strip");
  n.put("metal_dark", box(4.0, 0.04, 0.3), X().t(0, 0.02, 0));
  for (let k = 0; k < 20; k++) n.put("chrome", cylinder(0.001, 0.025, 0.09, 4), X().t(-1.9 + k * 0.2, 0.08, (k % 2) * 0.1 - 0.05));
  n.extras = { kind: "prop", mass: 0.5, size: [4, 0.1, 0.3], name: "spike strip", roadblock: true };
  return n;
}
function bollard() {
  const n = new Node("bollard");
  n.put("metal_dark", lathe([[0.11, 0], [0.11, 0.85], [0.08, 0.95], [0.001, 0.98]], 12));
  n.put("emit_amber", torus(0.112, 0.012, 12, 3), X().t(0, 0.8, 0));
  n.extras = { kind: "prop", mass: 3, size: [0.25, 1.0, 0.25], name: "bollard" };
  return n;
}
function bus_stop() {
  const n = new Node("bus_stop");
  n.put("metal_dark", box(3.6, 0.08, 1.6), X().t(0, 2.5, 0));
  for (const x of [-1.75, 1.75]) n.put("metal_dark", box(0.08, 2.5, 0.08), X().t(x, 1.25, -0.7));
  n.put("glass", box(3.4, 2.2, 0.03), X().t(0, 1.3, -0.72));
  n.put("emit_cyan", box(1.2, 1.8, 0.04), X().t(1.0, 1.35, -0.7));                               // ad panel
  n.put("emit_white", box(3.3, 0.03, 0.05), X().t(0, 2.45, 0.6));
  for (let k = 0; k < 4; k++) n.put("wood", box(2.0, 0.04, 0.1), X().t(-0.4, 0.5, -0.5 + k * 0.11));
  for (const x of [-1.25, 0.45]) {
    n.put("metal_dark", box(0.05, 0.04, 0.5), X().t(x, 0.46, -0.42));                          // seat brackets
    n.put("metal_dark", box(0.05, 0.46, 0.05), X().t(x, 0.23, -0.25));
  }
  n.extras = { kind: "prop", mass: 6, size: [3.6, 2.6, 1.6], name: "bus stop" };
  return n;
}
function vending() {
  const n = new Node("vending");
  n.put("paint_white", roundBox(1.0, 1.9, 0.75, 0.04, 1), X().t(0, 0.95, 0));
  n.put("emit_magenta", box(0.62, 1.15, 0.02), X().t(-0.13, 1.15, 0.38));
  n.put("emit_white", box(0.18, 0.5, 0.02), X().t(0.36, 1.35, 0.38));
  n.put("plastic_black", box(0.6, 0.18, 0.04), X().t(-0.13, 0.35, 0.38));
  n.extras = { kind: "prop", mass: 5, size: [1.0, 1.9, 0.75], name: "vending machine" };
  return n;
}
function street_sign() {
  const n = new Node("street_sign");
  pole(n, 3.0, 0.03, "metal");
  n.put("sign_green", box(0.9, 0.18, 0.02), X().t(0.4, 2.9, 0));
  n.put("sign_green", box(0.02, 0.18, 0.9), X().t(0, 2.68, 0.4));
  n.put("sign_white", box(0.82, 0.02, 0.025), X().t(0.4, 2.9, 0));
  n.extras = { kind: "prop", mass: 1, size: [0.9, 3.1, 0.9], name: "street sign" };
  return n;
}
function planter_tree() {
  const n = new Node("planter_tree");
  n.put("concrete", box(1.2, 0.5, 1.2), X().t(0, 0.25, 0));
  n.put("asphalt", box(1.05, 0.02, 1.05), X().t(0, 0.5, 0));
  n.put("wood", cylinder(0.06, 0.1, 2.4, 7), X().t(0, 1.6, 0));
  // sparse, slightly bare crown -- the city feels left behind
  const crown = [[0, 3.1, 0, 0.75], [0.45, 2.75, 0.2, 0.5], [-0.4, 2.8, -0.15, 0.55], [0.1, 3.5, -0.2, 0.45]];
  for (const [x, y, z, r] of crown) n.put("sign_green", lathe([[0.001, -r], [r * 0.7, -r * 0.6], [r, 0], [r * 0.7, r * 0.6], [0.001, r]], 7, { flat: true }), X().t(x, y, z));
  n.extras = { kind: "prop", mass: 6, size: [1.2, 4.0, 1.2], name: "tree", static: true };
  return n;
}
function phone_booth() {
  const n = new Node("phone_booth");
  n.put("metal_dark", box(1.0, 0.1, 1.0), X().t(0, 2.35, 0));
  n.put("metal_dark", box(1.0, 0.06, 1.0), X().t(0, 0.03, 0));
  for (const [x, z] of [[-0.47, -0.47], [0.47, -0.47], [-0.47, 0.47], [0.47, 0.47]]) n.put("metal_dark", box(0.06, 2.3, 0.06), X().t(x, 1.18, z));
  n.put("glass", box(0.9, 2.1, 0.02), X().t(0, 1.2, -0.47));
  n.put("emit_cyan", box(0.9, 0.12, 0.02), X().t(0, 2.32, 0.51));
  n.put("plastic_black", box(0.3, 0.45, 0.15), X().t(0, 1.4, -0.38));
  n.extras = { kind: "prop", mass: 5, size: [1, 2.4, 1], name: "phone booth" };
  return n;
}
function ramp() {
  /* A triangular wedge, usable from either end. Length along Z, width
     along X. The game uses the same numbers for its height field. */
  const n = new Node("ramp");
  const L = 11, H = 2.1, W = 6;
  n.put("concrete", extrude([[-L / 2, 0], [0, H], [L / 2, 0]], W), X().ry(PI / 2));
  // hazard chevrons up both faces, so it reads at night from either side
  const slope = Math.atan2(H, L / 2), run = Math.hypot(L / 2, H);
  for (const s of [-1, 1]) {
    for (let k = 0; k < 4; k++) {
      const t = (k + 0.6) / 4.6, z = s * (L / 2) * (1 - t), y = H * t;
      n.put("sign_yellow", box(W * 0.92, 0.02, 0.22), X().rx(s * slope).t(0, y + 0.02, z));
    }
    n.put("stripe_orange", box(0.12, 0.02, run * 0.96), X().rx(s * slope).t(W / 2 - 0.15, H / 2 + 0.02, s * L / 4));
    n.put("stripe_orange", box(0.12, 0.02, run * 0.96), X().rx(s * slope).t(-W / 2 + 0.15, H / 2 + 0.02, s * L / 4));
  }
  n.extras = { kind: "ramp", length: L, height: H, width: W };
  return n;
}
// ── rooftop clutter ──────────────────────────────────────────────────────────
function ac_unit() {
  const n = new Node("ac_unit");
  n.put("metal", roundBox(1.6, 1.0, 1.2, 0.04, 1), X().t(0, 0.5, 0));
  n.put("metal_dark", cylinder(0.42, 0.42, 0.04, 14), X().t(0, 1.01, 0));
  for (let k = 0; k < 6; k++) n.put("metal_dark", box(1.4, 0.03, 0.02), X().t(0, 0.2 + k * 0.12, 0.605));
  n.extras = { kind: "roof" };
  return n;
}
function water_tank() {
  const n = new Node("water_tank");
  for (const [x, z] of [[-0.9, -0.9], [0.9, -0.9], [-0.9, 0.9], [0.9, 0.9]]) n.put("metal_dark", box(0.12, 2.0, 0.12), X().t(x, 1.0, z));
  n.put("wood", cylinder(1.3, 1.3, 2.4, 14), X().t(0, 3.2, 0));
  n.put("metal_dark", lathe([[1.35, 0], [1.0, 0.5], [0.001, 0.9]], 14), X().t(0, 4.38, 0));
  for (const y of [2.4, 3.2, 4.0]) n.put("metal_dark", torus(1.31, 0.03, 18, 3), X().t(0, y, 0));
  n.extras = { kind: "roof" };
  return n;
}
function antenna() {
  const n = new Node("antenna");
  n.put("metal", cylinder(0.04, 0.08, 8, 6), X().t(0, 4, 0));
  for (let k = 0; k < 3; k++) n.put("metal", box(1.2 - k * 0.3, 0.03, 0.03), X().t(0, 4.5 + k * 1.2, 0));
  n.put("emit_red", cylinder(0.08, 0.08, 0.12, 8), X().t(0, 8.05, 0));
  n.extras = { kind: "roof", beacon: [0, 8.05, 0] };
  return n;
}
function roof_vent() {
  const n = new Node("roof_vent");
  n.put("metal", roundBox(0.8, 0.6, 0.8, 0.04, 1), X().t(0, 0.3, 0));
  n.put("metal_dark", cylinder(0.25, 0.3, 0.5, 10), X().t(0, 0.85, 0));
  n.put("metal", cylinder(0.4, 0.4, 0.04, 10), X().t(0, 1.15, 0));
  n.extras = { kind: "roof" };
  return n;
}

const BUILDERS = {
  stop_sign, traffic_light, streetlamp, hydrant, bench, trash_can, newspaper_box, parking_meter,
  mailbox, cone, barrier, jersey, spike_strip, bollard, bus_stop, vending, street_sign, planter_tree,
  phone_booth, ramp, ac_unit, water_tank, antenna, roof_vent
};
export function buildAll() {
  const out = {};
  for (const [id, fn] of Object.entries(BUILDERS)) out[id] = fn();
  return out;
}
