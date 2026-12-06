/* Police players: all thirty units as something you drive.

   Five ways to move:
     ground   the getaway car's own physics (stepCar), retuned per unit from
              its weight, grip and power -- a SWAT truck leans and wallows, a
              hatch darts. SPACE is a handbrake, SHIFT the siren boost.
     hover    the same, with almost no sideways grip: it slides like a puck
     air      helicopters and the drone: W/S fly, A/D turn, SPACE climb, SHIFT drop
     jet      never slows below stall: W/S throttle, A/D bank, SPACE climb, SHIFT dive
     gunship  circles a point you steer with WASD; you look down the guns at it

   Every unit has two abilities, Q and E, each on its own cooldown. R resets
   (blow up, pick again). Anything that touches a getaway car travels to
   that player's machine as an event -- their car, their call. */

import { UNITS, CAR } from "./config.js";
import { newCarState, stepCar } from "./player.js";
import { clamp, damp, lerp, wrapAngle, smooth } from "./util.js";
import { GUNSHIP_BANK } from "./police.js";

export const GROUPS = [
  ["PATROL", ["cruiser", "hatchback", "suv", "moto", "interceptor", "unmarked", "highway", "van", "pickup"]],
  ["HEAVY", ["swat", "armored", "ramtruck", "transport"]],
  ["MILITARY", ["jeep", "humvee", "mrap", "apc", "ifv", "tank", "mlrs", "howitzer"]],
  ["AIR", ["heli", "heavyheli", "attackheli", "drone", "jet", "gunship"]],
  ["EXPERIMENTAL", ["hovercruiser", "hovertank", "chrono"]]
];

/* cls: how it moves. q / e: its abilities. */
export const VEH = {
  cruiser:      { cls: "car",  q: "spikes",     e: "pit",        blurb: "The all-rounder. Lay a strip, then knock them into it." },
  hatchback:    { cls: "car",  q: "nitro",      e: "jturn",      blurb: "Light and twitchy. Turns on a coin, flips round in a heartbeat." },
  suv:          { cls: "car",  q: "ram",        e: "spikes",     blurb: "Heavy enough to lean on a car and keep it there." },
  moto:         { cls: "moto", q: "nitro",      e: "taser",      blurb: "Fastest thing on two wheels. Fragile. Gets in close and zaps." },
  interceptor:  { cls: "car",  q: "nitro",      e: "tracker",    blurb: "Built to run them down. Tag a car and every cop sees it." },
  unmarked:     { cls: "car",  q: "stealth",    e: "nitro",      blurb: "No lights, no siren, no name tag. Until it's too late." },
  highway:      { cls: "car",  q: "nitro",      e: "spikesAhead", blurb: "Top-end speed. Fires a spike strip down the road ahead." },
  van:          { cls: "car",  q: "barriers",   e: "ram",        blurb: "Drops concrete out the back doors. Slow, solid." },
  pickup:       { cls: "car",  q: "harpoon",    e: "spikes",     blurb: "Hooks a car on a cable and hauls on it." },
  swat:         { cls: "car",  q: "ram",        e: "flashbang",  blurb: "Armoured truck. Blinds everything around it." },
  armored:      { cls: "car",  q: "ram",        e: "brace",      blurb: "Brace and it becomes a wall nothing moves." },
  ramtruck:     { cls: "car",  q: "ram",        e: "brace",      blurb: "The heaviest ram there is. Hit them, or be the wall they hit." },
  transport:    { cls: "car",  q: "roadblock",  e: "brace",      blurb: "Carries a whole roadblock. Lays it across the street behind." },
  jeep:         { cls: "car",  q: "hop",        e: "mg",         blurb: "Jumps what it can't go round. Gunner in the back." },
  humvee:       { cls: "car",  q: "mg",         e: "spikes",     blurb: "Roof gun that locks on and walks a burst onto them." },
  mrap:         { cls: "car",  q: "mg",         e: "brace",      blurb: "Mine-proof truck with a gun on top." },
  apc:          { cls: "car",  q: "autocannon", e: "flashbang",  blurb: "Three-round cannon bursts. Slow to turn, hard to stop." },
  ifv:          { cls: "car",  q: "autocannon", e: "brace",      blurb: "Turret cannon that shreds a car's hull." },
  tank:         { cls: "car",  q: "maingun",    e: "mg",         blurb: "One huge shell, telegraphed. A machine gun for the rest." },
  mlrs:         { cls: "car",  q: "salvo",      e: "deploy",     blurb: "Walks six rockets along where they're heading. Deploy to reload faster." },
  howitzer:     { cls: "car",  q: "heavyShell", e: "deploy",     blurb: "Long-range shell from blocks away. Deploy to fire faster." },
  heli:         { cls: "air",  q: "searchlight", e: "spikesAir", blurb: "Eye in the sky. Lights a car up for the whole force." },
  heavyheli:    { cls: "air",  q: "chaingun",   e: "searchlight", blurb: "Slow, armoured, with a chain gun under the nose." },
  attackheli:   { cls: "air",  q: "rockets",    e: "searchlight", blurb: "Rocket pods. Two at a time, where they're going." },
  drone:        { cls: "drone", q: "taser",     e: "emp",        blurb: "Tiny, quick, low. Zaps cars and drains their energy." },
  jet:          { cls: "jet",  q: "strafe",     e: "bombs",      blurb: "Can't slow down. Strafing runs and bomb sticks." },
  gunship:      { cls: "gunship", q: "gun105",  e: "gun25",      blurb: "Circles high above. You look straight down the barrels." },
  hovercruiser: { cls: "hover", q: "hoverDash", e: "nitro",      blurb: "No tyres to burst. Slides everywhere, dodges sideways." },
  hovertank:    { cls: "hover", q: "maingun",   e: "hoverDash",  blurb: "A main gun on a cushion of air." },
  chrono:       { cls: "car",  q: "warp",       e: "snare",      blurb: "Steps through time to where they'll be. Slows their clock." }
};

