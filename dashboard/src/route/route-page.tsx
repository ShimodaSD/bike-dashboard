// Routes page (#route): ride a real road. Import a GPX route (Sa Calobra, Alpe d'Huez, your local
// climb): its elevation profile shows where you are, and with Trainer control on in Climb the trainer
// follows the road's grade as you ride. The route starts with the ride (or where it was loaded, mid-ride).
// Your best time on it rides along as a ghost (race.ts, race-view.tsx).
// Also the route band on Live (RouteBand) and the hook that sends the grade (useRouteControl).
import { memo, useEffect, useMemo, useState, type ChangeEvent, type PointerEvent } from 'react';
import type { ControlStatus } from '../types/feed';
import { PageHead } from '../nav/nav';
import { send as post } from '../backend/api';
import { GRADE_MAX, GRADE_MIN, GRADE_STEP, sendGrade } from '../control/climb';
import { fmtT } from '../util/ride';
import { eleAt, fmtKm, fmtPct, gradeBetween, parseGpx, pieceSize, pieces, routeInfo,
         type RouteAt, type RouteData, type RouteInfo, type SpeedFrom } from './route';
import { fmtGap, gapWord, type Race } from './race';
import { Gap, YourTimes, doneWords } from './race-view';
import PRESET_LIST from './presets.json';

// The famous climbs (built from GPX files by scripts/route-presets.mjs): one press loads one.
export interface Preset { id: string; from: string; place: string; region: 'brazil' | 'world'; route: RouteData }
const PRESETS = PRESET_LIST as Preset[];
const REGIONS = [['brazil', 'Brazil'], ['world', 'Around the world']] as const;

type Mode = 'ready' | 'recording' | 'finished';

// The grade bands of the profile: one hue, brighter the steeper (descents grey).
const BANDS = [
  { cls: 'down', label: 'Downhill', lo: -Infinity },
  { cls: 'g0', label: '0–3 %', lo: -1 },
  { cls: 'g1', label: '3–6 %', lo: 3 },
  { cls: 'g2', label: '6–9 %', lo: 6 },
  { cls: 'g3', label: '9–12 %', lo: 9 },
  { cls: 'g4', label: '12 % and up', lo: 12 },
];
const bandOf = (g: number) => { let b = BANDS[0]; for (const x of BANDS) if (g >= x.lo) b = x; return b; };
const LOOK_AHEAD = 500;

// Metres still to climb from `d` to the end (the uphill parts only).
function climbLeft(r: RouteData, d: number) {
  let up = 0;
  const i0 = Math.ceil(d / r.step);
  let prev = eleAt(r, d);
  for (let i = i0; i < r.ele.length; i++) { const e = r.ele[i]; if (e > prev) up += e - prev; prev = e; }
  return up;
}

// ------------------------------------------------------------------ trainer: the road's grade
/** Climb mode, while the route is ridden: the trainer gets the road's grade at the rider's place,
 *  rounded to the dial's 0.5 %, sent when that changes (a hand change holds until the road changes).
 *  ERG keeps its power; the route only moves along. */
export function useRouteControl({ ctl, at, active }: { ctl: ControlStatus | undefined; at: RouteAt | null; active: boolean }) {
  const on = active && !!at && !!ctl && ctl.enabled && ctl.state === 'on' && ctl.mode !== 'erg';
  const g = at ? Math.min(GRADE_MAX, Math.max(GRADE_MIN, Math.round(at.grade / GRADE_STEP) * GRADE_STEP)) : 0;
  const key = on ? g : null;
  useEffect(() => { if (key != null) sendGrade(key); }, [key]);
}

/** What the trainer does with the route, for the page and the Climb band. */
export function routeControlText(ctl: ControlStatus | undefined): { text: string; turnOn: boolean } {
  if (!ctl || ctl.state === 'unsupported') return { text: 'This trainer can’t simulate grades: the profile still follows you.', turnOn: false };
  if (!ctl.enabled) return { text: 'Trainer control is off: the profile follows you, but the trainer stays as it is.', turnOn: true };
  if (ctl.mode === 'erg') return { text: 'ERG holds the power. Switch Trainer control to Climb to feel the road’s grades.', turnOn: false };
  if (ctl.state !== 'on') return { text: 'Waiting for the trainer to take control.', turnOn: false };
  return { text: 'The trainer follows the road’s grade as you ride.', turnOn: false };
}

