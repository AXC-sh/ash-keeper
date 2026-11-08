import { expect, test, type Page } from '@playwright/test';
import { servePage } from './review-rows';

// #262 — same name across kinds in the Review / History Edit popups' From
// picker. Read-only: the Firefly account list and the edit routes are stubbed
// with page.route — nothing reaches Firefly or the DB. Placeholder names only.
const HYDRATE = { timeout: 15_000 };
const SHOTS = '/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad';
const NAME = 'Placeholder Person';
const BANK = { id: '1', name: 'Placeholder Bank', type: 'asset', currencyCode: 'JOD' };
const EXPENSE = { id: '11', name: NAME, type: 'expense', currencyCode: 'JOD' };
const LIABILITY = { id: '12', name: NAME, type: 'liabilities', currencyCode: 'JOD' };

// Every row is a fixed withdrawal, so the Edit pickers' greying (#262) is
// known; History rows are also posted, so each offers "Edit the posted transaction".
async function stub(page: Page, path: string, editRoute: string, accounts: object[]) {
  const sent: Record<string, unknown>[] = [];
  await servePage(page, path, (h) => {
    const html = h
      .replace(/&quot;typeDirection&quot;:\[0,[^\]]*\]/g, '&quot;typeDirection&quot;:[0,&quot;withdrawal&quot;]')
      .replace(/&quot;directionSource&quot;:\[0,[^\]]*\]/g, '&quot;directionSource&quot;:[0,&quot;template&quot;]')
      .replace(/&quot;decidedDirection&quot;:\[0,[^\]]*\]/g, '&quot;decidedDirection&quot;:[0,&quot;withdrawal&quot;]');
    return path === '/history' ? html.replace(/&quot;status&quot;:\[0,&quot;\w+&quot;\]/g, '&quot;status&quot;:[0,&quot;approved&quot;]') : html;
  });
  await page.route('**/api/firefly-accounts', (route) => route.fulfill({ json: accounts }));
  await page.route(`**/api/messages/*/${editRoute}`, async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ json: { status: 'approved' } });
  });
  return sent;
}

const dialog = (page: Page) => page.getByRole('dialog').filter({ has: page.locator('.ak-account-select-trigger') }).first();
const fromTrigger = (page: Page) => dialog(page).locator('.ak-account-select-trigger').first();
// The options under one group heading of the open picker.
const group = (page: Page, label: string) => page.locator(`div:has(> div:text-is("${label}"))`).getByRole('option');

async function openAndType(page: Page, menuLabel: string, typed = NAME, side = 0) {
  await page.locator('.ant-btn:has(.anticon-more)').first().click(HYDRATE);
  await page.getByText(menuLabel).first().click();
  await expect(fromTrigger(page)).toBeVisible();
  await expect.poll(() => fromTrigger(page).evaluate((el) => Math.round(el.getBoundingClientRect().width) === (el as HTMLElement).offsetWidth)).toBe(true);
  await dialog(page).locator('.ak-account-select-trigger').nth(side).click();
  await page.locator('input[placeholder="Search or type a new account name…"]:visible').fill(typed);
}

// Panel open motion done (finite animations only; a spinner loops forever).
const settled = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations()
  .filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
const createOptions = (page: Page) => page.getByRole('option', { name: /^＋ Create / });

