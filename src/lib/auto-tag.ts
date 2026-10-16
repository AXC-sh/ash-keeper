import { eq } from 'drizzle-orm';
import { db as defaultDb, type AppDb } from '../db/index.js';
import { messages, messageTypes, cardAccounts, accountOverrides, autoTagRules } from '../db/schema.js';
import {
  resolveMessageAccounts,
  toResolutionRow,
  type AccountOverrideRow,
  type StoredCardMapping,
} from './resolve-accounts.js';
import { parseTags } from './tags.js';

// Auto-tag rules — auto-tag rules. A rule says "when the message type is X and the
// resolved From account is Y and the resolved To account is Z, set category
// C and/or tags T". Rules SEED messages.category/messages.tags at
// classification time (owner Decision 1) rather than being computed live at
// read time, which is what keeps every existing read path — review.astro,
// history.astro, api/messages/index.ts, buildFireflyPayloadForMessage,
// CategoryTagBadges, the table filters — working with no changes at all.
//
// This module is deliberately downstream of resolve-accounts.ts and never
// the reverse: the matcher consumes already-resolved account names as plain
// strings. resolveAccounts' own signature is frozen (see that file).

export interface AutoTagRuleRow {
  id: number;
  messageTypeId: number;
  // Declared nullable even though both DB columns are NOT NULL (owner
  // Decision 3 — no "Any" wildcard in v1). A drizzle row's `string` is
  // assignable to `string | null`, so this costs real callers nothing, and
  // it is what lets the specificity/merge logic below actually be written
  // and tested: null means "wildcard, matches anything". If Decision 3 is
  // ever relaxed, the matcher is already correct — only the schema and the
  // route's validation change.
  fromAccount: string | null;
  toAccount: string | null;
  category: string | null;
  // Raw JSON text, exactly as stored (same convention as messages.tags).
  tags: string | null;
}

export interface AutoTagCriteria {
  typeId: number | null;
  resolvedFrom: string | null;
  resolvedTo: string | null;
}

export interface AutoTagMatch {
  category: string | null;
  tags: string[];
  matchedRuleIds: number[];
}

// Exact match, trimmed on both sides, CASE-SENSITIVE — mirroring
// applyAccountOverride (resolve-accounts.ts) exactly, deliberately. A rule
// created through the UI always carries the identical string the resolver
// produced, and matching case-insensitively here while the account_overrides
// tier matches case-sensitively would let a rule fire on a name that tier
// would not have redirected. Revisitable, but it must move in lockstep with
// applyAccountOverride if it ever does.
//
// A null rule value is a wildcard (unreachable today, see AutoTagRuleRow).
// A null message value never matches a criterion that IS set — an
// unresolved side is not "any side".
function criterionMatches(ruleValue: string | null, messageValue: string | null): boolean {
  if (ruleValue === null) return true;
  if (messageValue === null) return false;
  return ruleValue.trim() === messageValue.trim();
}

// Number of criteria a rule actually constrains. messageTypeId is NOT NULL
// and has no wildcard representation, so this is 1..3 in principle and
// always exactly 3 for any rule that came from the real table.
function specificity(rule: AutoTagRuleRow): number {
  return 1 + (rule.fromAccount !== null ? 1 : 0) + (rule.toAccount !== null ? 1 : 0);
}

function setsCategory(rule: AutoTagRuleRow): boolean {
  return !!rule.category?.trim();
}

