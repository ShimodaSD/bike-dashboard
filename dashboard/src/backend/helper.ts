// This tab's connection to the logger (logger/hub.py). Every tab holds GET /events open, and the logger
// picks the one that runs the ride: the first on this computer that can use Bluetooth.
//   * The engine tab gets the saved settings and the ride so far, starts the browser engine and sends what
//     happens back with POST /engine/push. The logger writes it to disk and shows it on other screens.
//     Their button presses arrive as `command` events.
//   * Every other tab or phone just shows the feed. If the engine tab closes, another one takes over.
// If the logger goes away mid-ride, the engine keeps recording here and sends the whole ride when it's back.
import { Engine, type EngineLink, type Seed } from '../engine/engine';
import type { FeedEvents } from '../types/feed';
import type { FeedHandlers } from './api';

/** Where the ride runs: here = in this tab; running = in some tab. */
export interface Host { here: boolean; running: boolean }

interface EngineEvent { owner: boolean; running: boolean; viewers: number; seed?: Seed }
interface Command { id: number; path: string; body: string | null }
type Item = { event: string; json: string };
type RawRow = [time: string, service: string, characteristic: string, hex: string];

const FEED: (keyof FeedEvents)[] = ['init', 'sample', 'live', 'preview', 'laps', 'status'];
const RIDE = ['init', 'sample', 'laps', 'status'];         // what a whole-ride init replaces
const LIVE_EVERY = 200;                                      // ms between live numbers for other screens
const RETRY = 2000;
const MAX_RAW = 20_000;                                      // packets kept while the logger is away (~40 min)

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
// crypto.randomUUID needs a secure page; a phone on http://192.168.x.x isn't one
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

export class HelperLink implements EngineLink {
  engine: Engine | null = null;
  host: Host | null = null;
  dir = '';
  private id = newId();
  private viewers = 0;
  private src: EventSource | null = null;
  private feeds = new Map<FeedHandlers, { rate: number; close: (() => void) | null }>();
  private hostListeners = new Set<() => void>();
  // -- what still has to reach the logger
  private queue: Item[] = [];
  private raw: RawRow[] = [];
  private live: Item | null = null;
  private busy: Item[] | null = null;                        // the push on its way
  private lastCode = 200;
  private liveTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  onHost(cb: () => void) { this.hostListeners.add(cb); return () => { this.hostListeners.delete(cb); }; }
  private setHost(host: Host) { this.host = host; this.hostListeners.forEach(l => l()); }

  // -- the feed for this tab's pages ---------------------------------------------------
  subscribe(rate: number, h: FeedHandlers): () => void {
    this.feeds.set(h, { rate, close: this.engine ? this.engine.subscribe(rate, h) : null });
    if (!this.engine) this.open(rate);                      // the logger starts each stream with the ride so far
    return () => {
      this.feeds.get(h)?.close?.();
      this.feeds.delete(h);
      if (!this.engine && !this.feeds.size) { this.src?.close(); this.src = null; }
    };
  }

  /** A copy: a page that missed a second subscribes again from inside its handler. */
  private handlers() { return [...this.feeds.keys()]; }

  private open(rate: number) {
    this.src?.close();
    const bt = typeof navigator !== 'undefined' && navigator.bluetooth ? 1 : 0;
    const src = this.src = new EventSource(`/events?id=${this.id}&engine=1&bt=${bt}${rate ? `&live=${rate}` : ''}`);
    const on = <T>(name: string, fn: (d: T) => void) =>
      src.addEventListener(name, e => { if (this.src === src) fn(JSON.parse((e as MessageEvent<string>).data) as T); });
    for (const name of FEED) on(name, d => { if (!this.engine) for (const h of this.handlers()) (h[name] as (d: unknown) => void)(d); });
    on<EngineEvent>('engine', e => this.onEngine(e));
    on<Command>('command', c => { void this.onCommand(c); });
    src.onerror = () => { for (const h of this.handlers()) h.error(); };     // EventSource retries by itself; init clears this
  }

