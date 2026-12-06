/* AI getaway drivers (multiplayer, run by the host).

   They drive the grid junction to junction. Coming up on a junction they
   pick the way out that leads furthest from the police (with a little
   randomness, and a dislike of U-turns), brake for the corner, and floor
   it out.

   And they play like a player would:
     ramps        a ramp on the road ahead: line up on it, floor it, boost,
                  and sometimes light the rocket at the top for more air
     hops         something in the way (a roadblock, a cop sat across the
                  road): rocket up and over it. Now and then on a long
                  straight, a hop just for the fun of it
     rewind       a cop about to ram, or the arrest meter filling: back a
                  second, and the cop goes past
     warp         boxed in for real: Time Warp out down the road
     surge        sometimes, with a cop on the bumper -- not every time

   A pro (solo, when you're the police) is the real thing: it routes away
   from cops further down every road, swerves out of the lane of a cop
   coming at it, corners harder, keeps energy back for an escape and uses it
   the moment it's boxed, and its car takes more and mends faster. The AI
   squad alone won't get it -- it takes you. */

import { CITY, CAR, SKILLS } from "./config.js";
import { newCarState, stepCar, predict, copyCar } from "./player.js";
import { clamp, wrapAngle } from "./util.js";

const P = CITY.PITCH;
const DIRS = [[0, 1], [1, 0], [0, -1], [-1, 0]];
const AIRBORNE = new Set(["heli", "jet", "drone", "gunship"]);

