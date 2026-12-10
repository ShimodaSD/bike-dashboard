// Training log maths (src/log/load.ts): ride load, fitness / fatigue / form, power curve.
import { describe, expect, it } from 'vitest';
import { entries, entryOfGarmin, entryOfRide, formWords, ftpFor, ftpHint, loadByDay, logContext, powerCurve,
  thresholdHr, type Entry, type GarminLogRide, type LoadCtx, type LogRide } from '../../src/log/load';
import type { FtpResult } from '../../src/types/feed';
import { HR_DEFAULT } from '../../src/hr/zones';

const ride = (over: Partial<LogRide> = {}): LogRide => ({
  id: 'x2max_1/session_1hz.csv', start: '2026-12-01T18:00:00+00:00', secs: 3600, moving: 3600, km: 30, kj: 700,
  avg_w: 190, np_w: 200, max_w: 400, avg_hr: 140, max_hr: 170, best: { 5: 400, 60: 320, 300: 260, 1200: 230 },
  ftp_w: null, kg: null, ...over });
const test = (date: string, ftp: number): FtpResult => ({ id: date, date, ftp, avg_w: ftp / 0.95 });
const CTX: LoadCtx = { results: [], src: { mode: 'tests' }, ftp: 250, hr: null };

describe('FTP for a ride', () => {
  const start = new Date('2026-12-01T18:00:00Z');
  const tests = [test('2026-10-01T10:00:00', 230), test('2026-11-20T10:00:00', 240), test('2026-12-05T10:00:00', 260)];
  it('takes the FTP saved with the ride first', () => {
    expect(ftpFor(start, 255, tests, { mode: 'fixed', w: 200 }, 250)).toEqual({ ftp: 255, how: 'saved' });
  });
  it('else the FTP test in effect that day', () => {
    expect(ftpFor(start, null, tests, { mode: 'tests' }, 250)).toEqual({ ftp: 240, how: 'test' });
  });
  it('else today’s FTP, marked as an estimate', () => {
    expect(ftpFor(new Date('2026-01-01'), null, tests, { mode: 'tests' }, 250)).toEqual({ ftp: 250, how: 'current' });
  });
  it('or the FTP the rider picked', () => {
    expect(ftpFor(start, null, tests, { mode: 'fixed', w: 210 }, 250)).toEqual({ ftp: 210, how: 'fixed' });
  });
});

describe('a ride’s load', () => {
  it('1 hour at NP = FTP is 100', () => {
    const e = entryOfRide(ride({ np_w: 250 }), CTX);
    expect(e.tss).toBeCloseTo(100);
    expect(e.how).toBe('current');
  });
  it('uses the saved FTP', () => {
    expect(entryOfRide(ride({ np_w: 200, ftp_w: 200 }), CTX)).toMatchObject({ how: 'saved', ftp: 200 });
  });
  it('falls back to heart rate without power', () => {
    const hr = { ...HR_DEFAULT, method: 'lthr' as const, lthr: 160 };
    const e = entryOfRide(ride({ np_w: null, avg_w: null, avg_hr: 160 }), { ...CTX, hr });
    expect(e.tss).toBeCloseTo(100);
    expect(e.how).toBe('hr');
    expect(entryOfRide(ride({ np_w: null, avg_hr: 160 }), CTX).tss).toBeNull();     // no threshold heart rate set
  });
  it('threshold heart rate: set, or 90 % of max', () => {
    expect(thresholdHr({ ...HR_DEFAULT, lthr: 165 })).toBe(165);
    expect(thresholdHr({ ...HR_DEFAULT, max: 190 })).toBe(171);
    expect(thresholdHr(HR_DEFAULT)).toBeNull();
  });
  it('Garmin rides use Garmin’s TSS, else power, else heart rate', () => {
    const g: GarminLogRide = { id: 7, date: '2026-12-02 08:00:00', name: 'Morning ride', type: 'road_biking',
      duration_min: 120, distance_km: 60, avg_power_w: null, np_w: null, avg_hr: null, tss: 88 };
    expect(entryOfGarmin(g, CTX)).toMatchObject({ tss: 88, how: 'garmin', day: '2026-12-02', from: 'garmin' });
    expect(entryOfGarmin({ ...g, tss: null, np_w: 250 }, CTX).tss).toBeCloseTo(200);
    expect(entryOfGarmin({ ...g, tss: null }, CTX).tss).toBeNull();
  });
  it('lists both, newest first', () => {
    const g: GarminLogRide = { id: 7, date: '2026-12-02 08:00:00', name: 'Out', type: 'road_biking', duration_min: 60,
      distance_km: 30, avg_power_w: null, np_w: null, avg_hr: null, tss: 50 };
    expect(entries([ride()], [g], CTX).map(e => e.from)).toEqual(['garmin', 'here']);
  });
});

