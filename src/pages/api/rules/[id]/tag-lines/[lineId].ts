import type { APIRoute } from 'astro';
import { and, eq } from 'drizzle-orm';
import { db, type AppDb } from '../../../../../db/index.js';
import { ruleTagLines } from '../../../../../db/schema.js';
import { normalizeRuleUpdate, NOTHING_TO_SET_ERROR } from '../../../../../lib/auto-tag-rules.js';
import { tagLineConflict, messageTypeMissing, deleteRuleIfEmpty } from '../../../../../lib/rules.js';
import { parseTags } from '../../../../../lib/tags.js';
import { broadcastMessage } from '../../../../../lib/sse.js';

// #278 — edit / remove one tag line of a Rule.
function ids(params: Record<string, string | undefined>) {
  const id = Number(params.id);
  const lineId = Number(params.lineId);
  return Number.isInteger(id) && id > 0 && Number.isInteger(lineId) && lineId > 0 ? { id, lineId } : null;
}

// Partial update: { messageTypeId?, fromAccount?, category?, tags? }; the
// merged line must still set a category or tags. Editing does not re-seed
// rows it already seeded (never-clobber), as before.
export const PUT: APIRoute = async ({ params, request }) => {
  const p = ids(params);
  if (!p) return new Response('Invalid id', { status: 400 });
  const existing = db.select().from(ruleTagLines).where(and(eq(ruleTagLines.id, p.lineId), eq(ruleTagLines.ruleId, p.id))).get();
  if (!existing) return new Response('Not found', { status: 404 });

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return new Response('Invalid JSON body', { status: 400 }); }
  const updates = normalizeRuleUpdate(body ?? {});
  if ('error' in updates) return new Response(updates.error, { status: 400 });
  const merged = {
    messageTypeId: updates.messageTypeId ?? existing.messageTypeId,
    fromAccount: 'fromAccount' in updates ? updates.fromAccount! : existing.fromAccount,
    category: 'category' in updates ? updates.category! : existing.category,
    tags: 'tags' in updates ? updates.tags! : existing.tags,
  };
  if (merged.category === null && merged.tags === null) return new Response(NOTHING_TO_SET_ERROR, { status: 400 });
  const e = (updates.messageTypeId !== undefined ? messageTypeMissing(db, merged.messageTypeId) : null)
    ?? tagLineConflict(db, p.id, merged.messageTypeId, merged.fromAccount, p.lineId);
  if (e) return new Response(e.error, { status: e.status });

  const [row] = db.update(ruleTagLines).set({ ...merged, updatedAt: Date.now() }).where(eq(ruleTagLines.id, p.lineId)).returning().all();
  return new Response(JSON.stringify({ ...row, tags: parseTags(row.tags) }), { headers: { 'Content-Type': 'application/json' } });
};

// Reply { ruleDeleted }: true when the Rule was left empty and went with it (Q7).
export const DELETE: APIRoute = ({ params }) => {
  const p = ids(params);
  if (!p) return new Response('Invalid id', { status: 400 });
  const where = and(eq(ruleTagLines.id, p.lineId), eq(ruleTagLines.ruleId, p.id));
  if (!db.select({ id: ruleTagLines.id }).from(ruleTagLines).where(where).get()) return new Response('Not found', { status: 404 });

  const changed = db.transaction((tx) => {
    tx.delete(ruleTagLines).where(where).run();
    return deleteRuleIfEmpty(tx as unknown as AppDb, p.id);
  });
  for (const m of changed ?? []) broadcastMessage({ type: 'message:update', id: m.id, status: m.status });
  return new Response(JSON.stringify({ ruleDeleted: changed !== null }), { headers: { 'Content-Type': 'application/json' } });
};
