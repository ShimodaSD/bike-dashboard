// Training log maths: each ride's training load, fitness / fatigue / form day by day, and the
// power curve. Pure, so it is tested on its own (test/unit/log-load.test.ts).
//
// Training load (TSS) = hours × IF² × 100, IF = NP / FTP: the same tssOf() as the live ride.
// The FTP is the one saved with the ride; older rides take it from the FTP test history (the
// result in effect that day) or from an FTP the rider picks. Rides without power fall back to
// heart rate: hours × (avg HR / threshold HR)² × 100. Garmin rides use Garmin's own TSS.
//
// Fitness = the 42-day exponentially weighted average of daily load, fatigue the 7-day one, and
// form = yesterday's fitness − yesterday's fatigue (how fresh you start the day).
import { tssOf } from '../util/ride';
import type { HrSettings } from '../hr/zones';
import type { FtpResult } from '../types/feed';

export interface LogRide {                       // a ride recorded on this computer (logger/training_log.py)
  id: string; start: string | null; secs: number; moving: number; km: number; kj: number;
  avg_w: number | null; np_w: number | null; max_w: number | null; avg_hr: number | null; max_hr: number | null;
  hr_secs?: number;                              // seconds with a heart rate
  best: Record<string, number>; ftp_w: number | null; kg: number | null;
  workout?: string | null;                       // the workout it followed, saved at Start (Stats page)
}
export interface GarminLogRide {                 // a Garmin cycling activity not recorded here (logger/garmin_rides.py)
  id: number; date: string | null; name: string | null; type: string; duration_min: number | null;
  distance_km: number | null; avg_power_w: number | null; np_w: number | null; avg_hr: number | null;
  tss: number | null;
}

export type FtpSource = { mode: 'tests' } | { mode: 'fixed'; w: number };
export const FTP_SOURCE_DEFAULT: FtpSource = { mode: 'tests' };

// How a ride's load was worked out: the FTP saved with it, the FTP test in effect that day, the
// FTP the rider picked, today's FTP (no test that early), Garmin's number, or heart rate.
export type LoadHow = 'saved' | 'test' | 'fixed' | 'current' | 'garmin' | 'hr';
export const ESTIMATED: LoadHow[] = ['current', 'hr'];

export interface Entry {
  key: string; from: 'here' | 'garmin'; when: Date; day: string;
  name: string; secs: number; km: number | null; avg_w: number | null; np_w: number | null; avg_hr: number | null;
  tss: number | null; how: LoadHow | null; ftp: number | null;
  ride?: LogRide; garmin?: GarminLogRide;
}

// ------------------------------------------------------------------ days
const pad = (n: number) => String(n).padStart(2, '0');
export const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;   // local day
export const addDays = (day: string, n: number) => {
  const [y, m, d] = day.split('-').map(Number);
  return dayOf(new Date(y, m - 1, d + n));
};
const garminDate = (s: string) => new Date(s.replace(' ', 'T'));      // "2026-11-18 18:30:00", local time

// ------------------------------------------------------------------ one ride's load
export function ftpFor(start: Date, saved: number | null, results: FtpResult[], src: FtpSource, current: number):
  { ftp: number; how: LoadHow } {
  if (saved) return { ftp: saved, how: 'saved' };
  if (src.mode === 'fixed') return { ftp: src.w, how: 'fixed' };
  const t = +start;
  const before = results.filter(r => +new Date(r.date) <= t).sort((a, b) => +new Date(b.date) - +new Date(a.date))[0];
  return before ? { ftp: before.ftp, how: 'test' } : { ftp: current, how: 'current' };
}

// Threshold heart rate: set in Settings, or 90 % of max heart rate (a common rule of thumb).
export function thresholdHr(hr: HrSettings | null): number | null {
  if (!hr) return null;
  if (hr.lthr) return hr.lthr;
  return hr.max ? Math.round(hr.max * 0.9) : null;
}
export const hrLoad = (secs: number, avgHr: number, lthr: number) => (secs / 3600) * (avgHr / lthr) ** 2 * 100;

export interface LoadCtx { results: FtpResult[]; src: FtpSource; ftp: number; hr: HrSettings | null }

export function entryOfRide(r: LogRide, c: LoadCtx): Entry {
  const when = r.start ? new Date(r.start) : new Date(0);
  const base = { key: `here:${r.id}`, from: 'here' as const, when, day: dayOf(when), name: 'Indoor ride',
                 secs: r.secs, km: r.km, avg_w: r.avg_w, np_w: r.np_w, avg_hr: r.avg_hr, ride: r };
  if (r.np_w) {
    const { ftp, how } = ftpFor(when, r.ftp_w, c.results, c.src, c.ftp);
    return { ...base, tss: tssOf(r.secs, r.np_w, ftp), how, ftp };
  }
  const lthr = thresholdHr(c.hr);
  if (r.avg_hr && lthr) return { ...base, tss: hrLoad(r.moving || r.secs, r.avg_hr, lthr), how: 'hr', ftp: null };
  return { ...base, tss: null, how: null, ftp: null };
}

export function entryOfGarmin(g: GarminLogRide, c: LoadCtx): Entry {
  const when = g.date ? garminDate(g.date) : new Date(0);
  const secs = Math.round((g.duration_min || 0) * 60);
  const base = { key: `garmin:${g.id}`, from: 'garmin' as const, when, day: dayOf(when), name: g.name || 'Garmin ride',
                 secs, km: g.distance_km, avg_w: g.avg_power_w, np_w: g.np_w, avg_hr: g.avg_hr, garmin: g };
  if (g.tss != null) return { ...base, tss: g.tss, how: 'garmin', ftp: null };
  if (g.np_w && secs) {
    const { ftp, how } = ftpFor(when, null, c.results, c.src, c.ftp);
    return { ...base, tss: tssOf(secs, g.np_w, ftp), how, ftp };
  }
  const lthr = thresholdHr(c.hr);
  if (g.avg_hr && lthr && secs) return { ...base, tss: hrLoad(secs, g.avg_hr, lthr), how: 'hr', ftp: null };
  return { ...base, tss: null, how: null, ftp: null };
}

