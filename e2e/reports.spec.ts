import { expect, test, type Page, type Route } from '@playwright/test';

// #273 — Reports: header button, list, New report form, Settlement and Totals
// views, source toggle, edit and delete. /api/reports… is stubbed in the page:
// nothing reaches the DB or Firefly. Made-up names and amounts only.
const HYDRATE = { timeout: 15_000 };
const F = { type: null, tag: null, category: null, from: null, to: null };
const SETTLEMENT = {
  id: 7, name: 'Placeholder Settlement', kind: 'settlement', source: 'firefly',
  owedFilter: { ...F, type: 'withdrawal', tag: 'Placeholder Tag' }, paysFilter: { ...F, type: 'deposit', category: 'Placeholder Payback' },
  filter: null, defaultRange: 'this_month', groupBy: 'none', includeWaiting: false, createdAt: 1, updatedAt: 1,
};
const TOTALS = { ...SETTLEMENT, id: 9, name: 'Placeholder Food', kind: 'totals', owedFilter: null, paysFilter: null, filter: { ...F, category: 'Placeholder Food' } };
const LONG = 'PLACEHOLDERMERCHANTWITHAVERYLONGUNBROKENNAMEFORWIDTHCHECKS1234567890';
const item = (id: string, date: string, name: string, amount: string, category: string | null = null) => ({ id, date, name, amount, category });
const SETTLED = {
  kind: 'settlement', source: 'firefly', unread: 0, missing: 0, currency: 'JOD', owed: '80.250', sinceTotal: '100.500', sinceCount: 3, carriedOver: '-20.250',
  lastSettlement: { date: '2031-03-04T15:00:00+02:00', amount: '55.000' },
  items: [item('3', '2031-03-20T10:00:00+02:00', 'Placeholder Grocer', '60.000'), item('2', '2031-03-12T10:00:00+02:00', LONG, '30.000'), item('1', '2031-03-05T10:00:00+02:00', 'Placeholder Cafe', '10.500')],
  otherCurrencies: [],
};
const TOTALED = (q: URLSearchParams) => ({
  kind: 'totals', source: q.get('source'), unread: 0, missing: 0, currency: 'JOD', start: q.get('start'), end: q.get('end'), total: '12.500', count: 2,
  groupBy: q.get('groupBy'),
  groups: q.get('groupBy') === 'month' ? [{ key: '2031-03', total: '12.500', count: 2 }] : [],
  items: [item('5', '2031-03-14T10:00:00+02:00', 'Placeholder Bakery', '2.500', 'Placeholder Food'), item('4', '2031-03-02T10:00:00+02:00', 'Placeholder Grocer', '10.000', 'Placeholder Food')],
  otherCurrencies: [],
});

function stub(page: Page, opts: { reports?: object[]; run?: (route: Route, q: URLSearchParams) => Promise<void> } = {}) {
  let reports = structuredClone(opts.reports ?? [SETTLEMENT, TOTALS]) as { id: number }[];
  const sent: { method: string; path: string; body: unknown }[] = [];
  const runs: URLSearchParams[] = [];
  void page.route('**/api/firefly-tags', (r) => r.fulfill({ json: ['Placeholder Tag', 'Other Tag'] }));
  void page.route('**/api/firefly-categories', (r) => r.fulfill({ json: ['Placeholder Payback', 'Placeholder Food'] }));
  void page.route('**/api/firefly-accounts', (r) => r.fulfill({ json: [{ id: '1', name: 'Placeholder Bank', type: 'asset', currencyCode: 'JOD' }] }));
  void page.route('**/api/reports**', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const method = req.method();
    if (method !== 'GET') sent.push({ method, path: u.pathname, body: req.postData() ? req.postDataJSON() : null });
    const id = Number(u.pathname.split('/')[3]);
    if (u.pathname.endsWith('/run')) {
      runs.push(u.searchParams);
      if (opts.run) return opts.run(route, u.searchParams);
      const source = u.searchParams.get('source');
      return route.fulfill({ json: id === TOTALS.id ? TOTALED(u.searchParams) : { ...SETTLED, source, missing: source === 'ashkeeper' ? 2 : 0 } });
    }
    if (u.pathname === '/api/reports' && method === 'GET') return route.fulfill({ json: reports });
    if (u.pathname === '/api/reports' && method === 'POST') {
      const r = { ...SETTLEMENT, ...req.postDataJSON(), id: 8 };
      reports.push(r);
      return route.fulfill({ status: 201, json: r });
    }
    const r = reports.find((x) => x.id === id);
    if (!r) return route.fulfill({ status: 404, body: 'Not found' });
    if (method === 'GET') return route.fulfill({ json: r });
    if (method === 'PUT') { Object.assign(r, req.postDataJSON()); return route.fulfill({ json: r }); }
    if (method === 'DELETE') { reports = reports.filter((x) => x !== r); return route.fulfill({ status: 204 }); }
    return route.fulfill({ status: 405 });
  });
  return { sent, runs };
}

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test('header: Reports sits left of the eye and opens the list', async ({ page }) => {
  stub(page);
  await page.goto('/review', { waitUntil: 'load' });
  const reports = page.getByRole('button', { name: 'Reports', exact: true });
  const eye = page.locator('header button[title$="balances and amounts"]');
  await expect(reports).toBeInViewport({ ratio: 1, ...HYDRATE });
  await expect(eye).toBeVisible();
  // The rightmost header island has mounted: a late one on the right would shift the others left.
  await expect(page.locator('header button[title^="Settings"]')).toBeVisible();
  const [r, e] = [(await reports.boundingBox())!, (await eye.boundingBox())!];
  expect(r.x + r.width).toBeLessThanOrEqual(e.x);
  expect(Math.abs(r.y - e.y)).toBeLessThan(2);
  await reports.click();
  await expect(page).toHaveURL(/\/reports$/);
  await expect(page.getByRole('link', { name: 'Placeholder Settlement' })).toBeVisible(HYDRATE);
  await expect(page.getByRole('button', { name: 'Reports', exact: true })).toHaveAttribute('aria-current', 'page');
  // No Reports/Settlements tab in the top or bottom bar.
  await expect(page.locator('[data-nav-tab]')).toHaveCount(8);
  await expect(page.locator('[data-nav-tab="settlements"], [data-nav-tab="reports"]')).toHaveCount(0);
});