/* What each ability is called and does. cd = seconds between uses. */
export const ABIL = {
  spikes:      { name: "SPIKE STRIP", cd: 9, desc: "Drop a strip behind you" },
  spikesAhead: { name: "SPIKE LAUNCHER", cd: 11, desc: "Fire a strip 25 m up the road" },
  spikesAir:   { name: "SPIKE DROP", cd: 9, desc: "Drop a strip on the road below" },
  pit:         { name: "PIT", cd: 4, desc: "Sideswipe the way you're steering" },
  nitro:       { name: "NITRO", cd: 7, desc: "Three seconds of everything" },
  jturn:       { name: "J-TURN", cd: 3, desc: "Flip round on the spot" },
  ram:         { name: "RAM", cd: 9, desc: "Charge: hits spin or pin them" },
  brace:       { name: "BRACE", cd: 9, desc: "Lock down: an immovable wall" },
  taser:       { name: "TASER", cd: 6, range: 10, desc: "Zap a car close by: engine cut" },
  emp:         { name: "EMP", cd: 12, range: 15, desc: "Drain the energy of cars nearby" },
  tracker:     { name: "TRACKER", cd: 18, range: 75, desc: "Tag a car: every cop sees it" },
  searchlight: { name: "SEARCHLIGHT", cd: 0.6, range: 85, desc: "Light a car up (toggle)" },
  flashbang:   { name: "FLASHBANG", cd: 14, range: 24, desc: "Blind every car around you" },
  harpoon:     { name: "HARPOON", cd: 12, range: 30, desc: "Hook a car ahead and haul on it" },
  barriers:    { name: "BARRIERS", cd: 14, desc: "Drop concrete out the back" },
  roadblock:   { name: "ROADBLOCK", cd: 24, desc: "Lay a roadblock across the street" },
  stealth:     { name: "STEALTH", cd: 14, desc: "Eight seconds unseen" },
  hop:         { name: "HOP", cd: 3.5, desc: "Jump" },
  mg:          { name: "MACHINE GUN", cd: 2.6, range: 90, desc: "Burst at the locked car" },
  chaingun:    { name: "CHAIN GUN", cd: 3.2, range: 95, desc: "Long burst at the locked car" },
  autocannon:  { name: "AUTOCANNON", cd: 4, range: 100, desc: "Three cannon rounds" },
  maingun:     { name: "MAIN GUN", cd: 5.5, range: 120, desc: "One heavy shell, telegraphed" },
  rockets:     { name: "ROCKETS", cd: 4, range: 125, desc: "Two rockets where they're going" },
  salvo:       { name: "SALVO", cd: 9, range: 270, desc: "Six rockets walked along their path" },
  heavyShell:  { name: "HEAVY SHELL", cd: 6, range: 280, desc: "A big shell from far away" },
  deploy:      { name: "DEPLOY", cd: 1.5, desc: "Brace and reload twice as fast (toggle)" },
  strafe:      { name: "GUNS", cd: 0, hold: true, desc: "Hold: cannon down the nose line" },
  bombs:       { name: "BOMBS", cd: 8, desc: "Six bombs along your path" },
  gun105:      { name: "105 MM", cd: 3.5, desc: "Heavy shell on the reticle" },
  gun25:       { name: "25 MM", cd: 0.9, desc: "Burst on the reticle" },
  hoverDash:   { name: "SIDE DASH", cd: 3, desc: "Dash the way you're steering" },
  warp:        { name: "TIME WARP", cd: 9, range: 170, desc: "Appear behind the locked car" },
  snare:       { name: "TIME SNARE", cd: 14, range: 28, desc: "Slow a car's clock" }
};

export const CONTROLS = {
  car: "W/S drive  ·  A/D steer  ·  SPACE handbrake  ·  SHIFT siren boost",
  moto: "W/S drive  ·  A/D lean  ·  SPACE handbrake  ·  SHIFT siren boost",
  hover: "W/S thrust  ·  A/D turn  ·  SPACE drift  ·  SHIFT boost",
  air: "W/S fly  ·  A/D turn  ·  SPACE climb  ·  SHIFT descend",
  drone: "W/S fly  ·  A/D turn  ·  SPACE climb  ·  SHIFT descend",
  jet: "W/S throttle  ·  A/D bank  ·  SPACE climb  ·  SHIFT dive",
  gunship: "MOUSE turn the view  ·  W A S D move the aim  ·  SHIFT faster  ·  WHEEL zoom"
};

/* Bars for the selection screen, 0..1. */
export function statsOf(type) {
  const d = UNITS[type], cls = VEH[type].cls;
  const speed = clamp((d.speed - 28) / (cls === "jet" ? 112 : 40), 0, 1);
  const armour = clamp(Math.log(Math.min(d.hp, 1000) / 18) / Math.log(1000 / 18), 0, 1);
  const handling = cls === "jet" ? 0.35 : cls === "gunship" ? 0.2 : cls === "air" || cls === "drone" ? 0.75 + (cls === "drone" ? 0.2 : 0) - (d.mass || 1) * 0.04
    : clamp(((d.grip || 7) - 4.5) / 6 + (2 - Math.min(2, (d.mass || 1) / 3)) * 0.2, 0.1, 1);
  const weight = clamp(Math.log((d.mass || 1) * 2) / Math.log(40), 0, 1);
  return { speed, armour, handling, weight };
}

function tuning(type, u) {
  const d = UNITS[type], cls = VEH[type].cls, m = d.mass || 1, heavy = clamp((m - 1) / 8, 0, 1);
  const T = Object.assign({}, CAR, {
    maxSpeed: d.speed, boostSpeedMul: 1.2, accel: (d.accel || 12) * 1.12, brake: lerp(30, 17, heavy), reverseMax: 14,
    gripRoad: (d.grip || 7.5) * 1.25, gripDrift: lerp(1.6, 2.6, heavy),
    driftOnSpeed: [14, 26], driftOnSteer: [0.5 + heavy * 0.3, 0.9 + heavy * 0.08],
    yawRateLow: CAR.yawRateLow * lerp(1, 0.6, heavy), yawRateHigh: CAR.yawRateHigh * lerp(1, 0.72, heavy),
    rocketThrust: 0, radius: clamp(u.rad, 0.85, 1.7), offs: [u.len * 0.3, 0, -u.len * 0.3], reach: u.len * 0.5 + 2.5, mass: m
  });
  if (cls === "moto") Object.assign(T, { yawRateLow: 2.9, yawRateHigh: 1.65, gripRoad: 11, driftOnSteer: [0.75, 0.98], radius: 0.7 });
  if (cls === "hover") Object.assign(T, { gripRoad: 3.0, gripDrift: 1.0, driftOnSpeed: [8, 18], yawRateLow: T.yawRateLow * 1.15, yawRateHigh: T.yawRateHigh * 1.2 });
  if (type === "chrono") Object.assign(T, { gripRoad: 12, gripDrift: 2.0 });
  return T;
}

