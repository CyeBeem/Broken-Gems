/* The pursuit: every unit, its brain, the spawn director, roadblocks and
   projectiles.

   Ground units drive the road grid intersection to intersection. They chase
   where the player WAS a reaction-time ago, extrapolated forward -- so a
   straight line is tracked well, but a late turn at a junction leaves them
   carrying on past it and having to come back round. That is the juke, and
   it falls out of the model rather than being scripted. */

import * as THREE from "three";
import { UNITS, AIR_ROLES, CITY, CAR, SKILLS } from "./config.js";
import { clamp, lerp, damp, wrapAngle, smooth, rng } from "./util.js";
import { vehicleTemplate, instantiate } from "./assets.js";
import { vaMaterial, vaMaterialFor } from "./materials.js";
import { Ordnance, MEGA } from "./ordnance.js";

const P = CITY.PITCH, R = CITY.ROAD;
const POLICE_LIGHTS = new Set(["cruiser", "interceptor", "suv", "pickup", "van", "moto", "unmarked", "hatchback", "highway",
  "swat", "armored", "ramtruck", "jeep", "hovercruiser", "chrono", "heli", "heavyheli", "drone"]);

const _walls = [];
const _lv = new THREE.Vector3();

/* A searchlight for a helicopter model that wasn't built with one: a lamp
   hung under the chin. */
const LAMP = {
  house: new THREE.CylinderGeometry(0.17, 0.21, 0.38, 14).rotateX(Math.PI / 2),
  lens: new THREE.CircleGeometry(0.15, 14).translate(0, 0, 0.195),
  mount: new THREE.CylinderGeometry(0.06, 0.08, 0.2, 8),
  houseMat: new THREE.MeshStandardMaterial({ color: 0x1c1f24, roughness: 0.5, metalness: 0.7 }),
  lensMat: new THREE.MeshBasicMaterial({ color: 0xeaf2ff })
};
function chinOf(geo) {
  if (!geo.boundingBox) geo.computeBoundingBox();
  const bb = geo.boundingBox, P = geo.attributes.position, z0 = bb.max.z * 0.35, z1 = bb.max.z * 0.7;
  let y = Infinity;
  for (let i = 0; i < P.count; i++) { const z = P.getZ(i); if (Math.abs(P.getX(i)) < 0.3 && z > z0 && z < z1) y = Math.min(y, P.getY(i)); }
  if (!isFinite(y)) y = bb.min.y + 0.6;
  return new THREE.Vector3(0, y, (z0 + z1) / 2);
}
/* An interception goes for one of three things, picked evenly:
     block  get into the lane first and be the wall they hit
     pin    T-bone the middle of the car and hold it there
     spin   clip a front or back corner and turn it round */
const GOALS = ["block", "pin", "spin"];
const AIR_INTERCEPT_SHARE = 0.25;  // of the jumps that would draw an air interception, how many actually do (2026-12-05: quartered)
/* Homing missiles: they hold about 1.3x the speed of the car they're after
   (so a burst of speed or a warp gets you away), turn only so hard (break
   inside their circle and they overshoot), lose the car if it slips too far
   off their nose, and burn out after a few seconds. */
const MSL = { mul: 1.3, min: 30, acc: 14, drag: 40, turn: 1.5, gimbal: 1.05, fuel: 5.5, fuse: 2.4, radius: 5 };
const LUNGE_ACC = 3;             // how much harder an interceptor accelerates when it commits
/* Spotters: anything that could report a car's position for real -- every
   aircraft (eyes in the sky), artillery fire control, military vehicles on a
   battle network, the interceptor's tracker, the experimental machines -- and
   how far it can keep eyes on one. They pass the car's position to the force
   (deployed artillery anywhere can fire off it) without locking on themselves. */
/* Which way a barrel points from its hinge. Most run forward from it; the
   rocket artillery's launcher box runs back from its hinge, so raising it
   means lifting that end (and turning the turret round to aim it) -- tilt it
   the other way and the box swings down through the truck. */
export function barrelBack(b) {
  if (b.userData.back == null) {
    let lo = 0, hi = 0;
    b.traverse(o => { if (o.geometry) { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); const bb = o.geometry.boundingBox; lo = Math.min(lo, bb.min.z); hi = Math.max(hi, bb.max.z); } });
    b.userData.back = -lo > hi;
  }
  return b.userData.back;
}
/* Raise a barrel by `elev` radians: its far end always goes up. */
export function raiseBarrel(b, elev, dt) {
  const want = barrelBack(b) ? elev : -elev;
  b.rotation.x = dt ? damp(b.rotation.x, want, 3, dt) : want;
}
export const SPOT = {
  heli: 260, heavyheli: 220, attackheli: 220, drone: 160, jet: 400, gunship: 450,
  mlrs: 270, howitzer: 280, humvee: 150, mrap: 150, apc: 150, ifv: 160, tank: 160,
  interceptor: 120, hovercruiser: 160, hovertank: 160, chrono: 200
};
const AIR_TYPES = ["heli", "attackheli", "heavyheli", "drone", "jet"];

/* A gunship banks into its circle (the guns on the inside look down at the middle). */
export const GUNSHIP_BANK = 0.3;

export class Police {
  constructor(game) {
    this.g = game;
    this.units = [];
    this.shots = [];
    this.roadblocks = [];
    this.aims = [];
    this.templates = {};
    this.loading = {};
    this.baseMat = vaMaterial({});
    this.hist = [];            // player history, for reaction delay
    this.histT = 0;
    this.spawnT = 2;
    this.rbT = 30;
    this.jetT = 25; this.stationT = 6; this.gunshipT = 10;
    this.r = rng(Date.now() & 0xffffff);
    this.idSeq = 1;
  }

  // ── models ────────────────────────────────────────────────────────────────
  need(type) {
    if (this.templates[type]) return true;
    if (!this.loading[type]) this.loading[type] = vehicleTemplate(type).then(t => { this.templates[type] = t; }).catch(e => console.warn("model", type, e));
    return false;
  }
  preload(stars) { for (const [t, d] of Object.entries(UNITS)) if (d.unlock <= stars + 2) this.need(t); }

  // ── player history ────────────────────────────────────────────────────────
  record(p, dt) {
    this.histT += dt;
    this.hist.push({ t: this.histT, x: p.x, z: p.z, vx: p.vx, vz: p.vz, yaw: p.yaw });
    while (this.hist.length > 2 && this.hist[0].t < this.histT - 2.2) this.hist.shift();
  }
  /* Where a unit with reaction time `lag` believes the player is: their old
     position pushed forward along their old velocity. */
  perceived(lag) {
    const want = this.histT - lag;
    let h = this.hist[0];
    for (const e of this.hist) { if (e.t <= want) h = e; else break; }
    if (!h) return null;
    return { x: h.x + h.vx * lag, z: h.z + h.vz * lag, vx: h.vx, vz: h.vz };
  }

  // ── spawning ──────────────────────────────────────────────────────────────
  /* k fog-lengths away (the city starts to dissolve at 1.18, gone by 1.56). */
  fogEdge(k) { const f = this.g.scene && this.g.scene.fog; return f ? k / f.density : 0; }
  rosterFor(stars, air) {
    const out = [];
    for (const [t, d] of Object.entries(UNITS)) {
      if (d.unlock > stars) continue;
      const isAir = AIR_ROLES.has(d.role);
      if (isAir !== air) continue;
      if (d.role === "jet" || d.role === "gunship") continue;   // handled separately
      const w = 1 + 2.2 * (d.unlock / Math.max(1, stars)) + (stars - d.unlock < 4 ? 1.5 : 0);
      out.push([t, w]);
    }
    return out;
  }
  pick(list) {
    let s = 0; for (const [, w] of list) s += w;
    let r = this.r() * s;
    for (const [t, w] of list) { r -= w; if (r <= 0) return t; }
    return list.length ? list[list.length - 1][0] : null;
  }

  /* A road point off to the side or ahead, out of sight. */
  spawnPoint(p, air) {
    const city = this.g.city;
    for (let tries = 0; tries < 12; tries++) {
      // mostly ahead, on the cross streets -- that is where a chase is won or lost
      const ahead = Math.hypot(p.vx, p.vz) > 8 && this.r() < 0.72;
      const a = Math.atan2(p.vx, p.vz) + (ahead ? (this.r() - 0.5) * Math.PI * 1.1 : Math.PI + (this.r() - 0.5) * Math.PI * 0.9);
      // out past the edge of what you can see, so nothing pops into view
      const d = Math.max((ahead ? 130 : 110) + this.r() * 70, this.fogEdge(1.3));
      let x = p.x + Math.sin(a) * d, z = p.z + Math.cos(a) * d;
      if (air) return { x, z, yaw: Math.atan2(p.x - x, p.z - z) };
      // snap onto the nearest road line, away from the junction
      if (this.r() < 0.5) { x = city.roadLine(x) + (this.r() - 0.5) * 6; z = Math.floor(z / P) * P + P * (0.3 + this.r() * 0.4); }
      else { z = city.roadLine(z) + (this.r() - 0.5) * 6; x = Math.floor(x / P) * P + P * (0.3 + this.r() * 0.4); }
      if (!city.isRoad(x, z)) continue;
      if (city.walls(x, z, 3).length) continue;
      const onZ = city.onRoadZ(x);
      const toward = onZ ? (p.z > z ? 0 : Math.PI) : (p.x > x ? Math.PI / 2 : -Math.PI / 2);
      return { x, z, yaw: toward };
    }
    return null;
  }

  spawn(type, at, opts = {}) {
    if (!this.need(type)) return null;
    const def = UNITS[type], tpl = this.templates[type];
    const mat = vaMaterialFor(this.baseMat);
    const inst = instantiate(tpl, mat);
    this.g.scene.add(inst.group);
    const air = AIR_ROLES.has(def.role);
    const u = {
      id: (this.idSeq = this.idSeq % 40000 + 1), type, def, role: def.role, obj: inst.group, h: inst.handles, mat,
      x: at.x, y: air ? (def.role === "drone" ? 6 : 24) : 0, z: at.z, vx: 0, vy: 0, vz: 0, yaw: at.yaw, yawRate: 0, steer: 0,
      hp: def.hp, maxHp: def.hp, mode: opts.mode || (this.r() < 0.55 ? "intercept" : "chase"), wp: null,
      phase: mat.userData.phase.value, lights: POLICE_LIGHTS.has(type), fireT: 2 + this.r() * 2, wreck: 0, spin: 0,
      jukeCd: 0, nearCd: 0, closeT: 0, parked: !!opts.parked, age: 0, warpT: 6 + this.r() * 4,
      len: tpl.extras.length || 5, wid: tpl.extras.width || 2, hgt: tpl.extras.height || 1.6, hover: def.role === "hover" || def.role === "chrono",
      local: !!opts.local, puppet: !!opts.puppet, nid: opts.nid || 0, tgt: this.ctxId
    };
    if (def.role === "heli") this.fitLamp(u, tpl);
    if (opts.local || opts.puppet) { u.mode = "chase"; u.vx = u.vz = 0; }
    u.rad = Math.max(0.85, u.wid * 0.5);
    if (!air && !u.parked && !u.local && !u.puppet) { const sp = def.speed * 0.6; u.vx = Math.sin(u.yaw) * sp; u.vz = Math.cos(u.yaw) * sp; }
    this.units.push(u);
    return u;
  }

  despawn(u) {
    this.g.scene.remove(u.obj);
    u.mat.dispose();
    u.gone = true;
  }

  /* Leaving the roof: the air support peels away and the ground units surge. */
  airRetreat() {
    for (const u of this.units) if (u.camp) u.retreat = true;
    this.bonusT = 40; this.spawnT = 0;
  }
  director(dt, stars, p) {
    this.spawnT -= dt;
    const ground = this.units.filter(u => !u.gone && !u.wreck && !AIR_ROLES.has(u.role) && !u.parked).length;
    const airN = this.units.filter(u => !u.gone && !u.wreck && AIR_ROLES.has(u.role)).length;
    this.bonusT = Math.max(0, (this.bonusT || 0) - dt);
    // camping on a roof: the longer it goes on, the more of the force takes to the air
    this.campAge = this.g.camping ? (this.campAge || 0) + dt : 0;
    const groundShare = this.g.camping ? Math.max(0.25, 1 - this.campAge / 25) : 1;
    const wantGround = Math.round(Math.min(38, 4 + Math.floor(stars * 1.0) + (this.bonusT > 0 ? 6 : 0)) * groundShare);
    if (this.g.camping && ground > wantGround + 1) {
      // a ground unit well out of sight is stood down (its place goes to the air)
      this.standT = (this.standT || 0) - dt;
      if (this.standT <= 0) {
        this.standT = 0.6;
        let far = null;
        for (const u of this.units) if (!u.gone && !u.wreck && !u.parked && !AIR_ROLES.has(u.role) && u.dist > 130 && (!far || u.dist > far.dist)) far = u;
        if (far) this.despawn(far);
      }
    }
    // a predictable driver gets ambushed: units wait on the side streets of a
    // junction a few seconds up the road and pull out as the car arrives
    if (this.g.predictable && stars >= 1) {
      this.ambushT = (this.ambushT ?? 1) - dt;
      if (this.ambushT <= 0) { this.ambush(p); this.ambushT = lerp(12, 5.6, clamp(stars / 30, 0, 1)); }
    }
    // from 7 stars there is always a rocket helicopter overhead
    if (stars >= 7 && !this.g.camping) {
      this.atkT = (this.atkT || 0) - dt;
      const has = this.units.some(u => u.type === "attackheli" && !u.gone && !u.wreck && !u.retreat);
      if (!has && this.atkT <= 0 && this.need("attackheli")) {
        const at = this.spawnPoint(p, true);
        if (at && this.spawn("attackheli", at)) { this.atkT = 20; if (!this.atkSaid) { this.atkSaid = true; this.g.say && this.g.say("ATTACK HELICOPTER INBOUND", "warn"); } }
      }
    }
    if (this.g.camping) {
      // three attack helicopters straight away, one more air unit every five
      // seconds after (up to nine), heavier types as it drags on -- whatever
      // the wanted level would normally allow -- and past twenty seconds a
      // gunship circling overhead. Shells landing on the roof bring the
      // building down (see hitBuildings).
      const L = this.campAge;
      const campers = this.units.filter(u => u.camp && !u.gone && !u.wreck && !u.retreat).length;
      const want = Math.min(9, 3 + Math.floor(L / 5));
      this.campT = (this.campT || 0) - dt;
      for (const t of ["attackheli", "heli", "heavyheli", "gunship"]) this.need(t);
      if (campers < want && this.campT <= 0) {
        const pool = campers < 3 ? [["attackheli", 1]] : [["attackheli", 3], ["heli", L < 12 ? 2 : 1], ...(L > 10 ? [["heavyheli", 3]] : [])];
        const t = this.pick(pool), at = this.spawnPoint(p, true);
        if (at && this.templates[t]) { const u = this.spawn(t, at); if (u) { u.camp = true; u.fireT = 1.5; } }
        this.campT = campers < 3 ? 1.2 : 2;
      }
      if (L > 20 && this.templates.gunship && !this.units.some(u => u.role === "gunship" && !u.gone)) {
        const u = this.spawn("gunship", { x: p.x + 150, z: p.z, yaw: 0 });
        if (u) { u.camp = true; u.fireT = 3; this.g.say && this.g.say("GUNSHIP OVERHEAD", "warn"); }
      }
    }
    const wantAir = stars >= 4 ? Math.min(6, 1 + Math.floor((stars - 4) / 7)) : 0;
    if (this.spawnT <= 0) {
      this.spawnT = lerp(ground < 3 ? 0.8 : 1.8, 0.6, clamp(stars / 30, 0, 1));
      if (ground < wantGround) {
        const t = this.pick(this.rosterFor(stars, false));
        const at = t && this.spawnPoint(p, false);
        if (at) this.spawn(t, at);
      } else if (airN < wantAir) {
        const t = this.pick(this.rosterFor(stars, true));
        const at = t && this.spawnPoint(p, true);
        if (at) this.spawn(t, at);
      }
    }
    // jets and the gunship work on their own clocks
    // jets: above gold an occasional strike sortie; from the jet tier one stays up for good
    if (stars > 20) {
      const jets = this.units.filter(u => u.role === "jet" && !u.gone && !u.wreck && u.run);
      this.jetT -= dt;
      if (this.jetT <= 0) {
        if (jets.some(u => !u.run.station) || this.jetRun(p, false)) this.jetT = lerp(80, 40, clamp((stars - 21) / 30, 0, 1)) * (0.8 + this.r() * 0.4);
        else this.jetT = 1;                                           // model still loading
      }
      if (stars >= UNITS.jet.unlock && !jets.some(u => u.run.station)) {
        this.stationT -= dt;
        if (this.stationT <= 0 && this.jetRun(p, true)) this.stationT = 14;
      }
    }
    if (stars >= UNITS.gunship.unlock && !this.units.some(u => u.role === "gunship" && !u.gone)) {
      this.gunshipT -= dt;
      if (this.gunshipT <= 0 && this.need("gunship")) this.spawn("gunship", { x: p.x + 150, z: p.z, yaw: 0 });
    }
    // roadblocks
    if (stars >= 2) {
      const layers = this.units.some(u => u.role === "layer" && !u.gone);
      this.rbT -= dt * (layers ? 1.8 : 1);
      if (this.rbT <= 0 || this.g.wantRoadblock) {
        if (this.roadblock(p, stars)) { this.rbT = lerp(30, 14, clamp(stars / 30, 0, 1)) * (0.8 + this.r() * 0.4); this.g.wantRoadblock = false; }
        else this.rbT = 3;
      }
    }
  }

