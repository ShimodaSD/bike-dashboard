// Trainer and heart-rate connections with Web Bluetooth (Chrome and Edge on a computer or Android; not
// Safari or iPhone). Each device reconnects by itself if it drops.
//
// Browsers don't let a page scan for devices: the rider picks one in the browser's own list
// (pick(), from a click). Where the browser offers getDevices() (Chrome keeps it behind a flag), the page
// reconnects to the same devices by itself after a reload; elsewhere it takes a click again.
import type { DeviceChoice, DeviceRole, HrState, TrainerState } from '../types/feed';
import type { ControlLink } from './control';
import { CadenceCalc, UUID, decodeCsc, decodeCyclingPower, decodeFec, decodeHr, decodeIndoorBikeData, parseFeatures, parsePowerRange,
  type Reading } from './packets';

/** What the connections need from the engine. */
export interface DeviceHost {
  setTrainer(state: TrainerState, device?: string | null): void;
  setHr(state: HrState, device?: string | null): void;
  update(r: Reading): void;                    // a trainer packet
  updateHr(bpm: number): void;                 // a heart-rate device packet
  packet(service: string, characteristic: string, d: DataView): void;      // any packet, for the raw log
  power(): number;                             // the latest power, for the demo watch
  control: {
    attach(link: ControlLink): void; detach(): void; onIndication(d: DataView): void; onStatus(op: number): void;
    currentGrade(): number | null; trainerGrade(): number; enabled: boolean; state: string; mode: string; powerW: number;
  };
  saveChoice(choice: Record<DeviceRole, DeviceChoice>): void;
  publish(): void;
}

const TRAINER_OPTIONS: RequestDeviceOptions = {
  filters: [{ services: [UUID.ftms] }, { services: [UUID.cps] }, { services: [UUID.fecService] },
            { namePrefix: 'Tacx' }, { namePrefix: 'THINK' }, { namePrefix: 'X2' }],
  optionalServices: [UUID.ftms, UUID.cps, UUID.csc, UUID.hrs, UUID.fecService, UUID.info],
};
const HR_OPTIONS: RequestDeviceOptions = { filters: [{ services: [UUID.hrs] }], optionalServices: [UUID.hrs] };

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const ROLES: DeviceRole[] = ['trainer', 'hr'];
const OFF: DeviceChoice = { mode: 'off' };

// Demo ride (?demo on the website, --demo with the logger): a simulated trainer and watch.
const DEMO = { trainer: { address: 'DEMO-X2MAX', name: 'X2Max (demo)' }, hr: { address: 'DEMO-FR165', name: 'Forerunner 165 (demo)' } };

interface Run { alive: boolean; device?: BluetoothDevice }

export class Devices {
  choice: Record<DeviceRole, DeviceChoice>;
  private runs: Partial<Record<DeviceRole, Run>> = {};

  constructor(private host: DeviceHost, saved: unknown, readonly demo: boolean) {
    const s = (saved && typeof saved === 'object' ? saved : {}) as Record<string, DeviceChoice | undefined>;
    const ok = (c?: DeviceChoice) => !!c && (c.mode === 'off' || (c.mode === 'device' && !!c.address));
    this.choice = demo ? { trainer: { mode: 'auto' }, hr: { mode: 'auto' } }
      : { trainer: ok(s.trainer) ? s.trainer! : OFF, hr: ok(s.hr) ? s.hr! : OFF };
  }

  /** Page load: the demo devices, or the devices picked last time (where the browser still allows them). */
  async restore() {
    if (this.demo) { ROLES.forEach(r => this.startDemo(r)); return; }
    for (const r of ROLES) this.idle(r);
    const bt = typeof navigator !== 'undefined' ? navigator.bluetooth : undefined;
    if (!bt?.getDevices) return;
    let known: BluetoothDevice[] = [];
    try { known = await bt.getDevices(); } catch { return; }
    for (const r of ROLES) {
      const c = this.choice[r];
      const dev = c.mode === 'device' && known.find(d => d.id === c.address);
      if (dev) this.start(r, dev);
    }
  }

  /** Connect button: the browser's list of nearby trainers / heart-rate devices. Call from a click. */
  async pick(role: DeviceRole) {
    if (this.demo) { this.startDemo(role); return; }
    const bt = typeof navigator !== 'undefined' ? navigator.bluetooth : undefined;
    if (!bt) return;
    let dev: BluetoothDevice;
    try { dev = await bt.requestDevice(role === 'trainer' ? TRAINER_OPTIONS : HR_OPTIONS); }
    catch { return; }                                        // closed the list without picking
    const other: DeviceRole = role === 'trainer' ? 'hr' : 'trainer';
    if (this.choice[other].address === dev.id) this.off(other);   // one device can't be both
    this.remember(role, { mode: 'device', address: dev.id, name: dev.name || null });
    this.start(role, dev);
  }

