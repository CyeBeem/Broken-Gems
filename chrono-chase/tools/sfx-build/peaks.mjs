// node peaks.mjs id [t0 t1] -> averaged spectrum peaks (Hz) under 1500 Hz with 1 Hz resolution
import { readWav } from "./wavio.mjs";
const [id, t0 = "0", t1 = "999"] = process.argv.slice(2);
const { sr, ch } = readWav(`wav/${id}.wav`); const x = ch[0].subarray(Math.floor(+t0 * sr), Math.min(ch[0].length, Math.floor(+t1 * sr)));
const N = 32768, mag = new Float64Array(1500);
let frames = 0;
for (let s = 0; s + N <= x.length || (frames === 0 && s === 0); s += N / 2) {
  const seg = new Float64Array(N); for (let i = 0; i < N && s + i < x.length; i++) seg[i] = x[s + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
  for (let f = 20; f < 1500; f++) { const k = f * N / sr; let re = 0, im = 0; const w = 2 * Math.PI * k / N; for (let i = 0; i < N; i += 2) { re += seg[i] * Math.cos(w * i); im -= seg[i] * Math.sin(w * i); } mag[f] += Math.hypot(re, im); }
  frames++; if (s + N > x.length) break;
}
const pk = []; for (let f = 22; f < 1498; f++) if (mag[f] > mag[f - 1] && mag[f] >= mag[f + 1] && mag[f] > mag[f - 2] && mag[f] >= mag[f + 2]) pk.push([f, mag[f]]);
pk.sort((a, b) => b[1] - a[1]); const top = pk[0][1];
console.log(id, (x.length / sr).toFixed(2) + "s", pk.slice(0, 12).map(([f, m]) => `${f}:${(20 * Math.log10(m / top)).toFixed(0)}`).join(" "));
