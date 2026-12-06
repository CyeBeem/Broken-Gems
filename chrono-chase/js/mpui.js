/* Multiplayer screens: the hub, creating a game, the server browser, the
   join-code boxes, the lobby with its three team columns, the vehicle
   picker, the police HUD and the results. The session (mp.js) calls in. */

import { Lobbies } from "./net.js";
import { GROUPS, VEH, ABIL, CONTROLS, statsOf, GUN_HEAT } from "./pilot.js";
import { UNITS } from "./config.js";
import { Prefs } from "./save.js";
import { cleanName } from "./leaderboard.js";
import { fmtInt } from "./util.js";
import { DEFAULTS, MAX_BOTS, ST, esc } from "./mp.js";
import { SWATCHES, DEFAULT_PAINT, clash, hsl, toHSL, css } from "./paint.js";

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fmtT = s => { s = Math.max(0, Math.round(s || 0)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
const CLS = { car: "GROUND", moto: "BIKE", hover: "HOVER", air: "HELICOPTER", drone: "DRONE", jet: "JET", gunship: "GUNSHIP" };
const BOOST = { car: "BOOST", moto: "BOOST", hover: "BOOST", air: "DESCEND", drone: "DESCEND", jet: "SPEED UP", gunship: "FAST AIM" };
const FILTERS = { q: "", vis: "all", ai: "any", mode: "any", timer: "any", cops: "any", hideFull: false, notStarted: false };
const modeLabel = i => i.win === "lps" ? "LAST ONE STANDING" : "EVERYONE CAUGHT" + (i.rev ? " + REVIVES" : "");
const swatchName = c => (SWATCHES.find(s => s[0] === c) || [0, "CUSTOM"])[1];
const tone2l = t => 0.14 + t / 100 * 0.68, l2tone = l => Math.round(Math.max(0, Math.min(100, (l - 0.14) / 0.68 * 100)));
const seg = (k, opts, cur, ro) => `<div class="seg${ro ? " ro" : ""}" data-k="${k}">` +
  opts.map(([v, l]) => `<button type="button" data-v="${v}" class="${String(v) === String(cur) ? "on" : ""}"><b>${l}</b></button>`).join("") + "</div>";

export class MPUI {
  constructor(mp) {
    this.mp = mp; this.K = mp.K;
    this.f = Object.assign({}, FILTERS, Prefs.get("mpFilters", {}));
    this.lobbies = null;
    this.bind();
  }
  bind() {
    const K = this.K, mp = this.mp;
    const on = (id, fn) => $(id).addEventListener("click", e => { K.audio.start(); K.audio.ui("click"); fn(e); });
    // racer paint
    $("ppSw").innerHTML = SWATCHES.map(([c, n]) => `<button type="button" class="sw" data-c="${c}" style="--c:${css(c)}" title="${n}"></button>`).join("");
    $("ppSw").addEventListener("click", e => { const b = e.target.closest(".sw"); if (b) { K.audio.start(); this.pickPaint(+b.dataset.c, true); } });
    const slid = fin => {
      const c = hsl(+$("ppHue").value, 0.78, tone2l(+$("ppTone").value));
      clearTimeout(this.paintT);
      if (fin) this.pickPaint(c, true);
      else { this.paintPreview(c); this.paintT = setTimeout(() => this.pickPaint(c, false), 140); }
    };
    for (const id of ["ppHue", "ppTone"]) {
      $(id).addEventListener("input", () => { this.sliding = true; slid(false); });
      $(id).addEventListener("change", () => { this.sliding = false; slid(true); });
    }
    // hub
    on("btnMpJoin", () => { if (this.needName()) this.openBrowse(); });
    on("btnMpCreate", () => { if (this.needName()) this.openCreate(); });
    on("btnMpBack", () => K.toMenu());
    $("mpName").addEventListener("change", () => { const n = cleanName($("mpName").value); if (n.length >= 2) Prefs.set("name", n); });
    // create
    on("btnMcGo", () => this.create());
    on("btnMcBack", () => this.openHub());
    // browse
    on("btnQuick", () => this.quickJoin());
    on("btnJoinCode", async () => { const code = await this.codeModal(); if (code) this.joinWith({ code }, "PRIVATE LOBBY"); });
    on("btnMbRefresh", () => this.refresh());
    on("btnMbBack", () => this.openHub());
    $("qjFilter").checked = !!Prefs.get("mpQjFilter", false);
    $("qjFilter").addEventListener("change", e => Prefs.set("mpQjFilter", e.target.checked));
    $("mbList").addEventListener("click", async e => {
      const b = e.target.closest("[data-join]"); if (!b) return;
      K.audio.ui("click");
      const l = (this.lobbies || []).find(x => x.id === b.dataset.join); if (!l) return;
      if (l.pub) this.joinWith({ id: l.id }, l.name);
      else { const code = await this.codeModal(l.name); if (code) this.joinWith({ code }, l.name); }
    });
    // code boxes
    const boxes = [...$("codeBoxes").querySelectorAll("input")];
    const fill = (from, text) => { const t = text.replace(/[^A-Za-z0-9]/g, ""); for (let k = 0; k < t.length && from + k < 5; k++) boxes[from + k].value = t[k]; boxes[Math.min(4, from + t.length)].focus(); };
    boxes.forEach((b, k) => {
      b.addEventListener("input", () => {
        const v = b.value.replace(/[^A-Za-z0-9]/g, "");
        if (v.length > 1) { b.value = ""; fill(k, v); return; }
        b.value = v;
        if (v && k < 4) boxes[k + 1].focus();
        $("codeBoxes").classList.remove("bad");
      });
      b.addEventListener("keydown", e => {
        if (e.key === "Backspace" && !b.value && k > 0) { boxes[k - 1].value = ""; boxes[k - 1].focus(); e.preventDefault(); }
        else if (e.key === "ArrowLeft" && k > 0) boxes[k - 1].focus();
        else if (e.key === "ArrowRight" && k < 4) boxes[k + 1].focus();
        else if (e.key === "Enter") $("btnCodeGo").click();
        else if (e.key === "Escape") $("btnCodeCancel").click();
      });
      b.addEventListener("paste", e => { e.preventDefault(); fill(k, (e.clipboardData || window.clipboardData).getData("text") || ""); });
      b.addEventListener("focus", () => b.select());
    });
    on("btnCodeGo", () => {
      const code = boxes.map(b => b.value).join("");
      if (code.length < 5) { const c = $("codeBoxes"); c.classList.remove("bad"); void c.offsetWidth; c.classList.add("bad"); $("codeMsg").textContent = "THE CODE IS FIVE CHARACTERS"; K.audio.ui("denied"); return; }
      this.codeDone && this.codeDone(code);
    });
    on("btnCodeCancel", () => this.codeDone && this.codeDone(null));
    on("btnWaitCancel", () => { const f = this.waitCancel; this.hideWait(); f && f(); });
    // lobby
    on("btnLbStart", () => mp.startRound());
    on("btnLbLeave", () => mp.leave());
    $("lbShow").addEventListener("change", e => mp.setShowCode(e.target.checked));
    const teams = $("lbTeams");
    teams.addEventListener("click", e => {
      const x = e.target.closest(".x"), add = e.target.closest(".add-ai");
      if (!x && !add) return;
      K.audio.ui("click");
      if (add) { if (add.dataset.team === "police") mp.setAISquad(true); else mp.addBot(); return; }
      if (x.dataset.kick) mp.kick(x.dataset.kick);
      else if (x.dataset.squad) mp.setAISquad(false);
      else if (x.dataset.bot) mp.removeBot(x.dataset.bot);
    });
    teams.addEventListener("dragstart", e => {
      const c = e.target.closest(".pcard[draggable=true]"); if (!c) return;
      e.dataTransfer.setData("text/plain", c.dataset.id); e.dataTransfer.effectAllowed = "move";
      c.classList.add("dragging"); this.dragging = c.dataset.id;
    });
    teams.addEventListener("dragend", e => { const c = e.target.closest(".pcard"); if (c) c.classList.remove("dragging"); this.dragging = null; teams.querySelectorAll(".team").forEach(t => t.classList.remove("drop")); });
    teams.querySelectorAll(".team").forEach(t => {
      t.addEventListener("dragover", e => { if (!this.dragging) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; t.classList.add("drop"); });
      t.addEventListener("dragleave", e => { if (!t.contains(e.relatedTarget)) t.classList.remove("drop"); });
      t.addEventListener("drop", e => { e.preventDefault(); t.classList.remove("drop"); const id = e.dataTransfer.getData("text/plain") || this.dragging; if (id) { K.audio.ui("click"); mp.setTeam(id, t.dataset.team); } });
    });
    // vehicles
    on("btnSpawn", () => this.sel && mp.deploy(this.sel));
    addEventListener("keydown", e => { if (e.key === "Enter" && $("vehScreen").classList.contains("show") && !(e.target instanceof HTMLInputElement)) $("btnSpawn").click(); });
    // in-game menu and results
    on("btnMmResume", () => mp.toggleMenu());
    on("btnMmVehicle", () => { mp.toggleMenu(); mp.startReset(); });
    on("btnMmLeave", () => mp.leave());
    on("btnMrLobby", () => mp.offline ? mp.soloAgain() : mp.backToLobby());
    on("btnMrLeave", () => mp.leave());
  }

  /* ── hub ────────────────────────────────────────────────────────────── */
  openHub(msg) {
    this.closeAll();
    this.K.showScreen("mpScreen");
    $("mpName").value = Prefs.get("name", "");
    $("mpHubMsg").textContent = msg || (window.RTCPeerConnection ? "" : "THIS BROWSER CAN'T PLAY ONLINE (NO WEBRTC)");
    if (!$("mpName").value) setTimeout(() => $("mpName").focus(), 50);
  }
  needName() {
    const n = cleanName($("mpName").value);
    if (n.length < 2) { $("mpHubMsg").textContent = "TYPE YOUR NAME FIRST (2 OR MORE CHARACTERS)"; $("mpName").focus(); this.K.audio.ui("denied"); return false; }
    if (!window.RTCPeerConnection) { $("mpHubMsg").textContent = "THIS BROWSER CAN'T PLAY ONLINE (NO WEBRTC)"; return false; }
    Prefs.set("name", n); $("mpName").value = n;
    return true;
  }

  /* ── settings rows (create screen and lobby) ─────────────────────────── */
  settingsUI(el, S, editable, onChange, compact) {
    const ro = !editable;
    const row = (lab, ctl, cls = "") => `<div class="set-row ${cls}"><span class="lab">${lab}</span>${ctl}</div>`;
    el.innerHTML =
      row("VISIBILITY", `<label class="switch${ro ? " ro" : ""}"><input type="checkbox" data-k="pub" ${S.pub ? "" : "checked"} ${ro ? "disabled" : ""}><i></i><span>${S.pub ? "PUBLIC" : "PRIVATE"}</span></label>`) +
      row("WIN CONDITION", seg("win", [["lps", "LAST ONE STANDING"], ["all", "EVERYONE CAUGHT"]], S.win, ro)) +
      row("REVIVES", seg("revives", [["on", "ON"], ["off", "OFF"]], S.revives ? "on" : "off", ro), S.win === "all" ? "" : "hide") +
      row("ROUND TIMER", seg("timer", [[0, "OFF"], [5, "5"], [10, "10"], [15, "15"], [20, "20 MIN"]], S.timer, ro)) +
      row("COP VEHICLES", `<div class="vtog${ro ? " ro" : ""}${S.cops !== "unlock" ? " down" : ""}" data-k="cops">` +
        `<button type="button" data-v="unlock" class="${S.cops === "unlock" ? "on" : ""}"><b>UNLOCK WITH WANTED LEVEL</b></button>` +
        `<i class="vt" title="Switch"><b></b></i>` +
        `<button type="button" data-v="sandbox" class="${S.cops !== "unlock" ? "on" : ""}"><b>SANDBOX · ALL FROM THE START</b></button></div>`);
    el.classList.toggle("compact", !!compact);
    if (!editable) { el.onclick = null; el.onchange = null; return; }
    el.onclick = e => {
      const tog = e.target.closest(".vtog .vt, .vtog button");
      if (tog) {
        const v = tog.classList.contains("vt") ? (S.cops !== "unlock" ? "unlock" : "sandbox") : tog.dataset.v;
        if (S.cops === v || (!S.cops && v === "sandbox")) return;
        this.K.audio.ui("click");
        S.cops = v;
        this.settingsUI(el, S, editable, onChange, compact);
        onChange(S);
        return;
      }
      const b = e.target.closest(".seg button"); if (!b) return;
      const k = b.parentElement.dataset.k;
      let v = b.dataset.v;
      if (k === "timer") v = +v;
      if (k === "revives") v = v === "on";
      if (S[k] === v) return;
      this.K.audio.ui("click");
      S[k] = v;
      this.settingsUI(el, S, editable, onChange, compact);
      onChange(S);
    };
    el.onchange = e => {
      if (e.target.dataset.k !== "pub") return;
      S.pub = !e.target.checked;
      this.settingsUI(el, S, editable, onChange, compact);
      onChange(S);
    };
  }

  /* ── create ─────────────────────────────────────────────────────────── */
  openCreate() {
    // settings saved before sandbox became the default carry "unlock" only
    // because it was the old default: drop it
    const saved = Object.assign({}, Prefs.get("mpSettings", {}));
    if (saved.v !== 2) delete saved.cops;
    const S = this.createS = Object.assign({ ...DEFAULTS, pub: true }, saved, { v: 2 });
    $("mcName").value = Prefs.get("mpLobbyName", "") || this.mp.myName + "'S GAME";
    this.settingsUI($("mcSettings"), S, true, s => Prefs.set("mpSettings", s), false);
    $("mcMsg").textContent = "";
    this.K.showScreen("mpCreateScreen");
  }
  async create() {
    if (this.busy) return;
    const S = this.createS, name = $("mcName").value.trim().slice(0, 28) || this.mp.myName + "'S GAME";
    Prefs.set("mpLobbyName", name === this.mp.myName + "'S GAME" ? "" : name);
    this.busy = true; $("btnMcGo").disabled = true; $("mcMsg").textContent = "OPENING THE LOBBY";
    try { await this.mp.host(name, S.pub, S); $("mcMsg").textContent = ""; }
    catch (e) { $("mcMsg").textContent = "COULDN'T CREATE IT: " + String(e.message || e).toUpperCase(); this.mp.cleanup(); }
    finally { this.busy = false; $("btnMcGo").disabled = false; }
  }

  /* ── browse ─────────────────────────────────────────────────────────── */
  openBrowse() {
    this.closeAll();
    this.K.showScreen("mpBrowseScreen");
    this.renderFilters();
    this.lobbies = null; this.renderList();
    this.refresh();
    this.browseT = setInterval(() => { if ($("mpBrowseScreen").classList.contains("show")) this.refresh(); else clearInterval(this.browseT); }, 5000);
  }
  async refresh() {
    try { this.lobbies = await Lobbies.list(); this.listErr = null; }
    catch (e) { this.listErr = "COULDN'T REACH THE GAME LIST"; if (!this.lobbies) this.lobbies = []; }
    this.renderList();
  }
  renderFilters() {
    const f = this.f, el = $("mbFilters");
    const chk = (k, l) => `<label class="chk"><input type="checkbox" data-k="${k}" ${f[k] ? "checked" : ""}><i></i><span>${l}</span></label>`;
    el.innerHTML =
      `<div class="fl"><span class="lab">SEARCH</span><input type="text" data-k="q" maxlength="28" spellcheck="false" autocomplete="off" placeholder="lobby or host" value="${esc(f.q)}"></div>` +
      `<div class="fl"><span class="lab">VISIBILITY</span>${seg("vis", [["all", "ALL"], ["public", "PUBLIC"], ["private", "PRIVATE"]], f.vis)}</div>` +
      `<div class="fl"><span class="lab">AI COPS</span>${seg("ai", [["any", "ANY"], ["on", "ON"], ["off", "OFF"]], f.ai)}</div>` +
      `<div class="fl"><span class="lab">MODE</span>${seg("mode", [["any", "ANY"], ["lps", "LAST ONE"], ["all", "EVERYONE"]], f.mode)}</div>` +
      `<div class="fl"><span class="lab">TIMER</span>${seg("timer", [["any", "ANY"], ["on", "ON"], ["off", "OFF"]], f.timer)}</div>` +
      `<div class="fl"><span class="lab">COP VEHICLES</span>${seg("cops", [["any", "ANY"], ["unlock", "UNLOCK"], ["sandbox", "SANDBOX"]], f.cops || "any")}</div>` +
      `<div class="fl">${chk("hideFull", "HIDE FULL")}${chk("notStarted", "NOT STARTED")}</div>`;
    const save = () => { Prefs.set("mpFilters", this.f); this.renderList(); };
    el.onclick = e => {
      const b = e.target.closest(".seg button"); if (!b) return;
      this.K.audio.ui("click");
      this.f[b.parentElement.dataset.k] = b.dataset.v;
      b.parentElement.querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
      save();
    };
    el.oninput = e => { if (e.target.dataset.k === "q") { this.f.q = e.target.value; save(); } };
    el.onchange = e => { if (e.target.type === "checkbox") { this.f[e.target.dataset.k] = e.target.checked; save(); } };
  }
  passes(l) {
    const f = this.f, i = l.info || {};
    if (f.q && !((l.name || "") + " " + (i.host || "")).toLowerCase().includes(f.q.toLowerCase().trim())) return false;
    if (f.vis === "public" && !l.pub) return false;
    if (f.vis === "private" && l.pub) return false;
    if (f.ai === "on" && !i.ai) return false;
    if (f.ai === "off" && i.ai) return false;
    if (f.mode !== "any" && i.win !== f.mode) return false;
    if (f.timer === "on" && !i.timer) return false;
    if (f.timer === "off" && i.timer) return false;
    if (f.cops === "sandbox" && !i.sb) return false;
    if (f.cops === "unlock" && i.sb) return false;
    if (f.hideFull && (i.n || 0) >= (i.max || 8)) return false;
    if (f.notStarted && i.phase !== "lobby") return false;
    return true;
  }
  renderList() {
    const el = $("mbList");
    if (this.lobbies === null) { el.innerHTML = `<div class="lob-empty">LOOKING FOR GAMES</div>`; return; }
    const L = this.lobbies.filter(l => this.passes(l));
    if (!L.length) {
      el.innerHTML = `<div class="lob-empty">${this.listErr || (this.lobbies.length ? "NO GAMES MATCH YOUR FILTERS" : "NO GAMES RIGHT NOW · CREATE ONE, OR QUICK JOIN TO WAIT FOR ONE")}</div>`;
      return;
    }
    el.innerHTML = L.map(l => {
      const i = l.info || {}, full = (i.n || 0) >= (i.max || 8);
      const tags = [l.pub ? "" : `<span class="lock">PRIVATE</span>`, i.host ? "HOSTED BY " + esc(i.host) : "", i.phase === "game" ? `<span class="live">IN A ROUND</span>` : i.phase === "results" ? "RESULTS" : "", i.bots ? i.bots + " AI RACER" + (i.bots > 1 ? "S" : "") : "", i.sb ? "SANDBOX COPS" : ""].filter(Boolean).join(" · ");
      return `<div class="lob-row"><div class="ln"><b>${esc(l.name)}</b><em>${tags}</em></div>` +
        `<span>${i.n || 0} / ${i.max || 8}</span><span>${modeLabel(i)}</span><span>${i.ai ? "YES" : "NO"}</span><span>${i.timer ? i.timer + " MIN" : "OFF"}</span>` +
        `<button class="btn${full ? "" : " primary"}" data-join="${esc(l.id)}" ${full ? "disabled" : ""}><span>${full ? "FULL" : "JOIN"}</span></button></div>`;
    }).join("");
  }

  /* ── joining ────────────────────────────────────────────────────────── */
  async joinWith(q, label) {
    if (this.busy) return;
    this.busy = true;
    let cancelled = false;
    this.wait("JOINING", label || "", () => { cancelled = true; this.mp.cleanup(); });
    try {
      await this.mp.join(q, s => !cancelled && this.waitStatus(s));
      if (cancelled) this.mp.cleanup();
      else if (!this.mp.room) this.waitStatus("WAITING FOR THE LOBBY");
    } catch (e) {
      if (!cancelled) this.waitError("COULDN'T JOIN", e.message);
    } finally { this.busy = false; }
  }
  async quickJoin() {
    if (this.busy) return;
    this.busy = true;
    const useF = $("qjFilter").checked, t0 = Date.now(), tried = new Set();
    let stop = false;
    this.wait("FINDING A GAME", useF ? "MATCHING YOUR FILTERS" : "ANY PUBLIC GAME", () => { stop = true; this.mp.cleanup(); });
    const tick = setInterval(() => { $("waitT").textContent = fmtT((Date.now() - t0) / 1000); }, 500);
    try {
      while (!stop) {
        let list = [];
        try { list = await Lobbies.list(); } catch (e) {}
        const c = list.filter(l => l.pub && (l.info.n || 0) < (l.info.max || 8) && !tried.has(l.id) && (!useF || this.passes(l)))
          .sort((a, b) => (a.info.phase === "lobby" ? 0 : 1) - (b.info.phase === "lobby" ? 0 : 1) || (b.info.n || 0) - (a.info.n || 0));
        for (const l of c) {
          if (stop) break;
          $("waitInfo").textContent = "JOINING " + l.name;
          try {
            await this.mp.join({ id: l.id }, s => !stop && this.waitStatus(s));
            if (stop) { this.mp.cleanup(); return; }
            if (!this.mp.room) this.waitStatus("WAITING FOR THE LOBBY");
            return;
          } catch (e) { tried.add(l.id); }
        }
        if (stop) break;
        $("waitInfo").textContent = "IN THE QUEUE · WAITING FOR AN OPEN GAME";
        for (let k = 0; k < 6 && !stop; k++) await sleep(500);
        if (tried.size > 20) tried.clear();
      }
    } finally { clearInterval(tick); this.busy = false; }
  }
  codeModal(forName) {
    if (this.codeDone) this.codeDone(null);
    return new Promise(res => {
      const M = $("codeModal"), boxes = [...$("codeBoxes").querySelectorAll("input")];
      $("codeFor").textContent = forName ? "PRIVATE LOBBY: " + forName : "FIVE LETTERS OR NUMBERS · CAPITALS MATTER";
      $("codeMsg").textContent = "";
      $("codeBoxes").classList.remove("bad");
      boxes.forEach(b => b.value = "");
      M.classList.add("show");
      setTimeout(() => boxes[0].focus(), 40);
      this.codeDone = v => { M.classList.remove("show"); this.codeDone = null; res(v); };
    });
  }
  wait(title, info, onCancel) {
    $("waitTitle").textContent = title; $("waitInfo").textContent = info || ""; $("waitT").textContent = "";
    $("btnWaitCancel").querySelector("span").textContent = "CANCEL";
    $("waitModal").querySelector(".spin").style.display = "";
    this.waitCancel = onCancel;
    $("waitModal").classList.add("show");
  }
  waitStatus(s) { $("waitT").textContent = ""; $("waitInfo").textContent = s; }
  waitError(title, msg) {
    $("waitTitle").textContent = title; $("waitInfo").textContent = String(msg || "").toUpperCase(); $("waitT").textContent = "";
    $("waitModal").querySelector(".spin").style.display = "none";
    $("btnWaitCancel").querySelector("span").textContent = "OK";
    this.waitCancel = null;
  }
  hideWait() { $("waitModal").classList.remove("show"); this.waitCancel = null; }

  /* ── lobby ──────────────────────────────────────────────────────────── */
  openLobby() {
    this.closeAll();
    this.K.showScreen("mpLobbyScreen");
    this.renderLobby();
  }
  /* ── racer paint ────────────────────────────────────────────────────── */
  /* Try a colour: refused (with who has it) if it's too close to another racer's. */
  pickPaint(c, loud) {
    const hit = this.mp.choosePaint(c);
    if (hit) {
      // a refused swatch leaves your car as it was; a slider shows where it is
      const m = $("ppMsg"), msg = `${swatchName(c)} IS TOO CLOSE TO ${hit.n}'S`;
      if (loud && !this.sliding) { m.textContent = msg; m.classList.add("bad"); clearTimeout(this.msgT); this.msgT = setTimeout(() => this.renderPaint(), 2200); }
      else this.paintPreview(c, `TOO CLOSE TO ${hit.n}'S`);
      if (loud) { this.K.audio.ui("denied"); const r = $("lbPaint"); r.classList.remove("bad"); void r.offsetWidth; r.classList.add("bad"); }
      return;
    }
    if (loud) this.K.audio.ui("click");
    this.pending = c; this.pendingAt = performance.now();
    this.paintPreview(c);
  }
  paintPreview(c, err) {
    $("lbPaint").querySelector(".paint-car").style.color = css(c);
    $("ppName").textContent = swatchName(c);
    const m = $("ppMsg");
    if (err) { m.textContent = err; m.classList.add("bad"); }
    else {
      const taken = this.mp.racerPaints(this.mp.myId), hit = clash(c, taken);
      m.classList.toggle("bad", !!hit);
      m.textContent = hit ? `TOO CLOSE TO ${hit.n}'S` : this.paintNote || "";
    }
    $("ppTone").style.setProperty("--track", `linear-gradient(90deg, ${css(hsl(+$("ppHue").value, 0.78, tone2l(0)))}, ${css(hsl(+$("ppHue").value, 0.78, 0.48))}, ${css(hsl(+$("ppHue").value, 0.78, tone2l(100)))})`);
  }
  renderPaint() {
    const mp = this.mp, R = mp.room, me = R.players.find(p => p.id === mp.myId);
    if (!me) return;
    const want = me.want ?? DEFAULT_PAINT, has = me.paint ?? want;
    if (this.pending != null && (this.pending === want || performance.now() - this.pendingAt > 2000)) this.pending = null;
    const c = this.pending ?? (me.team === "racer" ? has : want);
    const taken = mp.racerPaints(mp.myId);
    $("ppSw").querySelectorAll(".sw").forEach(b => {
      const k = +b.dataset.c, hit = clash(k, taken);
      b.classList.toggle("on", k === c);
      b.classList.toggle("taken", !!hit);
      b.title = hit ? `${swatchName(k)} · TOO CLOSE TO ${hit.n}'S` : swatchName(k);
    });
    const ro = R.phase === "game";
    $("lbPaint").classList.toggle("ro", ro);
    this.paintNote = ro ? "LOCKED WHILE A ROUND IS ON"
      : me.team === "racer" && this.pending == null && has !== want ? "YOUR PICK IS TAKEN · YOU GET IT BACK IF IT FREES UP"
      : me.team !== "racer" ? "USED WHEN YOU'RE ON RACER" : "";
    if (!this.sliding) {
      const H = toHSL(c);
      if (H.s > 0.2) $("ppHue").value = Math.round(H.h);
      $("ppTone").value = l2tone(H.l);
      this.paintPreview(c);
    }
  }
  renderLobby() {
    const mp = this.mp, R = mp.room;
    if (!R) return;
    this.renderPaint();
    const lead = mp.role === "host", open = R.phase === "lobby";
    $("lbName").textContent = R.name;
    $("lbSub").textContent = `${R.pub ? "PUBLIC" : "PRIVATE"} · ${R.players.length} / ${R.max || 8} PLAYERS` + (R.phase === "game" ? " · ROUND IN PROGRESS" : R.phase === "results" ? " · RESULTS" : "");
    const code = R.showCode && R.code;
    $("lbCode").textContent = code || "• • • • •";
    $("lbCode").classList.toggle("hid", !code);
    $("lbShowWrap").hidden = !lead;
    $("lbShow").checked = !!R.showCode;
    if (!this.settingsHot) this.settingsUI($("lbSettings"), { ...R.settings, pub: R.pub }, lead && open, S => mp.setSettings(S), true);
    // the three columns
    const card = p => {
      const me = p.id === mp.myId, drag = lead && open;
      return `<div class="pcard${drag ? " drag" : ""}" draggable="${drag}" data-id="${esc(p.id)}">${p.team === "racer" ? `<span class="chip" style="--c:${css(p.paint ?? DEFAULT_PAINT)}"></span>` : ""}<span class="nm">${esc(p.name)}</span>` +
        (p.id === R.leader ? `<span class="tg lead">LEADER</span>` : "") + (me ? `<span class="tg you">YOU</span>` : "") +
        (p.ping && !me ? `<span class="ping">${p.ping} MS</span>` : "") +
        (lead && !me ? `<button class="x" data-kick="${esc(p.id)}" title="Kick">✕</button>` : "") + "</div>";
    };
    const cols = { racer: [], neutral: [], police: [] };
    for (const p of R.players) (cols[p.team] || cols.neutral).push(card(p));
    for (const b of R.bots) cols.racer.push(`<div class="pcard ai"><span class="chip" style="--c:${css(b.paint ?? DEFAULT_PAINT)}"></span><span class="nm">${esc(b.name)}</span><span class="tg">AI</span>${lead && open ? `<button class="x" data-bot="${esc(b.id)}" title="Remove">✕</button>` : ""}</div>`);
    const copsHuman = R.players.some(p => p.team === "police");
    if (R.aiSquad) cols.police.unshift(`<div class="pcard ai"><span class="nm">AI SQUAD</span><span class="tg">AI</span>${lead && open && copsHuman ? `<button class="x" data-squad="1" title="Remove the AI squad">✕</button>` : ""}</div>`);
    for (const t of ["racer", "neutral", "police"]) $("lbTeams").querySelector(`.team[data-team=${t}] .cards`).innerHTML = cols[t].join("");
    const addCop = $("lbTeams").querySelector(".add-ai[data-team=police]"), addRacer = $("lbTeams").querySelector(".add-ai[data-team=racer]");
    addCop.hidden = !(lead && open && !R.aiSquad);
    addRacer.hidden = !(lead && open && R.bots.length < MAX_BOTS);
    const racers = R.players.filter(p => p.team === "racer").length + R.bots.length;
    const start = $("btnLbStart");
    start.hidden = !lead;
    start.disabled = !open || !racers;
    $("lbHint").textContent = lead
      ? (!open ? "ROUND IN PROGRESS" : !racers ? "PUT SOMEONE ON RACER (OR ADD AN AI RACER) TO START" : "DRAG PLAYERS BETWEEN TEAMS · ✕ REMOVES")
      : (R.phase === "game" ? "ROUND IN PROGRESS · YOU'RE IN THE NEXT ONE" : "THE LEADER PICKS TEAMS AND STARTS THE ROUND");
  }
  toast(t) {
    if (this.mp.game) { this.mp.showFeed(esc(t)); return; }
    const h = $("lbHint"); if (!h) return;
    h.textContent = t;
    clearTimeout(this.toastT);
    this.toastT = setTimeout(() => this.renderLobby(), 2500);
  }

  /* ── vehicle picker ─────────────────────────────────────────────────── */
  openVeh(type) {
    if (!this.vehBuilt) {
      this.vehBuilt = true;
      $("vehGroups").innerHTML = GROUPS.map(([g, list]) => `<div class="vgroup"><h4>${g}</h4><div class="vgrid">` +
        list.map(t => `<button class="vcard" data-t="${t}"><b>${esc(UNITS[t].name)}</b><em>${CLS[VEH[t].cls]}</em><i class="lk"></i></button>`).join("") + "</div></div>").join("");
      $("vehGroups").addEventListener("click", e => { const b = e.target.closest(".vcard"); if (b) { this.K.audio.ui("click"); this.select(b.dataset.t); } });
    }
    const g = this.mp.game;
    this.lockKey = null; this.updateLocks();
    $("vehNote").textContent = g && g.t < g.head ? "THE RACERS GET A HEAD START · PICK YOUR RIDE" : "R RESETS YOU · YOU CAN PICK AGAIN AFTER";
    this.K.showScreen("vehScreen");
    this.select(VEH[type] ? type : "cruiser");
  }
  select(t) {
    this.sel = t;
    document.querySelectorAll("#vehGroups .vcard").forEach(b => b.classList.toggle("on", b.dataset.t === t));
    const v = VEH[t], st = statsOf(t), q = ABIL[v.q], e = ABIL[v.e];
    $("viName").textContent = UNITS[t].name;
    $("viBlurb").textContent = v.blurb;
    const bar = (l, x) => `<span>${l}</span><i class="bar" style="--v:${x.toFixed(3)}"><b></b></i>`;
    $("viStats").innerHTML = bar("SPEED", st.speed) + bar("ARMOUR", st.armour) + bar("HANDLING", st.handling) + bar("WEIGHT", st.weight);
    $("viAbil").innerHTML = [["Q", q], ["E", e]].map(([k, A]) => `<div><kbd>${k}</kbd><span><b>${A.name}</b><em>${A.desc}</em></span></div>`).join("");
    $("viCtl").textContent = CONTROLS[v.cls] + (v.cls === "gunship" ? "" : "  ·  MOUSE LOOK") + "  ·  CLICK / RIGHT-CLICK FIRE Q / E  ·  R RESET";
    this.lastSub = null;
    this.mp.previewType(t);
  }
  /* Unlock-with-wanted-level: grey out what the stars haven't earned yet. */
  updateLocks() {
    const mp = this.mp, g = mp.game; if (!g) return false;
    const sandbox = g.settings.cops !== "unlock", key = sandbox ? "sb" : "u" + mp.G.stars;
    if (key === this.lockKey) return false;
    this.lockKey = key;
    document.querySelectorAll("#vehGroups .vcard").forEach(b => {
      const t = b.dataset.t, ok = mp.copUnlocked(t);
      b.classList.toggle("locked", !ok);
      b.querySelector(".lk").textContent = ok ? "" : "★ " + UNITS[t].unlock;
    });
    $("vehStars").textContent = sandbox ? "SANDBOX · EVERYTHING UNLOCKED" : `WANTED LEVEL ★ ${mp.G.stars} · MORE UNLOCK AS IT RISES`;
    return true;
  }
  vehTick(g) {
    const changed = this.updateLocks();
    const G = this.mp.G, left = g.head - g.t, locked = this.sel && !this.mp.copUnlocked(this.sel);
    const sub = locked ? "UNLOCKS AT ★ " + UNITS[this.sel].unlock : G.mode === "count" ? "AFTER THE COUNTDOWN" : left > 0 ? "HEAD START · " + Math.ceil(left) : "INTO THE CHASE";
    if (sub !== this.lastSub || changed) { this.lastSub = sub; $("spawnSub").textContent = sub; $("btnSpawn").disabled = G.mode !== "play" || left > 0 || locked; }
  }
  vehMsg(t) { $("spawnSub").textContent = t; this.lastSub = t; }
  closeVeh() { if ($("vehScreen").classList.contains("show")) this.K.showScreen(null); }

  /* ── police HUD ─────────────────────────────────────────────────────── */
  copTiles(pl) {
    $("cqName").textContent = ABIL[pl.v.q].name;
    $("ceName").textContent = ABIL[pl.v.e].name;
    $("cxTile").hidden = !pl.v.x; if (pl.v.x) $("cxName").textContent = ABIL[pl.v.x].name;
    $("cbName").textContent = BOOST[pl.cls];
    this.hud = {};
  }
  copHud(pl) {
    const H = this.hud || (this.hud = {});
    const set = (k, v, fn) => { if (H[k] !== v) { H[k] = v; fn(v); } };
    for (const k of pl.v.x ? ["q", "e", "x"] : ["q", "e"]) {
      const A = ABIL[pl.v[k]], tile = $(k === "q" ? "cqTile" : k === "e" ? "ceTile" : "cxTile");
      const G = pl.gunOn && pl.gunOn.k === k ? pl.gunOn : null;
      const fill = G ? 1 - (G.t || 0) / GUN_HEAT : A.hold ? 1 - pl.heat : A.cd ? 1 - Math.min(1, pl.cd[k] / (pl.cd[k] > A.cd ? 7 : A.cd)) : 1;
      set(k + "v", fill.toFixed(2), v => tile.querySelector(".bar").style.setProperty("--v", v));
      const onNow = (A.hold && this.K.input.has("KeyQ") && !pl.over) || (pl.v[k] === "deploy" && pl.deployed) || (pl.v[k] === "searchlight" && pl.searchOn) || (pl.gunOn && pl.gunOn.k === k) || (pl.fx[pl.v[k]] > 0);
      set(k + "on", !!onNow, v => tile.classList.toggle("on", v));
      set(k + "w", pl.cd[k] > 0 || !!(A.hold && pl.over), v => tile.classList.toggle("wait", v));
    }
    const boostBar = pl.cls === "car" || pl.cls === "moto" || pl.cls === "hover" ? pl.energy / 100 : 1;
    set("b", boostBar.toFixed(2), v => $("cbBar").style.setProperty("--v", v));
    set("bon", !!pl.boosting, v => $("cbTile").classList.toggle("on", v));
    const L = pl.lock, needs = ABIL[pl.v.q].range || ABIL[pl.v.e].range, S = pl.seek;
    const dist = T => Math.round(Math.hypot(T.x - pl.s.x, T.z - pl.s.z)) + " M";
    let txt = L ? `TARGET <b>${esc(L.name)}</b> ${dist(L)}` : needs ? "NO TARGET IN RANGE" : "";
    if (pl.lockNeed) {
      const T = S && pl.M.racerByNid(S.nid);
      txt = !S || !T ? (L ? `<b>${esc(L.name)}</b> NOT IN SIGHT` : "NO TARGET IN RANGE")
        : S.t >= S.need && !S.lost ? `LOCKED ON <b>${esc(T.name)}</b> ${dist(T)}${S.borrowed ? " · VIA ANOTHER COP" : ""}` : `LOCKING <b>${esc(T.name)}</b> ${Math.round(Math.min(1, S.t / S.need) * 100)}%`;
    }
    if (pl.pullUp) txt = "<b>PULL UP</b> · " + txt;
    set("lock", txt, v => { $("copLock").innerHTML = v; });
  }
  copDeny(k, why) {
    const tile = $(k === "q" ? "cqTile" : k === "e" ? "ceTile" : "cxTile");
    tile.classList.remove("deny"); void tile.offsetWidth; tile.classList.add("deny");
    this.K.audio.ui("denied");
    if (why) this.mp.G.hud.callout(why, "bad");
  }
  copFired(k) {
    const tile = $(k === "q" ? "cqTile" : k === "e" ? "ceTile" : "cxTile");
    tile.classList.remove("fire"); void tile.offsetWidth; tile.classList.add("fire");
  }

  /* ── results ────────────────────────────────────────────────────────── */
  showResults(res, myTeam, meStatus) {
    this.closeAll();
    this.resultsOpen = true;
    const me = this.mp.myId;
    let won, title;
    if (myTeam === "racer") {
      won = res.lps ? res.winner === me : res.win === "racer";
      title = res.lps ? (won ? "LAST ONE STANDING" : "BUSTED") : won ? (meStatus === ST.FREE ? "YOU GOT AWAY" : "THE CREW GOT AWAY") : "BUSTED";
    } else if (myTeam === "police") {
      won = res.win === "police";
      title = won ? "ALL CAUGHT" : res.lps && res.winner ? "ONE STOOD" : "THEY GOT AWAY";
    } else { won = true; title = res.win === "racer" ? "RACERS WIN" : "POLICE WIN"; }
    $("mrTitle").textContent = title;
    $("mrTitle").className = won ? "win" : "lose";
    $("mrWhy").textContent = res.why || "";
    const order = { racer: 0, police: 1, neutral: 2 };
    const rows = res.rows.slice().sort((a, b) => order[a.team] - order[b.team] || (a.team === "racer" ? (a.status === ST.FREE ? 0 : 1) - (b.status === ST.FREE ? 0 : 1) || b.score - a.score : b.arrests - a.arrests));
    $("mrTable").innerHTML = `<div class="mr-row head"><span>NAME</span><span>TEAM</span><span>RESULT</span><span>SCORE</span></div>` + rows.map(r => {
      let result, good = false;
      if (r.team === "racer") {
        if (r.left) result = "LEFT";
        else if (r.status === ST.FREE) { result = res.lps && res.winner === r.id ? "LAST ONE STANDING" : "GOT AWAY"; good = true; }
        else result = "BUSTED " + fmtT(r.caughtAt);
      } else if (r.team === "police") { result = r.arrests + " ARREST" + (r.arrests === 1 ? "" : "S"); good = r.arrests > 0; }
      else result = "WATCHED";
      return `<div class="mr-row${r.id === me ? " me" : ""}"><b>${esc(r.name)}${r.bot ? " · AI" : ""}</b><span class="${r.team}">${r.team.toUpperCase()}</span>` +
        `<span class="${good ? "won" : ""}">${result}</span><span>${r.team === "racer" ? fmtInt(r.score) : r.team === "police" ? fmtInt(r.arrests * 1000) : "—"}</span></div>`;
    }).join("");
    this.K.showScreen("mpResults");
    this.K.audio.chime(won ? "mission" : "other");
    // solo: no lobby to go back to
    const solo = !!this.mp.offline;
    $("btnMrLobby").querySelector("span").textContent = solo ? "PLAY AGAIN" : "BACK TO LOBBY";
    $("btnMrLeave").querySelector("span").textContent = solo ? "MENU" : "LEAVE";
    if (solo) { clearInterval(this.resT); $("mrBack").textContent = ""; return; }
    let t = 20;
    const tick = () => { $("mrBack").textContent = t > 0 ? `BACK TO THE LOBBY IN ${t}` : "BACK TO THE LOBBY"; };
    tick();
    clearInterval(this.resT);
    this.resT = setInterval(() => { t--; tick(); if (t <= 0) clearInterval(this.resT); }, 1000);
  }

  closeAll() {
    clearInterval(this.browseT); clearInterval(this.resT);
    this.resultsOpen = false;
    if (this.codeDone) this.codeDone(null);
    this.hideWait();
    $("codeModal").classList.remove("show");
  }
}
