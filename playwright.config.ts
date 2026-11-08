import { defineConfig } from '@playwright/test';

// Runs against the already-running dev server; never starts a second one if 4321 is up.
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.ts',
  use: { baseURL: 'http://localhost:4321' },
  webServer: { command: 'pnpm dev', url: 'http://localhost:4321', reuseExistingServer: true },
  projects: [
    { name: 'phone', use: { browserName: 'chromium', viewport: { width: 390, height: 844 } } },
    { name: 'laptop', use: { browserName: 'chromium', viewport: { width: 1366, height: 768 } } },
    { name: 'tall-desktop', use: { browserName: 'chromium', viewport: { width: 1400, height: 1600 } } },
  ],
});
