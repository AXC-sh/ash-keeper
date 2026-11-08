// HDD-TODO #217 — manual transactions + templates. Scratch-DB harness (same
// as auto-tag-rules.test.ts): DATABASE_PATH points at a temp file before the
// db module or any route is imported, so the real dev DB is never touched.
// Firefly is a stubbed global fetch; nothing leaves the process.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';

let dbModule: typeof import('../db/index.js');
let schema: typeof import('../db/schema.js');
let lib: typeof import('./manual-tx.js');
let pipeline: typeof import('./pipeline.js');
let resolve: typeof import('./resolve-accounts.js');
let txRoute: typeof import('../pages/api/manual-transactions.js');
let tplIndex: typeof import('../pages/api/manual-tx-templates/index.js');
let tplId: typeof import('../pages/api/manual-tx-templates/[id].js');
let banksRoute: typeof import('../pages/api/banks.js');
let scratchDir: string;

beforeAll(async () => {
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-manual-tx-test-'));
  process.env.DATABASE_PATH = join(scratchDir, 'test.sqlite');
  dbModule = await import('../db/index.js');
  schema = await import('../db/schema.js');
  lib = await import('./manual-tx.js');
  pipeline = await import('./pipeline.js');
  resolve = await import('./resolve-accounts.js');
  txRoute = await import('../pages/api/manual-transactions.js');
  tplIndex = await import('../pages/api/manual-tx-templates/index.js');
  tplId = await import('../pages/api/manual-tx-templates/[id].js');
  banksRoute = await import('../pages/api/banks.js');
});

afterAll(() => {
  vi.unstubAllGlobals();
  rmSync(scratchDir, { recursive: true, force: true });
});

const ACCOUNTS = [
  { id: '1', attributes: { name: 'Pocket Cash', type: 'asset', currency_code: 'JOD' } },
  { id: '2', attributes: { name: 'Supermart', type: 'expense', currency_code: null } },
  // #262 — same name, two kinds.
  { id: '3', attributes: { name: 'Placeholder Person', type: 'liabilities', currency_code: 'JOD' } },
  { id: '4', attributes: { name: 'Placeholder Person', type: 'expense', currency_code: null } },
];

// Firefly stub: account list + transaction POST. Records every POST body.
let posted: unknown[];
function stubFirefly() {
  posted = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/api/v1/accounts')) {
      return new Response(JSON.stringify({ data: ACCOUNTS }), { status: 200 });
    }
    if (url.endsWith('/api/v1/transactions') && init?.method === 'POST') {
      posted.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ data: { id: '777', attributes: { transactions: [] } } }), { status: 200 });
    }
    return new Response('unexpected', { status: 500 });
  }));
}

function setFirefly(configured: boolean) {
  const { db } = dbModule;
  db.delete(schema.settings).run();
  db.insert(schema.settings).values({
    id: 1,
    fireflyUrl: configured ? 'http://firefly.example' : '',
    fireflyToken: configured ? 'test-token' : '',
    preferredCurrency: 'JOD',
  }).run();
}

const BASE = {
  direction: 'withdrawal',
  fromAccount: 'Pocket Cash',
  toAccount: 'Supermart',
  amount: '5',
  date: '2031-03-04',
  time: '18:05',
  description: 'Tip',
  category: 'Tips',
  tags: ['cash'],
  note: 'cash tip',
};

