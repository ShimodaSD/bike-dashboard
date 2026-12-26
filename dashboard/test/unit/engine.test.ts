// The engine (engine/engine.ts): recording, ride buttons, the FTP test, and what it hands to the logger.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Engine, type EngineLink, type Seed } from '../../src/engine/engine';
import { PROTOCOL, resultFrom, testWindow } from '../../src/engine/ftp-test';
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

  it('refuses bad commands', async () => {
    const { e } = await connected();
    expect(await e.handle('/nope')).toBe(false);
    for (const path of ['/control', '/control?on=yes', '/control/grade', '/control/grade?pct=abc', '/control/grade?pct=nan', '/control/grade?pct=Infinity',
      '/control/power?w=-Infinity', '/control/power?w=NaN', '/control/other', '/control/sim', '/control/sim?difficulty=nan',
      '/control/sim?weight=80', '/control/sim?difficulty=50&grade=3', '/pause?on=1']) expect(await e.handle(path), path).toBe(false);
    expect(e.control.snapshot()).toMatchObject({ enabled: false, grade: 0, sim: { difficulty: 100 } });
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

  it('keeps your times on a route, once per run, and clears them', async () => {
    const { e, got } = await connected();
    const body = JSON.stringify({ id: 'a', name: 'Climb', total: 1000, splits: Array.from({ length: 101 }, (_, i) => i * 3),
      run: { key: 'k', date: '2026-12-06T11:00:00Z', secs: 300 } });
    expect(await e.handle('/climb/run', body)).toBe(true);
    expect(await e.handle('/climb/run', body)).toBe(true);
    expect(got.status?.climbs).toMatchObject([{ id: 'a', runs: [{ key: 'k', secs: 300 }] }]);
    expect(await e.handle('/climb/run', '{"id":"a"}')).toBe(false);
    expect(new Engine(false).status.climbs).toHaveLength(1);              // the next visit
    expect(new Engine(true).status.climbs).toEqual([]);                   // not in the demo
    expect(await e.handle('/climb/clear?id=a')).toBe(true);
    expect(got.status?.climbs).toEqual([]);
  });
});

describe('recording details', () => {
  it('Start keeps a weight and FTP that make sense, and drops ones that don’t', async () => {
    const { e, got } = await connected();
    await e.handle('/start?kg=72.46&ftp=255');
    expect(got.status?.ride).toMatchObject({ kg: 72.5, ftp: 255 });
    expect(await e.handle('/ride/weight?kg=71')).toBe(true);
    expect(got.status?.ride.kg).toBe(71);
    for (const q of ['', '?kg=abc&ftp=nan', '?kg=5&ftp=9999', '?kg=900&ftp=10']) {
      await e.handle('/clear');
      await e.handle(`/start${q}`);
      expect(got.status?.ride, q).toMatchObject({ kg: null, ftp: null });
    }
  });

  it('old readings run out: power after 3 s, heart rate from the watch before the trainer’s', async () => {
    const { e, got } = await connected();
    await e.handle('/start');
    e.update({ power_w: 200, cadence_rpm: 90, speed_kmh: 30, heart_rate_bpm: 100 });
    e.updateHr(150);
    vi.advanceTimersByTime(8000);
    expect(got.samples[0]).toMatchObject({ power_w: 200, heart_rate_bpm: 150 });
    expect(got.samples[7]).toMatchObject({ power_w: 0, cadence_rpm: 0, speed_kmh: 0, heart_rate_bpm: 100 });
  });

  it('a lap needs at least one second, and only counts while recording', async () => {
    const { e } = await connected();
    await e.handle('/lap');
    await e.handle('/start');
    await e.handle('/lap');
    ride(e, 2);
    await e.handle('/lap');
    await e.handle('/lap');
    expect(e.laps).toEqual([0, 2]);
  });

  it('catches up after a slow background tab, but not after the computer slept', async () => {
    const { e } = await connected();
    await e.handle('/start');
    const now = Date.now();
    vi.setSystemTime(now + 10_000);
    e.update({ power_w: 200 });
    expect(e.history).toHaveLength(10);
    vi.setSystemTime(now + 3_600_000);
    e.update({ power_w: 200 });
    expect(e.history.length).toBeLessThan(13);
  });

  it('asks before the tab closes only while a real ride records', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    const { e } = await connected();
    const ask = add.mock.calls.find(c => (c[0] as string) === 'beforeunload')![1] as (ev: Event) => void;     // this engine's
    const leave = () => { const ev = new Event('beforeunload', { cancelable: true }); ask(ev); return ev.defaultPrevented; };
    expect(leave()).toBe(false);
    await e.handle('/start');
    expect(leave()).toBe(true);
    await e.handle('/finish');
    expect(leave()).toBe(false);
  });
});

