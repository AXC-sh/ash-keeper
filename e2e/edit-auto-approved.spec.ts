import { expect, test } from '@playwright/test';
import { HISTORY_ROWS, servePage } from './review-rows';

// #275 — History offers Edit on a posted auto_approved row, and an edited one still shows Auto
// with ✏️, whether its message type or an Auto approve entry (present or since deleted) approved it;
// a failed resync stays red. Read-only: made-up rows, every non-GET /api call and the
// Firefly lists are stubbed; nothing reaches Firefly or the DB.
const HYDRATE = { timeout: 15_000 };
const SHOTS = '/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad';
const [A, B, C] = HISTORY_ROWS; // newest first: A is the first row on the page
const RULE = { id: 1, maxAmount: '15.000', alias: 'SHOP ALIAS', original: 'SHOP ORIGINAL' };
const ROWS = [
  { ...A, status: 'auto_approved' },
  { ...B, status: 'approved', editedAutoApproveKind: 'type' },
  // An entry-approved row after a History edit keeps its rule id.
  { ...C, status: 'approved', editedAutoApproveKind: 'entry', autoApproveRuleId: 1, autoApproveRule: RULE },
  // The same after the entry was deleted (rule id gone, the kind stays).
  { ...C, id: 900005, dedupKey: 'placeholder-900005', smsTs: '2000-12-31T12:00:00+03:00', status: 'approved', editedAutoApproveKind: 'entry' },
  { ...C, id: 900000, dedupKey: 'placeholder-900000', smsTs: '2000-12-31T10:00:00+03:00' },
  // A failed resync keeps the red pill, no ✏️.
  { ...C, id: 900006, dedupKey: 'placeholder-900006', smsTs: '2000-12-30T10:00:00+03:00', status: 'edit_failed', editedAutoApproveKind: 'type' },
];

test.beforeEach(async ({ page }) => {
  // Registered first, so the specific stubs below win; any other write gets a 418.
  await page.route('**/api/**', (r) => (r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 418, body: 'stubbed' })));
  for (const list of ['firefly-accounts', 'firefly-categories', 'firefly-tags', 'firefly-currencies']) {
    await page.route(`**/api/${list}`, (r) => r.fulfill({ json: [] }));
  }
  await servePage(page, '/history', undefined, ROWS);
});

// #271: a row refetch can still be in flight when a test ends.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test('an auto_approved row offers Edit the posted transaction and saves through edit-posted', async ({ page }) => {
  const posted: string[] = [];
  await page.route('**/api/messages/*/edit-posted', (r) => { posted.push(r.request().url()); return r.fulfill({ json: { status: 'approved' } }); });
  await page.goto('/history');
  await page.locator('.ant-btn:has(.anticon-more)').first().click(HYDRATE);
  const item = page.getByText('Edit the posted transaction').locator('visible=true').first();
  await expect(item).toBeVisible();
  await item.click();
  const dialog = page.getByRole('dialog').filter({ visible: true }).filter({ has: page.getByRole('button', { name: /\bResync$/ }) }).first();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /\bResync$/ }).click();
  await expect(dialog).toBeHidden();
  expect(posted).toEqual([expect.stringContaining(`/api/messages/${(A as Record<string, unknown>).id}/edit-posted`)]);
});

for (const [n, kind, why] of [
  [0, 'type', 'Auto-approved by the message type'],
  [1, 'entry', 'Auto-approved by the entry for SHOP ALIAS, 5.000 ≤ 15.000 JOD'],
  [2, 'deleted-entry', 'Auto-approved by an entry (since deleted)'],
] as const) {
  test(`an edited ${kind}-auto-approved row shows Auto with ✏️ and its tooltip`, async ({ page }, info) => {
    await page.goto('/history');
    const pencils = page.getByTestId('status-edited-auto');
    await expect(pencils).toHaveCount(3, HYDRATE);
    const pencil = pencils.nth(n);
    await expect(pencil).toBeVisible();
    // Same row: the Auto pill, not Approved.
    await expect(pencil.locator('xpath=..').locator('.ant-tag')).toHaveText('Auto');
    await pencil.hover();
    const tip = page.locator('.ant-tooltip').filter({ visible: true });
    await expect(tip).toHaveText(`${why}\nEdited after auto-approval`);
    await page.screenshot({ path: `${SHOTS}/275-history-edited-${kind}-${info.project.name}.png` });
  });
}

test('the Auto-approved filter finds the edited rows, the Approved filter does not', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'the phone layout filters through chips, not the column filter');
  await page.goto('/history');
  await expect(page.getByTestId('status-edited-auto')).toHaveCount(3, HYDRATE);
  const filterBy = async (label: string) => {
    await page.locator('th:has-text("Status") .ant-table-filter-trigger').first().click();
    const menu = page.locator('.ant-table-filter-dropdown').filter({ visible: true });
    await menu.getByText(label, { exact: true }).click();
    await menu.getByRole('button', { name: 'OK' }).click();
  };
  await filterBy('Auto-approved');
  await expect(page.locator('.ant-table-tbody .ant-tag', { hasText: /^Auto$/ })).toHaveCount(4);
  await expect(page.getByTestId('status-edited-auto')).toHaveCount(3);
  await filterBy('Auto-approved'); // untick
  await filterBy('Approved');
  await expect(page.locator('.ant-table-tbody .ant-tag', { hasText: /^Approved$/ })).toHaveCount(1);
  await expect(page.getByTestId('status-edited-auto')).toHaveCount(0);
  await filterBy('Approved'); // untick
  await filterBy('Edit failed');
  await expect(page.locator('.ant-table-tbody .ant-tag', { hasText: /^Edit failed$/ })).toHaveCount(1);
  await expect(page.getByTestId('status-edited-auto')).toHaveCount(0);
});
