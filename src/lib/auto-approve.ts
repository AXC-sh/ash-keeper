import { eq } from 'drizzle-orm';
import { db as defaultDb, type AppDb } from '../db/index.js';
import { messages, messageTypes, cardAccounts, rules as rulesTable } from '../db/schema.js';
import { loadAliases, loadTagLines } from './rules.js';
import { matchAutoTagRules } from './auto-tag.js';
import { resolveMessageAccounts, toResolutionRow, type ResolutionSourceMessage, type AccountOverrideRow } from './resolve-accounts.js';
import { getBaseCurrency, loadCurrencyOverrides } from './fx.js';
import { normalizeExtractedCurrency } from './firefly.js';
import { isPositiveDecimal, decimalPlaces, toMinorUnits } from './splits.js';

// HDD-TODO #256, #278 — "always approve this payee", now on a Rule (rules
// row). A pending_review message is auto-approved when its resolved To
// (payee) or From (payer) — tier 0 and aliases included, the names it posts
// under — equals the Rule's name, the Rule's auto approve is on, the currency
// is the base currency and the amount is within the cap. #278 Q4 (owner)
// "Yes, any matching name" — a Rule with no SMS names approves
// too; no alias redirect is needed. Posting itself is the existing
// autoPostMessage path with its own guards.

export type AutoApproveRuleRow = typeof rulesTable.$inferSelect;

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

// #280: only Rules with approve on; most Rules are aliases or tag lines only.
type Preloaded = { rules: AutoApproveRuleRow[]; aliases: AccountOverrideRow[] };
const loadApproveRules = (db: AppDb) => db.select().from(rulesTable).where(eq(rulesTable.autoApprove, true)).all();

// preloaded: the same rules and aliases for many messages (findWaitingForRule).
export function findAutoApproveRule(
  msg: MatchSourceMessage,
  db: AppDb = defaultDb,
  preloaded?: Preloaded,
): AutoApproveMatch {
  if (!msg.typeId) return { reason: 'no message type' };
  const rules = preloaded?.rules ?? loadApproveRules(db);
  if (rules.length === 0) return { reason: 'no auto-approve rules' };
  const type = db.select().from(messageTypes).where(eq(messageTypes.id, msg.typeId)).get();
  if (!type) return { reason: 'message type not found' };

  // Same resolution the Firefly post uses (tier 0 included), so the name
  // checked here is the one the transaction actually posts under.
  const { source, destination } = resolveMessageAccounts(
    toResolutionRow(msg, type),
    db.select().from(cardAccounts).where(eq(cardAccounts.bankSlug, msg.bankSlug)).all(),
    preloaded?.aliases ?? loadAliases(db),
  );

  const candidates: { side: 'to' | 'from'; rule: AutoApproveRuleRow }[] = [];
  for (const [side, name] of [['to', destination], ['from', source]] as const) {
    const rule = name ? rules.find((r) => r.accountName === name.trim()) : undefined;
    if (rule) candidates.push({ side, rule });
  }
  if (candidates.length === 0) return { reason: 'no auto-approve Rule for the names on this message' };

  const checked = baseAmount(msg, db);
  if ('reason' in checked) return checked;
  const { amount } = checked;

  let reason = '';
  for (const c of candidates) {
    if (c.rule.autoApproveMaxAmount !== null && !withinCap(amount, c.rule.autoApproveMaxAmount)) {
      reason = `amount ${amount} is over the cap ${c.rule.autoApproveMaxAmount}`;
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
// Rules and aliases load once per call (#280).
// shortcut: still a few queries per row (type, card mappings, currency), fine
// for a Review queue of hundreds; batch those too if it grows to thousands.
export function findWaitingForRule(ruleId: number, db: AppDb = defaultDb): number[] {
  const preloaded = { rules: loadApproveRules(db), aliases: loadAliases(db) };
  if (!preloaded.rules.some((r) => r.id === ruleId)) return [];
  return db.select().from(messages).where(eq(messages.status, 'pending_review')).all()
    .filter((m) => { const r = findAutoApproveRule(m, db, preloaded); return 'rule' in r && r.rule.id === ruleId; })
    .map((m) => m.id);
}

// retryFailedPosts: a post_failed row a rule approved is re-posted only while
// that rule would still approve it (exists, enabled, base currency, within cap).
export function autoApproveRuleStillAllows(
  msg: { autoApproveRuleId: number | null; extractedAmount: string | null; extractedCurrency: string | null },
  db: AppDb = defaultDb,
): boolean {
  if (msg.autoApproveRuleId === null) return false;
  const rule = db.select().from(rulesTable).where(eq(rulesTable.id, msg.autoApproveRuleId)).get();
  if (!rule?.autoApprove) return false;
  const checked = baseAmount(msg, db);
  return 'amount' in checked && (rule.autoApproveMaxAmount === null || withinCap(checked.amount, rule.autoApproveMaxAmount));
}

// List-row trail fields (Review/History/GET /api/messages). Rules are loaded
// once per call, not per row. autoTagRule is the Auto Tag rule the matcher
// picks for the row's ingest-time names (what seeding saw), or null when none
// matches any more (rule edited/deleted since).
// alias: the Rule's name (#278 — a Rule can have many SMS names, or none).
export interface TrailAutoApproveRule { id: number; maxAmount: string | null; alias: string }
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
  const rules = new Map(db.select().from(rulesTable).all().map((r) => [r.id, r]));
  const tagRules = loadTagLines(db);
  return rows.map((row) => {
    const rule = row.autoApproveRuleId !== null ? rules.get(row.autoApproveRuleId) : undefined;
    const autoTagged = row.categoryAutoTaggedAt !== null || row.tagsAutoTaggedAt !== null;
    const tagMatch = autoTagged
      ? matchAutoTagRules({ typeId: row.typeId, resolvedFrom: row.ingestResolvedFrom, resolvedTo: row.ingestResolvedTo }, tagRules)
      : null;
    // An any-From line and a From-specific one can both match: the line the
    // category came from names the route (#280), else the lowest-id one.
    const tagRuleId = tagMatch?.categoryRuleId ?? tagMatch?.matchedRuleIds[0];
    const tagRule = tagRuleId !== undefined ? tagRules.find((r) => r.id === tagRuleId)! : null;
    return {
      ...row,
      autoTagged,
      autoApproveRule: rule
        ? { id: rule.id, maxAmount: rule.autoApproveMaxAmount, alias: rule.accountName }
        : null,
      autoTagRule: tagRule && tagMatch
        ? { fromAccount: tagRule.fromAccount, toAccount: tagRule.toAccount, category: tagMatch.category, tags: tagMatch.tags }
        : null,
    };
  });
}
