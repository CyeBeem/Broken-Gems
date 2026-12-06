/* Chase camera. Follows the direction of travel rather than the nose, so a
   drift swings the car sideways into view. Springs everywhere, plus shake,
   speed FOV, and a pull-in when walls get close. */

import * as THREE from "three";
import { clamp, lerp, damp, wrapAngle, smooth } from "./util.js";

const _walls = [];
export class ChaseCam {
  constructor(aspect) {
    this.cam = new THREE.PerspectiveCamera(66, aspect, 0.3, 2000);
    this.yaw = 0; this.pitchOff = 0; this.fov = 66; this.shakeAmt = 0;
    this.pos = new THREE.Vector3(0, 4, -8);
    this.look = new THREE.Vector3();
    this.off = new THREE.Vector3(0, 3, -8); this.cy = 0; this.lag = new THREE.Vector3();
    this.t = 0;
    this.kick = 0;
  }
  /* After a warp: the camera starts where it was and sweeps to the new spot. */
  teleport(dx, dy, dz) { this.lag.set(dx, dy, dz); }
  shake(n) { this.shakeAmt = Math.min(1.6, this.shakeAmt + n); }
  snap(s) { this.yaw = s.yaw; this.off.set(-Math.sin(s.yaw) * 7, 2.3, -Math.cos(s.yaw) * 7); this.cy = s.y; this.pos.set(s.x - Math.sin(s.yaw) * 8, s.y + 3, s.z - Math.cos(s.yaw) * 8); }

