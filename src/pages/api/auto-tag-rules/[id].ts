import type { APIRoute } from 'astro';
import { and, eq, ne } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { autoTagRules, messageTypes } from '../../../db/schema.js';
import { normalizeRuleUpdate, NOTHING_TO_SET_ERROR } from '../../../lib/auto-tag-rules.js';

// Auto-tag rules — get-one/update/delete for a single auto-tag rule. Error bodies
// are text/plain, success bodies JSON, same as index.ts.

export const GET: APIRoute = ({ params }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const row = db.select().from(autoTagRules).where(eq(autoTagRules.id, id)).get();
  if (!row) return new Response('Not found', { status: 404 });

  return new Response(JSON.stringify(row), { headers: { 'Content-Type': 'application/json' } });
};

export const PUT: APIRoute = async ({ params, request }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const existing = db.select().from(autoTagRules).where(eq(autoTagRules.id, id)).get();
  if (!existing) return new Response('Not found', { status: 404 });

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  const updates = normalizeRuleUpdate(body);
  if ('error' in updates) return new Response(updates.error, { status: 400 });

  // Both remaining invariants are checked against the EFFECTIVE post-update
  // row, not the delta: a request that clears `category` on a rule whose
  // tags are already null must be rejected, and a request that re-sends one
  // unchanged criterion must not be measured against a half-merged triple.
  const merged = {
    messageTypeId: updates.messageTypeId ?? existing.messageTypeId,
    fromAccount: updates.fromAccount ?? existing.fromAccount,
    toAccount: updates.toAccount ?? existing.toAccount,
    // `?? existing` is wrong for these two — an explicit null is a real,
    // meaningful value here ("clear this field"), so presence in the
    // normalized delta is what decides.
    category: 'category' in updates ? updates.category! : existing.category,
    tags: 'tags' in updates ? updates.tags! : existing.tags,
  };

  if (merged.category === null && merged.tags === null) {
    return new Response(NOTHING_TO_SET_ERROR, { status: 400 });
  }

  if (updates.messageTypeId !== undefined) {
    const type = db.select({ id: messageTypes.id }).from(messageTypes).where(eq(messageTypes.id, merged.messageTypeId)).get();
    if (!type) return new Response(`Message type ${merged.messageTypeId} not found`, { status: 404 });
  }

  // ne(id) excludes self, so re-saving a rule with its criteria unchanged is
  // not a false conflict (mirrors currency-overrides/[id].ts).
  const conflict = db
    .select({ id: autoTagRules.id })
    .from(autoTagRules)
    .where(and(
      eq(autoTagRules.messageTypeId, merged.messageTypeId),
      eq(autoTagRules.fromAccount, merged.fromAccount),
      eq(autoTagRules.toAccount, merged.toAccount),
      ne(autoTagRules.id, id),
    ))
    .get();
  if (conflict) return new Response('A rule with these criteria already exists', { status: 409 });

  // Accepted v1 limitation, worth knowing here: editing a rule does NOT
  // re-seed messages it already seeded — never-clobber blocks the re-apply,
  // since those rows now carry values. The per-field provenance timestamps
  // on messages are what would make a "re-apply over rule-seeded values
  // only" mode possible later.
  const [row] = db.update(autoTagRules)
    .set({ ...merged, updatedAt: Date.now() })
    .where(eq(autoTagRules.id, id))
    .returning()
    .all();

  return new Response(JSON.stringify(row), { headers: { 'Content-Type': 'application/json' } });
};

// No FK check needed before delete — nothing references auto_tag_rules.id.
// That is by design: provenance on messages is a pair of TIMESTAMPS rather
// than a rule-id FK precisely so deleting a rule needs no cascade into
// message history, and so an already-seeded value survives (and stays
// identifiable as machine-written) after the rule that produced it is gone.
export const DELETE: APIRoute = ({ params }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const existing = db.select({ id: autoTagRules.id }).from(autoTagRules).where(eq(autoTagRules.id, id)).get();
  if (!existing) return new Response('Not found', { status: 404 });

  db.delete(autoTagRules).where(eq(autoTagRules.id, id)).run();
  return new Response(null, { status: 204 });
};
