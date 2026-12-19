import { defineConfig } from '@playwright/test';

// Runs against the already-running dev server; never starts a second one if it is up.
// E2E_PORT points a worktree's run at its own dev server (default: the live 4321).
const PORT = process.env.E2E_PORT ?? '4321';
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.ts',
  use: { baseURL: `http://localhost:${PORT}` },
  webServer: { command: `pnpm dev --port ${PORT}`, url: `http://localhost:${PORT}`, reuseExistingServer: true },
  projects: [
    { name: 'phone', use: { browserName: 'chromium', viewport: { width: 390, height: 844 } } },
    { name: 'laptop', use: { browserName: 'chromium', viewport: { width: 1366, height: 768 } } },
    { name: 'tall-desktop', use: { browserName: 'chromium', viewport: { width: 1400, height: 1600 } } },
  ],
});
