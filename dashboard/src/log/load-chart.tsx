// Fitness and fatigue over the last days (two lines, one axis), and form under them as a strip of
// bars around 0 (its own axis: a different range). Plain SVG: 90 points don't need uPlot, and it
// only redraws when the log or the width changes. A crosshair and one tooltip for every series;
// "Show as table" gives the same numbers without hovering.
import { useCallback, useRef, useState, type PointerEvent, type KeyboardEvent } from 'react';
import type { Day } from './load';

const H_TOP = 170, H_FORM = 64, GAP = 18, AXIS = 20, LEFT = 34, RIGHT = 92;
const fmtDay = (day: string, o: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, o);
const r0 = (v: number) => Math.round(v);
const signed = (v: number) => (r0(v) > 0 ? `+${r0(v)}` : r0(v) < 0 ? `−${Math.abs(r0(v))}` : '0');

function niceMax(v: number) {
  const step = v <= 20 ? 5 : v <= 60 ? 10 : v <= 150 ? 25 : 50;
  return { max: Math.max(step * 2, Math.ceil(v / step) * step), step };
}

// The container's width, kept up to date (a ref callback, so it follows the node).
function useWidth(): [(n: HTMLDivElement | null) => void, number] {
  const [w, setW] = useState(0);
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((n: HTMLDivElement | null) => {
    ro.current?.disconnect();
    if (!n) return;
    setW(n.clientWidth);
    if (typeof ResizeObserver !== 'undefined') {
      ro.current = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
      ro.current.observe(n);
    }
  }, []);
  return [ref, w];
}

