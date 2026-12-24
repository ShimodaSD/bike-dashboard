// The live numbers: power, ride time, cadence, speed and heart rate.
import type { CSSProperties } from 'react';
import { FRESH_MS, type LiveNow, type RecentPower } from '../hooks/feed';
import { hrZoneColor, hrZoneOf, type HrZone } from '../hr/zones';
import type { LiveValues, RideState, Sample } from '../types/feed';
import { ZONES, avg3, fmtT, livePower, nz, zoneOf, type RideStats } from '../util/ride';
import type { TileTarget, TileTargets } from '../workout/workout';
import { TargetChip, Tile, offCls, r0 } from './tile';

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
  hist: Sample[]; laps: number[]; st: RideStats; ftp: number; preview: LiveValues | null; mode: RideState;
  now: LiveNow | null; recent: RecentPower[]; smooth: number; paused: boolean; targets: TileTargets;
  lapFlash?: number;                                // a lap just started: "Lap N started" in the Ride time tile
  hrZones?: HrZone[] | null;                        // heart-rate zones (null: not set in Settings)
  noTrainer?: boolean;                              // Start is Connect trainer
}
export function Hero({ hist, laps, st, ftp, preview, mode, now, recent, smooth, paused, targets, lapFlash = 0, hrZones: hz = null, noTrainer = false }: HeroProps) {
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
