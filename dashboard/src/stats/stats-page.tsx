// Stats page (#stats): every number of a ride, and how precisely it followed its workout.
// Pick this ride or one recorded here before (the logger keeps the workout each ride followed,
// GET /log/workout.json); a ride without one can be compared with a workout file or the loaded one.
// Worked out in this browser from the 1 Hz samples (stats/analysis.ts). Derived while rendering.
import { memo, useEffect, useMemo, useState, type ChangeEvent, type PointerEvent } from 'react';
import type { Sample } from '../types/feed';
import type { Workout } from '../types/workout';
import type { LogRide } from '../log/load';
import { PageHead } from '../nav/nav';
import { parseCsv } from '../import/ridefile';
import { parseWorkout } from '../workout/workout';
import { reviewRide } from '../review/review';
import { ZONES, bestPower, fmtT, kcalOf, stats, type RideStats } from '../util/ride';
import { fmtWkg, wkgOf } from '../util/profile';
import { METRICS, gradeOf, planVsRide, samplesOfCsv, smoothPower, type Fit, type MetricKey, type PlanFit, type StepFit } from './analysis';

export interface CurrentRide { hist: Sample[]; version: number; wo: Workout | null; ftp: number; recording: boolean; label?: string }
interface StatsPageProps {
  current: CurrentRide | null;        // the ride on the dashboard (null: nothing recorded yet)
  ftp: number; kg: number | null;
  loaded: Workout | null;             // the workout loaded on Training, to compare a ride with
  log: boolean;                       // the logger's saved rides (false in the website build)
}

type Picked = { state: 'loading' } | { state: 'error'; msg: string } | { state: 'done'; hist: Sample[]; wo: Workout | null; ftp: number; kg: number | null };
const CURRENT = 'current';

const fmtWhen = (iso: string | null) => (iso ? new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + 'Z')
  .toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Ride');