function req(url: string, method: string, body?: unknown): Request {
  return new Request(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function postTx(body: unknown) {
  // APIRoute's context is only read for `request` here.
  return txRoute.POST({ request: req('http://x/api/manual-transactions', 'POST', body) } as never);
}

beforeEach(() => {
  const { db } = dbModule;
  db.delete(schema.messages).run();
  db.delete(schema.manualTxTemplates).run();
  setFirefly(true);
  stubFirefly();
});

describe('manual transactions', () => {
  it('creates the reserved bank on first use, hidden from GET /api/banks and refused by ingest', async () => {
    const { db } = dbModule;
    await postTx({ ...BASE, sendToFirefly: false });
    await postTx({ ...BASE, sendToFirefly: false }); // idempotent
    expect(db.select().from(schema.banks).where(eq(schema.banks.slug, schema.MANUAL_BANK_SLUG)).get()).toBeTruthy();
    const listed = await (await banksRoute.GET({} as never)).json() as Array<{ slug: string }>;
    expect(listed.map((b) => b.slug)).not.toContain(schema.MANUAL_BANK_SLUG);
    await expect(pipeline.ingest({ bank: schema.MANUAL_BANK_SLUG, ts: '', sms: 'x' }))
      .rejects.toBeInstanceOf(pipeline.BankNotFoundError);
  });

  it('without sendToFirefly: pending_review, no type, nothing posted', async () => {
    const res = await postTx({ ...BASE, sendToFirefly: false });
    expect(res.status).toBe(201);
    const out = await res.json();
    expect(out).toMatchObject({ status: 'pending_review', fireflyTransactionId: null, error: null, templateId: null });

    const row = dbModule.db.select().from(schema.messages).where(eq(schema.messages.id, out.id)).get()!;
    // Classification never ran: classify() cannot yield pending_review
    // without a typeId, and an empty body would have gone to triage.
    expect(row).toMatchObject({
      source: 'manual_tx', typeId: null, smsBody: '', bankSlug: schema.MANUAL_BANK_SLUG,
      status: 'pending_review', direction: 'withdrawal', description: 'Tip',
      extractedAmount: '5', extractedCurrency: 'JOD', computedBaseAmount: null,
      smsTs: '2031-03-04T18:05:00+03:00', extractedDate: '2031-03-04', extractedTime: '18:05',
      manualFromAccount: 'Pocket Cash', manualToAccount: 'Supermart',
      customNote: 'cash tip', category: 'Tips', tags: '["cash"]',
    });
    expect(posted).toHaveLength(0);
  });

  it('two identical entries are both kept (no dedup)', async () => {
    await postTx({ ...BASE, sendToFirefly: false });
    await postTx({ ...BASE, sendToFirefly: false });
    expect(dbModule.db.select().from(schema.messages).all()).toHaveLength(2);
  });

  it('Review/History display resolves From/To from tier 0 on the typeless row', async () => {
    const out = await (await postTx({ ...BASE, sendToFirefly: false })).json();
    const row = dbModule.db.select().from(schema.messages).where(eq(schema.messages.id, out.id)).get()!;
    const shaped = {
      ...row, typeFromAccount: null, typeToAccount: null, typeCardResolvesSide: null, typeDirection: null,
      typeFromAccountMappingId: null, typeToAccountMappingId: null,
    };
    const [withFrom] = resolve.attachResolvedFrom([shaped], [], []);
    const [withTo] = resolve.attachResolvedTo([shaped], [], []);
    expect(withFrom.resolvedFrom).toBe('Pocket Cash');
    expect(withTo.resolvedTo).toBe('Supermart');
  });

  it('sendToFirefly posts through Approve with the manual date, accounts and description', async () => {
    const out = await (await postTx({ ...BASE, sendToFirefly: true })).json();
    expect(out).toMatchObject({ status: 'approved', fireflyTransactionId: '777', error: null });
    expect(posted).toHaveLength(1);
    expect((posted[0] as { transactions: unknown[] }).transactions[0]).toMatchObject({
      type: 'withdrawal',
      date: '2031-03-04T18:05:00+03:00',
      amount: '5',
      description: 'Tip',
      source_name: 'Pocket Cash',
      destination_name: 'Supermart',
      currency_code: 'JOD',
      notes: 'cash tip',
      category_name: 'Tips',
      tags: ['cash'],
    });
  });

  // #262 M1 — the dialog sends the picked accounts' ids; they are stored and posted.
  it('picked ids are stored and posted, so a same-named account of another kind is not hit', async () => {
    const out = await (await postTx({ ...BASE, toAccount: 'Placeholder Person', fromAccountId: 1, toAccountId: 4, sendToFirefly: true })).json();
    expect(out).toMatchObject({ status: 'approved', error: null });
    const row = dbModule.db.select().from(schema.messages).where(eq(schema.messages.id, out.id)).get()!;
    expect(row).toMatchObject({ manualFromAccountId: 1, manualToAccountId: 4 });
    expect((posted[0] as { transactions: unknown[] }).transactions[0]).toMatchObject({
      source_name: 'Pocket Cash', source_id: '1', destination_name: 'Placeholder Person', destination_id: '4',
    });
  });

  it('a picked id that is not that name in Firefly is a 400 with nothing created', async () => {
    const res = await postTx({ ...BASE, toAccountId: 3, sendToFirefly: false });
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/To account.*not "Supermart"/);
    expect(dbModule.db.select().from(schema.messages).all()).toHaveLength(0);
    expect((await postTx({ ...BASE, fromAccountId: 'x', sendToFirefly: false })).status).toBe(400);
  });

  it('a failed post is kept as post_failed with the error (201)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.includes('/accounts')
      ? new Response(JSON.stringify({ data: ACCOUNTS }), { status: 200 })
      : new Response('{"message":"nope"}', { status: 422 }))));
    const res = await postTx({ ...BASE, sendToFirefly: true });
    expect(res.status).toBe(201);
    const out = await res.json();
    expect(out.status).toBe('post_failed');
    expect(out.error).toMatch(/422/);
  });

  it('foreign currency requires baseAmount and posts foreign_amount + base amount', async () => {
    const missing = await postTx({ ...BASE, currency: 'usd', sendToFirefly: true });
    expect(missing.status).toBe(400);
    expect(await missing.text()).toMatch(/baseAmount \(in JOD\) is required/);
    expect(dbModule.db.select().from(schema.messages).all()).toHaveLength(0);

    const out = await (await postTx({ ...BASE, currency: 'USD', baseAmount: '3.550', sendToFirefly: true })).json();
    expect(out.status).toBe('approved');
    const tx = (posted[0] as { transactions: Record<string, unknown>[] }).transactions[0];
    expect(tx).toMatchObject({ amount: '3.550', foreign_amount: '5', foreign_currency_code: 'USD' });
    expect(tx.currency_code).toBeUndefined();
  });

  it('a baseAmount on a same-currency entry is dropped', async () => {
    const out = await (await postTx({ ...BASE, baseAmount: '9', sendToFirefly: false })).json();
    const row = dbModule.db.select().from(schema.messages).where(eq(schema.messages.id, out.id)).get()!;
    expect(row.computedBaseAmount).toBeNull();
  });

  it('rejects a withdrawal / transfer whose own side is not an existing asset account', async () => {
    const res = await postTx({ ...BASE, fromAccount: 'Typed Name', sendToFirefly: false });
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/not an existing Firefly asset/);
    const transfer = await postTx({ ...BASE, direction: 'transfer', sendToFirefly: false });
    expect(transfer.status).toBe(400); // Supermart is an expense account
    // A deposit's source may be a new name — Firefly auto-creates revenue accounts.
    const deposit = await postTx({ ...BASE, direction: 'deposit', fromAccount: 'New Payer', toAccount: 'Pocket Cash', sendToFirefly: false });
    expect(deposit.status).toBe(201);
  });

  it('skips account validation when Firefly is unconfigured, and Approve then reports it', async () => {
    setFirefly(false);
    const out = await (await postTx({ ...BASE, fromAccount: 'Typed Name', sendToFirefly: true })).json();
    expect(out.status).toBe('pending_review');
    expect(out.error).toMatch(/not configured/);
  });

  it('validates the body at the boundary', async () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ ...BASE }, /sendToFirefly/],
      [{ ...BASE, sendToFirefly: false, direction: 'refund' }, /direction/],
      [{ ...BASE, sendToFirefly: false, amount: '0' }, /amount/],
      [{ ...BASE, sendToFirefly: false, amount: '-5' }, /amount/],
      [{ ...BASE, sendToFirefly: false, date: '2031-02-30' }, /date/],
      [{ ...BASE, sendToFirefly: false, time: '24:00' }, /time/],
      [{ ...BASE, sendToFirefly: false, description: '  ' }, /description/],
      [{ ...BASE, sendToFirefly: false, currency: 'US' }, /currency/],
      [{ ...BASE, sendToFirefly: false, saveAsTemplate: {} }, /saveAsTemplate/],
    ];
    for (const [body, msg] of cases) {
      const res = await postTx(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.text()).toMatch(msg);
    }
  });

  it('saveAsTemplate stores every field except date/time, and a taken name is a 409 with nothing created', async () => {
    const out = await (await postTx({ ...BASE, sendToFirefly: false, saveAsTemplate: { name: 'Tip' } })).json();
    const tpl = dbModule.db.select().from(schema.manualTxTemplates).where(eq(schema.manualTxTemplates.id, out.templateId)).get()!;
    expect(tpl).toMatchObject({
      name: 'Tip', direction: 'withdrawal', fromAccount: 'Pocket Cash', toAccount: 'Supermart',
      amount: '5', description: 'Tip', category: 'Tips', tags: '["cash"]', note: 'cash tip', currency: null,
    });
    const dup = await postTx({ ...BASE, sendToFirefly: false, saveAsTemplate: { name: 'Tip' } });
    expect(dup.status).toBe(409);
    expect(dbModule.db.select().from(schema.messages).all()).toHaveLength(1);
  });
});

