// Racing your best time on a route: the hook that follows this run and saves it at the top, the words
// about it, and the list of your times on the Routes page.
import { useEffect, useEffectEvent, useMemo } from 'react';
import { post, send } from '../backend/api';
import { useArmed } from '../hooks/hooks';
import type { ClimbTimes, RideStatus, Sample } from '../types/feed';
import { fmtT } from '../util/ride';
import { climbId, fmtGap, gapWord, raceNow, routeSplits, type Race } from './race';
import type { RouteAt, RouteData, SpeedFrom } from './route';

interface RaceInput {
  route: RouteData | null; at: RouteAt | null; hist: Sample[]; from: number; kg: number; speedFrom: SpeedFrom;
  ride: Partial<RideStatus>; climbs: ClimbTimes[] | undefined;
}
export function useRace({ route, at, hist, from, kg, speedFrom, ride, climbs }: RaceInput): Race | null {
  const id = useMemo(() => (route ? climbId(route, speedFrom) : null), [route, speedFrom]);
  const key = ride.start ? `${ride.start}@${from}` : null;            // one run: this ride, from this second
  // At the top, while recording: the run goes to the engine, which keeps it once (another screen or a
  // reload may send it again).
  const save = useEffectEvent(() => {
    const splits = route && routeSplits(route, hist, from, kg, speedFrom);
    if (splits) void send('/climb/run', JSON.stringify({ id, name: route.name, total: route.total, splits,
      run: { key, date: new Date().toISOString(), secs: splits[splits.length - 1] } }));
  });
  const reached = ride.state === 'recording' && !!at?.done;
  useEffect(() => { if (reached && id && key) save(); }, [reached, id, key]);
  if (!route) return null;
  return raceNow(route, at, climbs?.find(c => c.id === id) ?? null, key);
}

/** "12 s ahead of your best", "1:05 behind your best". */
export function Gap({ race }: { race: Race | null }) {
  if (race?.gap == null) return null;
  const word = gapWord(race.gap);
  return <span className={'rp-gap ' + word}>{word === 'level' ? <><b>Level</b> with your best</> : <><b>{fmtGap(race.gap)} {word}</b> {word === 'ahead' && 'of '}your best</>}</span>;
}

/** At the top: this run against the best of the others. */
export function doneWords(secs: number, race: Race | null): string {
  if (race?.prev == null) return 'Your first time on this route: next time you race it.';
  const by = Math.round(race.prev - secs);
  return by > 0 ? `A new best, ${fmtGap(by)} faster than before.`
    : by === 0 ? 'Exactly your best time.' : `${fmtGap(by)} slower than your best, ${fmtT(race.prev)}.`;
}

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function YourTimes({ race, speedFrom }: { race: Race; speedFrom: SpeedFrom }) {
  const { times } = race;
  const [armed, press] = useArmed(times?.id);
  return (
    <section className="panel rp-times" aria-labelledby="rp-times-h">
      <div className="rp-times-head">
        <h3 id="rp-times-h">Your times</h3>
        {times && <button className={'quiet' + (armed ? ' armed' : '')} onClick={() => press(() => post(`/climb/clear?id=${encodeURIComponent(times.id)}`))}>
          {armed ? 'Press again to clear' : 'Clear times'}</button>}
      </div>
      {times ? <>
        <ol>{times.runs.map((r, i) => <li key={r.key}>
          <b>{fmtT(r.secs)}</b>
          <span>{fmtDate(r.date)}</span>
          <span className="rp-off">{i ? `+${fmtGap(r.secs - times.runs[0].secs)}` : 'Best'}</span>
        </li>)}</ol>
        <p className="help">Your best rides along as a ghost: the hollow dot on the profile shows where it was at this point of the ride.
          {times.runs.length >= 10 && ' Your 10 fastest are kept.'}</p>
      </> : <p className="help">Ride this route to the end and your time is kept here. Next time you race it: a ghost on the profile
        shows where your best ride was, and how many seconds you are ahead or behind.</p>}
      <p className="help">Pauses don’t count. {speedFrom === 'virtual' ? 'Times with the trainer’s own speed reading are kept apart: it ignores the grade.'
        : 'Times with the virtual speed are kept apart: the trainer’s own reading ignores the grade.'}</p>
    </section>
  );
}
