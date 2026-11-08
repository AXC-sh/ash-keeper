// Auto-tag rules — route-level tests for the auto-tag rule registry, cloning
// currency-overrides.test.ts's isolated-scratch-db harness (points
// DATABASE_PATH at a temp sqlite file *before* dynamically importing the db
// module or any route handler, so it never touches the real dev DB).
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dbModule: typeof import('../../../db/index.js');
let schema: typeof import('../../../db/schema.js');
let actions: typeof import('../../../lib/actions.js');
let indexRoute: typeof import('./index.js');
let idRoute: typeof import('./[id].js');
let applyRoute: typeof import('./apply.js');
let applyPostedRoute: typeof import('./apply-posted.js');
let typeRoute: typeof import('../message-types/[id].js');
let scratchDir: string;

function jsonRequest(url: string, method: string, body?: unknown): Request {
  return new Request(url, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

beforeAll(async () => {
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-auto-tag-rules-test-'));
  process.env.DATABASE_PATH = join(scratchDir, 'test.sqlite');
  dbModule = await import('../../../db/index.js');
  schema = await import('../../../db/schema.js');
  actions = await import('../../../lib/actions.js');
  indexRoute = await import('./index.js');
  idRoute = await import('./[id].js');
  applyRoute = await import('./apply.js');
  applyPostedRoute = await import('./apply-posted.js');
  typeRoute = await import('../message-types/[id].js');
});

afterAll(() => {
  rmSync(scratchDir, { recursive: true, force: true });
});

let typeId: number;
let otherTypeId: number;

beforeEach(() => {
  const { db } = dbModule;
  db.delete(schema.autoTagRules).run();
  db.delete(schema.messages).run();
  db.delete(schema.cardAccounts).run();
  db.delete(schema.accountOverrides).run();
  db.delete(schema.messageTypes).run();
  db.delete(schema.banks).run();

  db.insert(schema.banks).values({ slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'x', createdAt: 1 }).run();
  db.insert(schema.banks).values({ slug: 'cliq', displayName: 'CliQ', senderMatch: 'y', createdAt: 1 }).run();
  typeId = insertType('example-bank', 'Main Card Tx');
  otherTypeId = insertType('cliq', 'Cliq Tx');
});

function insertType(bankSlug: string, name: string): number {
  const { db } = dbModule;
  const [row] = db.insert(schema.messageTypes).values({
    bankSlug, name, pattern: 'x', fieldMap: '{}',
    fromAccount: 'Main Card', toAccount: 'Fooddash', cardResolvesSide: 'none',
    direction: 'withdrawal', autoApprove: false,
    sampleSms: 's', createdAt: 1, updatedAt: 1,
  }).returning({ id: schema.messageTypes.id }).all();
  return row.id;
}

function insertRule(overrides: Record<string, unknown> = {}) {
  const { db } = dbModule;
  const [row] = db.insert(schema.autoTagRules).values({
    messageTypeId: typeId, fromAccount: 'Main Card', toAccount: 'Fooddash',
    category: '🍽️ Takeout', tags: null, createdAt: 1, updatedAt: 1,
    ...overrides,
  } as typeof schema.autoTagRules.$inferInsert).returning().all();
  return row;
}

function insertMessage(overrides: Record<string, unknown> = {}) {
  const { db } = dbModule;
  const [row] = db.insert(schema.messages).values({
    bankSlug: 'example-bank', smsTs: '2031-06-01T10:00:00+03:00', receivedAt: 1,
    smsBody: 'sms', source: 'webhook', dedupKey: `key-${Math.random()}`,
    status: 'pending_review', typeId, createdAt: 1,
    ...overrides,
  } as typeof schema.messages.$inferInsert).returning().all();
  return row;
}

const post = (body: unknown) => indexRoute.POST({
  request: jsonRequest('http://localhost/api/auto-tag-rules', 'POST', body),
} as any);

const put = (id: number, body: unknown) => idRoute.PUT({
  params: { id: String(id) },
  request: jsonRequest(`http://localhost/api/auto-tag-rules/${id}`, 'PUT', body),
} as any);

const apply = (body?: unknown) => applyRoute.POST({
  request: jsonRequest('http://localhost/api/auto-tag-rules/apply', 'POST', body),
} as any);

describe('GET /api/auto-tag-rules', () => {
  it('lists rules by id ascending with their type name and bank', async () => {
    const older = insertRule({ toAccount: 'Kebab Place' });
    const newer = insertRule({ toAccount: 'Fooddash' });
    expect(newer.id).toBeGreaterThan(older.id);

    const res = await indexRoute.GET({} as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.map((r: any) => r.id)).toEqual([older.id, newer.id]);
    expect(body[0].typeName).toBe('Main Card Tx');
    expect(body[0].bankSlug).toBe('example-bank');
  });
});

describe('POST /api/auto-tag-rules — validation', () => {
  it('400s on invalid JSON', async () => {
    const res = await indexRoute.POST({
      request: new Request('http://localhost/api/auto-tag-rules', { method: 'POST', body: 'not json' }),
    } as any);
    expect(res.status).toBe(400);
    expect(res.headers.get('Content-Type')).not.toMatch(/json/);
  });

  it('400s on a missing or non-integer messageTypeId', async () => {
    expect((await post({ fromAccount: 'a', toAccount: 'b', category: 'c' })).status).toBe(400);
    expect((await post({ messageTypeId: 1.5, fromAccount: 'a', toAccount: 'b', category: 'c' })).status).toBe(400);
    expect((await post({ messageTypeId: '1', fromAccount: 'a', toAccount: 'b', category: 'c' })).status).toBe(400);
  });

  it('400s on an empty fromAccount or toAccount', async () => {
    expect((await post({ messageTypeId: typeId, fromAccount: '  ', toAccount: 'b', category: 'c' })).status).toBe(400);
    expect((await post({ messageTypeId: typeId, fromAccount: 'a', category: 'c' })).status).toBe(400);
  });

  it('400s when tags is not an array of strings', async () => {
    expect((await post({ messageTypeId: typeId, fromAccount: 'a', toAccount: 'b', tags: 'x' })).status).toBe(400);
    expect((await post({ messageTypeId: typeId, fromAccount: 'a', toAccount: 'b', tags: [1, 2] })).status).toBe(400);
  });

  it('400s on a rule that sets neither category nor tags', async () => {
    const res = await post({ messageTypeId: typeId, fromAccount: 'a', toAccount: 'b' });
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/category|tags/i);
  });

  it('treats a whitespace-only category and an empty tags array as setting nothing', async () => {
    expect((await post({ messageTypeId: typeId, fromAccount: 'a', toAccount: 'b', category: '  ', tags: [] })).status).toBe(400);
  });

  it('404s on an unknown messageTypeId rather than raising a raw FK error', async () => {
    const res = await post({ messageTypeId: 99999, fromAccount: 'a', toAccount: 'b', category: 'c' });
    expect(res.status).toBe(404);
  });

  it('returns every error as text/plain, never JSON', async () => {
    // The pane's error handling is `setError(await res.text())`, which is
    // only one line because no error body here is JSON — unlike
    // account-overrides.ts, the one outlier the UI works around.
    const res = await post({ messageTypeId: typeId, fromAccount: 'a', toAccount: 'b' });
    expect(res.headers.get('Content-Type')).not.toMatch(/json/);
    expect(await res.text()).not.toMatch(/^\s*\{/);
  });
});

describe('POST /api/auto-tag-rules — creation', () => {
  it('creates a rule, trimming the criteria and category', async () => {
    const res = await post({
      messageTypeId: typeId, fromAccount: '  Main Card  ', toAccount: ' Fooddash ', category: ' 🍽️ Takeout ',
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.fromAccount).toBe('Main Card');
    expect(body.toAccount).toBe('Fooddash');
    expect(body.category).toBe('🍽️ Takeout');
    expect(body.tags).toBeNull();
  });

  it('trims, dedupes and order-preserves tags, storing them as JSON text', async () => {
    const res = await post({
      messageTypeId: typeId, fromAccount: 'a', toAccount: 'b',
      tags: ['🪙 Reconcilable ', 'shared', '  ', '🪙 Reconcilable', ''],
    });
    expect(res.status).toBe(201);
    expect((await res.json()).tags).toBe(JSON.stringify(['🪙 Reconcilable', 'shared']));
  });

  it('409s on a duplicate criteria triple', async () => {
    insertRule();
    const res = await post({ messageTypeId: typeId, fromAccount: 'Main Card', toAccount: 'Fooddash', category: 'x' });
    expect(res.status).toBe(409);
  });

  it('allows the same from/to pair under a different message type', async () => {
    insertRule();
    const res = await post({ messageTypeId: otherTypeId, fromAccount: 'Main Card', toAccount: 'Fooddash', category: 'x' });
    expect(res.status).toBe(201);
  });
});

describe('PUT /api/auto-tag-rules/[id]', () => {
  it('404s for an unknown id', async () => {
    expect((await put(9999, { category: 'x' })).status).toBe(404);
  });

  it('updates the category and bumps updatedAt', async () => {
    const rule = insertRule();
    const res = await put(rule.id, { category: '🛒 Groceries' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.category).toBe('🛒 Groceries');
    expect(body.updatedAt).toBeGreaterThan(rule.updatedAt);
  });

  it('re-saves unchanged criteria without a false conflict', async () => {
    const rule = insertRule();
    const res = await put(rule.id, { fromAccount: 'Main Card', toAccount: 'Fooddash', messageTypeId: typeId });
    expect(res.status).toBe(200);
  });

  it("409s when edited onto another rule's criteria", async () => {
    insertRule({ toAccount: 'Fooddash' });
    const second = insertRule({ toAccount: 'Kebab Place' });
    expect((await put(second.id, { toAccount: 'Fooddash' })).status).toBe(409);
  });

  it('400s when an edit would leave the rule setting nothing', async () => {
    const rule = insertRule({ category: '🍽️ Takeout', tags: null });
    const res = await put(rule.id, { category: null });
    expect(res.status).toBe(400);
  });

  it('allows clearing the category when tags remain set', async () => {
    const rule = insertRule({ category: '🍽️ Takeout', tags: JSON.stringify(['keep']) });
    const res = await put(rule.id, { category: null });
    expect(res.status).toBe(200);
    expect((await res.json()).category).toBeNull();
  });

  it('404s when moved to an unknown message type', async () => {
    const rule = insertRule();
    expect((await put(rule.id, { messageTypeId: 99999 })).status).toBe(404);
  });
});

describe('DELETE /api/auto-tag-rules/[id]', () => {
  it('deletes and returns 204', async () => {
    const { db } = dbModule;
    const rule = insertRule();
    const res = await idRoute.DELETE({ params: { id: String(rule.id) } } as any);
    expect(res.status).toBe(204);
    expect(db.select().from(schema.autoTagRules).all()).toHaveLength(0);
  });

  it('404s for an unknown id', async () => {
    expect((await idRoute.DELETE({ params: { id: '9999' } } as any)).status).toBe(404);
  });
});

describe('POST /api/auto-tag-rules/apply', () => {
  it('seeds only pre-post, classified rows and reports counts', async () => {
    const { db } = dbModule;
    insertRule({ tags: JSON.stringify(['🪙 Reconcilable']) });
    const pending = insertMessage({ status: 'pending_review' });
    const failed = insertMessage({ status: 'post_failed' });
    const posted = insertMessage({ status: 'approved', fireflyTransactionId: '3591' });
    const autoPosted = insertMessage({ status: 'auto_approved', fireflyTransactionId: '3592' });
    const triage = insertMessage({ status: 'pending_triage', typeId: null });

    const res = await apply({});
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.dryRun).toBe(false);
    expect(body.scanned).toBe(2); // only pending_review + post_failed qualify
    expect(body.matched).toBe(2);
    expect(body.categoriesSet).toBe(2);
    expect(body.tagsSet).toBe(2);
    expect(body.changedIds.sort()).toEqual([pending.id, failed.id].sort((a, b) => a - b));
    expect(body.failed).toEqual([]);

    const rows = db.select().from(schema.messages).all();
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(pending.id)!.category).toBe('🍽️ Takeout');
    expect(byId.get(failed.id)!.category).toBe('🍽️ Takeout');
    expect(byId.get(posted.id)!.category).toBeNull();
    expect(byId.get(autoPosted.id)!.category).toBeNull();
    expect(byId.get(triage.id)!.category).toBeNull();
  });

  it('honours never-clobber and reports the skip', async () => {
    const { db } = dbModule;
    insertRule();
    const manual = insertMessage({ category: 'mine' });
    const body = await (await apply({})).json();
    expect(body.matched).toBe(1);
    expect(body.categoriesSet).toBe(0);
    expect(body.skippedAlreadySet).toBe(1);
    expect(body.changedIds).toEqual([]);
    expect(db.select().from(schema.messages).all().find((r) => r.id === manual.id)!.category).toBe('mine');
  });

  it('writes nothing on a dry run but reports what it would do', async () => {
    const { db } = dbModule;
    insertRule();
    const msg = insertMessage();
    const body = await (await apply({ dryRun: true })).json();
    expect(body.dryRun).toBe(true);
    expect(body.categoriesSet).toBe(1);
    expect(body.changedIds).toEqual([msg.id]);
    expect(db.select().from(schema.messages).all().find((r) => r.id === msg.id)!.category).toBeNull();
  });

  it('scopes to a single rule when ruleId is given', async () => {
    const { db } = dbModule;
    const fooddash = insertRule({ toAccount: 'Fooddash', category: 'From Fooddash rule' });
    insertRule({ toAccount: 'Kebab Place', category: 'From Kebab Place rule' });
    const msg = insertMessage();

    const body = await (await apply({ ruleId: fooddash.id })).json();
    expect(body.categoriesSet).toBe(1);
    expect(db.select().from(schema.messages).all().find((r) => r.id === msg.id)!.category).toBe('From Fooddash rule');
  });

  it('404s for an unknown ruleId and 400s for a malformed one', async () => {
    expect((await apply({ ruleId: 9999 })).status).toBe(404);
    expect((await apply({ ruleId: 'x' })).status).toBe(400);
    expect((await apply({ dryRun: 'yes' })).status).toBe(400);
  });

  it('accepts an empty body as a real (non-dry) run', async () => {
    const res = await applyRoute.POST({
      request: new Request('http://localhost/api/auto-tag-rules/apply', { method: 'POST' }),
    } as any);
    expect(res.status).toBe(200);
    expect((await res.json()).dryRun).toBe(false);
  });
});

// Both cascade paths. auto_tag_rules.message_type_id is NOT NULL, so
// without these the delete fails outright under PRAGMA foreign_keys = ON —
// the deleteBank case is the one fk-cascade-delete-check already names.
describe('message-type deletion cascades', () => {
  it('removes a type\'s rules when the type is deleted', async () => {
    const { db } = dbModule;
    insertRule();
    insertRule({ messageTypeId: otherTypeId });
    const res = await typeRoute.DELETE({ params: { id: String(typeId) } } as any);
    expect(res.status).toBe(204);
    const remaining = db.select().from(schema.autoTagRules).all();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].messageTypeId).toBe(otherTypeId);
  });

  it('deleteBank() on a bank owning a rule-carrying type does not raise a FK error', () => {
    const { db } = dbModule;
    insertRule();
    expect(() => actions.deleteBank('example-bank', { db })).not.toThrow();
    expect(db.select().from(schema.autoTagRules).all()).toHaveLength(0);
    expect(db.select().from(schema.messageTypes).all().map((t) => t.bankSlug)).toEqual(['cliq']);
  });

  // The cascade is three destructive statements; a failure of the last one
  // must not leave the rules deleted (they would silently stop firing for a
  // type that still exists) or the messages' typeId nulled (real history).
  // The failure is forced with a BEFORE DELETE trigger rather than mocked —
  // no other table currently holds a NOT NULL FK to message_types once the
  // rules are gone, so there is no natural way to make that statement fail,
  // and a trigger reproduces the exact shape (the final statement throws)
  // without stubbing out the code under test.
  it('rolls the whole cascade back when the message-type delete fails', () => {
    const { db } = dbModule;
    insertRule();
    const msg = insertMessage();
    const raw = db.$client;
    raw.exec("CREATE TRIGGER ak_test_block_type_delete BEFORE DELETE ON message_types BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;");
    try {
      expect(() => typeRoute.DELETE({ params: { id: String(typeId) } } as any)).toThrow();

      expect(db.select().from(schema.autoTagRules).all()).toHaveLength(1);
      expect(db.select().from(schema.messages).all().find((r) => r.id === msg.id)!.typeId).toBe(typeId);
      expect(db.select().from(schema.messageTypes).all().find((t) => t.id === typeId)).toBeDefined();
    } finally {
      // Must come off even if an assertion fails, or beforeEach's own
      // messageTypes cleanup breaks for every later test in the file.
      raw.exec('DROP TRIGGER ak_test_block_type_delete;');
    }
  });

  it('deleteBank() still works for a bank whose types have no rules', () => {
    const { db } = dbModule;
    expect(() => actions.deleteBank('cliq', { db })).not.toThrow();
    expect(db.select().from(schema.banks).all().map((b) => b.slug)).toEqual(['example-bank']);
  });
});

