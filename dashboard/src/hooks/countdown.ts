// A short countdown before an action (3, 2, 1, then Start), so the rider can get on the bike
// and clip in after pressing Start. Run from the press: timers set in the event handler, no effect.
// `left` is the whole seconds still to go, null when no countdown runs.
// It stops by itself when `resetKey` changes (e.g. the ride was started from another device),
// and the action only runs if this same countdown is still the current one.
import { useRef, useState } from 'react';
import { useEvent } from './hooks';

interface Run { id: number; left: number; key: unknown; action: () => void; onTick?: (left: number) => void }
export interface Countdown {
  left: number | null;
  begin: (secs: number, action: () => void, onTick?: (left: number) => void) => void;
  cancel: () => void;
}

let nextId = 1;
export function useCountdown(resetKey?: unknown): Countdown {
  const [run, setRun] = useState<Run | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  if (run && run.key !== resetKey) setRun(null);   // reset on key change, during render
  const live = run && run.key === resetKey ? run : null;

  const clear = () => { timers.current.forEach(clearTimeout); timers.current = []; };
  // the last timer: sees the latest render, so a countdown that was reset or cancelled does nothing
  const tick = useEvent((id: number, left: number) => {
    if (!live || live.id !== id) return;
    setRun({ ...live, left }); live.onTick?.(left);
  });
  const fire = useEvent((id: number) => {
    if (!live || live.id !== id) return;
    setRun(null); live.action();
  });

  const begin = (secs: number, action: () => void, onTick?: (left: number) => void) => {
    clear();
    if (secs <= 0) { setRun(null); action(); return; }
    const id = nextId++;
    setRun({ id, left: secs, key: resetKey, action, onTick });
    onTick?.(secs);
    for (let i = 1; i < secs; i++) timers.current.push(setTimeout(() => tick(id, secs - i), i * 1000));
    timers.current.push(setTimeout(() => fire(id), secs * 1000));
  };
  const cancel = () => { clear(); setRun(null); };
  return { left: live ? live.left : null, begin, cancel };
}