export function LoadChart({ days }: { days: Day[] }) {
  const [ref, width] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const n = days.length;
  const W = Math.max(width, 280), plotW = W - LEFT - RIGHT;
  const x = (i: number) => LEFT + (n > 1 ? (i / (n - 1)) * plotW : plotW / 2);
  const top = niceMax(Math.max(10, ...days.map(d => Math.max(d.fitness, d.fatigue))));
  const y = (v: number) => 8 + (1 - v / top.max) * (H_TOP - 8);
  const fMax = Math.max(10, Math.ceil(Math.max(...days.map(d => Math.abs(d.form))) / 10) * 10);
  const f0 = H_TOP + GAP + H_FORM / 2;
  const fy = (v: number) => f0 - (v / fMax) * (H_FORM / 2);
  const H = H_TOP + GAP + H_FORM + AXIS;
  const path = (k: 'fitness' | 'fatigue') => days.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d[k]).toFixed(1)}`).join('');
  const last = days[n - 1];
  // end labels: kept 16 px apart so close values don't overlap
  let yFit = y(last?.fitness ?? 0), yFat = y(last?.fatigue ?? 0);
  if (Math.abs(yFit - yFat) < 16) { const m = (yFit + yFat) / 2, s = yFit <= yFat ? -8 : 8; yFit = m + s; yFat = m - s; }
  const months = days.map((d, i) => [d.day, i] as const).filter(([d], i) => i && d.endsWith('-01'));
  const barW = Math.max(1, plotW / Math.max(1, n) - 2);

  const move = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    setAt(Math.max(0, Math.min(n - 1, Math.round(((px - LEFT) / plotW) * (n - 1)))));
  };
  const key = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    setAt(a => Math.max(0, Math.min(n - 1, (a ?? n - 1) + (e.key === 'ArrowLeft' ? -1 : 1))));
  };
  const hov = at != null ? days[at] : null;

  return (
    <figure className="load-chart">
      <figcaption>
        <span className="lc-title">Fitness, fatigue and form, last {n} days</span>
        <span className="lc-legend" aria-hidden="true">
          <span><i className="lk fit" />Fitness</span><span><i className="lk fat" />Fatigue</span><span><i className="lk form" />Form</span>
        </span>
        <button className="quiet lc-table" aria-pressed={table} onClick={() => setTable(t => !t)}>{table ? 'Show chart' : 'Show as table'}</button>
      </figcaption>
      {table ? <div className="lc-scroll"><table className="lc-tbl">
          <thead><tr><th>Day</th><th>Load</th><th>Fitness</th><th>Fatigue</th><th>Form</th></tr></thead>
          <tbody>{[...days].reverse().map(d => <tr key={d.day}>
            <td>{fmtDay(d.day, { weekday: 'short', day: 'numeric', month: 'short' })}</td>
            <td>{d.tss ? r0(d.tss) : '–'}</td><td>{r0(d.fitness)}</td><td>{r0(d.fatigue)}</td><td>{signed(d.form)}</td></tr>)}</tbody>
        </table></div>
      : <div className="lc-plot" ref={ref}>
        {width > 0 && <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" tabIndex={0}
             aria-label={last ? `Today: fitness ${r0(last.fitness)}, fatigue ${r0(last.fatigue)}, form ${signed(last.form)}. Arrow keys move through the days.` : 'No rides yet'}
             onPointerMove={move} onPointerLeave={() => setAt(null)} onKeyDown={key} onBlur={() => setAt(null)}>
          {[0, 1, 2, 3, 4].map(k => k * top.step).filter(v => v <= top.max).map(v => <g key={v}>
            <line className="lc-grid" x1={LEFT} x2={LEFT + plotW} y1={y(v)} y2={y(v)} />
            <text className="lc-axis" x={LEFT - 6} y={y(v)} textAnchor="end" dominantBaseline="middle">{v}</text></g>)}
          {months.map(([d, i]) => <g key={d}>
            <line className="lc-month" x1={x(i)} x2={x(i)} y1={8} y2={H - AXIS} />
            <text className="lc-axis" x={x(i)} y={H - 5} textAnchor="middle">{fmtDay(d, { month: 'short' })}</text></g>)}
          <path className="lc-line fat" d={path('fatigue')} />
          <path className="lc-line fit" d={path('fitness')} />
          {last && <>
            <text className="lc-end" x={x(n - 1) + 8} y={yFit} dominantBaseline="middle"><tspan className="v">{r0(last.fitness)}</tspan> Fitness</text>
            <text className="lc-end" x={x(n - 1) + 8} y={yFat} dominantBaseline="middle"><tspan className="v">{r0(last.fatigue)}</tspan> Fatigue</text>
          </>}
          <line className="lc-zero" x1={LEFT} x2={LEFT + plotW} y1={f0} y2={f0} />
          <text className="lc-axis" x={LEFT - 6} y={fy(fMax)} textAnchor="end" dominantBaseline="hanging">+{fMax}</text>
          <text className="lc-axis" x={LEFT - 6} y={fy(-fMax)} textAnchor="end" dominantBaseline="auto">−{fMax}</text>
          {days.map((d, i) => Math.abs(d.form) >= 0.5 && <rect key={d.day} className={'lc-bar ' + (d.form > 0 ? 'pos' : 'neg')}
            x={x(i) - barW / 2} width={barW} y={Math.min(fy(d.form), f0)} height={Math.max(1, Math.abs(fy(d.form) - f0))} rx={Math.min(2, barW / 2)} />)}
          {last && <text className="lc-end" x={x(n - 1) + 8} y={f0} dominantBaseline="middle"><tspan className="v">{signed(last.form)}</tspan> Form</text>}
          {hov && <line className="lc-cross" x1={x(at!)} x2={x(at!)} y1={8} y2={H - AXIS} />}
          {hov && <>
            <circle className="lc-dot fat" cx={x(at!)} cy={y(hov.fatigue)} r={4} />
            <circle className="lc-dot fit" cx={x(at!)} cy={y(hov.fitness)} r={4} />
          </>}
        </svg>}
        {hov && <div className="lc-tip" role="status" style={{ left: Math.min(x(at!) + 12, W - 170) }}>
          <b>{fmtDay(hov.day, { weekday: 'short', day: 'numeric', month: 'short' })}</b>
          <span><i className="lk fit" /><strong>{r0(hov.fitness)}</strong> Fitness</span>
          <span><i className="lk fat" /><strong>{r0(hov.fatigue)}</strong> Fatigue</span>
          <span><i className="lk form" /><strong>{signed(hov.form)}</strong> Form</span>
          <span className="lc-load">{hov.tss ? `Rode: load ${r0(hov.tss)}` : 'Rest day'}</span>
        </div>}
      </div>}
    </figure>
  );
}
