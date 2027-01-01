// A demo ride from start to finish in a real browser, against the real logger (--demo).
import { expect, test, type Page } from '@playwright/test';
import { failOnCspViolations } from '../csp';
import { gpx } from '../fixtures/gpx';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

failOnCspViolations(test);

const WORKOUTS = join(import.meta.dirname, '../../../workouts');

// The logger keeps its ride between tests: each test starts from an empty dashboard.
test.beforeEach(async ({ page, request }) => {
  // no countdown before Start, unless a test sets one (the countdown test does)
  await page.addInitScript(() => { if (localStorage.getItem('x2max.startCountdown') === null) localStorage.setItem('x2max.startCountdown', '0'); });
  await page.goto('/');
  await expect(page.getByRole('link', { name: /Demo/ })).toBeVisible();        // simulated trainer is up
  await request.post('/finish');                      // passed on to this page, which runs the ride
  await request.post('/clear');
  await openPage(page, 'Live');                       // first start may show Devices instead
});

// A tab in the page bar under the header.
// Waits until the tab is current: the page change runs inside a View Transition, so the old page
// stays in the DOM for a frame after the click.
async function openPage(page: Page, name: string) {
  const tab = page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: new RegExp(`^${name}`) });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-current', 'page');
}

const rideTime = (page: Page) => page.locator('.tile.time .value');
const strip = (page: Page) => page.locator('.strip');

async function finish(page: Page) {
  await page.getByRole('button', { name: /^Finish/ }).click();
  await page.waitForTimeout(600);                      // a second press within 0.5 s is a double tap
  await page.getByRole('button', { name: /again to finish/ }).click();
}

test('preview shows live numbers but saves nothing', async ({ page }) => {
  await expect(strip(page)).toContainText('Nothing is saved until you press Start');
  await expect(page.locator('.tile.power .value')).not.toHaveText('–W');
  await expect(rideTime(page)).toHaveText('0:00');
});

test('countdown: Start counts 3, 2, 1, then the ride records; Esc cancels', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('x2max.startCountdown', '3'));
  await page.reload();
  await openPage(page, 'Live');
  const start = page.getByRole('banner').getByRole('button', { name: /^Start(?! FTP)/ });
  await start.click();
  const dialog = page.getByRole('dialog', { name: 'Ride starts in' });
  await expect(dialog.getByRole('timer')).toHaveText(/3/);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.waitForTimeout(3500);
  await expect(strip(page)).toContainText('Nothing is saved until you press Start');
  await start.click();
  await expect(dialog.getByRole('timer')).toHaveText(/2/);
  await expect(dialog).toBeHidden({ timeout: 4000 });
  await expect(page.getByText('REC').first()).toBeVisible();
});

test('start, lap, finish, download the .FIT, resume', async ({ page, request }) => {
  await page.getByRole('button', { name: /^Start(?! FTP)/ }).click();
  await expect(strip(page)).toContainText('Recording ride');
  await expect(rideTime(page)).toHaveText(/0:0[3-9]/, { timeout: 8000 });

  await page.getByRole('button', { name: /^Lap/ }).click();
  await expect(page.getByLabel('Current lap')).toContainText('Lap 2 started');   // seen in Ride time (the strip reads it out)
  await expect(page.getByLabel('Current lap')).toContainText('Lap 2');
  await expect(page.getByRole('img', { name: /^Power over/ })).toHaveAttribute('aria-label', /now \d+ W/);
  await page.waitForTimeout(2500);

  await finish(page);
  await expect(strip(page)).toContainText('Saved on this computer');
  await expect(page.getByText('Avg power · ride')).toBeVisible();
  const laps = page.locator('.laps tbody tr');
  await expect(laps).toHaveCount(2);

  const fit = await request.get('/ride.fit');
  expect(fit.ok()).toBeTruthy();
  const body = await fit.body();
  expect(body.subarray(8, 12).toString()).toBe('.FIT');
  expect(fit.headers()['content-disposition']).toMatch(/attachment; filename="ride_\d{8}_\d{6}\.fit"/);

  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download .FIT' }).click();
  expect((await download).suggestedFilename()).toMatch(/^ride_\d{8}_\d{6}\.fit$/);
  await expect(page.getByRole('link', { name: 'Download .FIT (done)' })).toBeVisible();

  const before = await rideTime(page).textContent();
  await page.getByRole('button', { name: 'Resume ride' }).click();
  await expect(strip(page)).toContainText('Recording ride');
  await expect(rideTime(page)).not.toHaveText(before!, { timeout: 5000 });
  await finish(page);
  await expect(strip(page)).toContainText('Saved on this computer');
});

