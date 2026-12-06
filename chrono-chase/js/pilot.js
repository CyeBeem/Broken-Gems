/* Police players: all thirty units as something you drive.

   Five ways to move:
     ground   the getaway car's own physics (stepCar), retuned per unit from
              its weight, grip and power -- a SWAT truck leans and wallows, a
              hatch darts. SPACE is a handbrake, SHIFT the siren boost.
     hover    the same, with almost no sideways grip: it slides like a puck
     air      helicopters and the drone: W/S fly, A/D turn, SPACE climb, SHIFT drop
     jet      never slows below stall: W nose down, S pull up, A/D bank, SHIFT faster, C slower
     gunship  circles a point you steer with WASD; you look down the guns at it

   Every unit has two abilities, Q and E, each on its own cooldown. R resets
   (blow up, pick again). Anything that touches a getaway car travels to
   that player's machine as an event -- their car, their call. */

import { UNITS, CAR } from "./config.js";
import { newCarState, stepCar } from "./player.js";
import { clamp, damp, lerp, wrapAngle, smooth } from "./util.js";
import { GUNSHIP_BANK, SPOT, barrelBack, raiseBarrel } from "./police.js";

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
  attackheli:   { cls: "air",  q: "rockets",    e: "searchlight", blurb: "Lock on, then two homing missiles off the pods." },
  drone:        { cls: "drone", q: "taser",     e: "emp",        blurb: "Tiny, quick, low. Zaps cars and drains their energy." },
  jet:          { cls: "jet",  q: "strafe",     e: "bombs",      blurb: "Fastest thing in the sky. Strafing runs; lock on for a missile, or lay a bomb stick." },
  gunship:      { cls: "gunship", q: "gun105",  e: "gun25", x: "heatSeeker",      blurb: "Circles high above. You look straight down the barrels." },
  hovercruiser: { cls: "hover", q: "hoverDash", e: "nitro",      blurb: "No tyres to burst. Slides everywhere, dodges sideways." },
  hovertank:    { cls: "hover", q: "maingun",   e: "hoverDash",  blurb: "A main gun on a cushion of air." },
  chrono:       { cls: "car",  q: "warp",       e: "snare",      blurb: "Steps through time to where they'll be. Slows their clock." }
};

/* How long a machine gun can hold fire before it overheats (seconds). */
export const GUN_HEAT = 5;

/* Vehicles whose job is to get in front of the car: they drop things
   behind themselves, or are the wall it hits. */
const FRONT = new Set(["spikes", "barriers", "roadblock", "brace"]);

