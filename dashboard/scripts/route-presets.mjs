// Builds the famous climbs of the Routes page (src/route/presets.json) from the GPX files in routes/,
// listed in routes/climbs.json. Each one goes through the same reading as an imported file
// (route/route.ts routeOfPoints: resampled and smoothed), every 20 m, so the page stays small.
//   pnpm routes
// A listed file that is missing is skipped (and said so); the profile of a climb is all that is kept.
import { build } from 'esbuild';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const r = await build({
  stdin: { contents: "export { routeOfPoints, routeInfo } from './src/route/route';", resolveDir: '.', loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false,
});
const { routeOfPoints, routeInfo } = await import('data:text/javascript;base64,' + Buffer.from(r.outputFiles[0].text).toString('base64'));

const attr = (s, k) => parseFloat((new RegExp(`\\b${k}\\s*=\\s*["']([^"']+)["']`).exec(s) || [])[1]);
function points(xml) {
  for (const tag of ['trkpt', 'rtept']) {
    const pts = [];
    const re = new RegExp(`<(?:\\w+:)?${tag}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${tag}>)`, 'g');
    for (let m; (m = re.exec(xml));) {
      const ele = /<(?:\w+:)?ele>\s*([-\d.eE+]+)\s*</.exec(m[2] || '');
      pts.push({ lat: attr(m[1], 'lat'), lon: attr(m[1], 'lon'), ele: ele ? parseFloat(ele[1]) : NaN });
    }
    if (pts.length) return pts;
  }
  return [];
}

const { climbs } = JSON.parse(readFileSync('routes/climbs.json', 'utf8'));
const out = [];
for (const c of climbs) {
  const path = `routes/${c.file}`;
  if (!existsSync(path)) { console.log(`skipped   ${c.name}: no ${path}`); continue; }
  const route = routeOfPoints(c.name, points(readFileSync(path, 'utf8')), 20);
  const i = routeInfo(route);
  out.push({ id: c.file.replace(/\.gpx$/, ''), from: c.from, place: c.place, region: c.region, route });
  console.log(`${c.name.padEnd(24)} ${(i.total / 1000).toFixed(1)} km  +${Math.round(i.gain)} m  ${Math.round(i.low)}→${Math.round(i.top)} m  avg ${i.avgGrade.toFixed(1)} %  max ${i.maxGrade.toFixed(1)} %`);
}
writeFileSync('src/route/presets.json', JSON.stringify(out) + '\n');
console.log(`src/route/presets.json: ${out.length} climbs`);