const _obs = [];
export class Pilot {
  /* M: what the pilot needs from the multiplayer session --
       police, city, fx, audio, nid, racers(), obstacles(out), emit(kind, data),
       addDynamic(d, life), say(text, kind), lockable(range, cone, needSight) */
  constructor(type, M) {
    this.type = type; this.M = M; this.def = UNITS[type]; this.v = VEH[type]; this.cls = this.v.cls;
    this.q = ABIL[this.v.q]; this.e = ABIL[this.v.e];
    this.cd = { q: 0, e: 0 };
    this.energy = 100; this.sinceBoost = 9;
    this.hp = this.def.hp; this.maxHp = this.def.hp;
    this.fx = {};               // running effects: name -> seconds left
    this.heat = 0;              // jet guns
    this.lock = null;
    this.dead = false;
  }
  spawn(at) {
    const M = this.M, P = M.police;
    const u = P.spawn(this.type, { x: at.x, z: at.z, yaw: at.yaw }, { local: true, nid: M.nid });
    if (!u) return false;
    this.u = u;
    this.T = this.cls === "car" || this.cls === "moto" || this.cls === "hover" ? tuning(this.type, u) : null;
    const s = this.s = newCarState(at.x, at.z, at.yaw);
    if (this.cls === "air" || this.cls === "drone") { s.y = at.y ?? (this.cls === "drone" ? 6 : 26); s.onGround = false; }
    if (this.cls === "jet") { s.y = at.y ?? 80; s.onGround = false; this.V = 105; s.vx = Math.sin(at.yaw) * this.V; s.vz = Math.cos(at.yaw) * this.V; }
    if (this.cls === "gunship") { this.gc = { x: at.cx ?? at.x, z: at.cz ?? at.z }; this.orbit = 0; s.y = 95; }
    s.hover = this.cls === "hover";
    this.sync(0);
    return true;
  }
  destroy() { if (this.u && !this.u.gone) this.M.police.despawn(this.u); this.u = null; }

  /* ── per fixed step ───────────────────────────────────────────────────── */
  step(dt, I) {
    if (this.dead || !this.u) return;
    this.steerNow = I.steer;
    for (const k in this.fx) { this.fx[k] -= dt; if (this.fx[k] <= 0) { delete this.fx[k]; this.endFx(k); } }
    this.cd.q = Math.max(0, this.cd.q - dt * this.reloadMul("q"));
    this.cd.e = Math.max(0, this.cd.e - dt * this.reloadMul("e"));
    // siren boost energy
    this.sinceBoost += dt;
    if (this.sinceBoost > 1.5) this.energy = Math.min(100, this.energy + 14 * dt);
    this.lock = this.findLock();
    // abilities
    if (I.tapQ) this.use("q");
    if (I.tapE) this.use("e");
    if (this.q.hold) this.holdFire(dt, I.holdQ);
    switch (this.cls) {
      case "air": case "drone": this.flyStep(dt, I); break;
      case "jet": this.jetStep(dt, I); break;
      case "gunship": this.gunshipStep(dt, I); break;
      default: this.driveStep(dt, I);
    }
    if (this.fx.harpoonLine) this.drawHarpoon();
    if (this.drops) this.dropStep(dt);
    this.sync(dt);
  }
  reloadMul(k) { return this.deployed && k === "q" ? 2 : 1; }      // deployed artillery reloads twice as fast

  driveStep(dt, I) {
    const s = this.s, T = this.T;
    let Tc = T;
    const locked = this.fx.brace || this.deployed;
    if (this.fx.nitro) Tc = Object.assign({}, T, { maxSpeed: T.maxSpeed * 1.32, accel: T.accel * 2.3 });
    if (this.fx.ram) Tc = Object.assign({}, Tc, { maxSpeed: Tc.maxSpeed * 1.12, accel: Tc.accel * 2.6, yawRateLow: Tc.yawRateLow * 0.8, yawRateHigh: Tc.yawRateHigh * 0.8 });
    const boost = I.boost && I.throttle > 0 && this.energy > 2 && !locked;
    if (boost) { this.energy -= 26 * dt; this.sinceBoost = 0; }
    const ctl = { steer: locked ? 0 : I.steer, throttle: locked ? 0 : I.throttle, brake: locked ? 1 : I.brake, noReverse: !!locked, boost, rocket: false, hand: I.space || !!this.fx.jturn };
    const hit = stepCar(s, ctl, dt, this.M.city, Tc);
    if (locked) { s.vx *= Math.exp(-10 * dt); s.vz *= Math.exp(-10 * dt); s.yawRate *= Math.exp(-10 * dt); }
    if (hit > 12) {
      this.hurt((hit - 12) * 1.4 / Math.sqrt(T.mass), "wall");
      this.M.audio.crash(Math.min(1.2, hit / 30), s.x, s.z); this.M.fx.spark(s.x, 0.8, s.z, 6 + hit * 0.4); this.M.shake(Math.min(0.6, hit / 40));
    }
    this.boosting = boost;
    this.contacts(dt);
  }

