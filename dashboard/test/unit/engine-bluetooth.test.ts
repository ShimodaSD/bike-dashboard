// Connections (engine/bluetooth.ts) with a fake navigator.bluetooth: picking, drops and reconnects.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Engine } from '../../src/engine/engine';
import { UUID, cmdSimulation } from '../../src/engine/packets';

type Handler = () => void;
class Char {
  value: DataView | null = null;
  writes: number[][] = [];
  private on: Handler[] = [];
  constructor(public uuid: string, public service: { uuid: string }, public properties = { write: false }) {}
  addEventListener(_: string, fn: Handler) { this.on.push(fn); }
  async startNotifications() { return this; }
  async readValue() { return new DataView(this.uuid === UUID.feature ? new Uint8Array([0, 0, 0, 0, 8, 32, 0, 0]).buffer : new Uint8Array([0, 0, 0xdc, 5, 1, 0]).buffer); }
  async writeValueWithResponse(d: Uint8Array) {
    this.writes.push([...d]);
    setTimeout(() => this.send(0x80, d[0], 1), 5);
  }
  send(...b: number[]) { this.value = new DataView(new Uint8Array(b).buffer); this.on.forEach(f => f()); }
}
const TRAINER = { [UUID.ftms]: [UUID.bikeData, UUID.controlPoint, UUID.feature, UUID.powerRange], [UUID.cps]: [UUID.powerMeasurement] };
const STRAP = { [UUID.hrs]: [UUID.hrMeasurement] };

class Device {
  chars = new Map<string, Char>();
  fails = 0;
  connects = 0;
  private gone: Handler[] = [];
  gatt = {
    connected: false,
    connect: async () => {
      this.connects++;
      if (this.fails) { this.fails--; throw new Error('Bluetooth is busy'); }
      this.gatt.connected = true;
      this.chars = new Map(Object.entries(this.services).flatMap(([s, cs]) => cs.map(c => [c, new Char(c, { uuid: s }, { write: c === UUID.controlPoint })])));
      return this.server;
    },
    disconnect: () => this.drop(),
  };
  private server = {
    disconnect: () => this.drop(),
    getPrimaryService: async (s: string) => {
      if (!this.services[s]) throw new Error('no service');
      return { getCharacteristic: async (c: string) => { if (!this.services[s].includes(c)) throw new Error('no characteristic'); return this.chars.get(c)!; } };
    },
  };
  constructor(public id: string, public name: string, private services: Record<string, string[]>) {}
  addEventListener(_: string, fn: Handler) { this.gone.push(fn); }
  drop() { if (!this.gatt.connected) return; this.gatt.connected = false; this.gone.splice(0).forEach(f => f()); }
}

let next: Device | null;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-06T10:00:00Z') });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  localStorage.clear();
  URL.createObjectURL = vi.fn(() => 'blob:ride');
  URL.revokeObjectURL = vi.fn();
  Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async () => { if (!next) throw new Error('cancelled'); return next; } } });
});
afterEach(() => { vi.useRealTimers(); delete (navigator as { bluetooth?: unknown }).bluetooth; });

const settle = (ms = 50) => vi.advanceTimersByTimeAsync(ms);
async function engine() {
  const e = new Engine(false);
  e.start();
  await settle();
  const pick = async (role: 'trainer' | 'hr', d: Device | null) => { next = d; await e.devices.pick(role); await settle(); };
  return { e, pick, trainer: new Device('T1', 'THINK X2MAX', TRAINER), strap: new Device('W1', 'Forerunner 165', STRAP) };
}

describe('connections', () => {
  it('connects what the rider picks and reads it', async () => {
    const { e, pick, trainer, strap } = await engine();
    expect(e.status.state).toBe('off');
    await pick('trainer', null);                                          // closed the list
    expect(e.status.state).toBe('off');
    await pick('trainer', trainer);
    await pick('hr', strap);
    expect(e.status).toMatchObject({ state: 'connected', device: 'THINK X2MAX', hr: { state: 'connected', device: 'Forerunner 165' } });
    trainer.chars.get(UUID.bikeData)!.send(0x44, 0x02, 0xc4, 0x09, 0xb4, 0x00, 0xc8, 0x00, 0x8c);
    trainer.chars.get(UUID.bikeData)!.send(0x44);                          // broken packet: skipped, not fatal
    strap.chars.get(UUID.hrMeasurement)!.send(0, 128);
    await e.handle('/start');
    await settle(1000);
    expect(e.history[0]).toMatchObject({ power_w: 200, cadence_rpm: 90, speed_kmh: 25, heart_rate_bpm: 128 });
    expect(e.control.supports).toEqual({ sim: true, erg: true });
    expect(e.control.powerRange).toEqual([50, 1000]);
  });

  it('a trainer drop pauses the ride and reconnects by itself, also after failed tries', async () => {
    const { e, pick, trainer, strap } = await engine();
    await pick('trainer', trainer);
    await pick('hr', strap);
    await e.handle('/start');
    await settle(2000);
    const n = e.history.length;
    trainer.fails = 2;
    trainer.drop();
    await settle(4000);
    expect(e.status).toMatchObject({ connected: false, hr: { state: 'connected' } });
    expect(e.history).toHaveLength(n);
    await settle(6000);
    expect(e.status.state).toBe('connected');
    expect(trainer.connects).toBe(4);
    await settle(2000);
    expect(e.history.length).toBeGreaterThan(n);
  });

  it('a drop mid-climb goes flat, then takes control again', async () => {
    const { e, pick, trainer } = await engine();
    await pick('trainer', trainer);
    await e.handle('/control?on=1');
    await e.handle('/control/grade?pct=9');
    await settle(1000);
    expect(trainer.chars.get(UUID.controlPoint)!.writes.at(-1)).toEqual([...cmdSimulation(9)]);
    trainer.drop();
    await settle();
    expect(e.control.snapshot()).toMatchObject({ state: 'waiting', grade: 0 });
    await settle(4000);
    expect(e.control.state).toBe('on');
    expect(trainer.chars.get(UUID.controlPoint)!.writes.slice(0, 3)).toEqual([[0], [7], [...cmdSimulation(0)]]);
  });

  it('crank counters start over after a drop (no made-up cadence)', async () => {
    const { e, pick, trainer } = await engine();
    const update = vi.spyOn(e, 'update');
    await pick('trainer', trainer);
    trainer.chars.get(UUID.powerMeasurement)!.send(0x20, 0, 200, 0, 100, 0, 0, 0);
    trainer.drop();
    await settle(4000);
    trainer.chars.get(UUID.powerMeasurement)!.send(0x20, 0, 200, 0, 0x88, 0x13, 100, 0);
    expect(update).toHaveBeenLastCalledWith({ power_w: 200 });
  });

  it('Disconnect stays off; the same device can’t be both; the pick is remembered by name', async () => {
    const { e, pick, trainer } = await engine();
    await pick('trainer', trainer);
    await e.handle('/devices/off?role=trainer');
    await settle(10_000);
    expect(e.status.state).toBe('off');
    expect(trainer.connects).toBe(1);
    await pick('trainer', trainer);
    await pick('hr', trainer);
    expect(e.status.devices?.trainer.mode).toBe('off');
    expect(new Engine(false).status.devices?.hr).toMatchObject({ mode: 'device', name: 'THINK X2MAX' });
  });
});
