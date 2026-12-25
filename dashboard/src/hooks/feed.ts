// The live feed (backend/api.ts: from the engine in this tab, or through the logger), as an external store read with useSyncExternalStore.
// The feed opens with the first subscriber and closes with the last; changing the rate
// reopens it. The ride history can be hours long, so it is one array that grows in place and
// `version` bumps on each change (components that need it memoize on `version`).
import { useCallback, useSyncExternalStore } from 'react';
import type { LiveValues, Sample, Status } from '../types/feed';
import { openFeed } from '../backend/api';
import { keepRideWorkout } from './ride-workout';

// Instant numbers older than this are ignored (trainer stopped sending).
export const FRESH_MS = 2500;
const RECENT_MS = 6000;                  // instant numbers kept for 3 s / 5 s power

// The latest `live` packet, stamped with when it arrived here.
export interface LiveNow extends LiveValues { at: number }
export interface RecentPower { at: number; p: number }

export interface FeedSnapshot {
  hist: Sample[];                        // grows in place; see `version`
  laps: number[];
  status: Partial<Status>;               // {} until the first init
  online: boolean;
  version: number;
  preview: LiveValues | null;
  now: LiveNow | null;
  recent: RecentPower[];
}

// A status event carries everything (the loaded workout, FTP results, devices ...) even when only the
// grade changed. Parts that say the same as before keep their old object, so what is memoized on them
// (the charts) isn't drawn again.
export function keepSame(prev: Partial<Status>, next: Status): Status {
  const out = { ...next } as Record<string, unknown>, old = prev as Record<string, unknown>;
  for (const k in out) if (JSON.stringify(out[k]) === JSON.stringify(old[k])) out[k] = old[k];
  return out as unknown as Status;
}

function createFeed() {
  const hist: Sample[] = [], recent: RecentPower[] = [];
  let snap: FeedSnapshot = { hist, laps: [0], status: {}, online: true, version: 0, preview: null, now: null, recent };
  const listeners = new Set<() => void>();
  let closeFeed: (() => void) | null = null, rate: number | null = null;

  const set = (patch: Partial<FeedSnapshot>) => { snap = { ...snap, ...patch }; listeners.forEach(l => l()); };

  function open() {
    closeFeed = openFeed(rate ?? 0, {
      live: v => {
        const at = Date.now();
        recent.push({ at, p: v.power_w });
        while (recent.length && at - recent[0].at > RECENT_MS) recent.shift();
        set({ now: { ...v, at } });
      },
      init: d => {
        keepRideWorkout(d.status);
        hist.length = 0; hist.push(...d.history);
        set({ laps: d.laps, status: keepSame(snap.status, d.status), online: true, version: snap.version + 1 });
      },
      sample: s => {
        if (s.t === hist.length) { hist.push(s); set({ version: snap.version + 1 }); }
        else if (s.t > hist.length) { close(); open(); }        // missed samples: resync via init
      },
      preview: p => set({ preview: p }),
      laps: laps => set({ laps, version: snap.version + 1 }),
      status: status => { keepRideWorkout(status); set({ status: keepSame(snap.status, status) }); },
      error: () => { if (snap.online) set({ online: false }); },
    });
  }
  function close() { if (closeFeed) { closeFeed(); closeFeed = null; } }

  return {
    get: () => snap,
    subscribe(r: number, cb: () => void) {
      listeners.add(cb);
      if (!closeFeed || r !== rate) { close(); rate = r; open(); }
      return () => { listeners.delete(cb); if (!listeners.size) close(); };
    },
  };
}

const feed = createFeed();

// rate: 0 = every trainer packet, 2 = at most 2 live updates a second (phones).
export function useLiveFeed(rate: number): FeedSnapshot {
  const subscribe = useCallback((cb: () => void) => feed.subscribe(rate, cb), [rate]);
  return useSyncExternalStore(subscribe, feed.get);
}
