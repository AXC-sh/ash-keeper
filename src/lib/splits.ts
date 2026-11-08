// HDD-TODO #200 — Firefly split transactions. One message posts as one
// Firefly transaction group holding N journals ("splits"). Stored raw in
// messages.splits as JSON SplitPart[] (same raw-text convention as
// messages.tags). Pure module with no imports — validation, money math,
// response parsing — so UI islands can import it too.

export interface SplitPart {
  // Decimal string. null on exactly the last part, which takes the
  // remainder (total − sum of the others) so parts always sum to the total.
  amount: string | null;
  // Free-text Firefly notes for this part ('' = none → falls back to the
  // message's customNote). The Firefly description is always the same
  // interpolated one an unsplit post uses — there is no per-part description.
  note: string;
  category: string | null;
  tags: string[];
  // Firefly transaction_journal_id. Server-managed: rewritten from the
  // Firefly response after every successful POST/PUT.
  journalId?: string;
}

// Thrown for any split that cannot be posted or saved — bad input at an API
// boundary (400) or a stored split that no longer fits the row's total at
// post time (recorded as post_failed/edit_failed, never posted).
export class SplitError extends Error {}

const DECIMAL_RE = /^\d+(\.\d+)?$/;

// Shape-validates an untrusted value (request body or stored JSON). Returns
// the cleaned parts (unknown keys dropped) or a plain-text reason. Does not
// fix anything up — bad input is rejected, not clamped.
export function parseSplitsInput(value: unknown): SplitPart[] | string {
  if (!Array.isArray(value)) return 'splits must be an array or null';
  if (value.length < 2) return 'splits needs at least 2 parts';
  const parts: SplitPart[] = [];
  for (let i = 0; i < value.length; i++) {
    const p = value[i] as Record<string, unknown> | null;
    const label = `splits[${i}]`;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return `${label} must be an object`;
    const isLast = i === value.length - 1;
    if (isLast) {
      if (p.amount !== null) return `${label}.amount must be null — the last part takes the remainder`;
    } else if (typeof p.amount !== 'string' || !isPositiveDecimal(p.amount)) {
      return `${label}.amount must be a positive decimal string (e.g. "3.500")`;
    }
    // Stale clients still sending the pre-rename field fail loudly.
    if ('description' in p) return `${label}.description is not accepted — use note`;
    if (typeof p.note !== 'string') return `${label}.note must be a string`;
    if (p.category !== null && typeof p.category !== 'string') return `${label}.category must be a string or null`;
    if (!Array.isArray(p.tags) || !p.tags.every((t) => typeof t === 'string')) {
      return `${label}.tags must be an array of strings`;
    }
    if (p.journalId != null && (typeof p.journalId !== 'string' || !/^\d+$/.test(p.journalId))) {
      return `${label}.journalId must be a numeric string`;
    }
    const part: SplitPart = {
      amount: p.amount as string | null,
      note: p.note,
      category: p.category as string | null,
      tags: p.tags as string[],
    };
    if (p.journalId != null) part.journalId = p.journalId as string;
    parts.push(part);
  }
  return parts;
}

// Parses messages.splits. A malformed stored value throws SplitError so the
// post fails loudly with a reason instead of an unhandled JSON error.
export function parseStoredSplits(raw: string | null | undefined): SplitPart[] | null {
  if (raw == null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new SplitError('Stored split value is not valid JSON');
  }
  const parsed = parseSplitsInput(value);
  if (typeof parsed === 'string') throw new SplitError(`Stored split value is malformed: ${parsed}`);
  return parsed;
}

export function stripJournalIds(parts: SplitPart[]): SplitPart[] {
  return parts.map(({ journalId: _drop, ...rest }) => rest);
}

// True for a plain decimal string ("3", "3.500") greater than zero. No
// signs, separators or exponents.
export function isPositiveDecimal(s: string): boolean {
  return DECIMAL_RE.test(s) && /[1-9]/.test(s);
}

// Normalizes a message_types.static_amount request value: null/blank -> null,
// a positive decimal -> the trimmed string, anything else -> undefined (reject).
export function parseStaticAmount(v: unknown): string | null | undefined {
  if (v == null) return null;
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  if (t === '') return null;
  return isPositiveDecimal(t) ? t : undefined;
}

export function decimalPlaces(s: string): number {
  const dot = s.indexOf('.');
  return dot < 0 ? 0 : s.length - dot - 1;
}

// "3.5" at scale 3 → 3500n. Input must already match a plain decimal.
export function toMinorUnits(s: string, scale: number): bigint {
  const [int, frac = ''] = s.split('.');
  return BigInt(int + frac.padEnd(scale, '0'));
}

