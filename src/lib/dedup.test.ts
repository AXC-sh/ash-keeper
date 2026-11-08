// Code-review finding #4 — shared dedup predicate, extracted
// so pipeline.ts, bulk-import.ts, and import/commit.ts stop each carrying
// their own copy of the same "does a non-staged message with this dedupKey
// already exist" check (HDD-TODO #104/#105).
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import * as schema from '../db/schema.js';
import { banks, messages } from '../db/schema.js';
import { isLiveDuplicate, findLiveDuplicateKeys } from './dedup.js';

const migrationsFolder = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../db/migrations',
);

function makeTestDb() {
  const sqlite = new Database(':memory:');
  sqlite.pragma('journal_mode = WAL');
  const testDb = drizzle(sqlite, { schema });
  migrate(testDb, { migrationsFolder });
  return testDb;
}

let db: ReturnType<typeof makeTestDb>;

beforeEach(() => {
  db = makeTestDb();
  db.insert(banks).values({
    slug: 'example-bank', displayName: 'Example Bank', senderMatch: 'ExampleBank', createdAt: Date.now(),
  }).run();
});

function insertMessage(dedupKey: string, status: typeof messages.$inferInsert.status) {
  db.insert(messages).values({
    bankSlug: 'example-bank', smsTs: '2031-01-01T00:00:00+03:00', receivedAt: Date.now(),
    smsBody: 'x', source: 'webhook', dedupKey, status, createdAt: Date.now(),
  }).run();
}

describe('isLiveDuplicate', () => {
  it('returns false when no row has this dedupKey', () => {
    expect(isLiveDuplicate(db, 'nope')).toBe(false);
  });

  it('returns true when a non-staged row has this dedupKey', () => {
    insertMessage('k1', 'pending_review');
    expect(isLiveDuplicate(db, 'k1')).toBe(true);
  });

  it('returns false when only a staged row has this dedupKey', () => {
    insertMessage('k2', 'staged');
    expect(isLiveDuplicate(db, 'k2')).toBe(false);
  });

  it('returns true when both a staged and a non-staged row share the dedupKey', () => {
    insertMessage('k3', 'staged');
    insertMessage('k3', 'approved');
    expect(isLiveDuplicate(db, 'k3')).toBe(true);
  });
});

describe('findLiveDuplicateKeys', () => {
  it('returns an empty set for an empty input array (no query issued)', () => {
    expect(findLiveDuplicateKeys(db, [])).toEqual(new Set());
  });

  it('returns only the keys that have a non-staged match', () => {
    insertMessage('live-1', 'pending_review');
    insertMessage('staged-1', 'staged');
    const result = findLiveDuplicateKeys(db, ['live-1', 'staged-1', 'missing-1']);
    expect(result).toEqual(new Set(['live-1']));
  });

  it('resolves each key independently within one batched query', () => {
    insertMessage('a', 'approved');
    insertMessage('b', 'staged');
    insertMessage('c', 'duplicate');
    const result = findLiveDuplicateKeys(db, ['a', 'b', 'c', 'd']);
    expect(result).toEqual(new Set(['a', 'c']));
  });
});
