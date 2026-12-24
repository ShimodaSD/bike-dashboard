// The .FIT (engine/fit.ts), byte for byte as the Mac logger's old Python writer made it.
// test/fixtures/logger-fit.json was made with that code (TZ=UTC); more rides in engine-golden.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildFit, fitFromCsv, fitName } from '../../src/engine/fit';
import { parseFit } from '../../src/import/ridefile';
import fixture from '../fixtures/logger-fit.json';
import type { Sample } from '../../src/types/feed';

const hex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
let tz: string | undefined;
beforeAll(() => { tz = process.env.TZ; process.env.TZ = 'UTC'; });
afterAll(() => { process.env.TZ = tz; });

describe('web .FIT', () => {
  it('writes the same bytes as the logger for the same ride', () => {
    const b = buildFit(fixture.history as Sample[], fixture.laps, fixture.kg);
    expect(hex(b)).toBe(fixture.hex);
  });

  it('reads back with the dashboard’s own .fit reader', () => {
    const b = buildFit(fixture.history as Sample[], fixture.laps, fixture.kg);
    const pts = parseFit(b.slice().buffer);
    expect(pts).toHaveLength(fixture.history.length);
    expect(pts[30].power).toBe(fixture.history[30].power_w);
  });

  it('refuses an empty ride', () => {
    expect(() => buildFit([], [0])).toThrow();
  });

  it('makes the same file again from the ride’s CSV in rides/', () => {
    const laps = fixture.laps as number[];
    const cols = ['t', 'timestamp_utc', 'lap', 'power_w', 'cadence_rpm', 'speed_kmh', 'heart_rate_bpm', 'distance_m', 'energy_kj', 'grade_pct'] as const;
    const rows = (fixture.history as Sample[]).map((s, i) =>
      [...cols.map(c => (c === 'lap' ? laps.filter(l => l <= i).length : s[c]) ?? ''), fixture.kg, 230].join(','));
    const { bytes, name } = fitFromCsv([[...cols, 'weight_kg', 'ftp_w'].join(','), ...rows].join('\r\n') + '\r\n');
    expect(hex(bytes)).toBe(fixture.hex);
    expect(name).toMatch(/^ride_\d{8}_\d{6}\.fit$/);
  });

  it('names the file ride_date_time.fit', () => {
    expect(fitName(new Date(2026, 11, 6, 7, 5, 9))).toBe('ride_20261206_070509.fit');
  });
});
