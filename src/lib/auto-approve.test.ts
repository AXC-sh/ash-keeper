// HDD-TODO #256, #278 — auto approve on a Rule (rules row).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { eq } from 'drizzle-orm';
import * as schema from '../db/schema.js';
import { banks, messageTypes, messages, settings, rules } from '../db/schema.js';
import { addAlias as addAliasRow, addTagLine, ensureRule } from './test-rules.js';
import { loadAliases } from './rules.js';
import { ingest } from './pipeline.js';
import { findAutoApproveRule, attachAutoApproveTrail, findWaitingForRule } from './auto-approve.js';
import {
  rematchTriageMessage, reevaluatePendingTriage, sendPostedMessageToReview, deletePostedMessage, MessageNotPostedError,
  approveMessage, editMessage, rematchMessage, rejectMessage, retryFailedPosts, approveWaitingForRule, bulkApproveMessages,
} from './actions.js';
import { attachResolvedFrom, attachResolvedTo } from './resolve-accounts.js';
import { clearAccountTypeCache } from './dynamic-direction.js';

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), '../db/migrations');

function makeTestDb() {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder });
  return db;
}
type Db = ReturnType<typeof makeTestDb>;

const TS = '2031-06-06T10:32:00+03:00';
const PATTERN = String.raw`Paid (?<amount>[\d.,]+) (?<currency>[A-Z]{3}) to (?<to_account>[A-Z ]+?) from (?<from_account>[A-Z ]+)$`;
const sms = (amount: string, to = 'SAMPLE SHOP', currency = 'JOD', from = 'SAMPLE PAYER') =>
  `Paid ${amount} ${currency} to ${to} from ${from}`;

function seed(db: Db, opts: { direction?: 'withdrawal' | 'deposit' | 'dynamic' } = {}) {
  const now = Date.now();
  db.insert(banks).values({ slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'x', createdAt: now }).run();
  const [type] = db.insert(messageTypes).values({
    bankSlug: 'example-bank', name: 'Transfer out', pattern: PATTERN,
    fieldMap: JSON.stringify({ amount: 'amount', currency: 'currency', to_account: 'to_account', from_account: 'from_account' }),
    fromAccount: 'Main Account', toAccount: null, cardResolvesSide: 'none',
    direction: opts.direction ?? 'withdrawal', autoApprove: false,
    sampleSms: sms('1.000'), createdAt: now, updatedAt: now,
  }).returning().all();
  db.insert(settings).values({ id: 1, fireflyUrl: 'http://firefly.test', fireflyToken: 'tok', updatedAt: now }).run();
  return type;
}

// #278 — returns the alias's Rule id; addRule turns that Rule's approve on.
function addAlias(db: Db, original: string, alias: string): number {
  return addAliasRow(db, original, alias).ruleId;
}

function addRule(db: Db, ruleId: number, extra: { maxAmount?: string | null; enabled?: boolean } = {}): number {
  db.update(rules).set({ autoApprove: extra.enabled ?? true, autoApproveMaxAmount: extra.maxAmount ?? null })
    .where(eq(rules.id, ruleId)).run();
  return ruleId;
}

function msgRow(db: Db, typeId: number, fields: Partial<typeof messages.$inferInsert> = {}) {
  const [row] = db.insert(messages).values({
    bankSlug: 'example-bank', smsTs: TS, receivedAt: 1, smsBody: 'x', source: 'webhook',
    dedupKey: `k-${Math.random()}`, status: 'pending_review', typeId,
    extractedAmount: '10.000', extractedCurrency: 'JOD', extractedToAccount: 'SAMPLE SHOP',
    createdAt: 1, ...fields,
  }).returning().all();
  return row;
}

