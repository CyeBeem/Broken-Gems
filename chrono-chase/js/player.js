/* The player's car.

   Physics live in stepCar(state, controls, dt, city) -- a plain function
   over a plain object -- so Time Warp can run the very same physics one
   second into the future on a copy of the state.

   Drifting is automatic: at speed, with enough steering, lateral grip
   gives way and the tail comes round. Let the wheel straighten and grip
   comes back progressively. Ice, but not quite. */

import * as THREE from "three";
import { CAR, CITY } from "./config.js";
import { clamp, lerp, smooth, damp, wrapAngle, Spring } from "./util.js";

export function newCarState(x = 0, z = 0, yaw = 0) {
  return { x, y: 0, z, vx: 0, vy: 0, vz: 0, yaw, yawRate: 0, steer: 0, drift: 0, spool: 0,
           onGround: true, air: 0, lastImpact: 0, wallHit: 0, launched: 0 };
}
export function copyCar(s) { return Object.assign({}, s); }

const _walls = [];
const OFFS = [1.35, 0, -1.35];
/* One physics step. `c` is { steer, throttle, brake, boost, rocket }.
   Returns impact speed of any wall hit this step (for damage and sound). */
export function stepCar(s, c, dt, city, T = CAR) {
  const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
  const lx = Math.cos(s.yaw), lz = -Math.sin(s.yaw);         // left
  let vf = s.vx * fx + s.vz * fz;
  let vs = s.vx * lx + s.vz * lz;
  const speed = Math.abs(vf);
  const maxV = T.maxSpeed * (c.boost ? T.boostSpeedMul : 1);

  // steering eases in, and snaps back a little quicker
  const sr = Math.abs(c.steer) > Math.abs(s.steer) ? 7 : 10;
  s.steer += (c.steer - s.steer) * Math.min(1, sr * dt);

  if (s.onGround) {
    // ── drive ──
    let a = 0;
    const stunned = s.spinT > 0 || s.pinT > 0;
    if (c.throttle > 0 && !stunned) {
      if (vf < -0.5) a = T.brake;
      else a = T.accel * (c.boost ? 1.7 : 1) * c.throttle * Math.max(0, 1 - Math.pow(Math.max(0, vf) / maxV, 2.2)) + (vf < 12 ? 4 : 0);
    }
    if (c.brake > 0) {
      if (vf > 0.5) a -= T.brake * c.brake;
      // a dead engine can't reverse: the brake just holds it
      else if (c.noReverse) a += vf < -0.5 ? T.brake * c.brake : -vf / dt;
      else if (vf > -T.reverseMax) a -= T.accel * 0.6 * c.brake;
    }
    if (!c.throttle && !c.brake) a -= Math.sign(vf) * Math.min(Math.abs(vf) / dt, 1.4 + speed * 0.025);
    vf += a * dt;
    if (vf > maxV) vf = damp(vf, maxV, 1.3, dt);

    // ── drift ──
    let want = vf > 0 ? smooth(T.driftOnSpeed[0], T.driftOnSpeed[1], vf) * smooth(T.driftOnSteer[0], T.driftOnSteer[1], Math.abs(s.steer)) : 0;
    // handbrake (police drivers): the rear lets go whenever you ask
    if (c.hand && vf > 6) { want = Math.max(want, smooth(6, 16, vf)); vf -= T.brake * 0.22 * dt; }
    s.drift = damp(s.drift, want, want > s.drift ? 5 : 2.2, dt);

    // ── yaw ──
    const yawMax = lerp(T.yawRateLow, T.yawRateHigh, smooth(10, 50, speed)) * smooth(0, 7, speed);
    const target = s.steer * yawMax * Math.sign(vf || 1) * (1 + s.drift * 0.5);
    if (s.spinT > 0) {
      // spun out: the car rotates on its own and slides; the wheel does little
      s.spinT -= dt;
      s.yawRate = damp(s.yawRate, target * 0.25, 1.4, dt);
      s.drift = 1;
    } else s.yawRate = damp(s.yawRate, target, 9, dt);
    if (s.pinT > 0) {
      // pinned against a cop: nowhere to go
      s.pinT -= dt;
      vf *= Math.exp(-7 * dt); vs *= Math.exp(-7 * dt);
    }

    // ── lateral grip ──
    const grip = lerp(T.gripRoad, T.gripDrift, s.drift);
    vs *= Math.exp(-grip * dt);
    vf *= Math.exp(-0.1 * s.drift * dt);                       // a drift scrubs a little speed
    s.pitch = damp(s.pitch || 0, 0, 8, dt);
  } else {
    // in the air: turn the nose, keep the momentum
    s.yawRate = damp(s.yawRate, s.steer * 2.6, 5, dt);
    s.drift = damp(s.drift, 0, 1, dt);
    s.pitch = damp(s.pitch || 0, ((c.throttle || 0) - (c.brake || 0)) * 0.32, 3, dt);
    vf *= Math.exp(-0.05 * dt);
    // on the rocket, the nose tipped forward (or back) aims part of the thrust
    // along the ground -- so a car that lifted off from a standstill can get going
    if (s.spool > 0.05) {
      const push = T.rocketThrust * s.spool * Math.sin(s.pitch) * T.rocketTilt;
      if ((push > 0 && vf < T.maxSpeed * 0.75) || (push < 0 && vf > -T.maxSpeed * 0.4)) vf += push * dt;
    }
  }
  s.yaw = wrapAngle(s.yaw + s.yawRate * dt);

  // velocity stays in world space, so turning the nose leaves the motion behind -- that is the slide
  s.vx = fx * vf + lx * vs;
  s.vz = fz * vf + lz * vs;
  if (!s.onGround) {
    // a little steering authority over the motion itself, airborne
    const nfx = Math.sin(s.yaw), nfz = Math.cos(s.yaw);
    const h = Math.hypot(s.vx, s.vz), cur = Math.atan2(s.vx, s.vz);
    const want = Math.atan2(nfx, nfz), d = wrapAngle(want - cur);
    const turn = clamp(d, -0.7 * dt, 0.7 * dt);
    s.vx = Math.sin(cur + turn) * h; s.vz = Math.cos(cur + turn) * h;
  }

  // ── rocket ──
  s.spool = damp(s.spool, c.rocket ? 1 : 0, c.rocket ? 1 / T.rocketSpool : 8, dt);
  const thrust = T.rocketThrust * s.spool;

  // ── move in slices short enough that no wall can be skipped ──
  const nSub = Math.max(1, Math.ceil(Math.hypot(s.vx, s.vz) * dt / 0.4));
  let hit = 0;
  for (let k = 0; k < nSub; k++) {
    s.x += s.vx * dt / nSub; s.z += s.vz * dt / nSub;
    hit = Math.max(hit, collideWalls(s, city, T));
  }

  // ── ground, roofs and ramps ──
  const nfx = Math.sin(s.yaw), nfz = Math.cos(s.yaw);
  const g = city.surfaceAt(s.x, s.z, s.y);
  const hF = city.surfaceAt(s.x + nfx * 1.3, s.z + nfz * 1.3, s.y), hR = city.surfaceAt(s.x - nfx * 1.3, s.z - nfz * 1.3, s.y);
  const vfNow = s.vx * nfx + s.vz * nfz;
  s.launched = 0; s.rampLaunch = 0;
  // ramps: climbing toward the crest stores the climb; passing it throws the
  // car up and along the ramp -- a real jump, not a hop
  if (s.onGround) {
    const ramp = city.rampAt(s.x, s.z);
    let along = 0, du = 0;
    if (ramp) { along = ramp.axis === "z" ? s.vz : s.vx; du = ramp.axis === "z" ? s.z - ramp.z : s.x - ramp.x; }
    if (Math.hypot(s.vx, s.vz) < 4) s.rampV = 0;
    if (ramp && du * along < 0 && Math.abs(along) > 4) s.rampV = Math.abs(along) * (ramp.H / (ramp.L / 2));
    else if (s.rampV) {
      s.onGround = false; s.vy = s.rampV * 1.1 + 2.5; s.y = Math.max(s.y, g);
      s.launched = 1; s.rampLaunch = 1; s.rampV = 0;
    }
  }
  if (s.onGround) {
    const slope = (hF - hR) / 2.6;
    const vSurf = vfNow * slope;
    if (thrust > T.gravity) { s.onGround = false; s.vy = Math.max(s.vy, 0.5); }
    else if (s.vy > vSurf + 1.2 && s.y > g - 0.05) { s.onGround = false; s.launched = 1; }   // off the lip
    else if (s.y > g + 0.6) { s.onGround = false; }                                           // the roof went out from under you
    else { s.vy = vSurf; s.y = g; }
  }
  if (!s.onGround) {
    s.vy += (thrust - T.gravity) * dt;
    s.y += s.vy * dt;
    s.air += dt;
    if (s.y <= g) {
      s.lastImpact = Math.max(0, -s.vy);
      s.y = g; s.vy = 0; s.onGround = true; s.air = 0;
    }
  }

  s.wallHit = hit;
  return hit;
}

