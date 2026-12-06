// Workout builder model: blocks -> the steps a ride follows, % FTP <-> watts, limits, .zwo export.
import { describe, expect, it } from 'vitest';
import {
  TEMPLATES, convertUnit, draftFrom, draftProblem, draftTime, newBlock, toWorkout, toZwo, zwoFileName, type Draft,
} from '../../src/builder/blocks';
import { parseWorkout } from '../../src/workout/workout';

const sweet = (): Draft => draftFrom(TEMPLATES.find(t => t.key === 'sweetspot')!, 'pct', 200);

describe('blocks to steps', () => {
  it('sweet spot: warm-up ramp, 3 efforts with rests, cool-down', () => {
    const wo = toWorkout(sweet());
    expect(wo.name).toBe('Sweet spot 3 × 10 min');
    expect(wo.segs.map(s => s.name)).toEqual(['Warm-up', 'Interval 1/3', 'Recovery', 'Interval 2/3', 'Recovery',
      'Interval 3/3', 'Recovery', 'Cool-down']);
    expect(wo.segs[0]).toMatchObject({ dur: 600, lo: 0.45, hi: 0.75, unit: 'ftp' });
    expect(wo.segs[1]).toMatchObject({ dur: 600, lo: 0.9, hi: 0.9 });
    expect(wo.segs[7]).toMatchObject({ lo: 0.65, hi: 0.45 });
    expect(wo.total).toBe(600 + 3 * 900 + 300);
    expect(draftTime(sweet())).toBe(wo.total);
  });

  it('watts stay watts; free ride has no target; no rest when it is 0 s', () => {
    const d: Draft = { name: ' ', unit: 'w', blocks: [
      { ...newBlock('free'), dur: 300, cad: 90 },
      { ...newBlock('intervals', 'w', 250), reps: 2, onDur: 30, onP: 400, offDur: 0 },
    ] };
    const wo = toWorkout(d);
    expect(wo.name).toBe('My workout');
    expect(wo.segs).toHaveLength(3);
    expect(wo.segs[0]).toMatchObject({ lo: null, hi: null, cad: 90, name: 'Free ride' });
    expect(wo.segs[1]).toMatchObject({ unit: 'w', lo: 400, hi: 400, dur: 30 });
  });

  it('switches units at the current FTP', () => {
    const w = convertUnit(sweet(), 'w', 250);
    expect(w.blocks[0]).toMatchObject({ from: 113, to: 188 });
    expect(w.blocks[1]).toMatchObject({ onP: 225, offP: 138 });
    expect(convertUnit(w, 'pct', 250).blocks[1]).toMatchObject({ onP: 90, offP: 55 });
  });
});

describe('heart-rate and speed targets', () => {
  it('heart rate: one bpm per step, ramps in steps of about a minute, no power', () => {
    const d = convertUnit(sweet(), 'bpm', 200);
    expect(d.blocks[1]).toMatchObject({ onP: 165, offP: 125, reps: 3, onDur: 600 });   // times kept
    const wo = toWorkout(d);
    const warm = wo.segs.filter(s => s.name === 'Warm-up');
    expect(warm.map(s => [s.dur, s.hr])).toEqual([[60, 110], [60, 113], [60, 117], [60, 120], [60, 123], [60, 127], [60, 130], [60, 133], [60, 137], [60, 140]]);
    expect(wo.segs.find(s => s.name === 'Interval 1/3')).toMatchObject({ hr: 165, lo: null, hi: null, dur: 600 });
    expect(wo.total).toBe(toWorkout(sweet()).total);
    expect(draftProblem({ ...d, blocks: [{ ...d.blocks[1], onP: 250 }] })).toBe('Block 1 (Intervals): The effort heart rate must be between 40 and 220 bpm.');
  });

  it('speed reads back from the .zwo', () => {
    const d = convertUnit(sweet(), 'kmh', 200);
    d.blocks[0].dur = 130;                                             // 2 steps: 65 s + 65 s
    const built = toWorkout(d), back = parseWorkout(toZwo(d, 200), 'x.zwo');
    expect(built.segs.slice(0, 2).map(s => [s.dur, s.spd])).toEqual([[65, 20], [65, 27]]);
    expect(back.segs.map(s => [s.dur, s.spd ?? null, s.lo])).toEqual(built.segs.map(s => [s.dur, s.spd ?? null, s.lo]));
    expect(toZwo(d, 200)).toContain('speed targets, which Zwift ignores');
  });

  it('back to power starts from fresh power targets', () => {
    const d = convertUnit(convertUnit(sweet(), 'bpm', 200), 'pct', 200);
    expect(d.blocks[1]).toMatchObject({ onP: 105, offP: 55, onDur: 600 });
  });
});

describe('limits', () => {
  it('names the first block with a problem', () => {
    const d = sweet();
    expect(draftProblem(d)).toBeNull();
    d.blocks[1] = { ...d.blocks[1], onP: null };
    expect(draftProblem(d)).toBe('Block 2 (Intervals): Set the effort power.');
    d.blocks[1] = { ...d.blocks[1], onP: 90, reps: 0 };
    expect(draftProblem(d)).toBe('Block 2 (Intervals): Repeats must be between 1 and 50.');
    d.blocks[0] = { ...d.blocks[0], dur: 0 };
    expect(draftProblem(d)).toBe('Block 1 (Warm-up): The time must be between 5 s and 6 h.');
    expect(draftProblem({ ...d, blocks: [] })).toBe('Add at least one block.');
    expect(draftProblem({ name: '', unit: 'pct', blocks: [{ ...newBlock('steady'), from: 400 }] }))
      .toBe('Block 1 (Steady): The power must be between 1 and 300 % FTP.');
  });
});

describe('.zwo export', () => {
  it('reads back as the same steps', () => {
    const d = sweet();
    d.blocks[1].cad = 95;
    d.blocks.splice(1, 0, { ...newBlock('free'), dur: 120 }, { ...newBlock('recovery'), dur: 60 });
    const back = parseWorkout(toZwo(d, 200), 'x.zwo');
    const built = toWorkout(d);
    expect(back.name).toBe(built.name);
    expect(back.total).toBe(built.total);
    expect(back.segs.map(s => [s.dur, s.lo, s.hi, s.cad || null])).toEqual(built.segs.map(s => [s.dur, s.lo, s.hi, s.cad || null]));
  });

  it('writes watts as a share of FTP and escapes the name', () => {
    const d: Draft = { name: 'A & B <hard>', unit: 'w', blocks: [{ ...newBlock('steady', 'w'), dur: 60, from: 300 }] };
    const z = toZwo(d, 250);
    expect(z).toContain('<name>A &amp; B &lt;hard&gt;</name>');
    expect(z).toContain('<SteadyState Duration="60" Power="1.2"/>');
    expect(parseWorkout(z, 'x.zwo').name).toBe('A & B <hard>');
    expect(zwoFileName({ ...d, name: 'Subida à Serra 3×' })).toBe('subida-a-serra-3.zwo');
  });
});
