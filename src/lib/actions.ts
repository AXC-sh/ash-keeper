import { eq, and, inArray, sql } from 'drizzle-orm';
import { db as defaultDb, type AppDb } from '../db/index.js';
import { messages, messageTypes, cardAccounts, settings, ignoreRules, banks, MANUAL_BANK_SLUG } from '../db/schema.js';
import { loadAliases, deleteTagLinesOfTypes } from './rules.js';
import { classify, diagnosePattern, projectFields, type ExtractedFields, type PatternDiagnosis } from './classify.js';
import {
  buildTransactionPayload,
  postTransaction,
  updateTransaction,
  deleteTransaction,
  getTransactionGroup,
  withExplicitClears,
  FireflyPostError,
  FireflyConnectionError,
  normalizeExtractedCurrency,
  fireflyDate,
  type FireflyTransactionPayload,
} from './firefly.js';
import { decideDirection, fetchAccountTypeIndex, fitAccountIds, AccountKindError, type AccountTypeIndex } from './dynamic-direction.js';
import { broadcastMessage } from './sse.js';
import { getBaseCurrency, loadCurrencyOverrides } from './fx.js';
import { applyAutoTagRules, buildAutoTagContext } from './auto-tag.js';
import { applyAutoApproveRule, autoApproveRuleStillAllows, findWaitingForRule } from './auto-approve.js';
import { resolveMessageAccounts, toResolutionRow } from './resolve-accounts.js';
import { parseStoredSplits, splitAmounts, withResponseJournalIds, readResponseJournals, assignJournalIds, SplitError, type SplitPart } from './splits.js';

export class MessageNotFoundError extends Error {
  constructor(public readonly id: number) { super(`Message not found: ${id}`); }
}

// HDD-TODO #116 — thrown by diagnoseMessageMatch for an unknown type id, or
// (defense in depth) a type belonging to a different bank than the message.
export class MessageTypeNotFoundError extends Error {
  constructor(public readonly id: number) { super(`Message type not found: ${id}`); }
}

export class MessageNotReviewableError extends Error {
  constructor(public readonly status: string) {
    super(`Message status '${status}' is not reviewable`);
  }
}

// #258 — another path is POSTing this message to Firefly right now.
export class MessagePostInProgressError extends Error {
  constructor(public readonly id: number) { super('This message is already being posted'); }
}

// #258 — ids whose create-POST to Firefly is in flight. Every path that can
// create a transaction (approveMessage, autoPostMessage, retryFailedPosts,
// and through them bulk approve, apply-waiting, ingest, triage, manual tx)
// takes the id here before reading the row's status, so a second caller
// either gets MessagePostInProgressError or skips the row.
// shortcut: in-process Set, correct only for one Node process; a second
// process (cluster, two containers on one DB) needs a DB claim column.
const posting = new Set<number>();

async function withPostingLock<T>(id: number, fn: () => Promise<T>): Promise<T> {
  if (posting.has(id)) throw new MessagePostInProgressError(id);
  posting.add(id);
  try {
    return await fn();
  } finally {
    posting.delete(id);
  }
}

// HDD-TODO #97 — guards editPostedMessage/deletePostedMessage, which only
// operate on a row that already has a live Firefly transaction ('approved'
// or 'edit_failed'; editPostedMessage also takes a posted 'auto_approved'
// row, HDD-TODO #209). Deliberately a distinct class from
// MessageNotReviewableError: "reviewable" is about the pending_review/
// post_failed pre-post lifecycle, a different concept from "already posted
// and can be corrected/removed."
export class MessageNotPostedError extends Error {
  constructor(public readonly status: string) {
    super(`Message status '${status}' is not an already-posted transaction (must be 'approved', 'edit_failed' or posted by an Auto approve entry)`);
  }
}

export class FireflyNotConfiguredError extends Error {
  constructor() { super('Firefly URL or token is not configured'); }
}

// HDD-TODO #243 — a 'dynamic' type row whose From/To account types don't
// decide a Firefly type (and has no per-row override). Approve → 409; an
// auto-approve row goes to pending_review instead of posting.
export class DirectionUndecidableError extends Error {
  constructor(public readonly id: number) { super('Pick a direction for this message (Edit)'); }
}

export class MissingBaseAmountError extends Error {
  constructor(public readonly id: number) {
    super(`Message ${id} has a foreign currency with no resolved base amount — enter one via the manual override before approving (PRD §7.7)`);
  }
}

// Thrown by approveMessage when attemptFireflyPost fails — the message row
// is already updated to post_failed with the real diagnostic before this is
// thrown, so callers (the API route) should surface .message to the human
// rather than treating this as an unexpected server error.
export class FireflyPostFailedError extends Error {
  // HDD-TODO #229 — HTTP status Firefly returned (0 = unreachable), null when
  // the failure never involved Firefly. Surfaced as X-Firefly-Status.
  constructor(message: string, public readonly fireflyStatus: number | null = null) {
    super(message);
  }
}

// §7.7/§10.1 — Approve is disabled on any row whose currency differs from
// the account's base currency until computed_base_amount is resolved, by
// either §7.6's delta calc or the manual override. Applies regardless of
// whether the type tracks available balance.
function assertBaseAmountResolved(
  msg: { id: number; extractedCurrency: string | null; computedBaseAmount: string | null },
  baseCurrency: string,
  overrides: Record<string, string>,
): void {
  // HDD-TODO #98 — compare the normalized ISO code, not the raw extracted
  // string. An Arabic currency name that normalizes to the same ISO code as
  // the base currency (e.g. "دينار أردني" when base is JOD) is same-currency
  // and must not be treated as foreign just because its raw text differs
  // from the base-currency setting. Falls back to the raw text when
  // normalizeExtractedCurrency doesn't recognize it (a string not in the
  // overrides registry) — same as the pre-#98 behavior for that case,
  // still compared against baseCurrency so it's still flagged as
  // foreign/unresolved.
  if (isForeignCurrency(msg.extractedCurrency, baseCurrency, overrides) && !msg.computedBaseAmount) {
    throw new MissingBaseAmountError(msg.id);
  }
}

// The #98 comparison above, shared with bulkApproveMessages and the #200
// split gate so "foreign" means one thing everywhere.
function isForeignCurrency(currency: string | null, baseCurrency: string, overrides: Record<string, string>): boolean {
  const normalized = normalizeExtractedCurrency(currency, overrides) ?? currency;
  return !!normalized && normalized !== baseCurrency;
}

type MessageRow = typeof messages.$inferSelect;

// HDD-TODO #200 — `splits` on success is the row's split value with every
// journalId rewritten from the Firefly response (null for an unsplit row);
// every success write persists it. requestPayload is null on failure only
// when nothing was sent to Firefly (a SplitError, or edit's pre-PUT GET
// failing) — failureFields() then leaves the stored request/response alone.
type FireflyPostAttempt =
  | { ok: true; transactionId: string; requestPayload: string; responseStatus: number; responseBody: string; splits: string | null }
  | { ok: false; message: string; requestPayload: string | null; responseStatus: number | null; responseBody: string | null; fireflyStatus: number | null };

const notSent = (message: string, fireflyStatus: number | null = null): FireflyPostAttempt =>
  ({ ok: false, message, requestPayload: null, responseStatus: null, responseBody: null, fireflyStatus });

// Columns a failed attempt writes. A failure that never reached Firefly
// keeps the last real request/response for the API-call modal.
function failureFields(attempt: Extract<FireflyPostAttempt, { ok: false }>) {
  return {
    fireflyPostError: attempt.message,
    ...(attempt.requestPayload !== null ? {
      fireflyRequestPayload: attempt.requestPayload,
      fireflyResponseStatus: attempt.responseStatus,
      fireflyResponseBody: attempt.responseBody,
    } : {}),
  };
}

// Resolves card/account → account and builds the Firefly transaction
// payload for a message — the part shared identically between a fresh POST
// (attemptFireflyPost) and re-pushing an edit via PUT to an already-posted
// transaction (attemptFireflyEdit, HDD-TODO #97). resolveAccounts is the
// single source of truth, shared with the Review/History/Triage/Ignored
// "From"/"To" column display so the two can never disagree about which
// account a message actually posts under. Throws for precondition failures
// (no type, Firefly unconfigured) — callers decide how to handle those.
type BuiltPayload = {
  cfg: { fireflyUrl: string; fireflyToken: string };
  payload: ReturnType<typeof buildTransactionPayload>;
  // HDD-TODO #200 — the parsed split, reused when mapping response journal ids.
  parts: SplitPart[] | null;
};

// HDD-TODO #217 — a manual transaction (source 'manual_tx') has no type; its
// own direction/description stand in for one. A blank-template type with no
// static accounts, so its From/To come only from tier 0 (manualFrom/ToAccount).
function manualTxType(msg: MessageRow) {
  return {
    name: msg.description || 'Manual transaction',
    direction: msg.direction!,
    descriptionTemplate: null,
    useExternalId: false,
    errorIfDuplicateHash: false,
    fromAccount: null,
    toAccount: null,
    cardResolvesSide: 'none' as const,
    fromAccountMappingId: null,
    toAccountMappingId: null,
  };
}

// #262 S1 — re-pushing a posted row: a side its last sent payload named
// without an id, under the same name, posts by name again (no looked-up id),
// so the transaction stays on the account it landed on. A changed name or a
// picked id follows the normal rules.
function postedByName(msg: MessageRow, side: 'source' | 'destination', name: string | null): boolean {
  if (!msg.fireflyTransactionId || name == null) return false;
  let tx: Record<string, unknown> | undefined;
  try { tx = JSON.parse(msg.fireflyRequestPayload ?? 'null')?.transactions?.[0]; } catch { return false; }
  return !!tx && tx[`${side}_id`] === undefined && tx[`${side}_name`] === name;
}

