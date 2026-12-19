import { expect, test, type Page } from '@playwright/test';
import { stubRules, openRules, TYPE, type StubRule } from './rules-stub';
import { servePage } from './review-rows';

// #278 — Settings → Rules: cards grouped by Rule with a My accounts section,
// the New rule wizard (Skip / Back), SMS names, the Covers line, the
// confirm before approve on an own-account Rule, the empty-Rule auto-delete
// and the token rename rewrite. Everything is stubbed (rules-stub.ts):
// nothing reaches the DB or Firefly. Placeholder names only.
const HYDRATE = { timeout: 15_000 };
const SHOTS = '/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad';
const LINE = { messageTypeId: TYPE.id, fromAccount: 'Placeholder Bank', category: 'Placeholder Food', tags: ['Placeholder Treat'] };
const RULES: StubRule[] = [
  {
    id: 1, accountName: 'Placeholder Diner', autoApprove: true, autoApproveMaxAmount: '2.000',
    matches: [{ id: 11, smsName: 'PLACEHOLDER PERSON ONE' }, { id: 12, smsName: 'PLACEHOLDER PERSON TWO' }],
    tagLines: [{ id: 101, ...LINE }],
  },
  { id: 2, accountName: 'Placeholder Kiosk', matches: [{ id: 21, smsName: 'PLACEHOLDER KIOSK {branch}' }] },
  { id: 3, accountName: 'Placeholder Card', tagLines: [{ id: 301, ...LINE, fromAccount: null, category: 'Placeholder Card Payment', tags: [] }] },
  { id: 4, accountName: 'Placeholder Lone', matches: [{ id: 41, smsName: 'PLACEHOLDER LONE NAME' }] },
];
const TOKENS = [{ id: 1, name: 'branch', shape: '\\d+' }];
const SEEN = ['PLACEHOLDER KIOSK 12', 'PLACEHOLDER KIOSK 207', 'PLACEHOLDER SHOP 3', 'PLACEHOLDER SHOP 41', 'PLACEHOLDER SHOP'];

function setup(page: Page, over: Partial<Parameters<typeof stubRules>[1]> = {}) {
  void page.route('**/api/settings', (r) => r.fulfill({ json: { preferredCurrency: 'JOD' } }));
  void page.route('**/api/firefly-accounts', (r) => r.fulfill({ json: [] }));
  return stubRules(page, { rules: RULES, tokens: TOKENS, myAccounts: ['Placeholder Card'], seen: SEEN, ...over });
}
// Commit a typed account name: the picker live-commits as you type; close it
// with Escape on desktop, with its sheet's Close on the phone (Escape there can
// also reach the Settings sheet below it).
async function closePicker(page: Page, phone: boolean) {
  if (phone) await page.locator('.ant-drawer', { hasText: 'Choose account' }).getByRole('button', { name: 'Close', exact: true }).click();
  else await page.keyboard.press('Escape');
}
const card = (page: Page, name: string) => page.getByTestId('rule-card').filter({ hasText: name });
const open = (page: Page, name: string) => card(page, name).locator('.ak-autotag-head').click();
// Wait out antd's motion so a screenshot shows the settled state (finite animations only; a spinner loops forever).
const settled = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations()
  .filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));

