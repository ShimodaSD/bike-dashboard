// Workout builder model: a workout made of simple blocks (warm-up, steady, intervals, recovery,
// cool-down, free ride), turned into the same Workout a .zwo file gives (types/workout.ts), so the
// workout band, beeps, chart targets and trainer control follow it unchanged. Also writes a .zwo.
// Power is in % FTP or in watts for the whole workout; the draft keeps whole numbers (75 = 75 %).
import type { Segment, Workout } from '../types/workout';

export type BlockKind = 'warmup' | 'steady' | 'intervals' | 'recovery' | 'cooldown' | 'free';
export type PowerUnit = 'pct' | 'w';

// One block. dur is used by every kind but intervals; from/to by warm-up and cool-down (a ramp),
// from alone by steady and recovery; the on/off fields by intervals. null = left empty.
export interface Block {
  id: string;
  kind: BlockKind;
  dur: number;                 // s
  from: number | null;         // power at the start (% FTP or W)
  to: number | null;           // power at the end (ramps)
  reps: number | null;
  onDur: number;               // s
  onP: number | null;
  offDur: number;              // s, 0 = no recovery between
  offP: number | null;
  cad: number | null;          // rpm, optional
}

export interface Draft { name: string; unit: PowerUnit; blocks: Block[] }
export interface SavedWorkout { id: string; draft: Draft; saved: number }

export const KIND_NAME: Record<BlockKind, string> = {
  warmup: 'Warm-up', steady: 'Steady', intervals: 'Intervals', recovery: 'Recovery', cooldown: 'Cool-down', free: 'Free ride',
};
export const KINDS: BlockKind[] = ['warmup', 'steady', 'intervals', 'recovery', 'cooldown', 'free'];

export const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

const pctTo = (pct: number, unit: PowerUnit, ftp: number) => (unit === 'pct' ? pct : Math.round((pct / 100) * ftp));

// A new block with sensible values, in the draft's unit.
export function newBlock(kind: BlockKind, unit: PowerUnit = 'pct', ftp = 200): Block {
  const p = (pct: number) => pctTo(pct, unit, ftp);
  const base: Block = { id: newId(), kind, dur: 600, from: null, to: null, reps: null, onDur: 0, onP: null, offDur: 0, offP: null, cad: null };
  switch (kind) {
    case 'warmup': return { ...base, from: p(45), to: p(75) };
    case 'steady': return { ...base, from: p(75) };
    case 'intervals': return { ...base, dur: 0, reps: 5, onDur: 180, onP: p(105), offDur: 120, offP: p(55) };
    case 'recovery': return { ...base, dur: 300, from: p(50) };
    case 'cooldown': return { ...base, dur: 300, from: p(70), to: p(45) };
    case 'free': return base;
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

export function draftFrom(t: Template, unit: PowerUnit, ftp: number): Draft {
  const d: Draft = { name: t.key === 'empty' ? 'My workout' : t.name, unit: 'pct', blocks: t.blocks() };
  return unit === 'pct' ? d : convertUnit(d, unit, ftp);
}

// Switch the whole draft between % FTP and watts, at the current FTP.
export function convertUnit(d: Draft, unit: PowerUnit, ftp: number): Draft {
  if (d.unit === unit) return d;
  const c = (v: number | null) => (v == null ? null : unit === 'w' ? Math.round((v / 100) * ftp) : Math.round((v / ftp) * 100));
  return { ...d, unit, blocks: d.blocks.map(x => ({ ...x, from: c(x.from), to: c(x.to), onP: c(x.onP), offP: c(x.offP) })) };
}

// Limits: what the inputs accept. Returns the first problem, or null.
const MAX_P: Record<PowerUnit, number> = { pct: 300, w: 2000 };
export function blockProblem(x: Block, unit: PowerUnit): string | null {
  const power = (v: number | null, w: string) => {
    const what = w ? w + ' power' : 'power';
    return v == null ? `Set the ${what}.` : v < 1 || v > MAX_P[unit] ? `The ${what} must be between 1 and ${MAX_P[unit]} ${unit === 'pct' ? '% FTP' : 'W'}.` : null;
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

// The steps the ride follows. Call only on a draft without problems.
export function toWorkout(d: Draft): Workout {
  const unit: Segment['unit'] = d.unit === 'pct' ? 'ftp' : 'w';
  const p = (v: number | null) => (v == null ? null : d.unit === 'pct' ? v / 100 : v);
  const segs: Segment[] = [];
  for (const x of d.blocks) {
    const cad = x.cad || null;
    if (x.kind === 'intervals') {
      const n = x.reps || 1;
      for (let i = 0; i < n; i++) {
        segs.push({ dur: x.onDur, lo: p(x.onP), hi: p(x.onP), unit, cad, name: `Interval ${i + 1}/${n}` });
        if (x.offDur) segs.push({ dur: x.offDur, lo: p(x.offP), hi: p(x.offP), unit, cad, name: 'Recovery' });
      }
    } else if (x.kind === 'free') {
      segs.push({ dur: x.dur, lo: null, hi: null, unit, cad, name: 'Free ride' });
    } else {
      const ramp = x.kind === 'warmup' || x.kind === 'cooldown';
      segs.push({ dur: x.dur, lo: p(x.from), hi: p(ramp ? x.to : x.from), unit, cad, name: KIND_NAME[x.kind] });
    }
  }
  return { name: d.name.trim() || 'My workout', segs, total: segs.reduce((t, s) => t + s.dur, 0) };
}

// A Zwift .zwo file. Zwift only knows % FTP, so watts are written as a share of `ftp`.
export function toZwo(d: Draft, ftp: number): string {
  const f = (v: number | null) => {
    const r = v == null ? 0 : d.unit === 'pct' ? v / 100 : v / ftp;
    return String(Math.round(r * 1000) / 1000);
  };
  const esc = (s: string) => s.replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
  const cad = (x: Block, rest = false) => (x.cad ? ` Cadence="${x.cad}"${rest ? ` CadenceResting="${x.cad}"` : ''}` : '');
  const lines = d.blocks.map(x => {
    switch (x.kind) {
      case 'warmup': return `<Warmup Duration="${x.dur}" PowerLow="${f(x.from)}" PowerHigh="${f(x.to)}"${cad(x)}/>`;
      case 'cooldown': return `<Cooldown Duration="${x.dur}" PowerLow="${f(x.from)}" PowerHigh="${f(x.to)}"${cad(x)}/>`;
      case 'steady': case 'recovery': return `<SteadyState Duration="${x.dur}" Power="${f(x.from)}"${cad(x)}/>`;
      case 'free': return `<FreeRide Duration="${x.dur}"${cad(x)}/>`;
      case 'intervals': return `<IntervalsT Repeat="${x.reps}" OnDuration="${x.onDur}" OffDuration="${x.offDur}" OnPower="${f(x.onP)}" OffPower="${f(x.offP)}"${cad(x, true)}/>`;
    }
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<workout_file>
  <author></author>
  <name>${esc(d.name.trim() || 'My workout')}</name>
  <description>Built in the X2max dashboard${d.unit === 'w' ? ` (watts saved as % of a ${ftp} W FTP)` : ''}.</description>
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
