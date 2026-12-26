// Past rides page (#rides): the training log (fitness, fatigue, form, efficiency, power curve) over every ride
// recorded on this computer and on Garmin Connect, and the list of those rides: pick one for its
// Ride review (and Ask Claude). The logger reads the ride folders (logger/training_log.py) and asks
// Garmin through the Personal API (logger/garmin_rides.py). Or review a file from this computer.
import { useMemo, useRef, useState } from 'react';
import type { CoachStatus } from '../types/coach';
import type { FtpResult } from '../types/feed';
import type { HrSettings } from '../hr/zones';
import { FileResult, ReviewFile, type Rider } from '../import/review-file';
import { parseCsv, parseFit, toRide, type RideFile } from '../import/ridefile';
import { PageHead } from '../nav/nav';
import { fitFromCsv } from '../engine/fit';
import { useLoad } from '../hooks/load';
import { useStored } from '../hooks/stored';
import { ESTIMATED, FTP_SOURCE_DEFAULT, dayOf, entries, loadByDay, powerCurve, type Entry, type FtpSource,
  type GarminLogRide, type LogRide } from '../log/load';
import { efficiencyTrend } from '../log/efficiency';
import { TrainingLog } from '../log/training-log';
import { downloadBlob } from '../util/download';

type Picked = { key: string; state: 'loading' } | { key: string; state: 'error'; msg: string } | { key: string; state: 'done'; ride: RideFile; ftp: number | null; csv?: string };

async function errorOf(res: Response) {
  const data = await res.json().catch(() => null) as { error?: string } | null;
  return data?.error || `The logger answered ${res.status}.`;
}
async function rowsOf<T>(url: string): Promise<T[]> {
  const res = await fetch(url).catch(() => null);
  const data = res?.ok ? await res.json().catch(() => null) as { rides?: T[] } | null : null;
  if (!res || (res.ok && !data)) throw new Error('The dashboard lost contact with the logger.');
  if (!res.ok) throw new Error(await errorOf(res));
  if (!Array.isArray(data!.rides)) throw new Error('The logger sent no rides.');
  return data!.rides;
}

const fmtWhen = (d: Date) => d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
// A ride recorded here, as a .FIT made again from its CSV: also for a ride whose tab closed before Finish.
function downloadFit(csv: string) {
  const { name, bytes } = fitFromCsv(csv);
  downloadBlob(new Blob([bytes as BlobPart], { type: 'application/vnd.ant.fit' }), name);
}
const PAGE = 15;
const NONE_HERE: LogRide[] = [], NONE_GARMIN: GarminLogRide[] = [], NO_RESULTS: FtpResult[] = [];

export interface LogProps { setFtp: (v: number) => void; results: FtpResult[]; hr: HrSettings }

