// node dl.mjs id id ...  -> raw/<id>.mp3 + credits.json (verifies CC0 on the sound page)
import fs from "node:fs";
const ids = process.argv.slice(2);
const cf = "credits.json", credits = fs.existsSync(cf) ? JSON.parse(fs.readFileSync(cf)) : {};
const H = { headers: { "User-Agent": "Mozilla/5.0" } };
await Promise.all(ids.map(async (id, i) => {
  await new Promise(r => setTimeout(r, i * 150));
  if (credits[id] && fs.existsSync(`raw/${id}.mp3`)) return;
  try {
    const r = await fetch(`https://freesound.org/s/${id}/`, H); const h = await r.text();
    const cc0 = /publicdomain\/zero\/1\.0/.test(h);
    const mp3p = (h.match(new RegExp(String.raw`previews/\d+/${id}_\d+-lq\.mp3`)) || [])[0], mp3 = mp3p && "https://cdn.freesound.org/" + mp3p;
    const title = (h.match(/data-title="([^"]*)"/) || [])[1];
    const user = (r.url.match(/people\/([^/]+)/) || [])[1];
    if (!cc0 || !mp3) { console.log(id, "SKIP", cc0, !!mp3); return; }
    const b = Buffer.from(await (await fetch(mp3.replace("-lq.mp3", "-hq.mp3"), H)).arrayBuffer());
    fs.writeFileSync(`raw/${id}.mp3`, b);
    credits[id] = { title, user, url: r.url, license: "CC0 1.0", bytes: b.length };
    console.log(id, b.length, user, title);
  } catch (e) { console.log(id, "ERR", e.message); }
}));
fs.writeFileSync(cf, JSON.stringify(credits, null, 1));
