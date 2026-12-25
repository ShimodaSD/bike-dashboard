// Training plan maths (src/plan/plan.ts): the days asked for, what goes to Claude, the answer as workouts.
import { describe, expect, it } from 'vitest';
import { toWorkout } from '../../src/builder/blocks';
import { hrZones } from '../../src/hr/zones';
import { entries, type LogRide } from '../../src/log/load';
import { PLAN_DEFAULT, blockWords, daysOf, draftLoad, fmtLong, planQuestion, sessionOf, weeksOf, type Rider } from '../../src/plan/plan';
import type { PlanBlock, PlanDay } from '../../src/types/coach';

const block = (over: Partial<PlanBlock>): PlanBlock => ({
  kind: 'steady', seconds: 0, from_pct: 0, to_pct: 0, repeats: 0, on_seconds: 0, on_pct: 0, off_seconds: 0, off_pct: 0, cadence_rpm: 0, ...over });
const SWEET: PlanBlock[] = [
  block({ kind: 'warmup', seconds: 600, from_pct: 45, to_pct: 75 }),
  block({ kind: 'intervals', repeats: 3, on_seconds: 600, on_pct: 90, off_seconds: 300, off_pct: 55 }),
  block({ kind: 'cooldown', seconds: 300, from_pct: 65, to_pct: 45 })];
const day = (blocks: PlanBlock[], over: Partial<PlanDay> = {}): PlanDay =>
  ({ date: '2026-12-25', effort: 'moderate', name: 'Sweet spot 3 x 10 min', why: 'Because.', blocks, ...over });

const logRide = (start: string, over: Partial<LogRide> = {}): LogRide => ({
  id: start, start, secs: 3600, moving: 3600, km: 30, kj: 700, avg_w: 190, np_w: 200, max_w: 400, avg_hr: 140, max_hr: 170,
  best: { 5: 400, 60: 320, 300: 260, 1200: 230 }, ftp_w: 200, kg: null, ...over });
const listOf = (rides: LogRide[]) => entries(rides, [], { results: [], src: { mode: 'tests' }, ftp: 200, hr: null });
const local = (day: string, h = 18) => new Date(`${day}T${String(h).padStart(2, '0')}:00:00`).toISOString();
const RIDER: Rider = { ftp: 200, kg: 72, hrZones: hrZones({ method: 'max', max: 190, lthr: null, lows: null }) };

describe('days', () => {
  it('today is one day; the week runs from today to Sunday', () => {
    expect(daysOf('day', '2026-12-25')).toEqual(['2026-12-25']);                                    // a Friday
    expect(daysOf('week', '2026-12-25')).toEqual(['2026-12-25', '2026-12-26', '2026-12-27']);
    expect(daysOf('week', '2026-12-28')).toHaveLength(7);                                           // Monday, over New Year
    expect(daysOf('week', '2026-12-28')[6]).toBe('2027-01-03');
    expect(daysOf('week', '2026-12-27')).toEqual(['2026-12-27']);                                   // Sunday
  });
});

describe('the question', () => {
  const rides = [logRide(local('2026-12-24', 23)), logRide(local('2026-12-21')), logRide(local('2026-12-20'))];
  const log = { list: listOf(rides), rides, results: [
    { id: 'a', date: '2026-09-01T10:00:00', ftp: 190, avg_w: 200 }, { id: 'b', date: '2026-11-01T10:00:00', ftp: 200, avg_w: 210 }] };
  const now = new Date('2026-12-25T09:00:00');

  it('marks the days the rider cannot ride, only for a week', () => {
    const prefs = { ...PLAN_DEFAULT, scope: 'week' as const, rideDays: [4, 6] };                    // Friday and Sunday
    expect(planQuestion(prefs, '', RIDER, true, log, now).days).toEqual([
      { date: '2026-12-25', weekday: 'Friday', can_ride: true }, { date: '2026-12-26', weekday: 'Saturday', can_ride: false },
      { date: '2026-12-27', weekday: 'Sunday', can_ride: true }]);
    expect(planQuestion({ ...prefs, scope: 'day', rideDays: [] }, '', RIDER, true, log, now).days[0].can_ride).toBe(true);
  });

  it('carries the training load, the rider and what they typed', () => {
    const q = planQuestion({ ...PLAN_DEFAULT, minutes: 45, goal: 'ftp' }, '  heavy legs ', RIDER, true, log, now);
    expect(q.request).toEqual({ scope: 'today', minutes: 45, goal: 'Raise my FTP', note: 'heavy legs' });
    expect(q.rider).toMatchObject({ ftp_w: 200, ftp_set: true, weight_kg: 72, best_power_w: { '5 s': 400, '20 min': 230 } });
    expect(q.rider.ftp_tests).toEqual([{ date: '2026-11-01', ftp_w: 200 }, { date: '2026-09-01', ftp_w: 190 }]);
    expect(q.rider.hr_zones?.[0]).toBe('Z1 Warm up: < 114 bpm');
    expect(q.training_log?.today?.fitness).toBeGreaterThan(0);
    expect(q.training_log?.weeks.at(-1)).toEqual({ from: '2026-12-21', rides: 2, minutes: 120, load: 200 });
    expect(q.training_log?.weeks.at(-2)).toMatchObject({ from: '2026-12-14', rides: 1 });           // Sunday belongs to the week before
  });

  it('gives each ride the date the rider rode it on, also late in the evening', () => {
    expect(planQuestion(PLAN_DEFAULT, '', RIDER, true, log, now).training_log?.rides[0]).toMatchObject({ day: '2026-12-24', weekday: 'Thursday', tss: 100 });
  });

  it('goes without the training log when it could not be read', () => {
    const q = planQuestion(PLAN_DEFAULT, '', RIDER, false, null, now);
    expect(q.training_log).toBeNull();
    expect(q.rider).toMatchObject({ ftp_set: false, ftp_tests: [], best_power_w: null });
  });

  it('counts six weeks, empty ones too', () => {
    const w = weeksOf(log.list, '2026-12-25');
    expect(w.map(x => x.from)).toEqual(['2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21']);
    expect(w[0]).toEqual({ from: '2026-11-16', rides: 0, minutes: 0, load: 0 });
  });
});

