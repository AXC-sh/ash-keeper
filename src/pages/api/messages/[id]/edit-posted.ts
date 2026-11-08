import type { APIRoute } from 'astro';
import {
  editPostedMessage,
  validateManualAccountOverride,
  clearStalePickedIds,
  validateDirectionOverride,
  MessageNotFoundError,
  MessageNotPostedError,
  type EditableFields,
} from '../../../../lib/actions.js';
import { parseMessageId } from '../../../../lib/api-params.js';
import { parseSplitsInput, SplitError } from '../../../../lib/splits.js';

// Same editable-field set as edit.ts's pre-post EDITABLE_KEYS — see
// buildTransactionPayload for which of these actually feed the Firefly
// payload; extractedCard/extractedFromAccount/extractedToAccount and
// manualFromAccount/manualFromAccountMappingId/manualToAccount/
// manualToAccountMappingId (HDD-TODO #133) all affect account resolution on
// re-push (resolve-accounts.ts).
const STRING_EDITABLE_KEYS = [
  'extractedAmount',
  'extractedCurrency',
  'extractedCard',
  'extractedFromAccount',
  'extractedToAccount',
  'extractedDate',
  'extractedTime',
  'manualFromAccount',
  'manualToAccount',
  'customNote',
  // HDD-TODO #160 — Firefly category_name, plain string.
  'category',
  // HDD-TODO #217 — manual transactions only (see EditableFields).
  'description',
] as const;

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

// HDD-TODO #97 — corrects an already-posted transaction. Distinct from
// edit.ts, which only ever operates on pending_review/post_failed/rejected
// rows (never touches Firefly at all) — this route saves the fields locally
// and pushes the correction to the existing Firefly transaction via PUT.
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

  // HDD-TODO #160 — same wire-to-storage stringify as edit.ts.
  if ('tags' in body) {
    const value = body.tags;
    if (value !== null && !(Array.isArray(value) && value.every((v) => typeof v === 'string'))) {
      return new Response('tags must be an array of strings or null', { status: 400 });
    }
    fields.tags = value && value.length > 0 ? JSON.stringify(value) : null;
  }

  // Auto-tag rules — same ownership transfer as edit.ts. A posted row
  // carries timestamps from pre-post seeding or from HDD-TODO #209's
  // apply-posted route, and editing the value by hand must clear them.
  // HDD-TODO #200 — same shape check as edit.ts, but journalIds are kept:
  // the client round-trips the ids it received, and editPostedMessage maps
  // them onto the PUT (a part without one becomes a new journal).
  if ('splits' in body) {
    if (body.splits === null) {
      fields.splits = null;
    } else {
      const parts = parseSplitsInput(body.splits);
      if (typeof parts === 'string') return new Response(parts, { status: 400 });
      fields.splits = JSON.stringify(parts);
    }
  }

  if ('category' in body) fields.categoryAutoTaggedAt = null;
  if ('tags' in body) fields.tagsAutoTaggedAt = null;

  clearStalePickedIds(fields);
  if (MANUAL_OVERRIDE_KEYS.some((key) => key in fields)) {
    const validationError = validateManualAccountOverride(id, fields);
    if (validationError) return new Response(validationError.message, { status: validationError.status });
  }

  // HDD-TODO #243 — same check as edit.ts: lets an edit_failed undecidable
  // dynamic row get a direction and re-sync.
  if ('direction' in body) {
    const validationError = validateDirectionOverride(id, body.direction);
    if (validationError) return new Response(validationError.message, { status: validationError.status });
    fields.direction = body.direction as EditableFields['direction'];
  }

  try {
    const result = await editPostedMessage(id, fields);
    // status is always 200 here — editPostedMessage never throws for a
    // failed Firefly push (that's what 'edit_failed' communicates), only
    // for a not-found/wrong-status message. The client reads result.status
    // to tell "saved and re-synced" apart from "saved locally, sync failed".
    return new Response(JSON.stringify({ ok: true, status: result.status }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        ...(result.fireflyStatus !== undefined ? { 'X-Firefly-Status': String(result.fireflyStatus) } : {}),
      },
    });
  } catch (err) {
    if (err instanceof MessageNotFoundError) return new Response('Message not found', { status: 404 });
    if (err instanceof SplitError) return new Response(err.message, { status: 400 });
    if (err instanceof MessageNotPostedError) return new Response(err.message, { status: 409 });
    console.error('[edit-posted] unhandled error', err);
    return new Response('Internal server error', { status: 500 });
  }
};
