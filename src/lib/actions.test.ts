import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import * as schema from '../db/schema.js';
import { addAlias, setAutoApprove } from './test-rules.js';
import { SplitError } from './splits.js';
import { banks, messageTypes, messages, settings, ignoreRules, cardAccounts } from '../db/schema.js';
import {
  approveMessage, rejectMessage, setBaseAmount, bulkApproveMessages, autoPostMessage, retryFailedPosts,
  unignoreMessage, rematchMessage, reevaluatePendingTriage, rematchTriageMessage, retriageMessage, deleteBank, renameBank,
  editMessage, editPostedMessage, deletePostedMessage, sendPostedMessageToReview, diagnoseMessageMatch,
  MessageNotFoundError, MessageNotReviewableError, FireflyNotConfiguredError, MissingBaseAmountError,
  MessageNotIgnoredError, BankNotFoundError, BankHasMessagesError, MessageNotTriageableError,
  MessageNotPostedError, MessageTypeNotFoundError,
} from './actions.js';

const migrationsFolder = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../db/migrations',
);

function makeTestDb() {
  const sqlite = new Database(':memory:');
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder });
  return db;
}

const TS = '2031-06-06T10:32:00+03:00';
const PURCHASE_SMS = 'A Trx using Card XXXX1234 for JOD 42.500 at SUPERMART';

function seedDb(db: ReturnType<typeof makeTestDb>) {
  const now = Date.now();
  db.insert(banks).values({
    slug: 'example-bank', displayName: 'Example Bank',
    senderMatch: 'ExampleBank', createdAt: now,
  }).run();
  db.insert(messageTypes).values({
    bankSlug: 'example-bank', name: 'Card purchase',
    pattern: String.raw`A Trx using Card XXXX(?<card>\d{4}) for (?<currency>[A-Z]{3}) (?<amount>[\d.,]+) at (?<merchant>.+)`,
    fieldMap: JSON.stringify({ card: 'card', currency: 'currency', amount: 'amount', merchant: null }),
    fromAccount: 'Main Card', toAccount: null,
    cardResolvesSide: 'none', direction: 'withdrawal',
    autoApprove: false,
    sampleSms: PURCHASE_SMS, createdAt: now, updatedAt: now,
  }).run();
  db.insert(settings).values({
    id: 1, fireflyUrl: 'http://firefly.lan',
    fireflyToken: 'test-token', updatedAt: now,
  }).run();
  return db;
}

function insertPendingMessage(db: ReturnType<typeof makeTestDb>, typeId: number) {
  const now = Date.now();
  const [row] = db.insert(messages).values({
    bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
    smsBody: PURCHASE_SMS, source: 'webhook',
    dedupKey: `test-key-${Math.random()}`,
    status: 'pending_review', typeId,
    extractedAmount: '42.500', extractedCurrency: 'JOD', extractedCard: '1234',
    createdAt: now,
  }).returning({ id: messages.id }).all();
  return row.id;
}

describe('approveMessage', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
    // Mock fetch globally for all tests in this suite
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('throws MessageNotFoundError for unknown id', async () => {
    await expect(approveMessage(999, { db })).rejects.toThrow(MessageNotFoundError);
  });

  it('throws FireflyNotConfiguredError when settings missing', async () => {
    // Override settings to empty
    db.update(settings).set({ fireflyUrl: '', fireflyToken: '' }).run();
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    await expect(approveMessage(id, { db })).rejects.toThrow(FireflyNotConfiguredError);
  });

  it('sets status to approved on Firefly success', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-txn-42' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    await approveMessage(id, { db });

    const msg = db.select().from(messages).get()!;
    expect(msg.status).toBe('approved');
    expect(msg.fireflyTransactionId).toBe('ff-txn-42');
  });

  it('sets status to post_failed on Firefly error', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: false,
      status: 422,
      statusText: 'Unprocessable Entity',
      text: async () => 'validation error',
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    await expect(approveMessage(id, { db })).rejects.toThrow();

    const msg = db.select().from(messages).get()!;
    expect(msg.status).toBe('post_failed');
    expect(msg.fireflyPostError).toContain('422');
  });

  it('throws MissingBaseAmountError for a foreign-currency row with no resolved base amount', async () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: 'A Trx using Card XXXX1234 for USD 30.000 at AMAZON', source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_review', typeId: typeRow.id,
      extractedAmount: '30.000', extractedCurrency: 'USD', extractedCard: '1234',
      createdAt: now,
    }).returning({ id: messages.id }).all();

    await expect(approveMessage(row.id, { db })).rejects.toThrow(MissingBaseAmountError);
    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg.status).toBe('pending_review');
  });

  it('HDD-TODO #98 — does not throw MissingBaseAmountError for an Arabic currency name that normalizes to the base currency', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-txn-arabic-jod' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: 'A Trx using Card XXXX1234 for دينار أردني 30.000 at AMAZON', source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_review', typeId: typeRow.id,
      // Base currency defaults to JOD; "دينار أردني" (Arabic for Jordanian
      // Dinar) normalizes to JOD too — raw-string comparison would wrongly
      // treat this as foreign and demand a computed_base_amount that will
      // never come (no FX to resolve for a same-currency transaction).
      extractedAmount: '30.000', extractedCurrency: 'دينار أردني', extractedCard: '1234',
      createdAt: now,
    }).returning({ id: messages.id }).all();

    await approveMessage(row.id, { db });
    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg.status).toBe('approved');
  });

  it('posts using computed_base_amount when a foreign-currency row has one resolved', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-txn-fx' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: 'A Trx using Card XXXX1234 for USD 30.000 at AMAZON', source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_review', typeId: typeRow.id,
      extractedAmount: '30.000', extractedCurrency: 'USD', extractedCard: '1234',
      computedBaseAmount: '42.500',
      createdAt: now,
    }).returning({ id: messages.id }).all();

    await approveMessage(row.id, { db });
    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg.status).toBe('approved');
  });

  it('item 9.8 — uses extractedToAccount as destination_name when the type has no static toAccount', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-txn-merchant' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!; // seedDb's type has toAccount: null
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: 'A Trx using Card XXXX1234 for JOD 18.900 at SKLEP SPOZYWCZY', source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_review', typeId: typeRow.id,
      extractedAmount: '18.900', extractedCurrency: 'JOD', extractedCard: '1234',
      extractedToAccount: 'SKLEP SPOZYWCZY',
      createdAt: now,
    }).returning({ id: messages.id }).all();

    await approveMessage(row.id, { db });

    const [, options] = mockFetch.mock.calls.find(([, o]) => (o as RequestInit | undefined)?.body)!; // #262: a GET of the accounts list may come first
    const sentPayload = JSON.parse((options as RequestInit).body as string);
    expect(sentPayload.transactions[0].destination_name).toBe('SKLEP SPOZYWCZY');
  });

  it('HDD-TODO #117 — buildFireflyPayloadForMessage resolves a card mapping through a chain (mapping A -> mapping B) to B\'s accountName', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-txn-chain' } }),
    } as Response);

    const [target] = db.insert(cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'target-only', accountName: 'Main Card Chained', createdAt: Date.now(),
    }).returning().all();
    db.insert(cardAccounts).values({
      bankSlug: 'example-bank', kind: 'card', identifier: '1234', targetMappingId: target.id, createdAt: Date.now(),
    }).run();
    db.update(messageTypes).set({ cardResolvesSide: 'source' }).run();

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    await approveMessage(id, { db });

    const [, options] = mockFetch.mock.calls.find(([, o]) => (o as RequestInit | undefined)?.body)!; // #262: a GET of the accounts list may come first
    const sentPayload = JSON.parse((options as RequestInit).body as string);
    expect(sentPayload.transactions[0].source_name).toBe('Main Card Chained');
  });

  it('HDD-TODO #117 — a chain past MAX_MAPPING_CHAIN_DEPTH fails loud: post_failed, not silently posted under the type\'s static fromAccount', async () => {
    // A card_accounts row referencing a nonexistent target is not
    // constructible at all (FK-enforced, and the mandatory delete-block on
    // DELETE /api/card-accounts prevents removing a still-referenced row) —
    // the only way to exercise resolveMappingChain's "gives up" branch
    // end-to-end is a valid-but-too-long chain. Build 11 real, FK-valid
    // rows (inserted tail-first so each target already exists), then wire
    // the '1234' card mapping at the head — 12 hops total from the card
    // mapping itself exceeds MAX_MAPPING_CHAIN_DEPTH (10).
    let nextTarget: number | null = null;
    for (let i = 11; i >= 1; i--) {
      const [row] = db.insert(cardAccounts).values({
        bankSlug: 'example-bank', kind: 'account', identifier: `chain-${i}`,
        accountName: nextTarget === null ? 'Unreachable Deep Final' : null,
        targetMappingId: nextTarget,
        createdAt: Date.now(),
      }).returning().all();
      nextTarget = row.id;
    }
    db.insert(cardAccounts).values({
      bankSlug: 'example-bank', kind: 'card', identifier: '1234', targetMappingId: nextTarget, createdAt: Date.now(),
    }).run();
    db.update(messageTypes).set({ cardResolvesSide: 'source' }).run(); // static fromAccount is 'Main Card' (seedDb)

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);

    // A null source_name is an invalid Firefly payload — the mocked fetch
    // below rejects it as Firefly itself would (422), rather than
    // silently succeeding with the wrong account.
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: false, status: 422, statusText: 'Unprocessable Entity',
      text: async () => 'source_name is required',
    } as Response);

    await expect(approveMessage(id, { db })).rejects.toThrow();

    const [, options] = mockFetch.mock.calls.find(([, o]) => (o as RequestInit | undefined)?.body)!; // #262: a GET of the accounts list may come first
    const sentPayload = JSON.parse((options as RequestInit).body as string);
    expect(sentPayload.transactions[0].source_name).toBeUndefined();

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('post_failed');
  });

  it('HDD-TODO #117 — a type\'s static fromAccount resolves through a live mapping reference when no card/account tag applies', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-txn-static-mapping' } }),
    } as Response);

    const [mapping] = db.insert(cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'static-target', accountName: 'Home Account Via Mapping', createdAt: Date.now(),
    }).returning().all();
    // Clear the static text fromAccount, point the type at the mapping instead.
    db.update(messageTypes).set({ fromAccount: null, fromAccountMappingId: mapping.id }).run();

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    await approveMessage(id, { db });

    const [, options] = mockFetch.mock.calls.find(([, o]) => (o as RequestInit | undefined)?.body)!; // #262: a GET of the accounts list may come first
    const sentPayload = JSON.parse((options as RequestInit).body as string);
    expect(sentPayload.transactions[0].source_name).toBe('Home Account Via Mapping');
  });

  it('retries a post_failed row and promotes it to approved on success — the Review UI renders the same Approve button for both statuses', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-retry-1' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: PURCHASE_SMS, source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'post_failed', typeId: typeRow.id,
      extractedAmount: '42.500', extractedCurrency: 'JOD', extractedCard: '1234',
      fireflyPostError: 'Firefly POST failed (422)',
      createdAt: now,
    }).returning({ id: messages.id }).all();

    await approveMessage(row.id, { db });
    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg.status).toBe('approved');
    expect(msg.fireflyTransactionId).toBe('ff-retry-1');
    expect(msg.fireflyPostError).toBeNull();
  });

  it('includes customNote as tx.notes in the posted Firefly payload', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-note-1' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    db.update(messages).set({ customNote: 'lent to a colleague' }).where(eq(messages.id, id)).run();

    await approveMessage(id, { db });

    const [, options] = mockFetch.mock.calls.find(([, o]) => (o as RequestInit | undefined)?.body)!; // #262: a GET of the accounts list may come first
    const sentPayload = JSON.parse((options as RequestInit).body as string);
    expect(sentPayload.transactions[0].notes).toBe('lent to a colleague');
  });

  // HDD-TODO #160
  it('includes category and tags in the posted Firefly payload', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-category-1' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    db.update(messages).set({
      category: 'Groceries',
      tags: JSON.stringify(['expensive', 'reimbursable']),
    }).where(eq(messages.id, id)).run();

    await approveMessage(id, { db });

    const [, options] = mockFetch.mock.calls.find(([, o]) => (o as RequestInit | undefined)?.body)!; // #262: a GET of the accounts list may come first
    const sentPayload = JSON.parse((options as RequestInit).body as string);
    expect(sentPayload.transactions[0].category_name).toBe('Groceries');
    expect(sentPayload.transactions[0].tags).toEqual(['expensive', 'reimbursable']);
  });
});

