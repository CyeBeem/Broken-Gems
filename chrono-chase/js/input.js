/* Keyboard and gamepad. Exposes analog-ish axes plus edge-triggered taps. */

const GAME_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "Space", "ShiftLeft", "ShiftRight", "KeyQ", "KeyE", "Escape", "KeyP", "KeyM", "Tab", "AltLeft", "AltRight"]);

export class Input {
  constructor() {
    this.down = new Set();
    this.tapped = new Set();
    this.steer = 0; this.throttle = 0; this.brake = 0;
    this.enabled = true;
    addEventListener("keydown", e => {
      if (GAME_KEYS.has(e.code) && !(e.target instanceof HTMLInputElement)) e.preventDefault();
      if (e.target instanceof HTMLInputElement) return;
      if (!this.down.has(e.code)) this.tapped.add(e.code);
      this.down.add(e.code);
    }, { passive: false });
    addEventListener("keyup", e => { this.down.delete(e.code); if (e.code.startsWith("Alt")) e.preventDefault(); });
    addEventListener("blur", () => this.down.clear());
    this.padPrev = {};
  }
  has(...codes) { return codes.some(c => this.down.has(c)); }
  tap(...codes) { return codes.some(c => this.tapped.has(c)); }

  /* Called once per frame before the game reads anything. */
  poll() {
    let steer = (this.has("KeyA", "ArrowLeft") ? 1 : 0) - (this.has("KeyD", "ArrowRight") ? 1 : 0);
    let thr = this.has("KeyW", "ArrowUp") ? 1 : 0;
    let brk = this.has("KeyS", "ArrowDown") ? 1 : 0;
    this.boost = this.has("ShiftLeft", "ShiftRight");
    this.rocket = this.has("Space");
    this.warp = this.tap("KeyQ");
    this.rewind = this.tap("KeyE");
    this.pause = this.tap("Escape", "KeyP");
    this.lastTaps = new Set(this.tapped);
    this.mute = this.tap("KeyM");
    this.back = this.has("AltLeft", "AltRight");

    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      if (!p || !p.connected) continue;
      const ax = p.axes[0] || 0;
      if (Math.abs(ax) > 0.15) steer = -ax;
      const rt = p.buttons[7] ? p.buttons[7].value : 0, lt = p.buttons[6] ? p.buttons[6].value : 0;
      if (rt > 0.05) thr = Math.max(thr, rt);
      if (lt > 0.05) brk = Math.max(brk, lt);
      const btn = i => p.buttons[i] && p.buttons[i].pressed;
      const edge = i => { const was = this.padPrev[i]; this.padPrev[i] = btn(i); return btn(i) && !was; };
      if (btn(0)) this.rocket = true;          // A
      if (btn(5) || btn(1)) this.boost = true; // RB / B
      if (edge(2)) this.warp = true;           // X
      if (edge(3)) this.rewind = true;         // Y
      if (edge(9)) this.pause = true;          // start
      break;
    }
    this.steer = steer; this.throttle = thr; this.brake = brk;
    this.tapped.clear();
  }
}