export function StatsPage({ current, ftp, kg, loaded, log }: StatsPageProps) {
  const [rides, setRides] = useState<LogRide[] | null>(null);
  const [logErr, setLogErr] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [other, setOther] = useState<{ key: string; wo: Workout } | null>(null);   // a workout picked to compare with
  const [woErr, setWoErr] = useState<string | null>(null);

  // The saved rides are read from the logger when the page opens: an outside system.
  useEffect(() => {
    if (!log) return;
    let live = true;
    fetch('/log').then(async res => {
      if (!res.ok) throw new Error();
      const data = await res.json() as { rides?: LogRide[] };
      if (live) setRides(Array.isArray(data.rides) ? data.rides : []);
    }).catch(() => { if (live) setLogErr('The saved rides could not be read from the logger.'); });
    return () => { live = false; };
  }, [log]);

  const hasCurrent = !!current && current.hist.length > 0;
  // The ride shown: the one picked, else this ride, else the newest saved ride with a workout.
  // 'This ride' picked and then cleared (Clear, a new Start) falls back the same way.
  const shown = (key === CURRENT && !hasCurrent ? null : key) ?? (hasCurrent ? CURRENT : (rides?.find(r => r.workout) ?? rides?.[0])?.id ?? null);

  // A saved ride is fetched when it is shown: its 1 Hz CSV and the workout saved with it.
  useEffect(() => {
    if (!shown || shown === CURRENT || !rides) return;
    const r = rides.find(x => x.id === shown);
    if (!r) return;
    let live = true;
    setPicked({ state: 'loading' });
    const q = encodeURIComponent(r.id);
    Promise.all([
      fetch(`/log/ride.csv?id=${q}`).then(res => { if (!res.ok) throw new Error('This ride could not be read.'); return res.text(); }),
      r.workout ? fetch(`/log/workout.json?id=${q}`).then(res => (res.ok ? res.json() as Promise<Workout> : null)).catch(() => null) : Promise.resolve(null),
    ]).then(([text, wo]) => {
      if (live) setPicked({ state: 'done', hist: samplesOfCsv(parseCsv(text)), wo, ftp: r.ftp_w ?? ftp, kg: r.kg ?? kg });
    }).catch((e: unknown) => { if (live) setPicked({ state: 'error', msg: e instanceof Error ? e.message : 'This ride could not be read.' }); });
    return () => { live = false; };
  }, [shown, rides]); // eslint-disable-line react-hooks/exhaustive-deps -- ftp / kg only fill in what the ride didn't save

  const onWorkoutFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f || !shown) return;
    try { setOther({ key: shown, wo: parseWorkout(await f.text(), f.name) }); setWoErr(null); }
    catch (x) { setWoErr((x as Error).message || 'Could not read this workout file.'); }
  };

  const view = shown === CURRENT && current
    ? { hist: current.hist, version: current.version, wo: current.wo, ftp: current.ftp, kg, ok: true }
    : shown !== CURRENT && picked?.state === 'done' ? { ...picked, version: 0, ok: true } : null;
  const compareWith = other && other.key === shown ? other.wo : null;
  const plan = compareWith ?? view?.wo ?? null;
  const savedPlan = view?.wo ?? null;

  return (
    <section className="page stats-page" aria-labelledby="stats-h">
      <PageHead id="stats-h" title="Stats">Everything a ride did, and how precisely you rode the planned workout: power, cadence,
        heart rate and speed against each step’s target.</PageHead>
      <div className="sp-pick panel">
        <label htmlFor="sp-ride">Ride</label>
        <select id="sp-ride" value={shown ?? ''} onChange={e => { setKey(e.target.value); }} disabled={!hasCurrent && !rides?.length}>
          {!shown && <option value="">{log && !rides && !logErr ? 'Reading your rides…' : 'No rides yet'}</option>}
          {hasCurrent && <option value={CURRENT}>{current!.label ?? 'This ride'}{current!.recording ? ' (recording)' : ''}{current!.wo ? ` · ${current!.wo.name}` : ''}</option>}
          {rides?.map(r => <option key={r.id} value={r.id}>{fmtWhen(r.start)} · {Math.round(r.secs / 60)} min{r.workout ? ` · ${r.workout}` : ''}</option>)}
        </select>
        {shown && <div className="sp-compare">
          <label className="btn quiet filebtn">Compare with a workout file
            <input type="file" accept=".zwo,.erg,.mrc" onChange={onWorkoutFile} /></label>
          {loaded && loaded !== savedPlan && loaded.name !== compareWith?.name && <button className="quiet" onClick={() => setOther({ key: shown, wo: loaded })}>Compare with {loaded.name}</button>}
          {compareWith && <button className="quiet" onClick={() => setOther(null)}>{savedPlan ? `Back to ${savedPlan.name}` : 'Remove the comparison'}</button>}
        </div>}
        {(woErr || logErr) && <p className="help err" role="alert">{woErr || logErr}</p>}
      </div>
      {!shown ? <p className="past-empty">{log ? 'Ride with a workout loaded on Training, then see here how closely you followed it.'
                                              : 'Start a ride with a workout loaded on Training, then see here how closely you followed it.'}</p>
        : shown !== CURRENT && picked?.state === 'loading' ? <p className="past-empty" role="status">Opening the ride…</p>
        : shown !== CURRENT && picked?.state === 'error' ? <p className="note err" role="alert">{picked.msg}</p>
        : view && <RideStatsView hist={view.hist} version={view.version} ftp={view.ftp} kg={view.kg} plan={plan} />}
    </section>
  );
}

// ------------------------------------------------------------------ one ride
interface ViewProps { hist: Sample[]; version: number; ftp: number; kg: number | null; plan: Workout | null }
export const RideStatsView = memo(function RideStatsView({ hist, version, ftp, kg, plan }: ViewProps) {
  // hist grows in place while recording: version says when it changed
  const st = useMemo(() => stats(hist, ftp, null), [hist, version, ftp]); // eslint-disable-line react-hooks/exhaustive-deps
  const fit = useMemo(() => (plan && hist.length ? planVsRide(hist, plan, ftp) : null), [hist, version, plan, ftp]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!hist.length) return <p className="past-empty">Nothing recorded yet.</p>;
  return <>
    {fit ? <>
      <Precision fit={fit} />
      <PlanChart fit={fit} hist={hist} version={version} />
      <Steps fit={fit} />
      <ZonesVs fit={fit} ftp={ftp} />
    </> : <p className="panel sp-noplan">No workout was saved with this ride, so there is no plan to compare with.
      Use <b>Compare with a workout file</b> above to check it against the workout you rode.</p>}
    <AllStats hist={hist} st={st} ftp={ftp} kg={kg} />
  </>;
});

