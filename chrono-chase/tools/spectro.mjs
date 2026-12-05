/* Spectrogram PNG of a 16-bit stereo WAV (left channel), log frequency 30 Hz-20 kHz.
     node tools/spectro.mjs in.wav out.png [secondsMax] */
import fs from "fs"; import zlib from "zlib";
const [,, inp, outp, maxS] = process.argv;
const b = fs.readFileSync(inp), sr = b.readUInt32LE(24), n = (b.length - 44) / 4;
const lim = Math.min(n, Math.round((+maxS || 99) * sr));
const x = new Float32Array(lim); for (let i = 0; i < lim; i++) x[i] = b.readInt16LE(44 + i * 4) / 32768;
const N = 2048, W = 900, H = 300, hop = Math.max(1, Math.floor((lim - N) / W));
const img = Buffer.alloc((W * 3 + 1) * (H + 40));
const re = new Float64Array(N), im = new Float64Array(N);
function fft() { for (let i = 1, j = 0; i < N; i++) { let bit = N >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= N; len <<= 1) { const a = -2 * Math.PI / len; for (let i = 0; i < N; i += len) for (let k = 0; k < len / 2; k++) { const c = Math.cos(a * k), s = Math.sin(a * k), ur = re[i + k], ui = im[i + k], vr = re[i + k + len / 2] * c - im[i + k + len / 2] * s, vi = re[i + k + len / 2] * s + im[i + k + len / 2] * c; re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi; } } }
const f0 = 30, f1 = 20000;
for (let col = 0; col < W; col++) {
  const s0 = col * hop; for (let i = 0; i < N; i++) { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N); re[i] = (x[s0 + i] || 0) * w; im[i] = 0; }
  fft();
  for (let row = 0; row < H; row++) {
    const f = f0 * Math.pow(f1 / f0, 1 - row / H), bin = Math.min(N / 2 - 1, Math.round(f / sr * N));
    const db = 20 * Math.log10(Math.hypot(re[bin], im[bin]) + 1e-9), v = Math.max(0, Math.min(1, (db + 40) / 80));
    const o = row * (W * 3 + 1) + 1 + col * 3; img[o] = v * 255; img[o + 1] = Math.pow(v, 2) * 255; img[o + 2] = Math.pow(v, 4) * 255 + (1 - v) * 40;
  }
}
// waveform strip
for (let col = 0; col < W; col++) { let p = 0; for (let i = col * hop; i < col * hop + hop && i < lim; i++) p = Math.max(p, Math.abs(x[i])); const hgt = Math.round(p * 38); for (let r = 0; r < 40; r++) { const o = (H + r) * (W * 3 + 1) + 1 + col * 3; const on = 39 - r < hgt; img[o] = img[o + 1] = img[o + 2] = on ? 200 : 10; } }
for (let r = 0; r < H + 40; r++) img[r * (W * 3 + 1)] = 0;
const crc = (buf) => { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } let v = 0xffffffff; for (const by of buf) v = t[(v ^ by) & 255] ^ (v >>> 8); return (v ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H + 40, 4); ihdr[8] = 8; ihdr[9] = 2;
fs.writeFileSync(outp, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(img)), chunk("IEND", Buffer.alloc(0))]));
