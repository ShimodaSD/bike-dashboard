// Plan vs ride: how closely a ride followed its workout, second by second, worked out here from
// the 1 Hz samples. The same rules as the Ride review and the live off-target beep:
//   power        within ±max(10 W, 7 %) of the target, after the first 10 s of a step
//   cadence      ±8 rpm, speed ±2 km/h (after 8 s), heart rate ±5 bpm (after 30 s: it lags)
// The workout starts at the ride's first second, as on Live.
import type { Sample } from '../types/feed';
import type { Segment, Workout } from '../types/workout';
import { ZONES, npOf, stats, tssOf, zoneOf, type RideStats } from '../util/ride';
import { CAD_TOL, HR_TOL, SPEED_TOL, powerTol } from '../workout/workout';

const POWER_GRACE_S = 10;
const GRACE_S = 8;
const HR_GRACE_S = 30;

export type MetricKey = 'power' | 'cad' | 'hr' | 'spd';
export const METRICS: { key: MetricKey; label: string; unit: string }[] = [
  { key: 'power', label: 'Power', unit: 'W' },
  { key: 'cad', label: 'Cadence', unit: 'rpm' },
  { key: 'hr', label: 'Heart rate', unit: 'bpm' },
  { key: 'spd', label: 'Speed', unit: 'km/h' },
];

// One metric over a step (or the whole ride): only the seconds that were judged.
export interface Fit {
  target: number;                      // mean target
  avg: number;                         // mean reading
  onPct: number;                       // % of judged seconds within the tolerance
  underPct: number;                    // % below it
  overPct: number;                     // % above it
  err: number;                         // mean absolute error, in the metric's unit
  n: number;                           // judged seconds
}

export type StepStatus = 'done' | 'partial' | 'skipped';
export interface StepFit {
  i: number;
  name: string;
  t0: number;                          // ride second the step starts at
  dur: number;                         // planned, s
  ridden: number;                      // s recorded inside the step
  target: number | null;               // mean planned power target, W (null: no power target)
  status: StepStatus;
  fits: Partial<Record<MetricKey, Fit>>;
}

export interface PlanTotals { secs: number; avgW: number | null; np: number | null; tss: number | null; kj: number | null }

export interface PlanFit {
  name: string;
  total: number;                       // planned s
  ridden: number;                      // s of the plan the ride covered
  completePct: number;
  stepsDone: number;
  steps: StepFit[];
  overall: Partial<Record<MetricKey, Fit>>;
  score: number | null;                // power on target %, else the mean of the other metrics'
  plan: PlanTotals;                    // what the workout asked for (null: it has free-ride steps)
  actual: PlanTotals;                  // what the ride did over the same span
  planTiz: number[];                   // s per power zone the plan asked for (targeted seconds)
  actualTiz: number[];                 // s per power zone ridden over the same seconds
  target: (number | null)[];           // power target per second of the plan, W
  st: RideStats;                       // stats over the span
}

const wattsOf = (v: number, s: Segment, ftp: number) => (s.unit === 'w' ? v : v * ftp);

// Steps in whole seconds: an .erg / .mrc point at 1.33 min would put every later step between
// two recorded seconds.
function wholeSeconds(wo: Workout): Workout {
  if (wo.segs.every(s => Number.isInteger(s.dur))) return wo;
  const segs = wo.segs.map(s => ({ ...s, dur: Math.round(s.dur) }));
  return { ...wo, segs, total: segs.reduce((t, s) => t + s.dur, 0) };
}

/** The power target at each second of the plan, W (null: no power target then). */
export function targetSeries(woIn: Workout, ftp: number): (number | null)[] {
  const wo = wholeSeconds(woIn);
  const out: (number | null)[] = [];
  for (const s of wo.segs) {
    for (let k = 0; k < s.dur; k++) {
      if (s.lo == null) { out.push(null); continue; }
      const lo = wattsOf(s.lo, s, ftp), hi = wattsOf(s.hi ?? s.lo, s, ftp);
      out.push(lo + ((hi - lo) * k) / (s.dur || 1));
    }
  }
  return out;
}

