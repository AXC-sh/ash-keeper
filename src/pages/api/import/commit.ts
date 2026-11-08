import type { APIRoute } from 'astro';
import { eq, and, inArray } from 'drizzle-orm';
import { db, type AppDb } from '../../../db/index.js';
import { messages, messageTypes } from '../../../db/schema.js';
import { broadcastMessage } from '../../../lib/sse.js';
import { applyAutoTagRules, buildAutoTagContext } from '../../../lib/auto-tag.js';
import { findLiveDuplicateKeys } from '../../../lib/dedup.js';

export const POST: APIRoute = async ({ request }) => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }

  if (
    typeof body !== 'object' || body === null ||
    !Array.isArray((body as Record<string, unknown>).ids) ||
    (body as { ids: unknown[] }).ids.some((id) => typeof id !== 'number')
  ) {
    return new Response('ids must be an array of numbers', { status: 400 });
  }

  const ids: number[] = (body as { ids: number[] }).ids;
  if (ids.length === 0) {
    return new Response(JSON.stringify({ committed: 0, byOutcome: {}, failed: [] }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Load staged rows with their type's autoApprove setting. previewDuplicate
  // is no longer selected here (HDD-TODO #105 code review) — the commit-time
  // liveDuplicateKeys check below authoritatively replaces it, so the stale
  // staging-time flag is never read.
  const staged = db
    .select({
      id: messages.id,
      dedupKey: messages.dedupKey,
      previewIgnore: messages.previewIgnore,
      typeId: messages.typeId,
      autoApprove: messageTypes.autoApprove,
    })
    .from(messages)
    .leftJoin(messageTypes, eq(messages.typeId, messageTypes.id))
    .where(and(inArray(messages.id, ids), eq(messages.status, 'staged')))
    .all();

  // HDD-TODO #105 — re-check duplicate status live at commit time rather
  // than trusting the previewDuplicate flag frozen at staging time: two
  // overlapping bulk-import batches staged before either commits can both
  // show previewDuplicate:false for the same underlying SMS, and committing
  // both would otherwise double-post. One batched query for the whole
  // commit (not one per row — a batch can be hundreds/thousands of staged
  // rows) via the same shared dedup.ts predicate pipeline.ts/bulk-import.ts
  // use, so this authoritatively overrides the stale flag rather than
  // reimplementing the check a third time.
  const liveDuplicateKeys = findLiveDuplicateKeys(db, staged.map((msg) => msg.dedupKey));

  // Auto-tag rules — built once for the whole batch rather than four queries per
  // row; a commit can be hundreds or thousands of staged rows.
  const autoTagCtx = buildAutoTagContext(db);

  const counts: Record<string, number> = {};
  const failed: { id: number; error: string }[] = [];

  for (const msg of staged) {
    let newStatus: 'duplicate' | 'ignored' | 'auto_approved' | 'pending_review' | 'pending_triage';

    if (liveDuplicateKeys.has(msg.dedupKey)) {
      newStatus = 'duplicate';
    } else if (msg.previewIgnore) {
      newStatus = 'ignored';
    } else if (msg.typeId !== null) {
      newStatus = (msg.autoApprove ?? false) ? 'auto_approved' : 'pending_review';
    } else {
      newStatus = 'pending_triage';
    }

    // Code-review finding #2, tightened to a real transaction
    // per the follow-up review — a bare try/catch around two separate
    // statements let a per-row enrichment failure leave the status update
    // already durably committed, contradicting the row's own `failed`
    // report and making it unretriable (no longer `staged`, so a retry of
    // the same commit request would silently skip it). Wrapping both in
    // db.transaction() makes them atomic: on success both the status update
    // and the enrichment step's own writes land together; on a thrown error
    // the whole transaction rolls back and the row reverts to `staged`,
    // matching what `failed` claims. The enrichment step is called with
    // `{ db: tx }` (not the outer `db`) specifically so its own writes run
    // inside this same transaction scope, not just the status line above it.
    try {
      db.transaction((tx) => {
        tx.update(messages)
          .set({ status: newStatus })
          .where(eq(messages.id, msg.id))
          .run();

        // Auto-tag rules — every other status-transition path that lands a message
        // in auto_approved/pending_review seeds category/tags afterward;
        // bulk-import commit is the one that gets forgotten (HDD-TODO #106
        // is the direct precedent — it was the one path that skipped the
        // then-existing resolveBaseAmount enrichment step, since removed
        // with track_available_balance in #167). Seeding must land inside
        // this transaction so a thrown error rolls the category/tags write
        // back together with the status update, rather than leaving a seeded
        // row that claims to be `staged`.
        //
        // `tx` (a SQLiteTransaction) is structurally a full drizzle db —
        // select/update/where, everything applyAutoTagRules actually calls —
        // but isn't nominally assignable to AppDb because it lacks the raw
        // `$client: Database` handle drizzle() attaches to the top-level db
        // object, which applyAutoTagRules never touches; the cast below is
        // safe given that gap is the only mismatch. autoTagCtx is built once
        // for the whole batch (three queries total instead of four per row).
        if (newStatus === 'auto_approved' || newStatus === 'pending_review') {
          applyAutoTagRules(msg.id, { db: tx as unknown as AppDb }, { ctx: autoTagCtx });
        }
      });
    } catch (err) {
      failed.push({ id: msg.id, error: err instanceof Error ? err.message : String(err) });
      continue;
    }

    broadcastMessage({ type: 'message:new', id: msg.id, status: newStatus });
    counts[newStatus] = (counts[newStatus] ?? 0) + 1;

    // Deliberately webhook-only: unattended auto-post (§6) applies to live
    // SMS arriving one at a time, not a historical batch committed all at
    // once — posting hundreds of backfilled rows immediately and
    // irreversibly is a materially different risk than the live case.
    // 'auto_approved' rows from bulk import still require a separate send
    // action, same as before this session.
  }

  return new Response(JSON.stringify({ committed: staged.length - failed.length, byOutcome: counts, failed }), {
    headers: { 'Content-Type': 'application/json' },
  });
};
