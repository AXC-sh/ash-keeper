import type { APIRoute } from 'astro';
import { eq, ne } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { banks, MANUAL_BANK_SLUG } from '../../db/schema.js';

export const GET: APIRoute = () => {
  const rows = db.select().from(banks).where(ne(banks.slug, MANUAL_BANK_SLUG)).all();
  return new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } });
};

// Items 7/9.12 — banks were seed-only (src/db/seed.ts) until now; this is
// the first way to add one without editing that file directly.
export const POST: APIRoute = async ({ request }) => {
  let body: { slug?: string; displayName?: string; senderMatch?: string };
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  const { slug, displayName, senderMatch } = body;
  if (!slug || !displayName || !senderMatch) {
    return new Response('slug, displayName, and senderMatch are required', { status: 400 });
  }
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
    return new Response('slug must be lowercase letters, digits, and hyphens only (e.g. "my-bank")', { status: 400 });
  }
  try {
    new RegExp(senderMatch);
  } catch {
    return new Response('senderMatch is not a valid regex', { status: 400 });
  }

  const existing = db.select({ slug: banks.slug }).from(banks).where(eq(banks.slug, slug)).get();
  if (existing) {
    return new Response(`A bank with slug "${slug}" already exists`, { status: 409 });
  }

  const [row] = db.insert(banks).values({
    slug, displayName, senderMatch, createdAt: Date.now(),
  }).returning().all();

  return new Response(JSON.stringify(row), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
};
