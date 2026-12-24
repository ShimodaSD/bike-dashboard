// The one engine behind the dashboard, for the Mac and the website alike. It runs in a Chrome or Edge tab:
// Bluetooth (bluetooth.ts), one sample a second, laps, pause, trainer control (control.ts), the FTP test
// (ftp-test.ts) and the .FIT (fit.ts). Pages follow it as a live feed (init, sample, live, preview,
// laps, status) and drive it with commands (/start, /lap, /control/grade ...).
//
// Where the ride is kept depends on the build:
//   website   in this browser, every few seconds: a closed or reloaded tab comes back with the ride
//             finished, ready to resume or download
//   logger    `link` sends every second to the logger, which writes it to rides/. A reloaded tab gets the
//             ride back (`seed`) still recording: it waits for the trainer and carries on.
import type { CoachStatus } from '../types/coach';
import type { ClimbTimes, DeviceChoice, DeviceRole, FeedEvents, FtpResult, FtpTestRun, HrState, LiveValues, RideStatus, Sample, SimSettings, Status, TrainerState } from '../types/feed';
import type { Workout } from '../types/workout';
import type { FeedHandlers } from '../backend/api';
import { Devices, type DeviceHost } from './bluetooth';
import { addRun, readRun } from './climb-times';
import { TrainerControl } from './control';
import { FtpTests } from './ftp-test';
import { buildFit, fitName } from './fit';
import { browserStore, type Store } from './saved';
import type { Reading } from './packets';

type Event = keyof FeedEvents;
interface Client { h: FeedHandlers; gap: number; last: number }
type Kind = 'power_w' | 'cadence_rpm' | 'speed_kmh' | 'heart_rate_bpm' | 'hr_device';

/** The logger's side of the engine tab (backend/helper.ts). */
export interface EngineLink {
  dir: string;                                    // this run's ride folder
  watched: boolean;                               // another screen shows the ride: it wants the live numbers too
  send(event: string, data: unknown): void;
  packet(service: string, characteristic: string, hex: string): void;
  saveFit(name: string, bytes: Uint8Array): Promise<boolean>;
}

/** What the logger gives the tab that runs the ride: saved settings and the ride so far. */
export interface Seed {
  demo: boolean;
  dir: string;
  settings: { sim?: Partial<SimSettings>; ftpTests?: FtpResult[]; workout?: Workout | null; climbs?: ClimbTimes[]; devices?: Partial<Record<DeviceRole, DeviceChoice>> };
  ride: RideStatus;
  history: Sample[];
  laps: number[];
  test?: FtpTestRun | null;
  coach?: CoachStatus;
}

const SAVE_EVERY = 5;                             // s: the ride in progress is kept in this browser this often
const RIDE_KEY = 'ride';
const COLS = ['t', 'timestamp_utc', 'lap', 'power_w', 'cadence_rpm', 'speed_kmh', 'heart_rate_bpm', 'distance_m', 'energy_kj', 'grade_pct'] as const;

const kgOf = (q: URLSearchParams) => {
  const v = Math.round(parseFloat(q.get('kg') || '') * 10) / 10;
  return Number.isFinite(v) && v >= 30 && v <= 200 ? v : null;
};
const ftpOf = (q: URLSearchParams) => {
  const v = Math.round(parseFloat(q.get('ftp') || ''));
  return Number.isFinite(v) && v >= 50 && v <= 600 ? v : null;
};
const onOff = (q: URLSearchParams) => {
  const v = q.get('on');
  if (v !== '0' && v !== '1') throw new RangeError('on is 0 or 1');
  return v === '1';
};
const SIM_KEYS = ['difficulty', 'crr', 'cw'];
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const finite = (s: string | null) => {
  const v = s == null || s === '' ? NaN : Number(s);
  if (!Number.isFinite(v)) throw new RangeError('not a number');
  return v;
};
const isoSeconds = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, '+00:00');

export class Engine implements DeviceHost {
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
  private fit: { name: string; url: string; bytes: Uint8Array } | null = null;
  private livePending = false;
  private next = 0;                                       // ms: when the next second is due

  constructor(readonly demo: boolean, private store: Store = browserStore(demo), private link: EngineLink | null = null, seed?: Seed) {
    this.status = {
      state: 'off', connected: false, device: null,
      hr: { state: 'off', device: null },
      ride: seed?.ride ?? { state: 'ready', n: 0, fit: null, paused: false, kg: null, dir: '' },
    };
    if (seed) this.status = { ...this.status, workout: seed.settings.workout ?? null, coach: seed.coach };
    const publish = () => this.publishStatus();
    this.control = new TrainerControl(() => { this.status.control = this.control.snapshot(); publish(); },
                                      store.load('sim'), s => store.save('sim', s));
    this.status.control = this.control.snapshot();
    const results = store.load('ftpTests');
    this.ftp = new FtpTests(Array.isArray(results) ? results : [], r => store.save('ftpTests', r),
                            () => { this.status.ftp = this.ftp.snapshot(); publish(); });
    this.ftp.test = seed?.test ?? null;
    this.status.ftp = this.ftp.snapshot();
    const climbs = store.load('climbs');
    this.status.climbs = Array.isArray(climbs) ? climbs : [];
    this.devices = new Devices(this, store.load('devices'), demo);
    this.status.devices = this.devices.choice;
    if (seed) this.restoreSeed(seed); else this.restoreRide();
  }