async function buildFireflyPayloadForMessage(msg: MessageRow, db: AppDb): Promise<BuiltPayload> {
  let type;
  if (msg.typeId) {
    type = db.select().from(messageTypes).where(eq(messageTypes.id, msg.typeId)).get();
    if (!type) throw new Error(`messageType ${msg.typeId} not found`);
  } else if (msg.source === 'manual_tx' && msg.direction) {
    type = manualTxType(msg);
  } else {
    throw new Error(`Message ${msg.id} has no typeId — cannot build Firefly payload`);
  }

  // HDD-TODO #117 — converged onto resolveMessageAccounts (the same path
  // attachResolvedFrom/attachResolvedTo use for Review/History display)
  // instead of 3 separate single-row queries + a direct resolveAccounts()
  // call — this is what makes chain resolution (a card_accounts row
  // pointing at another) actually apply to the real Firefly-posting path,
  // not just the display. One bank-scoped fetch covers every tier
  // (card/from_account/to_account matches, plus any chain hops their
  // mappings may point through) since resolveMappingChain only needs id
  // lookups, not a second bank-scoped query per hop.
  const cardMappings = db.select().from(cardAccounts).where(eq(cardAccounts.bankSlug, msg.bankSlug)).all();
  // HDD-TODO #154, #278 — global, unscoped (not bank-filtered like
  // cardMappings above) final redirect tier (Rule SMS names), applied inside
  // resolveMessageAccounts after every other tier.
  const overrides = loadAliases(db);
  // Auto-tag rules — this argument used to be an inline object literal here; it is
  // now toResolutionRow(), shared with auto-tag.ts's rule matcher so the
  // names a rule matches on can never drift from the names that actually
  // post. The default (includeManual: true) keeps tier 0 — the per-message
  // manual redirect — in play for the real Firefly payload, which is the
  // behaviour that was here before.
  const resolved = resolveMessageAccounts(toResolutionRow(msg, type), cardMappings, overrides);
  const { source: sourceAccount, destination: destinationAccount } = resolved;
  let { sourceId, destinationId } = resolved;

  const cfg = db.select().from(settings).where(eq(settings.id, 1)).get();
  if (!cfg || !cfg.fireflyUrl || !cfg.fireflyToken) throw new FireflyNotConfiguredError();

  // HDD-TODO #243 — a dynamic type stands in a fixed direction here, the same
  // seam manualTxType() uses: the row's override, else decided from the
  // accounts (throws FireflyConnectionError when Firefly is unreachable).
  let direction = type.direction !== 'dynamic' ? type.direction : msg.direction;
  let index: AccountTypeIndex | null = null;
  if (!direction) {
    index = await fetchAccountTypeIndex(cfg.fireflyUrl, cfg.fireflyToken);
    direction = decideDirection(sourceAccount, destinationAccount, index, { from: sourceId, to: destinationId });
  }
  if (!direction) throw new DirectionUndecidableError(msg.id);
  const fixedDirection = direction;

  // HDD-TODO #200 — throws SplitError on a malformed stored value;
  // tryBuildPayload turns that into a recorded failure.
  const parts = parseStoredSplits(msg.splits);
  const build = () => buildTransactionPayload(
    {
      id: msg.id,
      smsTs: msg.smsTs,
      smsBody: msg.smsBody,
      extractedAmount: msg.extractedAmount,
      extractedCurrency: msg.extractedCurrency,
      computedBaseAmount: msg.computedBaseAmount,
      extractedFromAccount: msg.extractedFromAccount,
      extractedCard: msg.extractedCard,
      extractedDate: msg.extractedDate,
      extractedTime: msg.extractedTime,
      extractedAvailableBalance: msg.extractedAvailableBalance,
      extractedToAccount: msg.extractedToAccount,
      customNote: msg.customNote,
      category: msg.category,
      // HDD-TODO #160 — messages.tags is raw JSON text (same convention as
      // tokenValues), parsed here into the real array buildTransactionPayload
      // expects.
      tags: msg.tags ? (JSON.parse(msg.tags) as string[]) : null,
      splits: parts,
    },
    {
      name: type.name, direction: fixedDirection, descriptionTemplate: type.descriptionTemplate,
      useExternalId: type.useExternalId,
      errorIfDuplicateHash: type.errorIfDuplicateHash,
    },
    sourceAccount,
    destinationAccount,
    loadCurrencyOverrides(db),
    { source: sourceId, destination: destinationId },
  );
  // Built first so a bad split fails before the accounts lookup below.
  let payload = build();

  // #262 — ids are checked against the kinds Firefly accepts for this type
  // (fitAccountIds): a picked id of the wrong kind stops the post; a name that
  // is one of YOUR accounts and an expense/revenue posts your account's id
  // only where that kind fits (owner decision B, narrowed by M3). A fixed
  // direction's lookup is soft: a failed fetch posts unchecked, as before.
  if (!index && (sourceAccount || destinationAccount)) {
    index = await fetchAccountTypeIndex(cfg.fireflyUrl, cfg.fireflyToken).catch(() => null);
  }
  if (index) {
    const ids = fitAccountIds(
      fixedDirection,
      { source: sourceAccount, destination: destinationAccount },
      { source: sourceId, destination: destinationId },
      index,
      { source: postedByName(msg, 'source', sourceAccount), destination: postedByName(msg, 'destination', destinationAccount) },
    );
    if (ids.source !== sourceId || ids.destination !== destinationId) {
      sourceId = ids.source;
      destinationId = ids.destination;
      payload = build();
    }
  }

  return { cfg: { fireflyUrl: cfg.fireflyUrl, fireflyToken: cfg.fireflyToken }, payload, parts };
}

// #273 — the payload a waiting row would post now, for Reports' Ashkeeper
// source. Same path as a real post; any Firefly call in it is a GET.
export async function waitingRowPayload(msg: MessageRow, db: AppDb): Promise<FireflyTransactionPayload> {
  return (await buildFireflyPayloadForMessage(msg, db)).payload;
}

// HDD-TODO #200 — a SplitError (stored split no longer fits the total, a
// base amount on a split row, malformed JSON) becomes a failed attempt
// carrying the reason, so every caller records post_failed/edit_failed with
// a readable message instead of a generic 500. Other precondition errors
// (no type, Firefly unconfigured) still throw.
// HDD-TODO #243 — likewise a failed accounts fetch for a dynamic row
// (nothing was sent; same recorded failure as an unreachable POST).
async function tryBuildPayload(msg: MessageRow, db: AppDb): Promise<BuiltPayload | FireflyPostAttempt> {
  try {
    return await buildFireflyPayloadForMessage(msg, db);
  } catch (err) {
    if (err instanceof SplitError) return notSent(err.message);
    if (err instanceof AccountKindError) return notSent(err.message);
    if (err instanceof FireflyConnectionError) return notSent(err.message, err.status);
    throw err;
  }
}

// HDD-TODO #112 — the try/catch → FireflyPostAttempt shape below was
// duplicated identically between attemptFireflyPost (POST) and
// attemptFireflyEdit (PUT); only the actual Firefly call differed. Factored
// out so there's one place that knows how a raw postTransaction/
// updateTransaction result (or FireflyPostError) becomes a FireflyPostAttempt.
async function runFireflyCall(
  built: BuiltPayload,
  call: () => Promise<{ transactionId: string; responseStatus: number; responseBody: string }>,
): Promise<FireflyPostAttempt> {
  const requestPayload = JSON.stringify(built.payload);
  try {
    const result = await call();
    return {
      ok: true,
      transactionId: result.transactionId,
      requestPayload,
      responseStatus: result.responseStatus,
      responseBody: result.responseBody,
      splits: built.parts ? JSON.stringify(withResponseJournalIds(built.parts, result.responseBody)) : null,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof FireflyPostError ? err.message : String(err),
      requestPayload,
      // status 0 = fetch threw (no HTTP response): store null as before.
      responseStatus: err instanceof FireflyPostError ? err.status || null : null,
      responseBody: err instanceof FireflyPostError ? err.responseBody : null,
      fireflyStatus: err instanceof FireflyPostError ? err.status : null,
    };
  }
}

// Shared core for both a human Approve (§10.1) and an unattended auto-post
// (§6 auto_approve). Builds the payload, posts it, and reports the
// outcome — but does NOT write status or broadcast; each caller decides its
// own terminal status (approved vs auto_approved) so a system-posted row
// keeps its "no human reviewed this" provenance (§11). Throws only for
// precondition failures (no type, Firefly unconfigured) — never for the
// post attempt itself, which is always reported as a result.
async function attemptFireflyPost(msg: MessageRow, db: AppDb): Promise<FireflyPostAttempt> {
  const built = await tryBuildPayload(msg, db);
  if ('ok' in built) return built;
  return runFireflyCall(built, () => postTransaction(built.cfg.fireflyUrl, built.cfg.fireflyToken, built.payload));
}

// HDD-TODO #97 — re-pushes a message's current (possibly just-edited)
// fields to its existing Firefly transaction via PUT, instead of creating a
// new one. Same shape as attemptFireflyPost otherwise: never throws for the
// push attempt itself, always returns a result. Callers must already know
// msg.fireflyTransactionId is set (true for any 'approved'/'edit_failed' row
// by construction — both statuses only ever follow a prior successful
// create).
//
// HDD-TODO #200 — journal ids come from a GET of the group immediately
// before the PUT, never from local state (which an earlier failed edit can
// leave stale or empty). Firefly's GroupUpdateService::update(): 1 split vs
// a 1-journal group updates that journal regardless of id; otherwise a split
// naming one of the group's journals updates it, one without is created,
// and every journal not named is DELETED. assignJournalIds keeps valid
// client ids, fills the rest from unused journals, and leaves the extras to
// be deleted. If the GET fails nothing is PUT.
async function attemptFireflyEdit(msg: MessageRow, db: AppDb): Promise<FireflyPostAttempt> {
  const built = await tryBuildPayload(msg, db);
  if ('ok' in built) return built;
  const { cfg, payload, parts } = built;

  let groupJournalIds: string[];
  try {
    const journals = readResponseJournals(
      await getTransactionGroup(cfg.fireflyUrl, cfg.fireflyToken, msg.fireflyTransactionId!),
    );
    if (!journals || journals.length === 0) throw new Error('response listed no journals');
    // Stable sort by `order` (missing = 0, Firefly's own default).
    groupJournalIds = journals
      .map((j, i) => ({ ...j, i }))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.i - b.i)
      .map((j) => j.journalId);
  } catch (err) {
    return notSent(
      `Could not read Firefly transaction ${msg.fireflyTransactionId} before editing it: ${err instanceof Error ? err.message : String(err)}`,
      err instanceof FireflyPostError ? err.status : null,
    );
  }

  // HDD-TODO #201 — send empty tags/category/notes explicitly so a value
  // cleared in Ashkeeper is cleared in Firefly too (POST stays unchanged).
  withExplicitClears(payload);

  // An unsplit row on a 1-journal group sends no journal id (Firefly
  // ignores it in that case anyway).
  if (parts || groupJournalIds.length > 1) {
    assignJournalIds(parts ?? [{}], groupJournalIds).forEach((jid, i) => {
      if (jid) payload.transactions[i].transaction_journal_id = jid;
    });
  }
  return runFireflyCall(
    built,
    () => updateTransaction(cfg.fireflyUrl, cfg.fireflyToken, msg.fireflyTransactionId!, payload),
  );
}