// Routes the mocked fetch: accounts list (empty → dynamic undecidable),
// transaction POST/DELETE → success.
function mockFirefly() {
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/api/v1/accounts')) {
      return { ok: true, status: 200, statusText: 'OK', text: async () => JSON.stringify({ data: [] }) } as Response;
    }
    if (init?.method === 'DELETE') return { ok: true, status: 204, text: async () => '' } as Response;
    return { ok: true, status: 200, text: async () => JSON.stringify({ data: { id: 'ff-1' } }) } as Response;
  });
  vi.stubGlobal('fetch', f);
  return f;
}
const posts = (f: ReturnType<typeof mockFirefly>) =>
  f.mock.calls.filter(([url, init]) => String(url).includes('/api/v1/transactions') && init?.method === 'POST');

describe('findAutoApproveRule', () => {
  let db: Db;
  let typeId: number;
  beforeEach(() => { db = makeTestDb(); typeId = seed(db).id; });

  it('matches an alias on the To side', () => {
    const rule = addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'));
    const m = findAutoApproveRule(msgRow(db, typeId), db);
    expect(m).toMatchObject({ side: 'to', rule: { id: rule } });
  });

  it('matches an alias on the From side', () => {
    const rule = addRule(db, addAlias(db, 'Main Account', 'Household Account'));
    const m = findAutoApproveRule(msgRow(db, typeId), db);
    expect(m).toMatchObject({ side: 'from', rule: { id: rule } });
  });

  // #278 Q4 (owner): "Yes, any matching name" — a Rule with no SMS
  // names approves a row whose resolved To (or From) is its name.
  it('a Rule with no SMS names approves a row whose resolved name equals it (Q4)', () => {
    const toRule = addRule(db, ensureRule(db, 'SAMPLE SHOP'));
    expect(findAutoApproveRule(msgRow(db, typeId), db)).toMatchObject({ side: 'to', rule: { id: toRule } });
    db.update(rules).set({ autoApprove: false }).where(eq(rules.id, toRule)).run();
    const fromRule = addRule(db, ensureRule(db, 'Main Account'));
    expect(findAutoApproveRule(msgRow(db, typeId), db)).toMatchObject({ side: 'from', rule: { id: fromRule } });
  });

  it('skips a disabled rule', () => {
    addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'), { enabled: false });
    addRule(db, addAlias(db, 'OTHER SHOP', 'Other Bakery'));
    expect(findAutoApproveRule(msgRow(db, typeId), db)).toEqual({ reason: 'no auto-approve Rule for the names on this message' });
  });

  // #280 — Rules with approve off (aliases, tag lines) don't make every message run the matcher.
  it('stops early when no Rule has approve on', () => {
    addAlias(db, 'SAMPLE SHOP', 'Sample Bakery');
    addRule(db, addAlias(db, 'OTHER SHOP', 'Other Bakery'), { enabled: false });
    expect(findAutoApproveRule(msgRow(db, typeId), db)).toEqual({ reason: 'no auto-approve rules' });
  });

  it('accepts an amount equal to the cap, at a different scale', () => {
    addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'), { maxAmount: '10' });
    expect('rule' in findAutoApproveRule(msgRow(db, typeId, { extractedAmount: '10.000' }), db)).toBe(true);
  });

  it('rejects an amount over the cap by one minor unit', () => {
    addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'), { maxAmount: '10.000' });
    const m = findAutoApproveRule(msgRow(db, typeId, { extractedAmount: '10.001' }), db);
    expect(m).toEqual({ reason: 'amount 10.001 is over the cap 10.000' });
  });

  it('rejects a non-decimal amount, even with no cap', () => {
    addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'));
    const m = findAutoApproveRule(msgRow(db, typeId, { extractedAmount: '1,250.000' }), db);
    expect(m).toEqual({ reason: 'amount is not a plain decimal' });
  });

  it('rejects a foreign currency and a missing currency', () => {
    addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'));
    expect(findAutoApproveRule(msgRow(db, typeId, { extractedCurrency: 'USD' }), db)).toEqual({ reason: 'currency is not JOD' });
    expect(findAutoApproveRule(msgRow(db, typeId, { extractedCurrency: null }), db)).toEqual({ reason: 'currency is not JOD' });
  });

  it('accepts a currency name that the currency overrides map to the base currency', () => {
    db.insert(schema.currencyOverrides).values({ rawText: 'دينار', isoCode: 'JOD', createdAt: 1, updatedAt: 1 }).run();
    addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'));
    expect('rule' in findAutoApproveRule(msgRow(db, typeId, { extractedCurrency: 'دينار' }), db)).toBe(true);
  });

  it('no alias on either side: no match', () => {
    addRule(db, addAlias(db, 'OTHER SHOP', 'Other Bakery'));
    expect(findAutoApproveRule(msgRow(db, typeId), db)).toEqual({ reason: 'no auto-approve Rule for the names on this message' });
  });
});