test('a double tap on Finish does not end the ride', async ({ page }) => {
  await page.getByRole('button', { name: /^Start(?! FTP)/ }).click();
  await expect(rideTime(page)).toHaveText(/0:0[1-9]/, { timeout: 5000 });
  await page.getByRole('button', { name: /^Finish/ }).dblclick();
  await expect(strip(page)).toContainText('Recording ride');
  await page.waitForTimeout(4200);                     // disarms by itself
  await expect(page.getByRole('button', { name: /^Finish/ })).toBeVisible();
  await finish(page);
});

test('keyboard: S, L, F F', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard shortcuts are for a computer');
  await page.keyboard.press('s');
  await expect(strip(page)).toContainText('Recording ride');
  await expect(rideTime(page)).toHaveText(/0:0[2-9]/, { timeout: 6000 });
  await page.keyboard.press('l');
  await expect(page.getByLabel('Current lap')).toContainText('Lap 2 started');   // seen in Ride time (the strip reads it out)
  await page.keyboard.press('f');
  await page.waitForTimeout(600);
  await page.keyboard.press('f');
  await expect(strip(page)).toContainText('Saved on this computer');
});

test('workout: a countdown before speed and cadence change, and nothing else moves', async ({ page }) => {
  await openPage(page, 'Training');
  await page.getByLabel('Load workout').setInputFiles({ name: 'steps.zwo', mimeType: 'text/xml', buffer: Buffer.from(
    `<workout_file><name>Steps</name><workout><FreeRide Duration="12" Speed="25" Cadence="85"/>
     <FreeRide Duration="60" Speed="31" Cadence="100"/></workout></workout_file>`) });
  await openPage(page, 'Live');
  await page.getByRole('button', { name: /^Start(?! FTP)/ }).click();
  const band = page.getByRole('region', { name: 'Workout' }), soon = band.locator('.wo-soon');
  await expect(band).toContainText('0:09 left');
  await expect(soon).toBeEmpty();
  const places = () => page.evaluate(() => [...document.querySelectorAll('.workout, .hero .tile')].map(e => { const r = e.getBoundingClientRect(); return [r.top + scrollY, r.height].map(Math.round); }));
  const before = await places();
  await expect(soon).toContainText('31 km/h');
  await expect(soon).toContainText('100 rpm');
  expect(await places()).toEqual(before);
  expect(await soon.evaluate(e => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight)).toBe(true);         // all of it fits
  await expect(band).toContainText('Step 2/2');
  await expect(soon).toBeEmpty();
  await finish(page);
  await openPage(page, 'Training');
  await page.getByRole('button', { name: 'Remove' }).click();
});

test('workout: load in Training, the band follows the ride', async ({ page }) => {
  await openPage(page, 'Training');
  await page.getByLabel('Load workout').setInputFiles(join(WORKOUTS, 'power-sweet-spot.zwo'));
  await expect(page.getByText('Power test · Sweet spot 3x3').first()).toBeVisible();
  await openPage(page, 'Live');
  const band = page.getByRole('region', { name: 'Workout' });
  await expect(band).toContainText('Starts when you press Start');
  await page.getByRole('button', { name: /^Start(?! FTP)/ }).click();
  await expect(band).toContainText('Step 1/8 · Warm-up');
  await expect(band).toContainText(/left/);
  await expect(page.getByRole('img', { name: /^Power over/ })).toBeVisible();
  await openPage(page, 'Training');                   // the ride keeps going on another page
  await expect(page.getByRole('link', { name: /^Live/ })).toContainText(/\d:\d\d/);
  await page.keyboard.press('l');
  await expect(page.getByRole('button', { name: /^Finish/ })).toBeVisible();
  await finish(page);
  await page.getByRole('button', { name: 'Remove' }).click();
});

