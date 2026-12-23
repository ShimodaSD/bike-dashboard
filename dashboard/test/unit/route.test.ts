// Routes: a GPX file read into an elevation profile, its grades, and where the rider is (route/route.ts).
import { describe, expect, it } from 'vitest';
import { eleAt, gradeAt, gradeBetween, parseGpx, pieces, routeInfo, routeProgress, virtualStep } from '../../src/route/route';
import { gpx } from '../fixtures/gpx';
import { ride } from '../fixtures/ride';

describe('reading a GPX file', () => {
  it('a steady 6 % climb: length, elevation, grade and name', () => {
    const r = parseGpx(gpx(2000, d => 100 + d * 0.06, { name: 'Steady' }), 'x.gpx');
    expect(r.name).toBe('Steady');
    expect(r.total).toBeCloseTo(2000, -1);
    expect(r.step).toBe(10);
    expect(eleAt(r, 1000)).toBeCloseTo(160, 0);
    expect(gradeAt(r, 1000)).toBeCloseTo(6, 1);
    const info = routeInfo(r);
    expect(info.gain).toBeCloseTo(120, -1);
    expect(info.loss).toBeLessThan(1);
    expect(info.avgGrade).toBeCloseTo(6, 0);
    expect(info.top).toBeCloseTo(220, -1);
  });

  it('reads route points (<rte>) too, and names the route after the file when it has no name', () => {
    const r = parseGpx(gpx(500, d => d * 0.03, { tag: 'rtept', name: '' }), 'Sa Calobra.gpx');
    expect(r.name).toBe('Sa Calobra');
    expect(gradeAt(r, 250)).toBeCloseTo(3, 0);
  });

  it('smooths GPS noise: a zig-zag of ±3 m every point is not a 60 % wall', () => {
    const r = parseGpx(gpx(1000, d => 50 + (Math.round(d / 10) % 2 ? 3 : -3)));
    expect(Math.abs(gradeAt(r, 500))).toBeLessThan(2);
    expect(routeInfo(r).maxGrade).toBeLessThan(3);
  });

  it('fills in points without an elevation, and long routes are sampled further apart', () => {
    const text = gpx(1000, d => d * 0.05).replace(/<ele>[^<]*<\/ele>/g, (m, i: number) => (i % 3 ? '' : m));
    expect(gradeAt(parseGpx(text), 500)).toBeCloseTo(5, 0);
    const long = parseGpx(gpx(80000, d => d * 0.01, { gap: 100 }));
    expect(long.step).toBeGreaterThan(10);
    expect(long.ele.length).toBeLessThanOrEqual(5002);
  });

  it('says what is wrong with a file it cannot use', () => {
    expect(() => parseGpx('not xml <')).toThrow('not a GPX file');
    expect(() => parseGpx('<gpx></gpx>')).toThrow('no track or route points');
    expect(() => parseGpx(gpx(1000, null))).toThrow('no elevation');
    expect(() => parseGpx(gpx(50, d => d))).toThrow('too short');
  });
});

describe('grades along the road', () => {
  const r = parseGpx(gpx(3000, d => (d < 1000 ? 0 : d < 2000 ? (d - 1000) * 0.1 : 100 - (d - 2000) * 0.05)));
  it('flat, then 10 %, then −5 %', () => {
    expect(gradeAt(r, 500)).toBeCloseTo(0, 1);
    expect(gradeAt(r, 1500)).toBeCloseTo(10, 0);
    expect(gradeAt(r, 2500)).toBeCloseTo(-5, 0);
    expect(gradeBetween(r, 1000, 2000)).toBeCloseTo(10, 0);
  });
  it('pieces carry their average and steepest grade', () => {
    const p = pieces(r, 1000);
    expect(p).toHaveLength(3);
    expect(p[1].grade).toBeCloseTo(10, 0);
    expect(p[1].maxGrade).toBeGreaterThan(9);
    expect(p[2].e1).toBeCloseTo(50, -1);
  });
});

describe('where the rider is', () => {
  it('virtual speed: about 36 km/h on the flat at 250 W, slower up a 8 % climb, faster down', () => {
    let flat = 0, up = 0, down = 0;
    for (let i = 0; i < 120; i++) { flat = virtualStep(flat, 250, 0, 75); up = virtualStep(up, 250, 8, 75); down = virtualStep(down, 0, -6, 75); }
    expect(flat * 3.6).toBeGreaterThan(33); expect(flat * 3.6).toBeLessThan(41);
    expect(up * 3.6).toBeGreaterThan(9); expect(up * 3.6).toBeLessThan(14);
    expect(down * 3.6).toBeGreaterThan(40);
  });

  it('no power on the flat: the bike stops', () => {
    let v = 10;
    for (let i = 0; i < 300; i++) v = virtualStep(v, 0, 0, 75);
    expect(v).toBe(0);
  });

  it('moves along the route from where it started, and stops at its end', () => {
    const r = parseGpx(gpx(1000, d => d * 0.04));
    const hist = ride(Array(600).fill(250));
    const a = routeProgress(r, hist.slice(0, 60), 0, 75, 'virtual');
    expect(a.d).toBeGreaterThan(100); expect(a.secs).toBe(60);
    expect(a.grade).toBeCloseTo(4, 0);
    expect(routeProgress(r, hist.slice(0, 60), 30, 75, 'virtual').d).toBeLessThan(a.d);
    const end = routeProgress(r, hist, 0, 75, 'virtual');
    expect(end.done).toBe(true); expect(end.d).toBeCloseTo(r.total, 1); expect(end.grade).toBe(0);
  });

  it('the trainer’s speed: the distance it counts, whatever the grade', () => {
    const r = parseGpx(gpx(5000, d => d * 0.08));
    const a = routeProgress(r, ride(Array(121).fill(250)), 0, 75, 'trainer');   // 30 km/h
    expect(a.d).toBeCloseTo(1000, -1);
  });
});
