// Real roads: a GPX route (a track or a route of points with elevation) turned into an elevation
// profile the trainer can follow. The points are resampled every `step` metres along the road and
// the elevation smoothed (GPS and map elevations are noisy: raw they give 30 % "walls" between two
// points), so a grade is the slope of the smoothed road over GRADE_WINDOW metres.
// Where the rider is: the distance ridden since the route started, from a virtual speed worked out
// from the power, the rider's weight and the road's grade (like Zwift: slower uphill, faster down),
// or from the trainer's own speed reading.
import { parseXml } from '../util/xml';
import type { Sample } from '../types/feed';

export interface RouteData {
  name: string;
  step: number;                       // metres between two elevations
  ele: number[];                      // smoothed elevation (m) every `step` metres, from 0
  total: number;                      // length (m); the last elevation is at `total`
}
export interface RouteInfo { total: number; gain: number; loss: number; top: number; low: number; avgGrade: number; maxGrade: number }

const R_EARTH = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;
export function haversine(lat1: number, lon1: number, lat2: number, lon2: number) {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
}

const MAX_POINTS = 5000;              // longer routes are sampled further apart
const SMOOTH_M = 30;                  // the elevation is averaged over ±30 m
export const GRADE_WINDOW = 50;       // a grade is the slope over 50 m of road

/** Read a .gpx file: its track (or route) points, their distance along the road and elevation. */
export function parseGpx(text: string, fileName = 'Route'): RouteData {
  const doc = parseXml(text);
  if (doc.getElementsByTagName('parsererror').length) throw new Error('This file is not a GPX file.');
  let pts = [...doc.getElementsByTagName('trkpt')];
  if (!pts.length) pts = [...doc.getElementsByTagName('rtept')];
  if (!pts.length) throw new Error('This GPX file has no track or route points.');
  const firstText = (tag: string) => {
    for (const parent of ['metadata', 'trk', 'rte']) {
      const p = doc.getElementsByTagName(parent)[0];
      const n = p && [...p.children].find(c => c.localName === tag);
      if (n?.textContent?.trim()) return n.textContent.trim();
    }
    return null;
  };
  const name = firstText('name') ?? (fileName.replace(/\.[^.]+$/, '') || 'Route');
  return routeOfPoints(name, pts.map(p => {
    const e = [...p.children].find(c => c.localName === 'ele');
    return { lat: parseFloat(p.getAttribute('lat') ?? ''), lon: parseFloat(p.getAttribute('lon') ?? ''), ele: e ? parseFloat(e.textContent ?? '') : NaN };
  }));
}

/** The route from its points in order (NaN where a point has no elevation). Also used by
 *  scripts/route-presets.mjs, which builds the famous climbs (presets.json) at `minStep` metres. */
export function routeOfPoints(name: string, pts: { lat: number; lon: number; ele: number }[], minStep = 10): RouteData {
  // distance along the road and elevation (null where the point has none)
  const dist: number[] = [], ele: (number | null)[] = [];
  let prev: [number, number] | null = null, d = 0;
  for (const { lat, lon, ele: v } of pts) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (prev) d += haversine(prev[0], prev[1], lat, lon);
    prev = [lat, lon];
    if (dist.length && d - dist[dist.length - 1] < 0.01) {        // the same place twice: keep one
      if (Number.isFinite(v)) ele[ele.length - 1] = v;
      continue;
    }
    dist.push(d); ele.push(Number.isFinite(v) ? v : null);
  }
  const known = ele.filter(v => v != null).length;
  if (dist.length < 2 || d < 100) throw new Error('This route is too short to ride (less than 100 m).');
  if (known < 2) throw new Error('This GPX file has no elevation, so it has no grades to follow.');
  return resample(name, dist, ele, minStep);
}

