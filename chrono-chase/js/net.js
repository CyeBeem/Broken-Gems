/* Multiplayer plumbing.

   Nothing runs on a server of ours: the party leader's browser IS the game
   server, and every other player connects straight to it over WebRTC (a
   star, host in the middle). The little Cloudflare Worker next to the
   leaderboard only keeps the list of open lobbies and passes the one-off
   connection handshake (offer / answer) between two browsers.

   Two data channels per player:
     rel  ordered + reliable   JSON: lobby state, events, round control
     unr  unordered, no resend binary: position snapshots, 20 a second */

import { LEADERBOARD_URL } from "./config.js";

const API = LEADERBOARD_URL + "/mp";
const post = async (path, body) => {
  const r = await fetch(API + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || "server said no (" + r.status + ")");
  return d;
};
const get = async (path) => {
  const r = await fetch(API + path, { cache: "no-store" });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || "server said no (" + r.status + ")");
  return d;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

export const Lobbies = {
  list: () => get("/list").then(d => d.lobbies || []),
  create: (name, pub, info) => post("/create", { name, pub, info }),
  beat: (id, token, name, pub, info) => post("/beat", { id, token, name, pub, info }),
  close: (id, token) => post("/close", { id, token }).catch(() => {}),
  join: (q) => post("/join", q),
  closeUrl: API + "/close"
};

let iceCache = null;
async function ice() {
  if (iceCache && iceCache.at > Date.now() - 3600e3) return iceCache.v;
  try { const d = await get("/ice"); iceCache = { v: d.iceServers, at: Date.now() }; }
  catch (e) { iceCache = { v: [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }], at: Date.now() - 3500e3 }; }
  return iceCache.v;
}
/* Wait for the browser to find all its addresses, so one offer / answer
   carries everything (no trickling candidates through the slow relay). */
function gathered(pc, ms = 2600) {
  return new Promise(res => {
    if (pc.iceGatheringState === "complete") return res();
    const t = setTimeout(res, ms);
    pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); res(); } });
  });
}

/* One connection to one other browser. */
class Peer {
  constructor(id, pc) {
    this.id = id; this.pc = pc; this.rel = null; this.unr = null;
    this.open = false; this.rtt = 0; this.closed = false;
    this.onmsg = null; this.onbin = null; this.onclose = null; this.onopen = null;
  }
  attach(dc) {
    dc.binaryType = "arraybuffer";
    if (dc.label === "rel") this.rel = dc; else this.unr = dc;
    dc.onmessage = e => {
      if (typeof e.data === "string") { let m; try { m = JSON.parse(e.data); } catch (err) { return; } this.onmsg && this.onmsg(m); }
      else this.onbin && this.onbin(e.data);
    };
    dc.onopen = () => this.check();
    dc.onclose = () => this.close();
    if (dc.readyState === "open") this.check();
  }
  check() {
    if (this.open || !this.rel || this.rel.readyState !== "open") return;
    this.open = true;
    this.onopen && this.onopen();
  }
  send(m) { if (this.rel && this.rel.readyState === "open") { try { this.rel.send(typeof m === "string" ? m : JSON.stringify(m)); } catch (e) {} } }
  sendBin(buf) {
    const c = this.unr && this.unr.readyState === "open" ? this.unr : null;
    if (c && c.bufferedAmount < 96000) { try { c.send(buf); } catch (e) {} }
  }
  close() {
    if (this.closed) return;
    this.closed = true; this.open = false;
    try { this.pc.close(); } catch (e) {}
    this.onclose && this.onclose();
  }
}

