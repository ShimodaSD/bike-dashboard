// Trainer control: climb simulation (grade) and ERG (target power). Off unless the rider turns it on.
// Safety rules:
//   * off on every page load (never remembered),
//   * the grade goes back to 0 % (and ERG ends) on Finish and when the trainer disconnects,
//   * if another app takes over (status 0xFF, or result 0x05) control turns itself off and says why.
// FTMS control point when the trainer has one, else Tacx FE-C pages (written, no answer).
import type { ControlState, ControlStatus, SimSettings } from '../types/feed';
import { RESULTS, OP, clamp, cmdSimulation, cmdTargetPower, fecTargetPower, fecTrack, fecWind, parseResponse } from './packets';

export const GRADE_MIN = -10, GRADE_MAX = 20;          // %
const POWER_MIN = 50, POWER_MAX = 1000;                // W, narrowed to the trainer's own range if it says
const SEND_GAP = 400;                                  // ms between commands while a slider is dragged
const REPLY_TIMEOUT = 3000;

export const SIM_DEFAULTS: SimSettings = { difficulty: 100, crr: 0.004, cw: 0.51 };
const SIM_LIMITS: Record<keyof SimSettings, [number, number]> = { difficulty: [0, 150], crr: [0.001, 0.02], cw: [0.1, 1.5] };
const SIM_DECIMALS: Record<keyof SimSettings, number> = { difficulty: 0, crr: 4, cw: 2 };

export const NO_CONTROL = 'This trainer has no FTMS or Tacx FE-C control, so it can’t simulate climbs.';

/** Climb feel from storage or the dashboard: known keys, finite numbers, in range, rounded. */
export function cleanSim(raw: unknown): SimSettings {
  const out = { ...SIM_DEFAULTS };
  if (raw && typeof raw === 'object') {
    for (const k of Object.keys(SIM_LIMITS) as (keyof SimSettings)[]) {
      const v = (raw as Record<string, unknown>)[k];
      if (typeof v === 'number' && Number.isFinite(v)) {
        const [lo, hi] = SIM_LIMITS[k], m = 10 ** SIM_DECIMALS[k];
        out[k] = Math.round(clamp(v, lo, hi) * m) / m;
      }
    }
  }
  return out;
}

export const trainerGrade = (grade: number, difficulty: number) => Math.round(grade * difficulty) / 100;

/** What the Bluetooth layer gives control once the trainer is connected. */
export interface ControlLink {
  kind: 'ftms' | 'fec' | 'none' | 'demo';
  write?: (data: Uint8Array<ArrayBuffer>) => Promise<void>;
  supports?: { sim: boolean; erg: boolean };
  powerRange?: [number, number] | null;
}

class ControlError extends Error {
  constructor(public code: number) { super(RESULTS[code] || `result ${code}`); }
}
class Timeout extends Error {}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export class TrainerControl {
  enabled = false;
  state: ControlState = 'off';
  mode: 'sim' | 'erg' = 'sim';
  grade = 0;
  powerW = 150;
  msg: string | null = null;
  supports = { sim: true, erg: true };
  powerRange: [number, number] = [POWER_MIN, POWER_MAX];
  sim: SimSettings;
  private link: ControlLink | null = null;
  private haveControl = false;
  private run: { alive: boolean } | null = null;       // the worker sending commands
  private dirty: (() => void) | null = null;           // wakes the worker
  private isDirty = false;
  private reply: ((r: [number, number]) => void) | null = null;
  private queue: Promise<unknown> = Promise.resolve(); // one command at a time

  constructor(private publish: () => void, sim: unknown, private saveSim: (s: SimSettings) => void) {
    this.sim = cleanSim(sim);
  }

  snapshot(): ControlStatus {
    return { enabled: this.enabled, state: this.state, mode: this.mode, grade: this.grade, trainer_grade: this.trainerGrade(),
             sim: { ...this.sim }, power_w: this.powerW, msg: this.msg, supports: { ...this.supports }, power_range: [...this.powerRange] };
  }