// Linear in distance between the points with an elevation; flat before the first and after the last.
function resample(name: string, dist: number[], raw: (number | null)[], minStep: number): RouteData {
  const xs: number[] = [], ys: number[] = [];
  raw.forEach((v, i) => { if (v != null) { xs.push(dist[i]); ys.push(v); } });
  const total = dist[dist.length - 1];
  const step = Math.max(minStep, Math.ceil(total / MAX_POINTS / 10) * 10);
  const n = Math.floor(total / step) + 1;
  const at: number[] = [];
  let j = 0;
  for (let i = 0; i <= n; i++) {
    const x = Math.min(i * step, total);
    while (j < xs.length - 2 && xs[j + 1] < x) j++;
    if (x <= xs[0]) at.push(ys[0]);
    else if (x >= xs[xs.length - 1]) at.push(ys[ys.length - 1]);
    else { const f = (x - xs[j]) / (xs[j + 1] - xs[j] || 1); at.push(ys[j] + f * (ys[j + 1] - ys[j])); }
    if (x === total) break;
  }
  // A straight line fitted over ±SMOOTH_M of road, read at each point: in the middle that is the
  // moving average; near the ends the window slides inwards, so the start and the end keep their
  // height and a steady climb keeps its grade, while the noise is still averaged out.
  const k = Math.max(1, Math.round(SMOOTH_M / step));
  const sm = at.map((_, i) => {
    const lo = Math.max(0, Math.min(i - k, at.length - 1 - 2 * k)), hi = Math.min(at.length - 1, lo + 2 * k);
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    const c = hi - lo + 1;
    for (let q = lo; q <= hi; q++) { sx += q; sy += at[q]; sxx += q * q; sxy += q * at[q]; }
    const den = c * sxx - sx * sx;
    const b = den ? (c * sxy - sx * sy) / den : 0, a = (sy - b * sx) / c;
    return Math.round((a + b * i) * 10) / 10;
  });
  return { name, step, ele: sm, total: Math.round(total * 10) / 10 };
}

/** Elevation (m) at `d` metres along the route. */
export function eleAt(r: RouteData, d: number) {
  const x = Math.min(Math.max(0, d), r.total) / r.step;
  const i = Math.min(Math.floor(x), r.ele.length - 1), f = x - i;
  const a = r.ele[i], b = r.ele[Math.min(i + 1, r.ele.length - 1)];
  const span = i + 1 < r.ele.length - 1 ? 1 : (r.total - i * r.step) / r.step || 1;   // the last piece may be shorter
  return a + (b - a) * Math.min(1, f / span);
}

/** Grade (%) from `a` to `b` metres. */
export const gradeBetween = (r: RouteData, a: number, b: number) => {
  a = Math.max(0, a); b = Math.min(r.total, b);
  return b - a < 1 ? 0 : ((eleAt(r, b) - eleAt(r, a)) / (b - a)) * 100;
};

/** The road's grade (%) at `d` metres: its slope over GRADE_WINDOW metres around it. */
export function gradeAt(r: RouteData, d: number) {
  const h = GRADE_WINDOW / 2;
  let a = d - h, b = d + h;
  if (a < 0) { b -= a; a = 0; }
  if (b > r.total) { a = Math.max(0, a - (b - r.total)); b = r.total; }
  return gradeBetween(r, a, b);
}

export function routeInfo(r: RouteData): RouteInfo {
  let gain = 0, loss = 0, top = -Infinity, low = Infinity, maxGrade = 0;
  r.ele.forEach((e, i) => {
    top = Math.max(top, e); low = Math.min(low, e);
    if (i) { const dz = e - r.ele[i - 1]; if (dz > 0) gain += dz; else loss -= dz; }
  });
  for (let d = 0; d < r.total; d += GRADE_WINDOW / 2) maxGrade = Math.max(maxGrade, gradeAt(r, d));
  return { total: r.total, gain, loss, top, low, avgGrade: gradeBetween(r, 0, r.total), maxGrade };
}

