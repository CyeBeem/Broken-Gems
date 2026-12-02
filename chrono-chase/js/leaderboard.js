/* Global leaderboard: a tiny Cloudflare Worker + D1 on the free tier
   (see ../worker). If it can't be reached, scores still land on a local
   board so nothing is lost. */

import { LEADERBOARD_URL } from "./config.js";
import { Prefs } from "./save.js";

const local = () => Prefs.get("localBoard", []);

export async function fetchTop(n = 50) {
  try {
    const r = await fetch(`${LEADERBOARD_URL}/top?n=${n}`, { cache: "no-store" });
    if (!r.ok) throw new Error(r.status);
    const d = await r.json();
    return { online: true, rows: d.rows || [] };
  } catch (e) {
    return { online: false, rows: local() };
  }
}

export async function submitScore(entry) {
  // always keep a local copy
  const board = local();
  board.push({ name: entry.name, score: entry.score, stars: entry.stars, time: entry.time, at: Date.now() });
  board.sort((a, b) => b.score - a.score);
  Prefs.set("localBoard", board.slice(0, 25));
  try {
    const r = await fetch(`${LEADERBOARD_URL}/submit`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(entry)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: d.error || "Server said no (" + r.status + ")" };
    return { ok: true, rank: d.rank };
  } catch (e) {
    return { ok: false, error: "Leaderboard offline -- saved on this computer" };
  }
}

export function cleanName(s) {
  return String(s || "").toUpperCase().replace(/[^A-Z0-9 _\-.]/g, "").trim().slice(0, 16);
}
