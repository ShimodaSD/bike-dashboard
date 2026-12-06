// Bluetooth packets of the website build (web/packets.ts), checked against the logger's byte layouts.
import { describe, expect, it } from 'vitest';
import { CadenceCalc, cmdSimulation, cmdTargetPower, decodeCsc, decodeCyclingPower, decodeFec, decodeHr, decodeIndoorBikeData,
  fecFrame, fecTargetPower, fecTrack, fecUnframe, fecWind, parseFeatures, parseResponse } from '../../src/web/packets';

const u8 = (...b: number[]) => new Uint8Array(b);
const hex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

describe('trainer data', () => {
  it('reads FTMS Indoor Bike Data: speed, cadence, power, heart rate', () => {
    // flags 0x0244: speed present, cadence, power, heart rate
    const r = decodeIndoorBikeData(u8(0x44, 0x02, 0xc4, 0x09, 0xb4, 0x00, 0xc8, 0x00, 0x8c));
    expect(r).toEqual({ speed_kmh: 25, cadence_rpm: 90, power_w: 200, heart_rate_bpm: 140 });
  });

  it('skips fields it does not use and still finds power', () => {
    // flags 0x0057: no speed (More Data), average speed, cadence, distance, power
    const r = decodeIndoorBikeData(u8(0x57, 0x00, 0x10, 0x27, 0xa0, 0x00, 0x01, 0x02, 0x03, 0xfa, 0x00));
    expect(r).toEqual({ cadence_rpm: 80, power_w: 250 });
  });

  it('works out cadence from Cycling Power crank revolutions', () => {
    const crank = new CadenceCalc(1024, 65536);
    const pkt = (revs: number, t: number) => u8(0x20, 0x00, 0xc8, 0x00, revs & 0xff, revs >> 8, t & 0xff, t >> 8);
    expect(decodeCyclingPower(pkt(10, 0), crank)).toEqual({ power_w: 200 });
    expect(decodeCyclingPower(pkt(11, 683), crank).cadence_rpm).toBeCloseTo(90, 0);   // 1 rev in 0.667 s
    expect(decodeCyclingPower(pkt(0, 0xffff & (683 * 2)), new CadenceCalc(1024, 65536)).cadence_rpm).toBeUndefined();
  });

  it('wraps crank counters around', () => {
    const crank = new CadenceCalc(1024, 65536);
    decodeCsc(u8(0x02, 0xff, 0xff, 0x00, 0xfe), crank);
    expect(decodeCsc(u8(0x02, 0x00, 0x00, 0xab, 0x00), crank).cadence_rpm).toBeCloseTo(90, 0);
  });

  it('reads 8- and 16-bit heart rate', () => {
    expect(decodeHr(u8(0x00, 0x8c))).toEqual({ heart_rate_bpm: 140 });
    expect(decodeHr(u8(0x01, 0x2c, 0x01))).toEqual({ heart_rate_bpm: 300 });
  });
});

// Expected bytes printed by logger/trainer_control.py and logger/fec.py for the same values.
describe('FTMS control', () => {
  it('builds the same commands as trainer_control.py', () => {
    expect(hex(cmdSimulation(5))).toBe('110000f4012833');
    expect(hex(cmdSimulation(-2.25, 0.006, 0.4))).toBe('1100001fff3c28');
    expect(hex(cmdTargetPower(212.5))).toBe('05d400');               // Python rounds halves to even
  });

  it('reads answers and features', () => {
    expect(parseResponse(u8(0x80, 0x11, 0x01))).toEqual([0x11, 1]);
    expect(parseResponse(u8(0x12, 0x00))).toBeNull();
    expect(parseFeatures(u8(0, 0, 0, 0, 0x08, 0x20, 0, 0))).toEqual({ erg: true, sim: true });
    expect(parseFeatures(u8(0, 0, 0, 0, 0x08, 0, 0, 0))).toEqual({ erg: true, sim: false });
  });
});

describe('Tacx FE-C', () => {
  it('builds the same pages as fec.py', () => {
    expect(hex(fecTrack(4.5, 0.004))).toBe('a4094e0533ffffffffe24f5028');
    expect(hex(fecWind(0.51))).toBe('a4094e0532ffffffff337f64fc');
    expect(hex(fecTargetPower(250.4))).toBe('a4094e0531ffffffffffea03c1');
  });

  it('reads trainer and general pages', () => {
    expect(decodeFec(fecFrame([0x19, 0, 85, 0, 0, 0xf4, 0x01, 0]))).toEqual({ cadence_rpm: 85, power_w: 500 });
    expect(decodeFec(fecFrame([0x10, 0, 0, 0, 0x88, 0x13, 0x8c, 0]))).toEqual({ speed_kmh: 18, heart_rate_bpm: 140 });
  });

  it('refuses a frame with a bad checksum', () => {
    const f = fecFrame([0x19, 0, 85, 0, 0, 0xf4, 0x01, 0]);
    f[12] ^= 0xff;
    expect(fecUnframe(f)).toBeNull();
  });
});
