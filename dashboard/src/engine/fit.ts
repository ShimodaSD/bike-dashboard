// The .FIT activity file of a ride (upload to Strava / Garmin Connect / TrainingPeaks): file_id, events,
// 1 Hz records, laps, session and activity messages. Sport = cycling / indoor cycling.
import type { Sample } from '../types/feed';
import { pyRound } from './packets';

const FIT_EPOCH = 631065600;                 // 1989-12-31T00:00:00Z in Unix seconds
const CRC = [0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
             0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400];
const ENUM = 0x00, U8 = 0x02, U16 = 0x84, U32 = 0x86, U32Z = 0x8c;
const T: Record<number, [size: number, invalid: number]> = {
  [ENUM]: [1, 0xff], [U8]: [1, 0xff], [U16]: [2, 0xffff], [U32]: [4, 0xffffffff], [U32Z]: [4, 0],
};
// Calories per kJ of work at the pedals (~19 % gross efficiency); same as kcalOf() in util/ride.ts.
const KCAL_PER_KJ = 5.3 / 4.184;

type Field = [num: number, type: number, value: number | null | undefined];

export function fitCrc(data: Uint8Array, crc = 0): number {
  for (const b of data) {
    for (const nib of [b & 0xf, b >> 4]) {
      const tmp = CRC[crc & 0xf];
      crc = ((crc >> 4) & 0x0fff) ^ tmp ^ CRC[nib];
    }
  }
  return crc;
}

class FitWriter {
  private body: number[] = [];
  private defs = new Map<number, [local: number, layout: string]>();

  private put(v: number, size: number) { for (let i = 0; i < size; i++) this.body.push((v / 2 ** (8 * i)) & 0xff); }

  msg(gnum: number, fields: Field[]) {
    const layout = fields.map(([n, t]) => `${n}:${t}`).join(',');
    const def = this.defs.get(gnum);
    if (!def || def[1] !== layout) {
      const local = def ? def[0] : this.defs.size % 16;
      this.defs.set(gnum, [local, layout]);
      this.body.push(0x40 | local, 0, 0);
      this.put(gnum, 2);
      this.body.push(fields.length);
      for (const [n, t] of fields) this.body.push(n, T[t][0], t);
    }
    this.body.push(this.defs.get(gnum)![0]);
    for (const [, t, v] of fields) {
      const [size, invalid] = T[t];
      let x: number;
      if (v == null) x = invalid;
      else {
        x = pyRound(v);                                      // halves to the even number
        x = t !== U32Z ? Math.max(0, Math.min(x, invalid - 1)) : Math.max(1, x);
      }
      this.put(x, size);
    }
  }

  bytes(): Uint8Array {
    const hdr = new Uint8Array(14), hv = new DataView(hdr.buffer);
    hv.setUint8(0, 14); hv.setUint8(1, 0x20); hv.setUint16(2, 2132, true);
    hv.setUint32(4, this.body.length, true);
    hdr.set([0x2e, 0x46, 0x49, 0x54], 8);                       // ".FIT"
    hv.setUint16(12, fitCrc(hdr.subarray(0, 12)), true);
    const out = new Uint8Array(14 + this.body.length + 2);
    out.set(hdr); out.set(this.body, 14);
    new DataView(out.buffer).setUint16(out.length - 2, fitCrc(out.subarray(0, out.length - 2)), true);
    return out;
  }
}

const fitTs = (iso: string) => Math.floor(Date.parse(iso) / 1000) - FIT_EPOCH;
const num = (v: number | null | undefined) => (v == null ? null : +v);

interface Row { ts: number; power_w: number | null; cadence_rpm: number | null; speed_kmh: number | null; heart_rate_bpm: number | null; distance_m: number }

const sum = (a: number[]) => a.reduce((t, v) => t + v, 0);
const mean = (a: number[]) => (a.length ? sum(a) / a.length : null);
const max = (a: number[]) => (a.length ? Math.max(...a) : null);

function summary(rows: Row[]) {
  const pw = rows.map(r => r.power_w || 0);
  const cad = rows.map(r => r.cadence_rpm).filter((v): v is number => !!v);
  const hr = rows.map(r => r.heart_rate_bpm).filter((v): v is number => !!v);
  const spd = rows.filter(r => r.speed_kmh != null).map(r => (r.speed_kmh as number) / 3.6);
  // NP: 4th-power mean of the 30 s rolling average, full 30 s windows only (as the dashboard does)
  const roll: number[] = [];
  for (let i = 29; i < pw.length; i++) roll.push(sum(pw.slice(i - 29, i + 1)) / 30);
  const np = roll.length ? (sum(roll.map(x => x ** 4)) / roll.length) ** 0.25 : null;
  const work = sum(pw.map(p => Math.max(p, 0)));
  return {
    avgPower: sum(pw) / pw.length, maxPower: Math.max(...pw), np,
    avgCad: mean(cad), maxCad: max(cad), avgHr: mean(hr), maxHr: max(hr), avgSpd: mean(spd), maxSpd: max(spd),
    work, kcal: (work / 1000) * KCAL_PER_KJ,
  };
}

/** history: the ride's 1 Hz samples; laps: history indexes where each lap starts; weightKg: written
 * as the user profile so W/kg can be worked out later. Throws when there are no samples. */