// ------------------------------------------------------------------ elevation profile
const MAX_PTS = 700;
interface ProfileProps { route: RouteData; info: RouteInfo; at: RouteAt | null; ghost?: number | null; compact?: boolean }
export const Profile = memo(function Profile({ route, info, at, ghost = null, compact = false }: ProfileProps) {
  const [hover, setHover] = useState<number | null>(null);
  const T = route.total;
  const geo = useMemo(() => {
    const range = Math.max(40, info.top - info.low);
    const lo = info.low - range * 0.08, hi = info.top + range * 0.12;
    const y = (e: number) => 100 - ((e - lo) / (hi - lo)) * 100;
    const stride = Math.max(1, Math.ceil(route.ele.length / MAX_PTS));
    const xy = (d: number) => `${d.toFixed(1)},${y(eleAt(route, d)).toFixed(2)}`;
    // one filled piece per stretch of road, coloured by its grade
    const shapes = pieces(route, pieceSize(T)).map(p => {
      const pts = [xy(p.d0)];
      for (let i = Math.ceil(p.d0 / route.step / stride) * stride; i * route.step < p.d1; i += stride)
        if (i * route.step > p.d0) pts.push(xy(i * route.step));
      pts.push(xy(p.d1));
      return { d: `M${p.d0},100L${pts.join('L')}L${p.d1},100Z`, cls: bandOf(p.grade).cls };
    });
    const top: string[] = [];
    for (let i = 0; i < route.ele.length; i += stride) top.push(xy(Math.min(i * route.step, T)));
    top.push(xy(T));
    const eStep = range <= 120 ? 20 : range <= 300 ? 50 : range <= 800 ? 100 : range <= 2000 ? 250 : 500;
    const yTicks: number[] = [];
    for (let e = Math.ceil(lo / eStep) * eStep; e < hi; e += eStep) if (y(e) > 4 && y(e) < 97) yTicks.push(e);
    const km = T <= 3000 ? 0.5 : T <= 12000 ? 1 : T <= 30000 ? 2 : T <= 60000 ? 5 : T <= 150000 ? 10 : 20;
    const xTicks: number[] = [];
    for (let d = km * 1000; d < T - km * 300; d += km * 1000) xTicks.push(d);
    return { y, shapes, line: `M${top.join('L')}`, yTicks, xTicks };
  }, [route, info, T]);

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const d = ((e.clientX - box.left) / box.width) * T;
    setHover(d >= 0 && d <= T ? d : null);
  };
  const you = at ? at.d : null;
  return (
    <div className={'rp-profile' + (compact ? ' compact' : '')}>
      <div className="rp-plot" onPointerMove={compact ? undefined : onMove} onPointerLeave={() => setHover(null)}>
        {!compact && geo.yTicks.map(e => <span key={e} className="ytick" style={{ top: `${geo.y(e)}%` }}>{e} m</span>)}
        <svg viewBox={`0 0 ${T} 100`} preserveAspectRatio="none" role="img"
             aria-label={`Elevation profile of ${route.name}: ${fmtKm(T)} km, ${Math.round(info.gain)} m of climbing`
               + (you != null ? `. You are at ${fmtKm(you)} km${ghost != null ? `, your best was at ${fmtKm(ghost)} km by now` : ''}.` : '.') + (compact ? '' : ' The table below has the grades kilometre by kilometre.')}>
          {!compact && geo.yTicks.map(e => <line key={e} className="grid" x1="0" x2={T} y1={geo.y(e)} y2={geo.y(e)} vectorEffect="non-scaling-stroke" />)}
          {geo.shapes.map((s, i) => <path key={i} className={'piece ' + s.cls} d={s.d} vectorEffect="non-scaling-stroke" />)}
          <path className="ridge" d={geo.line} vectorEffect="non-scaling-stroke" />
          {you != null && you > 0 && <rect className="ridden" x="0" y="0" width={you} height="100" />}
          {ghost != null && <line className="ghost" x1={ghost} x2={ghost} y1={geo.y(eleAt(route, ghost))} y2="100" vectorEffect="non-scaling-stroke" />}
          {you != null && <line className="you" x1={you} x2={you} y1="0" y2="100" vectorEffect="non-scaling-stroke" />}
          {hover != null && <line className="cross" x1={hover} x2={hover} y1="0" y2="100" vectorEffect="non-scaling-stroke" />}
        </svg>
        {ghost != null && <span className="rp-you ghost" style={{ left: `${(ghost / T) * 100}%`, top: `${geo.y(eleAt(route, ghost))}%` }} aria-hidden="true" />}
        {you != null && <span className="rp-you" style={{ left: `${(you / T) * 100}%`, top: `${geo.y(eleAt(route, you))}%` }} aria-hidden="true" />}
        {hover != null && <div className={'sp-tip' + (hover > T / 2 ? ' left' : '')} style={{ left: `${(hover / T) * 100}%` }} role="status">
          <b>{fmtKm(hover)} km</b>
          <span>{Math.round(eleAt(route, hover))} m · {fmtPct(gradeBetween(route, hover - 50, hover + 50))} %</span>
          {you != null && hover > you && <span>{fmtKm(hover - you)} km ahead</span>}
        </div>}
      </div>
      {!compact && <div className="sp-xaxis rp-xaxis" aria-hidden="true">
        {geo.xTicks.map((d, i) => <span key={d} style={{ left: `${(d / T) * 100}%` }}>{d / 1000}{i === geo.xTicks.length - 1 ? ' km' : ''}</span>)}</div>}
    </div>
  );
});