describe('setBaseAmount', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
  });

  it('throws MessageNotFoundError for unknown id', () => {
    expect(() => setBaseAmount(999, '42.500', { db })).toThrow(MessageNotFoundError);
  });

  it('stores the value on computed_base_amount and unblocks approve', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: 'A Trx using Card XXXX1234 for USD 30.000 at AMAZON', source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_review', typeId: typeRow.id,
      extractedAmount: '30.000', extractedCurrency: 'USD', extractedCard: '1234',
      createdAt: now,
    }).returning({ id: messages.id }).all();

    setBaseAmount(row.id, '42.500', { db });
    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg.computedBaseAmount).toBe('42.500');
    expect(msg.status).toBe('pending_review');
  });
});

describe('bulkApproveMessages', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends eligible rows and skips rows still missing a base amount', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-txn-bulk' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const sentId = insertPendingMessage(db, typeRow.id); // base currency, no block
    const now = Date.now();
    const [skippedRow] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: 'A Trx using Card XXXX1234 for USD 30.000 at AMAZON', source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_review', typeId: typeRow.id,
      extractedAmount: '30.000', extractedCurrency: 'USD', extractedCard: '1234',
      createdAt: now,
    }).returning({ id: messages.id }).all();

    const result = await bulkApproveMessages({ db });
    expect(result).toEqual({ sent: 1, failed: 0, skipped: 1, skippedNeedsDirection: 0, skippedInProgress: 0 });

    const sent = db.select().from(messages).where(eq(messages.id, sentId)).get()!;
    expect(sent.status).toBe('approved');
    const skipped = db.select().from(messages).where(eq(messages.id, skippedRow.id)).get()!;
    expect(skipped.status).toBe('pending_review');
  });

  it('HDD-TODO #98 — does not skip a row whose currency is an Arabic name that normalizes to the base currency', async () => {
    // Base currency defaults to JOD; "دينار أردني" normalizes to JOD via the
    // migration-seeded currency_overrides row. Before this fix, the raw-string
    // pre-filter compared 'دينار أردني' !== 'JOD' directly (always true) and
    // skipped it, even though assertBaseAmountResolved's own normalized check
    // (used by a single approveMessage call) would have let it through.
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-txn-arabic-currency' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: 'A Trx using Card XXXX1234 for دينار أردني 30.000 at AMAZON', source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_review', typeId: typeRow.id,
      extractedAmount: '30.000', extractedCurrency: 'دينار أردني', extractedCard: '1234',
      createdAt: now,
    }).returning({ id: messages.id }).all();

    const result = await bulkApproveMessages({ db });
    expect(result).toEqual({ sent: 1, failed: 0, skipped: 0, skippedNeedsDirection: 0, skippedInProgress: 0 });
    const sent = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(sent.status).toBe('approved');
  });

  it('counts a Firefly failure without stopping the rest of the batch', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: false, status: 422, statusText: 'Unprocessable Entity',
      text: async () => 'validation error',
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    insertPendingMessage(db, typeRow.id);
    insertPendingMessage(db, typeRow.id);

    const result = await bulkApproveMessages({ db });
    expect(result).toEqual({ sent: 0, failed: 2, skipped: 0, skippedNeedsDirection: 0, skippedInProgress: 0, fireflyStatus: 422 });
  });

  it('item 17 — restricts the batch to the given ids, leaving other eligible rows untouched', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-txn-selected' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const selectedId = insertPendingMessage(db, typeRow.id);
    const notSelectedId = insertPendingMessage(db, typeRow.id);

    const result = await bulkApproveMessages({ db }, [selectedId]);
    expect(result).toEqual({ sent: 1, failed: 0, skipped: 0, skippedNeedsDirection: 0, skippedInProgress: 0 });

    const selected = db.select().from(messages).where(eq(messages.id, selectedId)).get()!;
    expect(selected.status).toBe('approved');
    const notSelected = db.select().from(messages).where(eq(messages.id, notSelectedId)).get()!;
    expect(notSelected.status).toBe('pending_review');
  });
});

describe('retryFailedPosts', () => {
  let db: ReturnType<typeof makeTestDb>;

  function insertFailedMessage(typeId: number) {
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: PURCHASE_SMS, source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'post_failed', typeId,
      extractedAmount: '42.500', extractedCurrency: 'JOD', extractedCard: '1234',
      fireflyPostError: 'previous failure',
      createdAt: now,
    }).returning({ id: messages.id }).all();
    return row.id;
  }

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('promotes a post_failed row to approved once Firefly accepts it', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-txn-retry' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertFailedMessage(typeRow.id);

    const result = await retryFailedPosts({ db });
    expect(result).toEqual({ retried: 1, stillFailed: 0 });

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('approved');
    expect(msg.fireflyTransactionId).toBe('ff-txn-retry');
    expect(msg.fireflyPostError).toBeNull();
  });

  it('leaves a row post_failed and updates the captured error if Firefly still rejects it', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: false, status: 422, statusText: 'Unprocessable Entity',
      text: async () => 'still invalid',
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertFailedMessage(typeRow.id);

    const result = await retryFailedPosts({ db });
    expect(result).toEqual({ retried: 0, stillFailed: 1 });

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('post_failed');
    expect(msg.fireflyPostError).toContain('422');
  });

  it('does not touch rows that are not post_failed', async () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const pendingId = insertPendingMessage(db, typeRow.id);

    const result = await retryFailedPosts({ db });
    expect(result).toEqual({ retried: 0, stillFailed: 0 });

    const msg = db.select().from(messages).where(eq(messages.id, pendingId)).get()!;
    expect(msg.status).toBe('pending_review');
  });
});