// rounded first, so a tiny difference reads ±0, never −0
const signed = (n: number, d = 0) => { const v = +n.toFixed(d); return `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(d)}`; };
const r0 = (v: number | null | undefined) => (v == null ? '–' : String(Math.round(v)));

function Precision({ fit }: { fit: PlanFit }) {
  const p = fit.overall.power;
  const g = fit.score != null ? gradeOf(fit.score) : null;
  const rows: [string, number | null, number | null, string, number?][] = [
    ['Duration', fit.plan.secs, fit.actual.secs, 't'],
    ['Average power', fit.plan.avgW, fit.actual.avgW, 'W'],
    ['Normalized power', fit.plan.np, fit.actual.np, 'W'],
    ['Training load (TSS)', fit.plan.tss, fit.actual.tss, ''],
    ['Work', fit.plan.kj, fit.actual.kj, 'kJ'],
  ];
  return (
    <section className={'panel sp-precision ' + (g?.tone ?? 'info')} aria-labelledby="sp-prec-h">
      <div className="sp-score">
        <h3 id="sp-prec-h">Precision · {fit.name}</h3>
        <p className="sp-big"><span>{fit.score != null ? <>{Math.round(fit.score)}<small>%</small></> : '–'}</span>
          {g && <span className="sp-word">{g.word}</span>}</p>
        <p className="help">{p ? 'of the seconds with a power target were within ±7 % (at least ±10 W) of it'
          : fit.score != null ? 'of the seconds with a target were within it' : 'This workout has no targets to compare with.'}</p>
        {p && <OnBar f={p} />}
      </div>
      <dl className="sp-facts">
        <div><dt>Completed</dt><dd>{Math.round(Math.min(100, fit.completePct))}<small>%</small></dd>
          <dd className="sub">{fit.stepsDone} of {fit.steps.length} steps</dd></div>
        {p && <div><dt>Average miss</dt><dd>{Math.round(p.err)}<small> W</small></dd>
          <dd className="sub">{Math.round((p.err / (p.target || 1)) * 100)}% of the target</dd></div>}
        {p && <div><dt>Bias</dt><dd>{signed(p.avg - p.target)}<small> W</small></dd>
          <dd className="sub">{Math.abs(p.avg - p.target) < 3 ? 'right on average' : p.avg > p.target ? 'harder than planned' : 'easier than planned'}</dd></div>}
        {METRICS.filter(m => m.key !== 'power' && fit.overall[m.key]).map(m => {
          const f = fit.overall[m.key]!;
          return <div key={m.key}><dt>{m.label} on target</dt><dd>{Math.round(f.onPct)}<small>%</small></dd>
            <dd className="sub">avg {f.avg.toFixed(m.key === 'spd' ? 1 : 0)} for {f.target.toFixed(m.key === 'spd' ? 1 : 0)} {m.unit}</dd></div>;
        })}
      </dl>
      <table className="sp-vs">
        <caption className="sr-only">Planned against ridden, over the workout</caption>
        <thead><tr><th scope="col" /><th scope="col">Planned</th><th scope="col">Ridden</th><th scope="col">Difference</th></tr></thead>
        <tbody>{rows.map(([name, a, b, unit]) => {
          const t = unit === 't';
          const f = (v: number | null) => (v == null ? '–' : t ? fmtT(v) : `${Math.round(v)}${unit ? ' ' + unit : ''}`);
          const d = a != null && b != null ? Math.round(b - a) : null;
          return <tr key={name}><th scope="row">{name}</th><td>{f(a)}</td><td>{f(b)}</td>
            <td className={d == null ? '' : d > 0 ? 'up' : d < 0 ? 'down' : ''}>{d == null ? (a == null ? 'free ride steps' : '–')
              : t ? `${d < 0 ? '−' : '+'}${fmtT(Math.abs(d))}` : `${signed(d)}${unit ? ' ' + unit : ''}${a ? ` (${signed((d / a) * 100)}%)` : ''}`}</td></tr>;
        })}</tbody>
      </table>
    </section>
  );
}

