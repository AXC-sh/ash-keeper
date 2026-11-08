// HDD-TODO #200 — UI-only split helpers (draft <-> wire mapping, user-facing
// reasons). Money math and the SplitPart contract live in src/lib/splits.ts
// (no imports, shared with the server) — nothing here re-implements them.
import { isPositiveDecimal, decimalPlaces, toMinorUnits, formatMinorUnits, splitRemainder, parseStoredSplits, SplitError, type SplitPart } from '../lib/splits.js';

export { isPositiveDecimal };
export type { SplitPart };

/** Editor-side part: strings only ('' = empty). amount is ignored on the last part. */
export interface DraftSplitPart {
  amount: string;
  note: string;
  category: string;
  tags: string[];
  journalId?: string;
}

export interface SplitCheck {
  ok: boolean;
  /** Formatted remainder for the last part, or null when it can't be computed. */
  rest: string | null;
  /** Human-readable reason Save is blocked; null when ok. */
  error: string | null;
}

/**
 * total: the transaction total as typed. nonLast: every part's amount except
 * the last. Trims first (splitRemainder does not), then maps splitRemainder's
 * SplitError onto the short reasons the dialog shows.
 */
export function checkSplit(total: string, nonLast: string[]): SplitCheck {
  const t = total.trim();
  const amounts = nonLast.map((a) => a.trim());
  if (!isPositiveDecimal(t)) return { ok: false, rest: null, error: 'Enter a valid total amount first.' };
  if (!amounts.every(isPositiveDecimal)) {
    return { ok: false, rest: null, error: 'Every part except the last needs a positive amount.' };
  }
  try {
    return { ok: true, rest: splitRemainder(t, amounts), error: null };
  } catch (e) {
    if (!(e instanceof SplitError)) throw e;
    return { ok: false, rest: null, error: 'The parts add up to the total or more; the last part must stay above zero.' };
  }
}

export function checkDraftSplit(total: string, parts: DraftSplitPart[]): SplitCheck {
  return checkSplit(total, parts.slice(0, -1).map((p) => p.amount));
}

/** Wire shape for the save body: last part's amount null, strings trimmed, empty category -> null. */
export function splitsPayload(parts: DraftSplitPart[]): SplitPart[] {
  return parts.map((p, i) => ({
    amount: i === parts.length - 1 ? null : p.amount.trim(),
    note: p.note.trim(),
    category: p.category.trim() || null,
    tags: p.tags,
    ...(p.journalId ? { journalId: p.journalId } : {}),
  }));
}

/**
 * Parses messages.splits (raw JSON) for display. parseStoredSplits throws on a
 * malformed stored value; one bad row must not blank the table render, so that
 * reads as "not split".
 */
export function draftSplitsFromJson(raw: string | null | undefined): DraftSplitPart[] | null {
  let parts: SplitPart[] | null;
  try { parts = parseStoredSplits(raw); } catch { return null; }
  if (!parts) return null;
  return parts.map((p) => ({
    amount: p.amount ?? '',
    note: p.note,
    category: p.category ?? '',
    tags: p.tags,
    ...(p.journalId ? { journalId: p.journalId } : {}),
  }));
}

/** "+ Add part": the new empty fixed part goes BEFORE the last, so the remainder part keeps its identity and stays last. */
export function addPart(parts: DraftSplitPart[]): DraftSplitPart[] {
  return [...parts.slice(0, -1), { amount: '', note: '', category: '', tags: [] }, parts[parts.length - 1]];
}

/**
 * "50:50": half of the total, floored in minor units at the total's own
 * decimal places, so the remainder part takes any odd minor unit and no part
 * ever gains a decimal place (20.001 -> 10.000 + 10.001; 25 -> 12 + 13).
 * Null when the total isn't a positive decimal or is too small to halve to a
 * positive amount (0.001 floors to 0).
 */
export function halfOfTotal(total: string): string | null {
  const t = total.trim();
  if (!isPositiveDecimal(t)) return null;
  const scale = decimalPlaces(t);
  const half = toMinorUnits(t, scale) / 2n;
  return half > 0n ? formatMinorUnits(half, scale) : null;
}

/**
 * Split clicked: both parts start from the dialog's live category/tags (what
 * the user currently sees), each with its own tags array. Amount and note
 * stay empty — part 2 is the remainder. "+ Add part" still adds an empty part.
 */
export function seedSplit(category: string, tags: string[]): DraftSplitPart[] {
  return [
    { amount: '', note: '', category, tags: [...tags] },
    { amount: '', note: '', category, tags: [...tags] },
  ];
}