interface Acc { t: number; v: number; on: number; under: number; over: number; err: number; n: number }
const acc = (): Acc => ({ t: 0, v: 0, on: 0, under: 0, over: 0, err: 0, n: 0 });
function add(a: Acc, target: number, v: number, tol: number) {
  a.t += target; a.v += v; a.n++; a.err += Math.abs(v - target);
  if (v < target - tol) a.under++; else if (v > target + tol) a.over++; else a.on++;
}
const fitOf = (a: Acc): Fit | undefined => (a.n ? {
  target: a.t / a.n, avg: a.v / a.n, err: a.err / a.n, n: a.n,
  onPct: (a.on / a.n) * 100, underPct: (a.under / a.n) * 100, overPct: (a.over / a.n) * 100,
} : undefined);

// What a second of a step asks for, and the reading to compare: [target, reading, tolerance] or null.
// A second with no reading isn't judged (as on Live). 0 W is a reading (coasting); cadence is only
// judged when the ride has any (a trainer without a cadence sensor sends 0 throughout).
type Judge = (s: Segment, into: number, x: Sample, powerTarget: number | null, hasCad: boolean) => [number, number, number] | null;
const JUDGES: Record<MetricKey, Judge> = {
  power: (s, into, x, p) => (p == null || x.power_w == null || into < Math.min(POWER_GRACE_S, Math.floor(s.dur / 3)) ? null : [p, x.power_w, powerTol(p)]),
  cad: (s, into, x, _p, hasCad) => (!s.cad || !hasCad || x.cadence_rpm == null || into < Math.min(GRACE_S, Math.floor(s.dur / 3)) ? null : [s.cad, x.cadence_rpm, CAD_TOL]),
  spd: (s, into, x) => (!s.spd || x.speed_kmh == null || into < Math.min(GRACE_S, Math.floor(s.dur / 3)) ? null : [s.spd, x.speed_kmh, SPEED_TOL]),
  hr: (s, into, x) => (!s.hr || !x.heart_rate_bpm || into < Math.min(HR_GRACE_S, Math.floor(s.dur / 2)) ? null : [s.hr, x.heart_rate_bpm, HR_TOL]),
};

