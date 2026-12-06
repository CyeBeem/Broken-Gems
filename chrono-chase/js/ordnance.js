/* Missiles you can see: loaded on the vehicles that carry them (rockets in
   the launcher's tubes, missiles on the rails), each one leaving its own
   tube or rail when it's fired, a body in the air on the way, and the rack
   filling back up one round at a time. Plus the gunship's heavy bomb. */

import * as THREE from "three";
import { mergeGeometries } from "../lib/jsm/utils/BufferGeometryUtils.js";

/* A missile along +z, 1 long, 1 wide (scaled per use): body, nose, fins. */
function missileGeo() {
  const body = new THREE.CylinderGeometry(0.5, 0.5, 0.8, 10); body.rotateX(Math.PI / 2); body.translate(0, 0, -0.1);
  const nose = new THREE.ConeGeometry(0.5, 0.2, 10); nose.rotateX(Math.PI / 2); nose.translate(0, 0, 0.4);
  const f1 = new THREE.BoxGeometry(1.9, 0.06, 0.16); f1.translate(0, 0, -0.42);
  const f2 = new THREE.BoxGeometry(0.06, 1.9, 0.16); f2.translate(0, 0, -0.42);
  return mergeGeometries([body.toNonIndexed(), nose.toNonIndexed(), f1.toNonIndexed(), f2.toNonIndexed()]);
}
/* The heavy bomb: fat body, blunt nose, a box tail. */
function bombGeo() {
  const body = new THREE.CylinderGeometry(0.5, 0.5, 0.62, 16); body.rotateX(Math.PI / 2);
  const nose = new THREE.SphereGeometry(0.5, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2); nose.rotateX(Math.PI / 2); nose.scale(1, 1, 0.55); nose.translate(0, 0, 0.31);
  const tail = new THREE.CylinderGeometry(0.5, 0.22, 0.2, 16); tail.rotateX(Math.PI / 2); tail.translate(0, 0, -0.41);
  const f1 = new THREE.BoxGeometry(1.15, 0.03, 0.2); f1.translate(0, 0, -0.42);
  const f2 = new THREE.BoxGeometry(0.03, 1.15, 0.2); f2.translate(0, 0, -0.42);
  const band = new THREE.CylinderGeometry(0.505, 0.505, 0.05, 16); band.rotateX(Math.PI / 2); band.translate(0, 0, 0.2);
  return mergeGeometries([body, nose.toNonIndexed ? nose.toNonIndexed() : nose, tail, f1, f2, band].map(g => g.index ? g.toNonIndexed() : g));
}

/* What each vehicle carries. parent: "barrel" for the launcher's tubes,
   otherwise the vehicle itself. Positions are in the model's own space,
   the round's middle; len and r its size. reload: seconds per round. */
const RACKS = {
  mlrs: { parent: "barrel", len: 1.1, r: 0.13, reload: 0.9, slots: [] },
  attackheli: { len: 1.05, r: 0.075, reload: 3.2, slots: [] },
  jet: { len: 2.9, r: 0.085, reload: 5, slots: [[3.2, 0.9, -0.66], [-3.2, 0.9, -0.66]] },
  gunship: { len: 3.2, r: 0.3, reload: 16, slots: [[9.2, 3.75, 2.6], [-9.2, 3.75, 2.6]] }
};
// eight tubes, the rockets' noses just out of the mouths -- fired top row first
for (let j = 1; j >= 0; j--) for (let i = 0; i < 4; i++) RACKS.mlrs.slots.push([-0.75 + i * 0.5, 0.25 + j * 0.5, 3.2 + 0.25 - 0.55]);
// the attack helicopter: two on each wing's rail, the outer pair first
for (const x of [0.92, 0.78]) for (const k of [1, -1]) RACKS.attackheli.slots.push([k * 1.05 * x, 1.05 * 1.23, 1.05 * -0.3]);

export const MEGA = { len: 16, r: 4.2 };          // the heavy bomb: the size of a building

const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _m = new THREE.Matrix4(), _z = new THREE.Vector3(0, 0, 1);