describe('rejectMessage', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
  });

  it('throws MessageNotFoundError for unknown id', () => {
    expect(() => rejectMessage(999, { db })).toThrow(MessageNotFoundError);
  });

  it('sets status to rejected', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    rejectMessage(id, { db });
    const msg = db.select().from(messages).get()!;
    expect(msg.status).toBe('rejected');
  });

  it('throws MessageNotReviewableError if already rejected', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    rejectMessage(id, { db });
    expect(() => rejectMessage(id, { db })).toThrow(MessageNotReviewableError);
  });

  it('accepts post_failed — the Review UI renders the same Reject button for it', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: PURCHASE_SMS, source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'post_failed', typeId: typeRow.id,
      extractedAmount: '42.500', extractedCurrency: 'JOD', extractedCard: '1234',
      fireflyPostError: 'previous failure',
      createdAt: now,
    }).returning({ id: messages.id }).all();
    rejectMessage(row.id, { db });
    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg.status).toBe('rejected');
  });
});

describe('deleteBank', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
  });

  it('throws BankNotFoundError for unknown slug', () => {
    expect(() => deleteBank('no-such-bank', { db })).toThrow(BankNotFoundError);
  });

  it('throws BankHasMessagesError and does not delete anything when messages reference the bank', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    insertPendingMessage(db, typeRow.id);

    expect(() => deleteBank('example-bank', { db })).toThrow(BankHasMessagesError);

    // Nothing was touched — bank, type, and message all still exist.
    expect(db.select().from(banks).where(eq(banks.slug, 'example-bank')).get()).toBeDefined();
    expect(db.select().from(messageTypes).where(eq(messageTypes.bankSlug, 'example-bank')).all()).toHaveLength(1);
    expect(db.select().from(messages).all()).toHaveLength(1);
  });

  it('deletes the bank and cascades message types / card accounts / ignore rules when no messages reference it', () => {
    const now = Date.now();
    db.insert(cardAccounts).values({
      bankSlug: 'example-bank', kind: 'card', identifier: '1234',
      accountName: 'Main Card', createdAt: now,
    }).run();
    db.insert(ignoreRules).values({
      bankSlug: 'example-bank', pattern: 'OTP', createdAt: now,
    }).run();

    deleteBank('example-bank', { db });

    expect(db.select().from(banks).where(eq(banks.slug, 'example-bank')).get()).toBeUndefined();
    expect(db.select().from(messageTypes).where(eq(messageTypes.bankSlug, 'example-bank')).all()).toHaveLength(0);
    expect(db.select().from(cardAccounts).where(eq(cardAccounts.bankSlug, 'example-bank')).all()).toHaveLength(0);
    expect(db.select().from(ignoreRules).where(eq(ignoreRules.bankSlug, 'example-bank')).all()).toHaveLength(0);
  });
});

describe('renameBank', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
  });

  it('throws BankNotFoundError for unknown slug', () => {
    expect(() => renameBank('no-such-bank', 'New Name', { db })).toThrow(BankNotFoundError);
  });

  it('updates displayName and leaves slug and other rows untouched', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const updated = renameBank('example-bank', 'Example Bank (Jordan)', { db });

    expect(updated.slug).toBe('example-bank');
    expect(updated.displayName).toBe('Example Bank (Jordan)');
    expect(db.select().from(banks).where(eq(banks.slug, 'example-bank')).get()?.displayName).toBe('Example Bank (Jordan)');
    // message type still belongs to the same (unchanged) slug
    expect(db.select().from(messageTypes).where(eq(messageTypes.id, typeRow.id)).get()?.bankSlug).toBe('example-bank');
  });
});

describe('unignoreMessage', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
  });

  it('throws MessageNotFoundError for unknown id', () => {
    expect(() => unignoreMessage(999, { db })).toThrow(MessageNotFoundError);
  });

  it('routes an ignored message back to pending_triage', () => {
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: 'Get a personal loan offer at 6%', source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'ignored', createdAt: now,
    }).returning({ id: messages.id }).all();

    unignoreMessage(row.id, { db });
    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg.status).toBe('pending_triage');
  });

  it('throws MessageNotIgnoredError for a message that is not ignored', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    expect(() => unignoreMessage(id, { db })).toThrow(MessageNotIgnoredError);
  });
});

describe('rematchMessage', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
  });

  it('throws MessageNotFoundError for unknown id', () => {
    expect(() => rematchMessage(999, { db })).toThrow(MessageNotFoundError);
  });

  it('reports no change when the current type is still the best match', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    const result = rematchMessage(id, { db });
    expect(result).toEqual({ changed: false, newTypeId: typeRow.id });
  });

  it('item #2 — preserves a manually-entered base amount when a rematch does not change amount/currency', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    // Simulate a manual base-amount entry via Review's Popover.
    db.update(messages)
      .set({ computedBaseAmount: '15.750' })
      .where(eq(messages.id, id))
      .run();

    const result = rematchMessage(id, { db });
    expect(result).toEqual({ changed: false, newTypeId: typeRow.id });

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    // Same type re-matched, same SMS body → amount/currency unchanged, so
    // the manual override must survive rather than being unconditionally nulled.
    expect(msg.extractedAmount).toBe('42.500');
    expect(msg.extractedCurrency).toBe('JOD');
    expect(msg.computedBaseAmount).toBe('15.750');
  });

  it('item #2 — clears a stale base amount when a rematch actually changes amount/currency', () => {
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: 'Special promo purchase for JOD 5.000', source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_review', typeId: null,
      extractedAmount: '99.000', extractedCurrency: 'USD',
      computedBaseAmount: '33.000',
      createdAt: now,
    }).returning({ id: messages.id }).all();

    db.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'Special promo',
      pattern: String.raw`Special promo purchase for (?<currency>[A-Z]{3}) (?<amount>[\d.,]+)`,
      fieldMap: JSON.stringify({ currency: 'currency', amount: 'amount' }),
      fromAccount: null, toAccount: null, cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: false,
      sampleSms: 'Special promo purchase for JOD 5.000', createdAt: now, updatedAt: now,
    }).run();

    rematchMessage(row.id, { db });

    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg.extractedAmount).toBe('5.000');
    expect(msg.extractedCurrency).toBe('JOD');
    expect(msg.computedBaseAmount).toBeNull();
  });

  it('backfills date/time from the message\'s own smsTs — the seeded type has no Date/Time tag', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    rematchMessage(id, { db });

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    // TS = '2031-06-06T10:32:00+03:00', sliced directly (no UTC round-trip).
    expect(msg.extractedDate).toBe('2031-06-06');
    expect(msg.extractedTime).toBe('10:32');
  });

  it('item 10 — updates typeId and extracted fields when a newly-created type is a better match', () => {
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: 'Special promo purchase for JOD 5.000', source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_review', typeId: null,
      createdAt: now,
    }).returning({ id: messages.id }).all();

    const [newType] = db.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'Special promo',
      pattern: String.raw`Special promo purchase for (?<currency>[A-Z]{3}) (?<amount>[\d.,]+)`,
      fieldMap: JSON.stringify({ currency: 'currency', amount: 'amount' }),
      fromAccount: null, toAccount: null, cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: false,
      sampleSms: 'Special promo purchase for JOD 5.000', createdAt: now, updatedAt: now,
    }).returning({ id: messageTypes.id }).all();

    const result = rematchMessage(row.id, { db });
    expect(result).toEqual({ changed: true, newTypeId: newType.id });

    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg.typeId).toBe(newType.id);
    expect(msg.extractedAmount).toBe('5.000');
    expect(msg.extractedCurrency).toBe('JOD');
    expect(msg.status).toBe('pending_review');
  });

  it('never auto-posts even when the newly-matched type has auto_approve on', async () => {
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: 'Auto promo purchase for JOD 5.000', source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_review', typeId: null,
      createdAt: now,
    }).returning({ id: messages.id }).all();

    db.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'Auto promo',
      pattern: String.raw`Auto promo purchase for (?<currency>[A-Z]{3}) (?<amount>[\d.,]+)`,
      fieldMap: JSON.stringify({ currency: 'currency', amount: 'amount' }),
      fromAccount: 'Main Card', toAccount: null, cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: true,
      sampleSms: 'Auto promo purchase for JOD 5.000', createdAt: now, updatedAt: now,
    }).run();

    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const result = rematchMessage(row.id, { db });
    expect(result.changed).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg.status).toBe('pending_review');

    vi.unstubAllGlobals();
  });

  it('moves to ignored when the message now matches a newly-added ignore rule', () => {
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: 'Promotional offer text', source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_review', typeId: null,
      createdAt: now,
    }).returning({ id: messages.id }).all();

    db.insert(ignoreRules).values({
      bankSlug: 'example-bank', pattern: 'Promotional offer',
      note: null, createdAt: now,
    }).run();

    const result = rematchMessage(row.id, { db });
    expect(result).toEqual({ changed: true, newTypeId: null });

    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg.status).toBe('ignored');
  });

  it('leaves the row as-is when no type matches anymore', () => {
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: 'Completely unmatched text', source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_review', typeId: null,
      createdAt: now,
    }).returning({ id: messages.id }).all();

    const result = rematchMessage(row.id, { db });
    expect(result).toEqual({ changed: false, newTypeId: null });

    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg.status).toBe('pending_review');
  });
});