test('list: one card per Rule with its kind line; own accounts under My accounts', async ({ page }, info) => {
  setup(page);
  await openRules(page);
  const cards = page.getByTestId('rule-card');
  await expect(cards).toHaveCount(4, HYDRATE);
  // Payee Rules by name, then the My accounts section.
  await expect(cards.locator('.ak-autotag-head > span > span:first-child')).toHaveText(['Placeholder Diner', 'Placeholder Kiosk', 'Placeholder Lone', 'Placeholder Card']);
  await expect(page.getByTestId('my-accounts').getByTestId('rule-card')).toHaveText(/Placeholder Card/);
  await expect(card(page, 'Placeholder Diner').getByTestId('rule-kind')).toHaveText('Alias + Auto tag + Auto approve');
  await expect(card(page, 'Placeholder Card').getByTestId('rule-kind')).toHaveText('Auto tag');
  await expect(page.getByTestId('rules-counts')).toHaveText('4 rules · 4 SMS names · 2 auto tag lines · 1 auto approve');

  await open(page, 'Placeholder Diner');
  const diner = card(page, 'Placeholder Diner');
  await expect(diner.getByText('PLACEHOLDER PERSON ONE')).toBeVisible();
  await expect(diner.getByText('PLACEHOLDER PERSON TWO')).toBeVisible();
  await expect(diner.getByTestId('tag-line')).toContainText(`${TYPE.name} (${TYPE.bankSlug}) · only From Placeholder Bank`);
  await expect(diner.getByText('up to 2.000 JOD')).toBeVisible();
  await open(page, 'Placeholder Kiosk');
  await expect(card(page, 'Placeholder Kiosk').getByText('Covers: PLACEHOLDER KIOSK 12 ✓ · PLACEHOLDER KIOSK 207 ✓')).toBeVisible();
  await settled(page);
  await page.screenshot({ path: `${SHOTS}/278-p3-list-${info.project.name}.png` });

  await page.getByLabel('Search rules').fill('kiosk 2');
  await expect(cards).toHaveCount(0);
  await page.getByLabel('Search rules').fill('person two');
  await expect(cards).toHaveCount(1);
  await expect(page.getByTestId('rules-counts')).toHaveText(/^Showing 1 of 4 · /);
});

test('wizard: a {token} SMS name with its Covers line, an alias, Skip auto tag, approve with a cap', async ({ page }, info) => {
  const api = setup(page);
  await openRules(page);
  await page.getByRole('button', { name: 'New rule' }).click(HYDRATE);
  const wizard = page.getByTestId('rule-wizard');
  await expect(wizard.getByRole('button', { name: 'Skip' })).toHaveCount(0);
  await expect(wizard.getByRole('button', { name: 'Next' })).toBeDisabled();
  await page.getByLabel('Name as it appears in the SMS').fill('PLACEHOLDER SHOP {branch}');
  await expect(wizard.getByTestId('covers')).toHaveText('Covers: PLACEHOLDER SHOP 3 ✓ · PLACEHOLDER SHOP 41 ✓');
  await settled(page);
  await page.screenshot({ path: `${SHOTS}/278-p3-wizard-match-${info.project.name}.png` });
  await wizard.getByRole('button', { name: 'Next' }).click();

  // A {token} name can't keep itself as the name: no Skip on Alias.
  await expect(wizard.getByRole('button', { name: 'Skip' })).toHaveCount(0);
  await page.locator('#ak-account-override-focus-target').click();
  await page.getByPlaceholder('Search or type a new account name…').fill('Placeholder Shop');
  await closePicker(page, info.project.name === 'phone');
  await wizard.getByRole('button', { name: 'Next' }).click();

  await expect(wizard.getByLabel('Message type')).toBeVisible();
  await wizard.getByRole('button', { name: 'Skip' }).click();
  await wizard.getByLabel('Max amount').fill('3.000');
  // Owner: approve "Off by default" — "You switch it on on purpose."
  const approve = wizard.getByRole('switch', { name: 'Approve automatically' });
  await expect(approve).not.toBeChecked();
  await expect(wizard.getByTestId('wizard-kind')).toHaveText('Placeholder Shop: Alias');
  await approve.click();
  await expect(wizard.getByTestId('wizard-kind')).toHaveText('Placeholder Shop: Alias + Auto approve');
  await settled(page);
  await page.screenshot({ path: `${SHOTS}/278-p3-wizard-approve-${info.project.name}.png` });
  await wizard.getByRole('button', { name: 'Create rule' }).click();

  await expect(wizard).toHaveCount(0);
  expect(api.sent.at(-1)).toEqual({
    method: 'POST', path: '/api/rules',
    body: { accountName: 'Placeholder Shop', accountId: null, matches: ['PLACEHOLDER SHOP {branch}'], tagLines: [], autoApprove: true, autoApproveMaxAmount: '3.000' },
  });
  // The new card opens.
  const shop = card(page, 'Placeholder Shop');
  await expect(shop.getByTestId('rule-kind')).toHaveText('Alias + Auto approve');
  await expect(shop.getByText('PLACEHOLDER SHOP {branch}')).toBeVisible();
});

