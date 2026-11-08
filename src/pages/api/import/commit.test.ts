// HDD-TODO #105/#106 — route-level tests for bulk-import commit. Same
// isolated-temp-DB approach as card-accounts.test.ts/edit-manual-override.test.ts
// (see those files' own header comments for why an Astro route needs this
// instead of the injectable-db pattern actions.ts's own tests use).
//
// #105 — the commit loop must re-check duplicate status live against each
// row's own dedupKey, authoritatively overriding the previewDuplicate flag
// frozen at staging time (two overlapping bulk-import batches staged before
// either commits can both show previewDuplicate:false for the same
// underlying SMS).
// #106 — every other status-transition path that lands a message in
// auto_approved/pending_review runs the per-message enrichment step
// afterward; import/commit.ts was the one path that skipped it. #106's
// original subject (resolveBaseAmount) was removed with
// track_available_balance in #167, so the enrichment step these tests now
// assert on is the auto-tag-rules work's applyAutoTagRules — same branch, same ordering,
// same transaction scope.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const applyAutoTagRulesMock = vi.fn();
vi.mock('../../../lib/auto-tag.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/auto-tag.js')>();
  return { ...actual, applyAutoTagRules: applyAutoTagRulesMock };
});

let dbModule: typeof import('../../../db/index.js');
let schema: typeof import('../../../db/schema.js');
let commitRoute: typeof import('./commit.js');
let scratchDir: string;
let typeId: number;

function jsonRequest(body: unknown): Request {
  return new Request('http://localhost', { method: 'POST', body: JSON.stringify(body) });
}

beforeAll(async () => {
  scratchDir = mkdtempSync(join(tmpdir(), 'ashkeeper-import-commit-test-'));
  process.env.DATABASE_PATH = join(scratchDir, 'test.sqlite');
  dbModule = await import('../../../db/index.js');
  schema = await import('../../../db/schema.js');
  commitRoute = await import('./commit.js');
});

afterAll(() => {
  rmSync(scratchDir, { recursive: true, force: true });
});

beforeEach(() => {
  applyAutoTagRulesMock.mockReset(); // also clears any throwing mockImplementation from a prior test
  const { db } = dbModule;
  const { messages, messageTypes, banks } = schema;
  db.delete(messages).run();
  db.delete(messageTypes).run();
  db.delete(banks).run();
  db.insert(banks).values({
    slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'ExampleBank', createdAt: Date.now(),
  }).run();
  const [type] = db.insert(messageTypes).values({
    bankSlug: 'example-bank', name: 'Card purchase', pattern: 'x', fieldMap: '{}',
    cardResolvesSide: 'none' as const, direction: 'withdrawal' as const,
    autoApprove: false,
    sampleSms: 'x', createdAt: Date.now(), updatedAt: Date.now(),
  }).returning().all();
  typeId = type.id;
});

function insertStagedMessage(overrides: Partial<typeof schema.messages.$inferInsert> = {}) {
  const { db } = dbModule;
  const { messages } = schema;
  const [row] = db.insert(messages).values({
    bankSlug: 'example-bank', smsTs: '2031-01-01T00:00:00+03:00', receivedAt: Date.now(),
    smsBody: 'x', source: 'bulk_import', status: 'staged',
    dedupKey: `k-${Math.random()}`,
    previewDuplicate: false, previewIgnore: false, typeId,
    extractedAmount: '10.000', extractedCurrency: 'JOD',
    createdAt: Date.now(),
    ...overrides,
  }).returning().all();
  return row.id;
}

function insertLiveMessage(dedupKey: string) {
  const { db } = dbModule;
  const { messages } = schema;
  const [row] = db.insert(messages).values({
    bankSlug: 'example-bank', smsTs: '2031-01-01T00:00:00+03:00', receivedAt: Date.now(),
    smsBody: 'x', source: 'bulk_import', status: 'pending_review',
    dedupKey, typeId,
    createdAt: Date.now(),
  }).returning().all();
  return row.id;
}

