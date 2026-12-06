// Workout builder model: a workout made of simple blocks (warm-up, steady, intervals, recovery,
// cool-down, free ride), turned into the same Workout a .zwo file gives (types/workout.ts), so the
// workout band, beeps, chart targets and trainer control follow it unchanged. Also writes a .zwo.
// The target is power (% FTP or watts), heart rate (bpm) or speed (km/h), for the whole workout;
// the draft keeps whole numbers (75 = 75 %). A heart-rate or speed warm-up / cool-down climbs in
// steps of about a minute, as those targets are one number per step.
import type { Segment, Workout } from '../types/workout';

export type BlockKind = 'warmup' | 'steady' | 'intervals' | 'recovery' | 'cooldown' | 'free';
export type TargetUnit = 'pct' | 'w' | 'bpm' | 'kmh';
export const isPower = (u: TargetUnit) => u === 'pct' || u === 'w';

export const UNITS: Record<TargetUnit, { label: string; what: string; suffix: string; min: number; max: number }> = {
  pct: { label: '% FTP', what: 'power', suffix: '% FTP', min: 1, max: 300 },
  w: { label: 'Watts', what: 'power', suffix: 'W', min: 1, max: 2000 },
  bpm: { label: 'Heart rate', what: 'heart rate', suffix: 'bpm', min: 40, max: 220 },
  kmh: { label: 'Speed', what: 'speed', suffix: 'km/h', min: 3, max: 80 },
};

// One block. dur is used by every kind but intervals; from/to by warm-up and cool-down (a ramp),
// from alone by steady and recovery; the on/off fields by intervals. Targets are in the draft's
// unit. null = left empty.
export interface Block {
  id: string;
  kind: BlockKind;
  dur: number;                 // s
  from: number | null;         // target at the start
  to: number | null;           // target at the end (ramps)
  reps: number | null;
  onDur: number;               // s
  onP: number | null;
  offDur: number;              // s, 0 = no recovery between
  offP: number | null;
  cad: number | null;          // rpm, optional
}

export interface Draft { name: string; unit: TargetUnit; blocks: Block[] }
export interface SavedWorkout { id: string; draft: Draft; saved: number }

export const KIND_NAME: Record<BlockKind, string> = {
  warmup: 'Warm-up', steady: 'Steady', intervals: 'Intervals', recovery: 'Recovery', cooldown: 'Cool-down', free: 'Free ride',
};
export const KINDS: BlockKind[] = ['warmup', 'steady', 'intervals', 'recovery', 'cooldown', 'free'];

export const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

// Starting targets per unit: warm-up from/to, steady, interval effort/rest, recovery, cool-down from/to.
const START: Record<'pct' | 'bpm' | 'kmh', { warm: [number, number]; steady: number; on: number; off: number; rec: number; cool: [number, number] }> = {
  pct: { warm: [45, 75], steady: 75, on: 105, off: 55, rec: 50, cool: [70, 45] },
  bpm: { warm: [110, 140], steady: 145, on: 165, off: 125, rec: 120, cool: [135, 105] },
  kmh: { warm: [20, 27], steady: 28, on: 34, off: 22, rec: 20, cool: [25, 18] },
};

// The target fields of a new block, in `unit`.
function startTargets(kind: BlockKind, unit: TargetUnit, ftp: number): Pick<Block, 'from' | 'to' | 'onP' | 'offP'> {
  const v = START[unit === 'w' ? 'pct' : unit];
  const p = (x: number) => (unit === 'w' ? Math.round((x / 100) * ftp) : x);
  const none = { from: null, to: null, onP: null, offP: null };
  switch (kind) {
    case 'warmup': return { ...none, from: p(v.warm[0]), to: p(v.warm[1]) };
    case 'steady': return { ...none, from: p(v.steady) };
    case 'intervals': return { ...none, onP: p(v.on), offP: p(v.off) };
    case 'recovery': return { ...none, from: p(v.rec) };
    case 'cooldown': return { ...none, from: p(v.cool[0]), to: p(v.cool[1]) };
    case 'free': return none;
  }
}

// A new block with sensible values, in the draft's unit.
export function newBlock(kind: BlockKind, unit: TargetUnit = 'pct', ftp = 200): Block {
  const base: Block = { id: newId(), kind, dur: 600, reps: null, onDur: 0, offDur: 0, cad: null,
                        ...startTargets(kind, unit, ftp) };
  switch (kind) {
    case 'intervals': return { ...base, dur: 0, reps: 5, onDur: 180, offDur: 120 };
    case 'recovery': case 'cooldown': return { ...base, dur: 300 };
    default: return base;
  }
}

