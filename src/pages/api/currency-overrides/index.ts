import type { APIRoute } from 'astro';
import { asc, eq } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { currencyOverrides } from '../../../db/schema.js';

// Currency-overrides feature — CRUD for the user-editable currency-name →
// ISO 4217 code registry. Mirrors dynamic-tokens' route-splitting
// convention (index.ts for list/create, [id].ts for get-one/update/delete)
// and its validate-then-409-then-insert ordering, adjusted for this
// table's own fields (rawText/isoCode instead of name/shape, and an
// ISO-4217-shape check instead of a regex-compiles check).

const ISO_CODE_RE = /^[A-Z]{3}$/i;

export const GET: APIRoute = () => {
  const rows = db.select().from(currencyOverrides).orderBy(asc(currencyOverrides.rawText)).all();
  return new Response(JSON.stringify(rows), {
    headers: { 'Content-Type': 'application/json' },
  });
};

export const POST: APIRoute = async ({ request }) => {
  let body: { rawText?: string; isoCode?: string };
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  const rawText = body.rawText?.trim();
  if (!rawText) {
    return new Response('rawText is required', { status: 400 });
  }

  const isoCode = body.isoCode?.trim();
  if (!isoCode || !ISO_CODE_RE.test(isoCode)) {
    return new Response('isoCode must be a 3-letter ISO 4217 code', { status: 400 });
  }

  const existing = db.select({ id: currencyOverrides.id }).from(currencyOverrides).where(eq(currencyOverrides.rawText, rawText)).get();
  if (existing) {
    return new Response('A currency override for this text already exists', { status: 409 });
  }

  const now = Date.now();
  const [row] = db.insert(currencyOverrides).values({
    rawText,
    isoCode: isoCode.toUpperCase(),
    createdAt: now,
    updatedAt: now,
  }).returning().all();

  return new Response(JSON.stringify(row), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
};