// Pure. Given one message's criteria and the full rule set, returns the
// category and tags that should be applied.
//
// Conflict resolution (owner Decision 2): category from the highest
// specificity among the rules that actually set one, tie-broken by LOWEST
// id (oldest wins, matching applyAccountOverride's .find() over rowid
// order); tags unioned across every matched rule, ordered by rule id then
// array order, trimmed and deduped.
//
// This merge is UNREACHABLE through the app today and is built anyway, on
// purpose. Decision 3 makes all three criteria required, so every real rule
// has specificity 3, so two rules can only both match one message if their
// criteria triples are identical — which both the route (409) and the DB's
// own auto_tag_rules_criteria_unq index reject. It is kept as the documented
// tie-break for a hand-edited DB row and so this function stays correct if
// wildcards are ever allowed; it is unit-tested directly, since the pure
// signature lets a test pass rule arrays the table could not hold.
export function matchAutoTagRules(criteria: AutoTagCriteria, rules: AutoTagRuleRow[]): AutoTagMatch {
  // A message with no type can never match: messageTypeId is NOT NULL, so
  // every rule constrains the type and nothing satisfies it. This is also
  // why pending_triage rows are excluded from retro-apply — their typeId is
  // null by definition.
  if (criteria.typeId === null) return { category: null, tags: [], matchedRuleIds: [] };

  const matched = rules
    .filter((rule) =>
      rule.messageTypeId === criteria.typeId
      && criterionMatches(rule.fromAccount, criteria.resolvedFrom)
      && criterionMatches(rule.toAccount, criteria.resolvedTo))
    .sort((a, b) => a.id - b.id);

  if (matched.length === 0) return { category: null, tags: [], matchedRuleIds: [] };

  // Highest specificity among rules that actually set a category — a
  // more-specific rule that sets only tags must NOT suppress a
  // less-specific rule's category, which is why the filter comes before
  // the max, not after.
  const categoryCandidates = matched.filter(setsCategory);
  let category: string | null = null;
  if (categoryCandidates.length > 0) {
    const best = Math.max(...categoryCandidates.map(specificity));
    // Already sorted by id ascending, so the first at `best` is the lowest id.
    category = categoryCandidates.find((r) => specificity(r) === best)!.category!.trim();
  }

  const tags: string[] = [];
  const seen = new Set<string>();
  for (const rule of matched) {
    // Malformed rule JSON degrades to [] rather than throwing — a bad row
    // must never be able to break ingest (parseTags already guarantees
    // this; stated here because it is a requirement, not an accident).
    for (const raw of parseTags(rule.tags)) {
      const tag = raw.trim();
      if (!tag || seen.has(tag)) continue;
      seen.add(tag);
      tags.push(tag);
    }
  }

  return { category, tags, matchedRuleIds: matched.map((r) => r.id) };
}

// Statuses a message may be seeded in. Everything else is excluded by
// design: 'approved'/'edit_failed'/'deleted' already have a live Firefly
// transaction (rewriting messages.category there would leave Ashkeeper
// disagreeing with Firefly with no reconciliation short of an edit-posted
// round trip), and 'staged'/'pending_triage'/'ignored'/'rejected'/
// 'duplicate' are either pre-classification (no typeId, so no rule can
// match) or not heading for a post at all.
const SEEDABLE_STATUSES: readonly string[] = ['pending_review', 'auto_approved', 'post_failed'];

// HDD-TODO #339 — the `posted` opt-in's guard: rows with a live Firefly
// transaction. 'deleted' keeps its transaction id but has nothing left to
// write to.
const POSTED_STATUSES: readonly string[] = ['approved', 'auto_approved', 'edit_failed'];

// Batch pre-load for callers that run applyAutoTagRules over many messages
// (bulk-import commit, retro-apply). Without it each message costs four
// queries; with it, three queries total. Mirrors the pre-loaded rules/types
// shape classifyAndApplyTriageMessage already uses.
export interface AutoTagContext {
  rules: AutoTagRuleRow[];
  // Keyed by bankSlug. resolveMessageAccounts only needs the mappings for
  // the message's own bank (resolveMappingChain looks up by id, and a chain
  // is same-bank by app convention).
  cardMappingsByBank: Map<string, StoredCardMapping[]>;
  overrides: AccountOverrideRow[];
}

