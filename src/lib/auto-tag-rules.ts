// Auto-tag rules — route-boundary validation/normalization for a Rule's tag
// lines (#278), shared by POST /api/rules, POST /api/rules/[id]/tag-lines and
// PUT /api/rules/[id]/tag-lines/[lineId]. Lives in src/lib (not beside the routes)
// following api-params.ts's precedent: a file under src/pages becomes a
// route, and a shared helper is not one.
//
// Normalizing here rather than at each call site matters for real data, not
// hygiene: the live DB already holds "🪙 Reconcilable " and "🪙 Reconcilable"
// as two distinct tag values, and a rule carrying the trailing-space variant
// would seed messages that never group with the others. This stops rules
// adding more; pre-existing dirty message rows are untouched.

export interface NormalizedRuleFields {
  messageTypeId: number;
  // null = any From (#278: "Each auto tag line can add 'only From X'").
  fromAccount: string | null;
  category: string | null;
  // Raw JSON text ready for the column, or null.
  tags: string | null;
}

export type RuleNormalizeResult<T> = { error: string } | T;

// Trim each tag, drop empties, dedupe preserving first-occurrence order,
// then [] -> null (the "empty is null" convention this table shares with
// messages.tags).
export function normalizeTags(value: unknown): { error: string } | { tags: string | null } {
  if (value === null || value === undefined) return { tags: null };
  if (!Array.isArray(value) || !value.every((t) => typeof t === 'string')) {
    return { error: 'tags must be an array of strings or null' };
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of value as string[]) {
    const tag = raw.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return { tags: out.length > 0 ? JSON.stringify(out) : null };
}

export function normalizeCategory(value: unknown): { error: string } | { category: string | null } {
  if (value === null || value === undefined) return { category: null };
  if (typeof value !== 'string') return { error: 'category must be a string or null' };
  const trimmed = value.trim();
  return { category: trimmed ? trimmed : null };
}

// A rule that sets neither is a rule that does nothing — rejected rather
// than stored as a no-op the user would have to debug later.
export const NOTHING_TO_SET_ERROR = 'A rule must set a category, tags, or both';

// Absent, null or blank = any From; otherwise the trimmed name.
function normalizeFrom(value: unknown): string | null | { error: string } {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return { error: 'fromAccount must be a string or null' };
  return value.trim() || null;
}

export function normalizeNewRule(body: Record<string, unknown>): RuleNormalizeResult<NormalizedRuleFields> {
  const messageTypeId = body.messageTypeId;
  if (typeof messageTypeId !== 'number' || !Number.isInteger(messageTypeId) || messageTypeId <= 0) {
    return { error: 'messageTypeId is required and must be an integer' };
  }

  const fromAccount = normalizeFrom(body.fromAccount);
  if (typeof fromAccount === 'object' && fromAccount !== null) return fromAccount;

  const category = normalizeCategory(body.category);
  if ('error' in category) return category;

  const tags = normalizeTags(body.tags);
  if ('error' in tags) return tags;

  if (category.category === null && tags.tags === null) return { error: NOTHING_TO_SET_ERROR };

  return { messageTypeId, fromAccount, category: category.category, tags: tags.tags };
}

// PUT is a partial update: only the keys actually present in the body are
// validated and applied. The caller merges the result over the existing row
// before re-checking the duplicate-criteria and nothing-to-set invariants,
// which must hold for the POST-update row, not just for the delta.
export function normalizeRuleUpdate(body: Record<string, unknown>): RuleNormalizeResult<Partial<NormalizedRuleFields>> {
  const out: Partial<NormalizedRuleFields> = {};

  if ('messageTypeId' in body) {
    const value = body.messageTypeId;
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      return { error: 'messageTypeId must be an integer' };
    }
    out.messageTypeId = value;
  }

  if ('fromAccount' in body) {
    const fromAccount = normalizeFrom(body.fromAccount);
    if (typeof fromAccount === 'object' && fromAccount !== null) return fromAccount;
    out.fromAccount = fromAccount;
  }

  if ('category' in body) {
    const category = normalizeCategory(body.category);
    if ('error' in category) return category;
    out.category = category.category;
  }

  if ('tags' in body) {
    const tags = normalizeTags(body.tags);
    if ('error' in tags) return tags;
    out.tags = tags.tags;
  }

  return out;
}
