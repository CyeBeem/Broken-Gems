/* Tuning. Everything a designer would want to turn lives here. */

export const CITY = {
  PITCH: 96,          // distance between parallel road centre lines
  ROAD: 8,            // half width of the carriageway
  WALK: 5,            // sidewalk width either side
  LAMP_SPACING: 24,   // streetlamps along each segment
  LAMP_HEIGHT: 8.1
};
CITY.BLOCK_EDGE = CITY.ROAD + CITY.WALK;       // 13: where the block interior starts

export const CAR = {
  maxSpeed: 52,            // m/s, about 187 km/h
  boostSpeedMul: 1.5,
  accel: 15,
  brake: 30,
  reverseMax: 14,
  gravity: 22,             // heavier than real: weight you can feel
  gripRoad: 9.5,
  gripDrift: 1.55,
  driftOnSpeed: [13, 23],  // speed band where drifting starts to kick in
  driftOnSteer: [0.42, 0.82],
  yawRateLow: 2.3, yawRateHigh: 1.25,
  rocketThrust: 34, rocketSpool: 0.09, rocketTilt: 1.6,   // tilt: how much of the thrust a W / S lean puts along the ground
  radius: 0.92, length: 4.26, width: 1.72,
  hp: 100
};

export const SKILLS = {
  warpCost: 15, rewindCost: 15,
  dashMin: 24, dashExit: 16,          // Q from a standstill (or hovering): metres shoved, and speed you come out with
  charges: 5, chargeTime: 5,
  shiftCostPerSec: 30, rocketCostPerSec: 20,
  regenPerSec: 5,          // 10 s to 50 %, 20 s to 100 %
  overflowMax: 200,
  shiftCopTime: 0.5,
  freeze: 0.42             // the beat of stopped time before a warp lands
};

/* Star tiers. Each tier is five stars; the sixty-star run is the whole game. */
export const TIERS = [
  { id: "white",   name: "White",   fill: "#FFFFFF", edge: "#C9C9C4" },
  { id: "silver",  name: "Silver",  fill: "#D4DCE6", edge: "#7A8592" },
  { id: "ruby",    name: "Ruby",    fill: "#D8253F", edge: "#7A0C1D" },
  { id: "gold",    name: "Gold",    fill: "#E7B53A", edge: "#8A6312" },
  { id: "diamond", name: "Diamond", fill: "#9FE6FF", edge: "#3C8FB0" },
  { id: "emerald", name: "Emerald", fill: "#2FD07A", edge: "#11683A" },
  { id: "silver",  name: "Radiant Silver",  fill: "#E4E8EE", edge: "#8C939C", glow: "#FFFFFF" },
  { id: "ruby",    name: "Radiant Ruby",    fill: "#FF3355", edge: "#8A0E22", glow: "#FF3355" },
  { id: "gold",    name: "Radiant Gold",    fill: "#FFC94A", edge: "#9A6E10", glow: "#FFC94A" },
  { id: "diamond", name: "Radiant Diamond", fill: "#BFF2FF", edge: "#4AA8CC", glow: "#7FE6FF" },
  { id: "emerald", name: "Radiant Emerald", fill: "#42F08F", edge: "#147A44", glow: "#42F08F" },
  { id: "black",   name: "Black",   fill: "#0B0B0D", edge: "#F2F2F0", glow: "#FF2A4A" }
];
export const MAX_STARS = TIERS.length * 5;     // 60

/* Heat needed for star k. Early stars come quickly; the last ones take a
   proper run -- about three hours of driving and missions for all sixty. */
export const starHeat = k => k <= 0 ? 0 : Math.round(31 * Math.pow(k, 1.6));

/* The thirty units. unlock = star count at which it can start appearing.
   role decides which brain drives it. */
