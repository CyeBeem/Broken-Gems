/* The city.

   An endless grid of blocks, generated from a seed one block at a time and
   streamed in around the player. Drawing is built so the frame cost hardly
   depends on how much city there is:

     ground     one plane; roads, markings, crosswalks, curbs, lamp pools,
                wet reflections, headlights and police light are all worked
                out per pixel from world position -- no decals.
     buildings  one InstancedMesh of boxes; windows, storefronts and neon
                trim come from the shader.
     props      one InstancedMesh per prop type (merged models).
     signs      one InstancedMesh for every neon sign and billboard.

   The same generator answers physics questions: building walls, ramp
   heights, which props are where. */

import * as THREE from "three";
import { CITY } from "./config.js";
import { hash2, rng, clamp } from "./util.js";
import { vaMaterial, U, withoutPointLights } from "./materials.js";
import { propGeometry } from "./assets.js";

const P = CITY.PITCH, R = CITY.ROAD, E = CITY.BLOCK_EDGE, S = P - 2 * E;
const LAMP_OFF = R + 1.0;          // lamp base, from the road centre line
const LAMP_HEAD = R + 1.0 - 1.35;  // where its light lands

const PROP_TYPES = ["streetlamp", "traffic_light", "stop_sign", "hydrant", "bench", "trash_can", "newspaper_box",
  "parking_meter", "mailbox", "bollard", "bus_stop", "vending", "street_sign", "planter_tree", "phone_booth",
  "cone", "barrier", "jersey", "spike_strip", "ramp", "ac_unit", "water_tank", "antenna", "roof_vent"];
// props that only need drawing close up
const NEAR_ONLY = new Set(["hydrant", "parking_meter", "trash_can", "newspaper_box", "mailbox", "bollard", "bench", "cone", "street_sign"]);
// how hard each is to hit (collision radius, metres)
const PROP_R = { streetlamp: 0.35, traffic_light: 0.4, stop_sign: 0.25, hydrant: 0.3, bench: 0.9, trash_can: 0.35,
  newspaper_box: 0.35, parking_meter: 0.2, mailbox: 0.35, bollard: 0.2, bus_stop: 1.6, vending: 0.6, street_sign: 0.2,
  planter_tree: 0.7, phone_booth: 0.6, cone: 0.3, barrier: 1.2, jersey: 2.3, spike_strip: 0 };

export class City {
  constructor(scene, seed, quality) {
    this.scene = scene; this.seed = seed; this.q = quality;
    this.chunks = new Map();
    this.loadRadius = quality === "low" ? 2 : 3;
    this.center = null;
    this.visible = [];
    this.dynamic = [];        // ramps and roadblock pieces the game adds
    this.destroyed = new Set();
    this.deadLamps = [];
    this.razed = new Set();     // buildings blown up this run
    this.pools = {};
  }

  async init(renderer) {
    this.buildGround();
    this.buildBuildings();
    await this.buildProps();
    this.buildSigns();
  }

  // ── generation ────────────────────────────────────────────────────────────
  key(i, j) { return i + "," + j; }
  district(i, j) {
    // smooth noise for downtown: taller, denser, brighter
    const n = (a, b) => hash2(a, b, this.seed);
    const fx = i / 7, fz = j / 7, x0 = Math.floor(fx), z0 = Math.floor(fz), tx = fx - x0, tz = fz - z0;
    const sx = tx * tx * (3 - 2 * tx), sz = tz * tz * (3 - 2 * tz);
    const a = n(x0, z0), b = n(x0 + 1, z0), c = n(x0, z0 + 1), d = n(x0 + 1, z0 + 1);
    return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sz;
  }
  intersectionType(i, j) { return hash2(i, j, this.seed + 11) < 0.6 ? "lights" : "stop"; }

  chunk(i, j) {
    const k = this.key(i, j);
    let c = this.chunks.get(k);
    if (!c) {
      c = this.generate(i, j); this.chunks.set(k, c);
      c.buildings.forEach((b, n) => { b.id = k + "b" + n; if (this.razed.has(b.id)) b.dead = true; });
    }
    return c;
  }

  generate(i, j) {
    const r = rng((hash2(i, j, this.seed) * 4294967296) >>> 0);
    const x0 = i * P + E, z0 = j * P + E;      // block interior, S x S
    const dt = this.district(i, j);
    const c = { i, j, buildings: [], props: [], signs: [], ramps: [], plaza: false };

    // ── lots ──
    const cols = r.int(1, 3), rows = r.int(1, 3);
    const cuts = n => { const v = [0]; for (let k = 1; k < n; k++) v.push(S * (k / n) + r.range(-6, 6)); v.push(S); return v; };
    const cx = cuts(cols), cz = cuts(rows);
    for (let a = 0; a < cols; a++) for (let b = 0; b < rows; b++) {
      const lx0 = x0 + cx[a], lx1 = x0 + cx[a + 1], lz0 = z0 + cz[b], lz1 = z0 + cz[b + 1];
      if (r.chance(0.05) && !c.plaza) { c.plaza = true; this.plaza(c, r, lx0, lz0, lx1, lz1); continue; }
      // inner faces can sit back from the lot line; street faces stay on it
      const inset = (edge, outer) => edge === outer ? 0 : r.range(0.5, 2.5);
      const bx0 = lx0 + inset(lx0, x0), bx1 = lx1 - inset(lx1, x0 + S), bz0 = lz0 + inset(lz0, z0), bz1 = lz1 - inset(lz1, z0 + S);
      let h = (14 + r.range(0, 26)) * (1 + dt * dt * 3.2);
      if (r.chance(0.06 + dt * 0.12)) h = r.range(110, 190);
      h = Math.round(h / 3.4) * 3.4 + 0.6;
      const style = r.int(0, 4), b0 = { x0: bx0, z0: bz0, x1: bx1, z1: bz1, h, style, seed: r() };
      c.buildings.push(b0);
      // a slimmer tower stepped back off a podium
      if (h > 40 && r.chance(0.55)) {
        const pod = r.range(10, 20) + 0.6, ins = r.range(3, 6);
        b0.h = Math.round(pod / 3.4) * 3.4 + 0.6;
        if (bx1 - bx0 > ins * 2 + 8 && bz1 - bz0 > ins * 2 + 8)
          c.buildings.push({ x0: bx0 + ins, z0: bz0 + ins, x1: bx1 - ins, z1: bz1 - ins, h, style: r.int(0, 4), seed: r(), base: b0.h, upper: true });
      }
      this.roofClutter(c, r, c.buildings[c.buildings.length - 1]);
      this.facadeSigns(c, r, b0, dt, i, j);
    }

    // ── sidewalk furniture, on all four sides of this block ──
    for (let side = 0; side < 4; side++) this.sidewalk(c, r, side, i, j);

    // ── intersection furniture at this block's SW and NE corners ──
    this.corner(c, i, j, "SW");
    this.corner(c, i + 1, j + 1, "NE");

    // ── the odd ramp on this block's west and south road segments ──
    for (const axis of ["z", "x"]) {
      if (!r.chance(0.11)) continue;
      const lane = r.pick([-4, 0, 4]);
      const along = r.range(-22, 22);
      const ramp = axis === "z"
        ? { x: i * P + lane, z: (j + 0.5) * P + along, axis: "z", dir: r.chance(0.5) ? 1 : -1 }
        : { x: (i + 0.5) * P + along, z: j * P + lane, axis: "x", dir: r.chance(0.5) ? 1 : -1 };
      Object.assign(ramp, { L: 11, H: 2.1, W: 6, id: `${i},${j},r${axis}` });
      c.ramps.push(ramp);
    }
    return c;
  }