export class Bot {
  constructor(id, name, x, z, yaw) {
    this.id = id; this.name = name;
    this.car = newCarState(x, z, yaw);
    this.energy = 100; this.warpCd = 0; this.since = 9;
    this.maxHp = CAR.hp; this.hp = CAR.hp; this.stalled = 0; this.bust = 0;
    this.pro = false;
    this.dir = this.pickAxis(yaw);
    this.next = null; this.stuckT = 0; this.revT = 0;
    this.ctl = { steer: 0, throttle: 1, brake: 0, boost: false, rocket: false };
    this.score = 0;
    this.fly = null;                          // a rocket hop in progress: { t, burn, why }
    this.joyT = 8 + Math.random() * 10;       // till the next hop just for fun
    this.ramp = null;                         // the ramp it's lined up on
    this.rampRocket = false;
    this.hist = []; this.histT = 0;           // the last second and a bit, for a rewind
    this.rewCd = 4;
    this.surge = 0; this.mood = 0;            // a decision about the cop behind, held a moment
    this.blocked = false;                     // zapped / EMP'd: no rocket, no boost
  }
  makePro() { this.pro = true; this.maxHp = CAR.hp * 1.6; this.hp = this.maxHp; }
  pickAxis(yaw) {
    let best = 0, bd = 9;
    DIRS.forEach((d, k) => { const a = Math.abs(wrapAngle(Math.atan2(d[0], d[1]) - yaw)); if (a < bd) { bd = a; best = k; } });
    return best;
  }
  /* The junction we're heading for, and which way we leave it. */
  plan(city, cops) {
    const c = this.car, [dx, dz] = DIRS[this.dir];
    const along = dx ? c.x : c.z;
    const jr = (dx || dz) > 0 ? (Math.floor(along / P) + 1) * P : (Math.ceil(along / P) - 1) * P;
    const line = dx ? city.roadLine(c.z) : city.roadLine(c.x);
    const J = dx ? { x: jr, z: line } : { x: line, z: jr };
    if (this.next && this.next.J.x === J.x && this.next.J.z === J.z) return this.next;
    // score the three ways out (straight, left, right): the furthest from any cop wins
    let best = null;
    for (const turn of [0, 1, 3]) {
      const k = (this.dir + turn) % 4, [ox, oz] = DIRS[k];
      const Q = { x: J.x + ox * 70, z: J.z + oz * 70 };
      if (city.walls(J.x + ox * 20, J.z + oz * 20, 2).length) continue;
      let near = 400;
      for (const u of cops) near = Math.min(near, Math.hypot(u.x - Q.x, u.z - Q.z));
      if (this.pro) {
        // the whole road, not one point on it: a cop anywhere down it, or at the junction itself, counts
        for (const u of cops) {
          if (u.wreck) continue;
          for (const s of [25, 60, 110]) near = Math.min(near, Math.hypot(u.x - (J.x + ox * s), u.z - (J.z + oz * s)) + s * 0.25);
          near = Math.min(near, Math.hypot(u.x - J.x, u.z - J.z) * 0.8);
        }
      }
      // a ramp down that road is worth a detour
      const ramp = this.rampOn(city, J.x, J.z, k, 10, 90) ? 30 : 0;
      const score = near + ramp + Math.random() * (this.pro ? 6 : 25) + (turn === 0 ? 8 : 0);
      if (!best || score > best.score) best = { score, k };
    }
    this.next = { J, k: best ? best.k : this.dir };
    return this.next;
  }
  /* A ramp on the road leaving (x, z) in direction k, between d0 and d1 metres along. */
  rampOn(city, x, z, k, d0, d1) {
    const [dx, dz] = DIRS[k], axis = dx ? "x" : "z", line = dx ? city.roadLine(z) : city.roadLine(x);
    let best = null, bd = d1;
    city.near(x + dx * (d0 + d1) / 2, z + dz * (d0 + d1) / 2, ch => {
      for (const r of ch.ramps) {
        if (r.axis !== axis) continue;
        if (Math.abs((dx ? r.z : r.x) - line) > 6) continue;
        const d = dx ? (r.x - x) * dx : (r.z - z) * dz;
        if (d > d0 && d < bd) { bd = d; best = r; }
      }
    });
    return best;
  }
  /* Something sat on our road ahead (roadblock pieces, a cop parked across
     it or coming the other way): how far, or 0. */
  blockAhead(city, cops) {
    const c = this.car, [dx, dz] = DIRS[this.dir];
    let best = 0;
    const test = (x, z, r) => {
      const ex = x - c.x, ez = z - c.z, along = ex * dx + ez * dz, side = Math.abs(ex * dz - ez * dx);
      if (along > 6 && along < 55 && side < 3.5 + r && (!best || along < best)) best = along;
    };
    for (const d of city.dynamic) if (d.type !== "ramp" && !d.dead) test(d.x, d.z, 1.5);
    for (const u of cops) {
      if (u.wreck || AIRBORNE.has(u.role)) continue;
      if ((u.vx * dx + u.vz * dz) > 8) continue;          // just driving the same way as us
      test(u.x, u.z, 1.2);
    }
    return best;
  }
  /* Controls for this step. cops: [{x, z, vx, vz}] */
  think(dt, city, cops) {
    const c = this.car, ctl = this.ctl;
    ctl.rocket = false;
    if (this.stalled > 0) { ctl.throttle = 0; ctl.brake = 0.5; ctl.noReverse = true; ctl.boost = false; ctl.steer = 0; this.fly = null; return ctl; }
    ctl.noReverse = false;
    const air = !c.onGround;
    const N = this.plan(city, cops), J = N.J;
    const dJ = Math.hypot(J.x - c.x, J.z - c.z);
    const turning = N.k !== this.dir;
    // through the junction: commit to the new road (not in mid-air)
    const [ox, oz] = DIRS[N.k], [dx, dz] = DIRS[this.dir];
    const passed = (c.x - J.x) * dx + (c.z - J.z) * dz > (turning ? -3 : 2);
    if (passed && dJ < 14 && !air) { this.dir = N.k; this.next = null; this.ramp = null; }
    const sp = Math.hypot(c.vx, c.vz);
    // a ramp ahead on this road, before any turn: line up on it
    if (!this.ramp && !air && sp > 12) {
      const r = this.rampOn(city, c.x, c.z, this.dir, 12, turning ? Math.max(0, dJ - 4) : 110);
      if (r) { this.ramp = r; this.rampRocket = this.energy > 55 && Math.random() < 0.55; }
    }
    if (this.ramp && !air) {
      const r = this.ramp, along = dx ? (r.x - c.x) * dx : (r.z - c.z) * dz;
      if (along < -8) this.ramp = null;
    }
    // aim: down the current road's centre line, or round the corner, or onto the ramp
    let lane = 3;
    if (this.pro) {
      for (const u of cops) {
        if (u.wreck || AIRBORNE.has(u.role)) continue;
        // where it is across the road, against where our lane is
        const along = (u.x - c.x) * dx + (u.z - c.z) * dz;
        const lat = dx ? u.z - city.roadLine(c.z) : u.x - city.roadLine(c.x), mine = dx ? dx * lane : -dz * lane;
        if (along > 4 && along < 48 && Math.abs(lat - mine) < 3.2) { lane = -lane; break; }
      }
    }
    let ax, az;
    if (turning && dJ < 22 && !air) { ax = J.x + ox * 18 - oz * lane; az = J.z + oz * 18 + ox * lane; }
    else {
      const look = 16 + sp * 0.5;
      let off = lane;
      if (this.ramp) off = dx ? (this.ramp.z - city.roadLine(c.z)) * dx : -(this.ramp.x - city.roadLine(c.x)) * dz;
      ax = dx ? c.x + dx * look : city.roadLine(c.x) - dz * off;
      az = dz ? c.z + dz * look : city.roadLine(c.z) + dx * off;
    }
    const want = Math.atan2(ax - c.x, az - c.z), err = wrapAngle(want - c.yaw);
    ctl.steer = clamp(err * (this.ramp ? 3 : 2.2), -1, 1);
    let target = CAR.maxSpeed;
    const vc = this.pro ? 23 : 18, dec = this.pro ? 27 : 22;
    if (turning) { const brakeD = Math.max(0, (sp * sp - vc * vc) / (2 * dec)) + (this.pro ? 5 : 8); if (dJ < brakeD) target = vc; }
    if (Math.abs(err) > 1.2) target = Math.min(target, 12);
    ctl.throttle = sp < target ? 1 : 0;
    ctl.brake = sp > target + 4 ? 1 : 0;
    // stuck against something: back out
    if (this.revT > 0) { this.revT -= dt; ctl.throttle = 0; ctl.brake = 1; ctl.steer = -ctl.steer; }
    else {
      this.stuckT = sp < 2 && ctl.throttle ? this.stuckT + dt : 0;
      if (this.stuckT > 1.4) { this.revT = 1.1; this.stuckT = 0; this.next = null; this.ramp = null; this.dir = this.pickAxis(c.yaw + Math.PI); }
    }

    // ── the fun ──
    this.since += dt;
    let boost = false, rocket = false;
    const canFly = !this.blocked && this.energy > 12;
    // a cop on the bumper: decide what to do about it, and stick with that a moment
    let behind = false;
    for (const u of cops) {
      if (u.wreck || AIRBORNE.has(u.role)) continue;
      const ex = u.x - c.x, ez = u.z - c.z;
      if (Math.hypot(ex, ez) < 28 && (ex * c.vx + ez * c.vz) < 0) behind = true;
    }
    this.mood -= dt;
    if (behind && this.mood <= 0) {
      this.mood = 2.5 + Math.random() * 2;
      const r = Math.random();
      this.surge = this.pro ? (this.energy > SKILLS.warpCost + 20 ? 2.2 : 0) : r < 0.35 ? 1.8 : 0;                                                       // sometimes floor it
      if (r > 0.65 && !turning && dJ > 60 && canFly && !air && this.energy > 45) this.startFly(1.1, "shake");   // sometimes take to the air
    }
    if (this.surge > 0) { this.surge -= dt; boost = true; }
    // something in the way: up and over it
    const block = !air && !this.fly && sp > 14 ? this.blockAhead(city, cops) : 0;
    if (block && canFly && block < 14 + sp * 0.55) this.startFly(block < 25 ? 1.2 : 1.0, "over");
    // a ramp: everything it's got
    if (this.ramp && !air) {
      const along = dx ? (this.ramp.x - c.x) * dx : (this.ramp.z - c.z) * dz;
      if (along < 70 && Math.abs(err) < 0.25) { ctl.throttle = 1; ctl.brake = 0; if (this.energy > 25) boost = true; }
    }
    // just for fun: a long straight, plenty in the tank
    this.joyT -= dt;
    if (this.joyT <= 0) {
      this.joyT = dJ > 50 && !turning ? 6 + Math.random() * 8 : 1;
      if (!air && !turning && dJ > 50 && sp > 25 && canFly && this.energy > (this.pro ? 85 : 50) && !this.ramp) this.startFly(0.9 + Math.random() * 0.6, "fun");
    }
    // flying: burn, then glide on down the road
    if (this.fly) {
      const F = this.fly;
      F.t += dt;
      if (F.t < F.burn && canFly) rocket = true;
      ctl.throttle = 1; ctl.brake = 0;                    // nose down a touch: carry on along the road
      if (F.t > 0.3 && c.onGround) this.fly = null;
    }
    // off a ramp: light it at the top for more air
    if (air && this.ramp && this.rampRocket && c.vy > -2 && c.air < 0.35 && canFly) rocket = true;

    ctl.boost = boost && !this.blocked && this.energy > 5 && ctl.throttle > 0;
    ctl.rocket = rocket;
    if (ctl.boost) { this.energy -= SKILLS.shiftCostPerSec * dt; this.since = 0; }
    if (ctl.rocket) { this.energy -= SKILLS.rocketCostPerSec * dt; this.since = 0; }
    if (!ctl.boost && !ctl.rocket && this.since > (this.pro ? 1 : 2)) this.energy = Math.min(100, this.energy + SKILLS.regenPerSec * (this.pro ? 1.7 : 1) * dt);
    this.energy = Math.max(0, this.energy);
    return ctl;
  }
  startFly(burn, why) { if (!this.fly) this.fly = { t: 0, burn, why }; }
  /* Boxed in and about to be busted: warp out down the road (or, half the
     time, rewind out of it). */
  maybeWarp(city) {
    this.warpCd -= 1 / 60;
    if (this.bust < (this.pro ? 0.22 : 0.45) || this.warpCd > 0 || this.energy < SKILLS.warpCost || this.blocked || this.stalled > 0) return null;
    if (Math.random() < 0.5) { const r = this.rewind(); if (r) return r; }
    const c = this.car, [dx, dz] = DIRS[this.dir];
    const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw);
    let s = predict(c, { steer: 0, throttle: 1, brake: 0, boost: false, rocket: false }, 1, city);
    if (Math.hypot(s.x - c.x, s.z - c.z) < 12) {
      s = Object.assign({}, c, { x: c.x + dx * SKILLS.dashMin, z: c.z + dz * SKILLS.dashMin, yaw: Math.atan2(dx, dz) });
      if (city.walls(s.x, s.z, 1.5).length) return null;
    }
    const from = { x: c.x, y: c.y, z: c.z, yaw: c.yaw };
    Object.assign(c, s);
    this.energy -= SKILLS.warpCost; this.warpCd = this.pro ? 3 : 5; this.bust = Math.max(0, this.bust - 0.4);
    return { from, to: { x: c.x, y: c.y, z: c.z, yaw: c.yaw }, fx, fz };
  }
  /* A cop coming in hard -- from the side or head on, about to hit: rewind a
     second and let it sail through where we were. */
  maybeRewind(cops) {
    this.rewCd -= 1 / 60;
    if (this.rewCd > 0 || this.energy < SKILLS.rewindCost || this.blocked || this.stalled > 0) return null;
    const c = this.car;
    if (!c.onGround || this.fly || c.y > 1.5) return null;                // up in the air, over the top of it all
    let threat = false;
    for (const u of cops) {
      if (u.wreck || AIRBORNE.has(u.role)) continue;
      const ex = c.x - u.x, ez = c.z - u.z, d = Math.hypot(ex, ez);
      if (d > 16 || d < 2) continue;
      // the cop itself has to be coming at us (driving into a parked one is a hop, not a rewind)
      const own = (u.vx * ex + u.vz * ez) / d, close = ((u.vx - c.vx) * ex + (u.vz - c.vz) * ez) / d;
      if (own > (this.pro ? 7 : 10) && close > (this.pro ? 10 : 14) && d < close * 1.2) threat = true;       // under ~1.2 s from contact
    }
    return threat ? this.rewind() : null;
  }
  rewind() {
    const want = this.histT - 1;
    let h = null;
    for (const e of this.hist) { if (e.t <= want) h = e; else break; }
    if (!h) return null;
    const c = this.car, from = { x: c.x, y: c.y, z: c.z, yaw: c.yaw };
    Object.assign(c, copyCar(h.s));
    this.hist = this.hist.filter(e => e.t <= h.t);
    this.energy -= SKILLS.rewindCost; this.rewCd = this.pro ? 3.5 : 6; this.warpCd = Math.max(this.warpCd, 2);
    this.bust = Math.max(0, this.bust - 0.4);
    this.next = null; this.fly = null; this.ramp = null; this.dir = this.pickAxis(c.yaw);
    return { from, to: { x: c.x, y: c.y, z: c.z, yaw: c.yaw }, rewind: true };
  }
  step(dt, city, cops) {
    const ctl = this.think(dt, city, cops);
    const hit = stepCar(this.car, ctl, dt, city);
    if (hit > 12) this.damage((hit - 12) * 1.1);
    // stalled, then back on half a hull that repairs over a dozen seconds
    if (this.stalled > 0) { this.stalled -= dt; if (this.stalled <= 0) { this.hp = this.maxHp * 0.5; this.recovering = true; } }
    else if (this.recovering) { this.hp = Math.min(this.maxHp, this.hp + (this.pro ? 9 : 4) * dt); if (this.hp >= this.maxHp) this.recovering = false; }
    this.score += Math.hypot(this.car.vx, this.car.vz) * dt * 0.04;
    // the last second and a bit, for a rewind
    this.histT += dt;
    this.hist.push({ t: this.histT, s: copyCar(this.car) });
    while (this.hist.length && this.hist[0].t < this.histT - 1.6) this.hist.shift();
    return hit;
  }
  damage(n) {
    if (this.stalled > 0) return;
    this.hp = Math.max(0, this.hp - n * 0.5);
    if (this.hp <= 0) { this.stalled = this.pro ? 4 : 10; this.recovering = false; }
  }
}
