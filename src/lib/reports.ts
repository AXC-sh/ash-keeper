// #273 — Reports: user-defined sums over transactions, computed on every view
// from Firefly (GET only) or from Ashkeeper's own rows. Owner's rules:
// - A filter is { type, tag, category, from, to }; null = any. It is matched
//   per split line: a tag counts only on the split that carries it.
// - settlement: owed = sum(owed filter) - sum(pays filter), a running balance;
//   the latest pays-it-off line is the boundary for "since" (compared as instants).
// - totals: sum and count of one filter over a date range, optionally grouped.
// - A line in another currency counts by its converted amount (Firefly's
//   foreign amount, Ashkeeper's base amount) when that is in the report's
//   currency; otherwise it stays out of the totals and is listed separately.
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import type { AppDb } from '../db/index.js';
import { messages, settings, REPORT_KINDS, REPORT_SOURCES, REPORT_RANGES, REPORT_GROUPS, type reports } from '../db/schema.js';
import { listAllPages, getTransactionGroup, FireflyConnectionError, FireflyPostError, type FireflyTransactionPayload } from './firefly.js';
import { getBaseCurrency } from './fx.js';

export const TX_TYPES = ['withdrawal', 'deposit', 'transfer'] as const;
export interface ReportFilter {
  type: (typeof TX_TYPES)[number] | null;
  tag: string | null;
  category: string | null;
  from: string | null;
  to: string | null;
}
const FILTER_KEYS = ['tag', 'category', 'from', 'to'] as const;

export interface Split {
  id: string;
  type: string;
  date: string; // ISO with offset
  amount: string; // positive
  currency: string;
  foreignAmount: string | null;
  foreignCurrency: string | null;
  tags: string[];
  category: string | null;
  source: string;
  destination: string;
}

export interface Item { id: string; date: string; name: string; category: string | null; amount: string }
export interface OtherCurrency { currency: string; amount: string; count: number }

export interface SettlementResult {
  kind: 'settlement';
  currency: string;
  owed: string;
  sinceTotal: string;
  sinceCount: number;
  carriedOver: string;
  lastSettlement: { date: string; amount: string } | null;
  // Owed lines since the last settlement (all of them when there is none), newest first.
  items: Item[];
  otherCurrencies: OtherCurrency[];
}

export interface TotalsResult {
  kind: 'totals';
  currency: string;
  start: string;
  end: string;
  total: string;
  count: number;
  groupBy: (typeof REPORT_GROUPS)[number];
  groups: { key: string; total: string; count: number }[];
  items: Item[]; // newest first
  otherCurrencies: OtherCurrency[];
}

export type ReportResult = (SettlementResult | TotalsResult) & {
  source: (typeof REPORT_SOURCES)[number];
  // Ashkeeper source: waiting rows whose payload could not be built, and posted
  // rows Firefly no longer has. Neither is counted.
  unread: number;
  missing: number;
};

