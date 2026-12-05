/* Police touring motorcycle with its rider. Faces +Z.

   Proportions of a big boxer tourer: tall fairing and screen, tank,
   stepped seat, panniers and a top box. The rider sits upright with hands
   on the grips and feet on the pegs, so every limb is placed between two
   joints rather than eyeballed. */

import { Node, X, roundBox, box, cylinder, lathe, torus, loft, rrect } from "../mesh.mjs";
import { wheel, PI } from "./parts.mjs";
import { bodyKit } from "./kit.mjs";
import { endZ, plate } from "./surface.mjs";
const lerp = (a, b, t) => a + (b - a) * t;

/* A limb between two points (y, z) at lateral offset x: a rounded bar
   rotated in the YZ plane to join them. */
function limb(b, mat, x, a, c, thick, depth = thick) {
  const dy = c[0] - a[0], dz = c[1] - a[1], len = Math.hypot(dy, dz);
  const ang = Math.atan2(dz, dy);                       // rx(ang) turns +Y onto (dy, dz)
  b.put(mat, roundBox(thick, len + thick * 0.6, depth, Math.min(thick, depth) * 0.45, 2),
    X().rx(ang).t(x, (a[0] + c[0]) / 2, (a[1] + c[1]) / 2));
}

export function moto() {
  const root = new Node("moto"), b = root.child("body");
  const P = "paint_white", D = "paint_navy", C = "cloth_dark";
  const WF = 0.78, WR = -0.74, R = 0.33;                // axle z, wheel radius

  // ── fairing, nose to tank ──
  const FS = [
    { z: 0.36, pts: rrect(0.42, 0.66, 1.0, 0.1, 0.14, 3) },
    { z: 0.52, pts: rrect(0.6, 0.54, 1.08, 0.14, 0.2, 3) },
    { z: 0.78, pts: rrect(0.62, 0.56, 1.1, 0.14, 0.2, 3) },
    { z: 0.98, pts: rrect(0.42, 0.64, 1.02, 0.1, 0.16, 3) },
    { z: 1.06, pts: rrect(0.2, 0.75, 0.92, 0.06, 0.08, 3) }
  ];
  b.put(P, loft(FS));
  const K = bodyKit(b, FS);
  for (const s of [-1, 1]) {
    K.side(D, s, 0.46, 0.86, 0.72, 0.86, 0.004);                                          // navy flank panel, on the fairing
    K.side("emit_cyan", s, 0.48, 0.84, 0.69, 0.71, 0.006);
  }
  // windscreen: rises from a black foot on the fairing top, curved across,
  // raked back toward the rider
  const screen = (a, c) => {
    const u = 2 * c - 1, base = K.topAt(0.865, 0.2 * u);
    const top = [0.25 * u, 1.36 - 0.07 * u * u, 0.64];
    return [lerp(base[0], top[0], a), lerp(base[1] - 0.012, top[1], a), lerp(base[2], top[2], a)];
  };
  b.put("glass", plate(screen, 3, 14, 0.006, { sink: 0.006, bottom: true, out: () => [0, 1, 0.8] }));
  K.top("plastic_black", 0.835, 0.895, -0.215, 0.215, 0.012);                                 // screen foot
  // nose: one wrapped headlamp across the fairing front, strobes below it
  K.end("plastic_black", 1, -0.175, 0.175, 0.81, 0.915, 0.008);
  K.end("head_light", 1, -0.16, 0.16, 0.825, 0.9, 0.016);
  for (const s of [-1, 1]) {
    // strobes set into the fairing nose, low down
    b.put(s > 0 ? "lightbar_red" : "lightbar_blue", lathe([[0.001, 0.05], [0.035, 0.045], [0.045, 0.015], [0.045, -0.02]], 10),
      X().rx(PI / 2).t(s * 0.14, 0.72, endZ(FS, s * 0.14, 0.72, 1) - 0.005));
  }
  // tank, seat, tail
  b.put(P, loft([
    { z: -0.05, pts: rrect(0.3, 0.8, 0.98, 0.08, 0.1, 3) },
    { z: 0.05, pts: rrect(0.34, 0.8, 1.02, 0.08, 0.12, 3) },
    { z: 0.42, pts: rrect(0.36, 0.78, 1.04, 0.08, 0.12, 3) }
  ]));
  b.put("plastic_black", loft([
    { z: -0.72, pts: rrect(0.28, 0.92, 1.08, 0.04, 0.08, 2) },
    { z: -0.44, pts: rrect(0.3, 0.92, 1.08, 0.04, 0.08, 2) },
    { z: -0.36, pts: rrect(0.36, 0.9, 1.0, 0.04, 0.08, 2) },
    { z: 0.0, pts: rrect(0.34, 0.9, 1.01, 0.04, 0.08, 2) }
  ]));
  b.put(P, loft([
    { z: -0.96, pts: rrect(0.22, 0.8, 0.93, 0.05, 0.05, 2) },
    { z: -0.6, pts: rrect(0.3, 0.78, 0.95, 0.06, 0.06, 2) }
  ]));
  // engine: boxer cylinders out each side, block, exhaust
  b.put("metal_dark", roundBox(0.32, 0.36, 0.5, 0.06, 2), X().t(0, 0.5, 0.2));
  for (const s of [-1, 1]) {
    b.put("metal", cylinder(0.1, 0.1, 0.22, 12), X().rz(PI / 2).t(s * 0.26, 0.52, 0.32));
    b.put("metal_dark", roundBox(0.06, 0.2, 0.22, 0.03, 1), X().t(s * 0.39, 0.52, 0.32));
  }
  b.put("chrome", cylinder(0.055, 0.06, 0.72, 12), X().rx(PI / 2 - 0.1).t(0.22, 0.42, -0.5));
  b.put("metal_dark", cylinder(0.04, 0.04, 0.02, 10), X().rx(PI / 2 - 0.1).t(0.22, 0.385, -0.86));
  // frame: swingarm, forks, bars, mirrors, pegs
  b.put("metal_dark", roundBox(0.08, 0.1, 0.85, 0.03, 1), X().t(0.12, 0.36, (WR + 0.1) / 2));
  for (const s of [-1, 1]) {
    b.put("metal", cylinder(0.025, 0.03, 0.66, 8), X().rx(-0.32).t(s * 0.09, 0.62, 0.68));
    b.put("plastic_black", cylinder(0.024, 0.024, 0.12, 8), X().rz(PI / 2).t(s * 0.37, 1.07, 0.47));        // grips
    b.put("plastic_black", box(0.02, 0.2, 0.02), X().rz(-s * 0.46).t(s * 0.3, 1.16, 0.62));               // mirror stalks, out of the fairing top
    b.put(P, roundBox(0.13, 0.07, 0.05, 0.02, 1), X().t(s * 0.36, 1.26, 0.62));
    b.put("metal_dark", box(0.12, 0.025, 0.05), X().t(s * 0.22, 0.4, 0.0));                                  // footpegs
  }
  b.put("metal_dark", cylinder(0.018, 0.018, 0.64, 8), X().rz(PI / 2).t(0, 1.07, 0.47));                     // bar
  // front mudguard following the tyre
  const guard = [];
  for (let k = 0; k <= 7; k++) {
    const a = -0.55 + k / 7 * 1.75, y = R + Math.cos(a) * (R + 0.04);
    guard.push({ z: WF + Math.sin(a) * (R + 0.04), pts: rrect(0.15, y, y + 0.035, 0.015, 0.06, 2) });
  }
  b.put(P, loft(guard.sort((p, q) => p.z - q.z)));
  // panniers, top box, rear strobes on a short mast
  for (const s of [-1, 1]) {
    b.put(P, roundBox(0.24, 0.36, 0.56, 0.07, 2), X().t(s * 0.32, 0.64, -0.5));
    b.put(D, box(0.01, 0.07, 0.5), X().t(s * 0.445, 0.7, -0.5));
    b.put("emit_cyan", box(0.012, 0.018, 0.5), X().t(s * 0.448, 0.61, -0.5));
  }
  b.put(P, roundBox(0.42, 0.3, 0.36, 0.08, 2), X().t(0, 1.12, -0.86));
  b.put("tail_light", roundBox(0.3, 0.05, 0.02, 0.015, 1), X().t(0, 1.08, -1.045));
  b.put("tail_light", roundBox(0.14, 0.04, 0.02, 0.01, 1), X().t(0, 0.86, -0.965));
  b.put("plastic_black", cylinder(0.015, 0.015, 0.36, 6), X().t(0, 1.44, -0.98));
  b.put("lightbar_red", lathe([[0.001, 0.09], [0.04, 0.08], [0.05, 0.03], [0.05, 0]], 10), X().t(0.075, 1.6, -0.98));
  b.put("lightbar_blue", lathe([[0.001, 0.09], [0.04, 0.08], [0.05, 0.03], [0.05, 0]], 10), X().t(-0.075, 1.6, -0.98));

  // ── rider ──
  // hips on the seat, torso leaning a touch toward the bars
  const hip = [1.02, -0.16], chest = [1.56, -0.04];
  b.put(C, roundBox(0.4, 0.24, 0.32, 0.1, 2), X().t(0, hip[0] + 0.06, hip[1]));
  limb(b, C, 0, [hip[0] + 0.08, hip[1]], chest, 0.44, 0.27);
  limb(b, "sign_yellow", 0, [1.3, -0.105], [1.42, -0.078], 0.455, 0.282);                                    // hi-vis band
  for (const s of [-1, 1]) {
    const sh = [1.56, -0.03], el = [1.3, 0.19], gr = [1.07, 0.47];
    limb(b, C, s * 0.27, sh, el, 0.135);
    limb(b, C, s * 0.32, el, [gr[0] + 0.02, gr[1] - 0.04], 0.12);
    b.put("plastic_black", roundBox(0.09, 0.08, 0.1, 0.03, 1), X().t(s * 0.36, gr[0] + 0.02, gr[1] - 0.02));  // glove
    const hp = [1.02, -0.12], kn = [1.0, 0.27], an = [0.5, 0.04];
    limb(b, C, s * 0.19, hp, kn, 0.15);                                                                       // thigh along the tank
    limb(b, C, s * 0.22, kn, an, 0.13);                                                                       // shin to the peg
    b.put("plastic_black", roundBox(0.12, 0.11, 0.26, 0.04, 2), X().t(s * 0.22, 0.46, 0.06));                // boot
  }
  b.put(C, cylinder(0.06, 0.07, 0.12, 10), X().t(0, 1.7, -0.02));                                           // neck
  const HY = 1.86, HZ = 0.0;
  b.put(P, lathe([[0.001, 0.15], [0.08, 0.14], [0.13, 0.1], [0.155, 0.03], [0.155, -0.04], [0.14, -0.1], [0.1, -0.13], [0.001, -0.13]], 16),
    X().t(0, HY, HZ));                                                                                         // helmet
  b.put("glass", torus(0.15, 0.03, 12, 6, 2.0, PI / 2 - 1.0), X().s(1, 1.5, 1).t(0, HY - 0.005, HZ));      // wrap visor
  b.put(D, torus(0.157, 0.01, 18, 4), X().t(0, HY - 0.08, HZ));                                              // helmet stripe

  wheel(root, "wheel_0C", 0, R, WF, R, 0.13, { spokes: 5, rim: "metal_dark", lite: true });
  wheel(root, "wheel_1C", 0, R, WR, R, 0.17, { spokes: 5, rim: "metal_dark", lite: true });
  root.extras = { kind: "moto", length: 2.2, width: 0.9, height: 2.02, wheelRadius: R };
  return root;
}
