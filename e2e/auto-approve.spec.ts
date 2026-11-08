import { expect, test, type Page } from '@playwright/test';
import { esc, ser, servePage } from './review-rows';

// HDD-TODO #256 UI. Nothing is written: the Auto approve API is stubbed with
// page.route, SSR rows are rewritten in flight, no row is approved.
const HYDRATE = { timeout: 15_000 };
const SHOTS = '/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad';
const ALIAS = { id: 999, original: 'PERSON ORIGINAL', alias: 'SHOP ALIAS' };
const FROM_ALIAS = { id: 998, original: 'MAIN CARD', alias: 'Household Account' };

interface TagRule { fromAccount: string; toAccount: string; category: string | null; tags: string[] }
interface Trail {
  from?: boolean | typeof ALIAS; to?: boolean; tagged?: boolean; tagRule?: TagRule;
  rule?: string | null; ruleAlias?: typeof ALIAS; status?: string;
}
async function stubTrail(page: Page, path: string, t: Trail) {
  // #265: the From/To kind labels come from /api/firefly-accounts after load. Under load that
  // landed after a trail hover, "Will default to Expense account" shrank to "Expense account",
  // the trail moved up from under the mouse and its tooltip closed. An empty list leaves every
  // label as first rendered, so nothing moves when it lands.
  await page.route('**/api/firefly-accounts', (r) => r.fulfill({ json: [] }));
  await servePage(page, path, (h) => {
    let html = h;
    const set = (key: string, v: unknown) => {
      html = html.replace(new RegExp(`&quot;${key}&quot;:\\[0,(?:\\{[^}]*\\}|[^\\],]*)\\]`, 'g'), esc(`"${key}":${ser(v)}`));
    };
    set('aliasedFrom', t.from === true ? ALIAS : (t.from || null));
    set('aliasedTo', t.to ? ALIAS : null);
    set('autoTagged', !!t.tagged);
    set('autoTagRule', t.tagRule ?? null);
    const ra = t.ruleAlias ?? ALIAS;
    set('autoApproveRule', t.rule === undefined ? null : { id: 1, maxAmount: t.rule, alias: ra.alias, original: ra.original });
    set('extractedAmount', '12.500');
    set('extractedCurrency', 'JOD');
    if (t.status) set('status', t.status);
    return html;
  });
}

const combos: [string, Trail, string][] = [
  ['aliased only', { from: true }, 'Aliased'],
  ['tagged only', { tagged: true }, 'Auto-tagged'],
  ['aliased + tagged', { to: true, tagged: true }, 'Aliased → Auto-tagged'],
];
for (const [name, t, text] of combos) {
  test(`review trail: ${name}`, async ({ page }, info) => {
    await stubTrail(page, '/review', t);
    await page.goto('/review');
    await expect(page.getByTestId('trail-line').first()).toHaveText(text, HYDRATE);
    if (t.from || t.to) {
      await page.getByTestId('trail-aliased').first().click();
      await expect(page.getByText('PERSON ORIGINAL → SHOP ALIAS').first()).toBeVisible();
    }
    if (name === 'aliased + tagged') await page.screenshot({ path: `${SHOTS}/review-trail-${info.project.name}.png` });
  });
}

test('review trail: no steps, no line', async ({ page }) => {
  await stubTrail(page, '/review', {});
  await page.goto('/review');
  await expect(page.locator('.ak-account-cell, [id^="ak-row-"]').first()).toBeVisible(HYDRATE);
  await expect(page.getByTestId('trail-line')).toHaveCount(0);
});

