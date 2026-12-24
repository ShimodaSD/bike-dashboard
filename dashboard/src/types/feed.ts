// The live feed: what the engine (engine/engine.ts) sends to the pages, and through the logger
// (logger/hub.py) to a phone or a second tab. The logger reads `ride`, `ftp.test`, `workout` and the samples.
import type { Workout } from './workout';
import type { CoachStatus } from './coach';

// The four ride series shown on the charts.
export type SeriesKey = 'power_w' | 'cadence_rpm' | 'heart_rate_bpm' | 'speed_kmh';

// `live` (every trainer packet) and `preview` (1 Hz before Start / after Finish): instant numbers.
// speed and heart rate are null when the trainer sends no speed or there is no HR source.
export interface LiveValues {
  power_w: number;
  cadence_rpm: number;
  speed_kmh: number | null;
  heart_rate_bpm: number | null;
}

// `sample`: one recorded second. `t` is its index in the ride history.
export interface Sample extends LiveValues {
  t: number;
  timestamp_utc: string;
  lap: number;                       // 1-based
  distance_m: number;
  energy_kj: number;
  grade_pct: number | null;          // set while trainer control is on
}

export type TrainerState = 'starting' | 'searching' | 'connected' | 'demo' | 'reconnecting' | 'off';
export type HrState = 'off' | 'searching' | 'connected' | 'reconnecting';
export type RideState = 'ready' | 'recording' | 'finished';
export type DeviceRole = 'trainer' | 'hr';

export interface HrStatus {
  state: HrState;
  device: string | null;
}

export interface RideStatus {
  state: RideState;
  n: number;                         // ride number in this run
  fit: string | null;                // the finished ride's .FIT file name
  paused?: boolean;                  // Pause pressed: the timer stops, nothing is recorded
  dir: string;                       // ride folder name (logger)
  start?: string | null;             // when Start was pressed, ISO: names the .FIT
  saved?: boolean;                   // logger: is the finished ride's .FIT on disk yet?
  kg?: number | null;                // rider weight and FTP saved with this ride (sent with Start)
  ftp?: number | null;
}

// Device panel: what each role connects to.
export interface DeviceChoice {
  mode: 'auto' | 'device' | 'off';
  address?: string | null;
  name?: string | null;
}

// Climb feel (engine/control.ts SIM_DEFAULTS).
export interface SimSettings {
  difficulty: number;                // % of the grade sent to the trainer
  crr: number;                       // rolling resistance
  cw: number;                        // wind resistance coefficient, kg/m
}

// Trainer control (engine/control.ts)
export type ControlState = 'off' | 'connecting' | 'on' | 'waiting' | 'lost' | 'error' | 'unsupported';
export interface ControlStatus {
  enabled: boolean;
  state: ControlState;
  mode: 'sim' | 'erg';
  grade: number;                     // % (Climb mode): the road grade picked
  trainer_grade: number;             // % the trainer is sent: grade x difficulty
  sim: SimSettings;                  // climb feel
  power_w: number;                   // W (ERG mode)
  msg: string | null;
  supports: { sim: boolean; erg: boolean };
  power_range: [number, number];
}

// FTP test (engine/ftp-test.ts). Steps: lo / hi = power target as a fraction of FTP, null = no target.
export interface FtpStep {
  name: string;
  dur: number;                       // s
  lo: number | null;
  hi: number | null;
  test?: boolean;                    // the 20 minutes that set the FTP
}

export interface FtpResult {
  id: string;
  date: string;                      // local time, ISO
  ftp: number;                       // W, 95 % of avg_w
  avg_w: number;                     // 20 min average power
  max_w?: number;
  avg_hr?: number | null;
  max_hr?: number | null;
  avg_cad?: number | null;
  ftp_before?: number | null;        // the dashboard's FTP when the test started
  ride?: string | null;              // ride folder
}

export interface FtpTestRun {
  state: 'running' | 'done' | 'stopped';
  t0: number;                        // ride second the test started at
  ftp_before: number | null;
  result: FtpResult | null;          // set when done (null if the 20 min had no power)
}

export interface FtpStatus {
  test: FtpTestRun | null;
  results: FtpResult[];              // newest first
  protocol: FtpStep[];
  factor: number;                    // 0.95
}

// Your times on a route (engine/climb-times.ts, route/race.ts).
export interface ClimbRun {
  key: string;                       // the ride's start and the second the route began: one run, saved once
  date: string;                      // when the top was reached, ISO
  secs: number;
}
export interface ClimbTimes {
  id: string;                        // the road's shape and where the speed comes from
  name: string;
  total: number;                     // m
  runs: ClimbRun[];                  // fastest first
  splits: number[];                  // the best run: seconds at 0 %, 1 % … 100 % of the way
}

export interface Status {
  state: TrainerState;
  connected: boolean;
  device: string | null;
  hr: HrStatus;
  ride: RideStatus;
  devices?: Record<DeviceRole, DeviceChoice>;
  control?: ControlStatus;
  ftp?: FtpStatus;
  climbs?: ClimbTimes[];             // the last ridden route first
  coach?: CoachStatus;               // logger/coach.py: Ask Claude on the Ride review
  workout?: Workout | null;          // the loaded workout, the same on every screen (logger)
}


// `init`: the whole ride so far, sent on connect, Start and Clear.
export interface InitPayload {
  history: Sample[];
  laps: number[];                    // history index where each lap starts
  status: Status;
}

// Event name -> JSON payload.
export interface FeedEvents {
  init: InitPayload;
  sample: Sample;
  live: LiveValues;
  preview: LiveValues;
  laps: number[];
  status: Status;
}
