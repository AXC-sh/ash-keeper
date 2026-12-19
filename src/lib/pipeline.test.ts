import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import * as schema from '../db/schema.js';
import { banks, messageTypes, ignoreRules, messages, settings } from '../db/schema.js';
import { eq } from 'drizzle-orm';
import { ingest, BankNotFoundError, deriveManualTs } from './pipeline.js';

// ── test DB setup ──────────────────────────────────────────────────────────────

const migrationsFolder = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../db/migrations',
);

function makeTestDb() {
  const sqlite = new Database(':memory:');
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  const testDb = drizzle(sqlite, { schema });
  migrate(testDb, { migrationsFolder });
  return testDb;
}

// ── fixtures ───────────────────────────────────────────────────────────────────

const TS = '2031-06-06T10:32:00+03:00';
const PURCHASE_SMS = 'A Trx using Card XXXX1234 for JOD 42.500 at SUPERMART';
const PROMO_SMS = 'Get a personal loan offer at 6% — apply now';
const UNKNOWN_SMS = 'Your OTP is 482910';
const IGNORED_TYPE_SMS = 'ATM cash withdrawal of JOD 20.000 from account 5001234';

function seedDb(testDb: ReturnType<typeof makeTestDb>) {
  const now = Date.now();
  testDb.insert(banks).values({
    slug: 'example-bank', displayName: 'Example Bank',
    senderMatch: 'ExampleBank|EXAMPLEBANK', createdAt: now,
  }).run();
  testDb.insert(messageTypes).values({
    bankSlug: 'example-bank', name: 'Card purchase',
    pattern: String.raw`A Trx using Card XXXX(?<card>\d{4}) for (?<currency>[A-Z]{3}) (?<amount>[\d.,]+) at (?<merchant>.+)`,
    fieldMap: JSON.stringify({ card: 'card', currency: 'currency', amount: 'amount', merchant: null }),
    fromAccount: null, toAccount: null, cardResolvesSide: 'source',
    direction: 'withdrawal', autoApprove: false,
    sampleSms: PURCHASE_SMS, createdAt: now, updatedAt: now,
  }).run();
  testDb.insert(ignoreRules).values({
    bankSlug: 'example-bank', pattern: 'loan offer|personal loan|apply now',
    note: 'Promo', createdAt: now,
  }).run();
  testDb.insert(messageTypes).values({
    bankSlug: 'example-bank', name: 'ATM withdrawal (ignored type)',
    pattern: String.raw`ATM cash withdrawal of (?<currency>[A-Z]{3}) (?<amount>[\d.,]+) from account (?<from_account>\d+)`,
    fieldMap: JSON.stringify({ currency: 'currency', amount: 'amount', from_account: 'from_account' }),
    fromAccount: null, toAccount: null, cardResolvesSide: 'none',
    direction: 'withdrawal', autoApprove: false,
    ignored: true,
    sampleSms: IGNORED_TYPE_SMS, createdAt: now, updatedAt: now,
  }).run();
}

// ── tests ──────────────────────────────────────────────────────────────────────

