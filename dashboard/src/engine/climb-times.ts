// Your times on the routes you finished (Routes page). The page that shows the route works out the run
// (route/race.ts); the engine keeps it, so it is the same on every screen: in config/climb_times.json
// with the logger, in this browser on the website. Each route keeps its fastest runs, and the best one
// its splits for the ghost.
import type { ClimbRun, ClimbTimes } from '../types/feed';

export const MAX_RUNS = 10, MAX_CLIMBS = 60;            // they travel with every status, so keep them few

const num = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

export type NewRun = Omit<ClimbTimes, 'runs'> & { run: ClimbRun };

/** The run a page sent, or a RangeError if it isn't one. */
export function readRun(body: string): NewRun {
  const { id, name, total, splits, run } = JSON.parse(body) as NewRun;
  if (!text(id, 80) || typeof name !== 'string' || !num(total, 1, 1e7) || !run || !text(run.key, 80) || !text(run.date, 40)
      || !num(run.secs, 1, 1e6) || !Array.isArray(splits) || splits.length !== 101
      || !splits.every((s, i) => num(s, i ? splits[i - 1] : 0, run.secs))) throw new RangeError('not a run');
  return { id, name: name.slice(0, 200), total, splits, run: { key: run.key, date: run.date, secs: run.secs } };
}

/** The times with one more run. The same list when that run is in it already. */
export function addRun(list: ClimbTimes[], { run, splits, ...climb }: NewRun): ClimbTimes[] {
  const old = list.find(c => c.id === climb.id);
  if (old?.runs.some(r => r.key === run.key)) return list;
  const runs = [...(old?.runs ?? []), run].sort((a, b) => a.secs - b.secs).slice(0, MAX_RUNS);     // a tie: the older one stays ahead
  const next = { ...climb, runs, splits: old && runs[0].key !== run.key ? old.splits : splits };
  return [next, ...list.filter(c => c !== old)].slice(0, MAX_CLIMBS);
}