  /** Disconnect (and don't reconnect). */
  off(role: DeviceRole) {
    this.stop(role);
    this.remember(role, { ...this.choice[role], mode: 'off' });
    this.idle(role);
  }

  /** The logger is stopping: let go of both, but keep the picks. */
  close() { for (const r of ROLES) { this.stop(r); this.idle(r); } }

  private remember(role: DeviceRole, c: DeviceChoice) {
    this.choice = { ...this.choice, [role]: c };
    if (!this.demo) this.host.saveChoice(this.choice);
    this.host.publish();
  }

  private idle(role: DeviceRole) {
    if (role === 'trainer') this.host.setTrainer('off', null);
    else this.host.setHr('off', null);
  }

  private stop(role: DeviceRole) {
    const run = this.runs[role];
    if (!run) return;
    run.alive = false;
    delete this.runs[role];
    try { run.device?.gatt?.disconnect(); } catch { /* already gone */ }
  }

  private start(role: DeviceRole, dev: BluetoothDevice) {
    this.stop(role);
    const run: Run = { alive: true, device: dev };
    this.runs[role] = run;
    void (role === 'trainer' ? this.trainerLoop(run, dev) : this.hrLoop(run, dev));
  }

  // -- real devices --------------------------------------------------------------
  private async connect(run: Run, dev: BluetoothDevice): Promise<{ server: BluetoothRemoteGATTServer; gone: Promise<void> } | null> {
    const server = await dev.gatt!.connect();
    if (!run.alive) { server.disconnect(); return null; }
    const gone = new Promise<void>(r => dev.addEventListener('gattserverdisconnected', () => r(), { once: true }));
    return { server, gone };
  }

  private async trainerLoop(run: Run, dev: BluetoothDevice) {
    const name = dev.name || this.choice.trainer.name || 'Trainer';
    while (run.alive) {
      this.host.setTrainer('searching', name);
      try {
        const c = await this.connect(run, dev);
        if (!c) return;
        const link = await this.subscribeTrainer(c.server);
        if (!run.alive) { c.server.disconnect(); return; }
        this.host.setTrainer('connected', name);
        this.host.control.attach(link);
        await c.gone;
      } catch (e) {
        console.warn('Trainer:', e);
      }
      this.host.control.detach();
      if (!run.alive) return;
      this.host.setTrainer('reconnecting', name);
      await sleep(3000);
    }
  }

  /** Turn on every riding-data notification the trainer has, and find its control. */
  private async subscribeTrainer(server: BluetoothRemoteGATTServer): Promise<ControlLink> {
    const h = this.host, crank = new CadenceCalc(1024, 65536), cscCrank = new CadenceCalc(1024, 65536);
    const svc = async (u: string) => { try { return await server.getPrimaryService(u); } catch { return null; } };
    const char = async (s: BluetoothRemoteGATTService | null, u: string) => { try { return s ? await s.getCharacteristic(u) : null; } catch { return null; } };
    const listen = async (c: BluetoothRemoteGATTCharacteristic | null, fn: (d: DataView) => void) => {
      if (!c) return false;
      c.addEventListener('characteristicvaluechanged', () => { if (c.value) { h.packet(c.service.uuid, c.uuid, c.value); try { fn(c.value); } catch (e) { console.warn('decode', e); } } });
      try { await c.startNotifications(); return true; } catch { return false; }
    };
    const [ftms, cps, csc, hrs, fecSvc] = await Promise.all([svc(UUID.ftms), svc(UUID.cps), svc(UUID.csc), svc(UUID.hrs), svc(UUID.fecService)]);
    await listen(await char(ftms, UUID.bikeData), d => h.update(decodeIndoorBikeData(d)));
    await listen(await char(cps, UUID.powerMeasurement), d => h.update(decodeCyclingPower(d, crank)));
    await listen(await char(csc, UUID.cscMeasurement), d => h.update(decodeCsc(d, cscCrank)));
    await listen(await char(hrs, UUID.hrMeasurement), d => h.update(decodeHr(d)));
    await listen(await char(fecSvc, UUID.fecNotify), d => h.update(decodeFec(d)));
    await listen(await char(ftms, UUID.machineStatus), d => d.byteLength && h.control.onStatus(d.getUint8(0)));

    const cp = await char(ftms, UUID.controlPoint);
    if (cp && cp.properties.write && await listen(cp, d => h.control.onIndication(d))) {
      const feature = await char(ftms, UUID.feature), range = await char(ftms, UUID.powerRange);
      const read = async (c: BluetoothRemoteGATTCharacteristic | null) => { try { return c ? await c.readValue() : null; } catch { return null; } };
      const f = await read(feature), r = await read(range);
      return { kind: 'ftms', write: d => cp.writeValueWithResponse(d), supports: f ? parseFeatures(f) : undefined,
               powerRange: r ? parsePowerRange(r) : null };
    }
    const fw = await char(fecSvc, UUID.fecWrite);
    if (fw && (fw.properties.write || fw.properties.writeWithoutResponse))
      return { kind: 'fec', supports: { sim: true, erg: true },
               write: d => (fw.properties.write ? fw.writeValueWithResponse(d) : fw.writeValueWithoutResponse(d)) };
    return { kind: 'none' };
  }

