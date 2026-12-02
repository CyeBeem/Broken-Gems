/* Adaptive score. A darksynth loop written as a step sequencer, with
   layers that come in as the chase heats up:

     0    a cold pad and a slow pulse -- the empty city
     0.25 the bass line
     0.45 drums
     0.7  the lead and the arp on top

   While time is stopped everything ducks under a filter and slows. */

const BPM = 104;
const STEP = 60 / BPM / 4;                       // sixteenth notes
// D minor, eerie: i - VI - iv - V
const CHORDS = [[50, 53, 57], [46, 50, 53], [43, 46, 50], [45, 49, 52]];
const BASS = [38, 38, 50, 38, 38, 45, 38, 48, 34, 34, 46, 34, 34, 41, 34, 46, 31, 31, 43, 31, 31, 38, 31, 41, 33, 33, 45, 33, 33, 40, 37, 45];
const LEAD = [
  74, 0, 0, 72, 0, 0, 69, 0, 0, 0, 65, 0, 67, 0, 69, 0,
  70, 0, 0, 69, 0, 0, 65, 0, 0, 0, 62, 0, 0, 0, 0, 0,
  67, 0, 0, 65, 0, 0, 62, 0, 0, 0, 65, 0, 67, 0, 70, 0,
  69, 0, 0, 0, 73, 0, 0, 0, 76, 0, 0, 0, 0, 0, 0, 0
];
const mtof = m => 440 * Math.pow(2, (m - 69) / 12);

