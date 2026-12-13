// Small hooks shared by the dashboard.
import { useCallback, useInsertionEffect, useRef, useState } from 'react';

// A stable function that always runs the latest `fn` (what React 19's useEffectEvent does).
// For document listeners that must see current props without re-subscribing on every render.
export function useEvent<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  useInsertionEffect(() => { ref.current = fn; });
  return useCallback((...args: A) => ref.current(...args), []);
}

// A button that needs a second press within ARM_MS (Finish, Start over an unsaved ride, Clear...).
// `press(action)` arms on the first press and runs `action` on the second. A second press that
// lands within ARM_GUARD_MS of the first is a double tap, not a decision, so it is ignored.
// A key pressed twice is always a decision (F F, S S), so `fromKey` skips that guard; held-down
// key repeats are dropped before they get here (app.tsx onKey).
// Disarms by itself after ARM_MS, and when `resetKey` changes (e.g. the ride state).
export const ARM_MS = 4000, ARM_GUARD_MS = 500;
export function useArmed(resetKey?: unknown): [boolean, (action: () => void, fromKey?: boolean) => void] {
  const [arm, setArm] = useState<{ at: number; key: unknown } | null>(null);           // { at, key } while armed
  if (arm && arm.key !== resetKey) setArm(null);  // reset on key change, during render
  const armed = arm !== null && arm.key === resetKey;
  const press = (action: () => void, fromKey = false) => {
    if (!armed) {
      const a = { at: Date.now(), key: resetKey };
      setArm(a);
      setTimeout(() => setArm(cur => (cur === a ? null : cur)), ARM_MS);
      return;
    }
    if (!fromKey && Date.now() - arm!.at < ARM_GUARD_MS) return;
    setArm(null); action();
  };
  return [armed, press];
}