describe('diagnoseMessageMatch', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
  });

  it('throws MessageNotFoundError for unknown message id', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    expect(() => diagnoseMessageMatch(999, typeRow.id, { db })).toThrow(MessageNotFoundError);
  });

  it('throws MessageTypeNotFoundError for unknown type id', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    expect(() => diagnoseMessageMatch(id, 999, { db })).toThrow(MessageTypeNotFoundError);
  });

  it('throws MessageTypeNotFoundError when the type belongs to a different bank than the message (defense in depth)', () => {
    const now = Date.now();
    db.insert(banks).values({
      slug: 'other-bank', displayName: 'Other Bank',
      senderMatch: 'OtherBank', createdAt: now,
    }).run();
    const [otherType] = db.insert(messageTypes).values({
      bankSlug: 'other-bank', name: 'Other bank type',
      pattern: String.raw`Some pattern (?<amount>[\d.,]+)`,
      fieldMap: JSON.stringify({ amount: 'amount' }),
      fromAccount: null, toAccount: null, cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: false,
      sampleSms: 'Some pattern 5.000', createdAt: now, updatedAt: now,
    }).returning({ id: messageTypes.id }).all();

    const typeRow = db.select().from(messageTypes).where(eq(messageTypes.bankSlug, 'example-bank')).get()!;
    const id = insertPendingMessage(db, typeRow.id);

    expect(() => diagnoseMessageMatch(id, otherType.id, { db })).toThrow(MessageTypeNotFoundError);
  });

  it('returns matched: true with groups and extracted fields when the pattern matches', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);

    const result = diagnoseMessageMatch(id, typeRow.id, { db });
    expect(result.matched).toBe(true);
    expect(result.failure).toBeUndefined();
    expect(result.groups).toEqual({
      card: '1234', currency: 'JOD', amount: '42.500', merchant: 'SUPERMART',
    });
    // field_map maps merchant to null, so it's dropped from extracted.
    expect(result.extracted).toEqual({ card: '1234', currency: 'JOD', amount: '42.500' });
  });

  it('returns matched: false with a failure diagnosis when the pattern does not match', () => {
    const now = Date.now();
    const typeRow = db.select().from(messageTypes).get()!;
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: 'Completely unrelated text with no card purchase pattern',
      source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_triage', typeId: null,
      createdAt: now,
    }).returning({ id: messages.id }).all();

    const result = diagnoseMessageMatch(row.id, typeRow.id, { db });
    expect(result.matched).toBe(false);
    expect(result.groups).toBeUndefined();
    expect(result.extracted).toBeUndefined();
    expect(result.failure).toBeDefined();
    expect(result.failure?.segmentIndex).toBe(0);
    expect(result.failure?.segmentKind).toBe('literal');
  });
});

describe('autoPostMessage', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function insertAutoApprovedMessage(overrides: Partial<typeof messages.$inferInsert> = {}) {
    const typeRow = db.select().from(messageTypes).get()!;
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: PURCHASE_SMS, source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'auto_approved', typeId: typeRow.id,
      extractedAmount: '42.500', extractedCurrency: 'JOD', extractedCard: '1234',
      createdAt: now,
      ...overrides,
    }).returning({ id: messages.id }).all();
    return row.id;
  }

  it('stays auto_approved (not approved) and captures the transaction id on success', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ data: { id: 'ff-auto-42' } }),
    } as Response);

    const id = insertAutoApprovedMessage();
    await autoPostMessage(id, { db });

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('auto_approved');
    expect(msg.fireflyTransactionId).toBe('ff-auto-42');
    expect(msg.fireflyResponseStatus).toBe(200);
  });

  it('moves to post_failed on Firefly error without throwing', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: false, status: 422, statusText: 'Unprocessable Entity',
      text: async () => 'validation error',
    } as Response);

    const id = insertAutoApprovedMessage();
    await expect(autoPostMessage(id, { db })).resolves.toBeUndefined();

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('post_failed');
    expect(msg.fireflyResponseBody).toBe('validation error');
  });

  it('moves to post_failed without throwing when a foreign-currency row has no resolved base amount', async () => {
    const id = insertAutoApprovedMessage({ extractedCurrency: 'USD', computedBaseAmount: null });
    await expect(autoPostMessage(id, { db })).resolves.toBeUndefined();

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('post_failed');
    expect(mockFetchNotCalled()).toBe(true);

    function mockFetchNotCalled() {
      return vi.mocked(fetch).mock.calls.length === 0;
    }
  });

  it('throws MessageNotReviewableError for a message not in auto_approved status', async () => {
    const id = insertPendingMessage(db, db.select().from(messageTypes).get()!.id);
    await expect(autoPostMessage(id, { db })).rejects.toThrow(MessageNotReviewableError);
  });
});

describe('reevaluatePendingTriage', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('backfills date/time from smsTs on newly-matched rows — the seeded type has no Date/Time tag', async () => {
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: PURCHASE_SMS, source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_triage', typeId: null,
      createdAt: now,
    }).returning({ id: messages.id }).all();

    const updated = await reevaluatePendingTriage('example-bank', { db });
    expect(updated).toBe(1);

    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg.status).toBe('pending_review');
    // TS = '2031-06-06T10:32:00+03:00', sliced directly (no UTC round-trip).
    expect(msg.extractedDate).toBe('2031-06-06');
    expect(msg.extractedTime).toBe('10:32');
  });
});

describe('rematchTriageMessage', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function insertTriageMessage(body: string, overrides: Partial<typeof messages.$inferInsert> = {}) {
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: body, source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_triage', typeId: null,
      createdAt: now,
      ...overrides,
    }).returning({ id: messages.id }).all();
    return row.id;
  }

  it('throws MessageNotFoundError for unknown id', async () => {
    await expect(rematchTriageMessage(999, { db })).rejects.toThrow(MessageNotFoundError);
  });

  it('throws MessageNotTriageableError for a message not in pending_triage status', async () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id); // status: pending_review
    await expect(rematchTriageMessage(id, { db })).rejects.toThrow(MessageNotTriageableError);
  });

  it('moves to pending_review and backfills date/time when a type now matches', async () => {
    const id = insertTriageMessage(PURCHASE_SMS);
    const typeRow = db.select().from(messageTypes).get()!;

    const result = await rematchTriageMessage(id, { db });
    expect(result).toEqual({ changed: true, newTypeId: typeRow.id, status: 'pending_review' });

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('pending_review');
    expect(msg.typeId).toBe(typeRow.id);
    // TS = '2031-06-06T10:32:00+03:00', sliced directly (no UTC round-trip).
    expect(msg.extractedDate).toBe('2031-06-06');
    expect(msg.extractedTime).toBe('10:32');
  });

  it('moves to auto_approved and attempts an auto-post when the matched type has auto_approve on', async () => {
    const now = Date.now();
    db.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'Auto promo',
      pattern: String.raw`Auto promo purchase for (?<currency>[A-Z]{3}) (?<amount>[\d.,]+)`,
      fieldMap: JSON.stringify({ currency: 'currency', amount: 'amount' }),
      fromAccount: 'Main Card', toAccount: null, cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: true,
      sampleSms: 'Auto promo purchase for JOD 5.000', createdAt: now, updatedAt: now,
    }).run();

    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: true, status: 200,
      text: async () => JSON.stringify({ data: { id: 'ff-triage-1' } }),
    } as Response);

    const id = insertTriageMessage('Auto promo purchase for JOD 5.000');
    const result = await rematchTriageMessage(id, { db });
    expect(result.changed).toBe(true);
    expect(result.status).toBe('auto_approved');
    expect(mockFetch).toHaveBeenCalled(); // auto-post attempted, unlike rematchMessage

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('auto_approved');
    expect(msg.fireflyTransactionId).toBe('ff-triage-1');
  });

  it('moves to ignored when the message matches an ignore rule', async () => {
    const now = Date.now();
    db.insert(ignoreRules).values({
      bankSlug: 'example-bank', pattern: 'Promotional offer',
      note: null, createdAt: now,
    }).run();

    const id = insertTriageMessage('Promotional offer text');
    const result = await rematchTriageMessage(id, { db });
    expect(result).toEqual({ changed: true, newTypeId: null, status: 'ignored' });

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('ignored');
  });

  it('reports no change and leaves the row pending_triage when nothing matches', async () => {
    const id = insertTriageMessage('Completely unmatched text');
    const result = await rematchTriageMessage(id, { db });
    expect(result).toEqual({ changed: false, newTypeId: null, status: 'pending_triage' });

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('pending_triage');
  });
});

