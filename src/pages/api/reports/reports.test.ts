// #273 — /api/reports CRUD and /api/reports/{id}/run. Isolated temp DB
// (firefly-accounts.test.ts pattern); Firefly's fetch is stubbed and only GETs
// are answered. Made-up names and amounts only.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let index: typeof import('./index.js');
let one: typeof import('./[id].js');
let run: typeof import('./[id]/run.js');
let scratchDir: string;
const FF = 'http://firefly.test';

const req = (method: string, body?: unknown) =>
  new Request('http://localhost/api/reports', { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const create = (body: unknown) => index.POST({ request: req('POST', body) } as any) as Promise<Response>;
const runIt = (id: number, query = '') =>
  run.GET({ params: { id: String(id) }, url: new URL(`http://localhost/api/reports/${id}/run${query}`) } as any) as Promise<Response>;

const SETTLEMENT = {
  name: 'Placeholder Settlement', kind: 'settlement', source: 'firefly',
  owedFilter: { type: 'withdrawal', tag: 'Shared' }, paysFilter: { type: 'deposit', category: 'Payback' },
};

// Firefly search stub: answers by the operators in the query; records every request.
const fx = (type: string, date: string, amount: string, tags: string[], category: string | null) => ({
  transaction_journal_id: `${type}-${date}-${amount}`, type, date, amount: `${amount}000000000`, currency_code: 'JOD',
  foreign_amount: null, foreign_currency_code: null, primary_currency_code: 'JOD', tags, category_name: category,
  source_name: 'Placeholder Bank', destination_name: 'Placeholder Shop',
});
const page = (txs: unknown[][]) => new Response(JSON.stringify({ data: txs.map((t) => ({ attributes: { transactions: t } })), meta: { pagination: { total_pages: 1 } } }));
function stubFirefly() {
  const calls: { method: string; query: string }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    calls.push({ method: init?.method ?? 'GET', query: u.searchParams.get('query') ?? '' });
    if ((init?.method ?? 'GET') !== 'GET') throw new Error('not a GET');
    const q = u.searchParams.get('query') ?? '';
    if (q.includes('tag_is:"Shared"')) {
      // A split group whose second line lacks the tag: only the tagged line counts.
      return page([[fx('withdrawal', '2031-01-01T10:00:00+02:00', '10.000', ['Shared'], null), fx('withdrawal', '2031-01-01T10:00:00+02:00', '1.000', [], null)],
        [fx('withdrawal', '2031-02-01T10:00:00+02:00', '4.000', ['Shared'], null)]]);
    }
    // A pays-it-off deposit without the tag still counts.
    if (q.includes('category_is:"Payback"')) return page([[fx('deposit', '2031-01-15T10:00:00+02:00', '3.000', [], 'Payback')]]);
    if (q.includes('date_after')) return page([[fx('withdrawal', '2031-03-10T10:00:00+02:00', '2.500', [], 'Food')], [fx('withdrawal', '2031-04-10T10:00:00+02:00', '9.000', [], 'Food')]]);
    throw new Error(`unexpected ${url}`);
  }));
  return calls;
}

let db: typeof import('../../../db/index.js')['db'];
let schema: typeof import('../../../db/schema.js');

