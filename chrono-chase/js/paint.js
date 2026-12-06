/* Getaway-car paint for multiplayer. Every racer in a round has their own
   colour: a pick is refused if it's too close (CIEDE2000 colour difference,
   the one that matches what eyes see) to a colour another racer already has. */

export const DEFAULT_PAINT = 0x9e0c18;
export const TOO_CLOSE = 14;
/* The swatches: every pair is at least ~16 apart, so any mix of them is legal. */
export const SWATCHES = [
  [0x9e0c18, "RED"], [0xe0601a, "ORANGE"], [0xe0a414, "YELLOW"], [0x7ac70c, "LIME"], [0x12a35a, "GREEN"], [0x7fe0b0, "MINT"],
  [0x0fb5b5, "TEAL"], [0x5aa8f0, "SKY"], [0x1450d8, "BLUE"], [0x14235e, "NAVY"], [0x8a1fc2, "PURPLE"], [0xb490f0, "LILAC"],
  [0xd0247a, "PINK"], [0x5a0c2e, "WINE"], [0x6b3a1c, "BROWN"], [0xdcdce4, "WHITE"], [0x8a8d94, "SILVER"], [0x26262c, "BLACK"]
];
export const PAINTS = SWATCHES.map(s => s[0]);

function lab(hex) {
  const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const r = f(hex >> 16 & 255), g = f(hex >> 8 & 255), b = f(hex & 255);
  let x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047, y = r * 0.2126 + g * 0.7152 + b * 0.0722, z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
  const h = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  x = h(x); y = h(y); z = h(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
export function de(a, b) {
  const [L1, a1, b1] = lab(a), [L2, a2, b2] = lab(b), rad = Math.PI / 180;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cm = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
  const p1 = a1 * (1 + G), p2 = a2 * (1 + G);
  const c1 = Math.hypot(p1, b1), c2 = Math.hypot(p2, b2);
  const h1 = (Math.atan2(b1, p1) / rad + 360) % 360, h2 = (Math.atan2(b2, p2) / rad + 360) % 360;
  const dL = L2 - L1, dC = c2 - c1;
  let dh = c1 * c2 === 0 ? 0 : h2 - h1; if (dh > 180) dh -= 360; else if (dh < -180) dh += 360;
  const dH = 2 * Math.sqrt(c1 * c2) * Math.sin(dh * rad / 2);
  const Lm = (L1 + L2) / 2, Cp = (c1 + c2) / 2;
  let hm = h1 + h2; if (c1 * c2 !== 0) hm = Math.abs(h1 - h2) > 180 ? (h1 + h2 + (h1 + h2 < 360 ? 360 : -360)) / 2 : (h1 + h2) / 2;
  const T = 1 - 0.17 * Math.cos((hm - 30) * rad) + 0.24 * Math.cos(2 * hm * rad) + 0.32 * Math.cos((3 * hm + 6) * rad) - 0.2 * Math.cos((4 * hm - 63) * rad);
  const SL = 1 + 0.015 * (Lm - 50) ** 2 / Math.sqrt(20 + (Lm - 50) ** 2), SC = 1 + 0.045 * Cp, SH = 1 + 0.015 * Cp * T;
  const RT = -2 * Math.sqrt(Cp ** 7 / (Cp ** 7 + 25 ** 7)) * Math.sin(60 * Math.exp(-(((hm - 275) / 25) ** 2)) * rad);
  return Math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH));
}

/* The first taken colour that's too close to c, or null. */
export function clash(c, taken) {
  let best = null, bd = TOO_CLOSE;
  for (const t of taken) { const d = de(c, t.c); if (d < bd) { bd = d; best = t; } }
  return best;
}
/* c if it's free; otherwise the free swatch that looks most like it (a
   generated colour only once all eighteen swatches are gone). */
export function nearestFree(c, taken) {
  if (c == null) c = DEFAULT_PAINT;
  if (!clash(c, taken)) return c;
  const pick = cands => { let best = null, bd = 1e9; for (const k of cands) { if (clash(k, taken)) continue; const d = de(c, k); if (d < bd) { bd = d; best = k; } } return best; };
  const extra = [];
  for (let h = 0; h < 360; h += 10) for (const l of [0.3, 0.5, 0.7]) extra.push(hsl(h, 0.78, l));
  return pick(PAINTS) ?? pick(extra) ?? c;
}
export function hsl(h, s, l) {
  const f = n => { const k = (n + h / 30) % 12, a = s * Math.min(l, 1 - l); return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return (f(0) << 16) | (f(8) << 8) | f(4);
}
export function toHSL(c) {
  const r = (c >> 16 & 255) / 255, g = (c >> 8 & 255) / 255, b = (c & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: d ? d / (1 - Math.abs(2 * l - 1)) : 0, l };
}
export const css = c => "#" + (c >>> 0).toString(16).padStart(6, "0");
export const validPaint = c => Number.isInteger(c) && c >= 0 && c <= 0xffffff;