  private async hrLoop(run: Run, dev: BluetoothDevice) {
    const name = dev.name || this.choice.hr.name || 'Heart rate';
    while (run.alive) {
      this.host.setHr('searching', name);
      try {
        const c = await this.connect(run, dev);
        if (!c) return;
        const ch = await (await c.server.getPrimaryService(UUID.hrs)).getCharacteristic(UUID.hrMeasurement);
        ch.addEventListener('characteristicvaluechanged', () => {
          if (ch.value) { this.host.packet(UUID.hrs, UUID.hrMeasurement, ch.value); try { this.host.updateHr(decodeHr(ch.value).heart_rate_bpm!); } catch { /* bad packet */ } }
        });
        await ch.startNotifications();
        if (!run.alive) { c.server.disconnect(); return; }
        this.host.setHr('connected', name);
        await c.gone;
      } catch (e) {
        console.warn('Heart rate:', e);
      }
      if (!run.alive) return;
      this.host.setHr('reconnecting', name);
      await sleep(3000);
    }
  }

  // -- demo ride -----------------------------------------------------------------
  private startDemo(role: DeviceRole) {
    this.stop(role);
    const run: Run = { alive: true };
    this.runs[role] = run;
    this.choice = { ...this.choice, [role]: { mode: 'device', ...DEMO[role] } };
    void (role === 'trainer' ? this.demoTrainer(run) : this.demoHr(run));
  }

  private async demoTrainer(run: Run) {
    const h = this.host, ctl = h.control;
    h.setTrainer('searching', DEMO.trainer.name);
    await sleep(1500);
    if (!run.alive) return;
    h.setTrainer('demo', DEMO.trainer.name);
    ctl.attach({ kind: 'demo' });
    let t = 0;
    try {
      while (run.alive) {
        let target = t < 300 ? 110 + (90 * t) / 300 : (t - 300) % 420 < 240 ? 285 : 155;   // ramp, then 4 min on / 3 easy
        const grade = ctl.currentGrade() ? ctl.trainerGrade() : 0;     // the rider feels the trainer's grade
        const erg = ctl.enabled && ctl.state === 'on' && ctl.mode === 'erg';
        target = erg ? ctl.powerW : Math.max(60, target + 12 * grade);
        const p = Math.max(0, gauss(target, erg ? 5 : 14));
        const cad = gauss((target > 250 ? 93 : 86) - 1.5 * Math.max(grade, 0), 2);
        h.update({ power_w: p, cadence_rpm: cad, speed_kmh: demoSpeed(p, grade) });
        t += 0.25;
        await sleep(250);                                     // trainers send ~4 readings a second
      }
    } finally { ctl.detach(); }
  }

  private async demoHr(run: Run) {
    const h = this.host;
    h.setHr('searching', DEMO.hr.name);
    await sleep(4000);
    if (!run.alive) return;
    h.setHr('connected', DEMO.hr.name);
    let hr = 92;
    while (run.alive) {
      hr += (62 + 0.42 * h.power() - hr) * 0.035 + gauss(0, 0.4);
      h.updateHr(hr);
      await sleep(1000);
    }
  }
}

function gauss(mu: number, sigma: number) {
  const u = 1 - Math.random(), v = Math.random();
  return mu + sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Road speed (km/h) for a power on a grade: air drag + rolling resistance + climbing. */
export function demoSpeed(powerW: number, gradePct: number, massKg = 85): number {
  if (powerW <= 0 && gradePct >= 0) return 0;
  const k = massKg * 9.81 * (0.004 + gradePct / 100);
  let lo = 0, hi = 40;
  for (let i = 0; i < 40; i++) {
    const v = (lo + hi) / 2;
    if (0.32 * v ** 3 + k * v < powerW) lo = v; else hi = v;
  }
  return 3.6 * lo;
}
