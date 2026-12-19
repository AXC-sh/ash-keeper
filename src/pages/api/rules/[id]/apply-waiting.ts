import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../../../db/index.js';
import { rules } from '../../../../db/schema.js';
import { approveWaitingForRule } from '../../../../lib/actions.js';

// #257 (#278: was /api/auto-approve-rules/[id]/apply-waiting; id is a Rule) — Yes on "Also approve these N waiting messages now?": approves and
// posts the pending_review rows this entry matches now (recomputed here, not
// taken from the client). Reply: message ids by outcome.
// #278 (owner): "The confirm lists each row … before anything posts." Body
// { ids } = the rows that list showed; only those (still matching) are approved.
// No body: every row the Rule matches now.
export const POST: APIRoute = async ({ params, request }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });
  const rule = db.select({ id: rules.id }).from(rules).where(eq(rules.id, id)).get();
  if (!rule) return new Response('Not found', { status: 404 });
  let only: number[] | undefined;
  const text = request ? await request.text() : '';
  if (text) {
    let body: { ids?: unknown };
    try { body = JSON.parse(text); } catch { return new Response('Invalid JSON body', { status: 400 }); }
    if (body.ids !== undefined) {
      if (!Array.isArray(body.ids) || !body.ids.every((x) => Number.isInteger(x))) return new Response('ids must be an array of message ids', { status: 400 });
      only = body.ids as number[];
    }
  }
  const result = await approveWaitingForRule(id, undefined, only);
  return new Response(JSON.stringify(result), { headers: { 'Content-Type': 'application/json' } });
};