// HDD-TODO #100 — retriageMessage is a manual, operator-forced
// classification (pick a type by hand for a pending_triage row) — unlike
// rematchTriageMessage/reevaluatePendingTriage, it's never triggered
// automatically. Before the fix, it flipped status/typeId without ever
// running classify(), leaving every extracted* column null.
describe('retriageMessage', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
  });

  function insertTriageMessage(body: string) {
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: body, source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'pending_triage', typeId: null,
      createdAt: now,
    }).returning({ id: messages.id }).all();
    return row.id;
  }

  it('throws MessageNotFoundError for unknown id', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    expect(() => retriageMessage(999, typeRow.id, { db })).toThrow(MessageNotFoundError);
  });

  it('throws MessageNotTriageableError for a message not in pending_triage status', () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id); // status: pending_review
    expect(() => retriageMessage(id, typeRow.id, { db })).toThrow(MessageNotTriageableError);
  });

  it('throws for an unknown typeId', () => {
    const id = insertTriageMessage(PURCHASE_SMS);
    expect(() => retriageMessage(id, 999999, { db })).toThrow();
  });

  it('populates extracted* fields when the chosen type\'s pattern matches the message', () => {
    const id = insertTriageMessage(PURCHASE_SMS);
    const typeRow = db.select().from(messageTypes).get()!;

    retriageMessage(id, typeRow.id, { db });

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('pending_review');
    expect(msg.typeId).toBe(typeRow.id);
    expect(msg.extractedAmount).toBe('42.500');
    expect(msg.extractedCurrency).toBe('JOD');
    expect(msg.extractedCard).toBe('1234');
  });

  it('sets status/typeId even when the chosen type\'s pattern does not match — no worse than before, fields stay null', () => {
    const id = insertTriageMessage('Completely unrelated text with no fields');
    const typeRow = db.select().from(messageTypes).get()!;

    retriageMessage(id, typeRow.id, { db });

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('pending_review');
    expect(msg.typeId).toBe(typeRow.id);
    expect(msg.extractedAmount).toBeNull();
  });

  it('never auto-posts, even if the chosen type has auto_approve on (manual action stays manual)', async () => {
    const now = Date.now();
    db.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'Auto promo',
      pattern: String.raw`Auto promo purchase for (?<currency>[A-Z]{3}) (?<amount>[\d.,]+)`,
      fieldMap: JSON.stringify({ currency: 'currency', amount: 'amount' }),
      fromAccount: 'Main Card', toAccount: null, cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: true,
      sampleSms: 'Auto promo purchase for JOD 5.000', createdAt: now, updatedAt: now,
    }).run();
    const autoType = db.select().from(messageTypes).where(eq(messageTypes.name, 'Auto promo')).get()!;

    vi.stubGlobal('fetch', vi.fn());
    const id = insertTriageMessage('Auto promo purchase for JOD 5.000');
    retriageMessage(id, autoType.id, { db });

    expect(fetch).not.toHaveBeenCalled();
    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('pending_review'); // not auto_approved
    expect(msg.extractedAmount).toBe('5.000');
    vi.unstubAllGlobals();
  });

  it('does not apply an ignore rule matching the message — a manual retriage is never reclassified as ignored', () => {
    const now = Date.now();
    db.insert(ignoreRules).values({
      bankSlug: 'example-bank', pattern: 'SUPERMART',
      note: null, createdAt: now,
    }).run();
    const id = insertTriageMessage(PURCHASE_SMS);
    const typeRow = db.select().from(messageTypes).get()!;

    retriageMessage(id, typeRow.id, { db });

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('pending_review'); // not ignored
  });
});

// HDD-TODO #97 — editing/deleting an already-posted transaction.
// HDD-TODO #200 — answers GET /api/v1/transactions/{id} with a group of the
// given journals ([id, order]) and routes every other call to the returned mock.
const fireflyGroup = (journals: [id: string, order: number][]) => ({
  ok: true,
  text: async () => JSON.stringify({ data: { id: 'ff-original-1', attributes: {
    transactions: journals.map(([transaction_journal_id, order]) => ({ transaction_journal_id, order })),
  } } }),
} as Response);

function stubFirefly(group: [string, number][] = [['300', 0]], getResponse?: Response) {
  const put = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) =>
    (init?.method ?? 'GET') === 'GET' ? (getResponse ?? fireflyGroup(group)) : put(url, init)));
  return put;
}

function insertApprovedMessage(db: ReturnType<typeof makeTestDb>, typeId: number) {
  const now = Date.now();
  const [row] = db.insert(messages).values({
    bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
    smsBody: PURCHASE_SMS, source: 'webhook',
    dedupKey: `test-key-${Math.random()}`,
    status: 'approved', typeId,
    extractedAmount: '42.500', extractedCurrency: 'JOD', extractedCard: '1234',
    fireflyTransactionId: 'ff-original-1',
    createdAt: now,
  }).returning({ id: messages.id }).all();
  return row.id;
}

describe('editPostedMessage', () => {
  let db: ReturnType<typeof makeTestDb>;
  // HDD-TODO #200 — every edit-posted PUT is preceded by a GET of the group;
  // stubFirefly answers that GET and routes everything else to `put`.
  let put: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
    put = stubFirefly();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('throws MessageNotFoundError for unknown id', async () => {
    await expect(editPostedMessage(999, {}, { db })).rejects.toThrow(MessageNotFoundError);
  });

  it('throws MessageNotPostedError for a pending_review row — not yet posted, nothing to edit-and-repush', async () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    await expect(editPostedMessage(id, { extractedAmount: '50.000' }, { db })).rejects.toThrow(MessageNotPostedError);
  });

  // HDD-TODO #209 (owner Decision 9) — a posted auto_approved row is
  // editable and becomes approved; a pre-post one is still refused.
  it('accepts a posted auto_approved row (becomes approved) and still refuses a pre-post one', async () => {
    put.mockResolvedValue({ ok: true, text: async () => JSON.stringify({ data: { id: 'ff-original-1' } }) } as Response);
    const typeRow = db.select().from(messageTypes).get()!;
    const posted = insertApprovedMessage(db, typeRow.id);
    db.update(messages).set({ status: 'auto_approved' }).where(eq(messages.id, posted)).run();
    const prePost = insertPendingMessage(db, typeRow.id);
    db.update(messages).set({ status: 'auto_approved' }).where(eq(messages.id, prePost)).run();

    expect((await editPostedMessage(posted, { customNote: 'n' }, { db })).status).toBe('approved');
    expect(put).toHaveBeenCalledTimes(1);
    expect(db.select().from(messages).where(eq(messages.id, posted)).get()!.status).toBe('approved');

    await expect(editPostedMessage(prePost, { customNote: 'n' }, { db })).rejects.toThrow(MessageNotPostedError);
    expect(db.select().from(messages).where(eq(messages.id, prePost)).get()!.customNote).toBeNull();
  });

  // #275 — the edited row remembers it was auto-approved (History shows Auto ✏️).
  it('stores what auto-approved an edited row (type or entry), through a failed edit and its retry; a plain approved row stays none', async () => {
    const typeRow = db.select().from(messageTypes).get()!;
    addAlias(db, 'SHOP', 'Shop');
    const rule = { id: setAutoApprove(db, 'Shop', null) };
    const auto = insertApprovedMessage(db, typeRow.id);
    const byEntry = insertApprovedMessage(db, typeRow.id);
    db.update(messages).set({ status: 'auto_approved' }).where(eq(messages.id, auto)).run();
    db.update(messages).set({ status: 'auto_approved', autoApproveRuleId: rule.id }).where(eq(messages.id, byEntry)).run();
    const plain = insertApprovedMessage(db, typeRow.id);
    const row = (id: number) => db.select().from(messages).where(eq(messages.id, id)).get()!;

    put.mockResolvedValue({ ok: false, status: 422, statusText: 'Unprocessable Entity', text: async () => 'validation error' } as Response);
    expect((await editPostedMessage(auto, { customNote: 'a' }, { db })).status).toBe('edit_failed');
    expect(row(auto).editedAutoApproveKind).toBe('type');

    put.mockResolvedValue({ ok: true, text: async () => JSON.stringify({ data: { id: 'ff-original-1' } }) } as Response);
    expect((await editPostedMessage(auto, { customNote: 'b' }, { db })).status).toBe('approved');
    expect(row(auto)).toMatchObject({ status: 'approved', editedAutoApproveKind: 'type' });

    expect((await editPostedMessage(byEntry, { customNote: 'e' }, { db })).status).toBe('approved');
    expect(row(byEntry)).toMatchObject({ status: 'approved', editedAutoApproveKind: 'entry', autoApproveRuleId: rule.id });

    expect((await editPostedMessage(plain, { customNote: 'c' }, { db })).status).toBe('approved');
    expect(row(plain).editedAutoApproveKind).toBe('none');
  });

  it('saves the edit locally and re-pushes via PUT to the existing transaction, staying approved on success', async () => {
    const mockFetch = put;
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-original-1' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertApprovedMessage(db, typeRow.id);

    const result = await editPostedMessage(id, { extractedAmount: '50.000' }, { db });
    expect(result.status).toBe('approved');

    const [url, options] = mockFetch.mock.calls[0];
    expect(url).toBe('http://firefly.lan/api/v1/transactions/ff-original-1');
    expect((options as RequestInit).method).toBe('PUT');

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('approved');
    expect(msg.extractedAmount).toBe('50.000');
    expect(msg.fireflyPostError).toBeNull();
  });

  it('saves customNote locally and includes it as tx.notes in the re-pushed PUT payload', async () => {
    const mockFetch = put;
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-original-1' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertApprovedMessage(db, typeRow.id);

    const result = await editPostedMessage(id, { customNote: 'refunded partially' }, { db });
    expect(result.status).toBe('approved');

    const [, options] = mockFetch.mock.calls[0];
    const sentPayload = JSON.parse((options as RequestInit).body as string);
    expect(sentPayload.transactions[0].notes).toBe('refunded partially');

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.customNote).toBe('refunded partially');
  });

  // HDD-TODO #160 — editPostedMessage's EditableFields.tags is raw JSON
  // text (edit-posted.ts's stringify happens before this function is
  // called — see that route's own test coverage for the wire-level
  // string[] contract), so this passes the already-encoded form directly.
  it('saves category/tags locally and includes them in the re-pushed PUT payload', async () => {
    const mockFetch = put;
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-original-1' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertApprovedMessage(db, typeRow.id);

    const result = await editPostedMessage(id, {
      category: 'Groceries',
      tags: JSON.stringify(['expensive']),
    }, { db });
    expect(result.status).toBe('approved');

    const [, options] = mockFetch.mock.calls[0];
    const sentPayload = JSON.parse((options as RequestInit).body as string);
    expect(sentPayload.transactions[0].category_name).toBe('Groceries');
    expect(sentPayload.transactions[0].tags).toEqual(['expensive']);

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.category).toBe('Groceries');
    expect(msg.tags).toBe(JSON.stringify(['expensive']));
  });

  it('keeps the local edit but marks edit_failed when the Firefly PUT fails — the local save must still stick', async () => {
    const mockFetch = put;
    mockFetch.mockResolvedValue({
      ok: false,
      status: 422,
      statusText: 'Unprocessable Entity',
      text: async () => 'validation error',
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertApprovedMessage(db, typeRow.id);

    const result = await editPostedMessage(id, { extractedAmount: '50.000' }, { db });
    expect(result.status).toBe('edit_failed');

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('edit_failed');
    expect(msg.extractedAmount).toBe('50.000');
    expect(msg.fireflyPostError).toContain('422');
  });

  it('retries a previously edit_failed row and promotes it back to approved on success', async () => {
    const mockFetch = put;
    mockFetch.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-original-1' } }),
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const now = Date.now();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: now,
      smsBody: PURCHASE_SMS, source: 'webhook',
      dedupKey: `test-key-${Math.random()}`,
      status: 'edit_failed', typeId: typeRow.id,
      extractedAmount: '50.000', extractedCurrency: 'JOD', extractedCard: '1234',
      fireflyTransactionId: 'ff-original-1',
      fireflyPostError: 'Firefly PUT failed (422)',
      createdAt: now,
    }).returning({ id: messages.id }).all();

    const result = await editPostedMessage(row.id, { extractedAmount: '55.000' }, { db });
    expect(result.status).toBe('approved');

    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg.status).toBe('approved');
    expect(msg.extractedAmount).toBe('55.000');
    expect(msg.fireflyPostError).toBeNull();
  });

  it('marks edit_failed without attempting the push when the edit introduces a foreign currency with no resolved base amount (§7.7)', async () => {
    const mockFetch = put;
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertApprovedMessage(db, typeRow.id);

    const result = await editPostedMessage(id, { extractedAmount: '30.000', extractedCurrency: 'USD' }, { db });
    expect(result.status).toBe('edit_failed');
    expect(mockFetch).not.toHaveBeenCalled();

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('edit_failed');
    expect(msg.extractedCurrency).toBe('USD');
    expect(msg.fireflyPostError).toBeTruthy();
  });
});

