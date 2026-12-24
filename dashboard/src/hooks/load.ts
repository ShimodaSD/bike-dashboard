// Something read once from outside (the logger's saved rides, one ride's file) as an external store,
// read with useSyncExternalStore: reading starts when the component shows up with a key and again
// when the key changes, and an answer that comes after the key changed or the page closed is dropped.
import { useCallback, useState, useSyncExternalStore } from 'react';

export type Load<T> = { state: 'off' } | { state: 'loading' } | { state: 'error'; msg: string } | { state: 'done'; data: T };
const OFF = { state: 'off' } as const, LOADING = { state: 'loading' } as const;

function createLoader<T>() {
  let got: { key: string; value: Load<T> } | null = null;     // the last answer, and the key it belongs to
  return {
    get: () => got,
    start(key: string, load: () => Promise<T>, keep: boolean, changed: () => void) {
      let live = true;
      if (!keep) got = null;
      const settle = (value: Load<T>) => { if (live) { got = { key, value }; changed(); } };
      load().then(data => settle({ state: 'done', data }),
                  (e: unknown) => settle({ state: 'error', msg: e instanceof Error ? e.message : String(e) }));
      return () => { live = false; };
    },
  };
}

// key: what to read (null: nothing, state 'off'). `load` runs once per key, as it was when the key came
// in; it throws an Error with the text to show. keep: while a new key loads, stay on the last answer.
export function useLoad<T>(key: string | null, load: () => Promise<T>, keep = false): Load<T> {
  const [loader] = useState(createLoader<T>);
  const subscribe = useCallback((changed: () => void) => (key === null ? () => {} : loader.start(key, load, keep, changed)),
    [loader, key, keep]); // eslint-disable-line react-hooks/exhaustive-deps -- `load` is read once per key
  const got = useSyncExternalStore(subscribe, loader.get);
  if (key === null) return OFF;
  return got && (keep || got.key === key) ? got.value : LOADING;
}
