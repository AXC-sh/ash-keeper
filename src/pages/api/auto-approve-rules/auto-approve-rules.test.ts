// HDD-TODO #256 — route tests for auto-approve rules and the alias-delete
// block. Scratch DB via DATABASE_PATH, set before the db module is imported.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dbModule: typeof import('../../../db/index.js');
let schema: typeof import('../../../db/schema.js');
let indexRoute: typeof import('./index.js');
let idRoute: typeof import('./[id].js');
let applyRoute: typeof import('./[id]/apply-waiting.js');
let overridesRoute: typeof import('../account-overrides.js');
let scratchDir: string;

const req = (method: string, body?: unknown) =>
  new Request('http://localhost/api/auto-approve-rules', { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
// Astro handlers only read the fields each route uses.
type Ctx = Parameters<typeof indexRoute.POST>[0];
const ctx = (c: Record<string, unknown>) => c as unknown as Ctx;

beforeAll(async () => {
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-auto-approve-rules-test-'));
  process.env.DATABASE_PATH = join(scratchDir, 'test.sqlite');
  dbModule = await import('../../../db/index.js');
  schema = await import('../../../db/schema.js');
  indexRoute = await import('./index.js');
  idRoute = await import('./[id].js');
  applyRoute = await import('./[id]/apply-waiting.js');
  overridesRoute = await import('../account-overrides.js');
});

afterAll(() => rmSync(scratchDir, { recursive: true, force: true }));

let aliasId: number;

beforeEach(() => {
  const { db } = dbModule;
  db.delete(schema.messages).run();
  db.delete(schema.autoApproveRules).run();
  db.delete(schema.accountOverrides).run();
  db.delete(schema.messageTypes).run();
  db.delete(schema.banks).run();
  aliasId = db.insert(schema.accountOverrides).values({
    originalAccountName: 'SAMPLE SHOP', overrideAccountName: 'Sample Bakery', createdAt: 1,
  }).returning().all()[0].id;
});

async function create(body: unknown) {
  return indexRoute.POST(ctx({ request: req('POST', body) }));
}

describe('POST/GET /api/auto-approve-rules', () => {
  it('creates a rule and lists it with the alias names', async () => {
    const res = await create({ accountOverrideId: aliasId, maxAmount: ' 15.000 ' });
    expect(res.status).toBe(201);
    const row = await res.json();
    expect(row).toMatchObject({
      accountOverrideId: aliasId, maxAmount: '15.000', enabled: true,
      originalAccountName: 'SAMPLE SHOP', overrideAccountName: 'Sample Bakery',
    });
    const list = await (await indexRoute.GET(ctx({}))).json();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: row.id, overrideAccountName: 'Sample Bakery' });
  });

  it('empty cap = no cap', async () => {
    const row = await (await create({ accountOverrideId: aliasId, maxAmount: '' })).json();
    expect(row.maxAmount).toBeNull();
  });

  it('rejects a non-decimal cap, a missing alias id and an unknown alias', async () => {
    expect((await create({ accountOverrideId: aliasId, maxAmount: '1,000' })).status).toBe(400);
    expect((await create({ maxAmount: '5' })).status).toBe(400);
    expect((await create({ accountOverrideId: 99999 })).status).toBe(404);
  });

  it('409 on a second rule for the same alias', async () => {
    await create({ accountOverrideId: aliasId });
    const res = await create({ accountOverrideId: aliasId });
    expect(res.status).toBe(409);
  });
});

describe('PUT/DELETE /api/auto-approve-rules/[id]', () => {
  it('updates cap and enabled', async () => {
    const { id } = await (await create({ accountOverrideId: aliasId })).json();
    const res = await idRoute.PUT(ctx({ params: { id: String(id) }, request: req('PUT', { maxAmount: '20', enabled: false }) }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ maxAmount: '20', enabled: false });
    const bad = await idRoute.PUT(ctx({ params: { id: String(id) }, request: req('PUT', { maxAmount: '-3' }) }));
    expect(bad.status).toBe(400);
  });

  it('deleting a rule that approved messages clears their rule id, keeps status and Firefly id, 204', async () => {
    const { db } = dbModule;
    const { eq } = await import('drizzle-orm');
    const { id } = await (await create({ accountOverrideId: aliasId })).json();
    db.insert(schema.banks).values({ slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'x', createdAt: 1 }).run();
    const [msg] = db.insert(schema.messages).values({
      bankSlug: 'example-bank', smsTs: 't', receivedAt: 1, smsBody: 'x', source: 'webhook',
      dedupKey: 'k', status: 'auto_approved', autoApproveRuleId: id, fireflyTransactionId: 'ff-7', createdAt: 1,
    }).returning().all();
    expect((await idRoute.DELETE(ctx({ params: { id: String(id) } }))).status).toBe(204);
    expect(db.select().from(schema.autoApproveRules).all()).toHaveLength(0);
    expect(db.select().from(schema.messages).where(eq(schema.messages.id, msg.id)).get()).toMatchObject({
      status: 'auto_approved', autoApproveRuleId: null, fireflyTransactionId: 'ff-7',
    });
  });
});

