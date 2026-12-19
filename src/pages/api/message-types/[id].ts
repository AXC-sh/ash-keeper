import type { APIRoute } from 'astro';
import { eq, sql } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { messageTypes, messages, banks, cardAccounts, TYPE_DIRECTIONS } from '../../../db/schema.js';
import { deleteTagLinesOfTypes } from '../../../lib/rules.js';
import { broadcastMessage } from '../../../lib/sse.js';
import type { AppDb } from '../../../db/index.js';
import { reevaluatePendingTriage } from '../../../lib/actions.js';
import { parseStaticAmount } from '../../../lib/splits.js';
import { parsePickedId } from '../../../lib/new-account.js';

export const GET: APIRoute = ({ params }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const row = db.select().from(messageTypes).where(eq(messageTypes.id, id)).get();
  if (!row) return new Response('Not found', { status: 404 });

  return new Response(JSON.stringify(row), { headers: { 'Content-Type': 'application/json' } });
};

export const PUT: APIRoute = async ({ params, request }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const existing = db.select().from(messageTypes).where(eq(messageTypes.id, id)).get();
  if (!existing) return new Response('Not found', { status: 404 });

  let body: {
    bankSlug?: string;
    name?: string;
    pattern?: string;
    fieldMap?: unknown;
    fromAccount?: string | null;
    toAccount?: string | null;
    // HDD-TODO #117 — a live reference to a card_accounts row, mutually
    // exclusive with fromAccount/toAccount respectively.
    fromAccountMappingId?: number | null;
    toAccountMappingId?: number | null;
    // #262 — Firefly ids of fromAccount/toAccount picked from the live list.
    fromAccountId?: unknown;
    toAccountId?: unknown;
    descriptionTemplate?: string | null;
    cardResolvesSide?: 'source' | 'destination' | 'none';
    direction?: (typeof TYPE_DIRECTIONS)[number];
    autoApprove?: boolean;
    ignored?: boolean;
    staticCurrency?: string | null;
    staticAmount?: string | null;
    useExternalId?: boolean;
    errorIfDuplicateHash?: boolean;
    sampleSms?: string;
  };

  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  if (body.direction != null && !TYPE_DIRECTIONS.includes(body.direction)) {
    return new Response(`direction must be one of ${TYPE_DIRECTIONS.join(', ')}`, { status: 400 });
  }
  if (body.pattern != null) {
    try {
      new RegExp(body.pattern, 'u');
    } catch {
      return new Response('pattern is not a valid regex', { status: 400 });
    }
  }

  // Item 9.13 — drag-and-drop reassignment to a different bank. Card/
  // account mappings (card_accounts) aren't touched: they're keyed by
  // (bankSlug, kind, identifier), not by message_type id, so moving a type
  // doesn't move or orphan any mapping.
  const bankChanged = body.bankSlug != null && body.bankSlug !== existing.bankSlug;
  // HDD-TODO #117, decision 7 — a type holding a live mapping reference on
  // either side can't move bank until the reference is cleared first (a
  // separate, prior PUT) — blocked here rather than silently nulling the
  // reference or allowing a cross-bank dangling pointer. Checked against
  // the *existing* row, not this request's incoming body, matching the
  // decision's own wording ("currently has... set").
  if (bankChanged && (existing.fromAccountMappingId != null || existing.toAccountMappingId != null)) {
    return new Response(
      'Cannot move a type to a different bank while it holds a live account-mapping reference — clear fromAccountMappingId/toAccountMappingId first',
      { status: 409 },
    );
  }
  let sortOrderOnBankChange: number | undefined;
  if (bankChanged) {
    const targetBank = db.select({ slug: banks.slug }).from(banks).where(eq(banks.slug, body.bankSlug!)).get();
    if (!targetBank) return new Response('Bank not found', { status: 404 });
    // HDD-TODO #10 — a type dropped onto a different bank's section lands
    // at the end of that bank's card list, not carrying over its old
    // sortOrder (which was only meaningful relative to its previous bank's
    // other types).
    const maxOrderRow = db.select({ max: sql<number | null>`max(${messageTypes.sortOrder})` })
      .from(messageTypes).where(eq(messageTypes.bankSlug, body.bankSlug!)).get();
    sortOrderOnBankChange = (maxOrderRow?.max ?? -1) + 1;
  }

  // HDD-TODO #117 — mutual exclusivity + same-bank validation for the two
  // mapping-id fields, computed against the *effective* post-update value
  // (existing row merged with this request's changes), not just the raw
  // body — otherwise a PUT that sets fromAccount without also clearing an
  // already-set fromAccountMappingId (or vice versa) would silently leave
  // both populated.
  const effectiveBankSlug = bankChanged ? body.bankSlug! : existing.bankSlug;
  const effectiveFromAccount = 'fromAccount' in body ? (body.fromAccount ?? null) : existing.fromAccount;
  const effectiveFromAccountMappingId = 'fromAccountMappingId' in body ? (body.fromAccountMappingId ?? null) : existing.fromAccountMappingId;
  const effectiveToAccount = 'toAccount' in body ? (body.toAccount ?? null) : existing.toAccount;
  const effectiveToAccountMappingId = 'toAccountMappingId' in body ? (body.toAccountMappingId ?? null) : existing.toAccountMappingId;
  if (effectiveFromAccount != null && effectiveFromAccountMappingId != null) {
    return new Response('fromAccount and fromAccountMappingId are mutually exclusive', { status: 400 });
  }
  if (effectiveToAccount != null && effectiveToAccountMappingId != null) {
    return new Response('toAccount and toAccountMappingId are mutually exclusive', { status: 400 });
  }
  // #262 — a picked id follows its name: a name sent without one clears it.
  const effectiveId = (nameKey: 'fromAccount' | 'toAccount', idKey: 'fromAccountId' | 'toAccountId') =>
    nameKey in body || idKey in body ? parsePickedId(body[idKey]) : existing[idKey];
  const effectiveFromAccountId = effectiveId('fromAccount', 'fromAccountId');
  const effectiveToAccountId = effectiveId('toAccount', 'toAccountId');
  if (effectiveFromAccountId === undefined || effectiveToAccountId === undefined) {
    return new Response('fromAccountId/toAccountId must be a positive integer or null', { status: 400 });
  }
  if ((effectiveFromAccountId != null && effectiveFromAccount == null) || (effectiveToAccountId != null && effectiveToAccount == null)) {
    return new Response('fromAccountId/toAccountId need their account name', { status: 400 });
  }
  for (const mappingId of [effectiveFromAccountMappingId, effectiveToAccountMappingId]) {
    if (mappingId == null) continue;
    const target = db.select().from(cardAccounts).where(eq(cardAccounts.id, mappingId)).get();
    if (!target) return new Response(`Mapping ${mappingId} not found`, { status: 404 });
    if (target.bankSlug !== effectiveBankSlug) {
      return new Response(`Mapping ${mappingId} must belong to the same bank`, { status: 400 });
    }
  }

  const staticAmount = 'staticAmount' in body ? parseStaticAmount(body.staticAmount) : null;
  if (staticAmount === undefined) return new Response('staticAmount must be a positive decimal', { status: 400 });

  const updates: Partial<typeof existing> = {
    ...(bankChanged && { bankSlug: body.bankSlug! }),
    ...(body.name != null && { name: body.name }),
    ...(body.pattern != null && { pattern: body.pattern }),
    ...(body.fieldMap != null && { fieldMap: body.fieldMap as string }),
    ...('fromAccount' in body && { fromAccount: body.fromAccount ?? null }),
    ...('toAccount' in body && { toAccount: body.toAccount ?? null }),
    ...('fromAccountMappingId' in body && { fromAccountMappingId: body.fromAccountMappingId ?? null }),
    ...('toAccountMappingId' in body && { toAccountMappingId: body.toAccountMappingId ?? null }),
    fromAccountId: effectiveFromAccountId,
    toAccountId: effectiveToAccountId,
    ...('descriptionTemplate' in body && { descriptionTemplate: body.descriptionTemplate ?? null }),
    ...(body.cardResolvesSide != null && { cardResolvesSide: body.cardResolvesSide }),
    ...(body.direction != null && { direction: body.direction }),
    ...(body.sampleSms != null && { sampleSms: body.sampleSms }),
    ...('staticAmount' in body && { staticAmount }),
    ...('staticCurrency' in body && { staticCurrency: body.staticCurrency ?? null }),
    ...(body.useExternalId != null && { useExternalId: body.useExternalId }),
    ...(body.errorIfDuplicateHash != null && { errorIfDuplicateHash: body.errorIfDuplicateHash }),
    ...(body.ignored != null && { ignored: body.ignored }),
    ...(sortOrderOnBankChange != null && { sortOrder: sortOrderOnBankChange }),
    autoApprove: body.autoApprove ?? existing.autoApprove,
    updatedAt: Date.now(),
  };

  const [row] = db.update(messageTypes).set(updates).where(eq(messageTypes.id, id)).returning().all();

  // A type moved to a new bank was never a match for the old bank's
  // pending_triage backlog by definition (if it had matched, those rows
  // wouldn't still be pending_triage) — only the new bank needs a fresh
  // look.
  await reevaluatePendingTriage(bankChanged ? body.bankSlug! : existing.bankSlug);

  return new Response(JSON.stringify(row), { headers: { 'Content-Type': 'application/json' } });
};

