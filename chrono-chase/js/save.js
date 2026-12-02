/* The run in progress lives in this browser's localStorage, so closing the
   tab mid-chase and coming back picks up where it stopped (after a
   three-second countdown). Nothing leaves the computer. */

const KEY = "cc.run.v1";

export const RunSave = {
  read() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) || "null");
      if (!d || d.v !== 1) return null;
      return d;
    } catch (e) { return null; }
  },
  write(d) { try { d.v = 1; d.at = Date.now(); localStorage.setItem(KEY, JSON.stringify(d)); } catch (e) {} },
  clear() { try { localStorage.removeItem(KEY); } catch (e) {} }
};

export const Prefs = {
  get(k, def) { try { const v = localStorage.getItem("cc." + k); return v === null ? def : JSON.parse(v); } catch (e) { return def; } },
  set(k, v) { try { localStorage.setItem("cc." + k, JSON.stringify(v)); } catch (e) {} }
};
