import { eq, getTableColumns } from 'drizzle-orm';
import { db as defaultDb, type AppDb } from '../db/index.js';
import { messages, messageTypes, cardAccounts, accountOverrides, autoApproveRules, autoTagRules } from '../db/schema.js';
import { matchAutoTagRules } from './auto-tag.js';
import { resolveMessageAccounts, toResolutionRow, type ResolutionSourceMessage } from './resolve-accounts.js';
import { getBaseCurrency, loadCurrencyOverrides } from './fx.js';
import { normalizeExtractedCurrency } from './firefly.js';
import { isPositiveDecimal, decimalPlaces, toMinorUnits } from './splits.js';

// HDD-TODO #256 — "always approve this payee". A rule is anchored on an alias
// (account_overrides row); a pending_review message is auto-approved when the
// alias redirected its resolved To (payee) or From (payer), the rule is
// enabled, the currency is the base currency and the amount is within the cap.
// Posting itself is the existing autoPostMessage path with its own guards.

export type AutoApproveRuleRow = typeof autoApproveRules.$inferSelect;

export type AutoApproveMatch =
  | { rule: AutoApproveRuleRow; side: 'to' | 'from' }
  | { reason: string };

type MatchSourceMessage = ResolutionSourceMessage & {
  typeId: number | null;
  extractedAmount: string | null;
  extractedCurrency: string | null;
};

// True when amount ≤ cap, compared as integers in minor units at the larger
// of the two scales (no floats). Both must already be plain decimals.
function withinCap(amount: string, cap: string): boolean {
  const scale = Math.max(decimalPlaces(amount), decimalPlaces(cap));
  return toMinorUnits(amount, scale) <= toMinorUnits(cap, scale);
}

// The amount a rule's cap is checked against: a plain decimal in the base
// currency. Strict: a null/unrecognised currency is not provably the base one.
function baseAmount(
  msg: { extractedAmount: string | null; extractedCurrency: string | null },
  db: AppDb,
): { amount: string } | { reason: string } {
  const baseCurrency = getBaseCurrency(db);
  if (normalizeExtractedCurrency(msg.extractedCurrency, loadCurrencyOverrides(db)) !== baseCurrency) {
    return { reason: `currency is not ${baseCurrency}` };
  }
  const amount = msg.extractedAmount?.trim() ?? '';
  if (!isPositiveDecimal(amount)) return { reason: 'amount is not a plain decimal' };
  return { amount };
}

export function findAutoApproveRule(
  msg: MatchSourceMessage,
  db: AppDb = defaultDb,
): AutoApproveMatch {
  if (!msg.typeId) return { reason: 'no message type' };
  const rules = db.select().from(autoApproveRules).all();
  if (rules.length === 0) return { reason: 'no auto-approve rules' };
  const type = db.select().from(messageTypes).where(eq(messageTypes.id, msg.typeId)).get();
  if (!type) return { reason: 'message type not found' };

  // Same resolution the Firefly post uses (tier 0 included), so the alias
  // checked here is the one the transaction actually posts under.
  const { sourceAlias, destinationAlias } = resolveMessageAccounts(
    toResolutionRow(msg, type),
    db.select().from(cardAccounts).where(eq(cardAccounts.bankSlug, msg.bankSlug)).all(),
    db.select().from(accountOverrides).all(),
  );

  const candidates: { side: 'to' | 'from'; rule: AutoApproveRuleRow }[] = [];
  for (const [side, alias] of [['to', destinationAlias], ['from', sourceAlias]] as const) {
    const rule = alias ? rules.find((r) => r.accountOverrideId === alias.id) : undefined;
    if (rule) candidates.push({ side, rule });
  }
  if (candidates.length === 0) return { reason: 'no rule for the aliases on this message' };

  const checked = baseAmount(msg, db);
  if ('reason' in checked) return checked;
  const { amount } = checked;

  let reason = 'rule is disabled';
  for (const c of candidates) {
    if (!c.rule.enabled) continue;
    if (c.rule.maxAmount !== null && !withinCap(amount, c.rule.maxAmount)) {
      reason = `amount ${amount} is over the cap ${c.rule.maxAmount}`;
      continue;
    }
    return c;
  }
  return { reason };
}

