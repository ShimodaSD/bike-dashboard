// Spoken cues (src/voice/cues.ts): which lines are said when, and the speech queue (src/voice/speak.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuesBetween, dur, offLine, targetWords, PRI, VOICE_DEFAULT, type Frame, type VoiceSettings } from '../../src/voice/cues';
import { workoutAt } from '../../src/workout/workout';
import type { Segment, Workout } from '../../src/types/workout';
import type { TestProgress } from '../../src/ftp/ftp';

const ON: VoiceSettings = { ...VOICE_DEFAULT, on: true, every: 0 };
const FTP = 250;
const seg = (dur: number, lo: number | null, name: string, more: Partial<Segment> = {}): Segment =>
  ({ dur, lo, hi: lo, unit: 'ftp', cad: null, name, ...more });
const WO: Workout = { name: 'Test', total: 900, segs: [seg(300, 0.6, 'Warm-up'), seg(180, 1.12, 'Hard', { cad: 95 }), seg(420, 0.5, 'Easy')] };

// The ride `t` seconds in, recording, following WO from the start.
function frame(t: number, over: Partial<Frame> = {}): Frame {
  return { mode: 'recording', paused: false, t, laps: 1, lastLap: () => null, avgP: 200, avgHr: 140, ftp: null,
           wo: { name: WO.name, steps: WO.segs.length, total: WO.total, t, at: workoutAt(WO, t, FTP) }, ...over };
}
const lines = (prev: Frame | null, cur: Frame, cfg = ON, off: Parameters<typeof cuesBetween>[4] = null) =>
  cuesBetween(prev, cur, cfg, FTP, off).map(c => c.text);

describe('words', () => {
  it('says durations the way a person would', () => {
    expect(dur(1)).toBe('1 second');
    expect(dur(45)).toBe('45 seconds');
    expect(dur(60)).toBe('1 minute');
    expect(dur(180)).toBe('3 minutes');
    expect(dur(250)).toBe('4 minutes 10');
    expect(dur(3900)).toBe('1 hour 5 minutes');
  });
  it('says targets', () => {
    expect(targetWords(WO.segs[1], FTP)).toBe('280 watts, 95 rpm');
    expect(targetWords({ ...seg(60, 0.5, 'r'), hi: 1 }, FTP)).toBe('ramp 125 to 250 watts');
    expect(targetWords(seg(60, null, 'free'), FTP)).toBe('free ride');
    expect(targetWords(seg(60, null, 'x', { note: 'All out' }), FTP)).toBe('all out');
    expect(targetWords(seg(60, null, 'x', { grade: 6 }), FTP)).toBe('6 percent climb');
    expect(targetWords(seg(60, null, 'x', { grade: 0 }), FTP)).toBe('flat');
    expect(targetWords(seg(60, null, '20 min test', { note: 'All out' }), FTP)).toBe('as hard as you can hold to the end');
    expect(targetWords(seg(60, null, 'x', { hr: 140, spd: 30 }), FTP)).toBe('heart rate 140, 30 kilometres an hour');
  });
  it('says off target', () => {
    expect(offLine({ kind: 'low', v: 260, target: 280 })).toBe('Up 20 watts.');
    expect(offLine({ kind: 'high', v: 300, target: 280 })).toBe('Ease off 20 watts.');
    expect(offLine({ kind: 'cad-low', v: 80, target: 95 })).toBe('Cadence up, 95 rpm.');
  });
});

