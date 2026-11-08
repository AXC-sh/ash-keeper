import type { APIRoute } from 'astro';
import {
  editMessage,
  validateManualAccountOverride,
  clearStalePickedIds,
  validateDirectionOverride,
  MessageNotFoundError,
  MessageNotReviewableError,
  MessagePostInProgressError,
  type EditableFields,
} from '../../../../lib/actions.js';
import { parseMessageId } from '../../../../lib/api-params.js';
import { parseSplitsInput, stripJournalIds, SplitError } from '../../../../lib/splits.js';

const STRING_EDITABLE_KEYS = [
  'extractedAmount',
  'extractedCurrency',
  'extractedCard',
  'extractedFromAccount',
  'extractedToAccount',
  'extractedDate',
  'extractedTime',
  // HDD-TODO #133 — literal Firefly account name override (mirrors
  // messageTypes.fromAccount/toAccount's plain-string shape), same
  // string|null validation as the extracted* fields above.
  'manualFromAccount',
  'manualToAccount',
  'customNote',
  // HDD-TODO #160 — Firefly category_name, plain string, same shape as
  // customNote above.
  'category',
  // HDD-TODO #217 — manual transactions only (see EditableFields).
  'description',
] as const;

// HDD-TODO #133 — a live card_accounts reference, validated as an
// integer|null below (not string|null like STRING_EDITABLE_KEYS).
const MAPPING_ID_EDITABLE_KEYS = [
  'manualFromAccountMappingId',
  'manualToAccountMappingId',
  // #262 — Firefly id of a manualFrom/ToAccount picked from the live list.
  'manualFromAccountId',
  'manualToAccountId',
] as const;

const MANUAL_OVERRIDE_KEYS = [
  'manualFromAccount', 'manualFromAccountMappingId', 'manualFromAccountId',
  'manualToAccount', 'manualToAccountMappingId', 'manualToAccountId',
] as const;

export const POST: APIRoute = async ({ params, request }) => {
  const id = parseMessageId(params);
  if (id instanceof Response) return id;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  const fields: EditableFields = {};
  for (const key of STRING_EDITABLE_KEYS) {
    if (key in body) {
      const value = body[key];
      if (value !== null && typeof value !== 'string') {
        return new Response(`${key} must be a string or null`, { status: 400 });
      }
      fields[key] = value;
    }
  }
  for (const key of MAPPING_ID_EDITABLE_KEYS) {
    if (key in body) {
      const value = body[key];
      if (value !== null && !(typeof value === 'number' && Number.isInteger(value))) {
        return new Response(`${key} must be an integer or null`, { status: 400 });
      }
      fields[key] = value;
    }
  }

  // HDD-TODO #141 — unlike STRING_EDITABLE_KEYS above, a provided (non-null)
  // computedBaseAmount must actually be numeric — it drives the Firefly
  // post's base-currency amount directly, same validation setBaseAmount's
  // own base-amount.ts route already applies to this same column.
  if ('computedBaseAmount' in body) {
    const value = body.computedBaseAmount;
    if (value !== null && (typeof value !== 'string' || isNaN(parseFloat(value)))) {
      return new Response('computedBaseAmount must be a numeric string or null', { status: 400 });
    }
    fields.computedBaseAmount = value as string | null;
  }

  // HDD-TODO #160 — messages.tags is stored as raw JSON text (same
  // convention as tokenValues); the wire contract here is the real array,
  // stringified once at this route boundary so editMessage's generic
  // `...fields` spread can write it straight to the text column.
  if ('tags' in body) {
    const value = body.tags;
    if (value !== null && !(Array.isArray(value) && value.every((v) => typeof v === 'string'))) {
      return new Response('tags must be an array of strings or null', { status: 400 });
    }
    fields.tags = value && value.length > 0 ? JSON.stringify(value) : null;
  }

  // Auto-tag rules — a human writing either field takes permanent ownership of it:
  // clear that field's auto-tag provenance timestamp so the Edit popup can
  // never keep claiming a hand-typed value came from a rule, and so a
  // future "re-apply over rule-seeded values" mode leaves it alone. Keyed
  // on presence in the body, not on the value differing — an explicit
  // re-save of the same string is still a human decision about that field.
  // HDD-TODO #200 — split shape checked here; fit against the row's total
  // (and the foreign-currency refusal) in editMessage. A pending row has no
  // Firefly journals, so any client-sent journalId is dropped.
  if ('splits' in body) {
    if (body.splits === null) {
      fields.splits = null;
    } else {
      const parts = parseSplitsInput(body.splits);
      if (typeof parts === 'string') return new Response(parts, { status: 400 });
      fields.splits = JSON.stringify(stripJournalIds(parts));
    }
  }

  if ('category' in body) fields.categoryAutoTaggedAt = null;
  if ('tags' in body) fields.tagsAutoTaggedAt = null;

  // HDD-TODO #133 — only validate (and pay for the extra select) when a
  // manual-override field is actually part of this edit; the common case
  // (editing extractedAmount/Currency/etc.) never touches these fields.
  clearStalePickedIds(fields);
  if (MANUAL_OVERRIDE_KEYS.some((key) => key in fields)) {
    const validationError = validateManualAccountOverride(id, fields);
    if (validationError) return new Response(validationError.message, { status: validationError.status });
  }

  if ('direction' in body) {
    const validationError = validateDirectionOverride(id, body.direction);
    if (validationError) return new Response(validationError.message, { status: validationError.status });
    fields.direction = body.direction as EditableFields['direction'];
  }

  try {
    editMessage(id, fields);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof MessageNotFoundError) return new Response('Message not found', { status: 404 });
    if (err instanceof SplitError) return new Response(err.message, { status: 400 });
    if (err instanceof MessageNotReviewableError || err instanceof MessagePostInProgressError) return new Response(err.message, { status: 409 });
    console.error('[edit] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
