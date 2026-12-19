import { expect, test } from '@playwright/test';
import { servePage } from './review-rows';

// #277 — Add message has an optional Date field. Left empty, the POST carries no ts (the server
// derives one); filled, it carries that wall-clock time as YYYY-MM-DDTHH:MM:SS+03:00. Read-only:
// made-up Review rows, /api/manual-message and every other non-GET /api call stubbed.
const HYDRATE = { timeout: 15_000 };
const SHOTS = '/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad';

test('Add message: the Date field is optional and its value is sent as ts', async ({ page }, info) => {
  await page.route('**/api/**', (r) => (r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 418, body: 'stubbed' })));
  await page.route('**/api/firefly-accounts', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/banks', (r) => r.fulfill({ json: [{ slug: 'placeholder-bank', displayName: 'Placeholder Bank' }] }));
  const bodies: Record<string, unknown>[] = [];
  await page.route('**/api/manual-message', (r) => {
    bodies.push(r.request().postDataJSON());
    return r.fulfill({ json: { outcome: 'pending_triage', messageId: 1 } });
  });
  await servePage(page, '/review');
  await page.goto('/review');
  await page.getByRole('button', { name: 'Add Message' }).click(HYDRATE);

  const dialog = page.locator('.ant-modal, .ant-drawer').filter({ hasText: 'Add a manual message' });
  await dialog.locator('textarea').fill('Placeholder purchase SMS');
  const add = dialog.getByRole('button', { name: 'Add message' });

  // Empty Date: no ts in the body.
  await expect(dialog.getByPlaceholder('YYYY-MM-DD HH:mm')).toHaveValue('');
  await add.click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).toEqual({ bank: 'placeholder-bank', sms: 'Placeholder purchase SMS' });

  // Filled Date: the popup fits the viewport, and the typed value goes out as ts.
  const input = dialog.getByPlaceholder('YYYY-MM-DD HH:mm');
  await input.click();
  const panel = page.locator('.ant-picker-dropdown .ant-picker-panel-container').filter({ visible: true });
  await expect(panel).toBeVisible();
  const vw = page.viewportSize()!;
  await expect.poll(async () => {
    const b = (await panel.boundingBox())!;
    return b.x >= 0 && b.y >= 0 && b.x + b.width <= vw.width && b.y + b.height <= vw.height ? 'inside' : JSON.stringify(b);
  }).toBe('inside');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw.width);
  await page.screenshot({ path: `${SHOTS}/277-${info.project.name}-picker.png` });

  await input.fill('2001-01-05 14:18');
  await input.press('Enter');
  await expect(input).toHaveValue('2001-01-05 14:18');
  await page.screenshot({ path: `${SHOTS}/277-${info.project.name}-filled.png` });
  await add.click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1]).toEqual({ bank: 'placeholder-bank', sms: 'Placeholder purchase SMS', ts: '2001-01-05T14:18:00+03:00' });
});
