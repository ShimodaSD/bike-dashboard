// useVoiceCues: once per change of the ride, compare it with the last check and say what crossed a
// line (cues.ts). Speech is an outside system, so this is an effect. Runs on every page, so the
// cues carry on while Settings or Training is open.
import { useEffect, useRef } from 'react';
import { beepDue, offDetail, offTarget, type BeepClock } from '../workout/workout';
import { stats } from '../util/ride';
import type { Sample } from '../types/feed';
import type { Workout, WorkoutAt } from '../types/workout';
import { cuesBetween, type Frame, type FtpFrame, type Off, type VoiceSettings } from './cues';
import { say, stopSpeaking } from './speak';

type Reading = number | null | undefined;
export interface VoiceInput {
  cfg: VoiceSettings; ftp: number;
  mode: Frame['mode']; paused: boolean; hist: Sample[]; laps: number[];
  wo: Workout | null; woT: number; at: WorkoutAt | null;
  avgP: number | null; avgHr: number | null;
  reading: { power: Reading; cadence: Reading; hr: Reading; speed: Reading };
  ftpTest: FtpFrame | null;
}

export function useVoiceCues(v: VoiceInput) {
  const prev = useRef<Frame | null>(null);
  const wasOn = useRef(true);
  const clock = useRef<BeepClock>({ offSince: null, lastBeep: 0 });
  const { cfg, ftp, mode, paused, hist, laps, wo, woT, at, avgP, avgHr, reading, ftpTest } = v;

  useEffect(() => {
    const frame: Frame = {
      mode, paused, t: hist.length, laps: laps.length, avgP, avgHr, ftp: ftpTest,
      wo: wo && mode === 'recording' ? { name: wo.name, steps: wo.segs.length, total: wo.total, t: woT, at } : null,
      lastLap: () => {
        const n = laps.length - 1, a = laps[n - 1], b = laps[n];
        if (n < 1 || a == null || b == null || b <= a) return null;
        return { n, secs: b - a, avgP: stats(hist.slice(a, b), ftp, null).avgP };
      },
    };
    const kind = mode === 'recording' && !paused ? offTarget(at, reading.power, reading.cadence, reading.hr, reading.speed) : null;
    let off: Off | null = null;
    if (beepDue(clock.current, kind, Date.now(), cfg.on && cfg.offTarget) && kind && at) {
      const d = offDetail(kind, at, reading.power, reading.cadence, reading.hr, reading.speed);
      if (d.v != null) off = { kind, v: d.v, target: d.target };
    }
    say(cuesBetween(prev.current, frame, cfg, ftp, off), { voice: cfg.voice, rate: cfg.rate });
    prev.current = frame;
    if (wasOn.current && !cfg.on) stopSpeaking();        // turned off mid-sentence
    wasOn.current = cfg.on;
  });
}
