import { expect, test, type Page } from '@playwright/test';
import { esc, ser, servePage, REVIEW_ROWS } from './review-rows';
import { stubRules, openRules } from './rules-stub';

// HDD-TODO #256 UI (#278: auto approve lives on a Rule in Settings → Rules).
// Nothing is written: the Rules API is stubbed (rules-stub.ts), SSR rows are
// rewritten in flight, no row is approved.
const HYDRATE = { timeout: 15_000 };
const SHOTS = '/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad';
const ALIAS = { id: 999, ruleId: 1, original: 'PERSON ORIGINAL', alias: 'SHOP ALIAS' };
const FROM_ALIAS = { id: 998, ruleId: 2, original: 'MAIN CARD', alias: 'Household Account' };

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

// #278 — the two Rules the aliases above turn into.
const RULES = [
  { id: 1, accountName: ALIAS.alias, matches: [{ id: ALIAS.id, smsName: ALIAS.original }] },
  { id: 2, accountName: FROM_ALIAS.alias, matches: [{ id: FROM_ALIAS.id, smsName: FROM_ALIAS.original }] },
];
const card = (page: Page, name: string) => page.getByTestId('rule-card').filter({ hasText: name });

// #263/#272: wait out the confirm's zoom-in before clicking. Under load Playwright can press the
// button before the zoom starts and release it after: no click, no onOk.
async function clickConfirm(page: Page, name: string) {
  const confirm = page.locator('.ant-modal-confirm');
  await expect(confirm).toHaveCSS('opacity', '1');
  await confirm.getByRole('button', { name, exact: true }).click();
}

async function openCard(page: Page, name: string) {
  await openRules(page);
  await card(page, name).locator('.ak-autotag-head').click(HYDRATE);
}

test('Rules card: approve on with a cap, edit the cap, off (stubbed)', async ({ page }, info) => {
  const api = stubRules(page, { rules: RULES });
  // #272: the pane reads the currency from /api/settings; a slow live answer held it.
  await page.route('**/api/settings', (r) => r.fulfill({ json: { preferredCurrency: 'JOD' } }));
  await openCard(page, ALIAS.alias);
  const c = card(page, ALIAS.alias);
  await expect(c.getByText(/approved and posted automatically, up to the max amount in JOD/)).toBeVisible();
  const sw = c.getByRole('switch', { name: `Auto approve ${ALIAS.alias}` });
  await expect(sw).not.toBeChecked();
  await c.getByRole('textbox', { name: 'Max amount' }).fill('abc');
  await expect(sw).toBeDisabled();
  await expect(c.getByText(/must be a positive number/)).toBeVisible();
  await c.getByRole('textbox', { name: 'Max amount' }).fill('10.000');
  await sw.click();
  await expect(sw).toBeChecked();
  await expect(c.getByText('up to 10.000 JOD')).toBeVisible();
  await expect(c.getByTestId('rule-kind')).toHaveText('Alias + Auto approve');
  await page.screenshot({ path: `${SHOTS}/278-p3-approve-on-${info.project.name}.png` });

  await c.getByRole('button', { name: 'Edit max amount' }).click();
  await c.getByRole('textbox', { name: 'Max amount' }).fill('');
  await c.getByRole('button', { name: 'Save max amount' }).click();
  await expect(c.getByText('no limit', { exact: true })).toBeVisible();

  await sw.click();
  await expect(sw).not.toBeChecked();
  expect(api.log.filter((l) => l === 'PUT /api/rules/1')).toHaveLength(3);
  expect(api.rules().find((r) => r.id === 1)).toMatchObject({ autoApprove: false, autoApproveMaxAmount: null });
});

test('row action: "Always approve this payee" opens the Rule card, cap prefilled, focus on its switch', async ({ page }, info) => {
  stubRules(page, { rules: RULES });
  await stubTrail(page, '/review', { to: true });
  await page.goto('/review');
  const btn = page.getByRole('button', { name: 'Always approve this payee' }).first();
  await expect(btn).toBeAttached(HYDRATE);
  // Wide table: scroll the cell out from under the sticky Actions column first.
  await btn.evaluate((e) => e.scrollIntoView({ inline: 'center', block: 'center' }));
  await btn.click({ force: true });
  const c = card(page, ALIAS.alias);
  await expect(c.getByRole('textbox', { name: 'Max amount' })).toHaveValue('12.500', HYDRATE);
  await expect(c.getByText(ALIAS.original)).toBeVisible();
  await expect(page.locator('#ak-auto-approve-focus-target')).toBeFocused();
  await page.screenshot({ path: `${SHOTS}/278-p3-row-action-approve-${info.project.name}.png` });
});

// #263: the switch renders only once the pane's fetches land. Under load that was after
// the Modal's open transition, so afterOpenChange found nothing and focus never arrived.
test('row action: focus lands on the switch even when the pane loads after the open transition', async ({ page }) => {
  stubRules(page, { rules: RULES });
  await stubTrail(page, '/review', { to: true });
  await page.goto('/review');
  const btn = page.getByRole('button', { name: 'Always approve this payee' }).first();
  await expect(btn).toBeAttached(HYDRATE);
  // A slow server: the pane's /api/settings answers 1.5 s after the click, well past the ~0.3 s transition.
  await page.route('**/api/settings', async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.continue(); });
  await btn.evaluate((e) => e.scrollIntoView({ inline: 'center', block: 'center' }));
  await btn.click({ force: true });
  await expect(page.getByRole('textbox', { name: 'Max amount' })).toHaveValue('12.500', HYDRATE);
  await expect(page.locator('#ak-auto-approve-focus-target')).toBeFocused();
});