test('FTP test: start from the strip, the band counts down, stop keeps the ride', async ({ page }) => {
  await strip(page).getByRole('button', { name: 'Start FTP test' }).click();
  await expect(strip(page)).toContainText('Recording FTP test');
  const band = page.getByRole('region', { name: 'FTP test' });
  await expect(band).toContainText(/The 20 minutes start in 2[45]:\d\d/);
  await expect(band).toContainText('Fan on, bottle in reach');
  await band.getByRole('button', { name: 'Hide FTP numbers' }).click();
  await expect(band.getByRole('button', { name: 'Show FTP numbers' })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(page.getByRole('region', { name: 'FTP test' }).getByRole('button', { name: 'Show FTP numbers' })).toBeVisible();
  await page.getByRole('region', { name: 'FTP test' }).getByRole('button', { name: 'Show FTP numbers' }).click();
  await expect(page.getByRole('region', { name: 'Workout' })).toContainText('Step 1/5 · Warm-up');
  await band.getByRole('button', { name: 'Stop test' }).click();
  await page.waitForTimeout(600);
  await band.getByRole('button', { name: /again to stop the test/ }).click();
  await expect(band).toHaveCount(0);
  await expect(strip(page)).toContainText('Recording ride');
  await finish(page);
});

test('FTP test: Training has the start button and a guide for the rider', async ({ page }) => {
  await openPage(page, 'Training');
  const settings = page.getByRole('region', { name: 'FTP test' });
  await expect(settings.getByRole('button', { name: 'Start FTP test' })).toBeEnabled();
  await expect(settings.getByText('A fan on you')).toBeHidden();
  await settings.getByText('How to get a good test').click();
  await expect(settings.getByText(/A fan on you/)).toBeVisible();
  await expect(settings.getByText(/Start a little conservative, near your current FTP/)).toBeVisible();
  await expect(settings.getByText(/about 35 to 50 minutes/)).toBeVisible();
  await expect(settings.getByText(/Every 4 to 8 weeks/)).toBeVisible();
});

test('trainer control: climb in demo', async ({ page }) => {
  const band = page.getByRole('region', { name: 'Trainer control' });
  await band.getByRole('switch', { name: 'Trainer control' }).click();
  await expect(band.getByText('On', { exact: true })).toBeVisible();
  await band.getByRole('button', { name: '6 %' }).click();
  await expect(band.getByRole('status', { name: 'Grade' })).toHaveText('6.0%');
  await band.getByRole('switch', { name: 'Trainer control' }).click();
  await expect(band.getByText('Off', { exact: true })).toBeVisible();
});

test('devices page lists the demo devices', async ({ page }) => {
  await page.getByRole('link', { name: /Open Devices/ }).click();
  const panel = page.getByRole('region', { name: 'Devices' });
  await expect(panel.getByText('Forerunner 165 (demo)').first()).toBeVisible({ timeout: 8000 });
  await openPage(page, 'Live');
  await expect(panel).toBeHidden();
});

test('the layout fits the screen', async ({ page }) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(page.locator('.tile.power')).toBeInViewport();
});

