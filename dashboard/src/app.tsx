// X2Max live dashboard (React). Talks to logger/thinkrider_logger.py:
//   GET  /events  Server-Sent Events: init, sample, preview, status, laps,
//                 live (instant numbers on every trainer packet; ?live=2 caps it at 2/s)
//   POST /lap     start a new lap
//   POST /start?ftp=&kg=, /finish   begin / end a recorded ride (FTP and weight are saved with the ride)
//   POST /ride/weight?kg=   weight changed in Settings while recording
//   POST /pause?on=1|0     pause / resume the ride in progress (timer and workout stop)
//   POST /devices/scan, /devices/use|search|off?role=trainer|hr   device panel
//   POST /control?on=1|0, /control/grade?pct=, /control/power?w=   trainer control (control/climb.jsx)
//   POST /ftp-test/start|cancel|delete   guided FTP test and its saved results (ftp/ftp.tsx)
//   POST /clear   empty the dashboard (files on disk stay)
//   POST /quit    stop the logger
//   GET  /ride.fit  the finished ride (or the ride so far)
//
//
// Pop out (mini/mini.tsx): ride time, speed, heart rate and cadence in a small always-on-top window.
//
// State comes from two external stores read with useSyncExternalStore: the logger's live feed
// (hooks/feed.js) and settings in localStorage (hooks/stored.js). Everything else is derived while
// rendering. Effects are kept for real outside systems only: feeding the uPlot charts, document key
// handling, the device scan while the Devices page is open, and the trainer / audio.
//
// Pages (hooks/route.ts, nav/nav.tsx): Live, Training, Stats, Past rides, Devices, Settings, picked by the
// URL hash. The feed and the ride buttons live above the pages, so a ride keeps recording and stays
// in reach on every page.
import { memo, useId, useState, useEffect, useRef, useMemo, type CSSProperties, type ReactNode } from 'react';
import { WorkoutBand, WorkoutSettings, workoutAt, tileTargets, type TileTarget, type TileTargets } from './workout/workout';
import { ClimbBand, useWorkoutControl, controlKey } from './control/climb';
import { useLiveFeed, type LiveNow, type RecentPower } from './hooks/feed';
import { useStored } from './hooks/stored';
import { useArmed, useEvent } from './hooks/hooks';
import { useCountdown } from './hooks/countdown';
import { RouteBand, RoutePage, useRouteControl } from './route/route-page';
import { routeProgress, type RouteData, type SpeedFrom } from './route/route';
import { ZONES, nz, fmtT, zoneOf, stats, bestPower, tssOf, fmtTss, avg3, livePower, kcalOf, type RideStats } from './util/ride';
import { Charts } from './charts/charts';
import { RideReview } from './review/review-panel';
import { TimeInHrZone, TimeInZone } from './review/zones';
import { HR_DEFAULT, hrZoneColor, hrZoneOf, hrZones, timeInHrZones, type HrSettings, type HrZone } from './hr/zones';
import { HrZonesSettings } from './hr/hr-settings';
import { PastRides } from './past/past-rides';
import { StatsPage } from './stats/stats-page';
import { LEVELS, PROFILE_SOURCE, fmtWkg, levelOf, wkgOf, type ProfileSex } from './util/profile';
import { useRoute, goLive, type Route } from './hooks/route';
import { useKeepScreenOn } from './hooks/wake-lock';
import { Nav, PageHead } from './nav/nav';
import { Train } from './train/train';
import { FtpTestBand, protocolWorkout, startFtpTest, testProgress } from './ftp/ftp';
import { useVoiceCues } from './voice/voice';
import { VoiceSettingsPanel, useVoiceSettings } from './voice/voice-settings';
import { PRI, type VoiceSettings } from './voice/cues';
import { say } from './voice/speak';
import { MiniButton, MiniPortal } from './mini/mini';
import type { DeviceChoice, DeviceKind, DeviceRole, FoundDevice, FtpResult, HrState, HrStatus, LiveValues, RideState,
  RideStatus, Sample, ScanStatus, Status, TrainerState } from './types/feed';
import type { Workout } from './types/workout';
import { WEB } from './backend/mode';
import { bluetoothMissing, fitHref, pickDevice, send } from './backend/api';
import { WebDevices, WebNotice } from './web/devices';

type Mode = RideState;                   // what the page shows: ready (preview), recording, finished
type LiveRate = 'auto' | 'fast' | 'saver';
// Which Download / Send buttons were used, for which .fit
interface Sent { fit: string | null; to: string[] }

// ------------------------------------------------------------------ constants & helpers

const CSV_COLS: (keyof Sample)[] = ['t', 'timestamp_utc', 'lap', 'power_w', 'cadence_rpm', 'speed_kmh',
                  'heart_rate_bpm', 'distance_m', 'energy_kj', 'grade_pct'];

const r0 = (v: number | null | undefined) => (nz(v) ? Math.round(v) : '–');

// ------------------------------------------------------------------ live feed (SSE): hooks/feed.js
// Instant numbers older than this are ignored (trainer stopped sending).
const FRESH_MS = 2500;

const post = (path: string) => { void send(path); };
// Touch screens say "Tap", mice say "Click".
const PRESS = typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches ? 'Tap' : 'Click';
const postLap = () => post('/lap');

// ------------------------------------------------------------------ header
// [dot colour, full label, short label for phones]
type PillRow<S> = [col: string, long: (s: S) => string, short: string];
const STATUS: Record<TrainerState, PillRow<Partial<Status>>> = {
  connected:    ['--good', s => `Trainer · ${s.device || 'connected'}`, 'Trainer'],
  demo:         ['--power', s => s.device ? `Demo · ${s.device.replace(/\s*\(demo\)$/i, '')}` : 'Demo · simulated data', 'Demo'],
  searching:    ['--warning', s => s.device ? `Looking for ${s.device}…` : 'Searching for trainer…', 'Searching…'],
  reconnecting: ['--warning', () => 'Trainer lost · reconnecting (timer paused)', 'Trainer lost'],
  starting:     ['--warning', () => 'Starting…', 'Starting…'],
  off:          ['--text-muted', () => (WEB ? 'No trainer · connect one' : 'Trainer search off'), WEB ? 'No trainer' : 'Trainer off'],
};

// Separate heart-rate device (Garmin watch broadcasting HR, chest strap ...)
const HR_STATUS: Record<HrState, PillRow<Partial<HrStatus>>> = {
  connected:    ['--good', h => `HR · ${h.device || 'connected'}`, 'HR'],
  searching:    ['--warning', h => h.device ? `HR · looking for ${h.device}` : 'HR · looking for watch or strap', 'HR…'],
  reconnecting: ['--warning', h => `HR · ${h.device || 'device'} lost, reconnecting`, 'HR lost'],
  off:          ['--text-muted', () => (WEB ? 'HR · not connected' : 'HR · off'), 'HR off'],
};
const Pill = ({ col, long, short }: { col: string; long: string; short: string }) => (
  <span className="pill"><span className="dot" style={{ background: `var(${col})` }} />
    <span className="long">{long}</span><span className="short" aria-hidden="true">{short}</span></span>);

// Buttons that need a second press: useArmed in hooks/hooks.js.
// Armed look: red fill plus a bar that drains over the 4 s, so the timeout is visible.
const armedCls = (armed: boolean, base = '') => (armed ? `${base} danger armed`.trim() : base);

// Sprint b logo: an italic b whose stem is the tallest bar of a rising chart and whose bowl is a wheel.
const Logo = () => (
  <svg className="logo" viewBox="0 36 212 184" aria-hidden="true" focusable="false">
    <g transform="translate(26 0) skewX(-12)">
      <rect x="20" y="168" width="22" height="48" rx="11" fill="var(--power)" />
      <rect x="54" y="128" width="22" height="88" rx="11" fill="var(--power)" />
      <rect x="88" y="40" width="24" height="176" rx="12" fill="var(--text-primary)" />
      <circle cx="158" cy="160" r="46" fill="none" stroke="var(--text-primary)" strokeWidth="24" />
      <circle cx="158" cy="160" r="12" fill="var(--hr)" />
    </g>
  </svg>
);

const Kbd = ({ k }: { k: string }) => <kbd aria-hidden="true">{k}</kbd>;

