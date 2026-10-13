import type { APIRoute } from 'astro';
import { eq, sql } from 'drizzle-orm';
import { db } from '../../../../db/index.js';
import { messageTypes } from '../../../../db/schema.js';

// Item 9.13 — duplicates a type in place (same bank) so the user can
// start from a working pattern instead of building a similar one from
// scratch. The clone is inert until edited: identical pattern/fieldMap
// means classify() would just match whichever of the two comes first for
// any SMS that matches both, so a same-bank clone is only useful as a
// starting point for a deliberate edit, not as a second live rule.
export const POST: APIRoute = ({ params }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const source = db.select().from(messageTypes).where(eq(messageTypes.id, id)).get();
  if (!source) return new Response('Not found', { status: 404 });

  // HDD-TODO #169 — without this, sortOrder defaults to 0 and the clone
  // jumps to the front of the bank's card list (GET orders by sortOrder
  // asc), silently reordering the user's arranged list. Same max(sortOrder)+1
  // pattern as POST /message-types and the bank-change path in PUT [id].ts.
  const maxOrderRow = db.select({ max: sql<number | null>`max(${messageTypes.sortOrder})` })
    .from(messageTypes).where(eq(messageTypes.bankSlug, source.bankSlug)).get();
  const sortOrder = (maxOrderRow?.max ?? -1) + 1;

  const now = Date.now();
  const [row] = db.insert(messageTypes).values({
    bankSlug: source.bankSlug,
    name: `${source.name} (copy)`,
    sortOrder,
    pattern: source.pattern,
    fieldMap: source.fieldMap,
    fromAccount: source.fromAccount,
    toAccount: source.toAccount,
    descriptionTemplate: source.descriptionTemplate,
    cardResolvesSide: source.cardResolvesSide,
    direction: source.direction,
    // Never clone autoApprove=true — a duplicate landing in the pipeline
    // silently posting unattended, with no human having seen it match
    // even once yet, would violate the "seen it match correctly at least
    // once" convention this button already asks for elsewhere.
    autoApprove: false,
    staticCurrency: source.staticCurrency,
    staticAmount: source.staticAmount,
    useExternalId: source.useExternalId,
    errorIfDuplicateHash: source.errorIfDuplicateHash,
    sampleSms: source.sampleSms,
    createdAt: now,
    updatedAt: now,
  }).returning().all();

  return new Response(JSON.stringify(row), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
};
