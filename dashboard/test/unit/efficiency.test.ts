// Efficiency trend (src/log/efficiency.ts): which rides are compared, the six-week averages, the words.
import { describe, expect, it } from 'vitest';
import { efficiencyTrend, efficiencyWords } from '../../src/log/efficiency';
import { addDays, dayOf, entries, type GarminLogRide, type LoadCtx, type LogRide } from '../../src/log/load';

const TODAY = '2026-12-20';
const CTX: LoadCtx = { results: [], src: { mode: 'tests' }, ftp: 250, hr: null };
let id = 0;
// A steady hour `ago` days before TODAY.
const ride = (ago: number, over: Partial<LogRide> = {}): LogRide => ({
  id: `r${++id}`, start: `${addDays(TODAY, -ago)}T18:00:00`, secs: 3600, moving: 3600, km: 30, kj: 600,
  avg_w: 178, np_w: 180, max_w: 250, avg_hr: 135, max_hr: 150, hr_secs: 3600, best: {}, ftp_w: 250, kg: null, ...over });
const trend = (rides: LogRide[], garmin: GarminLogRide[] = []) => efficiencyTrend(entries(rides, garmin, CTX), TODAY);

describe('which rides are compared', () => {
  it('watts per bpm: NP ÷ average heart rate', () => {
    expect(trend([ride(0)]).rides[0]).toMatchObject({ ef: 180 / 135, skip: null, day: TODAY });
  });
  it('uneven rides are shown but not compared', () => {
    const t = trend([ride(3), ride(2), ride(1, { np_w: 210, avg_w: 170 })]);
    expect(t.rides.map(r => r.skip)).toEqual([null, null, 'surgy']);
  });
  it('nor are rides at another effort: more than 10 bpm from the usual heart rate', () => {
    const t = trend([ride(4), ride(3), ride(2), ride(1, { avg_hr: 145 }), ride(0, { avg_hr: 158, np_w: 230, avg_w: 228 })]);
    expect(t.band).toEqual([125, 145]);
    expect(t.rides.map(r => r.skip)).toEqual([null, null, null, null, 'hr']);
  });
  it('rides too short, without power, or with the heart rate missing for a while are left out', () => {
    expect(trend([ride(1, { moving: 1100 }), ride(2, { np_w: null, avg_w: null }), ride(3, { avg_hr: null, hr_secs: 0 }),
                  ride(4, { hr_secs: 600 })]).rides).toEqual([]);
  });
  it('and so are outdoor rides from Garmin', () => {
    const g: GarminLogRide = { id: 7, date: `${TODAY} 08:00:00`, name: 'Out', type: 'road_biking', duration_min: 60, distance_km: 30,
      avg_power_w: 178, np_w: 180, avg_hr: 135, tss: 50 };
    expect(trend([], [g]).rides).toEqual([]);
  });
});

describe('the trend', () => {
  const every = (from: number, to: number, np: number) => [from, (from + to) >> 1, to].map(a => ride(a, { np_w: np, avg_w: np - 2 }));
  it('the last six weeks against the six before', () => {
    const t = trend([...every(83, 43, 162), ...every(41, 0, 180)]);       // 42 days ago is in the weeks before
    expect(t.now).toEqual({ ef: 180 / 135, n: 3 });
    expect(t.before).toMatchObject({ n: 3 });
    expect(t.change).toBeCloseTo((180 / 162 - 1) * 100);
    expect(efficiencyWords(t)).toMatchObject({ tone: 'up' });
    expect(efficiencyWords(t).text).toContain('Up 11 %');
  });
  it('down, and about the same under 3 %', () => {
    expect(efficiencyWords(trend([...every(80, 50, 180), ...every(30, 1, 165)])).tone).toBe('down');
    expect(efficiencyWords(trend([...every(80, 50, 180), ...every(30, 1, 183)])).tone).toBe('same');
  });
  it('a harder ride does not count as an improvement', () => {
    const t = trend([...every(80, 50, 180), ...every(30, 1, 180), ...[5, 6, 7].map(a => ride(a, { np_w: 240, avg_w: 235, avg_hr: 160 }))]);
    expect(t.change).toBeCloseTo(0);
  });
  it('needs three rides, and says how many there are', () => {
    const t = trend([ride(3), ride(1)]);
    expect(t.now).toBeNull();
    expect(t.line.every(v => v === null)).toBe(true);
    expect(efficiencyWords(t).text).toContain('2 so far');
    const first = trend(every(30, 1, 180));
    expect(first.change).toBeNull();
    expect(efficiencyWords(first)).toMatchObject({ tone: 'none' });
  });
  it('the chart: from the first ride, six weeks at least and six months at most, up to today', () => {
    expect(trend([ride(3)]).days).toHaveLength(42);
    expect(trend([ride(99), ride(3)]).days).toHaveLength(100);
    const t = trend([ride(400), ride(182), ride(181), ride(3)]);
    expect(t.days).toHaveLength(182);
    expect(t.days[181]).toBe(TODAY);
    expect(t.rides.map(r => r.at)).toEqual([0, 178]);                     // the older two are before the chart
    expect(t.line[0]).toBeNull();
  });
  it('the line on the chart’s first day counts the rides just before it', () => {
    const t = trend([ride(190), ride(185), ride(181), ride(3)]);
    expect(t.line[0]).toBeCloseTo(180 / 135);
  });
  it('no rides at all', () => {
    expect(trend([])).toMatchObject({ rides: [], band: null, now: null, change: null });
    expect(dayOf(new Date(`${TODAY}T12:00:00`))).toBe(TODAY);
  });
});