beforeAll(async () => {
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-reports-test-'));
  process.env.DATABASE_PATH = join(scratchDir, 'test.sqlite');
  ({ db } = await import('../../../db/index.js'));
  schema = await import('../../../db/schema.js');
  db.insert(schema.settings).values({ id: 1, fireflyUrl: FF, fireflyToken: 'tok', updatedAt: Date.now() }).run();
  index = await import('./index.js');
  one = await import('./[id].js');
  run = await import('./[id]/run.js');
});
afterAll(() => rmSync(scratchDir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllGlobals());

describe('report CRUD', () => {
  it('creates (trimmed, filters stored as objects), reads, replaces and deletes a report', async () => {
    const res = await create({ ...SETTLEMENT, name: ' Placeholder ', owedFilter: { type: 'withdrawal', tag: ' Shared ', category: '' } });
    expect(res.status).toBe(201);
    const row = await res.json();
    expect(row).toMatchObject({
      name: 'Placeholder', kind: 'settlement', source: 'firefly', includeWaiting: false, groupBy: 'none', defaultRange: 'this_month', filter: null,
      owedFilter: { type: 'withdrawal', tag: 'Shared', category: null, from: null, to: null },
    });
    expect((await (await (index.GET({} as any) as Promise<Response>)).json()).map((r: { id: number }) => r.id)).toContain(row.id);

    const put = await (one.PUT({ params: { id: String(row.id) }, request: req('PUT', { name: 'Totals', kind: 'totals', filter: { category: 'Food' }, groupBy: 'month' }) } as any) as Promise<Response>);
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ kind: 'totals', groupBy: 'month', owedFilter: null, filter: { category: 'Food' } });

    expect((await (one.DELETE({ params: { id: String(row.id) } } as any) as Promise<Response>)).status).toBe(204);
    expect((await (one.GET({ params: { id: String(row.id) } } as any) as Promise<Response>)).status).toBe(404);
  });

  it('refuses a settlement filter with no field set', async () => {
    const res = await create({ ...SETTLEMENT, paysFilter: { type: null } });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('Each filter needs a tag, a category or an account');
  });

  it('refuses a settlement filter with only a type (it would match every deposit)', async () => {
    const res = await create({ ...SETTLEMENT, paysFilter: { type: 'deposit' } });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('Each filter needs a tag, a category or an account');
  });

  it('refuses an unknown kind and an unknown type', async () => {
    expect((await create({ ...SETTLEMENT, kind: 'pie' })).status).toBe(400);
    const res = await create({ ...SETTLEMENT, owedFilter: { type: 'refund' } });
    expect(await res.text()).toBe('Adds to what is owed: type must be withdrawal, deposit or transfer');
  });
});

describe('GET /api/reports/{id}/run — Firefly', () => {
  it('settlement: tagged lines only; a pays-it-off deposit counts without the tag; only GETs', async () => {
    const { id } = await (await create(SETTLEMENT)).json();
    const calls = stubFirefly();
    const res = await runIt(id);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      kind: 'settlement', source: 'firefly', currency: 'JOD',
      owed: '11.000', sinceTotal: '4.000', sinceCount: 1, carriedOver: '7.000', lastSettlement: { amount: '3.000' },
    });
    expect(calls.map((c) => c.query)).toEqual(['transaction_type:withdrawal tag_is:"Shared"', 'transaction_type:deposit category_is:"Payback"']);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('settlement: the two Firefly searches run at the same time', async () => {
    const { id } = await (await create(SETTLEMENT)).json();
    let paysStarted!: () => void;
    const paysSeen = new Promise<void>((r) => { paysStarted = r; });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const q = new URL(url).searchParams.get('query') ?? '';
      if (q.includes('category_is')) { paysStarted(); return page([]); }
      await paysSeen; // answers only once the second search is in flight
      return page([]);
    }));
    expect((await runIt(id)).status).toBe(200);
  });

  it('totals: the requested range and grouping', async () => {
    const { id } = await (await create({ name: 'Food', kind: 'totals', filter: { category: 'Food' } })).json();
    stubFirefly();
    const res = await runIt(id, '?start=2031-03-01&end=2031-03-31&groupBy=category');
    expect(await res.json()).toMatchObject({ kind: 'totals', total: '2.500', count: 1, groups: [{ key: 'Food', total: '2.500', count: 1 }] });
  });

  it('totals without a valid range: 400', async () => {
    const { id } = await (await create({ name: 'Food', kind: 'totals', filter: {} })).json();
    expect((await runIt(id, '?start=2031-03-31&end=2031-03-01')).status).toBe(400);
  });

  it('totals with month 13: 400', async () => {
    const { id } = await (await create({ name: 'Food', kind: 'totals', filter: {} })).json();
    stubFirefly();
    expect((await runIt(id, '?start=2031-13-01&end=2031-13-05')).status).toBe(400);
  });

  it('totals with 30 February: 400', async () => {
    const { id } = await (await create({ name: 'Food', kind: 'totals', filter: {} })).json();
    stubFirefly();
    expect((await runIt(id, '?start=2031-02-01&end=2031-02-30')).status).toBe(400);
  });

  it('Firefly down: 502, X-Firefly-Status 0, "Firefly unreachable" error', async () => {
    const { id } = await (await create(SETTLEMENT)).json();
    vi.stubGlobal('fetch', vi.fn(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }));
    const res = await runIt(id);
    expect(res.status).toBe(502);
    expect(res.headers.get('X-Firefly-Status')).toBe('0');
    expect((await res.json()).error).toBe('Firefly unreachable: ECONNREFUSED');
  });

  it('404s an unknown report', async () => {
    expect((await runIt(999999)).status).toBe(404);
  });
});

