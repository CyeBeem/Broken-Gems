/* Chrono Chase -- the game. Boots the renderer and world, then runs the
   state machine: menu -> countdown -> play <-> pause -> dying -> dead.

   Physics runs on a fixed 60 Hz clock. "World time" can be slowed or
   stopped (the time skills, the death beat); the pursuit runs on its own
   clock on top of that, at half speed while Shift is held. */

import * as THREE from "three";
import { City } from "./city.js";
import { makeSky, makeRain, FOG_COLOR } from "./sky.js";
import { makeEnvironment, playerMaterials, U } from "./materials.js";
import { playerCar, silhouette, vehicleTemplate } from "./assets.js";
import { newCarState, copyCar, stepCar, PlayerView } from "./player.js";
import { ChaseCam } from "./camera.js";
import { Post } from "./post.js";
import { Input } from "./input.js";
import { FX } from "./fx.js";
import { Police } from "./police.js";
import { Skills } from "./skills.js";
import { Missions } from "./missions.js";
import { Audio } from "./audio.js";
import { Music } from "./music.js";
import { HUD, starSVG, paintStar, slotTiers } from "./hud.js";
import { RunSave, Prefs } from "./save.js";
import { fetchTop, submitScore, cleanName } from "./leaderboard.js";
import { MP } from "./mp.js";
import { CITY, CAR, SKILLS, SCORE, MAX_STARS, starHeat, AIR_ROLES, TIERS } from "./config.js";
import { clamp, damp, wrapAngle, smooth, fmtInt } from "./util.js";

const $ = id => document.getElementById(id);
const P = CITY.PITCH;
const params = new URLSearchParams(location.search);
const viewW = () => +params.get("w") || innerWidth, viewH = () => +params.get("h") || innerHeight;

/* ── quality ─────────────────────────────────────────────────────────────── */
function autoQuality() {
  const cores = navigator.hardwareConcurrency || 4, mem = navigator.deviceMemory || 8;
  const mobile = /Android|iPhone|iPad|CrOS/.test(navigator.userAgent);
  if (cores <= 4 || mem <= 4 || mobile) return "low";
  if (cores <= 6) return "medium";
  return "high";
}
const qPref = params.get("q") || Prefs.get("quality", "auto");
const quality = qPref === "auto" ? autoQuality() : qPref;

/* ── renderer and world ──────────────────────────────────────────────────── */
const canvas = $("view");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance", preserveDrawingBuffer: !!params.get("w") });
renderer.toneMapping = THREE.NoToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;

/* Fog by true distance, not depth along the view (which let the sides of
   the screen see further than the middle), and it closes completely just
   inside the edge of the streamed-in city. New blocks are always born
   inside solid haze and fade up as you close in -- nothing pops.
   Fog density times the streaming radius is kept at ~1.67 on every
   quality setting so the closing band sits in the same place. */
// (the view-space position is interpolated and its length taken per pixel:
// the ground is a few huge triangles, so a distance worked out at their
// corners and blended across would be wildly wrong)
THREE.ShaderChunk.fog_pars_vertex = `#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogPos;
#endif`;
THREE.ShaderChunk.fog_vertex = `#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogPos = mvPosition.xyz;
#endif`;
THREE.ShaderChunk.fog_pars_fragment = `#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogPos;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
#endif`;
THREE.ShaderChunk.fog_fragment = `#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogDist = length( vFogPos );
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * fogDist * fogDist );
    fogFactor = max( fogFactor, smoothstep( 1.2, 1.62, fogDensity * fogDist ) );
    #ifdef CITY_FADE
      // the streamed city dissolves into the sky before its edge, so a new
      // block never appears as a fog-coloured cut-out against the skyline:
      // it fades in, pixel by pixel, as you close on it
      float cityOut = smoothstep( 1.18, 1.56, fogDensity * fogDist );
      float ign = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
      if ( cityOut > ign * 0.98 + 0.01 ) discard;
    #endif
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif`;
const fogFor = radius => radius < 3 ? 0.0087 : 0.0058;
const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(FOG_COLOR, fogFor(quality === "low" ? 2 : 3));
scene.environment = makeEnvironment(renderer);
scene.add(new THREE.HemisphereLight(0x4a4f78, 0x1a1020, 0.55));
const moon = new THREE.DirectionalLight(0x8ea4ff, 0.35); moon.position.set(-40, 80, 30); scene.add(moon);

const bootMsg = t => { const b = $("bootTxt"); if (b) b.textContent = t; };
bootMsg("BUILDING THE CITY");
const sky = makeSky(scene);
const rain = makeRain(scene, quality === "low" ? 900 : 2200);
const city = new City(scene, 1337, quality);
await city.init(renderer);
bootMsg("WARMING UP THE ENGINE");
const mats = playerMaterials(quality);
const carH = await playerCar(mats);
const view = new PlayerView(carH);
scene.add(view.group);
const ghostGeo = await silhouette("player");

/* A fixed set of real lights -- the count never changes, so no shader ever
   recompiles mid-chase. Lamps light the car as it passes; the nearest
   light bars throw red and blue onto it. */
const lampLights = [0, 1].map(() => { const l = new THREE.PointLight(0xffb878, 0, 24, 1.4); scene.add(l); return l; });
const carFill = new THREE.PointLight(0x8a7cff, 5, 16, 1.2); scene.add(carFill);
const copLights = (quality === "low" ? [0] : [0, 1]).map(() => { const l = new THREE.PointLight(0xff2030, 0, 24, 2); scene.add(l); return l; });
const nearLamps = [];
/* Searchlights: a lamp on the helicopter throws a cone of light, thin at
   the lens and widening to the pool on the ground. The cone is the light in
   the hazy air (brightest near the lamp); the lens glares when it points
   your way; and a real spot light lights whatever is in the pool, cars and
   walls included, not just the road. */