test('wizard: Skip on Alias keeps the SMS name as the Rule; Back un-skips; an auto tag line', async ({ page }) => {
  const api = setup(page);
  await openRules(page);
  await page.getByRole('button', { name: 'New rule' }).click(HYDRATE);
  const wizard = page.getByTestId('rule-wizard');
  await page.getByLabel('Name as it appears in the SMS').fill('PLACEHOLDER NEW SHOP');
  await expect(wizard.getByTestId('covers')).toHaveText('Covers no name seen in your messages yet');
  await wizard.getByRole('button', { name: 'Next' }).click();
  await wizard.getByRole('button', { name: 'Skip' }).click();
  // Back to Alias: its Next works again once a name is picked; skip it again.
  await wizard.getByRole('button', { name: 'Back' }).click();
  await expect(wizard.getByRole('button', { name: 'Next' })).toBeDisabled();
  await wizard.getByRole('button', { name: 'Skip' }).click();

  await expect(wizard.getByRole('button', { name: 'Next' })).toBeDisabled();
  await wizard.getByLabel('Message type').selectOption(String(TYPE.id));
  await wizard.getByLabel('Category', { exact: true }).fill('Placeholder Groceries');
  await wizard.getByRole('button', { name: 'Next' }).click();
  await wizard.getByRole('button', { name: 'Skip' }).click();

  await expect(wizard).toHaveCount(0);
  expect(api.sent.at(-1)?.body).toEqual({
    accountName: 'PLACEHOLDER NEW SHOP', accountId: null, matches: [],
    tagLines: [{ messageTypeId: TYPE.id, fromAccount: null, category: 'Placeholder Groceries', tags: [] }],
    autoApprove: false, autoApproveMaxAmount: null,
  });
  await expect(card(page, 'PLACEHOLDER NEW SHOP').getByTestId('rule-kind')).toHaveText('Auto tag');
});

test('wizard: an SMS name another Rule has is refused at Match; Cancel leaves the list', async ({ page }) => {
  setup(page);
  await openRules(page);
  await page.getByRole('button', { name: 'New rule' }).click(HYDRATE);
  await page.getByLabel('Name as it appears in the SMS').fill('PLACEHOLDER LONE NAME');
  await expect(page.getByText('Already an SMS name of the Rule "Placeholder Lone".')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('rule-card')).toHaveCount(4);
});

test('card: add and remove SMS names; removing the last one deletes the empty Rule', async ({ page }, info) => {
  const api = setup(page);
  await openRules(page);
  await open(page, 'Placeholder Lone');
  const lone = card(page, 'Placeholder Lone');
  await lone.getByLabel('New SMS name').fill('PLACEHOLDER LONE OTHER');
  await lone.getByRole('button', { name: 'plus Add', exact: true }).click();
  await expect(lone.getByText('PLACEHOLDER LONE OTHER')).toBeVisible();
  await expect(lone.getByLabel('New SMS name')).toHaveValue('');
  await settled(page);
  await page.screenshot({ path: `${SHOTS}/278-p3-card-sms-names-${info.project.name}.png` });
  await lone.getByRole('button', { name: 'Remove SMS name PLACEHOLDER LONE NAME' }).click();
  await expect(lone.getByText('PLACEHOLDER LONE NAME')).toHaveCount(0);
  await lone.getByRole('button', { name: 'Remove SMS name PLACEHOLDER LONE OTHER' }).click();
  // Owner Q7: "Empty cards disappear on their own."
  await expect(card(page, 'Placeholder Lone')).toHaveCount(0);
  await expect(page.getByText('"Placeholder Lone" had nothing left, so it was removed.')).toBeVisible();
  expect(api.rules().some((r) => r.accountName === 'Placeholder Lone')).toBe(false);
});

