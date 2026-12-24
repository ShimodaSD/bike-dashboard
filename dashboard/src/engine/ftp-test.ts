// Guided FTP test: the classic 20-minute test, about 55 min in all. 10 min warm-up, 5 min hard (clears the
// fresh legs that would inflate the 20 min), 10 min easy, 20 min all-out, 10 min cool-down.
// FTP = 95 % of the average power over the 20 minutes. Seconds at 0 W count, as on a road test.
// The test is a ride: it follows the ride timer and pauses with it. Finishing before the 20 minutes end
// saves nothing (Resume picks it up again). Results are kept by saved.ts.
import type { FtpResult, FtpStatus, FtpStep, FtpTestRun, Sample } from '../types/feed';

export const PROTOCOL: FtpStep[] = [
  { name: 'Warm-up', dur: 600, lo: 0.5, hi: 0.7 },
  { name: '5 min hard', dur: 300, lo: null, hi: null },
  { name: 'Easy', dur: 600, lo: 0.5, hi: 0.5 },
  { name: '20 min test', dur: 1200, lo: null, hi: null, test: true },
  { name: 'Cool-down', dur: 600, lo: 0.5, hi: 0.4 },
];
export const FACTOR = 0.95;
const MAX_RESULTS = 200;

export function testWindow(protocol = PROTOCOL): [number, number] {
  let t = 0;
  for (const s of protocol) {
    if (s.test) return [t, t + s.dur];
    t += s.dur;
  }
  throw new Error('protocol has no test step');
}

const localIso = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

/** The test's result from the 20-minute step's samples (null if no power). */
export function resultFrom(samples: Sample[], ftpBefore: number | null, when = new Date()): FtpResult | null {
  if (!samples.length) return null;
  const avgW = samples.reduce((t, s) => t + (s.power_w || 0), 0) / samples.length;
  if (avgW <= 0) return null;
  const hrs = samples.map(s => s.heart_rate_bpm).filter((v): v is number => !!v);
  const cads = samples.map(s => s.cadence_rpm).filter((v): v is number => v != null);
  const iso = localIso(when);
  return {
    id: iso.replace(/[-:]/g, '').replace('T', '-'),
    date: iso,
    ftp: Math.round(avgW * FACTOR),
    avg_w: Math.round(avgW * 10) / 10,
    max_w: Math.max(...samples.map(s => s.power_w || 0)),
    avg_hr: hrs.length ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : null,
    max_hr: hrs.length ? Math.max(...hrs) : null,
    avg_cad: cads.length ? Math.round(cads.reduce((a, b) => a + b, 0) / cads.length) : null,
    ftp_before: ftpBefore,
    ride: null,
  };
}

export class FtpTests {
  test: FtpTestRun | null = null;

  constructor(public results: FtpResult[], private save: (r: FtpResult[]) => void, private publish: () => void) {}

  snapshot(): FtpStatus { return { test: this.test, results: this.results, protocol: PROTOCOL, factor: FACTOR }; }

  private set(test: FtpTestRun | null) { this.test = test; this.publish(); }

  /** Start FTP test: the caller has just started a ride. */
  begin(ftpBefore: number | null) { this.set({ state: 'running', t0: 0, ftp_before: ftpBefore, result: null }); }

  cancel() { if (!this.test) return false; this.set(null); return true; }

  delete(id: string) {
    const n = this.results.length;
    this.results = this.results.filter(r => r.id !== id);
    if (this.results.length === n) return false;
    this.save(this.results);
    this.publish();
    return true;
  }

  onRideStart() { if (this.test) this.set(null); }
  onRideFinish() { if (this.test?.state === 'running') this.set({ ...this.test, state: 'stopped' }); }
  onRideResume() { if (this.test?.state === 'stopped') this.set({ ...this.test, state: 'running' }); }

  /** After each recorded second: when the 20 minutes are over, save the result. */
  onSample(hist: Sample[], ride = '') {
    if (this.test?.state !== 'running') return;
    const [start, end] = testWindow(), t0 = this.test.t0;
    if (hist.length - t0 < end) return;
    const res = resultFrom(hist.slice(t0 + start, t0 + end), this.test.ftp_before);
    if (res) {
      res.ride = ride || null;
      if (this.results.some(r => r.id === res.id)) res.id += `-${this.results.length}`;
      this.results = [res, ...this.results].slice(0, MAX_RESULTS);
      this.save(this.results);
    }
    this.set({ ...this.test, state: 'done', result: res });
  }
}
