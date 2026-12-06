// What the website build keeps in this browser (localStorage), in place of the logger's config/ files:
// the devices picked, climb feel, FTP test results and the ride in progress. The demo ride saves nothing.
const PREFIX = 'x2max.web.';

export function load(key: string): unknown {
  try { const s = localStorage.getItem(PREFIX + key); return s ? JSON.parse(s) : undefined; }
  catch { return undefined; }
}

export function save(key: string, v: unknown): boolean {
  try {
    if (v === undefined || v === null) localStorage.removeItem(PREFIX + key);
    else localStorage.setItem(PREFIX + key, JSON.stringify(v));
    return true;
  } catch { return false; }                     // private mode or full: the ride still works, unsaved
}
