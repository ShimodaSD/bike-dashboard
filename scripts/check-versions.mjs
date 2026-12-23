#!/usr/bin/env node
// Checks that everything this project runs on is current:
//   - Node (.nvmrc, package.json engines): an LTS line that is still supported, and the newest LTS
//   - Python (pyproject requires-python, .python-version): the newest release line (Python has no LTS)
//   - pnpm (package.json packageManager): the latest release
//   - the dashboard's npm packages (pnpm outdated) and the logger's Python packages (uv tree --outdated)
//   - the GitHub Actions in .github/workflows
// Prints what is behind and exits 1 if anything is, 2 if a source could not be read.
// Run from anywhere: node scripts/check-versions.mjs   (needs pnpm and uv; run pnpm install in dashboard/ first)
// GITHUB_TOKEN, if set, is sent to api.github.com to lift its rate limit.

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dashboard = join(root, 'dashboard');
const today = new Date().toISOString().slice(0, 10);

const behind = [];   // { what, have, want, note }
const errors = [];
const ok = [];

const nums = (v) => String(v).replace(/^[^\d]*/, '').split(/[.+-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
const cmp = (a, b) => { const x = nums(a), y = nums(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
const major = (v) => nums(v)[0];
const level = (have, want) => {
  const [a, b] = [nums(have), nums(want)];
  // under 1.0 a minor release may break things, as a major does
  return a[0] !== b[0] || (a[0] === 0 && a[1] !== b[1]) ? 'major' : a[1] !== b[1] ? 'minor' : 'patch';
};

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers: { 'user-agent': 'version-check', accept: 'application/json', ...headers } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

function run(cmd, args, cwd) {
  try {
    return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    // pnpm outdated exits 1 when something is outdated: its output is still the answer
    if (e.stdout && e.stdout.trim()) return e.stdout;
    throw new Error(`${cmd} ${args.join(' ')}: ${(e.stderr || e.message).trim().split('\n').pop()}`);
  }
}

async function check(name, fn) {
  try { await fn(); } catch (e) { errors.push(`${name}: ${e.message}`); }
}

const pkg = JSON.parse(readFileSync(join(dashboard, 'package.json'), 'utf8'));

// --- Node ---------------------------------------------------------------------------------------
await check('Node', async () => {
  const cycles = await getJson('https://endoflife.date/api/nodejs.json');
  const lts = cycles.filter((c) => c.lts && c.lts <= today && c.eol > today);
  const newest = lts.reduce((a, c) => (cmp(c.cycle, a.cycle) > 0 ? c : a));
  const nvmrc = readFileSync(join(root, '.nvmrc'), 'utf8').trim();
  const engine = (pkg.engines?.node ?? '').replace(/[^\d.]/g, '');
  for (const [what, v] of [['Node (.nvmrc)', nvmrc], ['Node (package.json engines)', engine]]) {
    if (!v) continue;
    const cycle = cycles.find((c) => c.cycle === String(major(v)));
    if (!cycle) behind.push({ what, have: v, want: newest.cycle, note: 'not a Node release line' });
    else if (cycle.eol <= today) behind.push({ what, have: v, want: newest.cycle, note: `end of life since ${cycle.eol}` });
    else if (!cycle.lts || cycle.lts > today) behind.push({ what, have: v, want: newest.cycle, note: 'not an LTS line' });
    else if (cycle.cycle !== newest.cycle) behind.push({ what, have: v, want: newest.cycle, note: 'a newer LTS line is out' });
    else ok.push(`${what} ${v}: newest LTS (latest ${cycle.latest}, supported until ${cycle.eol})`);
  }
});

// --- Python -------------------------------------------------------------------------------------
// Python has no LTS: the newest release line is the one supported longest, so it plays that part.
await check('Python', async () => {
  const cycles = await getJson('https://endoflife.date/api/python.json');
  const newest = cycles.filter((c) => c.releaseDate <= today).reduce((a, c) => (cmp(c.cycle, a.cycle) > 0 ? c : a));
  const req = readFileSync(join(root, 'pyproject.toml'), 'utf8').match(/requires-python\s*=\s*"[^\d]*([\d.]+)/)?.[1];
  if (!req) throw new Error('no requires-python in pyproject.toml');
  let pinned = '';
  try { pinned = readFileSync(join(root, '.python-version'), 'utf8').trim(); } catch {}
  for (const [what, v] of [['Python (requires-python)', req], ['Python (.python-version)', pinned]]) {
    if (!v) continue;
    const line = nums(v).slice(0, 2).join('.');
    const cycle = cycles.find((c) => c.cycle === line);
    if (!cycle) behind.push({ what, have: v, want: newest.cycle, note: 'unknown Python version' });
    else if (cycle.eol <= today) behind.push({ what, have: v, want: newest.cycle, note: `end of life since ${cycle.eol}` });
    else if (cycle.cycle !== newest.cycle) behind.push({ what, have: v, want: newest.cycle, note: 'a newer Python line is out' });
    else ok.push(`${what} ${v}: newest line (latest ${cycle.latest}, supported until ${cycle.eol})`);
  }
});

// --- pnpm itself --------------------------------------------------------------------------------
await check('pnpm', async () => {
  const have = pkg.packageManager?.split('@')[1];
  if (!have) return;
  const { version } = await getJson('https://registry.npmjs.org/pnpm/latest');
  if (cmp(have, version) < 0) behind.push({ what: 'pnpm (packageManager)', have, want: version, note: level(have, version) });
  else ok.push(`pnpm ${have}: latest`);
});

// --- npm packages -------------------------------------------------------------------------------
await check('npm packages', async () => {
  // pnpm prints warnings (an unsupported Node, say) on stdout ahead of the JSON
  const raw = run('pnpm', ['outdated', '--format', 'json'], dashboard);
  const out = JSON.parse(raw.slice(Math.max(0, raw.search(/^\{/m))) || '{}');
  const all = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const [name, info] of Object.entries(out)) {
    const have = info.current ?? all[name];
    const note = [level(have, info.latest), info.isDeprecated && 'deprecated'].filter(Boolean).join(', ');
    behind.push({ what: `npm ${name}`, have, want: info.latest, note });
  }
  const fresh = Object.keys(all).filter((n) => !out[n]).length;
  if (fresh) ok.push(`${fresh} npm package(s): latest`);
});

// --- Python packages ----------------------------------------------------------------------------
await check('Python packages', async () => {
  const out = run('uv', ['tree', '--outdated', '--depth', '1', '--quiet'], root);
  let fresh = 0;
  for (const line of out.split('\n').slice(1)) {
    const m = line.match(/[├└]── (\S+) v(\S+)(?:.*\(latest: v([^)]+)\))?/);
    if (!m) continue;
    if (m[3]) behind.push({ what: `python ${m[1]}`, have: m[2], want: m[3], note: level(m[2], m[3]) });
    else fresh++;
  }
  if (fresh) ok.push(`${fresh} Python package(s): latest`);
});

// --- GitHub Actions -----------------------------------------------------------------------------
await check('GitHub Actions', async () => {
  const dir = join(root, '.github', 'workflows');
  const uses = new Map();   // "owner/repo" -> Set of refs
  for (const f of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
    for (const [, action, ref] of readFileSync(join(dir, f), 'utf8').matchAll(/uses:\s*([\w.-]+\/[\w.-]+)(?:\/[^@\s]*)?@([^\s#]+)/g)) {
      if (!uses.has(action)) uses.set(action, new Set());
      uses.get(action).add(ref);
    }
  }
  const auth = process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};
  for (const [action, refs] of uses) {
    const { tag_name: latest } = await getJson(`https://api.github.com/repos/${action}/releases/latest`, auth);
    for (const ref of refs) {
      // "v7" means the newest v7.x.y; "v10.4.2" is pinned to that release
      const pinned = /^v?\d+\.\d+/.test(ref);
      const stale = pinned ? cmp(ref, latest) < 0 : major(ref) < major(latest);
      if (stale) behind.push({ what: `action ${action}`, have: ref, want: pinned ? latest : `v${major(latest)}`, note: level(ref, latest) });
      else ok.push(`action ${action}@${ref}: latest (${latest})`);
    }
  }
});

// --- report -------------------------------------------------------------------------------------
for (const line of ok) console.log(`  ok      ${line}`);
const order = { major: 0, minor: 1, patch: 2 };
behind.sort((a, b) => (order[a.note.split(',')[0]] ?? -1) - (order[b.note.split(',')[0]] ?? -1) || a.what.localeCompare(b.what));
for (const b of behind) console.log(`  behind  ${b.what}: ${b.have} -> ${b.want} (${b.note})`);
for (const e of errors) console.log(`  error   ${e}`);

console.log(errors.length ? `\nCould not check everything (${errors.length} error(s)).`
  : behind.length ? `\n${behind.length} thing(s) are not on the latest version.` : '\nEverything is on the latest version.');
process.exit(errors.length ? 2 : behind.length ? 1 : 0);
