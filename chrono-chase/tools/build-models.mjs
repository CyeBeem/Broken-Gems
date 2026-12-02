/* Builds every model into ../models/*.glb.
     node tools/build-models.mjs            all models
     node tools/build-models.mjs player     just the ones named */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeGLB } from "./mesh.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "..", "models");

const sources = {
  player: () => import("./models/player.mjs"),
  vehicles: () => import("./models/vehicles.mjs"),
  props: () => import("./models/props.mjs")
};

const only = process.argv.slice(2);
let total = 0, count = 0;
for (const [name, load] of Object.entries(sources)) {
  let mod;
  try { mod = await load(); } catch (e) { if (e.code === "ERR_MODULE_NOT_FOUND") continue; throw e; }
  const built = mod.buildAll ? mod.buildAll() : { [name]: mod.build() };
  for (const [id, root] of Object.entries(built)) {
    if (only.length && !only.includes(id) && !only.includes(name)) continue;
    const r = writeGLB(path.join(out, id + ".glb"), root);
    total += r.bytes; count++;
    console.log(id.padEnd(18), String(r.tris).padStart(6), "tris", (r.bytes / 1024).toFixed(1).padStart(7), "KB");
  }
}
console.log(`${count} models, ${(total / 1024).toFixed(0)} KB`);