describe('ingest with an auto-approve rule', () => {
  let db: Db;
  beforeEach(() => { db = makeTestDb(); clearAccountTypeCache(); });
  afterEach(() => vi.unstubAllGlobals());

  it('a matching SMS lands auto_approved with the rule id and posts to Firefly', async () => {
    seed(db);
    const rule = addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'), { maxAmount: '20' });
    const f = mockFirefly();
    const result = await ingest({ bank: 'example-bank', ts: TS, sms: sms('12.500') }, { db });
    expect(result.outcome).toBe('auto_approved');
    const msg = db.select().from(messages).where(eq(messages.id, (result as { messageId: number }).messageId)).get()!;
    expect(msg).toMatchObject({ status: 'auto_approved', autoApproveRuleId: rule, fireflyTransactionId: 'ff-1' });
    expect(posts(f)).toHaveLength(1);
    expect(JSON.parse(posts(f)[0][1]!.body as string).transactions[0].destination_name).toBe('Sample Bakery');
  });

  it('a non-matching SMS (over the cap) stays pending_review and posts nothing', async () => {
    seed(db);
    addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'), { maxAmount: '5' });
    const f = mockFirefly();
    const result = await ingest({ bank: 'example-bank', ts: TS, sms: sms('12.500') }, { db });
    expect(result.outcome).toBe('pending_review');
    const msg = db.select().from(messages).where(eq(messages.id, (result as { messageId: number }).messageId)).get()!;
    expect(msg).toMatchObject({ status: 'pending_review', autoApproveRuleId: null });
    expect(posts(f)).toHaveLength(0);
  });

  it('Dynamic undecidable: lands pending_review with no rule id, nothing posted', async () => {
    seed(db, { direction: 'dynamic' });
    addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'));
    const f = mockFirefly();
    const result = await ingest({ bank: 'example-bank', ts: TS, sms: sms('3.000') }, { db });
    const msg = db.select().from(messages).where(eq(messages.id, (result as { messageId: number }).messageId)).get()!;
    expect(msg).toMatchObject({ status: 'pending_review', autoApproveRuleId: null });
    // The rule did fire: autoPost looked up account types to decide the direction.
    expect(f.mock.calls.some(([url]) => String(url).includes('/api/v1/accounts'))).toBe(true);
    expect(posts(f)).toHaveLength(0);
  });
});

describe('triage re-match with an auto-approve rule', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a triage row that now classifies and matches is auto-approved and posted', async () => {
    const db = makeTestDb();
    seed(db);
    const rule = addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'));
    const f = mockFirefly();
    const [row] = db.insert(messages).values({
      bankSlug: 'example-bank', smsTs: TS, receivedAt: 1, smsBody: sms('7.000'), source: 'webhook',
      dedupKey: 'k-triage', status: 'pending_triage', createdAt: 1,
    }).returning().all();
    const result = await rematchTriageMessage(row.id, { db });
    expect(result.status).toBe('auto_approved');
    const msg = db.select().from(messages).where(eq(messages.id, row.id)).get()!;
    expect(msg).toMatchObject({ status: 'auto_approved', autoApproveRuleId: rule, fireflyTransactionId: 'ff-1' });
    expect(posts(f)).toHaveLength(1);
  });
});

