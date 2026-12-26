// Where the engine keeps its settings: the devices picked, climb feel, FTP test results, your times on
// the routes, the workout.
// With the logger they are files in config/ (backend/helper.ts). On the website they stay in this browser
// (localStorage), with the ride in progress. The website's demo ride keeps nothing.
const PREFIX = 'x2max.web.';

export interface Store { load(key: string): unknown; save(key: string, v: unknown): void }

function load(key: string): unknown {
  try { const s = localStorage.getItem(PREFIX + key); return s ? JSON.parse(s) : undefined; }
  catch { return undefined; }
}

function save(key: string, v: unknown): boolean {
  try {
    if (v === undefined || v === null) localStorage.removeItem(PREFIX + key);
    else localStorage.setItem(PREFIX + key, JSON.stringify(v));
    return true;
  } catch { return false; }                     // private mode or full: the ride still works, unsaved
}

export const browserStore = (demo: boolean): Store => (demo ? { load: () => undefined, save: () => {} } : { load, save });
