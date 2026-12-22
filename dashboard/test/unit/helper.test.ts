// This tab and the logger (backend/helper.ts): who runs the ride, what is sent, and what happens when the
// logger goes away. The logger's side is tested in tests/test_hub.py, both together in test/e2e/.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeedHandlers } from '../../src/backend/api';
import { HelperLink } from '../../src/backend/helper';
import type { Seed } from '../../src/engine/engine';
import type { Sample, Status } from '../../src/types/feed';
import { FakeEventSource, latestStream } from '../fixtures/eventsource';

const RUN = 'x2max_20261206_100000';
const seed = (): Seed => ({ demo: false, dir: RUN, settings: { ftpTests: [], workout: null }, ride: { state: 'ready', n: 0, fit: null, dir: RUN },
                            history: [], laps: [0] });
const owner = (viewers = 0, s: Seed | undefined = seed()) => ({ owner: true, running: true, viewers, seed: s });

let code = 200;
let pushes: [string, unknown][][];
const events = () => pushes.flat().map(e => e[0]);
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-06T10:00:00Z') });
  FakeEventSource.all = [];
  code = 200; pushes = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (code === 0) throw new TypeError('Failed to fetch');
    if (code === 200 && url.startsWith('/engine/push')) pushes.push(JSON.parse(String(init.body)));
    return new Response('', { status: code });
  }));
  URL.createObjectURL = vi.fn(() => 'blob:ride');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { vi.useRealTimers(); });

function open() {
  const link = new HelperLink();
  const got = { samples: [] as Sample[], status: null as Status | null, inits: 0, errors: 0 };
  const h: FeedHandlers = { init: d => { got.inits++; got.samples = [...d.history]; got.status = d.status; }, sample: s => got.samples.push(s),
    status: s => { got.status = s; }, laps: () => {}, preview: () => {}, live: () => {}, error: () => { got.errors++; } };
  const close = link.subscribe(0, h);
  return { link, got, close };
}
async function running(viewers = 0) {
  const o = open();
  latestStream().emit('engine', owner(viewers));
  await vi.advanceTimersByTimeAsync(10);
  const e = o.link.engine!;
  e.setTrainer('connected', 'X2Max');
  const ride = async (n: number) => { for (let i = 0; i < n; i++) { e.update({ power_w: 200 }); await vi.advanceTimersByTimeAsync(1000); } };
  return { ...o, e, ride };
}