  // -- running the ride here -------------------------------------------------------------
  private onEngine(e: EngineEvent) {
    this.viewers = e.viewers;
    if (!e.owner) {
      if (this.engine) { void this.takeBack(this.engine); return; }
      this.setHost({ here: false, running: e.running });
      return;
    }
    if (!e.seed) return;                                      // only the number of other screens changed
    this.dir = e.seed.dir;
    if (this.engine) this.sendWholeRide();                    // the logger came back
    else {
      const engine = this.engine = new Engine(e.seed.demo, { load: k => e.seed!.settings[k as keyof Seed['settings']],
                                                             save: (key, value) => this.send('save', { key, value }) }, this, e.seed);
      engine.start();
      this.feeds.forEach((f, h) => { f.close = engine.subscribe(f.rate, h); });
      window.addEventListener('pagehide', () => this.flushOnClose());
      this.sendWholeRide();
    }
    this.setHost({ here: true, running: true });
  }

  /** After the logger restarted, another tab was faster. The one with the trainer or a ride goes on;
   * a tab with neither starts over as a plain screen. */
  private async takeBack(engine: Engine) {
    if (!engine.busy) { location.reload(); return; }
    const ok = await fetch(`/engine/claim?id=${this.id}`, { method: 'POST' }).then(r => r.ok, () => false);
    if (!ok) { await sleep(5000); if (this.engine === engine) void this.takeBack(engine); }
  }

  private async onCommand(c: Command) {
    if (!this.engine) return;
    const ok = await this.engine.handle(c.path, c.body ?? undefined);
    this.send('reply', { id: c.id, ok });
  }

  // -- EngineLink: from the engine to the logger ----------------------------------------------
  get watched() { return this.viewers > 0; }

  send(event: string, data: unknown) {
    const item = { event, json: `[${JSON.stringify(event)},${JSON.stringify(data)}]` };
    if (event !== 'live' && event !== 'preview') { this.queue.push(item); void this.flush(); return; }
    if (!this.watched) return;                                // nobody else is looking
    this.live = item;
    this.liveTimer ??= setTimeout(() => { this.liveTimer = null; void this.flush(); }, LIVE_EVERY);
  }

  packet(service: string, characteristic: string, hex: string) {
    this.raw.push([new Date().toISOString(), service, characteristic, hex]);      // goes with the next push
    if (this.raw.length > MAX_RAW) this.raw.shift();
  }

  /** The finished ride's file, once every second before it has arrived. */
  async saveFit(name: string, bytes: Uint8Array): Promise<boolean> {
    while (this.queue.length || this.busy) await sleep(50);
    return fetch(`/engine/fit?id=${this.id}&name=${name}`, { method: 'POST', body: bytes as BodyInit }).then(r => r.ok, () => false);
  }

  /** Everything the logger needs to be up to date: it adds the seconds it doesn't have yet. */
  private sendWholeRide() {
    this.queue = this.queue.filter(i => !RIDE.includes(i.event));
    this.engine!.sendWholeRide();
  }

  private async flush() {
    if (this.busy || this.retryTimer || !(this.queue.length || this.live)) return;
    const raw = this.raw;
    const batch = this.busy = this.take();
    let code = 0;
    try { code = (await fetch(`/engine/push?id=${this.id}`, { method: 'POST', body: `[${batch.map(i => i.json).join()}]` })).status; }
    catch { /* the logger is gone: tried again below */ }
    this.busy = null;
    const again = code === this.lastCode;
    this.lastCode = code;
    if (code !== 200) {
      this.raw = [...raw, ...this.raw].slice(-MAX_RAW);
      this.queue = [...batch.filter(i => !['live', 'preview', 'raw'].includes(i.event)), ...this.queue];
      if (code === 400) {                                    // not understood: a setting it refused isn't sent again
        console.error('The logger refused:', batch.map(i => i.event));
        this.queue = this.queue.filter(i => i.event !== 'save');
      }
      if (code === 400 || code === 409) this.queue = this.queue.filter(i => !RIDE.includes(i.event));
      this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.flush(); }, code === 409 && !again ? 0 : RETRY);
      if (code === 400 || code === 409) this.engine!.sendWholeRide();
      return;
    }
    void this.flush();
  }

  private take(): Item[] {
    const batch = this.queue;
    this.queue = [];
    if (this.raw.length) { batch.push({ event: 'raw', json: `["raw",${JSON.stringify(this.raw)}]` }); this.raw = []; }
    if (this.live) { batch.push(this.live); this.live = null; }
    return batch;
  }

  /** The tab is closing: what the logger doesn't have yet goes along (a second sent twice counts once). */
  private flushOnClose() {
    const items = [...(this.busy ?? []), ...this.take()];
    if (items.length) navigator.sendBeacon?.(`/engine/push?id=${this.id}`, `[${items.map(i => i.json).join()}]`);
  }
}