  // ── roadblocks ────────────────────────────────────────────────────────────
  /* Block the road where the player will be in about five seconds. */
  roadblock(p, stars) {
    const city = this.g.city;
    const sp = Math.hypot(p.vx, p.vz);
    if (sp < 15) return false;
    const onZ = city.onRoadZ(p.x) && !city.onRoadX(p.z), onX = city.onRoadX(p.z) && !city.onRoadZ(p.x);
    if (!onZ && !onX) return false;
    let x, z, axis;
    // set up beyond where the city fades in, so it's there as you come to it
    const ahead = Math.max(clamp(Math.abs(onZ ? p.vz : p.vx) * 5, 70, 220), this.fogEdge(1.6));
    if (onZ) { axis = "z"; x = city.roadLine(p.x); z = p.z + Math.sign(p.vz) * ahead; }
    else { axis = "x"; z = city.roadLine(p.z); x = p.x + Math.sign(p.vx) * ahead; }
    // keep it off the junction itself
    const run = axis === "z" ? z : x, seg = Math.floor(run / P) * P + P / 2, tl = run - seg;
    if (Math.abs(tl) > P / 2 - CITY.BLOCK_EDGE - 6) { const v = seg + Math.sign(tl) * (P / 2 - CITY.BLOCK_EDGE - 8); if (axis === "z") z = v; else x = v; }
    const rb = { axis, x, z, dir: axis === "z" ? Math.sign(p.vz) : Math.sign(p.vx), pieces: [], units: [], t: 28, passed: false, hit: false, tgt: this.ctxId };
    const rot = axis === "z" ? 0 : Math.PI / 2;
    for (let k = -3; k <= 3; k++) {
      if (k === -1 || k === 1) continue;    // gaps left for the parked cars
      const off = k * 2.6;
      const piece = { type: Math.abs(k) === 3 ? "jersey" : "barrier", x: axis === "z" ? x + off : x, z: axis === "z" ? z : z + off, rot, rb };
      rb.pieces.push(city.addDynamic(piece));
    }
    if (stars >= 10) for (const s of [-1, 1]) {
      const off = s * (R + 2.5);
      rb.pieces.push(city.addDynamic({ type: "spike_strip", x: axis === "z" ? x + off : x, z: axis === "z" ? z - rb.dir * 2 : z + off, rot: rot + Math.PI / 2, rb, spikes: true }));
    }
    // two parked units across the gaps, lights going
    const pool = this.rosterFor(stars, false).filter(([t]) => UNITS[t].role === "car" && POLICE_LIGHTS.has(t));
    for (const s of [-1, 1]) {
      const t = this.pick(pool.length ? pool : [["cruiser", 1]]);
      const off = s * 2.6;
      const u = this.spawn(t, { x: axis === "z" ? x + off : x - rb.dir * 1.5, z: axis === "z" ? z - rb.dir * 1.5 : z + off, yaw: (axis === "z" ? 0 : Math.PI / 2) + s * 0.25 }, { parked: true, mode: "block" });
      if (u) rb.units.push(u);
    }
    this.roadblocks.push(rb);
    if (this.net) this.net("dyn", { add: rb.pieces.map(d => ({ id: d.id, type: d.type, x: d.x, z: d.z, rot: d.rot, spikes: d.spikes ? 1 : 0 })) });
    this.g.say && this.g.say("ROADBLOCK AHEAD", "warn");
    return true;
  }

  // ── jets and artillery ────────────────────────────────────────────────────
  /* A strike fighter can't slow to the car's pace -- it would fall out of
     the sky -- so it works in passes: in low down the street, strafe or
     bomb, climb out past, and turn round out in the haze for another go.
     A sortie makes one or two passes and goes home; from the jet tier one
     stays on station for good. */
  jetRun(p, station) {
    if (!this.need("jet")) return null;
    const u = this.spawn("jet", { x: p.x, z: p.z + 3000, yaw: 0 }, { mode: "chase" });
    if (!u) return null;
    u.run = { station, passes: 0, max: station ? 1e9 : (this.r() < 0.45 ? 2 : 1) };
    this.jetPass(u, p);
    this.g.say && this.g.say(station ? "FIGHTER ON STATION" : "STRIKE FIGHTER INBOUND", "warn");
    return u;
  }
  /* Line up the next pass, out of sight: down the player's street, from
     behind or head-on, far enough out to be lost in the haze. */
  jetPass(u, p) {
    const R = u.run, sp = Math.hypot(p.vx, p.vz);
    let h = sp > 6 ? Math.atan2(p.vx, p.vz) : this.r() * 6.28;
    h = Math.round(h / (Math.PI / 2)) * (Math.PI / 2);               // streets run on the grid
    const head = this.r() < 0.35, dir = head ? h + Math.PI : h;
    const fx = Math.sin(dir), fz = Math.cos(dir), pv = p.vx * fx + p.vz * fz;
    const V = Math.max(150 + this.r() * 25, pv + 45);
    const D = clamp((V - pv) * 6.5, 650, 1300);                       // about six seconds out
    Object.assign(R, { dir, phase: "in", attack: this.r() < 0.55 ? "strafe" : "bomb", fired: 0, next: 0, burst: false });
    u.x = p.x - fx * D; u.z = p.z - fz * D; u.y = Math.max(0, p.y) + 130;
    u.yaw = dir; u.V = V; u.vy = 0; u.vx = fx * V; u.vz = fz * V; u.slide = 0;
  }
  /* Out in the haze and free: an air intercept can use it. */
  freeJet() {
    return this.units.find(u => u.role === "jet" && !u.gone && !u.wreck && !u.dash && u.run && u.run.phase === "away");
  }
  /* One cannon round from the jet's nose to (tx, tz): fast enough to draw
     as a straight line, so it lands where it was aimed. */
  round(u, tx, tz, dmg, tracer, o) {
    const fx = Math.sin(u.yaw), fz = Math.cos(u.yaw);
    const x0 = o ? o.x : u.x + fx * 5, y0 = o ? o.y : u.y - 0.4, z0 = o ? o.z : u.z + fz * 5;
    const y1 = this.g.city.surfaceAt(tx, tz, 999);
    const T = Math.hypot(tx - x0, y1 - y0, tz - z0) / 900;
    const by = u.nid || 0;
    if (this.net) this.net("r", { x0, y0, z0, x1: tx, y1, z1: tz, dmg, tracer: tracer ? 1 : 0, u: by });
    this.shots.push({ kind: "round", x0, y0, z0, x1: tx, y1, z1: tz, px: x0, py: y0, pz: z0, t: 0, T, dmg, tracer, u: by });
  }
  /* Something lands at (x, z) after `delay` seconds; warning ring first. */
  /* Telegraph: aim line for `time` seconds, then fire(tx, tz). */
  warn(u, tx, tz, time, fire, ring) {
    if (this.net) this.net("w", { u: u.nid || u.id, tx, tz, time, ring: ring || 0 });
    const a = { u, tx, tz, t: 0, time, fire };
    if (ring) a.mk = this.g.fx.marker(tx, tz, ring, time + 0.25);
    this.aims.push(a);
  }
  aimStep(dt) {
    const fx = this.g.fx;
    this.aims = this.aims.filter(a => {
      if (a.u.gone || a.u.wreck) { if (a.mk) a.mk.t = 0; return false; }
      a.t += dt;
      const k = Math.min(1, a.t / a.time), u = a.u;
      const m = this.muzzleOf(u), ox = m.x, oy = m.y, oz = m.z;
      const ex = ox + (a.tx - ox) * k, ey = oy + (0.6 - oy) * k, ez = oz + (a.tz - oz) * k;
      const pulse = 0.6 + 0.4 * Math.sin(a.t * 30);
      fx.rib.add([{ x: ox, y: oy, z: oz }, { x: ex, y: ey, z: ez }], 0.06 + k * 0.05, 4, 0.25, 0.3, pulse);
      fx.rib.add([{ x: ox, y: oy, z: oz }, { x: ex, y: ey, z: ez }], 0.35, 0.8, 0.05, 0.08, 0.5 * pulse);
      fx.glow.add({ x: ex, y: ey, z: ez, vx: 0, vy: 0, vz: 0, life: 0.03, s0: 0.5 + k * 0.6, s1: 0.4, r: 5, g: 0.4, b: 0.4, a: 1, shape: 0 });
      if (a.t >= a.time) { a.fire(a.tx, a.tz); return false; }
      return true;
    });
  }
  /* Where a unit's guns are: under the nose of anything that flies, on the
     roof of anything that drives. */
  /* The end of a unit's gun barrel, in the world (turreted units). */
  barrelTip(u) {
    const b = u.h.barrel || u.h.turret;
    if (!b || !u.obj) return null;
    const m = b.children.find(c => c.isMesh) || b;
    let tip = b.userData.tip;
    if (!tip) {
      if (m.geometry) { if (!m.geometry.boundingBox) m.geometry.computeBoundingBox(); const bb = m.geometry.boundingBox; tip = new THREE.Vector3((bb.min.x + bb.max.x) / 2, (bb.min.y + bb.max.y) / 2, u.h.barrel && barrelBack(u.h.barrel) ? bb.min.z : bb.max.z); }
      else tip = new THREE.Vector3(0, 0, 1);
      b.userData.tip = tip;
    }
    u.obj.updateMatrixWorld(true);
    _lv.copy(tip).applyMatrix4(m.matrixWorld);
    return { x: _lv.x, y: _lv.y, z: _lv.z };
  }
  muzzleOf(u) {
    const fx = Math.sin(u.yaw), fz = Math.cos(u.yaw);
    if (AIR_ROLES.has(u.role)) return { x: u.x + fx * Math.min(3, u.len * 0.3), y: (u.y || 0) - 0.7, z: u.z + fz * Math.min(3, u.len * 0.3) };
    const t = this.barrelTip(u);
    if (t) return t;
    const a = u.aim ?? u.yaw;
    return { x: u.x + Math.sin(a) * 0.6, y: (u.y || 0) + Math.min(2.6, (u.hgt || 1.6)) + 0.15, z: u.z + Math.cos(a) * 0.6 };
  }
  /* Where (and as what) a shell leaves the unit that fired it. */
  shellFrom(u) {
    if (!u) return null;
    const fx = Math.sin(u.yaw), fz = Math.cos(u.yaw), lx = Math.cos(u.yaw), lz = -Math.sin(u.yaw), y = u.y || 0;
    if (u.role === "jet") return { x: u.x - fx * 1.5, y: y - 1.4, z: u.z - fz * 1.5, k: "bomb", vx: u.vx || 0, vz: u.vz || 0 };
    if (u.role === "gunship") return { x: u.x - lx * 3, y: y - 2.5, z: u.z - lz * 3, k: "gun" };
    if (AIR_ROLES.has(u.role)) { const side = this.podSide = -(this.podSide || 1); return { x: u.x + fx * 1.2 + lx * side * 1.7, y: y - 0.9, z: u.z + fz * 1.2 + lz * side * 1.7, k: "rocket" }; }
    const a = u.aim ?? u.yaw;
    if (u.def && u.def.salvo) { const r = this.ord.take(u); if (r) return { x: r.x, y: r.y, z: r.z, k: "mrl", dx: r.dx, dy: r.dy, dz: r.dz }; }
    if (u.def && u.def.salvo) return { x: u.x - fx * u.len * 0.15 + lx * (this.r() - 0.5) * 1.4, y: y + (u.hgt || 2.4) + 0.4, z: u.z - fz * u.len * 0.15 + lz * (this.r() - 0.5) * 1.4, k: "arty" };
    const t = this.barrelTip(u);
    if (t) return { x: t.x, y: t.y, z: t.z, k: "arty" };
    return { x: u.x + Math.sin(a) * u.len * 0.55, y: y + (u.hgt || 2.4) * 0.8, z: u.z + Math.cos(a) * u.len * 0.55, k: "arty" };
  }
  /* seek (deployed artillery): { tgt, dir, ox, oz } -- the shell keeps
     adjusting onto where that car will be, as long as it holds the heading
     it had when the shell went up. */
  shell(x, z, delay, radius, damage, from, o, seek) {
    // (a rocket fired on another machine still leaves the tube here)
    if (o && o.k === "mrl" && from) this.ord.take(from);
    o = o || this.shellFrom(from);
    const sy = this.g.city.surfaceAt(x, z, 999);
    if (this.net) this.net("s", { x, z, delay, radius, damage, u: from ? from.nid || from.id : 0, o: o ? [o.x, o.y, o.z, o.k, o.vx || 0, o.vz || 0, o.dx || 0, o.dy || 0, o.dz || 0] : 0, sk: seek || 0 });
    const mk = this.g.fx.marker(x, z, radius, delay, sy);
    const sh = { kind: "shell", x, z, t: delay, T: delay, radius, damage, mk, from, o, sy, trail: [], seek: seek || null };
    if (o && o.k === "mrl") sh.arc = this.rocketArc(o, x, sy, z);
    this.shots.push(sh);
    if (o) {
      const fx = this.g.fx;
      if (o.k === "rocket" || o.k === "arty") { fx.muzzle(o.x, o.y, o.z); fx.smokePuff(o.x, o.y, o.z, 2, { s0: 0.6, s1: 3, life: 1.2, c: 0.35, a: 0.45, spread: 0.6, vy: 1 }); }
      if (o.k === "mrl") {
        // each rocket off the rails on its own: a flash, a gout of smoke, a roar
        fx.muzzle(o.x, o.y, o.z);
        fx.smokePuff(o.x, o.y, o.z, 4, { s0: 0.8, s1: 4.5, life: 1.8, c: 0.4, a: 0.55, spread: 1.2, vy: 0.8 });
        this.g.audio && this.g.audio.whoosh && this.g.audio.whoosh(o.x, o.z, 1.3);
      }
      if (o.k === "mega") this.g.audio && this.g.audio.whoosh && this.g.audio.whoosh(o.x, o.z, 0.8);
      if (o.k === "gun") fx.muzzle(o.x, o.y, o.z);
    }
  }
  /* A rocket artillery rocket's flight: boosted up out of its tube the way
     the tube points, over the roofs between, and down onto the target. Gives
     the two middle points of a curve and how high it has to clear. */
  rocketArc(o, tx, ty, tz) {
    const city = this.g.city, D = Math.hypot(tx - o.x, tz - o.z) || 1;
    // the tallest roof on the way (and round the target: it comes down steep)
    let roof = 0;
    const n = Math.min(80, Math.ceil(D / 10));
    for (let i = 0; i <= n; i++) for (const b of city.walls(lerp(o.x, tx, i / n), lerp(o.z, tz, i / n), 6, _walls)) roof = Math.max(roof, b.h);
    const top = Math.max(o.y + 45, roof + 30, Math.min(260, D * 0.32 + o.y));
    const Hc = (top - 0.125 * (o.y + ty)) / 0.75;               // (a curve peaks at about 3/4 of its middle points)
    // up the tube: how far along before it's as high as the middle of the curve
    let hx = o.dx || 0, hz = o.dz || 0, hl = Math.hypot(hx, hz);
    if (hl < 0.05) { hx = tx - o.x; hz = tz - o.z; hl = D; }
    hx /= hl; hz /= hl;
    const el = Math.max(0.25, o.dy || 0.68), run = Math.min((Hc - o.y) / Math.tan(Math.asin(Math.min(0.97, el))), D * 0.4);
    return { p1: { x: o.x + hx * run, y: Hc, z: o.z + hz * run } };
  }
  /* Where a launched shell is, k = 0..1 of the way. */
  shellAt(s, k, out) {
    const o = s.o, tx = s.x, ty = s.sy, tz = s.z;
    if (o.k === "bomb") {
      // released with the jet's speed: carries forward, falls faster and faster
      out.x = lerp(o.x, tx, k); out.z = lerp(o.z, tz, k); out.y = o.y + (ty - o.y) * k * k;
    } else if (o.k === "mega") {
      // the heavy bomb: out of the sky, nose down, slowly gathering speed
      const e = k * (0.35 + 0.65 * k);
      out.x = tx; out.z = tz; out.y = o.y + (ty + MEGA.len * 0.5 - o.y) * e;
    } else if (o.k === "mrl" && s.arc) {
      // boost (slow off the rail, then quick), the climb, the drop
      const e = k * k * (0.35 + 0.65 * k) / (0.35 + 0.65 * k * k), P1 = s.arc.p1;
      const P2x = tx + (o.x - tx) * 0.12, P2z = tz + (o.z - tz) * 0.12, P2y = P1.y;
      const a = (1 - e) * (1 - e) * (1 - e), b = 3 * (1 - e) * (1 - e) * e, c = 3 * (1 - e) * e * e, d = e * e * e;
      out.x = a * o.x + b * P1.x + c * P2x + d * tx;
      out.y = a * o.y + b * P1.y + c * P2y + d * ty;
      out.z = a * o.z + b * P1.z + c * P2z + d * tz;
    } else if (o.k === "arty" || o.k === "mrl") {
      const H = clamp(Math.hypot(tx - o.x, tz - o.z) * 0.28, 12, 110);
      out.x = lerp(o.x, tx, k); out.z = lerp(o.z, tz, k); out.y = lerp(o.y, ty, k) + H * 4 * k * (1 - k);
    } else {
      const e = o.k === "rocket" ? k * k * (0.35 + 0.65 * k) / (0.35 + 0.65 * k * k) : k;     // rockets light up and accelerate
      out.x = lerp(o.x, tx, e); out.z = lerp(o.z, tz, e); out.y = lerp(o.y, ty, e);
    }
    return out;
  }
  bullet(u, tx, ty, tz, dmg, spread, color, absY) {
    if (!absY) ty += this.g.car.y || 0;
    const m = this.muzzleOf(u);
    const dx = tx - m.x, dz = tz - m.z, dy = ty - m.y, d = Math.hypot(dx, dy, dz) || 1;
    const sp = 260;
    // long shots: tighter spread, so the burst still lands round the mark
    spread *= Math.min(1, 120 / d);
    const vx = dx / d * sp + (this.r() - 0.5) * spread, vz = dz / d * sp + (this.r() - 0.5) * spread;
    const t = Math.min(3.2, d / sp + 0.25);
    if (this.net) this.net("b", { x: m.x, y: m.y, z: m.z, vx, vy: dy / d * sp, vz, dmg, color, u: u.nid || 0, t });
    this.shots.push({ kind: "bullet", x: m.x, y: m.y, z: m.z, vx, vy: dy / d * sp, vz, t, dmg, color, u: u.nid || 0 });
    if (this.r() < 0.5) this.g.fx.muzzle(m.x, m.y, m.z);
  }
  /* A cannon round leaves the end of the barrel (turret height, out along
     the way the turret points) and drops onto the street where it's aimed. */
  cannon(u, tx, tz, dmg, radius) {
    const a = u.aim ?? u.yaw, t = this.barrelTip(u), m = t || this.muzzleOf(u), reach = t ? 0.2 : Math.max(1.5, (u.len || 5) * 0.45);
    const ox = m.x + Math.sin(a) * reach, oy = m.y - (t ? 0 : 0.35), oz = m.z + Math.cos(a) * reach;
    if (this.net) this.net("c", { x: ox, y: oy, z: oz, tx, tz, dmg, radius, u: u.nid || 0 });
    this.cannonShot(ox, oy, oz, tx, tz, dmg, radius, u.nid || 0);
  }
  cannonShot(x, y, z, tx, tz, dmg, radius, by = 0) {
    const sy = this.g.city.surfaceAt(tx, tz, 999), dx = tx - x, dz = tz - z, d = Math.hypot(dx, dz) || 1, sp = 120, T = d / sp;
    this.shots.push({ kind: "cannon", x, y, z, vx: dx / d * sp, vy: (sy + 0.6 - y) / T, vz: dz / d * sp, t: T + 0.1, dmg, radius, tx, tz, sy, u: by });
    this.g.fx.muzzle(x, y, z);
    this.g.audio && this.g.audio.cannon(x, z);
  }