// Both lists as entries, newest first.
export function entries(rides: LogRide[], garmin: GarminLogRide[], c: LoadCtx): Entry[] {
  return [...rides.map(r => entryOfRide(r, c)), ...garmin.map(g => entryOfGarmin(g, c))]
    .sort((a, b) => +b.when - +a.when);
}

// ------------------------------------------------------------------ fitness / fatigue / form
export const FITNESS_DAYS = 42;
export const FATIGUE_DAYS = 7;
export interface Day { day: string; tss: number; fitness: number; fatigue: number; form: number }

// Day by day from the first ride to `today`, returning the last `days` of them. Days without a
// ride count as 0. Form is yesterday's fitness − yesterday's fatigue.
export function loadByDay(list: Entry[], today: string, days = 90): Day[] {
  const per = new Map<string, number>();
  for (const e of list) if (e.tss) per.set(e.day, (per.get(e.day) || 0) + e.tss);
  const first = [...per.keys()].sort()[0] ?? today;
  const startDay = first < addDays(today, -days + 1) ? first : addDays(today, -days + 1);
  const out: Day[] = [];
  let fit = 0, fat = 0;
  for (let d = startDay; d <= today; d = addDays(d, 1)) {
    const tss = per.get(d) || 0, form = fit - fat;
    fit += (tss - fit) / FITNESS_DAYS;
    fat += (tss - fat) / FATIGUE_DAYS;
    out.push({ day: d, tss, fitness: fit, fatigue: fat, form });
  }
  return out.slice(-days);
}

// What the form number means today. The bands are the usual ones for this model.
export interface FormWords { band: 'fresh' | 'rested' | 'neutral' | 'productive' | 'overreaching' | 'none'; text: string }
export function formWords(form: number, fitness: number): FormWords {
  if (fitness < 1) return { band: 'none', text: 'No training load yet. Ride with power or heart rate and it builds up here.' };
  if (form > 25) return { band: 'rested', text: 'Very fresh: little training lately, so fitness is slipping. Time to build.' };
  if (form > 5) return { band: 'fresh', text: 'Fresh: a good day for a hard effort, a test or a race.' };
  if (form >= -10) return { band: 'neutral', text: 'Neutral: training load and recovery are in balance.' };
  if (form >= -30) return { band: 'productive', text: 'Building: tired, but this is where fitness grows. Keep the easy days easy.' };
  return { band: 'overreaching', text: 'Overreaching: a lot of load in a short time. Plan rest before it turns into fatigue that lingers.' };
}

// ------------------------------------------------------------------ power curve
export const CURVE: [string, string][] = [['5', '5 s'], ['60', '1 min'], ['300', '5 min'], ['1200', '20 min'], ['3600', '60 min']];
export interface CurvePoint { secs: string; label: string; recent: { w: number; day: string } | null; best: { w: number; day: string } | null }

// Best power per window, over the last `weeks` and ever (rides from this computer: Garmin's list
// has no power curve).
export function powerCurve(rides: LogRide[], now: Date, weeks = 6): CurvePoint[] {
  const since = +now - weeks * 7 * 86400e3;
  return CURVE.map(([secs, label]) => {
    let recent: CurvePoint['recent'] = null, best: CurvePoint['best'] = null;
    for (const r of rides) {
      const w = r.best[secs];
      if (!w || !r.start) continue;
      const when = new Date(r.start), day = dayOf(when);
      if (!best || w > best.w) best = { w, day };
      if (+when >= since && (!recent || w > recent.w)) recent = { w, day };
    }
    return { secs, label, recent, best };
  });
}

// When the last weeks' best 20 minutes says the FTP is set clearly too low (95 % of it, 3 % or more
// above), the FTP it gives, rounded to 5 W. Nothing changes unless the rider presses Use.
export function ftpHint(curve: CurvePoint[], ftp: number): number | null {
  const p20 = curve.find(p => p.secs === '1200')?.recent;
  if (!p20) return null;
  const est = Math.round((p20.w * 0.95) / 5) * 5;
  return est >= ftp * 1.03 ? est : null;
}

// The last `days` of rides for Ask Claude: the log's summary next to Garmin's context.
export interface LogContext {
  today: { fitness: number; fatigue: number; form: number; band: FormWords['band'] } | null;
  rides: { date: string; name: string; minutes: number; tss: number | null; how: LoadHow | null; np_w: number | null; avg_hr: number | null }[];
}
export function logContext(list: Entry[], byDay: Day[], now: Date, days = 42): LogContext {
  const last = byDay[byDay.length - 1];
  const since = +now - days * 86400e3;
  return {
    today: last ? { fitness: Math.round(last.fitness), fatigue: Math.round(last.fatigue), form: Math.round(last.form),
                    band: formWords(last.form, last.fitness).band } : null,
    rides: list.filter(e => +e.when >= since).map(e => ({
      date: e.when.toISOString(), name: e.name, minutes: Math.round(e.secs / 60),
      tss: e.tss == null ? null : Math.round(e.tss), how: e.how, np_w: e.np_w == null ? null : Math.round(e.np_w), avg_hr: e.avg_hr })),
  };
}