// Ready-made starting points (in % FTP), for someone who doesn't know where to begin.
export interface Template { key: string; name: string; about: string; blocks: () => Block[] }
const b = (kind: BlockKind, over: Partial<Block>): Block => ({ ...newBlock(kind), ...over });
export const TEMPLATES: Template[] = [
  { key: 'endurance', name: 'Endurance 45 min', about: 'Easy, steady riding',
    blocks: () => [b('warmup', { dur: 600, from: 45, to: 70 }), b('steady', { dur: 1800, from: 68 }), b('cooldown', { dur: 300, from: 65, to: 45 })] },
  { key: 'sweetspot', name: 'Sweet spot 3 × 10 min', about: 'Hard but sustainable, builds FTP',
    blocks: () => [b('warmup', { dur: 600, from: 45, to: 75 }), b('intervals', { reps: 3, onDur: 600, onP: 90, offDur: 300, offP: 55 }),
                   b('cooldown', { dur: 300, from: 65, to: 45 })] },
  { key: 'vo2', name: 'VO2 max 5 × 3 min', about: 'Short, very hard efforts',
    blocks: () => [b('warmup', { dur: 720, from: 45, to: 75 }), b('intervals', { reps: 5, onDur: 180, onP: 115, offDur: 180, offP: 50 }),
                   b('cooldown', { dur: 480, from: 65, to: 45 })] },
  { key: 'empty', name: 'Start from scratch', about: 'Just a warm-up and a cool-down',
    blocks: () => [b('warmup', {}), b('cooldown', {})] },
];

export function draftFrom(t: Template, unit: TargetUnit, ftp: number): Draft {
  const d: Draft = { name: t.key === 'empty' ? 'My workout' : t.name, unit: 'pct', blocks: t.blocks() };
  return unit === 'pct' ? d : convertUnit(d, unit, ftp);
}

// Switch the whole draft to another target. % FTP <-> watts converts at the current FTP; to or
// from heart rate or speed, the targets start again from sensible values (times are kept).
export function convertUnit(d: Draft, unit: TargetUnit, ftp: number): Draft {
  if (d.unit === unit) return d;
  if (!isPower(unit) || !isPower(d.unit))
    return { ...d, unit, blocks: d.blocks.map(x => ({ ...x, ...startTargets(x.kind, unit, ftp) })) };
  const c = (v: number | null) => (v == null ? null : unit === 'w' ? Math.round((v / 100) * ftp) : Math.round((v / ftp) * 100));
  return { ...d, unit, blocks: d.blocks.map(x => ({ ...x, from: c(x.from), to: c(x.to), onP: c(x.onP), offP: c(x.offP) })) };
}

// Limits: what the inputs accept. Returns the first problem, or null.
export function blockProblem(x: Block, unit: TargetUnit): string | null {
  const u = UNITS[unit];
  const power = (v: number | null, w: string) => {
    const what = w ? `${w} ${u.what}` : u.what;
    return v == null ? `Set the ${what}.` : v < u.min || v > u.max ? `The ${what} must be between ${u.min} and ${u.max} ${u.suffix}.` : null;
  };
  const time = (s: number, what: string, min = 5) => (s < min || s > 6 * 3600 ? `The ${what} must be between ${min} s and 6 h.` : null);
  if (x.cad != null && (x.cad < 30 || x.cad > 200)) return 'Cadence must be between 30 and 200 rpm, or empty.';
  switch (x.kind) {
    case 'intervals':
      if (x.reps == null || x.reps < 1 || x.reps > 50) return 'Repeats must be between 1 and 50.';
      return time(x.onDur, 'effort time') || power(x.onP, 'effort')
        || (x.offDur ? time(x.offDur, 'recovery time') || power(x.offP, 'recovery') : null);
    case 'warmup': case 'cooldown':
      return time(x.dur, 'time') || power(x.from, 'start') || power(x.to, 'end');
    case 'steady': case 'recovery':
      return time(x.dur, 'time') || power(x.from, '');
    case 'free':
      return time(x.dur, 'time');
  }
}

export function draftProblem(d: Draft): string | null {
  if (!d.blocks.length) return 'Add at least one block.';
  for (let i = 0; i < d.blocks.length; i++) {
    const p = blockProblem(d.blocks[i], d.unit);
    if (p) return `Block ${i + 1} (${KIND_NAME[d.blocks[i].kind]}): ${p}`;
  }
  return null;
}

export const blockTime = (x: Block) => (x.kind === 'intervals' ? (x.reps || 0) * (x.onDur + x.offDur) : x.dur);
export const draftTime = (d: Draft) => d.blocks.reduce((t, x) => t + blockTime(x), 0);

// A heart-rate or speed ramp as steps of about a minute (at most 10): [s, target][].
export function rampSteps(dur: number, from: number, to: number): [number, number][] {
  const n = Math.max(1, Math.min(10, Math.round(dur / 60))), each = Math.floor(dur / n);
  return Array.from({ length: n }, (_, i) => [i === n - 1 ? dur - each * (n - 1) : each,
                                               Math.round(n === 1 ? from : from + ((to - from) * i) / (n - 1))]);
}