  // ── homing missiles ─────────────────────────────────────────────────────
  /* Off the launch rails: helicopter pods, under a jet's wing. */
  missileFrom(u) {
    const r = this.ord.take(u);
    if (r) return r;
    const y = u.y || 0, fx = Math.sin(u.yaw), fz = Math.cos(u.yaw), lx = Math.cos(u.yaw), lz = -Math.sin(u.yaw);
    const side = this.podSide = -(this.podSide || 1);
    if (u.role === "jet") return { x: u.x + lx * side * 2.4, y: y - 0.8, z: u.z + lz * side * 2.4 };
    if (AIR_ROLES.has(u.role)) return { x: u.x + fx * 1.2 + lx * side * 1.7, y: y - 0.9, z: u.z + fz * 1.2 + lz * side * 1.7 };
    return { x: u.x, y: y + (u.hgt || 2) + 0.5, z: u.z };
  }
  /* Fire one at a car (tgt: its network id; 0 = the player, single player).
     aim: where the car is now, to point the missile at it off the rail. */
  missile(u, tgt, dmg, aim, breed) {
    const o = this.missileFrom(u);
    let dx = Math.sin(u.yaw), dy = -0.15, dz = Math.cos(u.yaw);
    if (aim) { dx = aim.x - o.x; dy = (aim.y || 0) + 0.7 - o.y; dz = aim.z - o.z; }
    // off a rail it leaves the way the rail points, then turns onto the car
    if (o.dx !== undefined) { const n0 = Math.hypot(dx, dy, dz) || 1; dx = o.dx * 0.7 + dx / n0 * 0.3; dy = o.dy * 0.7 + dy / n0 * 0.3; dz = o.dz * 0.7 + dz / n0 * 0.3; }
    const n = Math.hypot(dx, dy, dz) || 1;
    const d = { id: (Math.random() * 1e9) | 0, x: o.x, y: o.y, z: o.z, dx: dx / n, dy: dy / n, dz: dz / n,
      v: Math.max(tgt ? MSL.min : 75, Math.hypot(u.vx || 0, u.vz || 0)), tgt: tgt || 0, dmg, u: u.nid || 0 };
    // a different breed (o: mul, min, fuel, turn, v) -- the gunship's heat seeker
    if (breed) Object.assign(d, breed, { v: Math.max(d.v, breed.v || 0) });
    this.addMissile(d);
    if (this.net) this.net("m", d);
  }
  addMissile(d) {
    this.shots.push(Object.assign({ kind: "missile", age: 0, lost: false }, d));
    const fx = this.g.fx;
    fx.muzzle(d.x, d.y, d.z);
    fx.smokePuff(d.x, d.y, d.z, 2, { s0: 0.6, s1: 3, life: 1.2, c: 0.35, a: 0.45, spread: 0.6, vy: 0.6 });
    this.g.audio && this.g.audio.whoosh && this.g.audio.whoosh(d.x, d.z, 1);
  }
  /* The car a missile is after, as this machine sees it. */
  missileTarget(s, p) { return this.whereFn ? this.whereFn(s.tgt) : p; }
  missileStep(s, dt, p) {
    const fx = this.g.fx, city = this.g.city;
    s.age += dt;
    if (s.age > (s.fuel || MSL.fuel)) {
      // burnt out: it blows itself up in the air, harmlessly
      fx.explosion(s.x, s.y, s.z, 0.25);
      this.g.audio && this.g.audio.explode(s.x, s.z, 0.2);
      return false;
    }
    const T = this.missileTarget(s, p);
    let want = s.v;
    if (T && !s.lost) {
      const tvx = T.vx || 0, tvz = T.vz || 0;
      want = Math.max(s.min || MSL.min, Math.hypot(tvx, tvz) * (s.mul || MSL.mul));
      const ex = T.x - s.x, ey = (T.y || 0) + 0.7 - s.y, ez = T.z - s.z, d = Math.hypot(ex, ey, ez) || 1;
      // a little lead: where the car will be
      const lead = Math.min(1.2, d / Math.max(10, s.v)) * 0.6;
      let ax = ex + tvx * lead, ay = ey, az = ez + tvz * lead;
      let an = Math.hypot(ax, ay, az) || 1; ax /= an; ay /= an; az /= an;
      // a building between it and the car: pull up over the roofs first
      if (d > 30) {
        const look = Math.min(45, d * 0.7), hn = Math.hypot(ax, az) || 1;
        let roof = -1;
        for (const f of [0.35, 0.7, 1]) for (const b of city.walls(s.x + ax / hn * look * f, s.z + az / hn * look * f, 1.5, _walls)) if (!b.base) roof = Math.max(roof, b.h);
        if (roof > s.y - 4) { ay = Math.max(ay, 0.6); an = Math.hypot(ax, ay, az) || 1; ax /= an; ay /= an; az /= an; }
      }
      const ang = Math.acos(clamp(s.dx * ax + s.dy * ay + s.dz * az, -1, 1));
      if (ang > MSL.gimbal && s.age > 0.35) s.lost = true;          // the car slipped off its nose: it flies on blind
      else if (ang > 1e-4) {
        const k = Math.min(1, (s.turn || MSL.turn) * dt / ang);
        s.dx += (ax - s.dx) * k; s.dy += (ay - s.dy) * k; s.dz += (az - s.dz) * k;
        const m = Math.hypot(s.dx, s.dy, s.dz) || 1; s.dx /= m; s.dy /= m; s.dz /= m;
      }
      s.d = d;
    }
    // the motor holds it a little faster than the car; a fast launch bleeds off
    s.v += clamp(want - s.v, -MSL.drag * dt, MSL.acc * dt);
    const ox = s.x, oy = s.y, oz = s.z;
    s.x += s.dx * s.v * dt; s.y += s.dy * s.v * dt; s.z += s.dz * s.v * dt;
    // flame and a hot point; the smoke it leaves stays where it was laid
    // (from the tail: the missile's body shows in front of its flame)
    const tl = s.big ? 1.7 : 0.9, tx = s.x - s.dx * tl, ty = s.y - s.dy * tl, tz = s.z - s.dz * tl;
    fx.rib.add([{ x: tx - s.dx * 3, y: ty - s.dy * 3, z: tz - s.dz * 3, a: 0.15, w: 0.4 }, { x: tx, y: ty, z: tz, a: 1, w: 1 }], 0.32, 4, 2.2, 0.8, 1);
    fx.glow.add({ x: tx, y: ty, z: tz, vx: 0, vy: 0, vz: 0, life: 0.03, s0: 1.1, s1: 0.9, r: 4, g: 2.4, b: 1, a: 1, shape: 0 });
    if (Math.random() < 0.8) fx.smokePuff(ox, oy, oz, 1, { s0: 0.4, s1: 2.6, life: 1.6, c: 0.42, a: 0.3, spread: 0.12, vy: 0.3 });
    // proximity fuse -- decided by the machine in charge of that car; everyone else hears about it
    if (T && !s.lost && (this.ownsFn ? this.ownsFn(s.tgt) : true)) {
      const sx = s.x - ox, sy = s.y - oy, sz = s.z - oz, L2 = sx * sx + sy * sy + sz * sz || 1;
      const ty = (T.y || 0) + 0.7, k = clamp(((T.x - ox) * sx + (ty - oy) * sy + (T.z - oz) * sz) / L2, 0, 1);
      const cx = ox + sx * k, cy = oy + sy * k, cz = oz + sz * k;
      if (Math.hypot(T.x - cx, ty - cy, T.z - cz) < MSL.fuse) { this.missileBoom(s, cx, cy, cz, p, true); return false; }
    }
    // buildings and the street stop it
    const gy = city.surfaceAt(s.x, s.z, s.y + 1);
    let hit = s.y < gy + 0.15;
    if (!hit) for (const b of city.walls(s.x, s.z, 0.3, _walls)) if (s.y < (b.h ?? 99) && s.y > (b.base || 0) - 0.5) { hit = true; break; }
    if (hit) { this.missileBoom(s, s.x, Math.max(s.y, gy), s.z, p, false); return false; }
    // the driver it's after gets the warning
    if (T && !s.lost && (this.meFn ? this.meFn(s.tgt) : true)) {
      if (!this.incoming || s.d < this.incoming.d) this.incoming = { d: s.d, x: s.x, z: s.z, T };
      if (!s.heard && s.d / Math.max(1, s.v) < 1.1) { s.heard = true; this.g.audio && this.g.audio.incoming && this.g.audio.incoming(s.x, s.z, s.d / s.v); }
    }
    return true;
  }
  missileBoom(s, x, y, z, p, tell) {
    this.g.fx.explosion(x, y, z, 0.85);
    this.g.audio && this.g.audio.explode(x, z, 0.8);
    this.blast(x, z, MSL.radius, s.dmg, p, y, s.u);
    if (tell && this.net) this.net("mx", { id: s.id, x, y, z });
  }
  /* An AI unit with a seeker spotting for the force: holding the car in
     sight within its seeker's range for a second reports it (no lock, no
     warning to the driver), so artillery anywhere can fire off it. */
  spotStep(u, dt, p) {
    const r = SPOT[u.type];
    if (!r || !this.g.spot) return;
    if ((u.spotCk = (u.spotCk || 0) - dt) <= 0) {
      u.spotCk = 0.2;
      const air = AIR_ROLES.has(u.role);
      u.spotSeen = !u.retreat && u.dist < r && this.sight3(u.x, (u.y || 0) + (air ? -1 : 2.2), u.z, p.x, (p.y || 0) + 0.8, p.z);
    }
    u.spotT = u.spotSeen ? Math.min(2, (u.spotT || 0) + dt) : Math.max(0, (u.spotT || 0) - dt * 2);
    const on = u.spotT >= 1, now = performance.now() / 1000;
    if (on === !!u.spotOn && (!on || now - u.spotAt < 0.7)) return;
    u.spotOn = on; u.spotAt = now;
    this.g.spot("u" + (u.nid || u.id), on);
  }
  /* Someone is locking on to me (by: who; s 0 none, 1 locking, 2 locked). */
  recvLock(by, s, name, w) {
    const m = this.locks || (this.locks = new Map());
    if (!s) m.delete(by); else m.set(by, { s, name: name || "", w: w || "MISSILE", at: performance.now() / 1000 });
  }
  /* An AI unit's lock on the car it's after: tell that car's driver. */
  lockAlert(u, s) {
    const now = performance.now() / 1000;
    if (u.lkS === s && (!s || now - u.lkAt < 0.7)) return;
    u.lkS = s; u.lkAt = now;
    const by = "u" + (u.nid || u.id);
    if (this.g.lockWarn) this.g.lockWarn(by, s, u.def.name, "MISSILE"); else this.recvLock(by, s, u.def.name, "MISSILE");
  }
  /* The warning on the driver's screen, and the tones. */
  alertStep(dt) {
    const el = this.warnEl || (this.warnEl = typeof document !== "undefined" && document.getElementById("mslWarn"));
    const now = performance.now() / 1000;
    let lock = 0, name = "", w = "MISSILE";
    if (this.locks) for (const [k, L] of this.locks) {
      if (now - L.at > 1.6) { this.locks.delete(k); continue; }
      if (L.s > lock) { lock = L.s; name = L.name; w = L.w; }
    }
    const inc = this.incoming, st = inc ? 3 : lock, A = this.g.audio;
    // tones: a slow pip while it locks, a warble once it has you, frantic with one in the air
    this.wbT = (this.wbT || 0) - dt;
    if (st && this.wbT <= 0 && A && A.beep) {
      if (st === 3) { this.wbHi = !this.wbHi; A.beep(this.wbHi ? 1500 : 1150, 0.05, 0.35); this.wbT = lerp(0.08, 0.3, clamp(inc.d / 160, 0, 1)); }
      else if (st === 2) { A.beep(1250, 0.09, 0.25); this.wbT = 0.13; }
      else { A.beep(880, 0.07, 0.22); this.wbT = 0.5; }
    }
    if (!st) this.wbT = 0;
    if (!el) return;
    const key = st + "|" + name + "|" + w + "|" + (inc ? Math.round(inc.d / 5) : 0);
    if (key !== this.warnKey) {
      this.warnKey = key;
      el.className = st ? "on s" + st : "";
      el.querySelector("b").textContent = st === 3 ? "MISSILE INCOMING" : st === 2 ? w + " LOCK" : st === 1 ? "LOCKING ON" : "";
      el.querySelector("span").textContent = st === 3 ? Math.round(inc.d) + " M" : name.toUpperCase();
    }
    if (inc) {
      // which way it's coming from, against the way the car is pointing (up = ahead)
      const T = inc.T, a = wrapAngle(Math.atan2(inc.x - T.x, inc.z - T.z) - (T.yaw || 0));
      el.querySelector("i").style.transform = "rotate(" + (-a).toFixed(3) + "rad)";
    }
  }
  /* Nothing solid between two points (buildings). */
  sight3(ax, ay, az, bx, by, bz) {
    const city = this.g.city, dx = bx - ax, dy = by - ay, dz = bz - az, n = Math.max(2, Math.ceil(Math.hypot(dx, dz) / 2));
    for (let i = 1; i < n; i++) {
      const t = i / n, y = ay + dy * t;
      for (const b of city.walls(ax + dx * t, az + dz * t, 0.2, _walls)) if (y < (b.h ?? 99) && y > (b.base || 0) - 0.5) return false;
    }
    return true;
  }

  // ── cops getting each other back on the road ──────────────────────────────
  /* A wrecked car that has landed gets a helper: the nearest unit that
     isn't busy on the car. It pulls up alongside and, a few seconds
     later, the wreck is back on its wheels. */
  reviveStep(dt) {
    for (const w of this.units) {
      if (!w.wreck || w.gone || w.puppet || w.local || w.parked || AIR_ROLES.has(w.role) || w.y > 0.05) continue;
      let m = w.medic && !w.medic.gone && !w.medic.wreck && w.medic.medicFor === w ? w.medic : null;
      w.helpT = (w.helpT || 0) + dt;
      if (!m && w.helpT < 20) {
        let bd = 140;
        for (const u of this.units) {
          if (u === w || u.gone || u.wreck || u.parked || u.local || u.puppet || u.medicFor || AIR_ROLES.has(u.role) || u.role === "artillery" || !(u.dist > 30)) continue;
          const d = Math.hypot(u.x - w.x, u.z - w.z);
          if (d < bd) { bd = d; m = u; }
        }
        if (m) { w.medic = m; m.medicFor = w; }
      }
      if (!m) continue;
      if (w.helpT > 20 || m.dist < 16) { m.medicFor = null; w.medic = null; continue; }   // the car is right there: back to the chase
      w.wreck = Math.max(w.wreck, 3);                         // keeps burning while help is on the way
      if (Math.hypot(m.x - w.x, m.z - w.z) < 11 && Math.hypot(m.vx, m.vz) < 4) {
        w.revT = (w.revT || 0) + dt;
        if (Math.random() < dt * 14) this.g.fx.spark(w.x + (Math.random() - 0.5) * 2, 0.7, w.z + (Math.random() - 0.5) * 2, 3, null, [0.5, 0.8, 1]);
        if (w.revT > 2.5) this.reviveUnit(w);
      }
    }
  }
  reviveUnit(w) {
    if (w.medic) w.medic.medicFor = null;
    w.medic = null; w.wreck = 0; w.revT = 0; w.helpT = 0;
    w.hp = w.def.hp * 0.5;
    w.mat.userData.dead = false;
    if (w.mat.userData.live) w.mat.userData.live.value = 1;
    w.mat.color.setRGB(1, 1, 1);
    w.lights = POLICE_LIGHTS.has(w.type);
    w.tumble = null; w.roll = 0; w.pitchV = 0; w.recoil = 0; w.mode = "chase";
    w.vx = 0; w.vz = 0; w.vy = 3; w.y = Math.max(w.y, 0.1); w.air = true;       // a hop back onto its wheels
    w.obj.rotation.set(0, w.yaw, 0);
    const fx = this.g.fx;
    fx.spark(w.x, 0.8, w.z, 18, null, [0.5, 0.8, 1]);
    fx.smokePuff(w.x, 0.6, w.z, 3, { s0: 0.8, s1: 3.5, life: 1.4, c: 0.4, a: 0.35, spread: 1, vy: 1 });
    this.g.audio && this.g.audio.crash && this.g.audio.crash(0.35, w.x, w.z);
  }