// HDD-TODO #200 — edit-time check of a split against the row as it will
// look after the edit (so an amount or currency changed in the same request
// counts). Refuses a foreign-currency row (same #98 comparison as the
// base-amount gate) or one carrying a base amount, then checks the parts
// fit the total. Throws SplitError → 400.
function assertSplitsFitRow(
  row: Pick<MessageRow, 'splits' | 'computedBaseAmount' | 'extractedAmount' | 'extractedCurrency'>,
  db: AppDb,
): void {
  const parts = parseStoredSplits(row.splits);
  if (!parts) return;
  if (row.computedBaseAmount != null || isForeignCurrency(row.extractedCurrency, getBaseCurrency(db), loadCurrencyOverrides(db))) {
    throw new SplitError('Splitting is not supported on a foreign-currency row');
  }
  splitAmounts(parts, row.extractedAmount);
}

export async function approveMessage(
  id: number,
  deps: { db: AppDb } = { db: defaultDb },
): Promise<void> {
  return withPostingLock(id, () => approveLocked(id, deps.db));
}

async function approveLocked(id: number, db: AppDb): Promise<void> {
  const msg = db.select().from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);
  // post_failed is retryable — the Review UI renders the same Approve
  // button for it (a fixed card mapping or corrected type should be
  // retriable without re-saving Firefly credentials just to trigger
  // retryFailedPosts()).
  if (msg.status !== 'pending_review' && msg.status !== 'post_failed') {
    throw new MessageNotReviewableError(msg.status);
  }
  assertBaseAmountResolved(msg, getBaseCurrency(db), loadCurrencyOverrides(db));

  const attempt = await attemptFireflyPost(msg, db);

  if (attempt.ok) {
    db.update(messages)
      .set({
        status: 'approved',
        // #256: the column marks only rows the rule itself posted.
        autoApproveRuleId: null,
        fireflyTransactionId: attempt.transactionId,
        fireflyPostError: null,
        fireflyRequestPayload: attempt.requestPayload,
        fireflyResponseStatus: attempt.responseStatus,
        fireflyResponseBody: attempt.responseBody,
        splits: attempt.splits,
      })
      .where(eq(messages.id, id))
      .run();
    broadcastMessage({ type: 'message:update', id, status: 'approved' });
  } else {
    db.update(messages)
      .set({ status: 'post_failed', ...failureFields(attempt) })
      .where(eq(messages.id, id))
      .run();
    broadcastMessage({ type: 'message:update', id, status: 'post_failed' });
    throw new FireflyPostFailedError(attempt.message, attempt.fireflyStatus);
  }
}

// §6 auto_approve — an unattended post triggered the moment a message
// classifies into 'auto_approved' (webhook ingest or bulk-import commit),
// no human review. Unlike approveMessage, a failed post does NOT throw:
// callers are ingestion paths that must not fail because Firefly happened
// to be unreachable — the post_failed status + captured response is the
// error handling. Success deliberately stays on 'auto_approved' (not
// 'approved') so History can still show nobody reviewed this row (§11).
export async function autoPostMessage(
  id: number,
  deps: { db: AppDb } = { db: defaultDb },
): Promise<void> {
  if (posting.has(id)) return; // #258: another path is posting it
  return withPostingLock(id, () => autoPostLocked(id, deps.db));
}

async function autoPostLocked(id: number, db: AppDb): Promise<void> {
  const msg = db.select().from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);
  if (msg.status !== 'auto_approved') throw new MessageNotReviewableError(msg.status);
  if (msg.fireflyTransactionId) return; // already posted: never create a second transaction

  let attempt: FireflyPostAttempt;
  try {
    // Same §7.7 guard as a human Approve — a foreign-currency row with no
    // resolved base amount must never auto-post the foreign amount as the
    // base amount. Converted to post_failed rather than thrown: this and
    // "Firefly not configured" below are preconditions, not a caller bug.
    assertBaseAmountResolved(msg, getBaseCurrency(db), loadCurrencyOverrides(db));
    attempt = await attemptFireflyPost(msg, db);
  } catch (err) {
    // HDD-TODO #243 — undecidable dynamic direction: a human picks it.
    if (err instanceof DirectionUndecidableError) {
      // A pending_review row never carries an auto-approve rule (#256).
      db.update(messages).set({ status: 'pending_review', autoApproveRuleId: null }).where(eq(messages.id, id)).run();
      broadcastMessage({ type: 'message:update', id, status: 'pending_review' });
      return;
    }
    db.update(messages)
      .set({ status: 'post_failed', fireflyPostError: err instanceof Error ? err.message : String(err) })
      .where(eq(messages.id, id))
      .run();
    broadcastMessage({ type: 'message:update', id, status: 'post_failed' });
    return;
  }

  if (attempt.ok) {
    db.update(messages)
      .set({
        fireflyTransactionId: attempt.transactionId,
        fireflyPostError: null,
        fireflyRequestPayload: attempt.requestPayload,
        fireflyResponseStatus: attempt.responseStatus,
        fireflyResponseBody: attempt.responseBody,
        splits: attempt.splits,
      })
      .where(eq(messages.id, id))
      .run();
    broadcastMessage({ type: 'message:update', id, status: 'auto_approved' });
  } else {
    db.update(messages)
      .set({ status: 'post_failed', ...failureFields(attempt) })
      .where(eq(messages.id, id))
      .run();
    broadcastMessage({ type: 'message:update', id, status: 'post_failed' });
  }
}

// #257 — "Also approve these N waiting messages now?" after an Auto approve
// entry is added or switched on. Each row goes the same way a new message
// does: applyAutoApproveRule (sync, takes the row only while it is still
// pending_review, so a second click finds nothing), auto-tag, then
// autoPostMessage with all its guards. Sequential so Firefly sees one post at
// a time. Result lists ids by outcome; rows that changed meanwhile are left out.
export async function approveWaitingForRule(
  ruleId: number,
  deps: { db: AppDb } = { db: defaultDb },
  // #278: the rows the owner confirmed; rows outside it are left alone.
  only?: number[],
): Promise<{ approved: number[]; failed: number[]; backToReview: number[] }> {
  const { db } = deps;
  const out = { approved: [] as number[], failed: [] as number[], backToReview: [] as number[] };
  for (const id of findWaitingForRule(ruleId, db)) {
    if (only && !only.includes(id)) continue;
    // #258: a human Approve is posting it; don't mark it as the rule's.
    if (posting.has(id)) continue;
    if (!applyAutoApproveRule(id, { db })) continue;
    applyAutoTagRules(id, { db });
    broadcastMessage({ type: 'message:update', id, status: 'auto_approved' });
    try {
      await autoPostMessage(id, { db });
    } catch (err) {
      console.warn(`[actions] auto-post failed for message ${id}:`, err);
    }
    const row = db.select({ status: messages.status, tx: messages.fireflyTransactionId })
      .from(messages).where(eq(messages.id, id)).get();
    if (row?.status === 'auto_approved' && row.tx) out.approved.push(id);
    else if (row?.status === 'pending_review') out.backToReview.push(id);
    else out.failed.push(id);
  }
  return out;
}

// §10.20/§7.7 — manual base-amount override. Stores the value exactly as a
// computed one would be; no Firefly call happens here, this only unblocks
// Approve for the row.
export function setBaseAmount(
  id: number,
  amount: string,
  deps: { db: AppDb } = { db: defaultDb },
): void {
  const { db } = deps;
  const msg = db.select({ id: messages.id, status: messages.status, splits: messages.splits })
    .from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);
  if (msg.status !== 'pending_review' && msg.status !== 'post_failed') {
    throw new MessageNotReviewableError(msg.status);
  }
  // HDD-TODO #200 — splitting is refused on foreign rows, so a base amount
  // can't be added to a split one either (→ 400). Unsplit it first.
  if (msg.splits) throw new SplitError('This transaction is split — remove the split before setting a base amount');

  db.update(messages)
    .set({ computedBaseAmount: amount })
    .where(eq(messages.id, id))
    .run();
  broadcastMessage({ type: 'message:update', id, status: msg.status });
}

export interface EditableFields {
  extractedAmount?: string | null;
  extractedCurrency?: string | null;
  extractedCard?: string | null;
  extractedFromAccount?: string | null;
  extractedToAccount?: string | null;
  extractedDate?: string | null;
  extractedTime?: string | null;
  // HDD-TODO #133 — tier-0 account override, set via the Edit-extracted-
  // fields popup's account picker. Plain column writes here, same as the
  // 7 fields above — mutual-exclusivity/cross-bank validation happens in
  // the API route (edit.ts/edit-posted.ts), not here; resolution itself is
  // re-run independently the next time resolveMessageAccounts is called
  // (Approve-time for editMessage, immediately for editPostedMessage).
  manualFromAccount?: string | null;
  manualFromAccountMappingId?: number | null;
  manualToAccount?: string | null;
  manualToAccountMappingId?: number | null;
  // #262 — the picked account's Firefly id; only ever set with its name.
  manualFromAccountId?: number | null;
  manualToAccountId?: number | null;
  // HDD-TODO #141 — an explicit manual override for the §7.7 converted
  // (base-currency) amount, editable directly from the Edit-extracted-
  // fields popup, same figure the §7.7 inline Popover on the Review
  // Amount column already writes via setBaseAmount(). Presence of this key
  // in a request (even an explicit null, i.e. "clear it") tells editMessage
  // to skip its own amount/currency-changed auto-clear-and-recompute below
  // — the caller made an explicit decision about this value in the same
  // request, don't immediately overwrite it.
  computedBaseAmount?: string | null;
  customNote?: string | null;
  // HDD-TODO #160 — Firefly category_name, plain string.
  category?: string | null;
  // HDD-TODO #160 — raw JSON text (same convention as tokenValues), not a
  // real array — the caller (edit.ts/edit-posted.ts) JSON.stringifies the
  // incoming string[] before it reaches here, so editMessage/
  // editPostedMessage's generic `...fields` spread can write it straight
  // to the text column with no special-casing, same as customNote.
  tags?: string | null;
  // Auto-tag rules — auto-tag provenance. Not user-supplied: edit.ts/edit-posted.ts
  // set these to null themselves whenever the request body carries the
  // corresponding category/tags field, transferring ownership of that field
  // to the human permanently. Carried through EditableFields (rather than a
  // separate update statement) so the clear lands in the same UPDATE as the
  // value it describes and cannot get out of step with it.
  categoryAutoTaggedAt?: number | null;
  tagsAutoTaggedAt?: number | null;
  // HDD-TODO #200 — raw JSON SplitPart[] text (same convention as tags),
  // already shape-validated and stringified by the route; null = unsplit.
  // Fit against the row's total is checked here (assertSplitsFitRow).
  splits?: string | null;
  // HDD-TODO #217 — a manual transaction's Firefly description (typed rows
  // take theirs from the type's template; editing it there is a no-op).
  description?: string | null;
  // HDD-TODO #243 — per-row Firefly type override on a 'dynamic' type row
  // (null = decide automatically). Checked by validateDirectionOverride.
  direction?: 'withdrawal' | 'deposit' | 'transfer' | null;
}

