// The website build in a real browser: a demo ride (?demo) from start to finish, with no logger.
// The trainer and watch are simulated in the page, as the logger's --demo does.
import { expect, test, type Page } from '@playwright/test';
import { failOnCspViolations } from '../csp';

failOnCspViolations(test);

// no countdown before Start (the logger's e2e test covers it)
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('x2max.startCountdown', '0'));
});

const rideTime = (page: Page) => page.locator('.tile.time .value');
const strip = (page: Page) => page.locator('.strip');

async function finish(page: Page) {
  await page.getByRole('button', { name: /^Finish/ }).click();
  await page.waitForTimeout(600);                      // a second press within 0.5 s is a double tap
  await page.getByRole('button', { name: /again to finish/ }).click();
}

test('demo ride: connects, records, laps, finishes with a .FIT, resumes', async ({ page }) => {
  await page.goto('/?demo');
  await expect(page.getByRole('status').filter({ hasText: 'Demo ride' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Demo/ })).toBeVisible();          // simulated trainer is up
  await expect(page.locator('.tile.power .value')).not.toHaveText('–W');

  await page.getByRole('button', { name: /^Start(?! FTP)/ }).click();
  await expect(strip(page)).toContainText('kept in this browser');
  await expect(rideTime(page)).toHaveText(/0:0[3-9]/, { timeout: 8000 });
  await page.getByRole('button', { name: /^Lap/ }).click();
  await expect(page.getByLabel('Current lap')).toContainText('Lap 2');
  await page.waitForTimeout(2000);

  await finish(page);
  await expect(strip(page)).toContainText('Ride finished');
  await expect(page.locator('.laps tbody tr')).toHaveCount(2);
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download .FIT' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^ride_\d{8}_\d{6}\.fit$/);
  const { readFile } = await import('node:fs/promises');
  const body = await readFile((await file.path())!);
  expect(body.subarray(8, 12).toString()).toBe('.FIT');

  const before = await rideTime(page).textContent();
  await page.getByRole('button', { name: 'Resume ride' }).click();
  await expect(rideTime(page)).not.toHaveText(before!, { timeout: 5000 });
  await finish(page);
  await expect(strip(page)).toContainText('Ride finished');
});

test('demo ride: Trainer control climbs', async ({ page }) => {
  await page.goto('/?demo');
  await expect(page.getByRole('link', { name: /Demo/ })).toBeVisible();
  const climb = page.locator('.climb');
  await climb.getByRole('switch').click();
  await expect(climb.getByRole('switch')).toContainText('Trainer control');
  await expect(climb).toContainText(/^Trainer controlOn/);
  await climb.getByRole('button', { name: 'Grade up' }).click();
  await climb.getByRole('button', { name: 'Grade up' }).click();
  await expect(climb.getByRole('slider', { name: 'Grade' })).toHaveValue('1');
});

test('without Bluetooth: says which browsers work, and Connect is off', async ({ page }) => {
  // Chromium has Web Bluetooth: take it away before the page loads, as in Safari or Firefox
  await page.addInitScript(() => { delete (Navigator.prototype as { bluetooth?: unknown }).bluetooth; });
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: /^Connect trainer/ }).click();   // Start, with no trainer
  await expect(page).toHaveURL(/#devices$/);
  await expect(page.getByRole('alert')).toContainText('Chrome');
  await expect(page.locator('section.devices').getByRole('button', { name: 'Connect trainer' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Stop logger' })).toHaveCount(0);
});
