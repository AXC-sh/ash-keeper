import type { APIRoute } from 'astro';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { autoApproveRules, messages } from '../../../db/schema.js';
import { parseStaticAmount } from '../../../lib/splits.js';
import { findWaitingForRule, selectRuleWithAlias } from '../../../lib/auto-approve.js';
import { broadcastMessage } from '../../../lib/sse.js';

// HDD-TODO #256 — update (cap / on-off) and delete one auto-approve rule.
// The alias itself is not editable here: delete and re-add instead.

export const PUT: APIRoute = async ({ params, request }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const existing = db.select({ id: autoApproveRules.id }).from(autoApproveRules).where(eq(autoApproveRules.id, id)).get();
  if (!existing) return new Response('Not found', { status: 404 });

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }
  if (!body || typeof body !== 'object') return new Response('Invalid JSON body', { status: 400 });

  const updates: { maxAmount?: string | null; enabled?: boolean } = {};
  if ('maxAmount' in body) {
    const maxAmount = parseStaticAmount(body.maxAmount);
    if (maxAmount === undefined) return new Response('maxAmount must be a positive decimal (e.g. "15.000") or empty', { status: 400 });
    updates.maxAmount = maxAmount;
  }
  if ('enabled' in body) {
    if (typeof body.enabled !== 'boolean') return new Response('enabled must be a boolean', { status: 400 });
    updates.enabled = body.enabled;
  }
  if (Object.keys(updates).length === 0) return new Response('Nothing to update (maxAmount, enabled)', { status: 400 });

  db.update(autoApproveRules).set({ ...updates, updatedAt: Date.now() }).where(eq(autoApproveRules.id, id)).run();
  const row = selectRuleWithAlias().where(eq(autoApproveRules.id, id)).get();
  // #257 — 0 for a disabled entry; the UI offers to approve these through apply-waiting.
  const waitingCount = findWaitingForRule(id).length;
  return new Response(JSON.stringify({ ...row, waitingCount }), { headers: { 'Content-Type': 'application/json' } });
};

// Always succeeds (owner decision): messages this rule approved keep their
// Firefly transaction and status but lose the trail step, falling back to the
// normal Send back / Delete rules. Its unposted post_failed rows go to Review
// (owner decision), with the failed attempt's error/debug fields cleared like
// sendPostedMessageToReview. One transaction so no row dangles.
export const DELETE: APIRoute = ({ params }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const existing = db.select({ id: autoApproveRules.id }).from(autoApproveRules).where(eq(autoApproveRules.id, id)).get();
  if (!existing) return new Response('Not found', { status: 404 });

  const changed = db.transaction((tx) => {
    const toReview = tx.update(messages)
      .set({
        status: 'pending_review', autoApproveRuleId: null,
        fireflyPostError: null, fireflyRequestPayload: null, fireflyResponseStatus: null, fireflyResponseBody: null,
      })
      .where(and(eq(messages.autoApproveRuleId, id), eq(messages.status, 'post_failed'), isNull(messages.fireflyTransactionId)))
      .returning({ id: messages.id, status: messages.status }).all();
    const rest = tx.update(messages).set({ autoApproveRuleId: null }).where(eq(messages.autoApproveRuleId, id))
      .returning({ id: messages.id, status: messages.status }).all();
    tx.delete(autoApproveRules).where(eq(autoApproveRules.id, id)).run();
    return [...toReview, ...rest];
  });
  // Posted rows too: their trail step just went away.
  for (const m of changed) broadcastMessage({ type: 'message:update', id: m.id, status: m.status });
  return new Response(null, { status: 204 });
};
