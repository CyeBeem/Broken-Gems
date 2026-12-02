/* The player's car: an original late-80s wedge coupe -- low pointed nose,
   pop-up headlights, black pillars, full-width tail lamps, ducktail.
   Faces +Z. Wheels, pop-ups and the rocket nozzle are separate nodes. */

import { Node, X, roundBox, box, cylinder, lathe, torus, loft, rrect, extrude } from "../mesh.mjs";
import { wheel, lowerBody, archLiners, greenhouse, mirrors, PI } from "./parts.mjs";

export function build() {
  const root = new Node("player");
  const body = root.child("body");
  const P = "paint_red";
  const WY = 0.31, AR = 0.37, FA = 1.22, RA = -1.18;
  const SLOPE = 0.16;                    // the bonnet falls this much (radians) toward the nose

  // ── lower body: wedge nose, flat flanks, square tail ─────────────────────
  body.put(P, lowerBody({
    axles: [FA, RA], wheelY: WY, archR: AR,
    stations: [
      // z      width  yBot  yTop  rB    rT    inset
      [2.13,   1.46,  0.33, 0.50, 0.05, 0.06, 0.04],
      [2.07,   1.60,  0.26, 0.58, 0.06, 0.09, 0.03],
      [1.92,   1.68,  0.23, 0.63, 0.06, 0.11, 0.02],
      [1.55,   1.70,  0.22, 0.69, 0.06, 0.12, 0.02],
      [1.00,   1.71,  0.22, 0.76, 0.06, 0.12, 0.02],
      [0.55,   1.71,  0.22, 0.81, 0.06, 0.12, 0.03],
      [0.00,   1.71,  0.22, 0.83, 0.06, 0.12, 0.03],
      [-0.90,  1.71,  0.22, 0.85, 0.06, 0.12, 0.03],
      [-1.60,  1.70,  0.22, 0.87, 0.06, 0.11, 0.03],
      [-1.98,  1.67,  0.25, 0.88, 0.06, 0.08, 0.02],
      [-2.12,  1.60,  0.30, 0.86, 0.05, 0.05, 0.02]
    ]
  }));
  archLiners(body, [FA, RA], WY, AR, 1.7);

  // ── greenhouse: steep screen, short roof, long fastback hatch ────────────
  body.put("glass", greenhouse([
    [0.60, 1.50, 1.44, 0.80, 0.84],
    [0.30, 1.48, 1.30, 0.82, 1.06],
    [0.02, 1.46, 1.20, 0.83, 1.19],
    [-0.30, 1.46, 1.19, 0.84, 1.21],
    [-0.75, 1.46, 1.19, 0.85, 1.20],
    [-1.15, 1.48, 1.22, 0.86, 1.08],
    [-1.55, 1.52, 1.34, 0.87, 0.93],
    [-1.70, 1.54, 1.44, 0.87, 0.88]
  ], 0.1));
  // painted roof skin over the glass
  body.put(P, greenhouse([
    [0.06, 1.23, 1.18, 1.165, 1.196],
    [-0.30, 1.22, 1.2, 1.192, 1.216],
    [-0.75, 1.22, 1.2, 1.182, 1.206],
    [-0.95, 1.24, 1.21, 1.13, 1.16]
  ], 0.09));
  // black pillars and window frames
  for (const s of [-1, 1]) {
    const a = loft([
      { z: 0.58, pts: [[s * 0.745, 0.83], [s * 0.70, 0.83], [s * 0.70, 0.86], [s * 0.745, 0.86]] },
      { z: 0.02, pts: [[s * 0.62, 1.18], [s * 0.57, 1.18], [s * 0.57, 1.21], [s * 0.62, 1.21]] }
    ]);
    body.put("plastic_black", a);
    body.put("plastic_black", box(0.03, 0.36, 0.08), X().rz(s * 0.12).t(s * 0.69, 1.02, -0.62));
    body.put("plastic_black", box(0.02, 0.03, 2.1), X().t(s * 0.74, 0.86, -0.42));          // window sill
  }

  // ── nose: lip, grille slot, signals, fog lamps ───────────────────────────
  body.put("plastic_black", roundBox(1.62, 0.1, 0.26, 0.04, 2), X().t(0, 0.24, 1.98));
  body.put("plastic_black", box(1.0, 0.05, 0.04), X().t(0, 0.43, 2.115));
  for (let k = 0; k < 3; k++) body.put("metal_dark", box(0.9, 0.012, 0.02), X().t(0, 0.41 + k * 0.016, 2.125));
  for (const s of [-1, 1]) {
    body.put("signal_amber", roundBox(0.26, 0.05, 0.03, 0.012, 1), X().t(s * 0.6, 0.47, 2.1));
    body.put("head_light", cylinder(0.04, 0.04, 0.03, 14), X().rx(PI / 2).t(s * 0.52, 0.31, 2.11));
    body.put("chrome", torus(0.042, 0.008, 14, 4), X().rx(PI / 2).t(s * 0.52, 0.31, 2.11));
  }
  body.put("sign_white", box(0.36, 0.1, 0.01), X().t(0, 0.33, 2.112));                      // plate

  // ── pop-up headlights, hinged at their rear edge ─────────────────────────
  for (const s of [-1, 1]) {
    // hinge on the bonnet surface; everything in the pod is tilted to the
    // bonnet's slope so the shut cover lies flush with it
    const pop = root.child(s < 0 ? "popup_R" : "popup_L", [s * 0.53, 0.676, 1.6]);
    const tilt = X => X.rx(SLOPE);
    // one smooth body-coloured housing, low and slim: shut, its top IS the
    // bonnet; open, it rounds over at the top and runs back down into the body
    pop.put(P, loft([
      { z: -0.1, pts: rrect(0.33, -0.15, -0.02, 0.05, 0.02, 3) },
      { z: 0.0, pts: rrect(0.36, -0.16, 0.0, 0.06, 0.025, 3) },
      { z: 0.15, pts: rrect(0.37, -0.165, 0.0, 0.065, 0.04, 3) },
      { z: 0.2, pts: rrect(0.35, -0.155, -0.006, 0.06, 0.05, 3) },
      { z: 0.235, pts: rrect(0.3, -0.13, -0.022, 0.05, 0.05, 3) }
    ]), tilt(X()));
    // the lamp face: a shallow black bezel with twin round lamps in chrome cups
    pop.put("plastic_black", roundBox(0.33, 0.006, 0.17, 0.05, 2), tilt(X().t(0, -0.163, 0.095)));
    for (const lx of [-0.085, 0.085]) {
      pop.put("chrome", lathe([[0.07, 0.0], [0.064, -0.006], [0.036, -0.004], [0.018, 0.0]], 18), tilt(X().t(lx, -0.167, 0.095)));
      pop.put("head_light", cylinder(0.056, 0.056, 0.008, 18), tilt(X().t(lx, -0.171, 0.095)));
    }
  }
  // shut lines around the pop-up covers
  // bonnet vents, a front intake, and the crease along the flanks
  for (const s of [-1, 1]) {
    body.put("plastic_black", loft([
      { z: 0.95, pts: [[s * 0.16, 0.772], [s * 0.36, 0.772], [s * 0.36, 0.779], [s * 0.16, 0.779]] },
      { z: 1.22, pts: [[s * 0.22, 0.752], [s * 0.32, 0.752], [s * 0.32, 0.759], [s * 0.22, 0.759]] }
    ]));
    for (let k = 0; k < 3; k++) body.put("metal_dark", box(0.18, 0.006, 0.012), X().t(s * 0.27, 0.778 - k * 0.006, 1.0 + k * 0.07));
    body.put("plastic_black", box(0.006, 0.022, 3.1), X().t(s * 0.858, 0.68, 0.05));      // crease shadow
    body.put(P, box(0.008, 0.012, 3.1), X().t(s * 0.861, 0.692, 0.05));                    // crease highlight
    // rear-quarter louvres over the side glass
    for (let k = 0; k < 4; k++) { const y = 0.9 + k * 0.045; body.put("plastic_black", box(0.012, 0.02, 0.36), X().rz(s * 0.5).t(s * (0.738 - (y - 0.88) * 0.55), y, -1.35)); }
  }
  body.put("plastic_black", roundBox(0.9, 0.08, 0.04, 0.03, 2), X().t(0, 0.34, 2.09));      // lower intake
  for (let k = 0; k < 5; k++) body.put("metal_dark", box(0.012, 0.06, 0.02), X().t(-0.36 + k * 0.18, 0.34, 2.105));

  // ── doors, skirts, mirrors, handles ──────────────────────────────────────
  for (const s of [-1, 1]) {
    body.put("plastic_black", box(0.006, 0.5, 0.012), X().t(s * 0.856, 0.55, 0.62));          // door front seam
    body.put("plastic_black", box(0.006, 0.52, 0.012), X().t(s * 0.856, 0.55, -0.62));
    body.put("plastic_black", box(0.012, 0.03, 0.14), X().t(s * 0.858, 0.72, -0.48));          // handle
    body.put("plastic_black", roundBox(0.06, 0.1, 1.52, 0.02, 1), X().t(s * 0.835, 0.27, 0.02)); // skirt
    body.put("plastic_black", box(0.008, 0.035, 2.6), X().t(s * 0.857, 0.6, 0.15));            // rub strip
  }
  mirrors(body, 0.86, 0.92, 0.52, P);

  // ── tail: full-width lamp band, ducktail, diffuser, twin exhaust ─────────
  body.put("plastic_black", roundBox(1.56, 0.2, 0.04, 0.02, 1), X().t(0, 0.72, -2.125));
  for (let k = 0; k < 6; k++) {
    const x = -0.66 + k * 0.264;
    if (k === 2 || k === 3) continue;
    body.put("tail_light", roundBox(0.24, 0.13, 0.03, 0.01, 1), X().t(x, 0.72, -2.135));
  }
  body.put("emit_white", box(0.16, 0.06, 0.02), X().t(-0.14, 0.72, -2.135));                // reverse lamps
  body.put("emit_white", box(0.16, 0.06, 0.02), X().t(0.14, 0.72, -2.135));
  body.put("sign_white", box(0.36, 0.11, 0.01), X().t(0, 0.5, -2.135));
  body.put(P, loft([
    { z: -1.72, pts: [[0.8, 0.875], [-0.8, 0.875], [-0.8, 0.89], [0.8, 0.89]] },
    { z: -2.14, pts: [[0.79, 0.88], [-0.79, 0.88], [-0.79, 0.96], [0.79, 0.96]] }
  ]));
  body.put("plastic_black", roundBox(1.5, 0.12, 0.3, 0.04, 2), X().t(0, 0.25, -2.0));
  for (let k = -2; k <= 2; k++) body.put("plastic_black", box(0.02, 0.08, 0.26), X().t(k * 0.22, 0.2, -2.02));
  for (const s of [-1, 1]) {
    body.put("chrome", cylinder(0.045, 0.05, 0.22, 14, { caps: false }), X().rx(PI / 2).t(s * 0.42, 0.22, -2.1));
    body.put("plastic_black", cylinder(0.035, 0.035, 0.01, 12), X().rx(PI / 2).t(s * 0.42, 0.22, -2.2));
  }

  // ── cabin hint through the glass ─────────────────────────────────────────
  for (const s of [-1, 1]) {
    body.put("interior", roundBox(0.5, 0.5, 0.12, 0.05, 2), X().rx(-0.18).t(s * 0.36, 0.86, -0.42));
    body.put("interior", roundBox(0.5, 0.12, 0.5, 0.04, 2), X().t(s * 0.36, 0.55, -0.15));
  }
  body.put("interior", roundBox(1.4, 0.18, 0.3, 0.06, 2), X().t(0, 0.8, 0.45));
  body.put("plastic_black", torus(0.17, 0.018, 16, 5), X().rx(PI / 2 - 0.35).t(0.36, 0.88, 0.2));

  // ── wheels: 4x4 lace spokes ──────────────────────────────────────────────
  for (const [nm, x, z] of [["wheel_FL", 0.72, FA], ["wheel_FR", -0.72, FA], ["wheel_RL", 0.72, RA], ["wheel_RR", -0.72, RA]]) {
    wheel(root, nm, x, WY, z, 0.31, 0.21, { spokes: 8, rim: "chrome" });
  }

  // ── rocket nozzle under the floor, hidden until used ─────────────────────
  const rk = root.child("rocket", [0, 0.2, -0.2]);
  rk.put("metal_dark", lathe([[0.22, 0.02], [0.2, -0.06], [0.14, -0.12], [0.12, -0.12]], 18));
  rk.put("afterburner", cylinder(0.11, 0.11, 0.01, 18), X().t(0, -0.12, 0));

  root.extras = {
    kind: "player", length: 4.26, width: 1.72, height: 1.22,
    wheelbase: FA - RA, track: 1.44, wheelRadius: 0.31,
    headlights: [[0.53, 0.75, 1.9], [-0.53, 0.75, 1.9]],
    taillights: [[0.55, 0.72, -2.15], [-0.55, 0.72, -2.15]],
    exhaust: [[0.42, 0.22, -2.2], [-0.42, 0.22, -2.2]]
  };
  return root;
}
