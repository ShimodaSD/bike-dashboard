// Trainer control (engine/control.ts) against a fake FTMS / FE-C trainer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cmdSimulation, cmdTargetPower } from '../../src/engine/packets';
import { TrainerControl } from '../../src/engine/control';

const hex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

// An FTMS trainer that answers every command with `result` (or stays silent).
function ftms(ctl: () => TrainerControl, result: (op: number) => number | null = () => 1) {
  const sent: string[] = [];
  const write = vi.fn(async (d: Uint8Array) => {
    sent.push(hex(d));
    const r = result(d[0]);
    if (r != null) setTimeout(() => ctl().onIndication(new DataView(new Uint8Array([0x80, d[0], r]).buffer)), 10);
  });
  return { sent, link: { kind: 'ftms' as const, write, supports: { sim: true, erg: true }, powerRange: [0, 2000] as [number, number] } };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('trainer control (FTMS)', () => {
  it('takes control, sends the grade with the climb feel, and gives control back when turned off', async () => {
    const c: TrainerControl = new TrainerControl(() => {}, { difficulty: 50 }, () => {});
    const t = ftms(() => c);
    c.attach(t.link);
    c.setEnabled(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(c.state).toBe('on');
    c.setGrade(6);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.sent.slice(0, 2)).toEqual(['00', '07']);                  // request control, start
    expect(t.sent).toContain('1100002c012833');                          // 3 % (6 % at 50 % difficulty)
    c.setEnabled(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.sent.slice(-2)).toEqual(['11000000002833', '01']);         // flat, then reset
  });

  it('holds a power in ERG, rounded to 5 W', async () => {
    const c: TrainerControl = new TrainerControl(() => {}, null, () => {});
    const t = ftms(() => c);
    c.attach(t.link);
    c.setEnabled(true);
    c.setPower(212);
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.powerW).toBe(210);
    expect(t.sent).toContain('05d200');
  });

  it('turns off and says why when another app takes over', async () => {
    const c: TrainerControl = new TrainerControl(() => {}, null, () => {});
    c.attach(ftms(() => c).link);
    c.setEnabled(true);
    await vi.advanceTimersByTimeAsync(100);
    c.onStatus(0xff);
    expect(c.snapshot()).toMatchObject({ enabled: false, state: 'lost', grade: 0 });
    expect(c.msg).toMatch(/Another app/);
  });

  it('reports a trainer that refuses or doesn’t answer', async () => {
    const a: TrainerControl = new TrainerControl(() => {}, null, () => {});
    a.attach(ftms(() => a, () => 5).link);
    a.setEnabled(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(a.state).toBe('lost');
    expect(a.msg).toMatch(/refused control/);
    const b: TrainerControl = new TrainerControl(() => {}, null, () => {});
    b.attach(ftms(() => b, () => null).link);
    b.setEnabled(true);
    await vi.advanceTimersByTimeAsync(3500);
    expect(b.state).toBe('error');
    expect(b.msg).toMatch(/didn’t answer/);
  });

  it('waits for the trainer, and drops to flat when it disconnects', async () => {
    const c: TrainerControl = new TrainerControl(() => {}, null, () => {});
    c.setEnabled(true);
    expect(c.state).toBe('waiting');
    c.attach(ftms(() => c).link);
    await vi.advanceTimersByTimeAsync(100);
    c.setGrade(5);
    c.detach();
    expect(c.snapshot()).toMatchObject({ state: 'waiting', grade: 0, enabled: true });
  });

  it('says so when the trainer has no control at all', () => {
    const c: TrainerControl = new TrainerControl(() => {}, null, () => {});
    c.attach({ kind: 'none' });
    c.setEnabled(true);
    expect(c.snapshot()).toMatchObject({ state: 'unsupported', enabled: false });
  });
});

describe('trainer control (Tacx FE-C)', () => {
  it('sends wind then track pages, with no handshake', async () => {
    const sent: string[] = [];
    const c: TrainerControl = new TrainerControl(() => {}, null, () => {});
    c.attach({ kind: 'fec', write: async d => { sent.push(hex(d)); } });
    c.setEnabled(true);
    c.setGrade(4.5);
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.state).toBe('on');
    expect(sent.slice(-2)).toEqual(['a4094e0532ffffffff337f64fc', 'a4094e0533ffffffffe24f5028']);
  });
});