export interface ManualAccountOverrideFields {
  manualFromAccount?: string | null;
  manualFromAccountMappingId?: number | null;
  manualToAccount?: string | null;
  manualToAccountMappingId?: number | null;
  manualFromAccountId?: number | null;
  manualToAccountId?: number | null;
}

// #262 — a name sent without its id is a typed (or pre-#262 client) name: the
// stored id of an earlier pick must not ride along with it. Mutates fields.
export function clearStalePickedIds(fields: ManualAccountOverrideFields): void {
  if ('manualFromAccount' in fields && !('manualFromAccountId' in fields)) fields.manualFromAccountId = null;
  if ('manualToAccount' in fields && !('manualToAccountId' in fields)) fields.manualToAccountId = null;
}

export interface ManualAccountValidationError {
  status: number;
  message: string;
}

// HDD-TODO #133 — shared validation for the tier-0 manual-account-override
// edit fields, used by both edit.ts (pre-post) and edit-posted.ts
// (post-post) — a single owner for this check rather than duplicating it in
// both routes. Same mutual-exclusivity + same-bank pattern as
// message-types/[id].ts's fromAccountMappingId/toAccountMappingId check
// (HDD-TODO #117), computed against the *effective* post-edit value
// (existing row merged with this request's changes), not just the raw
// incoming fields — a request that sets manualFromAccount without also
// clearing an already-set manualFromAccountMappingId must not silently
// leave both populated. Returns null when valid, or a {status, message}
// the caller maps directly onto its Response.
export function validateManualAccountOverride(
  id: number,
  fields: ManualAccountOverrideFields,
  deps: { db: AppDb } = { db: defaultDb },
): ManualAccountValidationError | null {
  const { db } = deps;
  const existing = db.select({
    bankSlug: messages.bankSlug,
    manualFromAccount: messages.manualFromAccount,
    manualFromAccountMappingId: messages.manualFromAccountMappingId,
    manualToAccount: messages.manualToAccount,
    manualToAccountMappingId: messages.manualToAccountMappingId,
    manualFromAccountId: messages.manualFromAccountId,
    manualToAccountId: messages.manualToAccountId,
  }).from(messages).where(eq(messages.id, id)).get();
  if (!existing) return { status: 404, message: 'Message not found' };

  const effectiveFrom = 'manualFromAccount' in fields ? (fields.manualFromAccount ?? null) : existing.manualFromAccount;
  const effectiveFromMappingId = 'manualFromAccountMappingId' in fields ? (fields.manualFromAccountMappingId ?? null) : existing.manualFromAccountMappingId;
  const effectiveTo = 'manualToAccount' in fields ? (fields.manualToAccount ?? null) : existing.manualToAccount;
  const effectiveToMappingId = 'manualToAccountMappingId' in fields ? (fields.manualToAccountMappingId ?? null) : existing.manualToAccountMappingId;

  if (effectiveFrom != null && effectiveFromMappingId != null) {
    return { status: 400, message: 'manualFromAccount and manualFromAccountMappingId are mutually exclusive' };
  }
  if (effectiveTo != null && effectiveToMappingId != null) {
    return { status: 400, message: 'manualToAccount and manualToAccountMappingId are mutually exclusive' };
  }
  // #262 — an id names the picked account, so it needs that name beside it.
  const effectiveFromId = 'manualFromAccountId' in fields ? (fields.manualFromAccountId ?? null) : existing.manualFromAccountId;
  const effectiveToId = 'manualToAccountId' in fields ? (fields.manualToAccountId ?? null) : existing.manualToAccountId;
  if (effectiveFromId != null && effectiveFrom == null) return { status: 400, message: 'manualFromAccountId needs manualFromAccount' };
  if (effectiveToId != null && effectiveTo == null) return { status: 400, message: 'manualToAccountId needs manualToAccount' };
  for (const pickedId of [effectiveFromId, effectiveToId]) {
    if (pickedId != null && pickedId <= 0) return { status: 400, message: 'A Firefly account id must be a positive integer' };
  }
  for (const mappingId of [effectiveFromMappingId, effectiveToMappingId]) {
    if (mappingId == null) continue;
    const target = db.select().from(cardAccounts).where(eq(cardAccounts.id, mappingId)).get();
    if (!target) return { status: 404, message: `Mapping ${mappingId} not found` };
    if (target.bankSlug !== existing.bankSlug) {
      return { status: 400, message: `Mapping ${mappingId} must belong to the same bank` };
    }
  }
  return null;
}

// HDD-TODO #243 — a direction override is only meaningful on a row whose
// type is 'dynamic'. Manual transactions keep their direction from creation.
export function validateDirectionOverride(
  id: number,
  value: unknown,
  deps: { db: AppDb } = { db: defaultDb },
): ManualAccountValidationError | null {
  if (value !== null && !['withdrawal', 'deposit', 'transfer'].includes(value as string)) {
    return { status: 400, message: 'direction must be one of withdrawal, deposit, transfer, or null' };
  }
  const row = deps.db.select({ typeDirection: messageTypes.direction })
    .from(messages).leftJoin(messageTypes, eq(messages.typeId, messageTypes.id))
    .where(eq(messages.id, id)).get();
  if (!row) return { status: 404, message: 'Message not found' };
  if (row.typeDirection !== 'dynamic') {
    return { status: 400, message: "direction can only be set on a message whose type's direction is dynamic" };
  }
  return null;
}

// #277 — a date or time edit moves the row to the date Firefly gets
// (fireflyDate), so History and Firefly match. dedupKey keeps the ingest ts:
// it names the SMS as received, so a resend still counts as a duplicate.
function movedSmsTs(
  msg: { smsTs: string; extractedDate: string | null; extractedTime: string | null },
  fields: EditableFields,
): { smsTs?: string } {
  const changed = ('extractedDate' in fields && fields.extractedDate !== msg.extractedDate)
    || ('extractedTime' in fields && fields.extractedTime !== msg.extractedTime);
  return changed ? { smsTs: fireflyDate({ ...msg, ...fields }) } : {};
}

// New finding #7 — corrects a bad extraction before Approve, rather than
// discarding the message and waiting for the next matching SMS. Scoped to
// extracted fields only (not source/destination/description, which are
// type-level or per-post overrides, not per-message data). Editable from
// pending_review, post_failed, and rejected (rejected messages currently
// have no dedicated list view to reach them from — the API accepts it
// regardless, per the confirmed scope). Editing a rejected row promotes it
// back to pending_review since a corrected message needs a human decision
// again, not to stay hidden in a rejected state nothing surfaces.
export function editMessage(
  id: number,
  fields: EditableFields,
  deps: { db: AppDb } = { db: defaultDb },
): void {
  if (posting.has(id)) throw new MessagePostInProgressError(id); // #258: the in-flight POST would carry the old values
  const { db } = deps;
  const msg = db.select().from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);
  if (msg.status !== 'pending_review' && msg.status !== 'post_failed' && msg.status !== 'rejected') {
    throw new MessageNotReviewableError(msg.status);
  }

  const amountChanged = 'extractedAmount' in fields && fields.extractedAmount !== msg.extractedAmount;
  const currencyChanged = 'extractedCurrency' in fields && fields.extractedCurrency !== msg.extractedCurrency;
  // HDD-TODO #141 — an explicit computedBaseAmount in this same request
  // (including an explicit null) is the caller's final word on the figure;
  // don't let the auto-clear-and-recompute below immediately stomp it.
  const baseAmountExplicit = 'computedBaseAmount' in fields;

  const patch = {
    ...fields,
    ...movedSmsTs(msg, fields),
    // A stale computed_base_amount from before the edit would silently
    // drive the Firefly post with the wrong figure (§7.7) — clear it so
    // it re-resolves (or asks for a fresh manual override). Skipped when
    // this same request already set computedBaseAmount explicitly (see
    // baseAmountExplicit above).
    ...(!baseAmountExplicit && (amountChanged || currencyChanged) ? { computedBaseAmount: null } : {}),
    // A pending_review row never carries an auto-approve rule (#256).
    ...(msg.status === 'rejected' ? { status: 'pending_review' as const, autoApproveRuleId: null } : {}),
  };
  // HDD-TODO #200 — throws SplitError (→ 400) before anything is saved.
  assertSplitsFitRow({ ...msg, ...patch }, db);

  db.update(messages)
    .set(patch)
    .where(eq(messages.id, id))
    .run();

  const newStatus = msg.status === 'rejected' ? 'pending_review' : msg.status;
  broadcastMessage({ type: 'message:update', id, status: newStatus });
}

export interface EditPostedResult {
  status: 'approved' | 'edit_failed';
  // HDD-TODO #229 — set on edit_failed when Firefly answered (or, 0, could not
  // be reached); absent otherwise. Becomes the X-Firefly-Status header.
  fireflyStatus?: number;
}