describe('ingest pipeline', () => {
  let testDb: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    testDb = makeTestDb();
    seedDb(testDb);
  });

  it('routes a card purchase SMS to pending_review and extracts fields', async () => {
    const result = await ingest({ bank: 'example-bank', ts: TS, sms: PURCHASE_SMS }, { db: testDb });
    expect(result.outcome).toBe('pending_review');
    const msg = testDb.select().from(messages)
      .where(eq(messages.id, (result as { outcome: string; messageId: number }).messageId)).get();
    expect(msg?.status).toBe('pending_review');
    expect(msg?.extractedAmount).toBe('42.500');
    expect(msg?.extractedCurrency).toBe('JOD');
    expect(msg?.extractedCard).toBe('1234');
  });

  it('routes a promotional SMS to ignored', async () => {
    const result = await ingest({ bank: 'example-bank', ts: TS, sms: PROMO_SMS }, { db: testDb });
    expect(result.outcome).toBe('ignored');
    const msg = testDb.select().from(messages)
      .where(eq(messages.id, (result as { outcome: string; messageId: number }).messageId)).get();
    expect(msg?.status).toBe('ignored');
  });

  it('routes a message matching an ignored type to ignored, with no typeId attached', async () => {
    const result = await ingest({ bank: 'example-bank', ts: TS, sms: IGNORED_TYPE_SMS }, { db: testDb });
    expect(result.outcome).toBe('ignored');
    const msg = testDb.select().from(messages)
      .where(eq(messages.id, (result as { outcome: string; messageId: number }).messageId)).get();
    expect(msg?.status).toBe('ignored');
    expect(msg?.typeId).toBeNull();
    expect(msg?.extractedAmount).toBeNull();
  });

  it('routes an unrecognised SMS to pending_triage', async () => {
    const result = await ingest({ bank: 'example-bank', ts: TS, sms: UNKNOWN_SMS }, { db: testDb });
    expect(result.outcome).toBe('pending_triage');
  });

  it('returns duplicate on a repeated payload', async () => {
    await ingest({ bank: 'example-bank', ts: TS, sms: PURCHASE_SMS }, { db: testDb });
    const result = await ingest({ bank: 'example-bank', ts: TS, sms: PURCHASE_SMS }, { db: testDb });
    expect(result.outcome).toBe('duplicate');
    const rows = testDb.select().from(messages).all();
    expect(rows).toHaveLength(1);
  });

  // HDD-TODO #104 — the dedup lookup must exclude 'staged' (uncommitted
  // bulk-import) rows; without the status filter, a live webhook message
  // colliding with a not-yet-committed staged row was silently dropped as
  // a false duplicate.
  it('does not treat a staged (uncommitted bulk-import) row as a duplicate', async () => {
    const first = await ingest({ bank: 'example-bank', ts: TS, sms: PURCHASE_SMS }, { db: testDb });
    const firstId = (first as { messageId: number }).messageId;
    testDb.update(messages).set({ status: 'staged' }).where(eq(messages.id, firstId)).run();

    const second = await ingest({ bank: 'example-bank', ts: TS, sms: PURCHASE_SMS }, { db: testDb });
    expect(second.outcome).toBe('pending_review');
    const rows = testDb.select().from(messages).all();
    expect(rows).toHaveLength(2);
  });

  it('throws BankNotFoundError for an unknown bank slug', async () => {
    await expect(
      ingest({ bank: 'fake-bank', ts: TS, sms: PURCHASE_SMS }, { db: testDb }),
    ).rejects.toThrow(BankNotFoundError);
  });

  it('immediately posts to Firefly when a matched type has auto_approve enabled', async () => {
    const now = Date.now();
    testDb.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'Auto-approved purchase',
      pattern: String.raw`Auto Trx (?<amount>[\d.,]+) (?<currency>[A-Z]{3}) at (?<merchant>.+)`,
      fieldMap: JSON.stringify({ amount: 'amount', currency: 'currency', merchant: null }),
      fromAccount: 'Main Card', toAccount: null, cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: true,
      sampleSms: 'Auto Trx 10.000 JOD at CAFE', createdAt: now, updatedAt: now,
    }).run();
    testDb.insert(settings).values({
      id: 1, fireflyUrl: 'http://firefly.test', fireflyToken: 'tok', updatedAt: now,
    }).run();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-auto-1' } }),
    } as Response));

    const result = await ingest({ bank: 'example-bank', ts: TS, sms: 'Auto Trx 10.000 JOD at CAFE' }, { db: testDb });
    expect(result.outcome).toBe('auto_approved');

    const msg = testDb.select().from(messages)
      .where(eq(messages.id, (result as { messageId: number }).messageId)).get();
    // Stays 'auto_approved', not 'approved' — no human reviewed this row (§11)
    expect(msg?.status).toBe('auto_approved');
    expect(msg?.fireflyTransactionId).toBe('ff-auto-1');

    vi.unstubAllGlobals();
  });

  it('marks a manually-ingested message with source=manual', async () => {
    const result = await ingest({ bank: 'example-bank', ts: TS, sms: PURCHASE_SMS }, { db: testDb }, { isManual: true });
    const msg = testDb.select().from(messages)
      .where(eq(messages.id, (result as { messageId: number }).messageId)).get();
    expect(msg?.source).toBe('manual');
  });

  it('applies normal dedup to manual messages — real data, not a throwaway probe', async () => {
    await ingest({ bank: 'example-bank', ts: TS, sms: PURCHASE_SMS }, { db: testDb }, { isManual: true });
    const second = await ingest({ bank: 'example-bank', ts: TS, sms: PURCHASE_SMS }, { db: testDb }, { isManual: true });
    expect(second.outcome).toBe('duplicate');
    const rows = testDb.select().from(messages).all();
    expect(rows).toHaveLength(1);
  });

  // Deliberately does not start with "A Trx using Card..." — the seeded
  // 'Card purchase' type's pattern (merchant: `.+`, greedy) would otherwise
  // match first and swallow "on 23-Jul-2031 at 15:56" into its own merchant
  // capture before this type's own date/time groups ever get a chance.
  const DATED_SMS = 'Bill payment of JOD 6.510 to Fooddash on 23-Jul-2031 at 15:56';

  function seedDatedType(testDb: ReturnType<typeof makeTestDb>) {
    const now = Date.now();
    testDb.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'Dated bill payment',
      pattern: String.raw`Bill payment of (?<currency>[A-Z]{3}) (?<amount>[\d.,]+) to (?<merchant>\S+) on (?<date>\d{2}-[A-Za-z]{3}-\d{4}) at (?<time>\d{2}:\d{2})`,
      fieldMap: JSON.stringify({
        currency: 'currency', amount: 'amount', merchant: null,
        date: 'date', time: 'time',
      }),
      fromAccount: null, toAccount: null, cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: false,
      sampleSms: DATED_SMS, createdAt: now, updatedAt: now,
    }).run();
  }

  it('HDD-TODO #62 — a manual message with no supplied ts uses the date/time parsed out of the sms body, not Date.now()', async () => {
    seedDatedType(testDb);

    // '' is the sentinel the manual-message API route sends when the caller
    // (today, always — see ManualMessageDialog.tsx) supplies no ts.
    const result = await ingest(
      { bank: 'example-bank', ts: '', sms: DATED_SMS },
      { db: testDb },
      { isManual: true },
    );
    expect(result.outcome).toBe('pending_review');
    const msg = testDb.select().from(messages)
      .where(eq(messages.id, (result as { messageId: number }).messageId)).get();

    // The pasted date/time wins over "now" (#62) and lands in a real
    // +HH:MM-offset ISO string, not a `.toISOString()` Z/millis form (#52 —
    // the format that corrupted a real message's Firefly `date` field).
    expect(msg?.smsTs).toBe('2031-07-23T15:56:00+03:00');
    expect(msg?.extractedDate).toBe('23-Jul-2031');
    expect(msg?.extractedTime).toBe('15:56');
  });

  it('HDD-TODO #52 — a manual message with no supplied ts and no parseable date falls back to a correctly-offset "now", not a Z/millis toISOString()', async () => {
    const result = await ingest(
      { bank: 'example-bank', ts: '', sms: PURCHASE_SMS },
      { db: testDb },
      { isManual: true },
    );
    const msg = testDb.select().from(messages)
      .where(eq(messages.id, (result as { messageId: number }).messageId)).get();
    expect(msg?.smsTs).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+03:00$/);
  });

  it('HDD-TODO #62 side effect — two manual submissions of identical content-dated sms now dedup against each other (content-derived ts hashes the same)', async () => {
    seedDatedType(testDb);

    const first = await ingest({ bank: 'example-bank', ts: '', sms: DATED_SMS }, { db: testDb }, { isManual: true });
    const second = await ingest({ bank: 'example-bank', ts: '', sms: DATED_SMS }, { db: testDb }, { isManual: true });
    expect(first.outcome).toBe('pending_review');
    expect(second.outcome).toBe('duplicate');
    const rows = testDb.select().from(messages).all();
    expect(rows).toHaveLength(1);
  });

  it('#277 — a filled Date field wins over the date/time in the sms body; a webhook ts does not', async () => {
    seedDatedType(testDb);
    const typed = '2031-08-01T09:30:00+03:00';
    const manual = await ingest({ bank: 'example-bank', ts: typed, sms: DATED_SMS }, { db: testDb }, { isManual: true });
    const hook = await ingest({ bank: 'example-bank', ts: typed, sms: `${DATED_SMS} ` }, { db: testDb });
    const row = (r: typeof manual) => testDb.select().from(messages)
      .where(eq(messages.id, (r as { messageId: number }).messageId)).get()!;
    expect(row(manual)).toMatchObject({ smsTs: typed, extractedDate: '2031-08-01', extractedTime: '09:30' });
    expect(row(hook)).toMatchObject({ smsTs: typed, extractedDate: '23-Jul-2031', extractedTime: '15:56' });
  });

  it('posts to Firefly for a manual message when the matched type has auto_approve enabled, same as a webhook message', async () => {
    const now = Date.now();
    testDb.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'Auto-approved purchase',
      pattern: String.raw`Auto Trx (?<amount>[\d.,]+) (?<currency>[A-Z]{3}) at (?<merchant>.+)`,
      fieldMap: JSON.stringify({ amount: 'amount', currency: 'currency', merchant: null }),
      fromAccount: 'Main Card', toAccount: null, cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: true,
      sampleSms: 'Auto Trx 10.000 JOD at CAFE', createdAt: now, updatedAt: now,
    }).run();
    testDb.insert(settings).values({
      id: 1, fireflyUrl: 'http://firefly.test', fireflyToken: 'tok', updatedAt: now,
    }).run();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ data: { id: 'ff-manual-1' } }),
    } as Response));

    const result = await ingest(
      { bank: 'example-bank', ts: TS, sms: 'Auto Trx 10.000 JOD at CAFE' },
      { db: testDb },
      { isManual: true },
    );

    expect(result.outcome).toBe('auto_approved');

    const msg = testDb.select().from(messages)
      .where(eq(messages.id, (result as { messageId: number }).messageId)).get();
    expect(msg?.status).toBe('auto_approved');
    expect(msg?.source).toBe('manual');
    expect(msg?.fireflyTransactionId).toBe('ff-manual-1');

    vi.unstubAllGlobals();
  });

  it('item 9.10 (revised) — date/time automatically fall back to the received timestamp when the pattern captures nothing', async () => {
    const now = Date.now();
    testDb.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'No date in SMS',
      pattern: String.raw`Paid (?<amount>[\d.,]+) (?<currency>[A-Z]{3})`,
      fieldMap: JSON.stringify({ amount: 'amount', currency: 'currency' }),
      fromAccount: null, toAccount: null, cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: false,
      sampleSms: 'Paid 10.000 JOD', createdAt: now, updatedAt: now,
    }).run();

    const result = await ingest({ bank: 'example-bank', ts: TS, sms: 'Paid 10.000 JOD' }, { db: testDb });
    const msg = testDb.select().from(messages)
      .where(eq(messages.id, (result as { messageId: number }).messageId)).get();

    // TS = '2031-06-06T10:32:00+03:00' — sliced directly, not round-tripped
    // through Date/toISOString, so the original local wall-clock time is
    // preserved rather than shifted to UTC.
    expect(msg?.extractedDate).toBe('2031-06-06');
    expect(msg?.extractedTime).toBe('10:32');
  });

  it('a tagged Date/Time value in the SMS always wins over the received timestamp', async () => {
    const now = Date.now();
    testDb.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'Date/time tagged',
      pattern: String.raw`Paid (?<amount>[\d.,]+) (?<currency>[A-Z]{3}) on (?<date>\d{4}-\d{2}-\d{2}) at (?<time>\d{2}:\d{2})`,
      fieldMap: JSON.stringify({ amount: 'amount', currency: 'currency', date: 'date', time: 'time' }),
      fromAccount: null, toAccount: null, cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: false,
      sampleSms: 'Paid 10.000 JOD on 2020-01-01 at 08:15', createdAt: now, updatedAt: now,
    }).run();

    const sms = 'Paid 10.000 JOD on 2020-01-01 at 08:15';
    const result = await ingest({ bank: 'example-bank', ts: TS, sms }, { db: testDb });
    const msg = testDb.select().from(messages)
      .where(eq(messages.id, (result as { messageId: number }).messageId)).get();

    // TS (the received timestamp, 2031-06-06T10:32) is a completely
    // different date/time than the tagged values — confirms the fallback
    // never overrides a value the pattern actually captured.
    expect(msg?.extractedDate).toBe('2020-01-01');
    expect(msg?.extractedTime).toBe('08:15');
  });

  it('item 9.9 — staticCurrency fills in when the pattern captures no currency at all', async () => {
    const now = Date.now();
    testDb.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'No currency in SMS',
      pattern: String.raw`Paid (?<amount>[\d.,]+)`,
      fieldMap: JSON.stringify({ amount: 'amount' }),
      fromAccount: null, toAccount: null, cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: false,
      staticCurrency: 'JOD',
      sampleSms: 'Paid 10.000', createdAt: now, updatedAt: now,
    }).run();

    const result = await ingest({ bank: 'example-bank', ts: TS, sms: 'Paid 10.000' }, { db: testDb });
    const msg = testDb.select().from(messages)
      .where(eq(messages.id, (result as { messageId: number }).messageId)).get();

    expect(msg?.extractedCurrency).toBe('JOD');
  });

  it('item 9.9 — an actually-tagged currency wins over staticCurrency', async () => {
    const now = Date.now();
    testDb.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'Currency tagged despite fallback set',
      pattern: String.raw`Paid (?<amount>[\d.,]+) (?<currency>[A-Z]{3})`,
      fieldMap: JSON.stringify({ amount: 'amount', currency: 'currency' }),
      fromAccount: null, toAccount: null, cardResolvesSide: 'none',
      direction: 'withdrawal', autoApprove: false,
      staticCurrency: 'JOD',
      sampleSms: 'Paid 10.000 USD', createdAt: now, updatedAt: now,
    }).run();

    const result = await ingest({ bank: 'example-bank', ts: TS, sms: 'Paid 10.000 USD' }, { db: testDb });
    const msg = testDb.select().from(messages)
      .where(eq(messages.id, (result as { messageId: number }).messageId)).get();

    expect(msg?.extractedCurrency).toBe('USD');
  });
});