  plaza(c, r, x0, z0, x1, z1) {
    const n = r.int(4, 8);
    for (let k = 0; k < n; k++) {
      const t = r.pick(["planter_tree", "bench", "planter_tree", "vending", "trash_can"]);
      c.props.push({ type: t, x: r.range(x0 + 3, x1 - 3), z: r.range(z0 + 3, z1 - 3), rot: r.int(0, 3) * Math.PI / 2 });
    }
  }

  roofClutter(c, r, b) {
    const n = r.int(0, 4), w = b.x1 - b.x0, d = b.z1 - b.z0;
    for (let k = 0; k < n; k++) {
      const t = r.pick(["ac_unit", "ac_unit", "roof_vent", "water_tank", "antenna"]);
      if (t === "water_tank" && (w < 10 || d < 10)) continue;
      c.props.push({ type: t, x: b.x0 + r.range(2.5, w - 2.5), y: b.h, z: b.z0 + r.range(2.5, d - 2.5), rot: r.int(0, 3) * Math.PI / 2, roof: true });
    }
  }

  /* Neon on the street-facing walls: blade signs sticking out over the
     pavement, flat signs over shop fronts, and the odd giant billboard. */
  facadeSigns(c, r, b, dt, i, j) {
    const x0 = i * P + E, z0 = j * P + E;
    const faces = [];
    if (b.x0 <= x0 + 0.01) faces.push({ nx: -1, nz: 0, a: b.z0, bnd: b.z1, at: b.x0 });
    if (b.x1 >= x0 + S - 0.01) faces.push({ nx: 1, nz: 0, a: b.z0, bnd: b.z1, at: b.x1 });
    if (b.z0 <= z0 + 0.01) faces.push({ nx: 0, nz: -1, a: b.x0, bnd: b.x1, at: b.z0 });
    if (b.z1 >= z0 + S - 0.01) faces.push({ nx: 0, nz: 1, a: b.x0, bnd: b.x1, at: b.z1 });
    for (const f of faces) {
      const len = f.bnd - f.a;
      const n = Math.floor(len / 14 * (0.5 + dt));
      for (let k = 0; k < n; k++) {
        if (!r.chance(0.75)) continue;
        const u = f.a + r.range(3, len - 3), blade = r.chance(0.55);
        const y = blade ? r.range(5, Math.min(b.h - 4, 18)) : r.range(4.6, 6.0);
        const off = blade ? 1.3 : 0.08 + (f.layer = (f.layer || 0) + 1) * 0.05;
        const pos = f.nx ? { x: f.at + f.nx * off, z: u } : { x: u, z: f.at + f.nz * off };
        c.signs.push({ x: pos.x, y, z: pos.z, nx: f.nx, nz: f.nz, blade, w: blade ? 1.4 : r.range(3.5, 7), h: blade ? r.range(3.5, 6) : 1.5,
          art: r.int(0, 15), tint: r(), flick: r() });
      }
      // a giant screen on tall corner buildings
      if (b.h > 30 && len > 18 && r.chance(0.18 + dt * 0.3)) {
        const w = Math.min(len - 6, r.range(14, 24)), h = w * r.range(0.5, 0.62);
        const y = r.range(12, Math.min(b.h - h / 2 - 4, 40));
        const u = f.a + len / 2;
        const pos = f.nx ? { x: f.at + f.nx * 0.5, z: u } : { x: u, z: f.at + f.nz * 0.5 };
        c.signs.push({ x: pos.x, y, z: pos.z, nx: f.nx, nz: f.nz, blade: false, w, h, art: r.int(0, 15), tint: r(), flick: r(), screen: true });
      }
    }
  }

  /* side 0: south (road z = jP, along x)  1: north  2: west (road x = iP)  3: east */
  sidewalk(c, r, side, i, j) {
    const along = side < 2;                   // runs along x
    const roadAt = side === 0 ? j * P : side === 1 ? (j + 1) * P : side === 2 ? i * P : (i + 1) * P;
    const sgn = (side === 0 || side === 2) ? 1 : -1;   // which way the block is from the road
    const mid = along ? (i + 0.5) * P : (j + 0.5) * P;
    const place = (t, off) => along ? { x: mid + t, z: roadAt + sgn * off } : { x: roadAt + sgn * off, z: mid + t };
    const faceRoad = along ? (sgn > 0 ? Math.PI : 0) : (sgn > 0 ? -Math.PI / 2 : Math.PI / 2);
    // streetlamps -- the ground shader assumes exactly this pattern
    const offs = sgn > 0 ? [-36, -12, 12, 36] : [-24, 0, 24];
    for (const t of offs) {
      const p = place(t, LAMP_OFF);
      // arm (local +x) must reach out over the road
      const rot = along ? (sgn > 0 ? Math.PI / 2 : -Math.PI / 2) : (sgn > 0 ? Math.PI : 0);
      c.props.push({ type: "streetlamp", x: p.x, z: p.z, rot, lamp: true });
    }
    // everything else, in the gaps
    const slots = [-30, -18, -6, 6, 18, 30];
    for (const t of slots) {
      if (!r.chance(0.55)) continue;
      const kerb = r.chance(0.45);
      const type = kerb ? r.pick(["hydrant", "parking_meter", "parking_meter", "bollard", "street_sign"])
                        : r.pick(["bench", "trash_can", "newspaper_box", "mailbox", "vending", "phone_booth", "planter_tree", "bus_stop", "trash_can"]);
      if (type === "bus_stop" && !r.chance(0.3)) continue;
      const p = place(t + r.range(-2, 2), kerb ? R + 0.9 : E - 1.1);
      c.props.push({ type, x: p.x, z: p.z, rot: faceRoad });
    }
  }

  corner(c, ci, cj, which) {
    const type = this.intersectionType(ci, cj);
    const cx = ci * P, cz = cj * P;
    const s = which === "SW" ? 1 : -1;        // quadrant of the intersection this block owns
    const x = cx + s * (R + 1.1), z = cz + s * (R + 1.1);
    const phase = hash2(ci, cj, this.seed + 3);
    if (type === "lights") {
      // arm reaches across the road that runs along z
      c.props.push({ type: "traffic_light", x, z, rot: s > 0 ? Math.PI : 0, phase });
      c.props.push({ type: "street_sign", x: x + s * 1.0, z: z + s * 1.0, rot: 0 });
    } else {
      c.props.push({ type: "stop_sign", x: x + s * 0.4, z: z - s * 1.6, rot: s > 0 ? Math.PI : 0, stop: true });
      c.props.push({ type: "stop_sign", x: x - s * 1.6, z: z + s * 0.4, rot: s > 0 ? -Math.PI / 2 : Math.PI / 2, stop: true });
    }
  }

