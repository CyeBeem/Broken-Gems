/* The player's car: an original late-80s wedge coupe -- low pointed nose,
   pop-up headlights, black pillars, louvred fastback, full-width tail lamps,
   ducktail. Faces +Z. Wheels, pop-ups and the rocket nozzle are separate
   nodes the game animates.

   Every detail is built ON the body or glass surface (./surface.mjs), read
   back from the same rings the body is lofted from, so nothing floats across
   an arch or sticks out past a curve. */

import { Node, X, roundBox, box, cylinder, lathe, torus, loft, rrect, extrude } from "../mesh.mjs";
import { wheel, lowerBodyStations, archLiners, PI } from "./parts.mjs";
import { ringAt, ringX, ringY, endZ, ringPoint, plate, rrPoly, latheSolid, beam, densify } from "./surface.mjs";

const lerp = (a, b, t) => a + (b - a) * t;

export function build() {
  const root = new Node("player");
  const body = root.child("body");
  const P = "paint_red";
  const WY = 0.31, AR = 0.37, FA = 1.22, RA = -1.18, TR = 0.31, TW = 0.21, TRACK = 1.44;

  // ── lower body: wedge nose, flat flanks, square tail ─────────────────────
  const spec = {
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
      [-1.98,  1.67,  0.25, 0.885, 0.06, 0.08, 0.02],
      [-2.06,  1.64,  0.27, 0.905, 0.06, 0.05, 0.02],
      [-2.12,  1.60,  0.30, 0.935, 0.05, 0.025, 0.02]
    ]
  };
  const BS = lowerBodyStations(spec);
  body.put(P, loft(BS));
  archLiners(body, [FA, RA], WY, AR, 1.71, { yFloor: 0.24, depth: 0.42 });

  // surface readers
  const sideAt = (z, y, s) => [ringX(ringAt(BS, z), y, s), y, z];
  const topAt = (z, x) => [x, ringY(ringAt(BS, z), x), z];
  const steps = (d, per) => Math.max(1, Math.ceil(Math.abs(d) / per));
  const onSide = (mat, s, z0, z1, y0, y1, t, o = {}) =>
    body.put(mat, plate((a, b) => sideAt(lerp(z0, z1, a), lerp(y0, y1, b), s), steps(z1 - z0, 0.08), steps(y1 - y0, 0.03), t, Object.assign({ out: () => [s, 0, 0] }, o)));
  const onTop = (mat, z0, z1, x0, x1, t, o = {}) =>
    body.put(mat, plate((a, b) => topAt(lerp(z0, z1, a), lerp(x0, x1, b)), steps(z1 - z0, 0.1), steps(x1 - x0, 0.1), t, Object.assign({ out: () => [0, 1, 0] }, o)));
  const onEnd = (mat, dir, x0, x1, y0, y1, t, o = {}) =>
    body.put(mat, plate((a, b) => { const x = lerp(x0, x1, a), y = lerp(y0, y1, b); return [x, y, endZ(BS, x, y, dir)]; },
      steps(x1 - x0, 0.06), steps(y1 - y0, 0.02), t, Object.assign({ out: () => [0, 0, dir] }, o)));
  const both = fn => { for (const s of [-1, 1]) fn(s); };

  // ── greenhouse: steep screen, short roof, long louvred fastback ──────────
  // [z, bottom width, top width, y bottom, y top]
  const GH = [
    [0.60, 1.50, 1.44, 0.80, 0.84],
    [0.30, 1.48, 1.30, 0.82, 1.06],
    [0.02, 1.46, 1.20, 0.83, 1.19],
    [-0.30, 1.46, 1.19, 0.84, 1.21],
    [-0.75, 1.46, 1.19, 0.85, 1.20],
    [-1.15, 1.48, 1.22, 0.86, 1.08],
    [-1.55, 1.52, 1.34, 0.87, 0.93],
    [-1.70, 1.54, 1.44, 0.87, 0.88]
  ];
  // the same rings greenhouse() makes: index 0 bottom (+x), 1..4 the +x roof
  // corner, 5..8 the -x corner, 9 bottom (-x)
  const rTop = 0.1, GS = GH.map(([z, wb, wt, yb, yt]) => {
    const pts = [], hb = wb / 2, ht = wt / 2, r = Math.min(rTop, (yt - yb) * 0.6);
    pts.push([hb, yb]);
    for (let k = 0; k <= 3; k++) { const a = (k / 3) * (PI / 2); pts.push([ht - r + Math.cos(a) * r, yt - r + Math.sin(a) * r]); }
    for (let k = 0; k <= 3; k++) { const a = PI / 2 + (k / 3) * (PI / 2); pts.push([-ht + r + Math.cos(a) * r, yt - r + Math.sin(a) * r]); }
    pts.push([-hb, yb]);
    return { z, pts };
  }).sort((a, b) => a.z - b.z);
  const GD = densify(GS, 0.04, 3);                    // fine copy: trims sit on it without cutting folds
  body.put("glass", loft(GD));
  const ghOut = p => [p[0], p[1] - 0.9, 0];
  const onGlass = (mat, z0, z1, u0, u1, t, o = {}) => {
    const zf = typeof z0 === "function" ? z0 : () => z0, zb = typeof z1 === "function" ? z1 : () => z1;
    body.put(mat, plate((a, b) => { const u = lerp(u0, u1, b); return ringPoint(GD, lerp(zf(b), zb(b), a), u * 3); },
      Math.max(2, steps(zb(0.5) - zf(0.5), 0.04)), Math.max(1, steps(u1 - u0, 1 / 3)), t, Object.assign({ out: ghOut, sink: 0.001 }, o)));
  };
  const mirrorU = u => 9 - u;                         // the same place on the -x side

  // roof panel in body colour, wrapping over both corners
  onGlass(P, -0.95, 0.05, 0.95, 8.05, 0.005);
  // A-pillars, cowl and window frames in black
  both(s => {
    const [u0, u1] = s > 0 ? [0.92, 3.1] : [mirrorU(3.1), mirrorU(0.92)];
    onGlass("plastic_black", 0.04, 0.6, u0, u1, 0.006);
    const [g0, g1] = s > 0 ? [0.86, 1.02] : [mirrorU(1.02), mirrorU(0.86)];
    onGlass("plastic_black", -1.24, 0.06, g0, g1, 0.007);                        // drip rail over the side glass
    const [w0, w1] = s > 0 ? [0, 0.1] : [mirrorU(0.1), 9];
    onGlass("plastic_black", -1.28, 0.58, w0, w1, 0.006);                        // window sill
    const [b0, b1] = s > 0 ? [0, 1.0] : [mirrorU(1.0), 9];
    onGlass("plastic_black", -0.66, -0.57, b0, b1, 0.006);                       // B-pillar
    // C-pillar: body colour, its front edge raked forward at the top
    onGlass(P, b => lerp(-1.3, -1.0, s > 0 ? b : 1 - b), -1.72, b0, b1, 0.005);
  });
  onGlass("plastic_black", 0.5, 0.6, 0.9, 8.1, 0.007);                          // cowl under the screen

  // louvres over the rear glass: slats held off the glass on two rails
  for (const s of [-1, 1]) { const [u0, u1] = s > 0 ? [2.5, 2.75] : [mirrorU(2.75), mirrorU(2.5)]; onGlass("plastic_black", -1.6, -0.99, u0, u1, 0.022); }
  for (let k = 0; k < 9; k++) {
    const z = -1.03 - k * 0.068;
    onGlass("plastic_black", z - 0.022, z + 0.022, 2.3, 6.7, 0.02, { sink: -0.012 });
  }

  // ── pop-up headlights ────────────────────────────────────────────────────
  // Each cover is a piece of the bonnet: hinged at its rear edge, flush when
  // shut. Open, it stands up as a low, wide pod with one lamp in a black
  // bezel. The bonnet here is a flat plane falling SLOPE toward the nose.
  const SLOPE = Math.atan((0.69 - 0.63) / (1.92 - 1.55));
  const PX = 0.5, PW = 0.38, PL = 0.185, PD = 0.12, ZH = 1.6;
  const YH = ringY(ringAt(BS, ZH), PX);
  const cosS = Math.cos(SLOPE), sinS = Math.sin(SLOPE);
  for (const s of [-1, 1]) {
    const pop = root.child(s < 0 ? "popup_R" : "popup_L", [s * PX, YH, ZH]);
    const tilt = xf => xf.rx(SLOPE);
    pop.put(P, loft([
      { z: 0.0, pts: rrect(PW, -PD, 0.003, 0.03, 0.004, 3) },
      { z: PL - 0.035, pts: rrect(PW - 0.004, -PD, 0.003, 0.032, 0.004, 3) },
      { z: PL - 0.016, pts: rrect(PW - 0.014, -PD + 0.008, 0.003, 0.028, 0.006, 3) },
      { z: PL - 0.005, pts: rrect(PW - 0.03, -PD + 0.022, 0.001, 0.022, 0.006, 3) },
      { z: PL, pts: rrect(PW - 0.05, -PD + 0.04, -0.004, 0.016, 0.004, 3) }
    ]), tilt(X()));
    // lamp face: bezel, chrome reflector, one wide lens
    const face = y => tilt(X().rx(PI / 2).t(0, y, 0.088));
    pop.put("plastic_black", extrude(rrPoly(0.33, 0.12, 0.03), 0.006), face(-PD - 0.001));
    pop.put("chrome", extrude(rrPoly(0.30, 0.098, 0.026), 0.006), face(-PD - 0.004));
    pop.put("head_light", extrude(rrPoly(0.28, 0.082, 0.022), 0.008), face(-PD - 0.008));
  }
  // the opening in the bonnet: a dark recess and a shut line round it
  for (const s of [-1, 1]) {
    const x0 = s * PX - PW / 2, x1 = s * PX + PW / 2, z0 = ZH, z1 = ZH + PL * cosS;
    onTop("interior", z0 + 0.003, z1 - 0.003, x0 + 0.003, x1 - 0.003, 0.0006, { sink: 0.003 });
    onTop("plastic_black", z0 - 0.006, z0, x0 - 0.006, x1 + 0.006, 0.0012);
    onTop("plastic_black", z1, z1 + 0.006, x0 - 0.006, x1 + 0.006, 0.0012);
    onTop("plastic_black", z0, z1, x0 - 0.006, x0, 0.0012);
    onTop("plastic_black", z0, z1, x1, x1 + 0.006, 0.0012);
  }

  // ── bonnet vents ─────────────────────────────────────────────────────────
  both(s => {
    const x0 = s > 0 ? 0.13 : -0.35, x1 = s > 0 ? 0.35 : -0.13;
    onTop("plastic_black", 0.98, 1.24, x0, x1, 0.002);
    for (let k = 0; k < 5; k++) { const z = 1.005 + k * 0.05; onTop("metal_dark", z, z + 0.022, x0 + 0.012, x1 - 0.012, 0.006); }
  });

  // ── nose: splitter, grille slot, intakes, plate, signals ─────────────────
  onEnd("plastic_black", 1, -0.72, 0.72, 0.262, 0.305, 0.022);                   // splitter lip
  onEnd("plastic_black", 1, -0.44, 0.44, 0.425, 0.468, 0.004);                   // grille slot
  for (const y of [0.437, 0.454]) onEnd("metal_dark", 1, -0.42, 0.42, y, y + 0.005, 0.008);
  both(s => {
    const [x0, x1] = s > 0 ? [0.2, 0.47] : [-0.47, -0.2];
    onEnd("plastic_black", 1, x0, x1, 0.33, 0.39, 0.004);                         // intake
    for (let k = 1; k < 4; k++) { const x = lerp(x0, x1, k / 4); onEnd("metal_dark", 1, x - 0.005, x + 0.005, 0.335, 0.385, 0.009); }
    const [a0, a1] = s > 0 ? [0.5, 0.66] : [-0.66, -0.5];
    onEnd("signal_amber", 1, a0, a1, 0.428, 0.466, 0.007);                        // indicators
  });
  onEnd("plastic_black", 1, -0.18, 0.18, 0.328, 0.402, 0.004);
  onEnd("sign_white", 1, -0.17, 0.17, 0.335, 0.395, 0.008);                       // plate

  // ── flanks: shut lines, rubbing strip, skirt, handle, markers ────────────
  both(s => {
    for (const z of [0.62, -0.62]) onSide("plastic_black", s, z - 0.003, z + 0.003, 0.29, 0.8, 0.0015);
    onSide("plastic_black", s, -0.62, 0.62, 0.288, 0.294, 0.0015);                // door bottom
    const taper = a => Math.min(1, Math.min(a, 1 - a) * 14);
    onSide("plastic_black", s, -0.8, 0.84, 0.47, 0.5, 0.009, { taper: (a) => taper(a) });   // rubbing strip, clear of both arches
    onSide("plastic_black", s, -0.8, 0.84, 0.236, 0.296, 0.014, { taper: (a) => taper(a) }); // skirt
    onSide("plastic_black", s, -0.56, -0.42, 0.7, 0.724, 0.007);                  // handle
    onSide("signal_amber", s, 1.72, 1.84, 0.52, 0.56, 0.005);                     // side markers
    onSide("tail_light", s, -1.86, -1.74, 0.53, 0.57, 0.005);
  });

  // ── mirrors on the door tops, just behind the A-pillars ──────────────────
  both(s => {
    const z = 0.47, yb = topAt(z, s * 0.79)[1];
    body.put(P, roundBox(0.03, 0.09, 0.08, 0.012, 1), X().t(s * 0.79, yb + 0.03, z));            // sail on the door top
    body.put(P, roundBox(0.11, 0.032, 0.05, 0.014, 1), X().t(s * 0.84, yb + 0.062, z - 0.01));   // arm
    body.put(P, roundBox(0.15, 0.08, 0.09, 0.022, 2), X().t(s * 0.93, yb + 0.07, z - 0.015));    // housing
    body.put("chrome", roundBox(0.118, 0.052, 0.006, 0.002, 1), X().t(s * 0.93, yb + 0.07, z - 0.0585));
  });

  // ── tail: lamp band, reverse lamps, plate, bumper, ducktail, exhausts ────
  onEnd("plastic_black", -1, -0.77, 0.77, 0.615, 0.815, 0.004);
  both(s => {
    const [x0, x1] = s > 0 ? [0.36, 0.745] : [-0.745, -0.36];
    onEnd("tail_light", -1, x0, x1, 0.632, 0.798, 0.009);
    const xm = (x0 + x1) / 2;
    onEnd("plastic_black", -1, xm - 0.004, xm + 0.004, 0.632, 0.798, 0.012);     // divider: two lamps a side
    for (const y of [0.684, 0.744]) onEnd("plastic_black", -1, x0 + 0.01, x1 - 0.01, y, y + 0.005, 0.0105);   // lens ribs
    const [r0, r1] = s > 0 ? [0.11, 0.33] : [-0.33, -0.11];
    onEnd("chrome", -1, r0, r1, 0.655, 0.775, 0.008);                             // reverse lamps (clear, unlit)
  });
  onEnd("tail_light", -1, -0.09, 0.09, 0.69, 0.74, 0.008);                         // centre reflector
  onEnd("plastic_black", -1, -0.2, 0.2, 0.43, 0.555, 0.003);
  onEnd("sign_white", -1, -0.18, 0.18, 0.44, 0.545, 0.007);
  onEnd("plastic_black", -1, -0.79, 0.79, 0.312, 0.4, 0.03);                     // bumper
  both(s => {
    const tube = latheSolid([[0.047, 0], [0.047, 0.3], [0.037, 0.3], [0.037, 0]], 18, 0.5);
    body.put("chrome", tube, X().rx(-PI / 2).t(s * 0.42, 0.272, -1.9));
    body.put("plastic_black", cylinder(0.037, 0.037, 0.01, 14), X().rx(PI / 2).t(s * 0.42, 0.272, -2.17));
  });

  // ── cabin seen through the glass ─────────────────────────────────────────
  both(s => {
    body.put("interior", roundBox(0.5, 0.5, 0.12, 0.05, 2), X().rx(-0.18).t(s * 0.36, 0.86, -0.42));
    body.put("interior", roundBox(0.5, 0.12, 0.5, 0.04, 2), X().t(s * 0.36, 0.55, -0.15));
  });
  body.put("interior", roundBox(1.36, 0.16, 0.3, 0.06, 2), X().t(0, 0.8, 0.42));
  body.put("plastic_black", torus(0.17, 0.018, 16, 5), X().rx(PI / 2 - 0.35).t(0.36, 0.9, 0.22));
  body.put("plastic_black", box(0.04, 0.04, 0.2), X().rx(-0.35).t(0.36, 0.86, 0.32));     // column

  // ── wheels ───────────────────────────────────────────────────────────────
  for (const [nm, s, z] of [["wheel_FL", 1, FA], ["wheel_FR", -1, FA], ["wheel_RL", 1, RA], ["wheel_RR", -1, RA]]) {
    wheel(root, nm, s * TRACK / 2, WY, z, TR, TW, { spokes: 5, rim: "chrome", caliperNode: body });
  }

  // ── rocket nozzle under the floor, hidden until used ─────────────────────
  const rk = root.child("rocket", [0, 0.2, -0.2]);
  rk.put("metal_dark", lathe([[0.22, 0.02], [0.2, -0.06], [0.14, -0.12], [0.12, -0.12]], 18));
  rk.put("afterburner", cylinder(0.12, 0.12, 0.01, 18), X().t(0, -0.12, 0));

  root.extras = {
    kind: "player", length: 4.26, width: 1.72, height: 1.22,
    wheelbase: FA - RA, track: TRACK, wheelRadius: TR,
    headlights: [[PX, 0.76, 1.74], [-PX, 0.76, 1.74]],
    taillights: [[0.55, 0.72, -2.15], [-0.55, 0.72, -2.15]],
    exhaust: [[0.42, 0.272, -2.2], [-0.42, 0.272, -2.2]]
  };
  return root;
}