test('history trail: all three steps, tooltips, Send back for a rule-approved row', async ({ page }, info) => {
  await stubTrail(page, '/history', { to: true, tagged: true, rule: '15.000', status: 'auto_approved' });
  await page.goto('/history');
  const line = page.getByTestId('trail-line').first();
  await expect(line).toHaveText('Aliased → Auto-tagged → Auto-approved', HYDRATE);
  await line.getByTestId('trail-tagged').hover();
  await expect(page.getByText('Category/tags set by an Auto Tag rule').first()).toBeVisible();
  await line.getByTestId('trail-approved').hover();
  await expect(page.getByText('Auto-approved by the entry for SHOP ALIAS, 12.500 ≤ 15.000 JOD').first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/history-trail-${info.project.name}.png` });
  // Send back appears only if the row has a Firefly transaction id: stubbed rows keep their real ids.
  const withTx = await page.locator('[aria-label="rollback"], .anticon-rollback').count();
  expect(withTx).toBeGreaterThan(0);
});

test('history trail: "no limit" cap text', async ({ page }) => {
  await stubTrail(page, '/history', { to: true, rule: null, status: 'auto_approved' });
  await page.goto('/history');
  await page.getByTestId('trail-approved').first().hover();
  await expect(page.getByText('Auto-approved by the entry for SHOP ALIAS, no limit').first()).toBeVisible(HYDRATE);
});

test('history: auto_approved row WITHOUT a rule has no Send back', async ({ page }) => {
  await stubTrail(page, '/history', { status: 'auto_approved' });
  await page.goto('/history');
  await expect(page.locator('tr.ant-table-row, [id^="ak-row-"]').first()).toBeVisible(HYDRATE);
  await expect(page.locator('.anticon-rollback')).toHaveCount(0);
});

// waiting: the waitingCount a POST / switch-on PUT replies with (#257).
function stubAutoApproveApi(page: Page, waiting = 0) {
  let entries: Record<string, unknown>[] = [];
  let nextId = 1;
  const log: string[] = [];
  void page.route('**/api/account-overrides', (r) => r.request().method() === 'GET'
    ? r.fulfill({ json: [ALIAS, FROM_ALIAS].map((a) => ({ id: a.id, originalAccountName: a.original, overrideAccountName: a.alias, createdAt: 1 })) })
    : r.continue());
  void page.route('**/api/auto-approve-rules**', async (r) => {
    const req = r.request();
    const m = req.method();
    log.push(`${m} ${new URL(req.url()).pathname}`);
    if (req.url().endsWith('/apply-waiting')) return r.fulfill({ json: { approved: [11, 12], failed: [], backToReview: [13] } });
    const id = Number(new URL(req.url()).pathname.split('/').pop());
    if (m === 'GET') return r.fulfill({ json: entries });
    if (m === 'POST') {
      const b = req.postDataJSON();
      const row = { id: nextId++, accountOverrideId: b.accountOverrideId, maxAmount: b.maxAmount || null, enabled: true,
        originalAccountName: ALIAS.original, overrideAccountName: ALIAS.alias };
      entries.push(row);
      return r.fulfill({ status: 201, json: { ...row, waitingCount: waiting } });
    }
    if (m === 'PUT') {
      entries = entries.map((e) => (e.id === id ? { ...e, ...req.postDataJSON() } : e));
      const row = entries.find((e) => e.id === id)!;
      return r.fulfill({ json: { ...row, waitingCount: row.enabled ? waiting : 0 } });
    }
    entries = entries.filter((e) => e.id !== id);
    return r.fulfill({ status: 204, body: '' });
  });
  return log;
}

// #263/#272: wait out the confirm's zoom-in before clicking. Under load Playwright can press the
// button before the zoom starts and release it after: no click, no onOk.
async function clickConfirm(page: Page, name: string) {
  const confirm = page.locator('.ant-modal-confirm');
  await expect(confirm).toHaveCSS('opacity', '1');
  await confirm.getByRole('button', { name, exact: true }).click();
}

test('pane: add, toggle, delete (stubbed)', async ({ page }, info) => {
  const log = stubAutoApproveApi(page);
  // #272: the pane's list refresh also reads the currency from /api/settings; a slow live answer held it.
  await page.route('**/api/settings', (r) => r.fulfill({ json: { preferredCurrency: 'JOD' } }));
  await page.goto('/review');
  await page.getByTitle('Settings (Ctrl/Cmd+,)').click();
  await page.getByRole('button', { name: 'Auto approve', exact: true }).click();
  await expect(page.getByText('No entries yet.')).toBeVisible(HYDRATE);
  await expect(page.getByText(/approved and posted automatically, up to the max amount in JOD/)).toBeVisible();

  const add = page.locator('#ak-auto-approve-focus-target');
  await expect(add).toBeDisabled();
  await page.getByLabel('Alias').click();
  await page.locator('.ant-select-item-option', { hasText: 'PERSON ORIGINAL → SHOP ALIAS' }).click();
  await page.getByLabel('Max amount').fill('abc');
  await expect(add).toBeDisabled();
  await expect(page.getByText(/must be a positive number/)).toBeVisible();
  await page.getByLabel('Max amount').fill('10.000');
  await expect(add).toBeEnabled();
  await add.click();

  const entry = page.getByTestId('auto-approve-entry');
  await expect(entry).toContainText('PERSON ORIGINAL → SHOP ALIAS');
  await expect(entry).toContainText('up to 10.000 JOD');
  await page.screenshot({ path: `${SHOTS}/pane-${info.project.name}.png` });

  await entry.getByRole('switch').click();
  await expect(entry.getByRole('switch')).not.toBeChecked();
  expect(log.some((l) => l.startsWith('PUT '))).toBe(true);

  await page.getByRole('button', { name: /^Delete:/ }).click();
  await clickConfirm(page, 'Delete');
  await expect(page.getByText('No entries yet.')).toBeVisible();
  expect(log.some((l) => l.startsWith('DELETE '))).toBe(true);
});

test('row action: "Always approve this payee" opens the pane prefilled with alias + amount', async ({ page }, info) => {
  stubAutoApproveApi(page);
  await stubTrail(page, '/review', { to: true });
  await page.goto('/review');
  const btn = page.getByRole('button', { name: 'Always approve this payee' }).first();
  await expect(btn).toBeAttached(HYDRATE);
  // Wide table: scroll the cell out from under the sticky Actions column first.
  await btn.evaluate((e) => e.scrollIntoView({ inline: 'center', block: 'center' }));
  await btn.click({ force: true });
  await expect(page.getByLabel('Max amount')).toHaveValue('12.500', HYDRATE);
  await expect(page.locator('.ak-settings-root').getByText('PERSON ORIGINAL → SHOP ALIAS')).toBeVisible();
  await expect(page.locator('#ak-auto-approve-focus-target')).toBeFocused();
  await page.screenshot({ path: `${SHOTS}/row-action-prefill-${info.project.name}.png` });
});

// #263: the Add button renders only once the pane's fetches land. Under load that was after
// the Modal's open transition, so afterOpenChange found no button and focus never arrived.
test('row action: focus lands on Add even when the pane loads after the open transition', async ({ page }) => {
  stubAutoApproveApi(page);
  await stubTrail(page, '/review', { to: true });
  await page.goto('/review');
  const btn = page.getByRole('button', { name: 'Always approve this payee' }).first();
  await expect(btn).toBeAttached(HYDRATE);
  // A slow server: the pane's /api/settings answers 1.5 s after the click, well past the ~0.3 s transition.
  await page.route('**/api/settings', async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.continue(); });
  await btn.evaluate((e) => e.scrollIntoView({ inline: 'center', block: 'center' }));
  await btn.click({ force: true });
  await expect(page.getByLabel('Max amount')).toHaveValue('12.500', HYDRATE);
  await expect(page.locator('#ak-auto-approve-focus-target')).toBeFocused();
});

test('row action: hidden once the alias has an entry', async ({ page }) => {
  await page.route('**/api/auto-approve-rules', (r) => r.fulfill({ json: [{ id: 1, accountOverrideId: 999, maxAmount: null, enabled: true, originalAccountName: 'x', overrideAccountName: 'y' }] }));
  await stubTrail(page, '/review', { to: true });
  await page.goto('/review');
  await expect(page.getByTestId('trail-line').first()).toBeVisible(HYDRATE);
  await expect(page.getByRole('button', { name: 'Always approve this payee' })).toHaveCount(0);
});

// Review findings on #256.
test('history trail: tooltips name the entry\'s own alias and the Auto Tag rule (both sides aliased)', async ({ page }, info) => {
  await stubTrail(page, '/history', {
    from: FROM_ALIAS, to: true, tagged: true, rule: '15.000', ruleAlias: FROM_ALIAS, status: 'auto_approved',
    tagRule: { fromAccount: FROM_ALIAS.alias, toAccount: ALIAS.alias, category: '🍽️ Takeout', tags: [] },
  });
  await page.goto('/history');
  const line = page.getByTestId('trail-line').first();
  await expect(line).toHaveText('Aliased → Auto-tagged → Auto-approved', HYDRATE);
  await line.getByTestId('trail-tagged').hover();
  await expect(page.getByText(`Rule: ${FROM_ALIAS.alias} → ${ALIAS.alias}, 🍽️ Takeout`).first()).toBeVisible();
  await line.getByTestId('trail-approved').hover();
  await expect(page.getByText(`Auto-approved by the entry for ${FROM_ALIAS.alias}, 12.500 ≤ 15.000 JOD`).first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/history-trail-both-sides-${info.project.name}.png` });
});