function collideWalls(s, city, T) {
  let hit = 0;
  const nfx = Math.sin(s.yaw), nfz = Math.cos(s.yaw);
  city.walls(s.x, s.z, T.reach || 3.2, _walls);
  if (_walls.length) {
    for (const off of T.offs || OFFS) {
      const cx = s.x + nfx * off, cz = s.z + nfz * off, r = T.radius;
      for (const b of _walls) {
        if (s.y > b.h - 0.3 || s.y + 1.3 < (b.base || 0)) continue;
        const px = clamp(cx, b.x0, b.x1), pz = clamp(cz, b.z0, b.z1);
        let dx = cx - px, dz = cz - pz, d = Math.hypot(dx, dz);
        let nx, nz, pen;
        if (d < 1e-6) {
          // centre ended up inside: push out the nearest face
          const e = [cx - b.x0, b.x1 - cx, cz - b.z0, b.z1 - cz], m = Math.min(...e), k = e.indexOf(m);
          nx = k === 0 ? -1 : k === 1 ? 1 : 0; nz = k === 2 ? -1 : k === 3 ? 1 : 0; pen = m + r;
        } else { if (d >= r) continue; nx = dx / d; nz = dz / d; pen = r - d; }
        s.x += nx * pen; s.z += nz * pen;
        const vn = s.vx * nx + s.vz * nz;
        if (vn < 0) {
          s.vx -= nx * vn * 1.18; s.vz -= nz * vn * 1.18;
          s.vx *= 0.94; s.vz *= 0.94;
          hit = Math.max(hit, -vn);
          // a glancing nose hit turns the car along the wall
          s.yawRate += clamp((nfx * nz - nfz * nx) * -vn * 0.05 * Math.sign(off || 1), -1.5, 1.5);
        }
      }
    }
  }
  return hit;
}

