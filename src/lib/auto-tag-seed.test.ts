import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import * as schema from '../db/schema.js';
import { banks, messageTypes, cardAccounts, accountOverrides, messages, autoTagRules } from '../db/schema.js';
import { applyAutoTagRules, buildAutoTagContext } from './auto-tag.js';

// Auto-tag rules — DB-backed seeding behaviour. Uses an in-memory makeTestDb
// harness (not currency-overrides.test.ts's DATABASE_PATH one) because
// applyAutoTagRules takes an injectable db handle, so there is no module
// singleton to redirect. The harness was originally copied from fx.test.ts,
// deleted with track_available_balance in HDD-TODO #236.
const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), '../db/migrations');

function makeTestDb() {
  const sqlite = new Database(':memory:');
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder });
  return db;
}

type TestDb = ReturnType<typeof makeTestDb>;

describe('applyAutoTagRules', () => {
  let db: TestDb;
  let typeId: number;
  let now: number;

  beforeEach(() => {
    db = makeTestDb();
    now = Date.now();
    db.insert(banks).values({
      slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'ExampleBank', createdAt: now,
    }).run();
    const [type] = db.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'Main Card Tx',
      pattern: String.raw`Purchase (?<amount>[\d.]+) card (?<card>\d{4}) at (?<to_account>.+)`,
      fieldMap: JSON.stringify({ amount: 'amount', card: 'card', to_account: 'to_account' }),
      fromAccount: null, toAccount: null,
      cardResolvesSide: 'source', direction: 'withdrawal',
      autoApprove: false,
      sampleSms: 'sample', createdAt: now, updatedAt: now,
    }).returning({ id: messageTypes.id }).all();
    typeId = type.id;
    // Tier 1 — the card resolves the source side to a real Firefly name.
    db.insert(cardAccounts).values({
      bankSlug: 'example-bank', kind: 'card', identifier: '1234', accountName: 'Main Card', createdAt: now,
    }).run();
  });

  function insertMsg(overrides: Partial<typeof messages.$inferInsert> = {}): number {
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: '2031-06-01T10:00:00+03:00', receivedAt: now,
      smsBody: 'sms', source: 'webhook', dedupKey: `key-${Math.random()}`,
      status: 'pending_review', typeId,
      extractedCard: '1234', extractedToAccount: 'Fooddash',
      createdAt: now,
      ...overrides,
    }).returning({ id: messages.id }).all();
    return row.id;
  }

  function insertRule(overrides: Partial<typeof autoTagRules.$inferInsert> = {}): number {
    const [row] = db.insert(autoTagRules).values({
      messageTypeId: typeId, fromAccount: 'Main Card', toAccount: 'Fooddash',
      category: '🍽️ Takeout', tags: JSON.stringify(['🪙 Reconcilable']),
      createdAt: now, updatedAt: now,
      ...overrides,
    }).returning({ id: autoTagRules.id }).all();
    return row.id;
  }

  const read = (id: number) => db.select().from(messages).where(eq(messages.id, id)).get()!;

  it('seeds category and tags on a matching message and stamps both provenance columns', () => {
    insertRule();
    const id = insertMsg();

    const result = applyAutoTagRules(id, { db });
    expect(result).toMatchObject({ matched: true, categorySet: true, tagsSet: true, skippedAlreadySet: false });

    const row = read(id);
    expect(row.category).toBe('🍽️ Takeout');
    expect(row.tags).toBe(JSON.stringify(['🪙 Reconcilable']));
    expect(row.categoryAutoTaggedAt).toBeTypeOf('number');
    expect(row.tagsAutoTaggedAt).toBeTypeOf('number');
  });

  // The single most important behavioural test in the feature: a rule is
  // written against the RESOLVED account name shown in Review's From column
  // ('Main Card'), not the raw extracted lookup key ('1234').
  it('matches through a card_accounts mapping, not the raw extracted text', () => {
    insertRule({ fromAccount: 'Main Card' });
    const id = insertMsg();
    applyAutoTagRules(id, { db });
    expect(read(id).category).toBe('🍽️ Takeout');

    const other = insertMsg();
    db.delete(autoTagRules).run();
    insertRule({ fromAccount: '1234' }); // the raw identifier — must NOT match
    applyAutoTagRules(other, { db });
    expect(read(other).category).toBeNull();
  });

  it('matches through an account_overrides redirect', () => {
    db.insert(accountOverrides).values({
      originalAccountName: 'Fooddash', overrideAccountName: 'Fooddash Market', createdAt: now,
    }).run();
    insertRule({ toAccount: 'Fooddash Market' });
    const id = insertMsg();
    applyAutoTagRules(id, { db });
    expect(read(id).category).toBe('🍽️ Takeout');
  });

  // Owner Decision 4 — the load-bearing one. 28 of 33 live 'Fooddash'
  // messages carry a hand-entered redirect to the real restaurant, and a
  // redirect does not exist yet when seeding runs at ingest, so matching on
  // it would let the UI write rules that can never fire.
  it('ignores a per-message manual redirect (tier 0) when matching', () => {
    insertRule({ toAccount: 'Fooddash' });
    const redirected = insertMsg({ manualToAccount: 'Grill House' });
    applyAutoTagRules(redirected, { db });
    expect(read(redirected).category).toBe('🍽️ Takeout'); // pre-redirect name still fires

    db.delete(autoTagRules).run();
    insertRule({ toAccount: 'Grill House' });
    const other = insertMsg({ manualToAccount: 'Grill House' });
    applyAutoTagRules(other, { db });
    expect(read(other).category).toBeNull(); // the redirected name never matches
  });

  it('ignores a manual redirect supplied as a mapping id, not just a literal', () => {
    const [mapping] = db.insert(cardAccounts).values({
      bankSlug: 'example-bank', kind: 'account', identifier: 'shi', accountName: 'Grill House', createdAt: now,
    }).returning({ id: cardAccounts.id }).all();
    insertRule({ toAccount: 'Fooddash' });
    const id = insertMsg({ manualToAccountMappingId: mapping.id });
    applyAutoTagRules(id, { db });
    expect(read(id).category).toBe('🍽️ Takeout');
  });

  it('falls back to the type\'s static tier-4 accounts when nothing was extracted', () => {
    db.update(messageTypes).set({ fromAccount: 'Home Account', toAccount: 'Groceries' }).where(eq(messageTypes.id, typeId)).run();
    insertRule({ fromAccount: 'Home Account', toAccount: 'Groceries' });
    const id = insertMsg({ extractedCard: null, extractedToAccount: null });
    applyAutoTagRules(id, { db });
    expect(read(id).category).toBe('🍽️ Takeout');
  });
});