function Legend({ ghost }: { ghost: boolean }) {
  return <ul className="legend rp-legend">{ghost && <><li><i className="dot" aria-hidden="true" />You</li><li><i className="dot ghost" aria-hidden="true" />Your best</li></>}{BANDS.map(b => <li key={b.cls}><i className={'piece ' + b.cls} aria-hidden="true" />{b.label}</li>)}</ul>;
}

// ------------------------------------------------------------------ where you are, in numbers
function Now({ route, at, race, mode }: { route: RouteData; at: RouteAt | null; race: Race | null; mode: Mode }) {
  if (!at || mode === 'ready') return <p className="rp-wait">Starts when you press <b>Start</b>: the route begins with the ride.</p>;
  if (at.done) return <p className="rp-wait"><b>Route complete</b> in {fmtT(at.secs)}. {doneWords(at.secs, race)}{mode === 'recording' && ' Keep riding or press Finish.'}</p>;
  const ahead = gradeBetween(route, at.d, at.d + LOOK_AHEAD);
  const gap = race?.gap ?? null;
  return (
    <dl className="rp-now">
      {gap != null && <div className={'rp-gap ' + gapWord(gap)}><dt>Against your best</dt>
        <dd>{gapWord(gap) === 'level' ? 'Level' : <>{fmtGap(gap)}<small> {gapWord(gap)}</small></>}</dd></div>}
      <div><dt>Ridden</dt><dd>{fmtKm(at.d)}<small> / {fmtKm(route.total)} km</small></dd></div>
      <div className={'grade ' + bandOf(at.grade).cls}><dt>Grade</dt><dd>{fmtPct(at.grade)}<small> %</small></dd></div>
      <div><dt>Next {LOOK_AHEAD} m</dt><dd>{fmtPct(ahead)}<small> %</small></dd></div>
      <div><dt>Elevation</dt><dd>{Math.round(at.ele)}<small> m</small></dd></div>
      <div><dt>Still to climb</dt><dd>{Math.round(climbLeft(route, at.d))}<small> m</small></dd></div>
      <div><dt>Speed</dt><dd>{(at.v * 3.6).toFixed(1)}<small> km/h</small></dd></div>
    </dl>
  );
}