test('card: an SMS name another Rule has shows the server\'s refusal', async ({ page }) => {
  setup(page);
  await openRules(page);
  await open(page, 'Placeholder Lone');
  const lone = card(page, 'Placeholder Lone');
  await lone.getByLabel('New SMS name').fill('PLACEHOLDER PERSON ONE');
  await lone.getByRole('button', { name: 'plus Add', exact: true }).click();
  await expect(lone.getByText('SMS name "PLACEHOLDER PERSON ONE" belongs to Rule "Placeholder Diner"')).toBeVisible();
});

test('card: turning approve on for a My accounts Rule asks first', async ({ page }, info) => {
  const api = setup(page);
  await openRules(page);
  await open(page, 'Placeholder Card');
  const sw = card(page, 'Placeholder Card').getByRole('switch');
  await sw.click();
  const confirm = page.locator('.ant-modal-confirm');
  await expect(confirm).toContainText('Turn on auto approve for "Placeholder Card"?');
  await expect(confirm).toContainText('is one of your own accounts');
  await expect(confirm).toHaveCSS('opacity', '1');
  await page.screenshot({ path: `${SHOTS}/278-p3-approve-confirm-${info.project.name}.png` });
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(sw).not.toBeChecked();
  expect(api.sent.filter((s) => s.method === 'PUT')).toHaveLength(0);

  await sw.click();
  await expect(confirm).toHaveCSS('opacity', '1');
  await confirm.getByRole('button', { name: 'Turn on' }).click();
  await expect(sw).toBeChecked();
  expect(api.sent.filter((s) => s.method === 'PUT')).toEqual([{ method: 'PUT', path: '/api/rules/3', body: { autoApprove: true, autoApproveMaxAmount: null } }]);
});

test('card: approve on a payee Rule needs no confirm', async ({ page }) => {
  setup(page);
  await openRules(page);
  await open(page, 'Placeholder Kiosk');
  const sw = card(page, 'Placeholder Kiosk').getByRole('switch');
  await sw.click();
  await expect(sw).toBeChecked();
  await expect(page.locator('.ant-modal-confirm')).toHaveCount(0);
});

test('card: auto tag line add, then the ⚡ preview strip', async ({ page }) => {
  const api = setup(page);
  await openRules(page);
  await open(page, 'Placeholder Kiosk');
  const kiosk = card(page, 'Placeholder Kiosk');
  await kiosk.getByRole('button', { name: 'Add auto tag' }).click();
  await kiosk.getByLabel('Message type').selectOption(String(TYPE.id));
  await kiosk.getByLabel('Category', { exact: true }).fill('Placeholder Snacks');
  await kiosk.getByRole('button', { name: 'Add auto tag line' }).click();
  await expect(kiosk.getByTestId('tag-line')).toContainText(`${TYPE.name} (${TYPE.bankSlug}) · any From`);
  await expect(kiosk.getByTestId('rule-kind')).toHaveText('Alias + Auto tag');
  await kiosk.getByRole('button', { name: 'Apply this line to matching pending messages' }).click();
  await expect(kiosk.getByTestId('apply-strip')).toContainText('Checked 4 pending messages. Will set a category on 2 and tags on 1.');
  const line = api.rules().find((r) => r.id === 2)!.tagLines[0];
  expect(api.sent.at(-1)).toEqual({ method: 'POST', path: '/api/rules/apply', body: { dryRun: true, tagLineId: line.id } });
});

