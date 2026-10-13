import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { accountOverrides } from '../../db/schema.js';

// HDD-TODO #214 — global "account X is always actually account Y" redirect,
// unscoped (no bankSlug/kind, unlike card-accounts.ts) — mirrors that
// route's GET/POST/DELETE shape minus everything bank/kind-related.
export const GET: APIRoute = () => {
  const rows = db.select().from(accountOverrides).all();
  return new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } });
};

export const POST: APIRoute = async ({ request }) => {
  let body: { originalAccountName?: string; overrideAccountName?: string };
  try { body = await request.json(); }
  catch { return new Response('Invalid JSON', { status: 400 }); }

  const originalAccountName = body.originalAccountName?.trim();
  const overrideAccountName = body.overrideAccountName?.trim();
  if (!originalAccountName || !overrideAccountName) {
    return new Response('originalAccountName, overrideAccountName are required', { status: 400 });
  }

  // No two overrides may target the same original — avoids silent
  // last-wins ambiguity in applyAccountOverride's .find(). Exact match,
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
    createdAt: Date.now(),
  }).returning().all();

  return new Response(JSON.stringify(row), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
};

// No fk-cascade-delete-check needed here (unlike card-accounts.ts's DELETE)
// — nothing references account_overrides rows by id; it has no downstream
// consumers other than applyAccountOverride's own by-value lookup at
// resolution time.
export const DELETE: APIRoute = ({ url }) => {
  const idParam = url.searchParams.get('id');
  const id = idParam ? Number(idParam) : NaN;
  if (!Number.isInteger(id)) {
    return new Response('id query param (integer) is required', { status: 400 });
  }

  db.delete(accountOverrides).where(eq(accountOverrides.id, id)).run();
  return new Response(null, { status: 204 });
};
