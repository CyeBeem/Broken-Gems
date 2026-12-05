// node fs.mjs "query" [maxDur] [sort]  -> lists CC0 freesound results
const [q, maxDur = "60", sort = "Downloads (most first)"] = process.argv.slice(2);
const u = `https://freesound.org/search/?q=${encodeURIComponent(q)}&f=${encodeURIComponent('license:"Creative Commons 0" duration:[0 TO ' + maxDur + ']')}&s=${encodeURIComponent(sort)}`;
const h = await (await fetch(u, { headers: { "User-Agent": "Mozilla/5.0" } })).text();
const re = /data-sound-id="(\d+)"[\s\S]*?data-username="([^"]*)"[\s\S]*?data-mp3="([^"]*)"[\s\S]*?data-title="([^"]*)"[\s\S]*?data-duration="([^"]*)"[\s\S]*?data-num-downloads="(\d+)"/g;
let m, out = [];
while ((m = re.exec(h))) out.push(`${m[1].padEnd(7)} ${(+m[5]).toFixed(1).padStart(6)}s dl=${m[6].padEnd(6)} ${m[2].slice(0,16).padEnd(16)} ${m[4].slice(0,70)}`);
console.log(out.join("\n") || "(none) " + u);