describe('a screen that only follows', () => {
  it('shows the feed the logger relays, and knows whether a tab runs the ride', () => {
    const { link, got } = open();
    latestStream().emit('engine', { owner: false, running: false, viewers: 0 });
    expect(link.host).toEqual({ here: false, running: false });
    latestStream().emit('init', { history: [{ t: 0 }], laps: [0], status: { state: 'connected' } });
    latestStream().emit('sample', { t: 1 });
    expect(got.samples).toHaveLength(2);
    expect(link.engine).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('takes over with the ride so far when the engine tab closed', async () => {
    const { link, got } = open();
    latestStream().emit('engine', { owner: false, running: true, viewers: 1 });
    const s = seed();
    latestStream().emit('engine', owner(0, { ...s, ride: { ...s.ride, state: 'recording', n: 1 }, history: [{ t: 0, distance_m: 5, energy_kj: 1 } as Sample] }));
    await vi.advanceTimersByTimeAsync(10);
    expect(link.host).toEqual({ here: true, running: true });
    expect(got.status).toMatchObject({ state: 'off', ride: { state: 'recording', n: 1 } });
    expect(got.samples).toHaveLength(1);
  });
});

describe('the tab that runs the ride', () => {
  it('pushes each second with the packets before it, and nothing extra when nobody else looks', async () => {
    const { e, ride } = await running();
    await e.handle('/start');
    e.packet('svc', 'chr', new DataView(new Uint8Array([1, 171]).buffer));
    pushes = [];
    await ride(3);
    expect(events().filter(n => n === 'sample')).toHaveLength(3);
    expect(pushes).toHaveLength(3);
    expect(pushes[0][1]).toEqual(['raw', [[expect.any(String), 'svc', 'chr', '01ab']]]);
    latestStream().emit('engine', { owner: true, running: true, viewers: 1 });       // a phone opened it
    await ride(1);
    expect(events()).toContain('live');
  });

  it('does what another screen asks and answers', async () => {
    const { e } = await running();
    latestStream().emit('command', { id: 7, path: '/start?kg=70', body: null });
    latestStream().emit('command', { id: 8, path: '/resume', body: null });
    await vi.advanceTimersByTimeAsync(10);
    expect(e.status.ride).toMatchObject({ state: 'recording', kg: 70 });
    expect(pushes.flat()).toEqual(expect.arrayContaining([['reply', { id: 7, ok: true }], ['reply', { id: 8, ok: false }]]));
  });

  it('keeps recording while the logger is away, then sends the whole ride', async () => {
    const { e, got, ride } = await running();
    await e.handle('/start');
    await ride(2);
    code = 0;
    latestStream().onerror?.();
    await ride(5);
    expect(e.history).toHaveLength(7);
    expect(got.errors).toBe(1);
    pushes = []; code = 200;
    const inits = got.inits;
    latestStream().emit('engine', owner(0, { ...seed(), dir: 'x2max_20261206_110000' }));    // started again: a new run
    await vi.advanceTimersByTimeAsync(3000);
    const init = pushes.flat().find(x => x[0] === 'init')![1] as { history: Sample[]; status: Status };
    expect(init.history.length).toBeGreaterThanOrEqual(7);
    expect(init.status.ride.dir).toBe(RUN);                                       // it stays in its own folder
    expect(got.inits).toBeGreaterThan(inits);                                      // clears "lost contact"
    await e.handle('/finish');
    await e.handle('/start');
    expect(e.status.ride.dir).toBe('x2max_20261206_110000');
  });

  it('sends the whole ride when the logger missed a second', async () => {
    const { e, ride } = await running();
    await e.handle('/start');
    await ride(2);
    code = 409;
    await ride(1);
    code = 200; pushes = [];
    await ride(3);
    expect(events()).toContain('init');
  });

  it('a setting the logger refuses doesn’t hold up the ride', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { link, e, ride } = await running();
    await e.handle('/start');
    code = 400;
    link.send('save', { key: 'nope', value: 1 });
    await vi.advanceTimersByTimeAsync(10);
    code = 200; pushes = [];
    await ride(4);
    expect(events()).toContain('init');
    expect(events()).not.toContain('save');
  });

  it('sends the .FIT after every second before it', async () => {
    const { e, ride } = await running();
    await e.handle('/start');
    await ride(2);
    await e.handle('/finish');
    await vi.advanceTimersByTimeAsync(100);
    const urls = vi.mocked(fetch).mock.calls.map(c => String(c[0]));
    expect(urls.at(-1)).toMatch(/^\/engine\/push/);                                // "saved"
    expect(urls.filter(u => u.startsWith('/engine/fit')).join()).toMatch(/name=ride_20261206_\d{6}\.fit$/);
    expect(e.status.ride.saved).toBe(true);
  });

  it('sends what is left when the tab closes', async () => {
    const { e, ride } = await running();
    await e.handle('/start');
    await ride(1);
    code = 0;
    await ride(1);
    const beacon = vi.fn((_url: string, _body: string) => true);
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: beacon });
    window.dispatchEvent(new Event('pagehide'));
    expect(JSON.parse(beacon.mock.calls.at(-1)![1]).map((x: [string]) => x[0])).toContain('sample');
  });

  it('takes the ride back if another tab was faster after a restart', async () => {
    const { e } = await running();
    await e.handle('/start');
    latestStream().emit('engine', { owner: false, running: true, viewers: 1 });
    await vi.advanceTimersByTimeAsync(10);
    expect(vi.mocked(fetch).mock.calls.map(c => String(c[0]))).toEqual(expect.arrayContaining([expect.stringMatching(/^\/engine\/claim\?id=/)]));
    expect(e.status.ride.state).toBe('recording');
  });
});
