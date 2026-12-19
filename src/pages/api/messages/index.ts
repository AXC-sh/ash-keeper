import type { APIRoute } from 'astro';
import { db } from '../../../db/index.js';
import { messages, messageTypes, cardAccounts } from '../../../db/schema.js';
import { loadAliases } from '../../../lib/rules.js';
import { and, desc, eq, inArray, like, or } from 'drizzle-orm';
import { messageListColumns } from '../../../lib/message-list-columns.js';
import { attachResolvedFrom, attachResolvedTo } from '../../../lib/resolve-accounts.js';
import { attachDecidedDirection } from '../../../lib/dynamic-direction.js';
import { attachAutoApproveTrail } from '../../../lib/auto-approve.js';

// #28 — statuses the search palette can actually navigate to. Deliberately
// excludes 'rejected'/'staged'/'duplicate': those rows persist in the DB
// (rejectMessage() only flips status, never deletes) but no table on any
// page currently renders them — see STATUS_TO_TAB in SearchPalette.tsx,
// which this list mirrors. A result the UI can't jump to would be worse
// than no result, so they're left out of search entirely rather than shown
// non-interactively. Flagged as a judgment call, not a resolved product
// decision, in the task report.
const SEARCHABLE_STATUSES = [
  'pending_review', 'post_failed', 'approved', 'auto_approved',
  'pending_triage', 'ignored',
] as const;

export const GET: APIRoute = async ({ url }) => {
  const statusParam = url.searchParams.get('status');
  // Item #10 — IncomingMessageToast's SSE payload only carries {id, status}
  // (see pipeline.ts's broadcastMessage call sites); clicking the toast
  // needs the full row to populate SmsBodyModal, and no single-message-by-id
  // endpoint existed yet. Added as a query param on this existing route
  // rather than a new src/pages/api/messages/[id]/index.ts, since the
  // select/join/attachResolved* shape below is identical either way.
  const idParam = url.searchParams.get('id');
  // #28 — search palette query. Same reasoning as idParam above: reuse this
  // route's existing select/join/attachResolved* shape rather than a
  // parallel /api/messages/search.ts endpoint.
  const qParam = url.searchParams.get('q');
  // HDD-TODO #97 — edit_failed/deleted added: HistoryTable.tsx's refresh()
  // and StatusCountBadge now query these directly (see HISTORY_STATUSES),
  // and without an entry here they'd silently fall through to the
  // unfiltered "return every message" branch below instead of erroring.
  const validStatuses = [
    'pending_review', 'approved', 'auto_approved',
    'rejected', 'pending_triage', 'ignored', 'post_failed',
    'edit_failed', 'deleted',
  ] as const;

  const base = db.select({
    ...messageListColumns,
    typeName: messageTypes.name,
    typeFromAccount: messageTypes.fromAccount,
    typeToAccount: messageTypes.toAccount,
    typeCardResolvesSide: messageTypes.cardResolvesSide,
    typeDirection: messageTypes.direction,
    typeFromAccountMappingId: messageTypes.fromAccountMappingId,
    typeToAccountMappingId: messageTypes.toAccountMappingId,
    typeFromAccountId: messageTypes.fromAccountId,
    typeToAccountId: messageTypes.toAccountId,
  })
    .from(messages)
    .leftJoin(messageTypes, eq(messages.typeId, messageTypes.id));

  // Newest-first at the data layer — desktop tables also carry a client-side
  // defaultSortOrder: 'descend' on their date column, but MobileCardList
  // deliberately does no sorting of its own and renders array order as-is,
  // so an unsorted query here showed up as unsorted on mobile (item #12).
  let rawRows;
  const idNum = idParam ? Number(idParam) : NaN;
  const q = qParam?.trim();
  if (idParam && Number.isFinite(idNum)) {
    rawRows = base.where(eq(messages.id, idNum)).all();
  } else if (q) {
    // #28 — plain SQL LIKE, case-insensitive for ASCII by default in
    // SQLite (no full-text-search engine, per the task's own instruction
    // to keep this simple). Searches the SMS body plus the extracted
    // fields a user would actually recognize a transaction by, and the
    // matched type's name. Does not search bankSlug/dedupKey/raw JSON
    // columns — internal identifiers, not something a human would type.
    const pattern = `%${q}%`;
    rawRows = base
      .where(and(
        inArray(messages.status, SEARCHABLE_STATUSES),
        or(
          like(messages.smsBody, pattern),
          like(messages.extractedToAccount, pattern),
          like(messages.extractedFromAccount, pattern),
          like(messages.extractedCard, pattern),
          like(messages.extractedAmount, pattern),
          like(messageTypes.name, pattern),
        ),
      ))
      .orderBy(desc(messages.smsTs))
      .limit(30)
      .all();
  } else if (statusParam && validStatuses.includes(statusParam as typeof validStatuses[number])) {
    rawRows = base
      .where(eq(messages.status, statusParam as typeof validStatuses[number]))
      .orderBy(desc(messages.smsTs))
      .all();
  } else {
    rawRows = base.orderBy(desc(messages.smsTs)).all();
  }
  const allMappings = db.select().from(cardAccounts).all();
  const allOverrides = loadAliases(db);
  const rows = attachAutoApproveTrail(await attachDecidedDirection(attachResolvedTo(attachResolvedFrom(rawRows, allMappings, allOverrides), allMappings, allOverrides), db), db);

  // Strip firefly_token equivalent — messages don't contain tokens, but
  // strip firefly_post_error from history rows to keep payload lean.
  return new Response(JSON.stringify(rows), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
