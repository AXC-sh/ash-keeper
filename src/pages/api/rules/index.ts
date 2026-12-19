import type { APIRoute } from 'astro';
import { db } from '../../../db/index.js';
import { rules } from '../../../db/schema.js';
import { eq } from 'drizzle-orm';
import { parseStaticAmount } from '../../../lib/splits.js';
import { parsePickedId } from '../../../lib/new-account.js';
import { findWaitingForRule } from '../../../lib/auto-approve.js';
import { tryAccountTypeIndex } from '../../../lib/dynamic-direction.js';
import { listRules, parseRuleAdditions, ruleAdditionsConflict, insertRuleAdditions } from '../../../lib/rules.js';

// #278 — Rules (Settings → Rules). Error bodies text/plain, success bodies
// JSON (auto-tag-rules convention). Contract: data/phase2-api.md in the
// #278 worktree; summary in src/lib/rules.ts.
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// ?myAccount=0: myAccount stays null and Firefly is not asked (up to 2 s), for
// callers that don't show it (#280: Review's useAutoApproveAliasIds).
export const GET: APIRoute = async ({ url }) =>
  json(listRules(db, url.searchParams.get('myAccount') === '0' ? null : await tryAccountTypeIndex(db)));

// Body: { accountName, accountId?, matches?: string[], tagLines?: [{ messageTypeId,
// fromAccount?, category?, tags? }], autoApprove?, autoApproveMaxAmount? }.
// A Rule must hold something (#278 Q7: empty Rules don't exist).
export const POST: APIRoute = async ({ request }) => {
  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return new Response('Invalid JSON body', { status: 400 }); }
  if (!body || typeof body !== 'object') return new Response('Invalid JSON body', { status: 400 });

  const accountName = typeof body.accountName === 'string' ? body.accountName.trim() : '';
  if (!accountName) return new Response('accountName is required', { status: 400 });
  const accountId = parsePickedId(body.accountId);
  if (accountId === undefined) return new Response('accountId must be a positive integer or null', { status: 400 });
  const autoApproveMaxAmount = parseStaticAmount(body.autoApproveMaxAmount);
  if (autoApproveMaxAmount === undefined) return new Response('autoApproveMaxAmount must be a positive decimal (e.g. "15.000") or empty', { status: 400 });
  if (body.autoApprove !== undefined && typeof body.autoApprove !== 'boolean') return new Response('autoApprove must be a boolean', { status: 400 });
  const autoApprove = body.autoApprove === true;

  const adds = parseRuleAdditions(body);
  if ('error' in adds) return new Response(adds.error, { status: adds.status });
  if (!adds.matches.length && !adds.tagLines.length && !autoApprove) {
    return new Response('A Rule needs an SMS name, a tag line or auto approve', { status: 400 });
  }
  if (db.select({ id: rules.id }).from(rules).where(eq(rules.accountName, accountName)).get()) {
    return new Response(`A Rule for "${accountName}" already exists`, { status: 409 });
  }

  const conflict = ruleAdditionsConflict(db, adds);
  if (conflict) return new Response(conflict.error, { status: conflict.status });

  // Checks above and inserts below run with no await between: single writer.
  const now = Date.now();
  const ruleId = db.transaction((tx) => {
    const [rule] = tx.insert(rules).values({ accountName, accountId, autoApprove, autoApproveMaxAmount, createdAt: now, updatedAt: now })
      .returning({ id: rules.id }).all();
    insertRuleAdditions(tx, rule.id, adds, now);
    return rule.id;
  });

  const [row] = listRules(db, await tryAccountTypeIndex(db), ruleId);
  // #257 — the UI offers to approve these through apply-waiting.
  // #278 (owner): the switch-on confirm lists these rows before anything posts.
  const waitingIds = autoApprove ? findWaitingForRule(ruleId) : [];
  return json({ ...row, waitingCount: waitingIds.length, waitingIds }, 201);
};