  // ── streaming ─────────────────────────────────────────────────────────────
  /* far = { x, z, near }: a second place to build round (what a spotter
     camera's looking at), with only `near` rings kept round the player. */
  update(px, pz, far) {
    const ci = Math.floor(px / P), cj = Math.floor(pz / P);
    const fi = far ? Math.floor(far.x / P) : 0, fj = far ? Math.floor(far.z / P) : 0;
    const k = ci + "," + cj + (far ? "|" + fi + "," + fj + "," + far.near : "");
    if (k === this.center) return false;
    this.center = k;
    const rad = far ? Math.min(far.near, this.loadRadius) : this.loadRadius;
    this.visible = [];
    const seen = new Set();
    const add = (i, j, ring) => {
      const c = this.chunk(i, j);
      if (seen.has(c)) { c.ring = Math.min(c.ring, ring); return; }
      seen.add(c); c.ring = ring; this.visible.push(c);
    };
    for (let a = -rad; a <= rad; a++) for (let b = -rad; b <= rad; b++) add(ci + a, cj + b, Math.max(Math.abs(a), Math.abs(b)));
    if (far) for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) add(fi + a, fj + b, Math.max(Math.abs(a), Math.abs(b)));
    // forget blocks far behind so memory stays flat on a long run
    if (this.chunks.size > 400) {
      for (const [key, c] of this.chunks) if ((Math.abs(c.i - ci) > rad + 4 || Math.abs(c.j - cj) > rad + 4) && !seen.has(c)) this.chunks.delete(key);
    }
    this.rebuild();
    return true;
  }

  // ── ground ────────────────────────────────────────────────────────────────
  buildGround() {
    const geo = new THREE.PlaneGeometry(1600, 1600, 1, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5, metalness: 0.0, envMapIntensity: 0.18 });
    this.groundU = {
      uCar: { value: new THREE.Vector4(0, 0, 0, 1) },          // x, z, heading, lights on
      uCops: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0)) },
      uSpots: { value: Array.from({ length: 3 }, () => new THREE.Vector4(0, 0, 0, 0)) },
      uDead: { value: Array.from({ length: 16 }, () => new THREE.Vector3(1e6, 1e6, 0)) },
      uWet: { value: 1.0 }
    };
    const GU = this.groundU;
    mat.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, GU, { uTime: U.time, uCopTime: U.copTime });
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vWorld;")
        .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;");
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", `#include <common>
          // lamp light here is analytic; the real point lights are for cars and props
          varying vec3 vWorld;
          uniform vec4 uCar; uniform vec4 uCops[8]; uniform vec4 uSpots[3]; uniform vec3 uDead[16];
          uniform float uWet; uniform float uTime; uniform float uCopTime;
          const float P = ${P.toFixed(1)}; const float R = ${R.toFixed(1)}; const float E = ${E.toFixed(1)};
          float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
          float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
          float band(float d, float w) { float aa = fwidth(d) * 1.2; return 1.0 - smoothstep(w - aa, w + aa, d); }
          bool lampDead(vec2 q) { for (int k = 0; k < 16; k++) { if (distance(q, uDead[k].xy) < 0.8) return true; } return false; }
          /* nearest lamp heads for one road family; returns light pool and a
             reflection of the lamp heads in the wet surface */
          vec3 lampFamily(vec2 w, vec2 m, float road, bool alongZ, vec3 V, float wet, float rough, out vec3 refl) {
            refl = vec3(0.0);
            vec3 acc = vec3(0.0);
            float lineCoord = alongZ ? w.x : w.y;
            float k = floor(lineCoord / P + 0.5);
            float runCoord = alongZ ? w.y : w.x;
            // lamps are laid out from the middle of each segment, not the junction
            float seg = floor(runCoord / P) + 0.5;
            float tl = runCoord - seg * P;
            for (int side = 0; side < 2; side++) {
              float sg = side == 0 ? 1.0 : -1.0;
              float t = side == 0 ? clamp(floor((tl - 12.0) / 24.0 + 0.5) * 24.0 + 12.0, -36.0, 36.0)
                                  : clamp(floor(tl / 24.0 + 0.5) * 24.0, -24.0, 24.0);
              // the block on the +side of the road owns the 12+24n pattern
              float off = ${LAMP_HEAD.toFixed(2)};
              vec2 head = alongZ ? vec2(k * P + sg * off, seg * P + t) : vec2(seg * P + t, k * P + sg * off);
              vec2 base = alongZ ? vec2(k * P + sg * ${LAMP_OFF.toFixed(1)}, seg * P + t) : vec2(seg * P + t, k * P + sg * ${LAMP_OFF.toFixed(1)});
              if (lampDead(base)) continue;
              float hue = h21(head);
              vec3 col = mix(vec3(1.0, 0.66, 0.36), vec3(0.75, 0.88, 1.0), step(0.72, hue));
              float d = distance(w, head);
              float pool = pow(max(0.0, 1.0 - d / 14.0), 2.0) * 0.95 + pow(max(0.0, 1.0 - d / 5.0), 2.0) * 0.3;
              acc += col * pool;
              // reflection: follow the mirrored view ray up to lamp height
              if (V.y < -0.02) {
                vec3 Rv = vec3(V.x, -V.y, V.z);
                float tt = ${(CITY.LAMP_HEIGHT - 0.1).toFixed(2)} / Rv.y;
                vec2 hit = w + Rv.xz * tt;
                vec2 dv = hit - head, vd = normalize(V.xz + 1e-4);
                float da = dot(dv, vd), dp = dot(dv, vec2(-vd.y, vd.x));
                float sharp = mix(1.4, 4.0, rough);
                float dr = sqrt(da * da / 7.0 + dp * dp * 1.6);
                // Fresnel: looking steeply down at the road you see the road, not the lamp
                float fres = 0.12 + 0.88 * pow(1.0 - abs(V.y), 5.0);
                refl += col * exp(-dr * dr / (sharp * sharp)) * (0.6 + 1.4 * (1.0 - rough)) * wet * fres;
              }
            }
            return acc;
          }`)
        .replace("#include <map_fragment>", `#include <map_fragment>
          vec2 w = vWorld.xz;
          vec2 m = mod(w + P * 0.5, P) - P * 0.5;   // offset from nearest road lines
          vec2 a = abs(m);
          float dmin = min(a.x, a.y);
          bool inter = a.x < E && a.y < E;
          vec3 alb; float rough = 0.6; float wetMask = 0.0;
          float n1 = vnoise(w * 0.35), n2 = vnoise(w * 2.7), n3 = vnoise(w * 0.06 + 7.0);
          if (dmin < R) {
            // asphalt
            alb = vec3(0.055, 0.057, 0.065) * (0.75 + 0.5 * n1) * (0.92 + 0.16 * n2);
            float puddle = smoothstep(0.52, 0.62, vnoise(w * 0.09 + 3.0) * 0.7 + n1 * 0.3);
            wetMask = mix(0.55, 1.0, puddle) * uWet;
            rough = mix(0.48, 0.24, wetMask);
            alb *= mix(1.0, 0.55, puddle);
            // markings on the road that runs along z (x near a line) and along x
            vec3 paint = vec3(0.0); float pm = 0.0;
            if (a.x < R && a.y > E) {
              float yel = band(abs(a.x - 0.22), 0.09);
              float dash = band(abs(a.x - 4.0), 0.09) * step(0.5, fract(w.y / 9.0));
              float stopL = band(abs(a.y - (E + 0.6)), 0.25) * step(0.3, a.x) * step(m.x * sign(m.y), 0.0);
              float zebra = step(abs(a.y - (E + 3.0)), 1.9) * step(0.45, fract(a.x / 1.1)) * step(a.x, R - 0.5);
              pm = max(max(yel, dash), max(stopL, zebra));
              paint = yel > 0.5 ? vec3(0.75, 0.55, 0.08) : vec3(0.7);
            }
            if (a.y < R && a.x > E) {
              float yel = band(abs(a.y - 0.22), 0.09);
              float dash = band(abs(a.y - 4.0), 0.09) * step(0.5, fract(w.x / 9.0));
              float stopL = band(abs(a.x - (E + 0.6)), 0.25) * step(0.3, a.y) * step(m.y * sign(m.x), 0.0);
              float zebra = step(abs(a.x - (E + 3.0)), 1.9) * step(0.45, fract(a.y / 1.1)) * step(a.y, R - 0.5);
              float p2 = max(max(yel, dash), max(stopL, zebra));
              if (p2 > pm) { pm = p2; paint = yel > 0.5 ? vec3(0.75, 0.55, 0.08) : vec3(0.7); }
            }
            pm *= 0.85 + 0.15 * n2;                // worn paint
            alb = mix(alb, paint * 0.3, pm);
            rough = mix(rough, 0.5, pm * 0.7);
            // gutter shadow along the kerb
            alb *= mix(1.0, 0.6, smoothstep(R - 0.6, R, dmin));
          } else if (dmin < E) {
            // sidewalk slabs
            vec2 g = abs(fract(w / 1.6) - 0.5);
            float joint = 1.0 - smoothstep(0.46, 0.5, max(g.x, g.y));
            alb = vec3(0.16, 0.16, 0.175) * (0.85 + 0.25 * n2) * mix(0.7, 1.0, joint);
            alb = mix(alb, vec3(0.32), band(dmin - R, 0.22));     // kerb edge
            wetMask = 0.45 * uWet * smoothstep(0.55, 0.7, n1);
            rough = mix(0.75, 0.2, wetMask);
          } else {
            alb = vec3(0.09, 0.09, 0.1) * (0.8 + 0.3 * n2);
            rough = 0.8;
          }
          vec3 V = normalize(vWorld - cameraPosition);
          vec3 r1, r2;
          vec3 lampL = lampFamily(w, m, R, true, V, wetMask, rough, r1) + lampFamily(w, m, R, false, V, wetMask, rough, r2);
          // headlights: a warm cone thrown ahead of the car
          vec2 rel = w - uCar.xy; vec2 fw = vec2(sin(uCar.z), cos(uCar.z));
          float fd = dot(rel, fw), ld = abs(dot(rel, vec2(fw.y, -fw.x)));
          float cone = smoothstep(1.0, 4.0, fd) * (1.0 - smoothstep(0.55 + fd * 0.22, 1.2 + fd * 0.3, ld)) * (1.0 / (1.0 + fd * fd * 0.0035)) * uCar.w;
          vec3 headL = vec3(1.0, 0.92, 0.78) * cone * 1.7 * (1.0 - smoothstep(30.0, 52.0, fd));
          // police light washing the road around each unit
          vec3 copL = vec3(0.0);
          for (int k = 0; k < 8; k++) {
            if (uCops[k].z < 0.5) continue;
            float d = distance(w, uCops[k].xy);
            if (d > 16.0) continue;
            float s = fract(uCopTime * 1.6 + uCops[k].w);
            float on = (s < 0.12 || (s > 0.22 && s < 0.34)) ? 1.0 : 0.0;
            float s2 = fract(uCopTime * 1.6 + uCops[k].w + 0.5);
            float on2 = (s2 < 0.12 || (s2 > 0.22 && s2 < 0.34)) ? 1.0 : 0.0;
            float fall = pow(max(0.0, 1.0 - d / 16.0), 2.0);
            copL += (vec3(1.0, 0.05, 0.1) * on + vec3(0.1, 0.25, 1.0) * on2) * fall * 2.2;
          }
          // helicopter searchlights
          vec3 spotL = vec3(0.0);
          for (int k = 0; k < 3; k++) {
            if (uSpots[k].w < 0.01) continue;
            // a hot middle that falls away to a soft rim, like a real lamp's pool
            float q = distance(w, uSpots[k].xy) / uSpots[k].z;
            float pool = (1.0 - smoothstep(0.6, 1.0, q)) * (0.45 + 0.75 * (1.0 - q * q));
            spotL += vec3(0.86, 0.93, 1.0) * pool * uSpots[k].w;
          }
          diffuseColor.rgb = alb;
          copL = copL / (1.0 + max(copL.r, max(copL.g, copL.b)) * 0.5);
          vec3 fakeLight = lampL + headL + copL + spotL;
          vec3 fakeSpec = (r1 + r2) * 0.5;
          // shop-front light spilling onto the wet pavement under the buildings
          if (dmin > R && dmin < E + 2.0) {
            float along = a.x > a.y ? w.x : w.y;
            float hsh = h21(vec2(floor(along / 9.0), floor((a.x > a.y ? w.y : w.x) / P + 0.5)));
            vec3 sc = 0.5 + 0.5 * cos(hsh * 6.2831 + vec3(0.0, 2.1, 4.2));
            float near = smoothstep(R + 1.5, E, dmin) * step(0.3, hsh);
            fakeLight += normalize(sc + 0.15) * near * 0.9;
            fakeSpec += normalize(sc + 0.15) * near * wetMask * 0.25;
          }
        `)
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = rough;")
        .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
          totalEmissiveRadiance += alb * fakeLight * 1.05 + fakeSpec;`);
      sh.fragmentShader = withoutPointLights(sh.fragmentShader);
    };
    this.ground = new THREE.Mesh(geo, mat);
    this.ground.frustumCulled = false;
    this.ground.renderOrder = -1;
    this.scene.add(this.ground);
    // a second patch of the same ground, laid under whatever a far-off
    // spotter feed is watching (the main one stays under the player)
    this.ground2 = new THREE.Mesh(geo, mat);
    this.ground2.frustumCulled = false; this.ground2.renderOrder = -1; this.ground2.visible = false;
    this.scene.add(this.ground2);
  }

  // ── buildings ─────────────────────────────────────────────────────────────
  buildBuildings() {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.translate(0, 0.5, 0);
    const cap = 1400;
    this.bData = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    geo.setAttribute("aB", this.bData);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, metalness: 0.3, envMapIntensity: 0.6 });
    this.bU = { uCops: this.groundU.uCops };
    mat.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, this.bU, { uTime: U.time, uCopTime: U.copTime });
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", `#include <common>
          attribute vec4 aB; varying vec4 vB; varying vec3 vLocal; varying vec3 vSize; varying vec3 vWN; varying vec3 vWorld;`)
        .replace("#include <worldpos_vertex>", `#include <worldpos_vertex>
          vB = aB;
          vSize = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
          vLocal = position * vSize;
          vWN = normal;
          vWorld = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz;`);
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", `#include <common>
          varying vec4 vB; varying vec3 vLocal; varying vec3 vSize; varying vec3 vWN; varying vec3 vWorld;
          uniform vec4 uCops[8]; uniform float uTime; uniform float uCopTime;
          /* well-conditioned hash: the same input gives the same answer on every pixel */
          float hb(vec3 p) { p = floor(p * 64.0 + 0.5) / 64.0; return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }`)
        .replace("#include <map_fragment>", `#include <map_fragment>
          // per-building values arrive interpolated; snap them so no pixel disagrees
          float seed = floor(vB.x * 4096.0 + 0.5) / 4096.0, style = floor(vB.y + 0.5), baseY = floor(vB.z * 100.0 + 0.5) / 100.0;
          vec3 wcol = vec3(0.0); float wmask = 0.0; vec3 fac;
          vec3 pal = vec3(0.12, 0.12, 0.14);
          if (style < 0.5) pal = vec3(0.10, 0.11, 0.14);          // concrete grid
          else if (style < 1.5) pal = vec3(0.05, 0.07, 0.10);     // glass curtain
          else if (style < 2.5) pal = vec3(0.16, 0.12, 0.11);     // brick-ish
          else if (style < 3.5) pal = vec3(0.07, 0.07, 0.08);     // dark tower
          else pal = vec3(0.13, 0.14, 0.15);
          pal *= 0.8 + 0.4 * fract(seed * 13.7);
          fac = pal;
          float rgh = style > 0.5 && style < 1.5 ? 0.12 : 0.75;
          float mtl = style > 0.5 && style < 1.5 ? 0.8 : 0.1;
          if (abs(vWN.y) < 0.5) {
            float u = abs(vWN.x) > 0.5 ? vLocal.z + vSize.z * 0.5 : vLocal.x + vSize.x * 0.5;
            float y = vLocal.y + baseY;
            float floorH = style > 2.5 ? 3.0 : 3.4;
            float bay = 2.4 + fract(seed * 7.1) * 1.4;
            float fl = floor(y / floorH), bx = floor(u / bay);
            vec2 f = vec2(fract(u / bay), fract(y / floorH));
            float wx = style > 0.5 && style < 1.5 ? 0.86 : 0.44;
            float wy = style > 0.5 && style < 1.5 ? 0.74 : 0.5;
            vec2 aa = fwidth(vec2(u / bay, y / floorH)) * 1.5;
            vec2 e = smoothstep(vec2(0.5 - wx * 0.5) - aa, vec2(0.5 - wx * 0.5) + aa, f) * (1.0 - smoothstep(vec2(0.5 + wx * 0.5, 0.5 + wy * 0.5) - aa, vec2(0.5 + wx * 0.5, 0.5 + wy * 0.5) + aa, f));
            float win = e.x * e.y * step(0.5 - wy * 0.5, f.y);
            win *= 1.0 - (1.0 - smoothstep(0.0, aa.x * 1.5 + 0.015, abs(f.x - 0.5))) * 0.85;   // centre mullion
            float h = hb(vec3(bx, fl, seed * 91.0));
            float litFrac = 0.1 + 0.2 * fract(seed * 3.3);
            float lit = step(h, litFrac) * step(1.5, y);
            // some floors are simply dark, some fully lit -- offices
            float floorRoll = hb(vec3(fl, seed * 31.0, 2.0));
            lit = floorRoll < 0.12 ? 0.0 : (floorRoll > 0.93 ? 1.0 : lit);
            vec3 warm = vec3(1.0, 0.58, 0.26), cool = vec3(0.48, 0.72, 1.0), neon = vec3(1.0, 0.25, 0.7);
            float pick = hb(vec3(bx * 1.7, fl * 0.3, seed));
            vec3 lc = pick < 0.6 ? warm : (pick < 0.92 ? cool : neon);
            float blinds = mix(1.0, 0.45, step(0.5, hb(vec3(bx, fl, 9.0))) * smoothstep(0.5, 0.2, f.y));
            wmask = win;
            // a room: lit from the ceiling, falling off toward the sill
            float room = mix(0.55, 1.0, smoothstep(0.25, 0.75, f.y));
            // only the glass glows -- not the frame and wall around it
            wcol = lc * lit * blinds * room * win * (0.3 + 0.55 * hb(vec3(fl, bx, 4.0)));
            // once a window is only a pixel or two across, fade the grid into
            // its average glow -- otherwise it shimmers as you drive
            float dist = length(vWorld - cameraPosition);
            float px = max(aa.x, aa.y);
            float far = max(smoothstep(110.0, 220.0, dist), smoothstep(0.07, 0.22, px));
            vec3 avgLit = mix(warm, cool, 0.3 + 0.3 * fract(seed * 5.3)) * litFrac * 0.55 * (0.85 + 0.3 * hb(vec3(fl, 2.0, seed * 7.0)));
            wcol = mix(wcol, avgLit, far); wmask = mix(wmask, 0.6, far);
            // floor slabs and panel joints so the wall is not a void
            float slab = 1.0 - smoothstep(0.0, 0.06, abs(f.y - 0.04)) * 0.5;
            float joint = 1.0 - (1.0 - smoothstep(0.0, aa.x + 0.01, abs(f.x - 0.0))) * 0.35;
            fac *= slab * joint * (0.85 + 0.3 * hb(vec3(bx, fl, 3.0)));
            fac = mix(fac, vec3(0.02, 0.025, 0.035), win * (1.0 - far));
            rgh = mix(rgh, 0.35, win); mtl = mix(mtl, 0.15, win);
            // shop fronts at street level
            if (baseY < 0.5 && y < 4.4) {
              float shop = step(0.35, y) * step(y, 3.8);
              vec3 sc = vec3(0.5 + 0.5 * sin(seed * 40.0 + vec3(0.0, 2.1, 4.2)));
              sc = normalize(sc + 0.15) * 1.1;
              float unit = floor(u / 9.0), uu = fract(u / 9.0);
              float roll = fract(seed * 5.7 + unit * 0.37);
              float on = step(0.3, roll);
              // the room behind the glass: mostly white light, tinted by the shop,
              // brightest under the ceiling, shelves and counters below
              vec3 room = mix(vec3(1.0, 0.86, 0.7), sc, 0.3 + 0.4 * step(0.8, roll));
              float ceil = mix(0.18, 1.0, smoothstep(1.0, 3.0, y));
              float shelf = 1.0 - 0.6 * step(0.55, fract(y * 1.9)) * step(y, 2.2) * step(0.25, abs(uu - 0.5));
              float counter = 1.0 - 0.75 * step(y, 1.1) * step(0.5, fract(roll * 13.0));
              // glazing bars, a pillar between units, a lit fascia over the window
              float bars = 0.55 + 0.45 * smoothstep(0.02, 0.08, abs(fract(u / 1.6) - 0.5) - 0.42);
              float pillar = smoothstep(0.0, 0.02, uu) * (1.0 - smoothstep(0.96, 0.98, uu));
              float fascia = smoothstep(3.2, 3.35, y) * (1.0 - smoothstep(3.7, 3.8, y));
              // pools under each ceiling light, a bright strip of the fittings themselves
              float pools = 0.55 + 0.45 * sin(u * 1.9 + roll * 20.0);
              float fittings = smoothstep(2.9, 3.0, y) * (1.0 - smoothstep(3.05, 3.12, y)) * 2.5;
              vec3 inside = room * on * 0.13 * (ceil * shelf * counter * pools + fittings) * bars * (0.6 + 0.8 * fract(roll * 7.0));
              wcol = mix(wcol, (inside + sc * fascia * on * 0.9) * pillar, shop); wmask = mix(wmask, pillar, shop);
              fac = mix(fac, vec3(0.02), shop);
              // shop glass is dirty and lit from behind: no mirror finish
              rgh = mix(rgh, 0.45, shop); mtl = mix(mtl, 0.0, shop);
              // the awning line above
              fac = mix(fac, vec3(0.03), smoothstep(3.8, 3.9, y) * (1.0 - smoothstep(4.3, 4.4, y)));
            }
            // neon crown and corner strips on some towers
            if (style > 2.5) {
              float edgeU = min(u, (abs(vWN.x) > 0.5 ? vSize.z : vSize.x) - u);
              float strip = 1.0 - smoothstep(0.1, 0.25, edgeU);
              vec3 nc = fract(seed * 17.0) < 0.5 ? vec3(0.1, 0.9, 1.0) : vec3(1.0, 0.15, 0.6);
              float crown = 1.0 - smoothstep(0.0, 0.35, abs(vLocal.y - vSize.y + 0.6));
              wcol += nc * 1.8 * max(strip * step(fract(seed * 9.0), 0.6), crown);
            }
          } else {
            fac = vec3(0.05); rgh = 0.9; mtl = 0.0;
          }
          // police light on the walls nearby
          vec3 copW = vec3(0.0);
          for (int k = 0; k < 8; k++) {
            if (uCops[k].z < 0.5) continue;
            float d = distance(vWorld.xz, uCops[k].xy);
            if (d > 22.0 || vWorld.y > 14.0) continue;
            float s = fract(uCopTime * 1.6 + uCops[k].w), s2 = fract(uCopTime * 1.6 + uCops[k].w + 0.5);
            float on = (s < 0.12 || (s > 0.22 && s < 0.34)) ? 1.0 : 0.0;
            float on2 = (s2 < 0.12 || (s2 > 0.22 && s2 < 0.34)) ? 1.0 : 0.0;
            copW += (vec3(1.0, 0.05, 0.1) * on + vec3(0.1, 0.25, 1.0) * on2) * pow(max(0.0, 1.0 - d / 22.0), 2.0) * (1.0 - vWorld.y / 14.0);
          }
          diffuseColor.rgb = fac;
          // many cops add up: soft-cap the wash so a crowd still flashes instead of saturating
          copW = copW / (1.0 + max(copW.r, max(copW.g, copW.b)) * 0.9);
          vec3 bEmit = wcol * 0.95 + copW * 0.8;`)
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = rgh;")
        .replace("#include <metalnessmap_fragment>", "float metalnessFactor = mtl;")
        .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
          totalEmissiveRadiance += bEmit;`);
      sh.fragmentShader = withoutPointLights(sh.fragmentShader);
    };
    mat.defines = { ...(mat.defines || {}), CITY_FADE: "" };
    this.buildings = new THREE.InstancedMesh(geo, mat, cap);
    this.buildings.count = 0;
    this.buildings.frustumCulled = false;
    this.scene.add(this.buildings);
  }

  // ── props ─────────────────────────────────────────────────────────────────
  async buildProps() {
    this.propMat = vaMaterial({ instanced: true });
    this.propMat.defines = { ...(this.propMat.defines || {}), CITY_FADE: "" };
    this.debrisMat = vaMaterial({});
    this.propGeo = {};
    await Promise.all(PROP_TYPES.map(async t => { this.propGeo[t] = await propGeometry(t); }));
    for (const t of PROP_TYPES) {
      const cap = t === "streetlamp" ? 900 : NEAR_ONLY.has(t) ? 260 : t === "ramp" ? 80 : 420;
      const g = this.propGeo[t].clone();
      const inst = new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2);
      g.setAttribute("aInst", inst);
      const m = new THREE.InstancedMesh(g, this.propMat, cap);
      m.count = 0; m.frustumCulled = false;
      this.scene.add(m);
      this.pools[t] = { mesh: m, inst, cap };
    }
  }

  // ── neon signs ────────────────────────────────────────────────────────────
  buildSigns() {
    this.signAtlas = makeSignAtlas();
    const geo = new THREE.PlaneGeometry(1, 1);
    const cap = 2200;
    this.sData = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    geo.setAttribute("aS", this.sData);
    const mat = new THREE.MeshBasicMaterial({ map: this.signAtlas, side: THREE.DoubleSide, fog: true });
    mat.onBeforeCompile = sh => {
      sh.uniforms.uTime = U.time;
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec4 aS; varying vec4 vS; varying vec2 vUv2;")
        .replace("#include <uv_vertex>", `#include <uv_vertex>
          vS = aS;
          /* atlas: landscape signs fill the top half of the canvas (v 0.5..1,
             4 x 4 cells), portrait signs the bottom half (v 0..0.5, 8 x 2).
             Canvas textures are flipped, so canvas rows count down from v = 1. */
          float art = aS.x; bool portrait = art >= 16.0;
          float a = mod(art, 16.0);
          if (portrait) {
            float col = mod(a, 8.0), row = floor(a / 8.0);
            vUv2 = vec2((col + uv.x) * 0.125, 0.5 - row * 0.25 - (1.0 - uv.y) * 0.25);
          } else {
            float col = mod(a, 4.0), row = floor(a / 4.0);
            vUv2 = vec2((col + uv.x) * 0.25, 1.0 - row * 0.125 - (1.0 - uv.y) * 0.125);
          }`);
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec4 vS; varying vec2 vUv2; uniform float uTime;")
        .replace("#include <map_fragment>", `
          vec4 tx = texture2D(map, vUv2);
          float flick = vS.z;
          float f = 1.0;
          if (flick > 0.86) { float t = uTime * (6.0 + flick * 9.0); f = step(0.25, fract(sin(floor(t) * 43.7 + flick * 91.0) * 917.3)) * 0.85 + 0.15; }
          float screen = vS.w;
          vec3 col = tx.rgb;
          if (screen > 0.5) {
            // giant screens: slow colour drift and scanlines
            vec3 shift = 0.5 + 0.5 * cos(uTime * 0.4 + vS.y * 6.28 + vec3(0.0, 2.0, 4.0));
            col = mix(col, col.gbr, 0.5 + 0.5 * sin(uTime * 0.3 + vS.y * 10.0)) * (0.8 + 0.4 * shift);
            col *= 0.85 + 0.15 * sin(vUv2.y * 900.0 + uTime * 30.0);
            col += 0.05 * shift;
          }
          diffuseColor.rgb = col * f * 2.6;`);
    };
    mat.defines = { ...(mat.defines || {}), CITY_FADE: "" };
    this.signs = new THREE.InstancedMesh(geo, mat, cap);
    this.signs.count = 0; this.signs.frustumCulled = false;
    this.scene.add(this.signs);
  }

  // ── instance rebuild on chunk change ──────────────────────────────────────
  rebuild() {
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s3 = new THREE.Vector3(), p3 = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    // buildings
    let n = 0;
    for (const c of this.visible) for (const b of c.buildings) {
      if (b.dead) continue;
      if (n >= this.buildings.instanceMatrix.count) break;
      const base = b.upper ? b.base : 0, h = b.h - base;
      m4.compose(p3.set((b.x0 + b.x1) / 2, base, (b.z0 + b.z1) / 2), q.identity(), s3.set(b.x1 - b.x0, h, b.z1 - b.z0));
      this.buildings.setMatrixAt(n, m4);
      this.bData.setXYZW(n, b.seed, b.style, base, 0);
      n++;
    }
    this.buildings.count = n;
    this.buildings.instanceMatrix.needsUpdate = true; this.bData.needsUpdate = true;

    // props
    const counts = {};
    for (const t of PROP_TYPES) counts[t] = 0;
    const put = (t, x, y, z, rot, phase, dead, ref) => {
      const pool = this.pools[t], k = counts[t];
      if (!pool || k >= pool.cap) return;
      m4.compose(p3.set(x, y, z), q.setFromAxisAngle(up, rot), s3.set(1, 1, 1));
      pool.mesh.setMatrixAt(k, m4);
      pool.inst.setXY(k, phase, dead ? 1 : 0);
      if (ref) ref.slot = k;
      counts[t] = k + 1;
    };
    for (const c of this.visible) {
      c.props.forEach((p, idx) => {
        if (NEAR_ONLY.has(p.type) && c.ring > 1) { p.slot = -1; return; }
        p.id = p.id || `${c.i},${c.j},${idx}`;
        put(p.type, p.x, p.y || 0, p.z, p.rot, p.phase ?? ((idx * 0.137) % 1), this.destroyed.has(p.id), p);
      });
      for (const r of c.ramps) put("ramp", r.x, 0, r.z, r.axis === "z" ? 0 : Math.PI / 2, 0, false, null);
    }
    for (const d of this.dynamic) {
      if (d.dead) continue;
      put(d.type, d.x, d.y || 0, d.z, d.rot || 0, d.phase || 0, false, d);
    }
    for (const t of PROP_TYPES) {
      const pool = this.pools[t];
      pool.mesh.count = counts[t];
      pool.mesh.instanceMatrix.needsUpdate = true; pool.inst.needsUpdate = true;
    }

    // signs
    let sn = 0;
    for (const c of this.visible) for (const sg of c.signs) {
      if (sg.dead) continue;
      if (sn >= this.signs.instanceMatrix.count) break;
      // blades stand perpendicular to the wall, flat signs lie on it
      const yaw = Math.atan2(sg.nx, sg.nz) + (sg.blade ? Math.PI / 2 : 0);
      m4.compose(p3.set(sg.x, sg.y, sg.z), q.setFromAxisAngle(up, yaw), s3.set(sg.w, sg.h, 1));
      this.signs.setMatrixAt(sn, m4);
      this.sData.setXYZW(sn, sg.blade ? 16 + sg.art : sg.art, sg.tint, sg.flick, sg.screen ? 1 : 0);
      sn++;
    }
    this.signs.count = sn;
    this.signs.instanceMatrix.needsUpdate = true; this.sData.needsUpdate = true;
  }

  /* Hide one prop instance in place (after it is knocked flying). */
  hideProp(p) {
    this.destroyed.add(p.id);
    const pool = this.pools[p.type];
    if (pool && p.slot >= 0) { pool.inst.setY(p.slot, 1); pool.inst.needsUpdate = true; }
    if (p.lamp) {
      this.deadLamps.push([p.x, p.z]);
      if (this.deadLamps.length > 16) this.deadLamps.shift();
      this.deadLamps.forEach((d, k) => this.groundU.uDead.value[k].set(d[0], d[1], 1));
    }
  }

  // ── queries for physics and AI ────────────────────────────────────────────
  near(x, z, fn) {
    const ci = Math.floor(x / P), cj = Math.floor(z / P);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const c = this.chunks.get((ci + a) + "," + (cj + b));
      if (c) fn(c);
    }
  }
  /* Building footprints that could touch a circle. */
  walls(x, z, r, out = []) {
    out.length = 0;
    this.near(x, z, c => { for (const b of c.buildings) if (!b.dead && x + r > b.x0 && x - r < b.x1 && z + r > b.z0 && z - r < b.z1) out.push(b); });
    return out;
  }
  /* Blow a building away: it, any tower standing on it, its signs and
     roof clutter. Remembered for the run so it stays gone. */
  raze(b) {
    const c = this.chunks.get(b.id.split("b")[0]);
    const hit = [b];
    if (c) for (const o of c.buildings) if (o !== b && !o.dead && o.x0 < b.x1 && o.x1 > b.x0 && o.z0 < b.z1 && o.z1 > b.z0 && (o.upper || b.upper)) hit.push(o);
    for (const o of hit) { o.dead = true; this.razed.add(o.id); }
    if (c) {
      for (const sg of c.signs) if (sg.x > b.x0 - 1.5 && sg.x < b.x1 + 1.5 && sg.z > b.z0 - 1.5 && sg.z < b.z1 + 1.5) sg.dead = true;
      c.props.forEach((p, idx) => { if (p.roof && p.x > b.x0 && p.x < b.x1 && p.z > b.z0 && p.z < b.z1) this.destroyed.add(p.id || (c.i + "," + c.j + "," + idx)); });
    }
    this.rebuild();
    return hit;
  }
  /* Undo every scar of a round: buildings, signs, props, lamps, roadblocks.
     Blocks are generated from the seed, so forgetting them rebuilds them whole. */
  resetDamage() {
    this.destroyed.clear(); this.razed.clear(); this.dynamic = []; this.deadLamps = [];
    if (this.groundU && this.groundU.uDead) this.groundU.uDead.value.forEach(v => v.set(1e6, 1e6, 0));
    this.chunks.clear(); this.center = null;
  }
  /* Highest surface at or just below y: road, ramp, or a roof. */
  surfaceAt(x, z, y) {
    let h = this.groundAt(x, z);
    this.near(x, z, c => { for (const b of c.buildings) if (!b.dead && b.h <= y + 0.6 && b.h > h && x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1) h = b.h; });
    return h;
  }
  /* Ground height under a point: the road, or a ramp's slope. */
  groundAt(x, z) {
    let h = 0;
    const test = r => {
      const du = r.axis === "z" ? z - r.z : x - r.x, dv = r.axis === "z" ? x - r.x : z - r.z;
      if (Math.abs(dv) > r.W / 2 || Math.abs(du) > r.L / 2) return;
      h = Math.max(h, r.H * (1 - Math.abs(du) / (r.L / 2)));
    };
    this.near(x, z, c => c.ramps.forEach(test));
    for (const d of this.dynamic) if (d.type === "ramp" && !d.dead) test(d);
    return h;
  }
  rampAt(x, z) {
    let hit = null;
    const test = r => {
      const du = r.axis === "z" ? z - r.z : x - r.x, dv = r.axis === "z" ? x - r.x : z - r.z;
      if (Math.abs(dv) < r.W / 2 && Math.abs(du) < r.L / 2) hit = r;
    };
    this.near(x, z, c => c.ramps.forEach(test));
    for (const d of this.dynamic) if (d.type === "ramp" && !d.dead) test(d);
    return hit;
  }
  propsNear(x, z, r, out = []) {
    out.length = 0;
    const check = p => {
      if (p.roof || this.destroyed.has(p.id) || p.dead) return;
      const pr = PROP_R[p.type]; if (!pr) return;
      const dx = p.x - x, dz = p.z - z;
      if (dx * dx + dz * dz < (r + pr) * (r + pr)) out.push(p);
    };
    this.near(x, z, c => c.props.forEach(check));
    for (const d of this.dynamic) if (d.type !== "ramp") check(d);
    return out;
  }
  /* Nearest working streetlamp heads -- so the car can be lit by them. */
  lampsNear(x, z, out) {
    const found = [];
    this.near(x, z, c => {
      for (const p of c.props) {
        if (!p.lamp || this.destroyed.has(p.id)) continue;
        const hx = p.x + Math.cos(p.rot) * 1.35, hz = p.z - Math.sin(p.rot) * 1.35;
        const d = (hx - x) * (hx - x) + (hz - z) * (hz - z);
        if (d < 900) found.push({ x: hx, z: hz, d });
      }
    });
    found.sort((a, b) => a.d - b.d);
    out.length = 0;
    for (let k = 0; k < Math.min(2, found.length); k++) out.push(found[k]);
    return out;
  }
  /* Road geometry helpers for the AI. */
  roadLine(v) { return Math.round(v / P) * P; }
  onRoadZ(x) { return Math.abs(x - this.roadLine(x)) < R; }    // on a road running along z
  onRoadX(z) { return Math.abs(z - this.roadLine(z)) < R; }
  isRoad(x, z) { return this.onRoadZ(x) || this.onRoadX(z); }
  propRadius(t) { return PROP_R[t] || 0.5; }

  /* Add a game-placed piece (roadblock, mission ramp). */
  addDynamic(d) { d.id = d.id || "d" + Math.random().toString(36).slice(2); this.dynamic.push(d); this.rebuild(); return d; }
  clearDynamic(pred) { this.dynamic = this.dynamic.filter(d => !pred(d)); this.rebuild(); }

  /* Push per-frame uniforms: headlights, cop lights, searchlights. */
  setLights(car, cops, spots) {
    const u = this.groundU;
    u.uCar.value.set(car.x, car.z, car.yaw, car.w ?? 1);
    for (let k = 0; k < 8; k++) {
      const c = cops[k];
      if (c) u.uCops.value[k].set(c.x, c.z, 1, c.phase); else u.uCops.value[k].z = 0;
    }
    for (let k = 0; k < 3; k++) {
      const s = spots[k];
      if (s) u.uSpots.value[k].set(s.x, s.z, s.r, s.i); else u.uSpots.value[k].w = 0;
    }
  }
  /* Keep the ground plane under the camera. */
  follow(x, z, far) {
    this.ground.position.set(Math.round(x / 64) * 64, 0, Math.round(z / 64) * 64);
    // (the main patch reaches 800 m; past ~600 a second one covers the far end)
    const g2 = !!far && Math.hypot(far.x - x, far.z - z) > 600;
    this.ground2.visible = g2;
    if (g2) this.ground2.position.set(Math.round(far.x / 64) * 64, -0.01, Math.round(far.z / 64) * 64);
  }
}