  /* Helicopters and the drone. */
  flyStep(dt, I) {
    const s = this.s, d = this.def, drone = this.cls === "drone";
    const max = d.speed * (I.boost && false ? 1.2 : 1), acc = (d.accel || 9) * (drone ? 1.3 : 1.7);
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    const fwd = I.throttle - I.brake;
    const wantX = fx * fwd * max, wantZ = fz * fwd * max;
    const k = Math.min(1, acc / max * dt * 1.6);
    s.vx += (wantX - s.vx) * k; s.vz += (wantZ - s.vz) * k;
    s.yawRate = damp(s.yawRate, I.steer * (drone ? 2.8 : 1.5), drone ? 9 : 5, dt);
    s.yaw = wrapAngle(s.yaw + s.yawRate * dt);
    const climb = (I.space ? 1 : 0) - (I.boost ? 1 : 0);
    s.vy = damp(s.vy, climb * (drone ? 10 : 13), 4, dt);
    s.x += s.vx * dt; s.z += s.vz * dt; s.y += s.vy * dt;
    const city = this.M.city, floor = city.surfaceAt(s.x, s.z, s.y) + (drone ? 1.3 : 3.2);
    if (s.y < floor) { s.y = floor; s.vy = Math.max(0, s.vy); }
    s.y = Math.min(s.y, drone ? 45 : 170);
    // walls: a rotor in a tower is not survivable for long
    const r = drone ? 0.8 : Math.min(3, this.u.rad + 0.8);
    for (const b of city.walls(s.x, s.z, r, _obs)) {
      if (s.y > b.h + 0.5 || s.y + 2 < (b.base || 0)) continue;
      const px = clamp(s.x, b.x0, b.x1), pz = clamp(s.z, b.z0, b.z1);
      let nx = s.x - px, nz = s.z - pz, dd = Math.hypot(nx, nz);
      if (dd < 1e-4) { nx = -fx; nz = -fz; dd = 1; } else { nx /= dd; nz /= dd; }
      s.x = px + nx * r; s.z = pz + nz * r;
      const vn = s.vx * nx + s.vz * nz;
      if (vn < 0) { s.vx -= nx * vn * 1.5; s.vz -= nz * vn * 1.5; if (-vn > 10) { this.hurt((-vn - 10) * 2, "wall"); this.M.fx.spark(px, s.y, pz, 10); this.M.audio.crash(0.6, px, pz); } }
    }
    s.onGround = false;
    // body lean: nose into the direction of travel, roll into turns
    const vf = s.vx * fx + s.vz * fz, vs = s.vx * Math.cos(s.yaw) - s.vz * Math.sin(s.yaw);
    this.tilt = { x: clamp(vf * 0.012, -0.3, 0.3), z: clamp(-vs * 0.012 - s.yawRate * 0.12, -0.35, 0.35) };
    if (this.searchOn) this.spotStep(dt);
    this.contacts(dt);
  }

  /* The jet: speed is life. */
  jetStep(dt, I) {
    const s = this.s, city = this.M.city;
    const tgtV = clamp((this.Vset ?? 105) + (I.throttle - I.brake) * 45 * dt, 72, 150);
    this.Vset = tgtV;
    this.V = damp(this.V, tgtV, 1.2, dt);
    s.yawRate = damp(s.yawRate, I.steer * 0.85, 2.5, dt);
    s.yaw = wrapAngle(s.yaw + s.yawRate * dt);
    const climb = (I.space ? 1 : 0) - (I.boost ? 1 : 0);
    s.vy = damp(s.vy, climb * 42, 1.8, dt);
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    s.vx = fx * this.V; s.vz = fz * this.V;
    // a tower coming up in the next second and a half: the jet hauls itself
    // up and over it (the street is still yours to hit)
    let need = 0;
    for (let k = 1; k <= 8; k++) {
      const t = k * 0.2, x = s.x + s.vx * t, z = s.z + s.vz * t;
      for (const b of city.walls(x, z, 6, _obs)) if (s.y > (b.base || 0) - 3) need = Math.max(need, (b.h + 6 - s.y) / t);
    }
    if (need > 0) {
      s.vy = Math.max(s.vy, Math.min(75, need));
      if (!(this.pullT > this.M.now() - 2.5)) { this.pullT = this.M.now(); this.M.say("PULL UP", "bad"); }
    }
    s.x += s.vx * dt; s.z += s.vz * dt; s.y = Math.min(220, s.y + s.vy * dt);
    s.onGround = false;
    this.tilt = { x: -Math.atan2(s.vy, this.V), z: clamp(-s.yawRate * 0.9, -1.1, 1.1) };
    // the ground and the towers win
    const ground = city.surfaceAt(s.x, s.z, s.y + 0.5);
    let crash = s.y < ground + 1.5;
    if (!crash) for (const b of city.walls(s.x, s.z, 4, _obs)) if (s.y < b.h && s.y > (b.base || 0) - 3) crash = true;
    if (crash) { this.hurt(1e6, "crash"); return; }
  }

  /* The gunship: you steer the point it circles, and look down at it. */
  gunshipStep(dt, I) {
    const s = this.s, c = this.gc, M = this.M;
    // WASD moves the aim point, relative to the way the gunner is looking
    const yaw = M.camYaw ? M.camYaw() : 0;
    const fx = Math.sin(yaw), fz = Math.cos(yaw), lx = Math.cos(yaw), lz = -Math.sin(yaw);
    const sp = I.boost ? 90 : 45, f = I.throttle - I.brake, l = I.steer;
    this.gv = this.gv || { x: 0, z: 0 };
    this.gv.x = damp(this.gv.x, (fx * f + lx * l) * sp, 5, dt); this.gv.z = damp(this.gv.z, (fz * f + lz * l) * sp, 5, dt);
    c.x += this.gv.x * dt; c.z += this.gv.z * dt;
    this.M.ensureCity && this.M.ensureCity(c.x, c.z);
    // the aircraft circles; the circle drifts over to wherever you're aiming
    const oc = this.oc || (this.oc = { x: c.x, z: c.z });
    const k = 1 - Math.exp(-0.45 * dt);
    oc.x += (c.x - oc.x) * k; oc.z += (c.z - oc.z) * k;
    this.orbit += dt * 0.18;
    const R = 150;
    const nx = oc.x + Math.cos(this.orbit) * R, nz = oc.z + Math.sin(this.orbit) * R;
    s.vx = (nx - s.x) / Math.max(dt, 1e-3); s.vz = (nz - s.z) / Math.max(dt, 1e-3); s.vy = 0;
    s.x = nx; s.z = nz; s.y = 95;
    s.yaw = Math.atan2(-Math.sin(this.orbit), Math.cos(this.orbit));
    s.yawRate = -0.18;
    s.onGround = false;
    this.tilt = { x: 0, z: GUNSHIP_BANK };
  }
  /* The side guns, on the inside of the circle. */
  gunPort() {
    const s = this.s, lx = Math.cos(s.yaw), lz = -Math.sin(s.yaw);
    return { x: s.x - lx * 3, y: s.y - 2.5, z: s.z - lz * 3 };
  }

