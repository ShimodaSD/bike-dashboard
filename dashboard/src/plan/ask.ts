// The question to Claude for a training plan, kept outside the page: an answer takes up to a minute or two
// and is paid for, so it must not be lost when the rider looks at another page meanwhile. The plan itself
// goes to localStorage (hooks/stored.ts), like saved workouts.
import { useSyncExternalStore } from 'react';
import { askLogger } from '../backend/coach';
import { readStored, writeStored } from '../hooks/stored';
import { readLog } from '../log/context';
import type { PlanResult } from '../types/coach';
import { planQuestion, savedPlan, type PlanPrefs, type Rider } from './plan';

export type Ask = { state: 'idle' } | { state: 'asking' } | { state: 'error'; msg: string } | { state: 'done' };

let ask: Ask = { state: 'idle' };
const listeners = new Set<() => void>();
const set = (next: Ask) => { ask = next; listeners.forEach(l => l()); };
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };

export const useAsk = (): Ask => useSyncExternalStore(subscribe, () => ask);

/** Ask for a plan. Resolves true once the new plan is stored; a failed question keeps the old plan. */
export async function askPlan(prefs: PlanPrefs, note: string, rider: Rider, garmin: boolean): Promise<boolean> {
  if (ask.state === 'asking') return false;
  set({ state: 'asking' });
  try {
    const log = await readLog(garmin), now = new Date();
    const question = planQuestion(prefs, note, rider, readStored<number | null>('ftp', null) != null, log, now);
    const res = await askLogger<PlanResult>('/coach/plan', question, 'plan');
    writeStored('trainingPlan', savedPlan(res, prefs.scope, question.days.map(d => d.date), !!log, +now));
    writeStored('planNote', '');                       // it was about this plan
    set({ state: 'done' });
    return true;
  } catch (e) {
    set({ state: 'error', msg: e instanceof Error ? e.message : 'Something went wrong.' });
    return false;
  }
}