export function buildFit(history: Sample[], laps: number[], weightKg: number | null = null): Uint8Array {
  const rows: Row[] = history.map(s => ({
    ts: fitTs(s.timestamp_utc), power_w: num(s.power_w), cadence_rpm: num(s.cadence_rpm),
    speed_kmh: num(s.speed_kmh), heart_rate_bpm: num(s.heart_rate_bpm), distance_m: num(s.distance_m) || 0,
  }));
  if (!rows.length) throw new RangeError('no samples to write');
  const SPORT = 2, SUB = 6;                                    // cycling, indoor_cycling
  const f = new FitWriter();
  const start = rows[0].ts, end = rows[rows.length - 1].ts;
  f.msg(0, [[0, ENUM, 4], [1, U16, 255], [2, U16, 0], [3, U32Z, start], [4, U32, start]]);
  if (weightKg) f.msg(3, [[4, U16, weightKg * 10]]);           // user_profile: weight, 0.1 kg
  const ev = (ts: number, typ: number) => f.msg(21, [[253, U32, ts], [0, ENUM, 0], [1, ENUM, typ], [4, U8, 0]]);
  ev(start, 0);                                                // timer start
  rows.forEach((r, i) => {
    if (i && r.ts - rows[i - 1].ts > 2) { ev(rows[i - 1].ts, 4); ev(r.ts, 0); }   // paused: timer stop / start
    f.msg(20, [[253, U32, r.ts], [3, U8, r.heart_rate_bpm], [4, U8, r.cadence_rpm], [5, U32, r.distance_m * 100],
               [6, U16, r.speed_kmh == null ? null : (r.speed_kmh / 3.6) * 1000], [7, U16, r.power_w]]);
  });
  ev(end, 4);                                                  // timer stop_all

  const bounds = [...new Set([0, ...laps.filter(b => b > 0 && b < rows.length)])].sort((a, b) => a - b).concat(rows.length);
  for (let k = 0; k < bounds.length - 1; k++) {
    const seg = rows.slice(bounds[k], bounds[k + 1]), s = summary(seg);
    const d0 = bounds[k] ? rows[bounds[k] - 1].distance_m : 0;
    const last = k === bounds.length - 2;
    f.msg(19, [[254, U16, k], [253, U32, seg[seg.length - 1].ts], [0, ENUM, 9], [1, ENUM, 1],
               [2, U32, seg[0].ts], [7, U32, (seg[seg.length - 1].ts - seg[0].ts + 1) * 1000],
               [8, U32, seg.length * 1000], [9, U32, (seg[seg.length - 1].distance_m - d0) * 100],
               [11, U16, s.kcal], [13, U16, s.avgSpd == null ? null : s.avgSpd * 1000], [14, U16, s.maxSpd == null ? null : s.maxSpd * 1000],
               [15, U8, s.avgHr], [16, U8, s.maxHr], [17, U8, s.avgCad], [18, U8, s.maxCad],
               [19, U16, s.avgPower], [20, U16, s.maxPower], [24, ENUM, last ? 7 : 0], [25, ENUM, SPORT], [39, ENUM, SUB],
               [33, U16, s.np], [41, U32, s.work]]);
  }

  const s = summary(rows);
  const elapsed = end - start + 1, timer = rows.length;
  f.msg(18, [[254, U16, 0], [253, U32, end], [0, ENUM, 8], [1, ENUM, 1], [2, U32, start], [5, ENUM, SPORT], [6, ENUM, SUB],
             [7, U32, elapsed * 1000], [8, U32, timer * 1000], [9, U32, rows[rows.length - 1].distance_m * 100], [11, U16, s.kcal],
             [14, U16, s.avgSpd == null ? null : s.avgSpd * 1000], [15, U16, s.maxSpd == null ? null : s.maxSpd * 1000],
             [16, U8, s.avgHr], [17, U8, s.maxHr], [18, U8, s.avgCad], [19, U8, s.maxCad],
             [20, U16, s.avgPower], [21, U16, s.maxPower], [25, U16, 0], [26, U16, bounds.length - 1], [28, ENUM, 0],
             [34, U16, s.np], [48, U32, s.work]]);
  const localOff = -new Date(end * 1000 + FIT_EPOCH * 1000).getTimezoneOffset() * 60;
  f.msg(34, [[253, U32, end], [0, U32, timer * 1000], [1, U16, 1], [2, ENUM, 0], [3, ENUM, 26], [4, ENUM, 1], [5, U32, end + localOff]]);
  return f.bytes();
}

/** File name: ride_YYYYMMDD_HHMMSS.fit, in local time. */
export function fitName(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `ride_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.fit`;
}

/** The .FIT of a ride from its session_1hz.csv, laps and weight included: for a ride whose tab closed
 * before Finish, or a file that got lost. */
export function fitFromCsv(text: string): { name: string; bytes: Uint8Array } {
  const [head, ...lines] = text.trim().split(/\r?\n/).map(l => l.split(','));
  const at = (row: string[], col: string) => { const v = row[head.indexOf(col)]; return v ? +v : null; };
  const history = lines.map((row, t) => ({
    t, timestamp_utc: row[head.indexOf('timestamp_utc')], lap: at(row, 'lap') ?? 1, power_w: at(row, 'power_w'),
    cadence_rpm: at(row, 'cadence_rpm'), speed_kmh: at(row, 'speed_kmh'), heart_rate_bpm: at(row, 'heart_rate_bpm'),
    distance_m: at(row, 'distance_m') ?? 0, energy_kj: at(row, 'energy_kj') ?? 0, grade_pct: at(row, 'grade_pct'),
  })) as Sample[];
  const laps = history.flatMap((s, i) => (i === 0 || s.lap !== history[i - 1].lap ? [i] : []));
  const kg = lines.reduce<number | null>((last, row) => at(row, 'weight_kg') ?? last, null);
  return { bytes: buildFit(history, laps, kg), name: fitName(new Date(history[0].timestamp_utc)) };
}
