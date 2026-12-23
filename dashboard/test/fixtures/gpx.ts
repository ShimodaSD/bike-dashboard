// Made-up GPX routes for the tests: points due north from 39.8 N, 2.8 E, 10 m apart by default,
// with the elevation from `ele(d)` (d in metres along the road).
const M_PER_DEG = 6371008.8 * Math.PI / 180;
export function gpx(len: number, ele: ((d: number) => number) | null, { gap = 10, name = 'Test climb', tag = 'trkpt' } = {}) {
  const pts: string[] = [];
  for (let d = 0; d <= len + 1e-6; d += gap)
    pts.push(`<${tag} lat="${(39.8 + d / M_PER_DEG).toFixed(7)}" lon="2.8">${ele ? `<ele>${ele(d).toFixed(2)}</ele>` : ''}</${tag}>`);
  const body = tag === 'trkpt' ? `<trk><name>${name}</name><trkseg>${pts.join('')}</trkseg></trk>` : `<rte><name>${name}</name>${pts.join('')}</rte>`;
  return `<?xml version="1.0"?><gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">${body}</gpx>`;
}
