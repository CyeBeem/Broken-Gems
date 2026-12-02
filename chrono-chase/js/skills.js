/* The four powers and the energy that runs them.

   Energy fills at 5 a second up to 100. Mission rewards can push it past
   100 (to 200) -- that overflow is shown yellow and spent first.

   Q and E share nothing but their shape: five charges each, every spent
   charge refilling on its own five-second clock, and 15 energy a use.
   Shift and Space drain while held, tick by tick (every tenth of a second). */

import { SKILLS, CAR } from "./config.js";
import { copyCar, predict } from "./player.js";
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

  record(car, dt) {
    this.histT += dt;
    this.hist.push({ t: this.histT, s: copyCar(car) });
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

  /* Q: run the car one second forward with the controls held and put it there. */
  warpTo(car, ctl, city) {
    const path = [];
    const s = predict(car, { steer: ctl.steer, throttle: ctl.throttle, brake: ctl.brake, boost: this.boost, rocket: false }, 1, city, path);
    path.push({ x: s.x, y: s.y, z: s.z, yaw: s.yaw });
    this.energy -= SKILLS.warpCost;
    this.spend("warp");
    return { state: s, path };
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
    return { state: copyCar(h.s), path };
  }

  addEnergy(pct) { this.energy = clamp(this.energy + pct, 0, SKILLS.overflowMax); }

  save() { return { energy: this.energy, warp: this.warp.charges.slice(), rewind: this.rewind.charges.slice() }; }
  load(d) { if (!d) return; this.energy = d.energy; this.warp.charges = d.warp; this.rewind.charges = d.rewind; }
}
