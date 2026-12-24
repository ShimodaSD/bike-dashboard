// The engine against the Mac logger's old Python code, which it replaced: the same packets give the same
// numbers, the same commands the same bytes, the same rides the same .FIT. test/fixtures/logger-golden.json was
// made with that code (decoders.py, trainer_control.py, fec.py, fit_file.py; last in commit 1535c30).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildFit } from '../../src/engine/fit';
import { CadenceCalc, cmdSimulation, cmdTargetPower, decodeCsc, decodeCyclingPower, decodeFec, decodeHr, decodeIndoorBikeData,
  fecTargetPower, fecTrack, fecWind, type Reading } from '../../src/engine/packets';
import golden from '../fixtures/logger-golden.json';
import type { Sample } from '../../src/types/feed';

const hex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
const bytes = (h: string) => new Uint8Array(h.match(/../g)!.map(x => parseInt(x, 16)));
type Packets = [string, Reading | null][];
// null: the old decoder refused the packet (cut short), so this one has to as well
const same = (packets: unknown, decode: (b: Uint8Array) => Reading) => {
  for (const [h, want] of packets as Packets) {
    if (want === null) expect(() => decode(bytes(h)), h).toThrow();
    else expect(decode(bytes(h)), h).toEqual(want);
  }
};

let tz: string | undefined;
beforeAll(() => { tz = process.env.TZ; process.env.TZ = 'UTC'; });
afterAll(() => { process.env.TZ = tz; });

describe('same as the old logger', () => {
  it('riding data packets', () => {
    same(golden.bikeData, decodeIndoorBikeData);
    same(golden.heartRate, decodeHr);
    const cps = new CadenceCalc(1024, 65536), csc = new CadenceCalc(1024, 65536);
    same(golden.cyclingPower, b => decodeCyclingPower(b, cps));
    same(golden.csc, b => decodeCsc(b, csc));
    same(golden.fecData, decodeFec);
  });

  it('commands to the trainer', () => {
    for (const [g, crr, cw, want] of golden.simulation as [number, number, number, string][]) expect(hex(cmdSimulation(g, crr, cw))).toBe(want);
    for (const [w, ftms, fec] of golden.targetPower as [number, string, string][]) {
      expect(hex(cmdTargetPower(w))).toBe(ftms);
      expect(hex(fecTargetPower(w))).toBe(fec);
    }
    for (const [g, crr, cw, track, wind] of golden.fec as [number, number, number, string, string][]) {
      expect(hex(fecTrack(g, crr))).toBe(track);
      expect(hex(fecWind(cw))).toBe(wind);
    }
  });

  it.each(golden.fits)('.FIT: $name', f => {
    expect(hex(buildFit(f.history as Sample[], f.laps, f.kg))).toBe(f.hex);
  });
});