// ------------------------------------------------------------------ Live: the route band
export function RouteBand({ route, at, race, mode }: { route: RouteData; at: RouteAt | null; race: Race | null; mode: Mode }) {
  const info = useMemo(() => routeInfo(route), [route]);
  const riding = at && mode !== 'ready';
  return (
    <section className="routeband" aria-label="Route">
      <div className="wo-head">
        <span className="wo-name">{route.name}</span>
        <span className="wo-meta">{riding ? `${fmtKm(at.d)} / ` : ''}{fmtKm(route.total)} km · {Math.round(info.gain)} m up</span>
        <a className="btn quiet" href="#route">Route</a>
      </div>
      <div className="wo-now">
        {!riding ? <span>Starts with the ride.{race?.prev != null && <> Your best: <b>{fmtT(race.prev)}</b></>}</span>
          : at.done ? <span><b>Route complete</b> in {fmtT(at.secs)}. {doneWords(at.secs, race)}</span>
          : <>
            <span className={'rp-grade ' + bandOf(at.grade).cls}><b>{fmtPct(at.grade)} %</b></span>
            <Gap race={race} />
            <span>Next {LOOK_AHEAD} m · {fmtPct(gradeBetween(route, at.d, at.d + LOOK_AHEAD))} %</span>
            <span>{Math.round(climbLeft(route, at.d))} m still to climb</span>
            <span>{fmtKm(route.total - at.d)} km to go</span>
          </>}
      </div>
      <Profile route={route} info={info} at={riding ? at : null} ghost={riding ? race?.ghost : null} compact />
    </section>
  );
}

// ------------------------------------------------------------------ the page
export interface RoutePageProps {
  route: RouteData | null; setRoute: (r: RouteData | null) => void;
  at: RouteAt | null; race: Race | null; mode: Mode;
  speedFrom: SpeedFrom; setSpeedFrom: (s: SpeedFrom) => void;
  ctl: ControlStatus | undefined;
  onRestart: () => void;                    // start the route again from here (while recording)
  kg: number | null;
}
export function RoutePage({ route, setRoute, at, race, mode, speedFrom, setSpeedFrom, ctl, onRestart, kg }: RoutePageProps) {
  const [err, setErr] = useState<string | null>(null);
  const info = useMemo(() => (route ? routeInfo(route) : null), [route]);
  const load = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try { setRoute(parseGpx(await f.text(), f.name)); setErr(null); }
    catch (x) { setErr((x as Error).message || 'Could not read this file.'); }
  };
  const ctlText = routeControlText(ctl);
  return (
    <section className="page route-page" aria-labelledby="route-h">
      <PageHead id="route-h" title="Routes">Ride a real road. Import a GPX route and the trainer follows its grades, with
        Trainer control on in Climb. The elevation profile shows where you are.</PageHead>
      <div className="panel rp-load">
        <div className="inline">
          <label className="btn filebtn primary">{route ? 'Import another route' : 'Import GPX route'}
            <input type="file" accept=".gpx,application/gpx+xml" onChange={load} /></label>
          {route && <button onClick={() => { setRoute(null); setErr(null); }}>Remove route</button>}
        </div>
        <p className={'help' + (err ? ' err' : '')} role={err ? 'alert' : undefined}>{err ?? <>A .gpx file with elevation: export a
          route or a ride from Strava, Komoot, RideWithGPS or Garmin Connect.</>}</p>
      </div>

      {PRESETS.length > 0 && <Famous route={route} setRoute={r => { setRoute(r); setErr(null); }} />}

      {route && info && <>
        <section className="panel rp-route" aria-labelledby="rp-name">
          <div className="rp-title">
            <h3 id="rp-name">{route.name}</h3>
            <dl className="rp-facts">
              <div><dt>Distance</dt><dd>{fmtKm(info.total)}<small> km</small></dd></div>
              <div><dt>Climbing</dt><dd>{Math.round(info.gain)}<small> m</small></dd></div>
              <div><dt>Descending</dt><dd>{Math.round(info.loss)}<small> m</small></dd></div>
              <div><dt>Average grade</dt><dd>{fmtPct(info.avgGrade)}<small> %</small></dd></div>
              <div><dt>Steepest</dt><dd>{fmtPct(info.maxGrade)}<small> %</small></dd></div>
              <div><dt>Highest point</dt><dd>{Math.round(info.top)}<small> m</small></dd></div>
            </dl>
          </div>
          <Now route={route} at={at} race={race} mode={mode} />
          <Profile route={route} info={info} at={mode !== 'ready' ? at : null} ghost={mode !== 'ready' ? race?.ghost : null} />
          <Legend ghost={mode !== 'ready' && race?.ghost != null} />
        </section>

        <section className="panel rp-ride" aria-label="Riding the route">
          <p className={'rp-ctl' + (ctlText.turnOn ? ' warn' : '')}>{ctlText.text}
            {ctlText.turnOn && <button className="quiet" onClick={() => post('/control?on=1')}>Turn on Trainer control</button>}</p>
          <div className="field">
            <label htmlFor="rp-speed">Your place on the road</label>
            <div className="inline">
              <select id="rp-speed" value={speedFrom} onChange={e => setSpeedFrom(e.target.value as SpeedFrom)}>
                <option value="virtual">Virtual speed, from your power and the grade</option>
                <option value="trainer">The trainer’s speed reading</option>
              </select>
              {mode === 'recording' && <button className="quiet" onClick={onRestart}>Start the route again from here</button>}
            </div>
            <p className="help">{speedFrom === 'virtual'
              ? <>Like on the road: slower uphill, faster down. Worked out for {kg ? `${kg} kg` : '75 kg (set your weight in Settings)'} plus a 9 kg bike.</>
              : <>The distance the trainer counts, whatever the grade.</>}</p>
          </div>
        </section>

        {race && <YourTimes race={race} speedFrom={speedFrom} />}

        <KmTable route={route} at={at} />
      </>}
    </section>
  );
}