/* The party leader's side: listens for players knocking, accepts them. */
export class HostNet {
  constructor(lobby, h) {
    this.lobby = lobby;           // { id, token }
    this.h = h;                   // { join(peer, hello), leave(peer), msg(peer, m), bin(peer, buf) }
    this.peers = new Map();
    this.alive = true;
    this.loop();
  }
  async loop() {
    while (this.alive) {
      try {
        const d = await get(`/sig?lobby=${this.lobby.id}&dest=host&token=${this.lobby.token}`);
        for (const m of d.msgs || []) this.offer(m.src, m.body).catch(e => console.warn("mp: offer failed", e));
      } catch (e) { /* offline for a moment: keep trying */ }
      await sleep(this.peers.size || this.fast ? 1200 : 1600);
    }
  }
  async offer(src, body) {
    let o; try { o = JSON.parse(body); } catch (e) { return; }
    if (!o || o.type !== "offer" || this.peers.has(src)) return;
    const pc = new RTCPeerConnection({ iceServers: await ice() });
    const p = new Peer(src, pc);
    p.hello = o.hello || {};
    this.peers.set(src, p);
    pc.ondatachannel = e => p.attach(e.channel);
    p.onopen = () => this.h.join(p, p.hello);
    p.onmsg = m => this.h.msg(p, m);
    p.onbin = b => this.h.bin(p, b);
    p.onclose = () => { this.peers.delete(src); this.h.leave(p); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") p.close();
      if (pc.connectionState === "disconnected") setTimeout(() => { if (pc.connectionState === "disconnected") p.close(); }, 6000);
    };
    // never connected at all: forget them
    setTimeout(() => { if (!p.open) p.close(); }, 30000);
    await pc.setRemoteDescription({ type: "offer", sdp: o.sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    await post("/sig", { lobby: this.lobby.id, src: "host", dest: src, token: this.lobby.token, body: JSON.stringify({ type: "answer", sdp: pc.localDescription.sdp }) });
  }
  send(p, m) { p.send(m); }
  broadcast(m, except) { const s = JSON.stringify(m); for (const p of this.peers.values()) if (p !== except && p.open) p.send(s); }
  broadcastBin(buf) { for (const p of this.peers.values()) if (p.open) p.sendBin(buf); }
  kick(id) { const p = this.peers.get(id); if (p) { p.send({ t: "kicked" }); setTimeout(() => p.close(), 300); } }
  stop() {
    this.alive = false;
    for (const p of [...this.peers.values()]) { p.send({ t: "closed" }); setTimeout(() => p.close(), 200); }
    Lobbies.close(this.lobby.id, this.lobby.token);
  }
}

/* A player's side: one connection, to the leader. */
export class ClientNet {
  constructor(h) { this.h = h; this.peer = null; }
  async connect(lobbyId, peerId, hello, onStatus) {
    const pc = new RTCPeerConnection({ iceServers: await ice() });
    const p = new Peer("host", pc);
    // listen from the very start: the lobby arrives the moment the line opens
    p.onmsg = m => this.h.msg(m);
    p.onbin = b => this.h.bin(b);
    p.attach(pc.createDataChannel("rel", { ordered: true }));
    p.attach(pc.createDataChannel("unr", { ordered: false, maxRetransmits: 0 }));
    onStatus && onStatus("FINDING A ROUTE");
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    onStatus && onStatus("KNOCKING");
    await post("/sig", { lobby: lobbyId, src: peerId, dest: "host", body: JSON.stringify({ type: "offer", sdp: pc.localDescription.sdp, hello }) });
    // wait for the host's answer
    const t0 = Date.now();
    let answer = null;
    while (!answer && Date.now() - t0 < 25000) {
      await sleep(700);
      try {
        const d = await get(`/sig?lobby=${lobbyId}&dest=${peerId}`);
        for (const m of d.msgs || []) { const o = JSON.parse(m.body); if (o.type === "answer") answer = o; }
      } catch (e) {}
    }
    if (!answer) { p.close(); throw new Error("the host didn't answer"); }
    onStatus && onStatus("CONNECTING");
    await pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    await new Promise((res, rej) => {
      if (p.open) return res();
      p.onopen = res;
      setTimeout(() => rej(new Error("couldn't reach the host (their network may be blocking it)")), 15000);
    });
    p.onclose = () => this.h.lost();
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") p.close();
      if (pc.connectionState === "disconnected") setTimeout(() => { if (pc.connectionState === "disconnected") p.close(); }, 6000);
    };
    this.peer = p;
    return p;
  }
  send(m) { this.peer && this.peer.send(m); }
  sendBin(b) { this.peer && this.peer.sendBin(b); }
  stop() { if (this.peer) { this.peer.onclose = null; this.peer.close(); } }
}
