/* Post-processing, written by hand to stay cheap:

     scene (HDR, scaled resolution)
       -> bright pass -> dual-filter blur pyramid (bloom)
       -> one composite: bloom, speed blur, chromatic split, ACES,
          colour grade, the time-stop / rewind effects, vignette, grain.

   Resolution scale is adjusted on the fly to hold frame rate. */

import * as THREE from "three";

const VERT = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

export class Post {
  constructor(renderer, quality) {
    this.r = renderer;
    this.quality = quality;
    this.scale = quality === "low" ? 0.6 : quality === "medium" ? 0.85 : 1.0;
    this.maxScale = this.scale;
    const gl = renderer.getContext();
    this.hdr = renderer.capabilities.isWebGL2 && !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
    this.type = this.hdr ? THREE.HalfFloatType : THREE.UnsignedByteType;
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new THREE.Mesh(new THREE.BufferGeometry(), null);
    this.quad.geometry.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad.geometry.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
    this.quad.frustumCulled = false;
    this.fs = new THREE.Scene(); this.fs.add(this.quad);

    this.levels = quality === "low" ? 3 : 5;
    this.mBright = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uThresh: { value: 1.5 }, uTexel: { value: new THREE.Vector2() } },
      vertexShader: VERT,
      fragmentShader: `uniform sampler2D tSrc; uniform float uThresh; uniform vec2 uTexel; varying vec2 vUv;
        void main(){
          vec3 c = texture2D(tSrc, vUv + uTexel * vec2(-0.5,-0.5)).rgb + texture2D(tSrc, vUv + uTexel * vec2(0.5,-0.5)).rgb
                 + texture2D(tSrc, vUv + uTexel * vec2(-0.5,0.5)).rgb + texture2D(tSrc, vUv + uTexel * vec2(0.5,0.5)).rgb;
          c *= 0.25;
          float l = max(c.r, max(c.g, c.b));
          float k = max(0.0, l - uThresh) / max(l, 1e-4);
          gl_FragColor = vec4(min(c * k, vec3(40.0)), 1.0);
        }`
    });
    this.mDown = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } },
      vertexShader: VERT,
      fragmentShader: `uniform sampler2D tSrc; uniform vec2 uTexel; varying vec2 vUv;
        void main(){
          vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
          c += texture2D(tSrc, vUv + uTexel * vec2(-1.0,-1.0)).rgb; c += texture2D(tSrc, vUv + uTexel * vec2(1.0,-1.0)).rgb;
          c += texture2D(tSrc, vUv + uTexel * vec2(-1.0,1.0)).rgb;  c += texture2D(tSrc, vUv + uTexel * vec2(1.0,1.0)).rgb;
          gl_FragColor = vec4(c / 8.0, 1.0);
        }`
    });
    this.mUp = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, tPrev: { value: null }, uTexel: { value: new THREE.Vector2() } },
      vertexShader: VERT, blending: THREE.NoBlending,
      fragmentShader: `uniform sampler2D tSrc; uniform sampler2D tPrev; uniform vec2 uTexel; varying vec2 vUv;
        void main(){
          vec2 o = uTexel;
          vec3 c = texture2D(tSrc, vUv + vec2(-o.x * 2.0, 0.0)).rgb + texture2D(tSrc, vUv + vec2(o.x * 2.0, 0.0)).rgb
                 + texture2D(tSrc, vUv + vec2(0.0, -o.y * 2.0)).rgb + texture2D(tSrc, vUv + vec2(0.0, o.y * 2.0)).rgb;
          c += (texture2D(tSrc, vUv + vec2(-o.x, o.y)).rgb + texture2D(tSrc, vUv + vec2(o.x, o.y)).rgb
              + texture2D(tSrc, vUv + vec2(-o.x, -o.y)).rgb + texture2D(tSrc, vUv + vec2(o.x, -o.y)).rgb) * 2.0;
          gl_FragColor = vec4(c / 12.0 + texture2D(tPrev, vUv).rgb, 1.0);
        }`
    });
    this.U = {
      tScene: { value: null }, tBloom: { value: null },
      uBloom: { value: 0.75 }, uExposure: { value: 1.05 }, uRes: { value: new THREE.Vector2(1, 1) },
      uTime: { value: 0 }, uRadial: { value: 0 }, uChroma: { value: 0.0015 }, uGrain: { value: 0.022 },
      uVignette: { value: 0.32 }, uDamage: { value: 0 }, uFlash: { value: 0 }, uFlashCol: { value: new THREE.Color(1, 1, 1) },
      uSat: { value: 1.08 }, uBoost: { value: 0 },
      uStop: { value: new THREE.Vector4(0.5, 0.5, 0, 0) },      // centre x, y, progress, mode (1 warp, 2 rewind)
      uCountdown: { value: 0 }, uSurge: { value: 0 }
    };
    this.mFinal = new THREE.ShaderMaterial({ uniforms: this.U, vertexShader: VERT, fragmentShader: FINAL });
    // the spotter feed: a second camera on half the screen, through a
    // military screen (set this.feed = { cam, k 0..1 } to show it)
    this.feed = null;
    this.mFeed = new THREE.ShaderMaterial({ uniforms: { tSrc: { value: null }, uTime: this.U.uTime, uRes: { value: new THREE.Vector2(1, 1) } }, vertexShader: VERT, fragmentShader: FEED });
    this.resize(+new URLSearchParams(location.search).get("w") || innerWidth, +new URLSearchParams(location.search).get("h") || innerHeight);
  }

  resize(w, h) {
    this.w = w; this.h = h;
    const pr = Math.min(devicePixelRatio || 1, 1.5);
    const sw = Math.max(320, Math.floor(w * pr * this.scale)), sh = Math.max(180, Math.floor(h * pr * this.scale));
    this.r.setPixelRatio(pr);
    this.r.setSize(w, h, false);
    const mk = (x, y, depth, samples = 0) => new THREE.WebGLRenderTarget(x, y, { type: this.type, depthBuffer: depth, stencilBuffer: depth, samples,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, colorSpace: THREE.LinearSRGBColorSpace });
    this.disposeTargets();
    this.rtScene = mk(sw, sh, true, this.quality === "high" && this.r.capabilities.isWebGL2 ? 4 : 0);
    if (this.rtFeed) this.rtFeed.dispose();
    this.rtFeed = mk(Math.max(160, Math.floor(sw * 0.55)), Math.max(120, Math.floor(sh * 0.8)), true);
    this.bloomRT = [];
    let bw = Math.max(2, sw >> 1), bh = Math.max(2, sh >> 1);
    for (let k = 0; k < this.levels; k++) {
      this.bloomRT.push({ down: mk(bw, bh, false), up: mk(bw, bh, false), w: bw, h: bh });
      bw = Math.max(2, bw >> 1); bh = Math.max(2, bh >> 1);
    }
    this.U.uRes.value.set(w * pr, h * pr);
  }
  disposeTargets() {
    if (this.rtScene) this.rtScene.dispose();
    if (this.bloomRT) for (const b of this.bloomRT) { b.down.dispose(); b.up.dispose(); }
  }
  setBloomLevels(n) {
    if (n === this.levels) return;
    this.levels = n; this.resize(this.w, this.h);
  }
  setScale(s) {
    s = Math.max(0.5, Math.min(this.maxScale, s));
    if (Math.abs(s - this.scale) < 0.04) return;
    this.scale = s; this.resize(this.w, this.h);
  }

  pass(mat, target) {
    this.quad.material = mat;
    this.r.setRenderTarget(target);
    this.r.render(this.fs, this.camera);
  }

  render(scene, camera) {
    const r = this.r, F = this.feed;
    // split: the feed slides in from the right; the main view keeps its
    // proportions in what's left
    const ek = F && F.k > 0.002 ? F.k * F.k * (3 - 2 * F.k) : 0, pw = Math.round(this.w * 0.5 * ek), mw = this.w - pw;
    this.mw = mw;          // how wide the main view is (the HUD lines up with it)
    const a0 = camera.aspect;
    if (pw > 1) { camera.aspect = mw / this.h; camera.updateProjectionMatrix(); }
    r.setRenderTarget(this.rtScene);
    r.render(scene, camera);
    // bloom: bright pass into level 0, then down, then back up adding
    const L = this.bloomRT;
    this.mBright.uniforms.tSrc.value = this.rtScene.texture;
    this.mBright.uniforms.uTexel.value.set(1 / this.rtScene.width, 1 / this.rtScene.height);
    this.pass(this.mBright, L[0].down);
    for (let k = 1; k < L.length; k++) {
      this.mDown.uniforms.tSrc.value = L[k - 1].down.texture;
      this.mDown.uniforms.uTexel.value.set(1 / L[k - 1].w, 1 / L[k - 1].h);
      this.pass(this.mDown, L[k].down);
    }
    let prev = L[L.length - 1].down;
    for (let k = L.length - 2; k >= 0; k--) {
      this.mUp.uniforms.tSrc.value = prev.texture;
      this.mUp.uniforms.tPrev.value = L[k].down.texture;
      this.mUp.uniforms.uTexel.value.set(1 / L[k + 1].w, 1 / L[k + 1].h);
      this.pass(this.mUp, L[k].up);
      prev = L[k].up;
    }
    this.U.tScene.value = this.rtScene.texture;
    this.U.tBloom.value = prev.texture;
    if (pw <= 1) { this.pass(this.mFinal, null); return; }
    r.setViewport(0, 0, mw, this.h);
    this.pass(this.mFinal, null);
    camera.aspect = a0; camera.updateProjectionMatrix();
    // the feed
    F.cam.aspect = pw / this.h; F.cam.updateProjectionMatrix();
    r.setRenderTarget(this.rtFeed);
    r.render(scene, F.cam);
    this.mFeed.uniforms.tSrc.value = this.rtFeed.texture;
    this.mFeed.uniforms.uRes.value.set(pw, this.h);
    // (no clear: that would wipe the whole screen, main view and all)
    const ac = r.autoClear; r.autoClear = false;
    r.setViewport(mw, 0, pw, this.h);
    this.pass(this.mFeed, null);
    r.setViewport(0, 0, this.w, this.h);
    r.autoClear = ac;
  }
}

