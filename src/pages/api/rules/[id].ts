import type { APIRoute } from 'astro';
import { and, eq, ne } from 'drizzle-orm';
import { db, type AppDb } from '../../../db/index.js';
import { rules } from '../../../db/schema.js';
import { parseStaticAmount } from '../../../lib/splits.js';
import { parsePickedId } from '../../../lib/new-account.js';
import { findWaitingForRule } from '../../../lib/auto-approve.js';
import { tryAccountTypeIndex } from '../../../lib/dynamic-direction.js';
import {
  listRules, deleteRule, deleteRuleIfEmpty, parseRuleAdditions, ruleAdditionsConflict, insertRuleAdditions, type ChangedMessage,
} from '../../../lib/rules.js';
import { broadcastMessage } from '../../../lib/sse.js';

// #278 — one Rule: rename / Firefly id / auto approve (PUT), delete (DELETE).
// SMS names and tag lines have their own routes under [id]/.
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const broadcast = (changed: ChangedMessage[]) => {
  for (const m of changed) broadcastMessage({ type: 'message:update', id: m.id, status: m.status });
};

function ruleId(params: Record<string, string | undefined>): number | null {
  const id = Number(params.id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// Body: { accountName?, accountId?, autoApprove?, autoApproveMaxAmount?,
// matches?: string[], tagLines?: [...] } — matches and tagLines are added, as
// in POST /api/rules (#280: the wizard joining this Rule saves in one call; a
// refused one saves nothing). A new accountName without accountId clears the old id (it named the old
// account). Turning auto approve off on a Rule with no SMS names and no tag
// lines deletes it (#278 Q7) and replies { deleted: true }.
export const PUT: APIRoute = async ({ params, request }) => {
  const id = ruleId(params);
  if (id === null) return new Response('Invalid id', { status: 400 });
  const existing = db.select().from(rules).where(eq(rules.id, id)).get();
  if (!existing) return new Response('Not found', { status: 404 });

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return new Response('Invalid JSON body', { status: 400 }); }
  if (!body || typeof body !== 'object') return new Response('Invalid JSON body', { status: 400 });

  const updates: Partial<typeof rules.$inferInsert> = {};
  if ('accountName' in body) {
    const accountName = typeof body.accountName === 'string' ? body.accountName.trim() : '';
    if (!accountName) return new Response('accountName cannot be empty', { status: 400 });
    if (db.select({ id: rules.id }).from(rules).where(and(eq(rules.accountName, accountName), ne(rules.id, id))).get()) {
      return new Response(`A Rule for "${accountName}" already exists`, { status: 409 });
    }
    updates.accountName = accountName;
    if (accountName !== existing.accountName) updates.accountId = null;
  }
  if ('accountId' in body) {
    const accountId = parsePickedId(body.accountId);
    if (accountId === undefined) return new Response('accountId must be a positive integer or null', { status: 400 });
    updates.accountId = accountId;
  }
  if ('autoApprove' in body) {
    if (typeof body.autoApprove !== 'boolean') return new Response('autoApprove must be a boolean', { status: 400 });
    updates.autoApprove = body.autoApprove;
  }
  if ('autoApproveMaxAmount' in body) {
    const max = parseStaticAmount(body.autoApproveMaxAmount);
    if (max === undefined) return new Response('autoApproveMaxAmount must be a positive decimal (e.g. "15.000") or empty', { status: 400 });
    updates.autoApproveMaxAmount = max;
  }
  const adds = parseRuleAdditions(body);
  if ('error' in adds) return new Response(adds.error, { status: adds.status });
  if (Object.keys(updates).length === 0 && !adds.matches.length && !adds.tagLines.length) {
    return new Response('Nothing to update (accountName, accountId, autoApprove, autoApproveMaxAmount, matches, tagLines)', { status: 400 });
  }
  const conflict = ruleAdditionsConflict(db, adds, id);
  if (conflict) return new Response(conflict.error, { status: conflict.status });

  // Checks above and writes below run with no await between: single writer.
  const changed = db.transaction((tx) => {
    const now = Date.now();
    tx.update(rules).set({ ...updates, updatedAt: now }).where(eq(rules.id, id)).run();
    insertRuleAdditions(tx, id, adds, now);
    return deleteRuleIfEmpty(tx as unknown as AppDb, id);
  });
  if (changed) {
    broadcast(changed);
    return json({ deleted: true });
  }
  const [row] = listRules(db, await tryAccountTypeIndex(db), id);
  // #257 — none while off; the UI lists these and offers to approve them through apply-waiting.
  const waitingIds = row.autoApprove ? findWaitingForRule(id) : [];
  return json({ ...row, waitingCount: waitingIds.length, waitingIds });
};

// Always succeeds (owner decision on #256, kept by #278): see deleteRule.
export const DELETE: APIRoute = ({ params }) => {
  const id = ruleId(params);
  if (id === null) return new Response('Invalid id', { status: 400 });
  if (!db.select({ id: rules.id }).from(rules).where(eq(rules.id, id)).get()) return new Response('Not found', { status: 404 });
  // Posted rows too: their trail step just went away.
  broadcast(db.transaction((tx) => deleteRule(tx as unknown as AppDb, id)));
  return new Response(null, { status: 204 });
};
