/* Visual effects. Everything here is pooled into a handful of meshes:

     particles   two instanced billboard batches (additive glow, alpha smoke)
     ribbons     camera-facing strips: lightning, tracers, light trails
     skids       ring buffer of tyre marks on the road
     ghosts      instanced hologram copies of the car (time warp mirage)
     flames      the rocket burner under the car
     markers     pulsing danger rings on the ground (incoming artillery)
     debris      props knocked flying, as real tumbling meshes */

import * as THREE from "three";
import { U, ghostMaterial } from "./materials.js";
import { clamp } from "./util.js";

const TMP = new THREE.Vector3(), TMP2 = new THREE.Vector3();

// ── billboard particles ─────────────────────────────────────────────────────
/* One 2x2 atlas of billowy puffs, baked once at load: layered value noise
   pushed through a round falloff, so smoke and fire have real structure
   instead of a blurred disc. R = density. */
let PUFFS = null;
function puffAtlas() {
  if (PUFFS) return PUFFS;
  const S = 128, N = S * 2, data = new Uint8Array(N * N * 4);
  const hash = (x, y, s) => { const v = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453; return v - Math.floor(v); };
  const vnoise = (x, y, s, per) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const w = (i, j) => hash(((xi + i) % per + per) % per, ((yi + j) % per + per) % per, s);
    return (w(0, 0) * (1 - u) + w(1, 0) * u) * (1 - v) + (w(0, 1) * (1 - u) + w(1, 1) * u) * v;
  };
  for (let cell = 0; cell < 4; cell++) {
    const ox = (cell & 1) * S, oy = (cell >> 1) * S, seed = cell * 13.7 + 1;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const px = x / S, py = y / S, dx = px - 0.5, dy = py - 0.5, r = Math.sqrt(dx * dx + dy * dy) * 2;
      let f = 0, amp = 0.5, fr = 4;
      for (let o = 0; o < 5; o++) { f += amp * vnoise(px * fr, py * fr, seed + o, fr); amp *= 0.5; fr *= 2; }
      // billow: the noise pushes the rim in and out so no puff is a circle,
      // and the density fades to nothing well inside the quad
      const rw = r + (f - 0.5) * 0.6;
      const body = Math.exp(-rw * rw * 2.6);
      const edge = 1 - Math.min(1, Math.max(0, (r - 0.7) / 0.28));
      let d = body * (0.15 + f * 1.25) * edge * edge;
      d = Math.max(0, Math.min(1, d * 1.15));
      const i = ((oy + y) * N + ox + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = Math.round(d * 255); data[i + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return (PUFFS = t);
}

/* Shapes: 0 glow (tight core, short halo), 1 smoke (textured, lit from
   above), 2 spark (stretched along its own motion), 3 flame (textured,
   white-hot where it's thickest). */
class Particles {
  constructor(scene, cap, additive) {
    this.cap = cap; this.n = 0;
    this.p = [];
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);   // xyz, size
    this.aCol = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);   // rgb, alpha
    this.aMisc = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);  // rotation, shape, seed
    this.aVel = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);   // velocity, life fraction
    for (const a of [this.aPos, this.aCol, this.aMisc, this.aVel]) a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("iPos", this.aPos); g.setAttribute("iCol", this.aCol); g.setAttribute("iMisc", this.aMisc); g.setAttribute("iVel", this.aVel);
    g.instanceCount = 0;
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      fog: !additive,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uPuff: { value: null } }]),
      vertexShader: `
        attribute vec4 iPos; attribute vec4 iCol; attribute vec3 iMisc; attribute vec4 iVel;
        varying vec4 vCol; varying vec2 vUv; varying float vShape; varying vec2 vCell; varying vec2 vLight; varying float vT;
        #include <fog_pars_vertex>
        void main(){
          vCol = iCol; vUv = position.xy + 0.5; vShape = iMisc.y; vT = iVel.w;
          float cid = floor(iMisc.z * 4.0);                 // which puff, fixed for its life
          vCell = vec2(mod(cid, 2.0), floor(cid / 2.0)) * 0.5;
          vec4 mv = modelViewMatrix * vec4(iPos.xyz, 1.0);
          vec2 q;
          if (iMisc.y > 1.5 && iMisc.y < 2.5) {
            // spark: a streak along where it's going, as long as ~1/25 s of travel
            vec2 v = (modelViewMatrix * vec4(iVel.xyz, 0.0)).xy;
            float L = length(v);
            vec2 ax = L > 1e-3 ? v / L : vec2(0.0, 1.0);
            q = ax * position.y * (iPos.w + L * 0.04) + vec2(ax.y, -ax.x) * position.x * iPos.w;   // (keeps the winding: a mirrored quad gets culled)
          } else if (iMisc.y > 2.5 && iMisc.y < 3.5) {
            // flame: stays upright and stretches up with how fast it rises; the base stays put
            float up = (modelViewMatrix * vec4(iVel.xyz, 0.0)).y;
            float st = 1.0 + clamp(up * 0.1, 0.0, 0.6) * (0.6 + iMisc.z * 0.8);   // not every tongue the same height
            q = vec2(position.x, (position.y + 0.5) * st - 0.5) * iPos.w;
            vLight = vec2(fract(iMisc.z * 9.7) > 0.5 ? 1.0 : -1.0, 0.0);    // mirror half of them
          } else {
            float c = cos(iMisc.x), s = sin(iMisc.x);
            q = mat2(c, -s, s, c) * position.xy * iPos.w;
            vLight = mat2(c, s, -s, c) * vec2(0.0, 1.0);    // screen-up, in the puff's own texture space
          }
          mv.xy += q;
          gl_Position = projectionMatrix * mv;
          vec4 mvPosition = mv;
          #include <fog_vertex>
        }`,
      fragmentShader: `
        uniform sampler2D uPuff;
        varying vec4 vCol; varying vec2 vUv; varying float vShape; varying vec2 vCell; varying vec2 vLight; varying float vT;
        #include <fog_pars_fragment>
        float puff(vec2 uv){ return texture2D(uPuff, vCell + clamp(uv, 0.004, 0.996) * 0.5).r; }
        void main(){
          vec2 d = vUv - 0.5; float r = length(d) * 2.0;
          vec3 col = vCol.rgb; float a;
          if (vShape < 0.5) {                                                       // glow: hot core, short halo
            a = (exp(-r * r * 9.0) * 0.85 + pow(max(0.0, 1.0 - r), 3.0) * 0.3) * step(r, 1.0);
          } else if (vShape < 1.5) {                                                // smoke
            float den = puff(vUv);
            // thins out as it ages: the wisps go first
            den = clamp((den - vT * 0.35) / (1.0 - vT * 0.35), 0.0, 1.0);
            float up = puff(vUv + vLight * 0.07);
            float lit = clamp(0.5 + (den - up) * 1.6, 0.0, 1.0);
            col *= mix(0.75, 1.2, lit);
            a = smoothstep(0.0, 0.65, den);
          } else if (vShape < 2.5) {                                                // spark streak
            a = 1.0 - smoothstep(0.45, 1.0, r);
            col += col * (1.0 - smoothstep(0.0, 0.5, r)) * 1.5;
          } else if (vShape < 3.5) {                                                // flame
            // pinch the top into a tongue
            vec2 fu = vec2(0.5 + (vUv.x - 0.5) * vLight.x * (1.0 + vUv.y * vUv.y * 0.7), vUv.y);
            float den = min(1.0, puff(fu) * 1.45) * (1.0 - smoothstep(0.6, 1.0, vUv.y) * 0.4);
            den = clamp((den - vT * 0.5) / (1.0 - vT * 0.5), 0.0, 1.0);
            a = smoothstep(0.02, 0.45, den);
            // drawn over, not added: a fireball stays orange with a hot heart instead of piling up into white
            col = col * vec3(1.0, 0.85, 0.75) * (0.09 + den * 0.2) * mix(0.55, 1.0, smoothstep(0.08, 0.5, den))     // sooty, darker rim
                + vec3(1.0, 0.6, 0.22) * smoothstep(0.5, 0.95, den) * 1.3 * (1.0 - vT);
          } else a = step(max(abs(d.x), abs(d.y)), 0.45);                          // chunk
          gl_FragColor = vec4(col, vCol.a * a);
          #include <fog_fragment>
        }`
    });
    m.uniforms.uPuff.value = puffAtlas();
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 5 : 4;
    scene.add(this.mesh);
  }
  add(o) {
    if (o.shape === 3 && this.fireSink) return this.fireSink.add(o);   // flames get their own batch
    if (this.p.length >= this.cap) this.p.shift();
    o.age = 0; o.rot = o.rot ?? Math.random() * 6.28; o.seed = Math.random() * 0.999;
    o.spin = o.spin ?? (o.shape === 1 || o.shape === 3 ? (Math.random() - 0.5) * 1.2 : 0);   // puffs curl slowly as they go
    this.p.push(o);
    return o;
  }
  update(dt) {
    const P = this.p;
    let w = 0;
    for (let k = 0; k < P.length; k++) {
      const q = P[k];
      q.age += dt;
      if (q.age >= q.life) continue;
      q.vy -= (q.grav || 0) * dt;
      const dr = Math.exp(-(q.drag || 0) * dt);
      q.vx *= dr; q.vy *= dr; q.vz *= dr;
      q.x += q.vx * dt; q.y += q.vy * dt; q.z += q.vz * dt;
      if (q.floor !== undefined && q.y < q.floor) { q.y = q.floor; q.vy *= -0.3; q.vx *= 0.7; q.vz *= 0.7; }
      q.rot += q.spin * dt;
      P[w++] = q;
    }
    P.length = w;
    const n = Math.min(P.length, this.cap);
    for (let k = 0; k < n; k++) {
      const q = P[k], t = q.age / q.life;
      const size = q.s0 + (q.s1 - q.s0) * t;
      const fade = q.fadeIn ? Math.min(1, t / q.fadeIn) * (1 - t) : (1 - t) * (1 - t);
      this.aPos.setXYZW(k, q.x, q.y, q.z, size);
      const r = q.r1 !== undefined ? q.r + (q.r1 - q.r) * t : q.r, g = q.g1 !== undefined ? q.g + (q.g1 - q.g) * t : q.g, b = q.b1 !== undefined ? q.b + (q.b1 - q.b) * t : q.b;
      this.aCol.setXYZW(k, r, g, b, q.a * fade);
      this.aMisc.setXYZ(k, q.rot, q.shape || 0, q.seed);
      this.aVel.setXYZW(k, q.vx, q.vy, q.vz, t);
    }
    this.mesh.geometry.instanceCount = n;
    if (n) { this.aPos.needsUpdate = true; this.aCol.needsUpdate = true; this.aMisc.needsUpdate = true; this.aVel.needsUpdate = true; }
  }
}