// HDD-TODO #209 — boundary checks only; behaviour is in auto-tag-posted.test.ts.
describe('POST /api/auto-tag-rules/apply-posted', () => {
  const applyPosted = (body: unknown) => applyPostedRoute.POST({
    request: jsonRequest('http://localhost/api/auto-tag-rules/apply-posted', 'POST', body),
  } as any);
  const range = (n: number) => Array.from({ length: n }, (_, i) => 900000 + i);

  it('rejects malformed bodies with a plain-text 400', async () => {
    for (const body of [{ ids: [], dryRun: true }, { ids: [1, 0], dryRun: true }, { ids: [1.5], dryRun: true }, { ids: [1] }]) {
      expect((await applyPosted(body)).status).toBe(400);
    }
  });

  it('rejects 51 distinct ids', async () => {
    const res = await applyPosted({ ids: range(51), dryRun: true });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('at most 50 ids per request');
  });

  it('accepts 50 ids, and counts the cap after de-duplication', async () => {
    const res = await applyPosted({ ids: [...range(50), ...range(50)], dryRun: true });
    expect(res.status).toBe(200);
    const { results } = await res.json();
    expect(results).toHaveLength(50);
    expect(results[0]).toEqual({ id: 900000, outcome: 'not_found', category: null, tags: [], accountChanges: [] });
  });
});