  // ── the frame ─────────────────────────────────────────────────────────────
  update(dt, cdt, p, stars) {
    this.record(p, dt);
    // "slow" means stopped for a moment, not just knocked down to a crawl by a hit
    this.slowT = Math.hypot(p.vx, p.vz) < 12 ? (this.slowT || 0) + dt : 0;
    const slow = this.slowT > 1.2;
    const near = this.units.filter(u => !u.gone && !u.wreck && !u.parked && !AIR_ROLES.has(u.role) && Math.hypot(u.x - p.x, u.z - p.z) < 30)
      .sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z));
    // box slots stick to whoever took them, so units don't swap places and circle
    const nearSet = new Set(near.slice(0, 6));
    for (const u of this.units) if (!slow || !nearSet.has(u)) u.slot = -1;
    if (slow) {
      const taken = new Set(near.map(u => u.slot).filter(s => s >= 0));
      for (const u of near) {
        if (u.slot >= 0 || taken.size >= 4) continue;
        // the free slot nearest this unit
        let best = -1, bd = 1e9;
        for (let k = 0; k < 4; k++) {
          if (taken.has(k)) continue;
          const a = p.yaw + [Math.PI / 2, -Math.PI / 2, 0, Math.PI][k], r = k < 2 ? 1.6 : 4.2;
          const d = Math.hypot(p.x + Math.sin(a) * r - u.x, p.z + Math.cos(a) * r - u.z);
          if (d < bd) { bd = d; best = k; }
        }
        u.slot = best; taken.add(best);
      }
    }
    this.director(cdt, stars, p);
    this.airPlan(p, stars);
    const city = this.g.city;
    for (const u of this.units) {
      if (u.gone) continue;
      u.age += cdt;
      const dx = u.x - p.x, dz = u.z - p.z, dist = Math.hypot(dx, dz);
      u.dist = dist;
      if (u.puppet || u.local) continue;                                           // someone else drives it (multiplayer)
      if (dist > 360 && u.role !== "jet" && u.role !== "gunship" && !u.wreck) { this.despawn(u); continue; }
      if (u.wreck) { this.wreckStep(u, cdt); continue; }
      if (u.dash) { this.dashStep(u, cdt, p); if (!u.gone && !u.wreck && u.hp <= 0) this.takedown(u); continue; }
      if (u.shoved) { this.pose(u, cdt, Math.hypot(u.vx, u.vz)); continue; }       // riding on the player's nose (main.js moves it)
      switch (u.role) {
        case "heli": this.heliStep(u, cdt, p); break;
        case "drone": this.droneStep(u, cdt, p); break;
        case "jet": this.jetStep(u, cdt, p); break;
        case "gunship": this.gunshipStep(u, cdt, p); break;
        default: this.groundStep(u, cdt, p, city);
      }
      if (!u.wreck && u.hp <= 0) this.takedown(u);
    }
    this.reviveStep(cdt);
    this.units = this.units.filter(u => !u.gone);
    this.separate();
    this.aimStep(cdt);
    this.shotsStep(dt, cdt, p);
    this.roadblockStep(cdt, p);
  }

  // ── ground brain ──────────────────────────────────────────────────────────
  /* Is the straight line from a to b free of buildings? */
  losClear(ax, az, bx, bz) {
    for (let k = 1; k < 6; k++) {
      const t = k / 6;
      if (this.g.city.walls(ax + (bx - ax) * t, az + (bz - az) * t, 0.8, _walls).length) return false;
    }
    return true;
  }
  /* Cut-off: which junction ahead will the player reach, and when? Pick
     the first one this unit can reach a little before them, ideally from
     a side street, and go and sit in it. Re-planned twice a second. */
  cutoff(u, p) {
    const city = this.g.city, sp = Math.hypot(p.vx, p.vz);
    if (sp < 14) return null;
    u.cutT = (u.cutT || 0) - 1 / 60;
    if (u.cut && (u.cutT > 0 || u.lunging)) return this.cutTarget(u, p);
    u.cutT = 0.5; u.cut = null; u.lunging = false; u.hitOff = undefined;
    const alongZ = Math.abs(p.vz) > Math.abs(p.vx);
    if (alongZ ? !city.onRoadZ(p.x) : !city.onRoadX(p.z)) return null;
    const dir = Math.sign(alongZ ? p.vz : p.vx);
    const run = alongZ ? p.z : p.x, line = city.roadLine(alongZ ? p.x : p.z);
    const first = dir > 0 ? Math.floor(run / P) + 1 : Math.ceil(run / P) - 1;
    const top = Math.max(u.def.speed, 54.5) * 0.85;
    for (let k = 0; k < 5; k++) {
      const jr = (first + dir * k) * P;
      const jx = alongZ ? line : jr, jz = alongZ ? jr : line;
      const tP = Math.abs(jr - run) / sp;
      if (tP < 1.2) continue;                                   // too close to set up
      const tU = (Math.abs(u.x - jx) + Math.abs(u.z - jz)) / top;
      // coming up behind the player on their own road is not a cut-off
      const behindOnRoad = (alongZ ? Math.abs(u.x - line) < R : Math.abs(u.z - line) < R) && ((alongZ ? u.z - run : u.x - run) * dir < 0);
      if (behindOnRoad) return null;
      if (tU < tP - 0.4) { u.cut = { x: jx, z: jz, tP, at: this.histT, alongZ }; u.goal = u.goal || this.goal(); return this.cutTarget(u, p); }
    }
    return null;
  }
  ambush(p) {
    const city = this.g.city, sp = Math.hypot(p.vx, p.vz);
    if (sp < 18) return;
    if (this.g.weave) return this.weaveAmbush(p, this.g.weave);
    const alongZ = Math.abs(p.vz) > Math.abs(p.vx);
    if (alongZ ? !city.onRoadZ(p.x) : !city.onRoadX(p.z)) return;
    const dir = Math.sign(alongZ ? p.vz : p.vx), run = alongZ ? p.z : p.x, line = city.roadLine(alongZ ? p.x : p.z);
    // the first junction at least ~2.5 s away
    let jr = (dir > 0 ? Math.floor(run / P) + 1 : Math.ceil(run / P) - 1) * P;
    while ((jr - run) * dir < sp * 2.5) jr += dir * P;
    const jx = alongZ ? line : jr, jz = alongZ ? jr : line;
    const side = this.r() < 0.5 ? -1 : 1, wait = this.g.skills && this.g.skills.boost ? 14 : 24;
    const sx = alongZ ? jx + side * wait : jx, sz = alongZ ? jz : jz + side * wait;
    if (this.g.city.walls(sx, sz, 3).length) return;
    const pool = this.rosterFor(this.g.stars, false).filter(([t]) => ["car", "hover", "chrono"].includes(UNITS[t].role));
    const t = this.pick(pool.length ? pool : [["cruiser", 1]]);
    const u = this.spawn(t, { x: sx, z: sz, yaw: Math.atan2(jx - sx, jz - sz) }, { mode: "intercept" });
    if (!u) return;
    u.vx = u.vz = 0; u.ambush = true; u.goal = this.goal();
    u.cut = { x: jx, z: jz, alongZ }; u.cutT = 9;
  }
  /* A weaver crosses the junctions along their diagonal: wait at the one
     they'll pass in about three seconds, on a street they'll leave by. */
  weaveAmbush(p, W) {
    const city = this.g.city;
    const t = 3 + this.r() * 0.8;
    const jx = city.roadLine(p.x + W.dx * W.v * t), jz = city.roadLine(p.z + W.dz * W.v * t);
    if (((jx - p.x) * W.dx + (jz - p.z) * W.dz) < W.v * 1.8) return;           // too close to set up
    // the two ways out of that junction along the weave
    const outs = [{ x: Math.sign(W.dx) || 1, z: 0 }, { x: 0, z: Math.sign(W.dz) || 1 }];
    const o = outs[this.r() < Math.abs(W.dx) / (Math.abs(W.dx) + Math.abs(W.dz)) ? 0 : 1];
    const wait = this.g.skills && this.g.skills.boost ? 14 : 24;
    const sx = jx + o.x * wait, sz = jz + o.z * wait;
    if (city.walls(sx, sz, 3).length) return;
    const pool = this.rosterFor(this.g.stars, false).filter(([t]) => ["car", "hover", "chrono"].includes(UNITS[t].role));
    const u = this.spawn(this.pick(pool.length ? pool : [["cruiser", 1]]), { x: sx, z: sz, yaw: Math.atan2(jx - sx, jz - sz) }, { mode: "intercept" });
    if (!u) return;
    u.vx = u.vz = 0; u.ambush = true; u.goal = this.goal();
    u.cut = { x: jx, z: jz, alongZ: o.x !== 0 }; u.cutT = 9;
  }
  goal() { return GOALS[Math.min(2, Math.floor(this.r() * 3))]; }
  /* Seconds to cover d metres from the current speed with the lunge's acceleration. */
  dashTime(u, d) {
    const a = u.def.accel * 1.3 * LUNGE_ACC, v0 = Math.max(0, u.vx * Math.sin(u.yaw) + u.vz * Math.cos(u.yaw));
    const vmax = Math.max(Math.max(u.def.speed, 54.5), 58) * 1.3;
    const tUp = Math.max(0, (vmax - v0) / a), dUp = v0 * tUp + 0.5 * a * tUp * tUp;
    if (d > dUp) return tUp + (d - dUp) / vmax;                 // tops out on the way
    return (-v0 + Math.sqrt(v0 * v0 + 2 * a * d)) / a;
  }
  cutTarget(u, p) {
    const c = u.cut, sp = Math.hypot(p.vx, p.vz);
    const arrive = Math.hypot(c.x - p.x, c.z - p.z) / Math.max(sp, 1);
    const ahead = ((c.x - p.x) * p.vx + (c.z - p.z) * p.vz) > 0;
    // they went past it or turned off -- or the lunge has run its course
    if (!ahead && !u.lunging || u.lunging && (u.lungeT = (u.lungeT || 0) + 1 / 60) > 2.5) {
      u.cut = null; u.lunging = false; u.lungeT = 0; u.hitOff = undefined; u.goal = null; u.mode = "chase"; return null;
    }
    const goal = u.goal || "block";
    if (!u.lunging) {
      // a blocker waits in the lane; the others wait up the side street, to come in at the flank
      const side = c.alongZ ? Math.sign(u.x - c.x || 1) : Math.sign(u.z - c.z || 1);
      const hold = goal === "block" ? c : (c.alongZ ? { x: c.x + side * 18, z: c.z } : { x: c.x, z: c.z + side * 18 });
      // go the moment the dash gets there in time (under Surge the police clock runs at half speed)
      const myArrive = this.dashTime(u, Math.hypot(c.x - u.x, c.z - u.z)) * (this.g.skills && this.g.skills.boost ? 2 : 1);
      const atHold = Math.hypot(hold.x - u.x, hold.z - u.z) < 12;
      if (arrive > myArrive + (goal === "block" ? 0.7 : 0.05) || !atHold && !u.ambush && arrive > 1.6) {
        return u.ambush ? { x: u.x, z: u.z, cut: true, hold: true, arrive } : { x: hold.x, z: hold.z, cut: true, arrive };
      }
      u.lunging = true; u.lungeT = 0;
    }
    // a blocker parks across whichever lane the car is actually in
    if (goal === "block") return c.alongZ ? { x: p.x, z: c.z, block: true } : { x: c.x, z: p.z, block: true };
    // pin: the middle of the car; spin: a front or back corner. Lead it.
    if (u.hitOff === undefined) u.hitOff = goal === "pin" ? 0 : (this.r() < 0.5 ? -0.9 : 1.3);
    // how long the dash takes, accelerating, to where the car will be by then
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
    let t = 0;
    // (it's the nose that lands, half a car before the centre gets there)
    const reach = u.len * 0.5 + 0.9;
    for (let k = 0; k < 4; k++) t = Math.min(1.5, this.dashTime(u, Math.max(0, Math.hypot(p.x + p.vx * t + fx * u.hitOff - u.x, p.z + p.vz * t + fz * u.hitOff - u.z) - reach)));
    return { x: p.x + p.vx * t + fx * u.hitOff, z: p.z + p.vz * t + fz * u.hitOff, lunge: true };
  }
  target(u, p) {
    const psp = Math.hypot(p.vx, p.vz);
    // a slow player gets surrounded: each unit takes a side
    if (u.dist < 28 && psp < 12 && this.slowT > 1.2 && !u.parked) {
      // left, right, ahead, behind -- pushed in tight; extras go for the car itself
      // each slot is right up against the car without driving into it: closing
      // every side is what traps you, not one cop leaning on the door
      if (u.slot < 0) { const d = Math.max(0.1, u.dist); return { x: p.x + (u.x - p.x) / d * 7, z: p.z + (u.z - p.z) / d * 7, box: true }; }
      const a = p.yaw + [Math.PI / 2, -Math.PI / 2, 0, Math.PI][u.slot], r = u.slot < 2 ? 1.6 : 4.2;
      return { x: p.x + Math.sin(a) * r, z: p.z + Math.cos(a) * r, box: true };
    }
    // a driver holding a straight line is easy to read: units ahead commit to the cut-off
    if (this.g.predictable && u.id % 2 === 0 && u.mode === "chase" && !u.parked && u.dist > 50 && ((u.x - p.x) * p.vx + (u.z - p.z) * p.vz) > -20) u.mode = "intercept";
    if (u.mode === "intercept") {
      const c = this.cutoff(u, p);
      if (c) return c;
      if (u.dist < 40) u.mode = "chase";
      // nothing reachable in time: aim along where they are heading
      const tAhead = clamp(u.dist / Math.max(20, u.def.speed), 1.5, 5.5);
      return { x: p.x + p.vx * tAhead, z: p.z + p.vz * tAhead };
    }
    return this.perceived(u.def.react) || { x: p.x, z: p.z };
  }

  /* The street point nearest an off-road spot that can see into it
     (cached: every unit asks about the same spot). */
  entryTo(T) {
    const city = this.g.city, key = Math.round(T.x / 3) + "," + Math.round(T.z / 3);
    if (this.entryKey === key) return this.entryVal;
    let best = null, bd = 1e9;
    const lx = city.roadLine(T.x), lz = city.roadLine(T.z);
    const cands = [
      { x: lx, z: T.z }, { x: lx + (T.x > lx ? P : -P), z: T.z },
      { x: T.x, z: lz }, { x: T.x, z: lz + (T.z > lz ? P : -P) }
    ];
    for (const c of cands) {
      const d = Math.hypot(c.x - T.x, c.z - T.z) + (this.losClear(c.x, c.z, T.x, T.z) ? 0 : 500);
      if (d < bd) { bd = d; best = c; }
    }
    this.entryKey = key; this.entryVal = best;
    return best;
  }

  groundStep(u, dt, p, city) {
    if (u.parked) { this.parkedStep(u, dt, p); return; }
    const def = u.def;
    if (u.role === "chrono") {
      u.warpT -= dt;
      if (u.warpT <= 0 && u.dist > 30) { this.chronoWarp(u, p); u.warpT = 7 + this.r() * 5; }
    }
    // artillery keeps its distance
    let keepBack = 0;
    if (u.role === "artillery") keepBack = 95;

    let T;
    if (u.rampRun) {
      const rr = u.rampRun;
      rr.t -= dt;
      if (rr.t <= 0 && !u.air) { u.rampRun = null; u.mode = "chase"; }
      T = { x: u.x + rr.dx * 60, z: u.z + rr.dz * 60, ramp: true, v: rr.v };
    }
    if (!T && u.recoil > 0) {
      u.recoil -= dt;
      const d = Math.max(0.1, Math.hypot(u.x - p.x, u.z - p.z));
      T = { x: u.x + (u.x - p.x) / d * 20, z: u.z + (u.z - p.z) / d * 20, recoil: true };
    }
    if (u.medicFor && (u.medicFor.gone || !u.medicFor.wreck)) u.medicFor = null;
    if (!T && u.medicFor) T = { x: u.medicFor.x, z: u.medicFor.z, rev: true };
    if (!T) T = this.target(u, p);
    // The player off the road -- tucked in an alley, a plaza, a gap between
    // buildings: drive to the street opening that looks in on them, then
    // straight in. (Routing junction to junction at them never gets there.)
    let RT = T, offRoad = !T.ramp && !T.recoil && !city.isRoad(T.x, T.z);
    if (offRoad) {
      const dDirect = Math.hypot(T.x - u.x, T.z - u.z);
      if (dDirect < 70 && this.losClear(u.x, u.z, T.x, T.z)) offRoad = false;
      else if (T.rev) {
        // a wreck thrown off the street: the nearest bit of road beside it
        const dx = Math.abs(T.x - city.roadLine(T.x)), dz = Math.abs(T.z - city.roadLine(T.z));
        RT = dx < dz ? { x: city.roadLine(T.x), z: T.z } : { x: T.x, z: city.roadLine(T.z) };
      } else RT = this.entryTo(T) || T;
    }
    const fx = Math.sin(u.yaw), fz = Math.cos(u.yaw);
    let aimX, aimZ;
    const sameZ = city.onRoadZ(u.x) && city.onRoadZ(RT.x) && Math.abs(city.roadLine(u.x) - city.roadLine(RT.x)) < 1;
    const sameX = city.onRoadX(u.z) && city.onRoadX(RT.z) && Math.abs(city.roadLine(u.z) - city.roadLine(RT.z)) < 1;
    const dT = Math.hypot(RT.x - u.x, RT.z - u.z);
    let turnAhead = false, wpDist = 99;
    const inView = !city.isRoad(T.x, T.z) && !offRoad;          // off-road target, in sight and in reach: go straight at it
    if (inView) { aimX = T.x; aimZ = T.z; u.wp = null; }
    else if ((dT < 24 || u.hover && dT < 60) && this.losClear(u.x, u.z, RT.x, RT.z) || sameZ || sameX) { aimX = RT.x; aimZ = RT.z; u.wp = null; }
    else {
      // plan: next junction, then which way out of it
      const inX = city.onRoadX(u.z), inZ = city.onRoadZ(u.x);
      if (!u.wp || Math.hypot(u.wp.x - u.x, u.wp.z - u.z) < 9) {
        const ix = city.roadLine(u.x), iz = city.roadLine(u.z);
        if (inX && inZ) {
          // at a junction: leave along the axis that closes the bigger gap
          const ex = RT.x - ix, ez = RT.z - iz;
          const curAlongZ = Math.abs(fz) > Math.abs(fx);
          let goZ = Math.abs(ez) > Math.abs(ex);
          if (Math.abs(Math.abs(ez) - Math.abs(ex)) < 25) goZ = curAlongZ;   // hysteresis
          u.wp = goZ ? { x: ix, z: iz + Math.sign(ez || fz) * P } : { x: ix + Math.sign(ex || fx) * P, z: iz };
        } else if (inZ) {
          const behind = (RT.z - u.z) * fz < 0 && Math.abs(RT.z - u.z) > 45;
          const dirZ = behind ? -Math.sign(fz || 1) : Math.sign(fz || 1);
          u.wp = { x: city.roadLine(u.x), z: (Math.floor(u.z / P) + (dirZ > 0 ? 1 : 0)) * P };
          if ((u.wp.z - u.z) * dirZ < 2) u.wp.z += dirZ * P;
        } else if (inX) {
          const behind = (RT.x - u.x) * fx < 0 && Math.abs(RT.x - u.x) > 45;
          const dirX = behind ? -Math.sign(fx || 1) : Math.sign(fx || 1);
          u.wp = { x: (Math.floor(u.x / P) + (dirX > 0 ? 1 : 0)) * P, z: city.roadLine(u.z) };
          if ((u.wp.x - u.x) * dirX < 2) u.wp.x += dirX * P;
        } else {
          // off the road (pushed into a plaza): head for the nearest junction
          const dx = Math.abs(u.x - city.roadLine(u.x)), dz = Math.abs(u.z - city.roadLine(u.z));
          u.wp = dx < dz ? { x: city.roadLine(u.x), z: u.z + fz * 6 } : { x: u.x + fx * 6, z: city.roadLine(u.z) };
        }
      }
      aimX = u.wp.x; aimZ = u.wp.z;
      wpDist = Math.hypot(aimX - u.x, aimZ - u.z);
      // will we have to turn there?
      const ex = RT.x - aimX, ez = RT.z - aimZ;
      const outZ = Math.abs(ez) > Math.abs(ex);
      const nowZ = Math.abs(fz) > Math.abs(fx);
      turnAhead = outZ !== nowZ;
    }
    // steer
    let want = Math.atan2(aimX - u.x, aimZ - u.z);
    if (city.walls(u.x + fx * 7, u.z + fz * 7, 0.9, _walls).length) {
      const onZ = Math.abs(u.x - city.roadLine(u.x)) < Math.abs(u.z - city.roadLine(u.z));
      const rx = onZ ? city.roadLine(u.x) : u.x + fx * 10, rz = onZ ? u.z + fz * 10 : city.roadLine(u.z);
      want = Math.atan2(rx - u.x, rz - u.z);
      u.wp = null;
    }
    const err = wrapAngle(want - u.yaw);
    u.steer = u.air ? 0 : damp(u.steer, clamp(err * 2.4, -1, 1), 8, dt);
    const sp = Math.hypot(u.vx, u.vz);
    let vf = u.vx * fx + u.vz * fz, vs = u.vx * Math.cos(u.yaw) - u.vz * Math.sin(u.yaw);
    // speed plan
    const light = (def.mass || 1) < 2.5 && (u.role === "car" || u.role === "moto" || u.hover);
    const top = light ? Math.max(def.speed, 54.5) : def.speed;
    let targetV = top;
    if (turnAhead) { const turnV = 17, brakeD = Math.max(0, (vf * vf - turnV * turnV) / (2 * 18)) + 6; if (wpDist < brakeD) targetV = turnV; }
    if (Math.abs(err) > 1.2) targetV = Math.min(targetV, 12);
    if (keepBack && u.dist < keepBack) targetV = u.dist < keepBack * 0.7 ? -6 : 4;
    // out of position -- the car isn't just ahead of it or right on it: a
    // burst of speed to get back into the chase
    const offA = Math.abs(wrapAngle(Math.atan2(p.x - u.x, p.z - u.z) - u.yaw));
    u.catchUp = !keepBack && !T.cut && !T.box && !T.rev && !T.ramp && !T.recoil && u.dist > 10 && !(offA < 0.6 && u.dist < 45);
    if (u.catchUp) targetV *= 1.4;
    const psp = Math.hypot(p.vx, p.vz);
    // brake in time to arrive at the player's speed rather than plough through
    const arrive = psp + Math.sqrt(2 * 16 * Math.max(0, u.dist - 5));
    if (T.box) targetV = Math.min(top, Math.max(1.5, dT * 2.2), psp + Math.sqrt(2 * 16 * Math.max(0, u.dist - 3)) + 1.2);   // ease in all the way to the car and lean on it, gently
    else if (T.cut) targetV = dT < 10 ? 0 : Math.min(top, Math.sqrt(2 * 18 * Math.max(0, dT - 4)) + 2);
    else if (T.rev) targetV = Math.min(top, Math.max(0, (dT - 5) * 1.8));
    else if (T.lunge) targetV = Math.max(top, 58) * 1.3;
    else if (T.block) targetV = Math.min(Math.max(top, 58) * 1.3, Math.sqrt(2 * 40 * Math.max(0, dT - 1.5)));
    else if (u.dist < 30 && psp > 15 && Math.abs(err) < 0.4) targetV = top * 1.05;   // ram a moving car
    else targetV = Math.min(targetV, arrive * 1.15);
    // ahead of the player on their road and facing them: stop across it
    const ahead = ((u.x - p.x) * p.vx + (u.z - p.z) * p.vz) > 0;
    if (!T.lunge && !T.cut && !T.block && !T.ramp && !T.rev && ahead && u.dist < 60 && psp > 10 && ((u.vx * (p.x - u.x) + u.vz * (p.z - u.z)) > 0) && (sameZ || sameX)) targetV = Math.min(targetV, Math.max(0, (u.dist - 14) * 0.9));
    if (T.box && dT < 14 && Math.abs(err) > 1.7) {
      // the spot is behind: back into it rather than drive a lap to turn round
      targetV = -Math.min(7, dT * 1.6);
      u.steer = damp(u.steer, -clamp(wrapAngle(err + Math.PI) * 2.4, -1, 1), 10, dt);
      u.stuckT = 0; u.revT = 0;
    } else if (u.revT > 0) {
      u.revT -= dt; targetV = -9;
      u.steer = damp(u.steer, -clamp(err * 2.4, -1, 1), 10, dt);      // back the nose round toward the target
    } else {
      u.stuckT = Math.abs(vf) < 1.2 && targetV > 3 ? (u.stuckT || 0) + dt : 0;
      if (u.stuckT > 1.0 || (Math.abs(err) > 2.3 && u.dist < 18 && !T.box)) { u.revT = 1.2; u.stuckT = 0; }
    }
    if (T.ramp) targetV = T.v;
    if (T.recoil) targetV = Math.min(targetV, 5);
    if (u.air) targetV = vf;                                     // nothing to push against in the air
    const commit = T.lunge || T.block || T.ramp;
    if (vf < targetV) vf = Math.min(targetV, vf + def.accel * 1.3 * (commit ? LUNGE_ACC : u.catchUp ? 1.7 : 1) * dt);
    if (!u.local && !u.puppet) u.boosting = u.catchUp && vf > 18;
    else vf = Math.max(targetV, vf - (T.block ? 45 : 22) * dt);
    // yaw and grip, like the player's car but simpler
    const yawMax = lerp(2.2, 1.15, smooth(10, 50, sp)) * smooth(0, 6, sp);
    u.yawRate = damp(u.yawRate, u.steer * yawMax * Math.sign(vf || 1), 7, dt);
    u.yaw = wrapAngle(u.yaw + u.yawRate * dt);
    vs *= Math.exp(-(def.grip || 7) * dt);
    const nfx = Math.sin(u.yaw), nfz = Math.cos(u.yaw);
    u.vx = nfx * vf + Math.cos(u.yaw) * vs; u.vz = nfz * vf - Math.sin(u.yaw) * vs;
    u.x += u.vx * dt; u.z += u.vz * dt;
    // ground
    if (u.hover) { u.y = 0.55 + Math.sin(u.age * 2.3 + u.id) * 0.12; }
    else {
      const g = city.groundAt(u.x, u.z);
      // a ramp taken fast throws a car, same as the player's (the heavy stuff just rolls over it)
      let launch = false;
      if (!u.air && (def.mass || 1) < 3) {              // was on the road (or ramp) last step
        const ramp = city.rampAt(u.x, u.z);
        const along = ramp ? (ramp.axis === "z" ? u.vz : u.vx) : 0, du = ramp ? (ramp.axis === "z" ? u.z - ramp.z : u.x - ramp.x) : 0;
        if (ramp && du * along < 0 && Math.abs(along) > 4) u.rampV = Math.abs(along) * (ramp.H / (ramp.L / 2));
        else if (u.rampV && ramp) { launch = true; u.vy = u.rampV * (u.rampRun ? u.rampRun.k : 1.1) + 2.5; u.y = Math.max(u.y, g) + 0.06; u.rampV = 0; }
        else u.rampV = 0;
      }
      if (u.y > g + 0.05 || launch) { u.air = true; u.vy -= 22 * dt; u.y += u.vy * dt; if (u.y < g) { u.y = g; u.vy = 0; u.air = false; } }
      else { const prev = u.y; u.y = g; u.vy = (g - prev) / dt * 0.5; u.air = false; }
    }
    // walls
    city.walls(u.x, u.z, u.len * 0.6 + 1, _walls);
    for (const off of [u.len * 0.32, -u.len * 0.32]) {
      const cx = u.x + nfx * off, cz = u.z + nfz * off;
      for (const b of _walls) {
        const px = clamp(cx, b.x0, b.x1), pz = clamp(cz, b.z0, b.z1);
        const ddx = cx - px, ddz = cz - pz, d = Math.hypot(ddx, ddz);
        if (d >= u.rad || d < 1e-6) continue;
        const nx = ddx / d, nz = ddz / d, pen = u.rad - d;
        u.x += nx * pen; u.z += nz * pen;
        const vn = u.vx * nx + u.vz * nz;
        if (vn < 0) {
          u.vx -= nx * vn * 1.3; u.vz -= nz * vn * 1.3;
          if (-vn > 14) { u.hp -= (-vn - 14) * 1.6 / Math.sqrt(def.mass || 1); this.g.fx.spark(cx, 0.6, cz, 6); }
        }
      }
    }
    // guns
    if (u.role === "gun" || (u.role === "hover" && def.cannon)) this.gunnery(u, dt, p);
    if (u.role === "artillery") this.artillery(u, dt, p);
    this.pose(u, dt, vf);
  }

  parkedStep(u, dt, p) {
    u.vx *= Math.exp(-3 * dt); u.vz *= Math.exp(-3 * dt);
    u.x += u.vx * dt; u.z += u.vz * dt;
    // once the player is past, the block peels off and gives chase
    if (u.dist > 40 && u.age > 6 && u.rbPassed) { u.parked = false; u.mode = "chase"; }
    this.pose(u, dt, 0);
  }

  gunnery(u, dt, p) {
    const aim = Math.atan2(p.x - u.x, p.z - u.z);
    u.aim = u.aim === undefined ? u.yaw : u.aim + clamp(wrapAngle(aim - u.aim), -1.6 * dt, 1.6 * dt);
    if (u.h.turret) u.h.turret.rotation.y = wrapAngle(u.aim - u.yaw);
    u.fireT -= dt;
    const def = u.def;
    // machine guns reach further than the big guns
    if (u.dist > (def.main || def.cannon ? 85 : 135) || u.fireT > 0) return;
    if (Math.abs(wrapAngle(aim - u.aim)) > 0.15) return;
    if (def.main) {
      // big gun: lead the target a little, splash on impact
      const lead = u.dist / 120 + 1.0;
      this.warn(u, p.x + p.vx * lead * 0.8, p.z + p.vz * lead * 0.8, 1.0, (x, z) => this.cannon(u, x, z, 34, 6), 6);
      u.fireT = 5.5 + this.r() * 1.5;
    } else if (def.cannon) {
      const tx = p.x + p.vx * 1.0, tz = p.z + p.vz * 1.0;
      this.warn(u, tx, tz, 0.8, (x, z) => { for (let k = 0; k < 3; k++) this.cannon(u, x + (this.r() - 0.5) * 3, z + (this.r() - 0.5) * 3, 9, 3.5); }, 3.5);
      u.fireT = 4.0;
    } else {
      // machine gun burst
      this.warn(u, p.x + p.vx * 0.7, p.z + p.vz * 0.7, 0.7, (x, z) => { for (let k = 0; k < 6; k++) this.bullet(u, x + (this.r() - 0.5) * 1.5, 0.8, z + (this.r() - 0.5) * 1.5, 2, 4, [1, 0.8, 0.4]); this.g.audio && this.g.audio.gunBurst && this.g.audio.gunBurst(u.x, u.z, 6); });
      u.fireT = 2.6 + this.r();
    }
  }

  artillery(u, dt, p) {
    u.fireT -= dt;
    if (u.fireT > 0 || u.dist > 260) return;
    if (u.h.barrel) raiseBarrel(u.h.barrel, 0.6);
    if (u.type === "mlrs") {
      // a salvo walked along where the player is heading, the rockets
      // leaving their tubes one after another
      for (let k = 0; k < 8; k++) {
        const t = Math.max(3, u.dist / 120) + k * 0.3, gap = k * 0.26, ox = (this.r() - 0.5) * 8, oz = (this.r() - 0.5) * 8, tx = p.x + p.vx * t + ox, tz = p.z + p.vz * t + oz;
        this.queue(gap, () => { if (!u.gone && !u.wreck) this.shell(tx, tz, t - gap, 5.5, 17, u); });
      }
      u.fireT = 9 + this.r() * 3;
    } else {
      const t = 2.6;
      this.shell(p.x + p.vx * t, p.z + p.vz * t, t, 8, 38, u);
      u.fireT = 6 + this.r() * 2;
    }
    this.g.fx.muzzle(u.x, 3, u.z);
    this.g.audio && this.g.audio.cannon(u.x, u.z, true);
  }

  chronoWarp(u, p) {
    // the hunter steps through time to where you are about to be
    const path = [{ x: u.x, y: u.y, z: u.z, yaw: u.yaw }];
    const tx = p.x + p.vx * 1.8, tz = p.z + p.vz * 1.8;
    const city = this.g.city;
    if (city.walls(tx, tz, 2).length) return;
    for (let k = 1; k <= 8; k++) path.push({ x: lerp(u.x, tx, k / 8), y: u.y, z: lerp(u.z, tz, k / 8), yaw: u.yaw });
    u.x = tx; u.z = tz; u.yaw = Math.atan2(p.x - tx, p.z - tz) + Math.PI;
    const sp = Math.hypot(p.vx, p.vz); u.vx = Math.sin(u.yaw) * sp * 0.5; u.vz = Math.cos(u.yaw) * sp * 0.5;
    this.g.fx.mirage(path, true);
    this.g.fx.shockwave(tx, u.y, tz, true);
    this.g.audio && this.g.audio.timeStop(true, 0.6);
    this.g.say && this.g.say("CHRONO HUNTER", "warn");
  }

  // ── air brains ────────────────────────────────────────────────────────────
  heliStep(u, dt, p) {
    const T = this.perceived(0.4) || p;
    const behind = Math.atan2(p.vx, p.vz);
    let tx = T.x - Math.sin(behind) * 18, tz = T.z - Math.cos(behind) * 18, ty = (u.type === "heavyheli" ? 30 : 24) + Math.max(0, p.y);
    if (u.retreat) {
      // climb out and away, then gone
      const ax = u.x - p.x, az = u.z - p.z, ad = Math.hypot(ax, az) || 1;
      tx = u.x + ax / ad * 60; tz = u.z + az / ad * 60; ty = u.y + 20;
      if (u.dist > 220 || u.y > 120) { this.despawn(u); return; }
    }
    const k = u.def.accel;
    u.vx += clamp((tx - u.x) * 0.8 - u.vx, -k, k) * dt * 1.5;
    u.vz += clamp((tz - u.z) * 0.8 - u.vz, -k, k) * dt * 1.5;
    const sp = Math.hypot(u.vx, u.vz), max = u.def.speed;
    if (sp > max) { u.vx *= max / sp; u.vz *= max / sp; }
    u.x += u.vx * dt; u.z += u.vz * dt;
    u.y = damp(u.y, ty, 1.2, dt);
    const face = Math.atan2(p.x - u.x, p.z - u.z);
    u.yaw = u.yaw + wrapAngle(face - u.yaw) * Math.min(1, dt * 1.5);
    // nose dips into the direction of travel
    u.obj.rotation.set(0, 0, 0);
    u.tilt = { x: clamp((u.vx * Math.sin(u.yaw) + u.vz * Math.cos(u.yaw)) * 0.012, -0.3, 0.3), z: clamp(-(u.vx * Math.cos(u.yaw) - u.vz * Math.sin(u.yaw)) * 0.01, -0.3, 0.3) };
    // searchlight on the player
    u.spot = { x: damp(u.spot ? u.spot.x : p.x, p.x, 3, dt), z: damp(u.spot ? u.spot.z : p.z, p.z, 3, dt) };
    if (u.def.rockets) {
      // missiles need a lock first: the car held in its sights a second
      u.fireT -= dt;
      const seen = !u.retreat && u.dist < 150 && this.sight3(u.x, u.y - 1, u.z, p.x, (p.y || 0) + 0.8, p.z);
      u.lockT = seen ? (u.lockT || 0) + dt : Math.max(0, (u.lockT || 0) - dt * 2);
      const st = u.lockT >= 1.2 ? 2 : u.lockT > 0.05 ? 1 : 0;
      this.lockAlert(u, st);
      const tgt = this.ctxId === undefined ? 0 : this.ctxId;
      if (st === 2 && u.fireT <= 0) { this.missile(u, tgt, 18, p); u.salvo = { t: 0.25, tgt }; u.fireT = 6; }
      if (u.salvo && (u.salvo.t -= dt) <= 0) { this.missile(u, u.salvo.tgt, 18, p); u.salvo = null; }
    } else if (u.def.guns && !u.retreat) {
      u.fireT -= dt;
      if (u.fireT <= 0 && u.dist < 140) {
        { this.warn(u, p.x + p.vx * 0.7, p.z + p.vz * 0.7, 0.75, (x, z) => { for (let k = 0; k < 8; k++) this.bullet(u, x + (this.r() - 0.5) * 2, 0.8, z + (this.r() - 0.5) * 2, 1.8, 4, [1, 0.6, 0.3]); this.g.audio && this.g.audio.gunBurst && this.g.audio.gunBurst(u.x, u.z, 8); }); u.fireT = 3.2; }
      }
    }
    this.pose(u, dt, sp);
  }
  droneStep(u, dt, p) {
    const tx = p.x - Math.sin(p.yaw) * 4, tz = p.z - Math.cos(p.yaw) * 4;
    const k = u.def.accel;
    u.vx += clamp((tx - u.x) * 2 - u.vx, -k, k) * dt * 2;
    u.vz += clamp((tz - u.z) * 2 - u.vz, -k, k) * dt * 2;
    const sp = Math.hypot(u.vx, u.vz), max = u.def.speed;
    if (sp > max) { u.vx *= max / sp; u.vz *= max / sp; }
    u.x += u.vx * dt; u.z += u.vz * dt;
    u.y = damp(u.y, 4.5 + Math.sin(u.age * 3) * 0.4, 2, dt);
    u.yaw = Math.atan2(u.vx, u.vz);
    u.tilt = { x: clamp(sp * 0.01, 0, 0.35), z: 0 };
    u.fireT -= dt;
    if (u.dist < 7 && u.fireT <= 0) {
      u.fireT = 2.2;
      this.g.damage(4, "zap");
      const pts = []; for (let i = 0; i <= 6; i++) { const t = i / 6; pts.push({ x: lerp(u.x, p.x, t) + (Math.random() - 0.5) * 0.6, y: lerp(u.y, p.y + 0.8, t) + (Math.random() - 0.5) * 0.4, z: lerp(u.z, p.z, t) + (Math.random() - 0.5) * 0.6 }); }
      this.g.fx.rib.add(pts, 0.12, 1.5, 2.5, 5, 1, 0.12);
      this.g.audio && this.g.audio.zap();
    }
    this.pose(u, dt, sp);
  }
  jetStep(u, dt, p) {
    const R = u.run;
    if (!R) { this.despawn(u); return; }
    if (R.phase === "away") {
      // turning round out of sight
      if ((R.wait -= dt) > 0) return;
      if (R.passes >= R.max) { this.despawn(u); return; }
      this.jetPass(u, p);
    }
    const fx = Math.sin(R.dir), fz = Math.cos(R.dir);
    const pv = p.vx * fx + p.vz * fz;
    const along = (p.x - u.x) * fx + (p.z - u.z) * fz;               // the car, ahead of the nose
    const lat = (p.x - u.x) * fz - (p.z - u.z) * fx;                 // and off to its right
    const gy = Math.max(0, p.y);
    let ty, V = Math.max(u.V, pv + 45);                               // never down at the car's pace
    if (R.phase === "in") {
      // slip sideways onto the car's lane while it's still coming, then commit
      const want = along > 60 ? clamp(lat * 1.5, -16, 16) : 0;
      u.slide = damp(u.slide, want, 2.5, dt);
      ty = gy + (along > 520 ? 120 : R.attack === "strafe" ? 34 : 52);
      if (R.attack === "strafe" && along < 300 && along > 40) {
        // a burst that walks up the road, through the car and out the far side
        if (!R.burst) { R.burst = true; this.g.audio && this.g.audio.gunRun && this.g.audio.gunRun(u); }
        if (u.age >= R.next) {
          const k = clamp((300 - along) / 260, 0, 1);
          const t = 0.25, walk = lerp(-34, 22, k);
          const tx = p.x + p.vx * t + fx * walk + fz * (this.r() - 0.5) * 2.6;
          const tz = p.z + p.vz * t + fz * walk - fx * (this.r() - 0.5) * 2.6;
          this.round(u, tx, tz, 4, R.fired % 3 === 0);
          if (R.fired % 2 === 0) this.g.fx.muzzle(u.x + fx * 5, u.y - 0.4, u.z + fz * 5);
          R.fired++; R.next = u.age + 0.032;
        }
      }
      if (R.attack === "bomb" && along < 110 && !R.fired) {
        // a stick of six laid down the street across where the car will be
        R.fired = 6;
        for (let k = 0; k < 6; k++) {
          const d = 1.3 + k * 0.07, off = (k - 2.5) * 9;
          this.shell(p.x + p.vx * d + fx * off, p.z + p.vz * d + fz * off, d, 6, 24, u);
        }
        this.g.audio && this.g.audio.whoosh && this.g.audio.whoosh(u.x, u.z);
      }
      if (along < -40) { R.phase = "out"; R.passes++; }
    } else {
      // out: burners on, climbing away past the towers
      V = Math.max(V, u.V + 35);
      u.slide = damp(u.slide, 0, 2, dt);
      ty = gy + 220;
      if (Math.hypot(u.x - p.x, u.z - p.z) > 650) { R.phase = "away"; R.wait = R.station ? 4 + this.r() * 5 : 2 + this.r() * 3; }
    }
    // a player who's somehow left it miles behind: start the pass again
    if (R.phase === "in" && along > 2200) { this.jetPass(u, p); return; }
    u.vy = clamp((ty - u.y) * 0.9, -32, 45);
    u.vx = fx * V + fz * u.slide; u.vz = fz * V - fx * u.slide;
    u.x += u.vx * dt; u.y += u.vy * dt; u.z += u.vz * dt;
    u.yaw = R.dir;
    // nose follows the climb or dive, wings bank into the sideslip
    u.tilt = { x: -Math.atan2(u.vy, V), z: clamp(-u.slide * 0.045, -0.7, 0.7) };
    this.pose(u, dt, V);
  }
  gunshipStep(u, dt, p) {
    u.orbit = (u.orbit || 0) + dt * 0.22;
    if (u.retreat) {
      // widen the circle and climb away into the haze, then gone
      u.gR = (u.gR || 140) + dt * 45; u.gY = (u.gY || 95) + dt * 6;
      u.x = p.x + Math.cos(u.orbit) * u.gR; u.z = p.z + Math.sin(u.orbit) * u.gR; u.y = u.gY;
      u.yaw = Math.atan2(-Math.sin(u.orbit), Math.cos(u.orbit));                 // nose along the circle
      if (u.gR > 420) { this.despawn(u); this.gunshipT = 25; return; }
      this.pose(u, dt, 45);
      return;
    }
    u.x = p.x + Math.cos(u.orbit) * 140; u.z = p.z + Math.sin(u.orbit) * 140; u.y = 95;
    u.yaw = Math.atan2(-Math.sin(u.orbit), Math.cos(u.orbit));                   // nose along the circle
    u.tilt = { x: 0, z: GUNSHIP_BANK };
    u.fireT -= dt;
    if (u.fireT <= 0) { this.shell(p.x + p.vx * 2.6, p.z + p.vz * 2.6, 2.6, 7, 30, u); u.fireT = lerp(4.5, 2.6, clamp((this.g.stars - 42) / 18, 0, 1)); }
    if (u.age > 45) this.despawn(u), (this.gunshipT = 25);
    this.pose(u, dt, 45);
  }

  // ── air interception ──────────────────────────────────────────────────────
  /* The player's net vertical acceleration and how long they'll stay up. */
  airAcc(p) { return CAR.rocketThrust * (p.spool || 0) - CAR.gravity; }
  airLeft(p) {
    const a = this.airAcc(p);
    if (a >= 0) return 1.8;                                   // climbing on the rocket: plenty
    const h = Math.max(0, p.y - this.g.city.groundAt(p.x, p.z));
    return (p.vy + Math.sqrt(p.vy * p.vy + 2 * -a * h)) / -a;
  }
  predictAir(p, t) {
    const a = this.airAcc(p);
    return { x: p.x + p.vx * t, y: Math.max(0.3, p.y + p.vy * t + 0.5 * a * t * t), z: p.z + p.vz * t };
  }
  /* Whatever flies fastest out of what this wanted level has unlocked. */
  fastestAir(stars) {
    let best = null;
    for (const t of AIR_TYPES) {
      // a jet only if one is already up and out of sight -- never conjured from nothing
      if (t === "jet" ? !this.freeJet() : UNITS[t].unlock > stars || !this.need(t)) continue;
      if (!best || UNITS[t].speed > UNITS[best].speed) best = t;
    }
    return best;
  }
  /* Once per jump: if the police were about to intercept on the ground, or
     just fancy it, the interception happens in the air instead -- by the
     fastest aircraft they have, or, before they have any, by a cruiser
     taking a ramp across the player's flight path. */
  airPlan(p, stars) {
    if (p.onGround) { this.airEp = false; return; }
    if (this.airEp) return;
    this.airEp = true;
    if (stars < 1 || Math.hypot(p.vx, p.vz) < 15 || this.histT < (this.airCd || 0)) return;
    const T = this.airLeft(p);
    // a real jump only -- a hop off a kerb or a lip is not "in the air"
    const a = this.airAcc(p), apex = p.y - this.g.city.groundAt(p.x, p.z) + (a < 0 && p.vy > 0 ? p.vy * p.vy / (2 * -a) : 0);
    if (T < 1.4 || (a < 0 && apex < 5)) return;
    // An air interception is an ordinary interception that happens to meet
    // you in the air: a cop already committed to cutting you off at a
    // junction you will cross WHILE airborne. A ramp on its own never draws
    // one, nor does a cut-off you'll only reach after landing.
    const sp = Math.hypot(p.vx, p.vz);
    const committed = this.units.find(u => {
      if (!u.cut || u.gone || u.wreck || AIR_ROLES.has(u.role)) return false;
      const dx = u.cut.x - p.x, dz = u.cut.z - p.z, along = (dx * p.vx + dz * p.vz) / sp;
      const off = Math.abs(dx * p.vz - dz * p.vx) / sp;
      return along > 0 && off < 14 && along / sp < T + 0.25;
    });
    if (!committed) return;
    if (this.r() > AIR_INTERCEPT_SHARE) return;            // and even then, most go unanswered
    const fast = this.fastestAir(stars);
    const ok = fast ? this.airDash(fast, p, T) : this.rampDash(p, T, stars);
    if (!ok) return;
    this.airCd = this.histT + 9;
    if (committed) { committed.cut = null; committed.lunging = false; committed.goal = null; committed.mode = "chase"; }
  }
  airDash(type, p, T) {
    let goal = this.goal();
    if (type === "jet" && goal === "block") goal = this.r() < 0.5 ? "pin" : "spin";   // a jet can't stop and wait
    const tm = clamp(T * 0.55, 0.6, 1.6);
    const M = this.predictAir(p, tm);
    const sp = Math.hypot(p.vx, p.vz), hx = p.vx / sp, hz = p.vz / sp, side = this.r() < 0.5 ? -1 : 1;
    const V = type === "jet" ? 140 : UNITS[type].speed * 1.9;          // a blur, whatever it is
    const run = V * (goal === "block" ? (tm - 0.25) * 0.9 : tm);
    // it dives in down the street toward the car, never across the blocks,
    // and from ahead so the player sees it coming: steepest to pin, flattest to block
    const lat = goal === "spin" ? side * Math.min(0.25, 9 / run) : 0;
    const up = goal === "pin" ? 0.6 : goal === "spin" ? 0.5 : 0.35;
    let dx = hx * 0.85, dy = up, dz = hz * 0.85;
    dx += hz * lat; dz -= hx * lat;
    const dl = Math.hypot(dx, dy, dz); dx /= dl; dy /= dl; dz /= dl;
    const x = M.x + dx * run, z = M.z + dz * run;
    let u;
    if (type === "jet") {
      // the one already up swings in out of the haze
      u = this.freeJet();
      if (!u) return false;
      u.x = x; u.z = z; u.yaw = Math.atan2(-dx, -dz); u.mode = "intercept";
    } else u = this.spawn(type, { x, z, yaw: Math.atan2(-dx, -dz) }, { mode: "intercept" });
    if (!u) return false;
    u.y = M.y + dy * run - (u.hgt || 1.6) * 0.5;
    u.vx = -dx * V; u.vz = -dz * V; u.vy = -dy * V;
    u.dash = { t: tm, goal, off: goal === "spin" ? (this.r() < 0.5 ? -1.7 : 1.7) : 0, V, after: 0, hit: false };
    this.g.say && this.g.say("AIR INTERCEPT", "warn");
    return true;
  }
  dashStep(u, dt, p) {
    const D = u.dash;
    D.t -= dt;
    if (D.boom != null && (D.boom -= dt) <= 0) {
      // it hit the car a beat ago: blow up, and fall clear of it rather than onto it
      D.boom = null;
      const ax = u.x - p.x, az = u.z - p.z, ad = Math.hypot(ax, az) || 1;
      u.vx += ax / ad * 2.5; u.vz += az / ad * 2.5;
      u.hp = 0;
      return;
    }
    const body = (u.hgt || 1.6) * 0.5;
    if (D.t > -0.05 && !D.hit) {
      // home on where the car will be when the clock runs out
      const tl = Math.max(0, D.t), fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
      const M = p.onGround ? { x: p.x + p.vx * tl, y: p.y + 0.6, z: p.z + p.vz * tl } : this.predictAir(p, tl);
      const tx = M.x + fx * D.off, tz = M.z + fz * D.off, ty = M.y + 0.4 - body;
      const dx = tx - u.x, dy = ty - u.y, dz = tz - u.z, d = Math.hypot(dx, dy, dz);
      let v = D.goal === "block" ? Math.min(D.V, d / Math.max(0.05, tl - 0.25)) : Math.min(D.V * 1.3, Math.max(20, d / Math.max(0.05, tl)));
      if (D.goal === "block" && d < 0.6) v = 0;
      if (d > 1e-3) { u.vx = dx / d * v; u.vy = dy / d * v; u.vz = dz / d * v; }
    } else {
      // through: carry on, shed the speed, climb back to station (a jet just leaves)
      D.after += dt;
      if (u.crashed) u.vy -= 14 * dt;                // bounced off the car: thrown, not flying
      else if (u.role !== "jet") { const k = Math.exp(-1.6 * dt); u.vx *= k; u.vz *= k; u.vy = damp(u.vy, 8, 2, dt); }
      if (D.after > (u.role === "jet" ? 3 : 1.2)) {
        if (u.role === "jet") {
          // back to its passes, climbing out the way it's pointing
          if (!u.run) { this.despawn(u); return; }
          u.dash = null; u.run.dir = Math.atan2(u.vx, u.vz); u.run.phase = "out"; u.slide = 0;
          return;
        }
        u.dash = null; u.vy = 0;
      }
    }
    u.x += u.vx * dt; u.y = Math.max(0.2, u.y + u.vy * dt); u.z += u.vz * dt;
    const sp = Math.hypot(u.vx, u.vz);
    if (sp > 2) u.yaw = Math.atan2(u.vx, u.vz);
    u.tilt = { x: clamp(sp * 0.004 - u.vy * 0.01, -0.2, 0.6), z: 0 };     // nose down in the dive
    this.pose(u, dt, sp);
  }
  /* No aircraft yet: find a ramp on a road the player's flight crosses, and
     send a cruiser over it so it's in the air where they'll be. */
  rampDash(p, T, stars) {
    const city = this.g.city, sp = Math.hypot(p.vx, p.vz);
    const hx = p.vx / sp, hz = p.vz / sp, goal = this.goal();
    const off = goal === "pin" ? 0 : goal === "spin" ? (this.r() < 0.5 ? -0.9 : 1.3) : 1.2;  // block: cross just before the nose
    const ramps = [];
    const mid = this.predictAir(p, T * 0.5);
    city.near(mid.x, mid.z, c => { for (const r of c.ramps) ramps.push(r); });
    for (const d of city.dynamic) if (d.type === "ramp" && !d.dead) ramps.push(d);
    let best = null;
    for (const r of ramps) {
      const ax = r.axis === "x" ? 1 : 0, az = r.axis === "z" ? 1 : 0;
      if (Math.abs(ax * hx + az * hz) > 0.45) continue;                  // must cross the flight path
      // when the player passes over this ramp's lane
      const t = r.axis === "z" ? (r.x - p.x) / (p.vx || 1e-6) : (r.z - p.z) / (p.vz || 1e-6);
      if (!(t > 0.45 && t < T - 0.1)) continue;
      const M = this.predictAir(p, t), tc = t - off / sp;                  // when the cop must be there
      const s = r.axis === "z" ? M.z - r.z : M.x - r.x, dir = Math.sign(s);
      if (Math.abs(s) < 8 || Math.abs(s) > 95) continue;
      // an interceptor hits the ramp flat out and can keep its nose down,
      // so it may take a lower line off the lip than a car just driving over it
      for (let v = 18; v <= 74; v += 1) for (let k = 1.1; k >= 0.35; k -= 0.05) {
        const tf = Math.abs(s) / v, vy = v * (r.H / (r.L / 2)) * k + 2.5;
        const h = r.H + vy * tf - 11 * tf * tf, err = Math.abs(h - M.y) + (1.1 - k) * 0.4;  // prefer the honest jump
        if (h < 0.4 || tc - tf < (r.L / 2 + 4) / v) continue;           // needs a run-up onto the ramp
        if (!best || err < best.err) best = { r, v, k, tc, tf, dir, err, ax, az };
      }
    }
    if (!best || best.err > 1.6) return false;
    const { r, v, k, tc, tf, dir, ax, az } = best;
    const back = v * (tc - tf);
    const x = r.x - ax * dir * back, z = r.z - az * dir * back;
    if (!city.isRoad(x, z) || city.walls(x, z, 2.5).length) return false;
    const pool = this.rosterFor(stars, false).filter(([t]) => UNITS[t].role === "car" && (UNITS[t].mass || 1) < 3);
    const u = this.spawn(this.pick(pool.length ? pool : [["cruiser", 1]]), { x, z, yaw: Math.atan2(ax * dir, az * dir) }, { mode: "intercept" });
    if (!u) return false;
    u.vx = ax * dir * v; u.vz = az * dir * v;
    u.rampRun = { dx: ax * dir, dz: az * dir, v, k, t: tc + 0.6 };
    u.goal = goal;
    this.g.say && this.g.say("RAMP INTERCEPT", "warn");
    return true;
  }

  // ── shared ────────────────────────────────────────────────────────────────
  fitLamp(u, tpl) {
    if (u.h.spotlight) return;
    const at = tpl._chin || (tpl._chin = chinOf(tpl.body));
    const lamp = new THREE.Object3D();
    lamp.position.set(at.x, at.y - 0.26, at.z);
    lamp.add(new THREE.Mesh(LAMP.house, LAMP.houseMat), new THREE.Mesh(LAMP.lens, LAMP.lensMat));
    const mount = new THREE.Mesh(LAMP.mount, LAMP.houseMat);
    mount.position.set(at.x, at.y - 0.08, at.z);
    u.obj.add(mount, lamp);
    lamp.userData.base = lamp.quaternion.clone();
    u.h.spotlight = lamp;
  }
  pose(u, dt, vf) {
    const o = u.obj;
    o.position.set(u.x, u.y, u.z);
    o.rotation.order = "YXZ";
    o.rotation.set(u.tilt ? u.tilt.x : 0, u.yaw, u.tilt ? u.tilt.z : 0);
    this.ord.step(u, dt || 0);
    // the searchlight turns to face where it's shining; the beam starts at its lens
    const sp = u.h.spotlight;
    if (sp) {
      if (u.spot) {
        o.updateMatrixWorld(true);
        sp.lookAt(_lv.set(u.spot.x, this.g.city.surfaceAt(u.spot.x, u.spot.z, 999), u.spot.z));
        sp.updateMatrixWorld(true);
        _lv.set(0, 0, 0.24).applyMatrix4(sp.matrixWorld);
        u.spotO = { x: _lv.x, y: _lv.y, z: _lv.z };
      } else if (u.spotO) { sp.quaternion.copy(sp.userData.base); u.spotO = null; }
    }
    // boost flames out of the back, and the glow of a ram charge on the nose
    if ((u.boosting || u.ram) && !u.preview && dt > 0 && !AIR_ROLES.has(u.role)) {
      const fx = this.g.fx, sx = Math.sin(u.yaw), sz = Math.cos(u.yaw), lx = Math.cos(u.yaw), lz = -Math.sin(u.yaw), y = (u.y || 0);
      if (u.boosting) for (const k of u.role === "moto" ? [0] : [-1, 1]) {
        if (Math.random() > dt * 40) continue;
        const bx = u.x - sx * (u.len * 0.5 + 0.1) + lx * k * u.wid * 0.28, bz = u.z - sz * (u.len * 0.5 + 0.1) + lz * k * u.wid * 0.28;
        fx.glow.add({ x: bx, y: y + 0.45, z: bz, vx: -sx * 9 + (u.vx || 0), vy: 0.3, vz: -sz * 9 + (u.vz || 0), life: 0.16, s0: 0.55, s1: 0.1, r: 0.6, g: 1.3, b: 3.2, a: 1, shape: 0, drag: 2 });
      }
      if (u.ram && Math.random() < dt * 30) {
        const nx = u.x + sx * (u.len * 0.5 + 0.15), nz = u.z + sz * (u.len * 0.5 + 0.15), o = (Math.random() - 0.5) * u.wid * 0.8;
        fx.glow.add({ x: nx + lx * o, y: y + 0.6, z: nz + lz * o, vx: u.vx || 0, vy: 0.6, vz: u.vz || 0, life: 0.2, s0: 0.8, s1: 0.2, r: 3, g: 1.1, b: 0.3, a: 1, shape: 0 });
      }
    }
    u.spin = (u.spin || 0) + (vf / ((u.def.wheelR) || 0.4)) * dt;
    for (const w of u.h.wheels) { w.quaternion.copy(w.userData.base); w.rotateX(u.spin); }
    for (const r of u.h.rotors) {
      if (r.name === "rotor_tail") r.rotation.x += dt * 60;
      else if (/^rotor_[LR]/.test(r.name)) r.rotation.z += dt * 40;
      else r.rotation.y += dt * (u.role === "drone" ? 70 : 32);
    }
  }

  takedown(u) {
    u.wreck = 12;
    u.hp = 0;
    const big = Math.min(2.2, 1.2 + (u.def.mass || 1) * 0.12);
    this.g.fx.explosion(u.x, u.y, u.z, AIR_ROLES.has(u.role) ? 1.6 : big);
    this.g.audio && this.g.audio.explode(u.x, u.z, 1.2);
    // scorched, lights dead, thrown up and over
    u.mat.userData.dead = true;
    if (u.mat.userData.live) u.mat.userData.live.value = 0;
    u.mat.color.setRGB(0.2, 0.18, 0.17);
    u.lights = false;
    if (!AIR_ROLES.has(u.role)) {
      const light = 1 / Math.sqrt(u.def.mass || 1);
      u.vy = (6 + this.r() * 4) * light + 2; u.y = Math.max(u.y, 0.05);
      u.roll = (this.r() - 0.5) * 7 * light; u.pitchV = (this.r() - 0.5) * 5 * light;
      u.tumble = { x: 0, z: 0 };
    }
    this.g.onTakedown && this.g.onTakedown(u);
    // air units fall -- one that just bounced off the car carries that bounce, tumbling
    if (AIR_ROLES.has(u.role)) {
      u.vy = u.crashed ? Math.min(u.vy || 0, 4) : -2;
      if (u.crashed && !u.tumble) { u.roll = (this.r() - 0.5) * 6; u.pitchV = (this.r() - 0.5) * 4; u.tumble = { x: 0, z: 0 }; }
    }
  }
  wreckStep(u, dt) {
    u.wreck -= dt;
    u.vx *= Math.exp(-1.8 * dt); u.vz *= Math.exp(-1.8 * dt);
    if (u.y > 0 || u.vy > 0) {
      u.vy -= 18 * dt; u.y = Math.max(0, u.y + u.vy * dt);
      if (u.y === 0) {
        if (AIR_ROLES.has(u.role)) { this.g.fx.explosion(u.x, 0, u.z, 1.4); this.g.audio && this.g.audio.explode(u.x, u.z, 1); }
        else { this.g.fx.spark(u.x, 0.3, u.z, 14); this.g.audio && this.g.audio.crash(0.6, u.x, u.z); }
        u.vy = u.vy < -6 ? -u.vy * 0.25 : 0;            // one small bounce
        u.roll *= 0.4; u.pitchV *= 0.4;
      }
    }
    u.x += u.vx * dt; u.z += u.vz * dt;
    // tumble while airborne, settle on landing (on its side if it went far enough)
    if (u.tumble) {
      if (u.y > 0.01) { u.tumble.z += (u.roll || 0) * dt; u.tumble.x += (u.pitchV || 0) * dt; }
      else { u.tumble.z = damp(u.tumble.z, Math.round(u.tumble.z / (Math.PI / 2)) * (Math.PI / 2) * 0 + clamp(u.tumble.z, -0.35, 0.35), 4, dt); u.tumble.x = damp(u.tumble.x, clamp(u.tumble.x, -0.15, 0.15), 4, dt); }
    }
    // it burns: flames low, a heavy column of smoke above
    const fx = this.g.fx, burn = Math.min(1, u.wreck / 6);
    if (Math.random() < 0.55 * burn) fx.smokePuff(u.x, u.y + 1.4, u.z, 1, { c: 0.05, a: 0.6, s0: 1.2, s1: 6, life: 3.2, vy: 3.2, spread: 1.2 });
    for (let k = 0; k < 2; k++) if (Math.random() < 0.7 * burn) fx.glow.add({ x: u.x + (Math.random() - 0.5) * 1.4, y: u.y + 0.8 + Math.random() * 0.4, z: u.z + (Math.random() - 0.5) * 1.4,
      vx: (Math.random() - 0.5) * 0.6, vy: 2 + Math.random() * 2, vz: (Math.random() - 0.5) * 0.6, life: 0.45 + Math.random() * 0.3, s0: 0.9 + Math.random() * 0.5, s1: 0.15,
      r: 4.5, g: 1.7, b: 0.35, r1: 2, g1: 0.35, b1: 0.05, a: 1, shape: 3, drag: 0.6 });
    u.obj.position.set(u.x, u.y, u.z);
    if (u.tumble) { u.obj.rotation.order = "YXZ"; u.obj.rotation.set(u.tumble.x, u.yaw, u.tumble.z); }
    else u.obj.rotation.z = damp(u.obj.rotation.z, 0.12, 2, dt);
    if (u.wreck <= 0) this.despawn(u);
  }

  /* Keep units from stacking into one another. */
  separate() {
    const U = this.units;
    for (let a = 0; a < U.length; a++) {
      const A = U[a]; if (A.gone || AIR_ROLES.has(A.role)) continue;
      for (let b = a + 1; b < U.length; b++) {
        const B = U[b]; if (B.gone || AIR_ROLES.has(B.role)) continue;
        if (Math.abs(B.x - A.x) > 12 || Math.abs(B.z - A.z) > 12) continue;
        // each vehicle is two circles along its length: find the closest pair
        const afx = Math.sin(A.yaw), afz = Math.cos(A.yaw), bfx = Math.sin(B.yaw), bfz = Math.cos(B.yaw);
        let best = 1e9, dx = 0, dz = 0;
        for (const sa of [A.len * 0.28, -A.len * 0.28]) for (const sb of [B.len * 0.28, -B.len * 0.28]) {
          const ex = (B.x + bfx * sb) - (A.x + afx * sa), ez = (B.z + bfz * sb) - (A.z + afz * sa), e = ex * ex + ez * ez;
          if (e < best) { best = e; dx = ex; dz = ez; }
        }
        const d = Math.sqrt(best), m = A.rad + B.rad;
        if (d >= m || d < 1e-4) continue;
        const nx = dx / d, nz = dz / d, pen = (m - d) * 0.5;
        const ma = A.parked || A.puppet || A.local ? 1e6 : (A.def.mass || 1), mb = B.parked || B.puppet || B.local ? 1e6 : (B.def.mass || 1);
        if (ma >= 1e6 && mb >= 1e6) continue;
        const wa = mb / (ma + mb), wb = ma / (ma + mb);
        A.x -= nx * pen * 2 * wa; A.z -= nz * pen * 2 * wa;
        B.x += nx * pen * 2 * wb; B.z += nz * pen * 2 * wb;
        const rv = (B.vx - A.vx) * nx + (B.vz - A.vz) * nz;
        if (rv < 0) {
          A.vx += nx * rv * wa; A.vz += nz * rv * wa; B.vx -= nx * rv * wb; B.vz -= nz * rv * wb;
          if (-rv > 16) { if (ma < 1e6) A.hp -= (-rv - 16) * 1.2; if (mb < 1e6) B.hp -= (-rv - 16) * 1.2; }
        }
      }
    }
  }

  shotsStep(dt, cdt, p) {
    const fx = this.g.fx;
    this.incoming = null;
    if (this.queued && this.queued.length) {
      const due = [];
      this.queued = this.queued.filter(q => (q.t -= cdt) > 0 || (due.push(q), false));
      for (const q of due) q.fn();
    }
    this.shots = this.shots.filter(s => {
      if (s.kind === "missile") return this.missileStep(s, cdt, p);
      if (s.kind === "shell") {
        s.t -= cdt;
        if (s.seek && s.t > 0.2) this.shellSeek(s, cdt, p);
        if (s.t > 0) {
          if (s.t < 1.1 && !s.heard) { s.heard = true; this.g.audio && this.g.audio.incoming && this.g.audio.incoming(s.x, s.z, s.t); }
          if (s.o) this.drawShell(s, fx);
          // (no launcher known: a streak falling in for the last half second)
          else if (s.t < 0.5) fx.rib.add([{ x: s.x, y: 2 + s.t * 120, z: s.z }, { x: s.x, y: s.t * 120, z: s.z }], 0.22, 3, 1.6, 0.6, 1);
          return true;
        }
        const sy = this.g.city.surfaceAt(s.x, s.z, 999);
        if (s.o && s.o.k === "mega") {
          // the heavy bomb: a ring of blasts round the big one, the ground shaking for blocks
          for (let i = 0; i < 7; i++) { const a = i / 7 * Math.PI * 2, r = s.radius * 0.55; fx.explosion(s.x + Math.cos(a) * r, sy, s.z + Math.sin(a) * r, 2.2); }
          fx.smokePuff(s.x, sy + 4, s.z, 10, { s0: 6, s1: 26, life: 5, c: 0.12, a: 0.6, spread: s.radius * 0.6, vy: 7 });
          this.g.shake && this.g.shake(1.6);
        }
        fx.explosion(s.x, sy, s.z, s.radius / 6);
        this.g.audio && this.g.audio.explode(s.x, s.z, s.radius / 6);
        this.blast(s.x, s.z, s.radius, s.damage, p, sy, s.from ? s.from.nid || 0 : 0);
        return false;
      }
      if (s.kind === "round") {
        s.t += cdt;
        const k = Math.min(1, s.t / s.T);
        const x = lerp(s.x0, s.x1, k), y = lerp(s.y0, s.y1, k), z = lerp(s.z0, s.z1, k);
        if (s.tracer) fx.tracer({ x: s.px, y: s.py, z: s.pz }, { x, y, z }, [1, 0.55, 0.22]);
        s.px = x; s.py = y; s.pz = z;
        if (k < 1) return true;
        fx.spark(x, y + 0.05, z, 3);
        this.g.audio && this.g.audio.impact && this.g.audio.impact(x, z);
        fx.smokePuff(x, y + 0.2, z, 1, { s0: 0.35, s1: 2.4, life: 0.9, c: 0.32, a: 0.4, spread: 0.3, vy: 3.5 });
        for (const T of this.hitTargets(p)) {
          const q = T.p, dx = x - q.x, dz = z - q.z;
          if (dx * dx + dz * dz < 5.3 && Math.abs(q.y - y) < 2.5) { T.damage(s.dmg, "bullet", s.u); fx.spark(q.x, q.y + 0.9, q.z, 5); }
        }
        return false;
      }
      if (s.kind === "cannon") {
        s.t -= cdt;
        const ox = s.x, oy = s.y, oz = s.z;
        s.x += s.vx * cdt; s.y += (s.vy || 0) * cdt; s.z += s.vz * cdt;
        fx.rib.add([{ x: ox, y: oy, z: oz }, { x: s.x, y: s.y, z: s.z }], 0.3, 3, 2, 0.8, 1);
        if (s.t <= 0 || this.g.city.walls(s.x, s.z, 0.5).some(b => (b.h ?? 99) > s.y)) {
          const gy = s.t <= 0 ? (s.sy ?? 0) : s.y;
          fx.explosion(s.x, gy + 0.5, s.z, s.radius / 6);
          this.g.audio && this.g.audio.explode(s.x, s.z, s.radius / 7);
          this.blast(s.x, s.z, s.radius, s.dmg, p, gy, s.u);
          return false;
        }
        return true;
      }
      // bullets
      s.t -= cdt;
      const ox = s.x, oy = s.y, oz = s.z;
      s.x += s.vx * cdt; s.y += s.vy * cdt; s.z += s.vz * cdt;
      fx.tracer({ x: ox, y: oy, z: oz }, { x: s.x, y: s.y, z: s.z }, s.color);
      // test the whole stretch it flew this step, not just where it ended
      // up: at 260 m/s it moves further in a frame than a car is wide
      const sx = s.x - ox, sz = s.z - oz, sl = sx * sx + sz * sz || 1;
      for (const T of this.hitTargets(p)) {
        const q = T.p, k = clamp(((q.x - ox) * sx + (q.z - oz) * sz) / sl, 0, 1);
        const hx = ox + sx * k, hy = oy + (s.y - oy) * k, hz = oz + sz * k, dx = hx - q.x, dz = hz - q.z;
        if (dx * dx + dz * dz < 2.2 && hy < q.y + 2 && hy > q.y - 0.5) { T.damage(s.dmg, "bullet", s.u); fx.spark(hx, hy, hz, 4); return false; }
      }
      if (s.y < 0) { fx.spark(s.x, 0.05, s.z, 2); return false; }
      // buildings stop them
      for (const b of this.g.city.walls(s.x, s.z, 0.3, _walls)) if (s.y < (b.h ?? 99) && s.y > (b.base || 0) - 0.5) { fx.spark(s.x, s.y, s.z, 3); return false; }
      return s.t > 0;
    });
    this.ord.draw(this.shots, (s, k, out) => this.shellAt(s, k, out));
    this.alertStep(dt);
  }
  shellSeek(s, dt, p) {
    const S = s.seek, T = this.whereFn ? this.whereFn(S.tgt) : p;
    const sp = T ? Math.hypot(T.vx || 0, T.vz || 0) : 0;
    // the car turned (or stopped, or is gone): the shell is committed where it is
    if (!T || sp < 4 || Math.abs(wrapAngle(Math.atan2(T.vx, T.vz) - S.dir)) > 0.4) { s.seek = null; return; }
    const wx = T.x + T.vx * s.t + S.ox, wz = T.z + T.vz * s.t + S.oz;
    const dx = wx - s.x, dz = wz - s.z, d = Math.hypot(dx, dz);
    if (d < 0.05) return;
    const k = Math.min(1, 16 * dt / d);                         // only a little: 16 m/s of correction at most
    s.x += dx * k; s.z += dz * k;
    s.sy = this.g.city.surfaceAt(s.x, s.z, 999);
    if (s.mk) { s.mk.x = s.x; s.mk.z = s.z; s.mk.ring.position.set(s.x, s.sy + 0.06, s.z); }
  }
  drawShell(s, fx) {
    const k = clamp(1 - s.t / s.T, 0, 1), P = this.shellAt(s, k, {}), o = s.o, T = s.trail;
    T.push({ x: P.x, y: P.y, z: P.z });
    const keep = o.k === "rocket" || o.k === "arty" || o.k === "mrl" ? 14 : o.k === "gun" ? 6 : o.k === "mega" ? 0 : 8;
    if (T.length > keep) T.shift();
    if (T.length > 1) {
      const pts = T.map((q, i) => ({ x: q.x, y: q.y, z: q.z, a: (i + 1) / T.length, w: 0.3 + 0.7 * (i + 1) / T.length }));
      if (o.k === "bomb") fx.rib.add(pts, 0.18, 0.5, 0.55, 0.7, 0.35);
      else if (o.k === "gun") fx.rib.add(pts, 0.5, 3.2, 2.2, 1.0, 1);
      else fx.rib.add(pts, 0.42, 3, 1.5, 0.5, 1);
    }
    if (o.k === "mega") { if (Math.random() < 0.3) fx.smokePuff(P.x, P.y + MEGA.len * 0.5, P.z, 1, { s0: 1.2, s1: 4, life: 1.2, c: 0.5, a: 0.18, spread: 1, vy: 2 }); return; }
    // the head: a hot point (a dark casing for a bomb)
    const hot = o.k === "bomb" ? [0.9, 0.5, 0.3, 0.35, 0.5] : o.k === "gun" ? [4, 3, 1.6, 1, 0.9] : [4, 2.2, 0.8, 1, 1.1];
    // (a rocket's flame at its tail, so the body shows in front of it)
    const H = (o.k === "mrl" || o.k === "rocket") && T.length > 1 ? T[T.length - 2] : P;
    fx.glow.add({ x: H.x, y: H.y, z: H.z, vx: 0, vy: 0, vz: 0, life: 0.03, s0: hot[4], s1: hot[4] * 0.8, r: hot[0], g: hot[1], b: hot[2], a: hot[3], shape: 0 });
    if ((o.k === "rocket" || o.k === "arty" || o.k === "mrl") && Math.random() < 0.45) fx.smokePuff(P.x, P.y, P.z, 1, { s0: 0.5, s1: 2.4, life: 0.9, c: 0.4, a: 0.32, spread: 0.2, vy: 0.4 });
  }
  blast(x, z, r, dmg, p, y = 0, by = 0) {
    for (const T of this.hitTargets(p)) {
      const q = T.p, d = Math.hypot(q.x - x, q.z - z);
      if (d < r && Math.abs(q.y - y) < 6) { T.damage(dmg * (1 - d / r * 0.6), "blast", by); T.knock(q.x - x, q.z - z, (1 - d / r) * 14); }
    }
    // (in multiplayer only the host's own units take the damage: everyone else's are puppets)
    for (const u of this.units) if (!u.gone && !u.wreck && !AIR_ROLES.has(u.role) && !u.puppet && !u.local) {
      const du = Math.hypot(u.x - x, u.z - z);
      if (du < r) u.hp -= dmg * 1.6 * (1 - du / r);
    }
    this.g.city.propsNear(x, z, r, []).forEach(pr => this.g.smashProp(pr, (pr.x - x) * 2, 8, (pr.z - z) * 2));
    if (!this.noBuildingDamage) this.g.hitBuildings && this.g.hitBuildings(x, z, r, dmg, y);
    const L = this.g.camPos || p, d = Math.hypot(L.x - x, L.z - z);
    this.g.shake(Math.max(0, 1 - d / 60) * 1.2);
  }
  /* The cars a shot can hurt on this machine. Single player: just yours.
     Multiplayer: whichever getaway cars this browser is in charge of. */
  hitTargets(p) {
    if (this.targetsFn) return this.targetsFn();
    return [{ p, damage: this.g.damage, knock: this.g.knock }];
  }

  roadblockStep(dt, p) {
    for (const rb of this.roadblocks) {
      if (this.ctxId !== undefined && rb.tgt !== this.ctxId) continue;     // (multiplayer: someone else's roadblock)
      rb.t -= dt;
      // which side of the line is the player on, measured along the road
      const along = rb.axis === "z" ? (p.z - rb.z) * rb.dir : (p.x - rb.x) * rb.dir;
      const lateral = rb.axis === "z" ? Math.abs(p.x - rb.x) : Math.abs(p.z - rb.z);
      if (rb.prev !== undefined && rb.prev < 0 && along >= 0 && lateral < CITY.BLOCK_EDGE + 2 && !rb.passed) {
        rb.passed = true;
        rb.units.forEach(u => u.rbPassed = true);
        if (!rb.hit) this.g.onRoadblockEvaded && this.g.onRoadblockEvaded(rb);
      }
      rb.prev = along;
      const far = Math.hypot(rb.x - p.x, rb.z - p.z) > 280;
      if (rb.t <= 0 || far) rb.done = true;
    }
    const done = this.roadblocks.filter(r => r.done);
    if (done.length) {
      if (this.net) this.net("dyn", { del: done.flatMap(rb => rb.pieces.map(d => d.id)) });
      this.g.city.clearDynamic(d => d.rb && d.rb.done);
      done.forEach(rb => rb.units.forEach(u => { if (u.parked) { u.parked = false; u.mode = "chase"; } }));
      this.roadblocks = this.roadblocks.filter(r => !r.done);
    }
  }

  /* Data the renderer and audio want each frame. */
  lightsFor(p) {
    const lit = this.units.filter(u => !u.gone && !u.wreck && u.lights && !AIR_ROLES.has(u.role) && u.dist < 120)
      .sort((a, b) => a.dist - b.dist).slice(0, 8);
    const spots = this.units.filter(u => !u.gone && !u.wreck && u.spot && !u.preview).slice(0, 3)
      .map(u => {
        const o = u.spotO || { x: u.x + Math.sin(u.yaw) * Math.min(3, u.len * 0.3), y: (u.y || 0) + 0.3, z: u.z + Math.cos(u.yaw) * Math.min(3, u.len * 0.3) };
        return { x: u.spot.x, z: u.spot.z, r: 7.5, i: 1.0, ox: o.x, oy: o.y, oz: o.z, sy: this.g.city.surfaceAt(u.spot.x, u.spot.z, 999) };
      });
    return { lit, spots };
  }

  // ── multiplayer ─────────────────────────────────────────────────────────
  /* The host runs the AI for everyone. Each getaway car on the road is a
     "context": its own history (for reaction delay), its own boxing-in, its
     own roadblocks, its own view of the game (this.g is swapped for a thin
     stand-in that knows that car). Every unit chases the nearest one. */
  useCtx(C) {
    this.g = C.g; this.hist = C.hist; this.histT = C.histT; this.slowT = C.slowT; this.airEp = C.airEp; this.airCd = C.airCd;
    this.ambushT = C.ambushT; this.entryKey = C.entryKey; this.entryVal = C.entryVal; this.ctxId = C.id;
  }
  saveCtx(C) {
    C.histT = this.histT; C.slowT = this.slowT; C.airEp = this.airEp; C.airCd = this.airCd;
    C.ambushT = this.ambushT; C.entryKey = this.entryKey; C.entryVal = this.entryVal;
  }
  updateMP(dt, ctxs, stars, aiOn) {
    const real = this.g, city = real.city;
    for (const C of ctxs) {
      this.useCtx(C);
      this.record(C.p, dt);
      this.slowT = Math.hypot(C.p.vx, C.p.vz) < 12 ? (this.slowT || 0) + dt : 0;
      this.saveCtx(C);
    }
    // who chases whom: the nearest car, with a little loyalty to the current one
    for (const u of this.units) {
      if (u.gone || u.puppet || u.local) continue;
      let best = null, bd = 1e9;
      for (const C of ctxs) { const d = Math.hypot(C.p.x - u.x, C.p.z - u.z) * (u.tgt === C.id ? 0.7 : 1); if (d < bd) { bd = d; best = C; } }
      if (best && best.id !== u.tgt) { u.tgt = best.id; u.cut = null; u.lunging = false; u.slot = -1; }
    }
    // boxing in, per car
    for (const C of ctxs) {
      const p = C.p, slow = C.slowT > 1.2;
      const near = this.units.filter(u => u.tgt === C.id && !u.gone && !u.wreck && !u.parked && !u.puppet && !u.local && !AIR_ROLES.has(u.role) && Math.hypot(u.x - p.x, u.z - p.z) < 30)
        .sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z));
      const nearSet = new Set(near.slice(0, 6));
      for (const u of this.units) if (u.tgt === C.id && (!slow || !nearSet.has(u))) u.slot = -1;
      if (!slow) continue;
      const taken = new Set(near.map(u => u.slot).filter(k => k >= 0));
      for (const u of near) {
        if (u.slot >= 0 || taken.size >= 4) continue;
        let best = -1, bd = 1e9;
        for (let k = 0; k < 4; k++) {
          if (taken.has(k)) continue;
          const a = p.yaw + [Math.PI / 2, -Math.PI / 2, 0, Math.PI][k], r = k < 2 ? 1.6 : 4.2;
          const d = Math.hypot(p.x + Math.sin(a) * r - u.x, p.z + Math.cos(a) * r - u.z);
          if (d < bd) { bd = d; best = k; }
        }
        u.slot = best; taken.add(best);
      }
    }
    if (aiOn && ctxs.length) {
      // the director spawns around one car at a time: whichever has the fewest on it
      const load = {};
      for (const u of this.units) if (!u.gone && !u.wreck && !u.puppet && !u.local && u.tgt !== undefined) load[u.tgt] = (load[u.tgt] || 0) + 1;
      const C = ctxs.reduce((a, b) => (load[a.id] || 0) <= (load[b.id] || 0) ? a : b);
      this.useCtx(C); this.director(dt, stars, C.p); this.saveCtx(C);
      for (const C2 of ctxs) { this.useCtx(C2); this.airPlan(C2.p, stars); this.saveCtx(C2); }
    }
    for (const u of this.units) {
      if (u.gone) continue;
      const C = ctxs.find(c => c.id === u.tgt);
      if (u.puppet || u.local) { if (C) u.dist = Math.hypot(u.x - C.p.x, u.z - C.p.z); continue; }
      if (u.wreck) { this.g = real; this.wreckStep(u, dt); continue; }
      if (!C) {
        // nobody left to chase: roll to a stop with the lights going
        this.g = real;
        u.vx *= Math.exp(-2 * dt); u.vz *= Math.exp(-2 * dt); u.x += u.vx * dt; u.z += u.vz * dt;
        if (AIR_ROLES.has(u.role)) u.y = damp(u.y, 30, 0.5, dt);
        this.pose(u, dt, Math.hypot(u.vx, u.vz));
        continue;
      }
      const cdt = dt * (C.boost ? SKILLS.shiftCopTime : 1);
      this.useCtx(C);
      const p = C.p;
      u.age += cdt;
      u.dist = Math.hypot(u.x - p.x, u.z - p.z);
      if (u.dist > 380 && u.role !== "jet" && u.role !== "gunship") { this.despawn(u); this.saveCtx(C); continue; }
      if (u.dash) { this.dashStep(u, cdt, p); if (!u.gone && !u.wreck && u.hp <= 0) this.takedown(u); this.saveCtx(C); continue; }
      if (u.shoved) { this.pose(u, cdt, Math.hypot(u.vx, u.vz)); this.saveCtx(C); continue; }
      switch (u.role) {
        case "heli": this.heliStep(u, cdt, p); break;
        case "drone": this.droneStep(u, cdt, p); break;
        case "jet": this.jetStep(u, cdt, p); break;
        case "gunship": this.gunshipStep(u, cdt, p); break;
        default: this.groundStep(u, cdt, p, city);
      }
      if (!u.gone && !u.wreck && u.hp <= 0) this.takedown(u);
      if (!u.gone && !u.wreck) this.spotStep(u, cdt, p);
      this.saveCtx(C);
    }
    this.g = real;
    this.reviveStep(dt);
    this.units = this.units.filter(u => !u.gone);
    this.separate();
    this.aimStep(dt);
    this.shotsStep(dt, dt, null);
    for (const C of ctxs) { this.useCtx(C); this.roadblockStep(dt, C.p); this.saveCtx(C); }
    // roadblocks whose car has gone (caught, left): stand them down
    const live = new Set(ctxs.map(c => c.id));
    for (const rb of this.roadblocks) if (!live.has(rb.tgt)) rb.done = true;
    this.g = real; this.ctxId = "*";
    this.roadblockStep(0, { x: 0, z: 0, vx: 0, vz: 0 });
    this.ctxId = undefined;
  }
  /* Missiles and rockets you can see (racks, in flight), built on first use. */
  get ord() { return this._ord || (this._ord = new Ordnance(this.g.scene)); }
  /* Do this a moment from now (game time): a salvo's rockets one by one. */
  queue(t, fn) { (this.queued || (this.queued = [])).push({ t, fn }); }
  /* A shot fired on another machine: play it here too (and don't send it back). */
  remoteShot(k, d) {
    const net = this.net; this.net = null;
    try {
      if (k === "w") { const u = this.byNid(d.u); if (u) this.warn(u, d.tx, d.tz, d.time, () => {}, d.ring || 0); }
      else if (k === "s") this.shell(d.x, d.z, d.delay, d.radius, d.damage, this.byNid(d.u), d.o ? { x: d.o[0], y: d.o[1], z: d.o[2], k: d.o[3], vx: d.o[4], vz: d.o[5], dx: d.o[6] || 0, dy: d.o[7] || 0, dz: d.o[8] || 0 } : null, d.sk || null);
      else if (k === "b") {
        this.shots.push({ kind: "bullet", x: d.x, y: d.y, z: d.z, vx: d.vx, vy: d.vy, vz: d.vz, t: d.t || 0.8, dmg: d.dmg, color: d.color, u: d.u || 0 });
        const now = performance.now();
        if (!(this.lastBurst > now - 160)) { this.lastBurst = now; this.g.audio && this.g.audio.gunBurst && this.g.audio.gunBurst(d.x, d.z, 4); }
      } else if (k === "m") { const u = this.byNid(d.u); if (u) this.ord.take(u); this.addMissile(d); }
      else if (k === "mx") {
        const s = this.shots.find(q => q.kind === "missile" && q.id === d.id);
        if (s) { this.shots = this.shots.filter(q => q !== s); this.missileBoom(s, d.x, d.y, d.z, null, false); }
      } else if (k === "c") {
        this.cannonShot(d.x, d.y, d.z, d.tx, d.tz, d.dmg, d.radius, d.u || 0);
      } else if (k === "r") {
        this.shots.push({ kind: "round", x0: d.x0, y0: d.y0, z0: d.z0, x1: d.x1, y1: d.y1, z1: d.z1, px: d.x0, py: d.y0, pz: d.z0, t: 0, T: Math.hypot(d.x1 - d.x0, d.y1 - d.y0, d.z1 - d.z0) / 900, dmg: d.dmg, tracer: !!d.tracer, u: d.u || 0 });
      }
    } finally { this.net = net; }
  }
  byNid(n) { return this.units.find(u => !u.gone && (u.nid || u.id) === n) || null; }

  clear() {
    for (const u of this.units) this.despawn(u);
    this.units = [];
    for (const s of this.shots) if (s.mk) s.mk.t = 0;
    for (const a of this.aims) if (a.mk) a.mk.t = 0;
    this.aims = [];
    this.atkSaid = false; this.atkT = 0; this.bonusT = 0;
    this.shots = [];
    if (this.locks) this.locks.clear();
    this.incoming = null; this.alertStep(0);
    this.g.city.clearDynamic(d => !!d.rb);
    this.roadblocks = [];
  }
}