describe('when', () => {
  it('says nothing on the first check, so a reload mid-ride repeats nothing', () => {
    expect(lines(null, frame(300))).toEqual([]);
  });
  it('says nothing when off', () => {
    expect(lines(frame(299), frame(300), VOICE_DEFAULT)).toEqual([]);
  });
  it('says the ride start and the first step', () => {
    expect(lines(frame(0, { mode: 'ready', wo: null }), frame(0))).toEqual(['Ride started.', 'Step 1 of 3. 5 minutes, 150 watts.']);
  });
  it('says each new step once', () => {
    expect(lines(frame(299), frame(300))).toEqual(['Step 2 of 3. 3 minutes, 280 watts, 95 rpm.']);
    expect(lines(frame(300), frame(300))).toEqual([]);
    expect(lines(frame(300), frame(301))).toEqual([]);
  });
  it('warns 30 s before the next step, then counts down', () => {
    expect(lines(frame(269), frame(270))).toEqual(['30 seconds. Next: 280 watts, 95 rpm.']);
    expect(lines(frame(296), frame(297))).toEqual(['3']);              // into a harder step
    expect(lines(frame(297), frame(298))).toEqual(['2']);
    expect(lines(frame(298), frame(299))).toEqual(['1']);
    expect(lines(frame(298), frame(299), { ...ON, countdown: false })).toEqual([]);
    expect(lines(frame(478), frame(479))).toEqual([]);                  // not into an easier one
    expect(lines(frame(869), frame(870))).toEqual(['30 seconds to go in the workout.']);
  });
  it('says halfway and the end of the workout', () => {
    expect(lines(frame(449), frame(450))).toEqual(['30 seconds. Next: 125 watts.', 'Halfway.']);   // 30 s before step 3 too
    expect(lines(frame(899), frame(900))).toEqual(['Workout complete. Keep riding or press Finish.']);
  });
  it('says pause, resume and finish, and stays quiet while paused', () => {
    expect(lines(frame(100), frame(100, { paused: true }))).toEqual(['Paused.']);
    expect(lines(frame(269, { paused: true }), frame(270, { paused: true }))).toEqual([]);
    expect(lines(frame(100, { paused: true }), frame(100))).toEqual(['Resumed.']);
    expect(lines(frame(1500, { avgP: 212.4 }), frame(1500, { mode: 'finished', wo: null }))).toEqual(['Ride finished. 25 minutes, 212 watts average.']);
  });
  it('says the lap that just ended', () => {
    const lap = () => ({ n: 2, secs: 250, avgP: 251 });
    expect(lines(frame(500, { laps: 2 }), frame(501, { laps: 3, lastLap: lap }))).toEqual(['Lap 2. 4 minutes 10, 251 watts.']);
  });
  it('gives a summary every N minutes', () => {
    const cfg = { ...ON, every: 10 };
    expect(lines(frame(599, { wo: null }), frame(600, { wo: null }), cfg)).toEqual(['10 minutes. 200 watts average, heart rate 140.']);
    expect(lines(frame(600, { wo: null }), frame(601, { wo: null }), cfg)).toEqual([]);
  });
  it('speaks off target only when due, and not over a new step', () => {
    const off = { kind: 'low' as const, v: 250, target: 280 };
    expect(lines(frame(330), frame(331), ON, off)).toEqual(['Up 30 watts.']);
    expect(lines(frame(299), frame(300), ON, off)).toEqual(['Step 2 of 3. 3 minutes, 280 watts, 95 rpm.']);
    expect(lines(frame(330), frame(331), { ...ON, offTarget: false }, off)).toEqual([]);
  });
  it('coaches the FTP test', () => {
    const ft = (p: TestProgress, hide = false) => ({ ftp: { p, pace: 265, hide }, wo: null });
    const test = (into: number, avg = 262) => ({ phase: 'test' as const, into, left: 1200 - into, avg, ftp: Math.round(avg * 0.95) });
    expect(lines(frame(1499, ft({ phase: 'before', until: 1 })), frame(1500, ft(test(0)))))
      .toEqual(['Go: the 20 minutes start now. Start near 265 watts. You can raise it later.']);
    expect(lines(frame(1799, ft(test(299))), frame(1800, ft(test(300))))).toEqual(['5 minutes done. 262 watts average, FTP 249.']);
    expect(lines(frame(1799, ft(test(299), true)), frame(1800, ft(test(300), true)))).toEqual(['5 minutes done. 15 to go.']);
    expect(lines(frame(2399, ft(test(899))), frame(2400, ft(test(900))))).toEqual(['5 minutes left. If you have more, raise it now.']);
    expect(lines(frame(2639, ft(test(1139))), frame(2640, ft(test(1140))))).toEqual(['Last minute. Empty the tank.']);
    expect(lines(frame(2699, ft(test(1199))), frame(2700, ft({ phase: 'after' })))).toEqual(['Test done. FTP 249 watts. Spin easy, then finish.']);
    expect(lines(frame(1799, { ...ft(test(299)), avgP: 250 }), frame(1800, ft(test(300))), { ...ON, every: 10 }))   // no ride summary in the test
      .toEqual(['5 minutes done. 262 watts average, FTP 249.']);
  });
});

// ------------------------------------------------------------------ speech queue, against a fake speechSynthesis
class FakeUtterance { text: string; voice: unknown = null; lang = ''; rate = 1; volume = 1; onend: (() => void) | null = null; onerror: (() => void) | null = null; constructor(t: string) { this.text = t; } }
const synth = { speaking: false, pending: false, said: [] as FakeUtterance[], cancelled: 0,
  speak(u: FakeUtterance) { this.said.push(u); this.speaking = true; },
  cancel() { this.cancelled++; this.speaking = false; },
  getVoices: () => [], addEventListener() {}, removeEventListener() {} };

describe('speech queue', () => {
  let speak: typeof import('../../src/voice/speak');
  beforeEach(async () => {
    Object.assign(synth, { speaking: false, said: [], cancelled: 0 });
    vi.stubGlobal('speechSynthesis', synth);
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    vi.resetModules();
    speak = await import('../../src/voice/speak');
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const opts = { voice: '', rate: 1.1 };
  const texts = () => synth.said.map(u => u.text);

  it('joins the lines of one check into one utterance', () => {
    speak.say([{ text: 'Ride started.', pri: PRI.ride }, { text: 'Step 1 of 3.', pri: PRI.ride }], opts);
    expect(texts()).toEqual(['Ride started. Step 1 of 3.']);
    expect(synth.said[0].rate).toBe(1.1);
  });
  it('lets a higher line cut off a lower one', () => {
    speak.say([{ text: 'Up 20 watts.', pri: PRI.offTarget }], opts);
    speak.say([{ text: 'Step 2 of 3.', pri: PRI.step }], opts);
    expect(texts()).toEqual(['Up 20 watts.', 'Step 2 of 3.']);
    expect(synth.cancelled).toBe(1);
  });
  it('holds a lower line until the current one ends, keeping only the newest', () => {
    speak.say([{ text: 'Step 2 of 3.', pri: PRI.step }], opts);
    speak.say([{ text: 'Up 20 watts.', pri: PRI.offTarget }], opts);
    speak.say([{ text: 'Up 25 watts.', pri: PRI.offTarget }], opts);
    expect(texts()).toEqual(['Step 2 of 3.']);
    synth.speaking = false; synth.said[0].onend!();
    expect(texts()).toEqual(['Step 2 of 3.', 'Up 25 watts.']);
  });
});
