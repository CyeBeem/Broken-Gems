/* Chrono Chase leaderboard + multiplayer lobby list. Cloudflare Worker + D1, free tier.

   GET  /top?n=50   -> { rows: [{ name, score, stars, time }] }
   POST /submit     { name, score, stars, time, dist } -> { rank }

   Keeps each name's best run. Light sanity checks so obviously impossible
   numbers are refused, and one post per address every 15 seconds.

   Multiplayer runs in the players' browsers (the party leader's browser is
   the server, everyone connects to it over WebRTC). This worker only keeps
   the list of open lobbies and passes the connection handshake along:

   GET  /mp/list                      -> { lobbies: [{ id, name, pub, info }] }
   POST /mp/create { name, pub, info }-> { id, code, token }
   POST /mp/beat   { id, token, name, pub, info }   (host, every few seconds)
   POST /mp/close  { id, token }
   POST /mp/join   { id } | { code }  -> { id, peer, name }   (private needs the code)
   POST /mp/sig    { lobby, src, dest, body, token? }
   GET  /mp/sig?lobby=&dest=&token=   -> { msgs: [{ src, body }] }  (read once)
   GET  /mp/ice                       -> { iceServers }  */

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
      if (score > (time + 60) * 2500 || stars > 5 + time / 8) return json({ error: "run did not add up" }, 400);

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
    if (url.pathname.startsWith("/mp/")) return mp(req, env, url);
    return json({ error: "not found" }, 404);
  }
};

