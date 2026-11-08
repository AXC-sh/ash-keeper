import { expect, test, type Page } from '@playwright/test';
import { servePage } from './review-rows';

// #266. Read-only: /api/firefly-accounts is held, then answered from the page's own names.
const HYDRATE = { timeout: 15_000 };
const SHOTS = '/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad';
const FALLBACK = 'Will default to Expense account';

// Cells showing a merchant-driven name: their second line is a hidden placeholder while loading.
const snapshot = (page: Page) => page.evaluate(() =>
  [...document.querySelectorAll('.ak-account-cell')].map((c) => {
    const col = c.firstElementChild as HTMLElement;
    const r = c.getBoundingClientRect();
    return { name: col.firstElementChild?.textContent ?? '', label: col.children[1]?.textContent ?? null, pending: col.children[1]?.getAttribute('aria-hidden') === 'true', top: Math.round(r.top + scrollY), h: Math.round(r.height) };
  }));

for (const path of ['/review', '/history']) {
  test(`${path}: merchant label holds its line while accounts load`, async ({ page }, info) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let names: string[] = [];
    await page.route('**/api/firefly-accounts', async (route) => {
      await gate;
      await route.fulfill({ json: names.map((name, id) => ({ id: String(id), name, type: 'expense' })) });
    });
    if (path === '/review') await servePage(page, path);
    await page.goto(path);
    await expect(page.locator('.ak-account-cell').first()).toBeVisible(HYDRATE);

    const before = await snapshot(page);
    const held = before.filter((c) => c.pending);
    expect(await page.getByText(FALLBACK).count(), '(1) no fallback text while loading').toBe(0);
    expect(held.length, 'a merchant-driven row exists').toBeGreaterThan(0);
    await page.screenshot({ path: `${SHOTS}/266-${path.slice(1)}-${info.project.name}-loading.png` });

    names = held.map((c) => c.name);
    release();
    await expect(page.getByText('Expense account').first()).toBeVisible(HYDRATE);
    const after = await snapshot(page);
    expect(after.length).toBe(before.length);
    expect(after.map((c) => [c.top, c.h]), '(2) nothing moved').toEqual(before.map((c) => [c.top, c.h]));
    expect(after.filter((c) => c.label === 'Expense account').length, '(3) real label').toBeGreaterThanOrEqual(held.length);
    await page.screenshot({ path: `${SHOTS}/266-${path.slice(1)}-${info.project.name}-loaded.png` });
  });

  test(`${path}: failed lookup keeps the fallback text`, async ({ page }) => {
    await page.route('**/api/firefly-accounts', (r) => r.fulfill({ status: 500, json: {} }));
    if (path === '/review') await servePage(page, path);
    await page.goto(path);
    await expect(page.getByText(FALLBACK).first()).toBeVisible(HYDRATE);
  });
}
