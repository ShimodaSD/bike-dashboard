// The website build's .FIT (web/fit.ts) against the logger's own writer: same ride, same bytes.
// test/fixtures/logger-fit.json was made with build_fit() in logger/thinkrider_logger.py (TZ=UTC).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildFit, fitName } from '../../src/web/fit';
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

  it('names the file like the logger', () => {
    expect(fitName(new Date(2026, 11, 6, 7, 5, 9))).toBe('ride_20261206_070509.fit');
  });
});
