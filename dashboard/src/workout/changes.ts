// What changes when a workout step ends and the next one begins: the countdown in the workout band
// (workout.tsx) and the spoken 3, 2, 1 (voice/cues.ts).
import type { Segment, WorkoutAt } from '../types/workout';

export interface StepChange { what: string; from: string | null; to: string; unit?: boolean }   // unit: `to` says by itself what it is ("100 rpm")

const NONE = 'free';                       // no target any more: "Cadence free"
const watts = (v: number, s: Segment, ftp: number) => Math.round(s.unit === 'w' ? v : v * ftp);
// a step without a power target: "All out" (FTP test), "Max effort", or nothing to hold
const open = (s: Segment) => s.note ?? (s.name === 'Max effort' ? s.name : NONE);

/** The targets that differ between the end of this step and the start of the next, in the band's order. */
export function stepChanges(s: Segment, next: Segment | undefined, ftp: number): StepChange[] {
  if (!next) return [];
  const out: StepChange[] = [];
  const now = s.lo == null ? null : watts(s.hi ?? s.lo, s, ftp);
  if (next.lo == null) {
    if (now != null || open(s) !== open(next)) out.push({ what: 'Power', from: null, to: open(next) });
  } else {
    const a = watts(next.lo, next, ftp), b = watts(next.hi ?? next.lo, next, ftp);
    const steady = now != null && s.lo === s.hi;          // from a ramp into one that carries on, nothing jumps
    if (a !== now || (steady && a !== b))
      out.push(a === b ? { what: 'Power', from: now == null ? null : `${now}`, to: `${a} W`, unit: true } : { what: 'Power', from: null, to: `${a}→${b} W`, unit: true });
  }
  const one = (what: string, from: number | null, to: number | null, unit: string) => {
    if (from !== to) out.push({ what, from: from == null || to == null ? null : `${from}`, to: to == null ? NONE : `${to} ${unit}`, unit: to != null });
  };
  one('Grade', s.grade ?? null, next.grade ?? null, '%');
  one('Speed', s.spd || null, next.spd || null, 'km/h');
  one('Heart rate', s.hr || null, next.hr || null, 'bpm');
  one('Cadence', s.cad || null, next.cad || null, 'rpm');
  return out;
}

/** The countdown to the next change, in its last `secs` seconds (0 = off). A short step counts only in its second half. */
export function changeSoon(at: WorkoutAt, secs: number, ftp: number): { left: number; changes: StepChange[] } | null {
  const left = Math.ceil(at.left);
  if (left < 1 || left > Math.min(secs, at.s.dur / 2)) return null;
  const changes = stepChanges(at.s, at.next, ftp);
  return changes.length ? { left, changes } : null;
}