interface Actions {
  finishArmed: boolean; startArmed: boolean; paused: boolean;
  counting: number | null;              // seconds left of the countdown before Start or Resume, null when none runs
  lap: () => void; finish: (fromKey?: boolean) => void; start: (fromKey?: boolean) => void; pause: () => void;
  connect: (() => void) | null;         // no trainer: Start becomes Connect trainer
}
interface HeaderProps {
  status: Partial<Status>; ride: Partial<RideStatus>; act: Actions; page: Route; onNavigate: () => void;
  tools?: ReactNode;                    // the Pop out button, first in the ride buttons
}
export function Header({ status, ride, act, page, onNavigate, tools }: HeaderProps) {
  const devicesOpen = page === 'devices';
  const recording = ride.state === 'recording';
  const [col, txt, short] = (status.state && STATUS[status.state]) || ['--text-muted', () => status.state || 'Connecting…', 'Connecting…'];
  const hr: Partial<HrStatus> = status.hr || {};
  const hrPill = hr.state && HR_STATUS[hr.state];
  return (
    <header>
      <h1><a className="home" href="#" onClick={onNavigate} aria-label="Bike, Live training: go to Live"><Logo />Bike <span>Live training</span></a></h1>
      <a className={'pills' + (devicesOpen ? ' on' : '')} href="#devices" onClick={onNavigate}
         title="Choose the trainer and heart-rate device">
        <Pill col={col} long={txt(status)} short={short} />
        {hrPill && <Pill col={hrPill[0]} long={hrPill[1](hr)} short={hrPill[2]} />}
        <span className="sr-only">Open Devices</span>
      </a>
      <div className="controls">
        {tools}
        {recording ? <>
          <button className="primary lap" onClick={act.lap} aria-keyshortcuts="L">Lap <Kbd k="L" /></button>
          <button className={'pause' + (act.paused ? ' on' : '')} onClick={act.pause} aria-keyshortcuts="P"
                  aria-pressed={act.paused}>{act.counting != null ? 'Cancel resume' : act.paused ? 'Resume' : 'Pause'} <Kbd k="P" /></button>
          <button className={armedCls(act.finishArmed, 'finish')} onClick={() => act.finish()} aria-keyshortcuts="F">
            {act.finishArmed ? `${PRESS} again to finish` : <>Finish <Kbd k="F" /></>}</button>
        </> : act.connect ? <button className="start" onClick={act.connect} aria-keyshortcuts="S"
                                    title="No trainer connected: connect one before you start">
          Connect trainer <Kbd k="S" /></button>
        : act.counting != null ? <button className="start counting" onClick={() => act.start()} aria-keyshortcuts="S">
          Cancel start <Kbd k="S" /></button>
        : <button className={armedCls(act.startArmed, 'start')} onClick={() => act.start()} aria-keyshortcuts="S">
          {act.startArmed ? `${PRESS} again to start` : <>{ride.state === 'finished' ? 'Start new ride' : 'Start'} <Kbd k="S" /></>}
        </button>}
      </div>
    </header>
  );
}

// The countdown between pressing Start (or Resume) and the ride starting: a modal dialog with the seconds
// left, so the rider sees it from the saddle. Esc, Cancel or S (P when resuming) stops it. The number is keyed by the
// second, so its pop animation plays again each second.
const openModal = (d: HTMLDialogElement | null) => {
  if (!d || d.open) return;
  if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
};
function StartCountdown({ left, what, onCancel }: { left: number; what: string; onCancel: () => void }) {
  return (
    <dialog className="countdown" ref={openModal} aria-labelledby="countdown-h"
            onCancel={e => { e.preventDefault(); onCancel(); }}>
      <p id="countdown-h" className="cd-what">{what}</p>
      <p className="cd-n" role="timer" aria-live="assertive" aria-atomic="true">
        <span key={left}>{left}</span><span className="sr-only"> {left === 1 ? 'second' : 'seconds'}</span></p>
      <button className="cd-cancel" onClick={onCancel} autoFocus>Cancel <Kbd k="Esc" /></button>
    </dialog>);
}

// ------------------------------------------------------------------ settings
// The draft is what is typed; it is committed on blur / Enter. Keyed by the saved value, so a new
// FTP or weight (from here or another tab) starts a fresh draft instead of an effect copying it in.
function FtpField({ ftp, setFtp }: { ftp: number; setFtp: (v: number) => void }) {
  const [ftpDraft, setFtpDraft] = useState(String(ftp));
  const [ftpErr, setFtpErr] = useState(false);
  const commitFtp = () => {
    const v = Math.round(+ftpDraft);
    if (v >= 50 && v <= 600) { setFtp(v); setFtpDraft(String(v)); setFtpErr(false); } else { setFtpErr(true); setFtpDraft(String(ftp)); }
  };
  return (
    <div className="field">
      <label htmlFor="ftp">FTP</label>
      <div className="inline">
        <input id="ftp" type="number" inputMode="numeric" min="50" max="600" step="1" value={ftpDraft}
               aria-invalid={ftpErr} aria-describedby="ftp-help"
               onChange={e => { setFtpDraft(e.target.value); setFtpErr(false); }} onBlur={commitFtp}
               onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} /> W
      </div>
      <p id="ftp-help" className={'help' + (ftpErr ? ' err' : '')}>
        {ftpErr ? 'FTP must be between 50 and 600 W. Kept ' + ftp + ' W.' : 'Sets the power zones and the FTP line.'}</p>
    </div>
  );
}

function WeightField({ kg, setKg, ftp, sex }: { kg: number | null; setKg: (v: number | null) => void; ftp: number; sex: ProfileSex }) {
  // typed as text so a half-typed "7" or a comma ("72,5") isn't wiped while typing
  const [kgDraft, setKgDraft] = useState(kg == null ? '' : String(kg));
  const [kgErr, setKgErr] = useState(false);
  const commitKg = () => {
    const t = kgDraft.trim().replace(',', '.'), v = Math.round(+t * 10) / 10;
    if (t === '') { setKg(null); setKgErr(false); }
    else if (v >= 30 && v <= 200) { setKg(v); setKgDraft(String(v)); setKgErr(false); }
    else setKgErr(true);
  };
  return (
    <div className="field">
      <label htmlFor="kg">Weight</label>
      <div className="inline">
        <input id="kg" type="text" inputMode="decimal" value={kgDraft} aria-invalid={kgErr}
               onChange={e => { setKgDraft(e.target.value); setKgErr(false); }} onBlur={commitKg}
               onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} /> kg
      </div>
      <p className={'help' + (kgErr ? ' err' : '')}>
        {kgErr ? 'Weight must be between 30 and 200 kg.' : 'Used for W/kg and saved with each ride. FTP and weight are remembered in this browser.'}</p>
      {kg && !kgErr ? <FtpWkg ftp={ftp} kg={kg} sex={sex} /> : null}
    </div>
  );
}

// FTP per kg and its level on Coggan's power profile, with the next level up as a target.
function FtpWkg({ ftp, kg, sex }: { ftp: number; kg: number; sex: ProfileSex }) {
  const wkg = ftp / kg, level = levelOf('ft', wkg, sex);
  return (
    <p className="wkg-level" aria-live="polite">
      FTP <b>{fmtWkg(wkg)} W/kg</b> · <b>{level}</b>
      <small title={PROFILE_SOURCE}> on Coggan&apos;s power profile</small>
    </p>
  );
}

