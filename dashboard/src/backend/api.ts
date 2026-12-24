// The one way the dashboard's pages talk to the ride. In the engine tab (always, on the website) that is
// the browser engine in this same tab; on a phone or a second tab it is the logger, which passes the
// feed and the buttons on to the engine tab (backend/helper.ts).
import { useSyncExternalStore } from 'react';
import { Engine } from '../engine/engine';
import type { DeviceRole, FeedEvents } from '../types/feed';
import { HelperLink, type Host } from './helper';

// The build flag itself (not WEB from ./mode), so each build drops what it doesn't use.
declare const __WEB__: boolean;

export type FeedHandlers = { [K in keyof FeedEvents]: (data: FeedEvents[K]) => void } & { error: () => void };

let webEngine: Engine | null = null;
let helper: HelperLink | null = null;

/** Website: the one engine of this tab, started on first use. */
function getEngine(): Engine {
  if (!webEngine) {
    webEngine = new Engine(new URLSearchParams(location.search).has('demo'));
    webEngine.start();
  }
  return webEngine;
}
/** Logger: this tab's connection to it, opened on first use. */
const link = () => (helper ??= new HelperLink());
/** The engine, when it runs in this tab. */
const engineHere = (): Engine | null => (__WEB__ ? getEngine() : link().engine);

/** Open the live feed. rate: 0 = every trainer packet, 2 = at most 2 live updates a second. Returns close. */
export const openFeed = (rate: number, h: FeedHandlers): (() => void) =>
  (__WEB__ ? getEngine().subscribe(rate, h) : link().subscribe(rate, h));

/** A command (a path with its query, optional body). Resolves true when it was accepted. */
export function send(path: string, body?: string): Promise<boolean> {
  const engine = path === '/quit' ? null : engineHere();      // stopping the logger is the logger's own job
  if (engine) return engine.handle(path, body);
  return fetch(path, body === undefined ? { method: 'POST' } : { method: 'POST', body })
    .then(r => r.ok, () => false);
}

/** A command whose answer doesn't matter here: the feed reports what changed. */
export const post = (path: string): void => { void send(path); };

/** Where the Download .FIT link points: the file this tab made, or the logger's copy. */
export const fitHref = (): string => engineHere()?.fitUrl() ?? (__WEB__ ? '#' : '/ride.fit');

/** Open the browser's Bluetooth list for the trainer or the heart-rate device.
 * Call it straight from a click: browsers only show the list for a user's own press. */
export const pickDevice = (role: DeviceRole): Promise<void> => engineHere()?.devices.pick(role) ?? Promise.resolve();

const hasBluetooth = () => typeof navigator !== 'undefined' && !!navigator.bluetooth;
/** The simulated trainer and watch (?demo on the website, --demo with the logger). */
export const isDemo = (): boolean => !!engineHere()?.demo;
/** Can devices be connected from this tab? Not on a phone, a second tab, Safari or Firefox. */
export const canConnect = (): boolean => !!engineHere() && (isDemo() || hasBluetooth());
/** Could this browser run the ride, if no other tab did? */
export const canRunRide = hasBluetooth;

const WEB_HOST: Host = { here: true, running: true };
/** Where the ride runs: in this tab, in another one, or nowhere yet (null: not known yet). */
export const useHost = (): Host | null =>
  useSyncExternalStore(cb => (__WEB__ ? () => {} : link().onHost(cb)), () => (__WEB__ ? WEB_HOST : link().host));