test('row action: hidden once the alias has an entry', async ({ page }) => {
  // #278 — Review reads which SMS names (match ids) belong to a Rule with approve on.
  // #280: Review asks with ?myAccount=0 (no wait on Firefly).
  await page.route(/\/api\/rules\?myAccount=0$/, (r) => r.fulfill({ json: [{ id: 1, autoApprove: true, matches: [{ id: 999 }] }] }));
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
  // #278: the To alias's Rule already has approve on.
  stubRules(page, { rules: [{ ...RULES[0], autoApprove: true }, RULES[1]] });
  await stubTrail(page, '/review', { from: FROM_ALIAS, to: true });
  const rules = page.waitForResponse(/\/api\/rules\?myAccount=0$/);
  await page.goto('/review');
  await rules;
  const btn = page.getByRole('button', { name: 'Always approve this payee' }).first();
  await expect(btn).toBeAttached(HYDRATE);
  await btn.evaluate((e) => e.scrollIntoView({ inline: 'center', block: 'center' }));
  await btn.click({ force: true });
  await expect(card(page, FROM_ALIAS.alias).getByText(FROM_ALIAS.original)).toBeVisible(HYDRATE);
  await expect(page.locator('#ak-auto-approve-focus-target')).toBeFocused();
  await page.screenshot({ path: `${SHOTS}/278-p3-row-action-from-side-${info.project.name}.png` });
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

// #257 — offer the rows already waiting in Review after a switch-on. #278
// (owner): "The confirm lists each row (date, From → To, amount) before
// anything posts." The made-up Review rows (review-rows.ts) are the waiting ones.
const WAITING = REVIEW_ROWS.map((r) => r.id as number);
async function switchOn(page: Page) {
  await servePage(page, '/review');
  await openCard(page, ALIAS.alias);
  await card(page, ALIAS.alias).getByRole('switch').click();
}

test('waiting: switch-on lists the 3 waiting messages; Yes approves exactly those and toasts the outcome', async ({ page }, info) => {
  const api = stubRules(page, { rules: RULES, waitingIds: WAITING });
  await switchOn(page);
  const confirm = page.locator('.ant-modal-confirm');
  await expect(confirm).toContainText('Also approve these 3 waiting messages now?');
  const rows = confirm.getByTestId('waiting-row');
  await expect(rows).toHaveCount(3);
  // Date, From → To and amount, as the Review row shows them (a made-up row dated Jan 3, 2001).
  await expect(rows.first()).toContainText('Placeholder Bank → Placeholder Payee');
  await expect(rows.first()).toContainText('5.000 JOD');
  await expect(rows.first()).toContainText(/, 3\/1 - \d\d:\d\d/);
  await expect(rows.last()).toContainText('Placeholder Bank → PLACEHOLDER SHOP');
  // Wait out the zoom-in so the screenshot shows the settled dialog.
  await expect(page.locator('.ant-modal-wrap .ant-modal').last()).toHaveCSS('opacity', '1');
  await page.screenshot({ path: `${SHOTS}/278-p3-waiting-list-${info.project.name}.png` });
  await confirm.getByRole('button', { name: 'Yes' }).click();
  await expect(page.getByText('2 approved, 1 sent back to Review')).toBeVisible();
  await expect(confirm).toHaveCount(0);
  expect(api.sent.filter((x) => x.path.endsWith('/apply-waiting'))).toEqual([{ method: 'POST', path: '/api/rules/1/apply-waiting', body: { ids: WAITING } }]);
});

test('waiting: a long list scrolls inside the dialog, never the page sideways', async ({ page }, info) => {
  // 40 ids: 3 made-up Review rows, the rest not in Review any more ("Message N" lines).
  const ids = [...WAITING, ...Array.from({ length: 37 }, (_, i) => 800000 + i)];
  stubRules(page, { rules: RULES, waitingIds: ids });
  await switchOn(page);
  const list = page.locator('.ant-modal-confirm [data-testid="waiting-list"] ul');
  await expect(list.getByTestId('waiting-row')).toHaveCount(40);
  await expect(page.locator('.ant-modal-wrap .ant-modal').last()).toHaveCSS('opacity', '1');
  const box = await list.evaluate((e) => ({ scrolls: e.scrollHeight > e.clientHeight, sideways: e.scrollWidth > e.clientWidth }));
  expect(box).toEqual({ scrolls: true, sideways: false });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const yes = page.locator('.ant-modal-confirm').getByRole('button', { name: 'Yes' });
  await expect(yes).toBeInViewport();
  await page.screenshot({ path: `${SHOTS}/278-p3-waiting-list-long-${info.project.name}.png` });
});

test('waiting: No changes nothing; switching back on offers again', async ({ page }) => {
  const api = stubRules(page, { rules: RULES, waitingIds: [WAITING[0]] });
  await switchOn(page);
  const confirm = page.locator('.ant-modal-confirm');
  await expect(confirm).toContainText('Also approve this waiting message now?');
  await expect(confirm.getByTestId('waiting-row')).toHaveCount(1);
  await clickConfirm(page, 'No');
  await expect(confirm).toHaveCount(0);
  const sw = card(page, ALIAS.alias).getByRole('switch');
  await sw.click();
  await expect(sw).not.toBeChecked();
  await expect(confirm).toHaveCount(0);
  await sw.click();
  await expect(confirm).toContainText('Also approve this waiting message now?');
  await clickConfirm(page, 'No');
  expect(api.log.some((l) => l.endsWith('/apply-waiting'))).toBe(false);
});

test('waiting: none waiting, no dialog', async ({ page }) => {
  stubRules(page, { rules: RULES, waitingIds: [] });
  await switchOn(page);
  await expect(card(page, ALIAS.alias).getByRole('switch')).toBeChecked();
  await expect(page.locator('.ant-modal-confirm')).toHaveCount(0);
});
