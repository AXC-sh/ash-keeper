// HDD-TODO #117 — route-level tests for message-types' new
// fromAccountMappingId/toAccountMappingId fields: mutual exclusivity with
// fromAccount/toAccount, same-bank validation, and the bank-move 409 block
// when a live mapping reference is set. Same isolated-temp-DB approach as
// card-accounts.test.ts — see that file's own header comment for why.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';

let dbModule: typeof import('../../db/index.js');
let schema: typeof import('../../db/schema.js');
let indexRoute: typeof import('./message-types/index.js');
let idRoute: typeof import('./message-types/[id].js');
let scratchDir: string;

function jsonRequest(body: unknown): Request {
  return new Request('http://localhost/api/message-types', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

const baseTypeBody = {
  name: 'Purchase',
  pattern: 'x',
  fieldMap: {},
  direction: 'withdrawal' as const,
  sampleSms: 'x',
};

beforeAll(async () => {
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-message-types-test-'));
  process.env.DATABASE_PATH = join(scratchDir, 'test.sqlite');
  dbModule = await import('../../db/index.js');
  schema = await import('../../db/schema.js');
  indexRoute = await import('./message-types/index.js');
  idRoute = await import('./message-types/[id].js');
});

afterAll(() => {
  rmSync(scratchDir, { recursive: true, force: true });
});

beforeEach(() => {
  const { db } = dbModule;
  const { cardAccounts, messageTypes, banks } = schema;
  db.update(cardAccounts).set({ targetMappingId: null }).run();
  db.delete(messageTypes).run();
  db.delete(cardAccounts).run();
  db.delete(banks).run();
  db.insert(banks).values({
    slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'ExampleBank', createdAt: Date.now(),
  }).run();
  db.insert(banks).values({
    slug: 'other-bank', displayName: 'Other Bank', senderMatch: 'OtherBank', createdAt: Date.now(),
  }).run();
});

describe('POST /api/message-types — mapping-id validation', () => {
  it('rejects fromAccount and fromAccountMappingId set together', async () => {
    const { db } = dbModule;
    const [mapping] = db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
    }).returning().all();
    const res = await indexRoute.POST({
      request: jsonRequest({ ...baseTypeBody, bankSlug: 'example-bank', fromAccount: 'Home Account', fromAccountMappingId: mapping.id }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('404s when fromAccountMappingId does not exist', async () => {
    const res = await indexRoute.POST({
      request: jsonRequest({ ...baseTypeBody, bankSlug: 'example-bank', fromAccountMappingId: 999 }),
    } as any);
    expect(res.status).toBe(404);
  });

  it('400s when fromAccountMappingId belongs to a different bank', async () => {
    const { db } = dbModule;
    const [mapping] = db.insert(schema.cardAccounts).values({
      bankSlug: 'other-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
    }).returning().all();
    const res = await indexRoute.POST({
      request: jsonRequest({ ...baseTypeBody, bankSlug: 'example-bank', fromAccountMappingId: mapping.id }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('creates a type with a live mapping reference', async () => {
    const { db } = dbModule;
    const [mapping] = db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
    }).returning().all();
    const res = await indexRoute.POST({
      request: jsonRequest({ ...baseTypeBody, bankSlug: 'example-bank', fromAccountMappingId: mapping.id }),
    } as any);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.fromAccountMappingId).toBe(mapping.id);
    expect(body.fromAccount).toBeNull();
  });
});

describe('PUT /api/message-types/[id] — mapping-id validation and bank-move guard', () => {
  it('409s when moving bank while a live mapping reference is set', async () => {
    const { db } = dbModule;
    const [mapping] = db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
    }).returning().all();
    const [type] = db.insert(schema.messageTypes).values({
      bankSlug: 'example-bank', name: 'Purchase', pattern: 'x', fieldMap: '{}',
      fromAccountMappingId: mapping.id,
      cardResolvesSide: 'none', direction: 'withdrawal',
      sampleSms: 'x', createdAt: Date.now(), updatedAt: Date.now(),
    }).returning().all();

    const res = await idRoute.PUT({
      params: { id: String(type.id) },
      request: new Request('http://localhost/api/message-types/1', {
        method: 'PUT', body: JSON.stringify({ bankSlug: 'other-bank' }),
      }),
    } as any);
    expect(res.status).toBe(409);

    // never moved
    const stillExampleBank = db.select().from(schema.messageTypes).where(eq(schema.messageTypes.id, type.id)).get();
    expect(stillExampleBank!.bankSlug).toBe('example-bank');
  });

  it('allows moving bank once the mapping reference is cleared first', async () => {
    const { db } = dbModule;
    const [mapping] = db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
    }).returning().all();
    const [type] = db.insert(schema.messageTypes).values({
      bankSlug: 'example-bank', name: 'Purchase', pattern: 'x', fieldMap: '{}',
      fromAccountMappingId: mapping.id,
      cardResolvesSide: 'none', direction: 'withdrawal',
      sampleSms: 'x', createdAt: Date.now(), updatedAt: Date.now(),
    }).returning().all();

    const clearRes = await idRoute.PUT({
      params: { id: String(type.id) },
      request: new Request('http://localhost/api/message-types/1', {
        method: 'PUT', body: JSON.stringify({ fromAccountMappingId: null }),
      }),
    } as any);
    expect(clearRes.status).toBe(200);

    const moveRes = await idRoute.PUT({
      params: { id: String(type.id) },
      request: new Request('http://localhost/api/message-types/1', {
        method: 'PUT', body: JSON.stringify({ bankSlug: 'other-bank' }),
      }),
    } as any);
    expect(moveRes.status).toBe(200);
    const moved = db.select().from(schema.messageTypes).where(eq(schema.messageTypes.id, type.id)).get();
    expect(moved!.bankSlug).toBe('other-bank');
  });

  it('rejects setting toAccount and toAccountMappingId together via PUT (effective-value check)', async () => {
    const { db } = dbModule;
    const [mapping] = db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'x', accountName: 'Groceries', createdAt: Date.now(),
    }).returning().all();
    // existing row already has toAccountMappingId set
    const [type] = db.insert(schema.messageTypes).values({
      bankSlug: 'example-bank', name: 'Purchase', pattern: 'x', fieldMap: '{}',
      toAccountMappingId: mapping.id,
      cardResolvesSide: 'none', direction: 'withdrawal',
      sampleSms: 'x', createdAt: Date.now(), updatedAt: Date.now(),
    }).returning().all();

    // PUT sets toAccount without clearing the already-set toAccountMappingId
    const res = await idRoute.PUT({
      params: { id: String(type.id) },
      request: new Request('http://localhost/api/message-types/1', {
        method: 'PUT', body: JSON.stringify({ toAccount: 'Groceries' }),
      }),
    } as any);
    expect(res.status).toBe(400);
  });
});

describe('#205 staticAmount validation', () => {
  it('POST rejects a non-positive/non-decimal value, trims a valid one, stores empty as null', async () => {
    for (const bad of ['abc', '-1', '0', '1e3']) {
      const res = await indexRoute.POST({ request: jsonRequest({ ...baseTypeBody, bankSlug: 'example-bank', staticAmount: bad }) } as any);
      expect(res.status).toBe(400);
    }
    const ok = await indexRoute.POST({ request: jsonRequest({ ...baseTypeBody, bankSlug: 'example-bank', staticAmount: ' 3.500 ' }) } as any);
    expect(ok.status).toBe(201);
    expect((await ok.json()).staticAmount).toBe('3.500');
    const empty = await indexRoute.POST({ request: jsonRequest({ ...baseTypeBody, bankSlug: 'example-bank', staticAmount: '  ' }) } as any);
    expect((await empty.json()).staticAmount).toBeNull();
  });

  it('PUT validates, sets, and clears; omitting the key leaves it unchanged', async () => {
    const { db } = dbModule;
    const [type] = db.insert(schema.messageTypes).values({
      bankSlug: 'example-bank', name: 'T', pattern: 'x', fieldMap: '{}', cardResolvesSide: 'none', direction: 'withdrawal',
      staticAmount: '3.5', sampleSms: 'x', createdAt: Date.now(), updatedAt: Date.now(),
    }).returning().all();
    const put = (b: unknown) => idRoute.PUT({
      params: { id: String(type.id) },
      request: new Request('http://localhost/api/message-types/1', { method: 'PUT', body: JSON.stringify(b) }),
    } as any);
    const stored = () => db.select().from(schema.messageTypes).where(eq(schema.messageTypes.id, type.id)).get()!.staticAmount;
    expect((await put({ staticAmount: 'nope' })).status).toBe(400);
    expect(stored()).toBe('3.5');
    await put({ name: 'T2' });
    expect(stored()).toBe('3.5');
    await put({ staticAmount: '' });
    expect(stored()).toBeNull();
    await put({ staticAmount: '4' });
    expect(stored()).toBe('4');
  });
});

// #262 — the TypeBuilder From/To pickers send the picked account's Firefly id beside its name.
describe('message types remember a picked Firefly id', () => {
  const put = (id: number, body: unknown) => idRoute.PUT({
    params: { id: String(id) },
    request: new Request(`http://localhost/api/message-types/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  } as any);

  it('POST stores fromAccountId/toAccountId with their names; PUT with a name and no id clears it', async () => {
    const res = await indexRoute.POST({
      request: jsonRequest({ ...baseTypeBody, bankSlug: 'example-bank', fromAccount: 'Home Account', fromAccountId: 5, toAccount: 'Placeholder Person', toAccountId: 12 }),
    } as any);
    expect(res.status).toBe(201);
    const created = await res.json();
    expect(created).toMatchObject({ fromAccountId: 5, toAccountId: 12 });

    expect((await put(created.id, { name: 'Renamed' })).status).toBe(200);
    expect(dbModule.db.select().from(schema.messageTypes).where(eq(schema.messageTypes.id, created.id)).get())
      .toMatchObject({ fromAccountId: 5, toAccountId: 12 });

    expect((await put(created.id, { toAccount: 'Placeholder Person', toAccountId: 11 })).status).toBe(200);
    expect((await put(created.id, { fromAccount: 'Typed Name' })).status).toBe(200);
    expect(dbModule.db.select().from(schema.messageTypes).where(eq(schema.messageTypes.id, created.id)).get())
      .toMatchObject({ fromAccount: 'Typed Name', fromAccountId: null, toAccountId: 11 });
  });

  it('refuses an id without its name, or one that is not a positive integer', async () => {
    for (const extra of [{ fromAccountId: 5 }, { fromAccount: 'Home Account', fromAccountId: '5' }]) {
      const res = await indexRoute.POST({ request: jsonRequest({ ...baseTypeBody, bankSlug: 'example-bank', ...extra }) } as any);
      expect(res.status).toBe(400);
    }
  });
});
