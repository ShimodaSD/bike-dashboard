// Race yourself: the best run on a route rides along as a ghost. Pure maths, tested on its own
// (test/unit/race.test.ts). The runs are kept by the engine (engine/climb-times.ts).
//
// A run is timed in ride seconds from the start of the route to its end (pauses don't count). The best
// one keeps its splits: the time at every 1 % of the way, so the ghost's place at any second, and how
// far ahead or behind you are where you are now, are read between two of them.
import type { ClimbTimes, Sample } from '../types/feed';
import { routeProgress, type RouteAt, type RouteData, type SpeedFrom } from './route';

export const SPLITS = 100;

/** The same road ridden the same way: its shape (not its name, which a file can change) and where the
 *  speed comes from (a time at the trainer's own speed can't be compared with one on the grades). */
export function climbId(r: RouteData, speed: SpeedFrom) {
  let h = 0x811c9dc5;                                  // FNV-1a
  for (const c of `${r.step} ${r.total} ${r.ele.join()}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
  return `${(h >>> 0).toString(16).padStart(8, '0')}-${Math.round(r.total)}-${speed}`;
}

/** Seconds at 0 %, 1 % … 100 % of the route; null when the samples don't reach its end. */
export function routeSplits(r: RouteData, hist: Sample[], from: number, kg: number, speed: SpeedFrom): number[] | null {
  const out = [0];
  const end = routeProgress(r, hist, from, kg, speed, (d0, d1, secs) => {
    for (let at = (out.length * r.total) / SPLITS; out.length < SPLITS && at <= d1; at = (out.length * r.total) / SPLITS)
      out.push(Math.round((secs - 1 + (at - d0) / (d1 - d0)) * 10) / 10);
  });
  if (!end.done) return null;
  while (out.length <= SPLITS) out.push(end.secs);
  return out;
}

/** Seconds the ghost needed to get to `d` metres. */
export function ghostTime(splits: number[], total: number, d: number) {
  const n = splits.length - 1, x = (Math.min(Math.max(d, 0), total) / total) * n, i = Math.min(Math.floor(x), n - 1);
  return splits[i] + (splits[i + 1] - splits[i]) * (x - i);
}
/** Metres the ghost had ridden after `secs` seconds. */
export function ghostPlace(splits: number[], total: number, secs: number) {
  const n = splits.length - 1;
  if (secs >= splits[n]) return total;
  let i = 0;
  while (i < n - 1 && splits[i + 1] <= secs) i++;
  const len = splits[i + 1] - splits[i];
  return ((i + (len > 0 ? Math.max(0, secs - splits[i]) / len : 0)) / n) * total;
}

export interface Race {
  times: ClimbTimes | null;            // the runs on this route, fastest first
  ghost: number | null;                // where the best run was by now, metres
  gap: number | null;                  // seconds ahead of it (negative: behind), null in the first metres
  prev: number | null;                 // the best time apart from this run, s
}

/** This run (`key`) against the others. */
export function raceNow(route: RouteData, at: RouteAt | null, times: ClimbTimes | null, key: string | null): Race {
  const prev = times?.runs.find(r => r.key !== key)?.secs ?? null;
  const chase = times && times.runs.length > 0 && times.runs[0].key !== key;     // this run became the best: nobody left to chase
  if (!at || !chase) return { times, ghost: null, gap: null, prev };
  const far = at.d >= route.total / SPLITS;            // before the first split it is only a guess
  return { times, prev, ghost: ghostPlace(times.splits, route.total, at.secs),
           gap: far ? (at.done ? times.runs[0].secs : ghostTime(times.splits, route.total, at.d)) - at.secs : null };
}

/** "12 s", "1:05". */
export function fmtGap(secs: number) {
  const s = Math.round(Math.abs(secs));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
export const gapWord = (gap: number) => (Math.round(gap) > 0 ? 'ahead' : Math.round(gap) < 0 ? 'behind' : 'level');