// Under / on / over the target, as one bar with its numbers written out.
function OnBar({ f }: { f: Fit }) {
  const parts = [['under', f.underPct, 'below'], ['on', f.onPct, 'on target'], ['over', f.overPct, 'above']] as const;
  return (
    <div className="sp-onbar">
      <div className="bar" aria-hidden="true">{parts.map(([k, v]) => v > 0 && <i key={k} className={k} style={{ flexGrow: v }} />)}</div>
      <ul className="legend">{parts.map(([k, v, label]) => <li key={k}><i className={k} aria-hidden="true" />{Math.round(v)}% {label}</li>)}</ul>
    </div>
  );
}

// ------------------------------------------------------------------ plan vs power chart
const MAX_PTS = 900;
function PlanChart({ fit, hist, version }: { fit: PlanFit; hist: Sample[]; version: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const N = Math.max(fit.total, hist.length);
  const smooth = useMemo(() => smoothPower(hist, 5), [hist, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const { top, band, line, ticks, xTicks } = useMemo(() => {
    const step = Math.max(1, Math.ceil(N / MAX_PTS));
    let mx = 0;
    fit.target.forEach(v => { if (v != null && v * 1.07 > mx) mx = v * 1.07; });
    smooth.forEach(v => { if (v > mx) mx = v; });
    const top = Math.max(100, Math.ceil((mx * 1.08) / 50) * 50);
    const y = (w: number) => 100 - (w / top) * 100;
    // tolerance band around the target, gaps for free-ride steps
    let band = '', up: string[] = [], down: string[] = [];
    const flush = () => { if (up.length) band += `M${up.join('L')}L${down.reverse().join('L')}Z`; up = []; down = []; };
    for (let k = 0; k <= fit.target.length; k++) {
      const v = k < fit.target.length ? fit.target[k] : null;
      if (v == null) { flush(); continue; }
      if (k % step && k !== fit.target.length - 1 && fit.target[k + 1] != null) continue;
      const tol = Math.max(10, v * 0.07);
      up.push(`${k},${y(v + tol).toFixed(2)}`); down.push(`${k},${y(Math.max(0, v - tol)).toFixed(2)}`);
    }
    flush();
    const pts: string[] = [];
    for (let k = 0; k < smooth.length; k += step) pts.push(`${k},${y(smooth[k]).toFixed(2)}`);
    const tickStep = top <= 200 ? 50 : top <= 500 ? 100 : 200;
    const ticks: number[] = [];
    for (let w = tickStep; w < top; w += tickStep) ticks.push(w);
    const m = N <= 1200 ? 5 : N <= 3600 ? 10 : N <= 7200 ? 20 : 30;
    const xTicks: number[] = [];
    for (let s = m * 60; s < N; s += m * 60) xTicks.push(s);
    return { top, band, line: pts.length ? `M${pts.join('L')}` : '', ticks, xTicks };
  }, [fit.target, smooth, N]);

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const t = Math.round(((e.clientX - box.left) / box.width) * N);
    setHover(t >= 0 && t < N ? t : null);
  };
  const step = hover != null ? fit.steps.find(s => hover >= s.t0 && hover < s.t0 + s.dur) : undefined;
  const tgt = hover != null ? fit.target[hover] ?? null : null, act = hover != null && hover < smooth.length ? smooth[hover] : null;
  return (
    <section className="panel sp-chart" aria-labelledby="sp-chart-h">
      <div className="sp-chart-head">
        <h3 id="sp-chart-h">Power against the plan</h3>
        <ul className="legend">
          <li><i className="band" aria-hidden="true" />Target, with its tolerance</li>
          <li><i className="line" aria-hidden="true" />Your power (5 s average)</li>
        </ul>
      </div>
      <div className="sp-plot" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        {ticks.map(w => <span key={w} className="ytick" style={{ top: `${100 - (w / top) * 100}%` }}>{w}</span>)}
        <svg viewBox={`0 0 ${N} 100`} preserveAspectRatio="none" role="img"
             aria-label={`Power against the target over ${fmtT(N)}. The steps table below has the numbers.`}>
          {ticks.map(w => <line key={w} className="grid" x1="0" x2={N} y1={100 - (w / top) * 100} y2={100 - (w / top) * 100} vectorEffect="non-scaling-stroke" />)}
          {fit.steps.slice(1).map(s => <line key={s.i} className="stepline" x1={s.t0} x2={s.t0} y1="0" y2="100" vectorEffect="non-scaling-stroke" />)}
          <path className="band" d={band} />
          <path className="power" d={line} vectorEffect="non-scaling-stroke" />
          {hover != null && <line className="cross" x1={hover} x2={hover} y1="0" y2="100" vectorEffect="non-scaling-stroke" />}
        </svg>
        {hover != null && <div className={'sp-tip' + (hover > N / 2 ? ' left' : '')} style={{ left: `${(hover / N) * 100}%` }} role="status">
          <b>{fmtT(hover)}{step ? ` · ${step.name}` : ''}</b>
          <span>Target {tgt != null ? `${Math.round(tgt)} W` : 'none'}</span>
          <span>You {act != null ? `${Math.round(act)} W` : '–'}{tgt != null && act != null ? ` (${signed(act - tgt)} W)` : ''}</span>
        </div>}
      </div>
      <div className="sp-xaxis" aria-hidden="true">{xTicks.map(s => <span key={s} style={{ left: `${(s / N) * 100}%` }}>{Math.round(s / 60)} min</span>)}</div>
    </section>
  );
}

// ------------------------------------------------------------------ the steps, one row each
const STATUS: Record<StepFit['status'], string> = { done: '', partial: 'cut short', skipped: 'not ridden' };
function Steps({ fit }: { fit: PlanFit }) {
  const extra = METRICS.filter(m => m.key !== 'power' && fit.steps.some(s => s.fits[m.key]));
  const cell = (f: Fit | undefined, d = 0) => (f ? <>{f.avg.toFixed(d)} <span className="muted">/ {f.target.toFixed(d)}</span></> : <span className="muted">–</span>);
  return (
    <section className="panel sp-steps" aria-labelledby="sp-steps-h">
      <h3 id="sp-steps-h">Step by step</h3>
      <div className="sp-scroll">
        <table>
          <thead><tr>
            <th scope="col">#</th><th scope="col">Step</th><th scope="col">Time</th>
            <th scope="col" className="num">Target</th><th scope="col" className="num">Avg</th><th scope="col" className="num">Diff</th>
            <th scope="col">On target</th>
            {extra.map(m => <th key={m.key} scope="col" className="num">{m.label}<small> avg / target</small></th>)}
          </tr></thead>
          <tbody>{fit.steps.map(s => {
            const p = s.fits.power;
            const diff = p ? Math.round(p.avg - p.target) : null;
            const tgt = p ? p.target : s.target;
            const tone = p ? gradeOf(p.onPct).tone : null;
            return <tr key={s.i} className={s.status}>
              <td className="muted">{s.i + 1}</td>
              <td>{s.name}{STATUS[s.status] && <small> · {STATUS[s.status]}</small>}</td>
              <td className="muted">{fmtT(s.dur)}</td>
              <td className="num">{tgt != null ? `${Math.round(tgt)} W` : <span className="muted">free</span>}</td>
              <td className="num">{p ? `${Math.round(p.avg)} W` : '–'}</td>
              <td className={'num ' + (diff == null ? '' : diff > 0 ? 'up' : diff < 0 ? 'down' : '')}>{diff == null ? '' : `${signed(diff)} W`}</td>
              <td>{p ? <span className={'sp-pct ' + tone}><span className="bar"><i style={{ width: `${p.onPct}%` }} /></span>{Math.round(p.onPct)}%</span> : <span className="muted">–</span>}</td>
              {extra.map(m => <td key={m.key} className="num">{cell(s.fits[m.key as MetricKey], m.key === 'spd' ? 1 : 0)}</td>)}
            </tr>;
          })}</tbody>
        </table>
      </div>
      <p className="help">Each step is judged after its first seconds (10 s for power, 30 s for heart rate), the time it takes to reach a new target.</p>
    </section>
  );
}

// ------------------------------------------------------------------ time in zone: plan and ride
function ZonesVs({ fit, ftp }: { fit: PlanFit; ftp: number }) {
  const mx = Math.max(1, ...fit.planTiz, ...fit.actualTiz);
  if (!fit.planTiz.some(Boolean)) return null;
  return (
    <section className="panel sp-zones" aria-labelledby="sp-zones-h">
      <div className="sp-chart-head">
        <h3 id="sp-zones-h">Time in power zone: planned and ridden</h3>
        <ul className="legend"><li><i className="plan" aria-hidden="true" />Planned</li><li><i className="ride" aria-hidden="true" />Ridden</li></ul>
      </div>
      <div className="sp-zrows">
        {ZONES.map((z, i) => (fit.planTiz[i] || fit.actualTiz[i]) ? (
          <div className="r" key={z.n}>
            <span className="name">{z.n} {z.name}<small>{Math.round(z.lo * ftp)}{z.hi === Infinity ? '+' : `–${Math.round(z.hi * ftp) - 1}`} W</small></span>
            <span className="sp-zb">
              <span className="bar plan"><i style={{ width: `${(fit.planTiz[i] / mx) * 100}%`, background: `var(--z${i + 1})` }} /></span>
              <span className="bar"><i style={{ width: `${(fit.actualTiz[i] / mx) * 100}%`, background: `var(--z${i + 1})` }} /></span>
            </span>
            <span className="v">{fmtT(fit.planTiz[i])}<br /><b>{fmtT(fit.actualTiz[i])}</b></span>
          </div>) : null)}
      </div>
      <p className="help">Over the seconds the workout set a power target.</p>
    </section>
  );
}

// ------------------------------------------------------------------ every number of the ride
function AllStats({ hist, st, ftp, kg }: { hist: Sample[]; st: RideStats; ftp: number; kg: number | null }) {
  const r = reviewRide({ hist, st, ftp });
  const best = ([[5, '5 s'], [60, '1 min'], [300, '5 min'], [1200, '20 min'], [3600, '60 min']] as const)
    .map(([s, l]) => [l, bestPower(hist, s)] as const).filter(([, w]) => w != null);
  const items: [string, string, string?][] = [
    ['Ride time', fmtT(hist.length)], ['Moving time', fmtT(st.moving)],
    ['Distance', st.dist ? (st.dist / 1000).toFixed(1) : '–', st.dist ? 'km' : undefined],
    ['Average speed', st.avgSpd != null ? st.avgSpd.toFixed(1) : '–', st.avgSpd != null ? 'km/h' : undefined],
    ['Average power', r0(st.avgP), 'W'], ['Normalized power', r0(st.np), 'W'], ['Max power', r0(st.maxP), 'W'],
    ...(kg ? [['Average W/kg', fmtWkg(wkgOf(st.avgP, kg)), 'W/kg'] as [string, string, string]] : []),
    ['Intensity (IF)', r.IF != null ? r.IF.toFixed(2) : '–'], ['Variability (VI)', r.VI != null ? r.VI.toFixed(2) : '–'],
    ['Training load (TSS)', r0(r.tss)], ['Work', r0(st.kj), 'kJ'], ['Calories', r0(kcalOf(st.kj)), 'kcal'],
    ['Average cadence', r0(st.avgCad), st.avgCad != null ? 'rpm' : undefined],
    ['Average heart rate', r0(st.avgHr), st.avgHr != null ? 'bpm' : undefined],
    ['Max heart rate', r0(st.maxHr), st.maxHr != null ? 'bpm' : undefined],
    ...(r.ef != null ? [['Efficiency (NP ÷ HR)', r.ef.toFixed(2)] as [string, string]] : []),
    ...(r.decoupling != null ? [['Heart-rate drift', r.decoupling.toFixed(1), '%'] as [string, string, string]] : []),
    ...best.map(([l, w]) => [`Best ${l}`, r0(w), 'W'] as [string, string, string]),
  ];
  return (
    <section className="panel sp-all" aria-labelledby="sp-all-h">
      <h3 id="sp-all-h">All stats{!r.tooShort ? <small> · {r.kind}, {r.load.toLowerCase()}</small> : null}</h3>
      <dl>{items.map(([k, v, u]) => <div key={k}><dt>{k}</dt><dd>{v}{u && v !== '–' ? <small> {u}</small> : null}</dd></div>)}</dl>
      <p className="help">With an FTP of {ftp} W{kg ? ` and ${kg} kg` : ''}.</p>
    </section>
  );
}
