/* Night sky, the endless skyline beyond the fog, and the drizzle. */

import * as THREE from "three";
import { U } from "./materials.js";

export const FOG_COLOR = new THREE.Color(0x150d22);

export function makeSky(scene) {
  const geo = new THREE.SphereGeometry(1800, 32, 16);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: U.time, uFog: { value: FOG_COLOR } },
    side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }`,
    fragmentShader: `
      varying vec3 vDir; uniform float uTime; uniform vec3 uFog;
      float h(float x){ return fract(sin(x * 127.1) * 43758.5453); }
      float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float skyline(float az, float scale, float seed, float hmax) {
        float x = az * scale;
        float i = floor(x), f = fract(x);
        float w = 0.55 + 0.45 * h(i * 1.31 + seed);
        float hh = hmax * (0.25 + 0.75 * pow(h(i + seed), 1.7));
        // the odd spire
        hh += step(0.93, h(i * 3.7 + seed)) * hmax * 0.8 * (1.0 - abs(f - 0.5) * 2.0);
        return step(abs(f - 0.5), w * 0.5) * hh;
      }
      void main(){
        vec3 d = normalize(vDir);
        float y = d.y;
        float az = atan(d.z, d.x) / 6.2831853 + 0.5;
        // base gradient with a polluted, city-lit horizon
        vec3 top = vec3(0.012, 0.014, 0.035);
        vec3 mid = vec3(0.05, 0.03, 0.09);
        vec3 col = mix(mid, top, smoothstep(0.0, 0.55, y));
        col += vec3(0.32, 0.09, 0.22) * pow(1.0 - clamp(y * 2.4, 0.0, 1.0), 6.0) * 0.6;
        col += vec3(0.05, 0.12, 0.2) * pow(1.0 - clamp(abs(y - 0.08) * 6.0, 0.0, 1.0), 3.0) * 0.4;
        // stars, sparse and dim through the haze
        vec2 sp = vec2(az * 900.0, y * 300.0);
        float st = step(0.9965, h2(floor(sp))) * smoothstep(0.12, 0.6, y);
        float sh = h2(floor(sp) + 7.3), tw = step(0.55, sh) * (0.5 + 0.5 * sin(uTime * (0.7 + sh * 3.1) + h2(floor(sp)) * 40.0));
        col += st * mix(0.75, tw, step(0.55, sh)) * 0.6;
        // slow cloud deck lit from below
        float cl = sin(az * 40.0 + uTime * 0.01) * sin(az * 17.0 - uTime * 0.007) * 0.5 + 0.5;
        col += vec3(0.25, 0.08, 0.2) * cl * smoothstep(0.1, 0.22, y) * (1.0 - smoothstep(0.22, 0.45, y)) * 0.18;
        // three layers of skyline, the far ones paler -- it never ends
        for (int k = 0; k < 3; k++) {
          float fk = float(k);
          float hm = 0.05 + fk * 0.035;
          float s = skyline(az, 160.0 - fk * 45.0, fk * 17.0, hm);
          if (y < s && y > -0.02) {
            vec3 b = mix(uFog * 1.25, vec3(0.012, 0.012, 0.02), fk / 2.5);
            // lit windows in the silhouettes
            vec2 wp = vec2(az * (900.0 - fk * 200.0), y * (500.0 - fk * 120.0));
            float win = step(0.86, h2(floor(wp) + fk * 9.0)) * step(0.3, fract(wp.x)) * step(0.3, fract(wp.y));
            b += win * mix(vec3(1.0, 0.7, 0.4), vec3(0.6, 0.85, 1.0), step(0.6, h2(floor(wp) * 1.3))) * (0.35 - fk * 0.08);
            // aircraft warning lights on the tall ones
            b += vec3(1.0, 0.1, 0.1) * step(s - 0.0025, y) * step(0.5, fract(uTime * 0.5 + az * 37.0)) * step(0.07, s);
            col = b;
          }
        }
        // drifting air traffic
        for (int k = 0; k < 6; k++) {
          float fk = float(k);
          float ax = fract(h(fk) + uTime * (0.002 + h(fk + 3.0) * 0.004) * (h(fk + 7.0) > 0.5 ? 1.0 : -1.0));
          float ay = 0.1 + h(fk + 11.0) * 0.12;
          float dd = length(vec2((az - ax) * 6.0, y - ay));
          col += mix(vec3(1.0, 0.25, 0.6), vec3(0.3, 0.9, 1.0), h(fk + 5.0)) * exp(-dd * dd * 90000.0) * 2.5;
        }
        // into the fog at the very bottom
        col = mix(col, uFog, smoothstep(0.02, -0.08, y));
        gl_FragColor = vec4(col, 1.0);
      }`
  });
  const sky = new THREE.Mesh(geo, mat);
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  scene.add(sky);
  return sky;
}

/* Fine drizzle in a box that rides with the camera. */
export function makeRain(scene, count) {
  const g = new THREE.BufferGeometry();
  const pos = new Float32Array(count * 6), seed = new Float32Array(count * 2);
  for (let k = 0; k < count; k++) {
    const x = Math.random() * 80 - 40, y = Math.random() * 40, z = Math.random() * 80 - 40;
    pos.set([x, y, z, x, y, z], k * 6);
    seed[k * 2] = 0; seed[k * 2 + 1] = 1;
  }
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("aEnd", new THREE.BufferAttribute(seed, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uRate: { value: 1 }, uCam: { value: new THREE.Vector3() }, uVel: { value: new THREE.Vector3() } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `
      attribute float aEnd; uniform float uTime; uniform float uRate; uniform vec3 uCam; uniform vec3 uVel; varying float vA;
      void main(){
        vec3 p = position;
        p.y = mod(p.y - uTime * 22.0, 40.0) - 12.0;
        p.xz = mod(p.xz - uCam.xz + 40.0, 80.0) - 40.0;
        // streak length follows fall speed plus how fast we are moving through it
        p -= (vec3(0.0, -22.0, 0.0) - uVel) * 0.016 * uRate * aEnd;
        vA = 1.0 - aEnd * 0.8;
        vec3 wp = vec3(p.x + uCam.x, p.y + uCam.y, p.z + uCam.z);
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        vA *= 1.0 - smoothstep(10.0, 40.0, length(p.xz));
      }`,
    fragmentShader: `varying float vA; void main(){ gl_FragColor = vec4(vec3(0.55, 0.62, 0.8) * 0.14 * vA, 1.0); }`
  });
  const rain = new THREE.LineSegments(g, mat);
  rain.frustumCulled = false;
  scene.add(rain);
  return rain;
}
