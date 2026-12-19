import { expect, test } from '@playwright/test';
import { HISTORY_ROWS, servePage } from './review-rows';

// #276 — on a phone the Date / Time sheet's range picker stays inside the viewport and a start and
// end date can be picked, on every page with the sheet. Read-only: made-up Review/History rows
// (Triage/Ignored show their live rows), every non-GET /api call stubbed; Apply is never pressed.
const HYDRATE = { timeout: 15_000 };
const SHOTS = '/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad/276b';

for (const path of ['/review', '/history', '/triage', '/ignored']) test(`phone ${path}: the open date range picker fits the viewport and picks a start and end`, async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'the sheet is the phone layout; desktop uses the column filter dropdown');
  await page.route('**/api/**', (r) => (r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 418, body: 'stubbed' })));
  await page.route('**/api/firefly-accounts', (r) => r.fulfill({ json: [] }));
  if (path === '/review') await servePage(page, path);
  if (path === '/history') await servePage(page, path, undefined, HISTORY_ROWS);
  await page.goto(path);
  await page.getByRole('button', { name: /Date \/ Time/ }).first().click(HYDRATE);
  const input = page.locator('.ant-drawer .ant-picker-range');
  const pageHeight = () => page.evaluate(() => document.documentElement.scrollHeight);
  const heightBefore = await pageHeight();
  await input.click();
  const panel = page.locator('.ant-picker-dropdown .ant-picker-panel-container').filter({ visible: true });
  await expect(panel).toBeVisible();
  // Let antd's open animation end, as a person's tap would: a click on a cell mid-slide makes
  // Playwright scroll the page behind the sheet (its scroll-into-view), which a tap never does.
  await expect(page.locator('.ant-picker-dropdown').filter({ visible: true })).not.toHaveClass(/ant-slide-up-(appear|enter)/);
  const vw = page.viewportSize()!;
  // Bounding box after the open animation: poll until it settles inside, or fail with the last box.
  await expect.poll(async () => {
    const b = (await panel.boundingBox())!;
    return b.x >= 0 && b.y >= 0 && b.x + b.width <= vw.width && b.y + b.height <= vw.height ? 'inside' : JSON.stringify(b);
  }).toBe('inside');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw.width);
  // #276 option B (owner's call) — the calendar opens above the field, so it covers neither
  // the field nor Apply/Reset under it; covering the sheet's title and × is the accepted trade-off.
  const box = (await panel.boundingBox())!;
  const sheet = page.getByRole('dialog', { name: 'Filter by Date / Time' });
  const apply = sheet.getByRole('button', { name: /Apply/ });
  for (const el of [input, apply, sheet.getByRole('button', { name: /Reset/ })]) {
    const b = (await el.boundingBox())!;
    const overlaps = b.x < box.x + box.width && box.x < b.x + b.width && b.y < box.y + box.height && box.y < b.y + b.height;
    expect(overlaps, `calendar ${JSON.stringify(box)} overlaps ${JSON.stringify(b)}`).toBe(false);
  }
  expect(box.y + box.height, 'the calendar sits above the field').toBeLessThanOrEqual((await input.boundingBox())!.y);
  expect(await pageHeight(), 'the open calendar makes the page taller').toBe(heightBefore);
  await page.screenshot({ path: `${SHOTS}/276-B-phone-open-${path.slice(1)}.png` });

  // A tap outside the calendar (the sheet's empty space under Apply/Reset) closes it.
  const below = (await apply.boundingBox())!;
  await page.mouse.click(below.x, below.y + below.height + 40);
  await expect(panel).toHaveCount(0);
  await input.click();
  await expect(panel).toBeVisible();
  await expect(page.locator('.ant-picker-dropdown').filter({ visible: true })).not.toHaveClass(/ant-slide-(up|down)-(appear|enter)/);

  // Pick the 10th, then the 20th of the next month (the next-month arrow must be usable).
  const day = (d: string) => panel.locator('td.ant-picker-cell-in-view').filter({ visible: true }).getByText(d, { exact: true });
  await day('10').click();
  await panel.getByRole('button', { name: 'Next month' }).locator('visible=true').first().click();
  await day('20').click();
  const [start, end] = await input.locator('input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(start).toMatch(/-10$/);
  expect(end).toMatch(/-20$/);
  expect(start.slice(0, 7) < end.slice(0, 7)).toBe(true);
  // Picking the range closes the calendar, which frees the title and × again.
  await expect(panel).toHaveCount(0);
  await expect(sheet.getByText('Filter by Date / Time', { exact: true })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: `${SHOTS}/276-B-phone-picked-${path.slice(1)}.png` });
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toBeHidden();
});
