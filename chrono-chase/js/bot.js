/* AI getaway drivers (multiplayer, run by the host).

   They drive the grid junction to junction. Coming up on a junction they
   pick the way out that leads furthest from the police (with a little
   randomness, and a dislike of U-turns), brake for the corner, and floor
   it out. Surge when something is right behind them; Time Warp when
   they're boxed in and the arrest meter is filling. */

import { CITY, CAR, SKILLS } from "./config.js";
import { newCarState, stepCar, predict } from "./player.js";
import { clamp, wrapAngle } from "./util.js";

const P = CITY.PITCH;
const DIRS = [[0, 1], [1, 0], [0, -1], [-1, 0]];

export class Bot {
  constructor(id, name, x, z, yaw) {
    this.id = id; this.name = name;
    this.car = newCarState(x, z, yaw);
    this.energy = 100; this.warpCd = 0; this.since = 9;
    this.hp = CAR.hp; this.stalled = 0; this.bust = 0;
    this.dir = this.pickAxis(yaw);
    this.next = null; this.stuckT = 0; this.revT = 0;
    this.ctl = { steer: 0, throttle: 1, brake: 0, boost: false, rocket: false };
    this.score = 0;
  }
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
      for (const u of cops) near = Math.min(near, Math.hypot(u.x - Q.x, u.z - Q.z) - (turn === 0 ? 0 : 0));
      const score = near + Math.random() * 25 + (turn === 0 ? 8 : 0);
      if (!best || score > best.score) best = { score, k };
    }
    this.next = { J, k: best ? best.k : this.dir };
    return this.next;
  }
  /* Controls for this step. cops: [{x, z, vx, vz}] */
  think(dt, city, cops) {
    const c = this.car, ctl = this.ctl;
    if (this.stalled > 0) { ctl.throttle = 0; ctl.brake = 0.5; ctl.noReverse = true; ctl.boost = false; ctl.steer = 0; return ctl; }
    ctl.noReverse = false;
    const N = this.plan(city, cops), J = N.J;
    const dJ = Math.hypot(J.x - c.x, J.z - c.z);
    const turning = N.k !== this.dir;
    // through the junction: commit to the new road
    const [ox, oz] = DIRS[N.k], [dx, dz] = DIRS[this.dir];
    const passed = (c.x - J.x) * dx + (c.z - J.z) * dz > (turning ? -3 : 2);
    if (passed && dJ < 14) { this.dir = N.k; this.next = null; }
    // aim: down the current road's centre line, or round the corner
    const lane = 3;
    let ax, az;
    if (turning && dJ < 22) { ax = J.x + ox * 18 - oz * lane; az = J.z + oz * 18 + ox * lane; }
    else {
      const look = 16 + Math.hypot(c.vx, c.vz) * 0.5;
      const lx = dx ? c.x + dx * look : city.roadLine(c.x) - dz * lane, lz = dz ? c.z + dz * look : city.roadLine(c.z) + dx * lane;
      ax = lx; az = lz;
    }
    const want = Math.atan2(ax - c.x, az - c.z), err = wrapAngle(want - c.yaw);
    ctl.steer = clamp(err * 2.2, -1, 1);
    const sp = Math.hypot(c.vx, c.vz);
    let target = CAR.maxSpeed;
    if (turning) { const brakeD = Math.max(0, (sp * sp - 18 * 18) / (2 * 22)) + 8; if (dJ < brakeD) target = 18; }
    if (Math.abs(err) > 1.2) target = Math.min(target, 12);
    ctl.throttle = sp < target ? 1 : 0;
    ctl.brake = sp > target + 4 ? 1 : 0;
    // stuck against something: back out
    if (this.revT > 0) { this.revT -= dt; ctl.throttle = 0; ctl.brake = 1; ctl.steer = -ctl.steer; }
    else {
      this.stuckT = sp < 2 && ctl.throttle ? this.stuckT + dt : 0;
      if (this.stuckT > 1.4) { this.revT = 1.1; this.stuckT = 0; this.next = null; this.dir = this.pickAxis(c.yaw + Math.PI); }
    }
    // surge when something is close behind
    let behind = false;
    for (const u of cops) {
      const ex = u.x - c.x, ez = u.z - c.z, d = Math.hypot(ex, ez);
      if (d < 28 && (ex * c.vx + ez * c.vz) < 0) behind = true;
    }
    this.since += dt;
    const wantBoost = behind && this.energy > 25 && ctl.throttle > 0;
    ctl.boost = wantBoost;
    if (wantBoost) { this.energy -= SKILLS.shiftCostPerSec * dt; this.since = 0; }
    else if (this.since > 2) this.energy = Math.min(100, this.energy + SKILLS.regenPerSec * dt);
    ctl.rocket = false;
    return ctl;
  }
  /* Boxed in and about to be busted: warp out down the road. */
  maybeWarp(city) {
    this.warpCd -= 1 / 60;
    if (this.bust < 0.45 || this.warpCd > 0 || this.energy < SKILLS.warpCost) return null;
    const c = this.car, [dx, dz] = DIRS[this.dir];
    const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw);
    let s = predict(c, { steer: 0, throttle: 1, brake: 0, boost: false, rocket: false }, 1, city);
    if (Math.hypot(s.x - c.x, s.z - c.z) < 12) {
      s = Object.assign({}, c, { x: c.x + dx * SKILLS.dashMin, z: c.z + dz * SKILLS.dashMin, yaw: Math.atan2(dx, dz) });
      if (city.walls(s.x, s.z, 1.5).length) return null;
    }
    const from = { x: c.x, y: c.y, z: c.z, yaw: c.yaw };
    Object.assign(c, s);
    this.energy -= SKILLS.warpCost; this.warpCd = 5; this.bust = Math.max(0, this.bust - 0.4);
    return { from, to: { x: c.x, y: c.y, z: c.z, yaw: c.yaw }, fx, fz };
  }
  step(dt, city, cops) {
    const ctl = this.think(dt, city, cops);
    const hit = stepCar(this.car, ctl, dt, city);
    if (hit > 12) this.damage((hit - 12) * 1.1);
    if (this.stalled > 0) { this.stalled -= dt; if (this.stalled <= 0) this.hp = 40; }
    this.score += Math.hypot(this.car.vx, this.car.vz) * dt * 0.04;
    return hit;
  }
  damage(n) {
    if (this.stalled > 0) return;
    this.hp = Math.max(0, this.hp - n * 0.5);
    if (this.hp <= 0) this.stalled = 10;
  }
}