/* A military camera screen: white-hot thermal green, scanlines, a rolling
   bar, grain, a little line tear, dark corners. */
const FEED = `
  uniform sampler2D tSrc; uniform float uTime; uniform vec2 uRes; varying vec2 vUv;
  float rnd(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  void main() {
    vec2 uv = vUv;
    float row = floor(uv.y * uRes.y / 3.0);
    uv.x += (rnd(vec2(row, floor(uTime * 24.0))) - 0.5) * 0.0025;
    uv.x += step(0.985, rnd(vec2(floor(uTime * 6.0), 1.0))) * sin(uv.y * 40.0 + uTime * 30.0) * 0.006;
    vec3 c = texture2D(tSrc, uv).rgb;
    // night vision: the dark street amplified hard (roads, kerbs, the
    // markings and the target rings all read), the bright things compressed
    float l = dot(c / (1.0 + c), vec3(0.3, 0.59, 0.11));
    l = 1.0 - exp(-sqrt(l) * 4.2);
    vec3 col = mix(vec3(0.015, 0.06, 0.025), vec3(0.78, 1.0, 0.72), l);
    col *= 0.82 + 0.18 * sin(vUv.y * uRes.y * 2.1);
    col *= 1.0 + 0.06 * smoothstep(0.0, 0.08, 0.08 - abs(fract(vUv.y * 0.6 - uTime * 0.12) - 0.5));
    col += (rnd(vUv * uRes + fract(uTime) * 91.0) - 0.5) * 0.09;
    vec2 q = (vUv - 0.5) * vec2(1.15, 1.0);
    col *= smoothstep(0.95, 0.25, length(q));
    col = mix(col, vec3(0.55, 0.95, 0.55), step(vUv.x * uRes.x, 2.0));
    gl_FragColor = vec4(pow(max(col, 0.0), vec3(1.0 / 2.2)), 1.0);
  }`;