/** The route cut into pieces of `size` metres, each with its grade (the profile's colours, the table). */
export interface Piece { d0: number; d1: number; e0: number; e1: number; grade: number; maxGrade: number }
export function pieces(r: RouteData, size: number): Piece[] {
  const out: Piece[] = [];
  for (let d0 = 0; d0 < r.total - 0.5; d0 += size) {
    const d1 = Math.min(r.total, d0 + size);
    let mx = -Infinity;
    for (let d = d0; d <= d1; d += GRADE_WINDOW / 2) mx = Math.max(mx, gradeAt(r, Math.min(d, d1)));
    out.push({ d0, d1, e0: eleAt(r, d0), e1: eleAt(r, d1), grade: gradeBetween(r, d0, d1), maxGrade: mx });
  }
  return out;
}
/** A piece size that gives the profile about 40–120 coloured pieces. */
export const pieceSize = (total: number) => (total <= 4000 ? 100 : total <= 12000 ? 200 : total <= 30000 ? 500 : total <= 80000 ? 1000 : 2000);

// ------------------------------------------------------------------ where the rider is
export type SpeedFrom = 'virtual' | 'trainer';
const G = 9.81, RHO = 1.225, CDA = 0.32, CRR = 0.004, BIKE_KG = 9, DRIVETRAIN = 0.97;
const SUB = 4;                                          // steps per second when integrating

/** The road speed (m/s) after one second at `power` watts, from `v`, on a `grade` % road.
 *  Force form, so gravity rolls the bike off downhill from a stop; the pedalling force is capped
 *  below 1 m/s (P / v grows without bound at a standstill). */
export function virtualStep(v: number, power: number, grade: number, kg: number) {
  const m = kg + BIKE_KG, th = Math.atan(grade / 100), dt = 1 / SUB;
  const road = m * G * (CRR * Math.cos(th) + Math.sin(th));
  for (let s = 0; s < SUB; s++) {
    const f = (Math.max(0, power) * DRIVETRAIN) / Math.max(v, 1) - road - 0.5 * RHO * CDA * v * v;
    v = Math.max(0, v + (f / m) * dt);
  }
  return v;
}

export interface RouteAt {
  d: number;                // metres ridden along the route
  v: number;                // speed now (m/s)
  grade: number;            // the road's grade here (%)
  ele: number;              // elevation here (m)
  done: boolean;            // reached the end
  secs: number;             // seconds ridden on the route
}

const END_M = 0.5;           // this close to the end is the end

/** Where the rider is after the samples from `from` on. onStep: each second's metres, from and to. */
export function routeProgress(r: RouteData, hist: Sample[], from: number, kg: number, speed: SpeedFrom,
                              onStep?: (d0: number, d1: number, secs: number) => void): RouteAt {
  let d = 0, v = 0, secs = 0;
  for (let i = Math.max(0, from); i < hist.length && d < r.total - END_M; i++) {
    const s = hist[i], d0 = d;
    if (speed === 'virtual') { v = virtualStep(v, s.power_w || 0, gradeAt(r, d), kg); d += v; }
    else {
      const prev = i > from && i > 0 ? hist[i - 1] : null;
      const dd = prev ? s.distance_m - prev.distance_m : 0;
      d += dd > 0 && dd < 50 ? dd : 0; v = (s.speed_kmh || 0) / 3.6;
    }
    secs++;
    onStep?.(d0, d, secs);
  }
  const done = d >= r.total - END_M;
  if (done) d = r.total;
  return { d, v: done ? 0 : v, grade: done ? 0 : gradeAt(r, d), ele: eleAt(r, d), done, secs };
}

export const fmtKm = (m: number) => (m < 10000 ? (m / 1000).toFixed(2) : (m / 1000).toFixed(1));
export const fmtPct = (g: number) => `${g < -0.05 ? '−' : ''}${Math.abs(g).toFixed(1)}`;
