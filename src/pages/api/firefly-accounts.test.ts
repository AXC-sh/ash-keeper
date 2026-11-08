// #259 — POST /api/firefly-accounts. Isolated temp DB (card-accounts.test.ts
// pattern); Firefly's fetch is mocked, nothing leaves the process.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let route: typeof import('./firefly-accounts.js');
let dd: typeof import('../../lib/dynamic-direction.js');
let scratchDir: string;

const FF = 'http://firefly.test';

function post(body: unknown): Request {
  return new Request('http://localhost/api/firefly-accounts', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
}
const call = (body: unknown) => route.POST({ request: post(body) } as any) as Promise<Response>;

const listBody = (accounts: { id: string; name: string; type: string }[]) => JSON.stringify({
  data: accounts.map((a) => ({ id: a.id, attributes: { name: a.name, type: a.type, currency_code: 'JOD' } })),
  meta: { pagination: { total_pages: 1 } },
});
const resp = (status: number, body: string) => new Response(body, { status });

// Firefly stub: GET /accounts returns `existing`; POST /accounts answers `create`.
function stubFirefly(existing: { id: string; name: string; type: string }[], create?: () => Response) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith(`${FF}/api/v1/accounts?`) && !init?.method) return resp(200, listBody(existing));
    if (url === `${FF}/api/v1/accounts` && init?.method === 'POST' && create) return create();
    throw new Error(`unexpected fetch ${init?.method ?? 'GET'} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init!.body)));
  return { fetchMock, posts };
}

const created = (name: string, type: string) => resp(200, JSON.stringify({ data: { id: '99', attributes: { name, type, currency_code: 'JOD' } } }));

beforeAll(async () => {
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-firefly-accounts-test-'));
  process.env.DATABASE_PATH = join(scratchDir, 'test.sqlite');
  const { db } = await import('../../db/index.js');
  const { settings } = await import('../../db/schema.js');
  db.insert(settings).values({ id: 1, fireflyUrl: FF, fireflyToken: 'tok', updatedAt: Date.now() }).run();
  route = await import('./firefly-accounts.js');
  dd = await import('../../lib/dynamic-direction.js');
});
afterAll(() => rmSync(scratchDir, { recursive: true, force: true }));
beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

describe('POST /api/firefly-accounts payloads', () => {
  it('liability: type liability + liability_type + liability_direction + currency_code, no opening balance', async () => {
    const { posts } = stubFirefly([], () => created('Car loan', 'liabilities'));
    const res = await call({ name: ' Car loan ', kind: 'liability', liabilityType: 'loan', direction: 'debit', currency: 'JOD' });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ created: true, account: { id: '99', name: 'Car loan', type: 'liabilities', currencyCode: 'JOD' } });
    expect(posts()).toEqual([{ name: 'Car loan', type: 'liability', liability_type: 'loan', liability_direction: 'debit', currency_code: 'JOD' }]);
  });

  it('asset: type asset + account_role + currency_code', async () => {
    const { posts } = stubFirefly([], () => created('Wallet', 'asset'));
    const res = await call({ name: 'Wallet', kind: 'asset', role: 'cashWalletAsset', currency: 'USD' });
    expect(res.status).toBe(201);
    expect(posts()).toEqual([{ name: 'Wallet', type: 'asset', account_role: 'cashWalletAsset', currency_code: 'USD' }]);
  });

  it('clears the dynamic-direction account cache after a create', async () => {
    const spy = vi.spyOn(dd, 'clearAccountTypeCache');
    stubFirefly([], () => created('Wallet', 'asset'));
    await call({ name: 'Wallet', kind: 'asset', role: 'defaultAsset', currency: 'JOD' });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('POST /api/firefly-accounts existing name', () => {
  it('reuses an account of the same kind with that name (case-insensitive) and creates nothing', async () => {
    const { posts } = stubFirefly([{ id: '7', name: 'Car Loan', type: 'liabilities' }], () => created('x', 'liabilities'));
    const res = await call({ name: 'car loan', kind: 'liability', liabilityType: 'debt', direction: 'credit', currency: 'JOD' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ created: false, account: { id: '7', name: 'Car Loan', type: 'liabilities', currencyCode: 'JOD' } });
    expect(posts()).toEqual([]);
  });

  // #262 — Firefly keeps names unique only within a kind group.
  it('creates a liability when only an expense has the name', async () => {
    const liab = stubFirefly([{ id: '7', name: 'Placeholder Person', type: 'expense' }], () => created('Placeholder Person', 'liabilities'));
    const res = await call({ name: 'Placeholder Person', kind: 'liability', liabilityType: 'debt', direction: 'debit', currency: 'JOD' });
    expect(res.status).toBe(201);
    expect((await res.json()).created).toBe(true);
    expect(liab.posts()).toHaveLength(1);
  });

  // #262 M2 — same name only beside an expense/revenue: no asset/liability twins.
  it.each([
    ['asset', 'liabilities', { kind: 'asset', role: 'defaultAsset' }],
    ['liability', 'asset', { kind: 'liability', liabilityType: 'debt', direction: 'debit' }],
  ] as const)('a %s create beside a same-named %s reuses it and creates nothing', async (_kind, otherType, spec) => {
    const { posts } = stubFirefly([
      { id: '7', name: 'Placeholder Wallet', type: 'expense' },
      { id: '8', name: 'placeholder wallet', type: otherType },
    ], () => created('Placeholder Wallet', 'x'));
    const res = await call({ name: 'Placeholder Wallet', currency: 'JOD', ...spec });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ created: false, account: { id: '8', name: 'placeholder wallet', type: otherType, currencyCode: 'JOD' } });
    expect(posts()).toEqual([]);
  });

  it('an asset create reuses an asset with that name', async () => {
    const { posts } = stubFirefly([{ id: '3', name: 'Placeholder Wallet', type: 'asset' }], () => created('x', 'asset'));
    const res = await call({ name: 'Placeholder Wallet', kind: 'asset', role: 'defaultAsset', currency: 'JOD' });
    expect(res.status).toBe(200);
    expect((await res.json()).account.id).toBe('3');
    expect(posts()).toEqual([]);
  });
});

describe('POST /api/firefly-accounts validation', () => {
  const ok = { name: 'A', kind: 'liability', liabilityType: 'debt', direction: 'debit', currency: 'JOD' };
  const cases: [string, unknown][] = [
    ['non-JSON body', 'not json'],
    ['array body', []],
    ['unknown kind', { ...ok, kind: 'expense' }],
    ['blank name', { ...ok, name: '   ' }],
    ['name over 1024', { ...ok, name: 'x'.repeat(1025) }],
    ['bad liabilityType', { ...ok, liabilityType: 'credit-card' }],
    ['bad direction', { ...ok, direction: 'owe' }],
    ['lower-case currency', { ...ok, currency: 'jod' }],
    ['missing currency', { name: 'A', kind: 'liability', liabilityType: 'debt', direction: 'debit' }],
    ['extra field', { ...ok, opening_balance: '100' }],
    ['asset field on a liability', { ...ok, role: 'defaultAsset' }],
    ['bad asset role', { name: 'A', kind: 'asset', role: 'ccAsset', currency: 'JOD' }],
  ];
  for (const [label, body] of cases) {
    it(`400 on ${label}, Firefly never called`, async () => {
      const { fetchMock } = stubFirefly([]);
      const res = await call(body);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBeTruthy();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  }
});

describe('POST /api/firefly-accounts Firefly errors', () => {
  it('passes Firefly\'s 422 error text through with X-Firefly-Status', async () => {
    stubFirefly([], () => resp(422, JSON.stringify({ message: 'The given data was invalid.', errors: { currency_code: ['The selected currency code is invalid.'] } })));
    const res = await call({ name: 'A', kind: 'asset', role: 'defaultAsset', currency: 'XYZ' });
    expect(res.status).toBe(502);
    expect(res.headers.get('X-Firefly-Status')).toBe('422');
    expect((await res.json()).error).toContain('currency_code: The selected currency code is invalid.');
  });

  it('a 401 on the account list is reported with X-Firefly-Status 401 and nothing is created', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => resp(401, JSON.stringify({ message: 'Unauthenticated.' })));
    vi.stubGlobal('fetch', fetchMock);
    const res = await call({ name: 'A', kind: 'asset', role: 'defaultAsset', currency: 'JOD' });
    expect(res.status).toBe(502);
    expect(res.headers.get('X-Firefly-Status')).toBe('401');
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
});