// A sweep reads its triage list once; rows can leave Triage before it reaches them.
describe('stale triage sweep', () => {
  let db: Db;
  let f: ReturnType<typeof mockFirefly>;
  const triageRow = (n: number) => db.insert(messages).values({
    bankSlug: 'example-bank', smsTs: TS, receivedAt: 1, smsBody: sms('7.000'), source: 'webhook',
    dedupKey: `k-sweep-${n}`, status: 'pending_triage', createdAt: 1,
  }).returning().all()[0].id;
  const rowOf = (id: number) => db.select().from(messages).where(eq(messages.id, id)).get()!;
  beforeEach(() => {
    db = makeTestDb();
    seed(db);
    addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'));
    f = mockFirefly();
    const inner = f.getMockImplementation()!;
    let n = 0; // only the first transaction POST is slow
    f.mockImplementation(async (url, init) => {
      if (String(url).includes('/api/v1/transactions') && init?.method === 'POST' && n++ === 0) await new Promise(r => setTimeout(r, 30));
      return inner(url, init);
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('a row rematchTriageMessage posted meanwhile is not posted again', async () => {
    const r1 = triageRow(1), r2 = triageRow(2);
    const sweep = reevaluatePendingTriage('example-bank', { db }); // posts r1 (slow)
    await rematchTriageMessage(r2, { db });
    await sweep;
    expect(posts(f)).toHaveLength(2);
    expect(rowOf(r1).status).toBe('auto_approved');
    expect(rowOf(r2)).toMatchObject({ status: 'auto_approved', fireflyTransactionId: 'ff-1' });
  });

  it('two overlapping sweeps post each row once', async () => {
    const ids = [triageRow(1), triageRow(2), triageRow(3)];
    await Promise.all([reevaluatePendingTriage('example-bank', { db }), reevaluatePendingTriage('example-bank', { db })]);
    expect(posts(f)).toHaveLength(3);
    for (const id of ids) expect(rowOf(id).status).toBe('auto_approved');
  });

  it('a row that left Triage mid-sweep is not touched', async () => {
    triageRow(1);
    const r2 = triageRow(2);
    const sweep = reevaluatePendingTriage('example-bank', { db });
    db.update(messages).set({ status: 'approved', fireflyTransactionId: 'human-1', extractedAmount: '55.000' })
      .where(eq(messages.id, r2)).run();
    await sweep;
    expect(posts(f)).toHaveLength(1);
    expect(rowOf(r2)).toMatchObject({ status: 'approved', fireflyTransactionId: 'human-1', extractedAmount: '55.000' });
  });
});

describe('Send back / Delete of a rule-approved posted row', () => {
  let db: Db;
  let typeId: number;
  let rule: number;
  beforeEach(() => {
    db = makeTestDb();
    typeId = seed(db).id;
    rule = addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('send back deletes on Firefly, returns to pending_review and clears the rule id', async () => {
    const f = mockFirefly();
    const { id } = msgRow(db, typeId, { status: 'auto_approved', autoApproveRuleId: rule, fireflyTransactionId: 'ff-9' });
    await sendPostedMessageToReview(id, { db });
    expect(f.mock.calls.some(([url, init]) => String(url).endsWith('/transactions/ff-9') && init?.method === 'DELETE')).toBe(true);
    expect(db.select().from(messages).where(eq(messages.id, id)).get()).toMatchObject({
      status: 'pending_review', autoApproveRuleId: null, fireflyTransactionId: null,
    });
  });

  it('delete marks the row deleted', async () => {
    mockFirefly();
    const { id } = msgRow(db, typeId, { status: 'auto_approved', autoApproveRuleId: rule, fireflyTransactionId: 'ff-9' });
    await deletePostedMessage(id, { db });
    expect(db.select().from(messages).where(eq(messages.id, id)).get()!.status).toBe('deleted');
  });

  it('a template auto-approved row (no rule id) is still refused', async () => {
    mockFirefly();
    const { id } = msgRow(db, typeId, { status: 'auto_approved', fireflyTransactionId: 'ff-9' });
    await expect(sendPostedMessageToReview(id, { db })).rejects.toThrow(MessageNotPostedError);
    await expect(deletePostedMessage(id, { db })).rejects.toThrow(MessageNotPostedError);
  });
});

describe('list trail fields', () => {
  it('carries aliasedTo/aliasedFrom, autoTagged and autoApproveRule', () => {
    const db = makeTestDb();
    const type = seed(db);
    const rule = addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'), { maxAmount: '15.000' });
    const a = msgRow(db, type.id, { status: 'auto_approved', autoApproveRuleId: rule, tagsAutoTaggedAt: 5 });
    const b = msgRow(db, type.id, { extractedToAccount: 'UNALIASED' });
    const shaped = [a, b].map((m) => ({
      ...m,
      typeFromAccount: type.fromAccount, typeToAccount: type.toAccount, typeCardResolvesSide: type.cardResolvesSide,
      typeDirection: type.direction, typeFromAccountMappingId: null, typeToAccountMappingId: null,
    }));
    const overrides = loadAliases(db);
    const rows = attachAutoApproveTrail(attachResolvedTo(attachResolvedFrom(shaped, [], overrides), [], overrides), db);
    expect(rows[0]).toMatchObject({
      aliasedTo: { ruleId: rule, original: 'SAMPLE SHOP', alias: 'Sample Bakery' }, aliasedFrom: null,
      autoTagged: true, autoApproveRule: { id: rule, maxAmount: '15.000' },
    });
    expect(rows[1]).toMatchObject({ aliasedTo: null, autoTagged: false, autoApproveRule: null });
  });
});

// Review findings on #256.
describe('trail names the entry and the Auto Tag rule (finding 1)', () => {
  it('both sides aliased: autoApproveRule names the entry\'s own alias, autoTagRule the matched rule', () => {
    const db = makeTestDb();
    const type = seed(db);
    addAlias(db, 'SAMPLE SHOP', 'Sample Bakery');
    const fromAlias = addAlias(db, 'Main Account', 'Household Account');
    const rule = addRule(db, fromAlias);
    addTagLine(db, {
      messageTypeId: type.id, fromAccount: 'Household Account', toAccount: 'Sample Bakery',
      category: '🍽️ Takeout', tags: JSON.stringify(['food']),
    });
    const a = msgRow(db, type.id, { status: 'auto_approved', autoApproveRuleId: rule, categoryAutoTaggedAt: 5 });
    const shaped = [{
      ...a,
      typeFromAccount: type.fromAccount, typeToAccount: type.toAccount, typeCardResolvesSide: type.cardResolvesSide,
      typeDirection: type.direction, typeFromAccountMappingId: null, typeToAccountMappingId: null,
    }];
    const overrides = loadAliases(db);
    const [row] = attachAutoApproveTrail(attachResolvedTo(attachResolvedFrom(shaped, [], overrides), [], overrides), db);
    expect(row.aliasedTo).toMatchObject({ alias: 'Sample Bakery' });
    expect(row.autoApproveRule).toEqual({ id: rule, maxAmount: null, alias: 'Household Account' });
    expect(row.autoTagRule).toEqual({
      fromAccount: 'Household Account', toAccount: 'Sample Bakery', category: '🍽️ Takeout', tags: ['food'],
    });
  });
});

// #280 — an any-From line and an "only From X" line both match a message from
// X; the category comes from the From-specific one, so the trail credits it.
describe('trail credits the tag line the category came from', () => {
  it('only-From line over the older any-From line', () => {
    const db = makeTestDb();
    const type = seed(db);
    addTagLine(db, { messageTypeId: type.id, fromAccount: null, toAccount: 'SAMPLE SHOP', category: 'General', tags: JSON.stringify(['a']) });
    addTagLine(db, { messageTypeId: type.id, fromAccount: 'Main Account', toAccount: 'SAMPLE SHOP', category: 'Takeout', tags: JSON.stringify(['b']) });
    const a = msgRow(db, type.id, { categoryAutoTaggedAt: 5 });
    const shaped = [{
      ...a,
      typeFromAccount: type.fromAccount, typeToAccount: type.toAccount, typeCardResolvesSide: type.cardResolvesSide,
      typeDirection: type.direction, typeFromAccountMappingId: null, typeToAccountMappingId: null,
    }];
    const overrides = loadAliases(db);
    const [row] = attachAutoApproveTrail(attachResolvedTo(attachResolvedFrom(shaped, [], overrides), [], overrides), db);
    expect(row.autoTagRule).toEqual({ fromAccount: 'Main Account', toAccount: 'SAMPLE SHOP', category: 'Takeout', tags: ['a', 'b'] });
  });
});

describe('stale rule mark is cleared (finding 3)', () => {
  let db: Db;
  let typeId: number;
  let rule: number;
  beforeEach(() => {
    db = makeTestDb();
    typeId = seed(db).id;
    rule = addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'));
  });
  afterEach(() => vi.unstubAllGlobals());
  const ruleIdOf = (id: number) => db.select().from(messages).where(eq(messages.id, id)).get()!.autoApproveRuleId;

  it('editing a rejected rule row back to pending_review clears the rule id', () => {
    const { id } = msgRow(db, typeId, { status: 'rejected', autoApproveRuleId: rule });
    editMessage(id, { extractedAmount: '11.000' }, { db });
    expect(db.select().from(messages).where(eq(messages.id, id)).get()).toMatchObject({ status: 'pending_review', autoApproveRuleId: null });
  });

  it('a human Approve of a post_failed rule row clears the rule id', async () => {
    mockFirefly();
    const { id } = msgRow(db, typeId, { status: 'post_failed', autoApproveRuleId: rule });
    await approveMessage(id, { db });
    expect(ruleIdOf(id)).toBeNull();
  });

  it('a Settings retry that posts a rule row as approved clears the rule id', async () => {
    mockFirefly();
    const { id } = msgRow(db, typeId, { status: 'post_failed', autoApproveRuleId: rule });
    expect(await retryFailedPosts({ db })).toEqual({ retried: 1, stillFailed: 0 });
    expect(db.select().from(messages).where(eq(messages.id, id)).get()).toMatchObject({ status: 'approved', autoApproveRuleId: null });
  });
});

describe('retryFailedPosts obeys the entry (finding 4)', () => {
  let db: Db;
  let typeId: number;
  let rule: number;
  beforeEach(() => {
    db = makeTestDb();
    typeId = seed(db).id;
    rule = addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'), { maxAmount: '20' });
  });
  afterEach(() => vi.unstubAllGlobals());
  const statusOf = (id: number) => db.select().from(messages).where(eq(messages.id, id)).get()!.status;

  it('skips a row whose entry is now disabled', async () => {
    const f = mockFirefly();
    db.update(rules).set({ autoApprove: false }).run();
    const { id } = msgRow(db, typeId, { status: 'post_failed', autoApproveRuleId: rule });
    expect(await retryFailedPosts({ db })).toEqual({ retried: 0, stillFailed: 1 });
    expect(statusOf(id)).toBe('post_failed');
    expect(posts(f)).toHaveLength(0);
  });

  it('skips a row now over the entry\'s cap', async () => {
    const f = mockFirefly();
    const { id } = msgRow(db, typeId, { status: 'post_failed', autoApproveRuleId: rule, extractedAmount: '20.001' });
    expect(await retryFailedPosts({ db })).toEqual({ retried: 0, stillFailed: 1 });
    expect(statusOf(id)).toBe('post_failed');
    expect(posts(f)).toHaveLength(0);
  });

  it('skips a rule row no longer in the base currency', async () => {
    const f = mockFirefly();
    msgRow(db, typeId, { status: 'post_failed', autoApproveRuleId: rule, extractedCurrency: 'USD', computedBaseAmount: '7.000' });
    expect(await retryFailedPosts({ db })).toEqual({ retried: 0, stillFailed: 1 });
    expect(posts(f)).toHaveLength(0);
  });

  it('still retries rows with no rule id (template / human), even over that cap', async () => {
    const f = mockFirefly();
    const { id } = msgRow(db, typeId, { status: 'post_failed', extractedAmount: '99.000' });
    expect(await retryFailedPosts({ db })).toEqual({ retried: 1, stillFailed: 0 });
    expect(statusOf(id)).toBe('approved');
    expect(posts(f)).toHaveLength(1);
  });
});

// #257 — "Also approve these N waiting messages now?" after an add / switch-on.
describe('waiting rows for an entry', () => {
  let db: Db;
  let typeId: number;
  let rule: number;
  beforeEach(() => {
    db = makeTestDb();
    clearAccountTypeCache();
    typeId = seed(db).id;
    rule = addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'), { maxAmount: '15.000' });
  });
  afterEach(() => vi.unstubAllGlobals());
  const statusOf = (id: number) => db.select().from(messages).where(eq(messages.id, id)).get()!;

  it('counts matching pending_review rows only: not over-cap, other currency, other payee, other entry or other status', () => {
    const match = msgRow(db, typeId).id;
    msgRow(db, typeId, { extractedAmount: '15.001' });
    msgRow(db, typeId, { extractedCurrency: 'USD' });
    msgRow(db, typeId, { extractedToAccount: 'OTHER SHOP' });
    for (const status of ['post_failed', 'pending_triage', 'staged', 'approved'] as const) msgRow(db, typeId, { status });
    const other = addRule(db, addAlias(db, 'OTHER SHOP', 'Other Bakery'));
    expect(findWaitingForRule(rule, db)).toEqual([match]);
    expect(findWaitingForRule(other, db)).toHaveLength(1);
    db.update(rules).set({ autoApprove: false }).where(eq(rules.id, rule)).run();
    expect(findWaitingForRule(rule, db)).toEqual([]);
  });

  it('apply: posts matches like a new message, Dynamic undecidable back to Review, others untouched, second run posts nothing', async () => {
    const [dyn] = db.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'Either way', pattern: PATTERN, fieldMap: '{}', fromAccount: 'Main Account',
      cardResolvesSide: 'none', direction: 'dynamic', autoApprove: false, sampleSms: sms('1.000'), createdAt: 1, updatedAt: 1,
    }).returning().all();
    const f = mockFirefly();
    const a = msgRow(db, typeId).id;
    const b = msgRow(db, dyn.id).id;
    const over = msgRow(db, typeId, { extractedAmount: '20.000' }).id;
    const failed = msgRow(db, typeId, { status: 'post_failed' }).id;
    expect(await approveWaitingForRule(rule, { db })).toEqual({ approved: [a], failed: [], backToReview: [b] });
    expect(statusOf(a)).toMatchObject({ status: 'auto_approved', autoApproveRuleId: rule, fireflyTransactionId: 'ff-1' });
    expect(statusOf(b)).toMatchObject({ status: 'pending_review', autoApproveRuleId: null });
    expect(statusOf(over)).toMatchObject({ status: 'pending_review', autoApproveRuleId: null });
    expect(statusOf(failed).status).toBe('post_failed');
    expect(posts(f)).toHaveLength(1);
    expect(JSON.parse(posts(f)[0][1]!.body as string).transactions[0].destination_name).toBe('Sample Bakery');
    // Double click: the posted row is no longer pending_review.
    expect((await approveWaitingForRule(rule, { db })).approved).toEqual([]);
    expect(posts(f)).toHaveLength(1);
  });

  it('apply: Firefly down → post_failed, reported as failed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, statusText: 'Error', text: async () => 'down' }) as Response));
    const a = msgRow(db, typeId).id;
    expect(await approveWaitingForRule(rule, { db })).toEqual({ approved: [], failed: [a], backToReview: [] });
    expect(statusOf(a)).toMatchObject({ status: 'post_failed', autoApproveRuleId: rule });
  });
});

// #258 — one in-flight guard: two paths taking the same row while the first
// POST is still awaiting Firefly must POST it once.
describe('posting lock', () => {
  let db: Db;
  let typeId: number;
  let f: ReturnType<typeof mockFirefly>;
  beforeEach(() => {
    db = makeTestDb();
    typeId = seed(db).id;
    f = mockFirefly();
    const inner = f.getMockImplementation()!;
    // Hold every call long enough for a second caller to start meanwhile.
    f.mockImplementation(async (url, init) => { await new Promise(r => setTimeout(r, 20)); return inner(url, init); });
  });
  afterEach(() => vi.unstubAllGlobals());
  const statusOf = (id: number) => db.select().from(messages).where(eq(messages.id, id)).get()!;
  const BUSY = 'This message is already being posted';

  it('single approve unchanged', async () => {
    const a = msgRow(db, typeId).id;
    await approveMessage(a, { db });
    expect(posts(f)).toHaveLength(1);
    expect(statusOf(a)).toMatchObject({ status: 'approved', fireflyTransactionId: 'ff-1' });
  });

  it('two simultaneous approves: one POST, the second is refused', async () => {
    const a = msgRow(db, typeId).id;
    const [first, second] = await Promise.allSettled([approveMessage(a, { db }), approveMessage(a, { db })]);
    expect(posts(f)).toHaveLength(1);
    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({ status: 'rejected', reason: { message: BUSY } });
    expect(statusOf(a).status).toBe('approved');
    // The lock is released: a later approve is refused by status, not by the lock.
    await expect(approveMessage(a, { db })).rejects.toThrow("Message status 'approved' is not reviewable");
  });

  // Review fix on #258: a save landing while the POST is in flight would be
  // lost (the POST carries the old values) yet shown locally.
  it.each([
    ['edit', (a: number) => editMessage(a, { extractedAmount: '99.000' }, { db })],
    ['rematch', (a: number) => rematchMessage(a, { db })],
    ['reject', (a: number) => rejectMessage(a, { db })],
  ])('%s while approve is in flight is refused; row keeps approved values', async (_n, act) => {
    const a = msgRow(db, typeId).id;
    const approving = approveMessage(a, { db });
    expect(() => act(a)).toThrow(BUSY);
    await approving;
    expect(statusOf(a)).toMatchObject({ status: 'approved', extractedAmount: '10.000' });
  });

  it('approve while apply-waiting runs: one POST, the row stays the human\'s', async () => {
    const rule = addRule(db, addAlias(db, 'SAMPLE SHOP', 'Sample Bakery'));
    const a = msgRow(db, typeId).id;
    const approving = approveMessage(a, { db });
    expect(await approveWaitingForRule(rule, { db })).toEqual({ approved: [], failed: [], backToReview: [] });
    await approving;
    expect(posts(f)).toHaveLength(1);
    expect(statusOf(a)).toMatchObject({ status: 'approved', autoApproveRuleId: null });
  });

  it('approve while retryFailedPosts runs: one POST', async () => {
    const a = msgRow(db, typeId, { status: 'post_failed' }).id;
    const retrying = retryFailedPosts({ db });
    await expect(approveMessage(a, { db })).rejects.toThrow(BUSY);
    expect(await retrying).toEqual({ retried: 1, stillFailed: 0 });
    expect(posts(f)).toHaveLength(1);
  });

  it('retryFailedPosts skips a row approved after it read its list', async () => {
    const a = msgRow(db, typeId, { status: 'post_failed' }).id;
    const b = msgRow(db, typeId, { status: 'post_failed' }).id;
    const retrying = retryFailedPosts({ db }); // posting a
    await expect(approveMessage(b, { db })).resolves.toBeUndefined();
    expect(await retrying).toEqual({ retried: 1, stillFailed: 0 });
    expect(posts(f)).toHaveLength(2);
    expect([statusOf(a).status, statusOf(b).status]).toEqual(['approved', 'approved']);
  });

  it('approve while bulk approve runs: one POST', async () => {
    const a = msgRow(db, typeId).id;
    const bulk = bulkApproveMessages({ db }, [a]);
    await expect(approveMessage(a, { db })).rejects.toThrow(BUSY);
    expect(await bulk).toMatchObject({ sent: 1, failed: 0 });
    expect(posts(f)).toHaveLength(1);
  });

  it('bulk approve while an approve runs: one POST, counted as skipped in progress', async () => {
    const a = msgRow(db, typeId).id;
    const approving = approveMessage(a, { db });
    expect(await bulkApproveMessages({ db }, [a])).toEqual({ sent: 0, failed: 0, skipped: 1, skippedNeedsDirection: 0, skippedInProgress: 1 });
    await approving;
    expect(posts(f)).toHaveLength(1);
  });
});
