// The efficiency trend on the Past rides page: every compared ride as a dot and the six-week average as
// the line. Plain SVG like load-chart.tsx, with one tooltip (nearest ride, or the arrow keys). The table
// has every ride, also the ones that aren't compared and why (on the chart their other efforts would
// stretch the scale until the trend looks flat).
import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useWidth } from '../hooks/width';
import { EF_WEEKS, HR_BAND, efficiencyWords, type EfRide, type EfTrend } from './efficiency';

const H = 190, TOP = 10, AXIS = 20, LEFT = 38, RIGHT = 92, R = 4.5;
const fmtDay = (day: string, o: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, o);
const COMPARED = (r: EfRide) => (r.skip === 'surgy' ? 'No, uneven power' : r.skip === 'hr' ? 'No, other effort' : 'Yes');

// Room around the values, on round ticks (watts per bpm: about 0.8 to 2.5).
function scale(v: number[]) {
  const lo = Math.min(...v), hi = Math.max(...v), span = Math.max(hi - lo, 0.1);
  const step = span <= 0.2 ? 0.05 : span <= 0.5 ? 0.1 : span <= 1 ? 0.2 : 0.5;
  const a = Math.floor((lo - span * 0.08) / step), b = Math.ceil((hi + span * 0.08) / step);
  return { min: a * step, max: b * step, ticks: Array.from({ length: b - a + 1 }, (_, i) => (a + i) * step), nd: step < 0.1 ? 2 : 1 };
}

export function Efficiency({ trend }: { trend: EfTrend }) {
  const { rides, now } = trend;
  const words = efficiencyWords(trend), left = rides.filter(r => r.skip).length;
  return (
    <section className="tl-eff" aria-labelledby="tl-eff-h">
      <h4 id="tl-eff-h">Efficiency</h4>
      {!rides.length ? <p className="help">Ride with power and heart rate for 20 minutes or more, at a steady effort, and your watts per heartbeat show up here.</p> : <>
        <div className={'tl-ef-now ' + words.tone}>
          {now && <p className="ef-val"><b>{now.ef.toFixed(2)}</b> W per bpm</p>}
          <p className="tl-words">{words.text}</p>
        </div>
        <EfficiencyChart trend={trend} />
        <p className="help">{left > 0 && <>{left} of {rides.length} {rides.length === 1 ? 'ride isn’t' : 'rides aren’t'} compared. </>}
          Normalized power ÷ average heart rate. Harder rides always score higher, so only steady trainer rides within {HR_BAND} bpm
          of your usual heart rate are compared. One ride says little: heat, sleep and coffee move heart rate too.</p>
      </>}
    </section>
  );
}

function EfficiencyChart({ trend }: { trend: EfTrend }) {
  const { days, band, line } = trend;
  const rides = trend.rides.filter(r => !r.skip), left = trend.rides.length - rides.length;
  const [ref, width] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const [asTable, setTable] = useState(false);
  const table = asTable || !rides.length;              // nothing to compare yet: the rides and why
  const n = days.length, W = Math.max(width, 280), plotW = W - LEFT - RIGHT;
  const s = scale([...rides.map(r => r.ef), ...line.filter(v => v !== null)]);
  const x = (i: number) => LEFT + (i / (n - 1)) * plotW;
  const y = (v: number) => TOP + (1 - (v - s.min) / (s.max - s.min)) * (H - TOP);
  const path = line.map((v, i) => (v === null ? '' : `${i && line[i - 1] !== null ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)).join('');
  const last = line[n - 1];
  const months = days.map((d, i) => [d, i] as const).filter(([d, i]) => i && d.endsWith('-01'));
  const hov = at != null ? rides[at] : null;

  const near = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left, py = e.clientY - box.top;
    let best = 0, bd = Infinity;
    rides.forEach((r, i) => { const d = Math.hypot(x(r.at) - px, (y(r.ef) - py) / 2); if (d < bd) { bd = d; best = i; } });
    setAt(best);
  };
  const key = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    setAt(a => (a === null ? rides.length - 1 : Math.max(0, Math.min(rides.length - 1, a + (e.key === 'ArrowLeft' ? -1 : 1)))));
  };

  return (
    <figure className="load-chart">
      <figcaption>
        <span className="lc-title">Watts per heartbeat, last {Math.round(n / 7)} weeks</span>
        <span className="lc-legend" aria-hidden="true">
          {band && rides.length > 0 && <span><i className="lk ef-dot" />Steady ride, {band[0]}–{band[1]} bpm</span>}
          {last !== null && <span><i className="lk ef" />{EF_WEEKS}-week average</span>}
        </span>
        {rides.length > 0 && <button className="quiet lc-table" aria-pressed={table} onClick={() => setTable(t => !t)}>{table ? 'Show chart' : left ? 'Show all as table' : 'Show as table'}</button>}
      </figcaption>
      {table ? <div className="lc-scroll"><table className="lc-tbl ef-tbl">
          <thead><tr><th scope="col">Day</th><th scope="col">W per bpm</th><th scope="col">NP, W</th><th scope="col">HR, bpm</th><th scope="col">Compared</th></tr></thead>
          <tbody>{[...trend.rides].reverse().map(r => <tr key={r.key}>
            <th scope="row">{fmtDay(r.day, { day: 'numeric', month: 'short' })}</th><td>{r.ef.toFixed(2)}</td><td>{Math.round(r.np)}</td><td>{Math.round(r.hr)}</td>
            <td>{COMPARED(r)}</td></tr>)}</tbody>
        </table></div>
      : <div className="lc-plot ef-plot" ref={ref}>
        {width > 0 && <svg width={W} height={H + AXIS} viewBox={`0 0 ${W} ${H + AXIS}`} role="img" tabIndex={0}
             aria-label={`${rides.length} ${rides.length === 1 ? 'ride' : 'rides'} compared. ${efficiencyWords(trend).text} Arrow keys move through the rides.`}
             onPointerMove={near} onPointerDown={near} onPointerLeave={() => setAt(null)} onKeyDown={key} onBlur={() => setAt(null)}>
          {s.ticks.map(v => <g key={v}>
            <line className="lc-grid" x1={LEFT} x2={LEFT + plotW} y1={y(v)} y2={y(v)} />
            <text className="lc-axis" x={LEFT - 6} y={y(v)} textAnchor="end" dominantBaseline="middle">{v.toFixed(s.nd)}</text></g>)}
          {months.map(([d, i]) => <text key={d} className="lc-axis" x={x(i)} y={H + AXIS - 4} textAnchor="middle">{fmtDay(d, { month: 'short' })}</text>)}
          {rides.map(r => <circle key={r.key} className="ef-pt" cx={x(r.at)} cy={y(r.ef)} r={R} />)}
          <path className="lc-line ef" d={path} />
          {last !== null && <text className="lc-end" x={x(n - 1) + 8} y={y(last)} dominantBaseline="middle"><tspan className="v">{last.toFixed(2)}</tspan> average</text>}
          {hov && <circle className="ef-hov" cx={x(hov.at)} cy={y(hov.ef)} r={R + 3} />}
        </svg>}
        {hov && <div className="lc-tip" role="status" style={{ left: Math.max(0, Math.min(x(hov.at) + 14, W - 170)) }}>
          <b>{fmtDay(hov.day, { weekday: 'short', day: 'numeric', month: 'short' })}</b>
          <span><strong>{hov.ef.toFixed(2)}</strong> W per bpm</span>
          <span>{Math.round(hov.np)} W NP at {Math.round(hov.hr)} bpm</span>
          <span>{Math.round(hov.secs / 60)} min</span>
        </div>}
      </div>}
    </figure>
  );
}
