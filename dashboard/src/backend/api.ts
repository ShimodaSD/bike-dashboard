// The one way the dashboard talks to its backend, so the same pages run in both builds (backend/mode.ts):
//   logger build   GET /events (Server-Sent Events) and POST /start, /lap ... to logger/web_server.py
//   website build  the same events and paths, answered in this tab by the browser engine (web/engine.ts)
import { getEngine } from '../web/engine';
import type { DeviceRole, FeedEvents } from '../types/feed';

// The build flag itself (not WEB from ./mode), so the logger's build drops the browser engine entirely.
declare const __WEB__: boolean;

export type FeedHandlers = { [K in keyof FeedEvents]: (data: FeedEvents[K]) => void } & { error: () => void };

/** Open the live feed. rate: 0 = every trainer packet, 2 = at most 2 live updates a second. Returns close. */
export function openFeed(rate: number, h: FeedHandlers): () => void {
  if (__WEB__) return getEngine().subscribe(rate, h);
  const src = new EventSource(rate ? `/events?live=${rate}` : '/events');
  (Object.keys(h) as (keyof FeedHandlers)[]).forEach(event => {
    if (event === 'error') return;
    const fn = h[event] as (data: unknown) => void;
    src.addEventListener(event, e => fn(JSON.parse((e as MessageEvent<string>).data)));
  });
  src.onerror = () => h.error();                       // EventSource retries by itself; init clears this
  return () => src.close();
}

/** POST a command (path with its query, optional body). Resolves true when it was accepted. */
export function send(path: string, body?: string): Promise<boolean> {
  if (__WEB__) return getEngine().handle(path, body);
  return fetch(path, body === undefined ? { method: 'POST' } : { method: 'POST', body })
    .then(r => r.ok, () => false);
}

/** POST a command whose answer doesn't matter here: the feed reports what changed. */
export const post = (path: string): void => { void send(path); };

/** Where the Download .FIT link points: the logger's file, or the file this tab made. */
export const fitHref = (): string => (__WEB__ ? getEngine().fitUrl() ?? '#' : '/ride.fit');

/** Website build: open the browser's Bluetooth list for the trainer or the heart-rate device.
 * Call it straight from a click: browsers only show the list for a user's own press. */
export const pickDevice = (role: DeviceRole): Promise<void> => (__WEB__ ? getEngine().devices.pick(role) : Promise.resolve());

/** Website build: can this browser use Bluetooth at all (Chrome / Edge, not Safari or iPhone)? */
export const bluetoothMissing = (): boolean => __WEB__ && !getEngine().demo && !(typeof navigator !== 'undefined' && navigator.bluetooth);

/** Website build: the demo ride (simulated trainer and watch, ?demo in the address). */
export const isDemo = (): boolean => __WEB__ && getEngine().demo;