describe('applyAutoTagRules — never-clobber', () => {
  let db: TestDb;
  let typeId: number;
  let now: number;

  beforeEach(() => {
    db = makeTestDb();
    now = Date.now();
    db.insert(banks).values({ slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'x', createdAt: now }).run();
    const [type] = db.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'T', pattern: 'x', fieldMap: '{}',
      fromAccount: 'Main Card', toAccount: 'Fooddash', cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: false,
      sampleSms: 's', createdAt: now, updatedAt: now,
    }).returning({ id: messageTypes.id }).all();
    typeId = type.id;
    db.insert(autoTagRules).values({
      messageTypeId: typeId, fromAccount: 'Main Card', toAccount: 'Fooddash',
      category: '🍽️ Takeout', tags: JSON.stringify(['🪙 Reconcilable']),
      createdAt: now, updatedAt: now,
    }).run();
  });

  function insertMsg(overrides: Partial<typeof messages.$inferInsert> = {}): number {
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: '2031-06-01T10:00:00+03:00', receivedAt: now,
      smsBody: 'sms', source: 'webhook', dedupKey: `key-${Math.random()}`,
      status: 'pending_review', typeId, createdAt: now,
      ...overrides,
    }).returning({ id: messages.id }).all();
    return row.id;
  }

  const read = (id: number) => db.select().from(messages).where(eq(messages.id, id)).get()!;

  it('never overwrites a hand-set category, and leaves its provenance null', () => {
    const id = insertMsg({ category: '🛒 Groceries' });
    const result = applyAutoTagRules(id, { db });
    expect(result.categorySet).toBe(false);
    const row = read(id);
    expect(row.category).toBe('🛒 Groceries');
    expect(row.categoryAutoTaggedAt).toBeNull();
    // The other field is still seeded — never-clobber is per field.
    expect(row.tags).toBe(JSON.stringify(['🪙 Reconcilable']));
    expect(row.tagsAutoTaggedAt).toBeTypeOf('number');
  });

  // edit.ts has no '' -> null normalization for category (unlike tags'
  // empty-array -> null coercion), so a cleared field leaves '' behind and
  // that has to count as unset — hence !msg.category?.trim(), not == null.
  it('treats a whitespace-only category as unset', () => {
    const id = insertMsg({ category: '   ' });
    applyAutoTagRules(id, { db });
    expect(read(id).category).toBe('🍽️ Takeout');
  });

  it('never overwrites non-empty tags', () => {
    const id = insertMsg({ tags: JSON.stringify(['mine']) });
    const result = applyAutoTagRules(id, { db });
    expect(result.tagsSet).toBe(false);
    expect(read(id).tags).toBe(JSON.stringify(['mine']));
    expect(read(id).tagsAutoTaggedAt).toBeNull();
  });

  it('treats an empty tags array as unset', () => {
    const id = insertMsg({ tags: '[]' });
    applyAutoTagRules(id, { db });
    expect(read(id).tags).toBe(JSON.stringify(['🪙 Reconcilable']));
  });

  it('reports skippedAlreadySet when a rule matched but both fields were occupied', () => {
    const id = insertMsg({ category: 'mine', tags: JSON.stringify(['mine']) });
    const result = applyAutoTagRules(id, { db });
    expect(result).toMatchObject({ matched: true, categorySet: false, tagsSet: false, skippedAlreadySet: true });
  });

  it('is idempotent — a second call changes nothing', () => {
    const id = insertMsg();
    applyAutoTagRules(id, { db });
    const first = read(id);
    const second = applyAutoTagRules(id, { db });
    expect(second.skippedAlreadySet).toBe(true);
    expect(read(id)).toEqual(first);
  });

  it('writes nothing under dryRun but still reports what it would do', () => {
    const id = insertMsg();
    const result = applyAutoTagRules(id, { db }, { dryRun: true });
    expect(result).toMatchObject({ matched: true, categorySet: true, tagsSet: true });
    expect(read(id).category).toBeNull();
    expect(read(id).categoryAutoTaggedAt).toBeNull();
  });
});