function Famous({ route, setRoute }: { route: RouteData | null; setRoute: (r: RouteData) => void }) {
  return (
    <section className="panel rp-famous" aria-labelledby="rp-famous-h">
      <h3 id="rp-famous-h">Famous climbs</h3>
      {REGIONS.map(([region, label]) => {
        const list = PRESETS.filter(p => p.region === region);
        return list.length > 0 && <div key={region} className="rp-group">
          <h4>{label}</h4>
          <ul>{list.map(p => {
            const i = routeInfo(p.route);
            const on = !!route && route.name === p.route.name && route.total === p.route.total;
            return <li key={p.id}>
              <button className={'rp-climb' + (on ? ' on' : '')} aria-pressed={on} onClick={() => setRoute(p.route)}>
                <b>{p.route.name}</b>
                <span className="rp-where">from {p.from} · {p.place}</span>
                <span className="rp-nums">{fmtKm(i.total)} km · {Math.round(i.gain)} m up · {fmtPct(i.avgGrade)} % average</span>
              </button>
            </li>;
          })}</ul>
        </div>;
      })}
    </section>
  );
}

const kmLabel = (m: number) => String(+(m / 1000).toFixed(1));
// The grades kilometre by kilometre (every 5 km on long routes): the profile's numbers as a table.
function KmTable({ route, at }: { route: RouteData; at: RouteAt | null }) {
  const size = route.total > 60000 ? 5000 : 1000;
  const rows = useMemo(() => pieces(route, size), [route, size]);
  const cur = at ? rows.findIndex(p => at.d >= p.d0 && at.d < p.d1) : -1;
  return (
    <details className="panel rp-km" open={rows.length <= 25}>
      <summary>{size === 1000 ? 'Kilometre by kilometre' : 'Every 5 km'}</summary>
      <table>
        <thead><tr><th scope="col">km</th><th scope="col">Elevation</th><th scope="col">Average</th><th scope="col">Steepest</th></tr></thead>
        <tbody>{rows.map((p, i) => (
          <tr key={p.d0} className={i === cur ? 'cur' : undefined} aria-current={i === cur ? 'step' : undefined}>
            <th scope="row">{kmLabel(p.d0)}–{kmLabel(p.d1)}</th>
            <td>{Math.round(p.e0)} → {Math.round(p.e1)} m</td>
            <td><i className={'piece ' + bandOf(p.grade).cls} aria-hidden="true" />{fmtPct(p.grade)} %</td>
            <td>{fmtPct(p.maxGrade)} %</td>
          </tr>))}</tbody>
      </table>
    </details>
  );
}