test('every page fits the screen, with all its tabs in view', async ({ page }) => {
  const nav = page.getByRole('navigation', { name: 'Pages' });
  for (const name of ['Training', 'Plan', 'Routes', 'Stats', 'Past rides', 'Devices', 'Settings', 'Live']) {
    await openPage(page, name);
    await expect(nav.getByRole('link', { name: new RegExp(`^${name}`) })).toHaveAttribute('aria-current', 'page');
    for (const tab of await nav.getByRole('link').all()) await expect(tab).toBeInViewport({ ratio: 1 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  }
});

test('Past rides shows the training log from the logger, without demo rides', async ({ page, request }) => {
  const res = await request.get('/log');
  expect(res.ok()).toBe(true);
  const { rides } = await res.json() as { rides: { demo?: boolean }[] };
  expect(rides.every(r => !r.demo)).toBe(true);
  await openPage(page, 'Past rides');
  const log = page.getByRole('region', { name: 'Training log' });
  await expect(log).toBeVisible();
  await expect(log.getByText(/^Fitness$/)).toBeVisible();
  await expect(log.getByRole('region', { name: 'Efficiency' })).toContainText('Ride with power and heart rate');
  await expect(page.getByLabel('FTP for older rides')).toHaveValue('tests');
});

test('other websites cannot drive the logger', async ({ request }) => {
  const res = await request.post('/start', { headers: { Origin: 'https://evil.example' } });
  expect(res.status()).toBe(403);
});

test('heart-rate zones from Settings show on the Heart rate tile and in time in zone', async ({ page }) => {
  await openPage(page, 'Settings');
  await page.getByLabel('Max heart rate').fill('190');
  await page.getByLabel('Max heart rate').press('Enter');
  await expect(page.getByText('133–151 bpm')).toBeVisible();
  await openPage(page, 'Live');
  await expect(page.locator('.hero .hrzone-now')).toHaveText(/^Z\d /);
  await page.getByRole('button', { name: /^Start(?! FTP)/ }).click();
  await expect(page.getByRole('heading', { name: 'Time in heart-rate zone' })).toBeVisible({ timeout: 8000 });
  await finish(page);
});

test('race yourself: the time on a route is kept, and the next run chases it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'same on every screen size');
  await openPage(page, 'Routes');                     // downhill: the simulated rider is there in seconds
  await page.getByLabel('Import GPX route').setInputFiles({ name: 'hill.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(gpx(110, (d) => 20 - d * 0.1, { name: 'Short hill' })) });
  await page.getByRole('button', { name: /^Start(?! (FTP|the))/ }).click();      // Start goes to Live
  const band = page.getByRole('region', { name: 'Route' });
  await expect(band).toContainText('Your first time on this route', { timeout: 25_000 });
  await openPage(page, 'Routes');
  const times = page.getByRole('region', { name: 'Your times' });
  await expect(times.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: 'Start the route again from here' }).click();
  await expect(page.getByRole('region', { name: 'Short hill' })).toContainText('Against your best');
  await expect(page.locator('.rp-you.ghost')).toBeVisible();
  await expect(times.getByRole('listitem')).toHaveCount(2, { timeout: 25_000 });
  await openPage(page, 'Live');
  await finish(page);
});

// -- the page runs the ride, the logger keeps it --

const rideRows = (page: Page) => page.evaluate(async () => {
  const init = await new Promise<{ history: { t: number }[]; status: { ride: { dir: string; n: number } } }>((done) => {
    const es = new EventSource('/events');
    es.addEventListener('init', (e) => { es.close(); done(JSON.parse((e as MessageEvent).data)); });
  });
  return { t: init.history.map((h) => h.t), ...init.status.ride };
});

const results = () => test.info().project.outputDir;

function csvRows(dir: string, n: number) {
  const name = n > 1 ? `session_1hz_${n}.csv` : 'session_1hz.csv';
  return readFileSync(join(results(), dir, name), 'utf8').trim().split('\n').slice(1).map((line) => Number(line.split(',')[0]));
}

const counting = (n: number) => Array.from({ length: n }, (_, i) => i);

test('reloading the page mid-ride carries the ride on, in the same file', async ({ page }) => {
  await page.getByRole('button', { name: /^Start(?! FTP)/ }).click();
  await expect(rideTime(page)).toHaveText(/0:0[3-9]/, { timeout: 8000 });
  await page.reload();
  await expect(strip(page)).toContainText('Recording ride');
  await expect(rideTime(page)).toHaveText(/0:(0[6-9]|1\d)/, { timeout: 10_000 });
  await finish(page);
  await expect(strip(page)).toContainText('Saved on this computer');
  const ride = await rideRows(page);
  expect(ride.t).toEqual(counting(ride.t.length));
  expect(csvRows(ride.dir, ride.n)).toEqual(ride.t);
});

test('a second screen sees the ride, and its buttons work', async ({ page, context }) => {
  const other = await context.newPage();
  await other.goto('/');
  await openPage(other, 'Live');
  await other.getByRole('button', { name: /^Start(?! FTP)/ }).click();
  await expect(strip(page)).toContainText('Recording ride');
  await expect(rideTime(other)).toHaveText(/0:0[2-9]/, { timeout: 8000 });
  await other.getByRole('button', { name: /^Lap/ }).click();
  await expect(page.getByLabel('Current lap')).toContainText('Lap 2');

  await page.close();                                 // the other page takes the ride over
  const t = await rideTime(other).textContent();
  await expect(rideTime(other)).not.toHaveText(t!, { timeout: 8000 });
  await finish(other);
  await expect(strip(other)).toContainText('Saved on this computer');
  const ride = await rideRows(other);
  expect(csvRows(ride.dir, ride.n)).toEqual(counting(ride.t.length));
});

test('the logger dies and comes back mid-ride: nothing is lost', async ({ page, isMobile }) => {
  test.skip(isMobile, 'same on every screen size');
  const port = 8767, url = `http://127.0.0.1:${port}/`;
  const start = async (run: string) => {
    const p = spawn('uv', ['run', '../logger/thinkrider_logger.py', '--demo', '--no-browser', '--port', `${port}`, '--out', join(results(), run)],
      { cwd: join(import.meta.dirname, '../..'), stdio: 'ignore', detached: true });
    await expect.poll(() => fetch(url).then((r) => r.ok, () => false), { timeout: 20_000 }).toBe(true);
    return p;
  };
  const kill = (p: ChildProcess) => new Promise((done) => { p.once('exit', done); process.kill(-p.pid!, 'SIGKILL'); });
  let logger = await start('run-1');
  try {
    await page.goto(url);
    await openPage(page, 'Live');
    await page.getByRole('button', { name: /^Start(?! FTP)/ }).click();
    await expect(rideTime(page)).toHaveText(/0:0[3-9]/, { timeout: 8000 });
    const { dir, n } = await rideRows(page);
    await kill(logger);
    await expect(page.getByText(/Keep this tab open/).first()).toBeVisible();
    const t = await rideTime(page).textContent();
    await expect(rideTime(page)).not.toHaveText(t!);  // still recording
    logger = await start('run-2');
    await expect(page.getByText(/Keep this tab open/)).toHaveCount(0, { timeout: 15_000 });
    await finish(page);
    await expect(strip(page)).toContainText('Saved on this computer');
    const ride = await rideRows(page);
    expect(ride.dir).toBe(dir);                       // not in the new logger's folder
    expect(ride.t.length).toBeGreaterThan(5);
    expect(csvRows(dir, n)).toEqual(counting(ride.t.length));
  } finally {
    await kill(logger);
  }
});
