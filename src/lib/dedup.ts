import { and, eq, inArray, ne } from 'drizzle-orm';
import type { AppDb } from '../db/index.js';
import { messages } from '../db/schema.js';

// Structural (not nominal) db param type — Pick<AppDb, 'select'> so both the
// real AppDb singleton/test-db and a db.transaction() callback's `tx` param
// (bulk-import.ts's ingest runs its whole staging pass inside one
// transaction) satisfy it without a type mismatch. Only `select` is needed
// here; a wider `AppDb` param would reject `tx`, which isn't nominally the
// same type despite supporting the same query-builder surface.
type QueryableDb = Pick<AppDb, 'select'>;

// Single source of truth for "does a non-staged message already exist with
// this dedupKey" — 'staged' rows are uncommitted bulk-import previews, not
// real ingested/committed messages, and must never count as a duplicate on
// their own (HDD-TODO #104/#105). Used by pipeline.ts's ingest() (§7.1 step
// 4) and bulk-import.ts's per-row staging-time preview check — both single-
// row call sites where one query per call is the natural shape.
export function isLiveDuplicate(db: QueryableDb, dedupKey: string): boolean {
  const existing = db.select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.dedupKey, dedupKey), ne(messages.status, 'staged')))
    .get();
  return !!existing;
}

// Batched counterpart for import/commit.ts's per-batch commit loop
// (HDD-TODO #105) — the same live-duplicate predicate as isLiveDuplicate
// above, but a single query for the whole batch of candidate dedupKeys
// instead of one query per row (avoiding an N+1 pattern for a commit of
// hundreds/thousands of staged rows). Returns the subset of dedupKeys that
// already have a live (non-staged) match, for O(1) membership checks
// inside the loop.
export function findLiveDuplicateKeys(db: QueryableDb, dedupKeys: string[]): Set<string> {
  if (dedupKeys.length === 0) return new Set();
  const rows = db.select({ dedupKey: messages.dedupKey })
    .from(messages)
    .where(and(inArray(messages.dedupKey, dedupKeys), ne(messages.status, 'staged')))
    .all();
  return new Set(rows.map((r) => r.dedupKey));
}
