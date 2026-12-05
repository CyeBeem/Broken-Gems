/* Bakes the sound bank to WAVs for checking by ear and by numbers.
     node tools/render-sfx.mjs [out dir] [names...]
   Prints render time, length, peak, RMS and spectral balance per sound. */
import { BANK, render, rateOf } from "../js/sfx/recipes.js";
import fs from "fs";
const out = process.argv[2] || "sfx-out", only = process.argv.slice(3), sr = 48000;
fs.mkdirSync(out, { recursive: true });
function wav(path, L, R, sr) {
  const n = L.length, b = Buffer.alloc(44 + n * 4);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 4, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(L[i] * 32767))), 44 + i * 4); b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(R[i] * 32767))), 46 + i * 4); }
  fs.writeFileSync(path, b);
}
// energy in bands via one-pole splits: <200, 200-2k, >2k
function bands(a) {
  let l = 0, m = 0, h = 0, y1 = 0, y2 = 0; const k1 = 1 - Math.exp(-2 * Math.PI * 200 / sr), k2 = 1 - Math.exp(-2 * Math.PI * 2000 / sr);
  for (let i = 0; i < a.length; i++) { y1 += k1 * (a[i] - y1); y2 += k2 * (a[i] - y2); l += y1 * y1; m += (y2 - y1) ** 2; h += (a[i] - y2) ** 2; }
  const s = l + m + h || 1; return [l / s, m / s, h / s].map(v => (v * 100).toFixed(0).padStart(3)).join("/");
}
let total = 0, samples = 0;
for (const [name, [nv]] of Object.entries(BANK)) {
  if (only.length && !only.includes(name)) continue;
  for (let k = 0; k < nv; k++) {
    const t0 = performance.now(), ch = render(name, sr, k), ms = performance.now() - t0, L = ch[0], R = ch[1] || ch[0], rs = rateOf(name, sr);
    total += ms; samples += L.length * ch.length;
    let pk = 0, rms = 0, nan = 0; for (const a of [L, R]) for (let i = 0; i < a.length; i++) { if (!isFinite(a[i])) nan++; pk = Math.max(pk, Math.abs(a[i])); rms += a[i] * a[i]; }
    rms = Math.sqrt(rms / (L.length * 2));
    console.log(`${(name + "#" + k).padEnd(18)} ${ms.toFixed(0).padStart(5)}ms ${(L.length / rs).toFixed(2)}s pk ${pk.toFixed(2)} rms ${(20 * Math.log10(rms + 1e-9)).toFixed(1)}dB  low/mid/high% ${bands(L)}${nan ? "  NaN " + nan : ""}`);
    wav(`${out}/${name}_${k}.wav`, L, R, rs);
  }
}
console.log(`total ${total.toFixed(0)} ms, ${(samples * 4 / 1e6).toFixed(1)} MB as float`);
