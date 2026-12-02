/* Missions: two at a time. Each finished one pays energy (30-70 %, can
   overflow past full), heat, and score, then a new one rolls in. */

import { MISSIONS, SCORE, starHeat } from "./config.js";

export class Missions {
  constructor(game) { this.g = game; this.active = []; this.done = 0; this.recent = []; }
  reset() { this.active = []; this.done = 0; this.recent = []; this.fill(); }
  fill() {
    while (this.active.length < 2) {
      const stars = this.g.stars;
      const pool = MISSIONS.filter(m => (m.needsStars || 0) <= stars && !this.active.some(a => a.id === m.id) && !this.recent.includes(m.id));
      const m = pool[Math.floor(Math.random() * pool.length)] || MISSIONS[0];
      const n = m.target(stars);
      const reward = Math.round(m.reward[0] + Math.random() * (m.reward[1] - m.reward[0]));
      this.active.push({ id: m.id, n, have: 0, reward, text: m.text(n), born: performance.now(), flash: 0 });
      this.recent.push(m.id); if (this.recent.length > 4) this.recent.shift();
    }
  }
  /* Report progress. `set` replaces (for speed, which is a peak), else adds. */
  bump(id, amount = 1, set = false) {
    for (const m of this.active) {
      if (m.id !== id || m.complete) continue;
      const before = m.have;
      m.have = set ? Math.max(m.have, amount) : m.have + amount;
      if (m.have > before + 1e-6) m.idle = 0;
      if (m.have >= m.n) this.complete(m);
    }
  }
  /* A mission nobody has touched for 75 s gets swapped, so none can strand you. */
  tick(dt) {
    for (const m of this.active) {
      if (m.complete) continue;
      m.idle = (m.idle || 0) + dt;
      if (m.idle > 75) {
        this.active = this.active.filter(a => a !== m);
        this.fill();
        this.g.hud.missionsChanged();
        this.g.say("NEW MISSION", "trick");
        return;
      }
    }
  }
  complete(m) {
    m.complete = true; m.have = m.n;
    this.done++;
    const g = this.g;
    g.skills.addEnergy(m.reward);
    g.heal(m.reward);
    // a mission is worth most of the way to the next star
    g.addHeat((starHeat(g.stars + 1) - starHeat(g.stars)) * 0.65 + 15);
    g.addScore(SCORE.mission * (1 + g.stars * 0.05), "MISSION");
    g.say(`MISSION COMPLETE  +${m.reward}% ENERGY / HULL`, "good");
    g.audio.chime("mission");
    g.hud.missionDone(m);
    setTimeout(() => { this.active = this.active.filter(a => a !== m); this.fill(); g.hud.missionsChanged(); }, 1400);
  }
  save() { return { active: this.active.filter(m => !m.complete), done: this.done }; }
  load(d) { if (!d) return; this.active = d.active || []; this.done = d.done || 0; this.fill(); }
}
