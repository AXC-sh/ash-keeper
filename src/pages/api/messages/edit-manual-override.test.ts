// HDD-TODO #133 — route-level tests for the manual-account-override edit
// fields (manualFromAccount/manualFromAccountMappingId/manualToAccount/
// manualToAccountMappingId) on both edit.ts (pre-post) and edit-posted.ts
// (post-post): mutual exclusivity, cross-bank rejection, and 404 on a bad
// mapping id. Same isolated-temp-DB approach as card-accounts.test.ts — see
// that file's own header comment for why an Astro route needs this instead
// of the injectable-db pattern actions.ts's own tests use.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dbModule: typeof import('../../../db/index.js');
let schema: typeof import('../../../db/schema.js');
let editRoute: typeof import('./[id]/edit.js');
let editPostedRoute: typeof import('./[id]/edit-posted.js');
let scratchDir: string;

function jsonRequest(url: string, body: unknown): Request {
  return new Request(url, { method: 'POST', body: JSON.stringify(body) });
}

beforeAll(async () => {
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-edit-manual-override-test-'));
  process.env.DATABASE_PATH = join(scratchDir, 'test.sqlite');
  dbModule = await import('../../../db/index.js');
  schema = await import('../../../db/schema.js');
  editRoute = await import('./[id]/edit.js');
  editPostedRoute = await import('./[id]/edit-posted.js');
});

afterAll(() => {
  rmSync(scratchDir, { recursive: true, force: true });
});

let pendingReviewId: number;
let approvedId: number;
let mappingId: number;
let otherBankMappingId: number;

beforeEach(() => {
  const { db } = dbModule;
  const { cardAccounts, messages, banks } = schema;
  db.update(cardAccounts).set({ targetMappingId: null }).run();
  db.delete(messages).run();
  db.delete(cardAccounts).run();
  db.delete(banks).run();
  db.insert(banks).values({
    slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'ExampleBank', createdAt: Date.now(),
  }).run();
  db.insert(banks).values({
    slug: 'other-bank', displayName: 'Other Bank', senderMatch: 'OtherBank', createdAt: Date.now(),
  }).run();

  const [mapping] = db.insert(cardAccounts).values({
    bankSlug: 'example-bank', kind: 'account', identifier: 'x', accountName: 'Home Account', createdAt: Date.now(),
  }).returning().all();
  mappingId = mapping.id;

  const [otherMapping] = db.insert(cardAccounts).values({
    bankSlug: 'other-bank', kind: 'account', identifier: 'y', accountName: 'Elsewhere', createdAt: Date.now(),
  }).returning().all();
  otherBankMappingId = otherMapping.id;

  const [pending] = db.insert(messages).values({
    bankSlug: 'example-bank', smsTs: '2031-01-01T00:00:00+03:00', receivedAt: Date.now(),
    smsBody: 'x', source: 'manual', dedupKey: 'k-pending', status: 'pending_review',
    createdAt: Date.now(),
  }).returning().all();
  pendingReviewId = pending.id;

  const [approved] = db.insert(messages).values({
    bankSlug: 'example-bank', smsTs: '2031-01-01T00:00:00+03:00', receivedAt: Date.now(),
    smsBody: 'x', source: 'manual', dedupKey: 'k-approved', status: 'approved',
    fireflyTransactionId: '123', createdAt: Date.now(),
  }).returning().all();
  approvedId = approved.id;
});

describe('POST /api/messages/[id]/edit — manual override validation', () => {
  it('rejects manualFromAccount and manualFromAccountMappingId set together', async () => {
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { manualFromAccount: 'Home Account', manualFromAccountMappingId: mappingId }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('rejects manualToAccount and manualToAccountMappingId set together', async () => {
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { manualToAccount: 'Groceries', manualToAccountMappingId: mappingId }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('404s when manualFromAccountMappingId does not exist', async () => {
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { manualFromAccountMappingId: 999 }),
    } as any);
    expect(res.status).toBe(404);
  });

  it('400s when manualFromAccountMappingId belongs to a different bank than the message', async () => {
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { manualFromAccountMappingId: otherBankMappingId }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('accepts a valid same-bank manualFromAccountMappingId and persists it', async () => {
    const { db } = dbModule;
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { manualFromAccountMappingId: mappingId }),
    } as any);
    expect(res.status).toBe(200);
    const updated = db.select().from(schema.messages).all().find((m) => m.id === pendingReviewId)!;
    expect(updated.manualFromAccountMappingId).toBe(mappingId);
  });

  it('accepts a literal manualFromAccount and persists it', async () => {
    const { db } = dbModule;
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { manualFromAccount: 'Manually Picked' }),
    } as any);
    expect(res.status).toBe(200);
    const updated = db.select().from(schema.messages).all().find((m) => m.id === pendingReviewId)!;
    expect(updated.manualFromAccount).toBe('Manually Picked');
  });

  it('does not touch the manual-override validation path (or fail) when the edit has no manual fields at all', async () => {
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { extractedAmount: '10.00' }),
    } as any);
    expect(res.status).toBe(200);
  });

  it('rejects a manualFromAccountMappingId that is not an integer', async () => {
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { manualFromAccountMappingId: 'not-a-number' }),
    } as any);
    expect(res.status).toBe(400);
  });
});

