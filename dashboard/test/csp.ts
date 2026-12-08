// Every end-to-end test also checks the page's Content Security Policy (build.mjs): anything the
// policy blocked during the test (a script, a style, an HTML string sink) fails the test.
import { expect, type TestType, type PlaywrightTestArgs, type PlaywrightTestOptions } from '@playwright/test';

type T = TestType<PlaywrightTestArgs & PlaywrightTestOptions, object>;

export function failOnCspViolations(test: T) {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const seen: string[] = ((window as unknown as { __csp: string[] }).__csp = []);
      document.addEventListener('securitypolicyviolation', e => seen.push(`${e.effectiveDirective}: ${e.blockedURI || e.sample}`));
    });
  });
  test.afterEach(async ({ page }) => {
    const seen = await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []).catch(() => []);
    expect(seen, 'Content Security Policy violations').toEqual([]);
  });
}