const on = (day: string, tss: number) => ({ day, tss, when: new Date(`${day}T12:00:00`) }) as Entry;

describe('fitness, fatigue and form', () => {
  it('one ride: fitness +1/42, fatigue +1/7 of it, form the next day', () => {
    const d = loadByDay([on('2026-12-01', 100)], '2026-12-02', 2);
    expect(d[0]).toMatchObject({ day: '2026-12-01', tss: 100, form: 0 });
    expect(d[0].fitness).toBeCloseTo(100 / 42);
    expect(d[0].fatigue).toBeCloseTo(100 / 7);
    expect(d[1].form).toBeCloseTo(100 / 42 - 100 / 7);
  });
  it('the same load every day: fitness and fatigue settle on it, form goes to 0', () => {
    const list = Array.from({ length: 400 }, (_, i) => on(new Date(2025, 0, 1 + i).toLocaleDateString('sv'), 60));
    const last = loadByDay(list, new Date(2025, 0, 400).toLocaleDateString('sv'), 1)[0];
    expect(last.fitness).toBeCloseTo(60, 1);
    expect(last.fatigue).toBeCloseTo(60, 1);
    expect(last.form).toBeCloseTo(0, 1);
  });
  it('rides from long ago still build up fitness, but only the last days are returned', () => {
    const d = loadByDay([on('2026-01-01', 100), on('2026-12-01', 100)], '2026-12-10', 90);
    expect(d).toHaveLength(90);
    expect(d[d.length - 1].day).toBe('2026-12-10');
  });
  it('two rides on one day add up', () => {
    expect(loadByDay([on('2026-12-01', 40), on('2026-12-01', 60)], '2026-12-01', 1)[0].tss).toBe(100);
  });
  it('says what the form means', () => {
    expect(formWords(0, 0).band).toBe('none');
    expect(formWords(30, 50).band).toBe('rested');
    expect(formWords(10, 50).band).toBe('fresh');
    expect(formWords(-5, 50).band).toBe('neutral');
    expect(formWords(-20, 50).band).toBe('productive');
    expect(formWords(-40, 50).band).toBe('overreaching');
  });
});

describe('power curve', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const rides = [ride({ start: '2026-12-01T18:00:00Z', best: { 5: 500, 1200: 240 } }),
                 ride({ start: '2026-06-01T18:00:00Z', best: { 5: 700, 1200: 270 } })];
  it('best in the last 6 weeks and ever', () => {
    const c = powerCurve(rides, now);
    expect(c.find(p => p.secs === '5')).toMatchObject({ recent: { w: 500 }, best: { w: 700 } });
    expect(c.find(p => p.secs === '3600')).toMatchObject({ recent: null, best: null });
  });
  it('suggests an FTP only when the recent 20 min says it is clearly too low', () => {
    const c = powerCurve(rides, now);                     // 240 W × 0.95 = 228
    expect(ftpHint(c, 250)).toBeNull();
    expect(ftpHint(c, 215)).toBe(230);
  });
});

it('gives Ask Claude the last weeks and today', () => {
  const list = entries([ride()], [], CTX);
  const ctx = logContext(list, loadByDay(list, '2026-12-10'), new Date('2026-12-10T12:00:00Z'));
  expect(ctx.today?.fitness).toBeGreaterThan(0);
  expect(ctx.rides).toHaveLength(1);
  expect(ctx.rides[0]).toMatchObject({ minutes: 60, how: 'current' });
});
