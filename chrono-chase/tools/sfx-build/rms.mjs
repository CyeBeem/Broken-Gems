import { readWav } from "./wavio.mjs";
const [id, hop = "0.25"] = process.argv.slice(2); const { sr, ch } = readWav(`wav/${id}.wav`); const x = ch[0];
const H = Math.round(sr * +hop), out = [];
for (let s = 0; s < x.length; s += H) { let e = 0, p = 0; for (let i = s; i < Math.min(x.length, s + H); i++) { e += x[i] * x[i]; p = Math.max(p, Math.abs(x[i])); } out.push(`${(s / sr).toFixed(2)}:${(10 * Math.log10(e / H + 1e-12)).toFixed(0)}/${(20 * Math.log10(p + 1e-9)).toFixed(0)}`); }
console.log(id, out.join(" "));
