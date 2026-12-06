// The website build's browser engine (web/engine.ts): the logger's feed and commands, answered in the tab.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Engine } from '../../src/web/engine';
import type { FeedHandlers } from '../../src/backend/api';
import type { Sample, Status } from '../../src/types/feed';

function listen(e: Engine) {
  const got = { samples: [] as Sample[], status: null as Status | null, init: 0, laps: [] as number[][], previews: 0 };
  const h: FeedHandlers = {
    init: d => { got.init++; got.samples = [...d.history]; got.status = d.status; },
    sample: s => got.samples.push(s), status: s => { got.status = s; }, laps: l => got.laps.push(l),
    preview: () => { got.previews++; }, live: () => {}, error: () => {},
  };
  e.subscribe(0, h);
  return got;
}

// Pedal for n seconds: a trainer packet, then a second passes.
function ride(e: Engine, n: number, power = 200) {
  for (let i = 0; i < n; i++) { e.update({ power_w: power, cadence_rpm: 90, speed_kmh: 36 }); vi.advanceTimersByTime(1000); }
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-06T10:00:00Z') });
  localStorage.clear();
  URL.createObjectURL = vi.fn(() => 'blob:ride');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { vi.useRealTimers(); });

async function connected(demo = false) {
  const e = new Engine(demo);
  e.start();
  const got = listen(e);
  await vi.advanceTimersByTimeAsync(0);
  e.setTrainer('connected', 'X2Max');
  return { e, got };
}

describe('browser engine', () => {
  it('sends the ride so far on subscribe', async () => {
    const { got } = await connected();
    expect(got.init).toBe(1);
    expect(got.status?.ride.state).toBe('ready');
  });

  it('shows a preview before Start and records one sample a second after', async () => {
    const { e, got } = await connected();
    ride(e, 3);
    expect(got.previews).toBeGreaterThan(0);
    expect(got.samples).toHaveLength(0);
    expect(await e.handle('/start?kg=70.4')).toBe(true);
    ride(e, 5);
    expect(got.samples).toHaveLength(5);
    expect(got.samples[4]).toMatchObject({ t: 4, power_w: 200, cadence_rpm: 90, speed_kmh: 36, distance_m: 50, energy_kj: 1, lap: 1 });
    expect(got.status?.ride).toMatchObject({ state: 'recording', n: 1, kg: 70.4 });
  });

  it('records nothing while the trainer is disconnected or the ride is paused', async () => {
    const { e, got } = await connected();
    await e.handle('/start');
    ride(e, 2);
    await e.handle('/pause?on=1');
    ride(e, 3);
    expect(got.samples).toHaveLength(2);
    await e.handle('/pause?on=0');
    e.setTrainer('reconnecting', 'X2Max');
    ride(e, 3);
    expect(got.samples).toHaveLength(2);
  });

  it('starts laps, finishes with a .FIT and resumes', async () => {
    const { e, got } = await connected();
    await e.handle('/start');
    ride(e, 3);
    await e.handle('/lap');
    ride(e, 2);
    expect(got.laps.at(-1)).toEqual([0, 3]);
    expect(got.samples.at(-1)?.lap).toBe(2);
    await e.handle('/finish');
    expect(got.status?.ride).toMatchObject({ state: 'finished', fit: expect.stringMatching(/^ride_20261206_\d{6}\.fit$/) });
    expect(e.fitUrl()).toBe('blob:ride');
    expect(await e.handle('/resume')).toBe(true);
    ride(e, 2);
    expect(got.samples).toHaveLength(7);
  });

  it('brings a ride back after the tab was closed, and Clear forgets it', async () => {
    const { e } = await connected();
    await e.handle('/start');
    ride(e, 12);
    const again = new Engine(false);
    expect(again.status.ride.state).toBe('finished');
    expect(again.history).toHaveLength(10);                 // kept every 5 s
    expect(again.fitUrl()).toBe('blob:ride');
    await again.handle('/clear');
    expect(new Engine(false).history).toHaveLength(0);
  });

  it('records the grade while Trainer control simulates a climb', async () => {
    const { e, got } = await connected();
    e.control.attach({ kind: 'demo' });
    await e.handle('/control?on=1');
    await vi.advanceTimersByTimeAsync(700);
    await e.handle('/control/grade?pct=4.2');
    expect(got.status?.control).toMatchObject({ enabled: true, state: 'on', grade: 4, mode: 'sim' });
    await e.handle('/start');
    ride(e, 2);
    expect(got.samples.at(-1)?.grade_pct).toBe(4);
    await e.handle('/finish');
    expect(got.status?.control?.grade).toBe(0);              // back to flat at Finish
  });

  it('runs the FTP test and keeps its result in this browser', async () => {
    const { e, got } = await connected();
    expect(await e.handle('/ftp-test/start?ftp=230')).toBe(true);
    expect(got.status?.ftp?.test).toMatchObject({ state: 'running', ftp_before: 230 });
    ride(e, 3300, 250);
    expect(got.status?.ftp?.test?.state).toBe('done');
    expect(got.status?.ftp?.results[0]).toMatchObject({ ftp: 238, avg_w: 250 });
    expect(new Engine(false).ftp.results).toHaveLength(1);
  });

  it('refuses bad commands like the logger', async () => {
    const { e } = await connected();
    expect(await e.handle('/nope')).toBe(false);
    expect(await e.handle('/control/grade?pct=abc')).toBe(false);
    expect(await e.handle('/ride/weight?kg=70')).toBe(false);  // not recording
    expect(await e.handle('/devices/off?role=boat')).toBe(false);
  });

  it('runs a demo ride with a simulated trainer and watch', async () => {
    const e = new Engine(true);
    e.start();
    const got = listen(e);
    await vi.advanceTimersByTimeAsync(5000);
    expect(got.status).toMatchObject({ state: 'demo', connected: true, hr: { state: 'connected' } });
    expect(localStorage.length).toBe(0);                     // the demo saves nothing
  });
});
