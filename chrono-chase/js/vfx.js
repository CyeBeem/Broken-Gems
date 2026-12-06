/* What police players' abilities look like, played the same on every
   screen in the round (the player who used it plays it straight away and
   sends it on). Nothing here changes the game: it only shows where things
   come from and where they go.

     toss    a real prop (spike strip, barrier, jersey block) or a small
             canister / dart / bolt flying from the vehicle to where it lands
     tether  a harpoon: a bolt flies out, then a cable holds between the two
     zap     a crackling arc from one point to another
     shock   a ring of air
     mirage  the time-warp trail
     spark / boom / dust */

import * as THREE from "three";
import { lerp, clamp } from "./util.js";

const SMALL = {
  canister: { s: [0.34, 0.34, 0.8], c: 0x3a3d44, glow: [1.4, 1.1, 0.5] },
  dart: { s: [0.1, 0.1, 0.55], c: 0xdddddd, glow: [0.5, 1.6, 2.2] },
  bolt: { s: [0.14, 0.14, 1.1], c: 0x9aa0a8, glow: null }
};

export class Vfx {
  /* where(nid): the live position of a unit or car, for tethers. */
  constructor(fx, scene, city, audio, where) {
    this.fx = fx; this.scene = scene; this.city = city; this.audio = audio; this.where = where;
    this.tosses = []; this.tethers = [];
    this.box = new THREE.BoxGeometry(1, 1, 1);
    this.mats = {};
  }
  mesh(o) {
    const P = this.city.propGeo && this.city.propGeo[o];
    if (P) return new THREE.Mesh(P, this.city.debrisMat);
    const S = SMALL[o] || SMALL.canister;
    const m = new THREE.Mesh(this.box, this.mats[o] || (this.mats[o] = new THREE.MeshStandardMaterial({ color: S.c, roughness: 0.4, metalness: 0.6 })));
    m.scale.set(S.s[0], S.s[1], S.s[2]);
    return m;
  }
  /* remote: it came from someone else, so play its sound here too (the
     player who used it already heard theirs). snd = [name, ...args]. */
  play(d, remote) {
    const fx = this.fx;
    if (remote && d.snd && this.audio && typeof this.audio[d.snd[0]] === "function") this.audio[d.snd[0]](...d.snd.slice(1));
    switch (d.k) {
      case "toss": {
        const m = this.mesh(d.o);
        m.position.set(d.a[0], d.a[1], d.a[2]);
        this.scene.add(m);
        this.tosses.push({ d, m, t: 0 });
        break;
      }
      case "tether": this.tethers.push({ d, t: 0 }); break;
      case "zap": {
        const [ax, ay, az] = d.a, [bx, by, bz] = d.b, col = d.pink ? [3, 0.6, 2.6] : [1.5, 2.5, 5];
        for (let n = 0; n < 2; n++) {
          const pts = [];
          for (let i = 0; i <= 8; i++) { const t = i / 8, j = i && i < 8 ? 1 : 0; pts.push({ x: lerp(ax, bx, t) + (Math.random() - 0.5) * 0.7 * j, y: lerp(ay, by, t) + (Math.random() - 0.5) * 0.5 * j, z: lerp(az, bz, t) + (Math.random() - 0.5) * 0.7 * j }); }
          fx.rib.add(pts, n ? 0.05 : 0.12, col[0], col[1], col[2], 1, 0.14);
        }
        for (const p of [d.a, d.b]) fx.glow.add({ x: p[0], y: p[1], z: p[2], vx: 0, vy: 0, vz: 0, life: 0.25, s0: 1.1, s1: 0.2, r: col[0], g: col[1], b: col[2], a: 1, shape: 0 });
        fx.spark(bx, by, bz, 8, null, d.pink ? [1, 0.4, 1] : [0.5, 0.8, 1]);
        break;
      }
      case "shock": fx.shockwave(d.x, d.y, d.z, !!d.pink); break;
      case "mirage": fx.mirage(d.path.map(p => ({ x: p[0], y: p[1], z: p[2], yaw: p[3] })), true); break;
      case "spark": fx.spark(d.x, d.y, d.z, d.n || 10, null, d.c || undefined); break;
      case "boom": fx.explosion(d.x, d.y, d.z, d.s || 0.5); break;
      case "dust": {
        const r = d.r || 2.5;
        for (let i = 0; i < 10; i++) {
          const a = i / 10 * Math.PI * 2;
          fx.smokePuff(d.x + Math.cos(a) * r, d.y + 0.2, d.z + Math.sin(a) * r, 1, { s0: 0.6, s1: 2.4, life: 0.9, c: 0.4, a: 0.35, spread: 0.3, vy: 0.8 });
        }
        break;
      }
    }
  }
  update(dt) {
    const fx = this.fx;
    this.tosses = this.tosses.filter(T => {
      const d = T.d;
      T.t += dt;
      const k = Math.min(1, T.t / d.t), [ax, ay, az] = d.a, [bx, by, bz] = d.b;
      // an arc (h up) -- or, with no lift, a fall that speeds up like a drop does
      const x = lerp(ax, bx, k), z = lerp(az, bz, k);
      const y = d.h ? lerp(ay, by, k) + d.h * 4 * k * (1 - k) : ay + (by - ay) * k * k;
      T.m.position.set(x, y, z);
      T.m.rotation.set((d.spin || 0) * (1 - k) * T.t * 6, (d.yaw || 0) + (d.twist || 0) * (1 - k), 0);
      if (SMALL[d.o]) {
        // small things fly nose first
        const k2 = Math.min(1, k + 0.02), y2 = d.h ? lerp(ay, by, k2) + d.h * 4 * k2 * (1 - k2) : ay + (by - ay) * k2 * k2;
        T.m.lookAt(lerp(ax, bx, k2), y2, lerp(az, bz, k2));
        const g = SMALL[d.o].glow;
        if (g) fx.glow.add({ x, y, z, vx: 0, vy: 0, vz: 0, life: 0.12, s0: 0.45, s1: 0.1, r: g[0], g: g[1], b: g[2], a: 1, shape: 0 });
      }
      if (k < 1) return true;
      this.scene.remove(T.m);
      if (d.land === "dust") this.play({ k: "dust", x: bx, y: by, z: bz, r: 1.2 });
      else if (d.land !== "none") fx.spark(bx, by + 0.2, bz, 6);
      return false;
    });
    this.tethers = this.tethers.filter(T => {
      const d = T.d;
      T.t += dt;
      const A = this.where(d.from), B = this.where(d.to);
      if (!A || !B || T.t > d.t || Math.hypot(B.x - A.x, B.z - A.z) > 46) return false;
      const ay = A.y + (d.ay ?? 1.2), by = B.y + 0.8;
      // the bolt is in the air for the first moments; then the cable is taut
      const fly = 0.22, k = Math.min(1, T.t / fly);
      const ex = lerp(A.x, B.x, k), ey = lerp(ay, by, k), ez = lerp(A.z, B.z, k);
      const sag = (1 - k) * 0 + clamp(Math.hypot(B.x - A.x, B.z - A.z) * 0.03, 0, 1.2) * (k < 1 ? 0.3 : 1);
      const pts = [];
      for (let i = 0; i <= 6; i++) { const t = i / 6; pts.push({ x: lerp(A.x, ex, t), y: lerp(ay, ey, t) - Math.sin(t * Math.PI) * sag, z: lerp(A.z, ez, t) }); }
      fx.rib.add(pts, 0.05, 1.6, 1.6, 1.7, 0.9, 0.02);
      if (k < 1) fx.glow.add({ x: ex, y: ey, z: ez, vx: 0, vy: 0, vz: 0, life: 0.05, s0: 0.5, s1: 0.3, r: 2, g: 2, b: 2.2, a: 1, shape: 0 });
      else if (!T.hit) { T.hit = true; fx.spark(B.x, by, B.z, 10); }
      return true;
    });
  }
  clear() {
    for (const T of this.tosses) this.scene.remove(T.m);
    this.tosses = []; this.tethers = [];
  }
}