describe('deletePostedMessage', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('throws MessageNotFoundError for unknown id', async () => {
    await expect(deletePostedMessage(999, { db })).rejects.toThrow(MessageNotFoundError);
  });

  it('throws MessageNotPostedError for a pending_review row', async () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    await expect(deletePostedMessage(id, { db })).rejects.toThrow(MessageNotPostedError);
  });

  it('deletes on Firefly and marks the row deleted — kept, not hard-removed', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({ ok: true, status: 204 } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertApprovedMessage(db, typeRow.id);

    await deletePostedMessage(id, { db });

    const [url, options] = mockFetch.mock.calls[0];
    expect(url).toBe('http://firefly.lan/api/v1/transactions/ff-original-1');
    expect((options as RequestInit).method).toBe('DELETE');

    const msg = db.select().from(messages).where(eq(messages.id, id)).get();
    expect(msg).toBeTruthy(); // row still exists — not hard-deleted
    expect(msg!.status).toBe('deleted');
  });

  it('leaves the row untouched (still approved) when the Firefly delete fails', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: false, status: 500, text: async () => 'server error',
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertApprovedMessage(db, typeRow.id);

    await expect(deletePostedMessage(id, { db })).rejects.toThrow();

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('approved');
  });

  it('throws FireflyNotConfiguredError when settings are missing', async () => {
    db.update(settings).set({ fireflyUrl: '', fireflyToken: '' }).run();
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertApprovedMessage(db, typeRow.id);

    await expect(deletePostedMessage(id, { db })).rejects.toThrow(FireflyNotConfiguredError);
  });
});

describe('sendPostedMessageToReview', () => {
  let db: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('throws MessageNotFoundError for unknown id', async () => {
    await expect(sendPostedMessageToReview(999, { db })).rejects.toThrow(MessageNotFoundError);
  });

  it('throws MessageNotPostedError for a pending_review row', async () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    await expect(sendPostedMessageToReview(id, { db })).rejects.toThrow(MessageNotPostedError);
  });

  it('throws MessageNotPostedError for a rejected row', async () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertPendingMessage(db, typeRow.id);
    db.update(messages).set({ status: 'rejected' }).where(eq(messages.id, id)).run();
    await expect(sendPostedMessageToReview(id, { db })).rejects.toThrow(MessageNotPostedError);
  });

  it('throws the missing-fireflyTransactionId invariant error for an approved row with no transaction id', async () => {
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertApprovedMessage(db, typeRow.id);
    db.update(messages).set({ fireflyTransactionId: null }).where(eq(messages.id, id)).run();
    await expect(sendPostedMessageToReview(id, { db })).rejects.toThrow(/no fireflyTransactionId/);
  });

  it('throws FireflyNotConfiguredError when settings are missing', async () => {
    db.update(settings).set({ fireflyUrl: '', fireflyToken: '' }).run();
    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertApprovedMessage(db, typeRow.id);

    await expect(sendPostedMessageToReview(id, { db })).rejects.toThrow(FireflyNotConfiguredError);
  });

  it('deletes on Firefly and reverts the row to pending_review, clearing posted-transaction diagnostics but keeping computedBaseAmount', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({ ok: true, status: 204 } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertApprovedMessage(db, typeRow.id);
    db.update(messages)
      .set({
        computedBaseAmount: '42.500',
        fireflyPostError: 'stale error',
        fireflyRequestPayload: '{"stale":true}',
        fireflyResponseStatus: 200,
        fireflyResponseBody: '{"stale":true}',
        editedAutoApproveKind: 'entry',
      })
      .where(eq(messages.id, id))
      .run();

    await sendPostedMessageToReview(id, { db });

    const [url, options] = mockFetch.mock.calls[0];
    expect(url).toBe('http://firefly.lan/api/v1/transactions/ff-original-1');
    expect((options as RequestInit).method).toBe('DELETE');

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('pending_review');
    expect(msg.fireflyTransactionId).toBeNull();
    expect(msg.fireflyPostError).toBeNull();
    expect(msg.fireflyRequestPayload).toBeNull();
    expect(msg.fireflyResponseStatus).toBeNull();
    expect(msg.fireflyResponseBody).toBeNull();
    expect(msg.computedBaseAmount).toBe('42.500'); // untouched
    expect(msg.editedAutoApproveKind).toBe('none'); // #275: a later human Approve is not "auto"
  });

  it('leaves the row untouched (still approved) when the Firefly delete fails', async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue({
      ok: false, status: 500, text: async () => 'server error',
    } as Response);

    const typeRow = db.select().from(messageTypes).get()!;
    const id = insertApprovedMessage(db, typeRow.id);

    await expect(sendPostedMessageToReview(id, { db })).rejects.toThrow();

    const msg = db.select().from(messages).where(eq(messages.id, id)).get()!;
    expect(msg.status).toBe('approved');
    expect(msg.fireflyTransactionId).toBe('ff-original-1');
  });
});

