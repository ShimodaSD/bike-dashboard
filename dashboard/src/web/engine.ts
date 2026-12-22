// The website build's stand-in for the logger: the same live feed (init, sample, live, preview, laps,
// status) and the same commands (/start, /lap, /control/grade ...), answered in this tab. A port of
// Live in logger/live_state.py and handle_http() in logger/web_server.py (keep them in step), with Bluetooth from
// web/bluetooth.ts, trainer control from web/control.ts, the FTP test from web/ftp-test.ts and the
// .FIT from web/fit.ts. The ride in progress is kept in this browser every few seconds, so a closed
// or reloaded tab comes back with it (finished, ready to resume or download).
import type { DeviceChoice, DeviceRole, FeedEvents, HrState, LiveValues, Sample, Status, TrainerState } from '../types/feed';
import type { FeedHandlers } from '../backend/api';
import { Devices, type DeviceHost } from './bluetooth';
import { TrainerControl } from './control';
import { FtpTests } from './ftp-test';
import { buildFit, fitName } from './fit';
import { load, save } from './saved';
import type { Reading } from './packets';

type Event = keyof FeedEvents;
interface Client { h: FeedHandlers; gap: number; last: number }
type Kind = 'power_w' | 'cadence_rpm' | 'speed_kmh' | 'heart_rate_bpm' | 'hr_device';

const SAVE_EVERY = 5;                             // s: the ride in progress is kept in this browser this often
const RIDE_KEY = 'ride';
const COLS = ['t', 'timestamp_utc', 'lap', 'power_w', 'cadence_rpm', 'speed_kmh', 'heart_rate_bpm', 'distance_m', 'energy_kj', 'grade_pct'] as const;

const kgOf = (q: URLSearchParams) => {
  const v = Math.round(parseFloat(q.get('kg') || '') * 10) / 10;
  return Number.isFinite(v) && v >= 30 && v <= 200 ? v : null;
};
const finite = (s: string | null) => {
  const v = s == null || s === '' ? NaN : Number(s);
  if (!Number.isFinite(v)) throw new RangeError('not a number');
  return v;
};
const isoSeconds = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, '+00:00');

export class Engine implements DeviceHost {
  readonly demo: boolean;
  history: Sample[] = [];
  laps = [0];
  status: Status;
  control: TrainerControl;
  ftp: FtpTests;
  devices: Devices;
  private vals = new Map<Kind, [number, number]>();     // field -> [value, ms]
  private clients = new Set<Client>();
  private distance = 0;
  private energy = 0;
  private rideStart: Date | null = null;
  private fit: { name: string; url: string } | null = null;
  private livePending = false;
  private next = 0;                                       // ms: when the next second is due
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(demo: boolean) {
    this.demo = demo;
    this.status = {
      state: 'off', connected: false, device: null,
      hr: { state: 'off', device: null },
      ride: { state: 'ready', n: 0, fit: null, paused: false, kg: null, dir: '' },
    };
    const publish = () => this.publishStatus();
    this.control = new TrainerControl(() => { this.status.control = this.control.snapshot(); publish(); },
                                      demo ? null : load('sim'), s => !demo && save('sim', s));
    this.status.control = this.control.snapshot();
    const results = demo ? [] : load('ftpTests');
    this.ftp = new FtpTests(Array.isArray(results) ? results : [], r => !demo && save('ftpTests', r),
                            () => { this.status.ftp = this.ftp.snapshot(); publish(); });
    this.status.ftp = this.ftp.snapshot();
    this.devices = new Devices(this, demo ? null : load('devices'), demo);
    this.status.devices = this.devices.choice;
    if (!demo) this.restoreRide();
  }

  /** Start Bluetooth (or the demo) and the 1 Hz timeline. */
  start() {
    void this.devices.restore();
    this.next = Date.now() + 1000;
    this.timer = setInterval(() => this.pump(), 250);
  }

  // -- the feed ------------------------------------------------------------------
  subscribe(rate: number, h: FeedHandlers): () => void {
    const c: Client = { h, gap: rate ? 1000 / Math.max(0.5, rate) : 0, last: 0 };
    this.clients.add(c);
    queueMicrotask(() => this.clients.has(c) && h.init(this.copy({ history: this.history, laps: this.laps, status: this.status })));
    return () => { this.clients.delete(c); };
  }

