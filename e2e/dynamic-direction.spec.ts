import { expect, test, type Page } from '@playwright/test';
import { freshFetch, servePage } from './review-rows';

// HDD-TODO #243 UI. Read-only: pages are rewritten in flight (SSR props), the
// edit POST is fulfilled by a stub — nothing is written, nothing is approved.
// History renders ~350 rows; hydration can pass 5 s when all three projects run at once.
const HYDRATE = { timeout: 15_000 };
const SHOTS = '/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad';

// Make every SSR row a dynamic-template row with the given decided direction.
// opts.unknown sets directionUnknown (Firefly unreachable); opts.status and
// opts.currency force every row's status / currency so row gates other than
// direction (status, base amount) can't decide the outcome.
async function stubRows(page: Page, path: string, decided: string | null, opts: { unknown?: boolean; status?: string; currency?: string } = {}) {
  await servePage(page, path, (html) => {
    html = html
      .replace(/&quot;directionSource&quot;:\[0,&quot;\w+&quot;\]/g, '&quot;directionSource&quot;:[0,&quot;dynamic&quot;]')
      .replace(/&quot;typeDirection&quot;:\[0,[^\]]*\]/g, '&quot;typeDirection&quot;:[0,&quot;dynamic&quot;]')
      .replace(/&quot;decidedDirection&quot;:\[0,[^\]]*\]/g, `&quot;decidedDirection&quot;:[0,${decided ? `&quot;${decided}&quot;` : 'null'}]`)
      .replace(/&quot;directionUnknown&quot;:\[0,\w+\]/g, `&quot;directionUnknown&quot;:[0,${opts.unknown ? 'true' : 'false'}]`);
    if (opts.status) html = html.replace(/&quot;status&quot;:\[0,&quot;\w+&quot;\]/g, `&quot;status&quot;:[0,&quot;${opts.status}&quot;]`);
    if (opts.currency) html = html.replace(/&quot;extractedCurrency&quot;:\[0,[^\]]*\]/g, `&quot;extractedCurrency&quot;:[0,&quot;${opts.currency}&quot;]`);
    return html;
  });
}

for (const [path, name] of [['/review', 'review'], ['/history', 'history']] as const) {
  test(`${name}: decided label " • Transfer"`, async ({ page }, info) => {
    await stubRows(page, path, 'transfer');
    await page.goto(path);
    const s = page.getByTestId('direction-suffix').first();
    await expect(s).toHaveText('• Transfer', HYDRATE);
    await page.screenshot({ path: `${SHOTS}/${name}-decided-${info.project.name}.png` });
  });
}