  /* My vehicle against everyone else's (I only move myself: they do the same). */
  contacts(dt) {
    const s = this.s, M = this.M, u = this.u;
    const air = this.cls === "air" || this.cls === "drone";
    const m = this.fx.brace || this.deployed ? 30 : (this.def.mass || 1);
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    const mine = air ? [0] : [u.len * 0.28, -u.len * 0.28];
    const myR = air ? Math.min(2.4, u.rad + 0.4) : u.rad;
    for (const o of M.obstacles(_obs)) {
      if (Math.abs(o.x - s.x) > 14 || Math.abs(o.z - s.z) > 14) continue;
      if (s.y > (o.y || 0) + (o.h || 1.6) + 0.3 || s.y + (air ? 1.8 : 1.6) < (o.y || 0)) continue;
      const ofx = Math.sin(o.yaw), ofz = Math.cos(o.yaw);
      for (const a of mine) for (const b of o.circles) {
        const ax = s.x + fx * a, az = s.z + fz * a, bx = o.x + ofx * b, bz = o.z + ofz * b;
        const ex = ax - bx, ez = az - bz, ed = Math.hypot(ex, ez), mm = myR + o.r;
        if (ed >= mm || ed < 1e-4) continue;
        const nx = ex / ed, nz = ez / ed, pen = mm - ed;
        const w = o.mass / (m + o.mass);
        s.x += nx * pen * w; s.z += nz * pen * w;
        const rv = (s.vx - o.vx) * nx + (s.vz - o.vz) * nz;
        if (rv < 0) {
          const j = -rv * 1.2 * w;
          s.vx += nx * j; s.vz += nz * j;
          if (-rv > 8 && !(this.lastBang > M.now() - 0.4)) {
            this.lastBang = M.now();
            M.audio.crash(Math.min(1.2, -rv / 25 + 0.2), (s.x + o.x) / 2, (s.z + o.z) / 2);
            M.fx.spark((s.x + o.x) / 2, s.y + 0.8, (s.z + o.z) / 2, 6 - rv * 0.4);
            M.shake(Math.min(0.6, -rv / 40));
            if (-rv > 18) this.hurt((-rv - 18) * 0.8 / Math.sqrt(m), "crash");
          }
        }
      }
    }
  }

  hurt(n, kind) {
    if (this.dead || this.cls === "gunship" || this.def.hp >= 5000 && kind !== "crash") return;
    this.hp -= n;
    if (this.hp <= 0) this.M.wrecked(kind);
  }