/* Neon sign art, drawn once into two atlases on one canvas:
   top half 16 landscape signs, bottom half 16 portrait (vertical type). */
function makeSignAtlas() {
  const W = 2048, H = 2048, c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "#000"; g.fillRect(0, 0, W, H);
  const cols = ["#ff2a8a", "#22e8ff", "#ffb020", "#9d6bff", "#30ff90", "#ff4040", "#ffffff", "#ff7ad9"];
  const land = ["CHRONO", "RAMEN 24H", "HOTEL", "KARAOKE", "OPEN", "ARCADE", "NOODLE BAR", "MOTEL", "LIVE",
    "CYBER CAFE", "GARAGE", "SECTOR 7", "DRIVE-IN", "LAUNDRY", "PHARMA", "NIGHT MKT"];
  const port = ["ラーメン", "ホテル", "カラオケ", "夜市", "薬局", "居酒屋", "未来", "電気街", "喫茶", "ネオン", "時計", "寿司", "麻雀", "銭湯", "酒場", "夢"];
  const glowText = (txt, x, y, size, col, font, vertical) => {
    g.font = `700 ${size}px ${font}`;
    g.textAlign = "center"; g.textBaseline = "middle";
    const draw = (blur, a, fill) => {
      g.shadowColor = col; g.shadowBlur = blur; g.globalAlpha = a;
      g.fillStyle = fill;
      if (vertical) { [...txt].forEach((ch, k, arr) => g.fillText(ch, x, y + (k - (arr.length - 1) / 2) * size * 1.02)); }
      else g.fillText(txt, x, y);
    };
    draw(40, 0.9, col); draw(16, 1, col); draw(4, 1, "#ffffff"); g.globalAlpha = 1; g.shadowBlur = 0;
  };
  // landscape: 4 x 4 cells of 512 x 256 in the top half
  for (let k = 0; k < 16; k++) {
    const cx = (k % 4) * 512, cy = Math.floor(k / 4) * 256, col = cols[k % cols.length];
    g.fillStyle = "#07070b"; g.fillRect(cx + 6, cy + 6, 500, 244);
    g.strokeStyle = col; g.lineWidth = 5; g.shadowColor = col; g.shadowBlur = 20;
    g.strokeRect(cx + 22, cy + 22, 468, 212); g.shadowBlur = 0;
    const txt = land[k];
    const size = Math.min(110, 820 / (txt.length + 1));
    glowText(txt, cx + 256, cy + 132, size, col, "'Saira Condensed', 'Arial Narrow', sans-serif", false);
  }
  // portrait: 8 x 2 cells of 256 x 512 in the bottom half
  for (let k = 0; k < 16; k++) {
    const cx = (k % 8) * 256, cy = 1024 + Math.floor(k / 8) * 512, col = cols[(k + 3) % cols.length];
    g.fillStyle = "#08080c"; g.fillRect(cx + 6, cy + 6, 244, 500);
    g.strokeStyle = col; g.lineWidth = 5; g.shadowColor = col; g.shadowBlur = 18;
    g.strokeRect(cx + 18, cy + 18, 220, 476); g.shadowBlur = 0;
    const txt = port[k], size = Math.min(120, 420 / txt.length);
    glowText(txt, cx + 128, cy + 256, size, col, "'Yu Gothic', 'Meiryo', 'Noto Sans CJK JP', 'Noto Sans JP', sans-serif", true);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}