// The cone is shaded as light in the air: each pixel adds up the light along
// its line of sight through the cone -- a soft core and faint edge, strong
// where it is still narrow at the lamp, thinning as it spreads -- so it looks
// right from the side, from below, and looking down it from behind.
const beamMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.BackSide, fog: false,
  uniforms: { uA: { value: 0.55 }, uO: { value: new THREE.Vector3() }, uDir: { value: new THREE.Vector3(0, 0, 1) }, uLen: { value: 1 }, uR0: { value: 0.15 }, uR: { value: 6 }, uFog: { value: 0.006 } },
  vertexShader: `varying vec3 vW;
    void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
  fragmentShader: `uniform float uA, uLen, uR0, uR, uFog; uniform vec3 uO, uDir; varying vec3 vW;
    void main() {
      // where the line of sight enters the cone: this back face is where it
      // leaves, the other root of the ray/cone equation is where it came in
      vec3 E = cameraPosition, v = normalize(vW - E);
      float s1 = length(vW - E), s0 = 0.0;
      float tanA = (uR - uR0) * 1.25 / uLen;
      vec3 A = uO - uDir * (uR0 * 1.25 / tanA);
      float cos2 = 1.0 / (1.0 + tanA * tanA);
      vec3 co = E - A;
      float va = dot(v, uDir), ca = dot(co, uDir);
      float qa = va * va - cos2, qb = 2.0 * (va * ca - cos2 * dot(v, co)), qc = ca * ca - cos2 * dot(co, co);
      float disc = qb * qb - 4.0 * qa * qc;
      bool inside = ca > 0.0 && qc > 0.0;
      if (!inside && disc > 0.0 && abs(qa) > 1e-6) {
        float sq = sqrt(disc), ra = (-qb - sq) / (2.0 * qa), rb = (-qb + sq) / (2.0 * qa);
        float other = abs(ra - s1) > abs(rb - s1) ? ra : rb;
        float tIn = dot(E + v * other - uO, uDir);
        if (other > 0.0 && other < s1 && tIn >= 0.0) s0 = other;
        else if (abs(va) > 1e-4) { float sp = dot(uO - E, uDir) / va; if (sp > 0.0 && sp < s1) s0 = sp; }
      }
      s0 = max(s0, s1 - (uLen + 2.5 * uR));
      vec3 stp = v * (s1 - s0) / 24.0;
      float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      vec3 p = E + v * s0 + stp * jit;
      float sum = 0.0, ds = length(stp);
      for (int i = 0; i < 24; i++) {
        vec3 o = p - uO;
        float t = dot(o, uDir), k = t / uLen;
        if (k > 0.0 && k < 1.0) {
          float r = mix(uR0, uR, k), q = length(o - t * uDir) / r;
          sum += exp(-q * q * 2.6) * (0.5 / r) * (1.0 - 0.55 * k) * ds;
        }
        p += stp;
      }
      float fogK = exp(-pow(uFog * length(cameraPosition - uO), 2.0));
      gl_FragColor = vec4(0.86, 0.93, 1.0, min(0.85, uA * sum) * fogK);
    }`
});
const beamGeo = new THREE.CylinderGeometry(0.03, 1, 1, 32, 1, true).translate(0, -0.5, 0).rotateX(-Math.PI / 2);
const beams = [0, 1, 2].map(() => { const m = new THREE.Mesh(beamGeo, beamMat.clone()); m.visible = false; m.frustumCulled = false; m.renderOrder = 5; scene.add(m); return m; });
const spotLight = new THREE.SpotLight(0xe2ecff, 0, 160, 0.3, 0.6, 1.15);
scene.add(spotLight, spotLight.target);
const _bd = new THREE.Vector3(), _bc = new THREE.Vector3();
function drawBeams(spots) {
  let best = null, bestD = Infinity;
  beams.forEach((m, k) => {
    const s = spots[k];
    if (!s || s.ox === undefined) { m.visible = false; return; }
    const tx = s.x, ty = (s.sy || 0) + 0.1, tz = s.z, d = Math.hypot(tx - s.ox, ty - s.oy, tz - s.oz);
    if (d < 2) { m.visible = false; return; }
    m.visible = true;
    m.position.set(s.ox, s.oy, s.oz);
    v3.set(tx, ty, tz); m.lookAt(v3);
    const R = s.r * 0.8, U = m.material.uniforms;
    m.scale.set(R * 1.25, R * 1.25, d);
    U.uO.value.set(s.ox, s.oy, s.oz); U.uDir.value.set(tx - s.ox, ty - s.oy, tz - s.oz).normalize();
    U.uLen.value = d; U.uR.value = R; U.uR0.value = 0.18; U.uFog.value = scene.fog ? scene.fog.density : 0.006;
    // the lens: a glare that grows when the lamp is pointed at the camera
    _bd.set(tx - s.ox, ty - s.oy, tz - s.oz).normalize();
    _bc.copy(cam.cam.position).sub(m.position);
    const cd = _bc.length(), face = Math.max(0, _bd.dot(_bc.divideScalar(cd || 1)));
    const g = 0.5 + 2.2 * Math.pow(face, 6);
    fx.glow.add({ x: s.ox, y: s.oy, z: s.oz, vx: 0, vy: 0, vz: 0, life: 0.05, s0: 0.9 * g, s1: 0.9 * g, r: 2.4, g: 2.6, b: 3, a: 1, shape: 0 });
    const toCam = Math.hypot(s.x - cam.cam.position.x, s.z - cam.cam.position.z);
    if (toCam < bestD) { bestD = toCam; best = { s, d, R, tx, ty, tz }; }
  });
  if (best) {
    spotLight.position.set(best.s.ox, best.s.oy, best.s.oz);
    spotLight.target.position.set(best.tx, best.ty, best.tz);
    spotLight.angle = clamp(Math.atan(best.R * 1.1 / best.d), 0.06, 0.7);
    spotLight.intensity = 1600;
  } else spotLight.intensity = 0;
}

const cam = new ChaseCam(viewW() / viewH());
const post = new Post(renderer, quality);
const input = new Input();
const audio = new Audio();
const music = new Music(audio);
const fx = new FX(scene, quality, ghostGeo);

/* ── the game object ─────────────────────────────────────────────────────── */
const G = window.__cc = {
  scene, city, fx, audio, cam, post, renderer, quality,
  mode: "boot", car: newCarState(), stars: 0, heat: 0, score: 0, mult: 1, hp: CAR.hp, maxHp: CAR.hp,
  runTime: 0, distance: 0, bust: 0, evade: 0, copsNear: 0, wantRoadblock: false,
  stats: {}, auto: null, ctl: { steer: 0, throttle: 0, brake: 0, boost: false, rocket: false },
  stop: null, deathT: 0, deathKind: "", countT: 0, dmgFlash: 0, flash: 0, lastHurt: -9, lastDanger: -9,
  sprays: [], saveT: 0
};
G.skills = new Skills();
G.police = new Police(G);
G.missions = new Missions(G);
G.hud = new HUD(G);

/* ── hooks the pursuit calls ── */
G.say = (text, kind) => G.hud.callout(text, kind || "trick");
G.shake = n => cam.shake(n);
G.damage = (amount, kind, by) => {
  if (G.mode !== "play" || G.stop || G.stalled > 0) return;
  // (multiplayer) who did it, if it was a police player
  if (by && G.mp && G.mp.isCopPlayer(by)) G.copHit = { by, t: performance.now() };
  amount *= 0.5;
  G.hp = Math.max(0, G.hp - amount);
  G.lastHurt = G.runTime; G.lastDanger = G.runTime;
  G.dmgFlash = Math.min(1, G.dmgFlash + amount / 25);
  cam.shake(Math.min(0.8, amount / 30));
  if (kind === "blast" || kind === "bullet") audio.crash(Math.min(1, amount / 30), G.car.x, G.car.z);
  if (G.hp <= 0) {
    // destroyed a second time, still on the half hull it came back with,
    // by a police player: caught -- how a cop in the air makes an arrest
    if (G.mp && G.recovering && G.copHit && performance.now() - G.copHit.t < 2500) { G.hp = 0; G.mp.destroyed(G.copHit.by); return; }
    stall();
  }
};
/* Out of hull: the engine dies for 10 s, then limps back from 20 % to full
   over 20 s. Only an arrest ends the run. */
function stall() {
  G.hp = 0; G.stalled = 10; G.recovering = false;
  fx.explosion(G.car.x, G.car.y + 0.5, G.car.z, 0.8);
  audio.explode(G.car.x, G.car.z, 0.7);
  G.hud.callout("ENGINE DEAD", "bad", "10 SECONDS");
  cam.shake(0.9);
}
G.heal = n => { G.hp = Math.min(G.maxHp, G.hp + n); };
G.knock = (dx, dz, f) => {
  const d = Math.hypot(dx, dz) || 1, c = G.car;
  c.vx += dx / d * f; c.vz += dz / d * f;
  if (f > 5) { c.onGround = false; c.vy = Math.max(c.vy, f * 0.45); }
};
G.smashProp = (p, vx, vy, vz) => smash(p, vx, vy, vz, false);
G.onTakedown = u => {
  if (G.mp && G.mp.game) return G.mp.onTakedown(u);
  if (G.mode !== "play" || u.crashed) return;
  addScore(SCORE.takedown * Math.max(1, Math.sqrt(u.def.mass || 1)));
  addHeat(12 + G.stars * 1.5);
  G.missions.bump("takedown");
  G.hud.callout("TAKEDOWN", "good", u.def.name.toUpperCase());
  G.stats.takedowns = (G.stats.takedowns || 0) + 1;
};
G.onRoadblockEvaded = () => {
  if (G.mode !== "play") return;
  addScore(400 + G.stars * 20);
  G.missions.bump("roadblock");
  G.hud.callout("ROADBLOCK EVADED", "good");
};
function addScore(pts) { G.score += pts * G.mult; }
function addHeat(h) {
  if (G.mp && G.mp.game) return G.mp.addHeat(h);
  if (G.stars >= MAX_STARS) return;
  G.heat += h;
  let s = G.stars;
  while (s < MAX_STARS && G.heat >= starHeat(s + 1)) s++;
  if (s !== G.stars) {
    G.stars = s;
    G.mult = 1 + G.stars * SCORE.starMul;
    audio.chime("star");
    G.police.preload(G.stars);
    if (s >= MAX_STARS) G.hud.callout("ALL BLACK STARS", "tier", "YOU BEAT CHRONO CHASE");
  }
}
G.addScore = addScore; G.addHeat = addHeat;

/* ── spawning a run ──────────────────────────────────────────────────────── */
function freshRun() {
  G.police.clear();
  fx.skids.clear();
  const i = Math.floor(Math.random() * 40 - 20), j = Math.floor(Math.random() * 40 - 20);
  G.car = newCarState(i * P, (j + 0.5) * P - 20, 0);
  Object.assign(G, { stars: 1, heat: starHeat(1), score: 0, mult: 1 + SCORE.starMul, hp: CAR.hp, runTime: 0, distance: 0, bust: 0,
    copsNear: 0, stop: null, sprays: [], stats: {}, camping: false, roofT: 0, offRoofT: 0, lastHurt: -9, lastDanger: -9, spunAt: -9, dmgFlash: 0, stalled: 0, recovering: false, cine: null });
  document.body.classList.remove("arrest");
  G.skills.reset();
  G.missions.reset();
  G.police.spawnT = 1.5;
  G.police.rbT = 30;
  city.update(G.car.x, G.car.z);
  cam.snap(G.car);
}
function snapshot() {
  const units = G.police.units.filter(u => !u.gone && !u.wreck && !u.parked && u.role !== "jet" && u.role !== "gunship")
    .map(u => ({ type: u.type, x: u.x, y: u.y, z: u.z, yaw: u.yaw, vx: u.vx, vz: u.vz, hp: u.hp, mode: u.mode }));
  return {
    car: copyCar(G.car), stars: G.stars, heat: G.heat, score: G.score, hp: G.hp, runTime: G.runTime, distance: G.distance,
    skills: G.skills.save(), missions: G.missions.save(), units, stats: G.stats,
    destroyed: [...city.destroyed].slice(-400)
  };
}
async function resumeRun(d) {
  freshRun();
  Object.assign(G.car, d.car);
  Object.assign(G, { stars: d.stars, heat: d.heat, score: d.score, hp: d.hp, runTime: d.runTime, distance: d.distance, stats: d.stats || {} });
  G.mult = 1 + G.stars * SCORE.starMul;
  G.skills.load(d.skills);
  G.missions.active = []; G.missions.load(d.missions);
  for (const id of d.destroyed || []) city.destroyed.add(id);
  const types = [...new Set((d.units || []).map(u => u.type))];
  await Promise.all(types.map(t => G.police.templates[t] ? null : vehicleTemplate(t).then(tp => { G.police.templates[t] = tp; })));
  for (const s of d.units || []) {
    const u = G.police.spawn(s.type, { x: s.x, z: s.z, yaw: s.yaw }, { mode: s.mode });
    if (u) { u.y = s.y; u.vx = s.vx; u.vz = s.vz; u.hp = s.hp; }
  }
  G.police.preload(G.stars);
  city.center = null;
  city.update(G.car.x, G.car.z);
  cam.snap(G.car);
}

/* ── state changes ───────────────────────────────────────────────────────── */
function setMode(m) {
  G.mode = m;
  document.body.dataset.mode = m;
  G.hud.show(m === "play" || m === "count" || m === "pause" || m === "dying");
}
function startCountdown() {
  setMode("count");
  G.countT = 3;
  G.lastCount = 4;
  $("count").classList.add("show");
}
function newRun() {
  tipK = 0; tipT = 0; $("tip").classList.remove("show");
  Prefs.set("tipsRuns", Prefs.get("tipsRuns", 0) + 1);
  audio.start(); music.start();
  RunSave.clear();
  freshRun();
  showScreen(null);
  startCountdown();
}
async function continueRun() {
  const d = RunSave.read();
  if (!d) return newRun();
  audio.start(); music.start();
  showScreen("loadingScreen");
  await resumeRun(d);
  showScreen(null);
  startCountdown();
}
function die(kind) {
  if (G.mode !== "play") return;
  G.deathKind = kind;
  G.deathT = 0;
  setMode("dying");
  RunSave.clear();
  audio.crash(1.2, G.car.x, G.car.z);
  cam.shake(1.2);
  G.hud.callout(kind, "bad");
  G.cine = { ang: Math.atan2(cam.cam.position.x - G.car.x, cam.cam.position.z - G.car.z), t: 0 };
  document.body.classList.add("arrest");
}
function pause(on) {
  if (on && G.mode === "play") { setMode("pause"); showScreen("pauseScreen"); audio.silence(); saveNow(); }
  else if (!on && G.mode === "pause") { showScreen(null); startCountdown(); }
}
function saveNow() { if (G.mp) return; if (G.mode === "play" || G.mode === "pause" || G.mode === "count") RunSave.write(snapshot()); }
addEventListener("pagehide", saveNow);
document.addEventListener("visibilitychange", () => { if (document.hidden) { saveNow(); if (G.mode === "play" && !G.mp) pause(true); } });

/* ── smashing props ──────────────────────────────────────────────────────── */
const HEAVY = { streetlamp: 0.8, traffic_light: 0.78, bus_stop: 0.72, phone_booth: 0.8, vending: 0.78, planter_tree: 0.74, barrier: 0.82 };
const _props = [];
const PROP_H = { barrier: 1.0, jersey: 0.9, spike_strip: 0.2, cone: 0.6, bollard: 0.9, bench: 0.8, hydrant: 0.8, trash_can: 1.0, mailbox: 1.1, newspaper_box: 1.1 };
const PROP_DMG = { cone: 2, bollard: 2, parking_meter: 2, street_sign: 2, hydrant: 2, trash_can: 2, mailbox: 2, newspaper_box: 2, stop_sign: 2,
  bench: 4, vending: 4, phone_booth: 4, barrier: 4, planter_tree: 5, jersey: 6, streetlamp: 6, traffic_light: 6, bus_stop: 6 };
const forMission = p => G.missions.active.some(m => !m.complete && (m.id === "smash" || (m.id === "stopsigns" && p.type === "stop_sign") || (m.id === "hydrants" && p.type === "hydrant")));
function smash(p, vx, vy, vz, byPlayer) {
  if (city.destroyed.has(p.id) || p.dead) return;
  if (p.rb) { p.dead = true; city.rebuild(); } else city.hideProp(p);
  const geo = city.propGeo[p.type];
  if (geo) fx.launchDebris(geo, city.debrisMat, p, vx, vy, vz, { x: (Math.random() - 0.5) * 8, z: (Math.random() - 0.5) * 8 });
  fx.spark(p.x, 0.8, p.z, 10);
  if (p.type === "streetlamp" || p.type === "traffic_light") fx.spark(p.x, 7, p.z, 18, null, [1, 0.85, 0.6]);
  audio.smash(p.type, p.x, p.z);
  if (byPlayer && G.mp) G.mp.sendProp(p, vx, vy, vz);
  if (!byPlayer || G.mode !== "play") return;
  G.stats.props = (G.stats.props || 0) + 1;
  addScore(SCORE.prop);
  addHeat(0.4);
  G.missions.bump("smash");
  if (p.type === "stop_sign") G.missions.bump("stopsigns");
  if (p.type === "hydrant") { G.missions.bump("hydrants"); G.sprays.push({ x: p.x, z: p.z, t: 8 }); }
}
function propCollisions(c) {
  const sp = Math.hypot(c.vx, c.vz);
  city.propsNear(c.x, c.z, 1.5, _props);
  for (const p of _props) {
    if (c.y > (PROP_H[p.type] || 2.5)) continue;
    if (p.spikes) {
      if (!p.popped) { p.popped = true; G.damage(12, "spikes"); c.vx *= 0.7; c.vz *= 0.7; G.hud.callout("SPIKES", "bad"); fx.spark(c.x, 0.3, c.z, 14); }
      continue;
    }
    if (p.type === "jersey") {
      // concrete: a wall, 3 m long and 0.6 wide, tested against both ends of the car
      const ax = Math.cos(p.rot || 0), az = -Math.sin(p.rot || 0);
      for (const a of [1.25, 0, -1.25]) {
        const fx_ = Math.sin(c.yaw), fz = Math.cos(c.yaw);
        const px = c.x + fx_ * a - p.x, pz = c.z + fz * a - p.z;
        const u_ = clamp(px * ax + pz * az, -1.5, 1.5), v_ = clamp(px * -az + pz * ax, -0.3, 0.3);
        const qx = p.x + ax * u_ - az * v_, qz = p.z + az * u_ + ax * v_;
        let nx = c.x + fx_ * a - qx, nz = c.z + fz * a - qz;
        const d = Math.hypot(nx, nz), rC = 0.95;
        if (d >= rC) continue;
        let pen = rC - d;
        if (d < 1e-4) {
          // the end is inside the block: out across its short side
          const vv = px * -az + pz * ax, s = vv < 0 ? -1 : 1;
          nx = -az * s; nz = ax * s; pen = rC + 0.3 - Math.abs(vv);
        } else { nx /= d; nz /= d; }
        const vn = c.vx * nx + c.vz * nz;
        if (vn < 0) { c.vx -= nx * vn * 1.3; c.vz -= nz * vn * 1.3; if (-vn > 10) { G.damage((-vn - 10) * 0.9, "crash"); audio.crash(-vn / 30, p.x, p.z); } }
        pushEnd(c, a, nx, nz, pen);
      }
      continue;
    }
    if (sp < 7) {
      // too slow to break it: just get pushed aside
      // (out only -- never pulled in onto a ring round it)
      const dx = c.x - p.x, dz = c.z - p.z, d = Math.hypot(dx, dz) || 1, r = 1.1 + city.propRadius(p.type);
      if (d < r) { c.x = p.x + dx / d * r; c.z = p.z + dz / d * r; }
      continue;
    }
    smash(p, c.vx * 0.8 + (Math.random() - 0.5) * 4, 4 + sp * 0.12, c.vz * 0.8 + (Math.random() - 0.5) * 4, true);
    const k = HEAVY[p.type] || 0.95;
    c.vx *= k; c.vz *= k;
    if (k < 0.9) cam.shake(0.25);
    if (!forMission(p)) G.damage(PROP_DMG[p.type] || 3, "prop");
  }
}

/* Push one end of the car (a metres along it from the middle) out of
   something by pen along n. Part of that is a turn about the middle, not a
   slide of the whole car -- so a rear corner clipping a parked car swings
   out of it instead of the tail staying hooked while you steer round. */
function pushEnd(c, a, nx, nz, pen) {
  if (pen <= 0) return;
  const lx = Math.cos(c.yaw), lz = -Math.sin(c.yaw), ln = nx * lx + nz * lz;
  if (Math.abs(a) > 0.3) {
    const k = 0.6;
    c.yaw += ln * pen * k / a;
    pen *= 1 - k * ln * ln;
    // and stop the tail (or nose) being swung back into it
    const into = a * c.yawRate * ln;
    if (into < 0) c.yawRate *= 0.3;
  }
  c.x += nx * pen; c.z += nz * pen;
}

/* ── stuck? then whatever holds you goes up ─────────────────────────────── */
const chunkGeo = new THREE.BoxGeometry(1.4, 1.0, 1.2), chunkMat = new THREE.MeshStandardMaterial({ color: 0x2c2d36, roughness: 0.85, metalness: 0.1 });
function unstick(c, ctl, dt, sp) {
  let inside = null;
  for (const b of city.walls(c.x, c.z, 0.05))
    if (c.y < b.h - 0.3 && c.y + 1.3 > (b.base || 0) && c.x > b.x0 + 0.1 && c.x < b.x1 - 0.1 && c.z > b.z0 + 0.1 && c.z < b.z1 - 0.1) inside = b;
  G.stuckIn = inside ? (G.stuckIn || 0) + dt : 0;
  G.pushT = ctl.throttle > 0.5 && sp < 1.5 && !(G.stalled > 0) ? (G.pushT || 0) + dt : 0;
  if (inside && G.stuckIn > 0.3) { for (const b of city.walls(c.x, c.z, 2.4).filter(b => c.y < b.h && c.y + 1.3 > (b.base || 0))) razeBuilding(b, c); G.stuckIn = 0; return; }
  if (G.pushT > 1.6) {
    G.pushT = 0;
    const hits = city.walls(c.x, c.z, 2.6).filter(b => !b.dead && c.y < b.h && c.y + 1.3 > (b.base || 0));
    if (hits.length) { for (const b of hits) if (!b.dead) razeBuilding(b, c); return; }
    city.propsNear(c.x, c.z, 2.5, _props).slice().forEach(p => smash(p, (p.x - c.x) * 3, 8, (p.z - c.z) * 3, true));
  }
}
/* Military fire chews through buildings: five rocket-hits' worth and one
   comes down -- whoever is parked on its roof included. Damage falls off
   with distance from the walls; a shell on the roof counts in full. */
const ROCKET_DMG = 18, BUILDING_HP = ROCKET_DMG * 5;
const _bw = [];
G.hitBuildings = (x, z, r, dmg, y = 0) => {
  const reach = r * 0.6;
  for (const b of city.walls(x, z, reach, _bw).slice()) {
    if (b.dead || y > b.h + reach || y < (b.base || 0) - reach) continue;
    const d = Math.hypot(x - Math.max(b.x0, Math.min(b.x1, x)), z - Math.max(b.z0, Math.min(b.z1, z)));
    b.blastDmg = (b.blastDmg || 0) + dmg * (1 - 0.5 * d / reach);
    if (b.blastDmg >= BUILDING_HP) razeBuilding(b, { x, z }, true);
    else if (b.blastDmg > BUILDING_HP * 0.55) fx.smokePuff(x, Math.min(b.h, y + 2), z, 4, { s0: 2, s1: 9, life: 3, c: 0.12, a: 0.5, spread: 3, vy: 3 });
  }
};
function razeBuilding(b, c, shotDown, remote) {
  if (G.mp && !remote) G.mp.sendRaze(b.id);
  city.raze(b);
  const cx = Math.max(b.x0, Math.min(b.x1, c.x)), cz = Math.max(b.z0, Math.min(b.z1, c.z));
  for (let k = 0; k < 5; k++) {
    const x = b.x0 + Math.random() * (b.x1 - b.x0), z = b.z0 + Math.random() * (b.z1 - b.z0);
    fx.explosion(k ? x : cx, k ? Math.random() * Math.min(b.h, 30) : 1, k ? z : cz, k ? 2.2 : 1.6);
  }
  for (let k = 0; k < 14; k++) {
    const p = { x: cx + (Math.random() - 0.5) * 6, y: 1 + Math.random() * 8, z: cz + (Math.random() - 0.5) * 6, rot: Math.random() * 6 };
    fx.launchDebris(chunkGeo, chunkMat, p, (p.x - c.x) * 2.5, 6 + Math.random() * 10, (p.z - c.z) * 2.5, { x: (Math.random() - 0.5) * 6, z: (Math.random() - 0.5) * 6 });
  }
  fx.smokePuff(cx, 2, cz, 30, { s0: 4, s1: 14, life: 4, c: 0.1, a: 0.6, spread: 10, vy: 4 });
  audio.collapse(cx, cz);
  cam.shake(1.3); G.flash = 0.25; post.U.uFlashCol.value.set(1, 0.6, 0.3);
  if (shotDown || remote) { if (!remote) G.hud.callout("BUILDING COLLAPSED", "warn"); return; }
  G.hud.callout("DEMOLISHED", "good");
  addScore(500); addHeat(15);
}

/* ── the pursuit, from the player's side ─────────────────────────────────── */
function copContacts(c) {
  const fx_ = Math.sin(c.yaw), fz = Math.cos(c.yaw);
  const sp = Math.hypot(c.vx, c.vz), velYaw = Math.atan2(c.vx, c.vz);
  let near = 0, close = 0, heliD = 0, heliX = 0, heliZ = 0, touch = false;
  G.touchers = G.touchers || new Set(); G.touchers.clear();
  const sirens = [];
  for (const u of G.police.units) {
    if (u.gone) continue;
    const dx = u.x - c.x, dz = u.z - c.z, d = Math.hypot(dx, dz);
    if (u.dash && !u.dash.hit && !u.wreck) airContact(c, u);
    if (AIR_ROLES.has(u.role)) { if (u.role === "heli" && !u.wreck && (!heliD || d < heliD)) { heliD = d; heliX = u.x; heliZ = u.z; } if (d < 120 && !u.wreck) near++; continue; }
    if (u.wreck) continue;
    if (u.lights && d < 160) sirens.push({ x: u.x, z: u.z, vx: u.vx, vz: u.vz, id: u.id, d });
    if (d < 90) near++;
    if (d < 10) close++;
    // ── collision: two capsules, each as a pair of circles ──
    const vt = u.rampRun ? 1.2 : 0;                    // a car jumping to meet you gets a little benefit of the doubt
    if (u.shoved) continue;                             // riding on your nose: the shove handles that contact (still moving = no arrest)
    if (d < u.len * 0.5 + 4 && c.y < (u.y || 0) + (u.hgt || 1.6) - 0.35 + vt && c.y + 1.2 + vt > (u.y || 0)) {
      const ux0 = u.x, uz0 = u.z, uvx0 = u.vx, uvz0 = u.vz;
      const ufx = Math.sin(u.yaw), ufz = Math.cos(u.yaw);
      let hitV = 0, touching = false;
      for (const a of [1.2, -1.2]) for (const b of [u.len * 0.3, -u.len * 0.3]) {
        const ax = c.x + fx_ * a, az = c.z + fz * a, bx = u.x + ufx * b, bz = u.z + ufz * b;
        const ex = ax - bx, ez = az - bz, ed = Math.hypot(ex, ez), m = 0.92 + u.rad;
        if (ed < m + 0.25) touching = true;
        if (ed >= m || ed < 1e-4) continue;
        const nx = ex / ed, nz = ez / ed, pen = m - ed;
        const mp = 1.4, mu = u.parked ? 30 : (u.def.mass || 1);
        const wp = mu / (mp + mu), wu = mp / (mp + mu);
        pushEnd(c, a, nx, nz, pen * wp);
        u.x -= nx * pen * wu; u.z -= nz * pen * wu;
        const rv = (c.vx - u.vx) * nx + (c.vz - u.vz) * nz;
        if (rv < 0) {
          const j = -rv * 1.25;
          c.vx += nx * j * wp; c.vz += nz * j * wp;
          u.vx -= nx * j * wu; u.vz -= nz * j * wu;
          hitV = Math.max(hitV, -rv);
        }
      }
      if (touching) { touch = true; G.touchers.add(u.nid || u.id); }
      if (G.skills.boost && touching && u.def.hp < 5000) {
        // Surging into a car wrecks it -- and spins you
        hurtUnit(u, 1e6);
        spinOut(c, (Math.random() < 0.5 ? -1 : 1) * (4 + Math.random() * 2), 0.9);
        c.vx *= 0.6; c.vz *= 0.6;
        if (!(u.hitT > G.runTime - 0.6)) G.damage(10, "crash", u.nid);
        u.hitT = G.runTime;
        cam.shake(0.7);
      } else if (hitV > 3 || touching && u.goal === "block" && u.cut && sp > 8) {
        if (!(u.hitT > G.runTime - 0.6)) sideHit(c, u, hitV);
        if (!(u.hitT > G.runTime - 0.6)) {
          G.damage(10, "crash", u.nid);
          audio.crash(Math.min(1.3, hitV / 20 + 0.3), (c.x + u.x) / 2, (c.z + u.z) / 2);
          fx.spark((c.x + u.x) / 2, 0.8, (c.z + u.z) / 2, 8 + hitV * 0.6);
          cam.shake(Math.min(0.7, hitV / 40 + 0.15));
        }
        u.hitT = G.runTime;
        if (!u.parked && !u.shoved) u.recoil = 1.0;
        // a hard hit throws you: off the ground for a moment, sliding on
        if (hitV > 16 && !G.shove && !(c.pinT > 0)) { c.onGround = false; c.vy = Math.max(c.vy, Math.min(6.5, (hitV - 16) * 0.22 + 1.5)); }
        // ramming a car doesn't wreck it; a motorbike is another matter
        if (u.role === "moto" && hitV > 8) hurtUnit(u, (hitV - 4) * 3);
      }
      if (u.puppet && G.mp) G.mp.bump(u, u.x - ux0, u.z - uz0, u.vx - uvx0, u.vz - uvz0, u.recoil > 0.9);
    }
    // ── near misses: came within a car's width at speed, never touched ──
    const relV = Math.hypot(c.vx - u.vx, c.vz - u.vz);
    if (d < 5.2 && relV > 18 && !(u.hitT > G.runTime - 1)) u.nearArmed = true;
    if (u.nearArmed && d > 10) {
      u.nearArmed = false;
      if (!(u.hitT > G.runTime - 1.5) && (u.nearCd || 0) < G.runTime) {
        u.nearCd = G.runTime + 3;
        addScore(SCORE.nearMiss); G.missions.bump("nearmiss"); G.stats.nearMisses = (G.stats.nearMisses || 0) + 1;
        G.hud.callout("NEAR MISS", "trick");
        audio.whoosh(u.x, u.z, 1);
      }
    }
    // ── jukes: a cop that was on you carried on when you turned ──
    if (!u.parked && d < 22 && sp > 12 && u.jukeYaw === undefined) {
      const closing = (u.vx * -dx + u.vz * -dz) / (d || 1) > 6;
      if (closing) { u.jukeYaw = velYaw; u.jukeT = G.runTime; }
    }
    if (u.jukeYaw !== undefined) {
      const turned = Math.abs(wrapAngle(velYaw - u.jukeYaw));
      const away = (u.vx * dx + u.vz * dz) / (d || 1) > 4;    // the cop is moving away from you
      if (d > 30 && turned > 0.9 && away && (u.jukeCd || 0) < G.runTime) {
        u.jukeCd = G.runTime + 8;
        addScore(SCORE.juke); G.missions.bump("jukes"); G.stats.jukes = (G.stats.jukes || 0) + 1;
        G.hud.callout("JUKED", "good", u.def.name.toUpperCase());
        u.jukeYaw = undefined;
      } else if (G.runTime - u.jukeT > 3.5 || d > 70) u.jukeYaw = undefined;
    }
  }
  sirens.sort((a, b) => a.d - b.d);
  G.copsNear = near;
  return { close, sirens, heliD, heli: heliD ? { d: heliD, x: heliX, z: heliZ } : null, touch };
}

function hurtUnit(u, n) {
  if (G.mp && (u.puppet || u.local)) { if (u.puppet) G.mp.hitUnit(u, n); return; }
  u.hp -= n;
  if (G.mp) u.lastHitBy = G.mp.myNid;
}

/* ── being hit ──────────────────────────────────────────────────────────── */
function spinOut(c, rate, t) {
  c.spinT = Math.max(c.spinT || 0, t);
  c.yawRate += rate;
  if (!(G.spunAt > G.runTime - 2)) { G.hud.callout("SPUN OUT", "bad"); G.spunAt = G.runTime; }
  audio.ok && audio.crash(0.5, c.x, c.z);
}
/* A cop driving into your flank: dead centre pins you, anywhere else
   turns you round. Head-on or from behind is just a knock. */
function sideHit(c, u, hitV) {
  const ufx = Math.sin(u.yaw), ufz = Math.cos(u.yaw), fx_ = Math.sin(c.yaw), fz = Math.cos(c.yaw);
  const usp = Math.hypot(u.vx, u.vz);
  // an interceptor that came for one thing does that thing when it connects
  if (u.goal && (u.lunging || u.rampRun || u.cut)) {
    const g = u.goal;
    u.goal = null; u.lunging = false; u.cut = null; u.mode = "chase";
    G.lastDanger = G.runTime;
    if (g === "block") { if (u.puppet) blockHit(c, u, hitV); else startShove(c, u, hitV); return; }
    if (usp < 5) return;
    if (g === "pin") {
      pinHit(c, u);
    } else {
      const ty = (u.x - c.x) * (u.vz / usp) - (u.z - c.z) * (u.vx / usp);
      spinOut(c, -Math.sign(ty || 1) * 6.5, 1.1);
    }
    return;
  }
  if (usp < 7) return;
  if (u.ram && usp > 9) {
    const ty = (u.x - c.x) * (u.vz / usp) - (u.z - c.z) * (u.vx / usp);
    const along = (u.x - c.x) * Math.sin(c.yaw) + (u.z - c.z) * Math.cos(c.yaw);
    if (Math.abs(along) < 0.9) pinHit(c, u); else spinOut(c, -Math.sign(ty || 1) * 6.5, 1.1);
    G.lastDanger = G.runTime;
    return;
  }
  const across = Math.abs((u.vx / usp) * fx_ + (u.vz / usp) * fz) < 0.55;       // coming in at an angle, not along
  const nose = { x: u.x + ufx * u.len * 0.5, z: u.z + ufz * u.len * 0.5 };
  const toNose = { x: nose.x - c.x, z: nose.z - c.z };
  const along = toNose.x * fx_ + toNose.z * fz;                                     // where on our car it landed
  const facing = ((c.x - u.x) * ufx + (c.z - u.z) * ufz) > 0;                       // we were in front of it: its nose hit us
  if (!across || !facing) return;
  if (Math.abs(along) < 0.75) {
    pinHit(c, u);
    G.lastDanger = G.runTime;
  } else {
    // torque about our centre from where it struck and which way it was going
    const ty = toNose.z * (u.vx / usp) - toNose.x * (u.vz / usp);
    spinOut(c, Math.max(-7, Math.min(7, ty * 2.4 + Math.sign(ty) * 2)), 1.0);
    G.lastDanger = G.runTime;
  }
}

/* Running into a blocker isn't a wall: the two cars go on together. The
   momentum is shared out by weight, then the cop rides on your nose,
   both sets of tyres scrubbing, until you've stopped together -- or you
   steer it off the side. A hard hit lifts you and can twist you round. */
function startShove(c, u, hitV) {
  // shared out from the speed you had going in (the contact impulse has
  // already been applied this step); its tyres are sideways and skidding,
  // so it doesn't soak up its full weight at once
  const mp = 1.4, mu = Math.min(6, Math.max(1, u.def.mass || 1)), me = mu * 0.55;
  const pv = G.preV || { vx: c.vx, vz: c.vz };
  c.vx = (mp * pv.vx + me * u.vx) / (mp + me); c.vz = (mp * pv.vz + me * u.vz) / (mp + me);
  const lx = Math.cos(c.yaw), lz = -Math.sin(c.yaw);
  const side = clamp((u.x - c.x) * lx + (u.z - c.z) * lz, -1.8, 1.8);
  G.shove = { u, t: 0, side, spin: (Math.random() - 0.5) * 1.4 - side * 0.35, scrape: 0, share: mu / (mp + mu), sp: Math.hypot(c.vx, c.vz) };
  u.shoved = true; u.recoil = 0;
  // square on, you push it straight; catch it off-centre and you swing round it
  if (hitV > 26 && Math.random() < 0.1 + Math.abs(side) / 1.8 * 0.7) spinOut(c, (side > 0 ? -1 : 1) * (3 + Math.random() * 2.5), 0.9);
  if (hitV > 22) { c.onGround = false; c.vy = Math.max(c.vy, Math.min(4.5, (hitV - 22) * 0.15 + 1.5)); }
  G.hud.callout("BLOCKED", "bad");
  cam.shake(Math.min(1, 0.4 + hitV / 60));
}
function blockHit(c, u, hitV) {
  const mp = 1.4, mu = Math.min(6, Math.max(1, u.def.mass || 1));
  const pv = G.preV || { vx: c.vx, vz: c.vz };
  c.vx = (mp * pv.vx + mu * u.vx) / (mp + mu); c.vz = (mp * pv.vz + mu * u.vz) / (mp + mu);
  if (hitV > 22) { c.onGround = false; c.vy = Math.max(c.vy, Math.min(4.5, (hitV - 22) * 0.15 + 1.5)); }
  G.hud.callout("BLOCKED", "bad");
  cam.shake(Math.min(1, 0.4 + hitV / 60));
}
function shoveStep(c, ctl, dt) {
  const S = G.shove;
  if (!S) return;
  const u = S.u;
  S.t += dt;
  let sp = Math.hypot(c.vx, c.vz);
  if (u.gone || u.wreck || S.t > 6 || sp < 1.5 || Math.abs(S.side) > 2.9 || G.stop || G.skills.boost) { endShove(); return; }
  // your engine is pushing two cars now: only your share of any speed it adds
  // (and its tyres are dragged sideways, so a push alone won't keep you rolling)
  if (sp > S.sp) { const k = (S.sp + (sp - S.sp) * (1 - S.share) * 0.45) / sp; c.vx *= k; c.vz *= k; sp *= k; }
  // both scrubbing off speed: its tyres dragged sideways, yours pushing it
  const ns = Math.max(0, sp - (8 + sp * 0.12) * dt);
  S.sp = ns;
  c.vx *= ns / sp; c.vz *= ns / sp;
  // steering works it off your nose, slowly
  S.side -= (ctl.steer || 0) * dt * 1.5;
  const dx = c.vx / (ns || 1), dz = c.vz / (ns || 1), lx = dz, lz = -dx;
  const gap = 2.3 + Math.max(0.9, u.rad || 1) + 0.3;
  const tx = c.x + dx * gap + lx * S.side, tz = c.z + dz * gap + lz * S.side;
  // shoved into a building: it stops dead, and so do you
  const ur = Math.max(0.9, u.rad || 1);
  for (const b of city.walls(tx, tz, ur * 0.8, shoveWalls)) if (b.h > (u.y || 0) + 0.5) {
    const hv = ns;
    c.vx *= 0.12; c.vz *= 0.12;
    audio.crash(Math.min(1.3, hv / 20 + 0.3), tx, tz); fx.spark(c.x + dx * 2.3, 0.8, c.z + dz * 2.3, 10 + hv);
    cam.shake(Math.min(0.9, hv / 30 + 0.2));
    if (hv > 8) G.damage(Math.min(10, hv * 0.4), "crash");
    endShove(); return;
  }
  const k = Math.min(1, dt * 12);
  u.x += (tx - u.x) * k; u.z += (tz - u.z) * k;
  u.vx = c.vx; u.vz = c.vz;
  u.yaw += S.spin * dt;
  // metal on metal, sparks off the join
  if (Math.random() < dt * 30) fx.spark(c.x + dx * 2.3, 0.6, c.z + dz * 2.3, 2);
  if ((S.scrape -= dt) <= 0 && ns > 6) { S.scrape = 0.32; audio.crash(0.22, c.x, c.z); }
}
const shoveWalls = [];
function endShove() { const u = G.shove.u; u.shoved = false; u.recoil = 0.8; G.shove = null; }

/* Dead-centre hit. You're only held there if something is behind you to be
   held against -- a wall, another cop. In the open it's a hard slam that
   kills your speed and shoves you sideways, and you can drive straight off. */
function pinHit(c, u) {
  let nx = c.x - u.x, nz = c.z - u.z;
  const n = Math.hypot(nx, nz) || 1; nx /= n; nz /= n;
  const bx = c.x + nx * 2.6, bz = c.z + nz * 2.6;
  let backed = city.walls(bx, bz, 1.1).length > 0;
  if (!backed) for (const o of G.police.units)
    if (o !== u && !o.gone && !o.wreck && !AIR_ROLES.has(o.role) && Math.hypot(o.x - bx, o.z - bz) < 2.6) { backed = true; break; }
  cam.shake(0.6);
  if (backed) {
    c.pinT = 1.6; c.vx *= 0.4; c.vz *= 0.4;
    G.hud.callout("PINNED", "bad");
  } else {
    c.vx = c.vx * 0.45 + nx * 5; c.vz = c.vz * 0.45 + nz * 5;
    G.hud.callout("SLAMMED", "bad");
  }
}

/* An aircraft dashing in to intercept: did it connect? Two spheres along
   the car against one at the aircraft's body. */
function airContact(c, u) {
  const fx_ = Math.sin(c.yaw), fz = Math.cos(c.yaw);
  const by = (u.y || 0) + (u.hgt || 1.6) * 0.5, ur = Math.min(2.2, u.rad || 1);
  let hit = false;
  for (const a of [1.2, -1.2]) if (Math.hypot(c.x + fx_ * a - u.x, c.y + 0.6 - by, c.z + fz * a - u.z) < 1.1 + ur) hit = true;
  if (!hit) return;
  const D = u.dash;
  D.hit = true;
  u.hitT = G.runTime;
  const mx = (c.x + u.x) / 2, mz = (c.z + u.z) / 2;
  fx.spark(mx, c.y + 0.8, mz, 26);
  audio.crash(1.2, mx, mz);
  cam.shake(0.8);
  if (G.skills.boost) {
    // Surging through it: it comes off worse (your takedown), you still spin
    D.boom = 0.1;
    spinOut(c, (Math.random() < 0.5 ? -1 : 1) * 5, 0.9);
    G.damage(10, "crash");
    return;
  }
  G.damage(10, "crash");
  G.lastDanger = G.runTime;
  // a real collision with something heavy and fast: momentum swapped along
  // the line between them, both bounce
  {
    // it's hanging in the air, not planted on tyres: it gets knocked about as much as you do
    const mp = 1.4, mu = Math.min(1.8, Math.max(0.8, (u.def.mass || 3) * 0.45));
    let nx = c.x - u.x, ny = c.y + 0.6 - by, nz = c.z - u.z;
    const nn = Math.hypot(nx, ny, nz) || 1; nx /= nn; ny /= nn; nz /= nn;
    const rv = (c.vx - u.vx) * nx + (c.vy - (u.vy || 0)) * ny + (c.vz - u.vz) * nz;
    if (rv < 0) {
      const j = -(1 + 0.2) * rv / (1 / mp + 1 / mu);
      c.vx += nx * j / mp; c.vy += ny * j / mp; c.vz += nz * j / mp;
      u.vx -= nx * j / mu; u.vy = (u.vy || 0) - ny * j / mu + 3; u.vz -= nz * j / mu;
    }
  }
  if (D.goal === "pin") {
    // driven down onto the road and held there
    c.vy = Math.min(c.vy, -16);
    pinHit(c, u);
  } else if (D.goal === "spin") {
    const ty = (u.x - c.x) * (u.vz) - (u.z - c.z) * (u.vx);
    spinOut(c, Math.sign(ty || 1) * 6.5, 1.1);
  } else {
    // flew into the thing hanging in the air ahead: thrown back off it, twisting
    spinOut(c, (Math.random() < 0.5 ? -1 : 1) * (2 + Math.random() * 2), 0.7);
    G.hud.callout("BLOCKED", "bad");
  }
  // an aircraft that hits a car never flies away from it: the impact lands
  // first (above), it bounces off, then blows up a beat later, still
  // tumbling -- not your takedown
  D.boom = 0.14; u.crashed = true;
  u.roll = (Math.random() - 0.5) * 6; u.pitchV = (Math.random() - 0.5) * 4; u.tumble = { x: 0, z: 0 };
}

/* ── time skills ─────────────────────────────────────────────────────────── */
function useSkill(kind) {
  if (G.mode !== "play" || G.stop) return;
  const tile = $(kind + "Tile");
  if (!G.skills.canUse(kind)) { audio.ui("denied"); tile.classList.remove("deny"); void tile.offsetWidth; tile.classList.add("deny"); return; }
  const res = kind === "warp" ? G.skills.warpTo(G.car, G.ctl, city) : G.skills.rewindTo(G.car);
  if (!res) return;
  const pink = kind === "rewind";
  if (pink && G.runTime - G.lastDanger < 1.6) G.missions.bump("rewind");
  if (!pink) phaseThrough([{ x: G.car.x, z: G.car.z }, ...res.path]);
  G.stop = pink && !G.mp ? { kind, t: 0, len: 0.22 + SKILLS.freeze + 0.16, hit: 0.22, res, landed: false, from: copyCar(G.car) }
               : { kind, t: 0, len: 0.5, hit: 0, res, landed: false, from: copyCar(G.car), instant: true };
  fx.mirage(pink ? res.path : [{ x: G.car.x, y: G.car.y, z: G.car.z, yaw: G.car.yaw }, ...res.path], pink);
  audio.timeStop(pink, SKILLS.freeze, !pink || !!G.mp);
  tile.classList.remove("fire"); void tile.offsetWidth; tile.classList.add("fire");
  G.stats[kind] = (G.stats[kind] || 0) + 1;
}
function phaseThrough(path) {
  let n = 0;
  for (const u of G.police.units) {
    if (u.gone || u.wreck || AIR_ROLES.has(u.role) || u.def.hp >= 5000) continue;
    for (let k = 0; k < path.length - 1; k++) {
      const a = path[k], b = path[k + 1], dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((u.x - a.x) * dx + (u.z - a.z) * dz) / L2));
      if (Math.hypot(a.x + dx * t - u.x, a.z + dz * t - u.z) < u.rad + 1.1) { hurtUnit(u, 1e6); n++; break; }
    }
  }
  if (n) G.hud.callout(n > 1 ? "PHASED THROUGH x" + n : "PHASED THROUGH", "good");
}
/* Health travels with you. Rewind hands back the hull you had a second
   ago (never less than now -- a rewind is a rescue, not a penalty), and
   that undoes a stall if you weren't stalled then. Warp lands you where
   your repairs will be in a second. */
function timeShiftHealth(res) {
  const was = G.hp;
  if (res.life) {
    const L = res.life;
    if (L.hp > G.hp) { G.hp = L.hp; G.stalled = L.stalled > 0 ? L.stalled : 0; G.recovering = L.recovering; }
  } else if (res.ahead) {
    let t = res.ahead;
    if (G.stalled > 0) {
      const s = Math.min(t, G.stalled); G.stalled -= s; t -= s;
      if (G.stalled <= 0) { G.stalled = 0; G.hp = G.mp ? G.maxHp * 0.5 : 20; G.recovering = true; G.hud.callout("ENGINE BACK", "good"); }
    }
    if (G.recovering && t > 0) { G.hp = Math.min(G.maxHp, G.hp + t * 4); if (G.hp >= G.maxHp) G.recovering = false; }
  }
  if (G.hp > was + 0.5) G.hud.callout("+" + Math.round(G.hp - was) + " HULL", "good");
}
/* World time scale during a stop: ease down into the hit, hang, ease out. */
function stopScale(st) {
  if (st.instant) return 1;
  if (st.t < st.hit) return 1 - smooth(0, st.hit, st.t);
  if (st.t < st.hit + SKILLS.freeze) return 0;
  return smooth(st.hit + SKILLS.freeze, st.len, st.t);
}

/* ── fixed step ──────────────────────────────────────────────────────────── */
function step(dt) {
  if (G.mp && G.mp.game) return G.mp.step(dt);
  racerStep(dt);
}
function racerStep(dt) {
  const c = G.car;
  let ts = 1;
  if (G.stop) {
    const st = G.stop;
    st.t += dt;
    if (!st.landed && st.t >= st.hit) {
      st.landed = true;
      const ox = c.x, oy = c.y, oz = c.z;
      Object.assign(c, st.res.state);
      cam.teleport(ox - c.x, oy - c.y, oz - c.z);
      timeShiftHealth(st.res);
      c.lastImpact = 0;
      const pink = st.kind === "rewind";
      fx.shockwave(c.x, c.y, c.z, pink);
      fx.shockwave(st.from.x, st.from.y, st.from.z, pink);
      G.flash = 0.35; post.U.uFlashCol.value.set(pink ? 1 : 0.4, pink ? 0.4 : 0.9, 1);
      cam.shake(0.35);
      G.skills.hist.length = 0;
      city.update(c.x, c.z);
    }
    ts = stopScale(st);
    if (st.t >= st.len) G.stop = null;
  }
  // the beat of a ramp jump: time sags, then catches up
  if (G.slowmo) { G.slowmo.t += dt; if (G.slowmo.t > 0.8) G.slowmo = null; }
  if (G.mode === "dying") ts = 0.25;
  const wdt = dt * ts;
  const raw = G.auto ? G.auto(c) : { steer: input.steer, throttle: input.throttle, brake: input.brake, boost: input.boost, rocket: input.rocket };
  if (G.mode === "dying" || G.stalled > 0) raw.throttle = 0, raw.boost = false, raw.rocket = false, raw.brake = 0.5;
  if (G.mp) G.mp.modControls(raw, wdt);
  const dead = G.mode === "dying" || G.stalled > 0;
  const ctl = G.ctl = wdt > 0 ? G.skills.step(wdt, raw) : Object.assign(G.ctl, { steer: raw.steer, throttle: raw.throttle, brake: raw.brake });
  ctl.noReverse = dead;
  const cdt = wdt * (G.skills.boost ? SKILLS.shiftCopTime : 1);
  U.time.value += wdt; U.copTime.value += cdt;
  if (wdt <= 0) return;

  const prevGround = c.onGround, wasRamp = !!city.rampAt(c.x, c.z), prevAir = c.air;
  const hit = stepCar(c, ctl, wdt, city);
  G.preV = { vx: c.vx, vz: c.vz };
  shoveStep(c, ctl, wdt);
  G.skills.record(c, wdt, { hp: G.hp, stalled: G.stalled, recovering: G.recovering });
  if (hit > 12) { G.damage((hit - 12) * 1.1, "crash"); audio.crash(Math.min(1.2, hit / 30), c.x, c.z); fx.spark(c.x, 0.8, c.z, 8 + hit * 0.5); cam.shake(Math.min(0.8, hit / 35)); }
  else if (hit > 4) { audio.crash(hit / 40, c.x, c.z); fx.spark(c.x, 0.6, c.z, 4); }
  // ramps and air
  if (c.rampLaunch) {
    G.missions.bump("ramps"); addScore(150); G.hud.callout("RAMP", "trick"); G.stats.ramps = (G.stats.ramps || 0) + 1;
    G.slowmo = { t: 0 }; cam.shake(0.25); audio.whoosh(c.x, c.z, 1.2);
  }
  if (!prevGround && c.onGround && prevAir > 0.5) {
    G.missions.bump("air", prevAir); addScore(SCORE.airPerSec * prevAir);
    c.lastLand = Math.min(1.4, c.lastImpact / 10);
    if (prevAir > 1.4) G.hud.callout(`AIR ${prevAir.toFixed(1)}s`, "trick");
    fx.spark(c.x, 0.1, c.z, Math.min(20, c.lastImpact * 1.5));
    cam.shake(Math.min(0.6, c.lastImpact / 30));
  }
  const sp = Math.hypot(c.vx, c.vz);
  // drifting
  if (c.onGround && c.drift > 0.45 && sp > 12) {
    G.missions.bump("drift", sp * wdt);
    addScore(SCORE.drift * sp * wdt);
    G.stats.drift = (G.stats.drift || 0) + sp * wdt;
  }
  G.missions.bump("speed", sp * 3.6, true);
  if (G.mode === "play") { G.distance += sp * wdt; addScore(SCORE.perMetre * sp * wdt * 0.04); G.runTime += wdt; }

  // tyre marks and smoke
  if (c.onGround && (c.drift > 0.3 || (ctl.brake && sp > 10) || (ctl.throttle && sp < 9 && sp > 1))) {
    const fx_ = Math.sin(c.yaw), fz = Math.cos(c.yaw), lx = Math.cos(c.yaw), lz = -Math.sin(c.yaw);
    const str = Math.max(c.drift, ctl.brake ? 0.6 : 0.4);
    for (const s of [-1, 1]) {
      const wx = c.x - fx_ * 1.3 + lx * s * 0.78, wz = c.z - fz * 1.3 + lz * s * 0.78;
      fx.skids.mark(s > 0 ? 0 : 1, wx, wz, c.y, str);
      fx.tyreSmoke(wx, c.y, wz, c.vx, c.vz, str * 0.5);
    }
  } else { fx.skids.mark(0, 0, 0, 0, -1); fx.skids.mark(1, 0, 0, 0, -1); }

  // the pursuit
  if (!G.mp) G.police.update(wdt, cdt, c, G.stars);
  const cc = copContacts(c);
  G.contacts = cc;
  propCollisions(c);
  if (G.mode === "play") { unstick(c, ctl, wdt, sp); G.missions.tick(wdt); }
  if (sp > 18) {
    const hd = Math.atan2(c.vx, c.vz);
    if (G.headRef === undefined || Math.abs(wrapAngle(hd - G.headRef)) > 0.45) { G.headRef = hd; G.straightT = 0; G.rbAsked = false; }
    else G.straightT = (G.straightT || 0) + wdt;
  } else G.straightT = Math.max(0, (G.straightT || 0) - wdt * 2);
  // weaving -- left, right, left at every junction -- is just as easy to
  // read: over the last eight seconds it still heads one way (a diagonal)
  G.trailT = (G.trailT || 0) + wdt;
  if (G.trailT >= 0.5) {
    G.trailT = 0;
    const T = G.trail = G.trail || [];
    T.push({ x: c.x, z: c.z });
    if (T.length > 17) T.shift();
    let path = 0; for (let k = 1; k < T.length; k++) path += Math.hypot(T[k].x - T[k - 1].x, T[k].z - T[k - 1].z);
    const nx = T[T.length - 1].x - T[0].x, nz = T[T.length - 1].z - T[0].z, net = Math.hypot(nx, nz), secs = (T.length - 1) * 0.5;
    G.weave = T.length >= 13 && path > 180 && net / path > 0.58 && (G.straightT || 0) < 5 ? { dx: nx / net, dz: nz / net, v: net / secs } : null;
  }
  if (G.mode !== "play" || sp < 10) G.weave = null;
  G.predictable = (G.straightT || 0) > 5 || !!G.weave;
  if ((G.straightT || 0) > 9 && !G.rbAsked && G.stars >= 2) { G.wantRoadblock = true; G.rbAsked = true; G.rbAt = G.straightT; }
  if (G.rbAsked && (G.straightT || 0) > (G.rbAt || 0) + 12) { G.wantRoadblock = true; G.rbAt = G.straightT; }

  if (G.mode === "play") {
    // heat: being chased warms things up
    // just being chased only creeps the heat up; missions are what raise it
    if (!G.mp) addHeat(wdt * (0.25 + G.stars * 0.012) * (1 + Math.min(1, G.copsNear / 3) * 0.3));
    const onRoof = c.onGround && c.y > 2.6 && !city.rampAt(c.x, c.z);
    if (onRoof) { G.roofT = (G.roofT || 0) + wdt; G.offRoofT = 0; } else { G.offRoofT = (G.offRoofT || 0) + wdt; if (G.offRoofT > 1) G.roofT = 0; }
    if (!G.camping && G.roofT > 3) { G.camping = true; G.hud.callout("AIR SUPPORT CALLED IN", "warn"); }
    if (G.camping && G.offRoofT > 4) { G.camping = false; G.hud.callout("AIR SUPPORT PULLING BACK", "warn"); G.police.airRetreat(); }
    // busted: four seconds touching a cop car
    if (cc.touch && !(G.bustImmune > 0)) { G.bust += wdt / 4; G.lastDanger = G.runTime; }
    else G.bust = Math.max(0, G.bust - wdt * 0.5);
    if (G.bust >= 1) { if (G.mp) G.mp.busted([...G.touchers]); else die("BUSTED"); }
    // stalled engine, then a slow limp back to full
    if (G.stalled > 0) {
      G.stalled -= wdt;
      if (Math.random() < wdt * 12) fx.smokePuff(c.x, c.y + 1.0, c.z, 1, { c: 0.06, a: 0.55, s0: 0.8, s1: 3.5, life: 2, vy: 2.4 });
      if (Math.random() < wdt * 6) fx.glow.add({ x: c.x + (Math.random() - 0.5), y: c.y + 0.9, z: c.z + 1 + (Math.random() - 0.5), vx: 0, vy: 2, vz: 0, life: 0.4, s0: 0.8, s1: 0.2, r: 4, g: 1.5, b: 0.3, a: 1, shape: 3 });
      if (G.stalled <= 0) {
        // multiplayer: back on half a hull, and until it's repaired, destroyed again means caught
        G.hp = G.mp ? G.maxHp * 0.5 : 20; G.recovering = true;
        G.hud.callout("ENGINE BACK", "good", G.mp ? "HALF HULL · WRECKED AGAIN = CAUGHT" : "");
      }
    } else if (G.recovering) {
      G.hp = Math.min(G.maxHp, G.hp + wdt * 4);
      if (G.hp >= G.maxHp) G.recovering = false;
    }
  }
  G.sprays = G.sprays.filter(s => (s.t -= wdt) > 0);
  if (G.mode === "play" && !(G.stalled > 0) && G.hp < 40) {
    const hx = c.x + Math.sin(c.yaw) * 1.4, hz = c.z + Math.cos(c.yaw) * 1.4, bad = G.hp < 20;
    if (Math.random() < wdt * (bad ? 14 : 6)) fx.smokePuff(hx, c.y + 0.9, hz, 1, { c: bad ? 0.07 : 0.32, a: bad ? 0.5 : 0.28, s0: 0.4, s1: 2.6, life: 1.4, vy: 1.8, vx: -c.vx * 0.3, vz: -c.vz * 0.3 });
    if (bad && Math.random() < wdt * 3) fx.spark(hx, c.y + 0.7, hz, 3);
  }
  if (!G.mp) tips(wdt);
}

/* ── first-run tips: one control at a time, timed to the run ──────────────── */
const TIPS = [
  [2, "Steer hard at speed and the car <b>drifts on its own</b>"],
  [14, "<kbd>Q</kbd> Time Warp: jump one second ahead"],
  [30, "<kbd>E</kbd> Rewind: back one second when it goes wrong"],
  [46, "Hold <kbd>SHIFT</kbd> to Surge: faster car, slower cops"],
  [62, "Hold <kbd>SPACE</kbd> for the rocket, steer in the air"],
  [78, "Four seconds touching a cop car and you're <b>busted</b>"]
];
let tipK = 0, tipT = 0;
function tips(dt) {
  if (Prefs.get("tipsRuns", 0) > 2 || G.mode !== "play") return;
  const el = $("tip");
  if (tipT > 0) { tipT -= dt; if (tipT <= 0) el.classList.remove("show"); }
  if (tipK < TIPS.length && G.runTime >= TIPS[tipK][0]) { el.innerHTML = TIPS[tipK][1]; el.classList.add("show"); tipT = 5; tipK++; }
}

/* ── per-frame ───────────────────────────────────────────────────────────── */
const _blk = [];
function camBlockers(c) {
  _blk.length = 0;
  for (const u of G.police.units) {
    if (u.gone || u.local || u === G.camTarget || AIR_ROLES.has(u.role) || Math.abs(u.x - c.x) > 16 || Math.abs(u.z - c.z) > 16) continue;
    _blk.push({ x: u.x, z: u.z, r: u.len * 0.5, h: (u.y || 0) + (u.hgt || 1.6) });
  }
  return _blk;
}
let acc = 0, last = performance.now();
const FIXED = 1 / 60;
const v3 = new THREE.Vector3();
let perfT = 0, perfN = 0, perfSum = 0, slowWin = 0, fastWin = 0;
/* Cheapest losses first: resolution a touch, bloom depth and rain, then
   more resolution, then draw distance, then resolution again. */
const LADDER = [
  { scale: 1.0, bloom: 5, rain: 1, radius: 3 },
  { scale: 0.85, bloom: 5, rain: 1, radius: 3 },
  { scale: 0.85, bloom: 3, rain: 0.5, radius: 3 },
  { scale: 0.72, bloom: 3, rain: 0.5, radius: 3 },
  { scale: 0.72, bloom: 3, rain: 0.4, radius: 2 },
  { scale: 0.6, bloom: 3, rain: 0.3, radius: 2 },
  { scale: 0.5, bloom: 2, rain: 0.25, radius: 2 }
];
const rainCount = rain.geometry.attributes.position.count;
let gfx = quality === "high" ? 0 : quality === "medium" ? 2 : 4;
function setGfx(level) {
  gfx = level;
  const L = LADDER[level];
  post.maxScale = 1.0;
  post.setScale(L.scale);
  post.setBloomLevels(L.bloom);
  rain.geometry.setDrawRange(0, Math.floor(rainCount * L.rain / 2) * 2);
  if (city.loadRadius !== L.radius) { city.loadRadius = L.radius; city.center = null; }
  scene.fog.density = fogFor(L.radius);
}
setGfx(gfx);
G.setGfx = setGfx;
let menuAng = 0;

function frame(dtReal) {
  input.poll();
  if (input.mute) { const m = audio.toggleMute(); G.hud.callout(m ? "SOUND OFF" : "SOUND ON", "trick"); }
  if (G.mp) G.mp.frameInput(input);
  if (input.pause) { if (G.mp && G.mp.game) G.mp.toggleMenu(); else if (G.mode === "play") pause(true); else if (G.mode === "pause") pause(false); }
  if (G.mode === "play" && (!G.mp || G.mp.racerFree())) { if (input.warp) useSkill("warp"); if (input.rewind) useSkill("rewind"); }

  const live = G.mode === "play" || G.mode === "dying";
  if (live) {
    acc += Math.min(dtReal, 0.1);
    let n = 0;
    while (acc >= FIXED && n < 5) { step(FIXED); acc -= FIXED; n++; }
    if (n === 5) acc = 0;
  }
  if (G.mp) G.mp.frame(dtReal);
  const c = G.car;
  const ts = G.stop ? stopScale(G.stop) : G.mode === "dying" ? 0.25 : live ? 1 : 0;

  if (G.mode === "count") {
    G.countT -= dtReal;
    const n = Math.ceil(G.countT);
    if (n !== G.lastCount && n > 0) { G.lastCount = n; const el = $("countN"); el.textContent = n; el.classList.remove("tick"); void el.offsetWidth; el.classList.add("tick"); audio.ui("count"); }
    if (G.countT <= 0) { $("count").classList.remove("show"); audio.ui("go"); setMode("play"); G.hud.callout("GO", "good"); acc = 0; }
  }
  if (G.mode === "dying") { G.deathT += dtReal; if (G.deathT > 1.9) showDeath(); }

  // world dressing
  // the city streams in round what you're looking at (a gunship's aim point is
  // well away from the aircraft)
  const focus = G.focus || c;
  // (a spotter feed open far away: build round what it's watching as well,
  // and lay ground under it)
  const far = G.focusFar;
  city.update(focus.x, focus.z, far);
  city.follow(focus.x, focus.z, far);
  const L = G.police.lightsFor(c);
  // headlights on the road: from the front of whatever I'm driving, fading
  // out as it leaves the ground (nothing at all from an aircraft)
  const hl = (G.mp && G.mp.game && G.mp.headlight()) || { x: c.x, z: c.z, yaw: c.yaw, w: clamp(1 - Math.max(0, (c.y || 0) - city.surfaceAt(c.x, c.z, (c.y || 0) + 0.5)) / 6, 0, 1) };
  city.setLights(hl, L.lit.map(u => ({ x: u.x, z: u.z, phase: u.phase })), L.spots);
  drawBeams(L.spots);
  city.lampsNear(focus.x, focus.z, nearLamps);
  lampLights.forEach((l, k) => { const n = nearLamps[k]; if (n) { l.position.set(n.x, 7.7, n.z); l.intensity = 70; } else l.intensity = 0; });
  carFill.position.set(c.x, c.y + 6, c.z);
  copLights.forEach((l, k) => {
    const u = L.lit[k];
    if (!u) { l.intensity = 0; return; }
    const t = U.copTime.value + u.phase * 7.31;
    const on = s => (s < 0.12 || (s > 0.22 && s < 0.34)) ? 1 : 0;
    const r = on((t * 1.6) % 1), b = on((t * 1.6 + 0.5) % 1);
    l.color.setRGB(r ? 1 : 0.1, 0.08, b ? 1 : 0.1);
    // sits above the light bar, so it washes the road and the player, not its own flanks
    // placed out toward the player: it colours you and the road, and never burns out the cop itself
    const dx = c.x - u.x, dz = c.z - u.z, d = Math.hypot(dx, dz) || 1, tk = Math.min(0.6, 4.5 / d);
    l.intensity = (r || b) ? 16 : 1;
    l.position.set(u.x + dx * tk, 2.2, u.z + dz * tk);
  });
  for (const s of G.sprays) fx.spray(s.x, s.z, Math.min(1, s.t));

  // car, camera, effects
  view.sync(c, dtReal * Math.max(ts, 0.05), { lightsUp: G.mode !== "boot" });
  let camera;
  if (G.camHook && G.camHook(cam.cam, dtReal)) {
    camera = cam.cam;
  } else if (G.mode === "menu") {
    menuAng += dtReal * 0.12;
    const r = 7.2;
    cam.cam.position.set(c.x + Math.sin(menuAng) * r, c.y + 1.5, c.z + Math.cos(menuAng) * r);
    cam.cam.fov = 40; cam.cam.updateProjectionMatrix();
    v3.set(c.x, c.y + 0.7, c.z);
    cam.cam.lookAt(v3);
    cam.cam.rotateY(0.16);          // the car sits right of centre, the title on the left
    camera = cam.cam;
  } else if (G.cine && (G.mode === "dying" || G.mode === "dead")) {
    const k = G.cine; k.t += dtReal; k.ang += dtReal * 0.35;
    const r = 8 - Math.min(1.5, k.t * 0.8), h = 1.4 + Math.min(1.4, k.t * 0.9);
    cam.cam.position.set(c.x + Math.sin(k.ang) * r, c.y + h, c.z + Math.cos(k.ang) * r);
    cam.cam.fov = 48 - Math.min(8, k.t * 5); cam.cam.updateProjectionMatrix();
    v3.set(c.x, c.y + 0.8, c.z); cam.cam.lookAt(v3);
    cam.cam.rotateZ(0.06 * Math.sin(k.t * 0.7));
    camera = cam.cam;
  } else {
    camera = cam.update(c, dtReal * Math.max(ts, 0.08), { city, realDt: dtReal, blockers: camBlockers(c), boost: G.skills.boost, warpKick: (G.stop ? Math.sin(Math.min(1, G.stop.t / G.stop.len) * Math.PI) : 0) + (G.slowmo ? 0.45 * (1 - G.slowmo.t / 0.8) : 0), back: input.back, ...(G.camOpts || {}) });
  }
  fx.update(dtReal * Math.max(ts, G.cine ? 0.35 : 0), camera, c, c.spool, dtReal);
  fx.surgeTrail(c, G.skills.boost && ts > 0, dtReal * Math.max(ts, 0.05));
  // speed lines: thin streaks rushing past once you are really moving
  const spd = Math.hypot(c.vx, c.vz);
  if (live && ts > 0.5 && spd > 38) {
    const k = Math.min(1, (spd - 38) / 30) + (G.skills.boost ? 0.6 : 0);
    const dx = c.vx / spd, dz = c.vz / spd;
    for (let i = 0; i < k * 5; i++) {
      const ahead = 6 + Math.random() * 26, side = (Math.random() < 0.5 ? -1 : 1) * (2.5 + Math.random() * 6), up = 0.4 + Math.random() * 5;
      const px = camera.position.x + dx * ahead + dz * side, pz = camera.position.z + dz * ahead - dx * side, py = c.y + up;
      const len = spd * 0.06;
      fx.rib.add([{ x: px, y: py, z: pz }, { x: px - dx * len, y: py, z: pz - dz * len }], 0.05, 1.4, 1.5, 1.7, 0.5 * Math.min(1, k), 0.1);
    }
  }
  post.U.uSurge.value = damp(post.U.uSurge.value, G.skills.boost ? 1 : 0, 5, dtReal);
  if (G.skills.boost && ts > 0) {
    G.afterT = (G.afterT || 0) + dtReal;
    if (G.afterT > 0.07) { G.afterT = 0; fx.afterimage(c); }
    fx.spores(camera.position, dtReal * 40);
    G.boostFx = (G.boostFx || 0) + dtReal;
    if (G.boostFx > 0.06) { G.boostFx = 0; fx.lightning(c, U.time.value, 1); if (audio.ok && Math.random() < 0.25) audio.crackle(0.08); }
  }
  sky.position.copy(camera.position);
  // rain hangs in the air during Surge and stopped time
  const rainRate = G.skills.boost ? 0.12 : G.stop ? 0.3 : 1;
  rain.material.uniforms.uRate.value += (rainRate - rain.material.uniforms.uRate.value) * Math.min(1, dtReal * 8);
  rain.material.uniforms.uTime.value += dtReal * rain.material.uniforms.uRate.value;
  rain.material.uniforms.uCam.value.copy(camera.position);
  rain.material.uniforms.uVel.value.set(c.vx, c.vy, c.vz);

  // post
  const sp = Math.hypot(c.vx, c.vz);
  const PU = post.U;
  PU.uTime.value += dtReal;
  PU.uRadial.value = live ? Math.max(0, (sp - 30) / 40) + (G.skills.boost ? 0.35 : 0) : 0;
  PU.uBoost.value = damp(PU.uBoost.value, G.skills.boost ? 1 : 0, 6, dtReal);
  G.dmgFlash = damp(G.dmgFlash, 0, 3, dtReal);
  PU.uDamage.value = Math.max(G.dmgFlash, G.mode === "play" ? clamp(1 - G.hp / (G.maxHp * 0.35), 0, 1) * 0.45 : 0, G.bust * 0.5);
  G.flash = damp(G.flash, 0, 7, dtReal);
  PU.uFlash.value = G.flash;
  if (G.stop) {
    v3.set(c.x, c.y + 0.6, c.z).project(camera);
    PU.uStop.value.set(v3.x * 0.5 + 0.5, v3.y * 0.5 + 0.5, G.stop.t / G.stop.len, G.stop.kind === "rewind" ? 2 : 1);
  } else PU.uStop.value.w = 0;
  PU.uCountdown.value = G.mode === "count" ? clamp(G.countT / 3, 0, 1) * 0.8 : G.mode === "pause" ? 1 : G.mode === "dead" ? 0.8 : G.mode === "menu" ? 0.2 : 0;
  post.render(scene, camera);

  // sound
  if (audio.ok) {
    audio.listener = { x: camera.position.x, z: camera.position.z, yaw: Math.atan2(c.x - camera.position.x, c.z - camera.position.z), vx: c.vx, vz: c.vz };
    const cc = G.contacts || { sirens: [], heliD: 0 };
    if (live) audio.update(dtReal, { speed: sp, throttle: G.ctl.throttle, drift: c.drift, onGround: c.onGround, boost: G.skills.boost, rocket: c.spool, vy: c.vy, engineOff: !!G.engineOff },
      { sirens: G.mode === "play" ? cc.sirens : [], heli: cc.heli, gunship: G.police.units.find(u => u.role === "gunship" && !u.gone && !u.wreck), rain: rain.material.uniforms.uRate.value,
        jets: G.police.units.filter(u => u.role === "jet" && !u.gone && !u.wreck).map(u => ({ id: u.id, x: u.x, y: u.y, z: u.z, vx: u.vx, vy: u.vy || 0, vz: u.vz })) });
    const lvl = clamp(0.12 + G.copsNear * 0.07 + G.stars / 28 + (G.skills.boost ? 0.15 : 0), 0, 1);
    music.update(dtReal, lvl, !!G.stop && stopScale(G.stop) < 0.2, G.mode === "menu" || G.mode === "dead");
  }

  if (G.mode === "play" || G.mode === "count" || G.mode === "dying" || G.mode === "pause") G.hud.update(dtReal);

  // autosave
  if (G.mode === "play") { G.saveT += dtReal; if (G.saveT > 2) { G.saveT = 0; saveNow(); } }

  // adaptive graphics: step down only as far as this machine needs, and
  // climb back up whenever there is headroom
  perfT += dtReal; perfN++; perfSum += dtReal;
  if (perfT > 1.5) {
    const avg = perfSum / perfN;
    if (avg > 0.021) { slowWin++; fastWin = 0; } else if (avg < 0.0135) { fastWin++; slowWin = 0; } else { slowWin = 0; fastWin = 0; }
    if (slowWin >= 2 && gfx < LADDER.length - 1) { setGfx(gfx + 1); slowWin = 0; }
    if (fastWin >= 4 && gfx > 0) { setGfx(gfx - 1); fastWin = 0; }
    perfT = 0; perfN = 0; perfSum = 0;
  }
}
function loop(t) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, (t - last) / 1000); last = t;
  frame(dt);
}

/* ── screens ─────────────────────────────────────────────────────────────── */
const SCREENS = ["titleScreen", "pauseScreen", "deadScreen", "boardScreen", "settingsScreen", "loadingScreen",
  "playScreen", "mpScreen", "mpCreateScreen", "mpBrowseScreen", "mpLobbyScreen", "vehScreen", "mpMenu", "mpResults"];
let screenBack = null;
function showScreen(id, back) {
  for (const s of SCREENS) $(s).classList.toggle("show", s === id);
  if (back !== undefined) screenBack = back;
}
function refreshTitle() {
  const save = RunSave.read();
  $("btnContinue").hidden = !save;
  $("btnPlay").querySelector("span").textContent = save ? "NEW RUN" : "PLAY";
  $("btnPlay").classList.toggle("primary", !save);
  $("continueInfo").innerHTML = save
    ? `${save.stars} STAR${save.stars === 1 ? "" : "S"} &nbsp;/&nbsp; ${fmtInt(save.score)} &nbsp;/&nbsp; ${Math.floor(save.runTime / 60)}:${String(Math.floor(save.runTime % 60)).padStart(2, "0")}` : "";
  const best = Prefs.get("best", 0);
  $("bestLine").textContent = best ? `PERSONAL BEST  ${fmtInt(best)}` : "";
}
function toMenu() {
  setMode("menu");
  G.cine = null; document.body.classList.remove("arrest");
  G.police.clear();
  fx.skids.clear();
  G.stop = null;
  audio.silence();
  G.car = newCarState(0, 30, 0.25);
  city.update(G.car.x, G.car.z);
  refreshTitle();
  showScreen("titleScreen");
}
function showDeath() {
  if (G.mode === "dead") return;
  setMode("dead");
  audio.silence();
  const best = Prefs.get("best", 0), isBest = G.score > best;
  if (isBest) Prefs.set("best", Math.round(G.score));
  $("deadKind").textContent = G.deathKind;
  $("deadKind").className = G.deathKind === "BUSTED" ? "busted" : "wrecked";
  $("deadScore").textContent = fmtInt(G.score);
  $("deadBest").textContent = isBest ? "NEW PERSONAL BEST" : best ? `BEST ${fmtInt(best)}` : "";
  const tiers = slotTiers(G.stars), row = $("deadStars");
  row.innerHTML = "";
  for (let i = 0; i < 5; i++) { row.insertAdjacentHTML("beforeend", starSVG()); paintStar(row.lastElementChild, tiers[i]); }
  const t = Math.floor(G.runTime), S = G.stats;
  const stat = (k, v) => `<div><span>${k}</span><b>${v}</b></div>`;
  $("deadStats").innerHTML = [
    stat("STARS", G.stars), stat("TIME", `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`), stat("DISTANCE", (G.distance / 1000).toFixed(1) + " KM"),
    stat("MISSIONS", G.missions.done), stat("TAKEDOWNS", S.takedowns || 0), stat("JUKES", S.jukes || 0),
    stat("NEAR MISSES", S.nearMisses || 0), stat("PROPS", S.props || 0), stat("DRIFT", Math.round(S.drift || 0) + " M")
  ].join("");
  $("nameIn").value = Prefs.get("name", "");
  $("submitMsg").textContent = "";
  $("btnSubmit").disabled = false;
  G.final = { score: Math.round(G.score), stars: G.stars, time: Math.round(G.runTime), dist: Math.round(G.distance) };
  showScreen("deadScreen");
  setTimeout(() => $("nameIn").focus(), 50);
}
async function openBoard(back) {
  showScreen("boardScreen", back);
  $("boardList").innerHTML = `<div class="b-empty">LOADING</div>`;
  const { online, rows } = await fetchTop(50);
  $("boardNote").textContent = online ? "GLOBAL" : "OFFLINE — SCORES FROM THIS COMPUTER";
  if (!rows.length) { $("boardList").innerHTML = `<div class="b-empty">NO SCORES YET</div>`; return; }
  const me = Prefs.get("name", "");
  $("boardList").innerHTML = rows.map((r, i) =>
    `<div class="b-row${r.name === me ? " me" : ""}"><span class="b-rank">${i + 1}</span><span class="b-name">${escapeHtml(r.name)}</span>` +
    `<span class="b-stars">${starSVG("mini")}<i>${r.stars || 0}</i></span><span class="b-score">${fmtInt(r.score)}</span></div>`).join("");
  [...$("boardList").querySelectorAll(".b-row")].forEach((el, i) =>
    paintStar(el.querySelector(".star"), Math.min(TIERS.length - 1, Math.max(0, Math.floor(((rows[i].stars || 1) - 1) / 5)))));
}
const escapeHtml = s => String(s).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

function bindUI() {
  const click = (id, fn) => $(id).addEventListener("click", e => { audio.start(); music.start(); audio.ui("click"); fn(e); });
  // play: runner (the run as ever) or cop (solo, with the squad)
  const copMode = v => { Prefs.set("soloCops", v); for (const b of $("copMode").children) b.classList.toggle("on", b.dataset.v === v); };
  click("btnPlay", () => { $("copOpts").hidden = true; $("pkCop").classList.remove("picked"); showScreen("playScreen", "titleScreen"); });
  click("pkRunner", () => newRun());
  click("pkCop", () => { copMode(Prefs.get("soloCops", "sandbox")); $("copOpts").hidden = false; $("pkCop").classList.add("picked"); });
  for (const b of $("copMode").children) b.addEventListener("click", () => { audio.ui("click"); copMode(b.dataset.v); });
  click("btnCopGo", () => mp.solo(Prefs.get("soloCops", "sandbox")));
  click("btnPlayBack", () => showScreen("titleScreen"));
  click("btnContinue", () => continueRun());
  click("btnBoard", () => openBoard("titleScreen"));
  click("btnSettings", () => { syncSettings(); showScreen("settingsScreen", "titleScreen"); });
  click("btnResume", () => pause(false));
  click("btnPauseSettings", () => { syncSettings(); showScreen("settingsScreen", "pauseScreen"); });
  click("btnQuit", () => { saveNow(); toMenu(); });
  click("btnRetry", () => newRun());
  click("btnDeadMenu", () => toMenu());
  click("btnDeadBoard", () => openBoard("deadScreen"));
  click("btnBoardBack", () => showScreen(screenBack || "titleScreen"));
  click("btnSettingsBack", () => showScreen(screenBack || "titleScreen"));
  click("btnMulti", () => mp.openHub());
  click("btnMmSettings", () => { syncSettings(); showScreen("settingsScreen", "mpMenu"); });
  $("deadForm").addEventListener("submit", async e => {
    e.preventDefault();
    const name = cleanName($("nameIn").value);
    if (name.length < 2) { $("submitMsg").textContent = "NAME NEEDS 2+ CHARACTERS"; return; }
    Prefs.set("name", name);
    $("btnSubmit").disabled = true;
    $("submitMsg").textContent = "SENDING";
    const r = await submitScore({ name, ...G.final });
    $("submitMsg").textContent = r.ok ? `POSTED  —  RANK #${r.rank}` : r.error.toUpperCase();
    if (!r.ok) $("btnSubmit").disabled = false;
  });
  for (const k of ["master", "music", "sfx"]) $("vol_" + k).addEventListener("input", e => { audio.vol[k] = +e.target.value; audio.applyVolume(); });
  $("qualitySel").addEventListener("change", e => { Prefs.set("quality", e.target.value); saveNow(); location.reload(); });
}
function syncSettings() {
  for (const k of ["master", "music", "sfx"]) $("vol_" + k).value = audio.vol[k];
  $("qualitySel").value = Prefs.get("quality", "auto");
  $("qualityNow").textContent = `RUNNING ${quality.toUpperCase()}`;
}