// HDD-TODO #97 — corrects an already-posted ('approved' or 'edit_failed')
// transaction. HDD-TODO #209 (owner Decision 9) adds 'auto_approved' rows
// that carry a fireflyTransactionId; a re-push turns them into 'approved'
// (or 'edit_failed') like any other, and #275 sets editedAutoApproveKind so
// History still shows them as auto-approved. A pre-post auto_approved row is
// still refused.
// Flow: the fields are saved locally first, unconditionally, then
// re-pushed to the existing Firefly transaction via PUT. If the push fails
// for any reason (Firefly unreachable, not configured, or the row now needs
// a base-amount override it doesn't have), the local save still stands —
// that is the whole point of 'edit_failed' as its own status, distinct from
// 'post_failed': the row already has a real Firefly transaction, it's just
// out of sync with it. Never throws for a push failure; only for
// MessageNotFoundError/MessageNotPostedError (nothing was saved) or the
// defensive missing-fireflyTransactionId invariant check below.
export async function editPostedMessage(
  id: number,
  fields: EditableFields,
  deps: { db: AppDb } = { db: defaultDb },
): Promise<EditPostedResult> {
  const { db } = deps;
  const msg = db.select().from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);
  const postedAutoApproved = msg.status === 'auto_approved' && msg.fireflyTransactionId !== null;
  if (msg.status !== 'approved' && msg.status !== 'edit_failed' && !postedAutoApproved) {
    throw new MessageNotPostedError(msg.status);
  }
  if (!msg.fireflyTransactionId) {
    // Invariant: both 'approved' and 'edit_failed' only ever follow a prior
    // successful create (attemptFireflyPost always sets
    // fireflyTransactionId before either status is written) — not a normal
    // runtime path, but fail loudly rather than silently PUTing to
    // "/transactions/undefined" if it's ever violated.
    throw new Error(`Message ${id} has status '${msg.status}' but no fireflyTransactionId`);
  }

  const amountChanged = 'extractedAmount' in fields && fields.extractedAmount !== msg.extractedAmount;
  const currencyChanged = 'extractedCurrency' in fields && fields.extractedCurrency !== msg.extractedCurrency;

  const patch = {
    ...fields,
    ...movedSmsTs(msg, fields),
    // #275 — remember what auto-approved the row once it turns approved/edit_failed.
    ...(postedAutoApproved ? { editedAutoApproveKind: msg.autoApproveRuleId === null ? 'type' as const : 'entry' as const } : {}),
    // Same §7.7 staleness guard as editMessage — a stale
    // computed_base_amount from before the edit would silently drive the
    // re-push with the wrong figure.
    ...(amountChanged || currencyChanged ? { computedBaseAmount: null } : {}),
  };
  // HDD-TODO #200 — throws SplitError (→ 400) before the local save.
  assertSplitsFitRow({ ...msg, ...patch }, db);

  db.update(messages)
    .set(patch)
    .where(eq(messages.id, id))
    .run();

  const updated = db.select().from(messages).where(eq(messages.id, id)).get()!;

  let attempt: FireflyPostAttempt;
  try {
    // Same §7.7 guard as approveMessage — a foreign-currency edit with no
    // resolved base amount must never re-push the foreign amount as the
    // base amount. Caught here (not thrown past the local save above) since
    // the local correction must still stick even when the push can't
    // proceed — mirrors autoPostMessage's precondition-catch shape, not
    // approveMessage's precondition-throw shape, precisely because the
    // local write already happened by this point.
    assertBaseAmountResolved(updated, getBaseCurrency(db), loadCurrencyOverrides(db));
    attempt = await attemptFireflyEdit(updated, db);
  } catch (err) {
    db.update(messages)
      .set({ status: 'edit_failed', fireflyPostError: err instanceof Error ? err.message : String(err) })
      .where(eq(messages.id, id))
      .run();
    broadcastMessage({ type: 'message:update', id, status: 'edit_failed' });
    return { status: 'edit_failed' };
  }

  if (attempt.ok) {
    db.update(messages)
      .set({
        status: 'approved',
        fireflyTransactionId: attempt.transactionId,
        fireflyPostError: null,
        fireflyRequestPayload: attempt.requestPayload,
        fireflyResponseStatus: attempt.responseStatus,
        fireflyResponseBody: attempt.responseBody,
        splits: attempt.splits,
      })
      .where(eq(messages.id, id))
      .run();
    broadcastMessage({ type: 'message:update', id, status: 'approved' });
    return { status: 'approved' };
  }

  db.update(messages)
    .set({ status: 'edit_failed', ...failureFields(attempt) })
    .where(eq(messages.id, id))
    .run();
  broadcastMessage({ type: 'message:update', id, status: 'edit_failed' });
  return attempt.fireflyStatus === null ? { status: 'edit_failed' } : { status: 'edit_failed', fireflyStatus: attempt.fireflyStatus };
}

export type ApplyPostedOutcome =
  | 'will_change' | 'applied' | 'failed' | 'no_match' | 'already_set' | 'split' | 'not_posted' | 'not_found';

export interface ApplyPostedResult {
  id: number;
  outcome: ApplyPostedOutcome;
  // What will be / was written; null / [] for a field not being written.
  category: string | null;
  tags: string[];
  // Decision 10 — From/To the re-push would move; [] when unchanged and for
  // outcomes that don't re-push.
  accountChanges: AccountChange[];
  error?: string;
  // HDD-TODO #229 — Firefly's HTTP status (0 = unreachable) for a 'failed'
  // outcome that came from Firefly.
  fireflyStatus?: number;
}

export interface AccountChange {
  side: 'from' | 'to';
  before: string | null;
  after: string | null;
}

// The source/destination names a Firefly payload sends (an omitted key is
// null), with " #<id>" when it also sends that side's id (#262), so a switch
// between two same-named accounts counts as a change. null when there is no
// readable payload.
function payloadAccounts(payload: unknown): { from: string | null; to: string | null } | null {
  const tx = (payload as { transactions?: Record<string, unknown>[] } | null)?.transactions?.[0];
  if (!tx) return null;
  const label = (n: unknown, id: unknown) => {
    const name = typeof n === 'string' ? n : null;
    return typeof id === 'string' ? `${name ?? ''} #${id}`.trim() : name;
  };
  return { from: label(tx.source_name, tx.source_id), to: label(tx.destination_name, tx.destination_id) };
}

// HDD-TODO #209 Decision 10 — what a re-push would change on From/To.
// `after` comes from buildFireflyPayloadForMessage, the builder the PUT
// itself uses (it throws if Firefly is unconfigured — the PUT would fail
// the same way). `before` is the stored firefly_request_payload: the last
// request actually sent. On an edit_failed row that can be a PUT Firefly
// rejected, so it may differ from what Firefly holds. No readable payload:
// both sides reported with before = null.
async function accountChangesForRePush(msg: MessageRow, db: AppDb): Promise<AccountChange[]> {
  const after = payloadAccounts((await buildFireflyPayloadForMessage(msg, db)).payload)!;
  let before: ReturnType<typeof payloadAccounts> = null;
  try {
    before = payloadAccounts(JSON.parse(msg.fireflyRequestPayload ?? 'null'));
  } catch { /* unreadable → treated as missing */ }
  if (!before) {
    return [{ side: 'from', before: null, after: after.from }, { side: 'to', before: null, after: after.to }];
  }
  return (['from', 'to'] as const)
    .filter((side) => before[side] !== after[side])
    .map((side) => ({ side, before: before[side], after: after[side] }));
}

