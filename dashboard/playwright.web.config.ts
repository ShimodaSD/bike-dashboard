// End-to-end tests of the website build (pnpm build:web): the demo ride (?demo), simulated trainer and
// watch in the browser, no logger. Chromium at laptop and phone size.
//   pnpm build:web && pnpm test:e2e:web
import { defineConfig, devices } from '@playwright/test';

const PORT = 8766;

export default defineConfig({
  testDir: 'test/e2e-web',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: 'off', screenshot: 'only-on-failure' },
  projects: [
    { name: 'laptop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: `node test/e2e-web/serve.mjs ${PORT}`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    timeout: 30_000,
    stdout: 'ignore',
  },
});