/* ── multiplayer ─────────────────────────────────────────────────────────── */
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";   // no 0/O, 1/l/I
const rand = (n, set = "abcdefghijklmnopqrstuvwxyz0123456789") => {
  const b = crypto.getRandomValues(new Uint8Array(n));
  return [...b].map(x => set[x % set.length]).join("");
};
const LIVE = 30000;           // a lobby whose host hasn't checked in for this long is gone
const cleanLobbyName = s => String(s || "").replace(/[^A-Za-z0-9 '_\-.!?#&]/g, "").trim().slice(0, 28) || "LOBBY";
const cleanInfo = i => { try { const t = JSON.stringify(i || {}); return t.length < 1500 ? t : "{}"; } catch (e) { return "{}"; } };

async function mp(req, env, url) {
  const now = Date.now(), DB = env.DB, path = url.pathname;
  const body = async () => { try { return await req.json(); } catch (e) { return {}; } };
  if (req.method === "GET" && path === "/mp/list") {
    const { results } = await DB.prepare("SELECT id, name, pub, info FROM lobbies WHERE seen > ? ORDER BY created DESC LIMIT 100").bind(now - LIVE).all();
    return json({ lobbies: (results || []).map(r => ({ id: r.id, name: r.name, pub: !!r.pub, info: JSON.parse(r.info || "{}") })) });
  }
  if (req.method === "GET" && path === "/mp/ice") return json({ iceServers: await iceServers(env) });
  if (req.method === "POST" && path === "/mp/create") {
    const b = await body();
    // the odd sweep of dead lobbies and stale handshakes
    if (Math.random() < 0.2) {
      await DB.prepare("DELETE FROM lobbies WHERE seen < ?").bind(now - 600000).run();
      await DB.prepare("DELETE FROM signals WHERE at < ?").bind(now - 120000).run();
    }
    const id = rand(10), token = rand(24);
    for (let k = 0; k < 6; k++) {
      const code = rand(5, CODE_CHARS);
      try {
        await DB.prepare("INSERT INTO lobbies (id, code, token, name, pub, info, seen, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(id, code, token, cleanLobbyName(b.name), b.pub ? 1 : 0, cleanInfo(b.info), now, now).run();
        return json({ id, code, token });
      } catch (e) { /* code taken: roll again */ }
    }
    return json({ error: "could not make a lobby" }, 500);
  }
  if (req.method === "POST" && path === "/mp/beat") {
    const b = await body();
    const r = await DB.prepare("UPDATE lobbies SET name = ?, pub = ?, info = ?, seen = ? WHERE id = ? AND token = ?")
      .bind(cleanLobbyName(b.name), b.pub ? 1 : 0, cleanInfo(b.info), now, String(b.id), String(b.token)).run();
    return json({ ok: !!(r.meta && r.meta.changes) });
  }
  if (req.method === "POST" && path === "/mp/close") {
    const b = await body();
    const r = await DB.prepare("DELETE FROM lobbies WHERE id = ? AND token = ?").bind(String(b.id), String(b.token)).run();
    if (r.meta && r.meta.changes) await DB.prepare("DELETE FROM signals WHERE lobby = ?").bind(String(b.id)).run();
    return json({ ok: true });
  }
  if (req.method === "POST" && path === "/mp/join") {
    const b = await body();
    let row;
    if (b.code) row = await DB.prepare("SELECT id, name, pub, code FROM lobbies WHERE code = ? AND seen > ?").bind(String(b.code), now - LIVE).first();
    else if (b.id) row = await DB.prepare("SELECT id, name, pub, code FROM lobbies WHERE id = ? AND seen > ?").bind(String(b.id), now - LIVE).first();
    if (!row) return json({ error: b.code ? "no lobby with that code" : "that lobby has closed" }, 404);
    if (!row.pub && b.code !== row.code) return json({ error: "this lobby is private: enter its code" }, 403);
    return json({ id: row.id, peer: rand(12), name: row.name });
  }
  if (path === "/mp/sig") {
    if (req.method === "POST") {
      const b = await body();
      const lobby = String(b.lobby || ""), dest = String(b.dest || ""), src = String(b.src || "");
      const text = typeof b.body === "string" ? b.body : JSON.stringify(b.body || null);
      if (!lobby || !dest || !src || text.length > 20000) return json({ error: "bad signal" }, 400);
      // only the host (who holds the token) may speak as the host
      if (src === "host") {
        const ok = await DB.prepare("SELECT 1 FROM lobbies WHERE id = ? AND token = ?").bind(lobby, String(b.token || "")).first();
        if (!ok) return json({ error: "not the host" }, 403);
      } else if (dest !== "host") return json({ error: "bad signal" }, 400);
      await DB.prepare("INSERT INTO signals (lobby, dest, src, body, at) VALUES (?, ?, ?, ?, ?)").bind(lobby, dest, src, text, now).run();
      return json({ ok: true });
    }
    const lobby = url.searchParams.get("lobby") || "", dest = url.searchParams.get("dest") || "";
    if (dest === "host") {
      const ok = await DB.prepare("SELECT 1 FROM lobbies WHERE id = ? AND token = ?").bind(lobby, url.searchParams.get("token") || "").first();
      if (!ok) return json({ error: "not the host" }, 403);
    }
    const { results } = await DB.prepare("SELECT id, src, body FROM signals WHERE lobby = ? AND dest = ? ORDER BY id LIMIT 20").bind(lobby, dest).all();
    if (results && results.length) await DB.prepare(`DELETE FROM signals WHERE id IN (${results.map(() => "?").join(",")})`).bind(...results.map(r => r.id)).run();
    return json({ msgs: (results || []).map(r => ({ src: r.src, body: r.body })) });
  }
  return json({ error: "not found" }, 404);
}

/* STUN always; a TURN relay too if a free Cloudflare TURN key is configured
   (secrets TURN_KEY_ID + TURN_KEY_TOKEN) -- for players whose networks
   won't let two browsers talk directly. */
async function iceServers(env) {
  const stun = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
  if (!env.TURN_KEY_ID || !env.TURN_KEY_TOKEN) return stun;
  try {
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: "POST", headers: { authorization: `Bearer ${env.TURN_KEY_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ ttl: 86400 })
    });
    if (!r.ok) return stun;
    const d = await r.json();
    return d.iceServers ? stun.concat(d.iceServers) : stun;
  } catch (e) { return stun; }
}
