// Efficiency trend: watts per heartbeat (NP ÷ average heart rate, the "Efficiency" of the Stats page)
// from ride to ride. More power at the same heart rate means a better aerobic engine. Pure, so it is
// tested on its own (test/unit/efficiency.test.ts).
//
// The number also rises when a ride is simply harder, so rides are only compared like with like:
//   steady       NP ÷ average power up to 1.1, 20 minutes or more (the rule for heart-rate drift)
//   same effort  average heart rate within 10 bpm of the usual one (the median of the steady rides)
//   on the trainer   outdoors another power meter, wind and coasting change the number
// The trend is the average of those rides over the last six weeks, against the six weeks before.
import { STEADY_MIN_S, STEADY_VI } from '../review/review';
import { addDays, type Entry } from './load';

export const EF_WEEKS = 6;                          // one ride says little (heat, sleep, coffee): average these weeks
export const EF_MIN_RIDES = 3;                      // and at least this many rides
export const HR_BAND = 10;                          // bpm either side of the usual heart rate
export const EF_CHANGE = 3;                         // %: a smaller difference is "about the same"
const WINDOW = EF_WEEKS * 7;
const MIN_DAYS = WINDOW, MAX_DAYS = 26 * 7;         // the chart: from the first ride, six months at most
const HR_COVER = 0.8;                               // of the moving time needs a heart rate

export interface EfRide {
  key: string; day: string;
  at: number;                                       // day on the chart (0 = its first day; negative: before it)
  ef: number; np: number; hr: number; secs: number;
  skip: 'surgy' | 'hr' | null;                      // why it isn't compared; null: it counts
}
export interface EfAvg { ef: number; n: number }
export interface EfTrend {
  days: string[];                                   // the chart's days, oldest first, up to today
  rides: EfRide[];                                  // the rides on it, oldest first
  band: [number, number] | null;                    // heart rates compared, bpm
  line: (number | null)[];                          // six-week average each day (null: too few rides)
  now: EfAvg | null; before: EfAvg | null;          // the last six weeks, the six before
  change: number | null;                            // %, now against before
  counted: number;                                  // rides that count in the last six weeks
}

function median(v: number[]) {
  const s = [...v].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const dayNo = (day: string) => { const [y, m, d] = day.split('-').map(Number); return Date.UTC(y, m - 1, d) / 86400e3; };

export function efficiencyTrend(list: Entry[], today: string): EfTrend {
  const t0 = dayNo(today);
  const all = list.flatMap(e => {
    const r = e.ride;
    if (!r?.np_w || !r.avg_w || !r.avg_hr || r.moving < STEADY_MIN_S || dayNo(e.day) > t0) return [];
    if (r.hr_secs != null && r.hr_secs < HR_COVER * r.moving) return [];      // the strap was off for much of it
    return [{ key: e.key, day: e.day, ago: t0 - dayNo(e.day), ef: r.np_w / r.avg_hr, np: r.np_w, hr: r.avg_hr, secs: r.secs,
              steady: r.np_w / r.avg_w <= STEADY_VI }];
  }).sort((a, b) => b.ago - a.ago);

  const n = Math.min(MAX_DAYS, Math.max(MIN_DAYS, (all[0]?.ago ?? 0) + 1));
  const steady = all.filter(r => r.steady && r.ago < n).map(r => r.hr);
  const usual = steady.length ? Math.round(median(steady)) : null;
  const rides = all.map(({ ago, steady: ok, ...r }): EfRide => ({ ...r, at: n - 1 - ago,
    skip: !ok ? 'surgy' : usual === null || Math.abs(r.hr - usual) > HR_BAND ? 'hr' : null }));

  const counts = rides.filter(r => !r.skip);
  const inWeeks = (end: number) => counts.filter(r => r.at <= end && r.at > end - WINDOW);
  const avgAt = (end: number): EfAvg | null => {
    const w = inWeeks(end);
    return w.length < EF_MIN_RIDES ? null : { ef: w.reduce((t, r) => t + r.ef, 0) / w.length, n: w.length };
  };
  const now = avgAt(n - 1), before = avgAt(n - 1 - WINDOW);
  return {
    days: Array.from({ length: n }, (_, i) => addDays(today, i - n + 1)),
    rides: rides.filter(r => r.at >= 0),
    band: usual === null ? null : [usual - HR_BAND, usual + HR_BAND],
    line: Array.from({ length: n }, (_, i) => avgAt(i)?.ef ?? null),
    now, before, change: now && before ? (now.ef / before.ef - 1) * 100 : null,
    counted: inWeeks(n - 1).length,
  };
}

// What the trend says, in a sentence.
export interface EfWords { tone: 'up' | 'same' | 'down' | 'none'; text: string }
export function efficiencyWords(t: EfTrend): EfWords {
  if (!t.now) return { tone: 'none', text: `A trend needs ${EF_MIN_RIDES} steady rides at a similar heart rate within ${EF_WEEKS} weeks: `
    + `${t.counted ? `${t.counted} so far` : 'none yet'}.` };
  if (t.change === null) return { tone: 'none', text: `Your average over the last ${t.now.n} steady rides. `
    + `The weeks before have fewer than ${EF_MIN_RIDES} to compare it with.` };
  const c = Math.round(Math.abs(t.change));
  if (t.change >= EF_CHANGE) return { tone: 'up', text: `Up ${c} % on the ${EF_WEEKS} weeks before: more power at the same heart rate, so your aerobic fitness is improving.` };
  if (t.change <= -EF_CHANGE) return { tone: 'down', text: `Down ${c} % on the ${EF_WEEKS} weeks before: less power at the same heart rate. Tiredness, heat, illness or time off can all do this.` };
  return { tone: 'same', text: `About the same as the ${EF_WEEKS} weeks before: your aerobic fitness is holding.` };
}