describe('POST /api/messages/[id]/edit-posted — manual override validation', () => {
  it('rejects manualToAccount and manualToAccountMappingId set together', async () => {
    const res = await editPostedRoute.POST({
      params: { id: String(approvedId) },
      request: jsonRequest('http://localhost', { manualToAccount: 'Groceries', manualToAccountMappingId: mappingId }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('404s when manualToAccountMappingId does not exist', async () => {
    const res = await editPostedRoute.POST({
      params: { id: String(approvedId) },
      request: jsonRequest('http://localhost', { manualToAccountMappingId: 999 }),
    } as any);
    expect(res.status).toBe(404);
  });

  it('400s when manualToAccountMappingId belongs to a different bank than the message', async () => {
    const res = await editPostedRoute.POST({
      params: { id: String(approvedId) },
      request: jsonRequest('http://localhost', { manualToAccountMappingId: otherBankMappingId }),
    } as any);
    expect(res.status).toBe(400);
  });
});

// customNote (settable pre-post via edit.ts and post-post via edit-posted.ts) —
// uses the same generic STRING_EDITABLE_KEYS string-or-null validation as
// every other field in that array, no route-specific logic to test beyond
// the array entry itself.
describe('POST /api/messages/[id]/edit — customNote', () => {
  it('accepts a customNote string and persists it', async () => {
    const { db } = dbModule;
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { customNote: 'split with roommate' }),
    } as any);
    expect(res.status).toBe(200);
    const updated = db.select().from(schema.messages).all().find((m) => m.id === pendingReviewId)!;
    expect(updated.customNote).toBe('split with roommate');
  });

  it('accepts an explicit null to clear customNote', async () => {
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { customNote: null }),
    } as any);
    expect(res.status).toBe(200);
  });

  it('rejects a non-string, non-null customNote', async () => {
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { customNote: 42 }),
    } as any);
    expect(res.status).toBe(400);
  });
});

describe('POST /api/messages/[id]/edit-posted — customNote validation (route-level, no Firefly push)', () => {
  it('rejects a non-string, non-null customNote', async () => {
    const res = await editPostedRoute.POST({
      params: { id: String(approvedId) },
      request: jsonRequest('http://localhost', { customNote: 42 }),
    } as any);
    expect(res.status).toBe(400);
  });
});

// HDD-TODO #160
describe('POST /api/messages/[id]/edit — category/tags', () => {
  it('accepts a category string and persists it', async () => {
    const { db } = dbModule;
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { category: 'Groceries' }),
    } as any);
    expect(res.status).toBe(200);
    const updated = db.select().from(schema.messages).all().find((m) => m.id === pendingReviewId)!;
    expect(updated.category).toBe('Groceries');
  });

  it('rejects a non-string, non-null category', async () => {
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { category: 42 }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('accepts a tags array and persists it as JSON text', async () => {
    const { db } = dbModule;
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { tags: ['expensive', 'reimbursable'] }),
    } as any);
    expect(res.status).toBe(200);
    const updated = db.select().from(schema.messages).all().find((m) => m.id === pendingReviewId)!;
    expect(updated.tags).toBe(JSON.stringify(['expensive', 'reimbursable']));
  });

  it('stores an explicit null for an empty tags array, not "[]"', async () => {
    const { db } = dbModule;
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { tags: [] }),
    } as any);
    expect(res.status).toBe(200);
    const updated = db.select().from(schema.messages).all().find((m) => m.id === pendingReviewId)!;
    expect(updated.tags).toBeNull();
  });

  it('accepts an explicit null to clear tags', async () => {
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { tags: null }),
    } as any);
    expect(res.status).toBe(200);
  });

  it('rejects a non-array, non-null tags value', async () => {
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { tags: 'not-an-array' }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('rejects a tags array containing a non-string element', async () => {
    const res = await editRoute.POST({
      params: { id: String(pendingReviewId) },
      request: jsonRequest('http://localhost', { tags: ['fine', 42] }),
    } as any);
    expect(res.status).toBe(400);
  });
});

// HDD-TODO #160 — same validation logic as edit.ts, checked at the route
// level (no Firefly push involved — these all 400 before reaching
// editPostedMessage).
describe('POST /api/messages/[id]/edit-posted — category/tags validation (route-level, no Firefly push)', () => {
  it('rejects a non-string, non-null category', async () => {
    const res = await editPostedRoute.POST({
      params: { id: String(approvedId) },
      request: jsonRequest('http://localhost', { category: 42 }),
    } as any);
    expect(res.status).toBe(400);
  });

  it('rejects a non-array, non-null tags value', async () => {
    const res = await editPostedRoute.POST({
      params: { id: String(approvedId) },
      request: jsonRequest('http://localhost', { tags: 'not-an-array' }),
    } as any);
    expect(res.status).toBe(400);
  });
});
