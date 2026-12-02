/* Shared materials.

   Props and pursuit vehicles are merged into single meshes that carry their
   surface in vertex attributes -- colour, roughness/metalness, and emissive
   with a "flash class" in w. One material and one draw call per prop type,
   and every light bar in the city strobes from a single time uniform. */

import * as THREE from "three";

export const U = {
  time: { value: 0 },
  copTime: { value: 0 },    // pursuit clock: runs at half speed under Shift
  frozen: { value: 0 }      // 1 while time is stopped -- lights hold their state
};

/* Flash classes written into aEmit.w:
     0 steady   1 police red   2 police blue   3 amber blink
     4 traffic red   5 traffic amber   6 traffic green   7 slow beacon */
const FLASH_GLSL = `
float flashMask(float cls, float phase) {
  if (cls < 0.5) return 1.0;
  float t = uCopTime + phase * 7.31;
  if (cls < 1.5) { float s = fract(t * 1.6); return (s < 0.12 || (s > 0.22 && s < 0.34)) ? 1.0 : 0.04; }
  if (cls < 2.5) { float s = fract(t * 1.6 + 0.5); return (s < 0.12 || (s > 0.22 && s < 0.34)) ? 1.0 : 0.04; }
  if (cls < 3.5) return step(0.5, fract(uTime * 1.1 + phase)) * 0.95 + 0.05;
  float c = fract(uTime / 22.0 + phase);       // 22 s light cycle
  if (cls < 4.5) return (c < 0.45) ? 1.0 : 0.06;
  if (cls < 5.5) return (c >= 0.45 && c < 0.55) ? 1.0 : 0.06;
  if (cls < 6.5) return (c >= 0.55) ? 1.0 : 0.06;
  return 0.35 + 0.65 * step(0.85, fract(uTime * 0.7 + phase));
}`;

export function vaMaterial(opts = {}) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1, envMapIntensity: opts.envIntensity ?? 1 });
  m.userData.instanced = !!opts.instanced;
  /* A plain function, not an arrow: three calls this as a method of whichever
     material is compiling, so "this" is the clone and not the template. */
  m.onBeforeCompile = function (sh) {
    sh.uniforms.uTime = U.time; sh.uniforms.uCopTime = U.copTime;
    const inst = opts.instanced;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", `#include <common>
        attribute vec2 aRM; attribute vec4 aEmit;
        varying vec2 vRM; varying vec4 vEmit; varying float vPhase;
        ${inst ? "attribute vec2 aInst;" : "uniform float uPhase;"}`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vRM = aRM; vEmit = aEmit;
        ${inst ? "vPhase = aInst.x; if (aInst.y > 0.5) transformed *= 0.0;" : "vPhase = uPhase;"}`);
    if (!inst) sh.uniforms.uPhase = this.userData.phase || (this.userData.phase = { value: Math.random() });
    sh.uniforms.uLive = (!inst && this.userData.live) || { value: 1 };
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform float uTime; uniform float uCopTime; uniform float uLive;
        varying vec2 vRM; varying vec4 vEmit; varying float vPhase;
        ${FLASH_GLSL}`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = vRM.x;")
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = vRM.y;")
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
        totalEmissiveRadiance += vEmit.rgb * flashMask(vEmit.w, vPhase) * uLive;`);
  };
  m.customProgramCacheKey = () => "va" + (opts.instanced ? "i" : "");
  return m;
}

/* Inline the lighting chunk with the point-light loop cut out. Used by the
   ground and buildings, which already carry their streetlamp light in the
   shader -- the real point lights are only there to light cars and props.
   (Redefining NUM_POINT_LIGHTS does not work: three substitutes the number
   into the source text before it ever reaches the compiler.) */
export function withoutPointLights(frag) {
  const chunk = THREE.ShaderChunk.lights_fragment_begin;
  const open = "#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )";
  const start = chunk.indexOf(open);
  if (start < 0) return frag;
  let depth = 0, i = start, end = -1;
  const re = /#(if|ifdef|ifndef|endif)/g;
  re.lastIndex = start;
  let m;
  while ((m = re.exec(chunk))) {
    if (m[1] === "endif") { depth--; if (depth === 0) { end = m.index + 6; break; } }
    else depth++;
  }
  if (end < 0) return frag;
  return frag.replace("#include <lights_fragment_begin>", chunk.slice(0, start) + chunk.slice(end));
}

