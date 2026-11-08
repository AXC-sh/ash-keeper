import { expect, test, type Page } from '@playwright/test';
import { servePage } from './review-rows';

// #259 — "Create liability / asset account" in the Review and History Edit
// popups' From/To pickers. Read-only: the Firefly account/currency lists and
// every write (POST /api/firefly-accounts, the edit routes) are stubbed with
// page.route — nothing reaches Firefly or the DB.
const HYDRATE = { timeout: 15_000 };
const SHOTS = '/tmp/claude-1000/-proj-ash-keeper/918835e4-efca-43c1-9372-34b3ec298fa5/scratchpad';
const NAME = 'Placeholder Lender';
const ACCOUNTS = [{ id: '1', name: 'Placeholder Bank', type: 'asset', currencyCode: 'JOD' }];
const CURRENCIES = ['JOD', 'USD', 'EUR'].map((code) => ({ code, name: code, symbol: code, decimalPlaces: 2 }));

interface Sent { url: string; body: Record<string, unknown> }

// SSR rewrite: every row gets currency USD (so the form's default is the
// row's currency) and, on History, status approved (so Edit is offered).
async function stub(page: Page, path: string, editRoute: string) {
  const sent: Sent[] = [];
  await servePage(page, path, (h) => {
    const html = h.replace(/&quot;extractedCurrency&quot;:\[0,[^\]]*\]/g, '&quot;extractedCurrency&quot;:[0,&quot;USD&quot;]');
    return path === '/history' ? html.replace(/&quot;status&quot;:\[0,&quot;\w+&quot;\]/g, '&quot;status&quot;:[0,&quot;approved&quot;]') : html;
  });
  await page.route('**/api/firefly-accounts', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: ACCOUNTS });
    const body = route.request().postDataJSON();
    sent.push({ url: 'create', body });
    await route.fulfill({ status: 201, json: { created: true, account: { id: '9', name: body.name, type: 'liabilities', currencyCode: body.currency } } });
  });
  await page.route('**/api/firefly-currencies', (route) => route.fulfill({ json: CURRENCIES }));
  await page.route(`**/api/messages/*/${editRoute}`, async (route) => {
    sent.push({ url: editRoute, body: route.request().postDataJSON() });
    await route.fulfill({ json: { status: 'approved' } });
  });
  return sent;
}

const dialog = (page: Page) => page.getByRole('dialog').filter({ has: page.locator('.ak-account-select-trigger') }).first();
const fromTrigger = (page: Page) => dialog(page).locator('.ak-account-select-trigger').first();

async function openEdit(page: Page, menuLabel: string) {
  await page.locator('.ant-btn:has(.anticon-more)').first().click(HYDRATE);
  await page.getByText(menuLabel).first().click();
  await expect(fromTrigger(page)).toBeVisible();
  // Let the Modal/Drawer open motion finish: the picker sizes its panel from
  // the field's rect on the opening click, which is scaled mid-zoom.
  await expect.poll(() => fromTrigger(page).evaluate((el) => Math.round(el.getBoundingClientRect().width) === (el as HTMLElement).offsetWidth)).toBe(true);
}

async function typeNewName(page: Page) {
  await fromTrigger(page).click();
  const search = page.getByPlaceholder('Search or type a new account name…');
  await search.fill(NAME);
  return search;
}

// Selected value text of the antd Select labelled `label` inside the form.
const selectText = (page: Page, label: string) => page.getByTestId('account-create-form').locator('.ant-select').filter({ has: page.getByLabel(label, { exact: true }) });

