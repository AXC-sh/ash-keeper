import { configDefaults, defineConfig } from 'vitest/config';

// e2e/*.spec.ts belongs to Playwright.
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, 'e2e/**'], globalSetup: ['./vitest.global-setup.ts'] },
});