export function planVsRide(hist: Sample[], woIn: Workout, ftp: number): PlanFit {
  const wo = wholeSeconds(woIn);
  const target = targetSeries(wo, ftp);
  const span = Math.min(hist.length, wo.total);
  const all: Record<MetricKey, Acc> = { power: acc(), cad: acc(), hr: acc(), spd: acc() };
  const steps: StepFit[] = [];
  const hasCad = hist.some(x => (x.cadence_rpm || 0) > 0);
  let t0 = 0;
  wo.segs.forEach((s, i) => {
    const mine: Record<MetricKey, Acc> = { power: acc(), cad: acc(), hr: acc(), spd: acc() };
    const end = Math.min(t0 + s.dur, hist.length);
    for (let k = t0; k < end; k++) {
      for (const m of METRICS) {
        const j = JUDGES[m.key](s, k - t0, hist[k], target[k], hasCad);
        if (j) { add(mine[m.key], ...j); add(all[m.key], ...j); }
      }
    }
    const ridden = Math.max(0, end - t0);
    const fits: StepFit['fits'] = {};
    for (const m of METRICS) { const f = fitOf(mine[m.key]); if (f) fits[m.key] = f; }
    const planned = target.slice(t0, t0 + s.dur).filter((v): v is number => v != null);
    steps.push({ i, name: s.name, t0, dur: s.dur, ridden, fits,
                 target: planned.length ? planned.reduce((a, b) => a + b, 0) / planned.length : null,
                 status: ridden >= s.dur * 0.9 ? 'done' : ridden > 0 ? 'partial' : 'skipped' });
    t0 += s.dur;
  });

  const overall: PlanFit['overall'] = {};
  for (const m of METRICS) { const f = fitOf(all[m.key]); if (f) overall[m.key] = f; }
  const others = (['cad', 'hr', 'spd'] as const).map(k => overall[k]).filter((f): f is Fit => !!f);
  const score = overall.power ? overall.power.onPct
    : others.length ? others.reduce((t, f) => t + f.onPct, 0) / others.length : null;

  // planned totals: only when every second has a power target (a free-ride step has no plan to add up)
  const full = target.length > 0 && target.every(v => v != null);
  const tw = target.map(v => v ?? 0);
  const pNp = full ? npOf(tw) : null;
  const plan: PlanTotals = {
    secs: wo.total,
    avgW: full ? tw.reduce((a, b) => a + b, 0) / tw.length : null,
    np: pNp, tss: full ? tssOf(wo.total, pNp, ftp) : null,
    kj: full ? tw.reduce((a, b) => a + b, 0) / 1000 : null,
  };
  const ridePart = hist.slice(0, span);
  const st = stats(ridePart, ftp, null);
  const avgAll = span ? ridePart.reduce((a, x) => a + (x.power_w || 0), 0) / span : null;
  const actual: PlanTotals = { secs: span, avgW: avgAll, np: st.np, tss: tssOf(span, st.np, ftp), kj: st.kj };

  const planTiz = new Array(ZONES.length).fill(0), actualTiz = new Array(ZONES.length).fill(0);
  target.forEach((p, k) => {
    if (p == null) return;
    planTiz[zoneOf(p, ftp)]++;
    if (k < hist.length) actualTiz[zoneOf(hist[k].power_w || 0, ftp)]++;
  });

  return {
    name: wo.name, total: wo.total, ridden: span, completePct: wo.total ? (span / wo.total) * 100 : 0,
    stepsDone: steps.filter(s => s.status === 'done').length,
    steps, overall, score, plan, actual, planTiz, actualTiz, target, st,
  };
}

/** A saved ride's 1 Hz CSV as samples, one per row in the order recorded: the workout follows the
 * recorded seconds (paused time isn't recorded), so no re-timing from the timestamps. */
export function samplesOfCsv(rows: { t: number; power?: number | null; hr?: number | null; cad?: number | null;
                                    speed?: number | null; dist?: number | null }[]): Sample[] {
  let kj = 0, dist = 0;
  return rows.map((p, i) => {
    const power = Math.max(0, Math.round(p.power ?? 0));
    kj += power / 1000;
    if (p.dist != null) dist = p.dist;
    return { t: i, timestamp_utc: new Date(p.t * 1000).toISOString(), lap: 1, power_w: power, cadence_rpm: Math.round(p.cad ?? 0),
             speed_kmh: p.speed ?? null, heart_rate_bpm: p.hr ? Math.round(p.hr) : null, distance_m: dist, energy_kj: kj, grade_pct: null };
  });
}

/** Rolling mean of the power over `w` seconds, ending at each second (a readable line, not every pedal stroke). */
export function smoothPower(hist: Sample[], w = 5): number[] {
  const out: number[] = [];
  let sum = 0;
  hist.forEach((s, i) => {
    sum += s.power_w || 0;
    if (i >= w) sum -= hist[i - w].power_w || 0;
    out.push(sum / Math.min(i + 1, w));
  });
  return out;
}

/** A word for a precision score. */
export function gradeOf(pct: number): { word: string; tone: 'good' | 'info' | 'warn' } {
  if (pct >= 90) return { word: 'Spot on', tone: 'good' };
  if (pct >= 80) return { word: 'Precise', tone: 'good' };
  if (pct >= 60) return { word: 'Mostly on plan', tone: 'info' };
  return { word: 'Off plan', tone: 'warn' };
}
