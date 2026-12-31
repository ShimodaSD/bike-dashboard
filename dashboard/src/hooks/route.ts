// The page shown, from the URL hash: the live dashboard (no hash), Training, Plan, Routes, Stats, Past rides,
// Devices or Settings. The hash is an outside store (back / forward, links, another tab's link), read with
// useSyncExternalStore. The logger keeps recording whichever page is open.
// Where the browser has View Transitions, the page change is a short cross-fade (none when the system
// asks for reduced motion): the transition snapshots the old page, React renders the new one inside it.
import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { WEB } from '../backend/mode';

export type Route = 'live' | 'train' | 'plan' | 'route' | 'stats' | 'rides' | 'devices' | 'settings';
export const RIDES_HASH = '#rides';

// `short`: the tab's label on a phone, where the tabs share one row (the full label stays its name).
// Plan asks Claude through the logger, so the website build has no such page.
export const PAGES: readonly { route: Route; hash: string; label: string; short?: string }[] = [
  { route: 'live', hash: '#', label: 'Live' },
  { route: 'train', hash: '#train', label: 'Training', short: 'Train' },
  ...(WEB ? [] : [{ route: 'plan', hash: '#plan', label: 'Plan' } as const]),
  { route: 'route', hash: '#route', label: 'Routes' },
  { route: 'stats', hash: '#stats', label: 'Stats' },
  { route: 'rides', hash: RIDES_HASH, label: 'Past rides', short: 'Rides' },
  { route: 'devices', hash: '#devices', label: 'Devices' },
  { route: 'settings', hash: '#settings', label: 'Settings' },
];

const listeners = new Set<() => void>();
const notify = () => listeners.forEach(l => l());
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
function onHashChange() {
  if (!document.startViewTransition || reducedMotion() || document.visibilityState !== 'visible') { notify(); return; }
  document.startViewTransition(() => { flushSync(notify); });
}
const subscribe = (cb: () => void) => {
  if (!listeners.size) window.addEventListener('hashchange', onHashChange);
  listeners.add(cb);
  return () => { listeners.delete(cb); if (!listeners.size) window.removeEventListener('hashchange', onHashChange); };
};
const read = (): Route => PAGES.find(p => p.hash === window.location.hash && p.route !== 'live')?.route ?? 'live';

export function useRoute(): Route {
  return useSyncExternalStore(subscribe, read, () => 'live');
}

/** Back to the live numbers (Start, a new FTP test). */
export const goLive = () => { if (window.location.hash) window.location.hash = ''; };