export class Music {
  constructor(audio) {
    this.a = audio;
    this.intensity = 0; this.target = 0;
    this.step = 0; this.next = 0; this.on = false;
    this.layers = [0, 0, 0, 0];
  }
  start() {
    const a = this.a; if (!a.ok || this.on) return;
    const c = this.c = a.ctx;
    this.bus = c.createGain(); this.bus.gain.value = 0;
    this.filt = c.createBiquadFilter(); this.filt.type = "lowpass"; this.filt.frequency.value = 18000; this.filt.Q.value = 0.7;
    this.bus.connect(this.filt).connect(a.musicBus);
    this.delay = c.createDelay(1); this.delay.delayTime.value = STEP * 3;
    const fb = c.createGain(); fb.gain.value = 0.32; const dl = c.createBiquadFilter(); dl.type = "lowpass"; dl.frequency.value = 2600;
    this.delay.connect(dl).connect(fb).connect(this.delay); dl.connect(this.bus);
    this.gains = [0, 1, 2, 3].map(() => { const g = c.createGain(); g.gain.value = 0; g.connect(this.bus); return g; });
    this.gains[0].connect(a.verbSend); this.gains[3].connect(this.delay);
    this.next = c.currentTime + 0.1;
    this.on = true;
    this.bus.gain.setTargetAtTime(1, c.currentTime, 1.5);
  }
  stop() { if (!this.on) return; this.bus.gain.setTargetAtTime(0, this.c.currentTime, 0.6); setTimeout(() => { this.on = false; }, 1500); }
  /* level 0..1, frozen while time is stopped, menu for the title screen */
  update(dt, level, frozen, menu) {
    if (!this.on) return;
    this.target = menu ? 0.12 : level;
    this.intensity += (this.target - this.intensity) * Math.min(1, dt * 0.6);
    const t = this.c.currentTime;
    const th = [0, 0.25, 0.45, 0.7];
    for (let k = 0; k < 4; k++) {
      const want = k === 0 ? 0.85 : Math.min(1, Math.max(0, (this.intensity - th[k]) / 0.12));
      this.gains[k].gain.setTargetAtTime(want * [0.35, 0.5, 0.55, 0.28][k], t, 0.5);
    }
    this.filt.frequency.setTargetAtTime(frozen ? 500 : menu ? 2400 : 18000, t, frozen ? 0.03 : 0.25);
    // schedule ahead
    while (this.next < t + 0.12) { this.play(this.step, this.next, frozen); this.next += STEP * (frozen ? 2 : 1); this.step++; }
  }
  play(s, at, frozen) {
    const bar = Math.floor(s / 16) % 4, k = s % 16, chord = CHORDS[bar];
    // pad: one long chord a bar
    if (k === 0) chord.forEach(n => this.pad(mtof(n), at, STEP * 16));
    // pulse on the eighths, under the pad
    if (k % 2 === 0) this.pluck(mtof(chord[0] + 12), at, 0.07, this.gains[0], 900);
    // bass: rolling sixteenths
    this.bass(mtof(BASS[(bar * 8 + Math.floor(k / 2)) % 32] - 12 + (k % 2 ? 12 : 0)), at);
    // drums
    if (k % 4 === 0) this.kick(at);
    if (k === 4 || k === 12) this.snare(at);
    if (k % 2 === 1 || this.intensity > 0.85) this.hat(at, k % 4 === 2 ? 0.05 : 0.03);
    // lead + arp
    const ln = LEAD[(bar * 16 + k) % 64];
    if (ln) this.lead(mtof(ln), at, STEP * 3);
    if (this.intensity > 0.8) this.pluck(mtof(chord[k % 3] + 24), at, 0.04, this.gains[3], 3500);
  }
  env(g, at, a, peak, d) { g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(peak, at + a); g.gain.exponentialRampToValueAtTime(0.0001, at + a + d); }
  pad(f, at, len) {
    const c = this.c, g = c.createGain(), lp = c.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.setValueAtTime(500, at); lp.frequency.linearRampToValueAtTime(1300, at + len * 0.5); lp.frequency.linearRampToValueAtTime(500, at + len);
    for (const det of [-7, 6]) { const o = c.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.value = det; o.connect(lp); o.start(at); o.stop(at + len + 0.1); }
    g.gain.setValueAtTime(0.0001, at); g.gain.linearRampToValueAtTime(0.06, at + 1.2); g.gain.setValueAtTime(0.06, at + len - 0.6); g.gain.linearRampToValueAtTime(0.0001, at + len + 0.05);
    lp.connect(g).connect(this.gains[0]);
  }
  pluck(f, at, peak, out, cut) {
    const c = this.c, o = c.createOscillator(), g = c.createGain(), lp = c.createBiquadFilter();
    o.type = "square"; o.frequency.value = f; lp.type = "lowpass"; lp.frequency.setValueAtTime(cut, at); lp.frequency.exponentialRampToValueAtTime(200, at + 0.18);
    this.env(g, at, 0.003, peak, 0.2);
    o.connect(lp).connect(g).connect(out); o.start(at); o.stop(at + 0.25);
  }
  bass(f, at) {
    const c = this.c, o = c.createOscillator(), o2 = c.createOscillator(), g = c.createGain(), lp = c.createBiquadFilter();
    o.type = "sawtooth"; o2.type = "square"; o.frequency.value = f; o2.frequency.value = f / 2;
    lp.type = "lowpass"; lp.Q.value = 6; lp.frequency.setValueAtTime(1400, at); lp.frequency.exponentialRampToValueAtTime(160, at + STEP * 0.9);
    this.env(g, at, 0.004, 0.22, STEP * 0.9);
    o.connect(lp); o2.connect(lp); lp.connect(g).connect(this.gains[1]);
    o.start(at); o2.start(at); o.stop(at + STEP + 0.05); o2.stop(at + STEP + 0.05);
  }
  kick(at) {
    const c = this.c, o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(140, at); o.frequency.exponentialRampToValueAtTime(42, at + 0.12);
    this.env(g, at, 0.002, 0.9, 0.32);
    o.connect(g).connect(this.gains[2]); o.start(at); o.stop(at + 0.4);
  }
  snare(at) {
    const c = this.c, n = this.a.noise(false), b = c.createBiquadFilter(), g = c.createGain();
    b.type = "bandpass"; b.frequency.value = 1900; b.Q.value = 0.7;
    this.env(g, at, 0.002, 0.45, 0.2);
    n.connect(b).connect(g).connect(this.gains[2]); g.connect(this.a.verbSend);
    n.start(at, Math.random()); n.stop(at + 0.25);
    const o = c.createOscillator(), og = c.createGain(); o.frequency.setValueAtTime(220, at); o.frequency.exponentialRampToValueAtTime(140, at + 0.08);
    this.env(og, at, 0.002, 0.25, 0.1); o.connect(og).connect(this.gains[2]); o.start(at); o.stop(at + 0.14);
  }
  hat(at, peak) {
    const c = this.c, n = this.a.noise(false), b = c.createBiquadFilter(), g = c.createGain();
    b.type = "highpass"; b.frequency.value = 7500;
    this.env(g, at, 0.001, peak * 3, 0.05);
    n.connect(b).connect(g).connect(this.gains[2]); n.start(at, Math.random()); n.stop(at + 0.08);
  }
  lead(f, at, len) {
    const c = this.c, o = c.createOscillator(), o2 = c.createOscillator(), g = c.createGain(), lp = c.createBiquadFilter();
    o.type = "sawtooth"; o2.type = "sawtooth"; o.frequency.value = f; o2.frequency.value = f; o2.detune.value = 12;
    const vib = c.createOscillator(), vg = c.createGain(); vib.frequency.value = 5.2; vg.gain.value = f * 0.006;
    vib.connect(vg); vg.connect(o.frequency); vg.connect(o2.frequency);
    lp.type = "lowpass"; lp.frequency.value = 2600; lp.Q.value = 2;
    g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.09, at + 0.02); g.gain.setValueAtTime(0.09, at + len * 0.7); g.gain.exponentialRampToValueAtTime(0.0001, at + len + 0.2);
    o.connect(lp); o2.connect(lp); lp.connect(g).connect(this.gains[3]);
    for (const x of [o, o2, vib]) { x.start(at); x.stop(at + len + 0.25); }
  }
}
