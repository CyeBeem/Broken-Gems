/* Chrono Chase leaderboard. Cloudflare Worker + D1, free tier.

   GET  /top?n=50   -> { rows: [{ name, score, stars, time }] }
   POST /submit     { name, score, stars, time, dist } -> { rank }

   Keeps each name's best run. Light sanity checks so obviously impossible
   numbers are refused, and one post per address every 15 seconds. */

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Max-Age": "86400"
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...CORS } });
const NAME = /^[A-Za-z0-9 _\-.]{2,16}$/;
const BLOCK = /(fuck|shit|cunt|nigg|fag|rape|hitler|nazi)/i;

async function sha(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].slice(0, 12).map(b => b.toString(16).padStart(2, "0")).join("");
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

    if (req.method === "GET" && url.pathname === "/top") {
      const n = Math.max(1, Math.min(100, parseInt(url.searchParams.get("n") || "50", 10) || 50));
      const { results } = await env.DB.prepare("SELECT name, score, stars, time FROM scores ORDER BY score DESC, at ASC LIMIT ?").bind(n).all();
      return json({ rows: results || [] });
    }

    if (req.method === "POST" && url.pathname === "/submit") {
      let b;
      try { b = await req.json(); } catch (e) { return json({ error: "bad request" }, 400); }
      const name = String(b.name || "").trim().toUpperCase();
      const score = Math.floor(Number(b.score)), stars = Math.floor(Number(b.stars)), time = Math.floor(Number(b.time)), dist = Math.floor(Number(b.dist) || 0);
      if (!NAME.test(name) || BLOCK.test(name)) return json({ error: "pick another name" }, 400);
      if (![score, stars, time].every(Number.isFinite) || score < 0 || stars < 0 || stars > 60 || time < 0 || time > 86400)
        return json({ error: "bad numbers" }, 400);
      // plausibility: points and stars can only come so fast
      if (score > (time + 60) * 2500 || stars > 3 + time / 15) return json({ error: "run did not add up" }, 400);

      const ip = await sha((req.headers.get("cf-connecting-ip") || "?") + (env.SALT || "cc"));
      const now = Date.now();
      const last = await env.DB.prepare("SELECT at FROM posts WHERE ip = ?").bind(ip).first();
      if (last && now - last.at < 15000) return json({ error: "slow down a moment" }, 429);
      await env.DB.prepare("INSERT INTO posts (ip, at) VALUES (?, ?) ON CONFLICT(ip) DO UPDATE SET at = excluded.at").bind(ip, now).run();

      await env.DB.prepare(
        `INSERT INTO scores (name, score, stars, time, dist, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(name) DO UPDATE SET score = excluded.score, stars = excluded.stars, time = excluded.time, dist = excluded.dist, at = excluded.at
         WHERE excluded.score > scores.score`
      ).bind(name, score, stars, time, dist, now).run();
      const best = await env.DB.prepare("SELECT score FROM scores WHERE name = ?").bind(name).first();
      const above = await env.DB.prepare("SELECT COUNT(*) AS c FROM scores WHERE score > ?").bind(best.score).first();
      return json({ rank: (above.c || 0) + 1, best: best.score });
    }
    return json({ error: "not found" }, 404);
  }
};
