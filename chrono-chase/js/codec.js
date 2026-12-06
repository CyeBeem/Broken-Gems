/* Snapshot packing. Every vehicle in a multiplayer round goes down the wire
   as one fixed 40-byte record, twenty times a second:

    0 u8  kind     0 = getaway car, 1 = police unit
    1 u8  type     unit type index (police) / paint index (car)
    2 u16 nid      network id
    4 f32 x        8 f32 z
   12 i16 y*50    14 i16 yaw     16-20 i16 vx vy vz *100   22 i16 yawRate*1000
   24 i8  steer   25 i8 tiltX*40 26 i8 tiltZ*40
   27 u8  flags   28 u8 flags2   29 u8 hp 0..255
   30 i16 a1      32 i16 a2      34 i16 a3   (meaning depends on kind)
   36 u8  status  37 u8 extra    38 u16 owner slot

   A packet: u8 1, u8 stars, u16 count, f32 sender clock, then records. */

import { UNITS } from "./config.js";

export const REC = 40, HEAD = 8;
export const TYPES = Object.keys(UNITS);
export const TYPE_INDEX = Object.fromEntries(TYPES.map((t, i) => [t, i]));

/* flags */
export const F = { WRECK: 1, LIGHTS: 2, PARKED: 4, BOOST: 8, ROCKET: 16, CRASHED: 32, BRACE: 64, STEALTH: 128 };
/* flags2 */
export const F2 = { AIR: 1, LUNGE: 2, SHOVED: 4, SPOT: 8, RAM: 16, HOVER: 32, GOAL_BLOCK: 64, GOAL_PIN: 128 };   // goal spin = both bits

const ANG = 32767 / Math.PI;
const i16 = v => Math.max(-32767, Math.min(32767, Math.round(v)));
const i8 = v => Math.max(-127, Math.min(127, Math.round(v)));

export function packet(list, stars, clock) {
  const buf = new ArrayBuffer(HEAD + list.length * REC), d = new DataView(buf);
  d.setUint8(0, 1); d.setUint8(1, Math.min(255, stars | 0)); d.setUint16(2, list.length); d.setFloat32(4, clock);
  list.forEach((r, k) => write(d, HEAD + k * REC, r));
  return buf;
}
function write(d, o, r) {
  d.setUint8(o, r.kind); d.setUint8(o + 1, r.type | 0); d.setUint16(o + 2, r.nid);
  d.setFloat32(o + 4, r.x); d.setFloat32(o + 8, r.z);
  d.setInt16(o + 12, i16((r.y || 0) * 50)); d.setInt16(o + 14, i16(wrap(r.yaw || 0) * ANG));
  d.setInt16(o + 16, i16((r.vx || 0) * 100)); d.setInt16(o + 18, i16((r.vy || 0) * 100)); d.setInt16(o + 20, i16((r.vz || 0) * 100));
  d.setInt16(o + 22, i16((r.yawRate || 0) * 1000));
  d.setInt8(o + 24, i8((r.steer || 0) * 127)); d.setInt8(o + 25, i8((r.tx || 0) * 40)); d.setInt8(o + 26, i8((r.tz || 0) * 40));
  d.setUint8(o + 27, r.flags || 0); d.setUint8(o + 28, r.flags2 || 0);
  d.setUint8(o + 29, Math.max(0, Math.min(255, Math.round((r.hp ?? 1) * 255))));
  d.setInt16(o + 30, i16(r.a1 || 0)); d.setInt16(o + 32, i16(r.a2 || 0)); d.setInt16(o + 34, i16(r.a3 || 0));
  d.setUint8(o + 36, r.status || 0); d.setUint8(o + 37, r.extra || 0); d.setUint16(o + 38, r.owner || 0);
}
export function unpack(buf) {
  const d = new DataView(buf);
  if (d.byteLength < HEAD || d.getUint8(0) !== 1) return null;
  const n = d.getUint16(2), out = [];
  for (let k = 0; k < n; k++) {
    const o = HEAD + k * REC;
    if (o + REC > d.byteLength) break;
    out.push({
      kind: d.getUint8(o), type: d.getUint8(o + 1), nid: d.getUint16(o + 2),
      x: d.getFloat32(o + 4), z: d.getFloat32(o + 8), y: d.getInt16(o + 12) / 50, yaw: d.getInt16(o + 14) / ANG,
      vx: d.getInt16(o + 16) / 100, vy: d.getInt16(o + 18) / 100, vz: d.getInt16(o + 20) / 100, yawRate: d.getInt16(o + 22) / 1000,
      steer: d.getInt8(o + 24) / 127, tx: d.getInt8(o + 25) / 40, tz: d.getInt8(o + 26) / 40,
      flags: d.getUint8(o + 27), flags2: d.getUint8(o + 28), hp: d.getUint8(o + 29) / 255,
      a1: d.getInt16(o + 30), a2: d.getInt16(o + 32), a3: d.getInt16(o + 34),
      status: d.getUint8(o + 36), extra: d.getUint8(o + 37), owner: d.getUint16(o + 38)
    });
  }
  return { stars: d.getUint8(1), clock: d.getFloat32(4), list: out };
}
function wrap(a) { a = (a + Math.PI) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a - Math.PI; }
export const angPack = a => wrap(a) * ANG, angUnpack = v => v / ANG;