for (const [path, name, menuLabel, editRoute, saveLabel] of [
  ['/review', 'review', 'Edit extracted fields', 'edit', /\bSave$/],
  ['/history', 'history', 'Edit the posted transaction', 'edit-posted', /\bResync$/],
] as const) {
  // #265: one long test timed out at 8 workers (page load + hydrate + openEdit is most of the
  // 30 s), so each form is its own test, each paying that setup once.
  const start = async (page: Page) => {
    const sent = await stub(page, path, editRoute);
    await page.goto(path);
    await openEdit(page, menuLabel);
    await typeNewName(page);
    return sent;
  };
  const liab = (page: Page) => page.getByRole('option', { name: `＋ Create liability "${NAME}"` });
  const asset = (page: Page) => page.getByRole('option', { name: `＋ Create asset account "${NAME}"` });

  test(`${name}: new name offers Create liability / asset; liability form defaults`, async ({ page }, info) => {
    await start(page);
    await expect(liab(page)).toBeVisible();
    await expect(asset(page)).toBeVisible();

    await liab(page).click();
    const form = page.getByTestId('account-create-form');
    await expect(form).toContainText(`New liability "${NAME}"`);
    await expect(selectText(page, 'Type')).toContainText('Debt');
    await expect(selectText(page, 'Direction')).toContainText('I owe');
    await expect(selectText(page, 'Currency')).toContainText('USD');
    await expect(form).toContainText('Starting debt: 0 — this transaction creates the debt');
    await expect(form.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(form.getByRole('button', { name: 'Create' })).toBeEnabled();
    await expect(form.getByRole('button', { name: 'Create' })).toBeInViewport(); // realigned after the content grew
    await page.screenshot({ path: `${SHOTS}/259-${name}-liability-form-${info.project.name}.png` });
  });

  test(`${name}: Cancel goes back to the offers; asset form defaults`, async ({ page }, info) => {
    await start(page);
    await liab(page).click();
    const form = page.getByTestId('account-create-form');
    await form.getByRole('button', { name: 'Cancel' }).click();
    await asset(page).click();
    await expect(form).toContainText(`New asset account "${NAME}"`);
    await expect(selectText(page, 'Role')).toContainText('Default');
    await expect(selectText(page, 'Currency')).toContainText('USD');
    await expect(form).toContainText('Starting balance: 0');
    await expect(form.getByRole('button', { name: 'Create' })).toBeInViewport(); // realigned after the content grew
    await page.screenshot({ path: `${SHOTS}/259-${name}-asset-form-${info.project.name}.png` });
    // Back to the offers once more, as a user switching their mind twice would.
    await form.getByRole('button', { name: 'Cancel' }).click();
    await expect(liab(page)).toBeVisible();
  });

  test(`${name}: "I'm owed" then Create stages only; Cancel sends nothing`, async ({ page }) => {
    const sent = await start(page);
    await liab(page).click();
    const form = page.getByTestId('account-create-form');
    await selectText(page, 'Direction').click();
    await page.locator('.ant-select-item-option', { hasText: "I'm owed" }).click();
    await expect(selectText(page, 'Direction')).toContainText("I'm owed");
    await form.getByRole('button', { name: 'Create' }).click();
    await expect(form).toBeHidden();
    await expect(fromTrigger(page)).toContainText(NAME);
    await expect(fromTrigger(page).getByTestId('account-new-marker')).toHaveText('new');
    expect(sent).toEqual([]); // staged only: nothing sent yet

    // Cancel the Edit: still nothing sent.
    await dialog(page).getByRole('button', { name: /\bCancel$/ }).click();
    await expect(dialog(page)).toBeHidden();
    await page.waitForTimeout(300);
    expect(sent).toEqual([]);
  });

  test(`${name}: Save creates the account first, then saves the row with its name`, async ({ page }) => {
    const sent = await stub(page, path, editRoute);
    await page.goto(path);
    await openEdit(page, menuLabel);
    await typeNewName(page);
    await page.getByRole('option', { name: `＋ Create liability "${NAME}"` }).click();
    await page.getByTestId('account-create-form').getByRole('button', { name: 'Create' }).click();
    await expect(fromTrigger(page).getByTestId('account-new-marker')).toBeVisible();

    await dialog(page).getByRole('button', { name: saveLabel }).click();
    await expect.poll(() => sent.length).toBe(2);
    expect(sent[0]).toEqual({ url: 'create', body: { name: NAME, kind: 'liability', liabilityType: 'debt', direction: 'debit', currency: 'USD' } });
    expect(sent[1].url).toBe(editRoute);
    expect(sent[1].body.manualFromAccount).toBe(NAME);
  });
}
