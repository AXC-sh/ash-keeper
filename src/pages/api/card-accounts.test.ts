// HDD-TODO #117 — route-level tests for card-accounts' new mapping-chain
// fields (targetMappingId, nullable accountName) and the mandatory
// delete-block pre-check. No existing precedent in this codebase for
// testing an Astro API route directly (actions.ts's own logic is tested
// via an injectable db; these routes import the singleton `db` from
// src/db/index.ts at module load time) — this file points DATABASE_PATH at
// an isolated temp sqlite file *before* dynamically importing the db
// module or the route handlers, so it never touches the real dev DB and
// exercises the exact same PRAGMA foreign_keys=ON wiring production uses.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';

let dbModule: typeof import('../../db/index.js');
let schema: typeof import('../../db/schema.js');
let route: typeof import('./card-accounts.js');
let scratchDir: string;

function jsonRequest(body: unknown): Request {
  return new Request('http://localhost/api/card-accounts', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-card-accounts-test-'));
  process.env.DATABASE_PATH = join(scratchDir, 'test.sqlite');
  dbModule = await import('../../db/index.js');
  schema = await import('../../db/schema.js');
  route = await import('./card-accounts.js');
});

afterAll(() => {
  rmSync(scratchDir, { recursive: true, force: true });
});

beforeEach(() => {
  const { db } = dbModule;
  const { cardAccounts, messageTypes, banks, messages } = schema;
  // FK-safe wipe order: null self-refs, then delete children before parents.
  db.update(cardAccounts).set({ targetMappingId: null }).run();
  db.delete(messages).run();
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

describe('POST /api/card-accounts', () => {
  it('rejects when neither accountName nor targetMappingId is given', async () => {
    const res = await route.POST({ request: jsonRequest({ bankSlug: 'example-bank', kind: 'card', identifier: '1234' }) } as any);
    expect(res.status).toBe(400);
  });

  it('rejects when both accountName and targetMappingId are given', async () => {
    const { db } = dbModule;
    const [target] = db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
    }).returning().all();
    const res = await route.POST({
      request: jsonRequest({ bankSlug: 'example-bank', kind: 'card', identifier: '1234', accountName: 'Main Card', targetMappingId: target.id }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('creates a direct mapping with accountName', async () => {
    const res = await route.POST({
      request: jsonRequest({ bankSlug: 'example-bank', kind: 'card', identifier: '1234', accountName: 'Main Card' }),
    } as any);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.accountName).toBe('Main Card');
    expect(body.targetMappingId).toBeNull();
  });

  it('creates a chained mapping with targetMappingId', async () => {
    const { db } = dbModule;
    const [target] = db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
    }).returning().all();
    const res = await route.POST({
      request: jsonRequest({ bankSlug: 'example-bank', kind: 'card', identifier: '1234', targetMappingId: target.id }),
    } as any);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.accountName).toBeNull();
    expect(body.targetMappingId).toBe(target.id);
  });

  it('404s when targetMappingId does not exist', async () => {
    const res = await route.POST({
      request: jsonRequest({ bankSlug: 'example-bank', kind: 'card', identifier: '1234', targetMappingId: 999 }),
    } as any);
    expect(res.status).toBe(404);
  });

  it('400s when targetMappingId belongs to a different bank', async () => {
    const { db } = dbModule;
    const [target] = db.insert(schema.cardAccounts).values({
      bankSlug: 'other-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
    }).returning().all();
    const res = await route.POST({
      request: jsonRequest({ bankSlug: 'example-bank', kind: 'card', identifier: '1234', targetMappingId: target.id }),
    } as any);
    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/card-accounts', () => {
  it('deletes an unreferenced mapping', async () => {
    const { db } = dbModule;
    const [row] = db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'card', identifier: '1234', accountName: 'Main Card', createdAt: Date.now(),
    }).returning().all();
    const res = await route.DELETE({ url: new URL(`http://localhost/api/card-accounts?id=${row.id}`) } as any);
    expect(res.status).toBe(204);
    expect(db.select().from(schema.cardAccounts).all()).toHaveLength(0);
  });

  it('409s (not a raw FK-constraint 500) when a message type references the mapping', async () => {
    const { db } = dbModule;
    const [mapping] = db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
    }).returning().all();
    db.insert(schema.messageTypes).values({
      bankSlug: 'example-bank', name: 'Purchase', pattern: 'x', fieldMap: '{}',
      fromAccountMappingId: mapping.id,
      cardResolvesSide: 'none', direction: 'withdrawal',
      sampleSms: 'x', createdAt: Date.now(), updatedAt: Date.now(),
    }).run();

    const res = await route.DELETE({ url: new URL(`http://localhost/api/card-accounts?id=${mapping.id}`) } as any);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.referencingTypes).toHaveLength(1);
    // still there — the delete never went through
    expect(db.select().from(schema.cardAccounts).where(eq(schema.cardAccounts.id, mapping.id)).all()).toHaveLength(1);
  });

  it('409s when another mapping chains to this one', async () => {
    const { db } = dbModule;
    const [target] = db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
    }).returning().all();
    db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'card', identifier: '1234', targetMappingId: target.id, createdAt: Date.now(),
    }).run();

    const res = await route.DELETE({ url: new URL(`http://localhost/api/card-accounts?id=${target.id}`) } as any);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.referencingMappings).toHaveLength(1);
  });

  it('409s exactly once (deduped, not 0 or 2) when one type references the mapping on both fromAccountMappingId and toAccountMappingId', async () => {
    // Reachable state — nothing prevents a single type from pointing both
    // sides at the same mapping. Guards against a dedupe bug in the DELETE
    // handler's referencingTypes computation silently producing an empty
    // array (which would let the delete through as 204 instead of 409) —
    // exactly the data-integrity failure this whole check exists to catch.
    const { db } = dbModule;
    const [mapping] = db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
    }).returning().all();
    db.insert(schema.messageTypes).values({
      bankSlug: 'example-bank', name: 'Transfer', pattern: 'x', fieldMap: '{}',
      fromAccountMappingId: mapping.id, toAccountMappingId: mapping.id,
      cardResolvesSide: 'none', direction: 'transfer',
      sampleSms: 'x', createdAt: Date.now(), updatedAt: Date.now(),
    }).run();

    const res = await route.DELETE({ url: new URL(`http://localhost/api/card-accounts?id=${mapping.id}`) } as any);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.referencingTypes).toHaveLength(1);
    expect(db.select().from(schema.cardAccounts).where(eq(schema.cardAccounts.id, mapping.id)).all()).toHaveLength(1);
  });

  // HDD-TODO #133 — messages.manualFromAccountMappingId/manualToAccountMappingId
  // are the same live-reference pattern one level down from messageTypes'
  // fromAccountMappingId/toAccountMappingId (checked above); a message row
  // referencing a mapping must block the delete too.
  it('409s when a message references the mapping via manualFromAccountMappingId', async () => {
    const { db } = dbModule;
    const [mapping] = db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
    }).returning().all();
    db.insert(schema.messages).values({
      bankSlug: 'example-bank', smsTs: '2031-01-01T00:00:00+03:00', receivedAt: Date.now(),
      smsBody: 'x', source: 'manual', dedupKey: 'k1', status: 'pending_review',
      manualFromAccountMappingId: mapping.id, createdAt: Date.now(),
    }).run();

    const res = await route.DELETE({ url: new URL(`http://localhost/api/card-accounts?id=${mapping.id}`) } as any);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.referencingMessages).toHaveLength(1);
    expect(db.select().from(schema.cardAccounts).where(eq(schema.cardAccounts.id, mapping.id)).all()).toHaveLength(1);
  });

  it('409s exactly once (deduped) when one message references the mapping on both manual sides', async () => {
    const { db } = dbModule;
    const [mapping] = db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
    }).returning().all();
    db.insert(schema.messages).values({
      bankSlug: 'example-bank', smsTs: '2031-01-01T00:00:00+03:00', receivedAt: Date.now(),
      smsBody: 'x', source: 'manual', dedupKey: 'k1', status: 'pending_review',
      manualFromAccountMappingId: mapping.id, manualToAccountMappingId: mapping.id, createdAt: Date.now(),
    }).run();

    const res = await route.DELETE({ url: new URL(`http://localhost/api/card-accounts?id=${mapping.id}`) } as any);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.referencingMessages).toHaveLength(1);
  });
});

// #262 — the Settings card-mapping picker sends the picked account's Firefly id beside its name.
describe('POST /api/card-accounts — picked Firefly id', () => {
  it('stores accountId with accountName', async () => {
    const res = await route.POST({
      request: jsonRequest({ bankSlug: 'example-bank', kind: 'card', identifier: '1234', accountName: 'Placeholder Bank', accountId: 1 }),
    } as any);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ accountName: 'Placeholder Bank', accountId: 1 });
  });

  it('refuses an accountId without accountName', async () => {
    const { db } = dbModule;
    const [target] = db.insert(schema.cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
    }).returning().all();
    const res = await route.POST({
      request: jsonRequest({ bankSlug: 'example-bank', kind: 'card', identifier: '1234', targetMappingId: target.id, accountId: 1 }),
    } as any);
    expect(res.status).toBe(400);
  });
});