describe('DELETE /api/auto-approve-rules/[id] — failed rows go to Review', () => {
  it('unposted post_failed → pending_review (fields kept, error cleared); posted rows only lose the rule id; SSE per row', async () => {
    const { db } = dbModule;
    const { eq } = await import('drizzle-orm');
    const { sseEmitter } = await import('../../../lib/sse.js');
    const { id } = await (await create({ accountOverrideId: aliasId })).json();
    db.insert(schema.banks).values({ slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'x', createdAt: 1 }).run();
    const row = (dedupKey: string, extra: Record<string, unknown>) => db.insert(schema.messages).values({
      bankSlug: 'example-bank', smsTs: 't', receivedAt: 1, smsBody: 'x', source: 'webhook',
      dedupKey, autoApproveRuleId: id, extractedAmount: '12.500', extractedCurrency: 'JOD', createdAt: 1, status: 'post_failed', ...extra,
    }).returning().all()[0];
    const failed = row('f', {
      fireflyPostError: 'Firefly unreachable', fireflyRequestPayload: '{}', fireflyResponseStatus: 500, fireflyResponseBody: 'err',
    });
    const posted = row('p', { status: 'auto_approved', fireflyTransactionId: 'ff-7' });
    const edited = row('e', { status: 'approved', fireflyTransactionId: 'ff-8' });
    const events: unknown[] = [];
    const on = (e: unknown) => events.push(e);
    sseEmitter.on('message', on);
    try {
      expect((await idRoute.DELETE(ctx({ params: { id: String(id) } }))).status).toBe(204);
    } finally {
      sseEmitter.off('message', on);
    }
    const get = (mid: number) => db.select().from(schema.messages).where(eq(schema.messages.id, mid)).get();
    expect(get(failed.id)).toMatchObject({
      status: 'pending_review', autoApproveRuleId: null, extractedAmount: '12.500', extractedCurrency: 'JOD',
      fireflyTransactionId: null, fireflyPostError: null, fireflyRequestPayload: null, fireflyResponseStatus: null, fireflyResponseBody: null,
    });
    expect(get(posted.id)).toMatchObject({ status: 'auto_approved', autoApproveRuleId: null, fireflyTransactionId: 'ff-7' });
    expect(get(edited.id)).toMatchObject({ status: 'approved', autoApproveRuleId: null, fireflyTransactionId: 'ff-8' });
    expect(db.select().from(schema.autoApproveRules).all()).toHaveLength(0);
    expect(events).toContainEqual({ type: 'message:update', id: failed.id, status: 'pending_review' });
  });
});

describe('DELETE /api/account-overrides', () => {
  const del = (id: number) => overridesRoute.DELETE(ctx({ url: new URL(`http://localhost/api/account-overrides?id=${id}`) }));

  it('409 while an auto-approve rule uses the alias; 204 once the rule is gone', async () => {
    const { id } = await (await create({ accountOverrideId: aliasId })).json();
    const blocked = await del(aliasId);
    expect(blocked.status).toBe(409);
    expect(await blocked.text()).toBe('Delete its Auto approve entry first');
    await idRoute.DELETE(ctx({ params: { id: String(id) } }));
    expect((await del(aliasId)).status).toBe(204);
  });
});

// #257 — POST/PUT replies carry waitingCount; apply-waiting approves them.
describe('waitingCount and apply-waiting', () => {
  function seedWaiting() {
    const { db } = dbModule;
    const now = Date.now();
    db.delete(schema.settings).run();
    db.insert(schema.banks).values({ slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'x', createdAt: 1 }).run();
    const [type] = db.insert(schema.messageTypes).values({
      bankSlug: 'example-bank', name: 'Transfer out', pattern: 'x', fieldMap: '{}', fromAccount: 'Main Account',
      cardResolvesSide: 'none', direction: 'withdrawal', autoApprove: false, sampleSms: 'x', createdAt: now, updatedAt: now,
    }).returning().all();
    db.insert(schema.settings).values({ id: 1, fireflyUrl: 'http://firefly.test', fireflyToken: 'tok', updatedAt: now }).run();
    const row = (dedupKey: string, extra: Record<string, unknown> = {}) => db.insert(schema.messages).values({
      bankSlug: 'example-bank', smsTs: 't', receivedAt: 1, smsBody: 'x', source: 'webhook', dedupKey, typeId: type.id,
      extractedAmount: '12.500', extractedCurrency: 'JOD', extractedToAccount: 'SAMPLE SHOP', status: 'pending_review', createdAt: 1, ...extra,
    }).returning().all()[0].id;
    return { match: row('a'), over: row('b', { extractedAmount: '99.000' }), failed: row('c', { status: 'post_failed' }) };
  }

  it('POST and PUT reply with the matching waiting count (0 when switched off)', async () => {
    seedWaiting();
    const created = await (await create({ accountOverrideId: aliasId, maxAmount: '20' })).json();
    expect(created.waitingCount).toBe(1);
    const put = (body: unknown) => idRoute.PUT(ctx({ params: { id: String(created.id) }, request: req('PUT', body) }));
    expect((await (await put({ enabled: false })).json()).waitingCount).toBe(0);
    expect((await (await put({ enabled: true })).json()).waitingCount).toBe(1);
  });

  it('apply-waiting posts the match through mocked Firefly and leaves the rest; 404 for an unknown entry', async () => {
    const { vi } = await import('vitest');
    const { eq } = await import('drizzle-orm');
    const { db } = dbModule;
    const { match, over, failed } = seedWaiting();
    const { id } = await (await create({ accountOverrideId: aliasId, maxAmount: '20' })).json();
    const f = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: { id: 'ff-1' } }) }) as Response);
    vi.stubGlobal('fetch', f);
    try {
      const res = await applyRoute.POST(ctx({ params: { id: String(id) } }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ approved: [match], failed: [], backToReview: [] });
      // #262 — one POST (a GET of the accounts list may come first).
      expect(f.mock.calls.filter((c) => ((c as unknown[])[1] as RequestInit | undefined)?.method === 'POST')).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
    const status = (mid: number) => db.select().from(schema.messages).where(eq(schema.messages.id, mid)).get()!.status;
    expect([status(match), status(over), status(failed)]).toEqual(['auto_approved', 'pending_review', 'post_failed']);
    expect((await applyRoute.POST(ctx({ params: { id: '99999' } }))).status).toBe(404);
  });
});