test('row action: offered on the From side when only the To alias has an entry', async ({ page }, info) => {
  stubAutoApproveApi(page);
  // Overrides the stub's GET: the To alias already has an entry.
  await page.route('**/api/auto-approve-rules', (r) => r.fulfill({ json: [{ id: 1, accountOverrideId: ALIAS.id, maxAmount: null, enabled: true, originalAccountName: ALIAS.original, overrideAccountName: ALIAS.alias }] }));
  await stubTrail(page, '/review', { from: FROM_ALIAS, to: true });
  const rules = page.waitForResponse('**/api/auto-approve-rules');
  await page.goto('/review');
  await rules;
  const btn = page.getByRole('button', { name: 'Always approve this payee' }).first();
  await expect(btn).toBeAttached(HYDRATE);
  await btn.evaluate((e) => e.scrollIntoView({ inline: 'center', block: 'center' }));
  await btn.click({ force: true });
  await expect(page.locator('.ak-settings-root').getByText(`${FROM_ALIAS.original} → ${FROM_ALIAS.alias}`)).toBeVisible(HYDRATE);
  await page.screenshot({ path: `${SHOTS}/row-action-from-side-${info.project.name}.png` });
});

// Owner decision: a row the entry posted, then edited in History.
for (const status of ['approved', 'edit_failed']) {
  test(`history trail: ${status} row with an entry shows "Auto-approved ✏️" and keeps Send back`, async ({ page }, info) => {
    await stubTrail(page, '/history', { rule: '15.000', status });
    await page.goto('/history');
    const step = page.getByTestId('trail-approved').first();
    await expect(step).toHaveText('Auto-approved ✏️', HYDRATE);
    await step.hover();
    const tip = page.getByRole('tooltip').filter({ hasText: 'Edited after auto-approval' });
    await expect(tip).toBeVisible();
    await expect(tip).toContainText('Auto-approved by the entry for SHOP ALIAS, 12.500 ≤ 15.000 JOD');
    // Wait out the fade-in so the screenshot shows the tooltip.
    await expect(page.locator('.ant-tooltip', { has: tip })).toHaveCSS('opacity', '1');
    if (status === 'approved') await page.screenshot({ path: `${SHOTS}/history-trail-edited-${info.project.name}.png` });
    expect(await page.locator('.anticon-rollback').count()).toBeGreaterThan(0);
  });
}

