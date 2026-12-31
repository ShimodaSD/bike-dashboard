// The training log for Ask Claude and the Plan page, gathered when it is needed: the rides from the
// logger (and Garmin's outdoor rides when Garmin is set up), measured the same way as on Past rides
// (the FTP source, FTP and heart-rate settings saved in this browser). Nothing here blocks asking:
// if the log can't be read the question goes without it.
import { readStored } from '../hooks/stored';
import { HR_DEFAULT, type HrSettings } from '../hr/zones';
import type { FtpResult } from '../types/feed';
import { FTP_SOURCE_DEFAULT, dayOf, entries, loadByDay, logContext, type Entry, type FtpSource, type GarminLogRide,
  type LogContext, type LogRide } from './load';

async function json<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url);
    return res.ok ? await res.json() as T : null;
  } catch {
    return null;
  }
}

export interface LogNow { list: Entry[]; rides: LogRide[]; results: FtpResult[] }
/** Every ride with its load, newest first, and the FTP tests. null: the logger couldn't be read. */
export async function readLog(garmin: boolean): Promise<LogNow | null> {
  const [log, out] = await Promise.all([
    json<{ rides?: LogRide[]; ftp_tests?: FtpResult[] }>('/log'),
    garmin ? json<{ rides?: GarminLogRide[] }>('/log/garmin') : Promise.resolve(null),
  ]);
  if (!log || !Array.isArray(log.rides)) return null;
  const results = log.ftp_tests ?? [];
  const ctx = { results, src: readStored<FtpSource>('logFtpSource', FTP_SOURCE_DEFAULT),
                ftp: readStored('ftp', 200), hr: readStored<HrSettings>('hrZones', HR_DEFAULT) };
  return { list: entries(log.rides, Array.isArray(out?.rides) ? out.rides : [], ctx), rides: log.rides, results };
}

export async function trainingLogNow(garmin: boolean, now = new Date()): Promise<LogContext | null> {
  const list = (await readLog(garmin))?.list;
  return list?.length ? logContext(list, loadByDay(list, dayOf(now)), now) : null;
}
