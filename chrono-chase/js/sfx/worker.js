/* Bakes the sound bank off the main thread and hands each buffer over as
   soon as it's ready, most-needed first. */
import { BANK, render, rateOf } from "./recipes.js";
self.onmessage = e => {
  const sr = e.data.sr, skip = new Set(e.data.skip || []);
  for (const [name, [n]] of Object.entries(BANK)) for (let k = 0; k < n; k++) {
    if (skip.has(name)) continue;
    const ch = render(name, sr, k);
    self.postMessage({ name, k, n, rate: rateOf(name, sr), ch }, ch.map(a => a.buffer));
  }
  self.postMessage({ done: true });
};