describe('POST /api/import/commit', () => {
  // HDD-TODO #105
  it('commits a staged row with previewDuplicate:false to duplicate when a live row with the same dedupKey exists (overlapping-batch scenario)', async () => {
    const { db } = dbModule;
    const { messages } = schema;
    const sharedKey = 'shared-dedup-key';
    insertLiveMessage(sharedKey); // simulates the other overlapping batch already committed
    const stagedId = insertStagedMessage({ dedupKey: sharedKey, previewDuplicate: false });

    const res = await commitRoute.POST({ request: jsonRequest({ ids: [stagedId] }) } as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.byOutcome.duplicate).toBe(1);

    const updated = db.select().from(messages).all().find((m) => m.id === stagedId)!;
    expect(updated.status).toBe('duplicate');
  });

  it('commits a staged row with previewDuplicate:false normally when no live row shares its dedupKey', async () => {
    const { db } = dbModule;
    const { messages } = schema;
    const stagedId = insertStagedMessage({ previewDuplicate: false });

    const res = await commitRoute.POST({ request: jsonRequest({ ids: [stagedId] }) } as any);
    expect(res.status).toBe(200);

    const updated = db.select().from(messages).all().find((m) => m.id === stagedId)!;
    expect(updated.status).toBe('pending_review');
  });

  // HDD-TODO #106. Asserts only the messageId arg, not the db object
  // identity — since the follow-up transaction fix below, the
  // enrichment step is called with the per-row db.transaction()'s own
  // `tx`, not the outer `dbModule.db` reference, so a strict deep-equal on
  // the second arg would both be wrong (different object) and, on
  // mismatch, dump the entire drizzle schema object into the failure
  // diff (rich types have serialize easy) — a genuine hang risk observed
  // when this was tried in an earlier round.
  it('calls the enrichment step for a row committed to pending_review', async () => {
    const stagedId = insertStagedMessage();
    await commitRoute.POST({ request: jsonRequest({ ids: [stagedId] }) } as any);
    expect(applyAutoTagRulesMock).toHaveBeenCalledTimes(1);
    expect(applyAutoTagRulesMock.mock.calls[0][0]).toBe(stagedId);
  });

  it('calls the enrichment step for a row committed to auto_approved', async () => {
    const { db } = dbModule;
    const { messageTypes } = schema;
    db.update(messageTypes).set({ autoApprove: true }).run();
    const stagedId = insertStagedMessage();

    await commitRoute.POST({ request: jsonRequest({ ids: [stagedId] }) } as any);
    expect(applyAutoTagRulesMock).toHaveBeenCalledTimes(1);
    expect(applyAutoTagRulesMock.mock.calls[0][0]).toBe(stagedId);
  });

  it('does not call the enrichment step for a row committed to duplicate', async () => {
    const sharedKey = 'shared-dedup-key-2';
    insertLiveMessage(sharedKey);
    const stagedId = insertStagedMessage({ dedupKey: sharedKey });

    await commitRoute.POST({ request: jsonRequest({ ids: [stagedId] }) } as any);
    expect(applyAutoTagRulesMock).not.toHaveBeenCalled();
  });

  it('does not call the enrichment step for a row committed to ignored', async () => {
    const stagedId = insertStagedMessage({ previewIgnore: true });
    await commitRoute.POST({ request: jsonRequest({ ids: [stagedId] }) } as any);
    expect(applyAutoTagRulesMock).not.toHaveBeenCalled();
  });

  it('does not call the enrichment step for a row committed to pending_triage', async () => {
    const stagedId = insertStagedMessage({ typeId: null });
    await commitRoute.POST({ request: jsonRequest({ ids: [stagedId] }) } as any);
    expect(applyAutoTagRulesMock).not.toHaveBeenCalled();
  });

  // Code-review finding #2 — a thrown error partway through the
  // per-row loop must not 500 the whole request or block already-processed
  // rows from committing; it must be isolated to the one failing row and
  // reported back, not silently swallowed either.
  //
  // Tightened per the follow-up review — the per-row work is
  // now a real db.transaction(), not a bare try/catch around two separate
  // statements. This asserts the actual atomicity: a thrown error must roll
  // the row's status update back too, not just skip broadcasting/counting
  // it while leaving the status already changed in the DB (which would
  // make `failed`'s claim of "not committed" false, and would make the row
  // unretriable through this same endpoint since it'd no longer be
  // `staged`).
  it('isolates a per-row failure (from the enrichment step) — other rows in the same batch still commit, and the request does not 500', async () => {
    const { db } = dbModule;
    const { messages } = schema;
    const goodId = insertStagedMessage();
    const badId = insertStagedMessage();

    applyAutoTagRulesMock.mockImplementation((id: number) => {
      if (id === badId) throw new Error('boom');
    });

    const res = await commitRoute.POST({ request: jsonRequest({ ids: [goodId, badId] }) } as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.committed).toBe(1);
    expect(body.failed).toEqual([{ id: badId, error: 'boom' }]);
    expect(body.byOutcome.pending_review).toBe(1);

    const goodRow = db.select().from(messages).all().find((m) => m.id === goodId)!;
    expect(goodRow.status).toBe('pending_review');

    // The load-bearing assertion for this fix: badId's status update ran
    // inside the same transaction as the enrichment call that threw,
    // so it must have rolled back to 'staged' — not be left at whatever
    // newStatus was about to be set to.
    const badRow = db.select().from(messages).all().find((m) => m.id === badId)!;
    expect(badRow.status).toBe('staged');
  });

  // Follow-up review — a failing row must still be retriable
  // through the same endpoint on a second attempt (only possible if the
  // rollback actually restored 'staged', since the initial staged-rows
  // query filters on that status).
  it('a row that failed and rolled back to staged can be retried and committed on a second call', async () => {
    const { db } = dbModule;
    const { messages } = schema;
    const badId = insertStagedMessage();

    applyAutoTagRulesMock.mockImplementationOnce(() => { throw new Error('boom'); });
    const first = await commitRoute.POST({ request: jsonRequest({ ids: [badId] }) } as any);
    const firstBody = await first.json();
    expect(firstBody.failed).toEqual([{ id: badId, error: 'boom' }]);
    expect(db.select().from(messages).all().find((m) => m.id === badId)!.status).toBe('staged');

    // Second attempt — no throw this time — must actually pick the row up
    // (it wouldn't if the first attempt had left it non-'staged').
    const second = await commitRoute.POST({ request: jsonRequest({ ids: [badId] }) } as any);
    const secondBody = await second.json();
    expect(secondBody.committed).toBe(1);
    expect(secondBody.failed).toEqual([]);
    expect(db.select().from(messages).all().find((m) => m.id === badId)!.status).toBe('pending_review');
  });

  // Code-review finding #5 — the live-duplicate check is now
  // one batched query per commit, not one per row. Not directly observable
  // via a query-count assertion at this layer, but this exercises the
  // batched path with a mix of duplicate and non-duplicate rows in the same
  // commit to confirm the Set-membership check still resolves each row
  // correctly (not, say, accidentally matching every row once any duplicate
  // key is present in the batch).
  it('resolves duplicate/non-duplicate status independently per row within the same batched commit', async () => {
    const { db } = dbModule;
    const { messages } = schema;
    const sharedKey = 'shared-dedup-key-3';
    insertLiveMessage(sharedKey);
    const dupId = insertStagedMessage({ dedupKey: sharedKey });
    const cleanId = insertStagedMessage();

    const res = await commitRoute.POST({ request: jsonRequest({ ids: [dupId, cleanId] }) } as any);
    expect(res.status).toBe(200);

    const rows = db.select().from(messages).all();
    expect(rows.find((m) => m.id === dupId)!.status).toBe('duplicate');
    expect(rows.find((m) => m.id === cleanId)!.status).toBe('pending_review');
  });
});
