import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../../../db/index.js';
import { autoApproveRules } from '../../../../db/schema.js';
import { approveWaitingForRule } from '../../../../lib/actions.js';

// #257 — Yes on "Also approve these N waiting messages now?": approves and
// posts the pending_review rows this entry matches now (recomputed here, not
// taken from the client). Reply: message ids by outcome.
export const POST: APIRoute = async ({ params }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });
  const rule = db.select({ id: autoApproveRules.id }).from(autoApproveRules).where(eq(autoApproveRules.id, id)).get();
  if (!rule) return new Response('Not found', { status: 404 });
  const result = await approveWaitingForRule(id);
  return new Response(JSON.stringify(result), { headers: { 'Content-Type': 'application/json' } });
};