describe('the answer', () => {
  it('a session becomes the same workout the builder makes', () => {
    const s = sessionOf(day(SWEET))!;
    expect(s.problem).toBeNull();
    expect(s.secs).toBe(3600);
    const wo = toWorkout(s.draft);
    expect(wo.name).toBe('Sweet spot 3 x 10 min');
    expect(wo.segs).toHaveLength(8);
    expect(wo.segs[0]).toMatchObject({ dur: 600, lo: 0.45, hi: 0.75, unit: 'ftp', cad: null });
    expect(wo.segs[1]).toMatchObject({ dur: 600, lo: 0.9, hi: 0.9 });
  });

  it('a rest day has no session', () => expect(sessionOf(day([]))).toBeNull());

  it.each([
    ['no power', [block({ seconds: 600 })], /between 1 and 300/],
    ['far too hard', [block({ kind: 'intervals', repeats: 4, on_seconds: 30, on_pct: 260, off_seconds: 60, off_pct: 50 })], /more than 200 %/],
    ['a warm-up that ends far too hard', [block({ kind: 'warmup', seconds: 600, from_pct: 50, to_pct: 201 })], /more than 200 %/],
    ['no time', [block({ from_pct: 60 })], /time must be between/],
    ['too many repeats', [block({ kind: 'intervals', repeats: 500, on_seconds: 30, on_pct: 100 })], /Repeats/],
    ['a cadence nobody rides', [block({ seconds: 600, from_pct: 60, cadence_rpm: 300 })], /Cadence/],
  ])('refuses a session with %s', (_, blocks, msg) => {
    expect(sessionOf(day(blocks as PlanBlock[]))!.problem).toMatch(msg as RegExp);
  });

  it('efforts without a rest between are fine', () => {
    const s = sessionOf(day([block({ kind: 'intervals', repeats: 2, on_seconds: 300, on_pct: 100 })]))!;
    expect(s.problem).toBeNull();
    expect(toWorkout(s.draft).segs).toHaveLength(2);
  });

  it('works out the load itself: an hour at FTP is 100', () => {
    const load = (blocks: PlanBlock[]) => draftLoad(sessionOf(day(blocks))!.draft);
    expect(load([block({ seconds: 3600, from_pct: 100 })])).toBe(100);
    expect(load([block({ seconds: 3600, from_pct: 70 })])).toBe(49);
    expect(load([block({ kind: 'free', seconds: 3600 })])).toBe(36);
  });

  it('says the blocks in watts', () => {
    const words = sessionOf(day([...SWEET, block({ kind: 'steady', seconds: 90, from_pct: 60, cadence_rpm: 95 }), block({ kind: 'free', seconds: 45 })]))!
      .draft.blocks.map(b => blockWords(b, 200));
    expect(words).toEqual(['Warm-up 10 min, 90 to 150 W', '3 × 10 min at 180 W, 5 min at 110 W between', 'Cool-down 5 min, 130 to 90 W',
                           'Steady 1 min 30 s at 120 W, 95 rpm', 'Free ride 45 s, your pace']);
    expect([fmtLong(2700), fmtLong(3600), fmtLong(5400)]).toEqual(['45 min', '1 h', '1 h 30 min']);
  });
});
