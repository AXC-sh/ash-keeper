import type { APIRoute } from 'astro';
import { and, eq } from 'drizzle-orm';
import { db, type AppDb } from '../../../../../db/index.js';
import { ruleMatches } from '../../../../../db/schema.js';
import { deleteRuleIfEmpty } from '../../../../../lib/rules.js';
import { broadcastMessage } from '../../../../../lib/sse.js';

// #278 — remove an SMS name from a Rule. Reply { ruleDeleted }: true when the
// Rule was left empty and went with it (Q7).
export const DELETE: APIRoute = ({ params }) => {
  const id = Number(params.id);
  const matchId = Number(params.matchId);
  if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(matchId) || matchId <= 0) return new Response('Invalid id', { status: 400 });
  const where = and(eq(ruleMatches.id, matchId), eq(ruleMatches.ruleId, id));
  if (!db.select({ id: ruleMatches.id }).from(ruleMatches).where(where).get()) return new Response('Not found', { status: 404 });

  const changed = db.transaction((tx) => {
    tx.delete(ruleMatches).where(where).run();
    return deleteRuleIfEmpty(tx as unknown as AppDb, id);
  });
  for (const m of changed ?? []) broadcastMessage({ type: 'message:update', id: m.id, status: m.status });
  return new Response(JSON.stringify({ ruleDeleted: changed !== null }), { headers: { 'Content-Type': 'application/json' } });
};
