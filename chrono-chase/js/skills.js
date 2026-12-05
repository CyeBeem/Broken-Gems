/* The four powers and the energy that runs them.

   Energy fills at 5 a second up to 100. Mission rewards can push it past
   100 (to 200) -- that overflow is shown yellow and spent first.

   Q and E share nothing but their shape: five charges each, every spent
   charge refilling on its own five-second clock, and 15 energy a use.
   Shift and Space drain while held, tick by tick (every tenth of a second). */

import { SKILLS, CAR } from "./config.js";
import { copyCar, predict, stepCar } from "./player.js";
import { clamp } from "./util.js";

export class Skills {
  constructor() { this.reset(); }
  reset() {
    this.energy = 100;
    this.warp = { charges: Array(SKILLS.charges).fill(1) };     // 1 = ready, <1 = refilling
    this.rewind = { charges: Array(SKILLS.charges).fill(1) };
    this.tick = 0;
    this.boost = false; this.rocket = false;
    this.hist = [];          // the last ~1.4 s of car states, for rewind
    this.histT = 0;
    this.stop = null;        // active time-stop { kind, t, len, from, to, path }
    this.boostTime = 0;
  }
  ready(kind) { return this[kind].charges.filter(c => c >= 1).length; }
  /* Fraction refilled of the next charge (for the HUD). */
  nextFill(kind) { const r = this[kind].charges.filter(c => c < 1); return r.length ? Math.max(...r) : 1; }

  spend(kind) {
    const ch = this[kind].charges;
    const k = ch.findIndex(c => c >= 1);
    // spend the ready charge nearest the front, then sort so refills run in order
    ch[k] = 0;
    this.sinceUse = 0;
    ch.sort((a, b) => b - a);
  }

  record(car, dt, life) {
    this.histT += dt;
    this.hist.push({ t: this.histT, s: copyCar(car), life });
    while (this.hist.length > 2 && this.hist[0].t < this.histT - 1.5) this.hist.shift();
  }

  /* Per fixed step. ctl holds the raw inputs; returns the controls the car
     actually gets (boost and rocket gated by energy). */
  step(dt, ctl) {
    for (const k of ["warp", "rewind"]) {
      const ch = this[k].charges;
      // only one charge refills at a time? No -- each spent charge runs its own clock.
      for (let i = 0; i < ch.length; i++) if (ch[i] < 1) ch[i] = Math.min(1, ch[i] + dt / SKILLS.chargeTime);
      ch.sort((a, b) => b - a);
    }
    // regen only fills the blue part
    this.sinceUse = (this.sinceUse ?? 9) + dt;
    if (this.boost || this.rocket) this.sinceUse = 0;
    if (this.energy < 100 && this.sinceUse >= 2) this.energy = Math.min(100, this.energy + SKILLS.regenPerSec * dt);
    // drains, in tenth-second ticks
    this.tick += dt;
    const wantBoost = ctl.boost && ctl.throttle > 0, wantRocket = ctl.rocket;
    let boostCost = SKILLS.shiftCostPerSec / 10, rocketCost = SKILLS.rocketCostPerSec / 10;
    while (this.tick >= 0.1) {
      this.tick -= 0.1;
      this.boost = wantBoost && this.energy >= boostCost;
      if (this.boost) this.energy -= boostCost;
      this.rocket = wantRocket && this.energy >= rocketCost;
      if (this.rocket) this.energy -= rocketCost;
    }
    if (!wantBoost) this.boost = false;
    if (!wantRocket) this.rocket = false;
    if (this.boost) this.boostTime += dt;
    return { steer: ctl.steer, throttle: ctl.throttle, brake: ctl.brake, boost: this.boost, rocket: this.rocket };
  }

  canUse(kind) { return this.ready(kind) > 0 && this.energy >= SKILLS.warpCost && !this.stop; }

  /* Q: run the car one second forward with the controls held and put it there.
     Whatever direction is held, the jump goes that way: W ahead, S back,
     A / D sideways. If plain physics would barely carry the car there --
     parked, hovering on the rocket, nose against a wall -- it dashes
     instead, a straight shove in that direction (walls still stop it). */
  warpTo(car, ctl, city) {
    let path = [];
    const rk = !!(ctl.rocket && this.rocket);
    let s = predict(car, { steer: ctl.steer, throttle: ctl.throttle, brake: ctl.brake, boost: this.boost, rocket: rk }, 1, city, path);
    const fwd = (ctl.throttle > 0.3 ? 1 : 0) - (ctl.brake > 0.3 ? 1 : 0), side = Math.abs(ctl.steer) > 0.3 ? Math.sign(ctl.steer) : 0;
    if (fwd || side) {
      const fx = Math.sin(car.yaw), fz = Math.cos(car.yaw), lx = Math.cos(car.yaw), lz = -Math.sin(car.yaw);
      // W with steering is a curve that physics already draws; otherwise the held keys set the line
      const f = fwd, l = fwd > 0 ? side * 0.5 : side;
      let dx = fx * f + lx * l, dz = fz * f + lz * l;
      const n = Math.hypot(dx, dz); dx /= n; dz /= n;
      const got = (s.x - car.x) * dx + (s.z - car.z) * dz;
      const len = fwd > 0 ? Math.max(SKILLS.dashMin, Math.hypot(car.vx, car.vz)) : SKILLS.dashMin;
      if (got < len * 0.6) {
        path = [];
        s = copyCar(car);
        const hold = { steer: 0, throttle: 0, brake: 0, boost: false, rocket: rk };
        for (let k = 0; k < 60; k++) {
          s.vx = dx * len; s.vz = dz * len; s.yawRate = 0;
          stepCar(s, hold, 1 / 60, city);
          if (k % 4 === 0) path.push({ x: s.x, y: s.y, z: s.z, yaw: s.yaw });
        }
        // come out with your own momentum -- plus some go, if the dash was forward
        s.vx = car.vx; s.vz = car.vz;
        if (fwd > 0) { const vf = s.vx * fx + s.vz * fz; if (vf < SKILLS.dashExit) { s.vx += fx * (SKILLS.dashExit - vf); s.vz += fz * (SKILLS.dashExit - vf); } }
      }
    }
    path.push({ x: s.x, y: s.y, z: s.z, yaw: s.yaw });
    this.energy -= SKILLS.warpCost;
    this.spend("warp");
    return { state: s, path, ahead: 1 };
  }
  /* E: where you were a second ago, with the speed you had then. */
  rewindTo(car) {
    const want = this.histT - 1;
    let h = this.hist[0];
    for (const e of this.hist) { if (e.t <= want) h = e; else break; }
    if (!h) return null;
    const path = this.hist.filter((e, k) => e.t >= h.t && k % 4 === 0).map(e => ({ x: e.s.x, y: e.s.y, z: e.s.z, yaw: e.s.yaw })).reverse();
    this.energy -= SKILLS.rewindCost;
    this.spend("rewind");
    this.hist = this.hist.filter(e => e.t <= h.t);
    return { state: copyCar(h.s), path, life: h.life };
  }

  addEnergy(pct) { this.energy = clamp(this.energy + pct, 0, SKILLS.overflowMax); }

  save() { return { energy: this.energy, warp: this.warp.charges.slice(), rewind: this.rewind.charges.slice() }; }
  load(d) { if (!d) return; this.energy = d.energy; this.warp.charges = d.warp; this.rewind.charges = d.rewind; }
}
