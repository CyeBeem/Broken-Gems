/* Multiplayer: the session and the round.

   The party leader's browser is the server. It owns the AI police, the AI
   getaway drivers, the wanted level, who is caught and when the round
   ends. Every other browser owns exactly one thing: its own vehicle. Each
   machine sends where its vehicle is twenty times a second (net.js,
   codec.js) and drives what it receives as puppets.

   Anything one player does to another -- a shot, a taser, a ram that
   wrecks a cop -- is an event, played on every machine but applied only
   by the machine that owns the thing it hits. */

import * as THREE from "three";
import { HostNet, ClientNet, Lobbies } from "./net.js";
import { packet, unpack, F, F2, TYPES, TYPE_INDEX } from "./codec.js";
import { Pilot, VEH, ABIL } from "./pilot.js";
import { Bot } from "./bot.js";
import { MPUI } from "./mpui.js";
import { playerCar } from "./assets.js";
import { playerMaterials } from "./materials.js";
import { PlayerView, newCarState } from "./player.js";
import { Vfx } from "./vfx.js";
import { CITY, SCORE, UNITS, AIR_ROLES, MAX_STARS, starHeat } from "./config.js";
import { Prefs } from "./save.js";
import { cleanName } from "./leaderboard.js";
import { clamp, wrapAngle, damp, lerp } from "./util.js";
import { DEFAULT_PAINT, PAINTS, clash, nearestFree, validPaint } from "./paint.js";