// ── camera-facing ribbons (lightning, tracers) ──────────────────────────────
class Ribbons {
  constructor(scene, cap = 600) {
    this.cap = cap;
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(cap * 4 * 3); this.col = new Float32Array(cap * 4 * 4);
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("color", new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    const idx = [];
    for (let k = 0; k < cap; k++) idx.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3);
    g.setIndex(idx);
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 6;
    scene.add(this.mesh);
    this.items = [];
    this.n = 0;
  }
  /* A strip through points, w wide, colour rgb, alpha a. Lives one frame
     unless life is given. */
  add(points, w, r, g, b, a, life = 0) { this.items.push({ points, w, r, g, b, a, life, age: 0 }); }
  update(dt, cam) {
    let q = 0;
    const camPos = cam.position;
    const keep = [];
    for (const it of this.items) {
      const fade = it.life ? 1 - it.age / it.life : 1;
      const pts = it.points;
      for (let k = 0; k < pts.length - 1 && q < this.cap; k++) {
        const p0 = pts[k], p1 = pts[k + 1];
        TMP.set(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z);
        TMP2.set((p0.x + p1.x) / 2 - camPos.x, (p0.y + p1.y) / 2 - camPos.y, (p0.z + p1.z) / 2 - camPos.z);
        TMP.cross(TMP2).normalize().multiplyScalar(it.w * (p0.w ?? 1) * 0.5);
        const o = q * 12;
        this.pos[o] = p0.x - TMP.x; this.pos[o + 1] = p0.y - TMP.y; this.pos[o + 2] = p0.z - TMP.z;
        this.pos[o + 3] = p0.x + TMP.x; this.pos[o + 4] = p0.y + TMP.y; this.pos[o + 5] = p0.z + TMP.z;
        this.pos[o + 6] = p1.x + TMP.x; this.pos[o + 7] = p1.y + TMP.y; this.pos[o + 8] = p1.z + TMP.z;
        this.pos[o + 9] = p1.x - TMP.x; this.pos[o + 10] = p1.y - TMP.y; this.pos[o + 11] = p1.z - TMP.z;
        const a0 = it.a * fade * (p0.a ?? 1), a1 = it.a * fade * (p1.a ?? 1);
        const c = q * 16;
        for (let v = 0; v < 4; v++) { this.col[c + v * 4] = it.r; this.col[c + v * 4 + 1] = it.g; this.col[c + v * 4 + 2] = it.b; this.col[c + v * 4 + 3] = v < 2 ? a0 : a1; }
        q++;
      }
      it.age += dt;
      if (it.life && it.age < it.life) keep.push(it);
    }
    this.items = keep;
    // zero the rest
    for (let k = q; k < this.n; k++) for (let j = 0; j < 12; j++) this.pos[k * 12 + j] = 0;
    this.n = q;
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.geometry.attributes.color.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, Math.max(q, 1) * 6);
  }
}