// #257 — offer the rows already waiting in Review after an add / switch-on.
async function addEntry(page: Page) {
  await page.goto('/review');
  await page.getByTitle('Settings (Ctrl/Cmd+,)').click();
  await page.getByRole('button', { name: 'Auto approve', exact: true }).click();
  await expect(page.getByText('No entries yet.')).toBeVisible(HYDRATE);
  await page.getByLabel('Alias').click();
  await page.locator('.ant-select-item-option', { hasText: 'PERSON ORIGINAL → SHOP ALIAS' }).click();
  await page.locator('#ak-auto-approve-focus-target').click();
}

test('waiting: add offers the 3 waiting messages; Yes approves and toasts the outcome', async ({ page }, info) => {
  const log = stubAutoApproveApi(page, 3);
  await addEntry(page);
  const confirm = page.locator('.ant-modal-confirm');
  await expect(confirm).toContainText('Also approve these 3 waiting messages now?');
  await expect(confirm.getByRole('button', { name: 'Yes' })).toBeVisible();
  // Wait out the zoom-in so the screenshot shows the settled dialog.
  await expect(page.locator('.ant-modal-wrap .ant-modal').last()).toHaveCSS('opacity', '1');
  await page.screenshot({ path: `${SHOTS}/waiting-confirm-${info.project.name}.png` });
  await confirm.getByRole('button', { name: 'Yes' }).click();
  await expect(page.getByText('2 approved, 1 sent back to Review')).toBeVisible();
  await expect(confirm).toHaveCount(0);
  expect(log.filter((l) => l.endsWith('/apply-waiting'))).toEqual(['POST /api/auto-approve-rules/1/apply-waiting']);
});

test('waiting: No changes nothing; switching back on offers again', async ({ page }) => {
  const log = stubAutoApproveApi(page, 1);
  await addEntry(page);
  const confirm = page.locator('.ant-modal-confirm');
  await expect(confirm).toContainText('Also approve this waiting message now?');
  await clickConfirm(page, 'No');
  await expect(confirm).toHaveCount(0);
  const sw = page.getByTestId('auto-approve-entry').getByRole('switch');
  await sw.click();
  await expect(sw).not.toBeChecked();
  await expect(confirm).toHaveCount(0);
  await sw.click();
  await expect(confirm).toContainText('Also approve this waiting message now?');
  await clickConfirm(page, 'No');
  expect(log.some((l) => l.endsWith('/apply-waiting'))).toBe(false);
});

test('waiting: none waiting, no dialog', async ({ page }) => {
  stubAutoApproveApi(page, 0);
  await addEntry(page);
  await expect(page.getByTestId('auto-approve-entry')).toBeVisible();
  await expect(page.locator('.ant-modal-confirm')).toHaveCount(0);
});
