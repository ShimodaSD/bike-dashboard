// The training log for Ask Claude, gathered when the rider presses the button: the rides from the
// logger (and Garmin's outdoor rides when Garmin is set up), measured the same way as on Past rides
// (the FTP source, FTP and heart-rate settings saved in this browser). Nothing here blocks asking:
// if the log can't be read the question goes without it.
import { readStored } from '../hooks/stored';
import { HR_DEFAULT, type HrSettings } from '../hr/zones';
import type { FtpResult } from '../types/feed';
import { FTP_SOURCE_DEFAULT, dayOf, entries, loadByDay, logContext, type FtpSource, type GarminLogRide, type LogContext,
  type LogRide } from './load';

async function json<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url);
    return res.ok ? await res.json() as T : null;
  } catch {
    return null;
  }
}

export async function trainingLogNow(garmin: boolean, now = new Date()): Promise<LogContext | null> {
  const [log, out] = await Promise.all([
    json<{ rides?: LogRide[]; ftp_tests?: FtpResult[] }>('/log'),
    garmin ? json<{ rides?: GarminLogRide[] }>('/log/garmin') : Promise.resolve(null),
  ]);
  if (!log || !Array.isArray(log.rides)) return null;
  const ctx = { results: log.ftp_tests ?? [], src: readStored<FtpSource>('logFtpSource', FTP_SOURCE_DEFAULT),
                ftp: readStored('ftp', 200), hr: readStored<HrSettings>('hrZones', HR_DEFAULT) };
  const list = entries(log.rides, Array.isArray(out?.rides) ? out.rides : [], ctx);
  return list.length ? logContext(list, loadByDay(list, dayOf(now)), now) : null;
}
