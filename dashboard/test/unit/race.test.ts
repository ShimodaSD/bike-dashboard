// Racing your best time on a route (src/route/race.ts) and keeping the times (src/engine/climb-times.ts).
import { describe, expect, it } from 'vitest';
import { MAX_CLIMBS, MAX_RUNS, addRun, readRun, type NewRun } from '../../src/engine/climb-times';
import { climbId, fmtGap, ghostPlace, ghostTime, raceNow, routeSplits } from '../../src/route/race';
import { parseGpx, routeProgress } from '../../src/route/route';
import type { ClimbTimes, Sample } from '../../src/types/feed';
import { gpx } from '../fixtures/gpx';
import { ride } from '../fixtures/ride';

const ROUTE = parseGpx(gpx(1500, d => (d < 700 ? d * 0.08 : 56 + (d - 700) * 0.02), { name: 'Two parts' }));
const at = (hist: Sample[], n = hist.length, from = 0) => routeProgress(ROUTE, hist.slice(0, n), from, 75, 'virtual');
const times = (hist: Sample[], key = 'old'): ClimbTimes => {
  const splits = routeSplits(ROUTE, hist, 0, 75, 'virtual')!;
  return { id: climbId(ROUTE, 'virtual'), name: ROUTE.name, total: ROUTE.total, splits, runs: [{ key, date: '2026-12-01T18:00:00Z', secs: splits[100] }] };
};
const steady = (w: number, n = 900) => ride(Array(n).fill(w));

describe('splits', () => {
  it('101 times, never going back, ending with the time shown at the top', () => {
    const hist = steady(220), s = routeSplits(ROUTE, hist, 0, 75, 'virtual')!;
    expect(s).toHaveLength(101);
    expect(s[0]).toBe(0);
    expect(s.every((v, i) => !i || v >= s[i - 1])).toBe(true);
    expect(s[100]).toBe(at(hist).secs);
  });
  it('the same whether worked out at the top or long after it, and from later in a ride', () => {
    const hist = steady(220), top = at(hist).secs, s = routeSplits(ROUTE, hist, 0, 75, 'virtual');
    expect(routeSplits(ROUTE, hist.slice(0, top), 0, 75, 'virtual')).toEqual(s);
    expect(routeSplits(ROUTE, [...steady(90, 300), ...hist], 300, 75, 'virtual')).toEqual(s);
  });
  it('none before the end', () => {
    expect(routeSplits(ROUTE, steady(220, 60), 0, 75, 'virtual')).toBeNull();
  });
});

describe('the ghost', () => {
  const old = steady(220), best = times(old);
  it('is where the best run was at that second, to a few metres', () => {
    for (const n of [30, 90, 150, 200]) {
      expect(ghostPlace(best.splits, ROUTE.total, n)).toBeCloseTo(at(old, n).d, -1);
      expect(ghostTime(best.splits, ROUTE.total, at(old, n).d)).toBeCloseTo(n, 0);
    }
    expect(ghostPlace(best.splits, ROUTE.total, 5000)).toBe(ROUTE.total);
  });
  it('stronger is ahead, weaker is behind, the same ride is level', () => {
    const gap = (w: number) => raceNow(ROUTE, at(steady(w), 150), best, 'new').gap!;
    expect(gap(260)).toBeGreaterThan(5);
    expect(gap(180)).toBeLessThan(-5);
    expect(Math.abs(gap(220))).toBeLessThan(0.5);
    expect(raceNow(ROUTE, at(steady(260), 150), best, 'new').ghost!).toBeLessThan(at(steady(260), 150).d);
  });
  it('the gap at the end is the difference of the two times', () => {
    const run = at(steady(200));
    expect(raceNow(ROUTE, run, best, 'new').gap).toBe(best.runs[0].secs - run.secs);
  });
  it('no gap in the first metres, no ghost without a best time or once this run is the best', () => {
    expect(raceNow(ROUTE, at(old, 1), best, 'new').gap).toBeNull();
    expect(raceNow(ROUTE, at(old, 60), null, 'new')).toMatchObject({ ghost: null, gap: null, prev: null });
    const beaten = { ...best, runs: [{ key: 'new', date: '', secs: 100 }, ...best.runs] };
    expect(raceNow(ROUTE, at(old), beaten, 'new')).toMatchObject({ ghost: null, gap: null, prev: best.runs[0].secs });
  });
  it('gaps in words', () => {
    expect([fmtGap(12.4), fmtGap(-9.6), fmtGap(65)]).toEqual(['12 s', '10 s', '1:05']);
  });
});

describe('which route', () => {
  it('the same road under another name is the same; another road or speed is not', () => {
    const id = climbId(ROUTE, 'virtual');
    expect(climbId({ ...ROUTE, name: 'Renamed' }, 'virtual')).toBe(id);
    expect(climbId(ROUTE, 'trainer')).not.toBe(id);
    expect(climbId(parseGpx(gpx(1500, d => d * 0.05)), 'virtual')).not.toBe(id);
  });
});

describe('keeping the times', () => {
  const run = (key: string, secs: number, id = 'a'): NewRun =>
    ({ id, name: 'Climb', total: 1000, splits: Array.from({ length: 101 }, (_, i) => (i * secs) / 100), run: { key, date: '2026-12-01T18:00:00Z', secs } });
  it('fastest first, with the splits of the fastest', () => {
    let l = addRun([], run('1', 300));
    l = addRun(l, run('2', 280));
    l = addRun(l, run('3', 290));
    expect(l[0].runs.map(r => r.key)).toEqual(['2', '3', '1']);
    expect(l[0].splits[100]).toBe(280);
  });
  it('one run counts once, and a tie keeps the older one first', () => {
    const l = addRun([], run('1', 300));
    expect(addRun(l, run('1', 250))).toBe(l);
    expect(addRun(l, run('2', 300))[0].runs.map(r => r.key)).toEqual(['1', '2']);
  });
  it('keeps the fastest runs of each route, and the routes ridden last', () => {
    let l: ClimbTimes[] = [];
    for (let i = 0; i < MAX_RUNS + 5; i++) l = addRun(l, run(`${i}`, 400 - i));
    expect(l[0].runs).toHaveLength(MAX_RUNS);
    expect(l[0].runs[0].secs).toBe(400 - MAX_RUNS - 4);
    for (let i = 0; i < MAX_CLIMBS + 3; i++) l = addRun(l, run('x', 300, `climb ${i}`));
    expect(l).toHaveLength(MAX_CLIMBS);
    expect(l[0].id).toBe(`climb ${MAX_CLIMBS + 2}`);
  });
  it('refuses what is not a run', () => {
    const ok = run('1', 300);
    expect(readRun(JSON.stringify({ ...ok, extra: 1 }))).toEqual(ok);
    for (const bad of [{ ...ok, splits: [0, 300] }, { ...ok, splits: [...ok.splits].reverse() }, { ...ok, id: '' }, { ...ok, run: { ...ok.run, secs: -1 } },
                       { ...ok, run: null }, { ...ok, splits: ok.splits.map(s => s * 2) }])
      expect(() => readRun(JSON.stringify(bad))).toThrow();
  });
});