export class Ordnance {
  constructor(scene) {
    this.scene = scene;
    this.geo = missileGeo();
    this.mat = new THREE.MeshStandardMaterial({ color: 0xd9d6cc, roughness: 0.45, metalness: 0.35, emissive: 0x3a3a36 });
    // in the air: one instanced mesh for every missile and rocket
    this.fly = new THREE.InstancedMesh(this.geo, this.mat, 64);
    this.fly.count = 0; this.fly.frustumCulled = false;
    scene.add(this.fly);
    this.bombMat = new THREE.MeshStandardMaterial({ color: 0x3d4430, roughness: 0.6, metalness: 0.3, emissive: 0x1a1d14 });
    this.bombs = new THREE.InstancedMesh(bombGeo(), this.bombMat, 4);
    this.bombs.count = 0; this.bombs.frustumCulled = false;
    scene.add(this.bombs);
  }
  /* The unit's rack, built on first use: { def, meshes, n, t }. */
  rack(u) {
    if (u.rack !== undefined) return u.rack;
    const def = RACKS[u.type];
    if (!def || !u.obj) return (u.rack = null);
    const parent = def.parent === "barrel" ? u.h && u.h.barrel : u.obj;
    if (!parent) return (u.rack = null);
    const meshes = def.slots.map(p => {
      const m = new THREE.Mesh(this.geo, this.mat);
      m.position.set(p[0], p[1], p[2]); m.scale.set(def.r * 2, def.r * 2, def.len);
      parent.add(m);
      return m;
    });
    return (u.rack = { def, meshes, n: meshes.length, t: 0 });
  }
  /* Rounds come back one at a time. */
  step(u, dt) {
    const R = this.rack(u);
    if (!R) return;
    if (R.n < R.meshes.length) { R.t += dt; if (R.t >= R.def.reload) { R.t = 0; R.n++; } }
    else R.t = 0;
    const first = R.meshes.length - R.n;          // the ones before this have gone
    R.meshes.forEach((m, i) => { m.visible = i >= first; });
  }
  /* Take the next round off the rack: where it leaves from and which way
     it points (world). Null if the unit carries no rack. */
  take(u) {
    const R = this.rack(u);
    if (!R) return null;
    if (R.n <= 0) R.n = R.meshes.length;           // (fired faster than it reloads: it never shows an empty rack firing)
    const i = R.meshes.length - R.n, m = R.meshes[i];
    R.n--; R.t = 0;
    m.visible = false;
    m.updateWorldMatrix(true, false);
    const p = new THREE.Vector3(0, 0, 0.5).applyMatrix4(m.matrixWorld);           // the nose
    const d = _z.clone().transformDirection(m.matrixWorld);
    return { x: p.x, y: p.y, z: p.z, dx: d.x, dy: d.y, dz: d.z };
  }
  /* Draw everything in the air. at(s, out) gives a shell's position. */
  draw(shots, at) {
    let n = 0, b = 0;
    const P = {}, Q = {};
    for (const s of shots) {
      if (s.kind === "missile") {
        if (n >= 64) continue;
        _v.set(s.dx, s.dy, s.dz).normalize();
        _q.setFromUnitVectors(_z, _v);
        const L = s.big ? 3.2 : 1.7, R = s.big ? 0.3 : 0.17;
        _m.compose(_s.set(s.x, s.y, s.z), _q, new THREE.Vector3(R * 2, R * 2, L));
        this.fly.setMatrixAt(n++, _m);
      } else if (s.kind === "shell" && s.o && (s.o.k === "mrl" || s.o.k === "rocket" || s.o.k === "mega")) {
        const k = Math.max(0, Math.min(1, 1 - s.t / s.T));
        at(s, k, P); at(s, Math.min(1, k + 0.01), Q);
        _v.set(Q.x - P.x, Q.y - P.y, Q.z - P.z);
        if (_v.lengthSq() < 1e-8) _v.set(0, -1, 0);
        _q.setFromUnitVectors(_z, _v.normalize());
        if (s.o.k === "mega") {
          if (b >= 4) continue;
          _m.compose(_s.set(P.x, P.y, P.z), _q, new THREE.Vector3(MEGA.r * 2, MEGA.r * 2, MEGA.len));
          this.bombs.setMatrixAt(b++, _m);
        } else {
          if (n >= 64) continue;
          const L = s.o.k === "mrl" ? 1.6 : 1.2, R = s.o.k === "mrl" ? 0.26 : 0.14;
          _m.compose(_s.set(P.x, P.y, P.z), _q, new THREE.Vector3(R * 2, R * 2, L));
          this.fly.setMatrixAt(n++, _m);
        }
      }
    }
    this.fly.count = n; this.fly.instanceMatrix.needsUpdate = true;
    this.bombs.count = b; this.bombs.instanceMatrix.needsUpdate = true;
  }
}
