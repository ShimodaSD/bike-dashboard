// Settings › Export CSV: the ride's 1 Hz samples as a file.
import type { Sample } from '../types/feed';
import { downloadBlob } from './download';

const CSV_COLS: (keyof Sample)[] = ['t', 'timestamp_utc', 'lap', 'power_w', 'cadence_rpm', 'speed_kmh',
                  'heart_rate_bpm', 'distance_m', 'energy_kj', 'grade_pct'];

export function exportCsv(hist: Sample[]) {
  const csv = [CSV_COLS.join(',')].concat(hist.map(s => CSV_COLS.map(c => s[c] ?? '').join(','))).join('\n');
  downloadBlob(new Blob([csv], { type: 'text/csv' }), 'x2max_ride.csv');
}