const HINT = 'Every field you fill in must match; leave a field empty for any.';

test('New report: every filter group says that all filled fields must match (#283)', async ({ page }) => {
  stub(page);
  await page.goto('/reports', { waitUntil: 'load' });
  await page.getByRole('button', { name: 'New report' }).click(HYDRATE);
  const form = page.getByRole('region', { name: 'New report' });
  for (const name of ["Adds to what's owed", 'Pays it off']) await expect(form.getByRole('group', { name }).getByText(HINT)).toBeVisible();
  await form.getByText('Totals', { exact: true }).click();
  await expect(form.getByRole('group', { name: 'Transactions' }).getByText(HINT)).toBeVisible();
});

test('New report: the form sends the settlement with both filters and opens it', async ({ page }) => {
  const { sent } = stub(page);
  await page.goto('/reports', { waitUntil: 'load' });
  await page.getByRole('button', { name: 'New report' }).click(HYDRATE);
  const form = page.getByRole('region', { name: 'New report' });
  await form.getByLabel('Name').fill('Placeholder Person');
  const owed = form.getByRole('group', { name: "Adds to what's owed" });
  await owed.getByRole('combobox', { name: 'Tag' }).fill('Placeholder Tag');
  const pays = form.getByRole('group', { name: 'Pays it off' });
  await pays.getByRole('combobox', { name: 'Category' }).fill('Placeholder Payback');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/reports\/8$/);
  await expect(page.getByTestId('report-total')).toHaveText('80.250 JOD', HYDRATE);
  expect(sent).toEqual([{
    method: 'POST', path: '/api/reports', body: {
      name: 'Placeholder Person', kind: 'settlement', source: 'firefly', filter: null, defaultRange: 'this_month', groupBy: 'none', includeWaiting: false,
      owedFilter: { ...F, type: 'withdrawal', tag: 'Placeholder Tag' }, paysFilter: { ...F, type: 'deposit', category: 'Placeholder Payback' },
    },
  }]);
});