/* What each ability is called and does. cd = seconds between uses. */
export const ABIL = {
  spikes:      { name: "SPIKE STRIP", cd: 9, desc: "Drop a strip behind you" },
  spikesAhead: { name: "SPIKE LAUNCHER", cd: 11, desc: "Fire a strip 25 m up the road" },
  spikesAir:   { name: "SPIKE DROP", cd: 9, desc: "Drop a strip on the road below" },
  pit:         { name: "PIT", cd: 4, desc: "Sideswipe the way you're steering" },
  nitro:       { name: "NITRO", cd: 7, desc: "Three seconds of everything" },
  jturn:       { name: "J-TURN", cd: 3, desc: "Flip round on the spot" },
  ram:         { name: "RAM", cd: 9, desc: "Charge: a huge burst of speed, and hits spin or pin them" },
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
  mg:          { name: "MACHINE GUN", cd: 1.2, range: 700, los: true, desc: "Holds fire on the locked car till you press again, up to 5 s; 7 s to cool" },
  chaingun:    { name: "CHAIN GUN", cd: 1.2, range: 700, los: true, desc: "Holds fire on the locked car till you press again, up to 5 s; 7 s to cool" },
  autocannon:  { name: "AUTOCANNON", cd: 4, range: 700, los: true, desc: "Three cannon rounds" },
  maingun:     { name: "MAIN GUN", cd: 5.5, range: 700, los: true, desc: "One heavy shell, telegraphed" },
  rockets:     { name: "MISSILES", cd: 5, range: 150, desc: "Locked on: two homing missiles. No lock: they fire straight ahead" },
  salvo:       { name: "SALVO", cd: 9, range: 270, desc: "Eight rockets, one after another, walked along their path" },
  heavyShell:  { name: "HEAVY SHELL", cd: 6, range: 280, desc: "A big shell from far away" },
  deploy:      { name: "DEPLOY", cd: 1.5, desc: "Brace: reload twice as fast, shells home in while the car holds its line, and fire from anywhere at a car another cop is locked on to (toggle)" },
  strafe:      { name: "GUNS", cd: 0, hold: true, desc: "Hold: cannon down the nose line" },
  bombs:       { name: "MISSILE", cd: 8, range: 320, desc: "Locked on: a homing missile. No lock: six bombs on your path" },
  gun105:      { name: "HEAVY BOMB", cd: 35, desc: "A bomb the size of a building, dropped slowly on the reticle" },
  heatSeeker:  { name: "HEAT SEEKER", cd: 16, range: 520, desc: "Finds a car in sight and sends a fast homing missile after it" },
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
  jet: "W nose down  ·  S pull up  ·  A/D bank  ·  SHIFT speed up  ·  C slow down",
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
/* Weapons that need a missile lock: hold the car in your sights (in view,
   nothing in between) this many seconds. */
export const LOCK_T = { rockets: 1.0, salvo: 1.5, heavyShell: 1.5, bombs: 1.1 };
/* Nothing solid between two points (buildings). */
function sight(city, ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az, n = Math.max(2, Math.ceil(Math.hypot(dx, dz) / 2));
  for (let i = 1; i < n; i++) {
    const t = i / n, y = ay + dy * t;
    for (const b of city.walls(ax + dx * t, az + dz * t, 0.2, _obs)) if (y < b.h && y > (b.base || 0) - 0.5) return false;
  }
  return true;
}
export class Pilot {
  /* M: what the pilot needs from the multiplayer session --
       police, city, fx, audio, nid, racers(), obstacles(out), emit(kind, data),
       addDynamic(d, life), say(text, kind), lockable(range, cone, needSight) */
  constructor(type, M) {
    this.type = type; this.M = M; this.def = UNITS[type]; this.v = VEH[type]; this.cls = this.v.cls;
    this.q = ABIL[this.v.q]; this.e = ABIL[this.v.e];
    this.cd = { q: 0, e: 0, x: 0 };
    this.energy = 100; this.sinceBoost = 9;
    this.hp = this.def.hp; this.maxHp = this.def.hp;
    this.fx = {};               // running effects: name -> seconds left
    this.timers = [];           // things that happen a moment later (a thrown strip landing)
    this.lockNeed = LOCK_T[this.v.q] || LOCK_T[this.v.e] || 0;   // this vehicle has a seeker
    this.seek = null;           // { nid, t, lost, need }: the car being locked on to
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
  destroy() { this.gunOn = null; this.lockSend(0, 0); if (this.u && !this.u.gone) this.M.police.despawn(this.u); this.u = null; }

  /* ── per fixed step ───────────────────────────────────────────────────── */
  step(dt, I) {
    if (this.timers.length) this.timers = this.timers.filter(T => (T.t -= dt) > 0 || (T.fn(), false));
    if (this.dead || !this.u) { this.gunOn = null; this.lockSend(0, 0); return; }
    this.steerNow = I.steer;
    for (const k in this.fx) { this.fx[k] -= dt; if (this.fx[k] <= 0) { delete this.fx[k]; this.endFx(k); } }
    this.cd.q = Math.max(0, this.cd.q - dt * this.reloadMul("q"));
    this.cd.e = Math.max(0, this.cd.e - dt * this.reloadMul("e"));
    this.cd.x = Math.max(0, this.cd.x - dt);
    // siren boost energy
    this.sinceBoost += dt;
    if (this.sinceBoost > 1.5) this.energy = Math.min(100, this.energy + 14 * dt);
    this.lock = this.findLock();
    this.spotterStep(dt);
    if (this.lockNeed) { this.seekStep(dt); const S = this.seek; this.lockSend(S ? (S.t >= S.need ? 2 : 1) : 0, S ? S.nid : 0); }
    // abilities
    if (this.gunOn) this.gunStep(dt);
    if (this.hsLock) this.heatStep(dt);
    if (I.tapQ) this.use("q");
    if (I.tapE) this.use("e");
    if (I.tapX && this.v.x) this.use("x");
    if (this.q.hold) this.holdFire(dt, I.holdQ);
    switch (this.cls) {
      case "air": case "drone": this.flyStep(dt, I); break;
      case "jet": this.jetStep(dt, I); break;
      case "gunship": this.gunshipStep(dt, I); break;
      default: this.driveStep(dt, I);
    }
    this.sync(dt);
  }
  /* Can the gunship's seeker see this car: from the gunner's screen, from
     the aircraft, or -- circling, it looks down from all round -- the car's
     out under open sky (not under a roof or a deck). */
  heatSeen(T, eye) {
    const M = this.M, s = this.s, ty = (T.y || 0) + 0.8;
    return (eye && sight(M.city, eye.x, eye.y, eye.z, T.x, ty, T.z)) || sight(M.city, s.x, s.y - 2, s.z, T.x, ty, T.z)
      || !M.city.walls(T.x, T.z, 0.3).some(b => b.h > ty);
  }
  /* The heat seeker locking on: in sight from the gunner's screen (or the
     aircraft) for a moment, then it fires; lose it and the cooldown's given back. */
  heatStep(dt) {
    const H = this.hsLock, M = this.M, s = this.s;
    if (H.fired) return;                                   // (gone: the box shows LOCKED a beat, then clears)
    const T = M.racerByNid(H.nid), eye = M.eye && M.eye();
    const seen = T && Math.hypot(T.x - s.x, T.z - s.z) < 700 && this.heatSeen(T, eye);
    if (!seen) {
      if ((H.lost += dt) > 0.4) { this.hsLock = null; this.cd.x = 0; M.say("SEEKER LOST IT", "bad"); M.audio.beep && M.audio.beep(420, 0.18, 0.35); }
      return;
    }
    H.lost = 0; H.t += dt;
    if ((H.beepT -= dt) <= 0) { H.beepT = lerp(0.25, 0.07, H.t / H.need); M.audio.beep && M.audio.beep(1150, 0.045, 0.3); }
    if (H.t < H.need) return;
    M.audio.beep && M.audio.beep(1760, 0.22, 0.4);
    if (this.u) M.police.missile(this.u, H.nid, 34, T, { fuel: 8, big: true });
    M.say("HEAT SEEKER AWAY · " + H.name, "trick");
    H.fired = true;
    this.later(0.35, () => { if (this.hsLock === H) this.hsLock = null; });
  }
  /* A machine gun holding fire: on the car it was locked on (followed while
     it stays in sight), or on the spot it was put on. */
  gunStep(dt) {
    const g = this.gunOn, u = this.u, P = this.M.police, chain = g.id === "chaingun";
    // five seconds of fire, then the barrel's cooked: a long wait
    g.t = (g.t || 0) + dt;
    if (g.t >= GUN_HEAT) { this.gunOn = null; this.cd[g.k] = 7; this.M.say("OVERHEATED", "bad"); this.M.audio.beep && this.M.audio.beep(300, 0.3, 0.35); return; }
    if (g.nid) {
      const T = this.M.racerByNid(g.nid), s = this.s;
      if (T && sight(this.M.city, s.x, s.y + (u.hgt || 2), s.z, T.x, (T.y || 0) + 0.8, T.z)) {
        const lead = Math.hypot(T.x - s.x, T.z - s.z) / 260;
        g.x = T.x + (T.vx || 0) * lead; g.z = T.z + (T.vz || 0) * lead; g.y = (T.y || 0) + 0.8;
      }
    }
    g.acc += dt * (chain ? 11 : 8);
    for (; g.acc >= 1; g.acc--) P.bullet(u, g.x + (Math.random() - 0.5) * 1.8, g.y, g.z + (Math.random() - 0.5) * 1.8, chain ? 2 : 2.2, 4, [1, 0.75, 0.35], true);
    if ((g.snd -= dt) <= 0) { g.snd = 0.45; this.M.audio.gunBurst && this.M.audio.gunBurst(u.x, u.z, chain ? 5 : 4); }
  }
  /* A point d metres down the way the camera looks, on the ground (side: off to the right). */
  ahead(d, side) {
    const s = this.s, yaw = this.M.camYaw ? this.M.camYaw() : s.yaw, fx = Math.sin(yaw), fz = Math.cos(yaw);
    return { x: s.x + fx * d + fz * side, y: 0, z: s.z + fz * d - fx * side };
  }
  /* A spotter (police.js SPOT): a car held in sight a second, within reach,
     is reported to the force -- what deployed artillery can fire off. */
  spotterStep(dt) {
    const r = SPOT[this.type], M = this.M, s = this.s;
    if (!r || !M.racersNear) return;
    const S = this.spot || (this.spot = { t: 0, ck: 0, nid: 0, seen: 0, on: 0, at: 0 });
    if ((S.ck -= dt) <= 0) {
      S.ck = 0.25; S.seen = 0;
      const air = this.cls !== "car" && this.cls !== "moto" && this.cls !== "hover";
      let bd = 1e9;
      for (const L of M.racersNear(s.x, s.z, r)) {
        const d = Math.hypot(L.x - s.x, L.z - s.z);
        if (d < bd && sight(M.city, s.x, s.y + (air ? -0.5 : (this.u.hgt || 2)), s.z, L.x, (L.y || 0) + 0.8, L.z)) { bd = d; S.seen = L.nid; }
      }
    }
    if (S.seen !== S.nid) { if (S.on) M.emit("sp", { to: S.nid, by: M.nid, s: 0 }); S.nid = S.seen; S.t = 0; S.on = 0; }
    S.t = S.nid ? S.t + dt : 0;
    const on = S.t >= 1 ? 1 : 0, now = M.now();
    if (on === S.on && (!on || now - S.at < 0.7)) return;
    S.on = on; S.at = now;
    if (S.nid) M.emit("sp", { to: S.nid, by: M.nid, s: on ? 2 : 0 });
  }
  /* Deployed artillery: its shells home in a little, while the car holds its heading. */
  shellSeek(L, ox, oz) {
    // a lock borrowed from another cop: no homing, just where it'll be
    if (!this.deployed || !L || (this.seek && this.seek.borrowed) || Math.hypot(L.vx || 0, L.vz || 0) < 4) return null;
    return { tgt: L.nid, dir: Math.atan2(L.vx, L.vz), ox, oz };
  }
  /* Top speed against the getaway car being chased (the one locked on to,
     or the nearest): anywhere out of reach -- off to the side, ahead, or a
     long way back -- always quicker than it is going, so you can catch up;
     within about a building's length behind it, just under its pace -- but
     never below the vehicle's own top speed. Blended by distance and eased
     in over a second or so: never a jump. */
  chaseMax(dt, base) {
    const s = this.s, M = this.M;
    let T = this.seek && M.racerByNid ? M.racerByNid(this.seek.nid) : null;
    if (!T && M.racersNear) { let bd = 1e9; for (const L of M.racersNear(s.x, s.z, 700)) { const d = Math.hypot(L.x - s.x, L.z - s.z); if (d < bd) { bd = d; T = L; } } }
    let want = base;
    this.chaseT = T ? { vR: Math.hypot(T.vx || 0, T.vz || 0), d: Math.hypot(T.x - s.x, T.z - s.z) } : null;
    if (T) {
      const vR = Math.hypot(T.vx || 0, T.vz || 0), d = Math.hypot(T.x - s.x, T.z - s.z);
      const fast = Math.max(base, vR * 1.2 + 6);
      if (this.cls === "car" && (FRONT.has(this.v.q) || FRONT.has(this.v.e)) && vR > 3) {
        // a blocker: quick past them from behind, able to hold station just
        // in front, its own pace once well clear ahead
        const a = ((s.x - T.x) * T.vx + (s.z - T.z) * T.vz) / vR;
        const hold = lerp(Math.max(base, vR * 1.05), base, smooth(30, 70, a));
        want = lerp(fast, hold, smooth(-6, 8, a));
      } else {
        // tucked in behind: just under its pace, so the last bit takes
        // driving (or the boost) -- but never below this vehicle's own top speed
        const behind = vR > 3 && ((s.x - T.x) * T.vx + (s.z - T.z) * T.vz) < 0;
        const near = behind ? Math.max(base, vR * 0.95) : base;
        want = lerp(near, fast, smooth(15, 45, d));
      }
    }
    this.capV = this.capV == null ? want : damp(this.capV, want, 1.5, dt);
    return Math.max(base, this.capV);
  }
  reloadMul(k) { return this.deployed && k === "q" ? 2 : 1; }      // deployed artillery reloads twice as fast

  driveStep(dt, I) {
    const s = this.s, T = this.T;
    let Tc = T;
    const locked = this.fx.brace || this.deployed;
    if (this.fx.nitro) Tc = Object.assign({}, T, { maxSpeed: T.maxSpeed * 1.32, accel: T.accel * 2.3 });
    if (this.fx.charge) Tc = Object.assign({}, Tc, { maxSpeed: Tc.maxSpeed * 1.6, accel: Tc.accel * 4.5, yawRateLow: Tc.yawRateLow * 0.8, yawRateHigh: Tc.yawRateHigh * 0.8 });
    // keeping up with the getaway car (see chaseMax)
    // (a ram charge is never held back by it: closing in is the point)
    let mul = this.chaseMax(dt, T.maxSpeed) / T.maxSpeed;
    if (this.fx.charge) { mul = Math.max(1, mul); this.capV = Math.max(this.capV, T.maxSpeed); }
    if (Math.abs(mul - 1) > 0.01) Tc = Object.assign({}, Tc, { maxSpeed: Tc.maxSpeed * mul, accel: Tc.accel * Math.max(1, 1 + (mul - 1) * 1.5) });
    const boost = I.boost && I.throttle > 0 && this.energy > 2 && !locked;
    if (boost) { this.energy -= 26 * dt; this.sinceBoost = 0; }
    // the boost is for getting past them: near the car, it always tops out
    // well above its speed (more for quicker vehicles), with the punch to get
    // there -- from 40 m back, ahead in about three seconds
    const C = this.chaseT;
    if (boost && C && C.d < 120) {
      const need = C.vR + 14 + T.maxSpeed * 0.25;
      Tc = Object.assign({}, Tc, { boostSpeedMul: Math.max(Tc.boostSpeedMul, need / Tc.maxSpeed), accel: Math.max(Tc.accel, 24) });
    }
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
    const max = this.chaseMax(dt, d.speed), acc = (d.accel || 9) * (drone ? 1.3 : 1.7);
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    const fwd = I.throttle - I.brake;
    const wantX = fx * fwd * max, wantZ = fz * fwd * max;
    const k = 1 - Math.exp(-(drone ? 3.6 : 1.6 + acc * 0.04) * dt);
    s.vx += (wantX - s.vx) * k; s.vz += (wantZ - s.vz) * k;
    s.yawRate = damp(s.yawRate, I.steer * (drone ? 2.9 : 1.85), drone ? 10 : 7, dt);
    s.yaw = wrapAngle(s.yaw + s.yawRate * dt);
    const climb = (I.space ? 1 : 0) - (I.boost ? 1 : 0);
    s.vy = damp(s.vy, climb * (drone ? 11 : 17), 6, dt);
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
    // SHIFT speeds up, C slows down; let go and it holds the speed you left it at
    this.V = clamp(this.V + ((I.boost ? 1 : 0) - (I.slow ? 1 : 0)) * 42 * dt, 55, 165);
    // A/D: bank hard and turn
    s.yawRate = damp(s.yawRate, I.steer * 1.45, 4.5, dt);
    s.yaw = wrapAngle(s.yaw + s.yawRate * dt);
    // the stick: W pushes the nose down, S pulls it up
    const climb = I.brake - I.throttle;
    s.vy = damp(s.vy, climb * 55, 3.5, dt);
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    s.vx = fx * this.V; s.vz = fz * this.V;
    // ground or a tower in the next two seconds: warn, beeping -- it's still
    // your hands on the stick
    // (every few metres along the path: at full speed a tower slips between
    // coarser checks)
    let hit = 0;
    const horizon = 2.5, n = Math.ceil(this.V * horizon / 4);
    for (let k = 1; k <= n && !hit; k++) {
      const t = k / n * horizon, x = s.x + s.vx * t, z = s.z + s.vz * t, y = s.y + s.vy * t;
      if (y < city.groundAt(x, z) + 2) hit = t;
      else for (const b of city.walls(x, z, 4, _obs)) if (y < b.h + 1 && y > (b.base || 0) - 3) { hit = t; break; }
    }
    this.pullUp = hit;
    if (hit) {
      const now = this.M.now();
      if (!(this.pullT > now - 1.6)) { this.pullT = now; this.M.say("PULL UP", "bad"); }
      if (!(this.pullBeep > now - lerp(0.1, 0.4, hit / horizon))) { this.pullBeep = now; this.M.audio.beep && this.M.audio.beep(hit < 1 ? 980 : 760, 0.08, 0.4); }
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
    // a gun that's holding fire on a spot: the same key stops it
    if (this.gunOn && this.gunOn.k === k) { this.gunOn = null; this.cd[k] = 7; this.M.say("CEASE FIRE", "trick"); return; }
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
    const seeker = !!LOCK_T[id], L = seeker ? this.lockedOn() : this.lock, inRange = r => L && Math.hypot(L.x - s.x, L.z - s.z) <= r;
    const need = r => {
      if (seeker && !L) { this.denyWhy = this.seek ? "LOCKING ON..." : "NO LOCK"; return false; }
      if (!inRange(r) && !(seeker && L)) { this.denyWhy = L ? "OUT OF RANGE" : "NO TARGET"; return false; }
      // guns reach a long way, but only down a clear line
      if (A.los && !sight(M.city, s.x, s.y + (this.cls === "air" ? -0.5 : (u.hgt || 2)), s.z, L.x, (L.y || 0) + 0.8, L.z)) { this.denyWhy = "NO LINE OF SIGHT"; return false; }
      return true;
    };
    const grid = yaw => Math.round(yaw / (Math.PI / 2)) * (Math.PI / 2);
    // points on the vehicle things come out of
    const rear = (up = 0.9) => [s.x - fx * (u.len * 0.5 + 0.2), s.y + up, s.z - fz * (u.len * 0.5 + 0.2)];
    const nose = (up = 0.8) => [s.x + fx * (u.len * 0.5 + 0.2), s.y + up, s.z + fz * (u.len * 0.5 + 0.2)];
    const roof = () => [s.x, s.y + (u.hgt || 1.6) + 0.1, s.z];
    const belly = () => [s.x, s.y - 0.6, s.z];
    const flier = this.cls === "drone" || this.cls === "air";
    const at = (L, up = 0.8) => [L.x, (L.y || 0) + up, L.z];
    this.denyWhy = "";
    switch (id) {
      case "spikes": {
        // flung out of the back, unrolling as it goes
        const g = grid(s.yaw), x = s.x - fx * (u.len * 0.5 + 3), z = s.z - fz * (u.len * 0.5 + 3);
        M.vfx({ k: "toss", o: "spike_strip", a: rear(0.7), b: [x, 0, z], t: 0.3, h: 0.5, yaw: g + Math.PI / 2, twist: 1.4, snd: ["crash", 0.2, s.x, s.z] });
        this.later(0.3, () => M.addDynamic({ type: "spike_strip", x, z, rot: g + Math.PI / 2, spikes: true }, 22));
        M.audio.crash(0.2, s.x, s.z); M.say("SPIKES DOWN", "trick"); return true;
      }
      case "spikesAhead": {
        const g = grid(s.yaw), d = 25 + Math.max(0, s.vx * fx + s.vz * fz) * 0.4;
        const x = s.x + fx * d, z = s.z + fz * d;
        if (M.city.walls(x, z, 1.5).length) { this.denyWhy = "BLOCKED"; return false; }
        // launched off the front: it spins flat through the air and lands across the road
        const tf = 0.25 + d / 55;
        M.vfx({ k: "toss", o: "spike_strip", a: nose(1.1), b: [x, 0, z], t: tf, h: 2.5 + d * 0.05, yaw: g + Math.PI / 2, twist: 9, land: "dust", snd: ["whoosh", s.x, s.z, 1] });
        this.later(tf, () => { M.addDynamic({ type: "spike_strip", x, z, rot: g + Math.PI / 2, spikes: true }, 22); M.audio.crash(0.2, x, z); });
        M.fx.muzzle(...nose(1.1)); M.audio.whoosh(s.x, s.z, 1); return true;
      }
      case "spikesAir": {
        // dropped: it carries the helicopter's speed down to the road
        const g = grid(s.yaw), h = Math.max(1, s.y - M.city.surfaceAt(s.x, s.z, s.y)), tf = Math.sqrt(2 * h / 22);
        const x = s.x + s.vx * tf, z = s.z + s.vz * tf;
        if (!M.city.isRoad(x, z)) { this.denyWhy = "NOT OVER A ROAD"; return false; }
        // let go from under the helicopter: it keeps the helicopter's speed and falls
        M.vfx({ k: "toss", o: "spike_strip", a: belly(), b: [x, 0, z], t: tf, h: 0, yaw: g + Math.PI / 2, twist: 0.8, snd: ["whoosh", s.x, s.z, 0.6] });
        this.later(tf, () => { M.addDynamic({ type: "spike_strip", x, z, rot: g + Math.PI / 2, spikes: true }, 22); M.audio.crash(0.25, x, z); });
        M.audio.whoosh(s.x, s.z, 0.6); return true;
      }
      case "pit": {
        const dir = Math.abs(this.steerNow || 0) > 0.2 ? Math.sign(this.steerNow) : (L ? Math.sign((L.x - s.x) * lx + (L.z - s.z) * lz) || 1 : 1);
        s.vx += lx * dir * 11; s.vz += lz * dir * 11; this.fx.ram = 0.6;
        M.vfx({ k: "dust", x: s.x, y: s.y, z: s.z, r: 1.4 });
        M.audio.whoosh(s.x, s.z, 0.8); return true;
      }
      case "nitro": { this.fx.nitro = 3; M.audio.crackle(0.1); const r = rear(0.5); M.vfx({ k: "spark", x: r[0], y: r[1], z: r[2], n: 14, c: [0.4, 0.8, 1], snd: ["crackle", 0.1] }); return true; }
      case "jturn": {
        if (!s.onGround) { this.denyWhy = "IN THE AIR"; return false; }
        const dir = Math.abs(this.steerNow || 0) > 0.2 ? Math.sign(this.steerNow) : 1;
        s.yawRate += dir * 9.5; s.drift = 1; this.fx.jturn = 0.4; return true;
      }
      case "ram": {
        // a big shove forward on top of the higher top speed: really get on them
        this.fx.ram = this.fx.charge = 3; M.say("RAM", "trick"); M.audio.crackle(0.1);
        if (s.onGround !== false) { s.vx += fx * 9; s.vz += fz * 9; }
        const r = rear(0.5); M.vfx({ k: "spark", x: r[0], y: r[1], z: r[2], n: 12, c: [1, 0.55, 0.2], snd: ["crackle", 0.1] });
        return true;
      }
      case "brace": this.fx.brace = 4; M.say("BRACED", "trick"); M.audio.crash(0.35, s.x, s.z); M.vfx({ k: "dust", x: s.x, y: s.y, z: s.z, r: u.len * 0.45, snd: ["crash", 0.35, s.x, s.z] }); return true;
      case "deploy": this.deployed = !this.deployed; M.say(this.deployed ? "DEPLOYED" : "MOBILE", "trick"); M.audio.crash(0.3, s.x, s.z); M.vfx({ k: "dust", x: s.x, y: s.y, z: s.z, r: u.len * 0.45 }); return true;
      case "hop": {
        if (!s.onGround) { this.denyWhy = "IN THE AIR"; return false; }
        M.vfx({ k: "dust", x: s.x, y: s.y, z: s.z, r: 1.6, snd: ["whoosh", s.x, s.z, 1] });
        s.onGround = false; s.vy = 10.5; s.y += 0.05; M.audio.whoosh(s.x, s.z, 1); return true;
      }
      case "hoverDash": {
        const dir = Math.abs(this.steerNow || 0) > 0.2 ? Math.sign(this.steerNow) : 0;
        if (dir) { s.vx += lx * dir * 16; s.vz += lz * dir * 16; } else { s.vx += fx * 16; s.vz += fz * 16; }
        M.vfx({ k: "shock", x: s.x, y: s.y + 0.4, z: s.z, snd: ["whoosh", s.x, s.z, 1] }); M.audio.whoosh(s.x, s.z, 1); return true;
      }
      case "stealth": this.fx.stealth = 8; u.lights = false; M.say("STEALTH", "trick"); return true;
      case "taser": {
        if (!need(A.range)) return false;
        M.effect(L, "zap", { dmg: 5, t: 1.1 });
        // from the prongs: under a drone, off the front of a bike
        M.vfx({ k: "zap", a: flier ? belly() : nose(0.8), b: at(L), snd: ["zap"] }); M.audio.zap(); return true;
      }
      case "emp": {
        const hit = M.racersNear(s.x, s.z, A.range);
        for (const r of hit) M.effect(r, "emp", { drain: 40, t: 2.5 });
        M.vfx({ k: "shock", x: s.x, y: s.y, z: s.z, snd: ["zap"] });
        for (const r of hit) M.vfx({ k: "zap", a: [s.x, s.y, s.z], b: at(r) });
        M.audio.zap();
        if (!hit.length) M.say("NO CARS IN RANGE", "trick");
        return true;
      }
      case "tracker": {
        if (!need(A.range)) return false;
        // a dart fired from the roof, aimed where the car will be when it gets there
        const d = Math.hypot(L.x - s.x, L.z - s.z), tf = 0.12 + d / 90, tgt = [L.x + L.vx * tf, (L.y || 0) + 1.1, L.z + L.vz * tf];
        M.vfx({ k: "toss", o: "dart", a: roof(), b: tgt, t: tf, h: 0.4 + d * 0.01, land: "spark", snd: ["whoosh", s.x, s.z, 0.5] });
        this.later(tf, () => { M.effect(L, "track", { t: 25 }); M.say("TRACKER ON " + L.name, "good"); M.audio.ui("click"); });
        M.audio.whoosh(s.x, s.z, 0.5); return true;
      }
      case "searchlight": {
        this.searchOn = !this.searchOn;
        if (!this.searchOn) { u.spot = null; }
        M.say(this.searchOn ? "SEARCHLIGHT ON" : "SEARCHLIGHT OFF", "trick"); return true;
      }
      case "flashbang": {
        // a canister lobbed up off the roof; it goes off over the truck
        const tf = 0.45, b = [s.x + s.vx * tf, s.y + (u.hgt || 2) + 4, s.z + s.vz * tf];
        M.vfx({ k: "toss", o: "canister", a: roof(), b, t: tf, h: 1.2, land: "none", spin: 2 });
        this.later(tf, () => {
          M.effect(null, "flash", { x: b[0], z: b[2], r: A.range });
          M.vfx({ k: "boom", x: b[0], y: b[1], z: b[2], s: 0.5, snd: ["explode", b[0], b[2], 0.5] }); M.audio.explode(b[0], b[2], 0.5);
        });
        return true;
      }
      case "harpoon": {
        if (!need(A.range)) return false;
        const along = (L.x - s.x) * fx + (L.z - s.z) * fz;
        if (along < 0) { this.denyWhy = "TARGET BEHIND"; return false; }
        // the bolt flies, then the cable holds (drawn on every screen)
        M.vfx({ k: "tether", from: M.nid, to: L.nid, t: 2.6, ay: (u.hgt || 1.6) * 0.75, snd: ["whoosh", s.x, s.z, 1] });
        this.later(0.22, () => M.effect(L, "harpoon", { t: 2.4, from: M.nid }));
        M.audio.whoosh(s.x, s.z, 1); return true;
      }
      case "barriers": {
        const g = grid(s.yaw), bx = Math.sin(g), bz = Math.cos(g), cx = Math.cos(g), cz = -Math.sin(g);
        const back = u.len * 0.5 + 4;
        // pushed out of the back doors one after another
        [0, -3.2, 3.2].forEach((o, i) => {
          const x = s.x - bx * back + cx * o, z = s.z - bz * back + cz * o, d = i * 0.16;
          this.later(d, () => {
            M.vfx({ k: "toss", o: "jersey", a: rear(0.6), b: [x, 0, z], t: 0.38, h: 0.6, yaw: g + Math.PI / 2, twist: 0.6, land: "dust", snd: ["crash", 0.35, x, z] });
            this.later(0.38, () => { M.addDynamic({ type: "jersey", x, z, rot: g + Math.PI / 2 }, 20); M.audio.crash(0.35, x, z); });
          });
        });
        return true;
      }
      case "roadblock": {
        const city = M.city, g = grid(s.yaw), bx = Math.sin(g), bz = Math.cos(g);
        const back = u.len * 0.5 + 8;
        let x = s.x - bx * back, z = s.z - bz * back;
        // across the whole street: centre it on the road line
        if (Math.abs(bz) > 0.5) x = city.roadLine(x); else z = city.roadLine(z);
        if (!city.isRoad(x, z)) { this.denyWhy = "NOT ON A ROAD"; return false; }
        const cx = Math.cos(g), cz = -Math.sin(g);
        // the pieces come off the back of the truck and fan out across the street
        const parts = [];
        for (const k of [0, -1, 1, -2, 2, -3, 3]) parts.push({ type: Math.abs(k) === 3 ? "jersey" : "barrier", x: x + cx * k * 2.6, z: z + cz * k * 2.6, rot: g + Math.PI / 2 });
        for (const sd of [-1, 1]) parts.push({ type: "spike_strip", x: x - bx * 3 + cx * sd * 4, z: z - bz * 3 + cz * sd * 4, rot: g + Math.PI / 2, spikes: true });
        parts.forEach((p, i) => this.later(i * 0.09, () => {
          const t = 0.42 + Math.hypot(p.x - s.x, p.z - s.z) * 0.012;
          M.vfx({ k: "toss", o: p.type, a: rear(0.9), b: [p.x, 0, p.z], t, h: 1.4, yaw: p.rot, twist: 0.8, land: "dust", snd: i % 3 ? null : ["crash", 0.4, p.x, p.z] });
          this.later(t, () => { M.addDynamic(p, 30); if (i % 3 === 0) M.audio.crash(0.4, p.x, p.z); });
        }));
        M.say("ROADBLOCK DOWN", "good"); return true;
      }
      case "mg": case "chaingun": {
        // the warning line walks out to the spot, then the gun holds fire
        // on it (gunStep) until the key is pressed again
        if (!need(A.range)) return false;
        // lead: the warning line's time plus the bullets' flight
        const k = this.v.q === id ? "q" : "e", lead = 0.55 + Math.hypot(L.x - s.x, L.z - s.z) / 260, ty = (L.y || 0) + 0.8;
        P.warn(u, L.x + L.vx * lead, L.z + L.vz * lead, 0.55, (x, z) => {
          if (!this.dead && this.u === u) this.gunOn = { k, id, x, y: ty, z, acc: 1, snd: 0, nid: L.nid };
        });
        return true;
      }
      case "autocannon": {
        if (!need(A.range)) return false;
        const lead = 0.75 + Math.hypot(L.x - s.x, L.z - s.z) / 120, tx = L.x + L.vx * lead, tz = L.z + L.vz * lead;
        P.warn(u, tx, tz, 0.75, (x, z) => { for (let k = 0; k < 3; k++) P.cannon(u, x + (Math.random() - 0.5) * 3, z + (Math.random() - 0.5) * 3, 9, 3.5); }, 3.5);
        return true;
      }
      case "maingun": {
        if (!need(A.range)) return false;
        const d = Math.hypot(L.x - s.x, L.z - s.z), lead = 1.0 + d / 120;
        P.warn(u, L.x + L.vx * lead, L.z + L.vz * lead, 1.0, (x, z) => P.cannon(u, x, z, 34, 6), 6);
        return true;
      }
      case "heatSeeker": {
        // looks for a hot engine it can see -- the one nearest where you're
        // looking -- and, if it finds one, sends a fast seeker after it
        // in sight = on your screen (the gunner's camera can see it) or in
        // the aircraft's own line of sight
        const aim = this.aim || this.gc || s, eye = M.eye && M.eye();
        let best = null, bs = 1e9;
        for (const T of M.racersNear ? M.racersNear(aim.x, aim.z, A.range) : []) {
          if (!this.heatSeen(T, eye)) continue;
          const sc = Math.hypot(T.x - aim.x, T.z - aim.z);
          if (sc < bs) { bs = sc; best = T; }
        }
        if (!best) { this.denyWhy = "NO HEAT SIGNATURE IN SIGHT"; return false; }
        // the seeker takes a moment to lock (the lock box closes in on it),
        // then the missile goes and the lock's dropped
        this.hsLock = { nid: best.nid, name: best.name, t: 0, need: 0.9, lost: 0, beepT: 0 };
        M.say("SEEKER ON · " + best.name, "trick");
        return true;
      }
      case "rockets": {
        // no lock: two unguided, straight down the way you're looking
        if (!L) {
          P.missile(u, 0, 18, this.ahead(130, 0));
          this.later(0.25, () => { if (!this.dead && this.u) P.missile(this.u, 0, 18, this.ahead(130, 0)); });
          return true;
        }
        if (!need(A.range)) return false;
        // two homing missiles, one off each pod, a beat apart
        const nid = L.nid;
        P.missile(u, nid, 18, L);
        this.later(0.25, () => { if (!this.dead && this.u) P.missile(this.u, nid, 18, M.racerByNid(nid)); });
        return true;
      }
      case "salvo": {
        // eight rockets, each off its own tube a beat after the last
        const fire = (k, gap, tx, tz, t, seek) => P.queue(gap, () => { if (!this.dead && this.u) P.shell(tx, tz, t - gap, 5.5, 17, this.u, null, seek); });
        if (!L) {
          // no lock: walked along the ground ahead of where you're looking
          for (let k = 0; k < 8; k++) { const p = this.ahead(150 + k * 8, (Math.random() - 0.5) * 8); fire(k, k * 0.26, p.x, p.z, 3 + k * 0.3, null); }
          return true;
        }
        if (!need(A.range)) return false;
        // (flight time from the range: up over the roofs and down)
        const t0 = clamp(Math.hypot(L.x - s.x, L.z - s.z) / 120, 3, 14);
        for (let k = 0; k < 8; k++) {
          const t = t0 + k * 0.3, ox = (Math.random() - 0.5) * 8, oz = (Math.random() - 0.5) * 8;
          fire(k, k * 0.26, L.x + L.vx * t + ox, L.z + L.vz * t + oz, t, this.shellSeek(L, ox, oz));
        }
        return true;
      }
      case "heavyShell": {
        if (!L) { const p = this.ahead(220, 0); P.shell(p.x, p.z, 2.6, 8, 38, u, null, null); M.audio.cannon(s.x, s.z, true); return true; }
        if (!need(A.range)) return false;
        const t = 2.6; P.shell(L.x + L.vx * t, L.z + L.vz * t, t, 8, 38, u, null, this.shellSeek(L, 0, 0));
        M.audio.cannon(s.x, s.z, true); return true;
      }
      case "bombs": {
        // locked on: a homing missile off the wing
        if (L) { P.missile(u, L.nid, 28, L); return true; }
        const V = Math.hypot(s.vx, s.vz), h = Math.max(0, s.y - 0);
        const fall = Math.sqrt(2 * h / 22);                                    // time for a bomb to fall from here
        for (let k = 0; k < 6; k++) {
          const d = fall + k * 0.08;
          P.shell(s.x + s.vx * d + lx * (Math.random() - 0.5) * 4, s.z + s.vz * d + lz * (Math.random() - 0.5) * 4, d, 6, 24, u);
        }
        M.audio.whoosh(s.x, s.z, 1); return V > 0;
      }
      case "gun105": {
        // the heavy bomb: falling out of the sky, slowly, onto the reticle
        const c = this.aim || this.gc;                  // where the crosshair is on screen
        P.shell(c.x, c.z, 7, 34, 170, u, { x: c.x, y: 320, z: c.z, k: "mega", vx: 0, vz: 0 });
        M.shake(0.4); return true;
      }
      case "gun25": {
        const c = this.aim || this.gc;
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
        const path = []; for (let k = 0; k <= 8; k++) path.push([lerp(s.x, tx, k / 8), s.y, lerp(s.z, tz, k / 8), s.yaw]);
        M.vfx({ k: "mirage", path, snd: ["timeStop", true, 0.3, true] }); M.vfx({ k: "shock", x: s.x, y: s.y, z: s.z, pink: true });
        s.x = tx; s.z = tz; s.yaw = Math.atan2(hx, hz); s.vx = hx * sp * 0.9; s.vz = hz * sp * 0.9; s.yawRate = 0;
        M.vfx({ k: "shock", x: tx, y: s.y, z: tz, pink: true }); M.audio.timeStop(true, 0.3, true); M.flash(0.25, [1, 0.4, 1]);
        M.teleported();
        return true;
      }
      case "snare": {
        if (!need(A.range)) return false;
        M.effect(L, "snare", { t: 2.8 });
        M.vfx({ k: "zap", a: roof(), b: at(L), pink: true });
        M.vfx({ k: "shock", x: L.x, y: (L.y || 0) + 0.5, z: L.z, pink: true, snd: ["timeStop", true, 0.3, true] }); M.audio.timeStop(true, 0.3, true); return true;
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
  later(t, fn) { this.timers.push({ t, fn }); }
  /* The seeker: keep a car in view, with clear air between, and the lock
     builds (beeping faster) until it's locked; lose sight of it and the lock
     is gone. */
  seekStep(dt) {
    const M = this.M, s = this.s, L = this.lock;
    let range = 0;
    for (const k of ["q", "e"]) if (LOCK_T[this.v[k]]) range = Math.max(range, ABIL[this.v[k]].range || 0);
    // deployed artillery can work off another cop's lock, from anywhere
    const borrow = T => this.cls === "car" && this.deployed && T && T.painted;
    // a lock already made holds out to 700 m, for as long as there's a clear line
    const own = (T, held) => {
      if (!T) return false;
      const view = M.camYaw ? M.camYaw() : s.yaw, d = Math.hypot(T.x - s.x, T.z - s.z);
      if (d > (held ? Math.max(700, range * 1.05) : range * 1.05)) return false;
      const off = Math.abs(wrapAngle(Math.atan2(T.x - s.x, T.z - s.z) - view));
      if (!held && off > 0.65 && d > 20) return false;
      // artillery fires over the rooftops: a car another cop has tagged
      // (tracker, searchlight) counts as seen
      if (this.cls === "car" && T.tracked) return true;
      return sight(M.city, s.x, s.y + (this.cls === "car" ? (this.u.hgt || 2) : -0.5), s.z, T.x, (T.y || 0) + 0.8, T.z);
    };
    const inSight = T => own(T) || borrow(T);
    // the seeker stays on the car it's working on while that car stays in sight
    let S = this.seek;
    if (S) {
      const T = M.racerByNid(S.nid), held = S.t >= S.need;
      const mine = own(T, held);
      if (mine || borrow(T)) { S.t += dt; S.lost = 0; S.borrowed = !mine; }
      else {
        S.lost += dt;
        if (S.lost > 0.35) { if (S.t >= S.need) { M.say("LOCK LOST", "bad"); M.audio.beep && M.audio.beep(420, 0.18, 0.35); } this.seek = S = null; }
      }
    }
    if (!S && L && inSight(L)) S = this.seek = { nid: L.nid, name: L.name, t: 0, lost: 0, beepT: 0, need: this.lockNeed, borrowed: !own(L) };
    if (!S || S.lost) return;
    if (S.t >= S.need) { if (!S.done) { S.done = true; M.audio.beep && M.audio.beep(1760, 0.22, 0.4); } return; }
    S.beepT -= dt;
    if (S.beepT <= 0) { S.beepT = lerp(0.3, 0.07, S.t / S.need); M.audio.beep && M.audio.beep(1150, 0.045, 0.3); }
  }
  /* Let the driver I'm locking on to know (s: 0 none, 1 locking, 2 locked),
     refreshed while it lasts. */
  lockSend(s, nid) {
    const L = this.lkSent || (this.lkSent = { s: 0, nid: 0, at: 0 }), now = this.M.now();
    if (L.s && L.nid && (L.nid !== nid || !s)) this.M.emit("lk", { to: L.nid, by: this.M.nid, s: 0 });
    if (s === L.s && nid === L.nid && (!s || now - L.at < 0.7)) return;
    L.s = s; L.nid = nid; L.at = now;
    if (s && nid) this.M.emit("lk", { to: nid, by: this.M.nid, s, name: this.def.name, w: this.cls === "car" ? "ARTILLERY" : "MISSILE" });
  }
  /* The car I'm locked on to (and still have in sight), if any. */
  lockedOn() {
    const S = this.seek;
    return S && S.t >= S.need && !S.lost ? this.M.racerByNid(S.nid) : null;
  }
  endFx(k) {
    if (k === "stealth" && this.u) this.u.lights = true;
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
      // (a launcher that runs back from its hinge turns round to aim -- only
      // once it's deployed and raised, or it'd swing through the cab)
      const back = u.h.barrel && barrelBack(u.h.barrel), flip = back ? Math.PI : 0, idle = back && !this.deployed;
      const G = this.gunOn, want = idle ? s.yaw : G ? Math.atan2(G.x - s.x, G.z - s.z) + flip : this.lock ? Math.atan2(this.lock.x - s.x, this.lock.z - s.z) + flip : s.yaw;
      u.aim = u.aim === undefined ? s.yaw : wrapAngle(u.aim + clamp(wrapAngle(want - u.aim), -2.5 * dt, 2.5 * dt));
      u.h.turret.rotation.y = wrapAngle(u.aim - s.yaw);
    }
    if (u.h.barrel && (this.v.q === "salvo" || this.v.q === "heavyShell")) raiseBarrel(u.h.barrel, this.deployed ? 0.75 : this.v.q === "salvo" ? 0.03 : 0.25, dt);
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
