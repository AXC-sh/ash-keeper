import type { APIRoute } from 'astro';
import { asc, eq } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { accountOverrides, autoApproveRules } from '../../../db/schema.js';
import { parseStaticAmount } from '../../../lib/splits.js';
import { findWaitingForRule, selectRuleWithAlias } from '../../../lib/auto-approve.js';

// HDD-TODO #256 — CRUD for auto-approve rules (Settings → Auto approve).
// Error bodies text/plain, success bodies JSON (auto-tag-rules convention).

export const GET: APIRoute = () => {
  const rows = selectRuleWithAlias().orderBy(asc(autoApproveRules.id)).all();
  return new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } });
};

export const POST: APIRoute = async ({ request }) => {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }
  if (!body || typeof body !== 'object') return new Response('Invalid JSON body', { status: 400 });

  const accountOverrideId = body.accountOverrideId;
  if (typeof accountOverrideId !== 'number' || !Number.isInteger(accountOverrideId) || accountOverrideId <= 0) {
    return new Response('accountOverrideId (positive integer) is required', { status: 400 });
  }
  const maxAmount = parseStaticAmount(body.maxAmount);
  if (maxAmount === undefined) return new Response('maxAmount must be a positive decimal (e.g. "15.000") or empty', { status: 400 });
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
    return new Response('enabled must be a boolean', { status: 400 });
  }

  const alias = db.select({ id: accountOverrides.id }).from(accountOverrides)
    .where(eq(accountOverrides.id, accountOverrideId)).get();
  if (!alias) return new Response(`Alias ${accountOverrideId} not found`, { status: 404 });

  const duplicate = db.select({ id: autoApproveRules.id }).from(autoApproveRules)
    .where(eq(autoApproveRules.accountOverrideId, accountOverrideId)).get();
  if (duplicate) return new Response('This alias already has an auto-approve rule', { status: 409 });

  const now = Date.now();
  const [inserted] = db.insert(autoApproveRules).values({
    accountOverrideId,
    maxAmount,
    enabled: body.enabled ?? true,
    createdAt: now,
    updatedAt: now,
  }).returning({ id: autoApproveRules.id }).all();

  const row = selectRuleWithAlias().where(eq(autoApproveRules.id, inserted.id)).get();
  // #257 — the UI offers to approve these through apply-waiting.
  const waitingCount = findWaitingForRule(inserted.id).length;
  return new Response(JSON.stringify({ ...row, waitingCount }), { status: 201, headers: { 'Content-Type': 'application/json' } });
};
