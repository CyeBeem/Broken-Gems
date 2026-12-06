/* The HUD. Flat, skewed panels in four corners that sit in a shallow 3D
   space and get thrown about by the car: they swing against turns, sink
   on landings, kick forward under boost. Everything is DOM, updated only
   when a value actually changes. */

import { TIERS, MAX_STARS, starHeat, SKILLS } from "./config.js";
import { Spring, clamp, fmtInt } from "./util.js";

const STAR_PATH = "M12 1.6l3.05 6.6 7.2.85-5.33 4.93 1.43 7.12L12 17.5l-6.35 3.6 1.43-7.12L1.75 9.05l7.2-.85z";
const $ = id => document.getElementById(id);

export function starSVG(cls = "") {
  return `<svg class="star ${cls}" viewBox="0 0 24 24"><path class="s-back" d="${STAR_PATH}"/><path class="s-fill" d="${STAR_PATH}"/></svg>`;
}
/* Tier of each of the five slots at `stars`. -1 = empty. */
export function slotTiers(stars) {
  const r = Math.floor(stars / 5), m = stars % 5, out = [];
  for (let i = 0; i < 5; i++) out.push(i < m ? r : r - 1);
  return out.map(t => Math.min(t, TIERS.length - 1));
}
export function paintStar(el, tier) {
  const f = el.querySelector(".s-fill");
  if (tier < 0) { el.classList.add("empty"); el.style.removeProperty("--glow"); f.style.fill = ""; f.style.stroke = ""; return; }
  const T = TIERS[tier];
  el.classList.remove("empty");
  f.style.fill = T.fill; f.style.stroke = T.edge;
  el.classList.toggle("glow", !!T.glow);
  el.classList.toggle("black", T.id === "black");
  if (T.glow) el.style.setProperty("--glow", T.glow); else el.style.removeProperty("--glow");
}

export class HUD {
  constructor(game) {
    this.g = game;
    this.root = $("hud");
    this.cache = {};
    this.sx = new Spring(0, 1.6); this.sy = new Spring(0, 1.4); this.rz = new Spring(0, 1.5); this.kick = new Spring(0, 2.2);
    // stars
    this.starEls = [];
    const row = $("stars");
    for (let i = 0; i < 5; i++) { row.insertAdjacentHTML("beforeend", starSVG()); this.starEls.push(row.lastElementChild); }
    // skill pips
    for (const k of ["warp", "rewind"]) {
      const p = $(k + "Pips");
      for (let i = 0; i < SKILLS.charges; i++) p.insertAdjacentHTML("beforeend", `<i><b></b></i>`);
    }
    this.calls = $("callouts");
    this.lastStars = -1;
  }

  set(id, v, prop = "textContent") {
    if (this.cache[id + prop] === v) return;
    this.cache[id + prop] = v;
    const el = $(id); if (el) el[prop] = v;
  }
  style(id, prop, v) {
    const key = id + "." + prop;
    if (this.cache[key] === v) return;
    this.cache[key] = v;
    $(id).style.setProperty(prop, v);
  }