export const DELETE: APIRoute = ({ params }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Invalid id', { status: 400 });

  const existing = db.select({ id: messageTypes.id }).from(messageTypes).where(eq(messageTypes.id, id)).get();
  if (!existing) return new Response('Not found', { status: 404 });

  // All three statements are atomic, matching deleteBank()'s own
  // transaction. Each one is destructive and irreversible on its own, and a
  // failure of any later statement leaves an inconsistent state that gives
  // the user no indication of what happened:
  //   - if the messageTypes delete fails, the type survives with its rules
  //     already gone (rules silently stop firing for a type that still
  //     exists), and every message that referenced it has already lost its
  //     typeId — real history, not config.
  // The messages/messageTypes pair was already non-transactional before the
  // auto-tag rules work added the rules delete (it dates to the route's original
  // implementation); the third statement made an existing exposure worse
  // rather than creating it, so all three are wrapped, not just the new one.
  const changed = db.transaction((tx) => {
    // Null the FK on any messages referencing this type before deleting — preserves history
    tx.update(messages).set({ typeId: null }).where(eq(messages.typeId, id)).run();
    // Rule tag lines (#278; were auto_tag_rules) — message_type_id is NOT NULL, so the null-the-FK
    // pattern above is unavailable here and PRAGMA foreign_keys = ON would
    // reject the delete below outright. Decided per-table per
    // fk-cascade-delete-check rather than copied: an auto-tag rule is pure
    // configuration with no meaning once its type is gone — it touches no
    // history and no posted transaction, unlike messages above — so
    // cascade-deleting it is right, where blocking the delete with a 409
    // would only force the user to hand-delete config that can no longer do
    // anything. Already-seeded category/tags on messages are unaffected:
    // provenance is a timestamp, not a FK to this row.
    // A Rule left empty goes too (#278 Q7).
    const emptied = deleteTagLinesOfTypes(tx as unknown as AppDb, [id]);
    tx.delete(messageTypes).where(eq(messageTypes.id, id)).run();
    return emptied;
  });
  for (const m of changed) broadcastMessage({ type: 'message:update', id: m.id, status: m.status });

  return new Response(null, { status: 204 });
};