// HDD-TODO #209 — applies auto-tag rules to already-posted History rows and
// re-pushes each changed row to its Firefly transaction. Matching and
// never-clobber come from applyAutoTagRules (posted mode, which never
// writes); the write goes through editPostedMessage, so the value, its
// provenance timestamp, the re-push, edit_failed handling, the #201
// explicit-clear PUT and the SSE broadcast are exactly a manual Resync's.
// One local UPDATE, then the PUT — same order as every edit-posted save.
// Every id is re-evaluated here; a client's earlier dry-run is not trusted.
export async function applyAutoTagRulesToPosted(
  ids: number[],
  dryRun: boolean,
  deps: { db: AppDb } = { db: defaultDb },
): Promise<ApplyPostedResult[]> {
  const { db } = deps;
  const ctx = buildAutoTagContext(db);
  const results: ApplyPostedResult[] = [];
  // ponytail: sequential, one Firefly GET+PUT per row inside one HTTP
  // request. The route caps a request at 50 ids and the client chunks;
  // upgrade path is a background job emitting SSE progress events.
  for (const id of ids) {
    const msg = db.select().from(messages).where(eq(messages.id, id)).get();
    const none = { id, category: null, tags: [] as string[], accountChanges: [] as AccountChange[] };
    if (!msg) { results.push({ ...none, outcome: 'not_found' }); continue; }
    if (!msg.fireflyTransactionId || msg.status === 'deleted') { results.push({ ...none, outcome: 'not_posted' }); continue; }
    // Message-level category/tags don't post on a split row (#200). Same
    // parse as the payload builder: a malformed stored value (anything but
    // NULL that isn't a valid split, '' included) throws SplitError there
    // and would fail the re-push, so it is reported as failed here too.
    let parts: SplitPart[] | null;
    try {
      parts = parseStoredSplits(msg.splits);
    } catch (err) {
      if (!(err instanceof SplitError)) throw err;
      results.push({ ...none, outcome: 'failed', error: err.message });
      continue;
    }
    if (parts) { results.push({ ...none, outcome: 'split' }); continue; }

    const match = applyAutoTagRules(id, { db }, { ctx, posted: true });
    if (!match.matched) { results.push({ ...none, outcome: 'no_match' }); continue; }
    if (match.skippedAlreadySet) { results.push({ ...none, outcome: 'already_set' }); continue; }
    // Computed before the write; category/tags don't affect accounts.
    let accountChanges: AccountChange[];
    try {
      accountChanges = await accountChangesForRePush(msg, db);
    } catch (err) {
      results.push({ ...none, outcome: 'failed', error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    const values = { id, category: match.category, tags: match.tags, accountChanges };

    if (dryRun) { results.push({ ...values, outcome: 'will_change' }); continue; }

    try {
      const now = Date.now();
      const { status, fireflyStatus } = await editPostedMessage(id, {
        ...(match.categorySet ? { category: match.category, categoryAutoTaggedAt: now } : {}),
        ...(match.tagsSet ? { tags: JSON.stringify(match.tags), tagsAutoTaggedAt: now } : {}),
      }, { db });
      if (status === 'approved') {
        results.push({ ...values, outcome: 'applied' });
      } else {
        const row = db.select({ error: messages.fireflyPostError }).from(messages).where(eq(messages.id, id)).get();
        results.push({ ...values, outcome: 'failed', error: row?.error ?? 'Firefly edit failed', ...(fireflyStatus !== undefined ? { fireflyStatus } : {}) });
      }
    } catch (err) {
      results.push({ ...values, outcome: 'failed', error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

// Rows Delete / Send back to Review accept: hand-posted ('approved',
// 'edit_failed') plus, HDD-TODO #256, a posted row an auto-approve rule
// approved. Template auto-approved rows stay excluded (owner decision).
function isRemovablePosted(msg: { status: string; fireflyTransactionId: string | null; autoApproveRuleId: number | null }): boolean {
  if (msg.status === 'approved' || msg.status === 'edit_failed') return true;
  return msg.status === 'auto_approved' && msg.autoApproveRuleId !== null && msg.fireflyTransactionId !== null;
}

// HDD-TODO #97 — deletes an already-posted ('approved' or 'edit_failed')
// transaction from Firefly, then marks the local row 'deleted' (kept, not
// hard-removed, so History still shows it happened — distinct from
// 'rejected', which means never posted at all). All-or-nothing: if the
// Firefly-side delete fails, nothing local changes and the error propagates
// to the caller — unlike editPostedMessage, there is no "deleted locally but
// not on Firefly" partial state to represent, since a local row with no
// corresponding Firefly transaction is exactly the 'deleted' end state
// itself, and marking it that way after a failed delete could be actively
// wrong (the transaction might still be live).
export async function deletePostedMessage(
  id: number,
  deps: { db: AppDb } = { db: defaultDb },
): Promise<void> {
  const { db } = deps;
  const msg = db.select({
    id: messages.id, status: messages.status, fireflyTransactionId: messages.fireflyTransactionId,
    autoApproveRuleId: messages.autoApproveRuleId,
  }).from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);
  if (!isRemovablePosted(msg)) throw new MessageNotPostedError(msg.status);
  if (!msg.fireflyTransactionId) {
    throw new Error(`Message ${id} has status '${msg.status}' but no fireflyTransactionId`);
  }

  const cfg = db.select().from(settings).where(eq(settings.id, 1)).get();
  if (!cfg || !cfg.fireflyUrl || !cfg.fireflyToken) throw new FireflyNotConfiguredError();

  await deleteTransaction(cfg.fireflyUrl, cfg.fireflyToken, msg.fireflyTransactionId);

  db.update(messages)
    .set({ status: 'deleted' })
    .where(eq(messages.id, id))
    .run();
  broadcastMessage({ type: 'message:update', id, status: 'deleted' });
}

// HDD-TODO #97's sibling feature (prompted by the QA misclick
// incident on a real posted transaction — see HDD-TODO.md
// Done entry) — sends an already-posted ('approved' or 'edit_failed')
// transaction back to the normal review queue: deletes it from Firefly, then
// reverts the local row to 'pending_review' for a fresh approve/edit/reject
// decision. All-or-nothing like deletePostedMessage: if the Firefly-side
// delete fails, nothing local changes and the error propagates — no
// "reverted locally but still live on Firefly" partial state. The 4
// posted-transaction diagnostic fields are cleared so a fresh Debug popup on
// the re-queued row doesn't show the old post's request/response; extracted*
// and computedBaseAmount are left alone since they're still valid for the
// re-review.
export async function sendPostedMessageToReview(
  id: number,
  deps: { db: AppDb } = { db: defaultDb },
): Promise<void> {
  const { db } = deps;
  const msg = db.select({
    id: messages.id, status: messages.status, fireflyTransactionId: messages.fireflyTransactionId,
    autoApproveRuleId: messages.autoApproveRuleId,
  }).from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);
  if (!isRemovablePosted(msg)) throw new MessageNotPostedError(msg.status);
  if (!msg.fireflyTransactionId) {
    throw new Error(`Message ${id} has status '${msg.status}' but no fireflyTransactionId`);
  }

  const cfg = db.select().from(settings).where(eq(settings.id, 1)).get();
  if (!cfg || !cfg.fireflyUrl || !cfg.fireflyToken) throw new FireflyNotConfiguredError();

  await deleteTransaction(cfg.fireflyUrl, cfg.fireflyToken, msg.fireflyTransactionId);

  db.update(messages)
    .set({
      status: 'pending_review',
      autoApproveRuleId: null,
      editedAutoApproveKind: 'none', // #275
      fireflyTransactionId: null,
      fireflyPostError: null,
      fireflyRequestPayload: null,
      fireflyResponseStatus: null,
      fireflyResponseBody: null,
    })
    .where(eq(messages.id, id))
    .run();
  broadcastMessage({ type: 'message:update', id, status: 'pending_review' });
}

export interface BulkApproveResult {
  sent: number;
  failed: number;
  skipped: number;
  // HDD-TODO #243 — the part of `skipped` that needs a direction picked
  // (DirectionUndecidableError); the rest is missing a base amount.
  skippedNeedsDirection: number;
  // #258 — the part of `skipped` another path was already posting.
  skippedInProgress: number;
  // HDD-TODO #229 — Firefly status of the first failed post that involved
  // Firefly (401 → credentials rejected, 0 → unreachable). Absent if none.
  fireflyStatus?: number;
}

// §10.19 — bulk equivalent of repeating approveMessage across every
// pending_review row. Sequential, not parallel: SQLite is single-writer
// (CLAUDE.md). One row's failure doesn't stop the others. Rows still
// missing a base amount are skipped rather than counted as failed (§7.7) —
// no new status is introduced either way.
//
// Item 17 — ids restricts the batch to a client-selected subset (Review's
// row checkboxes). The status filter is still enforced server-side
// regardless of what the client sent, so a stale selection (a row that
// got approved/rejected by someone else between selecting and clicking
// Send) can't be replayed. Omitting ids preserves the original
// select-everything behavior for any other caller.
export async function bulkApproveMessages(
  deps: { db: AppDb } = { db: defaultDb },
  ids?: number[],
): Promise<BulkApproveResult> {
  const { db } = deps;
  const baseCurrency = getBaseCurrency(db);
  const overrides = loadCurrencyOverrides(db);
  const pending = db.select({ id: messages.id, extractedCurrency: messages.extractedCurrency, computedBaseAmount: messages.computedBaseAmount })
    .from(messages)
    .where(
      ids !== undefined
        ? and(eq(messages.status, 'pending_review'), inArray(messages.id, ids))
        : eq(messages.status, 'pending_review'),
    )
    .all();

  const result: BulkApproveResult = { sent: 0, failed: 0, skipped: 0, skippedNeedsDirection: 0, skippedInProgress: 0 };
  for (const row of pending) {
    // HDD-TODO #98 — normalize before comparing, same fix as
    // assertBaseAmountResolved: an Arabic currency name that normalizes to
    // the base currency (e.g. "دينار أردني" when base is JOD) is
    // same-currency and must not be skipped as foreign just because its raw
    // text differs from the base-currency setting. Without this, bulk-approve
    // silently skipped exactly the messages this feature targets, while a
    // single approveMessage call on the same row worked fine.
    if (isForeignCurrency(row.extractedCurrency, baseCurrency, overrides) && !row.computedBaseAmount) {
      result.skipped++;
      continue;
    }
    try {
      await approveMessage(row.id, { db });
      result.sent++;
    } catch (err) {
      // Thrown before anything is written or posted: a skip, not a failure.
      if (err instanceof DirectionUndecidableError) {
        result.skipped++;
        result.skippedNeedsDirection++;
        continue;
      }
      // #258: another path is posting it right now; nothing was sent.
      if (err instanceof MessagePostInProgressError) {
        result.skipped++;
        result.skippedInProgress++;
        continue;
      }
      result.failed++;
      if (result.fireflyStatus === undefined && err instanceof FireflyPostFailedError && err.fireflyStatus !== null) {
        result.fireflyStatus = err.fireflyStatus;
      }
    }
  }
  return result;
}

export interface RetryFailedPostsResult {
  retried: number;
  stillFailed: number;
}

// Item 2 — the gap Explore actually found wasn't a missing background
// poster (autoPostMessage already fires unattended on ingest/retriage) but
// this: fixing a bad Firefly URL/token in Settings never touched the
// post_failed backlog it likely caused. Called from POST /api/settings
// after a successful testConnection, so every retry here is guaranteed to
// hit a Firefly that's currently reachable.
//
// DESIGN CHOICE, not silently resolved: post_failed doesn't record whether
// the original attempt was a human Approve or an unattended auto-post
// (both land on the same status), so a successful retry can't reconstruct
// that provenance. Landing on 'approved' here treats the credential fix
// itself as the human action — the person had to open Settings and
// re-save — rather than trying to guess. If that's wrong for a given row,
// History still shows the real fireflyRequestPayload/response for
// inspection via the API-call modal.
export async function retryFailedPosts(
  deps: { db: AppDb } = { db: defaultDb },
): Promise<RetryFailedPostsResult> {
  const { db } = deps;
  const failed = db.select({ id: messages.id }).from(messages).where(eq(messages.status, 'post_failed')).all();

  const result: RetryFailedPostsResult = { retried: 0, stillFailed: 0 };
  for (const { id } of failed) {
    // #258: skip a row another path is posting; re-read the rest under the
    // lock, since a row approved after the list above was read must not post
    // again. Rows taken elsewhere count in neither total.
    if (posting.has(id)) continue;
    posting.add(id);
    try {
      const row = db.select().from(messages).where(eq(messages.id, id)).get();
      if (row?.status !== 'post_failed') continue;
      // #256: a row an Auto approve entry approved is re-posted only while that
      // entry would still approve it; otherwise it waits in Review for a human.
      if (row.autoApproveRuleId !== null && !autoApproveRuleStillAllows(row, db)) {
        result.stillFailed++;
        continue;
      }
      // A typeless row (other than a manual transaction) can't build a
      // payload; attemptFireflyPost throws for it and the catch counts it.
      let attempt: FireflyPostAttempt;
      try {
        attempt = await attemptFireflyPost(row, db);
      } catch {
        result.stillFailed++;
        continue;
      }
      if (attempt.ok) {
        db.update(messages)
          .set({
            status: 'approved',
            // #256: the column marks only rows the rule itself posted.
            autoApproveRuleId: null,
            fireflyTransactionId: attempt.transactionId,
            fireflyPostError: null,
            fireflyRequestPayload: attempt.requestPayload,
            fireflyResponseStatus: attempt.responseStatus,
            fireflyResponseBody: attempt.responseBody,
            splits: attempt.splits,
          })
          .where(eq(messages.id, row.id))
          .run();
        broadcastMessage({ type: 'message:update', id: row.id, status: 'approved' });
        result.retried++;
      } else {
        db.update(messages)
          .set(failureFields(attempt))
          .where(eq(messages.id, row.id))
          .run();
        result.stillFailed++;
      }
    } finally {
      posting.delete(id);
    }
  }
  return result;
}

export function rejectMessage(
  id: number,
  deps: { db: AppDb } = { db: defaultDb },
): void {
  if (posting.has(id)) throw new MessagePostInProgressError(id); // #258: the in-flight POST would carry the old values
  const { db } = deps;
  const msg = db.select({ id: messages.id, status: messages.status })
    .from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);
  // post_failed must be rejectable too — the Review UI renders the same
  // Reject button for it as for pending_review (approveMessage() already
  // accepts both for the equivalent retry case; this guard was missed).
  if (msg.status !== 'pending_review' && msg.status !== 'post_failed') {
    throw new MessageNotReviewableError(msg.status);
  }

  db.update(messages)
    .set({ status: 'rejected' })
    .where(eq(messages.id, id))
    .run();
  broadcastMessage({ type: 'message:update', id, status: 'rejected' });
}

// Hard delete — permanently removes the row, distinct from rejectMessage
// (which only sets status='rejected' and keeps the row around). No status
// guard: unlike the review-lifecycle actions above, deletion isn't a state
// transition restricted to a particular starting status. Deliberately not
// wired up for approved/auto_approved rows in the UI — those already posted
// to the real Firefly instance, and silently deleting Ashkeeper's own
// record of that would desync from Firefly's own transaction history.
export function deleteMessage(
  id: number,
  deps: { db: AppDb } = { db: defaultDb },
): void {
  const { db } = deps;
  const msg = db.select({ id: messages.id }).from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);

  db.delete(messages).where(eq(messages.id, id)).run();
  broadcastMessage({ type: 'message:delete', id });
}

export class BankNotFoundError extends Error {
  constructor(public readonly slug: string) { super(`Bank not found: ${slug}`); }
}

// Thrown instead of cascade-deleting message history. messages.bankSlug,
// messageTypes.bankSlug, cardAccounts.bankSlug, and ignoreRules.bankSlug are
// all NOT NULL (schema.ts) and PRAGMA foreign_keys is ON (db/index.ts) — so
// unlike deleteMessage's typeId (a nullable FK on messages, null-out-then-
// delete works fine for message-types/[id].ts), there's no column to null
// out here that would let a bank's messages survive its own deletion. Rather
// than silently deleting transaction history (possibly already posted to
// Firefly) or widening bankSlug to nullable (a broad schema change — read as
// a non-null string across actions.ts, fx.ts, resolve-accounts.ts,
// pipeline.ts, tasker-export.ts and more), a bank with any message history
// simply can't be deleted. In practice this only blocks the rare case of a
// bank that already has real traffic; a bank created by mistake before any
// message arrived deletes cleanly.
export class BankHasMessagesError extends Error {
  constructor(public readonly slug: string, public readonly messageCount: number) {
    super(`Cannot delete bank "${slug}": ${messageCount} message(s) reference it. Messages are transaction history and are not cascade-deleted.`);
  }
}

// messageTypes/cardAccounts/ignoreRules rows for this bank ARE cascade-
// deleted: once the check above confirms no messages reference the bank, no
// message can be referencing one of its message types either (a message's
// typeId only ever points at a type belonging to its own bankSlug), so these
// are pure per-bank configuration with no independent value once the bank
// is gone.
export function deleteBank(
  slug: string,
  deps: { db: AppDb } = { db: defaultDb },
): void {
  const { db } = deps;
  const existing = db.select({ slug: banks.slug }).from(banks).where(eq(banks.slug, slug)).get();
  // HDD-TODO #217 — the reserved manual-transaction bank is not user-managed.
  if (!existing || slug === MANUAL_BANK_SLUG) throw new BankNotFoundError(slug);

  const messageCount = db.select({ id: messages.id }).from(messages).where(eq(messages.bankSlug, slug)).all().length;
  if (messageCount > 0) throw new BankHasMessagesError(slug, messageCount);

  const changed = db.transaction((tx) => {
    tx.delete(cardAccounts).where(eq(cardAccounts.bankSlug, slug)).run();
    tx.delete(ignoreRules).where(eq(ignoreRules.bankSlug, slug)).run();
    // Rule tag lines (#278; were auto_tag_rules) for this bank's types must go BEFORE the
    // messageTypes delete below, not after: message_type_id is NOT NULL and
    // src/db/index.ts sets PRAGMA foreign_keys = ON, so without this the
    // messageTypes delete throws "FOREIGN KEY constraint failed" and takes
    // the whole transaction (and the bank delete) with it. Not hypothetical
    // — fk-cascade-delete-check names deleteBank as where this class of bug
    // already bit once. Same per-table reasoning as the message-type DELETE
    // route: a rule is pure configuration with no meaning once its type is
    // gone, so it cascades, while `messages` (real history) blocks the bank
    // delete entirely via BankHasMessagesError above.
    const typeIds = tx.select({ id: messageTypes.id })
      .from(messageTypes)
      .where(eq(messageTypes.bankSlug, slug))
      .all()
      .map((t) => t.id);
    // Rules left empty go too (#278 Q7).
    const emptied = deleteTagLinesOfTypes(tx as unknown as AppDb, typeIds);
    tx.delete(messageTypes).where(eq(messageTypes.bankSlug, slug)).run();
    tx.delete(banks).where(eq(banks.slug, slug)).run();
    return emptied;
  });
  for (const m of changed) broadcastMessage({ type: 'message:update', id: m.id, status: m.status });
}

// Item HDD-TODO #18 — only displayName is renamable; slug is the primary
// key and referenced by messages/messageTypes/cardAccounts/ignoreRules, so
// changing it would be a much bigger operation (rewrite every FK row) for
// no real benefit — the slug is an internal identifier, never shown to the
// user (bankLabel() in SettingsPopup.tsx always resolves through
// displayName for display).
export function renameBank(
  slug: string,
  displayName: string,
  deps: { db: AppDb } = { db: defaultDb },
) {
  const { db } = deps;
  const existing = db.select({ slug: banks.slug }).from(banks).where(eq(banks.slug, slug)).get();
  // HDD-TODO #217 — the reserved manual-transaction bank is not user-managed.
  if (!existing || slug === MANUAL_BANK_SLUG) throw new BankNotFoundError(slug);

  const [row] = db.update(banks).set({ displayName }).where(eq(banks.slug, slug)).returning().all();
  return row;
}

export class MessageNotTriageableError extends Error {
  constructor(public readonly status: string) {
    super(`Message status '${status}' is not pending_triage`);
  }
}

export class MessageNotIgnoredError extends Error {
  constructor(public readonly status: string) {
    super(`Message status '${status}' is not ignored`);
  }
}

export function ignoreOnce(
  id: number,
  deps: { db: AppDb } = { db: defaultDb },
): void {
  const { db } = deps;
  const msg = db.select({ id: messages.id, status: messages.status })
    .from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);
  if (msg.status !== 'pending_triage') throw new MessageNotTriageableError(msg.status);

  db.update(messages)
    .set({ status: 'ignored' })
    .where(eq(messages.id, id))
    .run();
  broadcastMessage({ type: 'message:update', id, status: 'ignored' });
}

export function ignoreAlways(
  id: number,
  pattern: string,
  note: string | null,
  deps: { db: AppDb } = { db: defaultDb },
): void {
  const { db } = deps;
  const msg = db.select({ id: messages.id, status: messages.status, bankSlug: messages.bankSlug })
    .from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);
  if (msg.status !== 'pending_triage') throw new MessageNotTriageableError(msg.status);

  const now = Date.now();
  db.insert(ignoreRules).values({
    bankSlug: msg.bankSlug,
    pattern,
    note,
    createdAt: now,
  }).run();

  db.update(messages)
    .set({ status: 'ignored' })
    .where(eq(messages.id, id))
    .run();
  broadcastMessage({ type: 'message:update', id, status: 'ignored' });
}

// Item 13 — routes back to pending_triage rather than re-running classify:
// a message ignored via ignoreAlways would otherwise immediately re-match
// its own new ignore rule and bounce straight back to ignored, silently
// undoing the unignore. Landing in Triage lets the user re-evaluate (and,
// if the rule itself was wrong, fix or delete it there) instead of the
// system re-deciding for them.
export function unignoreMessage(
  id: number,
  deps: { db: AppDb } = { db: defaultDb },
): void {
  const { db } = deps;
  const msg = db.select({ id: messages.id, status: messages.status })
    .from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);
  if (msg.status !== 'ignored') throw new MessageNotIgnoredError(msg.status);

  db.update(messages)
    .set({ status: 'pending_triage' })
    .where(eq(messages.id, id))
    .run();
  broadcastMessage({ type: 'message:update', id, status: 'pending_triage' });
}

// HDD-TODO #243 — a row moved to a different type drops its dynamic-direction
// override (it was a choice about the old type); a manual transaction keeps
// its direction. Evaluated against the pre-UPDATE row.
const directionAfterRetype = (typeId: number) =>
  sql<null>`CASE WHEN ${messages.source} = 'manual_tx' OR ${messages.typeId} IS ${typeId} THEN ${messages.direction} END`;

interface TriageClassifyResult {
  changed: boolean;
  status: 'pending_review' | 'auto_approved' | 'ignored' | 'pending_triage';
  typeId: number | null;
}

// Shared core for both the bank-wide sweep (reevaluatePendingTriage, run
// automatically whenever a message type is created/edited) and the per-row
// on-demand rematch (rematchTriageMessage, triggered from the Triage
// table). Honors classify()'s outcome directly — including auto-posting
// when the new match is auto_approve — since a triage row hasn't been seen
// by a human yet, unlike rematchMessage's pending_review/post_failed rows.
async function classifyAndApplyTriageMessage(
  msg: { id: number; smsBody: string; smsTs: string },
  rules: Parameters<typeof classify>[1],
  types: Parameters<typeof classify>[2],
  db: AppDb,
): Promise<TriageClassifyResult> {
  // A sweep's list can be stale: skip a row that has left Triage since.
  const cur = db.select({ status: messages.status }).from(messages).where(eq(messages.id, msg.id)).get();
  if (cur?.status !== 'pending_triage') return { changed: false, status: 'pending_triage', typeId: null };
  const result = classify(msg.smsBody, rules, types, msg.smsTs);
  if (result.outcome === 'pending_review' || result.outcome === 'auto_approved') {
    const { typeId, extracted, tokenValues } = result;
    db.update(messages)
      .set({
        status: result.outcome,
        typeId,
        direction: directionAfterRetype(typeId),
        extractedAmount: extracted.amount,
        extractedCurrency: extracted.currency,
        extractedFromAccount: extracted.from_account,
        extractedCard: extracted.card,
        extractedDate: extracted.date,
        extractedTime: extracted.time,
        extractedAvailableBalance: extracted.available_balance,
        extractedToAccount: extracted.to_account,
        tokenValues: Object.keys(tokenValues).length > 0 ? JSON.stringify(tokenValues) : null,
      })
      .where(eq(messages.id, msg.id))
      .run();
    // HDD-TODO #256 — same alias auto-approve check as ingest.
    const status = result.outcome === 'pending_review' && applyAutoApproveRule(msg.id, { db })
      ? 'auto_approved'
      : result.outcome;
    // Auto-tag rules — before the broadcast and before the autoPostMessage below
    // (stale refetch; an auto-approved row posting to Firefly with no
    // category/tags).
    applyAutoTagRules(msg.id, { db }); // no-op unless a rule matches and the field is empty
    broadcastMessage({ type: 'message:update', id: msg.id, status });
    if (status === 'auto_approved') {
      try {
        await autoPostMessage(msg.id, { db });
      } catch (err) {
        console.warn(`[actions] auto-post failed for message ${msg.id}:`, err);
      }
    }
    return { changed: true, status, typeId };
  }
  if (result.outcome === 'ignored') {
    db.update(messages)
      .set({ status: 'ignored' })
      .where(eq(messages.id, msg.id))
      .run();
    broadcastMessage({ type: 'message:update', id: msg.id, status: 'ignored' });
    return { changed: true, status: 'ignored', typeId: null };
  }
  return { changed: false, status: 'pending_triage', typeId: null };
}

export async function reevaluatePendingTriage(
  bankSlug: string,
  deps: { db: AppDb } = { db: defaultDb },
): Promise<number> {
  const { db } = deps;
  const pending = db
    .select({ id: messages.id, smsBody: messages.smsBody, smsTs: messages.smsTs })
    .from(messages)
    .where(and(eq(messages.status, 'pending_triage'), eq(messages.bankSlug, bankSlug)))
    .all();

  if (pending.length === 0) return 0;

  const rules = db.select().from(ignoreRules).where(eq(ignoreRules.bankSlug, bankSlug)).all();
  const types = db.select().from(messageTypes).where(eq(messageTypes.bankSlug, bankSlug)).all();

  let updated = 0;
  for (const msg of pending) {
    const result = await classifyAndApplyTriageMessage(msg, rules, types, db);
    if (result.changed) updated++;
  }
  return updated;
}

export interface RematchResult {
  changed: boolean;
  newTypeId: number | null;
}

// Item 10 — reevaluatePendingTriage already covers pending_triage rows
// (unclassified messages get a fresh look whenever a type is created or
// edited); this is the pending_review/post_failed counterpart, for when a
// message already landed under one type but a newly-created, more
// specific type should really claim it instead — triggered per row, not
// automatically, since re-running classification on an already-reviewed
// row is a deliberate correction, not routine ingestion.
//
// Unlike reevaluatePendingTriage, this never auto-posts even if the
// newly-matched type has auto_approve on: the row is already sitting in
// front of a human in Review, so Approve stays a deliberate, separate
// action rather than something a re-match silently triggers.
export function rematchMessage(
  id: number,
  deps: { db: AppDb } = { db: defaultDb },
): RematchResult {
  if (posting.has(id)) throw new MessagePostInProgressError(id); // #258: the in-flight POST would carry the old values
  const { db } = deps;
  const msg = db.select().from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);
  if (msg.status !== 'pending_review' && msg.status !== 'post_failed') {
    throw new MessageNotReviewableError(msg.status);
  }

  const rules = db.select().from(ignoreRules).where(eq(ignoreRules.bankSlug, msg.bankSlug)).all();
  const types = db.select().from(messageTypes).where(eq(messageTypes.bankSlug, msg.bankSlug)).all();
  const result = classify(msg.smsBody, rules, types, msg.smsTs);

  if (result.outcome === 'ignored') {
    db.update(messages)
      .set({
        status: 'ignored', typeId: null,
        extractedAmount: null, extractedCurrency: null, extractedFromAccount: null,
        extractedCard: null, extractedDate: null, extractedTime: null,
        extractedAvailableBalance: null, extractedToAccount: null,
        tokenValues: null,
        computedBaseAmount: null,
      })
      .where(eq(messages.id, id))
      .run();
    broadcastMessage({ type: 'message:update', id, status: 'ignored' });
    return { changed: true, newTypeId: null };
  }

  if (result.outcome === 'pending_triage') {
    return { changed: false, newTypeId: null }; // no type matches anymore — leave as-is
  }

  const { typeId, extracted, tokenValues } = result;
  const changed = typeId !== msg.typeId;
  // Item #2 — a manually-entered base amount (Review's
  // base-amount Popover) must survive a rematch that doesn't actually
  // touch amount/currency. Only clear computed_base_amount (so the
  // message goes back to asking for a manual override) when the figures
  // it was derived from actually changed — mirrors editMessage's
  // amountChanged/currencyChanged guard just above in this file.
  const amountChanged = (extracted.amount ?? null) !== msg.extractedAmount;
  const currencyChanged = (extracted.currency ?? null) !== msg.extractedCurrency;
  db.update(messages)
    .set({
      status: 'pending_review', // deliberately not result.outcome — see doc comment above
      autoApproveRuleId: null,
      typeId,
      direction: directionAfterRetype(typeId),
      extractedAmount: extracted.amount ?? null,
      extractedCurrency: extracted.currency ?? null,
      extractedFromAccount: extracted.from_account ?? null,
      extractedCard: extracted.card ?? null,
      extractedDate: extracted.date ?? null,
      extractedTime: extracted.time ?? null,
      extractedAvailableBalance: extracted.available_balance ?? null,
      extractedToAccount: extracted.to_account ?? null,
      tokenValues: Object.keys(tokenValues).length > 0 ? JSON.stringify(tokenValues) : null,
      ...(amountChanged || currencyChanged ? { computedBaseAmount: null } : {}),
      fireflyPostError: null,
    })
    .where(eq(messages.id, id))
    .run();
  // Auto-tag rules — before the broadcast. Accepted v1 limitation: a rematch that
  // changes the type does NOT re-seed a row that already carries values —
  // never-clobber wins, and the old type's category/tags stay. The
  // per-field provenance columns are what would make a "re-apply over
  // rule-seeded values only" mode cheap later; not in v1.
  applyAutoTagRules(id, { db }); // no-op unless a rule matches and the field is empty
  broadcastMessage({ type: 'message:update', id, status: 'pending_review' });
  return { changed, newTypeId: typeId };
}