export function buildAutoTagContext(db: AppDb): AutoTagContext {
  const rules = db.select().from(autoTagRules).all();
  const allMappings = db.select().from(cardAccounts).all();
  const cardMappingsByBank = new Map<string, StoredCardMapping[]>();
  for (const mapping of allMappings) {
    const list = cardMappingsByBank.get(mapping.bankSlug);
    if (list) list.push(mapping);
    else cardMappingsByBank.set(mapping.bankSlug, [mapping]);
  }
  return { rules, cardMappingsByBank, overrides: db.select().from(accountOverrides).all() };
}

export interface AutoTagApplyResult {
  // At least one rule matched this message.
  matched: boolean;
  matchedRuleIds: number[];
  // A value was actually written (or would have been, under dryRun).
  categorySet: boolean;
  tagsSet: boolean;
  // A rule matched but every field it wanted to fill was already occupied.
  skippedAlreadySet: boolean;
  // The values written (or that would be): null / [] for a field not written.
  category: string | null;
  tags: string[];
}

const NO_MATCH: AutoTagApplyResult = {
  matched: false, matchedRuleIds: [], categorySet: false, tagsSet: false, skippedAlreadySet: false,
  category: null, tags: [],
};

// Seeds messages.category/messages.tags for one message from the auto-tag
// rule registry.
//
// Contract deliberately cloned from the since-removed fx.ts
// resolveBaseAmount (deleted with track_available_balance, HDD-TODO #236):
// takes a message id plus a db handle, re-reads the row itself rather than
// trusting a caller-supplied copy, is idempotent, and no-ops rather than
// clobbering. That is what makes it safe to call on every classification
// transition.
//
// CALL SITES — now the canonical list of classification transitions, since
// resolveBaseAmount's own copy of it went away with #236 (see
// .claude/skills/per-message-enrichment-call-sites). Deliberately excludes
// the two edit paths (editMessage/editPostedMessage — neither changes
// typeId). Keep this comment in sync if a sixth transition is ever added;
// HDD-TODO #166 is the precedent for why (bulk-import commit was "the one
// path that skipped" the then-existing enrichment step and silently blocked
// Approve on foreign-currency rows — identical fan-out available here):
//   1. src/lib/pipeline.ts        — ingest
//   2. src/pages/api/import/commit.ts — bulk-import commit (inside the tx)
//   3. src/lib/actions.ts classifyAndApplyTriageMessage — backs both the
//      automatic reevaluatePendingTriage sweep and rematchTriageMessage
//   4. src/lib/actions.ts rematchMessage
//   5. src/lib/actions.ts retriageMessage
// Every one of those calls must sit BEFORE that site's broadcastMessage
// (the SSE payload is {id, status} and clients refetch, so seeding after the
// broadcast opens a window where a fast refetch reads the pre-seed row) and
// BEFORE any autoPostMessage (or an auto-approved transaction posts to
// Firefly with no category, fixable only by an edit-posted round trip).
//
// HDD-TODO #339 — `posted: true` swaps the status guard for POSTED_STATUSES
// and NEVER writes, whatever dryRun says: a local write without a Firefly
// re-push would leave the row out of sync with its transaction. The caller
// (applyAutoTagRulesToPosted, actions.ts) writes the returned values through
// editPostedMessage instead, which saves and re-pushes in one path.
//
// NOT hooked, deliberately: editMessage and editPostedMessage. Neither
// changes typeId, and editMessage is the very place a human sets
// category/tags by hand — seeding in the same call is a no-op at best and
// confusing at worst. (Known refinement, not built: editMessage CAN change
// manualFromAccount/manualToAccount, but those are tier 0, which rule
// matching excludes by Decision 4, so they cannot change what a rule sees.)
export function applyAutoTagRules(
  messageId: number,
  deps: { db: AppDb } = { db: defaultDb },
  opts: { ctx?: AutoTagContext; dryRun?: boolean; posted?: boolean } = {},
): AutoTagApplyResult {
  const { db } = deps;
  const { ctx, dryRun = false, posted = false } = opts;

  const msg = db.select().from(messages).where(eq(messages.id, messageId)).get();
  if (!msg || !msg.typeId) return NO_MATCH;

  // Status guard. The fireflyTransactionId half is load-bearing and not
  // redundant with the status list: at ingest an auto-approve row is
  // INSERTed as 'auto_approved' and posts afterwards, so status alone
  // cannot tell "about to post" from "already posted".
  if (posted) {
    if (!POSTED_STATUSES.includes(msg.status) || msg.fireflyTransactionId === null) return NO_MATCH;
  } else if (!SEEDABLE_STATUSES.includes(msg.status) || msg.fireflyTransactionId !== null) {
    return NO_MATCH;
  }

  const rules = ctx?.rules ?? db.select().from(autoTagRules).all();
  if (rules.length === 0) return NO_MATCH;

  const type = db.select().from(messageTypes).where(eq(messageTypes.id, msg.typeId)).get();
  if (!type) return NO_MATCH;

  const cardMappings = ctx
    ? (ctx.cardMappingsByBank.get(msg.bankSlug) ?? [])
    : db.select().from(cardAccounts).where(eq(cardAccounts.bankSlug, msg.bankSlug)).all();
  const overrides = ctx?.overrides ?? db.select().from(accountOverrides).all();

  // Owner Decision 4 — includeManual: false. Rules match the ingest-time
  // resolved name: card mappings, type defaults and account_overrides all
  // apply, the per-message manual redirect (tier 0) does not. A manual
  // redirect is a later human decision that does not exist yet when seeding
  // runs, so matching on it would let the UI write rules that can never
  // fire. toResolutionRow is shared with buildFireflyPayloadForMessage so
  // the two can only ever differ by this one flag.
  const { source: resolvedFrom, destination: resolvedTo } = resolveMessageAccounts(
    toResolutionRow(msg, type, { includeManual: false }),
    cardMappings,
    overrides,
  );

  const match = matchAutoTagRules({ typeId: msg.typeId, resolvedFrom, resolvedTo }, rules);
  if (match.matchedRuleIds.length === 0) return NO_MATCH;

  // Never-clobber, per field.
  //
  // category uses a whitespace-aware emptiness test, NOT `== null`: edit.ts
  // has no '' -> null normalization for category (unlike tags' empty-array
  // -> null coercion), so a human who cleared the field leaves '' behind,
  // and that must count as unset. See CategoryTagBadges' own note on the
  // same wart.
  const categoryEmpty = !msg.category?.trim();
  const tagsEmpty = parseTags(msg.tags).length === 0;

  const writeCategory = match.category !== null && categoryEmpty;
  const writeTags = match.tags.length > 0 && tagsEmpty;

  if (!writeCategory && !writeTags) {
    return {
      matched: true, matchedRuleIds: match.matchedRuleIds, categorySet: false, tagsSet: false, skippedAlreadySet: true,
      category: null, tags: [],
    };
  }

  if (!dryRun && !posted) {
    const now = Date.now();
    db.update(messages)
      .set({
        // Provenance timestamps are written in the SAME statement as the
        // value, never separately — a value with no matching timestamp
        // would be indistinguishable from a hand-typed one, which is the
        // whole reason these columns exist.
        ...(writeCategory ? { category: match.category, categoryAutoTaggedAt: now } : {}),
        ...(writeTags ? { tags: JSON.stringify(match.tags), tagsAutoTaggedAt: now } : {}),
      })
      .where(eq(messages.id, messageId))
      .run();
  }

  return {
    matched: true,
    matchedRuleIds: match.matchedRuleIds,
    categorySet: writeCategory,
    tagsSet: writeTags,
    skippedAlreadySet: false,
    category: writeCategory ? match.category : null,
    tags: writeTags ? match.tags : [],
  };
}