test('Settlement: total, last paid, breakdown, list; 16px cells; no sideways scroll; Copy summary', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  stub(page);
  await page.goto('/reports/7', { waitUntil: 'load' });
  const r = page.getByTestId('report');
  await expect(r.getByTestId('report-total')).toHaveText('80.250 JOD', HYDRATE);
  await expect(r.getByRole('heading', { name: 'Placeholder Settlement' })).toBeVisible();
  await expect(r.getByTestId('report-last')).toHaveText('last paid 4 Mar (55.000)');
  await expect(r.getByTestId('report-breakdown')).toHaveText('since 4 Mar100.500(3 expenses)carried over-20.250(paid ahead)');
  const rows = r.locator('.ant-table-tbody tr.ant-table-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveText(/20\/3\s*Placeholder Grocer\s*60\.000/);
  const pads = await rows.nth(0).locator('td').evaluateAll((tds) => tds.map((td) => {
    const s = getComputedStyle(td);
    return Math.min(...[s.paddingTop, s.paddingBottom, s.paddingLeft, s.paddingRight].map(parseFloat));
  }));
  expect(Math.min(...pads)).toBeGreaterThanOrEqual(16);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  // The long unbroken name wraps: its row's amount stays fully on screen, no sideways scroll in the table.
  const amount = (await rows.nth(1).locator('td').last().boundingBox())!;
  expect(amount.x + amount.width).toBeLessThanOrEqual(page.viewportSize()!.width);

  await r.getByRole('button', { name: 'Copy summary' }).click();
  await expect(page.getByText('Summary copied')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe([
    'Placeholder Settlement: 80.250 JOD',
    'Since 4 Mar: 100.500 (3 expenses)',
    'Carried over: -20.250',
    '',
    '20/3  Placeholder Grocer  60.000',
    `12/3  ${LONG}  30.000`,
    '5/3  Placeholder Cafe  10.500',
  ].join('\n'));
});

test('source toggle: Ashkeeper reruns the report and says what it cannot see', async ({ page }) => {
  const { runs } = stub(page);
  await page.goto('/reports/7', { waitUntil: 'load' });
  await expect(page.getByTestId('report-total')).toHaveText('80.250 JOD', HYDRATE);
  await expect(page.getByTestId('report-source-note')).toHaveCount(0);
  await page.getByRole('radiogroup', { name: 'Source' }).getByText('Ashkeeper').click();
  await expect(page.getByTestId('report-source-note')).toContainText('transactions entered directly in Firefly are missing');
  await expect(page.getByTestId('report-source-note')).toContainText('2 posted rows are no longer in Firefly and not counted.');
  expect(runs.map((q) => q.get('source'))).toEqual(['firefly', 'ashkeeper']);
});

test('Totals: this month by default; group by month', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2031-03-15T12:00:00'));
  const { runs } = stub(page);
  await page.goto('/reports/9', { waitUntil: 'load' });
  await expect(page.getByTestId('report-total')).toHaveText('12.500 JOD', HYDRATE);
  await expect(page.getByTestId('report-count')).toHaveText('2 transactions, 1 Mar – 31 Mar');
  expect(Object.fromEntries(runs[0])).toEqual({ source: 'firefly', groupBy: 'none', start: '2031-03-01', end: '2031-03-31' });
  await expect(page.getByTestId('report').locator('.ant-table-tbody tr.ant-table-row')).toHaveCount(2);
  await page.getByRole('radiogroup', { name: 'Group by' }).getByText('Month').click();
  await expect(page.getByTestId('report').locator('.ant-table-tbody tr.ant-table-row')).toHaveText([/Mar 2031\s*2\s*12\.500/]);
  // Header labels stay on one line (a phone once wrapped "Count").
  for (const th of await page.getByTestId('report').locator('.ant-table-thead th').all()) {
    expect(await th.evaluate((el) => el.scrollHeight <= parseFloat(getComputedStyle(el).lineHeight) + parseFloat(getComputedStyle(el).paddingTop) + parseFloat(getComputedStyle(el).paddingBottom) + 1)).toBe(true);
  }
  expect(runs.at(-1)!.get('groupBy')).toBe('month');
});

test('Firefly down: says "Firefly unreachable"', async ({ page }) => {
  stub(page, { run: (r) => r.fulfill({ status: 502, headers: { 'X-Firefly-Status': '0' }, json: { error: 'Firefly unreachable: ECONNREFUSED' } }) });
  await page.goto('/reports/7', { waitUntil: 'load' });
  const alert = page.getByTestId('report').getByRole('alert');
  await expect(alert).toContainText('Firefly unreachable', HYDRATE);
  await expect(alert).toContainText('ECONNREFUSED');
  await expect(page.getByTestId('report-total')).toHaveCount(0);
});

test('edit saves the whole report; delete asks first, then goes back to the list', async ({ page }) => {
  const { sent } = stub(page);
  await page.goto('/reports/7', { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Edit Placeholder Settlement' }).click(HYDRATE);
  const form = page.getByRole('region', { name: 'Edit Placeholder Settlement' });
  await form.getByLabel('Name').fill('Placeholder Renamed');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Placeholder Renamed' })).toBeVisible();
  expect(sent[0]).toMatchObject({ method: 'PUT', path: '/api/reports/7', body: { name: 'Placeholder Renamed', kind: 'settlement', filter: null } });

  await page.getByRole('button', { name: 'Delete Placeholder Renamed' }).click();
  const dialog = page.locator('.ant-modal-confirm');
  await expect(dialog).toContainText('Nothing in Firefly changes.');
  await expect(dialog).toHaveCSS('opacity', '1');
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page).toHaveURL(/\/reports$/);
  expect(sent[1]).toEqual({ method: 'DELETE', path: '/api/reports/7', body: null });
});
