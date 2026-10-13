import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import AdmZip from 'adm-zip';
import { eq } from 'drizzle-orm';
import * as schema from '../db/schema.js';
import { banks, messageTypes, messages } from '../db/schema.js';
import { processBulkImport } from './bulk-import.js';

// ── test DB setup (mirrors pipeline.test.ts) ────────────────────────────────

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

function zipOf(ndjsonLines: string[]): Buffer {
  const zip = new AdmZip();
  zip.addFile('messages.ndjson', Buffer.from(ndjsonLines.join('\n'), 'utf8'));
  return zip.toBuffer();
}

describe('processBulkImport', () => {
  let testDb: ReturnType<typeof makeTestDb>;

  beforeEach(() => {
    testDb = makeTestDb();
    const now = Date.now();
    testDb.insert(banks).values({
      slug: 'example-bank', displayName: 'Example Bank',
      senderMatch: 'ExampleBank|EXAMPLEBANK', createdAt: now,
    }).run();
  });

  // HDD-TODO #75/#162 — smsTs must be built in the `+HH:MM`-offset shape
  // every other producer uses, not `.mmmZ` (see
  // .claude/skills/manual-ts-offset-convention/SKILL.md). 1700000000000 ms
  // is 2023-11-14T22:13:20.000Z; Amman is a fixed +03:00 offset (no DST
  // since Oct 2022), so the expected local wall-clock is 2023-11-15T01:13:20.
  it('formats smsTs with a real +HH:MM offset, not .mmmZ', () => {
    const dateMs = 1700000000000;
    const zip = zipOf([JSON.stringify({ address: 'ExampleBank', body: 'Some SMS body', date: dateMs })]);

    processBulkImport(zip, 'test.zip', { db: testDb });

    const row = testDb.select().from(messages).where(eq(messages.status, 'staged')).get();
    expect(row?.smsTs).toBe('2023-11-15T01:13:20+03:00');
    expect(row?.smsTs).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  });

  // Proves the fix actually closes the bug class the skill describes:
  // buildTransactionPayload's `smsTs.slice(-6)` must extract a valid
  // "+HH:MM" offset, not a fragment of ".mmmZ".
  it('produces a smsTs whose last 6 characters are a valid offset (buildTransactionPayload compatibility)', () => {
    const dateMs = 1700000000000;
    const zip = zipOf([JSON.stringify({ address: 'ExampleBank', body: 'Some SMS body', date: dateMs })]);

    processBulkImport(zip, 'test.zip', { db: testDb });

    const row = testDb.select().from(messages).where(eq(messages.status, 'staged')).get();
    const offset = row!.smsTs.slice(-6);
    expect(offset).toMatch(/^[+-]\d{2}:\d{2}$/);
  });

  // HDD-TODO #163 — a transfer-type message's per-message extracted
  // destination must be staged, not silently dropped in favor of the
  // type's static toAccount fallback (which is what happens if this column
  // is omitted from the staged-row insert).
  it('stages extractedToAccount for a transfer-type match', () => {
    const now = Date.now();
    testDb.insert(messageTypes).values({
      bankSlug: 'example-bank', name: 'Transfer',
      pattern: String.raw`Transfer of (?<currency>[A-Z]{3}) (?<amount>[\d.,]+) to (?<to_account>.+)`,
      fieldMap: JSON.stringify({ currency: 'currency', amount: 'amount', to_account: 'to_account' }),
      fromAccount: 'Static Source', toAccount: 'Static Fallback Destination', cardResolvesSide: 'none',
      direction: 'transfer', autoApprove: false,
      sampleSms: 'Transfer of JOD 10.000 to Savings Account',
      createdAt: now, updatedAt: now,
    }).run();

    const zip = zipOf([JSON.stringify({
      address: 'ExampleBank', body: 'Transfer of JOD 10.000 to Savings Account', date: Date.now(),
    })]);

    processBulkImport(zip, 'test.zip', { db: testDb });

    const row = testDb.select().from(messages).where(eq(messages.status, 'staged')).get();
    expect(row?.extractedToAccount).toBe('Savings Account');
  });
});