/* ── multiplayer ─────────────────────────────────────────────────────────── */
const mp = new MP(G, {
  racerStep, setMode, showScreen, startCountdown, toMenu, smash, razeBuilding, frame, hurtUnit,
  view, cam, input, audio, music, city, fx, post, scene, sky, carFill, ghostGeo,
  roadblockEvaded: () => G.onRoadblockEvaded(), resetRacer: at => resetRacer(at)
});
/* A fresh getaway car for a multiplayer round (everything but the city). */
function resetRacer(at) {
  fx.skids.clear();
  if (at) G.car = newCarState(at.x, at.z, at.yaw);
  Object.assign(G, { score: 0, hp: CAR.hp, maxHp: CAR.hp, runTime: 0, distance: 0, bust: 0, copsNear: 0, stop: null, sprays: [], stats: {}, camping: false,
    roofT: 0, offRoofT: 0, lastHurt: -9, lastDanger: -9, spunAt: -9, dmgFlash: 0, stalled: 0, recovering: false, cine: null, shove: null, straightT: 0, trail: [], weave: null });
  document.body.classList.remove("arrest");
  G.skills.reset();
  G.missions.reset();
}

/* ── go ──────────────────────────────────────────────────────────────────── */
addEventListener("resize", () => { post.resize(viewW(), viewH()); cam.cam.aspect = viewW() / viewH(); });
bindUI();
G.police.preload(4);
toMenu();
requestAnimationFrame(loop);
$("boot").classList.add("gone");
setTimeout(() => $("boot").remove(), 900);

