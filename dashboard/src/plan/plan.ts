// Training plan maths for the Plan page: which days to ask for, what goes to Claude with the question, and
// turning the answer into workouts. Claude answers in blocks (types/coach.ts); each session becomes a draft
// of the workout builder (builder/blocks.ts), so it is checked by the same rules, drawn the same way and
// loaded or saved like a workout built by hand. Pure, tested in test/unit/plan.test.ts.
import { blockTime, draftProblem, draftTime, newId, toWorkout, KIND_NAME, type Block, type Draft } from '../builder/blocks';
import { hrRange, type HrZone } from '../hr/zones';
import { addDays, dayOf, loadByDay, logContext, powerCurve, type Entry } from '../log/load';
import type { LogNow } from '../log/context';
import type { PlanAnswer, PlanBlock, PlanDay, PlanResult } from '../types/coach';
import { npOf, tssOf } from '../util/ride';

export type Scope = 'day' | 'week';
export const GOALS = {
  fitness: 'Get fitter overall', ftp: 'Raise my FTP', endurance: 'Ride longer', climbing: 'Climb better', recovery: 'Recover, keep it easy',
} as const;
export type Goal = keyof typeof GOALS;
export const MINUTES = [30, 45, 60, 75, 90, 120, 150, 180];
export const NOTE_MAX = 400;

// What the rider picked, kept in this browser. rideDays: weekdays they can ride, 0 = Monday.
export interface PlanPrefs { scope: Scope; minutes: number; goal: Goal; rideDays: number[] }
export const PLAN_DEFAULT: PlanPrefs = { scope: 'day', minutes: 60, goal: 'fitness', rideDays: [0, 1, 2, 3, 4, 5, 6] };

// ------------------------------------------------------------------ days
const noon = (day: string) => new Date(`${day}T12:00:00`);
export const weekdayOf = (day: string) => (noon(day).getDay() + 6) % 7;      // 0 = Monday
const mondayOf = (day: string) => addDays(day, -weekdayOf(day));
const english = (day: string) => noon(day).toLocaleDateString('en', { weekday: 'long' });

/** Today, or today to Sunday. */
export function daysOf(scope: Scope, today: string): string[] {
  const n = scope === 'day' ? 1 : 7 - weekdayOf(today);
  return Array.from({ length: n }, (_, i) => addDays(today, i));
}

// ------------------------------------------------------------------ the question
export interface Rider { ftp: number; kg: number | null; hrZones: HrZone[] | null }

export interface WeekLoad { from: string; rides: number; minutes: number; load: number }
/** Load per week, Monday to Sunday: the `n` weeks up to this one, oldest first, this week so far last. */
export function weeksOf(list: Entry[], today: string, n = 6): WeekLoad[] {
  const first = addDays(mondayOf(today), -7 * (n - 1));
  const weeks = Array.from({ length: n }, (_, i): WeekLoad => ({ from: addDays(first, 7 * i), rides: 0, minutes: 0, load: 0 }));
  for (const e of list) {
    const w = weeks.find(x => e.day >= x.from && e.day < addDays(x.from, 7));
    if (w) { w.rides++; w.minutes += e.secs / 60; w.load += e.tss ?? 0; }
  }
  return weeks.map(w => ({ ...w, minutes: Math.round(w.minutes), load: Math.round(w.load) }));
}

/** The question for POST /coach/plan. The logger adds Garmin's activities, sleep and HRV.
 * ftpSet: false while the FTP is still the dashboard's default, so Claude doesn't trust it. */
export function planQuestion(prefs: PlanPrefs, note: string, rider: Rider, ftpSet: boolean, log: LogNow | null, now: Date) {
  const today = dayOf(now);
  const ctx = log && logContext(log.list, loadByDay(log.list, today), now);
  return {
    days: daysOf(prefs.scope, today).map(date => ({
      date, weekday: english(date), can_ride: prefs.scope === 'day' || prefs.rideDays.includes(weekdayOf(date)) })),
    request: { scope: prefs.scope === 'day' ? 'today' : 'the rest of this week', minutes: prefs.minutes, goal: GOALS[prefs.goal],
               note: note.trim().slice(0, NOTE_MAX) },
    rider: {
      ftp_w: rider.ftp, ftp_set: ftpSet,
      ftp_tests: (log?.results ?? []).slice().sort((a, b) => +new Date(b.date) - +new Date(a.date)).slice(0, 3)
        .map(t => ({ date: t.date.slice(0, 10), ftp_w: t.ftp })),
      best_power_w: log ? Object.fromEntries(powerCurve(log.rides, now).filter(p => p.recent).map(p => [p.label, p.recent!.w])) : null,
      weight_kg: rider.kg,
      hr_zones: rider.hrZones?.map(z => `${z.n} ${z.name}: ${hrRange(z)} bpm`) ?? null,
    },
    // days as the rider's own dates: a late ride is already tomorrow in UTC
    training_log: ctx && { today: ctx.today, weeks: weeksOf(log.list, today),
                           rides: ctx.rides.map(({ date, ...r }) => { const day = dayOf(new Date(date)); return { day, weekday: english(day), ...r }; }) },
  };
}