// Never leave the rider on a hill or with a stuck trainer.
describe('trainer control safety', () => {
  const settle = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);
  async function on(result?: (op: number, n: number) => number | null, over = {}) {
    const c: TrainerControl = new TrainerControl(() => {}, null, () => {});
    let n = 0;
    const t = ftms(() => c, op => (result ? result(op, ++n) : 1));
    c.attach({ ...t.link, ...over });
    c.setEnabled(true);
    await settle();
    return { c, sent: t.sent };
  }

  it('limits the grade and rounds it to half a percent', async () => {
    const { c, sent } = await on();
    for (const [asked, got] of [[35, 20], [-40, -10], [3.26, 3.5], [3.24, 3]]) {
      c.setGrade(asked);
      await settle();
      expect(c.grade).toBe(got);
      expect(sent.at(-1)).toBe(hex(cmdSimulation(got)));
    }
  });

  it('keeps ERG inside the trainer’s power range, and ignores a range that makes no sense', async () => {
    const { c, sent } = await on(undefined, { powerRange: [80, 600] });
    c.setPower(2000);
    await settle();
    expect(sent.at(-1)).toBe(hex(cmdTargetPower(600)));
    c.setPower(10);
    await settle();
    expect(sent.at(-1)).toBe(hex(cmdTargetPower(80)));
    for (const powerRange of [null, [500, 100]]) expect((await on(undefined, { powerRange })).c.powerRange).toEqual([50, 1000]);
  });

  it('ERG on a trainer without it turns control off', async () => {
    const { c } = await on(undefined, { supports: { sim: true, erg: false } });
    c.setPower(200);
    await settle();
    expect(c.snapshot()).toMatchObject({ enabled: false, state: 'error' });
    expect(c.msg).toMatch(/not supported/);
    expect(c.currentGrade()).toBeNull();
  });

  it('a refused grade turns control off, flat, and hands it back', async () => {
    const { c, sent } = await on((op, n) => (op === 0x11 && n === 3 ? 3 : 1));
    expect(c.state).toBe('error');
    expect(c.msg).toMatch(/invalid value/);
    expect(sent.slice(-2)).toEqual([hex(cmdSimulation(0)), '01']);
  });

  it('asks for control again, once, when it was lost mid-ride', async () => {
    const { c, sent } = await on((_, n) => (n === 3 ? 5 : 1));
    expect(c.state).toBe('on');
    expect(sent.map(h => h.slice(0, 2))).toEqual(['00', '07', '11', '00', '07', '11']);
  });

  it('the safety key stops control; status is ignored while it is off', async () => {
    const { c } = await on();
    c.setGrade(12);
    await settle();
    c.onStatus(0x03);
    expect(c.snapshot()).toMatchObject({ enabled: false, state: 'lost', grade: 0 });
    expect(c.msg).toMatch(/safety key/);
    const off = new TrainerControl(() => {}, null, () => {});
    off.onStatus(0xff);
    expect(off.snapshot()).toMatchObject({ state: 'off', msg: null });
  });

  it('stopping leaves the trainer flat and released, and writes nothing if control was never on', async () => {
    const { c, sent } = await on();
    c.setGrade(7);
    await settle();
    const closed = c.close();
    await settle();
    await closed;
    expect(sent.slice(-2)).toEqual([hex(cmdSimulation(0)), '01']);
    expect(c.snapshot()).toMatchObject({ enabled: false, state: 'off', grade: 0 });
    const idle: TrainerControl = new TrainerControl(() => {}, null, () => {});
    const t = ftms(() => idle);
    idle.attach(t.link);
    await idle.close();
    expect(t.sent).toEqual([]);
  });

  it('Finish ends ERG too', async () => {
    const { c, sent } = await on();
    c.setPower(250);
    await settle();
    c.toFlat();
    await settle();
    expect(c.mode).toBe('sim');
    expect(sent.at(-1)).toBe(hex(cmdSimulation(0)));
  });

  it('climb feel is cleaned, saved and applied at once', async () => {
    const save = vi.fn();
    const c: TrainerControl = new TrainerControl(() => {}, { difficulty: 999, crr: 'x', cw: Infinity }, save);
    expect(c.sim).toEqual({ difficulty: 150, crr: 0.004, cw: 0.51 });
    const t = ftms(() => c);
    c.attach(t.link);
    c.setEnabled(true);
    c.setGrade(10);
    await settle();
    c.setSim({ difficulty: 50, crr: 0.006 });
    await settle();
    expect(t.sent.at(-1)).toBe(hex(cmdSimulation(5, 0.006)));
    expect(c.currentGrade()).toBe(10);                              // the ride keeps the road's grade
    expect(save).toHaveBeenCalledWith({ difficulty: 50, crr: 0.006, cw: 0.51 });
  });
});