describe('GET /api/reports/{id}/run — Ashkeeper', () => {
  // Firefly now: 101 got the tag after Ashkeeper posted it; 108's date moved
  // out of the listed span (read by id); 107 was deleted in Firefly.
  const group = (id: string, type: string, date: string, amount: string, tags: string[], category: string | null = null) =>
    ({ id, attributes: { transactions: [fx(type, date, amount, tags, category)] } });
  const NOW = {
    '101': group('101', 'withdrawal', '2031-01-01T10:00:00+02:00', '6.000', ['Shared']),
    '102': group('102', 'withdrawal', '2031-02-01T10:00:00+02:00', '2.000', ['Shared']),
    '103': group('103', 'deposit', '2031-01-20T10:00:00+02:00', '5.000', [], 'Payback'),
    '108': group('108', 'withdrawal', '2031-05-01T10:00:00+02:00', '1.000', ['Shared']),
    // An edit that failed: the transaction is still live in Firefly.
    '109': group('109', 'withdrawal', '2031-02-05T10:00:00+02:00', '0.500', ['Shared']),
    // Its stored payload is unreadable; Firefly still has it, so it counts.
    '110': group('110', 'withdrawal', '2031-02-06T10:00:00+02:00', '0.250', ['Shared']),
  } as Record<string, unknown>;
  function stubFireflyNow() {
    const calls: { method: string; url: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? 'GET', url });
      if ((init?.method ?? 'GET') !== 'GET') throw new Error('not a GET');
      const u = new URL(url);
      if (u.pathname === '/api/v1/transactions') {
        return new Response(JSON.stringify({ data: [NOW['101'], NOW['102'], NOW['103'], NOW['109'], NOW['110']], meta: { pagination: { total_pages: 1 } } }));
      }
      const one = u.pathname.match(/^\/api\/v1\/transactions\/(\d+)$/);
      if (one) return NOW[one[1]] ? new Response(JSON.stringify({ data: NOW[one[1]] })) : new Response('{"message":"Resource not found"}', { status: 404 });
      throw new Error(`unexpected ${url}`);
    }));
    return calls;
  }

  beforeAll(() => {
    db.insert(schema.banks).values({ slug: 'placeholder-bank', displayName: 'Placeholder Bank', senderMatch: 'x', createdAt: 1 }).run();
    const payload = (type: string, date: string, amount: string, tags: string[], category?: string) =>
      JSON.stringify({ transactions: [{ type, date, amount, description: 'd', source_name: 'Placeholder Bank', destination_name: 'Placeholder Shop', tags, ...(category ? { category_name: category } : {}) }] });
    const row = (i: number, status: string, firefly: string | null, body: string | null) => ({
      bankSlug: 'placeholder-bank', smsTs: '2031-01-01T10:00:00+03:00', receivedAt: 1, smsBody: 'b', source: 'manual' as const,
      dedupKey: `k${i}`, status: status as 'approved', fireflyTransactionId: firefly, fireflyRequestPayload: body, createdAt: 1,
    });
    db.insert(schema.messages).values([
      row(1, 'approved', '101', payload('withdrawal', '2031-01-01T10:00:00+03:00', '6.000', [])),
      row(2, 'auto_approved', '102', payload('withdrawal', '2031-02-01T10:00:00+03:00', '2.000', ['Shared'])),
      row(3, 'approved', '103', payload('deposit', '2031-01-20T10:00:00+03:00', '5.000', [], 'Payback')),
      row(7, 'approved', '107', payload('withdrawal', '2031-03-01T10:00:00+03:00', '9.000', ['Shared'])),
      row(8, 'approved', '108', payload('withdrawal', '2031-01-10T10:00:00+03:00', '1.000', ['Shared'])),
      row(9, 'edit_failed', '109', payload('withdrawal', '2031-02-05T10:00:00+03:00', '0.500', ['Shared'])),
      row(10, 'approved', '110', 'not json'),
      // Not counted: not posted, or posted with no Firefly id.
      row(4, 'rejected', null, payload('withdrawal', '2031-02-02T10:00:00+03:00', '50.000', ['Shared'])),
      row(5, 'approved', null, payload('withdrawal', '2031-02-03T10:00:00+03:00', '70.000', ['Shared'])),
      // Waiting, with no type: its payload can't be built.
      row(6, 'pending_review', null, null),
    ]).run();
  });

  it('posted rows as they are in Firefly now (tag added there counts); a deleted one is reported missing; only GETs', async () => {
    const { id } = await (await create({ ...SETTLEMENT, source: 'ashkeeper' })).json();
    const calls = stubFireflyNow();
    const res = await runIt(id);
    expect(await res.json()).toMatchObject({
      source: 'ashkeeper', currency: 'JOD', owed: '4.750', sinceTotal: '3.750', sinceCount: 4, carriedOver: '1.000', unread: 0, missing: 1,
    });
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    // One list over the posted rows' dates with two days' slack, then by id only for the ones it missed.
    expect(calls.map((c) => new URL(c.url).pathname + new URL(c.url).search.replace(/&limit=1000&page=1$/, ''))).toEqual([
      '/api/v1/transactions?start=2030-12-30&end=2031-03-03', '/api/v1/transactions/107', '/api/v1/transactions/108',
    ]);
  });

  it('a stored id is a GROUP id: an unrelated journal with the same number does not stand in for a deleted group', async () => {
    // Checked on a live instance: rows store data.id of Firefly's POST/PUT reply (a
    // group id, every row checked); journal and group ids are separate sequences, so
    // after a group is deleted, a journal with its number can exist in another group.
    const { id } = await (await create({ ...SETTLEMENT, source: 'ashkeeper' })).json();
    const calls = stubFireflyNow();
    const other = { id: '555', attributes: { transactions: [{ ...fx('withdrawal', '2031-02-10T10:00:00+02:00', '7.000', ['Shared'], null), transaction_journal_id: '107' }] } };
    const inner = (globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      if (u.pathname === '/api/v1/transactions') {
        calls.push({ method: 'GET', url });
        return new Response(JSON.stringify({ data: [NOW['101'], NOW['102'], NOW['103'], NOW['109'], NOW['110'], other], meta: { pagination: { total_pages: 1 } } }));
      }
      if (u.pathname === '/api/v1/transaction-journals/107') throw new Error('must not read a journal by a stored group id');
      return inner(url, init);
    }));
    expect(await (await runIt(id)).json()).toMatchObject({ owed: '4.750', missing: 1 });
  });

  it('Firefly down: the Ashkeeper source says Firefly unreachable too', async () => {
    const { id } = await (await create({ ...SETTLEMENT, source: 'ashkeeper' })).json();
    vi.stubGlobal('fetch', vi.fn(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }));
    const res = await runIt(id);
    expect(res.status).toBe(502);
    expect(res.headers.get('X-Firefly-Status')).toBe('0');
  });

  it('a waiting row that cannot be built because Firefly is down fails the report, not counted as unread', async () => {
    const { id } = await (await create({ ...SETTLEMENT, source: 'ashkeeper', includeWaiting: true })).json();
    stubFireflyNow();
    const actions = await import('../../../lib/actions.js');
    const { FireflyConnectionError } = await import('../../../lib/firefly.js');
    const spy = vi.spyOn(actions, 'waitingRowPayload').mockRejectedValue(new FireflyConnectionError(0, 'Firefly unreachable: ECONNREFUSED'));
    const res = await runIt(id);
    spy.mockRestore();
    expect(res.status).toBe(502);
    expect(res.headers.get('X-Firefly-Status')).toBe('0');
  });

  it('?source= overrides the default; waiting rows counted only when the report says so', async () => {
    const { id } = await (await create({ ...SETTLEMENT, includeWaiting: true })).json();
    stubFireflyNow();
    const res = await runIt(id, '?source=ashkeeper');
    expect(await res.json()).toMatchObject({ source: 'ashkeeper', owed: '4.750', unread: 1 });
  });
});
