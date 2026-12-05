/* Loads the .glb models and reshapes them for the engine.

   - Props become one merged geometry each, surface in vertex attributes,
     ready for InstancedMesh.
   - Vehicles become a rig: one merged body plus separate pieces for the
     things that move (wheels, turret, barrel, rotors, spotlight).
   - The player car keeps its real materials, remapped to the nicer ones. */

import * as THREE from "three";
import { GLTFLoader } from "../lib/jsm/loaders/GLTFLoader.js";

const loader = new GLTFLoader();
const cache = new Map();
const ANIM = /^(wheel_|turret|barrel|rotor|spotlight|popup|rocket|tl_)/;

const FLASH = { lightbar_red: 1, lightbar_blue: 2, signal_amber: 3 };
const TRAFFIC = { tl_red: 4, tl_amber: 5, tl_green: 6 };

export function loadGLB(name, base = "models/") {
  if (!cache.has(name)) cache.set(name, loader.loadAsync(`${base}${name}.glb?v=2`).then(g => g.scene));
  return cache.get(name);
}

/* Append one mesh's triangles into flat arrays, in `space` coordinates. */
function appendMesh(acc, mesh, toSpace, flashOverride) {
  const g = mesh.geometry, m = mesh.material;
  const pos = g.attributes.position, nrm = g.attributes.normal, idx = g.index;
  const mat = new THREE.Matrix4().multiplyMatrices(toSpace, mesh.matrixWorld);
  const nmat = new THREE.Matrix3().getNormalMatrix(mat);
  const base = acc.pos.length / 3;
  const v = new THREE.Vector3(), n = new THREE.Vector3();
  const col = m.color || new THREE.Color(1, 1, 1);
  const e = m.emissive ? m.emissive.clone().multiplyScalar(m.emissiveIntensity || 1) : new THREE.Color(0, 0, 0);
  const cls = flashOverride ?? FLASH[m.name] ?? 0;
  const lit = e.r + e.g + e.b > 0.001;
  for (let k = 0; k < pos.count; k++) {
    v.fromBufferAttribute(pos, k).applyMatrix4(mat);
    n.fromBufferAttribute(nrm, k).applyMatrix3(nmat).normalize();
    acc.pos.push(v.x, v.y, v.z); acc.nrm.push(n.x, n.y, n.z);
    acc.col.push(col.r, col.g, col.b);
    acc.rm.push(m.roughness ?? 0.6, m.metalness ?? 0);
    acc.emit.push(e.r, e.g, e.b, lit ? cls : 0);
  }
  if (idx) for (let k = 0; k < idx.count; k++) acc.idx.push(base + idx.getX(k));
  else for (let k = 0; k < pos.count; k++) acc.idx.push(base + k);
}
function newAcc() { return { pos: [], nrm: [], col: [], rm: [], emit: [], idx: [] }; }
function accToGeometry(acc) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(acc.pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(acc.nrm, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(acc.col, 3));
  g.setAttribute("aRM", new THREE.Float32BufferAttribute(acc.rm, 2));
  g.setAttribute("aEmit", new THREE.Float32BufferAttribute(acc.emit, 4));
  g.setIndex(acc.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(acc.idx, 1) : new THREE.Uint16BufferAttribute(acc.idx, 1));
  g.computeBoundingSphere(); g.computeBoundingBox();
  return g;
}

/* Merge everything under `root` into one geometry, root space. */
export async function propGeometry(name) {
  const scene = await loadGLB(name);
  scene.updateMatrixWorld(true);
  const acc = newAcc(), inv = new THREE.Matrix4().copy(scene.matrixWorld).invert();
  scene.traverse(o => {
    if (!o.isMesh) return;
    let cls;
    for (let p = o; p && p !== scene; p = p.parent) if (TRAFFIC[p.name]) cls = TRAFFIC[p.name];
    appendMesh(acc, o, inv, cls);
  });
  const geo = accToGeometry(acc);
  geo.userData = extrasOf(scene);
  return geo;
}

function extrasOf(scene) {
  let ex = {};
  scene.traverse(o => { if (o.userData && Object.keys(o.userData).length && !ex.kind) ex = o.userData; });
  return ex;
}