describe('applyAutoTagRules — guards', () => {
  let db: TestDb;
  let typeId: number;
  let now: number;

  beforeEach(() => {
    db = makeTestDb();
    now = Date.now();
    db.insert(banks).values({ slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'x', createdAt: now }).run();
    const [type] = db.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'T', pattern: 'x', fieldMap: '{}',
      fromAccount: 'Main Card', toAccount: 'Fooddash', cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: false,
      sampleSms: 's', createdAt: now, updatedAt: now,
    }).returning({ id: messageTypes.id }).all();
    typeId = type.id;
    db.insert(autoTagRules).values({
      messageTypeId: typeId, fromAccount: 'Main Card', toAccount: 'Fooddash',
      category: '🍽️ Takeout', tags: null, createdAt: now, updatedAt: now,
    }).run();
  });

  function insertMsg(overrides: Partial<typeof messages.$inferInsert> = {}): number {
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: '2031-06-01T10:00:00+03:00', receivedAt: now,
      smsBody: 'sms', source: 'webhook', dedupKey: `key-${Math.random()}`,
      status: 'pending_review', typeId, createdAt: now,
      ...overrides,
    }).returning({ id: messages.id }).all();
    return row.id;
  }

  const read = (id: number) => db.select().from(messages).where(eq(messages.id, id)).get()!;

  it('no-ops for a message that does not exist', () => {
    expect(applyAutoTagRules(99999, { db }).matched).toBe(false);
  });

  it('no-ops for a message with no type', () => {
    const id = insertMsg({ typeId: null, status: 'pending_triage' });
    expect(applyAutoTagRules(id, { db }).matched).toBe(false);
  });

  it.each(['pending_review', 'auto_approved', 'post_failed'] as const)('seeds a %s message', (status) => {
    const id = insertMsg({ status });
    expect(applyAutoTagRules(id, { db }).categorySet).toBe(true);
  });

  it.each(['staged', 'approved', 'rejected', 'ignored', 'duplicate', 'edit_failed', 'deleted'] as const)(
    'refuses to seed a %s message',
    (status) => {
      const id = insertMsg({ status });
      expect(applyAutoTagRules(id, { db }).matched).toBe(false);
      expect(read(id).category).toBeNull();
    },
  );

  // The load-bearing half of the status guard: an auto-approve row is
  // INSERTed as 'auto_approved' and posts afterwards, so status alone cannot
  // tell "about to post" from "already posted".
  it('refuses to seed an auto_approved message that already has a Firefly transaction', () => {
    const id = insertMsg({ status: 'auto_approved', fireflyTransactionId: '3591' });
    expect(applyAutoTagRules(id, { db }).matched).toBe(false);
    expect(read(id).category).toBeNull();
  });

  it('produces the same result through a pre-built AutoTagContext as without one', () => {
    const withoutCtx = insertMsg();
    applyAutoTagRules(withoutCtx, { db });

    const withCtx = insertMsg();
    applyAutoTagRules(withCtx, { db }, { ctx: buildAutoTagContext(db) });

    expect(read(withCtx).category).toBe(read(withoutCtx).category);
    expect(read(withCtx).category).toBe('🍽️ Takeout');
  });
});