  /** Start Bluetooth (or the demo) and the 1 Hz timeline. */
  start() {
    void this.devices.restore();
    this.next = Date.now() + 1000;
    setInterval(() => this.pump(), 250);
    // closing this tab stops the recording: the browser asks first
    window.addEventListener('beforeunload', e => { if (this.recording && !this.demo) e.preventDefault(); });
  }

  /** A trainer is connected or a ride is recording: this tab can't be swapped for another one. */
  get busy() { return this.status.connected || this.recording; }

  // -- the feed ------------------------------------------------------------------
  subscribe(rate: number, h: FeedHandlers): () => void {
    const c: Client = { h, gap: rate ? 1000 / Math.max(0.5, rate) : 0, last: 0 };
    this.clients.add(c);
    queueMicrotask(() => this.clients.has(c) && h.init(this.copy({ history: this.history, laps: this.laps, status: this.status })));
    return () => { this.clients.delete(c); };
  }

  // Each page gets its own copy, as JSON from the logger would, so React sees new objects.
  private copy<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }

  private broadcast<K extends Event>(event: K, data: FeedEvents[K]) {
    this.link?.send(event, data);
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
  saveChoice(choice: Record<DeviceRole, DeviceChoice>) { this.store.save('devices', choice); }
  packet(service: string, characteristic: string, d: DataView) {
    if (!this.link) return;
    let hex = '';
    for (let i = 0; i < d.byteLength; i++) hex += d.getUint8(i).toString(16).padStart(2, '0');
    this.link.packet(service, characteristic, hex);
  }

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
    if (this.livePending || !(this.clients.size || this.link?.watched)) return;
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
    if (this.clients.size || this.link?.watched) this.broadcast('live', this.now());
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
    this.ftp.onSample(this.history, this.status.ride.dir);
    if (this.history.length % SAVE_EVERY === 0) this.keep();
  }

  // -- ride control --------------------------------------------------------------------
  private setRide(patch: Partial<Status['ride']>) { this.status = { ...this.status, ride: { ...this.status.ride, ...patch } }; }
  private get recording() { return this.status.ride.state === 'recording'; }

  /** kg, ftp: the rider's weight and FTP, saved with the ride. test: this ride is an FTP test. */
  startRide(kg: number | null, ftp: number | null, test = false) {
    if (this.recording) return false;
    this.history = []; this.laps = [0];
    this.distance = this.energy = 0;
    this.dropFit();
    this.setRide({ state: 'recording', n: this.status.ride.n + 1, fit: null, paused: false, kg, ftp, saved: undefined,
                   dir: this.link?.dir ?? '', start: new Date().toISOString() });
    if (test) this.ftp.begin(ftp); else this.ftp.onRideStart();
    this.broadcast('init', { history: [], laps: this.laps, status: this.status });
    this.keep();
    return true;
  }

  finishRide() {
    this.control.toFlat();
    if (!this.recording) return false;
    this.makeFit();
    this.setRide({ state: 'finished', paused: false, fit: this.fit?.name ?? null, saved: this.link && this.fit ? false : undefined });
    this.ftp.onRideFinish();
    this.publishStatus();
    this.keep();
    void this.saveFit();
    return true;
  }

  resumeRide() {
    if (this.recording || !this.history.length) return false;
    this.dropFit();
    this.setRide({ state: 'recording', fit: null, paused: false, saved: undefined });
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
    this.dropFit();
    this.setRide({ state: 'ready', fit: null, paused: false, kg: null, saved: undefined, start: null });
    this.ftp.onRideStart();
    this.broadcast('init', { history: [], laps: this.laps, status: this.status });
    this.store.save(RIDE_KEY, null);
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
    const { kg, start } = this.status.ride;
    const bytes = buildFit(this.history, this.laps, kg ?? null);
    const blob = new Blob([bytes as BlobPart], { type: 'application/vnd.ant.fit' });
    this.fit = { name: fitName(new Date(start || this.history[0].timestamp_utc)), url: URL.createObjectURL(blob), bytes };
  }
  /** Send the finished ride's file to the logger, again and again until it is on disk. */
  private async saveFit() {
    const fit = this.fit;
    if (!fit || !this.link) return;
    while (this.fit === fit) {
      if (await this.link.saveFit(fit.name, fit.bytes)) {
        if (this.fit === fit) { this.setRide({ saved: true }); this.publishStatus(); }
        return;
      }
      await sleep(3000);
    }
  }
  private dropFit() {
    if (this.fit) URL.revokeObjectURL(this.fit.url);
    this.fit = null;
  }
  fitUrl() { return this.fit?.url ?? null; }

  // -- the ride kept in this browser --------------------------------------------------------
  private keep() {
    if (this.link) return;                                  // the logger has every second already
    this.store.save(RIDE_KEY, { cols: COLS, rows: this.history.map(s => COLS.map(c => s[c])), laps: this.laps,
                                ride: this.status.ride, distance: this.distance, energy: this.energy });
  }

  private restoreRide() {
    const r = this.store.load(RIDE_KEY) as { cols?: string[]; rows?: unknown[][]; laps?: number[]; ride?: RideStatus; start?: string | null;
                                             distance?: number; energy?: number } | undefined;
    if (!r || !Array.isArray(r.rows) || !r.rows.length || !Array.isArray(r.cols) || !r.ride) return;
    const cols = r.cols;
    this.history = r.rows.map(row => Object.fromEntries(cols.map((c, i) => [c, row[i] ?? null])) as unknown as Sample);
    this.laps = Array.isArray(r.laps) && r.laps.length ? r.laps : [0];
    this.distance = r.distance || 0; this.energy = r.energy || 0;
    this.status.ride = { ...r.ride, start: r.ride.start ?? r.start };       // older versions kept `start` outside `ride`
    this.makeFit();                                         // a ride left mid-way comes back finished
    this.setRide({ state: 'finished', paused: false, fit: this.fit?.name ?? null });
  }

  /** The logger's copy of the ride: still recording if it was, so it goes on once the trainer is back. */
  private restoreSeed({ history, laps }: Seed) {
    this.history = history;
    this.laps = laps.length ? laps : [0];
    const last = history[history.length - 1];
    this.distance = last?.distance_m ?? 0; this.energy = last?.energy_kj ?? 0;
    if (this.status.ride.state !== 'finished') return;
    this.makeFit();
    if (this.status.ride.saved === false) void this.saveFit();
  }

  /** The ride from its first second, for a logger that (re)started and for this tab's pages. */
  sendWholeRide() { this.broadcast('init', { history: this.history, laps: this.laps, status: this.status }); }

  private setWorkout(body: string | undefined) {
    if (body === undefined) return false;
    if (!this.link) return true;                            // website: the dashboard keeps it in this browser
    const workout = body ? JSON.parse(body) as Workout : null;
    this.status = { ...this.status, workout };
    this.store.save('workout', workout);
    this.publishStatus();
    return true;
  }

  /** Your times on the routes (climb-times.ts): a finished run, or one route cleared. */
  private setClimbs(climbs: ClimbTimes[]) {
    if (climbs === this.status.climbs) return;
    this.status = { ...this.status, climbs };
    this.store.save('climbs', climbs);
    this.publishStatus();
  }

  /** The logger is stopping: finish and save the ride, flat road, let go of the trainer. */
  private async shutdown() {
    this.finishRide();
    await Promise.all([this.control.close().then(() => this.devices.close()),
                       (async () => { while (this.status.ride.saved === false) await sleep(50); })()]);
    return true;
  }

  // -- commands: from this tab's pages, or passed on by the logger ---------------------------------------------------
  /** One dashboard command. Resolves true when it was accepted (HTTP 200 from the logger). */
  async handle(path: string, body?: string): Promise<boolean> {
    const [p, query = ''] = path.split('?');
    const q = new URLSearchParams(query);
    try {
      switch (p) {
        case '/lap': this.addLap(); return true;
        case '/start': return this.startRide(kgOf(q), ftpOf(q));
        case '/finish': return this.finishRide() || true;
        case '/resume': return this.resumeRide();
        case '/pause': return this.setPaused(onOff(q));
        case '/clear': this.clear(); return true;
        case '/ride/weight':
          if (!this.recording) return false;
          this.setRide({ kg: kgOf(q) }); this.publishStatus(); return true;
        case '/control': this.control.setEnabled(onOff(q)); return true;
        case '/control/grade': this.control.setGrade(finite(q.get('pct'))); return true;
        case '/control/power': this.control.setPower(finite(q.get('w'))); return true;
        case '/control/sim': {
          const s: Record<string, number> = {};
          for (const [k, v] of q) { if (!SIM_KEYS.includes(k)) return false; s[k] = finite(v); }
          if (!Object.keys(s).length) return false;
          this.control.setSim(s); return true;
        }
        case '/ftp-test/start': return this.startRide(kgOf(q), ftpOf(q), true);
        case '/ftp-test/cancel': return this.ftp.cancel();
        case '/ftp-test/delete': return this.ftp.delete(q.get('id') || '');
        case '/devices/off': {
          const role = q.get('role');
          if (role !== 'trainer' && role !== 'hr') return false;
          this.devices.off(role); return true;
        }
        case '/workout': return this.setWorkout(body);
        case '/climb/run': this.setClimbs(addRun(this.status.climbs ?? [], readRun(body ?? ''))); return true;
        case '/climb/clear': this.setClimbs((this.status.climbs ?? []).filter(c => c.id !== q.get('id'))); return true;
        case '/shutdown': return await this.shutdown();
        default: return false;
      }
    } catch {
      return false;
    }
  }
}