/* dev hooks: drive the game by hand and capture frames from a hidden window */
G.frame = frame;
G.advance = (seconds, ctl) => { const save = G.auto; if (ctl) G.auto = () => ctl; for (let k = 0; k < Math.round(seconds * 60); k++) frame(1 / 60); G.auto = save; };
G.shot = async name => { await fetch("/__shot?n=" + name, { method: "POST", body: canvas.toDataURL("image/png") }); return name; };
Object.assign(G, { newRun, useSkill, toMenu, die, showScreen });

/* ?demo=N: start straight into a run at N stars with a simple autopilot
   (for capturing the HUD in a headless browser). */
if (params.get("demo") && /^(localhost|127.0.0.1)$/.test(location.hostname)) {
  newRun(); G.countT = 0.01;
  G.addHeat(starHeat(+params.get("demo") || 1) - G.heat);
  G.auto = c => {
    const lx = Math.round(c.x / P) * P, want = Math.atan2(lx - c.x, 25);
    return { steer: clamp(wrapAngle(want - c.yaw) * 2, -1, 1), throttle: 1, brake: 0, boost: !!params.get("boost"), rocket: false };
  };
  const st = params.get("state");
  if (st) setTimeout(() => {
    if (st.includes("over")) G.skills.energy = 165;
    if (st.includes("stall")) { G.hp = 0; G.stalled = 6.4; }
    if (st.includes("bust")) { G.bust = 0.62; G.damage = () => {}; }
    if (st.includes("low")) G.hp = 22;
    if (st.includes("call")) { G.hud.callout("JUKED", "good", "PATROL CRUISER"); G.hud.callout("NEAR MISS", "trick"); }
    if (st.includes("pause")) pause(true);
  }, 5000);
  if (params.get("die")) setTimeout(() => { G.score = 48210; G.stats = { takedowns: 3, jukes: 5, nearMisses: 9, props: 41, drift: 812 }; G.mode = "play"; die("BUSTED"); G.deathT = 2; }, +params.get("die") * 1000);
}