// 3500n at scale 3 → "3.500".
export function formatMinorUnits(n: bigint, scale: number): string {
  if (scale === 0) return n.toString();
  const s = n.toString().padStart(scale + 1, '0');
  return `${s.slice(0, -scale)}.${s.slice(-scale)}`;
}

// The last part's amount: total − sum(nonLast), in integer minor units at
// the largest decimal count among all inputs (no floats), formatted at that
// same scale — "10" − "3.333" − "3.333" = "3.334", "20" − "3.5" = "16.5".
// Throws SplitError if any input isn't a plain decimal or the remainder is
// not > 0 (how a total edited down after splitting fails loudly at post time).
export function splitRemainder(total: string, nonLast: string[]): string {
  if (!DECIMAL_RE.test(total)) {
    throw new SplitError(`Cannot split: the transaction amount "${total}" is not a plain decimal`);
  }
  if (!nonLast.every(isPositiveDecimal)) throw new SplitError('Every part except the last needs a positive amount');
  const scale = Math.max(decimalPlaces(total), ...nonLast.map(decimalPlaces));
  const sum = nonLast.reduce((acc, a) => acc + toMinorUnits(a, scale), 0n);
  const remainder = toMinorUnits(total, scale) - sum;
  if (remainder <= 0n) {
    throw new SplitError(
      `Split parts add up to ${formatMinorUnits(sum, scale)}, which reaches or exceeds the transaction amount ${total} — the last part must be greater than zero`,
    );
  }
  return formatMinorUnits(remainder, scale);
}

// Per-part posted amounts: the fixed parts verbatim, then the remainder.
export function splitAmounts(parts: SplitPart[], total: string | null | undefined): string[] {
  const fixed = parts.slice(0, -1).map((p) => p.amount ?? '');
  return [...fixed, splitRemainder(total ?? '', fixed)];
}

// Journals in a Firefly transaction-group body (GET, POST or PUT
// /api/v1/transactions[/{id}]): data.attributes.transactions[]. Firefly
// sorts them date DESC, `order` ASC, id DESC (GroupCollector), NOT in
// request order. `order` is null when absent or not an integer. Returns
// null if the body doesn't have that shape at all.
export function readResponseJournals(
  body: string | null | undefined,
): { order: number | null; journalId: string }[] | null {
  if (!body) return null;
  let txs: unknown;
  try {
    txs = JSON.parse(body)?.data?.attributes?.transactions;
  } catch {
    return null;
  }
  if (!Array.isArray(txs)) return null;
  const out: { order: number | null; journalId: string }[] = [];
  for (const t of txs) {
    if (t?.transaction_journal_id == null) return null;
    const order = typeof t.order === 'number' && Number.isInteger(t.order) ? t.order : null;
    out.push({ order, journalId: String(t.transaction_journal_id) });
  }
  return out;
}

// After a successful POST/PUT: every part's journalId from the response,
// matched by `order` (= part index, set by buildTransactionPayload). Only
// when the orders are exactly the distinct set 0..N-1 for N parts —
// otherwise every id is dropped rather than risk a wrong one (the pre-PUT
// GET in actions.ts reassigns them on the next edit anyway).
export function withResponseJournalIds(parts: SplitPart[], responseBody: string | null | undefined): SplitPart[] {
  const clean = stripJournalIds(parts);
  const journals = readResponseJournals(responseBody);
  if (!journals || journals.length !== parts.length) return clean;
  const byOrder = new Map<number, string>();
  for (const j of journals) {
    if (j.order === null || j.order < 0 || j.order >= parts.length || byOrder.has(j.order)) return clean;
    byOrder.set(j.order, j.journalId);
  }
  return clean.map((p, i) => ({ ...p, journalId: byOrder.get(i) }));
}

// transaction_journal_id per split for a PUT, given the group's ACTUAL
// journal ids (from a GET, in `order`). A part keeps its journalId only if
// it is in the group and not claimed by an earlier part (covers duplicate
// and stale/foreign ids); parts still without one take the unused group
// journals in order; journals left over are the ones Firefly deletes.
// An unsplit row is passed as one part with no id.
export function assignJournalIds(
  parts: { journalId?: string }[],
  groupJournalIds: string[],
): (string | undefined)[] {
  const inGroup = new Set(groupJournalIds);
  const claimed = new Set<string>();
  const ids = parts.map((p) => {
    if (!p.journalId || !inGroup.has(p.journalId) || claimed.has(p.journalId)) return undefined;
    claimed.add(p.journalId);
    return p.journalId;
  });
  const free = groupJournalIds.filter((id) => !claimed.has(id));
  return ids.map((id) => id ?? free.shift());
}
