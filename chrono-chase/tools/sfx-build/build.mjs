// Builds chrono-chase/sfx/*.mp3 + js/sfx/samples.js from the CC0 recordings in wav/ (raw/ for stereo).
import fs from "node:fs"; import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readWav, writeWav } from "./wavio.mjs";
const OUT = fileURLToPath(new URL("../../sfx", import.meta.url)), JS = fileURLToPath(new URL("../../js/sfx/samples.js", import.meta.url));
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync("tmp", { recursive: true });
const credits = JSON.parse(fs.readFileSync("credits.json"));
const SR = 44100, used = new Set();
const cache = {};
function src(id, stereo) {
  const k = id + (stereo ? "s" : "");
  if (cache[k]) return cache[k];
  if (stereo) { execFileSync("ffmpeg", ["-v", "error", "-y", "-i", `raw/${id}.mp3`, "-ac", "2", "-ar", "44100", "-c:a", "pcm_f32le", `tmp/${id}s.wav`]); return cache[k] = readWav(`tmp/${id}s.wav`).ch; }
  return cache[k] = readWav(`wav/${id}.wav`).ch;
}
const db = v => 20 * Math.log10(v + 1e-12);
// one-shot: [id, t0, t1, opts] ; opts: on (auto onset threshold, frac of peak), fade (s), hp (Hz), gain, layer: [[id,t0,t1,gain,offset]]
function oneShot(spec) {
  let [id, t0 = 0, t1 = 99, o = {}] = spec;
  used.add(id);
  const x = src(id)[0];
  let a = Math.floor(t0 * SR), b = Math.min(x.length, Math.floor(t1 * SR));
  if (o.on !== 0) {          // start just before the first real onset
    let pk = 0; for (let i = a; i < b; i++) pk = Math.max(pk, Math.abs(x[i]));
    const th = pk * (o.on ?? 0.12); let i = a; while (i < b && Math.abs(x[i]) < th) i++;
    a = Math.max(a, i - Math.floor(0.006 * SR));
  }
  let y = x.slice(a, b);
  for (const [lid, l0, l1, lg = 1, off = 0] of o.layer || []) {
    used.add(lid); const lx = src(lid)[0], s = Math.floor(l0 * SR), e = Math.min(lx.length, Math.floor(l1 * SR)), O = Math.floor(off * SR);
    const n = Math.max(y.length, O + e - s), z = new Float32Array(n); z.set(y);
    for (let i = s; i < e; i++) z[O + i - s] += lx[i] * lg; y = z;
  }
  if (o.hp) { let p = 0, q = 0; const k = Math.exp(-2 * Math.PI * o.hp / SR); for (let i = 0; i < y.length; i++) { const v = y[i]; q = k * (q + v - p); p = v; y[i] = q; } }
  // trim the tail where it has died to -55 dB of peak, then fade the last part
  let pk = 0; for (const v of y) pk = Math.max(pk, Math.abs(v));
  const W = 1024; let end = y.length;
  for (let s = y.length - W; s > 0; s -= W) { let m = 0; for (let i = s; i < s + W; i++) m = Math.max(m, Math.abs(y[i])); if (db(m / pk) > -55) { end = Math.min(y.length, s + W * 2); break; } }
  y = y.slice(0, end);
  const fi = Math.floor(0.002 * SR); for (let i = 0; i < fi && i < y.length; i++) y[i] *= i / fi;
  const fo = Math.min(y.length, Math.floor((o.fade ?? Math.min(0.25, y.length / SR * 0.3)) * SR));
  for (let i = 0; i < fo; i++) y[y.length - 1 - i] *= Math.pow(i / fo, 1.5);
  for (let i = 0; i < y.length; i++) y[i] *= 0.89 / pk * (o.gain ?? 1);
  return [y];
}
// loop: [id, t0, t1, opts] -> body crossfaded onto itself, written twice so any decoder padding falls outside the loop region
function loop(spec) {
  let [id, t0, t1, o = {}] = spec; used.add(id);
  const chans = src(id, o.stereo);
  const xf = Math.floor((o.xf ?? 0.25) * SR), a = Math.floor(t0 * SR), b = Math.floor(t1 * SR), L = b - a - xf;
  let pk = 0;
  const bodies = chans.map(x => {
    const y = new Float32Array(L);
    for (let i = 0; i < L; i++) y[i] = x[a + xf + i];
    // the tail's last xf samples blend into the head (equal power)
    for (let i = 0; i < xf; i++) { const t = i / xf; y[L - xf + i] = x[a + L + i] * Math.cos(t * Math.PI / 2) + x[a + i] * Math.sin(t * Math.PI / 2); }
    // the crossfade region must line up: body[L-xf..L) ends where x[a+xf] begins
    for (const v of y) pk = Math.max(pk, Math.abs(v));
    return y;
  });
  if (o.hp) for (const y of bodies) { let p = 0, q = 0; const k = Math.exp(-2 * Math.PI * o.hp / SR); for (let r = 0; r < 3; r++) for (let i = 0; i < y.length; i++) { const v = y[i]; q = k * (q + v - p); p = v; if (r === 2) y[i] = q; } }
  pk = 0; for (const y of bodies) for (const v of y) pk = Math.max(pk, Math.abs(v));
  return { ch: bodies.map(y => { const z = new Float32Array(L * 2); for (let i = 0; i < L; i++) z[i] = z[i + L] = y[i] * 0.89 / pk * (o.gain ?? 1); return z; }), L: L / SR };
}
const ONE = {
  crash0: [[151624], [332056], [675466, 0, 1.2], [332058, 0, 0.9]],
  crash1: [[592388], [420356], [807437]],
  crash2: [[237375, 0, 99, { on: 0.35 }], [40158], [592388, 0, 99, { layer: [[703247, 0, 2.5, 0.5, 0.15]] }]],
  boomL: [[235968, 0, 7], [482993, 0, 4.5], [189779, 0, 8]],
  boomM: [[587193, 0, 3.2], [587194, 0, 3.2], [231765, 0, 4]],
  boomS: [[231765, 0, 1.8, { fade: 0.9 }], [587194, 0, 1.6, { fade: 0.8 }], [482993, 0, 1.7, { fade: 0.9 }]],
  collapse: [[132929, 0, 7.5], [703247, 0, 4.7]],
  smash_pole: [[57918], [617148], [244983]],
  smash_box: [[216419], [127148], [73198, 0, 1.8]],
  smash_glass: [[221528], [244238], [448004, 0, 2.5], [336425, 0, 3]],
  smash_plastic: [[321294], [151466, 0, 1.2]],
  smash_concrete: [[321143, 0, 3], [536803], [179341, 2.25, 4.6]],
  smash_wood: [[66780], [66772], [536777]],
  smash_hydrant: [[127148, 0, 99, { layer: [[271668, 0, 1.0, 1.1, 0.03]] }], [216419, 0, 99, { layer: [[271668, 0, 1.0, 1.2, 0.02]] }]],
  gun_burst: [[482122], [165394, 0, 2.2], [201668, 0, 2.6], [239138, 0, 2.2]],
  gun_cannon: [[854186, 0.48, 1.9], [441373]],
  gun_tank: [[239135, 0, 3.35], [239135, 3.38, 8.3], [127845]],
  impact: [[789388], [179341, 0.35, 0.75], [179341, 2.25, 2.6], [179341, 3.35, 3.65], [179341, 5.4, 5.75]],
  incoming: [[241840, 0, 1.62, { on: 0 }], [241837, 0, 1.62, { on: 0 }], [241838, 0, 2.1, { on: 0 }]],
  brrt: [[153492, 0.18, 1.9, { fade: 0.3 }], [557595, 0, 1.9, { fade: 0.3 }]],
  backfire: [[675723, 0, 0.9], [675723, 1.78, 2.7], [675723, 3.92, 4.65], [675723, 4.98, 5.75], [675723, 5.78, 6.8], [105351, 0, 1.2]],
  crackle: [[797835, 1.45, 1.62], [797835, 1.66, 1.85], [797835, 2.06, 2.25], [797835, 5.17, 5.35], [797835, 6.66, 6.85]],
  blowoff: [[131934, 0.3, 2.4], [416080, 0, 1.6, { fade: 0.8 }]],
  land: [[675466, 0, 0.9], [215162, 0, 0.6, { layer: [[675466, 0, 0.5, 0.5, 0]] }]],
  whoosh: [[171447, 0.6, 2.8, { on: 0 }], [462862, 0, 99, { on: 0 }], [60013]],
  spark: [[189630], [396470, 0, 0.5], [396470, 2, 2.5], [396470, 5, 5.4]],
  zap: [[136542], [512471], [160421, 0, 0.9]],
  stop_freeze: [[181889, 0, 99, { layer: [[75329, 0, 1.6, 0.6, 0]] }]],
  stop_rewind: [[402451, 0, 1.4, { fade: 0.4 }]],
  stop_warp: [[446010, 0, 99, { layer: [[60013, 0, 0.4, 0.8, 0.45]] }], [446010]],
  stopOut_freeze: [[683101]], stopOut_rewind: [[680836, 0, 1.6, { fade: 0.5 }]],
  tick: [[188033, 0.08, 0.32], [188033, 1.08, 1.32]],
  chime_star: [[635665, 0, 3, { fade: 1 }]], chime_mission: [[116779, 0, 2.9]], chime_other: [[243701]],
  ui_click: [[253168]], ui_back: [[146721]], ui_denied: [[249300]], ui_count: [[342200]], ui_go: [[243701]]
};
const LOOP = {
  eng_idle: [535038, 0.05, 2.12, { xf: 0.08 }], eng_mid: [535040, 0.05, 1.70, { xf: 0.08 }], eng_high: [535041, 0.05, 1.52, { xf: 0.08 }],
  skid: [71739, 5.25, 7.0, { xf: 0.2 }], road: [383470, 10, 22, { xf: 0.6, hp: 120 }],
  rain: [380153, 3, 19, { xf: 1.2, stereo: true }], city: [223093, 2, 18, { xf: 1.5, stereo: true }],
  heli: [187678, 0.2, 5.6, { xf: 0.3 }], props: [251971, 8, 16, { xf: 0.8 }],
  rocket: [146770, 0.2, 4.6, { xf: 0.3 }], jet: [104883, 12, 24, { xf: 0.8 }],
  siren_wail: [159753, 0.5, 16.5, { xf: 0.15 }], siren_yelp: [58015, 0.3, 5.0, { xf: 0.05 }]
};
const manifest = { one: {}, loop: {} };
function encode(name, chans, rate = 96) {
  writeWav(`tmp/${name}.wav`, SR, chans);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", `tmp/${name}.wav`, "-c:a", "libmp3lame", "-b:a", (rate * chans.length) + "k", `${OUT}/${name}.mp3`]);
  return fs.statSync(`${OUT}/${name}.mp3`).size;
}
let total = 0;
const only = process.argv[2] ? new RegExp(process.argv[2]) : null;
for (const [name, specs] of Object.entries(ONE)) {
  manifest.one[name] = specs.map((s, k) => `${name}_${k}.mp3`);
  if (only && !only.test(name)) { specs.forEach(s => { used.add(s[0]); (s[3]?.layer || []).forEach(l => used.add(l[0])); }); continue; }
  specs.forEach((s, k) => { total += encode(`${name}_${k}`, oneShot(s)); });
}
for (const [name, s] of Object.entries(LOOP)) {
  if (only && !only.test(name)) { used.add(s[0]); manifest.loop[name] = JSON.parse(fs.readFileSync("loops.json"))[name]; continue; }
  const { ch, L } = loop(s);
  total += encode(name, ch, name.startsWith("eng") ? 128 : ({ city: 48, rain: 64, siren_wail: 64, road: 64, jet: 80, props: 64 })[name] || 96);
  manifest.loop[name] = { f: `${name}.mp3`, a: +(L * 0.3).toFixed(5), b: +(L * 1.3).toFixed(5) };
}
fs.writeFileSync("loops.json", JSON.stringify(manifest.loop));
const cred = [...used].sort((a, b) => a - b).map(id => `  ${id}: ${JSON.stringify(credits[id].title)} by ${credits[id].user}`);
fs.writeFileSync(JS, `/* Recorded sound: CC0 (public domain) recordings from freesound.org, cut,
   looped and levelled by chrono-chase's sfx build (see sfx/CREDITS.txt).
   one:  name -> variants (files in /sfx)
   loop: name -> file and its seamless loop region in seconds (the file
         holds the loop twice, so the region sits clear of any padding). */
export const SAMPLES = ${JSON.stringify(manifest.one, null, 1)};
export const LOOPS = ${JSON.stringify(manifest.loop, null, 1)};
`);
fs.writeFileSync(`${OUT}/CREDITS.txt`, "All recordings are CC0 1.0 (public domain) from freesound.org. Thank you:\n" + [...used].sort((a, b) => a - b).map(id => `${credits[id].url}  ${credits[id].title} -- ${credits[id].user}`).join("\n") + "\n");
console.log("files", fs.readdirSync(OUT).length, "bytes this run", total);