// ------------------------------------------------------------------ the answer
// A plan as it is kept in this browser. `log`: whether the training log could be read for it.
export interface SavedPlan { id: string; at: number; scope: Scope; days: string[]; log: boolean; answer: PlanAnswer; used: PlanResult['used']; garminNote: string | null }

export const savedPlan = (res: PlanResult, scope: Scope, days: string[], log: boolean, at: number): SavedPlan =>
  ({ id: newId(), at, scope, days, log, answer: res.plan, used: res.used, garminNote: res.garmin_note });

function blockOf(b: PlanBlock): Block {
  const cad = b.cadence_rpm || null;
  const x: Block = { id: newId(), kind: b.kind, dur: b.seconds, from: null, to: null, reps: null, onDur: 0, onP: null, offDur: 0, offP: null, cad };
  switch (b.kind) {
    case 'warmup': case 'cooldown': return { ...x, from: b.from_pct, to: b.to_pct };
    case 'steady': case 'recovery': return { ...x, from: b.from_pct };
    case 'intervals': return { ...x, dur: 0, reps: b.repeats, onDur: b.on_seconds, onP: b.on_pct, offDur: b.off_seconds,
                               offP: b.off_seconds ? b.off_pct : null };
    case 'free': return x;
  }
}

export const MAX_PCT = 200;              // % FTP: a planned session never asks for more
export interface Session { draft: Draft; secs: number; load: number; problem: string | null }

/** A day's session as a workout-builder draft, or null on a rest day. With a `problem` it must not be ridden. */
export function sessionOf(d: PlanDay): Session | null {
  if (!d.blocks.length) return null;
  const draft: Draft = { name: d.name.trim().slice(0, 80) || 'Planned session', unit: 'pct', blocks: d.blocks.map(blockOf) };
  const tooHard = draft.blocks.some(x => [x.from, x.to, x.onP, x.offP].some(p => p != null && p > MAX_PCT));
  const problem = draftProblem(draft) ?? (tooHard ? `It asks for more than ${MAX_PCT} % of your FTP.` : null);
  return { draft, problem, secs: problem ? 0 : draftTime(draft), load: problem ? 0 : draftLoad(draft) };
}

const FREE = 0.6;                        // a free-ride block counts as easy riding

/** Training load (TSS) of a draft in % FTP ridden exactly on target: the same maths as a real ride's. */
export function draftLoad(d: Draft): number {
  const FTP = 100, powers: number[] = [];
  for (const s of toWorkout(d).segs) {
    const lo = s.lo ?? FREE, hi = s.hi ?? lo;
    for (let i = 0; i < s.dur; i++) powers.push((lo + (hi - lo) * (i / s.dur)) * FTP);
  }
  return Math.round(tssOf(powers.length, npOf(powers), FTP) ?? 0);
}

// ------------------------------------------------------------------ words
const mins = (s: number) => (s % 60 === 0 ? `${s / 60} min` : s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`);
/** "1 h 30 min", for a session or a whole plan. */
export const fmtLong = (s: number) => {
  const m = Math.round(s / 60), h = Math.floor(m / 60);
  return h ? `${h} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`;
};

/** A block in words, in watts: "3 × 10 min at 180 W, 5 min at 110 W between". */
export function blockWords(x: Block, ftp: number): string {
  const w = (p: number | null) => Math.round(((p ?? 0) / 100) * ftp);
  const cad = x.cad ? `, ${x.cad} rpm` : '';
  switch (x.kind) {
    case 'warmup': case 'cooldown': return `${KIND_NAME[x.kind]} ${mins(x.dur)}, ${w(x.from)} to ${w(x.to)} W${cad}`;
    case 'steady': case 'recovery': return `${KIND_NAME[x.kind]} ${mins(x.dur)} at ${w(x.from)} W${cad}`;
    case 'intervals': return `${x.reps} × ${mins(x.onDur)} at ${w(x.onP)} W${x.offDur ? `, ${mins(x.offDur)} at ${w(x.offP)} W between` : ''}${cad}`;
    case 'free': return `${KIND_NAME.free} ${mins(blockTime(x))}, your pace${cad}`;
  }
}