export interface DiagnoseMatchResult {
  matched: boolean;
  groups?: Record<string, string>;
  extracted?: ExtractedFields;
  failure?: PatternDiagnosis['failure'];
}

// HDD-TODO #116 — explains why a given type's pattern did/didn't match a
// given message's SMS body, for a diagnostic UI (not part of the review
// pipeline itself — doesn't mutate the message or apply classify()'s
// receivedTs/staticCurrency fallbacks, since this is about what the pattern
// itself captures). Cross-bank type lookups are rejected as a defense-in-
// depth check — the UI is expected to scope its own type dropdown to the
// message's bank, but the route must not trust that.
export function diagnoseMessageMatch(
  messageId: number,
  typeId: number,
  deps: { db: AppDb } = { db: defaultDb },
): DiagnoseMatchResult {
  const { db } = deps;
  const msg = db.select().from(messages).where(eq(messages.id, messageId)).get();
  if (!msg) throw new MessageNotFoundError(messageId);

  const type = db.select().from(messageTypes).where(eq(messageTypes.id, typeId)).get();
  if (!type || type.bankSlug !== msg.bankSlug) throw new MessageTypeNotFoundError(typeId);

  const diagnosis = diagnosePattern(type.pattern, msg.smsBody);
  if (!diagnosis.matched) {
    return { matched: false, failure: diagnosis.failure };
  }

  const fieldMap = (typeof type.fieldMap === 'string'
    ? JSON.parse(type.fieldMap)
    : type.fieldMap) as Record<string, string | null | undefined>;
  const groups = diagnosis.groups ?? {};
  const extracted = projectFields(fieldMap, groups);
  return { matched: true, groups, extracted };
}