// Flips a freshly classified pending_review row to auto_approved when a rule
// matches. Callers (ingest, triage classify) run applyAutoTagRules and then
// autoPostMessage afterwards, exactly as for template auto-approve. Returns
// whether the row was flipped.
export function applyAutoApproveRule(messageId: number, deps: { db: AppDb } = { db: defaultDb }): boolean {
  const { db } = deps;
  const msg = db.select().from(messages).where(eq(messages.id, messageId)).get();
  if (!msg || msg.status !== 'pending_review') return false;
  const match = findAutoApproveRule(msg, db);
  if (!('rule' in match)) return false;
  db.update(messages)
    .set({ status: 'auto_approved', autoApproveRuleId: match.rule.id })
    .where(eq(messages.id, messageId))
    .run();
  return true;
}

// #257 — pending_review rows this entry would approve right now (the entry
// itself, not another one on the row's other side). Only pending_review:
// post_failed, triage and bulk-staged rows are never offered.
// shortcut: runs the matcher per row (a few queries each), fine for a Review
// queue of hundreds; batch the lookups if the queue grows to thousands.
export function findWaitingForRule(ruleId: number, db: AppDb = defaultDb): number[] {
  return db.select().from(messages).where(eq(messages.status, 'pending_review')).all()
    .filter((m) => { const r = findAutoApproveRule(m, db); return 'rule' in r && r.rule.id === ruleId; })
    .map((m) => m.id);
}

// retryFailedPosts: a post_failed row a rule approved is re-posted only while
// that rule would still approve it (exists, enabled, base currency, within cap).
export function autoApproveRuleStillAllows(
  msg: { autoApproveRuleId: number | null; extractedAmount: string | null; extractedCurrency: string | null },
  db: AppDb = defaultDb,
): boolean {
  if (msg.autoApproveRuleId === null) return false;
  const rule = db.select().from(autoApproveRules).where(eq(autoApproveRules.id, msg.autoApproveRuleId)).get();
  if (!rule?.enabled) return false;
  const checked = baseAmount(msg, db);
  return 'amount' in checked && (rule.maxAmount === null || withinCap(checked.amount, rule.maxAmount));
}

// List-row trail fields (Review/History/GET /api/messages). Rules are loaded
// once per call, not per row. autoTagRule is the Auto Tag rule the matcher
// picks for the row's ingest-time names (what seeding saw), or null when none
// matches any more (rule edited/deleted since).
export interface TrailAutoApproveRule { id: number; maxAmount: string | null; alias: string; original: string }
export interface TrailAutoTagRule { fromAccount: string | null; toAccount: string | null; category: string | null; tags: string[] }

export function attachAutoApproveTrail<T extends {
  typeId: number | null;
  ingestResolvedFrom: string | null;
  ingestResolvedTo: string | null;
  autoApproveRuleId: number | null;
  categoryAutoTaggedAt: number | null;
  tagsAutoTaggedAt: number | null;
}>(
  rows: T[],
  db: AppDb = defaultDb,
): (T & { autoTagged: boolean; autoApproveRule: TrailAutoApproveRule | null; autoTagRule: TrailAutoTagRule | null })[] {
  const rules = new Map(selectRuleWithAlias(db).all().map((r) => [r.id, r]));
  const tagRules = db.select().from(autoTagRules).all();
  return rows.map((row) => {
    const rule = row.autoApproveRuleId !== null ? rules.get(row.autoApproveRuleId) : undefined;
    const autoTagged = row.categoryAutoTaggedAt !== null || row.tagsAutoTaggedAt !== null;
    const tagMatch = autoTagged
      ? matchAutoTagRules({ typeId: row.typeId, resolvedFrom: row.ingestResolvedFrom, resolvedTo: row.ingestResolvedTo }, tagRules)
      : null;
    // Real rules have unique criteria, so at most one matches; it names the route.
    const tagRule = tagMatch?.matchedRuleIds.length
      ? tagRules.find((r) => r.id === tagMatch.matchedRuleIds[0])!
      : null;
    return {
      ...row,
      autoTagged,
      autoApproveRule: rule
        ? { id: rule.id, maxAmount: rule.maxAmount, alias: rule.overrideAccountName, original: rule.originalAccountName }
        : null,
      autoTagRule: tagRule && tagMatch
        ? { fromAccount: tagRule.fromAccount, toAccount: tagRule.toAccount, category: tagMatch.category, tags: tagMatch.tags }
        : null,
    };
  });
}

// GET/POST/PUT /api/auto-approve-rules: a rule plus its alias's two names.
export function selectRuleWithAlias(db: AppDb = defaultDb) {
  return db.select({
    ...getTableColumns(autoApproveRules),
    originalAccountName: accountOverrides.originalAccountName,
    overrideAccountName: accountOverrides.overrideAccountName,
  })
    .from(autoApproveRules)
    .innerJoin(accountOverrides, eq(autoApproveRules.accountOverrideId, accountOverrides.id));
}