// ── skid marks ──────────────────────────────────────────────────────────────
class Skids {
  constructor(scene, cap = 1600) {
    this.cap = cap; this.head = 0;
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(cap * 4 * 3); this.alpha = new Float32Array(cap * 4);
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aA", new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    const idx = [];
    for (let k = 0; k < cap; k++) idx.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3);
    g.setIndex(idx);
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: true,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog]),
      vertexShader: `attribute float aA; varying float vA;
#include <fog_pars_vertex>
        void main(){ vA = aA; vec4 mvPosition = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mvPosition;
#include <fog_vertex>
 }`,
      fragmentShader: `varying float vA;
#include <fog_pars_fragment>
        void main(){ gl_FragColor = vec4(0.01, 0.01, 0.012, vA * 0.75);
#include <fog_fragment>
 }`,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    });
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 1;
    scene.add(this.mesh);
    this.last = [null, null, null, null];
  }
  /* Lay a mark from the last point for this wheel to here. */
  mark(id, x, z, y, strength) {
    const prev = this.last[id];
    this.last[id] = { x, z };
    if (!prev || strength <= 0.02) { if (strength <= 0.02) this.last[id] = null; return; }
    const dx = x - prev.x, dz = z - prev.z, l = Math.hypot(dx, dz);
    if (l < 0.05 || l > 6) return;
    const nx = -dz / l * 0.11, nz = dx / l * 0.11, k = this.head;
    const o = k * 12;
    const h = y + 0.02;
    this.pos.set([prev.x - nx, h, prev.z - nz, prev.x + nx, h, prev.z + nz, x + nx, h, z + nz, x - nx, h, z - nz], o);
    this.alpha.set([strength, strength, strength, strength], k * 4);
    this.head = (k + 1) % this.cap;
    const g = this.mesh.geometry;
    g.attributes.position.needsUpdate = true; g.attributes.aA.needsUpdate = true;
  }
  clear() { this.pos.fill(0); this.mesh.geometry.attributes.position.needsUpdate = true; this.last = [null, null, null, null]; }
}

