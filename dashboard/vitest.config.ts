// Unit and component tests (Vitest + React Testing Library in jsdom). End-to-end tests are in
// test/e2e and run with Playwright: pnpm test:e2e
import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  define: { __WEB__: 'false' },               // the logger's build (backend/mode.ts); web tests set it per test
  test: {
    environment: 'jsdom',
    include: ['test/unit/**/*.test.ts', 'test/components/**/*.test.tsx'],
    setupFiles: ['test/setup.ts'],
    restoreMocks: true,
    // Node 25+ has its own global localStorage (empty without --localstorage-file) that hides
    // jsdom's. Turn it off so the tests get jsdom's storage.
    poolOptions: { forks: { execArgv: ['--no-experimental-webstorage'] } },
  },
});
