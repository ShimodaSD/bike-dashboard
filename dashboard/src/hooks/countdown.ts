// A short countdown before an action (3, 2, 1, then Start), so the rider can get on the bike
// and clip in after pressing Start. Run from the press: timers set in the event handler, no effect.
// `left` is the whole seconds still to go, null when no countdown runs.
// It stops by itself when `resetKey` changes (e.g. the ride was started from another device): whatever
// shows the countdown goes away, and its ref cleanup calls `clear` (header/start-countdown.tsx).
import { useCallback, useRef, useState } from 'react';

interface Run { left: number; key: unknown }
export interface Countdown {
  left: number | null;
  begin: (secs: number, action: () => void, onTick?: (left: number) => void) => void;
  cancel: () => void;
  clear: () => void;                     // stops the timers; stable, so it can be a ref's cleanup
}

export function useCountdown(resetKey?: unknown): Countdown {
  const [run, setRun] = useState<Run | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  if (run && run.key !== resetKey) setRun(null);   // reset on key change, during render
  const live = run && run.key === resetKey ? run : null;

  const clear = useCallback(() => { timers.current.forEach(clearTimeout); timers.current = []; }, []);
  const begin = (secs: number, action: () => void, onTick?: (left: number) => void) => {
    clear();
    if (secs <= 0) { setRun(null); action(); return; }
    setRun({ left: secs, key: resetKey });
    onTick?.(secs);
    for (let i = 1; i < secs; i++) timers.current.push(setTimeout(() => { setRun(r => r && { ...r, left: secs - i }); onTick?.(secs - i); }, i * 1000));
    timers.current.push(setTimeout(() => { setRun(null); action(); }, secs * 1000));
  };
  const cancel = () => { clear(); setRun(null); };
  return { left: live ? live.left : null, begin, cancel, clear };
}
