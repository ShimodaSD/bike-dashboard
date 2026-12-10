// Spoken cues: what to say, and when. Pure: the hook (voice.ts) hands it the ride as it was at the
// last check and as it is now, and it returns the lines to say. A line is said when something
// crosses a line (a new step, 30 s left, a new lap, every 10 min), never because a value merely is
// something, so re-renders, reconnects and Resume ride can't repeat it. The first check after the
// page loads says nothing: a reload mid-ride doesn't repeat the step it is in.
import type { OffKind, Segment, WorkoutAt } from '../types/workout';
import type { TestProgress } from '../ftp/ftp';

export interface VoiceSettings {
  on: boolean;                       // off by default, per browser: the laptop and the phone don't both talk
  steps: boolean;                    // step starts, 30 s warning, halfway, workout complete
  countdown: boolean;                // 3, 2, 1 at the end of a step
  offTarget: boolean;                // "Up 20 watts" in place of the off-target beep
  laps: boolean;                     // lap summary when Lap is pressed
  every: number;                     // minutes between ride summaries, 0 = never
  ftp: boolean;                      // FTP test coaching
  voice: string;                     // voiceURI, '' = automatic (a voice on this computer)
  rate: number;                      // 0.8 to 1.4
}
export const VOICE_DEFAULT: VoiceSettings = {
  on: false, steps: true, countdown: true, offTarget: true, laps: true, every: 10, ftp: true, voice: '', rate: 1,
};

// Higher interrupts lower: a step change cuts off an off-target nag, never the other way round.
export const PRI = { summary: 1, offTarget: 2, countdown: 3, lap: 3, step: 4, ride: 5 } as const;
export interface Cue { text: string; pri: number }

export interface LapInfo { n: number; secs: number; avgP: number | null }
export interface FtpFrame { p: TestProgress; pace: number; hide: boolean }
export interface Off { kind: OffKind; v: number; target: number }

// The ride at one check.
export interface Frame {
  mode: 'ready' | 'recording' | 'finished';
  paused: boolean;
  t: number;                         // ride seconds
  wo: { name: string; steps: number; total: number; t: number; at: WorkoutAt | null } | null;
  laps: number;                      // laps started (1 at the start of the ride)
  lastLap: () => LapInfo | null;     // the lap just ended; only read when laps grows
  avgP: number | null; avgHr: number | null;
  ftp: FtpFrame | null;              // FTP test in progress
}

// ------------------------------------------------------------------ words
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
export function dur(s: number): string {
  s = Math.round(s);
  if (s < 60) return plural(s, 'second');
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  if (h) return plural(h, 'hour') + (m ? ` ${plural(m, 'minute')}` : '');
  return r ? `${plural(m, 'minute')} ${r}` : plural(m, 'minute');
}
const w = (v: number) => `${Math.round(v)} watts`;
const watts = (v: number, s: Segment, ftp: number) => (s.unit === 'w' ? v : v * ftp);

// "280 watts, 95 rpm", "ramp 150 to 250 watts", "6 percent climb", "free ride"
export function targetWords(s: Segment, ftp: number): string {
  const parts: string[] = [];
  if (s.lo != null && s.hi != null) {
    const lo = watts(s.lo, s, ftp), hi = watts(s.hi, s, ftp);
    parts.push(Math.round(lo) === Math.round(hi) ? w(lo) : `ramp ${Math.round(lo)} to ${w(hi)}`);
  }
  if (s.grade != null) parts.push(s.grade === 0 ? 'flat' : s.grade < 0 ? `${-s.grade} percent downhill` : `${s.grade} percent climb`);
  if (s.cad) parts.push(`${s.cad} rpm`);
  if (s.hr) parts.push(`heart rate ${s.hr}`);
  if (s.spd) parts.push(`${s.spd} kilometres an hour`);
  if (!parts.length) parts.push(NO_TARGET[s.name] ?? (s.note ? s.note.toLowerCase() : 'free ride'));
  return parts.join(', ');
}

export function stepLine(at: WorkoutAt, steps: number, ftp: number): string {
  return `Step ${at.i + 1} of ${steps}. ${dur(at.s.dur)}, ${targetWords(at.s, ftp)}.`;
}

export function offLine(o: Off): string {
  const d = Math.max(1, Math.round(Math.abs(o.v - o.target)));
  switch (o.kind) {
    case 'low': return `Up ${d} watts.`;
    case 'high': return `Ease off ${d} watts.`;
    case 'cad-low': return `Cadence up, ${Math.round(o.target)} rpm.`;
    case 'cad-high': return `Cadence down, ${Math.round(o.target)} rpm.`;
    case 'hr-low': return `Heart rate low. Push a little.`;
    case 'hr-high': return `Heart rate high. Ease off.`;
    case 'spd-low': return `Speed up, ${Math.round(o.target)} kilometres an hour.`;
    case 'spd-high': return `Slow down, ${Math.round(o.target)} kilometres an hour.`;
  }
}

// Steps without a power target that say more by what they are for (the FTP test's, ftp/ftp.tsx).
const NO_TARGET: Record<string, string> = { '5 min hard': 'hard but controlled', '20 min test': 'as hard as you can hold to the end' };

