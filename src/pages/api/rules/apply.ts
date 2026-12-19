import type { APIRoute } from 'astro';
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { messages, ruleTagLines } from '../../../db/schema.js';
import { applyAutoTagRules, buildAutoTagContext } from '../../../lib/auto-tag.js';
import { broadcastMessage } from '../../../lib/sse.js';

// Auto-tag rules (#278: Rule tag lines; was /api/auto-tag-rules/apply) —
// retro-apply: fill in category/tags on messages that were already waiting
// when a tag line was created. Body: { dryRun?, ruleId?, tagLineId? } —
// ruleId scopes to one Rule's tag lines, tagLineId to one line. Decision 1 seeds at
// classification time, which by construction cannot reach a message that
// arrived first; this is the other half of that decision, not a separate
// feature.
//
// This is literally applyAutoTagRules in a loop — never-clobber, the
// provenance writes and the status guard all come from that one function
// rather than being reimplemented here, so the retro path and the ingest
// path can't diverge.

// Pre-post and reviewable. post_failed belongs here: it never got a
// transaction id and is still sitting in Review. auto_approved belongs here
// too, but only via the firefly_transaction_id IS NULL half below, which
// narrows it to the pre-post window.
//
// pending_triage is excluded and NOT by oversight: its type_id is null, so
// under Decision 3 (all three criteria required) it can never match a rule.
// Everything already in Firefly — approved, edit_failed, deleted, or any
// row carrying a transaction id — is excluded because rewriting
// messages.category there would leave the Ashkeeper row disagreeing with
// the live Firefly transaction, with no reconciliation short of an
// edit-posted round trip. Also excluded: staged, ignored, rejected,
// duplicate.
const RETRO_STATUSES = ['pending_review', 'post_failed', 'auto_approved'] as const;

export const POST: APIRoute = async ({ request }) => {
  let body: Record<string, unknown> = {};
  // An empty body is a valid "apply everything, for real" request.
  const rawBody = await request.text();
  if (rawBody.trim()) {
    try {
      body = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return new Response('Invalid JSON body', { status: 400 });
    }
  }

  if ('dryRun' in body && typeof body.dryRun !== 'boolean') {
    return new Response('dryRun must be a boolean', { status: 400 });
  }
  const dryRun = body.dryRun === true;

  const scope: { ruleId?: number; tagLineId?: number } = {};
  for (const key of ['ruleId', 'tagLineId'] as const) {
    const value = body[key];
    if (value === null || value === undefined) continue;
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      return new Response(`${key} must be an integer`, { status: 400 });
    }
    const column = key === 'ruleId' ? ruleTagLines.ruleId : ruleTagLines.id;
    const exists = db.select({ id: ruleTagLines.id }).from(ruleTagLines).where(eq(column, value)).get();
    if (!exists) return new Response('Not found', { status: 404 });
    scope[key] = value;
  }

  // One context for the whole run — tag lines once, aliases once,
  // card_accounts grouped by bank once — instead of four queries per row.
  const ctx = buildAutoTagContext(db);
  // Scoping to a single rule is done by narrowing the context, so the
  // matcher's own merge semantics still apply unchanged to whatever is left.
  const scoped = {
    ...ctx,
    rules: ctx.rules.filter((r) => (scope.ruleId === undefined || r.ruleId === scope.ruleId)
      && (scope.tagLineId === undefined || r.id === scope.tagLineId)),
  };

  const candidates = db
    .select({ id: messages.id, status: messages.status })
    .from(messages)
    .where(and(
      isNotNull(messages.typeId),
      isNull(messages.fireflyTransactionId),
      inArray(messages.status, [...RETRO_STATUSES]),
    ))
    .all();

  let matched = 0;
  let categoriesSet = 0;
  let tagsSet = 0;
  let skippedAlreadySet = 0;
  const changedIds: number[] = [];
  const failed: { id: number; error: string }[] = [];

  for (const candidate of candidates) {
    // Per-row try/catch rather than one big transaction, mirroring
    // import/commit.ts: one bad row must not roll back every other row's
    // work, and the failures come back as data rather than a 500.
    try {
      const result = applyAutoTagRules(candidate.id, { db }, { ctx: scoped, dryRun });
      if (!result.matched) continue;
      matched++;
      if (result.skippedAlreadySet) skippedAlreadySet++;
      if (result.categorySet) categoriesSet++;
      if (result.tagsSet) tagsSet++;
      if (result.categorySet || result.tagsSet) {
        changedIds.push(candidate.id);
        // No broadcast on a dry run — nothing changed, and telling open
        // tabs to refetch would be a lie.
        if (!dryRun) broadcastMessage({ type: 'message:update', id: candidate.id, status: candidate.status });
      }
    } catch (err) {
      failed.push({ id: candidate.id, error: err instanceof Error ? err.message : String(err) });
    }
  }

  return new Response(JSON.stringify({
    dryRun,
    scanned: candidates.length,
    matched,
    categoriesSet,
    tagsSet,
    skippedAlreadySet,
    changedIds,
    failed,
  }), { headers: { 'Content-Type': 'application/json' } });
};
