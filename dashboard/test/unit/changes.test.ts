// What changes from one workout step to the next, and when the countdown to it shows.
import { describe, expect, it } from 'vitest';
import type { Segment, Workout } from '../../src/types/workout';
import { changeSoon, stepChanges } from '../../src/workout/changes';
import { workoutAt } from '../../src/workout/workout';

const seg = (x: Partial<Segment> = {}): Segment => ({ dur: 60, lo: null, hi: null, unit: 'ftp', cad: null, name: 'Free ride', ...x });
const pow = (lo: number, hi = lo, x: Partial<Segment> = {}) => seg({ lo, hi, name: lo === hi ? 'Steady' : 'Ramp', ...x });
const says = (a: Segment, b?: Segment) => stepChanges(a, b, 200).map(c => `${c.what} ${c.from ? `${c.from} → ` : ''}${c.to}`);

describe('what changes', () => {
  it('any target: power, grade, speed, heart rate, cadence', () => {
    expect(says(pow(0.5), pow(1))).toEqual(['Power 100 → 200 W']);
    expect(says(seg({ grade: 0 }), seg({ grade: 6 }))).toEqual(['Grade 0 → 6 %']);
    expect(says(seg({ spd: 25 }), seg({ spd: 28 }))).toEqual(['Speed 25 → 28 km/h']);
    expect(says(seg({ hr: 130 }), seg({ hr: 115 }))).toEqual(['Heart rate 130 → 115 bpm']);
    expect(says(seg({ cad: 85 }), seg({ cad: 100 }))).toEqual(['Cadence 85 → 100 rpm']);
  });
  it('several at once, and only the ones that differ', () => {
    expect(says(pow(0.5, 0.5, { cad: 85, spd: 25 }), pow(1, 1, { cad: 95, spd: 25 }))).toEqual(['Power 100 → 200 W', 'Cadence 85 → 95 rpm']);
  });
  it('a target that starts or goes away', () => {
    expect(says(pow(1), pow(1, 1, { cad: 95 }))).toEqual(['Cadence 95 rpm']);
    expect(says(pow(1, 1, { cad: 95 }), pow(1))).toEqual(['Cadence free']);
    expect(says(pow(1), seg())).toEqual(['Power free']);
    expect(says(seg(), pow(0.5))).toEqual(['Power 100 W']);
  });
  it('nothing when the targets are the same, or there is no next step', () => {
    expect(says(pow(1), pow(1))).toEqual([]);
    expect(says(seg(), seg())).toEqual([]);
    expect(says(pow(1))).toEqual([]);
  });
  it('ramps: from where this one ends to where the next one starts', () => {
    expect(says(pow(0.5, 1), pow(1))).toEqual([]);                    // the ramp arrives there by itself
    expect(says(pow(0.5, 0.75), pow(0.75, 1))).toEqual([]);           // .erg files: one slope in pieces
    expect(says(pow(0.5, 0.75), pow(1))).toEqual(['Power 150 → 200 W']);
    expect(says(pow(0.5), pow(0.5, 1))).toEqual(['Power 100→200 W']);  // steady, then it starts to climb
  });
  it('watts from an .erg file and % of FTP are compared in watts', () => {
    expect(says(pow(200, 200, { unit: 'w' }), pow(1))).toEqual([]);
  });
  it('an effort without a number: max effort, the FTP test', () => {
    expect(says(pow(0.5), seg({ name: 'Max effort' }))).toEqual(['Power Max effort']);
    expect(says(pow(0.5), seg({ name: '20 min test', note: 'All out' }))).toEqual(['Power All out']);
    expect(says(seg(), seg({ note: 'All out' }))).toEqual(['Power All out']);
  });
});

describe('when it shows', () => {
  const wo = (...segs: Segment[]): Workout => ({ name: 't', segs, total: segs.reduce((t, s) => t + s.dur, 0) });
  const left = (w: Workout, t: number, secs = 10) => changeSoon(workoutAt(w, t, 200)!, secs, 200)?.left ?? null;
  const w = wo(seg({ spd: 25 }), seg({ spd: 28 }), seg({ spd: 28 }));
  it('in the last seconds of a step', () => {
    expect([49, 50, 59, 60].map(t => left(w, t))).toEqual([null, 10, 1, null]);
    expect([54, 55].map(t => left(w, t, 5))).toEqual([null, 5]);
  });
  it('not when it is off, nothing changes, or the workout ends', () => {
    expect(left(w, 59, 0)).toBeNull();
    expect(left(w, 119)).toBeNull();
    expect(left(w, 179)).toBeNull();
  });
  it('in a short interval only in its second half', () => {
    const s = wo(pow(1, 1, { dur: 15 }), pow(0.5, 0.5, { dur: 15 }));
    expect([7, 8, 14].map(t => left(s, t))).toEqual([null, 7, 1]);
  });
});
