import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { accountOverrides, autoApproveRules } from '../../db/schema.js';

// HDD-TODO #154 — global "account X is always actually account Y" redirect,
// unscoped (no bankSlug/kind, unlike card-accounts.ts) — mirrors that
// route's GET/POST/DELETE shape minus everything bank/kind-related.
export const GET: APIRoute = () => {
  const rows = db.select().from(accountOverrides).all();
  return new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } });
};

export const POST: APIRoute = async ({ request }) => {
  let body: { originalAccountName?: string; overrideAccountName?: string; overrideAccountId?: unknown };
  try { body = await request.json(); }
  catch { return new Response('Invalid JSON', { status: 400 }); }

  const originalAccountName = body.originalAccountName?.trim();
  const overrideAccountName = body.overrideAccountName?.trim();
  if (!originalAccountName || !overrideAccountName) {
    return new Response('originalAccountName, overrideAccountName are required', { status: 400 });
  }
  // #262 — the target's Firefly id when it was picked from the live list.
  const overrideAccountId = body.overrideAccountId ?? null;
  if (overrideAccountId !== null && !(typeof overrideAccountId === 'number' && Number.isInteger(overrideAccountId) && overrideAccountId > 0)) {
    return new Response('overrideAccountId must be a positive integer or null', { status: 400 });
  }

  // No two overrides may target the same original — avoids silent
  // last-wins ambiguity in findAccountOverride's .find(). Exact match,
  // trimmed, case-sensitive — same convention as the match itself
  // (resolve-accounts.ts).
  const existing = db.select().from(accountOverrides)
    .where(eq(accountOverrides.originalAccountName, originalAccountName))
    .get();
  if (existing) {
    return new Response(
      JSON.stringify({ error: `An override for "${originalAccountName}" already exists` }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const [row] = db.insert(accountOverrides).values({
    originalAccountName,
    overrideAccountName,
    overrideAccountId,
    createdAt: Date.now(),
  }).returning().all();

  return new Response(JSON.stringify(row), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
};

// HDD-TODO #256 — an auto_approve_rules row references the alias by id:
// blocked (409) while one does, same "block, don't break a live reference"
// rule as card-accounts.ts (fk-cascade-delete-check skill). Delete the rule
// in Settings → Auto approve first.
export const DELETE: APIRoute = ({ url }) => {
  const idParam = url.searchParams.get('id');
  const id = idParam ? Number(idParam) : NaN;
  if (!Number.isInteger(id)) {
    return new Response('id query param (integer) is required', { status: 400 });
  }

  const rule = db.select({ id: autoApproveRules.id }).from(autoApproveRules)
    .where(eq(autoApproveRules.accountOverrideId, id)).get();
  if (rule) {
    return new Response('Delete its Auto approve entry first', { status: 409 });
  }

  db.delete(accountOverrides).where(eq(accountOverrides.id, id)).run();
  return new Response(null, { status: 204 });
};