describe('manual transaction templates CRUD', () => {
  const url = 'http://x/api/manual-tx-templates';
  const create = (body: unknown) => tplIndex.POST({ request: req(url, 'POST', body) } as never);
  const put = (id: number | string, body: unknown) =>
    tplId.PUT({ params: { id: String(id) }, request: req(`${url}/${id}`, 'PUT', body) } as never);

  it('validates, creates, lists, updates partially and deletes', async () => {
    expect((await create({ direction: 'withdrawal' })).status).toBe(400); // no name
    expect((await create({ name: 'A', direction: 'nope' })).status).toBe(400);
    expect((await create({ name: 'A', direction: 'withdrawal', amount: 'abc' })).status).toBe(400);
    expect((await create({ name: 'A', direction: 'withdrawal', currency: 'dollars' })).status).toBe(400);
    expect((await create({ name: 'A', direction: 'withdrawal', tags: 'cash' })).status).toBe(400);

    const res = await create({ name: ' Tip ', direction: 'withdrawal', fromAccount: 'Pocket Cash', tags: [' cash ', 'cash'], currency: 'usd' });
    expect(res.status).toBe(201);
    const tpl = await res.json();
    expect(tpl).toMatchObject({ name: 'Tip', toAccount: null, amount: null, tags: '["cash"]', currency: 'USD' });
    expect((await create({ name: 'Tip', direction: 'deposit' })).status).toBe(409);

    const list = await (await tplIndex.GET({} as never)).json();
    expect(list).toHaveLength(1);

    const updated = await (await put(tpl.id, { amount: '2.5', currency: null })).json();
    expect(updated).toMatchObject({ name: 'Tip', fromAccount: 'Pocket Cash', amount: '2.5', currency: null });
    expect((await put(tpl.id, { name: '' })).status).toBe(400);
    expect((await put(tpl.id, { direction: 'refund' })).status).toBe(400);
    expect((await put(tpl.id, { name: 'Tip' })).status).toBe(200); // own name is not a conflict
    await create({ name: 'Other', direction: 'deposit' });
    expect((await put(tpl.id, { name: 'Other' })).status).toBe(409);
    expect((await put(9999, { amount: '1' })).status).toBe(404);
    expect((await put('abc', { amount: '1' })).status).toBe(400);

    expect((await tplId.DELETE({ params: { id: String(tpl.id) } } as never)).status).toBe(204);
    expect((await tplId.DELETE({ params: { id: String(tpl.id) } } as never)).status).toBe(404);
    expect((await tplId.GET({ params: { id: String(tpl.id) } } as never)).status).toBe(404);
  });
});