  /* ── abilities ─────────────────────────────────────────────────────────── */
  findLock() {
    // the longest-ranged targeted ability decides how far we look
    let range = 0;
    for (const k of ["q", "e"]) { const A = ABIL[this.v[k]]; if (A.range) range = Math.max(range, A.range); }
    if (!range) return null;
    const air = this.cls !== "car" && this.cls !== "moto" && this.cls !== "hover";
    return this.M.lockable(range, air);
  }
  canUse(k) { return this.cd[k] <= 0 && !this.dead; }
  use(k) {
    const id = this.v[k], A = ABIL[id];
    if (A.hold) return;
    if (!this.canUse(k)) { this.M.deny(k); return; }
    const ok = this.run(id, A);
    if (ok === false) { this.M.deny(k, this.denyWhy); return; }
    this.cd[k] = A.cd;
    this.M.fired(k);
  }
  /* Run ability `id`. Returns false (and sets denyWhy) if it can't go now. */
  run(id, A) {
    const M = this.M, s = this.s, u = this.u, P = M.police;
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw), lx = Math.cos(s.yaw), lz = -Math.sin(s.yaw);
    const L = this.lock, inRange = r => L && Math.hypot(L.x - s.x, L.z - s.z) <= r;
    const need = r => { if (!inRange(r)) { this.denyWhy = L ? "OUT OF RANGE" : "NO TARGET"; return false; } return true; };
    const grid = yaw => Math.round(yaw / (Math.PI / 2)) * (Math.PI / 2);
    this.denyWhy = "";
    switch (id) {
      case "spikes": {
        const g = grid(s.yaw);
        M.addDynamic({ type: "spike_strip", x: s.x - fx * (u.len * 0.5 + 3), z: s.z - fz * (u.len * 0.5 + 3), rot: g + Math.PI / 2, spikes: true }, 22);
        M.audio.crash(0.2, s.x, s.z); M.say("SPIKES DOWN", "trick"); return true;
      }
      case "spikesAhead": {
        const g = grid(s.yaw), d = 25 + Math.max(0, s.vx * fx + s.vz * fz) * 0.4;
        const x = s.x + fx * d, z = s.z + fz * d;
        if (M.city.walls(x, z, 1.5).length) { this.denyWhy = "BLOCKED"; return false; }
        M.addDynamic({ type: "spike_strip", x, z, rot: g + Math.PI / 2, spikes: true }, 22);
        M.fx.spark(x, 0.3, z, 12); M.audio.whoosh(s.x, s.z, 1); return true;
      }
      case "spikesAir": {
        // dropped: it carries the helicopter's speed down to the road
        const g = grid(s.yaw), h = Math.max(1, s.y - M.city.surfaceAt(s.x, s.z, s.y)), tf = Math.sqrt(2 * h / 22);
        const x = s.x + s.vx * tf, z = s.z + s.vz * tf;
        if (!M.city.isRoad(x, z)) { this.denyWhy = "NOT OVER A ROAD"; return false; }
        this.drops = this.drops || [];
        this.drops.push({ t: 0, tf, x0: s.x, y0: s.y - 1, z0: s.z, x, z, fn: () => { M.addDynamic({ type: "spike_strip", x, z, rot: g + Math.PI / 2, spikes: true }, 22); M.fx.spark(x, 0.3, z, 10); M.audio.crash(0.25, x, z); } });
        M.audio.whoosh(s.x, s.z, 0.6); return true;
      }
      case "pit": {
        const dir = Math.abs(this.steerNow || 0) > 0.2 ? Math.sign(this.steerNow) : (L ? Math.sign((L.x - s.x) * lx + (L.z - s.z) * lz) || 1 : 1);
        s.vx += lx * dir * 11; s.vz += lz * dir * 11; this.fx.ram = 0.6;
        M.audio.whoosh(s.x, s.z, 0.8); return true;
      }
      case "nitro": this.fx.nitro = 3; M.audio.crackle(0.1); M.fx.spark(s.x - fx * 2.4, 0.5, s.z - fz * 2.4, 14, null, [0.4, 0.8, 1]); return true;
      case "jturn": {
        if (!s.onGround) { this.denyWhy = "IN THE AIR"; return false; }
        const dir = Math.abs(this.steerNow || 0) > 0.2 ? Math.sign(this.steerNow) : 1;
        s.yawRate += dir * 9.5; s.drift = 1; this.fx.jturn = 0.4; return true;
      }
      case "ram": this.fx.ram = 2.6; M.say("RAM", "trick"); M.audio.crackle(0.1); return true;
      case "brace": this.fx.brace = 4; M.say("BRACED", "trick"); M.audio.crash(0.35, s.x, s.z); return true;
      case "deploy": this.deployed = !this.deployed; M.say(this.deployed ? "DEPLOYED" : "MOBILE", "trick"); M.audio.crash(0.3, s.x, s.z); return true;
      case "hop": {
        if (!s.onGround) { this.denyWhy = "IN THE AIR"; return false; }
        s.onGround = false; s.vy = 10.5; s.y += 0.05; M.audio.whoosh(s.x, s.z, 1); return true;
      }
      case "hoverDash": {
        const dir = Math.abs(this.steerNow || 0) > 0.2 ? Math.sign(this.steerNow) : 0;
        if (dir) { s.vx += lx * dir * 16; s.vz += lz * dir * 16; } else { s.vx += fx * 16; s.vz += fz * 16; }
        M.fx.shockwave(s.x, s.y + 0.4, s.z, false); M.audio.whoosh(s.x, s.z, 1); return true;
      }
      case "stealth": this.fx.stealth = 8; u.lights = false; M.say("STEALTH", "trick"); return true;
      case "taser": {
        if (!need(A.range)) return false;
        M.effect(L, "zap", { dmg: 5, t: 1.1 });
        const y0 = this.cls === "drone" || this.cls === "air" ? s.y - 0.4 : s.y + 1;
        const pts = []; for (let i = 0; i <= 7; i++) { const t = i / 7; pts.push({ x: lerp(s.x, L.x, t) + (Math.random() - 0.5) * 0.6, y: lerp(y0, L.y + 0.8, t) + (Math.random() - 0.5) * 0.4, z: lerp(s.z, L.z, t) + (Math.random() - 0.5) * 0.6 }); }
        M.fx.rib.add(pts, 0.12, 1.5, 2.5, 5, 1, 0.14); M.audio.zap(); return true;
      }
      case "emp": {
        const hit = M.racersNear(s.x, s.z, A.range);
        for (const r of hit) M.effect(r, "emp", { drain: 40, t: 2.5 });
        M.fx.shockwave(s.x, s.y + 0.5, s.z, false); M.fx.shockwave(s.x, s.y + 1.5, s.z, false); M.audio.zap();
        if (!hit.length) M.say("NO CARS IN RANGE", "trick");
        return true;
      }
      case "tracker": {
        if (!need(A.range)) return false;
        M.effect(L, "track", { t: 25 }); M.say("TRACKER ON " + L.name, "good"); M.audio.ui("click"); return true;
      }
      case "searchlight": {
        this.searchOn = !this.searchOn;
        if (!this.searchOn) { u.spot = null; }
        M.say(this.searchOn ? "SEARCHLIGHT ON" : "SEARCHLIGHT OFF", "trick"); return true;
      }
      case "flashbang": {
        M.effect(null, "flash", { x: s.x, z: s.z, r: A.range });
        M.fx.explosion(s.x, s.y + 2, s.z, 0.5); M.audio.explode(s.x, s.z, 0.5); return true;
      }
      case "harpoon": {
        if (!need(A.range)) return false;
        const along = (L.x - s.x) * fx + (L.z - s.z) * fz;
        if (along < 0) { this.denyWhy = "TARGET BEHIND"; return false; }
        M.effect(L, "harpoon", { t: 2.6, from: M.nid });
        this.fx.harpoonLine = 2.6; this.hooked = L.nid; M.audio.whoosh(s.x, s.z, 1); return true;
      }
      case "barriers": {
        const g = grid(s.yaw), bx = Math.sin(g), bz = Math.cos(g), cx = Math.cos(g), cz = -Math.sin(g);
        const back = u.len * 0.5 + 4;
        for (const o of [-3.2, 0, 3.2]) M.addDynamic({ type: "jersey", x: s.x - bx * back + cx * o, z: s.z - bz * back + cz * o, rot: g + Math.PI / 2 }, 20);
        M.audio.crash(0.5, s.x, s.z); return true;
      }
      case "roadblock": {
        const city = M.city, g = grid(s.yaw), bx = Math.sin(g), bz = Math.cos(g);
        const back = u.len * 0.5 + 8;
        let x = s.x - bx * back, z = s.z - bz * back;
        // across the whole street: centre it on the road line
        if (Math.abs(bz) > 0.5) x = city.roadLine(x); else z = city.roadLine(z);
        if (!city.isRoad(x, z)) { this.denyWhy = "NOT ON A ROAD"; return false; }
        const cx = Math.cos(g), cz = -Math.sin(g);
        for (let k = -3; k <= 3; k++) M.addDynamic({ type: Math.abs(k) === 3 ? "jersey" : "barrier", x: x + cx * k * 2.6, z: z + cz * k * 2.6, rot: g + Math.PI / 2 }, 30);
        for (const sd of [-1, 1]) M.addDynamic({ type: "spike_strip", x: x - bx * 3 + cx * sd * 4, z: z - bz * 3 + cz * sd * 4, rot: g + Math.PI / 2, spikes: true }, 30);
        M.say("ROADBLOCK DOWN", "good"); M.audio.crash(0.7, x, z); return true;
      }
      case "mg": case "chaingun": {
        if (!need(A.range)) return false;
        const n = id === "chaingun" ? 10 : 6, lead = 0.7;
        P.warn(u, L.x + L.vx * lead, L.z + L.vz * lead, 0.55, (x, z) => {
          const ty = (this.M.racerByNid(L.nid) || L).y + 0.8;
          for (let k = 0; k < n; k++) P.bullet(u, x + (Math.random() - 0.5) * 1.6, ty, z + (Math.random() - 0.5) * 1.6, id === "chaingun" ? 2 : 2.2, 4, [1, 0.75, 0.35], true);
          M.audio.gunBurst && M.audio.gunBurst(u.x, u.z, n);
        });
        return true;
      }
      case "autocannon": {
        if (!need(A.range)) return false;
        const tx = L.x + L.vx, tz = L.z + L.vz;
        P.warn(u, tx, tz, 0.75, (x, z) => { for (let k = 0; k < 3; k++) P.cannon(u, x + (Math.random() - 0.5) * 3, z + (Math.random() - 0.5) * 3, 9, 3.5); }, 3.5);
        return true;
      }
      case "maingun": {
        if (!need(A.range)) return false;
        const d = Math.hypot(L.x - s.x, L.z - s.z), lead = (d / 120 + 1.0) * 0.8;
        P.warn(u, L.x + L.vx * lead, L.z + L.vz * lead, 1.0, (x, z) => P.cannon(u, x, z, 34, 6), 6);
        return true;
      }
      case "rockets": {
        if (!need(A.range)) return false;
        for (let k = 0; k < 2; k++) P.shell(L.x + L.vx * 1.2 + (Math.random() - 0.5) * 6, L.z + L.vz * 1.2 + (Math.random() - 0.5) * 6, 1.2 + k * 0.25, 5, 18, u);
        M.audio.whoosh(s.x, s.z, 1); return true;
      }
      case "salvo": {
        if (!need(A.range)) return false;
        for (let k = 0; k < 6; k++) { const t = 2.2 + k * 0.35; P.shell(L.x + L.vx * t + (Math.random() - 0.5) * 8, L.z + L.vz * t + (Math.random() - 0.5) * 8, t, 5.5, 22, u); }
        M.audio.cannon(s.x, s.z, true); return true;
      }
      case "heavyShell": {
        if (!need(A.range)) return false;
        const t = 2.6; P.shell(L.x + L.vx * t, L.z + L.vz * t, t, 8, 38, u);
        M.audio.cannon(s.x, s.z, true); return true;
      }
      case "bombs": {
        const V = Math.hypot(s.vx, s.vz), h = Math.max(0, s.y - 0);
        const fall = Math.sqrt(2 * h / 22);                                    // time for a bomb to fall from here
        for (let k = 0; k < 6; k++) {
          const d = fall + k * 0.08;
          P.shell(s.x + s.vx * d + lx * (Math.random() - 0.5) * 4, s.z + s.vz * d + lz * (Math.random() - 0.5) * 4, d, 6, 24, u);
        }
        M.audio.whoosh(s.x, s.z, 1); return V > 0;
      }
      case "gun105": {
        const c = this.gc;
        P.shell(c.x + (Math.random() - 0.5) * 2, c.z + (Math.random() - 0.5) * 2, 1.7, 7, 30, u);
        M.audio.cannon(s.x, s.z, true); M.shake(0.25); return true;
      }
      case "gun25": {
        const c = this.gc;
        const o = this.gunPort();
        for (let k = 0; k < 8; k++) P.round(u, c.x + (Math.random() - 0.5) * 7, c.z + (Math.random() - 0.5) * 7, 3, k % 2 === 0, o);
        M.fx.muzzle(o.x, o.y, o.z);
        M.audio.gunBurst && M.audio.gunBurst(s.x, s.z, 8); return true;
      }
      case "warp": {
        if (!need(A.range)) return false;
        const sp = Math.hypot(L.vx, L.vz) || 1, hx = L.vx / sp, hz = L.vz / sp;
        const tx = L.x + L.vx * 1.4 - hx * 14, tz = L.z + L.vz * 1.4 - hz * 14;
        if (M.city.walls(tx, tz, 2.5).length) { this.denyWhy = "NO ROOM THERE"; return false; }
        const path = []; for (let k = 0; k <= 8; k++) path.push({ x: lerp(s.x, tx, k / 8), y: s.y, z: lerp(s.z, tz, k / 8), yaw: s.yaw });
        M.fx.mirage(path, true); M.fx.shockwave(s.x, s.y, s.z, true);
        s.x = tx; s.z = tz; s.yaw = Math.atan2(hx, hz); s.vx = hx * sp * 0.9; s.vz = hz * sp * 0.9; s.yawRate = 0;
        M.fx.shockwave(tx, s.y, tz, true); M.audio.timeStop(true, 0.3, true); M.flash(0.25, [1, 0.4, 1]);
        M.teleported();
        return true;
      }
      case "snare": {
        if (!need(A.range)) return false;
        M.effect(L, "snare", { t: 2.8 });
        M.fx.shockwave(L.x, L.y + 0.5, L.z, true); M.audio.timeStop(true, 0.3, true); return true;
      }
    }
    return false;
  }
  /* Held weapons (the jet's guns). */
  holdFire(dt, on) {
    const s = this.s, M = this.M;
    this.heat = Math.max(0, this.heat - dt * (on && !this.over ? 0 : 0.45));
    if (this.over && this.heat < 0.35) this.over = false;
    if (!on || this.over) { this.gunT = 0; return; }
    this.heat += dt * 0.3;
    if (this.heat >= 1) { this.over = true; M.say("GUNS HOT", "bad"); return; }
    this.gunT = (this.gunT || 0) - dt;
    if (this.gunT > 0) return;
    this.gunT = 0.035;
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    // the guns are boresighted down the nose: where that line meets the street
    const pitch = Math.atan2(s.vy, this.V || 100) - 0.22;        // a little nose-down bias on the gun line
    const range = pitch < -0.05 ? clamp(s.y / Math.tan(-pitch), 40, 420) : 420;
    const tx = s.x + fx * range + (Math.random() - 0.5) * 3, tz = s.z + fz * range + (Math.random() - 0.5) * 3;
    this.M.police.round(this.u, tx, tz, 4, (this.shotN = (this.shotN || 0) + 1) % 3 === 0);
    if (this.shotN % 2 === 0) M.fx.muzzle(s.x + fx * 5, s.y - 0.4, s.z + fz * 5);
    if (!(this.brrt > M.now() - 0.5)) { this.brrt = M.now(); M.audio.gunRun && M.audio.gunRun(this.u); }
  }
  spotStep(dt) {
    const s = this.s, u = this.u;
    const L = this.M.lockable(ABIL.searchlight.range, true);
    const tx = L ? L.x : s.x + Math.sin(s.yaw) * 14, tz = L ? L.z : s.z + Math.cos(s.yaw) * 14;
    u.spot = { x: damp(u.spot ? u.spot.x : tx, tx, 4, dt), z: damp(u.spot ? u.spot.z : tz, tz, 4, dt) };
    if (L && Math.hypot(u.spot.x - L.x, u.spot.z - L.z) < 6) { this.spotT = (this.spotT || 0) + dt; if (this.spotT > 1) { this.spotT = 0; this.M.effect(L, "track", { t: 2.5, quiet: true }); } }
  }
  /* Things falling out of an aircraft on their way to the road. */
  dropStep(dt) {
    const fx = this.M.fx;
    this.drops = this.drops.filter(d => {
      d.t += dt;
      const k = Math.min(1, d.t / d.tf);
      const x = lerp(d.x0, d.x, k), z = lerp(d.z0, d.z, k), y = lerp(d.y0, 0.3, k * k);
      fx.glow.add({ x, y, z, vx: 0, vy: 0, vz: 0, life: 0.03, s0: 0.7, s1: 0.6, r: 1.2, g: 1.2, b: 1.3, a: 0.6, shape: 0 });
      if (k < 1) return true;
      d.fn(); return false;
    });
  }
  drawHarpoon() {
    const L = this.M.racerByNid(this.hooked), s = this.s;
    if (!L) return;
    this.M.fx.rib.add([{ x: s.x, y: s.y + 1.2, z: s.z }, { x: L.x, y: L.y + 0.8, z: L.z }], 0.05, 1.6, 1.6, 1.7, 0.9, 0.02);
  }
  endFx(k) {
    if (k === "stealth" && this.u) this.u.lights = true;
    if (k === "harpoonLine") this.hooked = null;
  }

  /* Mirror the state onto the visible unit (and the network record). */
  sync(dt) {
    const s = this.s, u = this.u;
    if (!u || u.gone) return;
    u.x = s.x; u.z = s.z; u.vx = s.vx; u.vz = s.vz; u.vy = s.vy; u.yaw = s.yaw; u.yawRate = s.yawRate;
    u.y = this.cls === "hover" ? s.y + 0.55 + Math.sin(performance.now() / 430) * 0.1 : s.y;
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw), vf = s.vx * fx + s.vz * fz;
    if (this.cls === "car" || this.cls === "hover") {
      // body pitch on a jump, a touch of roll in a slide
      u.tilt = { x: s.onGround ? 0 : clamp(-s.vy * 0.015, -0.3, 0.3), z: clamp(-s.yawRate * vf * 0.004, -0.08, 0.08) };
    } else if (this.cls === "moto") {
      this.lean = damp(this.lean || 0, clamp(-s.yawRate * vf * 0.018, -0.6, 0.6), 8, dt);
      u.tilt = { x: s.onGround ? 0 : clamp(-s.vy * 0.015, -0.3, 0.3), z: this.lean };
    } else u.tilt = this.tilt || { x: 0, z: 0 };
    u.parked = !!(this.fx.brace || this.deployed);
    u.ram = !!this.fx.ram;
    u.boosting = !!this.boosting || !!this.fx.nitro;
    u.hp = this.hp;
    if (u.h.turret) {
      // track the locked car; with nothing locked, swing back to straight ahead
      const want = this.lock ? Math.atan2(this.lock.x - s.x, this.lock.z - s.z) : s.yaw;
      u.aim = u.aim === undefined ? s.yaw : wrapAngle(u.aim + clamp(wrapAngle(want - u.aim), -2.5 * dt, 2.5 * dt));
      u.h.turret.rotation.y = wrapAngle(u.aim - s.yaw);
    }
    if (u.h.barrel && (this.v.q === "salvo" || this.v.q === "heavyShell")) u.h.barrel.rotation.x = damp(u.h.barrel.rotation.x, this.deployed ? -0.75 : -0.25, 3, dt);
    this.M.police.pose(u, dt, this.cls === "jet" ? this.V : vf);
  }

  /* What the chase camera should do for this vehicle. */
  camOpts() {
    const u = this.u, big = u ? Math.max(0, u.len - 4.5) : 0;
    if (this.cls === "jet") return { air: true, dist: 16, height: 5 };
    // aircraft: sit back and look down a little -- the street is what matters
    if (this.cls === "air") return { air: true, dist: 9 + big * 0.6, height: 4, pitch: 0.28 };
    if (this.cls === "drone") return { air: true, dist: 3, height: 1.4, pitch: 0.2 };
    return { dist: big * 0.9, height: big * 0.35 };
  }
}
