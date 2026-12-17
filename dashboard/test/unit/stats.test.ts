// Stats page: how precisely a ride followed its workout (stats/analysis.ts).
import { describe, expect, it } from 'vitest';
import { planVsRide, samplesOfCsv, smoothPower, targetSeries } from '../../src/stats/analysis';
import { reviewWorkout } from '../../src/review/review';
import type { Segment, Workout } from '../../src/types/workout';
import { ride } from '../fixtures/ride';

const FTP = 200;
const seg = (dur: number, lo: number | null, over: Partial<Segment> = {}): Segment =>
  ({ dur, lo, hi: lo, unit: 'ftp', cad: null, name: 'Steady', ...over });
const wo = (...segs: Segment[]): Workout => ({ name: 'Test', segs, total: segs.reduce((t, s) => t + s.dur, 0) });
const fill = (w: number, n: number) => Array<number>(n).fill(w);

describe('plan vs ride', () => {
  it('a ride right on the targets is 100 % precise and matches the plan totals', () => {
    const w = wo(seg(600, 0.5), seg(600, 1));
    const f = planVsRide(ride([...fill(100, 600), ...fill(200, 600)]), w, FTP);
    expect(f.score).toBe(100);
    expect(f.completePct).toBe(100);
    expect(f.stepsDone).toBe(2);
    expect(f.plan.avgW).toBeCloseTo(150);
    expect(f.actual.avgW).toBeCloseTo(150);
    expect(f.plan.tss).toBeCloseTo(f.actual.tss!, 0);
    expect(f.planTiz[0]).toBe(600);                          // 100 W: Z1
    expect(f.actualTiz).toEqual(f.planTiz);
  });

  it('agrees with the Ride review on the share on target', () => {
    const w = wo(seg(300, 0.6), seg(300, 1.1), seg(300, 0.6));
    const hist = ride([...fill(120, 300), ...fill(190, 300), ...fill(130, 300)]);
    expect(planVsRide(hist, w, FTP).overall.power!.onPct).toBeCloseTo(reviewWorkout(hist, w, FTP)!.onPct);
  });

  it('splits misses into below and above, with the average miss and bias', () => {
    const w = wo(seg(400, 1), seg(400, 1));
    const f = planVsRide(ride([...fill(150, 400), ...fill(250, 400)]), w, FTP);
    const p = f.overall.power!;
    expect(p.onPct).toBe(0);
    expect(p.underPct).toBeCloseTo(50);
    expect(p.overPct).toBeCloseTo(50);
    expect(p.err).toBeCloseTo(50);
    expect(p.avg - p.target).toBeCloseTo(0);
    expect(f.steps[0].fits.power!.avg).toBeCloseTo(150);
  });

  it('leaves each step’s first seconds out, and marks steps not ridden', () => {
    const w = wo(seg(100, 1), seg(100, 0.5), seg(100, 1));
    const f = planVsRide(ride([...fill(200, 100), ...fill(100, 50)]), w, FTP);
    expect(f.steps[0].fits.power!.n).toBe(90);
    expect(f.steps.map(s => s.status)).toEqual(['done', 'partial', 'skipped']);
    expect(f.completePct).toBeCloseTo(50);
  });

  it('judges cadence and heart rate targets too, heart rate after 30 s', () => {
    const w = wo(seg(200, null, { cad: 90, hr: 150 }));
    const f = planVsRide(ride(fill(150, 200), { cadence_rpm: 92, heart_rate_bpm: 140 }), w, FTP);
    expect(f.overall.cad!.onPct).toBe(100);
    expect(f.overall.hr!.onPct).toBe(0);
    expect(f.overall.hr!.n).toBe(170);
    expect(f.overall.power).toBeUndefined();
    expect(f.score).toBe(50);                                   // no power target: mean of the others
    expect(f.plan.tss).toBeNull();                              // free-ride power: no planned totals
  });

  it('a step not ridden still shows its planned target', () => {
    const f = planVsRide(ride(fill(200, 100)), wo(seg(100, 1), seg(100, 0.6), seg(100, null)), FTP);
    expect(f.steps[1].fits.power).toBeUndefined();
    expect(f.steps[1].target).toBeCloseTo(120);
    expect(f.steps[2].target).toBeNull();
  });

  it('doesn’t judge cadence on a ride with no cadence at all', () => {
    const f = planVsRide(ride(fill(200, 200), { cadence_rpm: 0 }), wo(seg(200, 1, { cad: 90 })), FTP);
    expect(f.overall.cad).toBeUndefined();
    expect(f.score).toBe(100);
  });

  it('a saved ride keeps its recorded seconds in order, a pause isn’t filled in', () => {
    const h = samplesOfCsv([{ t: 0, power: 100 }, { t: 1, power: 110 }, { t: 9, power: 300 }]);
    expect(h.map(s => s.power_w)).toEqual([100, 110, 300]);
    expect(h[2].t).toBe(2);
  });

  it('steps of a fraction of a second are put on whole seconds', () => {
    const f = planVsRide(ride(fill(200, 300)), wo(seg(79.8, 1), seg(220.2, 1)), FTP);
    expect(f.total).toBe(300);
    expect(f.steps[1].fits.power!.n).toBeGreaterThan(200);
  });

  it('ramps and watt targets', () => {
    expect(targetSeries(wo(seg(10, 0.5, { hi: 1 })), FTP)[5]).toBeCloseTo(150);
    expect(targetSeries(wo(seg(10, 180, { unit: 'w' })), FTP)[0]).toBe(180);
  });

  it('smooths power over 5 s', () => {
    expect(smoothPower(ride([0, 0, 0, 0, 500, 500]), 5).slice(-1)[0]).toBe(200);
  });
});