// ISO 4217 minor units (JOD 3, USD 2), from the platform.
export function currencyDecimals(code: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

export function formatMinor(n: number, decimals: number): string {
  const abs = Math.abs(n).toString().padStart(decimals + 1, '0');
  const body = decimals ? `${abs.slice(0, -decimals)}.${abs.slice(-decimals)}` : abs;
  return n < 0 ? `-${body}` : body;
}

export function matches(s: Split, f: ReportFilter): boolean {
  return (!f.type || s.type === f.type)
    && (!f.tag || s.tags.includes(f.tag))
    && (!f.category || s.category === f.category)
    && (!f.from || s.source === f.from)
    && (!f.to || s.destination === f.to);
}

// The split's amount in `currency`, as a decimal string, or null.
function amountIn(s: Split, currency: string): string | null {
  if (s.currency === currency) return s.amount;
  if (s.foreignCurrency === currency && s.foreignAmount) return s.foreignAmount;
  return null;
}

const time = (s: { date: string }) => Date.parse(s.date);
const counterparty = (s: Split) => (s.type === 'deposit' ? s.source : s.destination);

interface Line { s: Split; sign: 1 | -1; minor: number } // minor: unsigned, in the report currency

// Lines in `currency`, plus everything else summed (signed) by its own currency.
function inCurrency(list: { s: Split; sign: 1 | -1 }[], currency: string) {
  const decimals = currencyDecimals(currency);
  const mine: Line[] = [];
  const others = new Map<string, { minor: number; count: number }>();
  for (const { s, sign } of list) {
    const a = amountIn(s, currency);
    if (a !== null) {
      mine.push({ s, sign, minor: Math.round(Number(a) * 10 ** decimals) });
    } else {
      const o = others.get(s.currency) ?? { minor: 0, count: 0 };
      o.minor += sign * Math.round(Number(s.amount) * 10 ** currencyDecimals(s.currency));
      o.count++;
      others.set(s.currency, o);
    }
  }
  const otherCurrencies = [...others].map(([c, o]) => ({ currency: c, amount: formatMinor(o.minor, currencyDecimals(c)), count: o.count }));
  return { decimals, mine, otherCurrencies };
}

const sum = (lines: Line[]) => lines.reduce((n, x) => n + x.sign * x.minor, 0);
const item = (x: Line, decimals: number): Item => ({
  id: x.s.id, date: x.s.date, name: counterparty(x.s), category: x.s.category, amount: formatMinor(x.minor, decimals),
});
const newestFirst = (a: Line, b: Line) => time(b.s) - time(a.s);

export function computeSettlement(owedSplits: Split[], paysSplits: Split[], currency: string): SettlementResult {
  // A line matching both filters is a payment: counting it both ways would
  // net it to zero while it still moved the boundary.
  const paysIds = new Set(paysSplits.map((s) => s.id));
  owedSplits = owedSplits.filter((s) => !paysIds.has(s.id));
  const { decimals, mine, otherCurrencies } = inCurrency(
    [...owedSplits.map((s) => ({ s, sign: 1 as const })), ...paysSplits.map((s) => ({ s, sign: -1 as const }))],
    currency,
  );
  const fmt = (n: number) => formatMinor(n, decimals);
  const owedLines = mine.filter((x) => x.sign === 1);
  const last = mine.filter((x) => x.sign === -1).reduce<Line | null>((a, x) => (!a || time(x.s) > time(a.s) ? x : a), null);
  // Strictly after: a payment covers everything up to and including its own instant.
  const since = last ? owedLines.filter((x) => time(x.s) > time(last.s)) : owedLines;
  const owed = sum(mine);
  const sinceTotal = sum(since);
  return {
    kind: 'settlement',
    currency,
    owed: fmt(owed),
    sinceTotal: fmt(sinceTotal),
    sinceCount: since.length,
    carriedOver: fmt(owed - sinceTotal),
    lastSettlement: last ? { date: last.s.date, amount: fmt(last.minor) } : null,
    items: [...since].sort(newestFirst).map((x) => item(x, decimals)),
    otherCurrencies,
  };
}

// `splits` already match the filter; start/end are inclusive YYYY-MM-DD,
// compared with each line's own calendar date.
export function computeTotals(
  splits: Split[], currency: string, start: string, end: string, groupBy: TotalsResult['groupBy'],
): TotalsResult {
  const inRange = splits.filter((s) => s.date.slice(0, 10) >= start && s.date.slice(0, 10) <= end);
  const { decimals, mine, otherCurrencies } = inCurrency(inRange.map((s) => ({ s, sign: 1 as const })), currency);
  const fmt = (n: number) => formatMinor(n, decimals);
  const groups = new Map<string, Line[]>();
  if (groupBy !== 'none') {
    for (const x of mine) {
      const key = groupBy === 'month' ? x.s.date.slice(0, 7) : (x.s.category ?? '');
      groups.set(key, [...(groups.get(key) ?? []), x]);
    }
  }
  return {
    kind: 'totals',
    currency,
    start,
    end,
    total: fmt(sum(mine)),
    count: mine.length,
    groupBy,
    groups: [...groups]
      .map(([key, lines]) => ({ key, total: fmt(sum(lines)), count: lines.length }))
      .sort((a, b) => (groupBy === 'month' ? b.key.localeCompare(a.key) : a.key.localeCompare(b.key))),
    items: [...mine].sort(newestFirst).map((x) => item(x, decimals)),
    otherCurrencies,
  };
}

// ---------- Firefly source (GET only) ----------

interface FireflyGroup {
  id: string;
  attributes: {
    transactions: Array<{
      transaction_journal_id: string; type: string; date: string; amount: string; currency_code: string;
      foreign_amount: string | null; foreign_currency_code: string | null; primary_currency_code?: string | null;
      tags: string[] | null; category_name: string | null; source_name: string | null; destination_name: string | null;
    }>;
  };
}

const quote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const shiftDay = (ymd: string, days: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

// Firefly search query for a filter (operator names from Firefly's config/search.php).
// Dates are widened by two days each side: the exact range is applied
// locally on each line's own date, so Firefly's own date edges never matter.
export function searchQuery(f: ReportFilter, range?: { start: string; end: string }): string {
  const parts: string[] = [];
  if (f.type) parts.push(`transaction_type:${f.type}`);
  if (f.tag) parts.push(`tag_is:${quote(f.tag)}`);
  if (f.category) parts.push(`category_is:${quote(f.category)}`);
  if (f.from) parts.push(`source_account_is:${quote(f.from)}`);
  if (f.to) parts.push(`destination_account_is:${quote(f.to)}`);
  if (range) parts.push(`date_after:${shiftDay(range.start, -2)}`, `date_before:${shiftDay(range.end, 2)}`);
  return parts.join(' ');
}

function groupSplits(groups: FireflyGroup[]) {
  let primary: string | null = null;
  const splits: Split[] = [];
  for (const g of groups) {
    for (const t of g.attributes.transactions) {
      primary ??= t.primary_currency_code ?? null;
      splits.push({
        id: t.transaction_journal_id, type: t.type, date: t.date, amount: t.amount, currency: t.currency_code,
        foreignAmount: t.foreign_amount, foreignCurrency: t.foreign_currency_code, tags: t.tags ?? [],
        category: t.category_name, source: t.source_name ?? '', destination: t.destination_name ?? '',
      });
    }
  }
  return { splits, primary };
}

async function fireflySplits(url: string, token: string, f: ReportFilter, range?: { start: string; end: string }) {
  const { splits, primary } = groupSplits(
    await listAllPages<FireflyGroup>(url, token, `/api/v1/search/transactions?query=${encodeURIComponent(searchQuery(f, range))}`, 'search'),
  );
  return { splits: splits.filter((s) => matches(s, f)), primary };
}

// ---------- Ashkeeper source ----------

// edit_failed: posted, only its last edit failed; the transaction is still live in Firefly.
const POSTED = ['approved', 'auto_approved', 'edit_failed'] as const;
const WAITING = ['pending_review', 'post_failed'] as const;

function payloadSplits(id: number, payload: FireflyTransactionPayload, base: string): Split[] {
  return payload.transactions.map((t, i) => ({
    id: `a${id}-${i}`, type: t.type, date: t.date, amount: t.amount,
    // No currency_code = the account's own currency, which Ashkeeper posts in its base currency.
    currency: t.currency_code ?? base, foreignAmount: t.foreign_amount ?? null, foreignCurrency: t.foreign_currency_code ?? null,
    tags: t.tags ?? [], category: t.category_name || null, source: t.source_name ?? '', destination: t.destination_name ?? '',
  }));
}

// The calendar date a posted row was sent with (else its SMS date).
function postedDay(payload: string | null, smsTs: string): string {
  try {
    const d = JSON.parse(payload ?? '').transactions[0].date;
    if (typeof d === 'string') return d.slice(0, 10);
  } catch { /* fall back to the SMS date */ }
  return smsTs.slice(0, 10);
}

// Owner's call: posted rows are read as they are in Firefly NOW (tags,
// category, amounts, dates, accounts all current), so both sources agree on
// them. One paginated list of every Firefly transaction between the earliest
// and latest posted row (two days of slack each side), then a GET by id for
// any group the list missed (its date moved further in Firefly). A group
// Firefly no longer has is `missing`. Waiting rows: as they would post now.
async function ashkeeperSplits(db: AppDb, url: string, token: string, includeWaiting: boolean) {
  const rows = db.select({ id: messages.id, fireflyId: messages.fireflyTransactionId, payload: messages.fireflyRequestPayload, smsTs: messages.smsTs })
    .from(messages).where(and(inArray(messages.status, [...POSTED]), isNotNull(messages.fireflyTransactionId))).all();
  const groups = new Map<string, FireflyGroup>();
  if (rows.length) {
    const days = rows.map((r) => postedDay(r.payload, r.smsTs)).sort();
    const listed = await listAllPages<FireflyGroup>(url, token, `/api/v1/transactions?start=${shiftDay(days[0], -2)}&end=${shiftDay(days.at(-1)!, 2)}`, 'transaction list');
    for (const g of listed) groups.set(g.id, g);
  }
  let missing = 0;
  const posted: FireflyGroup[] = [];
  for (const r of rows) {
    let g = groups.get(r.fireflyId!);
    if (!g) {
      try {
        g = (JSON.parse(await getTransactionGroup(url, token, r.fireflyId!)) as { data: FireflyGroup }).data;
      } catch (err) {
        if (err instanceof FireflyPostError && err.status === 404) { missing++; continue; }
        throw err;
      }
    }
    posted.push(g);
  }
  const { splits, primary } = groupSplits(posted);

  let unread = 0;
  const base = getBaseCurrency(db);
  if (includeWaiting) {
    const { waitingRowPayload, FireflyNotConfiguredError } = await import('./actions.js');
    for (const m of db.select().from(messages).where(inArray(messages.status, [...WAITING])).all()) {
      try {
        splits.push(...payloadSplits(m.id, await waitingRowPayload(m, db), base));
      } catch (err) {
        // Firefly down or not set up is the report's error, not one unreadable row.
        if (err instanceof FireflyConnectionError || err instanceof FireflyPostError) throw err;
        if (err instanceof FireflyNotConfiguredError) throw new FireflyNotConfigured();
        unread++;
      }
    }
  }
  return { splits, currency: primary ?? base, unread, missing };
}

// ---------- Running a report ----------

export type ReportRow = typeof reports.$inferSelect;

export class FireflyNotConfigured extends Error {
  constructor() { super('Firefly is not configured'); }
}

export async function runReport(
  db: AppDb,
  report: ReportRow,
  opts: { source: ReportResult['source']; start: string; end: string; groupBy: TotalsResult['groupBy'] },
): Promise<ReportResult> {
  const owedF = parseFilter(report.owedFilter);
  const paysF = parseFilter(report.paysFilter);
  const totalsF = parseFilter(report.filter);
  const { start, end, groupBy } = opts;

  // Both sources read Firefly (the Ashkeeper source refreshes its posted rows from it).
  const cfg = db.select({ url: settings.fireflyUrl, token: settings.fireflyToken }).from(settings).where(eq(settings.id, 1)).get();
  if (!cfg?.url || !cfg.token) throw new FireflyNotConfigured();
  const { url, token } = cfg;

  if (opts.source === 'ashkeeper') {
    const { splits, currency, unread, missing } = await ashkeeperSplits(db, url, token, report.includeWaiting);
    const result = report.kind === 'settlement'
      ? computeSettlement(splits.filter((s) => matches(s, owedF)), splits.filter((s) => matches(s, paysF)), currency)
      : computeTotals(splits.filter((s) => matches(s, totalsF)), currency, start, end, groupBy);
    return { ...result, source: 'ashkeeper', unread, missing };
  }

  if (report.kind === 'settlement') {
    const [owed, pays] = await Promise.all([fireflySplits(url, token, owedF), fireflySplits(url, token, paysF)]);
    const currency = owed.primary ?? pays.primary ?? getBaseCurrency(db);
    return { ...computeSettlement(owed.splits, pays.splits, currency), source: 'firefly', unread: 0, missing: 0 };
  }
  const t = await fireflySplits(url, token, totalsF, { start, end });
  return { ...computeTotals(t.splits, t.primary ?? getBaseCurrency(db), start, end, groupBy), source: 'firefly', unread: 0, missing: 0 };
}

// ---------- Stored shape and validation ----------

export function parseFilter(raw: string | null): ReportFilter {
  const v = raw ? (JSON.parse(raw) as Partial<ReportFilter>) : {};
  return { type: v.type ?? null, tag: v.tag ?? null, category: v.category ?? null, from: v.from ?? null, to: v.to ?? null };
}

export function toApi(row: ReportRow) {
  return {
    ...row,
    owedFilter: row.owedFilter ? parseFilter(row.owedFilter) : null,
    paysFilter: row.paysFilter ? parseFilter(row.paysFilter) : null,
    filter: row.filter ? parseFilter(row.filter) : null,
  };
}

function readFilter(v: unknown, label: string): ReportFilter | string {
  if (typeof v !== 'object' || v === null) return `${label} is required`;
  const o = v as Record<string, unknown>;
  const type = o.type == null || o.type === '' ? null : o.type;
  if (type !== null && !(TX_TYPES as readonly unknown[]).includes(type)) return `${label}: type must be withdrawal, deposit or transfer`;
  const out: ReportFilter = { type: type as ReportFilter['type'], tag: null, category: null, from: null, to: null };
  for (const k of FILTER_KEYS) {
    if (o[k] != null && typeof o[k] !== 'string') return `${label}: ${k} must be text`;
    out[k] = typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string).trim() : null;
  }
  return out;
}
// A type alone still matches every withdrawal (or deposit) ever made.
const namesNothing = (f: ReportFilter) => FILTER_KEYS.every((k) => !f[k]);

type ReportFields = Omit<ReportRow, 'id' | 'createdAt' | 'updatedAt'>;

// POST/PUT body: the whole report. Text errors for a 400.
export async function readReportBody(request: Request): Promise<ReportFields | Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }
  if (typeof body !== 'object' || body === null) return new Response('Body must be an object', { status: 400 });
  const b = body as Record<string, unknown>;
  const bad = (msg: string) => new Response(msg, { status: 400 });
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name) return bad('Name is required');
  const pick = <T extends readonly string[]>(v: unknown, list: T, dflt: T[number] | null, label: string): T[number] | Response => {
    if (v == null && dflt !== null) return dflt;
    return (list as readonly unknown[]).includes(v) ? (v as T[number]) : bad(`${label} must be one of: ${list.join(', ')}`);
  };
  const kind = pick(b.kind, REPORT_KINDS, null, 'Kind');
  if (kind instanceof Response) return kind;
  const source = pick(b.source, REPORT_SOURCES, 'firefly', 'Source');
  if (source instanceof Response) return source;
  const defaultRange = pick(b.defaultRange, REPORT_RANGES, 'this_month', 'Date range');
  if (defaultRange instanceof Response) return defaultRange;
  const groupBy = pick(b.groupBy, REPORT_GROUPS, 'none', 'Group by');
  if (groupBy instanceof Response) return groupBy;
  if (b.includeWaiting != null && typeof b.includeWaiting !== 'boolean') return bad('Include waiting rows must be true or false');

  const fields: ReportFields = {
    name, kind, source, defaultRange, groupBy, includeWaiting: b.includeWaiting === true,
    owedFilter: null, paysFilter: null, filter: null,
  };
  if (kind === 'settlement') {
    const owed = readFilter(b.owedFilter, 'Adds to what is owed');
    if (typeof owed === 'string') return bad(owed);
    const pays = readFilter(b.paysFilter, 'Pays it off');
    if (typeof pays === 'string') return bad(pays);
    if (namesNothing(owed) || namesNothing(pays)) return bad('Each filter needs a tag, a category or an account');
    fields.owedFilter = JSON.stringify(owed);
    fields.paysFilter = JSON.stringify(pays);
  } else {
    const f = readFilter(b.filter ?? {}, 'Filter');
    if (typeof f === 'string') return bad(f);
    fields.filter = JSON.stringify(f);
  }
  return fields;
}