describe('FTP test', () => {
  const sec = (power_w: number, hr: number | null = null) => ({ power_w, heart_rate_bpm: hr, cadence_rpm: 90 }) as Sample;
  const [START, END] = testWindow();

  it('is 55 minutes with the 20 minutes after warm-up, a hard effort and recovery', () => {
    expect([START, END, PROTOCOL.reduce((t, s) => t + s.dur, 0)]).toEqual([1500, 2700, 3300]);
    expect(PROTOCOL.filter(s => s.lo == null).map(s => s.name)).toEqual(['5 min hard', '20 min test']);
  });

  it('works out the result: coasting counts, no power means none', () => {
    const r = resultFrom(Array(1200).fill(sec(250, 160)), 220, new Date(2026, 10, 19, 7, 30))!;
    expect(r).toMatchObject({ ftp: 238, avg_w: 250, ftp_before: 220, id: '20261119-073000', date: '2026-11-19T07:30:00', avg_hr: 160, max_hr: 160, avg_cad: 90 });
    expect(resultFrom([...Array(600).fill(sec(300)), ...Array(600).fill(sec(0))], null)!.avg_w).toBe(150);
    expect(resultFrom(Array(1200).fill(sec(0)), null)).toBeNull();
    expect(resultFrom([], null)).toBeNull();
    expect(resultFrom([sec(200)], null)).toMatchObject({ avg_hr: null, max_hr: null });
  });

  it('only the 20 minutes count; finishing early saves nothing and Resume goes on with the test', async () => {
    const { e } = await connected();
    await e.handle('/ftp-test/start?ftp=220');
    expect(await e.handle('/ftp-test/start?ftp=220')).toBe(false);     // one ride at a time
    ride(e, START, 120);
    ride(e, 60, 260);
    await e.handle('/finish');
    expect(e.ftp).toMatchObject({ test: { state: 'stopped' }, results: [] });
    await e.handle('/resume');
    ride(e, END - START - 61, 260);
    expect(e.ftp.test?.state).toBe('running');
    ride(e, 1, 260);
    expect(e.ftp.test).toMatchObject({ state: 'done', result: { ftp: 247, ftp_before: 220 } });
    expect(e.status.ride.state).toBe('recording');                       // the cool-down is still the ride
    const id = e.ftp.results[0].id;
    expect(await e.handle(`/ftp-test/delete?id=${id}`)).toBe(true);
    expect(await e.handle(`/ftp-test/delete?id=${id}`)).toBe(false);
  });

  it('Stop keeps the ride going; a new ride or Clear drops the test', async () => {
    const { e } = await connected();
    await e.handle('/ftp-test/start');
    expect(await e.handle('/ftp-test/cancel')).toBe(true);
    expect(await e.handle('/ftp-test/cancel')).toBe(false);
    expect(e.status.ride.state).toBe('recording');
    for (const next of ['/start', '/clear']) {
      await e.handle('/finish');
      await e.handle('/ftp-test/start');
      await e.handle('/finish');
      await e.handle(next);
      expect(e.ftp.test, next).toBeNull();
    }
  });
});

