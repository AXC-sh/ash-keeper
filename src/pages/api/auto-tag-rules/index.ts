import type { APIRoute } from 'astro';
import { and, asc, eq, getTableColumns } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { autoTagRules, messageTypes } from '../../../db/schema.js';
import { normalizeNewRule } from '../../../lib/auto-tag-rules.js';

// Auto-tag rules — CRUD for the auto-tag rule registry. Directory shape follows
// the newer currency-overrides/ and dynamic-tokens/ families (index.ts for
// list/create, [id].ts for get-one/update/delete), not the older single-file
// account-overrides.ts.
//
// EVERY error body here is text/plain; only success bodies are JSON. That is
// what all three newer sibling families do. account-overrides.ts's JSON
// {error} duplicate-400 is the lone outlier and the UI carries a documented
// workaround for it — deliberately not repeated, so the pane's error
// handling is one line: setError(await res.text()).

export const GET: APIRoute = () => {
  // Left-joined so the pane can render "<type name> (<bank>)" without a
  // second fetch — message type names are not unique across banks, so the
  // bank slug is part of the label, not decoration. A left (not inner) join
  // so a rule whose type somehow vanished still lists rather than silently
  // disappearing; both cascade paths delete such rules, so this is a
  // defensive choice, not an expected state.
  const rows = db
    .select({
      ...getTableColumns(autoTagRules),
      typeName: messageTypes.name,
      bankSlug: messageTypes.bankSlug,
    })
    .from(autoTagRules)
    .leftJoin(messageTypes, eq(autoTagRules.messageTypeId, messageTypes.id))
    .orderBy(asc(autoTagRules.id))
    .all();

  return new Response(JSON.stringify(rows), {
    headers: { 'Content-Type': 'application/json' },
  });
};

export const POST: APIRoute = async ({ request }) => {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  const normalized = normalizeNewRule(body);
  if ('error' in normalized) return new Response(normalized.error, { status: 400 });
  const { messageTypeId, fromAccount, toAccount, category, tags } = normalized;

  // Validated app-side before insert so an unknown type is a clean 404
  // rather than a raw SQLite FK error.
  const type = db.select({ id: messageTypes.id }).from(messageTypes).where(eq(messageTypes.id, messageTypeId)).get();
  if (!type) return new Response(`Message type ${messageTypeId} not found`, { status: 404 });

  // Enforced here as well as by auto_tag_rules_criteria_unq so the user gets
  // a clean 409 instead of a raw constraint error.
  const duplicate = db
    .select({ id: autoTagRules.id })
    .from(autoTagRules)
    .where(and(
      eq(autoTagRules.messageTypeId, messageTypeId),
      eq(autoTagRules.fromAccount, fromAccount),
      eq(autoTagRules.toAccount, toAccount),
    ))
    .get();
  if (duplicate) return new Response('A rule with these criteria already exists', { status: 409 });

  const now = Date.now();
  const [row] = db.insert(autoTagRules).values({
    messageTypeId,
    fromAccount,
    toAccount,
    category,
    tags,
    createdAt: now,
    updatedAt: now,
  }).returning().all();

  return new Response(JSON.stringify(row), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
};
