import type { APIRoute } from 'astro';
import { eq, ne, and } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { currencyOverrides } from '../../../db/schema.js';

const ISO_CODE_RE = /^[A-Z]{3}$/i;

export const GET: APIRoute = ({ params }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const row = db.select().from(currencyOverrides).where(eq(currencyOverrides.id, id)).get();
  if (!row) return new Response('Not found', { status: 404 });

  return new Response(JSON.stringify(row), { headers: { 'Content-Type': 'application/json' } });
};

export const PUT: APIRoute = async ({ params, request }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const existing = db.select().from(currencyOverrides).where(eq(currencyOverrides.id, id)).get();
  if (!existing) return new Response('Not found', { status: 404 });

  let body: { rawText?: string; isoCode?: string };
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  const updates: Partial<typeof existing> = {};

  if (body.rawText != null) {
    const rawText = body.rawText.trim();
    if (!rawText) return new Response('rawText cannot be empty', { status: 400 });
    const conflict = db.select({ id: currencyOverrides.id })
      .from(currencyOverrides)
      .where(and(eq(currencyOverrides.rawText, rawText), ne(currencyOverrides.id, id)))
      .get();
    if (conflict) return new Response('A currency override for this text already exists', { status: 409 });
    updates.rawText = rawText;
  }

  if (body.isoCode != null) {
    const isoCode = body.isoCode.trim();
    if (!ISO_CODE_RE.test(isoCode)) return new Response('isoCode must be a 3-letter ISO 4217 code', { status: 400 });
    updates.isoCode = isoCode.toUpperCase();
  }

  updates.updatedAt = Date.now();

  // Note: renaming rawText here does NOT rewrite any message type's already-
  // built pattern — a type whose currency field is tagged with this name
  // has that name baked as a literal string into its own self-contained
  // regex (same self-contained-pattern precedent as dynamic-tokens'
  // PUT/DELETE, dynamic tokens). Only this registry's own lookup entry changes;
  // existing type patterns keep matching under the old text, and Firefly
  // posting-time normalization (normalizeExtractedCurrency) is looked up by
  // the message's own extracted raw text at post time, not by this row's id.
  const [row] = db.update(currencyOverrides).set(updates).where(eq(currencyOverrides.id, id)).returning().all();

  return new Response(JSON.stringify(row), { headers: { 'Content-Type': 'application/json' } });
};

// No FK check needed before delete, same as dynamic-tokens' DELETE — no
// other table references currency_overrides.id by foreign key. A type's
// saved pattern already embeds a currency name as a literal alternation
// string inside its own self-contained regex (built once at save time from
// whatever names existed then); deleting/renaming a currency override here
// never breaks an existing type's matching. It only affects newly-tagged
// spans in the type builder going forward, and future posting-time
// normalization (normalizeExtractedCurrency) for messages whose raw
// extracted currency text no longer has a matching registry row.
export const DELETE: APIRoute = ({ params }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const existing = db.select({ id: currencyOverrides.id }).from(currencyOverrides).where(eq(currencyOverrides.id, id)).get();
  if (!existing) return new Response('Not found', { status: 404 });

  db.delete(currencyOverrides).where(eq(currencyOverrides.id, id)).run();
  return new Response(null, { status: 204 });
};
