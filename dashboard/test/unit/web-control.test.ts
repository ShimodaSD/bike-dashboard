// Trainer control of the website build (web/control.ts) against a fake FTMS / FE-C trainer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrainerControl } from '../../src/web/control';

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
