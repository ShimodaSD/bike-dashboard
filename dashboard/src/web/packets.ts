// Bluetooth packets for the website build, ported from the logger (keep them in step):
//   logger/thinkrider_logger.py  decoders: FTMS Indoor Bike Data, Cycling Power, CSC, Heart Rate
//   logger/trainer_control.py    FTMS control point commands and answers
//   logger/fec.py                Tacx ANT+ FE-C pages over Bluetooth
// Pure functions on bytes, tested in test/unit/web-packets.test.ts.

export const uuid16 = (x: number) => `0000${x.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;
const tacx = (x: number) => `6e40${x.toString(16).padStart(4, '0')}-b5a3-f393-e0a9-e50e24dcca9e`;

export const UUID = {
  ftms: uuid16(0x1826), cps: uuid16(0x1818), csc: uuid16(0x1816), hrs: uuid16(0x180d), info: uuid16(0x180a),
  bikeData: uuid16(0x2ad2), trainingStatus: uuid16(0x2ad3), feature: uuid16(0x2acc), powerRange: uuid16(0x2ad8),
  controlPoint: uuid16(0x2ad9), machineStatus: uuid16(0x2ada),
  powerMeasurement: uuid16(0x2a63), cscMeasurement: uuid16(0x2a5b), hrMeasurement: uuid16(0x2a37),
  fecService: tacx(0xfec1), fecNotify: tacx(0xfec2), fecWrite: tacx(0xfec3),
};

/** The riding numbers a packet can carry (the keys the engine reads). */
export interface Reading { power_w?: number; cadence_rpm?: number; speed_kmh?: number; heart_rate_bpm?: number }

const view = (b: ArrayBuffer | ArrayBufferView) =>
  b instanceof DataView ? b : ArrayBuffer.isView(b) ? new DataView(b.buffer, b.byteOffset, b.byteLength) : new DataView(b);
const bytes = (b: ArrayBuffer | ArrayBufferView) => {
  const v = view(b);
  return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
};

class Reader {
  i = 0;
  constructor(private d: DataView) {}
  private need(n: number) { if (this.i + n > this.d.byteLength) throw new RangeError('packet too short'); }
  u8() { this.need(1); return this.d.getUint8(this.i++); }
  u16() { this.need(2); const v = this.d.getUint16(this.i, true); this.i += 2; return v; }
  s16() { this.need(2); const v = this.d.getInt16(this.i, true); this.i += 2; return v; }
  u24() { this.need(3); const v = this.d.getUint16(this.i, true) | (this.d.getUint8(this.i + 2) << 16); this.i += 3; return v; }
  u32() { this.need(4); const v = this.d.getUint32(this.i, true); this.i += 4; return v; }
}

// ------------------------------------------------------------------ trainer / sensor -> browser

/** FTMS Indoor Bike Data (0x2AD2). Only the fields the dashboard uses are kept. */
export function decodeIndoorBikeData(data: ArrayBuffer | ArrayBufferView): Reading {
  const r = new Reader(view(data)), f = r.u16(), out: Reading = {};
  if (!(f & 0x0001)) out.speed_kmh = r.u16() / 100;    // bit 0 "More Data": 0 means speed present
  if (f & 0x0002) r.u16();                              // average speed
  if (f & 0x0004) out.cadence_rpm = r.u16() / 2;
  if (f & 0x0008) r.u16();                              // average cadence
  if (f & 0x0010) r.u24();                              // total distance
  if (f & 0x0020) r.s16();                              // resistance level
  if (f & 0x0040) out.power_w = r.s16();
  if (f & 0x0080) r.s16();                              // average power
  if (f & 0x0100) { r.u16(); r.u16(); r.u8(); }         // energy
  if (f & 0x0200) out.heart_rate_bpm = r.u8();
  return out;
}

/** rpm from cumulative revolutions and event time (Cycling Power / CSC). */
export class CadenceCalc {
  private prev: [number, number] | null = null;
  constructor(private res: number, private revMax: number) {}
  reset() { this.prev = null; }
  update(revs: number, evt: number): number | null {
    let rpm: number | null = null;
    if (this.prev) {
      const dr = (((revs - this.prev[0]) % this.revMax) + this.revMax) % this.revMax;
      const de = (((evt - this.prev[1]) % 65536) + 65536) % 65536;
      if (de > 0) rpm = (dr / (de / this.res)) * 60;   // de 0: no new event, keep the last value upstream
    }
    this.prev = [revs, evt];
    return rpm;
  }
}

/** Cycling Power Measurement (0x2A63): power, and cadence from the crank revolutions. */
export function decodeCyclingPower(data: ArrayBuffer | ArrayBufferView, crank: CadenceCalc): Reading {
  const r = new Reader(view(data)), f = r.u16(), out: Reading = { power_w: r.s16() };
  if (f & 0x0001) r.u8();
  if (f & 0x0004) r.u16();
  if (f & 0x0010) { r.u32(); r.u16(); }                 // wheel revolutions
  if (f & 0x0020) {
    const rpm = crank.update(r.u16(), r.u16());
    if (rpm != null) out.cadence_rpm = Math.round(rpm * 10) / 10;
  }
  return out;
}

/** CSC Measurement (0x2A5B): cadence from the crank revolutions. */
export function decodeCsc(data: ArrayBuffer | ArrayBufferView, crank: CadenceCalc): Reading {
  const r = new Reader(view(data)), f = r.u8(), out: Reading = {};
  if (f & 0x01) { r.u32(); r.u16(); }
  if (f & 0x02) {
    const rpm = crank.update(r.u16(), r.u16());
    if (rpm != null) out.cadence_rpm = Math.round(rpm * 10) / 10;
  }
  return out;
}

/** Heart Rate Measurement (0x2A37). */
export function decodeHr(data: ArrayBuffer | ArrayBufferView): Reading {
  const r = new Reader(view(data)), f = r.u8();
  return { heart_rate_bpm: f & 1 ? r.u16() : r.u8() };
}

// ------------------------------------------------------------------ FTMS control (trainer_control.py)

export const OP = { requestControl: 0x00, reset: 0x01, targetPower: 0x05, start: 0x07, simulation: 0x11, response: 0x80 };
export const RESULTS: Record<number, string> = { 1: 'success', 2: 'not supported', 3: 'invalid value', 4: 'failed', 5: 'control not permitted' };

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export const pyRound = (v: number) => {                       // Python's round(): halves go to the even number
  const f = Math.floor(v), d = v - f;
  return d > 0.5 || (d === 0.5 && f % 2 !== 0) ? f + 1 : d === 0.5 ? f : Math.round(v);
};

/** Set Indoor Bike Simulation Parameters: wind (0.001 m/s), grade (0.01 %), crr (0.0001), cw (0.01 kg/m). */
export function cmdSimulation(gradePct: number, crr = 0.004, cw = 0.51, windMs = 0): Uint8Array {
  const b = new DataView(new ArrayBuffer(7));
  b.setUint8(0, OP.simulation);
  b.setInt16(1, pyRound(windMs * 1000), true);
  b.setInt16(3, pyRound(gradePct * 100), true);
  b.setUint8(5, clamp(pyRound(crr * 10000), 0, 255));
  b.setUint8(6, clamp(pyRound(cw * 100), 0, 255));
  return new Uint8Array(b.buffer);
}

export function cmdTargetPower(watts: number): Uint8Array {
  const b = new DataView(new ArrayBuffer(3));
  b.setUint8(0, OP.targetPower);
  b.setInt16(1, pyRound(watts), true);
  return new Uint8Array(b.buffer);
}

/** [request opcode, result code] for a control point indication, else null. */
export function parseResponse(data: ArrayBuffer | ArrayBufferView): [number, number] | null {
  const d = bytes(data);
  return d.length >= 3 && d[0] === OP.response ? [d[1], d[2]] : null;
}

/** Fitness Machine Feature: 4 bytes machine features, 4 bytes target setting features. */
export function parseFeatures(data: ArrayBuffer | ArrayBufferView): { sim: boolean; erg: boolean } {
  const v = view(data);
  if (v.byteLength < 8) return { sim: true, erg: true };     // unknown: let the trainer answer
  const t = v.getUint32(4, true);
  return { erg: !!(t & (1 << 3)), sim: !!(t & (1 << 13)) };
}

/** Supported Power Range (0x2AD8): [min, max] in W. */
export function parsePowerRange(data: ArrayBuffer | ArrayBufferView): [number, number] | null {
  const v = view(data);
  return v.byteLength >= 4 ? [v.getInt16(0, true), v.getInt16(2, true)] : null;
}

// ------------------------------------------------------------------ Tacx FE-C over Bluetooth (fec.py)

const PAGE = { general: 0x10, trainer: 0x19, targetPower: 0x31, wind: 0x32, track: 0x33 };

/** Wrap one 8-byte page in an ANT broadcast message with its checksum. */
export function fecFrame(page: number[]): Uint8Array {
  if (page.length !== 8) throw new RangeError('an FE-C page is 8 bytes');
  const body = [0xa4, 9, 0x4e, 0x05, ...page];
  return new Uint8Array([...body, body.reduce((x, b) => x ^ b, 0)]);
}

/** The 8-byte page inside a notification, or null when it isn't a valid frame. */
export function fecUnframe(data: ArrayBuffer | ArrayBufferView): Uint8Array | null {
  const d = bytes(data);
  if (d.length < 13 || d[0] !== 0xa4 || d[2] !== 0x4e) return null;
  const n = d[1];
  if (n < 9 || d.length < 3 + n) return null;
  let x = 0;
  for (let i = 0; i < 3 + n; i++) x ^= d[i];
  if (d.length > 3 + n && d[3 + n] !== x) return null;
  return d.slice(4, 12);
}

const u16le = (v: number) => [v & 0xff, (v >> 8) & 0xff];

/** Page 51: road grade and rolling resistance. */
export const fecTrack = (gradePct: number, crr = 0.004) =>
  fecFrame([PAGE.track, 0xff, 0xff, 0xff, 0xff, ...u16le(clamp(pyRound((gradePct + 200) * 100), 0, 40000)), clamp(pyRound(crr / 5e-5), 0, 254)]);

/** Page 50: wind resistance coefficient (kg/m), wind speed, drafting factor. */
export const fecWind = (cw = 0.51, windKmh = 0, drafting = 1) =>
  fecFrame([PAGE.wind, 0xff, 0xff, 0xff, 0xff, clamp(pyRound(cw * 100), 0, 186), clamp(pyRound(windKmh + 127), 0, 254), clamp(pyRound(drafting * 100), 0, 100)]);

/** Page 49: ERG target in 0.25 W units. */
export const fecTargetPower = (watts: number) =>
  fecFrame([PAGE.targetPower, 0xff, 0xff, 0xff, 0xff, 0xff, ...u16le(clamp(pyRound(watts * 4), 0, 16000))]);

/** Riding data from a FEC2 notification, in the same keys as the FTMS decoders. */
export function decodeFec(data: ArrayBuffer | ArrayBufferView): Reading {
  const p = fecUnframe(data), out: Reading = {};
  if (!p) return out;
  if (p[0] === PAGE.general) {
    const speed = p[4] | (p[5] << 8);
    if (speed !== 0xffff) out.speed_kmh = Math.round(speed * 0.36) / 100;
    if (p[6] !== 0x00 && p[6] !== 0xff) out.heart_rate_bpm = p[6];
  } else if (p[0] === PAGE.trainer) {
    if (p[2] !== 0xff) out.cadence_rpm = p[2];
    const power = p[5] | ((p[6] & 0x0f) << 8);
    if (power !== 0xfff) out.power_w = power;
  }
  return out;
}