  private set(patch: Partial<Pick<TrainerControl, 'enabled' | 'state' | 'mode' | 'grade' | 'powerW' | 'msg' | 'sim'>>) {
    Object.assign(this, patch);
    this.publish();
  }

  trainerGrade() { return trainerGrade(this.grade, this.sim.difficulty); }

  /** Grade the trainer simulates now (null when control is off or in ERG): recorded with each second. */
  currentGrade(): number | null {
    return this.enabled && this.state === 'on' && this.mode === 'sim' ? this.grade : null;
  }

  // -- dashboard actions ------------------------------------------------------
  setEnabled(on: boolean) {
    if (on === this.enabled) return;
    this.enabled = on;
    this.msg = null;
    if (on) this.turnOn(); else this.turnOff();
  }

  setGrade(pct: number) {
    this.set({ mode: 'sim', grade: Math.round(clamp(pct, GRADE_MIN, GRADE_MAX) * 2) / 2 });
    this.changed();
  }

  setPower(w: number) {
    const [lo, hi] = this.powerRange;
    this.set({ mode: 'erg', powerW: Math.round(clamp(w, lo, hi) / 5) * 5 });
    this.changed();
  }

  setSim(changes: Partial<SimSettings>) {
    const next = cleanSim({ ...this.sim, ...changes });
    if (JSON.stringify(next) === JSON.stringify(this.sim)) return;
    this.set({ sim: next });
    this.saveSim(next);
    if (this.mode === 'sim') this.changed();
  }

  /** Finish: back to 0 % in sim mode (ERG ends too). */
  toFlat() {
    if (this.mode === 'sim' && this.grade === 0) return;
    this.set({ mode: 'sim', grade: 0 });
    this.changed();
  }

  /** The logger is stopping: off, flat road, control handed back. */
  async close() {
    const held = this.link && this.haveControl;
    this.enabled = false;
    this.stopWorker();
    this.mode = 'sim'; this.grade = 0;
    this.set({ state: 'off' });
    if (held) await this.release();
  }

  // -- trainer connection ------------------------------------------------------
  attach(link: ControlLink) {
    this.link = link;
    this.haveControl = false;
    if (link.supports) this.supports = link.supports;
    const r = link.powerRange;
    if (r && r[0] >= 0 && r[0] < r[1]) this.powerRange = [Math.max(POWER_MIN, r[0]), Math.min(POWER_MAX, r[1])];
    if (link.kind === 'none') { this.set({ state: 'unsupported', enabled: false, msg: NO_CONTROL }); return; }
    if (this.enabled) { this.mode = 'sim'; this.grade = 0; this.startWorker(); }
    else this.set({ state: 'off' });
  }

  detach() {
    if (!this.link) return;
    this.link = null;
    this.haveControl = false;
    this.stopWorker();
    this.mode = 'sim'; this.grade = 0;
    this.set({ state: this.enabled ? 'waiting' : 'off' });
  }

  /** Every control point indication (FTMS). */
  onIndication(data: DataView) {
    const r = parseResponse(data);
    if (r && this.reply) { const f = this.reply; this.reply = null; f(r); }
  }

  /** Fitness Machine Status notification. */
  onStatus(opcode: number) {
    if (opcode === 0xff && this.enabled) this.lost('Another app took control of the trainer. Trainer control is off.');
    else if (opcode === 0x03 && this.enabled) this.lost('The trainer stopped (safety key). Trainer control is off.');
  }

  // -- internals ---------------------------------------------------------------
  private lost(msg: string) {
    this.enabled = this.haveControl = false;
    this.stopWorker();
    this.mode = 'sim'; this.grade = 0;
    this.set({ state: 'lost', msg });
  }

  private turnOn() {
    if (!this.link) { this.set({ state: 'waiting' }); return; }
    if (this.link.kind === 'none') { this.set({ state: 'unsupported', enabled: false, msg: NO_CONTROL }); return; }
    this.startWorker();
  }

