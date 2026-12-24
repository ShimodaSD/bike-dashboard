// One uPlot chart of the ride timeline. Everything React passes in lands in `meta` (a plain
// object the chart keeps), and the draw hooks read it when uPlot paints: lap markers, the FTP
// line and the planned workout go under the series, the "waiting" message over it.
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import { fmtT, cssVar, zoneOf, ZONES } from '../util/ride';
import type { Sample, SeriesKey } from '../types/feed';
import type { PlanPoint } from '../types/workout';

// One chart: which series, its colour token, y-axis rules and height.
export interface ChartDef {
  key: SeriesKey;
  color: string;                                      // CSS custom property, e.g. '--power'
  fill?: boolean;
  min?: number;                                       // y-axis floor (default 0)
  autoMin?: boolean;                                  // y floor follows the data (heart rate)
  floorMax: number;                                   // y-axis top is at least this
  ftpRef?: boolean;                                   // draw the FTP line
  title: string;
  name: string;
  unit: string;
  h: number;                                          // px
  xaxis?: boolean;                                    // time labels under this chart
  ticks?: number;                                     // y-axis labels to aim for (default 4)
}

// What React hands the chart; the draw hooks read it when uPlot paints.
export interface PlotMeta {
  c: ChartDef;
  laps: number[];
  plan: PlanPoint[];
  ftp: number;
  x0: number;
  x1: number;
  full: [number, number];                             // the range without a zoom
  ymin: number;
  ymax: number;
  step: number;
  tol: (v: number) => number;                         // on-target band half-width
  zoomable?: boolean;
  zoomed?: boolean;
  empty?: string | null;                              // message over an empty chart
}

export interface PlotHandlers {
  hover(t: number | null, over?: HTMLDivElement, left?: number, top?: number): void;
  zoom(range: [number, number] | null): void;         // null: the whole ride
}

interface Tokens { grid: string; muted: string; sec: string; surf: string; col: string; zones: string[] }

const FONT = '12px system-ui, sans-serif';
const MIN_SPAN = 30;                                  // seconds: the closest zoom

// Gestures ask for any range; it is kept inside the ride and no closer than MIN_SPAN.
// Null (the whole ride) when it is as wide as the ride.
export function clampZoom(lo: number, hi: number, [a, b]: [number, number]): [number, number] | null {
  const w = Math.max(MIN_SPAN, hi - lo);
  if (w >= b - a) return null;
  const s = Math.min(Math.max(a, lo), b - w);
  return [s, s + w];
}