  update(dt, s) {
    const g = this.g, car = g.car;
    // ── motion: the panels lag behind the car's own motion ──
    const speed = Math.hypot(car.vx, car.vz);
    const lat = clamp(car.yawRate * speed * 0.9, -40, 40);
    const x = this.sx.step(lat, dt), y = this.sy.step(clamp(car.onGround ? 0 : -car.vy * 0.8, -14, 14), dt);
    const rz = this.rz.step(clamp(-car.yawRate * 1.6, -3.5, 3.5), dt);
    const k = this.kick.step(g.skills.boost ? 1 : 0, dt);
    if (car.lastLand) { this.sy.vel += car.lastLand * 3; car.lastLand = 0; }
    this.root.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) rotate(${rz.toFixed(2)}deg) scale(${(1 + k * 0.025).toFixed(3)})`;

    // ── speed ──
    const kmh = Math.round(speed * 3.6);
    this.set("spd", String(kmh));
    this.style("spdBar", "--v", (Math.min(1, speed / 78)).toFixed(3));
    this.set("gear", g.audio.ok ? String(g.audio.gear) : "N");
    // ── hp ──
    this.style("hpBar", "--v", (clamp(g.hp / g.maxHp, 0, 1)).toFixed(3));
    $("hpBar").classList.toggle("low", g.hp < g.maxHp * 0.3);
    $("hpBar").classList.toggle("dead", g.stalled > 0);
    this.set("hullTxt", g.stalled > 0 ? "DEAD " + Math.ceil(g.stalled) : g.recovering ? (g.mp ? "LAST HULL" : "REPAIR") : "HULL");

    // ── energy: blue to 100, yellow overflow past it ──
    const e = g.skills.energy;
    this.style("enBlue", "--v", (Math.min(e, 100) / 100).toFixed(3));
    this.style("enGold", "--v", (Math.max(0, e - 100) / 100).toFixed(3));
    this.set("enNum", String(Math.min(100, Math.floor(e))));
    this.set("enOver", e > 100 ? "+" + Math.floor(e - 100) : "");
    $("energy").classList.toggle("over", e > 100);
    $("energy").classList.toggle("drain", g.skills.boost || g.skills.rocket);

    for (const kd of ["warp", "rewind"]) {
      const ch = g.skills[kd].charges, pips = $(kd + "Pips").children;
      for (let i = 0; i < pips.length; i++) {
        const v = ch[i];
        const key = kd + i;
        const val = v >= 1 ? "1" : v.toFixed(2);
        if (this.cache[key] !== val) { this.cache[key] = val; pips[i].className = v >= 1 ? "on" : ""; pips[i].firstChild.style.transform = `scaleY(${v})`; }
      }
      const can = g.skills.ready(kd) > 0 && e >= SKILLS.warpCost;
      $(kd + "Tile").classList.toggle("off", !can);
    }
    $("shiftTile").classList.toggle("on", g.skills.boost);
    $("shiftTile").classList.toggle("off", e < 3);
    $("spaceTile").classList.toggle("on", g.skills.rocket);
    $("spaceTile").classList.toggle("off", e < 2);

    // ── stars ──
    if (g.stars !== this.lastStars) {
      const tiers = slotTiers(g.stars);
      this.starEls.forEach((el, i) => paintStar(el, tiers[i]));
      const up = g.stars > this.lastStars && this.lastStars >= 0;
      if (up) {
        const k2 = (g.stars - 1) % 5;
        const el = this.starEls[k2];
        el.classList.remove("pop"); void el.offsetWidth; el.classList.add("pop");
        const tier = TIERS[Math.min(TIERS.length - 1, Math.floor((g.stars - 1) / 5))];
        if (g.stars % 5 === 1 && g.stars > 1) this.callout(`${tier.name.toUpperCase()} TIER`, "tier");
      }
      this.lastStars = g.stars;
      this.set("starN", g.stars >= MAX_STARS ? "MAX" : `${g.stars}`);
    }
    const lo = starHeat(g.stars), hi = starHeat(g.stars + 1);
    this.style("heatBar", "--v", (g.stars >= MAX_STARS ? 1 : clamp((g.heat - lo) / (hi - lo), 0, 1)).toFixed(3));
    $("wanted").classList.toggle("hot", g.copsNear > 0);
    this.set("wantedTxt", g.stars === 0 ? "CLEAN" : g.evade > 0.05 ? "EVADING" : g.copsNear > 0 ? "PURSUIT" : "SEARCHING");
    this.style("evadeBar", "--v", g.evade.toFixed(3));

    // ── score ──
    this.set("score", fmtInt(g.score));
    this.set("mult", "x" + g.mult.toFixed(1));
    const tsec = Math.floor(g.runTime);
    this.set("clock", `${Math.floor(tsec / 60)}:${String(tsec % 60).padStart(2, "0")}`);
    this.set("dist", (g.distance / 1000).toFixed(1) + " km");

    // ── busted ──
    this.style("busted", "--v", g.bust.toFixed(3));
    $("busted").classList.toggle("show", g.bust > 0.02);

    // ── missions ──
    const ms = g.missions.active;
    const box = $("missions");
    if (this.cache.mKey !== ms.map(m => m.id + m.text).join("|")) {
      this.cache.mKey = ms.map(m => m.id + m.text).join("|");
      box.innerHTML = ms.map((m, i) => `<div class="mission${m.complete ? " done" : ""}" data-i="${i}" style="--d:${i * 80}ms"><span class="m-txt">${m.text}</span><span class="m-cnt"></span><span class="m-rw">+${m.reward}%</span><i class="m-bar"></i></div>`).join("");
    }
    ms.forEach((m, i) => {
      const el = box.children[i]; if (!el) return;
      const frac = clamp(m.have / m.n, 0, 1);
      const cnt = m.id === "drift" ? `${Math.floor(m.have)}/${m.n}` : m.id === "air" ? `${m.have.toFixed(1)}/${m.n}` : m.id === "speed" ? `${Math.floor(m.have)}` : `${Math.floor(m.have)}/${m.n}`;
      const c = el.querySelector(".m-cnt"); if (c.textContent !== cnt) c.textContent = cnt;
      el.style.setProperty("--v", frac.toFixed(3));
    });
  }
  missionDone(m) {
    const i = this.g.missions.active.indexOf(m);
    const el = $("missions").children[i];
    if (el) el.classList.add("done");
  }
  missionsChanged() { this.cache.mKey = null; }

  /* Pop-up text in the middle of the screen. kind: good, warn, bad, trick, tier */
  callout(text, kind = "trick", sub = "") {
    const el = document.createElement("div");
    el.className = "call " + kind;
    el.innerHTML = `<span>${text}</span>${sub ? `<em>${sub}</em>` : ""}`;
    this.calls.prepend(el);
    while (this.calls.children.length > 4) this.calls.lastElementChild.remove();
    setTimeout(() => el.classList.add("out"), kind === "warn" ? 2200 : 1300);
    setTimeout(() => el.remove(), kind === "warn" ? 2700 : 1800);
  }
  show(on) { this.root.classList.toggle("hidden", !on); }
}