/* Run the physics forward with the controls held. Records the path. */
export function predict(state, controls, seconds, city, path) {
  const s = copyCar(state), dt = 1 / 60, n = Math.round(seconds * 60);
  for (let k = 0; k < n; k++) {
    stepCar(s, controls, dt, city);
    if (path && k % 4 === 0) path.push({ x: s.x, y: s.y, z: s.z, yaw: s.yaw });
  }
  return s;
}

/* Visual side: the model, its suspension, wheels and pop-up lights. */
export class PlayerView {
  constructor(h) {
    this.h = h;
    this.group = new THREE.Group();
    this.group.add(h.root);
    this.group.rotation.order = "YXZ";     // yaw, then pitch and roll about the car's own axes
    this.pitch = new Spring(0, 2.2); this.roll = new Spring(0, 2.0); this.heave = new Spring(0, 2.6);
    this.spin = 0; this.popup = 0;
    this.lastVf = 0; this.lastVs = 0;
    this.rocketOn = 0;
    // steer about the upright first, then roll about the (steered) axle -- in
    // the default XYZ order the steering axis itself got spun, so a turned
    // front wheel wobbled round as it rolled
    for (const w of h.wheels) w.rotation.order = "YXZ";

  }
  sync(s, dt, extra = {}) {
    const g = this.group;
    g.position.set(s.x, s.y, s.z);
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw), lx = Math.cos(s.yaw), lz = -Math.sin(s.yaw);
    const vf = s.vx * fx + s.vz * fz, vs = s.vx * lx + s.vz * lz;
    const af = (vf - this.lastVf) / Math.max(dt, 1e-3), as = s.yawRate * vf;   // longitudinal and lateral g
    this.lastVf = vf;
    // body motion relative to the wheels: dive, squat, lean, landing squash
    const targetPitch = s.onGround ? clamp(-af * 0.0028, -0.06, 0.05) : clamp(-s.vy * 0.012, -0.15, 0.2);
    const targetRoll = s.onGround ? clamp(-as * 0.0016, -0.07, 0.07) : 0;
    if (s.lastImpact > 0) { this.heave.vel -= s.lastImpact * 0.5; s.lastImpact = 0; }
    const p = this.pitch.step(targetPitch, dt), r = this.roll.step(targetRoll, dt), hv = this.heave.step(0, dt);
    g.rotation.set(0, s.yaw, 0);
    if (this.h.body) {
      this.h.body.rotation.set(p, 0, r);
      this.h.body.position.y = hv * 0.06;
    }
    // airborne: the whole car pitches with the arc
    this.airP = damp(this.airP || 0, s.onGround ? 0 : clamp(-s.vy * 0.015, -0.3, 0.3) + (s.pitch || 0), 9, dt);
    this.airR = damp(this.airR || 0, s.onGround ? 0 : -s.steer * 0.3, 6, dt);
    g.rotation.x = this.airP; g.rotation.z = this.airR;
    // wheels
    this.spin = (this.spin + (vf / 0.31) * dt) % (Math.PI * 2);
    for (const w of this.h.wheels) w.rotation.x = this.spin;
    for (const w of this.h.steer) w.rotation.y = s.steer * 0.42;
    // pop-ups rise once the engine is running
    this.popup = damp(this.popup, extra.lightsUp ? 1 : 0, 3.5, dt);
    const ang = -Math.PI / 2 * smooth(0, 1, this.popup);
    for (const pp of this.h.popups) pp.rotation.x = ang;
    if (this.h.rocket) this.h.rocket.visible = s.spool > 0.02;
  }
}
