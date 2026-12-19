import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../../../db/index.js';
import { rules, ruleTagLines } from '../../../../db/schema.js';
import { normalizeNewRule } from '../../../../lib/auto-tag-rules.js';
import { tagLineConflict, messageTypeMissing } from '../../../../lib/rules.js';
import { parseTags } from '../../../../lib/tags.js';

// #278 — add an auto tag line to a Rule. Body: { messageTypeId, fromAccount?
// (null/blank = any From), category?, tags? } — at least one of category/tags.
export const POST: APIRoute = async ({ params, request }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });
  if (!db.select({ id: rules.id }).from(rules).where(eq(rules.id, id)).get()) return new Response('Not found', { status: 404 });

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return new Response('Invalid JSON body', { status: 400 }); }
  const line = normalizeNewRule(body ?? {});
  if ('error' in line) return new Response(line.error, { status: 400 });
  const e = messageTypeMissing(db, line.messageTypeId) ?? tagLineConflict(db, id, line.messageTypeId, line.fromAccount);
  if (e) return new Response(e.error, { status: e.status });

  const now = Date.now();
  const [row] = db.insert(ruleTagLines).values({ ...line, ruleId: id, createdAt: now, updatedAt: now }).returning().all();
  return new Response(JSON.stringify({ ...row, tags: parseTags(row.tags) }), { status: 201, headers: { 'Content-Type': 'application/json' } });
};