test('review: undecided shows " • Pick direction", Approve disabled, Edit sends direction', async ({ page }, info) => {
  await stubRows(page, '/review', null);
  await page.goto('/review');
  const s = page.getByTestId('direction-suffix').first();
  await expect(s).toHaveText('• Pick direction', HYDRATE);
  expect(await s.evaluate((e) => getComputedStyle(e).color)).not.toBe(await page.locator('body').evaluate((e) => getComputedStyle(e).color));
  await expect(page.getByRole('button', { name: /Approve/ }).first()).toBeDisabled();
  await page.screenshot({ path: `${SHOTS}/review-undecided-${info.project.name}.png` });

  let sent: Record<string, unknown> | null = null;
  await page.route('**/api/messages/*/edit', async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  const more = page.locator('.ant-btn:has(.anticon-more), button:has(.anticon-ellipsis)').first();
  await more.click();
  await page.getByText('Edit extracted fields').first().click();
  const sel = page.getByTestId('edit-direction').first();
  await expect(sel).toBeVisible();
  await expect(sel).toContainText('Automatic (undecided)');
  await sel.click();
  await page.locator('.ant-select-item-option', { hasText: 'Deposit' }).click();
  await page.screenshot({ path: `${SHOTS}/review-edit-direction-${info.project.name}.png` });
  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect.poll(() => sent?.direction).toBe('deposit');
});

// First row's selection checkbox: desktop table body, or the mobile card list
// (whose first checkbox is the Select-all toggle).
const rowCheckbox = (p: Page, project: string) => project === 'phone'
  ? p.locator('.ant-checkbox-input').nth(1)
  : p.getByRole('checkbox', { name: 'Select row 1', exact: true });

// Review finding 2: Firefly unreachable is not "undecidable".
for (const [path, name] of [['/review', 'review'], ['/history', 'history']] as const) {
  test(`${name}: Firefly unreachable shows muted " • Firefly unreachable"`, async ({ page }, info) => {
    await stubRows(page, path, null, { unknown: true });
    await page.goto(path);
    const s = page.getByTestId('direction-suffix').first();
    await expect(s).toHaveText('• Firefly unreachable', HYDRATE);
    const muted = await page.locator('body').evaluate((e) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--color-muted)';
      e.appendChild(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    });
    expect(await s.evaluate((e) => getComputedStyle(e).color)).toBe(muted);
    await s.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/${name}-unreachable-${info.project.name}.png` });
  });
}

test('review: Firefly unreachable leaves Approve and the row checkbox enabled', async ({ page }, info) => {
  await stubRows(page, '/review', null, { unknown: true, status: 'pending_review', currency: 'JOD' });
  await page.goto('/review');
  await expect(page.getByTestId('direction-suffix').first()).toHaveText('• Firefly unreachable', HYDRATE);
  await expect(page.getByRole('button', { name: /Approve/ }).first()).toBeEnabled();
  await expect(rowCheckbox(page, info.project.name)).toBeEnabled();
});

// Review finding 3: a row that needs a direction pick can't be bulk-selected;
// the bulk toast names the rows the server skipped for that reason.
test('review: undecidable row checkbox disabled; bulk toast counts rows needing a direction', async ({ page }, info) => {
  const box = () => rowCheckbox(page, info.project.name);
  await stubRows(page, '/review', null, { status: 'pending_review', currency: 'JOD' });
  await page.goto('/review');
  await expect(page.getByTestId('direction-suffix').first()).toHaveText('• Pick direction', HYDRATE);
  await expect(box()).toBeDisabled();

  await page.unrouteAll();
  await stubRows(page, '/review', 'transfer', { status: 'pending_review', currency: 'JOD' });
  let bulkCalled = false;
  await page.route('**/api/messages/bulk-approve', async (route) => {
    bulkCalled = true;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sent: 0, failed: 0, skipped: 2, skippedNeedsDirection: 2 }) });
  });
  await page.goto('/review');
  await expect(box()).toBeEnabled();
  await box().check({ force: true });
  await page.getByRole('button', { name: /Send.*Firefly/i }).first().click();
  await expect.poll(() => bulkCalled).toBe(true);
  await expect(page.getByText('0 sent, 0 failed, 2 skipped (need a direction, pick it in Edit)')).toBeVisible();
});

// Review finding 4: History's Edit offers the same Direction select and sends it to edit-posted.
test('history: Edit on a dynamic row shows Direction and sends it', async ({ page }, info) => {
  await stubRows(page, '/history', null, { status: 'edit_failed' });
  let sent: Record<string, unknown> | null = null;
  await page.route('**/api/messages/*/edit-posted', async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"status":"edit_failed"}' });
  });
  await page.goto('/history');
  await expect(page.getByTestId('direction-suffix').first()).toHaveText('• Pick direction', HYDRATE);
  await page.locator('.ant-btn:has(.anticon-more), button:has(.anticon-ellipsis)').first().click();
  await page.getByText('Edit the posted transaction').first().click();
  const sel = page.getByTestId('edit-direction').first();
  await expect(sel).toBeVisible();
  await expect(sel).toContainText('Automatic (undecided)');
  await sel.click();
  await page.locator('.ant-select-item-option', { hasText: 'Deposit' }).click();
  await expect(sel).toContainText('Deposit');
  await sel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/history-edit-direction-${info.project.name}.png` });
  await page.getByRole('button', { name: /Resync$/ }).first().click();
  await expect.poll(() => sent?.direction).toBe('deposit');
});

test('builder: Dynamic option + Firefly-worded tooltip; Banks card shows Dynamic', async ({ page }) => {
  await page.route('**/api/message-types', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await freshFetch(route);
    const rows = await res.json();
    if (rows.length) rows[0].direction = 'dynamic';
    await route.fulfill({ response: res, json: rows });
  });
  await page.goto('/review');
  await page.getByTitle('Settings (Ctrl/Cmd+,)').click();
  await page.getByText('Banks', { exact: true }).first().click();
  await expect(page.getByText('• Dynamic').first()).toBeVisible();
  await page.getByText('New Template').first().click();
  const dir = page.locator('select').filter({ has: page.locator('option[value="dynamic"]') });
  await expect(dir.locator('option[value="dynamic"]')).toHaveText('Dynamic');
  await page.locator('label:has-text("Direction") .anticon-question-circle').click();
  await expect(page.getByText('Ashkeeper picks one of the above from the From and To accounts')).toBeVisible();
  await expect(page.getByText('From an asset account (or a liability) to an expense account or a liability')).toBeVisible();
});