// #277 — the manual ts fallback is Amman wall-clock whatever the server's own
// zone is (the CT runs UTC). TZ is forced to UTC inside the test so it fails
// on code that reads the process's local clock, under any runner TZ.
describe('deriveManualTs (#277)', () => {
  const INSTANT = Date.UTC(2031, 5, 6, 7, 15, 30); // 2031-06-06 10:15:30 in Amman
  const DATED = { id: 1, autoApprove: false,
    pattern: String.raw`Paid on (?<date>\d{2}/\d{2}/\d{4}) at (?<time>\d{2}:\d{2})`,
    fieldMap: { date: 'date', time: 'time' } };
  const DATE_ONLY = { id: 2, autoApprove: false,
    pattern: String.raw`Paid on (?<date>\d{2}/\d{2}/\d{4})$`, fieldMap: { date: 'date' } };
  const UNDATED = { id: 3, autoApprove: false, pattern: 'Paid JOD', fieldMap: {} };
  let savedTz: string | undefined;

  beforeEach(() => {
    savedTz = process.env.TZ;
    process.env.TZ = 'UTC';
    vi.useFakeTimers();
    vi.setSystemTime(INSTANT);
  });
  afterEach(() => {
    vi.useRealTimers();
    if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz;
  });

  it('no date in the SMS: now in Amman time, not the server clock labelled +03:00', () => {
    expect(deriveManualTs('Paid JOD 5', [], [UNDATED])).toBe('2031-06-06T10:15:30+03:00');
  });

  it('no type matches: now in Amman time', () => {
    expect(deriveManualTs('Your OTP is 1234', [], [UNDATED])).toBe('2031-06-06T10:15:30+03:00');
  });

  it('SMS date but no time: the SMS date plus the current Amman time', () => {
    expect(deriveManualTs('Paid on 01/02/2031', [], [DATE_ONLY])).toBe('2031-02-01T10:15:00+03:00');
  });

  it('SMS date and time: used as-is', () => {
    expect(deriveManualTs('Paid on 01/02/2031 at 08:05', [], [DATED])).toBe('2031-02-01T08:05:00+03:00');
  });
});