const FINAL = `
  uniform sampler2D tScene; uniform sampler2D tBloom;
  uniform float uBloom, uExposure, uTime, uRadial, uChroma, uGrain, uVignette, uDamage, uFlash, uSat, uBoost, uCountdown, uSurge;
  uniform vec3 uFlashCol; uniform vec2 uRes; uniform vec4 uStop;
  varying vec2 vUv;

  vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
  vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
  float rnd(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + uTime * 7.0) * 43758.5453); }
  vec3 hueRot(vec3 c, float a) { const vec3 k = vec3(0.57735); float ca = cos(a); return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca); }

  vec3 sampleScene(vec2 uv, vec2 dir, float chroma) {
    vec3 c;
    c.r = texture2D(tScene, uv + dir * chroma).r;
    c.g = texture2D(tScene, uv).g;
    c.b = texture2D(tScene, uv - dir * chroma).b;
    return c;
  }

  void main() {
    vec2 uv = vUv;
    vec2 ctr = uv - 0.5;
    float aspect = uRes.x / uRes.y;
    float mode = uStop.w, prog = uStop.z;

    // rewind: tape wobble and tearing
    if (mode > 1.5) {
      float band = step(0.985, fract(uv.y * 7.0 - uTime * 3.0));
      uv.x += (sin(uv.y * 90.0 + uTime * 40.0) * 0.002 + band * 0.02) * sin(prog * 3.14159);
    }

    vec2 dir = normalize(ctr + 1e-5) * length(ctr);
    float chroma = uChroma + uBoost * 0.006 + (mode > 0.5 ? sin(prog * 3.14159) * 0.012 : 0.0);
    vec3 col = sampleScene(uv, dir, chroma);

    // speed blur pulled toward the centre
    if (uRadial > 0.001) {
      vec3 acc = col; float wsum = 1.0;
      for (int k = 1; k <= 6; k++) {
        float t = float(k) / 6.0;
        acc += texture2D(tScene, uv - ctr * t * uRadial * 0.065).rgb * (1.0 - t * 0.5);
        wsum += 1.0 - t * 0.5;
      }
      col = mix(col, acc / wsum, smoothstep(0.08, 0.5, length(ctr)));
    }

    col += texture2D(tBloom, uv).rgb * uBloom;
    col = aces(col * uExposure);

    // grade: cool shadows, warm-magenta highlights, a touch more contrast
    float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col += vec3(-0.02, 0.01, 0.04) * (1.0 - smoothstep(0.0, 0.45, l));
    col += vec3(0.035, -0.005, 0.02) * smoothstep(0.45, 1.0, l);
    col = mix(vec3(l), col, uSat);
    col = clamp((col - 0.5) * 1.06 + 0.5, 0.0, 1.0);

    // stopped time
    if (mode > 0.5) {
      vec2 sc = vec2((vUv.x - uStop.x) * aspect, vUv.y - uStop.y);
      float d = length(sc);
      float grow = smoothstep(0.0, 0.32, prog), shrink = smoothstep(0.78, 1.0, prog);
      float radius = grow * 2.2 * (1.0 - shrink);
      float inside = 1.0 - smoothstep(radius - 0.02, radius, d);
      float ring = exp(-pow((d - radius) * 28.0, 2.0)) * (1.0 - shrink);
      vec3 tint = mode > 1.5 ? vec3(1.0, 0.25, 0.85) : vec3(0.2, 0.9, 1.0);
      float held = smoothstep(0.25, 0.4, prog) * (1.0 - smoothstep(0.75, 0.95, prog));
      vec3 neg = hueRot(1.0 - col, mode > 1.5 ? 2.2 : 3.4);
      vec3 gray = vec3(dot(col, vec3(0.3, 0.59, 0.11)));
      // held: the world drained to a cold (or, rewinding, magenta) monochrome
      vec3 mono = gray * (mode > 1.5 ? vec3(1.15, 0.72, 1.05) : vec3(0.68, 0.92, 1.18));
      mono = (mono - 0.5) * 1.25 + 0.5;
      vec3 stopped = mix(col, clamp(mono, 0.0, 1.0) * 0.92, held);
      col = mix(col, mix(stopped, neg, 0.55 * (1.0 - held)), inside);
      col += tint * ring * 1.4;
      if (mode > 1.5) col += (rnd(vUv * uRes) - 0.5) * 0.12 * held + tint * 0.04 * sin(vUv.y * uRes.y * 1.5) * held;
    }

    // Surge: the world goes cold and electric blue
    if (uSurge > 0.001) {
      float lum = dot(col, vec3(0.299, 0.587, 0.114));
      vec3 blue = vec3(lum * 0.55, lum * 0.9, lum * 1.45) + vec3(0.0, 0.015, 0.05);
      col = mix(col, blue, uSurge * 0.65);
    }
    // vignette, damage, flashes
    float v = smoothstep(0.95, 0.25, length(ctr * vec2(1.0, 0.85)));
    col *= mix(1.0, v, uVignette + uBoost * 0.25);
    col = mix(col, vec3(0.6, 0.0, 0.05), uDamage * (1.0 - v) * 0.85);
    col += uFlashCol * uFlash;
    col += (rnd(vUv * uRes) - 0.5) * uGrain;
    col *= 1.0 - uCountdown * 0.55;

    gl_FragColor = vec4(toSRGB(clamp(col, 0.0, 1.0)), 1.0);
  }`;