// ── the effects hub ─────────────────────────────────────────────────────────
export class FX {
  constructor(scene, quality, ghostGeo) {
    this.scene = scene; this.q = quality;
    const lo = quality === "low";
    this.glow = new Particles(scene, lo ? 700 : 1600, true);
    this.smoke = new Particles(scene, lo ? 400 : 900, false);
    this.fire = new Particles(scene, lo ? 300 : 700, false);
    this.fire.mesh.renderOrder = 4.5;
    this.glow.fireSink = this.fire;
    this.rib = new Ribbons(scene);
    this.skids = new Skids(scene, lo ? 800 : 1600);
    this.density = lo ? 0.55 : 1;
    // mirage ghosts
    this.ghostMat = ghostMaterial(0x3fe6ff);
    this.ghostMatPink = ghostMaterial(0xff3fd2);
    const cap = 18;
    const gg = ghostGeo.clone();
    this.ghostAlpha = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
    gg.setAttribute("aAlpha", this.ghostAlpha);
    this.ghosts = new THREE.InstancedMesh(gg, this.ghostMat, cap);
    this.ghosts.count = 0; this.ghosts.frustumCulled = false; this.ghosts.renderOrder = 7;
    scene.add(this.ghosts);
    const gp = ghostGeo.clone();
    this.ghostAlpha2 = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
    gp.setAttribute("aAlpha", this.ghostAlpha2);
    this.ghosts2 = new THREE.InstancedMesh(gp, this.ghostMatPink, cap);
    this.ghosts2.count = 0; this.ghosts2.frustumCulled = false; this.ghosts2.renderOrder = 7;
    scene.add(this.ghosts2);
    this.mirages = [];
    // rocket burner
    this.flame = makeFlame();
    scene.add(this.flame);
    // danger markers
    this.markers = [];
    // one quad per marker; the whole target is drawn in the shader, crisp at any size
    this.markerGeo = new THREE.PlaneGeometry(2.3, 2.3); this.markerGeo.rotateX(-Math.PI / 2);
    this.markerMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      uniforms: { uK: { value: 0 }, uTime: U.time },
      vertexShader: `varying vec2 vP; void main(){ vP = position.xz / 1.15; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec2 vP; uniform float uK; uniform float uTime;
        float ring(float d, float r, float w){ float aa = fwidth(d) * 1.2; return 1.0 - smoothstep(w - aa, w + aa, abs(d - r)); }
        void main(){
          float d = length(vP), a = atan(vP.y, vP.x);
          vec3 red = vec3(1.0, 0.12, 0.16);
          float pulse = 0.65 + 0.35 * sin(uTime * 14.0 + uK * 10.0);
          float c = ring(d, 0.86, 0.018) * pulse;                                  // outer edge
          c += ring(d, 0.86 * (1.0 - uK) + 0.02, 0.012) * 0.9;                     // closing ring: when it lands
          c += (1.0 - smoothstep(0.86 * uK - 0.02, 0.86 * uK, d)) * 0.18 * uK;     // filling danger
          float tick = step(0.9, abs(cos(a * 2.0))) * step(0.7, d) * step(d, 0.8);  // four crosshair ticks
          c += tick * 0.8;
          c += (1.0 - smoothstep(0.0, 0.05, d)) * 0.8;                              // centre dot
          c *= 1.0 - smoothstep(0.9, 0.95, d);
          gl_FragColor = vec4(red * c * 1.6, c);
        }`
    });
    // debris
    this.debris = [];
    // explosion lights
    this.lights = [0, 1].map(() => { const l = new THREE.PointLight(0xff8a3a, 0, 30, 1.6); scene.add(l); return l; });
    this.lightT = [0, 0];
  }

  // ── emitters ──
  spark(x, y, z, n, dir, color = [1, 0.75, 0.35]) {
    n = Math.round(n * this.density);
    for (let k = 0; k < n; k++) {
      const sp = 4 + Math.random() * 10;
      this.glow.add({ x, y, z, vx: (dir ? dir.x : 0) * sp * 0.6 + (Math.random() - 0.5) * sp, vy: Math.random() * sp * 0.7 + 1,
        vz: (dir ? dir.z : 0) * sp * 0.6 + (Math.random() - 0.5) * sp, life: 0.25 + Math.random() * 0.4, s0: 0.12, s1: 0.03,
        r: color[0] * 3, g: color[1] * 3, b: color[2] * 3, a: 1, grav: 18, drag: 1.5, shape: 2, floor: 0.02 });
    }
  }
  smokePuff(x, y, z, n, opts = {}) {
    n = Math.round(n * this.density);
    for (let k = 0; k < n; k++) {
      const c = opts.c ?? 0.25;
      this.smoke.add({ x: x + (Math.random() - 0.5) * (opts.spread ?? 0.6), y, z: z + (Math.random() - 0.5) * (opts.spread ?? 0.6),
        vx: (opts.vx ?? 0) + (Math.random() - 0.5) * 2, vy: (opts.vy ?? 1.2) + Math.random(), vz: (opts.vz ?? 0) + (Math.random() - 0.5) * 2,
        life: (opts.life ?? 1.6) * (0.7 + Math.random() * 0.6), s0: opts.s0 ?? 0.8, s1: opts.s1 ?? 3.2,
        r: c, g: c, b: c * 1.08, a: opts.a ?? 0.35, drag: 1.2, shape: 1, fadeIn: 0.15 });
    }
  }
  tyreSmoke(x, y, z, vx, vz, strength) {
    if (Math.random() > strength * this.density) return;
    this.smoke.add({ x, y: y + 0.25, z, vx: vx * 0.25 + (Math.random() - 0.5) * 1.5, vy: 0.6 + Math.random() * 0.8, vz: vz * 0.25 + (Math.random() - 0.5) * 1.5,
      life: 1.4 + Math.random(), s0: 0.6, s1: 3.6, r: 0.55, g: 0.52, b: 0.6, a: 0.22 * strength + 0.06, drag: 2.0, shape: 1, fadeIn: 0.1 });
  }
  explosion(x, y, z, size = 1) {
    const n = Math.round(26 * size * this.density);
    for (let k = 0; k < n; k++) {
      const a = Math.random() * 6.28, e = Math.random() * 1.2, sp = (5 + Math.random() * 14) * size;
      this.glow.add({ x, y: y + 0.5, z, vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp + 2, vz: Math.sin(a) * Math.cos(e) * sp,
        life: 0.35 + Math.random() * 0.5, s0: 1.4 * size, s1: 0.4, r: 5, g: 2.4, b: 0.6, r1: 2.5, g1: 0.5, b1: 0.1, a: 1, drag: 3, grav: 2, shape: 3 });
    }
    this.spark(x, y + 0.5, z, 36 * size);
    // fireball: big soft balls that swell, rise and cool
    for (let k = 0; k < 10 * size * this.density; k++) {
      const a = Math.random() * 6.28, r = Math.random() * 1.6 * size;
      this.glow.add({ x: x + Math.cos(a) * r, y: y + 0.6 + Math.random() * size, z: z + Math.sin(a) * r, vx: Math.cos(a) * 3, vy: 3 + Math.random() * 4, vz: Math.sin(a) * 3,
        life: 0.6 + Math.random() * 0.5, s0: 2.2 * size, s1: 4.2 * size, r: 4.2, g: 1.9, b: 0.5, r1: 1.2, g1: 0.25, b1: 0.05, a: 1, drag: 2.2, shape: 3 });
    }
    // smoke that rolls up out of it
    this.smokePuff(x, y + 1.2, z, 18 * size, { s0: 2 * size, s1: 8 * size, life: 3.2, c: 0.07, a: 0.6, spread: 2.5 * size, vy: 4 });
    this.smokePuff(x, y + 0.3, z, 8 * size, { s0: 1.5, s1: 5 * size, life: 2.2, c: 0.2, a: 0.35, spread: 4 * size, vy: 0.6 });
    // the flash
    this.glow.add({ x, y: y + 1, z, vx: 0, vy: 0, vz: 0, life: 0.18, s0: 12 * size, s1: 18 * size, r: 5, g: 3.6, b: 2.2, a: 1, shape: 0 });
    // a ring of fire hugging the ground
    for (let k = 0; k < 28 * this.density; k++) {
      const a = (k / 28) * 6.28;
      this.glow.add({ x, y: y + 0.3, z, vx: Math.cos(a) * 18 * size, vy: 0.4, vz: Math.sin(a) * 18 * size, life: 0.4, s0: 1.3 * size, s1: 0.3, r: 4, g: 1.6, b: 0.4, a: 1, drag: 4, shape: 3 });
    }
    // burning bits arcing out
    for (let k = 0; k < 8 * size * this.density; k++) {
      const a = Math.random() * 6.28, sp = 6 + Math.random() * 10;
      this.glow.add({ x, y: y + 1, z, vx: Math.cos(a) * sp, vy: 6 + Math.random() * 8, vz: Math.sin(a) * sp, life: 1 + Math.random() * 0.6, s0: 0.22, s1: 0.08,
        r: 4, g: 1.8, b: 0.5, a: 1, grav: 16, drag: 0.4, shape: 2, floor: 0.05 });
    }
    // a light that flares and dies
    const k = this.lightT[0] < this.lightT[1] ? 0 : 1;
    this.lights[k].position.set(x, y + 2, z); this.lightT[k] = 0.5; this.lights[k].userData.peak = 220 * size;
  }
  muzzle(x, y, z) {
    this.glow.add({ x, y, z, vx: 0, vy: 0, vz: 0, life: 0.06, s0: 1.2, s1: 0.6, r: 6, g: 4, b: 1.6, a: 1, shape: 0 });
  }
  tracer(a, b, color = [1, 0.8, 0.4]) { this.rib.add([a, b], 0.12, color[0] * 3, color[1] * 3, color[2] * 3, 1, 0.06); }

  /* Water fountain from a burst hydrant. Called each frame while it runs. */
  spray(x, z, t) {
    for (let k = 0; k < 3 * this.density; k++) {
      this.smoke.add({ x: x + (Math.random() - 0.5) * 0.3, y: 0.6, z: z + (Math.random() - 0.5) * 0.3,
        vx: (Math.random() - 0.5) * 2.5, vy: 9 + Math.random() * 4, vz: (Math.random() - 0.5) * 2.5,
        life: 1.4, s0: 0.25, s1: 0.9, r: 0.55, g: 0.7, b: 0.95, a: 0.5 * t, grav: 14, drag: 0.4, shape: 1, floor: 0.05 });
    }
  }

  /* Lightning from the car to the road, and an arc trail behind it. */
  lightning(car, t, strength) {
    const fx = Math.sin(car.yaw), fz = Math.cos(car.yaw);
    const bolts = Math.round((2 + Math.random() * 2) * this.density);
    for (let b = 0; b < bolts; b++) {
      const side = Math.random() < 0.5 ? -1 : 1, along = (Math.random() - 0.5) * 3.6;
      const sx = car.x + fx * along + fz * side * 0.95, sz = car.z + fz * along - fx * side * 0.95, sy = car.y + 0.5 + Math.random() * 0.6;
      const ex = sx + fz * side * (1 + Math.random() * 3) - fx * Math.random() * 3, ez = sz - fx * side * (1 + Math.random() * 3) - fz * Math.random() * 3;
      const pts = jag(sx, sy, sz, ex, car.y + 0.02, ez, 7, 0.55);
      this.rib.add(pts, 0.09 + Math.random() * 0.05, 1.6, 3.2, 5.0, strength, 0.09);
      this.rib.add(pts, 0.45, 0.2, 0.6, 1.4, strength * 0.35, 0.09);
      if (Math.random() < 0.5) this.spark(ex, car.y + 0.05, ez, 3, null, [0.6, 0.9, 1]);
    }
    if (Math.random() < 0.7 * this.density) this.glow.add({ x: car.x - fx * 2.4, y: car.y + 0.5, z: car.z - fz * 2.4, vx: 0, vy: 0, vz: 0,
      life: 0.18, s0: 1.4, s1: 0.2, r: 0.6, g: 1.6, b: 3.2, a: 1, shape: 0 });
  }

  /* Surge trail: the path the car has taken in the last half second,
     redrawn every frame as two crackling strands of lightning. */
  surgeTrail(car, on, dt) {
    const T = this.trail || (this.trail = []);
    for (const p of T) p.age += dt;
    if (on) { const fx = Math.sin(car.yaw), fz = Math.cos(car.yaw); T.push({ x: car.x - fx * 2.0, y: car.y + 0.5, z: car.z - fz * 2.0, age: 0 }); }
    while (T.length && T[0].age > 0.5) T.shift();
    if (T.length < 2) return;
    for (let strand = 0; strand < 2; strand++) {
      const pts = [];
      for (let k = 0; k < T.length; k++) {
        const p = T[k], j = (k === T.length - 1) ? 0.05 : 0.45;
        pts.push({ x: p.x + (Math.random() - 0.5) * j, y: p.y + (Math.random() - 0.5) * j * 0.8 + strand * 0.15, z: p.z + (Math.random() - 0.5) * j, a: Math.max(0, 1 - p.age / 0.5), w: 1 - p.age });
      }
      this.rib.add(pts, 0.12, 1.8, 3.4, 6.0, 1);
      if (strand === 0) this.rib.add(pts, 0.7, 0.1, 0.3, 0.8, 0.3);
    }
  }

  /* A line of ghost cars along the path the car took (or will take). */
  mirage(path, pink) {
    const m = { path, age: 0, life: 1.1, pink };
    this.mirages.push(m);
    // particles strewn along the route
    for (let k = 0; k < path.length; k++) {
      const p = path[k];
      for (let j = 0; j < 3 * this.density; j++) this.glow.add({ x: p.x + (Math.random() - 0.5) * 2, y: p.y + 0.3 + Math.random(), z: p.z + (Math.random() - 0.5) * 2,
        vx: (Math.random() - 0.5) * 1.5, vy: Math.random() * 1.5, vz: (Math.random() - 0.5) * 1.5, life: 0.6 + Math.random() * 0.8,
        s0: 0.25, s1: 0.02, r: pink ? 3 : 0.6, g: pink ? 0.6 : 2.6, b: pink ? 2.6 : 3.2, a: 1, shape: 2, drag: 1 });
    }
    // a bright streak tracing the whole path
    const line = path.map((p, k) => ({ x: p.x, y: p.y + 0.5, z: p.z, a: 0.2 + 0.8 * k / path.length }));
    this.rib.add(line, 0.25, pink ? 2.2 : 0.5, pink ? 0.4 : 1.9, pink ? 2.0 : 2.6, 1, 0.9);
    this.rib.add(line, 1.6, pink ? 0.5 : 0.1, pink ? 0.1 : 0.4, pink ? 0.45 : 0.6, 1, 0.7);
  }
  shockwave(x, y, z, pink) {
    for (let k = 0; k < 36 * this.density; k++) {
      const a = (k / 36) * 6.28;
      this.glow.add({ x, y: y + 0.4, z, vx: Math.cos(a) * 26, vy: 0.5, vz: Math.sin(a) * 26, life: 0.45, s0: 0.6, s1: 0.1,
        r: pink ? 3 : 0.8, g: pink ? 0.8 : 2.8, b: 3.4, a: 1, drag: 3.5, shape: 0 });
    }
  }

  /* Pulsing ring where a shell is about to land. */
  /* Surge: drop an afterimage of the car. */
  afterimage(car) { (this.after = this.after || []).push({ x: car.x, y: car.y, z: car.z, yaw: car.yaw, age: 0, life: 0.22 }); }
  /* Surge ambience: blue motes drifting in the air around the camera. */
  spores(cam, n) {
    for (let k = 0; k < n * this.density; k++) {
      const a = Math.random() * 6.28, d = 3 + Math.random() * 22;
      this.glow.add({ x: cam.x + Math.cos(a) * d, y: Math.max(0.3, cam.y - 2 + Math.random() * 7), z: cam.z + Math.sin(a) * d,
        vx: (Math.random() - 0.5) * 0.6, vy: 0.2 + Math.random() * 0.5, vz: (Math.random() - 0.5) * 0.6,
        life: 2 + Math.random() * 2.5, s0: 0.05 + Math.random() * 0.08, s1: 0.02, r: 0.35, g: 1.1, b: 2.6, a: 1, shape: 0, drag: 0.2 });
    }
  }
  marker(x, z, r, t, y = 0) {
    const mat = this.markerMat.clone(); mat.uniforms.uTime = U.time;
    const ring = new THREE.Mesh(this.markerGeo, mat);
    ring.position.set(x, y + 0.06, z); ring.scale.setScalar(r); ring.renderOrder = 2; this.scene.add(ring);
    const mk = { ring, t, max: t, r, x, z };
    this.markers.push(mk);
    return mk;
  }

  /* A prop knocked flying. geo + material from the city. */
  launchDebris(geo, mat, p, vx, vy, vz, spin) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(p.x, p.y || 0, p.z);
    m.rotation.y = p.rot || 0;
    this.scene.add(m);
    this.debris.push({ m, vx, vy, vz, wx: spin.x, wz: spin.z, age: 0 });
    if (this.debris.length > 26) { const d = this.debris.shift(); this.scene.remove(d.m); }
  }

  /* dt is world time (stops when time does); realDt drives the mirages,
     which play out while everything else hangs. */
  update(dt, cam, car, rocket, realDt = dt) {
    this.glow.update(dt); this.smoke.update(dt); this.fire.update(dt); this.rib.update(Math.max(dt, realDt * 0.15), cam);
    // ghosts: each mirage shows its cars appearing in sequence then fading
    let n = 0, n2 = 0;
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
    this.mirages = this.mirages.filter(m => (m.age += realDt) < m.life);
    for (const m of this.mirages) {
      const count = Math.min(9, m.path.length);
      for (let k = 0; k < count; k++) {
        const p = m.path[Math.floor(k * (m.path.length - 1) / Math.max(1, count - 1))];
        const appear = k / count * 0.25;
        const a = clamp((m.age - appear) * 8, 0, 1) * (1 - clamp((m.age - 0.35 - appear) / 0.6, 0, 1));
        if (a <= 0.01) continue;
        m4.compose(TMP.set(p.x, p.y, p.z), q.setFromAxisAngle(up, p.yaw), one);
        if (m.pink) { if (n2 < 18) { this.ghosts2.setMatrixAt(n2, m4); this.ghostAlpha2.setX(n2, a); n2++; } }
        else if (n < 18) { this.ghosts.setMatrixAt(n, m4); this.ghostAlpha.setX(n, a); n++; }
      }
    }
    // Surge afterimages: a fading trail of copies where the car just was
    this.after = (this.after || []).filter(a => (a.age += realDt) < a.life);
    for (const a of this.after) {
      if (n >= 18) break;
      m4.compose(TMP.set(a.x, a.y, a.z), q.setFromAxisAngle(up, a.yaw), one);
      this.ghosts.setMatrixAt(n, m4); this.ghostAlpha.setX(n, 0.4 * (1 - a.age / a.life)); n++;
    }
    this.ghosts.count = n; this.ghosts2.count = n2;
    if (n) { this.ghosts.instanceMatrix.needsUpdate = true; this.ghostAlpha.needsUpdate = true; }
    if (n2) { this.ghosts2.instanceMatrix.needsUpdate = true; this.ghostAlpha2.needsUpdate = true; }

    // rocket burner
    const f = this.flame;
    f.visible = rocket > 0.02;
    if (f.visible) {
      f.position.set(car.x - Math.sin(car.yaw) * 0.2, car.y + 0.06, car.z - Math.cos(car.yaw) * 0.2);
      f.rotation.y = car.yaw;
      f.scale.set(0.8 + rocket * 0.4, 0.5 + rocket * 1.6 + Math.random() * 0.2, 0.8 + rocket * 0.4);
      f.material.uniforms.uPower.value = rocket;
      if (Math.random() < rocket * this.density) this.smokePuff(car.x, Math.max(0.2, car.y - 0.8), car.z, 1, { vy: -1.5, s0: 0.6, s1: 3.5, life: 1.2, c: 0.3, a: 0.3 });
      if (Math.random() < rocket * 0.6) this.glow.add({ x: car.x + (Math.random() - 0.5) * 0.4, y: car.y - 0.3, z: car.z + (Math.random() - 0.5) * 0.4,
        vx: (Math.random() - 0.5) * 4, vy: -8 - Math.random() * 6, vz: (Math.random() - 0.5) * 4, life: 0.3, s0: 0.18, s1: 0.02,
        r: 4, g: 2, b: 0.6, a: 1, shape: 2, grav: 10, floor: 0.03 });
    }

    // markers
    this.markers = this.markers.filter(mk => {
      mk.t -= dt;
      mk.ring.material.uniforms.uK.value = Math.min(1, 1 - mk.t / mk.max);
      if (mk.t <= 0) { this.scene.remove(mk.ring); mk.ring.material.dispose(); return false; }
      return true;
    });

    // debris
    for (const d of this.debris) {
      d.age += dt;
      d.vy -= 20 * dt;
      d.m.position.x += d.vx * dt; d.m.position.y += d.vy * dt; d.m.position.z += d.vz * dt;
      d.m.rotation.x += d.wx * dt; d.m.rotation.z += d.wz * dt;
      if (d.m.position.y < 0) {
        d.m.position.y = 0; d.vy = Math.abs(d.vy) * 0.25; d.vx *= 0.6; d.vz *= 0.6; d.wx *= 0.5; d.wz *= 0.5;
        if (Math.abs(d.vy) < 1) { d.m.rotation.x = Math.round(d.m.rotation.x / (Math.PI / 2)) * (Math.PI / 2) * 0.0 + d.m.rotation.x * 0.98; }
      }
      if (d.age > 9) d.m.scale.multiplyScalar(0.94);
    }
    this.debris = this.debris.filter(d => { if (d.age > 11) { this.scene.remove(d.m); return false; } return true; });

    for (let k = 0; k < 2; k++) {
      this.lightT[k] = Math.max(0, this.lightT[k] - dt);
      this.lights[k].intensity = (this.lights[k].userData.peak || 0) * Math.pow(this.lightT[k] / 0.5, 2);
    }
  }
}

