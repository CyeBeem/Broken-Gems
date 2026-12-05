import fs from "node:fs";
export function readWav(p) {
  const b = fs.readFileSync(p); let o = 12, fmt, data;
  while (o < b.length) { const id = b.toString("ascii", o, o + 4), n = b.readUInt32LE(o + 4); if (id === "fmt ") fmt = { ch: b.readUInt16LE(o + 10), sr: b.readUInt32LE(o + 12), bits: b.readUInt16LE(o + 22), tag: b.readUInt16LE(o + 8) }; if (id === "data") data = b.subarray(o + 8, o + 8 + n); o += 8 + n + (n & 1); }
  const n = data.length / (fmt.bits / 8) / fmt.ch, out = Array.from({ length: fmt.ch }, () => new Float32Array(n));
  for (let i = 0; i < n; i++) for (let c = 0; c < fmt.ch; c++) { const k = (i * fmt.ch + c); out[c][i] = fmt.bits === 32 ? data.readFloatLE(k * 4) : data.readInt16LE(k * 2) / 32768; }
  return { sr: fmt.sr, ch: out };
}
export function writeWav(p, sr, chans) {
  const n = chans[0].length, C = chans.length, b = Buffer.alloc(44 + n * C * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * C * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(C, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * C * 2, 28); b.writeUInt16LE(C * 2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * C * 2, 40);
  for (let i = 0; i < n; i++) for (let c = 0; c < C; c++) b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(chans[c][i] * 32767))), 44 + (i * C + c) * 2);
  fs.writeFileSync(p, b);
}