for (const [path, name, menuLabel, editRoute, saveLabel] of [
  ['/review', 'review', 'Edit extracted fields', 'edit', /\bSave$/],
  ['/history', 'history', 'Edit the posted transaction', 'edit-posted', /\bResync$/],
] as const) {
  test(`${name}: a name that exists only as an expense shows the expense in its group and Create liability`, async ({ page }, info) => {
    await stub(page, path, editRoute, [BANK, EXPENSE]);
    await page.goto(path);
    await openAndType(page, menuLabel);
    await expect(group(page, 'Expense Accounts')).toHaveText([NAME]);
    await expect(page.getByRole('option', { name: `＋ Create liability "${NAME}"` })).toBeVisible();
    await expect(page.getByRole('option', { name: `＋ Create asset account "${NAME}"` })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/262-${name}-expense-plus-create-${info.project.name}.png` });
  });

  // #262 M2 — same name only beside an expense/revenue: no asset/liability twins.
  for (const [kind, accounts, typed] of [
    ['asset', [BANK, EXPENSE], 'placeholder bank'],
    ['liability', [BANK, LIABILITY], NAME],
  ] as const) {
    test(`${name}: a name your ${kind} already has offers no Create`, async ({ page }, info) => {
      await stub(page, path, editRoute, [...accounts]);
      await page.goto(path);
      await openAndType(page, menuLabel, typed);
      await expect(page.getByRole('option', { name: kind === 'asset' ? 'Placeholder Bank' : NAME, exact: true }).or(page.getByRole('option', { name: `${NAME} check`, exact: true }))).toBeVisible();
      await expect(createOptions(page)).toHaveCount(0);
      await settled(page);
      await page.screenshot({ path: `${SHOTS}/262-m2-${name}-${kind}-no-create-${info.project.name}.png` });
    });
  }

  for (const [pick, label, id] of [['liability', 'Liabilities', 12], ['expense', 'Expense Accounts', 11]] as const) {
    test(`${name}: picking the ${pick} "${NAME}" saves its id`, async ({ page }) => {
      const sent = await stub(page, path, editRoute, [BANK, EXPENSE, LIABILITY]);
      await page.goto(path);
      // The To side: a withdrawal takes both an expense and a liability there.
      await openAndType(page, menuLabel, NAME, 1);
      // A liability has the name now: no Create of either kind (M2).
      await expect(createOptions(page)).toHaveCount(0);
      await group(page, label).filter({ hasText: NAME }).click();
      await expect(dialog(page).locator('.ak-account-select-trigger').nth(1)).toContainText(NAME);
      await dialog(page).getByRole('button', { name: saveLabel }).click();
      await expect.poll(() => sent.length).toBe(1);
      expect(sent[0]).toMatchObject({ manualToAccount: NAME, manualToAccountId: id });
    });
  }
}

// #262 — Settings → Account overrides: the alias-target picker groups by kind,
// and picking the liability sends its id. The alias list and POST are stubbed.
test('settings: alias target picker shows same-named accounts under their kind groups; the pick sends its id', async ({ page }, info) => {
  const posted: Record<string, unknown>[] = [];
  await page.route('**/api/firefly-accounts', (route) => route.fulfill({ json: [BANK, EXPENSE, LIABILITY] }));
  await page.route('**/api/account-overrides', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: [] });
    const body = route.request().postDataJSON();
    posted.push(body);
    await route.fulfill({ status: 201, json: { id: 999, ...body, createdAt: 0 } });
  });
  await page.goto('/review');
  await page.getByTitle('Settings (Ctrl/Cmd+,)').click(HYDRATE);
  await page.getByRole('button', { name: 'Account overrides', exact: true }).click();
  await page.getByPlaceholder('Original account name').fill('Placeholder Shop');
  await page.locator('#ak-account-override-focus-target').click();
  await page.getByPlaceholder('Search or type a new account name…').fill(NAME);
  await expect(group(page, 'Expense Accounts')).toHaveCount(1);
  await expect(group(page, 'Expense Accounts')).toContainText(NAME);
  await expect(group(page, 'Liabilities')).toHaveCount(1);
  await expect(group(page, 'Liabilities')).toContainText(NAME);
  await settled(page);
  await page.screenshot({ path: `${SHOTS}/262-settings-alias-grouped-${info.project.name}.png` });
  await group(page, 'Liabilities').click();
  await page.getByRole('button', { name: 'plus Add', exact: true }).click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]).toEqual({ originalAccountName: 'Placeholder Shop', overrideAccountName: NAME, overrideAccountId: 12 });
});

// #262 M1 — the manual transaction dialog sends the picked accounts' ids.
test('manual transaction: picking From and To sends their Firefly ids', async ({ page }) => {
  const sent: Record<string, unknown>[] = [];
  await page.route('**/api/firefly-accounts', (route) => route.fulfill({ json: [BANK, EXPENSE, LIABILITY] }));
  await page.route('**/api/manual-tx-templates', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/manual-transactions', async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { id: 1, status: 'pending_review', fireflyTransactionId: null, error: null, fireflyStatus: null, templateId: null } });
  });
  await page.goto('/review');
  await page.getByRole('button', { name: 'More ways to add' }).click(HYDRATE);
  await page.getByText('Raw transaction', { exact: true }).click();
  const dlg = page.getByRole('dialog').filter({ has: page.locator('.ak-account-select-trigger') }).last();
  const pick = async (index: number, typed: string, groupLabel: string) => {
    await dlg.locator('.ak-account-select-trigger').nth(index).click();
    await page.locator('input[placeholder="Search or type a new account name…"]:visible').fill(typed);
    await group(page, groupLabel).filter({ hasText: typed }).click();
    await expect(dlg.locator('.ak-account-select-trigger').nth(index)).toContainText(typed);
    await expect(page.locator('input[placeholder="Search or type a new account name…"]:visible')).toHaveCount(0);
  };
  await pick(0, 'Placeholder Bank', 'Asset Accounts');
  await pick(1, NAME, 'Liabilities');
  await dlg.getByPlaceholder('0.000').first().fill('5');
  await dlg.getByPlaceholder('e.g. Tip').first().fill('Placeholder tip');
  await dlg.getByRole('button', { name: /(Send to Firefly|Add to Review)$/ }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ fromAccount: 'Placeholder Bank', fromAccountId: 1, toAccount: NAME, toAccountId: 12 });
});

// Owner chose: template From/To and card mappings remember the pick.
test('template editor: picking a To account saves its Firefly id', async ({ page }) => {
  const sent: Record<string, unknown>[] = [];
  await page.route('**/api/firefly-accounts', (route) => route.fulfill({ json: [BANK, EXPENSE, LIABILITY] }));
  await page.route('**/api/message-types/*', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    sent.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto('/review');
  await page.getByTitle('Settings (Ctrl/Cmd+,)').click(HYDRATE);
  await page.getByText('Banks', { exact: true }).first().click();
  await page.getByRole('button', { name: 'edit Edit', exact: true }).first().click();
  const to = page.locator('div:has(> label:text-is("To Account")) .ak-account-select-trigger');
  await to.click();
  await page.getByPlaceholder('Search or type a new account name…').fill(NAME);
  await group(page, 'Expense Accounts').filter({ hasText: NAME }).click();
  await expect(to).toContainText(NAME);
  await page.getByRole('button', { name: /Save changes$/ }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ toAccount: NAME, toAccountMappingId: null, toAccountId: 11 });
});

test('card mappings: adding a mapping to a picked account saves its Firefly id', async ({ page }) => {
  const sent: Record<string, unknown>[] = [];
  await page.route('**/api/firefly-accounts', (route) => route.fulfill({ json: [BANK, EXPENSE, LIABILITY] }));
  await page.route('**/api/card-accounts', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON();
    sent.push(body);
    await route.fulfill({ status: 201, json: { id: 999, targetMappingId: null, createdAt: 0, ...body } });
  });
  await page.goto('/review');
  await page.getByTitle('Settings (Ctrl/Cmd+,)').click(HYDRATE);
  await page.getByText('Banks', { exact: true }).first().click();
  await page.getByTitle('Card → account mappings for this bank').first().click();
  await page.getByPlaceholder('1234').first().fill('4321');
  const trigger = page.locator('div:has(> input[placeholder="1234"]) .ak-account-select-trigger').first();
  await trigger.click();
  await page.getByPlaceholder(/^Search/).last().fill('Placeholder Bank');
  await page.getByRole('option', { name: 'Placeholder Bank' }).click();
  await expect(trigger).toContainText('Placeholder Bank');
  await page.locator('div:has(> input[placeholder="1234"])').first().getByRole('button', { name: /Add/ }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ kind: 'card', identifier: '4321', accountName: 'Placeholder Bank', targetMappingId: null, accountId: 1 });
});

// #262 — Edit popups grey a From/To account Firefly won't take for the row's
// type (owner decision). stub() makes every row a fixed withdrawal; the
// picked From is your asset account.
const SAVINGS = { id: '2', name: 'Placeholder Savings', type: 'asset', currencyCode: 'JOD' };
for (const [path, name, menuLabel, editRoute] of [
  ['/review', 'review', 'Edit extracted fields', 'edit'],
  ['/history', 'history', 'Edit the posted transaction', 'edit-posted'],
] as const) {
  test(`${name}: an asset To on a withdrawal is greyed, explained in a tooltip, and can't be picked`, async ({ page }, info) => {
    await stub(page, path, editRoute, [BANK, SAVINGS, EXPENSE, LIABILITY]);
    await page.goto(path);
    await openAndType(page, menuLabel, 'Placeholder Bank');
    await page.getByRole('option', { name: /^Placeholder Bank( check)?$/ }).click();
    await expect(fromTrigger(page)).toContainText('Placeholder Bank');
    await expect(page.locator('input[placeholder="Search or type a new account name…"]:visible')).toHaveCount(0);

    const toTrigger = dialog(page).locator('.ak-account-select-trigger').nth(1);
    await toTrigger.click();
    const search = page.locator('input[placeholder="Search or type a new account name…"]:visible');
    await search.fill('Placeholder');
    const savings = page.getByRole('option', { name: 'Placeholder Savings', exact: true });
    await expect(savings).toHaveAttribute('aria-disabled', 'true');
    await expect(group(page, 'Liabilities').filter({ hasText: NAME })).not.toHaveAttribute('aria-disabled', 'true');
    await expect(group(page, 'Expense Accounts').filter({ hasText: NAME })).not.toHaveAttribute('aria-disabled', 'true');
    // Picking does nothing; hover (tap on phone) explains why.
    await settled(page);
    await savings.scrollIntoViewIfNeeded();
    await savings.click({ force: true }); // aria-disabled: Playwright would otherwise wait for it to enable
    await expect(toTrigger).not.toContainText('Placeholder Savings');
    if (info.project.name !== 'phone') await savings.hover();
    const reason = "Firefly doesn't accept an asset account as the To of a withdrawal from an asset account";
    await expect(page.getByRole('tooltip', { name: reason })).toBeVisible();
    await settled(page);
    await page.screenshot({ path: `${SHOTS}/262-grey-${name}-${info.project.name}.png` });

    // A Create of a refused kind is greyed too; the other kind stays.
    await search.fill('Placeholder New Payee');
    await expect(page.getByRole('option', { name: '＋ Create asset account "Placeholder New Payee"' })).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByRole('option', { name: '＋ Create liability "Placeholder New Payee"' })).not.toHaveAttribute('aria-disabled', 'true');
  });
}