/* A per-object copy, so each cop strobes out of step with the next. */
export function vaMaterialFor(base) {
  const m = base.clone();
  m.onBeforeCompile = base.onBeforeCompile;
  m.customProgramCacheKey = base.customProgramCacheKey;
  m.userData = { phase: { value: Math.random() }, live: { value: 1 } };
  return m;
}

/* Night reflections. A painted panorama of the city -- signs, lamps, the
   glow over the skyline -- turned into a prefiltered environment map, so
   glossy paint and wet glass pick up the neon without real-time probes. */
export function makeEnvironment(renderer) {
  const W = 1024, H = 512, c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  const sky = g.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, "#05060c"); sky.addColorStop(0.38, "#120f24"); sky.addColorStop(0.5, "#3a1d3e");
  sky.addColorStop(0.53, "#1a1420"); sky.addColorStop(1, "#08080a");
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  let seed = 7;
  const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  // building silhouettes with lit windows
  for (let k = 0; k < 70; k++) {
    const x = r() * W, w = 10 + r() * 50, h = 30 + r() * 150;
    g.fillStyle = "#0b0b12"; g.fillRect(x, H * 0.52 - h, w, h);
    for (let n = 0; n < 12; n++) {
      g.fillStyle = r() < 0.5 ? "rgba(255,190,120,0.55)" : "rgba(140,200,255,0.45)";
      g.fillRect(x + r() * w, H * 0.52 - r() * h, 2, 2);
    }
  }
  // neon signs
  const neon = ["#ff2a8a", "#22e8ff", "#ffb020", "#8a5cff", "#30ff90", "#ff3040"];
  for (let k = 0; k < 46; k++) {
    g.fillStyle = neon[k % neon.length];
    g.shadowColor = g.fillStyle; g.shadowBlur = 18;
    const x = r() * W, y = H * (0.34 + r() * 0.17);
    g.fillRect(x, y, 6 + r() * 34, 3 + r() * 14);
  }
  // streetlamps along the horizon
  g.shadowBlur = 24;
  for (let k = 0; k < 30; k++) { g.fillStyle = r() < 0.6 ? "#ffd2a0" : "#c8ecff"; g.beginPath(); g.arc(r() * W, H * 0.47, 3 + r() * 3, 0, 7); g.fill(); }
  g.shadowBlur = 0;
  // the wet road below throws a smeared copy back up
  g.globalAlpha = 0.35; g.scale(1, -1); g.drawImage(c, 0, -H * 1.04, W, H * 0.5); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1;

  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  const pm = new THREE.PMREMGenerator(renderer);
  const env = pm.fromEquirectangular(tex).texture;
  tex.dispose(); pm.dispose();
  return env;
}

/* The hero car keeps proper per-part materials: clearcoat paint is worth it
   on the one car you look at the whole game. */
export function playerMaterials(quality) {
  const physical = quality !== "low";
  const P = physical ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial;
  return {
    paint: new P(Object.assign({ color: new THREE.Color(0x9e0c18), roughness: 0.32, metalness: 0.45, envMapIntensity: 1.4 },
      physical ? { clearcoat: 1, clearcoatRoughness: 0.08 } : {})),
    glass: new THREE.MeshStandardMaterial({ color: 0x05070a, roughness: 0.04, metalness: 0.9, envMapIntensity: 1.6 }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xd0d4dc, roughness: 0.1, metalness: 1, envMapIntensity: 1.5 })
  };
}

/* Hologram used for time-warp mirages and the rewind ghost. */
export function ghostMaterial(color = 0x40e0ff) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uTime: U.time },
    vertexShader: `
      attribute float aAlpha;
      varying vec3 vN; varying vec3 vV; varying float vA; varying float vY;
      void main() {
        #ifdef USE_INSTANCING
          vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
          vA = aAlpha;
        #else
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vN = normalize(mat3(modelMatrix) * normal);
          vA = 1.0;
        #endif
        vV = normalize(cameraPosition - wp.xyz);
        vY = position.y;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform vec3 uColor; uniform float uTime;
      varying vec3 vN; varying vec3 vV; varying float vA; varying float vY;
      void main() {
        float f = pow(1.0 - abs(dot(normalize(vN), vV)), 1.6);
        float scan = 0.65 + 0.35 * sin(vY * 60.0 - uTime * 18.0);
        float a = (0.12 + f * 0.95) * scan * vA;
        gl_FragColor = vec4(uColor * (0.6 + f * 2.2), a);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  });
}
