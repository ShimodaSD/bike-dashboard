// Mini view: ride time, speed, heart rate and cadence in a small window of their own, to keep on
// screen over a video or another app while riding. Numbers only, no charts.
//
// Chrome and Edge open it with the Document Picture-in-Picture API, which stays on top of every
// other window. Other browsers get a small popup window (it stays open, but not on top).
// Either way the window is same-origin and empty: the app copies its styles into it and renders
// the numbers there with a React portal, from the same live feed, so nothing extra is fetched.
import { useSyncExternalStore, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { fmtT, nz } from '../util/ride';
import type { LiveValues, RideState } from '../types/feed';

// The open mini window, as a tiny external store (it opens from a click and closes on its own).
let win: Window | null = null;
const listeners = new Set<() => void>();
const setWin = (w: Window | null) => { win = w; listeners.forEach(l => l()); };
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
const getWin = () => win;
export const useMiniWindow = () => useSyncExternalStore(subscribe, getWin, () => null);

interface DocumentPip { requestWindow(opts: { width: number; height: number }): Promise<Window> }
const docPip = () => (window as Window & { documentPictureInPicture?: DocumentPip }).documentPictureInPicture;

const SIZE = { width: 520, height: 130 };   // one row of four numbers; the user can resize it
let unloadHooked = false;

export async function openMini() {
  if (win) { win.focus(); return; }
  let w: Window | null = null;
  const pip = docPip();
  try {
    w = pip ? await pip.requestWindow(SIZE)
            : window.open('', 'x2max-mini', `popup,width=${SIZE.width},height=${SIZE.height + 40}`);
  } catch { w = null; }                    // blocked or refused: nothing opens
  if (!w) return;
  const doc = w.document;
  doc.head.replaceChildren(...[...document.querySelectorAll('style, link[rel=stylesheet]')].map(n => n.cloneNode(true)));
  doc.body.replaceChildren();              // a popup left over from before a reload
  doc.title = 'Bike · mini';
  doc.documentElement.lang = 'en';
  doc.documentElement.classList.add('mini-doc');
  w.addEventListener('pagehide', () => { if (win === w) setWin(null); });
  // A plain popup would outlive the dashboard with frozen numbers; Picture-in-Picture closes by itself.
  if (!unloadHooked) { unloadHooked = true; window.addEventListener('pagehide', () => win?.close()); }
  setWin(w);
}
export const closeMini = () => win?.close();

const Icon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
    <rect x="8" y="8" width="5" height="4" rx="1" fill="currentColor" />
  </svg>
);

/** The Pop out button for the header (desktop only: phones have no floating windows). */
export function MiniButton() {
  const open = !!useMiniWindow();
  return (
    <button className={'mini-btn' + (open ? ' on' : '')} onClick={open ? closeMini : openMini} aria-pressed={open}
            title={open ? 'Close the mini window' : 'Ride time, speed, heart rate and cadence in a small window that stays on top'}>
      <Icon /><span className="mini-word">{open ? 'Close mini' : 'Pop out'}</span>
    </button>
  );
}

export interface MiniProps {
  mode: RideState; paused: boolean;
  seconds: number;                 // recorded seconds (the ride time)
  live: LiveValues | null | undefined;
}

// Each cell sizes its number to fit itself (container query units), so all four numbers stay
// whole at any window size: --chars is how wide the number and its unit are, in digits.
const MiniCell = ({ k, label, value, unit }: { k: string; label: string; value: string; unit?: string }) => (
  <div className={'mini-cell ' + k} style={{ '--chars': Math.max(value.length, 3) + (unit ? 1.4 : 0) } as CSSProperties}>
    <div className="mini-label">{label}</div>
    <div className="mini-value">{value}{unit && <span className="mini-unit">{unit}</span>}</div>
  </div>
);

// Speed and cadence of 0 are real readings (stopped); a dash means no data. Heart rate 0 is no data.
const num = (v: number | null | undefined, digits = 0, zero = true) =>
  (nz(v) && (zero ? v >= 0 : v > 0) ? v.toFixed(digits) : '–');

export function MiniView({ mode, paused, seconds, live }: MiniProps) {
  const timeLabel = paused ? 'Paused' : mode === 'finished' ? 'Finished' : 'Time';
  return (
    <main className={'mini ' + mode + (paused ? ' paused' : '')}>
      <MiniCell k="time" label={timeLabel} value={mode === 'ready' ? '0:00' : fmtT(seconds)} />
      <MiniCell k="speed" label="Speed" unit="km/h" value={num(live?.speed_kmh, 1)} />
      <MiniCell k="hr" label="HR" unit="bpm" value={num(live?.heart_rate_bpm, 0, false)} />
      <MiniCell k="cad" label="Cadence" unit="rpm" value={num(live?.cadence_rpm)} />
    </main>
  );
}

/** Renders the mini view into the mini window while it is open. */
export function MiniPortal(props: MiniProps) {
  const w = useMiniWindow();
  return w ? createPortal(<MiniView {...props} />, w.document.body) : null;
}