const $ = id => document.getElementById(id);
const P = CITY.PITCH;
export const MAX_HUMANS = 8, MAX_BOTS = 6;
const HEAD = 5, SEND_DT = 1 / 20;
const NID_BOT = 50000, NID_PLAYER = 60000;
/* AI racers take bright, easy-to-follow colours first. */
const BOT_PAINTS = [0x1450d8, 0xe0a414, 0x12a35a, 0xe0601a, 0x8a1fc2, 0x0fb5b5, 0xd0247a, 0x7ac70c, 0x5aa8f0, 0xdcdce4];
const BOT_NAMES = ["VIPER", "GHOST", "BLITZ", "NOVA", "RIOT", "EMBER", "JINX", "HAVOC"];
export const DEFAULTS = { win: "lps", revives: true, timer: 10, cops: "sandbox" };
const copsSetting = v => v === "unlock" ? "unlock" : "sandbox";
export const ST = { FREE: 0, CAUGHT: 1, OUT: 2, WAIT: 3 };
const HOST_ONLY = new Set(["bump", "heat", "caught", "rev", "wk"]);
const GOALS = { block: F2.GOAL_BLOCK, pin: F2.GOAL_PIN, spin: F2.GOAL_BLOCK | F2.GOAL_PIN };
export const esc = s => String(s).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const fmtT = s => { s = Math.max(0, Math.ceil(s)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
const v3 = new THREE.Vector3();
const _props = [];

export class MP {
  constructor(G, K) {
    this.G = G; this.K = K;
    this.role = null; this.net = null; this.room = null; this.game = null;
    this.myId = null;
    this.out = []; this.relay = [];
    this.cars = new Map();          // nid -> a remote getaway car { s, rec, recT, view }
    this.puppets = new Map();       // nid -> a police unit someone else drives
    this.recs = new Map();          // (host) nid -> latest record from a player, for relaying
    this.bumps = new Map();
    this.ctxs = new Map();
    this.bots = [];
    this.tags = new Map();
    // what police abilities look like, on every screen
    this.vfxs = new Vfx(K.fx, K.scene, K.city, K.audio, n => this.posOf(n));
    this.mats = {};
    this.eff = {};
    this.dyn = [];
    this.ui = new MPUI(this);
    this.findPaint();
    this.look = { yaw: 0, pitch: 0, idle: 9 };
    this.bindMouse();
    this.startTicker();
    addEventListener("pagehide", () => { if (this.role === "host" && this.room && !this.offline) navigator.sendBeacon && navigator.sendBeacon(Lobbies.closeUrl, JSON.stringify({ id: this.room.id, token: this.token })); });
  }

  /* ── what main.js asks ──────────────────────────────────────────────── */
  get myNid() { return this.game && this.game.me ? this.game.me.nid : 0; }
  get myPaint() { const c = Prefs.get("mpPaint", DEFAULT_PAINT); return validPaint(c) ? c : DEFAULT_PAINT; }
  get myName() { return cleanName(Prefs.get("name", "")) || "PLAYER"; }
  openHub(msg) { this.ui.openHub(msg); }
  me() { return this.game && this.game.me; }

  /* ── the mouse: look around (and fire) as police or while watching ──── */
  mouseLooks() {
    const g = this.game;
    return !!g && !this.menuOpen && ((g.myTeam === "police" && (this.copState === "drive" || this.copState === "reset")) || this.watching());
  }
  bindMouse() {
    const canvas = () => document.querySelector("canvas");
    addEventListener("mousemove", e => {
      if (!this.mouseLooks()) return;
      // a captured mouse looks around; a free one only while you drag
      if (document.pointerLockElement !== canvas() && !e.buttons) return;
      const k = 0.0024 * (Prefs.get("mouseSens", 1) || 1);
      const L = this.look;
      L.yaw -= e.movementX * k;
      L.pitch = clamp(L.pitch + e.movementY * k, -0.55, 1.1);
      L.idle = 0;
    });
    addEventListener("mousedown", e => {
      if (!this.mouseLooks()) return;
      if (e.target.closest && e.target.closest("button, input, a, .screen.show .panel")) return;
      if (document.pointerLockElement !== canvas()) { this.lockMouse(); return; }
      if (this.game.myTeam !== "police" || this.copState !== "drive") return;
      if (e.button === 0) { this.tapQ = true; this.mouseQ = true; }
      if (e.button === 2) this.tapE = true;
      if (e.button === 1) this.tapX = true;
    });
    addEventListener("mouseup", e => { if (e.button === 0) this.mouseQ = false; });
    addEventListener("contextmenu", e => { if (this.mouseLooks()) e.preventDefault(); });
    addEventListener("wheel", e => {
      if (!this.mouseLooks() || !this.pilot || this.pilot.cls !== "gunship") return;
      this.gunZoom = clamp((this.gunZoom || 1) * Math.exp(e.deltaY * 0.0012), 0.55, 1.6);
    }, { passive: true });
    document.addEventListener("pointerlockchange", () => {
      const locked = !!document.pointerLockElement;
      document.body.classList.toggle("mouse-locked", locked);
      // Esc while locked: the browser takes the key, so open the menu ourselves
      if (!locked && this.mouseLooks() && !this.wantUnlock) { this.lockLostAt = performance.now(); this.toggleMenu(); }
      this.wantUnlock = false; this.mouseQ = false;
    });
  }
  lockMouse() { const c = document.querySelector("canvas"); if (c && c.requestPointerLock && document.pointerLockElement !== c) { try { const r = c.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch (e) {} } }
  unlockMouse() { if (document.pointerLockElement) { this.wantUnlock = true; document.exitPointerLock(); } }
  /* The way the camera looks, flat. */
  viewYaw() {
    const d = this.K.cam.cam.getWorldDirection(v3);
    return Math.atan2(d.x, d.z);
  }
  /* Where the ground glow of my headlights goes (main.js asks). */
  headlight() {
    const g = this.game, pl = this.pilot;
    if (!g || g.myTeam !== "police" || !pl || pl.dead || !pl.u) return null;
    const s = pl.s, u = pl.u;
    if (pl.cls !== "car" && pl.cls !== "moto" && pl.cls !== "hover") return { x: s.x, z: s.z, yaw: s.yaw, w: 0 };
    const f = Math.max(0, u.len * 0.5 - 2.2);
    return { x: s.x + Math.sin(s.yaw) * f, z: s.z + Math.cos(s.yaw) * f, yaw: s.yaw, w: pl.fx.stealth || pl.deployed ? 0 : s.onGround ? 1 : 0.4 };
  }
  /* Sandbox, or earned with the wanted level. */
  copUnlocked(type) {
    const g = this.game;
    if (!g || copsSetting(g.settings.cops) === "sandbox") return true;
    return (UNITS[type].unlock || 1) <= Math.max(1, this.G.stars || 1);
  }
  racerFree() { const g = this.game; return !!g && g.myTeam === "racer" && g.me.status === ST.FREE && !this.menuOpen; }
  spectating() { const g = this.game; return !!g && (g.myTeam === "spec" || (g.myTeam === "racer" && g.me.status === ST.OUT)); }
  /* Busted and waiting on a revive: free to watch the others meanwhile. */
  waiting() { const g = this.game; return !!g && g.myTeam === "racer" && g.me.status === ST.CAUGHT; }
  watching() { return this.spectating() || this.waiting(); }

  /* ── session ────────────────────────────────────────────────────────── */
  async host(name, pub, settings) {
    const R = { name, pub, showCode: false, settings: { win: settings.win, revives: settings.revives, timer: settings.timer, cops: copsSetting(settings.cops) },
      aiSquad: true, leader: "host", players: [{ id: "host", name: this.myName, team: "racer", slot: 0, ping: 0, want: this.myPaint, paint: this.myPaint, rAt: 0 }], bots: [], phase: "lobby", max: MAX_HUMANS };
    const L = await Lobbies.create(name, pub, this.infoFor(R));
    R.id = L.id; R.code = L.code;
    this.room = R; this.token = L.token;
    this.role = "host"; this.myId = "host"; this.G.mp = this;
    this.slotSeq = 1; this.botSeq = 1; this.rSeq = 1;
    this.net = new HostNet({ id: L.id, token: L.token }, {
      join: (p, h) => this.onJoin(p, h), leave: p => this.onLeave(p), msg: (p, m) => this.onHostMsg(p, m), bin: (p, b) => this.onHostBin(p, b)
    });
    this.beatT = setInterval(() => this.beat(), 5000);
    this.pingT = setInterval(() => this.pingAll(), 2000);
    this.G.police.preload(99);
    this.syncTicker();
    this.ui.openLobby();
  }
  /* Solo, as the police: me and the AI squad after one AI getaway driver
     that's properly good. No lobby, no network -- the room only lives here.
     cops: "sandbox" (every vehicle) or "unlock" (earned with the wanted level). */
  solo(cops) {
    if (this.role) this.cleanup();
    const paint = this.myPaint;
    const R = { name: "SOLO", pub: false, showCode: false, solo: true,
      settings: { win: "lps", revives: false, timer: 8, cops: copsSetting(cops) },
      aiSquad: true, leader: "host", players: [{ id: "host", name: this.myName, team: "police", slot: 0, ping: 0, want: paint, paint, rAt: 0 }], bots: [], phase: "lobby", max: 1 };
    this.room = R; this.offline = true; this.token = null;
    this.role = "host"; this.myId = "host"; this.G.mp = this;
    this.slotSeq = 1; this.botSeq = 1; this.rSeq = 1;
    this.net = { peers: new Map(), send() {}, broadcast() {}, broadcastBin() {}, kick() {}, stop() {} };
    this.G.police.preload(99);
    this.syncTicker();
    this.addBot();
    R.bots[0].pro = true;
    this.startRound();
  }
  /* Solo: the same again. */
  soloAgain() {
    const R = this.room; if (!R || !this.offline) return;
    clearTimeout(this.backT);
    if (this.game) this.teardown();
    R.phase = "lobby";
    this.startRound();
  }
  async join(q, onStatus) {
    const J = await Lobbies.join(q);
    this.role = "client"; this.myId = J.peer; this.G.mp = this; this.room = null;
    const net = this.net = new ClientNet({ msg: m => this.net === net && this.onClientMsg(m), bin: b => this.net === net && this.onClientBin(b), lost: () => this.net === net && this.lost() });
    try { await net.connect(J.id, J.peer, { name: this.myName, paint: this.myPaint }, onStatus); }
    catch (e) { if (this.net === net) this.cleanup(); throw e; }
    if (this.net !== net) { net.stop(); throw new Error("cancelled"); }
    this.syncTicker();
    this.G.police.preload(99);
    return J;
  }
  cleanup() {
    if (this.game) this.teardown();
    clearInterval(this.beatT); clearInterval(this.pingT);
    if (this.net) { const n = this.net; this.net = null; try { n.stop(); } catch (e) {} }
    this.role = null; this.room = null; this.myId = null; this.G.mp = null; this.offline = false;
    this.syncTicker();
  }
  leave(msg) {
    this.cleanup();
    this.ui.closeAll();
    if (msg) this.ui.openHub(msg); else this.K.toMenu();
  }
  lost() { if (this.role === "client") this.leave("LOST THE CONNECTION TO THE HOST"); }

  infoFor(R) {
    return { host: this.myName, n: R.players.length, max: MAX_HUMANS, ai: R.aiSquad ? 1 : 0, win: R.settings.win, rev: R.settings.revives ? 1 : 0,
      timer: R.settings.timer, phase: R.phase, bots: R.bots.length, sb: R.settings.cops === "sandbox" ? 1 : 0 };
  }
  beat() { const R = this.room; if (this.role === "host" && R && !this.offline) Lobbies.beat(R.id, this.token, R.name, R.pub, this.infoFor(R)).catch(() => {}); }
  pingAll() { if (this.net && this.role === "host") for (const p of this.net.peers.values()) if (p.open) p.send({ t: "ping", k: performance.now() }); }
  publicRoom() {
    const R = this.room;
    return { name: R.name, pub: R.pub, showCode: R.showCode, code: R.showCode ? R.code : null, settings: R.settings, aiSquad: R.aiSquad,
      leader: "host", players: R.players, bots: R.bots, phase: R.phase, max: MAX_HUMANS };
  }
  sendRoom() {
    if (this.role !== "host") return;
    this.net.broadcast({ t: "room", room: this.publicRoom() });
    this.ui.renderLobby();
  }

  /* ── leader's controls ──────────────────────────────────────────────── */
  setTeam(id, team) {
    const R = this.room, p = R && R.players.find(x => x.id === id);
    if (!p || p.team === team || R.phase !== "lobby") return;
    p.team = team;
    if (team === "racer") p.rAt = this.rSeq++;
    if (!R.players.some(x => x.team === "police")) R.aiSquad = true;
    this.assignPaints();
    this.sendRoom();
  }
  kick(id) {
    const R = this.room; if (!R || id === "host") return;
    const p = R.players.find(x => x.id === id);
    this.net.kick(id);
    R.players = R.players.filter(x => x.id !== id);
    if (!R.players.some(x => x.team === "police")) R.aiSquad = true;
    if (p) this.ui.toast(`${p.name} WAS KICKED`);
    if (!this.game) this.assignPaints();
    if (this.game && p) { const E = this.game.roster.get(p.id); if (E) { this.feed(`<b>${esc(E.name)}</b> was kicked`); if (E.team === "racer" && E.status !== ST.OUT) this.setStatus(E.id, ST.OUT); E.left = true; } this.recs.delete(NID_PLAYER + p.slot); this.squadCheck(); }
    this.sendRoom(); this.beat();
  }
  /* (host, mid-round) The last police player went: the AI squad takes over. */
  squadCheck() {
    const g = this.game;
    if (!g || g.ended || g.aiSquad) return;
    if ([...g.roster.values()].some(E => E.team === "police" && !E.left && !E.bot)) return;
    g.aiSquad = true;
    this.feed("No police left: <b>the AI squad</b> takes over");
  }
  setAISquad(on) {
    const R = this.room; if (!R) return;
    if (!on && !R.players.some(x => x.team === "police")) return;
    R.aiSquad = on; this.sendRoom(); this.beat();
  }
  addBot() {
    const R = this.room; if (!R || R.bots.length >= MAX_BOTS) return;
    const used = new Set(R.bots.map(b => b.name));
    const name = BOT_NAMES.find(n => !used.has(n)) || "BOT " + this.botSeq;
    const taken = this.racerPaints(null), want = [...BOT_PAINTS, ...PAINTS].find(c => !clash(c, taken)) ?? DEFAULT_PAINT;
    R.bots.push({ id: "b" + this.botSeq++, name, want, paint: want, rAt: this.rSeq++ });
    this.assignPaints();
    this.sendRoom(); this.beat();
  }
  removeBot(id) { const R = this.room; if (!R) return; R.bots = R.bots.filter(b => b.id !== id); this.assignPaints(); this.sendRoom(); this.beat(); }

  /* ── paint ──────────────────────────────────────────────────────────── */
  /* Colours the racers already have (everyone on Racer, AI racers too), but
     not the one asking. */
  racerPaints(exceptId) {
    const R = this.room, out = [];
    if (!R) return out;
    for (const p of R.players) if (p.team === "racer" && p.id !== exceptId && p.paint != null) out.push({ c: p.paint, n: p.name, id: p.id });
    for (const b of R.bots) if (b.id !== exceptId && b.paint != null) out.push({ c: b.paint, n: b.name, id: b.id, bot: true });
    return out;
  }
  /* (host) Every racer gets their own colour. Whoever joined Racer first keeps
     theirs; a later one with a clash gets the closest free colour (and gets
     their own back as soon as it's free again). */
  assignPaints() {
    const R = this.room; if (!R) return;
    const racers = [...R.players.filter(p => p.team === "racer"), ...R.bots].sort((a, b) => (a.rAt ?? 0) - (b.rAt ?? 0));
    const taken = [];
    for (const p of racers) { p.paint = nearestFree(p.want, taken); taken.push({ c: p.paint, n: p.name }); }
    for (const p of R.players) if (p.team !== "racer") p.paint = p.want;
  }
  /* Someone picks a colour. Returns null, or the racer it's too close to. */
  pickPaint(id, c) {
    const R = this.room, p = R && R.players.find(x => x.id === id);
    if (!p || !validPaint(c) || R.phase === "game") return null;
    const hit = clash(c, this.racerPaints(id));
    if (hit) return hit;
    p.want = c;
    this.assignPaints();
    this.sendRoom();
    return null;
  }
  /* Me: pick a colour (the leader checks it). */
  choosePaint(c) {
    if (!validPaint(c)) return null;
    const hit = clash(c, this.racerPaints(this.myId));
    if (hit) return hit;
    Prefs.set("mpPaint", c);
    if (this.role === "host") this.pickPaint(this.myId, c);
    else if (this.net) this.net.send({ t: "paint", c });
    return null;
  }
  setSettings(S) {
    const R = this.room; if (!R) return;
    R.settings = { win: S.win, revives: S.revives, timer: S.timer, cops: copsSetting(S.cops) };
    R.pub = !!S.pub;
    Prefs.set("mpSettings", { ...R.settings, pub: R.pub, v: 2 });
    this.sendRoom(); this.beat();
  }
  setShowCode(v) { if (this.room) { this.room.showCode = !!v; this.sendRoom(); } }

  /* ── host: players coming and going ─────────────────────────────────── */
  onJoin(p, hello) {
    const R = this.room;
    if (!R) return;
    if (R.players.length >= MAX_HUMANS) { p.send({ t: "full" }); setTimeout(() => p.close(), 300); return; }
    let name = cleanName(hello && hello.name || "") || "PLAYER";
    const taken = new Set(R.players.map(x => x.name));
    for (let k = 2; taken.has(name); k++) name = (cleanName(hello && hello.name || "") || "PLAYER").slice(0, 13) + " " + k;
    const want = validPaint(hello && hello.paint) ? hello.paint : DEFAULT_PAINT;
    const pl = { id: p.id, name, team: "neutral", slot: this.slotSeq++, ping: 0, want, paint: want };
    R.players.push(pl);
    this.ui.toast(`${name} JOINED`);
    if (this.game) {
      this.feed(`<b>${esc(name)}</b> joined (watching)`);
      const E = { id: pl.id, name, team: "neutral", slot: pl.slot, nid: NID_PLAYER + pl.slot, paint: pl.paint, status: ST.WAIT, score: 0, arrests: 0 };
      this.game.roster.set(E.id, E); this.game.byNid.set(E.nid, E);
    }
    this.sendRoom(); this.beat();
    if (this.game) p.send({ t: "start", r: this.startInfo(true) });
  }
  onLeave(p) {
    const R = this.room; if (!R) return;
    const pl = R.players.find(x => x.id === p.id);
    if (!pl) return;
    R.players = R.players.filter(x => x !== pl);
    if (!R.players.some(x => x.team === "police")) R.aiSquad = true;
    this.ui.toast(`${pl.name} LEFT`);
    if (!this.game) this.assignPaints();
    if (this.game) {
      const E = this.game.roster.get(pl.id);
      if (E) { this.feed(`<b>${esc(E.name)}</b> left`); if (E.team === "racer" && E.status !== ST.OUT) this.setStatus(E.id, ST.OUT); E.left = true; }
      this.recs.delete(NID_PLAYER + pl.slot);
      this.squadCheck();
    }
    this.sendRoom(); this.beat();
  }
  onHostMsg(p, m) {
    if (m.t === "ev") {
      for (const e of m.e || []) {
        if (!e || typeof e.k !== "string") continue;
        this.handleEv(e, p.id);
        if (!HOST_ONLY.has(e.k)) this.relay.push({ e, except: p });
      }
    } else if (m.t === "sc") {
      const E = this.game && this.game.roster.get(p.id); if (E) E.score = +m.s || 0;
    } else if (m.t === "paint") {
      this.pickPaint(p.id, m.c);
    } else if (m.t === "pong") {
      const pl = this.room && this.room.players.find(x => x.id === p.id);
      if (pl) { pl.ping = Math.round(performance.now() - m.k); if (!this.game) this.ui.renderLobby(); }
    }
  }
  onHostBin(p, buf) {
    const pk = unpack(buf); if (!pk) return;
    if (pk.clock <= (p.lastClock || -1)) return;
    p.lastClock = pk.clock;
    const now = performance.now() / 1000, E = this.game && this.game.roster.get(p.id);
    if (!E) return;
    for (const r of pk.list) {
      if (r.nid !== E.nid) continue;                     // a player only speaks for their own vehicle
      this.recs.set(r.nid, { r, t: now });
      this.applyRec(r, now);
    }
  }

  /* ── client: what the host says ─────────────────────────────────────── */
  onClientMsg(m) {
    switch (m.t) {
      case "room": {
        const first = !this.room;
        this.room = m.room;
        if (first) { this.ui.hideWait(); if (!this.game) this.ui.openLobby(); }
        else if (!this.game && (this.ui.resultsOpen && m.room.phase === "lobby")) this.ui.openLobby();
        else this.ui.renderLobby();
        break;
      }
      case "start": this.ui.hideWait(); this.beginRound(m.r); break;
      case "ev": for (const e of m.e || []) if (e && typeof e.k === "string") this.handleEv(e, "host"); break;
      case "gs": this.applyGs(m); break;
      case "end": this.showResults(m.res); break;
      case "ping": this.net.send({ t: "pong", k: m.k }); break;
      case "kicked": this.leave("YOU WERE KICKED FROM THE LOBBY"); break;
      case "closed": this.leave("THE HOST CLOSED THE LOBBY"); break;
      case "full": this.leave("THAT LOBBY IS FULL"); break;
    }
  }
  onClientBin(buf) {
    const pk = unpack(buf); if (!pk || !this.game) return;
    if (pk.clock <= (this.lastClock ?? -1) && pk.clock > (this.lastClock ?? 0) - 30) return;
    this.lastClock = pk.clock;
    this.setStars(pk.stars);
    const now = performance.now() / 1000;
    for (const r of pk.list) this.applyRec(r, now);
  }
  applyGs(m) {
    const g = this.game; if (!g) return;
    g.left = m.left;
    if (m.ai && !g.aiSquad) g.aiSquad = true;
    this.G.heat = m.heat;
    this.setStars(m.stars);
    for (const id in m.st || {}) {
      const E = g.roster.get(id); if (!E) continue;
      if (id === this.myId) { if (E.status !== m.st[id] && E.status !== ST.WAIT && !this.staleFree(m.st[id])) this.myStatus(m.st[id]); }
      else E.status = m.st[id];
    }
    for (const id in m.sc || {}) { const E = g.roster.get(id); if (E && id !== this.myId) E.score = m.sc[id]; }
    for (const id in m.ar || {}) { const E = g.roster.get(id); if (E) E.arrests = m.ar[id]; }
  }
  setStars(s) {
    const G = this.G;
    if (!s || s === G.stars) return;
    if (s > G.stars) this.K.audio.chime("star");
    G.stars = s; G.mult = 1 + s * SCORE.starMul;
    G.police.preload(s);                       // so newly unlocked vehicles are ready to deploy
  }

  /* ── the round ──────────────────────────────────────────────────────── */
  startRound() {
    const R = this.room;
    if (!R || this.role !== "host" || R.phase !== "lobby") return;
    const racers = R.players.filter(p => p.team === "racer");
    if (!racers.length && !R.bots.length) return;
    const i = Math.floor(Math.random() * 40 - 20), j = Math.floor(Math.random() * 40 - 20);
    const base = { x: i * P, z: (j + 0.5) * P - 20 };
    const spawns = {};
    let k = 0;
    for (const p of [...racers, ...R.bots]) { spawns[p.id] = { x: base.x + (k % 2 ? 3.2 : -3.2), z: base.z - Math.floor(k / 2) * 11, yaw: 0 }; k++; }
    const roster = R.players.map(p => ({ id: p.id, name: p.name, team: p.team, slot: p.slot, nid: NID_PLAYER + p.slot, paint: p.paint ?? DEFAULT_PAINT }));
    R.bots.forEach((b, n) => roster.push({ id: b.id, name: b.name, team: "racer", slot: 0, nid: NID_BOT + n, paint: b.paint ?? BOT_PAINTS[n % BOT_PAINTS.length], bot: true, pro: !!b.pro }));
    const r = { roster, spawns, settings: { ...R.settings }, aiSquad: R.aiSquad, head: HEAD, base };
    R.phase = "game";
    this.lastStart = r;
    this.net.broadcast({ t: "start", r });
    this.beginRound(r);
    this.sendRoom(); this.beat();
  }
  startInfo(late) {
    const g = this.game, r = Object.assign({}, this.lastStart);
    r.roster = [...g.roster.values()].map(E => ({ id: E.id, name: E.name, team: E.team, slot: E.slot, nid: E.nid, paint: E.paint, bot: !!E.bot }));
    if (late) { r.late = true; r.t = g.t; r.st = {}; for (const E of g.roster.values()) r.st[E.id] = E.status; }
    return r;
  }
  beginRound(r) {
    const G = this.G, K = this.K, P_ = G.police;
    if (this.game) this.teardown(true);
    this.ui.closeAll();
    const g = this.game = { t: r.late ? r.t : 0, head: r.head, settings: r.settings, aiSquad: r.aiSquad, timer: (r.settings.timer || 0) * 60,
      roster: new Map(), byNid: new Map(), went: !!r.late, ended: false };
    g.left = g.timer ? g.timer - g.t : 0;
    for (const e of r.roster) {
      const E = Object.assign({ status: e.team === "racer" ? ST.FREE : ST.WAIT, score: 0, arrests: 0 }, e);
      g.roster.set(E.id, E); g.byNid.set(E.nid, E);
    }
    if (r.st) for (const id in r.st) { const E = g.roster.get(id); if (E) E.status = r.st[id]; }
    let me = g.roster.get(this.myId);
    if (!me) { me = { id: this.myId, name: this.myName, team: "neutral", nid: 0, status: ST.WAIT, score: 0, arrests: 0 }; g.roster.set(me.id, me); }
    g.me = me;
    g.myTeam = r.late ? "spec" : me.team === "racer" ? "racer" : me.team === "police" ? "police" : "spec";

    // a clean city and an empty police force
    P_.clear();
    K.city.resetDamage();
    K.fx.skids.clear();
    P_.net = (k, d) => this.emit(k, d);
    P_.targetsFn = () => this.targets();
    // homing missiles: where their car is, who decides a hit, who gets the warning
    P_.whereFn = n => { const E = this.game && this.game.byNid.get(n); return E && E.team === "racer" && E.status === ST.FREE ? this.racerState(E) : null; };
    P_.ownsFn = n => (n === this.myNid && this.game.myTeam === "racer") || this.bots.some(B => B.E.nid === n);
    P_.meFn = n => n === this.myNid && this.game.myTeam === "racer" && this.game.me.status === ST.FREE;
    P_.noBuildingDamage = this.role !== "host";
    Object.assign(P_, { spawnT: 1.5, rbT: 30, jetT: 25, stationT: 6, gunshipT: 10, bonusT: 0, atkT: 0, atkSaid: false, hist: [], histT: 0 });
    Object.assign(G, { stars: 1, heat: starHeat(1), mult: 1 + SCORE.starMul, wantRoadblock: false, bustImmune: 0, camping: false, predictable: false,
      camHook: null, camOpts: null, engineOff: false, camTarget: null, contacts: null });
    this.vfxs.clear();
    this.eff = {}; this.dyn = []; this.out = []; this.relay = []; this.lastClock = undefined;
    this.cars.clear(); this.puppets.clear(); this.recs.clear(); this.bumps.clear(); this.ctxs.clear();
    if (this.self) { this.dropView(this.self); this.self = null; }
    this.menuOpen = false; this.pilot = null; this.deadUnit = null; this.copState = null; this.specIdx = 0;
    this.sendT = 0; this.gsT = 0; this.scT = 0; this.revT = 0; this.revFor = null; this.rbBits = 0; this.lastStop = null;
    const sp = r.spawns[this.myId] || Object.values(r.spawns)[0] || { x: 0, z: 0, yaw: 0 };
    K.resetRacer(sp);
    this.ownCar = G.car;
    this.setPaint(me.paint ?? DEFAULT_PAINT);
    G.camPos = { x: sp.x, z: sp.z };
    // the leader drives the AI getaway cars
    this.bots = [];
    if (this.role === "host") for (const E of g.roster.values()) if (E.bot) {
      const s = r.spawns[E.id] || sp;
      const B = { E, bot: new Bot(E.id, E.name, s.x, s.z, s.yaw), view: null, eff: {}, touchers: new Set(), immune: 0, popped: new Set() };
      if (E.pro) B.bot.makePro();
      this.bots.push(B); this.makeView(B, E.paint);
    }
    // screens
    K.showScreen(null);
    $("mpHud").classList.remove("hidden");
    $("mpFeed").innerHTML = ""; $("mpCenter").innerHTML = ""; $("tags").innerHTML = ""; this.tags.clear();
    this.roleClass();
    K.audio.start(); K.music.start();
    K.city.center = null; K.city.update(G.car.x, G.car.z);
    K.cam.snap(G.car);
    if (r.late) { K.setMode("play"); this.center("WATCHING", "THE ROUND IS ALREADY ON · A / D TO SWITCH", "", 4); }
    else K.startCountdown();
    if (g.myTeam === "police") this.openSelect();
    else if (g.myTeam === "racer" && !r.late) this.center("", g.aiSquad ? "5 SECOND HEAD START" : "GET AWAY", "", 4);
  }
  /* Back to an empty city (after the round, or leaving). */
  teardown(quiet) {
    const G = this.G, K = this.K, P_ = G.police;
    if (!this.game) return;
    this.game = null;
    this.destroyPreview();
    this.pilot = null; this.deadUnit = null; this.copState = null;
    this.unlockMouse(); this.mouseQ = false;
    K.post.feed = null; K.post.mw = 0; this.G.focusFar = null; document.body.style.removeProperty("--mainW"); document.body.style.removeProperty("--feedW"); if (this.spy) { this.spy.k = 0; this.spy.ready = false; } $("feedHud").classList.remove("on");
    P_.clear(); P_.net = null; P_.targetsFn = null; P_.whereFn = P_.ownsFn = P_.meFn = null; P_.noBuildingDamage = false;
    for (const C of this.cars.values()) this.dropView(C);
    for (const B of this.bots) this.dropView(B);
    if (this.self) { this.dropView(this.self); this.self = null; }
    this.cars.clear(); this.bots = []; this.puppets.clear(); this.ctxs.clear(); this.recs.clear();
    this.vfxs.clear();
    K.city.resetDamage();
    Object.assign(G, { camHook: null, camOpts: null, engineOff: false, camTarget: null, stop: null, bust: 0, contacts: null, focus: null });
    K.view.group.visible = true; this.setPaint(null);
    document.body.classList.remove("role-police", "role-spec", "role-racer", "gunship", "veh-open", "mp-menu-open", "arrest", "map-on", "watch-other");
    $("mpHud").classList.add("hidden"); $("tags").innerHTML = ""; this.tags.clear();
    $("count").classList.remove("show");
    ["reviveBox", "resetBox", "specBar"].forEach(id => $(id).classList.remove("show"));
    $("mpFlash").style.opacity = 0;
    this.menuOpen = false;
    const c = G.car;
    G.car = newCarState(c ? c.x : 0, c ? c.z : 30, c ? c.yaw : 0);
    G.car.y = 0;
    K.setMode("menu");
    if (!quiet) K.audio.silence();
    K.city.center = null;
  }
  roleClass() {
    const g = this.game, b = document.body.classList;
    b.toggle("role-police", g.myTeam === "police");
    b.toggle("role-spec", this.spectating());
    b.toggle("role-racer", g.myTeam === "racer" && !this.spectating());
    const role = $("mpRole");
    role.textContent = g.myTeam === "police" ? "POLICE" : this.spectating() ? "SPECTATING" : "RACER";
    role.className = g.myTeam === "police" ? "police" : g.myTeam === "racer" && !this.spectating() ? "racer" : "";
  }

  /* ── fixed step ─────────────────────────────────────────────────────── */
  step(dt) {
    const g = this.game, G = this.G, K = this.K, P_ = G.police;
    if (!g) return;
    g.t += dt;
    if (g.timer) g.left = Math.max(0, g.left - dt);
    if (!g.went) g.went = true;
    if (g.myTeam === "racer") {
      if (g.me.status === ST.FREE) {
        if (G.bustImmune > 0) G.bustImmune -= dt;
        K.racerStep(dt);
        this.racerContacts(G.car, dt, null);
        this.reviveStep(dt);
      } else this.brokenStep(dt);
    } else if (g.myTeam === "police") this.copStep(dt);
    if (this.role === "host") this.hostStep(dt);
    else {
      P_.aimStep(dt);
      P_.shotsStep(dt, dt, null);
    }
    // wrecks of vehicles driven by people: every machine burns its own copy down
    for (const u of P_.units) if ((u.local || u.puppet) && u.wreck && !u.gone) P_.wreckStep(u, dt);
    if (this.role !== "host") P_.units = P_.units.filter(u => !u.gone);
    for (const [n, u] of this.puppets) if (u.gone) this.puppets.delete(n);
    // pieces dropped by police players run out
    if (this.dyn.length) {
      const old = new Set(this.dyn.filter(x => g.t > x.until).map(x => x.d));
      if (old.size) { this.dyn = this.dyn.filter(x => !old.has(x.d)); K.city.clearDynamic(d => old.has(d)); }
    }
  }
  /* A getaway car that has been caught: dead on the road, smoking. */
  brokenStep(dt) {
    const c = this.ownCar, G = this.G;
    c.vx *= Math.exp(-3 * dt); c.vz *= Math.exp(-3 * dt); c.yawRate *= Math.exp(-3 * dt);
    c.x += c.vx * dt; c.z += c.vz * dt; c.yaw += c.yawRate * dt;
    if (c.y > 0) { c.vy -= 22 * dt; c.y = Math.max(this.K.city.surfaceAt(c.x, c.z, c.y), c.y + c.vy * dt); }
    G.ctl = { steer: 0, throttle: 0, brake: 1, boost: false, rocket: false };
    if (this.game.me.status === ST.CAUGHT && Math.random() < dt * 6) this.K.fx.smokePuff(c.x, c.y + 1, c.z, 1, { c: 0.06, a: 0.5, s0: 0.8, s1: 3.5, life: 2, vy: 2.2 });
  }

  /* ── the leader's simulation ─────────────────────────────────────────── */
  hostStep(dt) {
    const g = this.game, G = this.G, P_ = G.police;
    this.botsStep(dt);
    const ctxs = [];
    for (const E of g.roster.values()) {
      if (E.team !== "racer" || E.status !== ST.FREE) continue;
      const st = this.racerState(E);
      if (!st) continue;
      this.ensureCity(st.x, st.z);
      ctxs.push(this.ctxFor(E, st));
    }
    const aiOn = g.aiSquad && g.t >= g.head;
    P_.updateMP(dt, ctxs, G.stars, aiOn);
    if (g.t >= g.head && ctxs.length) {
      this.heat(dt * (0.6 + G.stars * 0.03));
      // a round is short: the wanted level climbs the whole ladder over it
      // (topping out at 85 % of the timer, or 10 minutes with no timer), so
      // every cop vehicle comes into play. Takedowns push it along faster.
      const span = g.timer ? Math.max(60, (g.timer - g.head) * 0.85) : 600;
      const floor = starHeat(Math.floor(MAX_STARS * Math.min(1, (g.t - g.head) / span)));
      if (G.heat < floor) this.heat(floor - G.heat);
    }
    // bumps a player gave AI units are applied above, through events
    if (!g.ended && g.went) this.checkWin();
  }
  ensureCity(x, z) {
    const city = this.K.city, ci = Math.floor(x / P), cj = Math.floor(z / P);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) city.chunk(ci + a, cj + b);
  }
  /* Where a unit or car is right now, by network id (for harpoon cables). */
  posOf(n) {
    const g = this.game; if (!g || !n) return null;
    const u = this.G.police.byNid(n);
    if (u && !u.wreck) return { x: u.x, y: u.y || 0, z: u.z };
    const E = g.byNid.get(n), s = E && E.team === "racer" ? this.racerState(E) : null;
    return s ? { x: s.x, y: s.y || 0, z: s.z } : null;
  }
  /* Show an ability's effect here and on everyone else's screen. */
  vfx(d) { this.vfxs.play(d, false); this.emit("vfx", d); }
  racerState(E) {
    if (E.id === this.myId) return this.ownCar;
    if (E.bot) { const B = this.bots.find(b => b.E === E); if (B) return B.bot.car; }
    const C = this.cars.get(E.nid);
    return C ? C.s : null;
  }
  /* The pursuit's view of one getaway car (see police.updateMP). */
  ctxFor(E, st) {
    let C = this.ctxs.get(E.nid);
    const G = this.G, K = this.K, mp = this;
    if (!C) {
      C = { id: E.nid, nid: E.nid, p: st, hist: [], histT: 0, slowT: 0, boost: false, camping: false, predictable: false, wantRb: false };
      const mine = E.id === this.myId, bot = !!E.bot;
      const g = Object.create(G);
      Object.defineProperties(g, {
        car: { get: () => C.p },
        camping: { get: () => mine ? G.camping : C.camping },
        predictable: { get: () => mine ? G.predictable : C.predictable },
        weave: { get: () => mine ? G.weave : null },
        wantRoadblock: { get: () => mine ? G.wantRoadblock : C.wantRb, set: v => { if (mine) G.wantRoadblock = v; else C.wantRb = v; } },
        skills: { get: () => mine ? G.skills : { boost: C.boost } }
      });
      g.say = (t, k) => { if (mine) G.say(t, k); else if (!bot) mp.emit("co", { to: E.nid, t, k }); };
      g.onRoadblockEvaded = () => { if (mine) K.roadblockEvaded(); else if (!bot) mp.emit("rbe", { to: E.nid }); };
      g.damage = (n, kind) => {
        if (mine) return G.damage(n, kind);
        if (bot) { const B = mp.bots.find(b => b.E === E); if (B) B.bot.damage(n); return; }
        mp.emit("fx", { to: E.nid, kind: "zap", d: { dmg: n, t: 0.25 } });
      };
      g.knock = mine ? G.knock : () => {};
      g.spot = (by, on) => { mp.paint(E.nid, by, on ? 2 : 0); mp.emit("sp", { to: E.nid, by, s: on ? 2 : 0 }); };
      g.lockWarn = (by, s, name, w) => { mp.paint(E.nid, by, s); if (mine) G.police.recvLock(by, s, name, w); else mp.emit("lk", { to: E.nid, by, s, name, w }); };
      C.g = g; C.mine = mine; C.bot = bot;
      this.ctxs.set(E.nid, C);
    }
    C.p = st;
    if (C.bot) { const B = this.bots.find(b => b.E === E); C.boost = !!(B && B.bot.ctl.boost); }
    else if (!C.mine) {
      const R = this.cars.get(E.nid), r = R && R.rec;
      if (r) {
        C.boost = !!(r.flags & F.BOOST); C.camping = !!(r.flags & 1); C.predictable = !!(r.flags & 2);
        if ((r.flags & 4) && !(C.rbSeen > this.game.t - 1.5)) { C.wantRb = true; C.rbSeen = this.game.t; }
      }
    } else C.boost = G.skills.boost;
    return C;
  }
  checkWin() {
    const g = this.game;
    const racers = [...g.roster.values()].filter(E => E.team === "racer");
    const free = racers.filter(E => E.status === ST.FREE);
    if (!racers.length) return this.endRound("police", null, "NO RACERS LEFT");
    if (g.settings.win === "lps") {
      if (racers.length >= 2 && free.length <= 1) return this.endRound(free.length ? "racer" : "police", free[0] ? free[0].id : null, free[0] ? `${free[0].name} IS THE LAST ONE STANDING` : "EVERYONE CAUGHT");
      if (racers.length < 2 && !free.length) return this.endRound("police", null, "CAUGHT");
    } else if (!free.length) return this.endRound("police", null, "EVERYONE CAUGHT");
    if (g.timer && g.left <= 0) this.endRound("racer", null, "TIME RAN OUT: " + (free.length === 1 ? "ONE GOT AWAY" : free.length + " GOT AWAY"));
  }
  endRound(win, winner, why) {
    const g = this.game; if (!g || g.ended) return;
    g.ended = true;
    this.flush();
    const me = g.roster.get(this.myId); if (me) me.score = this.G.score;
    for (const B of this.bots) B.E.score = Math.round(B.bot.score);
    const res = { win, winner, why, lps: g.settings.win === "lps",
      rows: [...g.roster.values()].filter(E => E.team !== "neutral" || E.arrests).map(E => ({ id: E.id, name: E.name, team: E.team, status: E.status, score: Math.round(E.score || 0),
        arrests: E.arrests || 0, caughtAt: E.caughtAt, bot: !!E.bot, left: !!E.left })) };
    this.room.phase = "results";
    this.net.broadcast({ t: "end", res });
    this.showResults(res);
    this.sendRoom(); this.beat();
    clearTimeout(this.backT);
    if (!this.offline) this.backT = setTimeout(() => this.backToLobby(), 20000);
  }
  showResults(res) {
    const myTeam = this.game ? this.game.myTeam : "spec", meStatus = this.game && this.game.me ? this.game.me.status : 0;
    this.teardown();
    this.ui.showResults(res, myTeam, meStatus);
  }
  backToLobby() {
    clearTimeout(this.backT);
    if (this.role === "host") {
      if (!this.room) return;
      if (this.game) this.teardown();
      this.room.phase = "lobby";
      this.ui.openLobby();
      this.sendRoom(); this.beat();
    } else this.ui.openLobby();
  }

  /* ── status: free, caught, out ──────────────────────────────────────── */
  staleFree(s) { return s === ST.FREE && this.game.me.status !== ST.FREE && performance.now() - (this.bustedAt || 0) < 3000; }
  revivable() { const s = this.game.settings; return s.win === "all" && s.revives; }
  busted(touchers) {
    const g = this.game, G = this.G;
    if (!g || g.me.status !== ST.FREE) return;
    G.bust = 0;
    this.bustedAt = performance.now();
    if (this.role === "host") return this.caught(this.myId, touchers);
    this.myStatus(this.revivable() ? ST.CAUGHT : ST.OUT);
    this.emit("caught", { id: this.myId, by: touchers });
  }
  /* (host) Someone was caught. */
  caught(id, by) {
    const g = this.game, E = g && g.roster.get(id);
    if (!E || E.team !== "racer" || E.status === ST.OUT || (E.status === ST.CAUGHT && E.caughtAt > g.t - 1)) return;
    E.caughtAt = g.t;
    const cops = [];
    let ai = false;
    for (const n of by || []) {
      const C = g.byNid.get(n);
      if (C && C.team === "police") { if (!cops.includes(C)) cops.push(C); }
      else if (n < NID_BOT) ai = true;
    }
    cops.forEach(C => C.arrests = (C.arrests || 0) + 1);
    const who = cops.length ? cops.map(C => `<b>${esc(C.name)}</b>`).join(" + ") : ai ? "the AI squad" : "";
    this.feed(`<b>${esc(E.name)}</b> BUSTED${who ? " by " + who : ""}`);
    for (const C of cops) this.ev("co", { to: C.nid, t: "ARREST", k: "good", s: E.name });
    this.setStatus(id, this.revivable() ? ST.CAUGHT : ST.OUT);
  }
  setStatus(id, s) {
    const g = this.game, E = g && g.roster.get(id); if (!E) return;
    if (id === this.myId) { if (E.status !== s) this.myStatus(s); }
    else E.status = s;
    const B = this.bots.find(b => b.E === E);
    if (B && s === ST.FREE) { B.bot.stalled = 0; B.bot.bust = 0; B.bot.hp = B.bot.maxHp * 0.6; B.immune = 3; }
    if (B && s === ST.OUT && B.view) B.view.group.visible = false;
    if (this.role === "host") this.emit("st", { id, s });
  }
  /* My own status changed (by me, or by the leader). */
  myStatus(s) {
    const g = this.game, G = this.G, K = this.K, was = g.me.status;
    g.me.status = s;
    if (g.myTeam !== "racer") return;
    if (s === ST.FREE && was !== ST.FREE) {
      Object.assign(G, { bust: 0, bustImmune: 3, hp: G.maxHp, stalled: 0, recovering: false });
      G.car = this.ownCar;
      this.center("REVIVED", "BACK IN IT", "", 2.2);
      K.audio.chime("mission"); G.hud.callout("BACK IN IT", "good");
    } else if (s === ST.CAUGHT) {
      this.center("BUSTED", "A TEAMMATE CAN REVIVE YOU · A / D TO WATCH THE OTHERS", "red", 4);
      this.specIdx = 0;
      K.audio.crash(1, G.car.x, G.car.z); K.cam.shake(0.9);
    } else if (s === ST.OUT) {
      this.center("BUSTED", "YOU'RE OUT · A / D TO WATCH THE OTHERS", "red", 4);
      if (was === ST.FREE) { K.audio.crash(1, G.car.x, G.car.z); K.cam.shake(0.9); }
      this.specIdx = 0;
    }
    this.roleClass();
  }
  /* Hold Tab next to a caught teammate for five seconds. */
  reviveStep(dt) {
    const g = this.game, box = $("reviveBox");
    if (!this.revivable()) return;
    const c = this.ownCar;
    let best = null, bd = 6.5;
    for (const E of g.roster.values()) {
      if (E.team !== "racer" || E.status !== ST.CAUGHT || E.id === this.myId) continue;
      const s = this.racerState(E) || (this.cars.get(E.nid) || {}).s;
      if (!s) continue;
      const d = Math.hypot(s.x - c.x, s.z - c.z);
      if (d < bd) { bd = d; best = E; }
    }
    if (!best) { if (this.revFor) { box.classList.remove("show"); this.revFor = null; this.revT = 0; } return; }
    if (this.revFor !== best.id) { this.revFor = best.id; this.revT = 0; }
    const hold = this.K.input.has("Tab") && !this.menuOpen;
    this.revT = hold ? this.revT + dt : Math.max(0, this.revT - dt * 2);
    box.classList.add("show");
    $("reviveTxt").textContent = hold ? "REVIVING " + best.name : "HOLD TAB TO REVIVE " + best.name;
    box.querySelector(".bar").style.setProperty("--v", clamp(this.revT / 5, 0, 1).toFixed(3));
    if (this.revT >= 5) {
      this.revT = 0;
      this.ev("rev", { id: best.id, by: this.myId });
      box.classList.remove("show"); this.revFor = null;
    }
  }
  revive(id, by) {
    const g = this.game, E = g && g.roster.get(id), B = g && g.roster.get(by);
    if (!E || E.status !== ST.CAUGHT || !this.revivable()) return;
    this.feed(`<b>${esc(B ? B.name : "?")}</b> revived <b>${esc(E.name)}</b>`);
    this.setStatus(id, ST.FREE);
  }

  /* ── events ─────────────────────────────────────────────────────────── */
  emit(k, d) { this.out.push({ k, d }); }
  /* Send, and (on the leader) act on it here too. */
  ev(k, d) { this.emit(k, d); if (this.role === "host") this.handleEv({ k, d }, "host"); }
  flush() {
    if (!this.net) { this.out = []; this.relay = []; return; }
    if (this.role === "client") { if (this.out.length) this.net.send({ t: "ev", e: this.out }); }
    else if (this.out.length || this.relay.length) {
      for (const p of this.net.peers.values()) {
        if (!p.open) continue;
        const e = this.out.concat(this.relay.filter(x => x.except !== p).map(x => x.e));
        if (e.length) p.send({ t: "ev", e });
      }
    }
    this.out = []; this.relay = [];
  }
  handleEv(e, from) {
    const g = this.game, G = this.G, K = this.K, P_ = G.police, d = e.d || {}, host = this.role === "host";
    if (!g) return;
    switch (e.k) {
      case "w": case "s": case "b": case "c": case "r": case "m": case "mx": P_.remoteShot(e.k, d); break;
      case "sp": this.paint(d.to, d.by, d.s); break;
      case "lk": this.paint(d.to, d.by, d.s); if (d.to === this.myNid && g.myTeam === "racer") P_.recvLock(d.by, d.s, d.name, d.w); break;
      case "dyn":
        for (const a of d.add || []) {
          if (K.city.dynamic.some(x => x.id === a.id)) continue;
          const piece = K.city.addDynamic({ id: a.id, type: a.type, x: a.x, z: a.z, rot: a.rot, spikes: !!a.spikes });
          if (a.life) this.dyn.push({ d: piece, until: g.t + a.life });
        }
        if (d.del) { const ids = new Set(d.del); K.city.clearDynamic(x => ids.has(x.id)); }
        break;
      case "prop": {
        const m = /^(-?\d+),(-?\d+),(\d+)$/.exec(d.id || ""); if (!m) break;
        const c = K.city.chunk(+m[1], +m[2]), p = c.props[+m[3]];
        if (!p || K.city.destroyed.has(d.id)) break;
        p.id = d.id;
        if (K.city.visible.includes(c)) K.smash(p, d.vx, d.vy, d.vz, false); else K.city.destroyed.add(d.id);
        break;
      }
      case "raze": {
        const m = /^(-?\d+),(-?\d+)b(\d+)$/.exec(d.id || ""); if (!m) break;
        const b = K.city.chunk(+m[1], +m[2]).buildings[+m[3]];
        if (b && !b.dead) K.razeBuilding(b, { x: (b.x0 + b.x1) / 2, z: (b.z0 + b.z1) / 2 }, true, true);
        break;
      }
      case "hit":
        if (d.nid >= NID_PLAYER) { if (d.nid === this.myNid && this.pilot && !this.pilot.dead) { this.pilot.lastBy = d.by; this.pilot.hurt(d.n, "ram"); } }
        else if (host) { const u = P_.byNid(d.nid); if (u && !u.puppet && !u.local && !u.wreck) { u.hp -= d.n; u.lastHitBy = d.by; } }
        break;
      case "bump":
        if (host) { const u = P_.byNid(d.nid); if (u && !u.puppet && !u.local && !u.wreck) { u.x += d.dx; u.z += d.dz; u.vx += d.dvx; u.vz += d.dvz; if (d.rc) u.recoil = 1; } }
        break;
      case "caught": if (host) this.caught(d.id, d.by); break;
      case "rev": if (host) this.revive(d.id, d.by); break;
      case "st": if (!host) { const E = g.roster.get(d.id); if (E) { if (d.id === this.myId) { if (E.status !== d.s && !this.staleFree(d.s)) this.myStatus(d.s); } else E.status = d.s; } } break;
      case "heat": if (host) this.heat(+d.h || 0); break;
      case "fx": this.applyFx(d); break;
      case "td": {
        const u = UNITS[d.type];
        if (d.by === this.myNid && g.myTeam === "racer") {
          G.addScore(SCORE.takedown * Math.max(1, Math.sqrt(u && u.mass || 1)));
          G.missions.bump("takedown");
          G.hud.callout("TAKEDOWN", "good", u ? u.name.toUpperCase() : "");
          G.stats.takedowns = (G.stats.takedowns || 0) + 1;
        }
        if (host) { const B = this.bots.find(b => b.E.nid === d.by); if (B) B.bot.score += 300; }
        break;
      }
      case "co": if (d.to === this.myNid) G.hud.callout(d.t, d.k || "warn", d.s || ""); break;
      case "rbe": if (d.to === this.myNid && g.myTeam === "racer") K.roadblockEvaded(); break;
      case "feed": if (!host) this.showFeed(d.h); break;
      case "wk": if (host) {
        const E = g.roster.get(d.id), B = d.by && g.byNid.get(d.by);
        if (E && d.kind !== "reset") this.feed(`<b>${esc(E.name)}</b> wrecked${B ? " by <b>" + esc(B.name) + "</b>" : ""}`);
        if (B && E) this.ev("td", { by: d.by, type: d.type || "cruiser" });
      } break;
      case "vfx": this.vfxs.play(d, true); break;
      case "tw": {
        const pink = !!d.pink;
        K.fx.shockwave(d.a[0], d.a[1], d.a[2], pink); K.fx.shockwave(d.b[0], d.b[1], d.b[2], pink);
        K.fx.mirage([{ x: d.a[0], y: d.a[1], z: d.a[2], yaw: d.a[3] || 0 }, { x: d.b[0], y: d.b[1], z: d.b[2], yaw: d.b[3] || 0 }], pink);
        break;
      }
    }
  }
  /* (host) A line in everyone's feed. */
  feed(html) { this.showFeed(html); if (this.role === "host") this.emit("feed", { h: html }); }
  showFeed(html) {
    const el = document.createElement("div");
    el.innerHTML = html;
    const box = $("mpFeed");
    box.appendChild(el);
    while (box.children.length > 5) box.firstChild.remove();
    setTimeout(() => el.classList.add("out"), 5500);
    setTimeout(() => el.remove(), 6100);
  }
  center(big, sub, cls, secs) {
    const el = $("mpCenter");
    el.innerHTML = (big ? `<div class="big ${cls || ""}">${esc(big)}</div>` : "") + (sub ? `<div class="sub">${esc(sub)}</div>` : "");
    clearTimeout(this.centerT);
    if (secs) this.centerT = setTimeout(() => { el.innerHTML = ""; }, secs * 1000);
  }

  /* ── heat (the leader keeps the wanted level) ───────────────────────── */
  addHeat(h) {
    const g = this.game; if (!g) return;
    if (this.role === "host") this.heat(h); else this.emit("heat", { h });
  }
  heat(h) {
    const G = this.G;
    if (!this.game || G.stars >= MAX_STARS) return;
    G.heat += h;
    let s = G.stars;
    while (s < MAX_STARS && G.heat >= starHeat(s + 1)) s++;
    if (s !== G.stars) { G.stars = s; G.mult = 1 + s * SCORE.starMul; this.K.audio.chime("star"); G.police.preload(s); }
  }
  onTakedown(u) {
    const g = this.game;
    if (!g || u.puppet || u.local) return;
    const by = u.lastHitBy;
    if (!by) return;
    this.ev("td", { by, type: u.type });
    this.heat(12 + this.G.stars * 1.5);
    const E = g.byNid.get(by);
    if (E && (u.def.mass || 1) >= 4) this.feed(`<b>${esc(E.name)}</b> took out a ${esc(u.def.name)}`);
  }

  /* ── what a getaway car does to police it doesn't own ───────────────── */
  hitUnit(u, n) {
    if (!u.nid || u.nid < 0) return;
    this.ev("hit", { nid: u.nid, n, by: this.myNid });
  }
  bump(u, dx, dz, dvx, dvz, recoil) {
    if (!u.nid || u.nid >= NID_PLAYER || u.nid < 0 || this.role === "host") return;
    const b = this.bumps.get(u.nid) || { dx: 0, dz: 0, dvx: 0, dvz: 0, rc: 0 };
    b.dx += dx; b.dz += dz; b.dvx += dvx; b.dvz += dvz; if (recoil) b.rc = 1;
    this.bumps.set(u.nid, b);
  }
  sendProp(p, vx, vy, vz) { if (this.game && p.id && /^-?\d+,-?\d+,\d+$/.test(p.id)) this.emit("prop", { id: p.id, vx, vy, vz }); }
  sendRaze(id) { if (this.game) this.emit("raze", { id }); }

  /* Cars a shot can hurt on this machine. */
  targets() {
    const g = this.game, G = this.G, T = [];
    if (!g) return T;
    if (g.myTeam === "racer" && g.me.status === ST.FREE && G.mode === "play") T.push({ p: this.ownCar, damage: G.damage, knock: G.knock });
    for (const B of this.bots) if (B.E.status === ST.FREE) {
      const c = B.bot.car;
      T.push({ p: c, damage: (n, k, by) => this.botHit(B, n, by), knock: (dx, dz, f) => { const d = Math.hypot(dx, dz) || 1; c.vx += dx / d * f; c.vz += dz / d * f; } });
    }
    return T;
  }

  /* A police player (not the AI)? */
  isCopPlayer(n) { const E = n && this.game && this.game.byNid.get(n); return !!(E && E.team === "police"); }
  /* (host) An AI getaway car hit. Destroyed a second time while it's still
     repairing, by a police player: caught. */
  botHit(B, n, by) {
    const b = B.bot, repairing = b.recovering;
    b.damage(n);
    if (repairing && b.stalled > 0 && this.isCopPlayer(by) && B.E.status === ST.FREE) { b.stalled = 0; this.caught(B.E.id, [by]); }
  }
  /* My car destroyed a second time, before it repaired, by a police player. */
  destroyed(by) {
    const g = this.game;
    if (!g || g.me.status !== ST.FREE) return;
    this.G.hud.callout("DESTROYED", "bad");
    this.busted([by]);
  }

  /* ── police abilities landing on a getaway car ──────────────────────── */
  applyFx(d) {
    const g = this.game, G = this.G, K = this.K;
    const kind = d.kind, x = d.d || {};
    if (!d.to) {
      // area effects (the flashbang): everyone checks their own car
      if (kind === "flash") {
        const near = s => Math.hypot(s.x - x.x, s.z - x.z) < x.r;
        if (g.myTeam === "racer" && g.me.status === ST.FREE && near(this.ownCar)) {
          this.flashT = 2.6; G.hud.callout("FLASHBANG", "bad"); K.audio.explode(x.x, x.z, 0.4);
        }
        for (const B of this.bots) if (near(B.bot.car)) B.eff.zap = Math.max(B.eff.zap || 0, 1.2);
      }
      return;
    }
    if (this.role === "host") {
      const B = this.bots.find(b => b.E.nid === d.to);
      if (B) {
        if (kind === "zap") { this.botHit(B, x.dmg || 4, d.by); B.eff.zap = x.t || 1; }
        else if (kind === "emp") B.bot.energy = Math.max(0, B.bot.energy - (x.drain || 30));
        else if (kind === "harpoon") B.eff.harpoon = { t: x.t, from: x.from };
        else if (kind === "snare") B.eff.snare = x.t;
        else if (kind === "track") B.eff.track = x.t;
        return;
      }
    }
    if (d.to !== this.myNid || g.myTeam !== "racer" || g.me.status !== ST.FREE) return;
    const E = this.eff;
    switch (kind) {
      case "zap": G.damage(x.dmg || 4, "zap", d.by); E.zap = Math.max(E.zap || 0, x.t || 1); if ((x.t || 1) > 0.5) { G.hud.callout("ENGINE CUT", "bad"); K.audio.zap(); } break;
      case "emp": G.skills.energy = Math.max(0, G.skills.energy - (x.drain || 30)); E.emp = x.t || 2; G.hud.callout("EMP", "bad", "ENERGY DRAINED"); K.audio.zap(); break;
      case "track": if (!x.quiet && !(E.track > 0)) G.hud.callout("TRACKED", "warn", "EVERY COP CAN SEE YOU"); E.track = Math.max(E.track || 0, x.t || 3); break;
      case "harpoon": E.harpoon = { t: x.t || 2, from: x.from }; G.hud.callout("HARPOONED", "bad"); break;
      case "snare": E.snare = x.t || 2.5; G.hud.callout("TIME SNARE", "bad"); G.flash = 0.3; K.post.U.uFlashCol.value.set(1, 0.4, 1); K.audio.timeStop(true, 0.3, true); break;
    }
  }
  /* Called by the racer step with the raw controls, before the car moves. */
  modControls(raw, dt) {
    const E = this.eff, c = this.G.car;
    if (this.menuOpen) { raw.steer = 0; raw.throttle = 0; raw.brake = 0; raw.boost = false; raw.rocket = false; }
    for (const k of ["zap", "emp", "snare", "track"]) if (E[k] > 0) E[k] -= dt;
    if (E.zap > 0) { raw.throttle = 0; raw.boost = false; raw.rocket = false; }
    if (E.emp > 0) { raw.boost = false; raw.rocket = false; }
    if (E.snare > 0) { raw.throttle *= 0.4; raw.boost = false; c.vx *= Math.exp(-0.9 * dt); c.vz *= Math.exp(-0.9 * dt); }
    if (E.harpoon) {
      E.harpoon.t -= dt;
      const u = this.G.police.byNid(E.harpoon.from);
      if (E.harpoon.t <= 0 || !u || u.wreck) E.harpoon = null;
      else {
        const dx = u.x - c.x, dz = u.z - c.z, d = Math.hypot(dx, dz) || 1;
        if (d > 7) { c.vx += dx / d * 16 * dt; c.vz += dz / d * 16 * dt; }
        if (d > 45) E.harpoon = null;
      }
    }
  }

  /* ── getaway cars bumping each other ─────────────────────────────────── */
  otherRacers(exceptNid) {
    const out = [], g = this.game;
    for (const C of this.cars.values()) if (C.nid !== exceptNid && C.status !== ST.OUT) out.push(C.s);
    for (const B of this.bots) if (B.E.nid !== exceptNid && B.E.status !== ST.OUT) out.push(B.bot.car);
    if (g.myTeam === "racer" && g.me.status !== ST.OUT && this.myNid !== exceptNid) out.push(this.ownCar);
    return out;
  }
  racerContacts(c, dt, selfNid) {
    const fx_ = Math.sin(c.yaw), fz = Math.cos(c.yaw);
    for (const o of this.otherRacers(selfNid ?? this.myNid)) {
      if (o === c || Math.abs(o.x - c.x) > 6 || Math.abs(o.z - c.z) > 6 || Math.abs((o.y || 0) - (c.y || 0)) > 1.4) continue;
      const ofx = Math.sin(o.yaw), ofz = Math.cos(o.yaw);
      let hard = 0;
      for (const a of [1.2, -1.2]) for (const b of [1.2, -1.2]) {
        const ex = c.x + fx_ * a - (o.x + ofx * b), ez = c.z + fz * a - (o.z + ofz * b), ed = Math.hypot(ex, ez);
        if (ed >= 1.84 || ed < 1e-4) continue;
        const nx = ex / ed, nz = ez / ed, pen = 1.84 - ed;
        c.x += nx * pen * 0.5; c.z += nz * pen * 0.5;
        const rv = (c.vx - (o.vx || 0)) * nx + (c.vz - (o.vz || 0)) * nz;
        if (rv < 0) { c.vx -= nx * rv * 0.6; c.vz -= nz * rv * 0.6; hard = Math.max(hard, -rv); }
      }
      if (hard > 6 && !(this.bangT > performance.now() - 300)) {
        this.bangT = performance.now();
        this.K.audio.crash(Math.min(1, hard / 25 + 0.2), (c.x + o.x) / 2, (c.z + o.z) / 2);
        this.K.fx.spark((c.x + o.x) / 2, 0.8, (c.z + o.z) / 2, 4 + hard * 0.4);
        if (c === this.ownCar && hard > 14) this.G.damage((hard - 14) * 0.6, "crash");
      }
    }
  }

  /* ── the leader's AI getaway drivers ────────────────────────────────── */
  botsStep(dt) {
    const P_ = this.G.police, city = this.K.city;
    if (!this.bots.length) return;
    const cops = P_.units.filter(u => !u.gone && !u.wreck);
    for (const B of this.bots) {
      const b = B.bot, c = b.car, E = B.E;
      this.ensureCity(c.x, c.z);
      if (E.status !== ST.FREE) {
        c.vx *= Math.exp(-3 * dt); c.vz *= Math.exp(-3 * dt); c.x += c.vx * dt; c.z += c.vz * dt;
        if (E.status === ST.CAUGHT && Math.random() < dt * 5) this.K.fx.smokePuff(c.x, 1, c.z, 1, { c: 0.06, a: 0.5, s0: 0.8, s1: 3.5, life: 2, vy: 2.2 });
        continue;
      }
      for (const k of ["zap", "snare", "track"]) if (B.eff[k] > 0) B.eff[k] -= dt;
      B.immune = Math.max(0, B.immune - dt);
      b.blocked = B.eff.zap > 0 || B.eff.snare > 0;
      b.step(dt, city, cops);
      if (B.eff.zap > 0) { c.vx *= Math.exp(-1.2 * dt); c.vz *= Math.exp(-1.2 * dt); }
      if (B.eff.snare > 0) { c.vx *= Math.exp(-0.9 * dt); c.vz *= Math.exp(-0.9 * dt); }
      if (B.eff.harpoon) {
        B.eff.harpoon.t -= dt;
        const u = P_.byNid(B.eff.harpoon.from);
        if (B.eff.harpoon.t <= 0 || !u) B.eff.harpoon = null;
        else { const dx = u.x - c.x, dz = u.z - c.z, d = Math.hypot(dx, dz) || 1; if (d > 7) { c.vx += dx / d * 16 * dt; c.vz += dz / d * 16 * dt; } }
      }
      const w = b.maybeWarp(city) || b.maybeRewind(cops);
      if (w) {
        const a = [w.from.x, w.from.y, w.from.z, w.from.yaw], z = [w.to.x, w.to.y, w.to.z, w.to.yaw];
        this.ev("tw", { a, b: z, pink: w.rewind ? 1 : 0 });
        this.K.audio.timeStop(!!w.rewind, 0.3, true);
      }
      // spikes
      city.propsNear(c.x, c.z, 1.5, _props);
      for (const p of _props) if (p.spikes && !B.popped.has(p)) { B.popped.add(p); b.damage(12); c.vx *= 0.7; c.vz *= 0.7; this.K.fx.spark(c.x, 0.3, c.z, 12); }
      // police: shoving, and the four-second arrest
      B.touchers.clear();
      const fx_ = Math.sin(c.yaw), fz = Math.cos(c.yaw);
      for (const u of cops) {
        if (u.gone || u.wreck || AIR_ROLES.has(u.role) || Math.abs(u.x - c.x) > 10 || Math.abs(u.z - c.z) > 10) continue;
        if (c.y > (u.y || 0) + (u.hgt || 1.6) - 0.35 || c.y + 1.2 < (u.y || 0)) continue;
        const ufx = Math.sin(u.yaw), ufz = Math.cos(u.yaw), m = 0.92 + u.rad;
        const fixed = u.puppet || u.local, mu = u.parked || fixed ? 30 : (u.def.mass || 1);
        const wp = mu / (1.4 + mu), wu = fixed ? 0 : 1.4 / (1.4 + mu);
        for (const a of [1.2, -1.2]) for (const bb of [u.len * 0.3, -u.len * 0.3]) {
          const ex = c.x + fx_ * a - (u.x + ufx * bb), ez = c.z + fz * a - (u.z + ufz * bb), ed = Math.hypot(ex, ez);
          if (ed < m + 0.25) B.touchers.add(u.nid || u.id);
          if (ed >= m || ed < 1e-4) continue;
          const nx = ex / ed, nz = ez / ed, pen = m - ed;
          c.x += nx * pen * wp; c.z += nz * pen * wp; u.x -= nx * pen * wu; u.z -= nz * pen * wu;
          const rv = (c.vx - u.vx) * nx + (c.vz - u.vz) * nz;
          if (rv < 0) {
            const j = -rv * 1.25;
            c.vx += nx * j * wp; c.vz += nz * j * wp; u.vx -= nx * j * wu; u.vz -= nz * j * wu;
            if (-rv > 12) b.damage((-rv - 12) * 0.6);
          }
        }
      }
      if (B.touchers.size && !(B.immune > 0)) b.bust += dt / 4; else b.bust = Math.max(0, b.bust - dt * 0.5);
      if (b.bust >= 1) { b.bust = 0; this.caught(E.id, [...B.touchers]); }
      this.racerContacts(c, dt, E.nid);
    }
  }

  /* ── police players ─────────────────────────────────────────────────── */
  makeM() {
    const mp = this, G = this.G, K = this.K;
    return {
      police: G.police, city: K.city, fx: K.fx, audio: K.audio,
      get nid() { return mp.myNid; },
      obstacles: out => mp.obstacles(out),
      ensureCity: (x, z) => mp.ensureCity(x, z),
      emit: (k, d) => mp.emit(k, d),
      vfx: d => mp.vfx(d),
      addDynamic: (d, life) => mp.addDyn(d, life),
      say: (t, k) => G.hud.callout(t, k),
      lockable: (range, air) => mp.lockable(range, air),
      racersNear: (x, z, r) => mp.racerList().filter(L => Math.hypot(L.x - x, L.z - z) <= r),
      eye: () => mp.gunCam,          // where the gunship's gunner is looking from (the screen you see)
      racerByNid: n => mp.racerList().find(L => L.nid === n) || null,
      effect: (L, kind, d) => mp.ev("fx", { to: L ? L.nid : 0, kind, d, by: mp.myNid }),
      deny: (k, why) => mp.ui.copDeny(k, why),
      fired: k => mp.ui.copFired(k),
      wrecked: kind => mp.pilotWrecked(kind),
      teleported: () => { const s = mp.pilot.s, p = mp.prePos; if (p) K.cam.teleport(p.x - s.x, p.y - s.y, p.z - s.z); },
      flash: (a, col) => { G.flash = a; K.post.U.uFlashCol.value.set(col[0], col[1], col[2]); },
      shake: n => K.cam.shake(n),
      now: () => performance.now() / 1000,
      camYaw: () => mp.pilot && mp.pilot.cls === "gunship" ? mp.look.yaw : mp.viewYaw()
    };
  }
  /* Who is locked on to whom, from everyone's "lk" calls: a car another cop
     has a full lock on is "painted", and deployed artillery anywhere can
     shoot at it off that lock. */
  paint(to, by, s) {
    const g = this.game; if (!g || !to || by === this.myNid) return;
    const P = g.painted || (g.painted = new Map());
    let m = P.get(to);
    if (s === 2) { if (!m) P.set(to, m = new Map()); m.set(by, performance.now() / 1000); }
    else if (m) m.delete(by);
  }
  isPainted(nid) {
    const m = this.game && this.game.painted && this.game.painted.get(nid);
    if (!m) return false;
    const now = performance.now() / 1000;
    for (const [by, at] of m) { if (now - at < 1.6) return true; m.delete(by); }
    return false;
  }
  /* Free getaway cars, as lock targets. */
  racerList() {
    const out = [], g = this.game;
    if (!g) return out;
    for (const E of g.roster.values()) {
      if (E.team !== "racer" || E.status !== ST.FREE || E.id === this.myId) continue;
      const s = this.racerState(E); if (!s) continue;
      const B = E.bot && this.bots.find(b => b.E === E), C = this.cars.get(E.nid);
      const tracked = B ? (B.eff && B.eff.track > 0) : !!(C && C.tracked);
      out.push({ nid: E.nid, name: E.name, x: s.x, y: s.y || 0, z: s.z, vx: s.vx, vz: s.vz, tracked, painted: this.isPainted(E.nid) });
    }
    return out;
  }
  lockable(range, air) {
    const pl = this.pilot, s = pl && pl.s; if (!s) return null;
    // the car you're looking at (and failing that, the nearest): the camera
    // can look anywhere, so that's what aims
    const view = this.viewYaw();
    let best = null, bs = 1e9;
    // deployed artillery: a car another cop is locked on to, from anywhere
    const far = pl.deployed && pl.cls === "car";
    for (const L of this.racerList()) {
      const d = Math.hypot(L.x - s.x, L.z - s.z);
      if (far && L.painted && d > range) { const sc = 1e6 + d; if (sc < bs) { bs = sc; best = L; } continue; }
      if (d > range) continue;
      const off = Math.abs(wrapAngle(Math.atan2(L.x - s.x, L.z - s.z) - view));
      if (!air && off > 1.4 && d > 18) continue;
      const score = d * (air ? 0.4 : 1) + off * (air ? 70 : 30);
      if (score < bs) { bs = score; best = L; }
    }
    return best;
  }
  obstacles(out) {
    out.length = 0;
    const mine = this.pilot && this.pilot.u;
    for (const s of this.otherRacers(this.myNid)) out.push({ x: s.x, z: s.z, yaw: s.yaw, y: s.y || 0, h: 1.3, vx: s.vx, vz: s.vz, mass: 1.4, r: 0.92, circles: [1.2, -1.2] });
    for (const u of this.G.police.units) {
      if (u.gone || u.wreck || u === mine) continue;
      out.push({ x: u.x, z: u.z, yaw: u.yaw, y: u.y || 0, h: u.hgt || 1.6, vx: u.vx, vz: u.vz, mass: u.parked ? 30 : (u.def.mass || 1), r: u.rad, circles: [u.len * 0.28, -u.len * 0.28] });
    }
    return out;
  }
  addDyn(d, life) {
    const g = this.game, city = this.K.city;
    d.id = "p" + this.myNid + "_" + (this.dynSeq = (this.dynSeq || 0) + 1);
    city.addDynamic(d);
    this.dyn.push({ d, until: g.t + life });
    this.emit("dyn", { add: [{ id: d.id, type: d.type, x: d.x, z: d.z, rot: d.rot || 0, spikes: d.spikes ? 1 : 0, life }] });
  }
  copStep(dt) {
    const G = this.G, pl = this.pilot;
    if (pl && !pl.dead && (this.copState === "drive" || this.copState === "reset")) {
      const inp = this.K.input, off = this.menuOpen;
      const I = off ? { tapQ: false, tapE: false, holdQ: false, steer: 0, throttle: 0, brake: 0, boost: false, space: false, slow: false }
        : { tapQ: !!this.tapQ, tapE: !!this.tapE, tapX: !!this.tapX, holdQ: inp.has("KeyQ") || !!this.mouseQ, steer: inp.steer, throttle: inp.throttle, brake: inp.brake, boost: inp.boost, space: inp.has("Space"), slow: inp.has("KeyC") };
      this.tapQ = this.tapE = this.tapX = false;
      this.prePos = { x: pl.s.x, y: pl.s.y, z: pl.s.z };
      this.ensureCity(pl.s.x, pl.s.z);
      pl.step(dt, I);
      G.ctl = { steer: I.steer, throttle: I.throttle, brake: I.brake, boost: !!pl.boosting, rocket: false };
      if (!pl.dead) { G.car = pl.s; G.hp = pl.hp; G.maxHp = pl.maxHp; }
    }
  }
  /* Sirens and rotors to hear, for anyone not in a getaway car. */
  listen(c) {
    const sirens = [];
    let heli = null;
    for (const u of this.G.police.units) {
      if (u.gone || u.wreck) continue;
      const d = Math.hypot(u.x - c.x, u.z - c.z);
      u.dist = d;
      if (u.role === "heli" || (this.pilot && u === this.pilot.u && VEH[u.type] && VEH[u.type].cls === "air")) { if (!heli || d < heli.d) heli = { d, x: u.x, z: u.z }; continue; }
      if (AIR_ROLES.has(u.role)) continue;
      if (u.lights && d < 160) sirens.push({ x: u.x, z: u.z, vx: u.vx, vz: u.vz, id: u.id, d });
    }
    sirens.sort((a, b) => a.d - b.d);
    return { sirens, heli, heliD: heli ? heli.d : 0, close: 0, touch: false };
  }
  openSelect() {
    const g = this.game, G = this.G;
    this.copState = "select";
    G.camOpts = null; G.engineOff = true;
    document.body.classList.remove("gunship");
    document.body.classList.add("veh-open");
    this.previewAt = this.copSpawn("cruiser") || { x: G.car.x, z: G.car.z, yaw: 0 };
    this.previewAt.yaw = this.previewAt.yaw || 0;
    this.unlockMouse();
    const want = Prefs.get("mpVeh", "cruiser");
    this.ui.openVeh(VEH[want] && this.copUnlocked(want) ? want : "cruiser");
  }
  /* Where a police player comes in: out of sight of a getaway car. */
  copSpawn(type) {
    const P_ = this.G.police, list = this.racerList();
    const t = list.length ? list[Math.floor(Math.random() * list.length)] : this.game && this.ownCar;
    if (!t) return null;
    const cls = VEH[type].cls, p = { x: t.x, z: t.z, vx: t.vx || 0, vz: t.vz || 0 };
    this.ensureCity(p.x, p.z);
    if (cls === "jet") {
      // run in low over the city, clear of any tower in the first couple of
      // seconds (after that, flying round them is the pilot's job)
      const a = Math.random() * Math.PI * 2, x0 = p.x - Math.sin(a) * 600, z0 = p.z - Math.cos(a) * 600;
      let top = 0;
      for (let k = 0; k <= 30; k++) {
        const x = x0 + Math.sin(a) * k * 20, z = z0 + Math.cos(a) * k * 20;
        this.ensureCity(x, z);
        for (const b of this.K.city.walls(x, z, 8)) top = Math.max(top, b.h);
      }
      return { x: x0, z: z0, yaw: a, y: Math.max(80, top + 14) };
    }
    if (cls === "gunship") return { x: p.x + 140, z: p.z, yaw: 0, cx: p.x, cz: p.z };
    const at = P_.spawnPoint(p, cls === "air" || cls === "drone");
    if (at) { this.ensureCity(at.x, at.z); return at; }
    const x = this.K.city.roadLine(p.x);
    return { x, z: p.z - 150, yaw: 0 };
  }
  previewType(type) {
    const P_ = this.G.police;
    this.destroyPreview();
    const at = this.previewAt || { x: 0, z: 0, yaw: 0 };
    const u = P_.spawn(type, { x: at.x, z: at.z, yaw: at.yaw }, { puppet: true, nid: 0 });
    if (!u) { this.previewWant = type; return; }
    P_.units.splice(P_.units.indexOf(u), 1);         // just for show: nothing else sees it
    u.y = 0; u.preview = true;
    this.preview = u; this.previewWant = null;
    this.previewAng = this.previewAng || 0;
    const G = this.G, K = this.K;
    G.camHook = (cam, dt) => {
      const v = this.preview; if (!v) { cam.clearViewOffset(); return false; }
      this.previewAng += dt * 0.32;
      // frame the vehicle in the space the menu panels leave free: between
      // the list and the card, or above the card if that is roomier
      const W = innerWidth, H = innerHeight, side = document.querySelector("#vehScreen .veh-side"), info = document.querySelector("#vehScreen .veh-info");
      const a = side ? side.getBoundingClientRect() : { right: 0 }, b = info ? info.getBoundingClientRect() : { left: W, top: H };
      const gaps = [{ x0: a.right, x1: b.left, y0: 0, y1: H }, { x0: a.right, x1: W, y0: 0, y1: b.top }];
      const fit = g => Math.min(g.x1 - g.x0, g.y1 - g.y0), g = fit(gaps[0]) >= fit(gaps[1]) ? gaps[0] : gaps[1];
      const room = Math.max(160, fit(g) * 0.92);
      const r = clamp(1.3 * Math.max(v.len, v.hgt * 1.6) * H / room, 7, 60), h = Math.max(2, v.hgt * 0.9) * r / Math.max(7, v.len * 1.35);
      cam.position.set(v.x + Math.sin(this.previewAng) * r, (v.y || 0) + h + 1, v.z + Math.cos(this.previewAng) * r);
      cam.fov = 42; cam.setViewOffset(W, H, W / 2 - (g.x0 + g.x1) / 2, H / 2 - (g.y0 + g.y1) / 2, W, H);
      v3.set(v.x, (v.y || 0) + v.hgt * 0.45, v.z); cam.lookAt(v3);
      return true;
    };
    G.car = newCarState(at.x, at.z, at.yaw);
    K.city.update(at.x, at.z);
  }
  destroyPreview() {
    if (this.preview) { this.G.police.despawn(this.preview); this.preview = null; this.K.cam.cam.clearViewOffset(); }
    if (this.copState !== "drive") this.G.camHook = null;
  }
  deploy(type) {
    const g = this.game, G = this.G, K = this.K;
    if (!g || this.copState !== "select") return;
    if (g.t < g.head || G.mode !== "play") { K.audio.ui("denied"); return; }
    if (!this.copUnlocked(type)) { K.audio.ui("denied"); this.ui.vehMsg("UNLOCKS AT " + UNITS[type].unlock + " STARS"); return; }
    const at = this.copSpawn(type);
    if (!at) { K.audio.ui("denied"); return; }
    this.destroyPreview();
    if (this.deadUnit) { this.deadUnit.nid = -1; this.deadUnit = null; }
    const pl = new Pilot(type, this.makeM());
    if (!pl.spawn(at)) { K.audio.ui("denied"); this.ui.vehMsg("STILL LOADING THAT ONE"); this.previewType(type); return; }
    this.pilot = pl;
    Prefs.set("mpVeh", type);
    this.copState = "drive";
    this.ui.closeVeh();
    document.body.classList.remove("veh-open");
    document.body.classList.toggle("gunship", pl.cls === "gunship");
    G.engineOff = pl.cls === "air" || pl.cls === "drone" || pl.cls === "jet" || pl.cls === "gunship";
    G.car = pl.s; G.hp = pl.hp; G.maxHp = pl.maxHp;
    G.camOpts = pl.camOpts();
    this.look = { yaw: 0, pitch: 0, idle: 9 };
    this.gunZoom = 1;
    this.gunCam = null; G.focus = null;
    // the gunship: you look down at the ground from its height, and the
    // mouse turns the view -- it doesn't spin with the orbit
    if (pl.cls === "gunship") this.look.yaw = Math.atan2(pl.gc.x - pl.s.x, pl.gc.z - pl.s.z);
    G.camHook = pl.cls === "gunship" ? (cam, dt) => this.gunshipCam(cam, dt) : null;
    this.lockMouse();
    K.cam.snap(pl.s);
    K.city.center = null;
    this.ui.copTiles(pl);
    this.center("", VEH[type] ? UNITS[type].name.toUpperCase() + " DEPLOYED" : "", "", 2);
  }
  gunshipCam(cam, dt) {
    const pl = this.pilot; if (!pl || !pl.gc) return false;
    const c = pl.gc, L = this.look, K = this.K;
    const pitch = clamp(1.2 + L.pitch * 0.75, 0.55, 1.5);             // from a shallow look to straight down
    // never so far out that the haze starts eating the city
    const D = Math.min(110 * (this.gunZoom || 1), 1.05 / (K.scene.fog ? K.scene.fog.density : 0.0058));
    this.G.focus = { x: c.x, z: c.z };
    // the camera rides high up at a fixed height over the street: panning
    // across a tower doesn't zoom it in or out -- the roof just comes up
    // closer, the way it would under a real long lens
    const want = { x: c.x - Math.sin(L.yaw) * Math.cos(pitch) * D, y: Math.sin(pitch) * D, z: c.z - Math.cos(L.yaw) * Math.cos(pitch) * D };
    for (const b of K.city.walls(want.x, want.z, 2)) want.y = Math.max(want.y, b.h + 3);     // (only ever inside a tower)
    const C = this.gunCam || (this.gunCam = Object.assign({}, want));
    const k = 1 - Math.exp(-14 * dt);
    C.x += (want.x - C.x) * k; C.y += (want.y - C.y) * k; C.z += (want.z - C.z) * k;
    const sh = K.cam.shakeAmt || 0;
    cam.position.set(C.x + (Math.random() - 0.5) * sh, C.y + (Math.random() - 0.5) * sh, C.z + (Math.random() - 0.5) * sh);
    cam.fov = 34; cam.updateProjectionMatrix();
    v3.set(c.x, 0, c.z); cam.lookAt(v3);
    // the guns hit whatever the crosshair is on: the first roof (or the
    // street) along the line of sight through the middle of the screen
    let hx = c.x, hz = c.z;
    const dx = c.x - C.x, dy = -C.y, dz = c.z - C.z, n = Math.ceil(Math.hypot(dx, dy, dz) / 1.5);
    for (let i = 1; i <= n; i++) {
      const t = i / n, x = C.x + dx * t, z = C.z + dz * t;
      if (C.y + dy * t < K.city.surfaceAt(x, z, 999)) { hx = x; hz = z; break; }
    }
    pl.aim = { x: hx, z: hz };
    K.cam.shakeAmt = Math.max(0, sh - dt * 3);
    return true;
  }
  startReset() {
    if (this.copState !== "drive") return;
    this.copState = "reset"; this.resetT = 3;
    $("resetBox").classList.add("show"); $("resetN").textContent = "3";
  }
  pilotWrecked(kind) {
    const pl = this.pilot, G = this.G, P_ = G.police;
    if (!pl || pl.dead) return;
    pl.dead = true;
    const u = pl.u;
    if (u && !u.gone) { P_.takedown(u); this.deadUnit = u; }
    this.copState = "dead"; this.deadT = 2.4;
    $("resetBox").classList.remove("show");
    G.camHook = null; G.focus = null;
    G.car = Object.assign({}, pl.s, { vx: 0, vz: 0, vy: 0, yawRate: 0 });
    document.body.classList.remove("gunship");
    this.ev("wk", { id: this.myId, by: pl.lastBy || 0, kind, type: pl.type });
    this.center(kind === "reset" ? "" : "WRECKED", kind === "reset" ? "" : "PICK ANOTHER", "red", 2.4);
  }

  /* ── snapshots ──────────────────────────────────────────────────────── */
  recCar(s, nid, paint, status, extra) {
    return {
      kind: 0, type: 0, nid, x: s.x, z: s.z, y: s.y, yaw: s.yaw, vx: s.vx, vy: s.vy, vz: s.vz, yawRate: s.yawRate, steer: s.steer || 0,
      flags: extra.flags || 0, flags2: (s.onGround ? 0 : F2.AIR) | (extra.tracked ? F2.SPOT : 0), hp: extra.hp ?? 1, status, extra: Math.round(clamp(extra.bust || 0, 0, 1) * 255), owner: extra.owner || 0
    };
  }
  recUnit(u, nid, stealth) {
    const t = u.tilt || { x: 0, z: 0 };
    return {
      kind: 1, type: TYPE_INDEX[u.type], nid, x: u.x, z: u.z, y: u.y || 0, yaw: u.yaw, vx: u.vx, vy: u.vy || 0, vz: u.vz, yawRate: u.yawRate || 0, steer: u.steer || 0,
      tx: t.x, tz: t.z,
      flags: (u.wreck ? F.WRECK : 0) | (u.lights ? F.LIGHTS : 0) | (u.parked ? F.PARKED : 0) | (u.boosting ? F.BOOST : 0) | (u.crashed ? F.CRASHED : 0) | (stealth ? F.STEALTH : 0),
      flags2: (u.spot ? F2.SPOT : 0) | (u.ram ? F2.RAM : 0) | (u.lunging ? F2.LUNGE : 0) | (u.shoved ? F2.SHOVED : 0) | (GOALS[u.goal] || 0),
      hp: clamp(u.hp / (u.maxHp || 1), 0, 1),
      a1: u.spot ? (u.spot.x - u.x) * 10 : 0, a2: u.spot ? (u.spot.z - u.z) * 10 : 0, a3: (u.aim ?? u.yaw) * 10000
    };
  }
  myRecord() {
    const g = this.game, G = this.G;
    if (g.myTeam === "racer") {
      const c = this.ownCar;
      let flags = (G.skills.boost ? F.BOOST : 0) | (G.skills.rocket ? F.ROCKET : 0) | (G.camping ? 1 : 0) | (G.predictable ? 2 : 0);
      if (this.role !== "host" && G.wantRoadblock) { this.rbBits = 3; G.wantRoadblock = false; }
      if (this.rbBits > 0) { flags |= 4; this.rbBits--; }
      return this.recCar(c, this.myNid, g.me.paint || 0, g.me.status, { flags, tracked: this.eff.track > 0, hp: G.hp / G.maxHp, bust: G.bust, owner: g.me.slot });
    }
    if (g.myTeam === "police") {
      const pl = this.pilot;
      if (pl && pl.u && !pl.u.gone && !pl.dead) return this.recUnit(pl.u, this.myNid, !!pl.fx.stealth);
      if (this.deadUnit && !this.deadUnit.gone && this.deadUnit.nid === this.myNid) return this.recUnit(this.deadUnit, this.myNid, false);
    }
    return null;
  }
  sendSnap() {
    const g = this.game, G = this.G, list = [];
    const mine = this.myRecord(); if (mine) list.push(mine);
    const clock = performance.now() / 1000;
    if (this.role === "host") {
      for (const B of this.bots) {
        const b = B.bot;
        list.push(this.recCar(b.car, B.E.nid, B.E.paint, B.E.status, { flags: (b.ctl.boost ? F.BOOST : 0) | (b.ctl.rocket ? F.ROCKET : 0), tracked: B.eff.track > 0, hp: b.hp / b.maxHp, bust: b.bust }));
      }
      // the AI units nearest a getaway car first
      const free = [...this.ctxs.values()].map(C => C.p);
      const units = G.police.units.filter(u => !u.gone && !u.puppet && !u.local && !u.preview && u.id < NID_BOT);
      if (units.length > 70 && free.length) {
        const near = u => Math.min(...free.map(p => Math.abs(p.x - u.x) + Math.abs(p.z - u.z)));
        units.sort((a, b) => near(a) - near(b)); units.length = 70;
      }
      for (const u of units) list.push(this.recUnit(u, u.id, false));
      const now = clock;
      for (const [n, R] of this.recs) { if (now - R.t < 1) list.push(R.r); else this.recs.delete(n); }
      this.net.broadcastBin(packet(list, G.stars, clock));
    } else if (list.length) this.net.sendBin(packet(list, 0, clock));
    // bumps an AI unit took from my car
    for (const [nid, b] of this.bumps) this.emit("bump", { nid, dx: b.dx, dz: b.dz, dvx: b.dvx, dvz: b.dvz, rc: b.rc });
    this.bumps.clear();
  }
  applyRec(r, now) {
    if (!this.game || r.nid === this.myNid) return;
    if (r.kind === 0) {
      let C = this.cars.get(r.nid);
      if (!C) {
        C = { nid: r.nid, s: newCarState(r.x, r.z, r.yaw), rec: r, recT: now, view: null };
        C.s.y = r.y;
        this.cars.set(r.nid, C);
        const PE = this.game.byNid.get(r.nid);
        this.makeView(C, PE && validPaint(PE.paint) ? PE.paint : DEFAULT_PAINT);
      }
      C.rec = r; C.recT = now; C.status = r.status; C.tracked = !!(r.flags2 & F2.SPOT); C.hp = r.hp;
      const E = this.game.byNid.get(r.nid);
      if (E && this.role !== "host" && E.status !== r.status && r.status !== ST.WAIT) E.status = r.status;
      return;
    }
    const P_ = this.G.police, type = TYPES[r.type];
    if (!type) return;
    const wreck = !!(r.flags & F.WRECK);
    let u = this.puppets.get(r.nid);
    if (u && !u.gone && u.type === type && u.wreck && !wreck) P_.reviveUnit(u);      // another cop got it going again
    if (u && (u.gone || u.type !== type || (u.wreck && !wreck))) {
      if (!u.gone) { u.nid = -1; if (!u.wreck) P_.despawn(u); }
      this.puppets.delete(r.nid); u = null;
    }
    if (!u) {
      if (wreck) return;
      u = P_.spawn(type, { x: r.x, z: r.z, yaw: r.yaw }, { puppet: true, nid: r.nid });
      if (!u) return;
      u.y = r.y;
      this.puppets.set(r.nid, u);
    }
    u.rec = r; u.recT = now;
    if (u.wreck) return;
    if (wreck) { u.vx = r.vx; u.vz = r.vz; u.vy = r.vy; P_.takedown(u); return; }
    u.lights = !!(r.flags & F.LIGHTS); u.parked = !!(r.flags & F.PARKED); u.boosting = !!(r.flags & F.BOOST);
    u.stealth = !!(r.flags & F.STEALTH);
    u.ram = !!(r.flags2 & F2.RAM); u.lunging = !!(r.flags2 & F2.LUNGE); u.shoved = !!(r.flags2 & F2.SHOVED);
    const gb = r.flags2 & (F2.GOAL_BLOCK | F2.GOAL_PIN);
    u.goal = gb === (F2.GOAL_BLOCK | F2.GOAL_PIN) ? "spin" : gb === F2.GOAL_BLOCK ? "block" : gb === F2.GOAL_PIN ? "pin" : null;
    u.cut = u.goal === "block" ? (u.cut || {}) : null;
    u.hp = r.hp * u.maxHp;
    u.spot = (r.flags2 & F2.SPOT) ? { x: r.x + r.a1 / 10, z: r.z + r.a2 / 10 } : null;
    u.aimNet = r.a3 / 10000;
  }
  /* Ease puppets and remote cars toward where their owner says they are. */
  smooth(dt, now) {
    const P_ = this.G.police;
    for (const [n, u] of this.puppets) {
      if (u.gone) { this.puppets.delete(n); continue; }
      if (u.wreck || !u.rec) continue;
      if (now - u.recT > 1.5) { P_.despawn(u); this.puppets.delete(n); continue; }
      const r = u.rec, age = clamp(now - u.recT, 0, 0.35);
      const tx = r.x + r.vx * age, tz = r.z + r.vz * age, ty = r.y + (r.y > 0.5 ? r.vy * age : 0), tyaw = r.yaw + r.yawRate * age;
      if (Math.hypot(tx - u.x, tz - u.z) > 14) { u.x = tx; u.z = tz; u.y = ty; u.yaw = tyaw; }
      else {
        const k = 1 - Math.exp(-12 * dt);
        u.x += (tx - u.x) * k; u.z += (tz - u.z) * k; u.y += (ty - u.y) * k; u.yaw += wrapAngle(tyaw - u.yaw) * k;
      }
      u.vx = r.vx; u.vz = r.vz; u.vy = r.vy; u.yawRate = r.yawRate;
      u.tilt = { x: r.tx, z: r.tz };
      if (u.h.turret) u.h.turret.rotation.y = wrapAngle(u.aimNet - u.yaw);
      P_.pose(u, dt, r.vx * Math.sin(u.yaw) + r.vz * Math.cos(u.yaw));
    }
    for (const [n, C] of this.cars) {
      if (now - C.recT > 3) { this.dropView(C); this.cars.delete(n); continue; }
      const r = C.rec, s = C.s, age = clamp(now - C.recT, 0, 0.35);
      const tx = r.x + r.vx * age, tz = r.z + r.vz * age, ty = r.y + r.vy * age, tyaw = r.yaw + r.yawRate * age;
      if (Math.hypot(tx - s.x, tz - s.z) > 14) { s.x = tx; s.z = tz; s.y = ty; s.yaw = tyaw; }
      else {
        const k = 1 - Math.exp(-14 * dt);
        s.x += (tx - s.x) * k; s.z += (tz - s.z) * k; s.y += (Math.max(0, ty) - s.y) * k; s.yaw += wrapAngle(tyaw - s.yaw) * k;
      }
      s.vx = r.vx; s.vz = r.vz; s.vy = r.vy; s.yawRate = r.yawRate; s.steer = r.steer;
      s.onGround = !(r.flags2 & F2.AIR); s.spool = r.flags & F.ROCKET ? 1 : 0;
      if (C.view) {
        C.view.group.visible = C.status !== ST.OUT;
        C.view.sync(s, dt, { lightsUp: true });
        this.xray(C.view, C.status);
      }
      if (C.status === ST.CAUGHT && Math.random() < dt * 5) this.K.fx.smokePuff(s.x, s.y + 1, s.z, 1, { c: 0.06, a: 0.5, s0: 0.8, s1: 3.5, life: 2, vy: 2.2 });
      if ((r.flags & F.BOOST) && Math.random() < dt * 14) this.K.fx.spark(s.x - Math.sin(s.yaw) * 2.2, s.y + 0.5, s.z - Math.cos(s.yaw) * 2.2, 2, null, [0.4, 0.8, 1]);
    }
    for (const B of this.bots) if (B.view) { B.view.group.visible = B.E.status !== ST.OUT; B.view.sync(B.bot.car, dt, { lightsUp: true }); this.xray(B.view, B.E.status); }
  }

  /* ── cars to look at ────────────────────────────────────────────────── */
  findPaint() {
    this.ownPaint = null;
    this.K.view.h.root.traverse(o => { if (!this.ownPaint && o.isMesh && o.material && o.material.color && o.material.color.getHex() === DEFAULT_PAINT) this.ownPaint = o.material; });
  }
  setPaint(c) { if (this.ownPaint) this.ownPaint.color.setHex(validPaint(c) ? c : DEFAULT_PAINT); }
  async makeView(holder, paint) {
    const k = validPaint(paint) ? paint : DEFAULT_PAINT;
    if (!this.mats[k]) { this.mats[k] = playerMaterials(this.G.quality); this.mats[k].paint.color.setHex(k); }
    try {
      const h = await playerCar(this.mats[k]);
      const v = new PlayerView(h);
      if (holder.dropped || !this.game) return;
      this.K.scene.add(v.group);
      holder.view = v;
    } catch (e) { console.warn("mp: car model", e); }
  }
  dropView(holder) { holder.dropped = true; if (holder.view) { this.K.scene.remove(holder.view.group); holder.view = null; } }
  /* Watching someone else while busted: the main car model follows the
     camera's car, so a second one keeps my own wreck where it is. */
  selfShow(on, dt) {
    const S = this.self || (on && this.game ? (this.self = {}, this.makeView(this.self, this.game.me.paint), this.self) : null);
    if (!S || !S.view) return;
    S.view.group.visible = !!on;
    if (on) S.view.sync(this.ownCar, dt || 0.016, { lightsUp: true });
  }
  /* Police see getaway cars through walls: a red silhouette drawn only
     where something stands in front of the car. Two passes over a shell a
     touch bigger than the car: the first marks (in the stencil) wherever
     the shell is in plain view; the second paints red where it's hidden
     and not marked -- so the car's own insides never show through it. */
  xrayMask() {
    return this.xrayM || (this.xrayM = new THREE.MeshBasicMaterial({
      colorWrite: false, depthWrite: false, transparent: true, depthFunc: THREE.LessEqualDepth,
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp
    }));
  }
  xrayMat(caught) {
    const key = caught ? "xrayC" : "xrayF";
    if (this[key]) return this[key];
    return this[key] = new THREE.ShaderMaterial({
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.NotEqualStencilFunc,
      stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp,
      uniforms: { uColor: { value: new THREE.Color(caught ? 0x8a8a96 : 0xff2a44) }, uA: { value: caught ? 0.45 : 1 } },
      vertexShader: `
        varying vec3 vN; varying vec3 vV;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vN = normalize(mat3(modelMatrix) * normal);
          vV = normalize(cameraPosition - wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: `
        uniform vec3 uColor; uniform float uA;
        varying vec3 vN; varying vec3 vV;
        void main() {
          float f = pow(1.0 - abs(dot(normalize(vN), vV)), 1.3);
          gl_FragColor = vec4(uColor * (1.0 + f * 1.3), (0.5 + f * 0.5) * uA);
        }`,
      transparent: true, depthWrite: false, depthFunc: THREE.GreaterDepth, fog: false
    });
  }
  xray(view, status) {
    if (!view) return;
    const on = !!this.game && this.game.myTeam === "police" && status !== ST.OUT;
    if (!view.xray) {
      if (!on || !this.K.ghostGeo) return;
      const x = view.xray = new THREE.Group(), geo = this.K.ghostGeo;
      const mask = new THREE.Mesh(geo, this.xrayMask()), red = x.red = new THREE.Mesh(geo, this.xrayMat(false));
      mask.renderOrder = 11; red.renderOrder = 12; mask.frustumCulled = red.frustumCulled = false;
      x.add(mask, red); x.scale.setScalar(1.07);
      view.group.add(x);
    }
    view.xray.visible = on;
    if (on) view.xray.red.material = this.xrayMat(status === ST.CAUGHT);
  }
  /* The police minimap: streets, cops, and every getaway car as a red
     diamond -- pinned to the edge, pointing the way, when it's off the map. */
  drawMap() {
    const g = this.game, G = this.G, cv = $("miniMap"), pl = this.pilot;
    const on = !!g && g.myTeam === "police" && !!pl && !pl.dead && !this.menuOpen && (this.copState === "drive" || this.copState === "reset");
    document.body.classList.toggle("map-on", on);
    if (!on || !cv) return;
    const dpr = Math.min(2, devicePixelRatio || 1), S = Math.round((cv.clientWidth || 200) * dpr);
    if (cv.width !== S) { cv.width = S; cv.height = S; }
    const ctx = cv.getContext("2d"), H = S / 2, cls = pl.cls;
    const c = cls === "gunship" && pl.gc ? pl.gc : pl.s;
    const R = cls === "jet" ? 650 : cls === "air" ? 380 : cls === "gunship" || cls === "drone" ? 300 : 240;
    const k = (H - 4) / R, h = this.viewYaw(), ch = Math.cos(h), sh = Math.sin(h);
    const to = (x, z) => { const dx = x - c.x, dz = z - c.z; return [H + (-dx * ch + dz * sh) * k, H - (dx * sh + dz * ch) * k]; };
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, S, S);
    ctx.fillStyle = "rgba(9, 8, 14, 0.82)"; ctx.fillRect(0, 0, S, S);
    // streets: the grid, in world metres
    ctx.save();
    ctx.setTransform(-ch * k, -sh * k, sh * k, -ch * k, H, H);
    const ext = R * 1.45;
    // the blocks: pavement first, so the roads read as the gaps between them
    ctx.fillStyle = "rgba(255, 255, 255, 0.07)";
    for (let x = Math.floor((c.x - ext) / P) * P; x <= c.x + ext; x += P)
      for (let z = Math.floor((c.z - ext) / P) * P; z <= c.z + ext; z += P) ctx.fillRect(x + CITY.ROAD - c.x, z + CITY.ROAD - c.z, P - 2 * CITY.ROAD, P - 2 * CITY.ROAD);
    // roads, with a centre line
    ctx.strokeStyle = "rgba(150, 160, 190, 0.32)"; ctx.lineWidth = CITY.ROAD * 2;
    ctx.beginPath();
    for (let x = Math.ceil((c.x - ext) / P) * P; x <= c.x + ext; x += P) { ctx.moveTo(x - c.x, -ext); ctx.lineTo(x - c.x, ext); }
    for (let z = Math.ceil((c.z - ext) / P) * P; z <= c.z + ext; z += P) { ctx.moveTo(-ext, z - c.z); ctx.lineTo(ext, z - c.z); }
    ctx.stroke();
    ctx.strokeStyle = "rgba(255, 200, 80, 0.35)"; ctx.lineWidth = Math.max(0.6, 1.2 / k);
    ctx.stroke();
    // buildings: footprints, brighter the taller they stand
    const city = this.K.city, bs = [];
    for (let i = Math.floor((c.x - ext) / P); i <= Math.floor((c.x + ext) / P); i++)
      for (let j = Math.floor((c.z - ext) / P); j <= Math.floor((c.z + ext) / P); j++) {
        const ch_ = city.chunk(i, j);
        if (ch_) for (const b of ch_.buildings) if (!b.dead) bs.push(b);
      }
    bs.sort((a, b) => a.h - b.h);
    for (const b of bs) {
      const t = Math.min(1, b.h / 70);
      ctx.fillStyle = `rgb(${Math.round(38 + t * 52)}, ${Math.round(40 + t * 50)}, ${Math.round(58 + t * 62)})`;
      ctx.fillRect(b.x0 - c.x, b.z0 - c.z, b.x1 - b.x0, b.z1 - b.z0);
    }
    ctx.strokeStyle = "rgba(0, 0, 0, 0.55)"; ctx.lineWidth = Math.max(0.5, 1 / k);
    for (const b of bs) ctx.strokeRect(b.x0 - c.x, b.z0 - c.z, b.x1 - b.x0, b.z1 - b.z0);
    ctx.restore();
    // cops: AI units small, players bigger
    const players = new Set(this.puppets.values());
    for (const u of G.police.units) {
      if (u.gone || u.wreck || u.preview || u === pl.u) continue;
      const [x, y] = to(u.x, u.z);
      if (x < 0 || y < 0 || x > S || y > S) continue;
      const r = (players.has(u) ? 3.2 : 2.2) * dpr;
      ctx.fillStyle = players.has(u) ? "#4aa8ff" : "rgba(74, 168, 255, 0.6)";
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    // me: an arrow the way my vehicle points
    {
      const [x, y] = to(pl.s.x, pl.s.z);
      ctx.save(); ctx.translate(x, y); ctx.rotate(Math.atan2(-Math.sin(pl.s.yaw) * ch + Math.cos(pl.s.yaw) * sh, Math.sin(pl.s.yaw) * sh + Math.cos(pl.s.yaw) * ch));
      const r = 6 * dpr;
      ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.moveTo(0, -r * 1.3); ctx.lineTo(r * 0.85, r); ctx.lineTo(0, r * 0.45); ctx.lineTo(-r * 0.85, r); ctx.closePath(); ctx.fill();
      ctx.restore();
      if (cls === "gunship") { ctx.strokeStyle = "rgba(255,255,255,0.7)"; ctx.lineWidth = dpr; ctx.strokeRect(H - 5 * dpr, H - 5 * dpr, 10 * dpr, 10 * dpr); }
    }
    // the getaway cars
    const pulse = 0.65 + 0.35 * Math.sin(performance.now() / 160), m = 9 * dpr;
    for (const E of g.roster.values()) {
      if (E.team !== "racer" || E.status === ST.OUT) continue;
      const s = this.racerState(E); if (!s) continue;
      let [x, y] = to(s.x, s.z);
      const vx = x - H, vy = y - H, far = Math.max(Math.abs(vx), Math.abs(vy)), edge = far > H - m;
      if (edge) { const t = (H - m) / far; x = H + vx * t; y = H + vy * t; }
      const caught = E.status === ST.CAUGHT, r = (caught ? 4.5 : edge ? 7 : 6) * dpr;
      ctx.globalAlpha = edge && !caught ? pulse : 1;
      ctx.fillStyle = caught ? "#8a8a96" : "#ff2a44";
      ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath(); ctx.fill();
      if (!caught) { ctx.strokeStyle = "rgba(0,0,0,0.6)"; ctx.lineWidth = dpr; ctx.stroke(); }
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = "rgba(255, 255, 255, 0.16)"; ctx.lineWidth = dpr; ctx.strokeRect(0.5, 0.5, S - 1, S - 1);
  }

  /* ── spectating ─────────────────────────────────────────────────────── */
  specList() {
    const g = this.game, list = [];
    for (const E of g.roster.values()) {
      if (E.id === this.myId) continue;
      if (E.team === "racer" && E.status !== ST.OUT) { const s = this.racerState(E); if (s) list.push({ name: E.name, s, team: "racer", E }); }
    }
    for (const E of g.roster.values()) {
      if (E.team !== "police" || E.id === this.myId) continue;
      const u = this.puppets.get(E.nid);
      if (u && !u.gone && !u.wreck) list.push({ name: E.name, u, team: "police", E });
    }
    return list;
  }
  specProxy(u) {
    const p = this.proxy || (this.proxy = newCarState(0, 0, 0));
    Object.assign(p, { x: u.x, y: u.y || 0, z: u.z, yaw: u.yaw, vx: u.vx, vy: u.vy || 0, vz: u.vz, yawRate: u.yawRate || 0, onGround: !AIR_ROLES.has(u.role) && (u.y || 0) < 1, drift: 0, steer: 0 });
    return p;
  }

  /* ── per rendered frame ─────────────────────────────────────────────── */
  frameInput(input) {
    const g = this.game;
    if (!g || this.menuOpen) return;
    const T = input.lastTaps || new Set();
    if (g.myTeam === "police" && this.copState === "drive") {
      if (input.warp) this.tapQ = true;
      if (input.rewind) this.tapE = true;
      if (T.has("KeyR")) this.startReset();
      if (T.has("KeyF")) this.tapX = true;
    }
    if (this.watching()) {
      if (T.has("KeyA") || T.has("ArrowLeft")) this.specIdx--;
      if (T.has("KeyD") || T.has("ArrowRight")) this.specIdx++;
    }
  }
  /* Mouse look for the chase camera: eases back behind you a moment after
     you let go of the mouse, once you're moving. */
  lookOpts(dt, speed) {
    const L = this.look;
    L.idle += dt;
    // a small nudge eases back behind you once you're moving; a look you've
    // turned well round (to the side, behind) stays where you put it -- you
    // bring it back yourself
    const w = wrapAngle(L.yaw);
    if (Math.abs(w) > 0.9) L.yaw = w;
    else if (L.idle > 2 && speed > 8) { const k = 1 - Math.exp(-2 * dt); L.yaw = w * (1 - k); L.pitch *= 1 - k; }
    return { lookYaw: L.yaw, lookPitch: L.pitch };
  }
  toggleMenu() {
    if (!this.game) return;
    // losing the pointer lock to Esc opens the menu; the same Esc arriving as a key mustn't shut it again
    if (this.menuOpen && performance.now() - (this.lockLostAt || 0) < 300) return;
    this.menuOpen = !this.menuOpen;
    if (this.menuOpen) this.unlockMouse();
    else if (this.mouseLooks()) this.lockMouse();
    document.body.classList.toggle("mp-menu-open", this.menuOpen);
    if (this.menuOpen) { $("btnMmVehicle").hidden = this.game.myTeam !== "police" || this.copState !== "drive"; this.K.showScreen("mpMenu"); }
    else this.K.showScreen(this.copState === "select" ? "vehScreen" : null);
  }
  frame(dt) {
    const g = this.game, G = this.G, K = this.K;
    if (!this.net) return;
    if (g) {
      // the network, both ways
      this.sendT += dt;
      if (this.sendT >= SEND_DT) { this.sendT = Math.min(this.sendT - SEND_DT, SEND_DT); this.sendSnap(); }
      if (this.role === "host") {
        this.gsT += dt;
        if (this.gsT > 0.5) {
          this.gsT = 0;
          const st = {}, sc = {}, ar = {};
          for (const E of g.roster.values()) { st[E.id] = E.status; sc[E.id] = Math.round(E.bot ? (this.bots.find(b => b.E === E) || { bot: { score: 0 } }).bot.score : E.id === this.myId ? G.score : E.score || 0); if (E.arrests) ar[E.id] = E.arrests; }
          this.net.broadcast({ t: "gs", left: g.left, ai: g.aiSquad ? 1 : 0, stars: G.stars, heat: G.heat, st, sc, ar });
        }
      } else {
        this.scT += dt;
        if (this.scT > 1) { this.scT = 0; this.net.send({ t: "sc", s: Math.round(G.score) }); }
      }
      // a warp or rewind of mine, for everyone else to see
      if (G.stop && G.stop !== this.lastStop && G.stop.res && G.stop.res.state) {
        this.lastStop = G.stop;
        const a = G.stop.from, b = G.stop.res.state;
        this.emit("tw", { a: [a.x, a.y, a.z, a.yaw], b: [b.x, b.y, b.z, b.yaw], pink: G.stop.kind === "rewind" ? 1 : 0 });
      }
    }
    this.flush();
    if (!g) return;
    const now = performance.now() / 1000;
    this.smooth(dt, now);
    // whose eyes: my car, my police unit, the vehicle picker, or someone I'm watching
    const spec = this.watching();
    G.camTarget = null;
    if (g.myTeam === "police") {
      if (this.copState === "select") {
        if (this.previewWant) this.previewType(this.previewWant);
        if (this.preview) this.G.police.pose(this.preview, dt, 0);
        this.ui.vehTick(g);
      } else if (this.copState === "reset") {
        this.resetT -= dt;
        $("resetN").textContent = Math.max(1, Math.ceil(this.resetT));
        if (this.resetT <= 0) this.pilotWrecked("reset");
      } else if (this.copState === "dead") {
        this.deadT -= dt;
        if (this.deadT <= 0) this.openSelect();
      }
      if (this.pilot && !this.pilot.dead) {
        this.ui.copHud(this.pilot);
        if (this.pilot.cls !== "gunship") G.camOpts = Object.assign(this.pilot.camOpts(), this.lookOpts(dt, Math.hypot(this.pilot.s.vx, this.pilot.s.vz)));
      }
    } else if (spec) {
      const list = this.specList();
      // busted, waiting on a revive: your own car comes first in the list
      if (this.waiting()) list.unshift({ name: "YOUR CAR", s: this.ownCar, team: "racer", own: true });
      const bar = $("specBar");
      $("specLbl").textContent = this.waiting() ? "WAITING FOR A REVIVE" : "SPECTATING";
      if (list.length) {
        this.specIdx = ((this.specIdx % list.length) + list.length) % list.length;
        const T = list[this.specIdx];
        this.selfShow(this.waiting() && !T.own, dt);
        document.body.classList.toggle("watch-other", this.waiting() && !T.own);
        G.car = T.s || this.specProxy(T.u);
        G.camTarget = T.u || null;
        if (T !== this.lastSpec) { this.lastSpec = T; this.look = { yaw: 0, pitch: 0, idle: 9 }; }
        G.camOpts = Object.assign(T.u && AIR_ROLES.has(T.u.role) ? { air: true, dist: 4, height: 2.5 } : {}, this.lookOpts(dt, Math.hypot(G.car.vx, G.car.vz)));
        $("specName").textContent = T.name;
        $("specName").className = T.team;
        bar.classList.add("show");
      } else bar.classList.remove("show");
    }
    if (g.myTeam === "racer" && !spec) { G.car = this.ownCar; G.camOpts = null; $("specBar").classList.remove("show"); this.selfShow(false); document.body.classList.remove("watch-other"); }
    if (spec || g.myTeam !== "racer") G.contacts = this.listen(G.car);
    K.view.group.visible = g.myTeam === "racer" && g.me.status !== ST.OUT && G.car === this.ownCar;
    if (g.myTeam === "racer" && g.me.status === ST.OUT) K.view.group.visible = false;
    G.camPos = { x: K.cam.cam.position.x, z: K.cam.cam.position.z };
    for (const u of G.police.units) if (!u.gone) u.dist = Math.hypot(u.x - G.car.x, u.z - G.car.z);
    // flashbang
    if (this.flashT > 0) { this.flashT -= dt; $("mpFlash").style.opacity = clamp(this.flashT / 1.6, 0, 1).toFixed(3); }
    else if (this.flashT !== undefined) { this.flashT = undefined; $("mpFlash").style.opacity = 0; }
    this.vfxs.update(dt);
    this.drawTags();
    this.drawLock();
    this.feedStep(dt);
    this.drawMap();
    this.topBar();
  }
  topBar() {
    const g = this.game;
    const racers = [...g.roster.values()].filter(E => E.team === "racer"), free = racers.filter(E => E.status === ST.FREE).length;
    const tm = $("mpTimer");
    if (g.timer) { tm.textContent = fmtT(g.left); tm.classList.toggle("low", g.left < 30); }
    else { tm.textContent = fmtT(g.t); tm.classList.remove("low"); }
    $("mpFree").textContent = `${free} / ${racers.length} FREE`;
  }
  /* Deployed and locked on to a car a long way off: half the screen becomes
     a spotter's feed -- a camera on a helicopter chasing that car, through a
     military screen -- so you can see what you're shooting at. */
  feedStep(dt) {
    const pl = this.pilot, S = pl && !pl.dead && pl.seek, K = this.K, hud = $("feedHud");
    const T = S && S.t >= S.need && !S.lost && document.body.classList.contains("map-on") && this.racerList().find(r => r.nid === S.nid);
    const d = T ? Math.hypot(T.x - pl.s.x, T.z - pl.s.z) : 0;
    // open only for a lock that came through someone else's eyes (intel)
    const want = T && S.borrowed && d > 40 ? 1 : 0;
    const F = this.spy || (this.spy = { cam: new THREE.PerspectiveCamera(34, 1, 0.5, 1700), k: 0, pos: new THREE.Vector3(), look: new THREE.Vector3(), t: 0, hd: 0 });
    if (!(dt > 0)) dt = 0;
    F.k = damp(F.k, want, want ? 2.4 : 4, dt);
    if (!(F.k >= 0)) F.k = 0;
    if (!want && F.k < 0.004 || !F.T && !T) { F.k = 0; F.T = null; F.ready = false; K.post.feed = null; K.post.mw = 0; this.G.focusFar = null; document.body.style.removeProperty("--mainW"); document.body.style.removeProperty("--feedW"); hud.classList.remove("on"); return; }
    if (T) { F.T = T; F.d = d; }
    const tg = F.T;
    // the city builds round what the feed's watching too; parked (deployed)
    // you won't move, so less is kept round you
    const FF = this.G.focusFar;
    if (!FF || FF.x !== tg.x || FF.z !== tg.z || FF.near !== (pl.deployed ? 1 : 2)) this.G.focusFar = { x: tg.x, z: tg.z, near: pl.deployed ? 1 : 2 };
    F.t += dt;
    const sp = Math.hypot(tg.vx || 0, tg.vz || 0);
    if (sp > 3) F.hd += wrapAngle(Math.atan2(tg.vx, tg.vz) - F.hd) * (1 - Math.exp(-1.2 * dt));
    // a helicopter hanging back and up, drifting round a little -- and,
    // like a real one, never in a building: it climbs to keep over the roofs
    // and a clear view down onto the car
    const R = 62, ty0 = (tg.y || 0) + 1, base = F.hd + Math.PI + Math.sin(F.t * 0.13) * 0.55;
    // how high it has to be, sat at angle a, to be over the roofs there and
    // see down past every roof between it and the car
    const need = a => needAt(tg.x + Math.sin(a) * R, tg.z + Math.cos(a) * R);
    const needAt = (wx, wz) => {
      const city = this.K.city;
      let H = 52;
      for (const b of city.walls(wx, wz, 6)) H = Math.max(H, b.h + 14 - ty0);
      for (let i = 2; i <= 20; i++) {
        const k = i / 20;
        for (const b of city.walls(lerp(tg.x, wx, k), lerp(tg.z, wz, k), 1)) if (!b.base) H = Math.max(H, (b.h + 3 - ty0) / k);
      }
      return H;
    };
    if ((F.ck = (F.ck || 0) - dt) <= 0) {
      // every so often: the side of the car with the lowest roofs (staying
      // put unless another side is clearly better)
      F.ck = 0.4;
      let best = F.aOff || 0, bh = need(base + best) - 10;
      for (const o of [0, 0.7, -0.7, 1.4, -1.4, Math.PI]) { const h = need(base + o); if (h < bh) { bh = h; best = o; } }
      F.aOff = best; F.Hw = Math.min(220, bh + 10);
    }
    F.ao = F.ao === undefined ? F.aOff : F.ao + wrapAngle(F.aOff - F.ao) * (1 - Math.exp(-0.8 * dt));
    const a = base + F.ao, wx = tg.x + Math.sin(a) * R, wz = tg.z + Math.cos(a) * R;
    // (up fast, down slow)
    F.H = F.H === undefined ? F.Hw : damp(F.H, F.Hw, F.Hw > F.H ? 3 : 0.5, dt);
    const wy = ty0 + F.H + Math.sin(F.t * 0.37) * 4;
    const lx = tg.x + (tg.vx || 0) * 0.35, ly = (tg.y || 0) + 0.8, lz = tg.z + (tg.vz || 0) * 0.35;
    if (!F.ready) { F.pos.set(wx, wy, wz); F.look.set(lx, ly, lz); F.ready = true; }
    const kp = 1 - Math.exp(-1.6 * dt), kl = 1 - Math.exp(-7 * dt);
    F.pos.x += (wx - F.pos.x) * kp; F.pos.y += (wy - F.pos.y) * kp; F.pos.z += (wz - F.pos.z) * kp;
    // and wherever it actually is right now (it trails the car), never in a
    // roof or with one between it and the car: a hard floor, checked every frame
    F.pos.y = Math.max(F.pos.y, ty0 + Math.min(260, needAt(F.pos.x, F.pos.z)) + 1.5);
    F.look.x += (lx - F.look.x) * kl; F.look.y += (ly - F.look.y) * kl; F.look.z += (lz - F.look.z) * kl;
    // a hand-held sway, as if the gimbal's working to hold it
    const t = F.t;
    F.cam.position.set(F.pos.x + Math.sin(t * 1.1) * 0.5, F.pos.y + Math.sin(t * 1.7 + 1) * 0.35, F.pos.z + Math.sin(t * 0.9 + 2) * 0.5);
    F.cam.lookAt(F.look);
    F.cam.rotateZ(Math.sin(t * 0.45) * 0.025);
    K.post.feed = F;
    // the HUD moves over with the main view
    document.body.style.setProperty("--mainW", (K.post.mw || innerWidth) + "px");
    document.body.style.setProperty("--feedW", Math.max(0, innerWidth - (K.post.mw || innerWidth)) + "px");
    // the readout over it
    const ek = F.k * F.k * (3 - 2 * F.k);
    hud.classList.add("on");
    hud.style.width = (50 * ek).toFixed(2) + "%";
    const txt = `${tg.name} · ${Math.round(F.d || 0)} M${S && S.borrowed ? " · VIA SPOTTER" : ""}`;
    if (hud.dataset.t !== txt) { hud.dataset.t = txt; $("fhName").textContent = txt; }
    const now = new Date(), clock = now.toISOString().slice(11, 19);
    if (hud.dataset.c !== clock) { hud.dataset.c = clock; $("fhInfo").textContent = `ALT ${Math.round(F.pos.y)} M · ZOOM 2.4X · ${clock}Z`; }
  }
  /* The seeker's box on the car being locked: wide and flashing while it
     builds, closing in, solid red when locked. */
  drawLock() {
    // (the gunship's heat seeker locking on shows in the same box)
    const el = $("lockBox"), pl = this.pilot, S = pl && !pl.dead && (pl.hsLock || pl.seek);
    if (!el) return;
    const T = S && document.body.classList.contains("map-on") && this.racerList().find(r => r.nid === S.nid);
    if (!T) { if (el.className) el.className = ""; return; }
    const cam = this.K.cam.cam;
    v3.set(T.x, (T.y || 0) + 0.8, T.z).project(cam);
    // off screen (a lock through a spotter is usually somewhere you can't
    // see): held at the edge, on the side the car is
    const W = this.K.post.mw || innerWidth, H = innerHeight, back = v3.z > 1;
    let nx = back ? -v3.x : v3.x, ny = back ? -v3.y : v3.y;
    const out = back || Math.abs(nx) > 0.92 || Math.abs(ny) > 0.86;
    if (out) { const m = Math.max(Math.abs(nx) / 0.92, Math.abs(ny) / 0.86, 1e-3); nx /= m; ny /= m; }
    const sx = (nx * 0.5 + 0.5) * W, sy = (-ny * 0.5 + 0.5) * H;
    const d = Math.hypot(T.x - cam.position.x, T.y - cam.position.y, T.z - cam.position.z);
    const k = clamp(S.t / S.need, 0, 1), locked = k >= 1 && !S.lost;
    const sz = out ? 44 : clamp(2200 / Math.max(1, d), 44, 140) * (locked ? 1 : 1.9 - 0.9 * k);
    el.className = "on " + (locked ? "locked" : "seek") + (S.lost ? " lost" : "") + (out ? " edge" : "");
    el.style.width = el.style.height = sz.toFixed(0) + "px";
    el.style.transform = `translate(${sx.toFixed(0)}px, ${sy.toFixed(0)}px) translate(-50%, -50%)`;
    // who, how far, and whose eyes it's through
    const lab = `${locked ? "LOCKED" : "LOCKING"} · ${T.name} · ${Math.round(Math.hypot(T.x - this.pilot.s.x, T.z - this.pilot.s.z))} M${S.borrowed ? " · VIA SPOTTER" : ""}`;
    if (el.lastChild.textContent !== lab) el.lastChild.textContent = lab;
  }
  drawTags() {
    const g = this.game, cam = this.K.cam.cam, W = this.K.post.mw || innerWidth, H = innerHeight, box = $("tags");
    const seen = new Set(), placed = [];
    const iAmCop = g.myTeam === "police", spec = this.spectating();
    const show = (key, name, team, x, y, z, o) => {
      const d = Math.hypot(x - cam.position.x, z - cam.position.z);
      const mate = !spec && ((team === "racer" && g.myTeam === "racer") || (team === "police" && iAmCop));
      const always = mate || (iAmCop && team === "racer");          // police always know where every getaway car is
      if (!always && d > (spec ? 260 : 180)) return;
      v3.set(x, y + 2.5, z).project(cam);
      const behind = v3.z > 1;
      let sx = (v3.x * 0.5 + 0.5) * W, sy = (-v3.y * 0.5 + 0.5) * H;
      if (behind) { sx = W - sx; sy = H - sy; }
      const on = !behind && sx > 0 && sx < W && sy > 0 && sy < H;
      if (!on) { if (!always) return; sx = clamp(sx, 50, W - 50); sy = behind ? H - 40 : clamp(sy, 222, H - 40); }     // (clear of the stars and the timer up top)
      // two cars close together: stack the tags instead of piling them up
      for (let k = 0; k < 6; k++) {
        const q = placed.find(q => Math.abs(q[0] - sx) < 86 && Math.abs(q[1] - sy) < 34);
        if (!q) break;
        sy = q[1] < 262 ? q[1] + 36 : q[1] - 36;            // (near the top of the screen, stack downwards)
      }
      placed.push([sx, sy]);
      seen.add(key);
      let el = this.tags.get(key);
      if (!el) { el = document.createElement("div"); el.innerHTML = "<b></b><em></em><span class='hp'><i></i></span>"; box.appendChild(el); this.tags.set(key, el); }
      el.className = "ntag " + team + (o.caught ? " caught" : "") + (o.tracked && iAmCop ? " tracked" : "") + (!on ? (sx > W / 2 ? " edge r" : " edge") : "");
      el.style.transform = `translate(${sx.toFixed(0)}px, ${sy.toFixed(0)}px) translate(-50%, -100%)`;
      const b = el.firstChild, em = el.children[1], hp = el.children[2];
      if (b.textContent !== name) b.textContent = name;
      const sub = o.caught ? "BUSTED" : !on || d > 60 ? Math.round(d) + " M" : "";
      if (em.textContent !== sub) em.textContent = sub;
      hp.style.display = team === "racer" && !o.caught ? "" : "none";
      if (team === "racer") hp.firstChild.style.width = Math.round(clamp(o.hp ?? 1, 0, 1) * 100) + "%";
    };
    for (const E of g.roster.values()) {
      if (E.id === this.myId) continue;
      if (E.team === "racer") {
        if (E.status === ST.OUT) continue;
        let s, tracked = false, hp = 1;
        if (E.bot) { const B = this.bots.find(b => b.E === E); if (B) { s = B.bot.car; tracked = B.eff.track > 0; hp = B.bot.hp / B.bot.maxHp; } else { const C = this.cars.get(E.nid); if (C) { s = C.s; tracked = C.tracked; hp = C.hp; } } }
        else { const C = this.cars.get(E.nid); if (C) { s = C.s; tracked = C.tracked; hp = C.hp; } }
        if (!s) continue;
        show("c" + E.nid, E.name, "racer", s.x, s.y || 0, s.z, { caught: E.status === ST.CAUGHT, tracked, hp });
      } else if (E.team === "police") {
        const u = this.puppets.get(E.nid);
        if (!u || u.gone || u.wreck) continue;
        if (u.stealth && !iAmCop) continue;
        show("u" + E.nid, E.name, "police", u.x, (u.y || 0) + (u.hgt || 1.6) - 1.2, u.z, {});
      }
    }
    for (const [k, el] of this.tags) if (!seen.has(k)) { el.remove(); this.tags.delete(k); }
  }

  /* ── a background tab keeps the game going ──────────────────────────── */
  syncTicker() {}
  startTicker() {
    try {
      const src = "let h=0;onmessage=e=>{clearInterval(h);if(e.data>0)h=setInterval(()=>postMessage(0),e.data)}";
      this.ticker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
      let last = performance.now();
      this.ticker.onmessage = () => {
        const t = performance.now(), dt = Math.min(0.1, (t - last) / 1000); last = t;
        if (document.hidden && this.game) this.K.frame(dt);
      };
      this.syncTicker = () => { last = performance.now(); const on = !!(document.hidden && this.role); if (on !== this.tickOn) { this.tickOn = on; this.ticker.postMessage(on ? 50 : 0); } };
      document.addEventListener("visibilitychange", this.syncTicker);
    } catch (e) { /* no workers: the game pauses with the tab */ }
  }
}
