// Bike live dashboard (React). The ride itself runs in the browser engine (engine/engine.ts), in this tab or,
// with the logger, in the one tab that holds the trainer. The pages follow its feed and send it commands
// through backend/api.ts:
//   /start?ftp=&kg=, /finish, /resume, /clear   a recorded ride (FTP and weight are saved with it)
//   /lap, /pause?on=1|0, /ride/weight?kg=       during the ride
//   /devices/off?role=trainer|hr                Devices page (connecting opens the browser's own list)
//   /control?on=1|0, /control/grade?pct=, /control/power?w=, /control/sim   trainer control (control/climb.tsx)
//   /ftp-test/start|cancel|delete               guided FTP test and its saved results (ftp/ftp.tsx)
//   /workout                                    load (JSON body) or remove the workout
//   /climb/run (JSON body), /climb/clear?id=    your times on a route (route/race-view.tsx)
//   /quit                                       stop the logger
//
// Pop out (mini/mini.tsx): ride time, speed, heart rate and cadence in a small always-on-top window.
//
// State comes from two external stores read with useSyncExternalStore: the live feed
// (hooks/feed.ts) and settings in localStorage (hooks/stored.ts). Everything else is derived while
// rendering. Effects are kept for real outside systems only: feeding the uPlot charts, document key
// handling, the ride state on <html>, and the trainer / audio.
//
// Pages (hooks/route.ts, nav/nav.tsx): Live, Training, Plan, Routes, Stats, Past rides, Devices, Settings, picked by the
// URL hash. The feed and the ride buttons live above the pages, so a ride keeps recording and stays
// in reach on every page.
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { canConnect, pickDevice, post, send, useHost } from './backend/api';
import { WEB } from './backend/mode';
import { Charts } from './charts/charts';
import { ClimbBand, controlKey, useWorkoutControl } from './control/climb';
import { Devices } from './devices/devices';
import { EngineNotice } from './devices/notice';
import { FtpTestBand, protocolWorkout, startFtpTest, testProgress } from './ftp/ftp';
import { Header, type Actions } from './header/header';
import { StartCountdown } from './header/start-countdown';
import { useCountdown } from './hooks/countdown';
import { FRESH_MS, useLiveFeed } from './hooks/feed';
import { useArmed } from './hooks/hooks';
import { keepRideWorkout, loadedWorkout, useRideWorkout } from './hooks/ride-workout';
import { goLive, useRoute, type Route } from './hooks/route';
import { useStored } from './hooks/stored';
import { useKeepScreenOn } from './hooks/wake-lock';
import { HR_DEFAULT, hrZones, timeInHrZones, type HrSettings } from './hr/zones';
import { Hero } from './live/hero';
import { Laps } from './live/laps';
import { NOT_SENT, RideStrip, type Sent } from './live/ride-strip';
import { Stats } from './live/ride-stats';
import { MiniButton, MiniPortal } from './mini/mini';
import { Nav, PageHead } from './nav/nav';
import { PastRides } from './past/past-rides';
import { PlanPage } from './plan/plan-page';
import { RideReview } from './review/review-panel';
import { TimeInHrZone, TimeInZone } from './review/zones';
import { Settings, type LiveRate } from './settings/settings';
import { StatsPage } from './stats/stats-page';
import { RouteBand, RoutePage, useRouteControl } from './route/route-page';
import { useRace } from './route/race-view';
import { routeProgress, type RouteData, type SpeedFrom } from './route/route';
import { Train } from './train/train';
import type { FtpResult, RideState, RideStatus } from './types/feed';
import type { Workout } from './types/workout';
import { exportCsv } from './util/export-csv';
import { TOUCH } from './util/input';
import type { ProfileSex } from './util/profile';
import { avg3, livePower, stats } from './util/ride';
import { PRI } from './voice/cues';
import { say } from './voice/speak';
import { useVoiceCues } from './voice/voice';
import { useVoiceSettings } from './voice/voice-settings';
import { COUNTDOWN_S, WorkoutBand, tileTargets, workoutAt } from './workout/workout';