describe('split transactions (HDD-TODO #200)', () => {
  let db: ReturnType<typeof makeTestDb>;
  let typeId: number;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
    typeId = db.select().from(messageTypes).get()!.id;
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const SPLIT2 = [
    { amount: '2.500', note: '', category: 'Sweets', tags: [] },
    { amount: null, note: '', category: 'Groceries', tags: [] },
  ];
  // Firefly's real response order: journal date DESC, order ASC, id DESC.
  const ffResponse = (journals: [id: string, order: number][]) => ({
    ok: true,
    text: async () => JSON.stringify({ data: { id: 'ff-original-1', attributes: {
      transactions: journals.map(([transaction_journal_id, order]) => ({ transaction_journal_id, order })),
    } } }),
  } as Response);
  const sentBody = () => JSON.parse((vi.mocked(fetch).mock.calls.find(([, o]) => (o as RequestInit | undefined)?.body)![1] as RequestInit).body as string);
  const row = (id: number) => db.select().from(messages).where(eq(messages.id, id)).get()!;
  const storedJournalIds = (id: number) => JSON.parse(row(id).splits!).map((p: { journalId?: string }) => p.journalId);

  describe('edit-time validation', () => {
    it.each([
      ['fixed parts reach the total', { splits: JSON.stringify([{ ...SPLIT2[0], amount: '42.500' }, SPLIT2[1]]) }],
      ['amount edited below the fixed parts in the same request', { extractedAmount: '2.000', splits: JSON.stringify(SPLIT2) }],
      ['foreign-currency row (base amount in the same request)', { computedBaseAmount: '30.000', splits: JSON.stringify(SPLIT2) }],
    ])('editMessage rejects: %s, saving nothing', (_label, fields) => {
      const id = insertPendingMessage(db, typeId);
      expect(() => editMessage(id, fields, { db })).toThrow(SplitError);
      expect(row(id).splits).toBeNull();
      expect(row(id).extractedAmount).toBe('42.500');
    });

    it('editMessage stores a valid split; splits: null on a never-split row is a no-op', () => {
      const id = insertPendingMessage(db, typeId);
      editMessage(id, { splits: null, category: 'x' }, { db });
      expect(row(id).splits).toBeNull();
      editMessage(id, { splits: JSON.stringify(SPLIT2) }, { db });
      expect(JSON.parse(row(id).splits!)).toEqual(SPLIT2);
    });

    it('editPostedMessage rejects an invalid split before the local save or any Firefly call', async () => {
      const id = insertApprovedMessage(db, typeId);
      await expect(editPostedMessage(id, { splits: JSON.stringify([{ ...SPLIT2[0], amount: '50' }, SPLIT2[1]]) }, { db }))
        .rejects.toThrow(SplitError);
      expect(row(id).splits).toBeNull();
      expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    });
  });

  describe('approve', () => {
    it('posts a group and persists journal ids mapped by order', async () => {
      const id = insertPendingMessage(db, typeId);
      editMessage(id, { splits: JSON.stringify(SPLIT2) }, { db });
      vi.mocked(fetch).mockResolvedValue(ffResponse([['501', 1], ['500', 0]]));
      await approveMessage(id, { db });
      const body = sentBody();
      expect(body.group_title).toBe('Card purchase');
      expect(body.transactions.map((t: { amount: string }) => t.amount)).toEqual(['2.500', '40.000']);
      expect(body.transactions[0].transaction_journal_id).toBeUndefined();
      expect(row(id).status).toBe('approved');
      expect(storedJournalIds(id)).toEqual(['500', '501']);
    });

    it('#201 POST payload carries no explicit empties (unsplit and split)', async () => {
      vi.mocked(fetch).mockResolvedValue(ffResponse([['500', 0]]));
      const id = insertPendingMessage(db, typeId);
      await approveMessage(id, { db });
      const tx = sentBody().transactions[0];
      expect('tags' in tx || 'category_name' in tx || 'notes' in tx).toBe(false);
    });

    it('a split that no longer fits the total fails loudly as post_failed without calling Firefly', async () => {
      const id = insertPendingMessage(db, typeId);
      db.update(messages).set({ splits: JSON.stringify([{ ...SPLIT2[0], amount: '42.500' }, SPLIT2[1]]) })
        .where(eq(messages.id, id)).run();
      await expect(approveMessage(id, { db })).rejects.toThrow(/reaches or exceeds/);
      expect(vi.mocked(fetch)).not.toHaveBeenCalled();
      expect(row(id).status).toBe('post_failed');
      expect(row(id).fireflyPostError).toMatch(/reaches or exceeds/);
    });

    it('a malformed stored split fails as post_failed, not an unhandled throw', async () => {
      const id = insertPendingMessage(db, typeId);
      db.update(messages).set({ splits: '{oops' }).where(eq(messages.id, id)).run();
      await expect(approveMessage(id, { db })).rejects.toThrow(/not valid JSON/);
      expect(row(id).status).toBe('post_failed');
    });
  });

  describe('edit-time currency gate', () => {
    it('editMessage refuses a currency change to foreign on an already-split row (base amount cleared by the same edit)', () => {
      const id = insertPendingMessage(db, typeId);
      editMessage(id, { splits: JSON.stringify(SPLIT2) }, { db });
      expect(() => editMessage(id, { extractedCurrency: 'USD' }, { db })).toThrow(/foreign-currency/);
      expect(row(id).extractedCurrency).toBe('JOD');
    });

    it('editMessage refuses splitting a USD row with no base amount', () => {
      const id = insertPendingMessage(db, typeId);
      db.update(messages).set({ extractedCurrency: 'USD' }).where(eq(messages.id, id)).run();
      expect(() => editMessage(id, { splits: JSON.stringify(SPLIT2) }, { db })).toThrow(/foreign-currency/);
    });

    it('setBaseAmount refuses on a split row', () => {
      const id = insertPendingMessage(db, typeId);
      editMessage(id, { splits: JSON.stringify(SPLIT2) }, { db });
      expect(() => setBaseAmount(id, '10.000', { db })).toThrow(SplitError);
      expect(row(id).computedBaseAmount).toBeNull();
    });
  });

  describe('edit-posted journal mapping (pre-PUT GET is the source of truth)', () => {
    const parts = (ids: (string | undefined)[], amounts: (string | null)[]) => JSON.stringify(
      amounts.map((amount, i) => ({ amount, note: '', category: null, tags: [], ...(ids[i] ? { journalId: ids[i] } : {}) })),
    );
    const posted = (fields: Partial<typeof messages.$inferInsert> = {}) => {
      const id = insertApprovedMessage(db, typeId);
      if (Object.keys(fields).length) db.update(messages).set(fields).where(eq(messages.id, id)).run();
      return id;
    };
    const putBody = (put: ReturnType<typeof vi.fn>) => JSON.parse((put.mock.calls[0][1] as RequestInit).body as string);
    const putIds = (put: ReturnType<typeof vi.fn>) =>
      putBody(put).transactions.map((t: { transaction_journal_id?: string }) => t.transaction_journal_id);

    it('never-split row with splits: null sends today\'s single-split PUT, no journal id', async () => {
      const put = stubFirefly([['300', 0]]);
      put.mockResolvedValue(ffResponse([['300', 0]]));
      const id = posted();
      await editPostedMessage(id, { splits: null }, { db });
      const body = putBody(put);
      expect(body.transactions).toHaveLength(1);
      expect(body.group_title).toBeUndefined();
      expect(body.transactions[0].transaction_journal_id).toBeUndefined();
      expect(row(id).splits).toBeNull();
    });

    it('unsplit → split: part 0 takes the existing journal, the new part is created', async () => {
      const put = stubFirefly([['300', 0]]);
      put.mockResolvedValue(ffResponse([['301', 1], ['300', 0]]));
      const id = posted();
      expect((await editPostedMessage(id, { splits: JSON.stringify(SPLIT2) }, { db })).status).toBe('approved');
      expect(putIds(put)).toEqual(['300', undefined]);
      expect(storedJournalIds(id)).toEqual(['300', '301']);
    });

    it('retry after a failed unsplit → split (no ids stored, error body stored) still reuses the journal', async () => {
      const put = stubFirefly([['300', 0]]);
      put.mockResolvedValue(ffResponse([['301', 1], ['300', 0]]));
      const id = posted({ status: 'edit_failed', splits: JSON.stringify(SPLIT2), fireflyResponseBody: 'validation error' });
      await editPostedMessage(id, { splits: JSON.stringify(SPLIT2) }, { db });
      expect(putIds(put)).toEqual(['300', undefined]);
    });

    it('retry after a failed split → unsplit (splits already null locally) names one journal so only the rest are deleted', async () => {
      const put = stubFirefly([['300', 0], ['301', 1]]);
      put.mockResolvedValue(ffResponse([['300', 0]]));
      const id = posted({ status: 'edit_failed' });
      await editPostedMessage(id, { splits: null }, { db });
      expect(putIds(put)).toEqual(['300']);
    });

    it('split → unsplit: one split carrying the first journal id', async () => {
      const put = stubFirefly([['300', 0], ['301', 1]]);
      put.mockResolvedValue(ffResponse([['300', 0]]));
      const id = posted({ splits: parts(['300', '301'], ['2.500', null]) });
      await editPostedMessage(id, { splits: null }, { db });
      const body = putBody(put);
      expect(body.transactions).toHaveLength(1);
      expect(body.transactions[0].transaction_journal_id).toBe('300');
      expect(body.transactions[0].amount).toBe('42.500');
      expect(row(id).splits).toBeNull();
    });

    it('kept/removed: a dropped part\'s journal is simply not named (Firefly deletes it)', async () => {
      const put = stubFirefly([['300', 0], ['301', 1], ['302', 2]]);
      put.mockResolvedValue(ffResponse([['301', 1], ['300', 0]]));
      const id = posted({ splits: parts(['300', '301', '302'], ['1', '2', null]) });
      await editPostedMessage(id, { splits: parts(['300', '302'], ['1', null]) }, { db });
      expect(putIds(put)).toEqual(['300', '302']);
      expect(putBody(put).transactions.map((t: { amount: string }) => t.amount)).toEqual(['1', '41.500']);
    });

    it('kept/new: kept ids stay on their parts, a new part with no free journal is created', async () => {
      const put = stubFirefly([['300', 0], ['301', 1]]);
      put.mockResolvedValue(ffResponse([['303', 1], ['301', 2], ['300', 0]]));
      const id = posted({ splits: parts(['300', '301'], ['1', null]) });
      await editPostedMessage(id, { splits: parts(['300', undefined, '301'], ['1', '4', null]) }, { db });
      expect(putIds(put)).toEqual(['300', undefined, '301']);
      expect(storedJournalIds(id)).toEqual(['300', '303', '301']);
    });

    it('new part reuses a journal freed by a removed part', async () => {
      const put = stubFirefly([['300', 0], ['301', 1], ['302', 2]]);
      put.mockResolvedValue(ffResponse([['302', 2], ['301', 1], ['300', 0]]));
      const id = posted({ splits: parts(['300', '301', '302'], ['1', '2', null]) });
      await editPostedMessage(id, { splits: parts(['300', undefined, '302'], ['1', '5', null]) }, { db });
      expect(putIds(put)).toEqual(['300', '301', '302']);
    });

    it('duplicate client ids: only the first part keeps it, the other takes a free journal', async () => {
      const put = stubFirefly([['300', 0], ['301', 1]]);
      put.mockResolvedValue(ffResponse([['301', 1], ['300', 0]]));
      const id = posted({ splits: parts(['300', '301'], ['1', null]) });
      await editPostedMessage(id, { splits: parts(['300', '300'], ['1', null]) }, { db });
      expect(putIds(put)).toEqual(['300', '301']);
    });

    it('stale/foreign client ids are replaced by the group\'s own journals', async () => {
      const put = stubFirefly([['300', 0], ['301', 1]]);
      put.mockResolvedValue(ffResponse([['301', 1], ['300', 0]]));
      const id = posted({ splits: parts(['300', '301'], ['1', null]) });
      await editPostedMessage(id, { splits: parts(['999', '300'], ['1', null]) }, { db });
      expect(putIds(put)).toEqual(['301', '300']);
    });

    it('a failed GET aborts: edit_failed, nothing PUT, last request/response kept', async () => {
      const put = stubFirefly([], { ok: false, status: 404, text: async () => 'not found' } as Response);
      const id = posted({ fireflyRequestPayload: '{"prev":1}', fireflyResponseBody: '{"data":{"id":"ff-original-1"}}', fireflyResponseStatus: 200 });
      const result = await editPostedMessage(id, { splits: JSON.stringify(SPLIT2) }, { db });
      expect(result.status).toBe('edit_failed');
      expect(put).not.toHaveBeenCalled();
      expect(row(id).fireflyPostError).toMatch(/Could not read Firefly transaction ff-original-1.*404/);
      expect(row(id).fireflyRequestPayload).toBe('{"prev":1}');
      expect(row(id).fireflyResponseBody).toBe('{"data":{"id":"ff-original-1"}}');
      expect(row(id).fireflyResponseStatus).toBe(200);
    });

    it('a GET body with no journals also aborts', async () => {
      const put = stubFirefly([], { ok: true, text: async () => JSON.stringify({ data: { id: 'x' } }) } as Response);
      const id = posted();
      expect((await editPostedMessage(id, { splits: null }, { db })).status).toBe('edit_failed');
      expect(put).not.toHaveBeenCalled();
    });

    it('#201 unsplit PUT clears tags/category/notes explicitly when emptied', async () => {
      const put = stubFirefly([['300', 0]]);
      put.mockResolvedValue(ffResponse([['300', 0]]));
      const id = posted({ category: 'Old', tags: JSON.stringify(['old']), customNote: 'old' });
      await editPostedMessage(id, { category: null, tags: null, customNote: null }, { db });
      expect(putBody(put).transactions[0]).toMatchObject({ tags: [], category_name: '', notes: '' });
    });

    it('#201 split PUT sends explicit empties per part, values where set', async () => {
      const put = stubFirefly([['300', 0], ['301', 1]]);
      put.mockResolvedValue(ffResponse([['300', 0], ['301', 1]]));
      const id = posted({ splits: parts(['300', '301'], ['1', null]) });
      const next = JSON.stringify([
        { amount: '1', note: 'kids', category: 'Sweets', tags: ['a'], journalId: '300' },
        { amount: null, note: '', category: null, tags: [], journalId: '301' },
      ]);
      await editPostedMessage(id, { splits: next }, { db });
      const [a, b] = putBody(put).transactions;
      expect(a).toMatchObject({ tags: ['a'], category_name: 'Sweets', notes: 'kids' });
      expect(b).toMatchObject({ tags: [], category_name: '', notes: '' });
    });

    it('a PUT response with missing order values stores no journal ids rather than wrong ones', async () => {
      const put = stubFirefly([['300', 0]]);
      put.mockResolvedValue({ ok: true, text: async () => JSON.stringify({ data: { id: 'ff-original-1', attributes: {
        transactions: [{ transaction_journal_id: '301' }, { transaction_journal_id: '300' }] } } }) } as Response);
      const id = posted();
      await editPostedMessage(id, { splits: JSON.stringify(SPLIT2) }, { db });
      expect(storedJournalIds(id)).toEqual([undefined, undefined]);
    });
  });
});