/* Jagged polyline from a to b for lightning. */
function jag(ax, ay, az, bx, by, bz, n, amp) {
  const pts = [];
  for (let k = 0; k <= n; k++) {
    const t = k / n, j = (k === 0 || k === n) ? 0 : amp;
    pts.push({ x: ax + (bx - ax) * t + (Math.random() - 0.5) * j, y: ay + (by - ay) * t + (Math.random() - 0.5) * j * 0.6,
               z: az + (bz - az) * t + (Math.random() - 0.5) * j, w: 1 - t * 0.5 });
  }
  return pts;
}

/* Burner: nested cones with a scrolling noise shader. */
function makeFlame() {
  const g = new THREE.ConeGeometry(0.34, 2.2, 18, 8, true);
  g.translate(0, -1.1, 0);     // narrow at the nozzle, opening downward
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { uTime: U.time, uPower: { value: 0 } },
    vertexShader: `varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main(){ vUv = uv; vec4 wp = modelMatrix * vec4(position, 1.0); vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - wp.xyz); gl_Position = projectionMatrix * viewMatrix * wp; }`,
    fragmentShader: `varying vec2 vUv; varying vec3 vN; varying vec3 vV; uniform float uTime; uniform float uPower;
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.7, 78.3))) * 43758.5); }
      float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
      void main(){
        float along = 1.0 - vUv.y;                       // 0 at the nozzle
        float rim = pow(abs(dot(normalize(vN), vV)), 0.7);
        float noise = n(vec2(vUv.x * 8.0, vUv.y * 6.0 + uTime * 18.0));
        float core = smoothstep(1.0, 0.0, along) * rim;
        vec3 hot = vec3(1.0, 0.95, 0.85), mid = vec3(1.0, 0.45, 0.12), cool = vec3(0.5, 0.15, 0.9);
        vec3 c = mix(hot, mid, smoothstep(0.0, 0.45, along));
        c = mix(c, cool, smoothstep(0.55, 1.0, along));
        // shock diamonds
        float diamonds = 0.6 + 0.4 * sin(along * 26.0 - uTime * 30.0);
        float a = core * (0.55 + 0.45 * noise) * diamonds * uPower;
        gl_FragColor = vec4(c * 3.2, a);
      }`
  });
  const flame = new THREE.Mesh(g, m);
  flame.frustumCulled = false; flame.renderOrder = 8;
  flame.visible = false;
  return flame;
}