interface SettingsProps {
  ftp: number; setFtp: (v: number) => void; kg: number | null; setKg: (v: number | null) => void;
  sex: ProfileSex; setSex: (v: ProfileSex) => void;
  onCsv: () => void; canCsv: boolean; smooth: number; setSmooth: (v: number) => void;
  liveRate: LiveRate; setLiveRate: (v: LiveRate) => void; recording: boolean;
  hr: HrSettings; setHr: (v: HrSettings) => void;
  voice: VoiceSettings; setVoice: (v: VoiceSettings) => void;
  countdown: number; setCountdown: (v: number) => void;
}
// Grouped by what the rider is changing: about you, how the live numbers look, the data on disk.
// The workout and FTP test are on the Training page (train/train.tsx); Climb feel is in the
// Trainer control band on Live (control/climb-feel.tsx).
export function Settings({ ftp, setFtp, kg, setKg, sex, setSex, onCsv, canCsv, smooth, setSmooth, liveRate, setLiveRate, recording, hr, setHr, voice, setVoice, countdown, setCountdown }: SettingsProps) {
  return (
    <section className="page" aria-labelledby="settings-h">
      <PageHead id="settings-h" title="Settings" />
      <section className="settings" aria-labelledby="set-you">
        <h3 id="set-you">You</h3>
        <FtpField key={ftp} ftp={ftp} setFtp={setFtp} />
        <WeightField key={kg ?? ''} kg={kg} setKg={setKg} ftp={ftp} sex={sex} />
        <div className="field">
          <label htmlFor="profile-sex">Power profile</label>
          <div className="inline">
            <select id="profile-sex" value={sex} onChange={e => setSex(e.target.value as ProfileSex)}>
              <option value="m">Men&apos;s table</option>
              <option value="f">Women&apos;s table</option>
            </select>
          </div>
          <p className="help">Which of Coggan&apos;s tables rates your W/kg, from {LEVELS[LEVELS.length - 1]} to {LEVELS[0]}.</p>
        </div>
      </section>
      <HrZonesSettings hr={hr} setHr={setHr} />
      <section className="settings" aria-labelledby="set-live">
        <h3 id="set-live">Live numbers</h3>
        <div className="field">
          <label htmlFor="smooth">Power number</label>
          <div className="inline">
            <select id="smooth" value={smooth} onChange={e => setSmooth(+e.target.value)}>
              <option value={0}>Instant</option>
              <option value={3}>3 s average</option>
              <option value={5}>5 s average</option>
            </select>
          </div>
          <p className="help">Instant shows each reading from the trainer. Averages are steadier.</p>
        </div>
        <div className="field">
          <label htmlFor="liverate">Live updates</label>
          <div className="inline">
            <select id="liverate" value={liveRate} onChange={e => setLiveRate(e.target.value as LiveRate)}>
              <option value="auto">Automatic</option>
              <option value="fast">Instant</option>
              <option value="saver">Battery saver (2 per second)</option>
            </select>
          </div>
          <p className="help">Automatic is instant on a computer and battery saver on a phone or tablet.</p>
        </div>
        <div className="field">
          <label htmlFor="countdown">Countdown at Start and Resume</label>
          <div className="inline">
            <select id="countdown" value={countdown} onChange={e => setCountdown(+e.target.value)}>
              <option value={0}>Off</option>
              <option value={3}>3 seconds</option>
              <option value={5}>5 seconds</option>
              <option value={10}>10 seconds</option>
            </select>
          </div>
          <p className="help">Time to get on the bike after pressing Start or Resume. Recording begins when it reaches zero.</p>
        </div>
      </section>
      <VoiceSettingsPanel cfg={voice} setCfg={setVoice} />
      <section className="settings" aria-labelledby="set-data">
        <h3 id="set-data">{WEB ? 'Ride data' : 'Ride data and logger'}</h3>
        <div className="field">
          <span className="flabel">This ride</span>
          <div className="inline"><button onClick={onCsv} disabled={!canCsv}>Export CSV</button></div>
          <p className="help">{WEB ? 'The 1-second data of this ride, for a spreadsheet.' : 'The logger also writes a CSV and a .FIT file to its ride folder.'}</p>
        </div>
        <div className="field">
          <span className="flabel">Clear data</span>
          <ClearData recording={recording} />
        </div>
        {!WEB && <div className="field">
          <span className="flabel">Logger</span>
          <StopLogger />
        </div>}
      </section>
      <section className="settings" aria-labelledby="set-tips">
        <h3 id="set-tips">Tips</h3>
        <div className="field wide">
          <p className="help">Garmin watch heart rate: turn on <b>Broadcast Heart Rate</b> on the watch.
            Close Zwift and the trainer’s app (ThinkRider, Tacx Training) first: the trainer and the watch accept one connection at a time.
            <span className="keys"> Keys, on any page: <Kbd k="S" /> start, <Kbd k="L" /> lap, <Kbd k="P" /> pause / resume, <Kbd k="F" /> twice to finish,
            <Kbd k="−" /> <Kbd k="+" /> grade (Trainer control on).</span></p>
        </div>
      </section>
    </section>
  );
}

// Clearing would throw away the ride in progress, so it waits until the ride is finished.
function ClearData({ recording }: { recording: boolean }) {
  const [armed, press] = useArmed(recording);
  return <>
    <div className="inline"><button className={armedCls(armed)} disabled={recording} onClick={() => press(() => post('/clear'))}>
      {armed ? `${PRESS} again to clear` : 'Clear all data'}</button></div>
    <p className="help">{recording ? 'Finish the ride first. Clearing during a ride would throw it away.'
      : WEB ? 'Empties the dashboard: ride, laps, totals and charts. Download the .FIT first if you want to keep the ride.'
      : 'Empties the dashboard: ride, laps, totals and charts. Files already in the ride folder are kept.'}</p>
  </>;
}

function StopLogger() {
  const [armed, press] = useArmed();
  return <>
    <div className="inline"><button className={armedCls(armed)} onClick={() => press(() => post('/quit'))}>
      {armed ? `${PRESS} again to stop` : 'Stop logger'}</button></div>
    <p className="help">Saves a ride in progress, then closes the logger. Start it again with <b>Start X2Max</b>.</p>
  </>;
}

// ------------------------------------------------------------------ devices (disclosure): pick trainer + HR source
const ROLE: Record<DeviceRole, { title: string; any: string; tip: ReactNode }> = {
  trainer: { title: 'Trainer', any: 'Any smart trainer',
             tip: 'Pedal to wake the trainer. Close Zwift and the trainer’s app (ThinkRider, Tacx Training) first: it takes one connection at a time.' },
  hr:      { title: 'Heart rate', any: 'Any heart-rate broadcast',
             tip: <>On the Forerunner turn on <b>Broadcast Heart Rate</b> (hold UP › Settings › Sensors &amp; Accessories › Wrist Heart Rate).</> },
};
const KIND: Record<DeviceKind, string> = { trainer: 'Smart trainer', hr: 'Heart-rate broadcast', other: 'Other device' };
const useUrl = (role: DeviceRole, d: FoundDevice) => `/devices/use?role=${role}&address=${encodeURIComponent(d.address)}&name=${encodeURIComponent(d.name || '')}`;

function Bars({ rssi }: { rssi: number | null }) {
  const n = rssi == null ? 0 : rssi >= -65 ? 3 : rssi >= -80 ? 2 : 1;
  const word = ['Unknown', 'Weak', 'Good', 'Strong'][n];
  return <span className="bars" role="img" aria-label={`Signal ${word}`} title={rssi == null ? word : `${word} signal (${rssi} dBm)`}>
    {[1, 2, 3].map(i => <i key={i} className={i <= n ? 'on' : ''} />)}</span>;
}

interface SlotInfo { dot: string; name: string | null | undefined; text: string; off?: boolean; on?: boolean }
function slotInfo(role: DeviceRole, status: Partial<Status>): SlotInfo {
  const s: { state?: TrainerState | HrState; device?: string | null } = role === 'trainer' ? status : (status.hr || {});
  const choice: DeviceChoice = status.devices?.[role] || { mode: 'auto' };
  const name = s.device || choice.name || choice.address;
  if (choice.mode === 'off' || s.state === 'off')
    return { dot: '--text-muted', name: choice.name || 'None', off: true,
             text: `Search is off. It won't look for ${role === 'trainer' ? 'the trainer' : 'a heart-rate broadcast'}, even after a restart, until you turn it on.` };
  if (s.state === 'connected' || s.state === 'demo')
    return { dot: '--good', name, text: 'Connected. Reconnects by itself if it drops.', on: true };
  if (s.state === 'reconnecting')
    return { dot: '--warning', name: name || ROLE[role].any, text: 'Connection lost, reconnecting…' };
  if (choice.mode === 'device') return { dot: '--warning', name, text: 'Looking for it…' };
  return { dot: '--warning', name: ROLE[role].any, text: 'Looking… or pick one below.' };
}

function Slot({ role, status, recording }: { role: DeviceRole; status: Partial<Status>; recording: boolean }) {
  const info = slotInfo(role, status);
  const choice: Partial<DeviceChoice> = status.devices?.[role] || {};
  const confirm = role === 'trainer' && recording && info.on;      // dropping the trainer pauses the ride
  const [armed, press] = useArmed(info.text);
  const searchLabel = choice.address ? `Search for ${choice.name || 'it'}` : 'Turn search on';
  const off = () => confirm ? press(() => post(`/devices/off?role=${role}`)) : post(`/devices/off?role=${role}`);
  return (
    <div className="slot">
      <span className="flabel">{ROLE[role].title}</span>
      <div className="slot-dev"><span className="dot" style={{ background: `var(${info.dot})` }} /><b title={info.name ?? undefined}>{info.name}</b></div>
      <p className="help">{info.text}</p>
      <div className="slot-act">
        {info.off ? <>
            <button className="primary" onClick={() => post(`/devices/search?role=${role}`)} title={searchLabel}>
              <span>{searchLabel}</span></button>
            {choice.address && <button onClick={() => post(`/devices/auto?role=${role}`)}><span>Search for any</span></button>}
          </> : <button className={armedCls(armed)} onClick={off}>
            <span>{armed ? `${PRESS} again (pauses the ride)` : info.on ? 'Disconnect and stop searching' : 'Stop searching'}</span></button>}
      </div>
      {!info.on && !info.off && <p className="help">{ROLE[role].tip}</p>}
    </div>
  );
}