// #277 — a Review or History date/time edit moves smsTs (History's date) to
// the date Firefly gets, so the two always match.
describe('date/time edits move smsTs to the Firefly date (#277)', () => {
  let db: ReturnType<typeof makeTestDb>;
  const row = (id: number) => db.select().from(messages).where(eq(messages.id, id)).get()!;

  beforeEach(() => {
    db = makeTestDb();
    seedDb(db);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Review edit: date and time, date only (keeps the row time), time only (keeps the row date)', () => {
    const typeId = db.select().from(messageTypes).get()!.id;
    const both = insertPendingMessage(db, typeId);
    const dateOnly = insertPendingMessage(db, typeId);
    const timeOnly = insertPendingMessage(db, typeId);
    db.update(messages).set({ extractedDate: '06-Jun-2031' }).where(eq(messages.id, timeOnly)).run();

    editMessage(both, { extractedDate: '2031-05-01', extractedTime: '08:15' }, { db });
    editMessage(dateOnly, { extractedDate: '02/05/2031', extractedTime: null }, { db });
    editMessage(timeOnly, { extractedDate: '06-Jun-2031', extractedTime: '21:05' }, { db });

    expect(row(both).smsTs).toBe('2031-05-01T08:15:00+03:00');
    expect(row(dateOnly).smsTs).toBe('2031-05-02T10:32:00+03:00');
    expect(row(timeOnly).smsTs).toBe('2031-06-06T21:05:00+03:00');
  });

  it('Review edit: re-saving the same date and time, or editing another field, leaves smsTs alone', () => {
    const typeId = db.select().from(messageTypes).get()!.id;
    const id = insertPendingMessage(db, typeId);
    db.update(messages).set({ extractedDate: '01-May-2031', extractedTime: '08:15' }).where(eq(messages.id, id)).run();
    editMessage(id, { extractedDate: '01-May-2031', extractedTime: '08:15', customNote: 'n' }, { db });
    expect(row(id).smsTs).toBe(TS);
  });

  it('History edit: smsTs and the PUT date are the same', async () => {
    const put = stubFirefly();
    put.mockResolvedValue({ ok: true, text: async () => JSON.stringify({ data: { id: 'ff-original-1' } }) } as Response);
    const id = insertApprovedMessage(db, db.select().from(messageTypes).get()!.id);

    expect((await editPostedMessage(id, { extractedDate: '2031-05-03', extractedTime: '07:45' }, { db })).status).toBe('approved');

    const sent = JSON.parse((put.mock.calls[0][1] as RequestInit).body as string).transactions[0].date;
    expect(row(id).smsTs).toBe('2031-05-03T07:45:00+03:00');
    expect(sent).toBe(row(id).smsTs);
  });
});