export function niceStep(range: number, n: number) {
  const raw = range / n, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

// Ride columns for uPlot, built once and appended to as the ride grows: the history is one
// array that grows in place, so a full rebuild only happens when it is replaced or cleared.
export type Columns = { n: number; last: Sample | null; t: number[] } & Record<SeriesKey, (number | null)[]>;
const cache = new WeakMap<Sample[], Columns>();
export const KEYS: SeriesKey[] = ['power_w', 'cadence_rpm', 'heart_rate_bpm', 'speed_kmh'];
export function columns(hist: Sample[]): Columns {
  let c = cache.get(hist);
  if (!c || c.n > hist.length || (c.n && hist[c.n - 1] !== c.last)) {
    c = { n: 0, last: null, t: [], power_w: [], cadence_rpm: [], heart_rate_bpm: [], speed_kmh: [] };
    cache.set(hist, c);
  }
  for (let i = c.n; i < hist.length; i++) {
    const s = hist[i];
    c.t.push(i);
    for (const k of KEYS) c[k].push(s[k] ?? null);
  }
  c.n = hist.length; c.last = hist[c.n - 1] || null;
  return c;
}

// Under the series: lap markers, FTP line, workout target band and line.
function drawUnder(u: uPlot, meta: PlotMeta, tok: Tokens) {
  const { ctx: g, bbox: b } = u, pr = uPlot.pxRatio;
  const X = (v: number) => u.valToPos(v, 'x', true), Y = (v: number) => u.valToPos(v, 'y', true);
  const { x0, x1, ymin, c } = meta;
  g.save();
  g.beginPath(); g.rect(b.left, b.top, b.width, b.height); g.clip();
  g.lineWidth = pr;
  g.strokeStyle = tok.muted; g.setLineDash([2 * pr, 4 * pr]);
  for (const l of meta.laps.slice(1)) {
    if (l < x0 || l > x1) continue;
    const x = Math.round(X(l)) + 0.5;
    g.beginPath(); g.moveTo(x, b.top); g.lineTo(x, b.top + b.height); g.stroke();
  }
  if (c.ftpRef) {
    const y = Math.round(Y(meta.ftp)) + 0.5;
    g.strokeStyle = tok.sec; g.setLineDash([6 * pr, 5 * pr]);
    g.beginPath(); g.moveTo(b.left, y); g.lineTo(b.left + b.width, y); g.stroke();
    g.setLineDash([]);
    g.font = `${12 * pr}px system-ui, sans-serif`; g.fillStyle = tok.sec;
    g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillText('FTP ' + meta.ftp, b.left + 4 * pr, y - 3 * pr);
  }
  g.setLineDash([]);
  const cl = (t: number) => Math.min(Math.max(t, x0), x1);
  for (const p of meta.plan) {
    if (p.t1 <= x0 || p.t0 > x1) continue;
    const at = (t: number) => p.a + (p.b - p.a) * ((t - p.t0) / Math.max(1, p.t1 - p.t0));
    const ta = cl(p.t0), tb = cl(p.t1), va = at(ta), vb = at(tb), tol = meta.tol;
    g.beginPath();
    g.moveTo(X(ta), Y(va + tol(va))); g.lineTo(X(tb), Y(vb + tol(vb)));
    g.lineTo(X(tb), Y(Math.max(ymin, vb - tol(vb)))); g.lineTo(X(ta), Y(Math.max(ymin, va - tol(va)))); g.closePath();
    // power targets in the colour of their zone (the step's middle), so the plan reads like the zone bar
    const col = c.ftpRef ? tok.zones[zoneOf((p.a + p.b) / 2, meta.ftp)] || tok.sec : tok.sec;
    g.fillStyle = col + (c.ftpRef ? '38' : '1f'); g.fill();
    g.beginPath(); g.moveTo(X(ta), Y(va)); g.lineTo(X(tb), Y(vb));
    // dashed, so a target in the power line's own zone (Z2 blue) still reads as the plan
    g.strokeStyle = col; g.lineWidth = 2 * pr; if (c.ftpRef) g.setLineDash([7 * pr, 4 * pr]);
    g.stroke(); g.setLineDash([]); g.lineWidth = pr;
  }
  g.restore();
}

function drawEmpty(u: uPlot, meta: PlotMeta, tok: Tokens) {
  if (!meta.empty) return;
  const { ctx: g, bbox: b } = u, pr = uPlot.pxRatio;
  g.save();
  g.font = `${12 * pr}px system-ui, sans-serif`; g.fillStyle = tok.muted;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(meta.empty, b.left + b.width / 2, b.top + b.height / 2);
  g.restore();
}

// x ticks: a round step that gives as many labels as fit (at most 7)
function xSplits(u: uPlot, i: number, min: number, max: number) {
  const fit = Math.max(3, Math.min(7, Math.floor(u.bbox.width / uPlot.pxRatio / 64)));   // ~64 px per label
  const span = max - min, xs = [60, 120, 300, 600, 900, 1200, 1800, 3600, 7200].find(s => span / s <= fit) || 7200;
  const out: number[] = [];
  // the last label stays clear of the right edge, where it would be cut off
  for (let t = Math.ceil(Math.max(0, min) / xs) * xs; t <= max - span * 0.04; t += xs) out.push(t);
  return out;
}

// Pinch (two fingers) and trackpad gestures: zoom and pan the whole-ride view.
// One finger keeps scrolling the page.
function bindGestures(u: uPlot, meta: PlotMeta, on: PlotHandlers) {
  const over = u.over;
  const zoomTo = (lo: number, hi: number) => on.zoom(clampZoom(lo, hi, meta.full));
  const span = () => [meta.x0, meta.x1];
  const valAt = (clientX: number) => {
    const r = over.getBoundingClientRect(), [a, b] = span();
    return [a + ((clientX - r.left) / r.width) * (b - a), (clientX - r.left) / r.width];
  };
  over.addEventListener('wheel', e => {
    if (!meta.zoomable) return;
    const [a, b] = span();
    if (e.ctrlKey) {                                   // trackpad pinch, or ctrl + wheel
      e.preventDefault();
      const [v, f] = valAt(e.clientX), w = (b - a) * Math.exp(e.deltaY * 0.01);
      zoomTo(v - f * w, v - f * w + w);
    } else if (meta.zoomed && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {   // sideways swipe pans
      e.preventDefault();
      const d = (e.deltaX / over.clientWidth) * (b - a);
      zoomTo(a + d, b + d);
    }
  }, { passive: false });

  let pinch: { v: number; f: number; d: number; w: number } | null = null;
  const mid = (t: TouchList) => [(t[0].clientX + t[1].clientX) / 2, Math.abs(t[0].clientX - t[1].clientX) || 1];
  over.addEventListener('touchstart', e => {
    if (!meta.zoomable || e.touches.length !== 2) { pinch = null; return; }
    const [cx, d] = mid(e.touches), [v, f] = valAt(cx);
    pinch = { v, f, d, w: meta.x1 - meta.x0 };
  }, { passive: true });
  over.addEventListener('touchmove', e => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const [cx, d] = mid(e.touches), r = over.getBoundingClientRect();
    const w = pinch.w * (pinch.d / d), f = (cx - r.left) / r.width;
    zoomTo(pinch.v - f * w, pinch.v - f * w + w);
  }, { passive: false });
  over.addEventListener('touchend', e => { if (e.touches.length < 2) pinch = null; }, { passive: true });
  over.addEventListener('mouseleave', () => on.hover(null));
}

// `on`: { hover(t, over, left, top) | hover(null), zoom([lo, hi] | null) }
export function createPlot(node: HTMLDivElement, c: ChartDef, meta: PlotMeta, on: PlotHandlers): uPlot {
  const tok: Tokens = { grid: cssVar('--grid'), muted: cssVar('--text-muted'), sec: cssVar('--text-secondary'),
                surf: cssVar('--surface-1'), col: cssVar(c.color), zones: ZONES.map((_, i) => cssVar(`--z${i + 1}`)) };
  const opts: uPlot.Options = {
    width: node.clientWidth || 300, height: c.h,
    padding: [8, 10, c.xaxis ? 0 : 6, 0],
    legend: { show: false },
    scales: {
      x: { time: false, auto: false, range: (u, a, b) => [a, b] },
      y: { auto: false, range: (u, a, b) => [a, b] },
    },
    series: [
      {},
      { stroke: tok.col, width: 2, fill: c.fill ? tok.col + '2e' : undefined, points: { show: false }, spanGaps: false },
    ],
    axes: [
      { show: !!c.xaxis, stroke: tok.muted, font: FONT, size: 22, gap: 6, grid: { show: false },
        ticks: { show: false }, splits: xSplits, values: (u, v) => v.map(fmtT) },
      { stroke: tok.muted, font: FONT, size: 40, gap: 6, ticks: { show: false },
        grid: { stroke: tok.grid, width: 1 },
        splits: () => { const out: number[] = []; for (let v = meta.ymin; v <= meta.ymax + 1e-9; v += meta.step) out.push(v); return out; },
        values: (u, v) => v.map(Math.round) },
    ],
    cursor: {
      sync: { key: 'ride' },
      y: false,
      points: { size: 9, width: 2, fill: tok.col, stroke: tok.surf },
      drag: { x: true, y: false, setScale: false, dist: 8 },
      bind: { dblclick: () => () => { on.zoom(null); return null; } },
    },
    hooks: {
      drawAxes: [u => drawUnder(u, meta, tok)],
      draw: [u => drawEmpty(u, meta, tok)],
      setCursor: [u => {
        if (!u.cursor.event) return;                  // only the chart under the pointer drives the tip
        const l = u.cursor.left;
        if (l == null || l < 0) return on.hover(null);
        const t = Math.round(u.posToVal(l, 'x'));
        if (t < 0 || t >= u.data[0].length) return on.hover(null);
        on.hover(t, u.over, l, u.cursor.top);
      }],
      setSelect: [u => {
        const s = u.select;
        if (s.width < 8) return;
        if (meta.zoomable) on.zoom(clampZoom(u.posToVal(s.left, 'x'), u.posToVal(s.left + s.width, 'x'), meta.full));
        u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
      }],
    },
  };
  const u = new uPlot(opts, [[], []], node);
  bindGestures(u, meta, on);
  return u;
}

export { MIN_SPAN };