export const UNITS = {
  cruiser:      { unlock: 1,  role: "car",   speed: 46, accel: 13, mass: 1.6, hp: 60,  grip: 7.5, react: 0.7,  name: "Patrol Cruiser" },
  hatchback:    { unlock: 2,  role: "car",   speed: 43, accel: 14, mass: 1.2, hp: 45,  grip: 8.5, react: 0.65, name: "City Hatch" },
  suv:          { unlock: 3,  role: "car",   speed: 44, accel: 12, mass: 2.0, hp: 80,  grip: 7,   react: 0.7,  name: "Patrol SUV" },
  moto:         { unlock: 4,  role: "moto",  speed: 54, accel: 18, mass: 0.6, hp: 25,  grip: 9,   react: 0.5,  name: "Motor Unit" },
  interceptor:  { unlock: 5,  role: "car",   speed: 55, accel: 17, mass: 1.5, hp: 60,  grip: 8.5, react: 0.55, name: "Interceptor" },
  heli:         { unlock: 4,  role: "heli",  speed: 50, accel: 9,  mass: 3,   hp: 140, name: "Air Unit" },
  van:          { unlock: 7,  role: "car",   speed: 40, accel: 10, mass: 2.6, hp: 110, grip: 6,   react: 0.75, name: "Transit Van" },
  unmarked:     { unlock: 8,  role: "car",   speed: 54, accel: 16, mass: 1.5, hp: 60,  grip: 8.5, react: 0.5,  name: "Unmarked" },
  pickup:       { unlock: 9,  role: "car",   speed: 45, accel: 12, mass: 2.2, hp: 90,  grip: 7,   react: 0.65, name: "Pickup" },
  drone:        { unlock: 10, role: "drone", speed: 60, accel: 26, mass: 0.2, hp: 20,  name: "Pursuit Drone" },
  highway:      { unlock: 11, role: "car",   speed: 58, accel: 17, mass: 1.7, hp: 65,  grip: 8,   react: 0.5,  name: "Highway Patrol" },
  swat:         { unlock: 12, role: "car",   speed: 40, accel: 10, mass: 4.0, hp: 220, grip: 6,   react: 0.7,  name: "SWAT Truck" },
  armored:      { unlock: 13, role: "car",   speed: 42, accel: 10, mass: 4.5, hp: 260, grip: 6,   react: 0.65, name: "Armoured Unit" },
  ramtruck:     { unlock: 14, role: "car",   speed: 40, accel: 9,  mass: 6.0, hp: 320, grip: 5.5, react: 0.7,  name: "Ram Truck" },
  heavyheli:    { unlock: 12, role: "heli",  speed: 46, accel: 7,  mass: 5,   hp: 260, guns: true, name: "Heavy Air Unit" },
  jeep:         { unlock: 17, role: "car",   speed: 47, accel: 14, mass: 1.6, hp: 80,  grip: 8,   react: 0.6,  name: "Military Jeep" },
  humvee:       { unlock: 14, role: "gun",   speed: 42, accel: 11, mass: 3.0, hp: 180, grip: 7,   react: 0.6,  name: "Gun Truck" },
  transport:    { unlock: 21, role: "layer", speed: 44, accel: 10, mass: 5.0, hp: 240, grip: 6,   react: 0.6,  name: "Transport" },
  mrap:         { unlock: 18, role: "gun",   speed: 40, accel: 9,  mass: 5.5, hp: 320, grip: 6,   react: 0.65, name: "MRAP" },
  apc:          { unlock: 25, role: "gun",   speed: 38, accel: 9,  mass: 6.0, hp: 380, grip: 5.5, react: 0.65, name: "APC" },
  attackheli:   { unlock: 7,  role: "heli",  speed: 58, accel: 10, mass: 4,   hp: 300, rockets: true, name: "Attack Helicopter" },
  ifv:          { unlock: 29, role: "gun",   speed: 36, accel: 8,  mass: 7.0, hp: 450, grip: 5,   react: 0.7,  cannon: true, name: "Fighting Vehicle" },
  mlrs:         { unlock: 31, role: "artillery", speed: 34, accel: 7, mass: 6, hp: 300, salvo: true, name: "Rocket Artillery" },
  tank:         { unlock: 33, role: "gun",   speed: 30, accel: 6,  mass: 12,  hp: 900, grip: 5,   react: 0.8,  cannon: true, main: true, name: "Battle Tank" },
  jet:          { unlock: 36, role: "jet",   speed: 140, mass: 8, hp: 9999, name: "Strike Fighter" },
  howitzer:     { unlock: 39, role: "artillery", speed: 30, accel: 6, mass: 10, hp: 600, name: "Self-Propelled Gun" },
  gunship:      { unlock: 42, role: "gunship", speed: 45, mass: 20, hp: 9999, name: "Gunship" },
  hovercruiser: { unlock: 45, role: "hover", speed: 62, accel: 20, mass: 1.5, hp: 90,  grip: 9,   react: 0.45, name: "Hover Cruiser" },
  hovertank:    { unlock: 50, role: "hover", speed: 44, accel: 12, mass: 9,   hp: 700, grip: 7,   react: 0.6, cannon: true, main: true, name: "Hover Tank" },
  chrono:       { unlock: 55, role: "chrono", speed: 68, accel: 24, mass: 2,   hp: 160, grip: 10,  react: 0.35, name: "Chrono Hunter" }
};
export const AIR_ROLES = new Set(["heli", "drone", "jet", "gunship"]);

/* Missions. target(stars) scales them gently with the run. */
export const MISSIONS = [
  { id: "stopsigns", text: n => `Flatten ${n} stop signs`,        target: s => 3 + Math.floor(s / 12), reward: [40, 60] },
  { id: "smash",     text: n => `Smash ${n} street props`,         target: s => 8 + Math.floor(s / 6),  reward: [35, 55] },
  { id: "ramps",     text: n => `Jump ${n} ramps`,                 target: s => 2 + Math.floor(s / 20), reward: [45, 65] },
  { id: "jukes",     text: n => n > 1 ? `Juke ${n} cops` : "Juke a cop", target: s => 1 + Math.floor(s / 15), reward: [50, 70] },
  { id: "roadblock", text: () => "Get past a roadblock",           target: () => 1,                     reward: [45, 65], needsStars: 2 },
  { id: "drift",     text: n => `Drift ${n} m`,                    target: s => 250 + s * 12,           reward: [35, 55] },
  { id: "air",       text: n => `${n} s of airtime`,               target: s => 4 + Math.floor(s / 10), reward: [40, 60] },
  { id: "nearmiss",  text: n => `${n} near misses`,                target: s => 3 + Math.floor(s / 10), reward: [40, 60] },
  { id: "takedown",  text: n => n > 1 ? `Take down ${n} units` : "Take down a unit", target: s => 1 + Math.floor(s / 14), reward: [50, 70] },
  { id: "speed",     text: n => `Hit ${n} km/h`,                   target: s => 230 + Math.min(40, s),  reward: [30, 50] },
  { id: "hydrants",  text: n => `Burst ${n} hydrants`,             target: s => 2 + Math.floor(s / 18), reward: [35, 55] },
  { id: "rewind",    text: n => `Rewind right after a hit (${n}x)`,  target: () => 2,                     reward: [40, 60], needsStars: 3 }
];

export const SCORE = {
  perMetre: 1, mission: 1500, drift: 0.6, nearMiss: 60, juke: 180, takedown: 300,
  airPerSec: 30, prop: 12, starMul: 0.08
};

export const LEADERBOARD_URL = "https://chrono-chase-leaderboard.cyebeem.workers.dev";