const ROLES: DeviceRole[] = ['trainer', 'hr'];
function DeviceRow({ d, choice }: { d: FoundDevice; choice: Partial<Record<DeviceRole, DeviceChoice>> }) {
  const inUse = ROLES.find(r => (choice[r] || {}).mode !== 'off' && (choice[r] || {}).address === d.address);
  const roles = d.kind === 'other' ? ROLES : [d.kind];
  return (
    <li>
      <Bars rssi={d.rssi} />
      <span className="dname">{d.name || 'Unnamed device'}<small>{KIND[d.kind]}</small></span>
      <span className="dact">
        {inUse ? <span className="badge done">{ROLE[inUse].title}</span>
          : roles.map(r => <button key={r} className={d.kind === r ? 'primary' : ''} onClick={() => post(useUrl(r, d))}
                                   aria-label={`Use ${d.name || 'this device'} for ${ROLE[r].title.toLowerCase()}`}>
              {d.kind === 'other' ? `As ${ROLE[r].title.toLowerCase()}` : 'Connect'}</button>)}
      </span>
    </li>
  );
}

// A short Bluetooth scan when the Devices panel appears (a tab, a link, back / forward or the automatic
// open). A ref callback, stable at module level, so it runs once per mount and not on every render.
const scanOnOpen = (node: HTMLElement | null) => { if (node) post('/devices/scan'); };