/* Vehicle rig template: merged body + named moving parts. */
export async function vehicleTemplate(name) {
  const scene = await loadGLB(name);
  scene.updateMatrixWorld(true);
  const root = scene.children[0] || scene;
  const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const body = newAcc(), parts = [];
  const isAnim = o => o !== root && ANIM.test(o.name);
  // which animated ancestor (if any) owns a mesh
  const owner = o => { for (let p = o.parent; p && p !== root; p = p.parent) if (isAnim(p)) return p; return null; };
  const partAcc = new Map();
  root.traverse(o => {
    if (o.isMesh) {
      // a single-primitive node is loaded as the Mesh itself, so it may be
      // the moving part rather than a child of one
      const own = isAnim(o) ? o : owner(o);
      if (!own) appendMesh(body, o, rootInv);
      else {
        if (!partAcc.has(own)) partAcc.set(own, newAcc());
        appendMesh(partAcc.get(own), o, new THREE.Matrix4().copy(own.matrixWorld).invert());
      }
    }
  });
  root.traverse(o => {
    if (!isAnim(o)) return;
    const parentAnim = owner(o);
    const rel = new THREE.Matrix4().copy(parentAnim ? parentAnim.matrixWorld : root.matrixWorld).invert().multiply(o.matrixWorld);
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    rel.decompose(p, q, s);
    // a mesh-node and its loader-made wrapper can share a name; keep one
    if (parts.some(x => x.name === o.name)) return;
    parts.push({ name: o.name, parent: parentAnim ? parentAnim.name : null, pos: p, quat: q,
                 geo: partAcc.has(o) ? accToGeometry(partAcc.get(o)) : null });
  });
  return { name, body: accToGeometry(body), parts, extras: extrasOf(scene) };
}

/* Build a live object from a template. Returns the group plus handles to
   its moving parts. */
export function instantiate(tpl, material) {
  const group = new THREE.Group();
  const bodyMesh = new THREE.Mesh(tpl.body, material);
  group.add(bodyMesh);
  const byName = {};
  const handles = { wheels: [], steer: [], rotors: [], turret: null, barrel: null, spotlight: null };
  for (const p of tpl.parts) {
    const o = new THREE.Object3D();
    o.name = p.name; o.position.copy(p.pos); o.quaternion.copy(p.quat);
    if (p.geo) o.add(new THREE.Mesh(p.geo, material));
    byName[p.name] = o;
  }
  for (const p of tpl.parts) (p.parent ? byName[p.parent] : group).add(byName[p.name]);
  for (const [n, o] of Object.entries(byName)) {
    if (/^wheel_\d+[LRC]$/.test(n)) { handles.wheels.push(o); if (/^wheel_0/.test(n)) handles.steer.push(o); }
    else if (n.startsWith("wheel_")) { /* a mesh piece inside a wheel: turns with it */ }
    else if (n.startsWith("rotor")) handles.rotors.push(o);
    else if (n === "turret") handles.turret = o;
    else if (n === "barrel") handles.barrel = o;
    else if (n === "spotlight") handles.spotlight = o;
    o.userData.base = o.quaternion.clone();
  }
  return { group, handles, body: bodyMesh };
}

/* The hero car: real scene graph, nicer materials, handles to animate. */
export async function playerCar(mats) {
  const scene = (await loadGLB("player")).clone(true);
  const h = { wheels: [], steer: [], popups: [], rocket: null, body: null, root: scene };
  scene.traverse(o => {
    if (o.isMesh) {
      const n = o.material.name;
      if (n === "paint_red") o.material = mats.paint;
      else if (n === "glass") o.material = mats.glass;
      else if (n === "chrome") o.material = mats.chrome;
      else { o.material = o.material.clone(); o.material.envMapIntensity = 1.2; }
    }
    if (/^wheel_(FL|FR|RL|RR)$/.test(o.name)) { h.wheels.push(o); if (/F[LR]$/.test(o.name)) h.steer.push(o); }
    if (/^popup_[LR]$/.test(o.name)) h.popups.push(o);
    if (o.name === "rocket") h.rocket = o;
    if (o.name === "body") h.body = o;
  });
  scene.updateMatrixWorld(true);
  if (h.body) for (const p of h.popups) h.body.attach(p);
  return h;
}

/* Positions + normals only, everything merged: the mirage hologram. */
export async function silhouette(name) {
  const scene = await loadGLB(name);
  scene.updateMatrixWorld(true);
  const acc = newAcc(), inv = new THREE.Matrix4().copy(scene.matrixWorld).invert();
  scene.traverse(o => { if (o.isMesh) appendMesh(acc, o, inv); });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(acc.pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(acc.nrm, 3));
  g.setIndex(acc.idx);
  return g;
}