// garmin: false in the website build (no logger): only a ride file from this computer.
export function PastRides({ rider, coach, garmin = true, log }: { rider: Rider; coach?: CoachStatus; garmin?: boolean; log?: LogProps }) {
  const [reload, setReload] = useState(0);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [src, setSrc] = useStored<FtpSource>('logFtpSource', FTP_SOURCE_DEFAULT);
  const resultRef = useRef<HTMLDivElement>(null);
  const useGarmin = garmin && !!coach?.garmin;

  // The log is read from the logger when the page opens, and on Refresh (the rides shown stay meanwhile).
  const local = useLoad(garmin ? `log ${reload}` : null, () => rowsOf<LogRide>('/log'), true);
  const garminUrl = `/log/garmin${reload ? '?refresh=1' : ''}`;
  const remote = useLoad(useGarmin ? `garmin ${reload}` : null, () => rowsOf<GarminLogRide>(garminUrl));

  const rides = local.state === 'done' ? local.data : NONE_HERE;
  const garminRows = remote.state === 'done' ? remote.data : NONE_GARMIN;
  const results = log?.results ?? NO_RESULTS, hr = log?.hr ?? null, ftp = rider.ftp;
  const list = useMemo(() => entries(rides, garminRows, { results, src, ftp, hr }), [rides, garminRows, results, src, ftp, hr]);
  const today = dayOf(new Date());                    // a new day moves the chart on
  const days = useMemo(() => loadByDay(list, today, 90), [list, today]);
  const efficiency = useMemo(() => efficiencyTrend(list, today), [list, today]);
  const curve = useMemo(() => powerCurve(rides, new Date(`${today}T23:59:59`)), [rides, today]);
  const estimated = list.filter(e => e.how && ESTIMATED.includes(e.how) && e.how !== 'hr').length;

  const pick = (e: Entry) => {
    setPicked({ key: e.key, state: 'loading' });
    const settle = (p: Picked) => setPicked(cur => (cur && cur.key === e.key ? p : cur));   // a later pick wins
    const url = e.ride ? `/log/ride.csv?id=${encodeURIComponent(e.ride.id)}` : `/garmin/activity.fit?id=${e.garmin!.id}`;
    fetch(url)
      .then(async res => {
        if (!res.ok) return settle({ key: e.key, state: 'error', msg: await errorOf(res) });
        const csv = e.ride ? await res.text() : undefined;
        const ride = csv != null ? toRide(`${e.name}, ${fmtWhen(e.when)}`, parseCsv(csv)) : toRide(e.name, parseFit(await res.arrayBuffer()));
        settle({ key: e.key, state: 'done', ride, ftp: e.ftp, csv });
        requestAnimationFrame(() => resultRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }));
      })
      .catch((err: unknown) => settle({ key: e.key, state: 'error', msg: err instanceof Error ? err.message : 'The ride could not be read.' }));
  };

  if (!garmin) return (
    <section className="page past" aria-labelledby="past-h">
      <PageHead id="past-h" title="Past rides">Review a ride file from this computer: a .FIT you downloaded here, or one from Garmin, Strava or Zwift.
        The training log needs the logger on a Mac, which keeps your rides.</PageHead>
      <div className="panel past-list"><ReviewFile rider={rider} coach={coach} /></div>
    </section>
  );

  const garminNote = remote.state === 'error' ? `Garmin rides aren't counted: ${remote.msg}`
    : coach && !coach.garmin ? 'Only rides recorded here are counted. Add GARMIN_API_KEY to the .env file to count your outdoor rides too.' : null;
  return (
    <section className="page past" aria-labelledby="past-h">
      <PageHead id="past-h" title="Past rides">Your training over time, and every ride with its review: recorded here or on Garmin Connect.</PageHead>
      {local.state === 'error' ? <p className="note err" role="alert">{local.msg} <button onClick={() => setReload(n => n + 1)}>Try again</button></p>
        : local.state === 'loading' ? <p className="past-empty" role="status">Reading your rides…</p>
        : <TrainingLog days={days} efficiency={efficiency} curve={curve} ftp={rider.ftp} setFtp={log?.setFtp ?? (() => {})} src={src} setSrc={setSrc}
                       estimated={estimated} note={garminNote} />}
      <div className="past-grid">
        <div className="panel past-list">
          <div className="pl-head">
            <h3>Rides</h3>
            <button className="quiet" onClick={() => setReload(n => n + 1)} disabled={local.state === 'loading' || remote.state === 'loading'}>Refresh</button>
          </div>
          {remote.state === 'loading' && <p className="help" role="status">Asking Garmin for your outdoor rides…</p>}
          {local.state === 'done' && !list.length
            ? <p className="help">No rides yet. Rides you record here (5 minutes or more) show up in this list{useGarmin ? ', with your Garmin rides' : ''}.</p>
            : <ul className="pl-rides">
                {list.slice(0, shown).map(e => {
                  const on = picked?.key === e.key;
                  return <li key={e.key}>
                    <button className={on ? 'on' : ''} aria-pressed={on} onClick={() => pick(e)}>
                      <span className="pl-name">{e.name}<small>{fmtWhen(e.when)}</small></span>
                      <span className="pl-nums">
                        <span className={'pl-src ' + e.from}>{e.from === 'here' ? 'Trainer' : 'Garmin'}</span>
                        {e.secs ? <span>{Math.round(e.secs / 60)} min</span> : null}
                        {e.km ? <span>{e.km.toFixed(1)} km</span> : null}
                        {e.np_w ? <span>NP {Math.round(e.np_w)} W</span> : null}
                        {e.tss != null ? <span>Load {Math.round(e.tss)}{e.how && ESTIMATED.includes(e.how)
                          ? <abbr title={e.how === 'hr' ? 'From heart rate: no power' : 'With today’s FTP: no FTP test that early'}> est.</abbr> : null}</span>
                          : <span className="pl-none">no load</span>}
                      </span>
                    </button>
                  </li>;
                })}
              </ul>}
          {list.length > shown && <button className="quiet" onClick={() => setShown(s => s + PAGE)}>Show {Math.min(PAGE, list.length - shown)} more</button>}
          <details className="pl-file">
            <summary>Or review a ride file from this computer</summary>
            <ReviewFile rider={rider} coach={coach} />
          </details>
        </div>
        <div className="past-result" ref={resultRef}>
          {!picked ? <p className="past-empty">Pick a ride to see its review.</p>
            : picked.state === 'loading' ? <p className="past-empty" role="status">Opening the ride…</p>
            : picked.state === 'error' ? <p className="note err" role="alert">{picked.msg}</p>
            : <div className="review-file">
                {picked.csv && <div className="inline"><button onClick={() => downloadFit(picked.csv!)}>Download .FIT</button></div>}
                <FileResult ride={picked.ride} rider={picked.ftp ? { ...rider, ftp: picked.ftp } : rider} coach={coach} /></div>}
        </div>
      </div>
    </section>
  );
}