describe('with the logger', () => {
  const RUN = 'x2max_20261206_100000';
  const seed = (over: Partial<Seed> = {}): Seed => ({
    demo: false, dir: RUN, settings: { sim: { difficulty: 50 }, ftpTests: [], workout: null, devices: {} },
    ride: { state: 'ready', n: 0, fit: null, dir: RUN }, history: [], laps: [0], ...over });
  function logger(s = seed(), saves = true) {
    const sent: [string, unknown][] = [], packets: string[][] = [], store = { load: (k: string) => s.settings[k as keyof Seed['settings']], save: vi.fn() };
    const link = { dir: s.dir, watched: false, send: (ev: string, d: unknown) => sent.push([ev, JSON.parse(JSON.stringify(d))]),
      packet: (...p: string[]) => packets.push(p), saveFit: vi.fn(async (_name: string, _bytes: Uint8Array) => saves) };
    const e = new Engine(s.demo, store, link as EngineLink, s);
    e.start();
    return { e, sent, packets, store, link, names: () => sent.map(x => x[0]) };
  }

  it('sends every second, and live numbers only while another screen looks', async () => {
    const { e, names, link } = logger();
    e.setTrainer('connected', 'X2Max');
    await e.handle('/start?kg=70&ftp=250');
    ride(e, 3);
    expect(names().filter(n => n === 'sample')).toHaveLength(3);
    expect(names().filter(n => n === 'live').length).toBe(0);
    link.watched = true;
    ride(e, 1);
    expect(names()).toContain('live');
    expect(localStorage.getItem('x2max.web.ride')).toBeNull();            // the ride is on disk, not in the browser
  });

  it('starts with the saved climb feel, and saves settings through the logger', async () => {
    const { e, store } = logger();
    expect(e.control.sim.difficulty).toBe(50);
    await e.handle('/control/sim?difficulty=80');
    expect(store.save).toHaveBeenCalledWith('sim', expect.objectContaining({ difficulty: 80 }));
    const wo = { name: 'W', total: 60, segs: [{ dur: 60, lo: 1, hi: 1, unit: 'ftp', cad: null }] };
    expect(await e.handle('/workout', JSON.stringify(wo))).toBe(true);
    expect(e.status.workout).toEqual(wo);
    expect(store.save).toHaveBeenCalledWith('workout', wo);
    await e.handle('/workout', '');
    expect(e.status.workout).toBeNull();
    expect(await e.handle('/workout', 'not json')).toBe(false);
  });

  it('says Saved only once the .FIT is on disk, and keeps trying until then', async () => {
    const { e, link } = logger(seed(), false);
    e.setTrainer('connected', 'X2Max');
    await e.handle('/start');
    ride(e, 3);
    await e.handle('/finish');
    await vi.advanceTimersByTimeAsync(7000);
    expect(e.status.ride.saved).toBe(false);
    expect(link.saveFit.mock.calls.length).toBe(3);
    link.saveFit.mockResolvedValue(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(e.status.ride.saved).toBe(true);
    expect(link.saveFit.mock.calls.at(-1)![0]).toBe(e.status.ride.fit);
  });

  it('a reloaded tab carries on the same ride: numbering, distance, laps, FTP test, file name', async () => {
    const a = logger();
    a.e.setTrainer('connected', 'X2Max');
    await a.e.handle('/ftp-test/start?ftp=220&kg=70');
    ride(a.e, 5);
    await a.e.handle('/lap');
    ride(a.e, 5);
    const start = a.e.status.ride.start;
    a.e.setTrainer('off');
    vi.advanceTimersByTime(60_000);
    const b = logger(seed({ ride: a.e.status.ride, history: a.e.history.slice(), laps: a.e.laps, test: a.e.ftp.test }));
    expect(b.e.status).toMatchObject({ connected: false, ride: { state: 'recording', n: 1, kg: 70 }, ftp: { test: { state: 'running' } } });
    vi.advanceTimersByTime(3000);
    expect(b.e.history).toHaveLength(10);                               // waits for the trainer
    b.e.setTrainer('connected', 'X2Max');
    ride(b.e, 1);
    expect(b.e.history.at(-1)).toMatchObject({ t: 10, lap: 2, distance_m: 110 });
    expect(b.e.status.ride.start).toBe(start);
    await b.e.handle('/finish');
    expect(b.e.status.ride.fit).toMatch(/^ride_20261206_/);
  });

  it('when the logger stops: finishes, saves the .FIT and lets go of the trainer', async () => {
    const { e, link } = logger();
    e.setTrainer('connected', 'X2Max');
    await e.handle('/start');
    ride(e, 3);
    const done = e.handle('/shutdown');
    await vi.advanceTimersByTimeAsync(200);
    expect(await done).toBe(true);
    expect(link.saveFit).toHaveBeenCalledOnce();
    expect(e.status).toMatchObject({ state: 'off', connected: false, ride: { state: 'finished', saved: true } });
  });

  it('stops cleanly with nothing recorded', async () => {
    const { e } = logger();
    e.setTrainer('connected', 'X2Max');
    await e.handle('/start');
    const done = e.handle('/shutdown');
    await vi.advanceTimersByTimeAsync(200);
    expect(await done).toBe(true);
  });
});
