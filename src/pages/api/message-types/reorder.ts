import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { messageTypes } from '../../../db/schema.js';

// HDD-TODO #10 — within-bank drag reorder. Takes the full ordered id list
// for one bank (not a single from/to index pair) so the client can compute
// the new order however it likes (drop-above/below a card, etc.) and this
// endpoint just persists it as sortOrder = array index, in one transaction.
export const PATCH: APIRoute = async ({ request }) => {
  let body: { bankSlug?: string; orderedIds?: number[] };
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  if (!body.bankSlug || !Array.isArray(body.orderedIds) || body.orderedIds.length === 0
    || body.orderedIds.some((id) => !Number.isInteger(id))) {
    return new Response('bankSlug and a non-empty orderedIds[] of integers are required', { status: 400 });
  }

  // Verify every id actually belongs to this bank before writing — a stale
  // client-side list (e.g. a type moved to another bank from a concurrent
  // tab) shouldn't silently reassign sortOrder across banks.
  const existing = db.select({ id: messageTypes.id })
    .from(messageTypes).where(eq(messageTypes.bankSlug, body.bankSlug)).all();
  const validIds = new Set(existing.map((r) => r.id));
  const orderedIds = body.orderedIds.filter((id) => validIds.has(id));

  const now = Date.now();
  db.transaction((tx) => {
    orderedIds.forEach((id, index) => {
      tx.update(messageTypes).set({ sortOrder: index, updatedAt: now }).where(eq(messageTypes.id, id)).run();
    });
  });

  return new Response(null, { status: 204 });
};