export function Devices({ status, recording }: { status: Partial<Status>; recording: boolean }) {
  const scan: Partial<ScanStatus> = status.scan || {};
  const choice = status.devices || {};
  const [showOther, setShowOther] = useState(false);
  const scanning = scan.state === 'scanning';
  const found = scan.found || [];
  const main = found.filter(d => d.kind !== 'other'), other = found.filter(d => d.kind === 'other');
  return (
    <section className="devices" ref={scanOnOpen}>
      <div className="slots">
        <Slot role="trainer" status={status} recording={recording} />
        <Slot role="hr" status={status} recording={recording} />
      </div>
      <div className="nearby">
        <div className="head">
          <h3>Nearby</h3>
          <button onClick={() => post('/devices/scan')} disabled={scanning}>{scanning ? 'Scanning…' : 'Scan again'}</button>
        </div>
        <ul aria-busy={scanning}>
          {main.map(d => <DeviceRow key={d.address} d={d} choice={choice} />)}
          {showOther && other.map(d => <DeviceRow key={d.address} d={d} choice={choice} />)}
        </ul>
        {!main.length && <p className="empty">
          {scanning ? 'Looking for trainers and heart-rate broadcasts…'
            : scan.state === 'error' ? `Bluetooth scan failed: ${scan.error}`
            : scan.state === 'done' ? 'No trainer or heart-rate broadcast found. Pedal to wake the trainer, check Broadcast Heart Rate on the watch, then scan again.'
            : ''}</p>}
        {other.length > 0 && <button className="quiet" onClick={() => setShowOther(o => !o)} aria-expanded={showOther}>
          {showOther ? 'Hide other devices' : `Show other devices (${other.length})`}</button>}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ tiles
interface TileProps {
  label: ReactNode; keyColor?: string; value: ReactNode; unit?: string; sub?: ReactNode;
  className?: string; badge?: ReactNode; style?: CSSProperties; children?: ReactNode;
  target?: ReactNode;                               // the workout's target now (TargetChip)
}
function Tile({ label, keyColor, value, unit, sub, className = '', badge, style, children, target }: TileProps) {
  return (
    <div className={'tile ' + className} style={style}>
      <div className="label">{keyColor && <span className="key" style={{ background: `var(${keyColor})` }} />}{label}{badge}{target}</div>
      <div className="value">{value}{unit && <span className="unit">{unit}</span>}</div>
      {sub !== undefined && <div className="sub">{sub || ' '}</div>}
      {children}
    </div>
  );
}

// The workout's target for a live tile: green when on it, amber with an arrow when off
// (same tolerances as the workout band's beep), plain in a step's first seconds or while paused.
const TARGET_TXT: Record<TileTarget['state'], string> = { low: 'below target', high: 'above target', ok: 'on target', wait: '' };
function TargetChip({ t, digits = 0, extra }: { t?: TileTarget; digits?: number; extra?: string }) {
  if (!t && !extra) return null;
  const state = t?.state ?? 'wait';
  return (
    <span className={'tgt ' + state} title={TARGET_TXT[state] || undefined}>
      {state === 'low' ? '↑ ' : state === 'high' ? '↓ ' : ''}<span className="tw">Target </span>
      {t && <><b>{t.v.toFixed(digits)}</b> {t.unit}</>}{t && extra ? ' · ' : ''}{extra}
      {TARGET_TXT[state] && <span className="sr-only">, {TARGET_TXT[state]}</span>}
    </span>);
}

// A tile whose workout target is missed gets an amber frame, readable from the bike.
const offCls = (t?: TileTarget) => (t && (t.state === 'low' || t.state === 'high') ? ' off' : '');

// Power against the workout's target, big under the number: how far off and which way.
// It replaces the old "Ease off" pop-up, which covered the other tiles.
function PowerDelta({ t, p }: { t: TileTarget; p: number | null }) {
  if (p == null || t.state === 'wait') return <div className="delta wait">Get to <b>{Math.round(t.v)} W</b></div>;
  const d = Math.round(p - t.v);
  if (t.state === 'ok') return <div className="delta ok">On target<small> {d > 0 ? '+' : ''}{d} W</small></div>;
  const high = t.state === 'high';
  return <div className={'delta ' + t.state}><span aria-hidden="true">{high ? '↓' : '↑'} </span>
    <b>{d > 0 ? '+' : '−'}{Math.abs(d)} W</b><small> {high ? 'ease off' : 'push harder'}</small></div>;
}

// Recording: live ride.  Ready: live preview (nothing saved).  Finished: the ride's summary.
// Paused: still recording, but the numbers are the live preview and the timer waits.
interface HeroProps {
  hist: Sample[]; laps: number[]; st: RideStats; ftp: number; preview: LiveValues | null; mode: Mode;
  now: LiveNow | null; recent: RecentPower[]; smooth: number; paused: boolean; targets: TileTargets;
  lapFlash?: number;                                // a lap just started: "Lap N started" in the Ride time tile
  hrZones?: HrZone[] | null;                        // heart-rate zones (null: not set in Settings)
  noTrainer?: boolean;                              // Start is Connect trainer
}
function Hero({ hist, laps, st, ftp, preview, mode, now, recent, smooth, paused, targets, lapFlash = 0, hrZones: hz = null, noTrainer = false }: HeroProps) {
  const done = mode === 'finished' && hist.length > 0;
  const fresh = now && Date.now() - now.at < FRESH_MS;
  const live: LiveValues[] = fresh ? [now] : mode === 'recording' && !paused ? hist : preview ? [preview] : [];
  const last = live[live.length - 1];
  const p = done ? st.avgP : fresh ? livePower(now, recent, smooth) : avg3(live);
  const zi = p != null && p > 0 ? zoneOf(p, ftp) : -1;
  const z = ZONES[zi];
  const zoneTxt = p != null && p > 0 ? <><b className="zn">{z.n}</b><span className="zrest"><b>{z.name}</b> · {Math.round((p / ftp) * 100)}% FTP</span></> : null;
  // heart-rate zone: of the reading now, or of the ride's average once finished
  const hrNow = done ? st.avgHr : last?.heart_rate_bpm ?? null;
  const hzi = hz && hrNow ? hrZoneOf(hrNow, hz) : -1;
  // current lap at a glance: number, time and average power so far
  const lapStart = laps[laps.length - 1] || 0, lapRows = hist.slice(lapStart);
  const lapAvg = lapRows.length ? lapRows.reduce((t, s) => t + (s.power_w || 0), 0) / lapRows.length : null;
  const timeBadge = paused ? <span className="badge paused">Paused</span>
                  : mode === 'recording' ? <span className="badge rec">REC</span>
                  : mode === 'finished' ? <span className="badge done">Finished</span>
                  : null;   // the strip above already says Preview
  return (
    <section className={'hero ' + mode}>
      <Tile className={'power' + (zi >= 0 ? ' zoned' : '') + offCls(targets.power_w)} style={zi >= 0 ? ({ '--zc': `var(--z${zi + 1})` } as CSSProperties) : undefined} label={done ? 'Avg power · ride' : smooth ? `Power · ${smooth} s` : 'Power'} keyColor="--power" value={r0(p)} unit="W"
            target={<TargetChip t={targets.power_w} extra={targets.grade != null ? `${targets.grade} % grade` : undefined} />}
            sub={done ? <>{zoneTxt}{last ? <span className="live-now">now {r0(avg3(live))} W</span> : null}</>
                      : !last ? '' : p != null && p > 0 ? zoneTxt : 'Not pedaling'}>
        {!done && targets.power_w && <PowerDelta t={targets.power_w} p={p} />}
        <div className="zonebar" aria-hidden="true">
          {ZONES.map((zz, i) => <span key={zz.n} className={i === zi ? 'on' : ''} style={{ background: `var(--z${i + 1})` }} />)}
        </div>
      </Tile>
      <Tile className={'time ' + mode + (paused ? ' paused' : '')} label="Ride time" badge={timeBadge}
            value={mode === 'ready' ? '0:00' : fmtT(hist.length)}
            sub={mode === 'ready' ? (noTrainer ? 'Connect a trainer to record' : 'Press Start to record') : paused ? 'Timer stopped · press Resume' : `moving ${fmtT(st.moving)}`}>
        {mode === 'recording' && <div className={'lapnow' + (lapFlash ? ' flash' : '')} aria-label="Current lap">
          {lapFlash ? <b className="lapflash">Lap {lapFlash} started</b> : <b>Lap {laps.length}</b>}<span>{fmtT(lapRows.length)}</span><span>{r0(lapAvg)} W avg</span></div>}
      </Tile>
      <Tile className={offCls(targets.cadence_rpm)} label={done ? 'Avg cadence' : 'Cadence'} keyColor="--cadence" unit="rpm" target={<TargetChip t={targets.cadence_rpm} />}
            value={done ? r0(st.avgCad) : last ? r0(last.cadence_rpm) : '–'}
            sub={!done && mode === 'recording' && st.avgCad ? `avg ${Math.round(st.avgCad)}` : ''} />
      <Tile className={offCls(targets.speed_kmh)} label={done ? 'Avg speed' : 'Speed'} keyColor="--speed" unit="km/h" target={<TargetChip t={targets.speed_kmh} digits={1} />}
            value={done ? (st.avgSpd ? st.avgSpd.toFixed(1) : '–') : last && nz(last.speed_kmh) ? last.speed_kmh.toFixed(1) : '–'}
            sub={mode === 'recording' && st.avgSpd ? `avg ${st.avgSpd.toFixed(1)}`
                 : last && !nz(last.speed_kmh) && !done ? 'Trainer sends no speed' : ''} />
      <Tile className={offCls(targets.heart_rate_bpm)} label={done ? 'Avg heart rate' : 'Heart rate'} keyColor="--hr" unit="bpm" target={<TargetChip t={targets.heart_rate_bpm} />}
            value={done ? r0(st.avgHr) : last ? r0(last.heart_rate_bpm) : '–'}
            sub={done ? (st.maxHr ? `max ${st.maxHr}` : 'No HR data')
                 : !last ? '' : mode === 'recording' && st.avgHr ? `avg ${Math.round(st.avgHr)} · max ${st.maxHr}`
                 : nz(last.heart_rate_bpm) ? '' : 'No HR data'}>
        {hz && <HrZoneNow zones={hz} i={hzi} />}
      </Tile>
    </section>
  );
}

// The heart-rate zone under the Heart rate tile: its name and a bar like the power tile's.
function HrZoneNow({ zones, i }: { zones: HrZone[]; i: number }) {
  const z = zones[i];
  return <>
    <div className="hrzone-now" aria-live="off">{z ? <><b style={{ color: hrZoneColor(i, zones) }}>{z.n}</b> {z.name}</> : ' '}</div>
    <div className="zonebar hr" aria-hidden="true">
      {zones.map((zz, k) => <span key={zz.n} className={k === i ? 'on' : ''} style={{ background: hrZoneColor(k, zones) }} />)}
    </div>
  </>;
}

interface StatsProps {
  hist: Sample[]; st: RideStats; ftp: number; kg: number | null; more: boolean; setMore: (v: boolean) => void; mode: Mode;
}
const Stats = memo(function Stats({ hist, st, ftp, kg, more, setMore, mode }: StatsProps) {
  const done = mode === 'finished';
  const p3 = mode === 'recording' ? avg3(hist) || 0 : st.avgP || 0;
  const IF = st.np ? st.np / ftp : null, tss = tssOf(hist.length, st.np, ftp);
  const best = useMemo(() => {
    if (!done) return null;
    const sec = hist.length >= 1200 ? 1200 : hist.length >= 300 ? 300 : 60;
    return { sec, p: bestPower(hist, sec) };
  }, [done, hist.length]); // eslint-disable-line
  const np = <Tile key="np" label="Normalized power" value={r0(st.np)} unit="W" sub={st.np ? '' : 'after 30 s'} />;
  const avgP = <Tile key="avg" label="Avg power" value={r0(st.avgP)} unit="W" />;
  const maxP = <Tile key="max" label="Max power" value={r0(st.maxP)} unit="W" />;
  const dist = <Tile key="dist" label="Distance" value={(st.dist / 1000).toFixed(2)} unit="km" />;
  // calories burned (kcalOf: ~19 % gross efficiency); the work at the pedals stays below
  const kj = <Tile key="kj" label="Calories" value={Math.round(kcalOf(st.kj))} unit="kcal" sub={`${Math.round(st.kj)} kJ of work`} />;
  const tssT = <Tile key="tss" label="TSS" value={fmtTss(tss)} sub="training stress" />;
  const ifT = <Tile key="if" label="Intensity factor" value={IF ? IF.toFixed(2) : '–'} sub="NP ÷ FTP" />;
  const wkg = <Tile key="wkg" label={done ? 'Avg W/kg' : 'W/kg'} value={fmtWkg(wkgOf(p3, kg))} sub={kg ? `at ${kg} kg` : 'Set weight in Settings'} />;
  const bestT = best && <Tile key="best" label={`Best ${best.sec / 60} min`} value={r0(best.p)} unit="W"
                             sub={best.p ? `${Math.round((best.p / ftp) * 100)}% FTP` : 'ride too short'} />;
  // riding: the running totals; finished: what the ride achieved first
  const [first, rest] = done ? [[np, bestT, tssT, kj], [avgP, maxP, dist, ifT, wkg]]
                             : [[np, avgP, dist, kj], [maxP, ifT, tssT, wkg]];
  return (
    <section className={'stats' + (more ? ' more' : '')}>
      {first}
      {more && rest}
      <button className="quiet more-btn" onClick={() => setMore(!more)} aria-expanded={more}>
        {more ? 'Fewer stats' : 'More stats'}</button>
    </section>
  );
});

// ------------------------------------------------------------------ side panels (TimeInZone: review/zones.tsx)

interface LapsProps {
  hist: Sample[]; laps: number[]; ftp: number; recording: boolean;
  version: number;                                  // not read: a new second re-renders the memo (see Charts)
}
const Laps = memo(function Laps({ hist, laps, ftp, recording }: LapsProps) {
  const rows = laps.map((start, i) => {
    const end = i + 1 < laps.length ? laps[i + 1] : hist.length;
    return { i, cur: recording && i === laps.length - 1, ls: stats(hist.slice(start, end), ftp, start > 0 ? hist[start - 1] : null) };
  }).reverse();
  return (
    <div className="panel">
      <h2>Laps</h2>
      <div className="laps">
        <table>
          <thead><tr><th>#</th><th>Time</th><th>Avg W</th><th>NP</th><th>rpm</th><th>bpm</th><th>km</th></tr></thead>
          <tbody>
            {!hist.length ? <tr><td colSpan={7} className="empty">Laps appear here once you press Start.</td></tr> :
              rows.map(({ i, cur, ls }) => (
                <tr key={i} className={cur ? 'current' : ''}>
                  <td>{i + 1}{cur && <span className="now">now</span>}</td><td>{fmtT(ls.n)}</td><td>{r0(ls.avgP)}</td><td>{r0(ls.np)}</td>
                  <td>{r0(ls.avgCad)}</td><td>{r0(ls.avgHr)}</td><td>{(ls.dist / 1000).toFixed(2)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
});

// ------------------------------------------------------------------ Strava / Garmin: download the .FIT and open
// the site's upload page in a new tab, ready to drag the file in (Strava's API needs a paid plan).
const Check = () => <svg className="check" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
  <path d="M2.5 7.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>;

// Download / Send buttons. Once used for this ride they show a check and drop their fill,
// so the finished screen tells you what you already did.
// An optional note under the button says what a press does (read out with it too).
interface SendToProps {
  ride: Partial<RideStatus>; href?: string; label: string; className?: string; used: boolean; onDownload: () => void;
  note?: string;
}
function SendTo({ ride, href, label, className = '', used, onDownload, note }: SendToProps) {
  const noteId = useId();
  const btn = <a className={'btn ' + (used ? 'used' : className)} href={fitHref()} download={ride.fit ?? undefined}
            aria-label={used ? `${label} (done)` : undefined} aria-describedby={note ? noteId : undefined}
            onClick={() => { onDownload(); if (href) window.open(href, '_blank', 'noopener'); }}>{used && <Check />}{label}</a>;
  return note ? <span className="send">{btn}<small id={noteId}>{note}</small></span> : btn;
}

// ------------------------------------------------------------------ ride strip: one band for preview, paused and finished.
// While recording it is only read out by screen readers: the red line on top, the Live tab's dot and
// the REC badge in Ride time already say it, and the first screen is kept for the numbers.
interface RideStripProps {
  ride: Partial<RideStatus>; seconds: number; startArmed: boolean; lapFlash: number; sent: Sent;
  onDownload: (...to: string[]) => void;
  onFtpTest?: () => void;                           // Start FTP test (ready state)
  onResume?: () => void;                            // Resume ride (finished state); posts /resume without it
  ftpTest?: boolean;                                // this ride is an FTP test
  noTrainer?: boolean;                              // no trainer: the ride can't start until one connects
}
// Shown in place of the preview line, and under a finished ride, while Start is Connect trainer.
const NO_TRAINER = 'No trainer connected. Connect one to start the ride.';
export function RideStrip({ ride, seconds, startArmed, lapFlash, sent, onDownload, onFtpTest, onResume, ftpTest, noTrainer }: RideStripProps) {
  const dir = ride.dir ? `${ride.dir}/` : 'the ride folder';
  let cls = 'ready', body: ReactNode;
  if (ride.state === 'recording') {
    cls = ride.paused ? 'rec paused' : 'rec';
    body = ride.paused ? <><span className="badge paused">Paused</span>
      <span>{ftpTest ? 'FTP test' : 'Ride'} {ride.n || 1} paused · the timer{ftpTest ? ', the test' : ''} and the workout wait. Nothing is recorded until you press <b>Resume</b>.</span></>
      : <><span className="badge rec">REC</span>
      <span>Recording {ftpTest ? 'FTP test' : 'ride'} {ride.n || 1} · {WEB ? <>kept in this browser until you download it</> : <>saved every second to <b>{dir}</b></>}</span>
      {lapFlash ? <span className="flash">Lap {lapFlash} started</span> : null}</>;
  } else if (ride.state === 'finished' && ride.fit) {
    cls = 'done';
    const used: string[] = sent.fit === ride.fit ? sent.to : [];
    body = <>
      <span className="badge done">Saved</span>
      <span className="what">{WEB ? 'Ride finished' : 'Saved on this computer'} · {fmtT(seconds)}<small>{WEB ? `${ride.fit} is ready to download` : `${ride.fit} in ${dir}`}</small></span>
      <button className="quiet resume" onClick={onResume ?? (() => post('/resume'))}>Resume ride</button>
      <ClearRide />
      <span className="actions">
        <SendTo ride={ride} className="primary" label="Download .FIT" used={used.includes('file')} onDownload={() => onDownload('file')} />
        <SendTo ride={ride} className="strava" href="https://www.strava.com/upload/select" label="Send to Strava"
                used={used.includes('strava')} onDownload={() => onDownload('strava', 'file')} />
        <SendTo ride={ride} href="https://connect.garmin.com/modern/import-data" label="Send to Garmin Connect"
                note="Downloads the .FIT file, then opens Garmin Connect’s Import Data page: drag the file in there."
                used={used.includes('garmin')} onDownload={() => onDownload('garmin', 'file')} />
      </span>
      <span className={'hint' + (used.length ? '' : ' next')}>{used.length
        ? <>Downloaded {ride.fit}. Drag it into the upload page to finish.</>
        : <>Not on Strava or Garmin yet. <b>Send to…</b> downloads the .FIT and opens the upload page: drag the file in.</>}</span>
      {noTrainer && <span className="warn">{NO_TRAINER}</span>}
      {startArmed && <span className="warn">{WEB ? 'Starting again replaces this ride. Download the .FIT first to keep it.' : `Starting again clears these buttons. The file stays in ${dir}`}</span>}</>;
  } else if (ride.state === 'finished') {
    body = <><span>Ride finished. Nothing was recorded.</span><ClearRide />{noTrainer && <span className="warn">{NO_TRAINER}</span>}</>;
  } else if (noTrainer) {
    cls = 'ready no-trainer';
    body = <><span className="badge no-trainer">No trainer</span>
      <span>Connect a trainer to start the ride. Nothing can be recorded without one.</span></>;
  } else {
    body = <><span className="badge">Preview</span>
      <span>Live numbers only. Nothing is saved until you press <b>Start</b>.</span>
      {onFtpTest && <span className="strip-acts"><button onClick={onFtpTest}>Start FTP test</button></span>}</>;
  }
  return <div className={'strip ' + cls} role="status" aria-live="polite">{body}</div>;
}

// Clear on Live, once the ride is finished (the strip has no ride to clear while recording):
// a second press clears, like Settings › Clear all data.
function ClearRide() {
  const [armed, press] = useArmed();
  return <button className={armedCls(armed, armed ? 'clear' : 'quiet clear')} onClick={() => press(() => post('/clear'))}
                 title={WEB ? 'Empties the dashboard. Download the .FIT first to keep the ride.' : 'Empties the dashboard. Files in the ride folder are kept.'}>
    {armed ? `${PRESS} again to clear` : 'Clear'}</button>;
}

// ------------------------------------------------------------------ app
function exportCsv(hist: Sample[]) {
  const csv = [CSV_COLS.join(',')].concat(hist.map(s => CSV_COLS.map(c => s[c] ?? '').join(','))).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'x2max_ride.csv'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Phones and tablets get the battery-saver live rate by default. Read once, like PRESS.
const TOUCH = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
const NOT_SENT: Sent = { fit: null, to: [] };
const NO_FTP_RESULTS: FtpResult[] = [];
const LAP_FLASH_S = 3;                               // "Lap N started" for the lap's first seconds

export function App() {
  const route = useRoute();
  useKeepScreenOn();                                 // the Mac's screen stays on while this page is open
  const [smooth, setSmooth] = useStored('powerSmooth', 0);
  const [liveRate, setLiveRate] = useStored<LiveRate>('liveRate', 'auto');
  const rate = liveRate === 'saver' || (liveRate === 'auto' && TOUCH) ? 2 : 0;
  const { hist, laps, status, online, version, preview, now, recent } = useLiveFeed(rate);
  const ride: Partial<RideStatus> = status.ride || {};
  const mode: Mode = ride.state === 'recording' ? 'recording' : ride.state === 'finished' ? 'finished' : 'ready';
  const paused = mode === 'recording' && !!ride.paused;
  const [ftp, setFtp] = useStored('ftp', 200);    // FTP and weight stay in this browser
  const [kg, setKgStored] = useStored<number | null>('kg', null);
  const [sex, setSex] = useStored<ProfileSex>('profileSex', 'm');
  const [hrSet, setHrSet] = useStored<HrSettings>('hrZones', HR_DEFAULT);
  const hrZ = useMemo(() => hrZones(hrSet), [hrSet]);
  // the weight goes with the ride: sent at Start, and again if it is changed mid-ride
  const setKg = (v: number | null) => { setKgStored(v); if (mode === 'recording') post(`/ride/weight?kg=${v ?? ''}`); };
  const rideKg = mode !== 'ready' && ride.kg != null ? ride.kg : kg;   // a finished ride keeps its own
  const [win, setWin] = useStored('win', 1200);
  const [more, setMore] = useStored('moreStats', false);
  // The workout is kept by the logger (logger/workout_store.py), so a phone follows the same steps
  // as the laptop. This browser's copy is only used with an older logger that doesn't keep one.
  const [localWo, setLocalWo] = useStored<Workout | null>('workout', null);
  const wo = status.workout !== undefined ? status.workout : localWo;
  const setWo = (w: Workout | null) => {
    setLocalWo(w);
    void send('/workout', w ? JSON.stringify(w) : '');
  };
  // The workout the ride on screen followed: the last one loaded while it recorded, kept after Finish,
  // so loading the next session's workout doesn't change how the finished ride is judged.
  // Kept with the ride it belongs to (logger run folder + ride number): a browser that didn't watch
  // this ride record falls back to the loaded workout, as before.
  const rideId = `${ride.dir ?? ''}:${ride.n ?? 0}`;
  const [rideWoKept, setRideWoKept] = useStored<{ ride: string; wo: Workout | null } | null>('rideWorkout', null);
  useEffect(() => {
    if (mode === 'recording' && (rideWoKept?.ride !== rideId || rideWoKept.wo !== wo)) setRideWoKept({ ride: rideId, wo });
  }, [mode, wo, rideId]); // eslint-disable-line react-hooks/exhaustive-deps -- written while recording only
  const rideWo = mode === 'finished' && rideWoKept?.ride === rideId ? rideWoKept.wo : wo;
  // A GPX route (Routes page): it starts with the ride, or where it was loaded or restarted mid-ride
  // (`routeRun`, kept for that ride only). Where the rider is comes from the samples, while rendering.
  const [gpx, setGpx] = useStored<RouteData | null>('route', null);
  const [routeRun, setRouteRun] = useStored<{ ride: string; from: number } | null>('routeRun', null);
  const [speedFrom, setSpeedFrom] = useStored<SpeedFrom>('routeSpeed', 'virtual');
  const routeFrom = routeRun?.ride === rideId ? routeRun.from : 0;
  const routeAt = useMemo(() => (gpx && mode !== 'ready' ? routeProgress(gpx, hist, routeFrom, rideKg ?? 75, speedFrom) : null),
    [version, gpx, mode, routeFrom, rideKg, speedFrom]); // eslint-disable-line react-hooks/exhaustive-deps -- hist grows in place
  const routeHere = () => setRouteRun(mode === 'recording' ? { ride: rideId, from: hist.length } : null);
  const setRoute = (r: RouteData | null) => { setGpx(r); routeHere(); };
  const [woSound, setWoSound] = useStored('workoutSound', true);
  const [voice, setVoice] = useVoiceSettings();
  const [ftpHide] = useStored('ftpHideLive', false);
  const [sent, setSent] = useStored<Sent | null>('sent', NOT_SENT);   // which buttons were used for which .fit

  // The page is the URL hash, except on first start: with no trainer remembered yet (or its search
  // turned off) Devices shows in place of Live until a tab is pressed, the hash changes or a ride
  // starts. Adjusted while rendering, when the logger's answer arrives (no effect, no extra paint).
  const [autoDevices, setAutoDevices] = useState(false);
  const devChoice = status.devices?.trainer;
  const [askedDevices, setAskedDevices] = useState(false);
  if (devChoice && !askedDevices) {
    setAskedDevices(true);
    if (devChoice.mode !== 'device' && mode !== 'recording') setAutoDevices(true);
  }
  const [prevMode, setPrevMode] = useState(mode);
  if (prevMode !== mode) {
    setPrevMode(mode);
    if (mode === 'recording') setAutoDevices(false);
  }
  const page: Route = autoDevices && route === 'live' ? 'devices' : route;
  const onNavigate = () => setAutoDevices(false);
  const [finishArmed, pressFinish] = useArmed(ride.state);
  const [startArmed, pressStart] = useArmed(ride.state);
  const [testArmed, pressTest] = useArmed(ride.state);
  // The countdown before a ride or FTP test starts, or resumes after a pause. Stops by itself if the
  // ride starts, ends, pauses or resumes elsewhere (another device). With voice cues on, it says the numbers.
  const [countdownS, setCountdownS] = useStored('startCountdown', 3);
  const countdown = useCountdown(`${mode}:${paused}`);
  const [countdownWhat, setCountdownWhat] = useState('Ride starts in');
  const withCountdown = (what: string, go: () => void) => {
    setCountdownWhat(what);
    countdown.begin(countdownS, go, voice.on && voice.countdown
      ? n => say([{ text: String(n), pri: PRI.ride }], { voice: voice.voice, rate: voice.rate }) : undefined);
  };
  // Resume ride (a finished ride carries on): the same countdown; a second press while counting stops it.
  const resumeRide = () => {
    if (countdown.left != null) return countdown.cancel();
    goLive(); withCountdown(`${status.ftp?.test ? 'FTP test' : 'Ride'} resumes in`, () => post('/resume'));
  };
  const lapStart = laps[laps.length - 1] || 0;
  const lapFlash = mode === 'recording' && laps.length > 1 && hist.length - lapStart < LAP_FLASH_S ? laps.length : 0;

  const st = useMemo(() => stats(hist, ftp, null), [version, ftp]); // eslint-disable-line react-hooks/exhaustive-deps -- hist grows in place
  const hrTiz = useMemo(() => (hrZ && st.avgHr ? timeInHrZones(hist, hrZ) : null), [version, hrZ, st.avgHr]); // eslint-disable-line react-hooks/exhaustive-deps -- hist grows in place

  // the finished ride is "unsaved" until its .FIT was downloaded from here
  const unsaved = mode === 'finished' && ride.fit && !(sent && sent.fit === ride.fit && sent.to.length);
  // Send to… also downloads the file, so it marks Download .FIT as done too
  const markSent = (...to: string[]) => setSent(s => ({ fit: ride.fit ?? null, to: [...new Set([...(s && s.fit === ride.fit ? s.to : []), ...to])] }));

  // The ride state on <html> (for CSS), and back to the top when a ride finishes.
  const lastMode = useRef(mode);
  useEffect(() => {
    document.documentElement.dataset.ride = mode;
    if (lastMode.current === 'recording' && mode === 'finished') window.scrollTo({ top: 0 });
    lastMode.current = mode;
  }, [mode]);

  // No trainer yet (search off, searching or lost): Start becomes Connect trainer, and turns back into
  // Start once one connects. The website opens the browser's Bluetooth list right from the press (it
  // only shows it for a press), staying on Live; without Bluetooth, and on the logger, it opens Devices.
  // An unknown state (the logger starting up) keeps Start.
  const noTrainer = !!status.state && status.state !== 'connected' && status.state !== 'demo' && status.state !== 'starting';
  const openDevices = () => { setAutoDevices(false); window.location.hash = 'devices'; };
  const connect = !noTrainer ? null
    : WEB && !bluetoothMissing() ? () => { void pickDevice('trainer'); }
    : openDevices;
  const act: Actions = {
    finishArmed, startArmed, paused, connect, counting: countdown.left,
    lap: postLap,
    pause: () => {
      if (countdown.left != null) return countdown.cancel();   // a second press while counting stops it
      if (!paused) return post('/pause?on=1');
      withCountdown(`${status.ftp?.test ? 'FTP test' : 'Ride'} resumes in`, () => post('/pause?on=0'));
    },
    finish: (fromKey = false) => pressFinish(() => post('/finish'), fromKey),
    start: (fromKey = false) => {
      if (countdown.left != null) return countdown.cancel();   // a second press while counting stops it
      setAutoDevices(false); goLive();                  // a new ride: back to the live numbers
      const start = () => withCountdown('Ride starts in', () => post(`/start?ftp=${Math.round(ftp)}${kg ? `&kg=${kg}` : ''}`));   // both saved with the ride
      return unsaved ? pressStart(start, fromKey) : start();
    },
  };
  // FTP test: the logger runs it as a ride; while it is on, its steps replace the loaded workout.
  const ftpStatus = status.ftp;
  const ftpRun = ftpStatus?.test ?? null;
  const startTest = () => {
    if (countdown.left != null) return countdown.cancel();
    const go = () => { setAutoDevices(false); goLive(); withCountdown('FTP test starts in', () => startFtpTest(ftp, kg)); };
    return unsaved ? pressTest(go) : go();
  };
  const testWo = useMemo(() => (ftpStatus ? protocolWorkout(ftpStatus.protocol) : null), [ftpStatus?.protocol]); // eslint-disable-line react-hooks/exhaustive-deps
  const testing = !!ftpRun && mode === 'recording';
  const activeWo = testing ? testWo : wo;

  // trainer control: climb / ERG, workout steps drive it while recording
  const ctl = status.control;
  const woAt = activeWo && mode === 'recording' ? workoutAt(activeWo, Math.max(0, hist.length - (testing ? ftpRun?.t0 ?? 0 : 0)), ftp) : null;
  const riding = !!gpx && mode === 'recording' && !!routeAt && !routeAt.done;
  useRouteControl({ ctl, at: routeAt, active: riding });
  useWorkoutControl({ ctl, at: woAt, recording: mode === 'recording', road: riding ? routeAt.grade : null });
  const woDrives = gpx && ctl?.mode !== 'erg' ? 'The route sets the grade as you ride.'
                 : testing && ctl && ctl.mode === 'erg' ? 'The FTP test sets the power at each step and lets you set it in the hard efforts.'
                 : activeWo && activeWo.segs.some(s => s.grade != null) ? 'Workout steps with a grade set it when they start.'
                 : activeWo && ctl && ctl.mode === 'erg' ? 'The workout sets the power at each step.' : null;
  const showCtl = ctl && (status.connected || ctl.enabled || ctl.msg);

  // Keys: S start, L lap, F finish, − / + grade or ERG power, on every page. One document listener
  // for the app's lifetime; useEvent lets it see the current ride and control state.
  const onKey = useEvent((e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || ['INPUT', 'SELECT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName)) return;
    const key = e.key.toLowerCase();
    if (e.repeat && 'lfps'.includes(key)) return;      // a held-down letter is one press (− / + may repeat)
    if (key === 'l' && mode === 'recording') act.lap();
    else if (key === 'f' && mode === 'recording') act.finish(true);
    else if (key === 'p' && mode === 'recording') act.pause();
    else if (key === 's' && mode !== 'recording') { if (act.connect) act.connect(); else act.start(true); }
    else controlKey(e, ctl);
  });
  useEffect(() => {
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onKey]);

  // live numbers for the workout band and the tiles' targets: the latest packet while fresh, else the last second.
  // With a power target the Power tile, the band and the target all use one number: at least a 3 s average
  // (an instant reading jumps around the target with every pedal stroke).
  const powerSmooth = woAt?.target != null && !paused ? Math.max(3, smooth) : smooth;
  const fresh = now && Date.now() - now.at < FRESH_MS, last = hist.length ? hist[hist.length - 1] : null;
  const reading = {
    power: fresh ? livePower(now, recent, Math.max(3, powerSmooth)) : last ? avg3(hist) : null,
    cadence: fresh ? now.cadence_rpm : last ? last.cadence_rpm : null,
    hr: fresh ? now.heart_rate_bpm : last ? last.heart_rate_bpm : null,
    speed: fresh ? now.speed_kmh : last ? last.speed_kmh : null,
  };
  const targets = tileTargets(woAt, reading.power, reading.cadence, reading.hr, reading.speed, paused);

  // Spoken cues (voice/): on every page. With off-target cues on, they take the beep's place.
  const woT = Math.max(0, hist.length - (testing ? ftpRun?.t0 ?? 0 : 0));
  useVoiceCues({
    cfg: voice, ftp, mode, paused, hist, laps, wo: activeWo, woT, at: woAt, avgP: st.avgP, avgHr: st.avgHr, reading,
    ftpTest: testing && ftpStatus && ftpRun ? {
      p: testProgress(hist, ftpRun, ftpStatus.protocol, ftpStatus.factor), hide: ftpHide,
      pace: Math.round((ftpRun.ftp_before ?? ftp) / ftpStatus.factor / 5) * 5,
    } : null,
  });
  const beepOn = woSound && !(voice.on && voice.offTarget);

  return (
    <div className="wrap">
      <Header status={status} ride={ride} act={act} page={page} onNavigate={onNavigate}
              tools={!TOUCH && <MiniButton />} />
      {countdown.left != null && <StartCountdown left={countdown.left} what={countdownWhat} onCancel={countdown.cancel} />}
      <Nav page={page} recording={mode === 'recording'} paused={paused} seconds={hist.length} onNavigate={onNavigate} />
      {WEB && <WebNotice />}
      {!online && <div className="offline" role="alert">The dashboard lost contact with the logger.
        If it was stopped, start it again with <b>Start X2Max</b>. Retrying…</div>}
      {page === 'train' ? <Train workout={{ wo, setWo, sound: woSound, setSound: setWoSound }} builder={{ ftp, setWo }}
                                 ftpTest={{ ftpStatus, ftp, setFtp, recording: mode === 'recording', startArmed: testArmed, onStart: startTest }} />
      : page === 'route' ? <RoutePage route={gpx} setRoute={setRoute} at={routeAt} mode={mode} ctl={ctl} kg={rideKg}
                                     speedFrom={speedFrom} setSpeedFrom={setSpeedFrom} onRestart={routeHere} />
      : page === 'stats' ? <StatsPage ftp={ftp} kg={rideKg} loaded={wo} log={!WEB}
                                     current={hist.length ? { hist, version, ftp, recording: mode === 'recording',
                                                              wo: ftpRun ? testWo : rideWo, label: ftpRun ? 'This FTP test' : undefined } : null} />
      : page === 'rides' ? <PastRides rider={{ ftp, kg, sex, hrZones: hrZ }} coach={online ? status.coach : undefined} garmin={!WEB}
                                     log={{ setFtp, results: status.ftp?.results ?? NO_FTP_RESULTS, hr: hrSet }} />
      : page === 'devices' ? <section className="page" aria-labelledby="devices-h">
          <PageHead id="devices-h" title="Devices">The trainer and a heart-rate source. Close Zwift and the trainer’s app (ThinkRider, Tacx Training) first: each device takes one connection at a time.</PageHead>
          {WEB ? <WebDevices status={status} recording={mode === 'recording'} /> : <Devices status={status} recording={mode === 'recording'} />}
        </section>
      : page === 'settings' ? <Settings ftp={ftp} setFtp={setFtp} kg={kg} setKg={setKg} sex={sex} setSex={setSex} hr={hrSet} setHr={setHrSet} smooth={smooth} setSmooth={setSmooth}
                                        liveRate={liveRate} setLiveRate={setLiveRate} onCsv={() => exportCsv(hist)} canCsv={hist.length > 0}
                                        recording={mode === 'recording'} voice={voice} setVoice={setVoice}
                                        countdown={countdownS} setCountdown={setCountdownS} />
      : <div className="live">
      <RideStrip onResume={resumeRide} ride={ride} seconds={hist.length} startArmed={startArmed} lapFlash={lapFlash} noTrainer={noTrainer}
                 sent={sent || NOT_SENT} onDownload={markSent} ftpTest={testing}
                 onFtpTest={ftpStatus && online ? startTest : undefined} />
      {ftpStatus && ftpRun && mode !== 'ready' && <FtpTestBand ftpStatus={ftpStatus} hist={hist} mode={mode} ftp={ftp} setFtp={setFtp} />}
      {showCtl && <ClimbBand ctl={ctl} ftp={ftp} follow={woDrives} />}
      {gpx && <RouteBand route={gpx} at={routeAt} mode={mode} />}
      {activeWo && mode !== 'finished' ? <WorkoutBand wo={activeWo} t={woT} mode={mode} ftp={ftp} sound={beepOn}
                            onRemove={testing ? undefined : () => setWo(null)} paused={paused} {...reading} /> : null}
      {mode === 'finished' && hist.length > 0 && <RideReview hist={hist} st={st} ftp={ftp} workout={rideWo} woStart={0} ftpTest={!!ftpRun}
                                                                   coach={online ? status.coach : undefined} laps={laps} source="live"
                                                                   kg={rideKg} kgFrom={ride.kg != null ? 'ride' : 'settings'} sex={sex} hrZones={hrZ} />}
      <Hero noTrainer={noTrainer} hist={hist} laps={laps} st={st} ftp={ftp} preview={mode === 'recording' && !paused ? null : preview} mode={mode}
            now={now} recent={recent} smooth={powerSmooth} paused={paused} targets={targets} lapFlash={lapFlash} hrZones={hrZ} />
      <Stats hist={hist} st={st} ftp={ftp} kg={rideKg} more={more} setMore={setMore} mode={mode} />
      <section className="main">
        <Charts hist={hist} laps={laps} ftp={ftp} win={win} setWin={setWin} version={version}
                workout={testing || (ftpRun && mode === 'finished') ? testWo : rideWo} />
        <div className="side">
          <TimeInZone st={st} ftp={ftp} />
          {hrZ && hrTiz && <TimeInHrZone zones={hrZ} tiz={hrTiz} />}
          <Laps hist={hist} laps={laps} ftp={ftp} recording={mode === 'recording'} version={version} />
        </div>
      </section>
      </div>}
      <MiniPortal mode={mode} paused={paused} seconds={hist.length}
                  live={fresh ? now : mode === 'recording' && !paused ? last : preview} />
    </div>
  );
}