export interface RematchTriageResult {
  changed: boolean;
  newTypeId: number | null;
  status: 'pending_review' | 'auto_approved' | 'ignored' | 'pending_triage';
}

// Per-row counterpart to reevaluatePendingTriage (item 10 covers the
// bank-wide sweep, run automatically on type create/edit) — exposes the
// same on-demand rematch the Review table already has, but for a single
// pending_triage row, so a newly-created or newly-edited type can be tried
// against one specific unmatched message on demand. Reuses the shared
// classify-and-apply helper, so it inherits the same triage-only semantics
// as reevaluatePendingTriage: an auto_approve match here does auto-post,
// unlike rematchMessage's pending_review/post_failed rows, which never do.
export async function rematchTriageMessage(
  id: number,
  deps: { db: AppDb } = { db: defaultDb },
): Promise<RematchTriageResult> {
  const { db } = deps;
  const msg = db.select({
    id: messages.id, status: messages.status,
    smsBody: messages.smsBody, smsTs: messages.smsTs, bankSlug: messages.bankSlug,
  }).from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);
  if (msg.status !== 'pending_triage') throw new MessageNotTriageableError(msg.status);

  const rules = db.select().from(ignoreRules).where(eq(ignoreRules.bankSlug, msg.bankSlug)).all();
  const types = db.select().from(messageTypes).where(eq(messageTypes.bankSlug, msg.bankSlug)).all();
  const result = await classifyAndApplyTriageMessage(msg, rules, types, db);
  return { changed: result.changed, newTypeId: result.typeId, status: result.status };
}

// HDD-TODO #100 — a manual, operator-forced classification: the operator
// looks at a pending_triage row's raw SMS and picks the type it really
// belongs under, even when that type's own pattern didn't (and likely
// still doesn't, see below) match this exact message — reevaluatePendingTriage
// already retries every existing type against every pending_triage row
// automatically on type create/edit, so by the time a human reaches for this
// endpoint the picked type's pattern has typically already had its shot and
// failed. Still worth attempting extraction here (via classify() restricted
// to just this one type) rather than skipping it outright: it's a real,
// if narrower, win for the case where classify() does succeed (e.g. a type
// edited moments ago in a way reevaluatePendingTriage's own sweep hasn't
// re-run against yet), and it's no worse than before when it doesn't.
// Ignore rules are deliberately not consulted here (empty array passed to
// classify()) — this is a manual assignment to a specific type, not a fresh
// classification pass; an ignore rule matching this SMS must not silently
// flip a deliberately-chosen retriage into 'ignored'.
// Status is always forced to 'pending_review' regardless of classify()'s
// own outcome (never auto_approved, even if the picked type has
// auto_approve on, and never 'ignored') — same manual-action-stays-manual
// precedent as rematchMessage's own doc comment.
export function retriageMessage(
  id: number,
  typeId: number,
  deps: { db: AppDb } = { db: defaultDb },
): void {
  const { db } = deps;
  const msg = db.select({ id: messages.id, status: messages.status, smsBody: messages.smsBody, smsTs: messages.smsTs })
    .from(messages).where(eq(messages.id, id)).get();
  if (!msg) throw new MessageNotFoundError(id);
  if (msg.status !== 'pending_triage') throw new MessageNotTriageableError(msg.status);

  const type = db.select().from(messageTypes).where(eq(messageTypes.id, typeId)).get();
  if (!type) throw new Error(`messageType ${typeId} not found`);

  const result = classify(msg.smsBody, [], [type], msg.smsTs);
  const extracted = (result.outcome === 'pending_review' || result.outcome === 'auto_approved')
    ? result.extracted : {};
  const tokenValues = (result.outcome === 'pending_review' || result.outcome === 'auto_approved')
    ? result.tokenValues : {};

  db.update(messages)
    .set({
      status: 'pending_review',
      typeId,
      direction: directionAfterRetype(typeId),
      extractedAmount: extracted.amount ?? null,
      extractedCurrency: extracted.currency ?? null,
      extractedFromAccount: extracted.from_account ?? null,
      extractedCard: extracted.card ?? null,
      extractedDate: extracted.date ?? null,
      extractedTime: extracted.time ?? null,
      extractedAvailableBalance: extracted.available_balance ?? null,
      extractedToAccount: extracted.to_account ?? null,
      tokenValues: Object.keys(tokenValues).length > 0 ? JSON.stringify(tokenValues) : null,
    })
    .where(eq(messages.id, id))
    .run();
  // Auto-tag rules — before the broadcast. Per retriage-automatic-sweep-precedes-
  // manual, the picked type's pattern usually does NOT match here, so the
  // extracted fields are mostly null and resolution falls back to the
  // type's static tier-4 From/To. A rule can still match on those, which is
  // correct — those are exactly the names Review will display for this row.
  applyAutoTagRules(id, { db }); // no-op unless a rule matches and the field is empty
  broadcastMessage({ type: 'message:update', id, status: 'pending_review' });
}