  private turnOff() {
    this.stopWorker();
    this.mode = 'sim'; this.grade = 0;
    this.set({ state: 'off' });
    if (this.link && this.haveControl) void this.release();
  }

  private changed() {
    this.isDirty = true;
    this.dirty?.();
  }

  private startWorker() {
    if (this.run) return;
    const run = { alive: true };
    this.run = run;
    this.set({ state: 'connecting' });
    this.isDirty = true;
    void this.work(run);
  }

  private stopWorker() {
    if (this.run) this.run.alive = false;
    this.run = null;
    this.dirty?.();
  }

  private async work(run: { alive: boolean }) {
    try {
      if (this.link?.kind === 'demo') await sleep(600);
      else await this.takeControl();
      if (!run.alive) return;
      this.set({ state: 'on' });
      while (run.alive) {
        if (!this.isDirty) await new Promise<void>(r => { this.dirty = r; });
        this.dirty = null;
        if (!run.alive) return;
        this.isDirty = false;
        await this.apply();
        await sleep(SEND_GAP);
      }
    } catch (e) {
      if (!run.alive) return;
      if (e instanceof ControlError && e.code === 0x05)
        this.lost('The trainer refused control. Close Zwift and the trainer’s app (ThinkRider, Tacx Training) and try again.');
      else this.fail(e instanceof ControlError ? `The trainer answered “${RESULTS[e.code] || 'error'}”.`
        : e instanceof Timeout ? 'The trainer didn’t answer the control request.'
        : `Bluetooth error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private fail(msg: string) {
    this.enabled = false;
    this.run = null;
    this.set({ state: 'error', msg });
    if (this.link && this.haveControl) void this.release();
  }

  /** Write one command and wait for its answer (FTMS). FE-C has no answer: written is done. */
  private send(payload: Uint8Array<ArrayBuffer>): Promise<number> {
    const link = this.link;
    const go = async () => {
      if (!link?.write || link.kind === 'demo') return 0x01;
      if (link.kind === 'fec') { await link.write(payload); return 0x01; }
      const answer = new Promise<[number, number]>((resolve, reject) => {
        this.reply = resolve;
        setTimeout(() => reject(new Timeout()), REPLY_TIMEOUT);
      });
      try {
        await link.write(payload);
        const [op, result] = await answer;
        return op === payload[0] ? result : 0x04;
      } finally { this.reply = null; }
    };
    const p = this.queue.then(go, go);
    this.queue = p.catch(() => {});
    return p;
  }

  private async takeControl() {
    if (this.link?.kind !== 'ftms') { this.haveControl = true; return; }
    const res = await this.send(new Uint8Array([OP.requestControl]));
    if (res !== 0x01) throw new ControlError(res);
    this.haveControl = true;
    await this.send(new Uint8Array([OP.start]));      // some trainers answer "not supported": fine
  }

  private powerCommand() { return this.link?.kind === 'fec' ? fecTargetPower(this.powerW) : cmdTargetPower(this.powerW); }

  private async simCommand(grade: number) {
    if (this.link?.kind === 'fec') {                   // FE-C needs two pages: wind, then track
      await this.send(fecWind(this.sim.cw));
      return this.send(fecTrack(grade, this.sim.crr));
    }
    return this.send(cmdSimulation(grade, this.sim.crr, this.sim.cw));
  }

  private async apply() {
    if (this.mode === 'erg' && !this.supports.erg) throw new ControlError(0x02);
    const once = () => (this.mode === 'erg' ? this.send(this.powerCommand()) : this.simCommand(this.trainerGrade()));
    let res = await once();
    if (res === 0x05) { await this.takeControl(); res = await once(); }   // lost control: ask once more
    if (res !== 0x01) throw new ControlError(res);
  }

  /** Flat road, then give control back (Reset). */
  private async release() {
    try {
      await this.simCommand(0);
      if (this.link?.kind === 'ftms') await this.send(new Uint8Array([OP.reset]));
    } catch { /* trainer gone */ }
    this.haveControl = false;
  }
}
