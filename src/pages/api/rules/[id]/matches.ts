import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../../../db/index.js';
import { rules, ruleMatches } from '../../../../db/schema.js';
import { smsNameConflict, compileSmsName, loadTokenShapes } from '../../../../lib/rules.js';

// #278 — add an SMS name (exact, or with {token}s, Q9) to a Rule.
// Body: { smsName }. 409 when another Rule (or this one) already has it.
export const POST: APIRoute = async ({ params, request }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });
  if (!db.select({ id: rules.id }).from(rules).where(eq(rules.id, id)).get()) return new Response('Not found', { status: 404 });

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return new Response('Invalid JSON body', { status: 400 }); }
  const smsName = typeof body?.smsName === 'string' ? body.smsName.trim() : '';
  if (!smsName) return new Response('smsName is required', { status: 400 });
  const conflict = smsNameConflict(db, smsName);
  if (conflict) return new Response(conflict.error, { status: conflict.status });

  const [row] = db.insert(ruleMatches).values({ ruleId: id, smsName, createdAt: Date.now() }).returning().all();
  const isPattern = compileSmsName(smsName, loadTokenShapes(db)) !== null;
  return new Response(JSON.stringify({ id: row.id, smsName: row.smsName, createdAt: row.createdAt, isPattern }), {
    status: 201, headers: { 'Content-Type': 'application/json' },
  });
};