  /* How far along the line from the car to the camera is clear of buildings (1 = all of it). */
  clearTo(city, x0, y0, z0, x1, y1, z1, r = 0.45, step = 0.35) {
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0, n = Math.max(2, Math.ceil(Math.hypot(dx, dy, dz) / step));
    for (let i = 1; i <= n; i++) {
      const t = i / n, y = y0 + dy * t;
      if (city.walls(x0 + dx * t, z0 + dz * t, r, _walls).some(b => y < b.h + 0.4 && y > (b.base || 0) - 0.5)) return Math.max(0, (i - 1.5) / n);
    }
    return 1;
  }
  update(s, dt, ctx) {
    this.t += dt;
    const speed = Math.hypot(s.vx, s.vz);
    const velYaw = Math.atan2(s.vx, s.vz);
    const fwdSpeed = s.vx * Math.sin(s.yaw) + s.vz * Math.cos(s.yaw);
    // follow travel direction when moving forward, the nose otherwise
    let target = speed > 6 && fwdSpeed > 0 ? velYaw : s.yaw;
    if (fwdSpeed < -2) target = wrapAngle(s.yaw);                 // reversing: stay behind the car
    target = wrapAngle(target + s.drift * 0.0);
    this.yaw = this.yaw + wrapAngle(target - this.yaw) * (1 - Math.exp(-(3.2 + speed * 0.04) * dt));

    const boost = ctx.boost ? 1 : 0;
    const dist = 6.6 + speed * (ctx.air ? 0.012 : 0.035) - boost * 1.6 + (s.onGround ? 0 : 1.2) + (ctx.dist || 0);
    const height = 2.15 + speed * (ctx.air ? 0.004 : 0.012) + (s.onGround ? 0 : 0.9) + (ctx.height || 0);
    // the camera rides on an offset from the car, smoothed -- so it never
    // falls behind at speed, but still swings and floats
    const kh = 1 - Math.exp(-9 * dt), kv = 1 - Math.exp(-5 * dt);
    const vyaw = this.yaw + (ctx.back ? Math.PI : 0);
    if (!!ctx.back !== !!this.wasBack) { this.wasBack = !!ctx.back; this.off.x = -Math.sin(vyaw) * dist; this.off.z = -Math.cos(vyaw) * dist; }
    this.off.x += (-Math.sin(vyaw) * dist - this.off.x) * kh;
    this.off.z += (-Math.cos(vyaw) * dist - this.off.z) * kh;
    this.off.y += (height - this.off.y) * kh;
    // aircraft: the camera rides at their height, not most of the way down
    this.cy += ((ctx.air ? s.y : s.y * 0.85) - this.cy) * (ctx.air ? 1 - Math.exp(-8 * dt) : kv);
    // mouse look: swing the offset round the car, and up or down -- straight
    // away, not through the springs, so it answers the hand
    let ox = this.off.x, oy = this.off.y, oz = this.off.z;
    const ly = ctx.lookYaw || 0, lp = (ctx.lookPitch || 0) + (ctx.pitch || 0);
    if (ly || lp) {
      const cb = Math.cos(ly), sb = Math.sin(ly);
      [ox, oz] = [ox * cb + oz * sb, -ox * sb + oz * cb];
      const hd = Math.hypot(ox, oz) || 1e-3, len = Math.hypot(hd, oy);
      const a = clamp(Math.atan2(oy, hd) + lp, -0.12, 1.25);
      const nh = len * Math.cos(a);
      ox *= nh / hd; oz *= nh / hd; oy = len * Math.sin(a);
    }
    // aircraft up among the towers: rather than diving in close (inside the
    // cabin), the camera climbs until it sees over whatever is behind
    if (ctx.city && ctx.air) {
      const raise = r => { const hd = Math.hypot(ox, oz) || 1e-3, len = Math.hypot(hd, oy), a = Math.min(1.45, Math.atan2(oy, hd) + r); return [ox * len * Math.cos(a) / hd, len * Math.sin(a), oz * len * Math.cos(a) / hd]; };
      let need = 0;
      for (const r of [0, 0.3, 0.6, 0.9, 1.2, 1.5]) {
        const [a, b, c] = raise(r);
        need = r;
        if (this.clearTo(ctx.city, s.x, s.y + 1.2, s.z, s.x + a, this.cy + b, s.z + c, 0.6, 1) >= 1) break;
      }
      this.rise = damp(this.rise || 0, need, need > (this.rise || 0) ? 7 : 1.5, dt);
      if (this.rise > 0.01) [ox, oy, oz] = raise(this.rise);
    }
    const want = new THREE.Vector3(s.x + ox, this.cy + oy, s.z + oz);
    // a touch of lag under hard acceleration sells the speed
    const acc = (speed - (this.lastSpeed ?? speed)) / Math.max(dt, 1e-3);
    this.lastSpeed = speed;
    this.accLag = damp(this.accLag || 0, clamp(acc * 0.06, -1.2, 1.5), 3, dt);
    want.x -= Math.sin(vyaw) * this.accLag; want.z -= Math.cos(vyaw) * this.accLag;

    // keep a clear line to the car: if a building is in the way (or the
    // camera would be inside one), come in in front of it at once, and ease
    // back out once the view is clear again
    if (ctx.city) {
      const fx0 = s.x, fy0 = s.y + 1.2, fz0 = s.z;
      const dx = want.x - fx0, dy = want.y - fy0, dz = want.z - fz0, L = Math.hypot(dx, dy, dz);
      // in: fast but continuous (an instant snap made the view jump about
      // when the line just grazed a corner); out: only as far as the line is
      // clear by a wider margin, so it doesn't flick in and out at an edge
      const clear = this.clearTo(ctx.city, fx0, fy0, fz0, want.x, want.y, want.z);
      const occ = this.occ ?? 1;
      if (clear < occ) this.occ = clear < occ - 0.5 && clear < 0.25 ? damp(occ, clear, 40, dt) : damp(occ, clear, 16, dt);
      else if (occ < 1) {
        const wide = this.clearTo(ctx.city, fx0, fy0, fz0, want.x, want.y, want.z, 1.3);
        this.occ = Math.max(occ, Math.min(damp(occ, 1, 2.2, dt), Math.max(wide, clear * 0.85)));
      }
      if (this.occ < 1) {
        const k = Math.max(this.occ, Math.min(1, 1.6 / (L || 1)));
        want.set(fx0 + dx * k, fy0 + dy * k, fz0 + dz * k);
      }
    }
    // a vehicle parked where the camera wants to be: rise up and over it
    let lift = 0;
    for (const o of ctx.blockers || []) {
      const d = Math.hypot(want.x - o.x, want.z - o.z), r = o.r + 1.2;
      if (d < r) lift = Math.max(lift, (o.h + 1.6) * (1 - d / r * 0.5));
    }
    this.lift = damp(this.lift || 0, lift, lift > (this.lift || 0) ? 10 : 2, dt);
    want.y = Math.max(want.y, s.y + this.lift);
    this.lag.multiplyScalar(Math.exp(-9 * (ctx.realDt || dt)));
    this.pos.copy(want).add(this.lag);

    const lookAhead = (3.5 + speed * 0.06) * (1 - Math.min(1, Math.abs(ly) / 1.2) * 0.7);
    const lyaw = vyaw + ly;
    this.look.set(s.x + Math.sin(lyaw) * lookAhead + this.lag.x, s.y + 1.0 + this.lag.y, s.z + Math.cos(lyaw) * lookAhead + this.lag.z);

    this.fov = damp(this.fov, 64 + smooth(10, 60, speed) * 14 + boost * 18 + (ctx.warpKick || 0) * 34, 4, dt);
    this.cam.fov = this.fov;

    this.shakeAmt = damp(this.shakeAmt, 0, 5, dt);
    const sh = this.shakeAmt * this.shakeAmt + boost * 0.025 + smooth(45, 75, speed) * 0.02;
    const n = (a, f) => Math.sin(this.t * f + a) * 0.6 + Math.sin(this.t * f * 2.31 + a * 2.0) * 0.4;
    this.cam.position.set(this.pos.x + n(1, 31) * sh * 0.35, this.pos.y + n(2, 37) * sh * 0.3, this.pos.z + n(3, 29) * sh * 0.35);
    this.cam.lookAt(this.look);
    // lean into hard turns, a little
    this.cam.rotateZ(clamp(-s.yawRate * speed * 0.0016, -0.05, 0.05));
    this.cam.updateProjectionMatrix();
    return this.cam;
  }
}