// A step worth counting down into: clearly harder than the one before, or one with no target that
// asks for an effort (the FTP test's hard parts).
function harder(s: Segment, next: Segment | undefined, ftp: number): boolean {
  if (!next) return false;
  if (next.lo == null) return next.name in NO_TARGET;
  if (s.lo == null) return false;
  return watts(next.lo, next, ftp) > watts(Math.max(s.lo, s.hi ?? s.lo), s, ftp) * 1.1;
}

const crossed = (a: number, b: number, x: number) => a < x && b >= x;
const crossedDown = (a: number, b: number, x: number) => a > x && b <= x;

// ------------------------------------------------------------------ the rule
// `off` is set when the off-target rule (the beep's 7 s / 15 s, beepDue) says it is due now.
export function cuesBetween(prev: Frame | null, cur: Frame, cfg: VoiceSettings, ftpW: number, off: Off | null = null): Cue[] {
  if (!prev || !cfg.on) return [];
  const out: Cue[] = [];
  const say = (text: string, pri: number) => out.push({ text, pri });

  // the ride itself
  if (prev.mode !== 'recording' && cur.mode === 'recording') {
    say(cur.ftp ? 'FTP test started.' : 'Ride started.', PRI.ride);
    if (cfg.steps && cur.wo?.at) say(stepLine(cur.wo.at, cur.wo.steps, ftpW), PRI.ride);
    return out;
  }
  if (prev.mode === 'recording' && cur.mode === 'finished') {
    say(`Ride finished. ${dur(prev.t)}${prev.avgP ? `, ${w(prev.avgP)} average` : ''}.`, PRI.ride);
    return out;
  }
  if (cur.mode !== 'recording') return out;
  if (!prev.paused && cur.paused) { say('Paused.', PRI.ride); return out; }
  if (prev.paused && !cur.paused) say('Resumed.', PRI.ride);
  if (cur.paused) return out;

  // laps: the one that just ended
  if (cfg.laps && cur.laps > prev.laps && cur.laps > 1) {
    const l = cur.lastLap();
    if (l) say(`Lap ${l.n}. ${dur(l.secs)}${l.avgP ? `, ${w(l.avgP)}` : ''}.`, PRI.lap);
  }

  // the workout
  // In the FTP test's 20 minutes its own coaching speaks; the step line and summaries keep quiet.
  const inTest = cur.ftp?.p.phase === 'test' || (prev.ftp?.p.phase === 'test' && cur.ftp?.p.phase === 'after');
  const a = prev.wo, b = cur.wo;
  if (b && a && a.name === b.name && cfg.steps) {
    if (b.at && (!a.at || a.at.i !== b.at.i) && b.t > a.t) { if (!inTest) say(stepLine(b.at, b.steps, ftpW), PRI.step); }
    else if (b.at && a.at && a.at.i === b.at.i) {
      const s = b.at.s;
      if (s.dur >= 90 && crossedDown(a.at.left, b.at.left, 30))
        say(b.at.next ? `30 seconds. Next: ${targetWords(b.at.next, ftpW)}.` : '30 seconds to go in the workout.', PRI.step);
      if (cfg.countdown && harder(s, b.at.next, ftpW))
        for (const n of [3, 2, 1]) if (crossedDown(a.at.left, b.at.left, n)) { say(`${n}`, PRI.countdown); break; }
    }
    if (!cur.ftp && b.total >= 600 && crossed(a.t, b.t, b.total / 2) && b.at) say('Halfway.', PRI.summary);
    if (a.at && !b.at) say('Workout complete. Keep riding or press Finish.', PRI.step);
  }

  // FTP test coaching
  if (cfg.ftp && prev.ftp && cur.ftp) {
    const p = prev.ftp.p, q = cur.ftp.p, hide = cur.ftp.hide;
    if (p.phase === 'before' && q.phase === 'test')
      say(`Go: the 20 minutes start now. Start near ${w(cur.ftp.pace)}. You can raise it later.`, PRI.step);
    else if (p.phase === 'test' && q.phase === 'test') {
      for (const m of [5, 10]) if (crossed(p.into, q.into, m * 60))
        say(hide || !q.avg ? `${m} minutes done. ${20 - m} to go.`
          : `${m} minutes done. ${w(q.avg)} average, FTP ${q.ftp}.`, PRI.summary);
      if (crossedDown(p.left, q.left, 300)) say('5 minutes left. If you have more, raise it now.', PRI.step);
      if (crossedDown(p.left, q.left, 60)) say('Last minute. Empty the tank.', PRI.step);
    } else if (p.phase === 'test' && q.phase === 'after')
      say(hide || !p.ftp ? 'Test done. Spin easy, then finish.' : `Test done. FTP ${p.ftp} watts. Spin easy, then finish.`, PRI.step);
  }

  // a summary every N minutes
  if (cfg.every > 0 && !inTest && crossed(prev.t, cur.t, Math.ceil((prev.t + 1) / (cfg.every * 60)) * cfg.every * 60)) {
    const bits = [cur.avgP ? `${w(cur.avgP)} average` : '', cur.avgHr ? `heart rate ${Math.round(cur.avgHr)}` : ''].filter(Boolean);
    say(`${dur(cur.t)}.${bits.length ? ` ${bits.join(', ')}.` : ''}`, PRI.summary);
  }

  if (cfg.offTarget && off && !out.some(c => c.pri >= PRI.step)) say(offLine(off), PRI.offTarget);
  return out;
}
