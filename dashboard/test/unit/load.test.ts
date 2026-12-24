// useLoad: reads once per key, drops answers that come too late, keeps the last one when asked.
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useLoad } from '../../src/hooks/load';

// a load whose answers the test gives, by key
function setup(keep = false) {
  const waiting: Record<string, { ok: (v: string) => void; fail: (e: Error) => void }> = {};
  const load = vi.fn((k: string) => new Promise<string>((ok, fail) => { waiting[k] = { ok, fail }; }));
  const hook = renderHook(({ k }: { k: string | null }) => useLoad(k, () => load(k!), keep), { initialProps: { k: 'a' as string | null } });
  const answer = (k: string, v: string | Error) => act(async () => { if (v instanceof Error) waiting[k].fail(v); else waiting[k].ok(v); });
  return { ...hook, load, answer, go: (k: string | null) => hook.rerender({ k }) };
}

describe('useLoad', () => {
  it('loading, then done; renders in between do not read again', async () => {
    const h = setup();
    expect(h.result.current).toEqual({ state: 'loading' });
    h.go('a');
    await h.answer('a', 'A');
    expect(h.result.current).toEqual({ state: 'done', data: 'A' });
    expect(h.load).toHaveBeenCalledTimes(1);
  });

  it('a late answer for the previous key is dropped', async () => {
    const h = setup();
    h.go('b');
    await h.answer('b', 'B');
    await h.answer('a', 'A');
    expect(h.result.current).toEqual({ state: 'done', data: 'B' });
  });

  it('an error says why; the same key reads again after null', async () => {
    const h = setup();
    await h.answer('a', new Error('no rides'));
    expect(h.result.current).toEqual({ state: 'error', msg: 'no rides' });
    h.go(null);
    expect(h.result.current).toEqual({ state: 'off' });
    h.go('a');
    expect(h.result.current).toEqual({ state: 'loading' });
    expect(h.load).toHaveBeenCalledTimes(2);
  });

  it('keep: stays on the last answer while the next key loads', async () => {
    const h = setup(true);
    await h.answer('a', 'A');
    h.go('b');
    expect(h.result.current).toEqual({ state: 'done', data: 'A' });
    await h.answer('b', 'B');
    expect(h.result.current).toEqual({ state: 'done', data: 'B' });
  });
});