test('tokens: renaming a token rewrites the SMS names that use it', async ({ page }, info) => {
  setup(page);
  await openRules(page);
  await open(page, 'Placeholder Kiosk');
  const tokens = page.getByTestId('tokens-section');
  await tokens.getByRole('button', { name: 'Edit token branch' }).click();
  await tokens.getByLabel('Token name', { exact: true }).fill('store');
  await tokens.getByRole('button', { name: 'Save token' }).click();
  await expect(tokens.getByTestId('token-row')).toContainText('store');
  // Owner: "'PLACEHOLDER DINER {branch}' becomes 'PLACEHOLDER DINER {store}' automatically".
  await expect(card(page, 'Placeholder Kiosk').getByText('PLACEHOLDER KIOSK {store}')).toBeVisible();
  await tokens.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/278-p3-tokens-${info.project.name}.png` });
});

test('tokens: a token a Rule uses can\'t be deleted; the refusal names the Rule', async ({ page }) => {
  setup(page);
  await openRules(page);
  const tokens = page.getByTestId('tokens-section');
  await tokens.getByRole('button', { name: 'Delete token branch' }).click(HYDRATE);
  const confirm = page.locator('.ant-modal-confirm');
  await expect(confirm).toHaveCSS('opacity', '1');
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Delete failed: Token "branch" is used by Rule "Placeholder Kiosk"')).toBeVisible();
  await expect(tokens.getByTestId('token-row')).toHaveCount(1);
});

// Row actions that used to open the old panes now open Rules (#278).
test('row action: "Override this account" opens the wizard on Alias for that name, picker reached', async ({ page }, info) => {
  const api = setup(page);
  await servePage(page, '/review');
  await page.goto('/review');
  const btn = page.locator('.ak-account-cell', { hasText: 'PLACEHOLDER SHOP' }).getByRole('button', { name: 'Override this account' }).first();
  await expect(btn).toBeAttached(HYDRATE);
  await btn.evaluate((e) => e.scrollIntoView({ inline: 'center', block: 'center' }));
  await btn.click({ force: true });
  const wizard = page.getByTestId('rule-wizard');
  await expect(wizard.getByText('The name "PLACEHOLDER SHOP" posts under in Firefly.', { exact: false })).toBeVisible(HYDRATE);
  // Desktop clicks the picker open; the phone only focuses it (#182: no Drawer on a Drawer).
  if (info.project.name === 'phone') await expect(page.locator('#ak-account-override-focus-target')).toBeFocused();
  else await expect(page.getByPlaceholder('Search or type a new account name…')).toBeVisible();
  await settled(page);
  await page.screenshot({ path: `${SHOTS}/278-p3-row-action-alias-${info.project.name}.png` });
  if (info.project.name === 'phone') await page.locator('#ak-account-override-focus-target').click();
  await page.getByPlaceholder('Search or type a new account name…').fill('Placeholder Shop Alias');
  await closePicker(page, info.project.name === 'phone');
  await wizard.getByRole('button', { name: 'Next' }).click();
  await wizard.getByRole('button', { name: 'Skip' }).click();
  await wizard.getByRole('button', { name: 'Skip' }).click();
  await expect.poll(() => api.sent.at(-1)?.body).toMatchObject({ accountName: 'Placeholder Shop Alias', matches: ['PLACEHOLDER SHOP'] });
});

// Owner: "Open that Rule's card" — "You land on the existing Rule instead of starting a new one."
test('row action: "Override this account" on a name a Rule already has opens that Rule\'s card, header focused', async ({ page }, info) => {
  const api = setup(page, { rules: [...RULES, { id: 5, accountName: 'Placeholder Shop Alias', matches: [{ id: 51, smsName: 'PLACEHOLDER SHOP' }] }] });
  await servePage(page, '/review');
  await page.goto('/review');
  const btn = page.locator('.ak-account-cell', { hasText: 'PLACEHOLDER SHOP' }).getByRole('button', { name: 'Override this account' }).first();
  await expect(btn).toBeAttached(HYDRATE);
  await btn.evaluate((e) => e.scrollIntoView({ inline: 'center', block: 'center' }));
  await btn.click({ force: true });
  const shop = card(page, 'Placeholder Shop Alias');
  await expect(shop.getByText('PLACEHOLDER SHOP', { exact: true })).toBeVisible(HYDRATE);
  const head = shop.locator('.ak-autotag-head');
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  await expect(head).toBeFocused();
  await expect(page.getByTestId('rule-wizard')).toHaveCount(0);
  await settled(page);
  await page.screenshot({ path: `${SHOTS}/278-p3-row-action-alias-card-${info.project.name}.png` });
  expect(api.sent).toEqual([]);
});

const tagEvent = (toAccount: string) => ({
  typeId: TYPE.id, typeLabel: `${TYPE.name} (${TYPE.bankSlug})`, fromAccount: 'Placeholder Bank', toAccount,
  category: 'Placeholder Lunch', tags: ['Placeholder Treat'], focus: 'category',
});

test('auto tag ⚡: opens the Rule named after the row\'s To with the line prefilled; focus on its Add', async ({ page }, info) => {
  const api = setup(page);
  await page.goto('/review');
  await expect(page.getByTitle('Settings (Ctrl/Cmd+,)')).toBeVisible(HYDRATE);
  await page.evaluate((d) => window.dispatchEvent(new CustomEvent('ashkeeper:open-auto-tag-rule', { detail: { ...d, token: Date.now() } })), tagEvent('Placeholder Kiosk'));
  const kiosk = card(page, 'Placeholder Kiosk');
  await expect(kiosk.getByLabel('Message type')).toHaveValue(String(TYPE.id), HYDRATE);
  await expect(kiosk.getByLabel('Category', { exact: true })).toHaveValue('Placeholder Lunch');
  await expect(page.locator('#ak-auto-tag-focus-target')).toBeFocused();
  await settled(page);
  await page.screenshot({ path: `${SHOTS}/278-p3-row-action-tag-${info.project.name}.png` });
  await page.keyboard.press('Enter');
  await expect(kiosk.getByTestId('tag-line')).toContainText('only From Placeholder Bank');
  expect(api.sent.at(-1)).toEqual({
    method: 'POST', path: '/api/rules/2/tag-lines',
    body: { messageTypeId: TYPE.id, fromAccount: 'Placeholder Bank', category: 'Placeholder Lunch', tags: ['Placeholder Treat'] },
  });
});

test('auto tag ⚡: no Rule by that name yet opens the wizard on Auto tag, focus on Next', async ({ page }) => {
  const api = setup(page);
  await page.goto('/review');
  await expect(page.getByTitle('Settings (Ctrl/Cmd+,)')).toBeVisible(HYDRATE);
  await page.evaluate((d) => window.dispatchEvent(new CustomEvent('ashkeeper:open-auto-tag-rule', { detail: { ...d, token: Date.now() } })), tagEvent('PLACEHOLDER NEW PAYEE'));
  const wizard = page.getByTestId('rule-wizard');
  await expect(wizard.getByLabel('Message type')).toHaveValue(String(TYPE.id), HYDRATE);
  await expect(page.locator('#ak-auto-tag-focus-target')).toBeFocused();
  await page.keyboard.press('Enter');
  await wizard.getByRole('button', { name: 'Skip' }).click();
  await expect.poll(() => api.sent.at(-1)?.body).toMatchObject({
    accountName: 'PLACEHOLDER NEW PAYEE', matches: [], autoApprove: false,
    tagLines: [{ messageTypeId: TYPE.id, fromAccount: 'Placeholder Bank', category: 'Placeholder Lunch', tags: ['Placeholder Treat'] }],
  });
});

// #280 — fail closed: with Firefly's account list missing, whether a Rule is
// one of your accounts is unknown, so approve asks anyway.
test('card: approve on while Firefly couldn\'t be checked asks first (#280)', async ({ page }) => {
  const api = setup(page, { myAccountUnknown: true });
  await openRules(page);
  await open(page, 'Placeholder Kiosk');
  const sw = card(page, 'Placeholder Kiosk').getByRole('switch');
  await sw.click();
  const confirm = page.locator('.ant-modal-confirm');
  await expect(confirm).toContainText('Turn on auto approve for "Placeholder Kiosk"?');
  await expect(confirm).toContainText('Firefly couldn\'t be checked');
  await expect(confirm).toHaveCSS('opacity', '1');
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(sw).not.toBeChecked();
  expect(api.sent.filter((s) => s.method === 'PUT')).toHaveLength(0);
});

test('wizard: approve while Firefly\'s account list didn\'t load asks first (#280)', async ({ page }) => {
  const api = setup(page);
  void page.route('**/api/firefly-accounts', (r) => r.fulfill({ status: 503, body: 'Firefly unreachable' }));
  await openRules(page);
  await page.getByRole('button', { name: 'New rule' }).click(HYDRATE);
  const wizard = page.getByTestId('rule-wizard');
  await page.getByLabel('Name as it appears in the SMS').fill('PLACEHOLDER NEW PAYEE');
  await wizard.getByRole('button', { name: 'Next' }).click();
  await wizard.getByRole('button', { name: 'Skip' }).click();
  await expect(wizard.getByLabel('Message type')).toBeVisible();
  await wizard.getByRole('button', { name: 'Skip' }).click();
  await wizard.getByRole('switch', { name: 'Approve automatically' }).click();
  await wizard.getByRole('button', { name: 'Create rule' }).click();
  const confirm = page.locator('.ant-modal-confirm');
  await expect(confirm).toContainText('Firefly couldn\'t be checked');
  await expect(confirm).toHaveCSS('opacity', '1');
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(wizard).toBeVisible();
  expect(api.sent.filter((s) => s.method === 'POST')).toHaveLength(0);
});

// #280 — joining an existing Rule is one request: a refusal saves nothing, so Finish can be retried.
test('wizard: joining an existing Rule saves SMS name and tag line in one request (#280)', async ({ page }) => {
  const api = setup(page);
  await openRules(page);
  await page.getByRole('button', { name: 'New rule' }).click(HYDRATE);
  const wizard = page.getByTestId('rule-wizard');
  await page.getByLabel('Name as it appears in the SMS').fill('PLACEHOLDER PERSON THREE');
  await wizard.getByRole('button', { name: 'Next' }).click();
  await page.locator('#ak-account-override-focus-target').click();
  await page.getByPlaceholder('Search or type a new account name…').fill('Placeholder Kiosk');
  await closePicker(page, test.info().project.name === 'phone');
  await expect(wizard.getByText('Joins the existing Rule "Placeholder Kiosk".')).toBeVisible();
  await wizard.getByRole('button', { name: 'Next' }).click();
  await wizard.getByLabel('Message type').selectOption(String(TYPE.id));
  await wizard.getByLabel('Category', { exact: true }).fill('Placeholder Groceries');
  await wizard.getByRole('button', { name: 'Next' }).click();
  await wizard.getByRole('button', { name: 'Skip' }).click();

  await expect(wizard).toHaveCount(0);
  expect(api.sent).toEqual([{
    method: 'PUT', path: '/api/rules/2',
    body: {
      matches: ['PLACEHOLDER PERSON THREE'],
      tagLines: [{ messageTypeId: TYPE.id, fromAccount: null, category: 'Placeholder Groceries', tags: [] }],
    },
  }]);
  await expect(card(page, 'Placeholder Kiosk').getByTestId('rule-kind')).toHaveText('Alias + Auto tag');
});

// #280 — joining a Rule that already approves: its cap is kept unless you
// change it, with a warning; a picked Firefly id goes along when the Rule has none.
test('wizard: joining a Rule keeps its approve cap unless changed, warns, keeps the picked id (#280)', async ({ page }, info) => {
  const api = setup(page);
  void page.route('**/api/firefly-accounts', (r) => r.fulfill({ json: [{ id: '77', name: 'Placeholder Diner', type: 'expense', currencyCode: null }] }));
  await openRules(page);
  await page.getByRole('button', { name: 'New rule' }).click(HYDRATE);
  const wizard = page.getByTestId('rule-wizard');
  await page.getByLabel('Name as it appears in the SMS').fill('PLACEHOLDER PERSON THREE');
  await wizard.getByRole('button', { name: 'Next' }).click();
  await page.locator('#ak-account-override-focus-target').click();
  await page.getByPlaceholder('Search or type a new account name…').fill('Placeholder Diner');
  await page.getByRole('option', { name: /^Placeholder Diner( check)?$/ }).click();
  await expect(wizard.getByText('Joins the existing Rule "Placeholder Diner".')).toBeVisible();
  await wizard.getByRole('button', { name: 'Next' }).click();
  await wizard.getByRole('button', { name: 'Skip' }).click();

  const cap = wizard.getByLabel('Max amount');
  const warning = wizard.getByTestId('join-approve-warning');
  await expect(cap).toHaveValue('2.000');
  await expect(warning).toHaveText('"Placeholder Diner" already approves automatically, up to 2.000 JOD.');
  await cap.fill('');
  await expect(warning).toHaveText('"Placeholder Diner" already approves automatically, up to 2.000 JOD. Turning approve on here changes that to no limit.');
  await settled(page);
  await page.screenshot({ path: `/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad/280/join-warning-${info.project.name}.png` });
  await cap.fill('2.000');
  await wizard.getByRole('switch', { name: 'Approve automatically' }).click();
  await wizard.getByRole('button', { name: 'Create rule' }).click();

  await expect(wizard).toHaveCount(0);
  expect(api.sent).toEqual([{
    method: 'PUT', path: '/api/rules/1',
    body: { matches: ['PLACEHOLDER PERSON THREE'], tagLines: [], accountId: 77, autoApprove: true, autoApproveMaxAmount: '2.000' },
  }]);
});

// #280 (owner, T1): "Before saving the token, a confirm lists the SMS names that
// will start matching as patterns; Yes saves, No leaves everything as it is."
const LONG_REF = `PLACEHOLDER${'X'.repeat(70)}{ref}`;
const REF_RULE: StubRule = {
  id: 5, accountName: 'Placeholder Ref Shop',
  matches: [{ id: 51, smsName: 'PLACEHOLDER SHOP {ref}' }, { id: 52, smsName: LONG_REF }],
};

test('tokens: adding one that SMS names already hold asks first, listing them; No saves nothing, Yes saves (#280)', async ({ page }, info) => {
  const api = setup(page, { rules: [...RULES, REF_RULE] });
  await openRules(page);
  const tokens = page.getByTestId('tokens-section');
  await tokens.getByLabel('New token name').fill('ref');
  await tokens.getByRole('button', { name: 'Add' }).click(HYDRATE);
  const confirm = page.locator('.ant-modal-confirm');
  await expect(confirm).toContainText('Add token "ref"?');
  const rows = confirm.getByTestId('pattern-name-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveText('PLACEHOLDER SHOP {ref}Rule "Placeholder Ref Shop"');
  await expect(confirm).toHaveCSS('opacity', '1');
  // Nothing wider than the screen; the long name wraps inside the dialog.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const vw = page.viewportSize()!.width;
  // A long list scrolls inside the dialog, never the page.
  await expect(confirm.locator('ul')).toHaveCSS('overflow-y', 'auto');
  const box = (await rows.nth(1).boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(vw);
  await page.screenshot({ path: `/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad/280/token-confirm-${info.project.name}.png` });
  await confirm.getByRole('button', { name: 'No' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(tokens.getByTestId('token-row')).toHaveCount(1);
  expect(api.tokenSent).toEqual([{ method: 'POST', body: { name: 'ref' } }]);

  await tokens.getByRole('button', { name: 'Add' }).click();
  await expect(confirm).toHaveCSS('opacity', '1');
  await confirm.getByRole('button', { name: 'Yes' }).click();
  await expect(tokens.getByTestId('token-row')).toHaveCount(2);
  expect(api.tokenSent.at(-1)).toEqual({ method: 'POST', body: { name: 'ref', confirm: true } });
});

test('tokens: renaming to a name SMS names already hold asks first; Yes renames (#280)', async ({ page }) => {
  const api = setup(page, { rules: [...RULES, REF_RULE] });
  await openRules(page);
  const tokens = page.getByTestId('tokens-section');
  await tokens.getByRole('button', { name: 'Edit token branch' }).click(HYDRATE);
  await tokens.getByLabel('Token name', { exact: true }).fill('ref');
  await tokens.getByRole('button', { name: 'Save token' }).click();
  const confirm = page.locator('.ant-modal-confirm');
  await expect(confirm).toContainText('Rename token "branch" to "ref"?');
  await expect(confirm.getByTestId('pattern-name-row')).toHaveCount(2);
  await expect(confirm).toHaveCSS('opacity', '1');
  await confirm.getByRole('button', { name: 'Yes' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(tokens.getByTestId('token-row')).toContainText('ref');
  expect(api.tokenSent.map((s) => s.body)).toEqual([
    { name: 'ref', shape: '\\d+' },
    { name: 'ref', shape: '\\d+', confirm: true },
  ]);
});