type Mode = RideState;                   // what the page shows: ready (preview), recording, finished

const NO_FTP_RESULTS: FtpResult[] = [];
const LAP_FLASH_S = 3;                               // "Lap N started" for the lap's first seconds

export function App() {
  const route = useRoute();
  const host = useHost();                            // the ride runs in this tab, or in another one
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
  // The logger keeps the workout, so a phone follows the same steps as the laptop. On the website it
  // is kept in this browser.
  const [localWo, setLocalWo] = useStored<Workout | null>('workout', null);
  const wo = loadedWorkout(status, localWo);
  const setWo = (w: Workout | null) => {
    setLocalWo(w);
    keepRideWorkout(status);
    void send('/workout', w ? JSON.stringify(w) : '');
  };
  const rideWo = useRideWorkout(ride, wo);
  // A GPX route (Routes page): it starts with the ride, or where it was loaded or restarted mid-ride
  // (`routeRun`, kept for that ride only). Where the rider is comes from the samples, while rendering.
  const rideId = `${ride.dir ?? ''}:${ride.n ?? 0}:${ride.start ?? ''}`;   // on the website n starts again
  const [gpx, setGpx] = useStored<RouteData | null>('route', null);
  const [routeRun, setRouteRun] = useStored<{ ride: string; from: number } | null>('routeRun', null);
  const [speedFrom, setSpeedFrom] = useStored<SpeedFrom>('routeSpeed', 'virtual');
  const routeFrom = routeRun?.ride === rideId ? routeRun.from : 0;
  const routeOn = mode === 'recording' || (mode === 'finished' && routeFrom < hist.length);   // loaded after Finish: it waits for the next ride
  const routeAt = useMemo(() => (gpx && routeOn ? routeProgress(gpx, hist, routeFrom, rideKg ?? 75, speedFrom) : null),
    [version, gpx, routeOn, routeFrom, rideKg, speedFrom]); // eslint-disable-line react-hooks/exhaustive-deps -- hist grows in place
  const race = useRace({ route: gpx, at: routeAt, hist, from: routeFrom, kg: rideKg ?? 75, speedFrom, ride, climbs: status.climbs });
  const routeHere = () => setRouteRun(mode !== 'ready' ? { ride: rideId, from: hist.length } : null);
  const setRoute = (r: RouteData | null) => { setGpx(r); routeHere(); };
  const [woSound, setWoSound] = useStored('workoutSound', true);
  const [woCountdown, setWoCountdown] = useStored('workoutCountdown', COUNTDOWN_S);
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
  // Start once one connects. It opens the browser's Bluetooth list right from the press (it only shows it
  // for a press), staying on Live; in a tab that can't connect devices, it opens Devices.
  // An unknown state (the logger starting up) keeps Start.
  const noTrainer = !!status.state && status.state !== 'connected' && status.state !== 'demo' && status.state !== 'starting';
  const openDevices = () => { setAutoDevices(false); window.location.hash = 'devices'; };
  const connect = !noTrainer ? null
    : canConnect() ? () => { void pickDevice('trainer'); }
    : openDevices;
  const act: Actions = {
    finishArmed, startArmed, paused, connect, counting: countdown.left,
    lap: () => post('/lap'),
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
  // for the app's lifetime; useEffectEvent lets it see the current ride and control state.
  const onKey = useEffectEvent((e: KeyboardEvent) => {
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
  }, []);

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
  const ticksOn = woSound && !(voice.on && voice.steps && voice.countdown);   // the voice says 3, 2, 1

  return (
    <div className="wrap">
      <Header status={status} ride={ride} act={act} page={page} onNavigate={onNavigate}
              tools={!TOUCH && <MiniButton />} />
      {countdown.left != null && <StartCountdown left={countdown.left} what={countdownWhat} onCancel={countdown.cancel} onGone={countdown.clear} />}
      <Nav page={page} recording={mode === 'recording'} paused={paused} seconds={hist.length} onNavigate={onNavigate} />
      <EngineNotice />
      {!online && <div className="offline" role="alert">The dashboard lost contact with the logger.
        If it was stopped, start it again with <b>Start X2Max</b>. Retrying…
        {host?.here && mode === 'recording' && <> <b>Keep this tab open:</b> it is still recording, and the whole ride is saved when the logger is back.</>}</div>}
      {page === 'train' ? <Train workout={{ wo, setWo, sound: woSound, setSound: setWoSound, countdown: woCountdown, setCountdown: setWoCountdown }} builder={{ ftp, setWo }}
                                 ftpTest={{ ftpStatus, ftp, setFtp, recording: mode === 'recording', startArmed: testArmed, onStart: startTest }} />
      : page === 'route' ? <RoutePage route={gpx} setRoute={setRoute} at={routeAt} race={race} mode={mode} ctl={ctl} kg={rideKg}
                                     speedFrom={speedFrom} setSpeedFrom={setSpeedFrom} onRestart={routeHere} />
      : page === 'stats' ? <StatsPage ftp={ftp} kg={rideKg} loaded={wo} log={!WEB}
                                     current={hist.length ? { hist, version, ftp, recording: mode === 'recording',
                                                              wo: ftpRun ? testWo : rideWo, label: ftpRun ? 'This FTP test' : undefined } : null} />
      : page === 'plan' ? <PlanPage coach={online ? status.coach : undefined} rider={{ ftp, kg, hrZones: hrZ }} setWo={setWo} />
      : page === 'rides' ? <PastRides rider={{ ftp, kg, sex, hrZones: hrZ }} coach={online ? status.coach : undefined} garmin={!WEB}
                                     log={{ setFtp, results: status.ftp?.results ?? NO_FTP_RESULTS, hr: hrSet }} />
      : page === 'devices' ? <section className="page" aria-labelledby="devices-h">
          <PageHead id="devices-h" title="Devices">The trainer and a heart-rate source. Close Zwift and the trainer’s app (ThinkRider, Tacx Training) first: each device takes one connection at a time.</PageHead>
          <Devices status={status} recording={mode === 'recording'} />
        </section>
      : page === 'settings' ? <Settings ftp={ftp} setFtp={setFtp} kg={kg} setKg={setKg} sex={sex} setSex={setSex} hr={hrSet} setHr={setHrSet} smooth={smooth} setSmooth={setSmooth}
                                        liveRate={liveRate} setLiveRate={setLiveRate} onCsv={() => exportCsv(hist)} canCsv={hist.length > 0}
                                        recording={mode === 'recording'} voice={voice} setVoice={setVoice}
                                        countdown={countdownS} setCountdown={setCountdownS} />
      : <div className="live">
      <RideStrip onResume={resumeRide} ride={ride} seconds={hist.length} startArmed={startArmed} lapFlash={lapFlash} noTrainer={mode === 'recording' ? status.state === 'off' : noTrainer} connect={canConnect() ? connect : null}
                 sent={sent || NOT_SENT} onDownload={markSent} ftpTest={testing}
                 onFtpTest={ftpStatus && online ? startTest : undefined} />
      {ftpStatus && ftpRun && mode !== 'ready' && <FtpTestBand ftpStatus={ftpStatus} hist={hist} mode={mode} ftp={ftp} setFtp={setFtp} />}
      {showCtl && <ClimbBand ctl={ctl} ftp={ftp} follow={woDrives} />}
      {gpx && <RouteBand route={gpx} at={routeAt} race={race} mode={mode} />}
      {activeWo && mode !== 'finished' ? <WorkoutBand wo={activeWo} t={woT} mode={mode} ftp={ftp} sound={beepOn} countdown={woCountdown} ticks={ticksOn}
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
