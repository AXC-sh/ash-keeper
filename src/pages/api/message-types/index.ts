import type { APIRoute } from 'astro';
import { eq, asc, sql } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { messageTypes, banks, cardAccounts, TYPE_DIRECTIONS } from '../../../db/schema.js';
import { reevaluatePendingTriage } from '../../../lib/actions.js';
import { parseStaticAmount } from '../../../lib/splits.js';
import { parsePickedId } from '../../../lib/new-account.js';

export const GET: APIRoute = ({ url }) => {
  const bankSlug = url.searchParams.get('bank');

  // HDD-TODO #10 — card list order within a bank follows sortOrder; ties
  // (e.g. legacy rows all still at the default 0) fall back to id so the
  // order is at least stable across requests.
  const rows = bankSlug
    ? db.select().from(messageTypes).where(eq(messageTypes.bankSlug, bankSlug))
        .orderBy(asc(messageTypes.sortOrder), asc(messageTypes.id)).all()
    : db.select().from(messageTypes).orderBy(asc(messageTypes.sortOrder), asc(messageTypes.id)).all();

  return new Response(JSON.stringify(rows), {
    headers: { 'Content-Type': 'application/json' },
  });
};

export const POST: APIRoute = async ({ request }) => {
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

  const required = ['bankSlug', 'name', 'pattern', 'fieldMap', 'direction', 'sampleSms'] as const;
  for (const field of required) {
    if (body[field] == null) return new Response(`${field} is required`, { status: 400 });
  }

  if (body.direction != null && !TYPE_DIRECTIONS.includes(body.direction)) {
    return new Response(`direction must be one of ${TYPE_DIRECTIONS.join(', ')}`, { status: 400 });
  }
  const staticAmount = parseStaticAmount(body.staticAmount);
  if (staticAmount === undefined) return new Response('staticAmount must be a positive decimal', { status: 400 });
  try {
    new RegExp(body.pattern!, 'u');
  } catch {
    return new Response('pattern is not a valid regex', { status: 400 });
  }

  const bank = db.select({ slug: banks.slug }).from(banks).where(eq(banks.slug, body.bankSlug!)).get();
  if (!bank) return new Response('Bank not found', { status: 404 });

  // HDD-TODO #117 — mutual exclusivity + same-bank validation for the two
  // mapping-id fields, same pattern as POST /api/card-accounts.
  if (body.fromAccount != null && body.fromAccountMappingId != null) {
    return new Response('fromAccount and fromAccountMappingId are mutually exclusive', { status: 400 });
  }
  if (body.toAccount != null && body.toAccountMappingId != null) {
    return new Response('toAccount and toAccountMappingId are mutually exclusive', { status: 400 });
  }
  const fromAccountId = parsePickedId(body.fromAccountId);
  const toAccountId = parsePickedId(body.toAccountId);
  if (fromAccountId === undefined || toAccountId === undefined) {
    return new Response('fromAccountId/toAccountId must be a positive integer or null', { status: 400 });
  }
  if ((fromAccountId != null && body.fromAccount == null) || (toAccountId != null && body.toAccount == null)) {
    return new Response('fromAccountId/toAccountId need their account name', { status: 400 });
  }
  for (const mappingId of [body.fromAccountMappingId, body.toAccountMappingId]) {
    if (mappingId == null) continue;
    const target = db.select().from(cardAccounts).where(eq(cardAccounts.id, mappingId)).get();
    if (!target) return new Response(`Mapping ${mappingId} not found`, { status: 404 });
    if (target.bankSlug !== body.bankSlug) {
      return new Response(`Mapping ${mappingId} must belong to the same bank`, { status: 400 });
    }
  }

  // HDD-TODO #10 — new types land at the end of the bank's card list, not
  // at the shared default 0 (which would put every new type first, ahead
  // of the user's deliberate ordering of existing ones).
  const maxOrderRow = db.select({ max: sql<number | null>`max(${messageTypes.sortOrder})` })
    .from(messageTypes).where(eq(messageTypes.bankSlug, body.bankSlug!)).get();
  const sortOrder = (maxOrderRow?.max ?? -1) + 1;

  const now = Date.now();
  const [row] = db.insert(messageTypes).values({
    bankSlug: body.bankSlug!,
    name: body.name!,
    pattern: body.pattern!,
    fieldMap: body.fieldMap as string,
    fromAccount: body.fromAccount ?? null,
    toAccount: body.toAccount ?? null,
    fromAccountMappingId: body.fromAccountMappingId ?? null,
    toAccountMappingId: body.toAccountMappingId ?? null,
    fromAccountId,
    toAccountId,
    descriptionTemplate: body.descriptionTemplate ?? null,
    cardResolvesSide: body.cardResolvesSide ?? 'none',
    direction: body.direction!,
    autoApprove: body.autoApprove ?? false,
    staticCurrency: body.staticCurrency ?? null,
    staticAmount,
    useExternalId: body.useExternalId ?? false,
    errorIfDuplicateHash: body.errorIfDuplicateHash ?? false,
    sampleSms: body.sampleSms!,
    sortOrder,
    createdAt: now,
    updatedAt: now,
  }).returning().all();

  await reevaluatePendingTriage(body.bankSlug!);

  return new Response(JSON.stringify(row), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
};