// The steps the ride follows. Call only on a draft without problems.
export function toWorkout(d: Draft): Workout {
  const unit: Segment['unit'] = d.unit === 'w' ? 'w' : 'ftp';
  const p = (v: number | null) => (v == null ? null : d.unit === 'pct' ? v / 100 : v);
  // the target fields of a step: power from a to b, or one heart rate / speed
  const target = (a: number | null, b = a): Pick<Segment, 'lo' | 'hi' | 'hr' | 'spd'> =>
    d.unit === 'bpm' ? { lo: null, hi: null, hr: a } : d.unit === 'kmh' ? { lo: null, hi: null, spd: a } : { lo: p(a), hi: p(b) };
  const segs: Segment[] = [];
  for (const x of d.blocks) {
    const cad = x.cad || null;
    if (x.kind === 'intervals') {
      const n = x.reps || 1;
      for (let i = 0; i < n; i++) {
        segs.push({ dur: x.onDur, ...target(x.onP), unit, cad, name: `Interval ${i + 1}/${n}` });
        if (x.offDur) segs.push({ dur: x.offDur, ...target(x.offP), unit, cad, name: 'Recovery' });
      }
    } else if (x.kind === 'free') {
      segs.push({ dur: x.dur, lo: null, hi: null, unit, cad, name: 'Free ride' });
    } else if (x.kind === 'warmup' || x.kind === 'cooldown') {
      if (isPower(d.unit)) segs.push({ dur: x.dur, ...target(x.from, x.to), unit, cad, name: KIND_NAME[x.kind] });
      else for (const [dur, v] of rampSteps(x.dur, x.from!, x.to!)) segs.push({ dur, ...target(v), unit, cad, name: KIND_NAME[x.kind] });
    } else {
      segs.push({ dur: x.dur, ...target(x.from), unit, cad, name: KIND_NAME[x.kind] });
    }
  }
  return { name: d.name.trim() || 'My workout', segs, total: segs.reduce((t, s) => t + s.dur, 0) };
}

// A Zwift .zwo file. Zwift only knows % FTP, so watts are written as a share of `ftp`. Heart rate
// and speed are this dashboard's extra attributes (HeartRate, Speed...: see workout/workout.tsx);
// Zwift ignores them and shows those steps as free riding.
export function toZwo(d: Draft, ftp: number): string {
  const f = (v: number | null) => {
    const r = v == null ? 0 : d.unit === 'pct' ? v / 100 : v / ftp;
    return String(Math.round(r * 1000) / 1000);
  };
  const cad = (x: Block, rest = false) => (x.cad ? ` Cadence="${x.cad}"${rest ? ` CadenceResting="${x.cad}"` : ''}` : '');
  if (!isPower(d.unit)) return zwoFile(d, d.blocks.flatMap(x => otherLines(x, d.unit === 'bpm' ? 'HeartRate' : 'Speed', cad(x), cad(x, true))),
                                        `${d.unit === 'bpm' ? 'heart-rate' : 'speed'} targets, which Zwift ignores`);
  const lines = d.blocks.map(x => {
    switch (x.kind) {
      case 'warmup': return `<Warmup Duration="${x.dur}" PowerLow="${f(x.from)}" PowerHigh="${f(x.to)}"${cad(x)}/>`;
      case 'cooldown': return `<Cooldown Duration="${x.dur}" PowerLow="${f(x.from)}" PowerHigh="${f(x.to)}"${cad(x)}/>`;
      case 'steady': case 'recovery': return `<SteadyState Duration="${x.dur}" Power="${f(x.from)}"${cad(x)}/>`;
      case 'free': return `<FreeRide Duration="${x.dur}"${cad(x)}/>`;
      case 'intervals': return `<IntervalsT Repeat="${x.reps}" OnDuration="${x.onDur}" OffDuration="${x.offDur}" OnPower="${f(x.onP)}" OffPower="${f(x.offP)}"${cad(x, true)}/>`;
    }
  });
  return zwoFile(d, lines, d.unit === 'w' ? `watts saved as % of a ${ftp} W FTP` : '');
}

// Steps with a heart-rate or speed target (attribute `a`: HeartRate or Speed).
function otherLines(x: Block, a: string, cad: string, cadRest: string): string[] {
  switch (x.kind) {
    case 'warmup': case 'cooldown': return rampSteps(x.dur, x.from!, x.to!).map(([dur, v]) => `<SteadyState Duration="${dur}" ${a}="${v}"${cad}/>`);
    case 'steady': case 'recovery': return [`<SteadyState Duration="${x.dur}" ${a}="${x.from}"${cad}/>`];
    case 'free': return [`<FreeRide Duration="${x.dur}"${cad}/>`];
    case 'intervals': return [`<IntervalsT Repeat="${x.reps}" OnDuration="${x.onDur}" OffDuration="${x.offDur}" On${a}="${x.onP}" Off${a}="${x.offP ?? ''}"${cadRest}/>`];
  }
}

const esc = (s: string) => s.replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

function zwoFile(d: Draft, lines: string[], note: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<workout_file>
  <author></author>
  <name>${esc(d.name.trim() || 'My workout')}</name>
  <description>Built in the X2max dashboard${note ? ` (${note})` : ''}.</description>
  <sportType>bike</sportType>
  <tags></tags>
  <workout>
${lines.map(l => '    ' + l).join('\n')}
  </workout>
</workout_file>
`;
}

export const zwoFileName = (d: Draft) =>
  (d.name.trim() || 'my-workout').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '.zwo';
