import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import * as schema from '../db/schema.js';
import { banks, messageTypes, cardAccounts, messages, autoTagRules, settings } from '../db/schema.js';
import { applyAutoTagRulesToPosted } from './actions.js';
import { applyAutoTagRules } from './auto-tag.js';

// HDD-TODO #209 — auto-tag rules applied to already-posted rows, re-pushed
// through editPostedMessage. Same in-memory harness as auto-tag-seed.test.ts,
// same fetch stub shape as actions.test.ts's editPostedMessage suite (a GET
// of the group precedes every PUT).
const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), '../db/migrations');

function makeTestDb() {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder });
  return db;
}

const ok = { ok: true, text: async () => JSON.stringify({ data: { id: 'ff-1' } }) } as Response;
const rejected = {
  ok: false, status: 422, statusText: 'Unprocessable Entity', text: async () => 'validation error',
} as Response;
const group = {
  ok: true,
  text: async () => JSON.stringify({ data: { id: 'ff-1', attributes: { transactions: [{ transaction_journal_id: '1', order: 0 }] } } }),
} as Response;

const sentPayload = (from: string, to: string) =>
  JSON.stringify({ transactions: [{ type: 'withdrawal', source_name: from, destination_name: to }] });

describe('applyAutoTagRulesToPosted', () => {
  let db: ReturnType<typeof makeTestDb>;
  let typeId: number;
  let fetchMock: ReturnType<typeof vi.fn>;
  let put: ReturnType<typeof vi.fn>;
  const now = Date.now();

  beforeEach(() => {
    db = makeTestDb();
    db.insert(banks).values({ slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'ExampleBank', createdAt: now }).run();
    [{ id: typeId }] = db.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'Card purchase', pattern: 'x', fieldMap: '{}',
      fromAccount: null, toAccount: null, cardResolvesSide: 'source', direction: 'withdrawal',
      autoApprove: false, sampleSms: 's', createdAt: now, updatedAt: now,
    }).returning({ id: messageTypes.id }).all();
    db.insert(cardAccounts).values({
      bankSlug: 'example-bank', kind: 'card', identifier: '1234', accountName: 'Main Card', createdAt: now,
    }).run();
    db.insert(autoTagRules).values({
      messageTypeId: typeId, fromAccount: 'Main Card', toAccount: 'Supermart',
      category: 'Groceries', tags: JSON.stringify(['Reconcilable']), createdAt: now, updatedAt: now,
    }).run();
    db.insert(settings).values({ id: 1, fireflyUrl: 'http://firefly.test', fireflyToken: 't', updatedAt: now }).run();

    put = vi.fn().mockResolvedValue(ok);
    fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      (init?.method ?? 'GET') === 'GET' ? group : put(url, init));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());
  // #262 — Firefly writes only (a GET of the accounts list or a group is a read).
  const writes = () => fetchMock.mock.calls.filter(([, init]) => ((init as RequestInit | undefined)?.method ?? 'GET') !== 'GET');

  function insertMsg(over: Partial<typeof messages.$inferInsert> = {}): number {
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: '2031-06-01T10:00:00+03:00', receivedAt: now,
      smsBody: 'sms', source: 'webhook', dedupKey: `k-${Math.random()}`,
      status: 'approved', typeId, fireflyTransactionId: 'ff-1',
      extractedAmount: '10.000', extractedCurrency: 'JOD',
      extractedCard: '1234', extractedToAccount: 'Supermart', createdAt: now,
      // What the original post sent — matches today's resolution by default.
      fireflyRequestPayload: sentPayload('Main Card', 'Supermart'),
      ...over,
    }).returning({ id: messages.id }).all();
    return row.id;
  }
  const read = (id: number) => db.select().from(messages).where(eq(messages.id, id)).get()!;

  it('dry run reports every outcome in request order, writes nothing and never calls Firefly', async () => {
    const change = insertMsg();
    const noMatch = insertMsg({ extractedToAccount: 'Other Shop' });
    const alreadySet = insertMsg({ category: 'Mine', tags: JSON.stringify(['mine']) });
    const split = insertMsg({ splits: JSON.stringify([{ amount: '4.000', note: '', category: null, tags: [] }, { amount: null, note: '', category: null, tags: [] }]) });
    const unposted = insertMsg({ fireflyTransactionId: null });
    const deleted = insertMsg({ status: 'deleted' });
    const editFailed = insertMsg({ status: 'edit_failed' });

    const results = await applyAutoTagRulesToPosted(
      [editFailed, change, noMatch, alreadySet, split, unposted, deleted, 999999], true, { db },
    );

    expect(results).toEqual([
      { id: editFailed, outcome: 'will_change', category: 'Groceries', tags: ['Reconcilable'], accountChanges: [] },
      { id: change, outcome: 'will_change', category: 'Groceries', tags: ['Reconcilable'], accountChanges: [] },
      { id: noMatch, outcome: 'no_match', category: null, tags: [], accountChanges: [] },
      { id: alreadySet, outcome: 'already_set', category: null, tags: [], accountChanges: [] },
      { id: split, outcome: 'split', category: null, tags: [], accountChanges: [] },
      { id: unposted, outcome: 'not_posted', category: null, tags: [], accountChanges: [] },
      { id: deleted, outcome: 'not_posted', category: null, tags: [], accountChanges: [] },
      { id: 999999, outcome: 'not_found', category: null, tags: [], accountChanges: [] },
    ]);
    expect(writes()).toEqual([]); // #262: a GET of the accounts list is allowed
    expect(read(change).category).toBeNull();
    expect(read(change).tags).toBeNull();
    expect(read(editFailed).status).toBe('edit_failed');
  });

  it('a changed card mapping since posting shows up as a from change; dry run calls nothing', async () => {
    // Posted while the card resolved to another account; it resolves to Main Card now.
    const id = insertMsg({ fireflyRequestPayload: sentPayload('Old Card', 'Supermart') });
    const [result] = await applyAutoTagRulesToPosted([id], true, { db });

    expect(result.outcome).toBe('will_change');
    expect(result.accountChanges).toEqual([{ side: 'from', before: 'Old Card', after: 'Main Card' }]);
    expect(writes()).toEqual([]); // #262: a GET of the accounts list is allowed
    expect(read(id).fireflyRequestPayload).toBe(sentPayload('Old Card', 'Supermart'));
  });

  it('no stored payload reports both sides with an unknown before', async () => {
    const id = insertMsg({ fireflyRequestPayload: null });
    const [result] = await applyAutoTagRulesToPosted([id], true, { db });
    expect(result.accountChanges).toEqual([
      { side: 'from', before: null, after: 'Main Card' },
      { side: 'to', before: null, after: 'Supermart' },
    ]);
  });

  it('reports failed in dry run when the payload cannot be built (Firefly unconfigured)', async () => {
    db.delete(settings).run();
    const id = insertMsg();
    const [result] = await applyAutoTagRulesToPosted([id], true, { db });
    expect(result).toMatchObject({ id, outcome: 'failed', accountChanges: [] });
    expect(result.error).toContain('not configured');
  });

  it('applies: writes values with provenance and re-pushes them to the existing transaction', async () => {
    const id = insertMsg();
    const [result] = await applyAutoTagRulesToPosted([id], false, { db });

    expect(result).toEqual({ id, outcome: 'applied', category: 'Groceries', tags: ['Reconcilable'], accountChanges: [] });
    const row = read(id);
    expect(row.status).toBe('approved');
    expect(row.category).toBe('Groceries');
    expect(row.tags).toBe(JSON.stringify(['Reconcilable']));
    expect(row.categoryAutoTaggedAt).not.toBeNull();
    expect(row.tagsAutoTaggedAt).not.toBeNull();

    const [url, init] = put.mock.calls[0];
    expect(url).toBe('http://firefly.test/api/v1/transactions/ff-1');
    expect(init.method).toBe('PUT');
    const tx = JSON.parse(init.body).transactions[0];
    expect(tx.category_name).toBe('Groceries');
    expect(tx.tags).toEqual(['Reconcilable']);
  });

  it('never clobbers: an existing category stays, only the empty tags are written', async () => {
    const id = insertMsg({ category: 'Mine' });
    const [result] = await applyAutoTagRulesToPosted([id], false, { db });

    expect(result).toEqual({ id, outcome: 'applied', category: null, tags: ['Reconcilable'], accountChanges: [] });
    const row = read(id);
    expect(row.category).toBe('Mine');
    expect(row.categoryAutoTaggedAt).toBeNull();
    expect(row.tagsAutoTaggedAt).not.toBeNull();
    expect(JSON.parse(put.mock.calls[0][1].body).transactions[0].category_name).toBe('Mine');
  });

  it('leaves split rows untouched on a live run', async () => {
    const splits = JSON.stringify([{ amount: '4.000', note: '', category: null, tags: [] }, { amount: null, note: '', category: null, tags: [] }]);
    const id = insertMsg({ splits });
    const [result] = await applyAutoTagRulesToPosted([id], false, { db });

    expect(result.outcome).toBe('split');
    expect(fetchMock).not.toHaveBeenCalled();
    const row = read(id);
    expect(row.category).toBeNull();
    expect(row.tags).toBeNull();
    expect(row.splits).toBe(splits);
  });

  it('malformed stored splits follow the payload builder: reported failed with its error, nothing written or sent', async () => {
    const bad = insertMsg({ splits: '{not json' });
    const empty = insertMsg({ splits: '' });
    const onePart = insertMsg({ splits: JSON.stringify([{ amount: null, note: '', category: null, tags: [] }]) });

    for (const dryRun of [true, false]) {
      const results = await applyAutoTagRulesToPosted([bad, empty, onePart], dryRun, { db });
      expect(results.map((r) => r.outcome)).toEqual(['failed', 'failed', 'failed']);
      expect(results[0].error).toBe('Stored split value is not valid JSON');
      expect(results[2].error).toContain('at least 2 parts');
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(read(bad).category).toBeNull();
    expect(read(bad).status).toBe('approved');
  });

  it('a Firefly failure on one row is reported and the next row still applies', async () => {
    const first = insertMsg();
    const second = insertMsg();
    put.mockResolvedValueOnce(rejected).mockResolvedValueOnce(ok);

    const results = await applyAutoTagRulesToPosted([first, second], false, { db });

    expect(results[0]).toMatchObject({ id: first, outcome: 'failed', category: 'Groceries', accountChanges: [] });
    expect(results[0].error).toContain('422');
    expect(read(first).status).toBe('edit_failed');
    // Same as a manual edit-posted save: the local value stands.
    expect(read(first).category).toBe('Groceries');
    expect(results[1]).toEqual({ id: second, outcome: 'applied', category: 'Groceries', tags: ['Reconcilable'], accountChanges: [] });
    expect(read(second).status).toBe('approved');
  });

  it('a posted auto_approved row previews as will_change, then applies and becomes approved', async () => {
    const id = insertMsg({ status: 'auto_approved' });
    const [dry] = await applyAutoTagRulesToPosted([id], true, { db });
    expect(dry.outcome).toBe('will_change');
    expect(writes()).toEqual([]); // #262: a GET of the accounts list is allowed

    const [live] = await applyAutoTagRulesToPosted([id], false, { db });
    expect(live).toEqual({ id, outcome: 'applied', category: 'Groceries', tags: ['Reconcilable'], accountChanges: [] });
    expect(put).toHaveBeenCalledTimes(1);
    expect(read(id).status).toBe('approved');
    expect(read(id).category).toBe('Groceries');
  });

  it('the default (seed) guard still refuses posted rows; only the posted opt-in reaches them', () => {
    const id = insertMsg();
    expect(applyAutoTagRules(id, { db }).matched).toBe(false);
    const posted = applyAutoTagRules(id, { db }, { posted: true });
    expect(posted.categorySet).toBe(true);
    // posted mode never writes on its own, even without dryRun.
    expect(read(id).category).toBeNull();
  });
});
