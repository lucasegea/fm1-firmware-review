// Playwright config for the page (AC31 to AC37, AC74 to AC80).
// globalSetup starts scripts/dev-server.mjs in-process on a free port and sets E2E_BASE_URL;
// the teardown it returns closes the server. One worker: the dev server scenario is global.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'test/e2e',
  testMatch: '**/*.spec.mjs',
  globalSetup: './test/e2e/global-setup.mjs',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 30000,
  reporter: [['list']],
  use: {
    browserName: 'chromium',
    headless: true,
    channel: 'chromium', // full Chromium in new headless mode (no separate headless-shell download)
    acceptDownloads: true,
    viewport: { width: 1280, height: 720 },
    locale: 'es-AR',
  },
});