  // Each tab gets its own copy, as the logger's JSON would, so React sees new objects.
  private copy<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }

  private broadcast<K extends Event>(event: K, data: FeedEvents[K]) {
    if (!this.clients.size) return;
    const json = JSON.stringify(data), now = Date.now();
    for (const c of this.clients) {
      if (event === 'live' && c.gap) {
        if (now - c.last < c.gap - 50) continue;           // this tab asked for fewer updates
        c.last = now;
      }
      (c.h[event] as (d: FeedEvents[K]) => void)(JSON.parse(json));
    }
  }

  publishStatus() {
    this.status.devices = this.devices?.choice;
    this.broadcast('status', this.status);
  }
  publish() { this.publishStatus(); }

  // -- DeviceHost: what Bluetooth reports ----------------------------------------------
  setTrainer(state: TrainerState, device: string | null = null) {
    this.status = { ...this.status, state, connected: state === 'connected' || state === 'demo', device };
    this.publishStatus();
  }
  setHr(state: HrState, device: string | null = null) {
    this.status = { ...this.status, hr: { state, device } };
    this.publishStatus();
  }
  saveChoice(choice: Record<DeviceRole, DeviceChoice>) { save('devices', choice); }

  update(r: Reading) {
    const now = Date.now();
    for (const k of ['power_w', 'cadence_rpm', 'speed_kmh', 'heart_rate_bpm'] as const) {
      const v = r[k];
      if (v == null || (k === 'heart_rate_bpm' && v <= 0)) continue;   // FTMS sends HR 0 when no strap is paired
      this.vals.set(k, [v, now]);
    }
    this.pushLive();
    this.pump();                                          // packets keep the clock going in a background tab
  }
  updateHr(bpm: number) {
    if (bpm > 0) { this.vals.set('hr_device', [bpm, Date.now()]); this.pushLive(); }
  }
  power() { return this.get('power_w', 3) || 0; }

  private get(k: Kind, maxAge: number): number | null {
    const v = this.vals.get(k);
    return v && Date.now() - v[1] <= maxAge * 1000 ? v[0] : null;
  }

  private now(): LiveValues {
    const spd = this.get('speed_kmh', 3), hr = this.get('hr_device', 5) ?? this.get('heart_rate_bpm', 10);
    return { power_w: Math.round(this.get('power_w', 3) || 0), cadence_rpm: Math.round(this.get('cadence_rpm', 3) || 0),
             speed_kmh: spd == null ? (this.vals.has('speed_kmh') ? 0 : null) : Math.round(spd * 100) / 100,
             heart_rate_bpm: hr == null ? null : Math.round(hr) };
  }

  // Packets that arrive together (power and cadence often come a few ms apart) share one push.
  private pushLive() {
    if (this.livePending || !this.clients.size) return;
    this.livePending = true;
    setTimeout(() => { this.livePending = false; this.broadcast('live', this.now()); }, 5);
  }

  // -- 1 Hz timeline -----------------------------------------------------------------
  /** Record every second that is due. Timers slow down in a background tab, so this catches up. */
  pump() {
    const now = Date.now();
    if (now - this.next > 60_000) this.next = now;        // the computer slept: don't fill the gap
    let n = 0;
    while (now >= this.next && n++ < 120) { this.next += 1000; this.tick(); }
  }

  private tick() {
    if (!this.status.connected) return;                    // paused while disconnected
    if (this.clients.size) this.broadcast('live', this.now());
    const v = this.now();
    const rec = this.status.ride;
    if (rec.state !== 'recording' || rec.paused) { this.broadcast('preview', v); return; }
    this.distance += (v.speed_kmh || 0) / 3.6;
    this.energy += Math.max(v.power_w, 0) / 1000;
    const s: Sample = {
      ...v, t: this.history.length, timestamp_utc: isoSeconds(new Date()), lap: this.laps.length,
      distance_m: Math.round(this.distance * 10) / 10, energy_kj: Math.round(this.energy * 100) / 100,
      grade_pct: this.control.currentGrade(),
    };
    this.history.push(s);
    this.broadcast('sample', s);
    this.ftp.onSample(this.history);
    if (this.history.length % SAVE_EVERY === 0) this.keep();
  }

  // -- ride control --------------------------------------------------------------------
  private setRide(patch: Partial<Status['ride']>) { this.status = { ...this.status, ride: { ...this.status.ride, ...patch } }; }
  private get recording() { return this.status.ride.state === 'recording'; }

  startRide(kg: number | null) {
    if (this.recording) return false;
    this.history = []; this.laps = [0];
    this.distance = this.energy = 0;
    this.rideStart = new Date();
    this.dropFit();
    this.setRide({ state: 'recording', n: this.status.ride.n + 1, fit: null, paused: false, kg });
    this.ftp.onRideStart();
    this.broadcast('init', { history: [], laps: this.laps, status: this.status });
    this.keep();
    return true;
  }

  finishRide() {
    this.control.toFlat();
    if (!this.recording) return false;
    this.makeFit();
    this.setRide({ state: 'finished', paused: false, fit: this.fit?.name ?? null });
    this.ftp.onRideFinish();
    this.publishStatus();
    this.keep();
    return true;
  }

  resumeRide() {
    if (this.recording || !this.history.length) return false;
    this.dropFit();
    this.setRide({ state: 'recording', fit: null, paused: false });
    this.ftp.onRideResume();
    this.publishStatus();
    return true;
  }

  setPaused(on: boolean) {
    if (!this.recording || !!this.status.ride.paused === on) return false;
    this.setRide({ paused: on });
    this.publishStatus();
    this.keep();
    return true;
  }

  clear() {
    this.history = []; this.laps = [0];
    this.distance = this.energy = 0;
    this.rideStart = null;
    this.dropFit();
    this.setRide({ state: 'ready', fit: null, paused: false, kg: null });
    this.ftp.onRideStart();
    this.broadcast('init', { history: [], laps: this.laps, status: this.status });
    if (!this.demo) save(RIDE_KEY, null);
  }

  addLap() {
    if (this.recording && this.history.length > this.laps[this.laps.length - 1]) {
      this.laps.push(this.history.length);
      this.broadcast('laps', this.laps);
    }
  }

  // -- the .FIT ----------------------------------------------------------------------
  private makeFit() {
    this.dropFit();
    if (!this.history.length) return;
    const bytes = buildFit(this.history, this.laps, this.status.ride.kg ?? null);
    const blob = new Blob([bytes as BlobPart], { type: 'application/vnd.ant.fit' });
    this.fit = { name: fitName(this.rideStart || new Date(this.history[0].timestamp_utc)), url: URL.createObjectURL(blob) };
  }
  private dropFit() {
    if (this.fit) URL.revokeObjectURL(this.fit.url);
    this.fit = null;
  }
  fitUrl() { return this.fit?.url ?? null; }

  // -- the ride kept in this browser --------------------------------------------------------
  private keep() {
    if (this.demo) return;
    save(RIDE_KEY, { cols: COLS, rows: this.history.map(s => COLS.map(c => s[c])), laps: this.laps,
                     ride: this.status.ride, start: this.rideStart?.toISOString() ?? null,
                     distance: this.distance, energy: this.energy });
  }

  private restoreRide() {
    const r = load(RIDE_KEY) as { cols?: string[]; rows?: unknown[][]; laps?: number[]; ride?: Status['ride']; start?: string | null;
                                  distance?: number; energy?: number } | undefined;
    if (!r || !Array.isArray(r.rows) || !r.rows.length || !Array.isArray(r.cols) || !r.ride) return;
    const cols = r.cols;
    this.history = r.rows.map(row => Object.fromEntries(cols.map((c, i) => [c, row[i] ?? null])) as unknown as Sample);
    this.laps = Array.isArray(r.laps) && r.laps.length ? r.laps : [0];
    this.distance = r.distance || 0; this.energy = r.energy || 0;
    this.rideStart = r.start ? new Date(r.start) : null;
    this.makeFit();                                         // a ride left mid-way comes back finished
    this.status.ride = { ...r.ride, state: 'finished', paused: false, fit: this.fit?.name ?? null };
  }

  // -- commands: the logger's POST paths ---------------------------------------------------
  /** One dashboard command. Resolves true when it was accepted (the logger's 200). */
  async handle(path: string, body?: string): Promise<boolean> {
    const [p, query = ''] = path.split('?');
    const q = new URLSearchParams(query);
    try {
      switch (p) {
        case '/lap': this.addLap(); return true;
        case '/start': return this.startRide(kgOf(q));
        case '/finish': return this.finishRide() || true;
        case '/resume': return this.resumeRide();
        case '/pause': return this.setPaused(q.get('on') === '1');
        case '/clear': this.clear(); return true;
        case '/ride/weight':
          if (!this.recording) return false;
          this.setRide({ kg: kgOf(q) }); this.publishStatus(); return true;
        case '/control': this.control.setEnabled(q.get('on') === '1'); return true;
        case '/control/grade': this.control.setGrade(finite(q.get('pct'))); return true;
        case '/control/power': this.control.setPower(finite(q.get('w'))); return true;
        case '/control/sim': {
          const s: Record<string, number> = {};
          for (const k of ['difficulty', 'crr', 'cw']) if (q.has(k)) s[k] = finite(q.get(k));
          this.control.setSim(s); return true;
        }
        case '/ftp-test/start': {
          const ftp = q.get('ftp') ? Math.trunc(finite(q.get('ftp'))) : null;
          if (!this.startRide(kgOf(q))) return false;
          this.ftp.begin(ftp && ftp >= 50 && ftp <= 600 ? ftp : null);
          return true;
        }
        case '/ftp-test/cancel': return this.ftp.cancel();
        case '/ftp-test/delete': return this.ftp.delete(q.get('id') || '');
        case '/devices/off': {
          const role = q.get('role');
          if (role !== 'trainer' && role !== 'hr') return false;
          this.devices.off(role); return true;
        }
        case '/workout': return body !== undefined;         // the dashboard keeps the workout in this browser
        default: return false;
      }
    } catch {
      return false;
    }
  }
}

let engine: Engine | null = null;

/** The one engine of this tab, started on first use. */
export function getEngine(): Engine {
  if (!engine) {
    const demo = typeof location !== 'undefined' && new URLSearchParams(location.search).has('demo');
    engine = new Engine(demo);
    engine.start();
  }
  return engine;
}
