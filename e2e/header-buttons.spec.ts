import { expect, test } from '@playwright/test';

// #273 review B1 — the top bar's icon buttons (Search, Reports, eye, Settings)
// carry the FAHEDPIS states from shared CSS (CLAUDE.md): squircle radius 4,
// Hover inverts background/foreground, Focus is an opaque colorPrimary ring,
// Selected (eye on, Reports page) is ember. Read-only: nothing is clicked
// that writes; the eye toggle only touches localStorage.
const HYDRATE = { timeout: 15_000 };
const TEXT = 'rgb(232, 223, 208)'; // --color-text
const SURFACE = 'rgb(19, 17, 16)'; // --color-surface
const EMBER = 'rgb(192, 109, 20)'; // --color-ember / colorPrimary
const MUTED = 'rgb(138, 129, 119)'; // --color-muted
const BUTTONS = ['button[title^="Search"]', 'button[title="Reports"]', 'button[title$="balances and amounts"]', 'button[title^="Settings"]'];

test.beforeEach(async ({ page }) => {
  await page.route('**/api/firefly-accounts', (r) => r.fulfill({ json: [] }));
  await page.goto('/ignored', { waitUntil: 'load' });
  await expect(page.locator('header button[title^="Settings"]')).toBeVisible(HYDRATE);
});

for (const sel of BUTTONS) {
  test(`${sel}: squircle idle, inverted hover, opaque ember focus ring`, async ({ page }) => {
    const btn = page.locator(`header ${sel}`);
    await expect(btn).toHaveCSS('border-radius', '4px');
    await expect(btn).toHaveCSS('color', MUTED);
    await btn.hover();
    await expect(btn).toHaveCSS('background-color', TEXT);
    await expect(btn).toHaveCSS('color', SURFACE);
    await page.mouse.move(0, 400);
    await btn.focus();
    await expect(btn).toHaveCSS('outline-style', 'solid');
    await expect(btn).toHaveCSS('outline-width', '2px');
    await expect(btn).toHaveCSS('outline-color', EMBER);
  });
}

test('Selected: the eye when on, Reports on its own page, in ember', async ({ page }) => {
  const eye = page.locator('header button[title$="balances and amounts"]');
  await eye.click();
  await page.mouse.move(0, 400);
  await expect(eye).toHaveAttribute('aria-pressed', 'true');
  await expect(eye).toHaveCSS('color', EMBER);
  await eye.click(); // back off: the toggle is a per-browser preference
  await page.mouse.move(0, 400);
  await expect(eye).toHaveCSS('color', MUTED);

  await page.route('**/api/reports', (r) => r.fulfill({ json: [] }));
  await page.goto('/reports', { waitUntil: 'load' });
  const reports = page.locator('header button[title="Reports"]');
  await expect(reports).toHaveAttribute('aria-current', 'page', HYDRATE);
  await expect(reports).toHaveCSS('color', EMBER);
});
