import type { APIRoute } from 'astro';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { cardAccounts, banks, messageTypes, messages } from '../../db/schema.js';
import { parsePickedId } from '../../lib/new-account.js';
export const GET: APIRoute = ({ url }) => {
  const bankSlug = url.searchParams.get('bank');
  const kind = url.searchParams.get('kind');
  const conditions = [
    bankSlug ? eq(cardAccounts.bankSlug, bankSlug) : undefined,
    kind === 'card' || kind === 'account' ? eq(cardAccounts.kind, kind) : undefined,
  ].filter((c) => c !== undefined);

  const rows = conditions.length > 0
    ? db.select().from(cardAccounts).where(and(...conditions)).all()
    : db.select().from(cardAccounts).all();
  return new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } });
};

export const POST: APIRoute = async ({ request }) => {
  let body: { bankSlug?: string; kind?: string; identifier?: string; accountName?: string | null; targetMappingId?: number | null; accountId?: unknown };
  try { body = await request.json(); }
  catch { return new Response('Invalid JSON', { status: 400 }); }

  const kind = body.kind === 'account' ? 'account' : 'card'; // default 'card' for back-compat
  if (!body.bankSlug || !body.identifier) {
    return new Response('bankSlug, identifier are required', { status: 400 });
  }
  if (kind === 'card' && !/^\d{1,10}$/.test(body.identifier)) {
    return new Response('identifier must be digits only for a card mapping', { status: 400 });
  }
  // No shape restriction for 'account' — since HDD-TODO #36 merged the
  // account/merchant tag vocabulary, an account-kind identifier is either
  // a masked account number (e.g. "500*1234") or free-text merchant/payee
  // text (e.g. "ONLINE*PAYMENTS TEMP"), the same as a bare from_account/
  // to_account tag's literal fallback already allows unvalidated.

  // HDD-TODO #117 — a mapping is either a direct Firefly account name or a
  // chain reference to another mapping, exactly one of the two, app-
  // enforced (no DB CHECK — same convention as messageTypes' own
  // fromAccount/fromAccountMappingId pairing below).
  const hasAccountName = body.accountName != null && body.accountName !== '';
  const hasTargetMappingId = body.targetMappingId != null;
  if (hasAccountName === hasTargetMappingId) {
    return new Response('Exactly one of accountName or targetMappingId is required', { status: 400 });
  }

  // #262 — Firefly id of accountName when picked from the live list.
  const accountId = parsePickedId(body.accountId);
  if (accountId === undefined) return new Response('accountId must be a positive integer or null', { status: 400 });
  if (accountId != null && !hasAccountName) return new Response('accountId needs accountName', { status: 400 });

  const bank = db.select({ slug: banks.slug }).from(banks).where(eq(banks.slug, body.bankSlug)).get();
  if (!bank) return new Response('Bank not found', { status: 404 });

  if (hasTargetMappingId) {
    const target = db.select().from(cardAccounts).where(eq(cardAccounts.id, body.targetMappingId!)).get();
    if (!target) return new Response('targetMappingId not found', { status: 404 });
    if (target.bankSlug !== body.bankSlug) {
      return new Response('targetMappingId must belong to the same bank', { status: 400 });
    }
  }

  const [row] = db.insert(cardAccounts).values({
    bankSlug: body.bankSlug,
    kind,
    identifier: body.identifier,
    accountName: hasAccountName ? body.accountName! : null,
    targetMappingId: hasTargetMappingId ? body.targetMappingId! : null,
    accountId,
    createdAt: Date.now(),
  }).returning().all();

  return new Response(JSON.stringify(row), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
};

// Delete-by-id (query param, matching this route's existing GET ?bank= style
// rather than a new [id].ts file) — needed once mappings became editable
// from the per-bank panel in SettingsPopup.tsx, not just create-time-only
// like TypeBuilder's own list. POST does no dedupe on (bankSlug, kind,
// identifier), so id is the only unambiguous key to delete by.
//
// HDD-TODO #117 — mandatory pre-check, not optional polish: once
// fromAccountMappingId/toAccountMappingId/targetMappingId exist as real FK
// columns, PRAGMA foreign_keys=ON (src/db/index.ts) means an unblocked
// delete on a referenced row throws a raw SQLITE_CONSTRAINT_FOREIGNKEY
// (ugly 500) with or without this check — this turns that into a clean 409
// instead. See .claude/skills/fk-cascade-delete-check — blocking (not
// null-then-delete, not cascade) is the right choice here since these FKs
// are nullable but a mapping's referrers are live configuration a delete
// shouldn't silently break.
export const DELETE: APIRoute = ({ url }) => {
  const idParam = url.searchParams.get('id');
  const id = idParam ? Number(idParam) : NaN;
  if (!Number.isInteger(id)) {
    return new Response('id query param (integer) is required', { status: 400 });
  }

  const referencingTypes = db.select({ id: messageTypes.id, name: messageTypes.name })
    .from(messageTypes)
    .where(eq(messageTypes.fromAccountMappingId, id))
    .all()
    .concat(
      db.select({ id: messageTypes.id, name: messageTypes.name })
        .from(messageTypes)
        .where(eq(messageTypes.toAccountMappingId, id))
        .all(),
    )
    // dedupe (a type could reference this mapping on both sides)
    .filter((t, i, arr) => arr.findIndex((x) => x.id === t.id) === i);

  const referencingMappings = db.select({ id: cardAccounts.id, identifier: cardAccounts.identifier })
    .from(cardAccounts)
    .where(eq(cardAccounts.targetMappingId, id))
    .all();

  // HDD-TODO #133 — messages.manualFromAccountMappingId/manualToAccountMappingId
  // are the same live-reference pattern one level down from messageTypes'
  // own fromAccountMappingId/toAccountMappingId — a message row has no
  // display name the way a type does, so the id (plus bankSlug) is what the
  // 409 body surfaces for this list.
  const referencingMessages = db.select({ id: messages.id, bankSlug: messages.bankSlug })
    .from(messages)
    .where(eq(messages.manualFromAccountMappingId, id))
    .all()
    .concat(
      db.select({ id: messages.id, bankSlug: messages.bankSlug })
        .from(messages)
        .where(eq(messages.manualToAccountMappingId, id))
        .all(),
    )
    // dedupe (a message could reference this mapping on both sides)
    .filter((m, i, arr) => arr.findIndex((x) => x.id === m.id) === i);

  if (referencingTypes.length > 0 || referencingMappings.length > 0 || referencingMessages.length > 0) {
    return new Response(
      JSON.stringify({
        error: 'This mapping is still referenced and cannot be deleted',
        referencingTypes,
        referencingMappings,
        referencingMessages,
      }),
      { status: 409, headers: { 'Content-Type': 'application/json' } },
    );
  }

  db.delete(cardAccounts).where(eq(cardAccounts.id, id)).run();
  return new Response(null, { status: 204 });
};
