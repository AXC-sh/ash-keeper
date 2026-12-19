import { splitAmounts, SplitError, type SplitPart } from './splits.js';

export interface FireflyTransactionPayload {
  // HDD-TODO #200 — required by Firefly whenever transactions.length > 1
  // (GroupValidation::validateGroupDescription); set only for a split.
  group_title?: string;
  transactions: FireflyTransaction[];
  // Top-level, not per-split — Firefly always computes a content hash over
  // the transaction it's about to store; this tells it to reject (422) the
  // POST instead of creating a second transaction when that hash already
  // exists. Omitted (not `false`) when the type doesn't opt in, matching
  // Firefly's own default.
  error_if_duplicate_hash?: boolean;
}

export interface FireflyTransaction {
  type: 'withdrawal' | 'deposit' | 'transfer';
  date: string;
  amount: string;
  description: string;
  notes?: string;
  source_name?: string;
  // #262 — set only when the side's Firefly account id is known (picked by
  // hand, an alias target, or a name Firefly has as one of yours AND an
  // expense/revenue). Firefly's TransactionSplitStore/Update documents both
  // keys as strings; JournalServiceTrait::getAccount and AccountValidator::
  // findExistingAccount look the id up first and fall back to the name,
  // which is why the name is still sent beside it.
  source_id?: string;
  destination_name?: string;
  destination_id?: string;
  currency_code?: string;
  foreign_amount?: string;
  foreign_currency_code?: string;
  external_id?: string;
  // HDD-TODO #160 — Firefly auto-creates a category/tag by name if it
  // doesn't already exist (same auto-create precedent as an unmatched
  // source_name/destination_name).
  category_name?: string;
  tags?: string[];
  // HDD-TODO #200 — split-only. `order` = part index (Firefly's response
  // sorts journals by it, see splits.ts readResponseJournals);
  // transaction_journal_id only on a PUT, naming the journal a part updates.
  order?: number;
  transaction_journal_id?: string;
}

export interface MessageForPost {
  id: number;
  smsTs: string;
  smsBody: string;
  extractedAmount: string | null;
  extractedCurrency: string | null;
  computedBaseAmount: string | null;
  extractedFromAccount?: string | null;
  extractedCard?: string | null;
  extractedDate?: string | null;
  extractedTime?: string | null;
  extractedAvailableBalance?: string | null;
  extractedToAccount?: string | null;
  // Free-text, posted verbatim to Firefly's notes field — never run through
  // interpolateDescription (not a template).
  customNote?: string | null;
  // HDD-TODO #160 — plain string, posted as Firefly's category_name.
  category?: string | null;
  // HDD-TODO #160 — the real array (already JSON-parsed by the caller from
  // messages.tags' raw-text storage — see that column's schema.ts comment).
  tags?: string[] | null;
  // HDD-TODO #200 — parsed messages.splits. While set, category/tags above
  // are ignored: each part carries its own.
  splits?: SplitPart[] | null;
}

export interface TypeForPost {
  name: string;
  direction: 'withdrawal' | 'deposit' | 'transfer';
  descriptionTemplate?: string | null;
  // Item 9.11 — Firefly's own external_id, set to the Ashkeeper message
  // id. Purely a stored reference on Firefly's side, not a dedup key.
  useExternalId?: boolean;
  // Firefly's error_if_duplicate_hash — see FireflyTransactionPayload.
  errorIfDuplicateHash?: boolean;
}

// Item 8 (new findings) — {amount}/{currency}/{from_account}/{to_account}/
// {card}/{date}/{time}/{available_balance} placeholders, matching the same
// field vocabulary the type-builder tagger already uses (FIELD_NAMES in
// TypeBuilder.tsx), plus {sms} for the full raw SMS body (not a tagged
// field — always available once a message matched a type at all). A
// placeholder with no extracted value for this message resolves to ''
// rather than being left literal — a raw "{to_account}" landing in a
// posted Firefly description would look broken, and the caller only
// reaches this path for messages that already matched a type, so most
// placeholders normally do resolve.
//
// {merchant} is kept as a permanent alias for {to_account} (HDD-TODO #36) — existing stored description_template rows may still
// contain the literal old placeholder name, and rewriting stored
// templates is out of scope. This is a genuine template-placeholder
// alias, not a temporary shim; {account} has no equivalent alias since
// the old single `account` field split into two (from_account/to_account)
// with no single unambiguous replacement value.
function interpolateDescription(template: string, fields: Record<string, string | null | undefined>): string {
  const resolved = template.replace(/\{(\w+)\}/g, (_match, key: string) => fields[key] ?? '');
  return resolved.replace(/\s+/g, ' ').trim();
}

const MONTH_ABBR: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

// Levantine Arabic month names → 2-digit month (HDD-TODO #95) — Example Bank
// Jordan SMS templates spell dates out this way, e.g. "25-تموز-2031".
// regex-builder.ts's inferDatePattern keeps its own copy of the name list
// (it only needs the names for a regex alternation, not the name→number
// mapping) — same non-sharing precedent as MONTH_ABBR above, these two
// files don't otherwise import from each other. Four names are two words
// (تشرين الأول / تشرين الثاني / كانون الأول / كانون الثاني) — the literal
// space inside them is part of the name, not the day/month/year separator.
const ARABIC_MONTH_NUM: Record<string, string> = {
  'كانون الثاني': '01', 'شباط': '02', 'آذار': '03', 'نيسان': '04',
  'أيار': '05', 'حزيران': '06', 'تموز': '07', 'آب': '08', 'أيلول': '09',
  'تشرين الأول': '10', 'تشرين الثاني': '11', 'كانون الأول': '12',
};

// Built once at module load, not per call — the alternation only depends
// on the fixed name list above.
const ARABIC_DATE_RE = new RegExp(`^(\\d{2})-(${Object.keys(ARABIC_MONTH_NUM).join('|')})-(\\d{4})$`);

// Converts a tagged/fallback-filled extractedDate into Firefly's expected
// YYYY-MM-DD, or returns null if the format isn't one classify()/the
// type-builder can actually produce (regex-builder.ts's inferDatePattern
// recognizes the same set) — the caller falls back to smsTs in that case
// rather than sending Firefly a string it can't parse.
export function normalizeExtractedDate(text: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;

  let m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text); // dd/mm/yyyy
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;

  m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(text); // dd-mm-yyyy
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;

  m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text); // dd.mm.yyyy
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;

  m = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(text); // dd-Mon-yyyy
  if (m) {
    const month = MONTH_ABBR[m[2].toLowerCase()];
    if (month) return `${m[3]}-${month}-${m[1]}`;
  }

  m = ARABIC_DATE_RE.exec(text); // dd-<Arabic month name>-yyyy
  if (m) {
    const month = ARABIC_MONTH_NUM[m[2]];
    if (month) return `${m[3]}-${month}-${m[1]}`;
  }

  return null;
}

// Normalizes a captured/derived currency value to an ISO 4217 code before
// it's used in a Firefly payload's currency_code/foreign_currency_code.
// Mirrors normalizeExtractedDate's shape: normalize at payload-build time,
// not by mutating classify.ts's stored raw extracted value. Already-ISO
// 3-letter codes pass through unchanged (uppercased) — most banks already
// state one and this must not regress that. `overrides` is the
// user-editable currency_overrides registry (rawText → isoCode), replacing
// the old hardcoded ARABIC_CURRENCY map (HDD-TODO #94) — callers with DB
// access (actions.ts) fetch and pass the real map; the default `{}` is a
// legitimate "no overrides known" state for a caller with no DB access
// (e.g. a pure unit test), not a behavior regression. An unrecognized
// non-ISO string (not a 3-letter code, not in the overrides map) returns
// null rather than passing the raw text through — Firefly's currency_code
// must be an ISO code, and sending it garbage is a worse failure than
// omitting the field (falls back to the destination account's default
// currency).
export function normalizeExtractedCurrency(
  text: string | null | undefined,
  overrides: Record<string, string> = {},
): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (/^[A-Za-z]{3}$/.test(trimmed)) return trimmed.toUpperCase();
  return overrides[trimmed] ?? null;
}

// The `date` buildTransactionPayload sends (precedence explained there). #277 —
// a Review/History date or time edit also writes this to smsTs, so History
// and Firefly show the same date.
export function fireflyDate(message: { smsTs: string; extractedDate?: string | null; extractedTime?: string | null }): string {
  const normalizedDate = normalizeExtractedDate(message.extractedDate ?? '');
  const offset = message.smsTs.slice(-6);
  const smsTimeOfDay = message.smsTs.slice(11, 19);
  const hasValidTime = !!message.extractedTime && /^\d{2}:\d{2}$/.test(message.extractedTime);
  if (normalizedDate && hasValidTime) {
    return `${normalizedDate}T${message.extractedTime}:00${offset}`;
  } else if (normalizedDate) {
    return `${normalizedDate}T${smsTimeOfDay}${offset}`;
  } else {
    return message.smsTs;
  }
}

// Pure payload builder — no I/O, fully testable.
export function buildTransactionPayload(
  message: MessageForPost,
  type: TypeForPost,
  sourceAccount: string | null,
  destinationAccount: string | null,
  // The user-editable currency_overrides registry (rawText → isoCode),
  // passed through to the internal normalizeExtractedCurrency call only —
  // interpolateDescription's {currency} placeholder above still uses the
  // raw extracted text unchanged (e.g. "دينار أردني" in a description
  // template), so this stays a deliberately narrow, no-I/O parameter rather
  // than mutating message.extractedCurrency before this function sees it.
  // Defaults to {} so every existing caller/test omitting it keeps its
  // current ISO-passthrough-only behavior.
  currencyOverrides: Record<string, string> = {},
  // #262 — Firefly account ids per side; omitted/null keeps the by-name payload
  // byte-identical to before.
  accountIds: { source?: number | null; destination?: number | null } = {},
): FireflyTransactionPayload {
  // The tagged (or receivedTs-fallback-filled, see classify.ts) extracted
  // date is the real transaction date and must win when present — smsTs is
  // only *when Ashkeeper received the SMS*, which for a manual/backfilled
  // historical entry is "now," not the date the transaction happened.
  // Confirmed live: a message dated 10-Jul in its own text,
  // entered on 13-Jul, was posted to Firefly with today's date because
  // this previously always used smsTs unconditionally.
  //
  // Firefly expects `date` as full ISO 8601 with an explicit offset, never
  // a bare YYYY-MM-DD (confirmed live — a date-only string made
  // Firefly default the time instead of using the SMS's actual time). The
  // offset always comes from smsTs (its own last 6 chars, e.g. "+03:00")
  // since extractedDate/extractedTime never carry one.
  //
  // Three cases, and extractedDate must still win over smsTs's *date* when
  // present — dropping that would reintroduce the bug above:
  //   1. extractedDate parses AND extractedTime is a valid HH:MM: combine them.
  //   2. extractedDate parses but there's no usable time: keep the extracted
  //      date, borrow the clock-time off smsTs (owner decision —
  //      bank SMS lands within minutes of the real transaction, so this
  //      keeps same-day ordering meaningful instead of collapsing everything
  //      to midnight).
  //   3. extractedDate doesn't parse at all: fall back to the full, unsliced
  //      smsTs (already valid ISO+offset) rather than just its date portion.
  const date = fireflyDate(message);
  const base = message.computedBaseAmount ?? message.extractedAmount ?? '0';

  const description = type.descriptionTemplate
    ? interpolateDescription(type.descriptionTemplate, {
        amount: message.extractedAmount,
        currency: message.extractedCurrency,
        from_account: message.extractedFromAccount,
        to_account: message.extractedToAccount,
        merchant: message.extractedToAccount, // permanent alias — see comment above
        card: message.extractedCard,
        date: message.extractedDate,
        time: message.extractedTime,
        available_balance: message.extractedAvailableBalance,
        sms: message.smsBody,
      }) || type.name
    : type.name;

  const tx: FireflyTransaction = {
    type: type.direction,
    date,
    amount: base,
    description,
  };

  if (sourceAccount) tx.source_name = sourceAccount;
  if (accountIds.source != null) tx.source_id = String(accountIds.source);
  if (destinationAccount) tx.destination_name = destinationAccount;
  if (accountIds.destination != null) tx.destination_id = String(accountIds.destination);
  if (type.useExternalId) tx.external_id = String(message.id);
  if (message.customNote && message.customNote.trim()) tx.notes = message.customNote.trim();
  const splits = message.splits ?? null;
  if (!splits) {
    if (message.category && message.category.trim()) tx.category_name = message.category.trim();
    if (message.tags && message.tags.length > 0) tx.tags = message.tags;
  }

  // Foreign-currency: post with base amount + foreign figures if they differ
  const normalizedCurrency = normalizeExtractedCurrency(message.extractedCurrency, currencyOverrides);
  if (
    message.computedBaseAmount &&
    message.extractedAmount &&
    normalizedCurrency
  ) {
    tx.foreign_amount = message.extractedAmount;
    tx.foreign_currency_code = normalizedCurrency;
  } else if (normalizedCurrency) {
    tx.currency_code = normalizedCurrency;
  }

  if (splits) {
    // HDD-TODO #200 — one journal per part. Everything on `tx` (date, type,
    // accounts, currency, external_id, description) is shared; only amount,
    // category, tags and notes vary. A part's note wins over the shared
    // customNote already on `tx`. Throws SplitError (a converted
    // base amount, or fixed parts reaching the total) — never posts a
    // zero/negative part. The base-currency gate itself lives in actions.ts
    // (needs the DB); a base amount here means a foreign row slipped past it.
    if (message.computedBaseAmount != null) {
      throw new SplitError('Splitting is not supported on a foreign-currency row (it has a converted base amount)');
    }
    const amounts = splitAmounts(splits, message.extractedAmount);
    const payload: FireflyTransactionPayload = {
      group_title: description,
      transactions: splits.map((part, i) => {
        const category = part.category?.trim() ?? '';
        const split: FireflyTransaction = { ...tx, amount: amounts[i], order: i };
        const note = part.note.trim();
        if (note) split.notes = note;
        if (category) split.category_name = category;
        if (part.tags.length > 0) split.tags = part.tags;
        return split;
      }),
    };
    if (type.errorIfDuplicateHash) payload.error_if_duplicate_hash = true;
    return payload;
  }

  const payload: FireflyTransactionPayload = { transactions: [tx] };
  if (type.errorIfDuplicateHash) payload.error_if_duplicate_hash = true;
  return payload;
}

// HDD-TODO #201 — PUT-only shaping step (owner decision: Ashkeeper wins).
// buildTransactionPayload omits empty tags/category/notes, which is right for
// a POST (a fresh journal has nothing to clear) but means a PUT never clears
// them: Firefly's JournalUpdateService only touches a field whose key is
// present (hasFields → array_key_exists). Source-verified clearing values:
//   - tags: [] clears (storeTags syncs []); tags: null is a NO-OP (storeTags
//     returns early on a non-array) — must be an empty array.
//   - category_name: '' clears (findCategory(null, '') → null → sync []).
//   - notes: '' deletes the note (updateNotes maps '' → null → storeNotes).
// Applied to every split; mutates and returns the payload.
export function withExplicitClears(payload: FireflyTransactionPayload): FireflyTransactionPayload {
  for (const tx of payload.transactions) {
    tx.tags ??= [];
    tx.category_name ??= '';
    tx.notes ??= '';
  }
  return payload;
}

// Item 22 — a user might paste either the bare Firefly base URL
// ("http://firefly.lan") or a full API path they copied from their
// browser/an example ("http://firefly.lan/api/v1/transactions"). Every
// call site here appends its own /api/v1/... suffix, so a stored URL
// that already contains one would double up the path. Strips a trailing
// /api/v1(...) segment (and any trailing slash) either way.
export function normalizeFireflyUrl(raw: string): string {
  return raw.trim().replace(/\/api\/v1(\/.*)?$/i, '').replace(/\/+$/, '');
}

export class FireflyConnectionError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}
const mkConnError = (status: number, message: string) => new FireflyConnectionError(status, message);

export class FireflyPostError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly responseBody: string = '',
  ) {
    super(message);
  }
}
const mkPostError = (status: number, message: string) => new FireflyPostError(status, message);

// HDD-TODO #229 — Firefly's own error text, appended to every failure message
// so the UI/row shows why, not just the status. Firefly errors are
// {"message": "...", "exception": "..."}; a 422 adds
// {"errors": {"transactions.0.destination_name": ["..."]}} and its generic
// message ("The given data was invalid.") is useless without it. Returns ''
// for a non-JSON/empty body or one with neither field, so callers fall back
// to the bare status text.
const MAX_FIREFLY_DETAIL = 300;
export function fireflyErrorDetail(body: string): string {
  let j: unknown;
  try { j = JSON.parse(body); } catch { return ''; }
  if (!j || typeof j !== 'object') return '';
  const { message, errors } = j as { message?: unknown; errors?: unknown };
  let out = typeof message === 'string' ? message.trim() : '';
  if (errors && typeof errors === 'object') {
    const fields = Object.entries(errors as Record<string, unknown>)
      .map(([k, v]) => `${k}: ${(Array.isArray(v) ? v : [v]).map(String).join(' ')}`)
      .join('; ');
    if (fields) out = out ? `${out} (${fields})` : fields;
  }
  out = out.replace(/\s+/g, ' ');
  return out.length > MAX_FIREFLY_DETAIL ? `${out.slice(0, MAX_FIREFLY_DETAIL - 1)}…` : out;
}

// `base` is the existing status-only text, e.g. "Firefly POST failed (401)".
const withFireflyDetail = (base: string, body: string): string => {
  const d = fireflyErrorDetail(body);
  return d ? `${base}: ${d}` : base;
};

// fetch() throws (not a non-ok response) when Firefly is unreachable or DNS
// fails; undici's message is just "fetch failed" with the real reason in
// `cause`. Rethrown as `mk(0, ...)` — status 0 means "no HTTP response".
async function fireflyFetch<E extends Error>(
  url: string,
  init: RequestInit,
  mk: (status: number, message: string) => E,
): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    const e = err as Error & { cause?: { message?: string; code?: string } };
    const reason = e.cause?.code ?? e.cause?.message ?? e.message ?? String(err);
    throw mk(0, `Firefly unreachable: ${reason}`);
  }
}

// HDD-TODO #229 — response header the UI reads instead of parsing English:
// X-Firefly-Status: <HTTP status Firefly returned>, or 0 when it could not be
// reached. Spread into a Response's headers for any error that came from
// Firefly; {} for everything else.
export function fireflyStatusHeader(err: unknown): Record<string, string> {
  return err instanceof FireflyPostError || err instanceof FireflyConnectionError
    ? { 'X-Firefly-Status': String(err.status) }
    : {};
}

export async function testConnection(url: string, token: string): Promise<void> {
  const res = await fireflyFetch(`${url}/api/v1/about`, {
      // Without an explicit Accept header, Firefly III's server falls back
      // to serving its HTML login page (200 OK) instead of a JSON API
      // response or a proper 401 — even with a valid token. Root cause of
      // "Firefly POST succeeded but response was not valid JSON" seen
      // across sessions; confirmed by a direct curl with/without this header.
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      redirect: 'manual',
  }, mkConnError);
  // opaqueredirect means the request was redirected (e.g. 302→/login): token rejected or wrong URL
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    throw new FireflyConnectionError(
      res.status || 302,
      'Firefly redirected request — check URL and token',
    );
  }
  if (!res.ok) {
    throw new FireflyConnectionError(
      res.status,
      withFireflyDetail(`Firefly connection failed: ${res.status} ${res.statusText}`, await res.text().catch(() => '')),
    );
  }
}

export interface FireflyPostResult {
  transactionId: string;
  responseStatus: number;
  responseBody: string;
}

// Shared by postTransaction (create) and updateTransaction (HDD-TODO #97 —
// editing an already-posted transaction) — both send the identical
// FireflyTransactionPayload shape and parse an identical {data:{id}}
// response, differing only in HTTP method and target URL.
async function writeTransaction(
  method: 'POST' | 'PUT',
  url: string,
  token: string,
  payload: FireflyTransactionPayload,
): Promise<FireflyPostResult> {
  const res = await fireflyFetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      // See testConnection's comment — same missing-Accept-header issue.
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  }, mkPostError);

  // Read the raw body once, regardless of outcome, so callers can capture
  // exactly what Firefly sent back — not just a flattened error string.
  const responseBody = await res.text().catch(() => '');

  if (!res.ok) {
    throw new FireflyPostError(res.status, withFireflyDetail(`Firefly ${method} failed (${res.status})`, responseBody), responseBody);
  }

  let data: { data?: { id?: string } };
  try {
    data = JSON.parse(responseBody);
  } catch {
    throw new FireflyPostError(res.status, `Firefly ${method} succeeded but response was not valid JSON`, responseBody);
  }

  const id = data?.data?.id;
  if (!id) throw new FireflyPostError(res.status, `Firefly ${method} succeeded but returned no transaction id`, responseBody);
  return { transactionId: id, responseStatus: res.status, responseBody };
}

export async function postTransaction(
  url: string,
  token: string,
  payload: FireflyTransactionPayload,
): Promise<FireflyPostResult> {
  return writeTransaction('POST', `${url}/api/v1/transactions`, token, payload);
}

// HDD-TODO #97 — pushes an edit to an already-posted transaction. Reuses
// buildTransactionPayload()'s output (same shape a fresh POST would send) —
// Firefly's PUT replaces the transaction's fields wholesale, not a partial
// patch, so the caller must build a complete payload just like a create.
// For a split group, journals not named by transaction_journal_id in the
// payload are deleted — see actions.ts journalIdsForPut (HDD-TODO #200).
export async function updateTransaction(
  url: string,
  token: string,
  transactionId: string,
  payload: FireflyTransactionPayload,
): Promise<FireflyPostResult> {
  return writeTransaction('PUT', `${url}/api/v1/transactions/${transactionId}`, token, payload);
}

// HDD-TODO #200 — reads a transaction group back from Firefly (raw body,
// same data.attributes.transactions[] shape as a POST/PUT response). Used
// before every edit-posted PUT so journal ids come from Firefly's actual
// state, not a possibly-stale local copy.
export async function getTransactionGroup(
  url: string,
  token: string,
  transactionId: string,
): Promise<string> {
  const res = await fireflyFetch(`${url}/api/v1/transactions/${transactionId}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  }, mkPostError);
  const responseBody = await res.text().catch(() => '');
  if (!res.ok) throw new FireflyPostError(res.status, withFireflyDetail(`Firefly GET failed (${res.status})`, responseBody), responseBody);
  return responseBody;
}

// HDD-TODO #97 — deletes an already-posted transaction from Firefly.
// Firefly returns 204 No Content on success (no body to parse, unlike
// create/update). A 404 is treated as success too — a deliberate judgment
// call, not silently made: if the transaction was already removed directly
// in Firefly (out of band), the desired end state (no live transaction
// under this id) is already true, and refusing to let deletePostedMessage()
// mark the local row 'deleted' in that case would strand it forever with no
// way to reconcile. Any other non-2xx is a real failure and throws.
export async function deleteTransaction(
  url: string,
  token: string,
  transactionId: string,
): Promise<void> {
  const res = await fireflyFetch(`${url}/api/v1/transactions/${transactionId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  }, mkPostError);
  if (res.ok || res.status === 404) return;
  const responseBody = await res.text().catch(() => '');
  throw new FireflyPostError(res.status, withFireflyDetail(`Firefly DELETE failed (${res.status})`, responseBody), responseBody);
}

export interface FireflyAccount {
  id: string;
  name: string;
  type: string;
  currencyCode: string | null;
}

// Item 9.5 — backs the searchable account-select dropdown in TypeBuilder
// and the card->account mapping UI. Fetches every account type (no `type`
// filter) so callers can group/filter client-side — item 9.6's original
// asset-only restriction covered the card-mapping use case, but the
// source/destination fields now need Expense/Revenue/Liabilities too.
export async function listAccounts(url: string, token: string): Promise<FireflyAccount[]> {
  // Firefly pages even at limit=1000; listAllPages follows meta.pagination.total_pages so
  // an account past the first page is never read as "not in Firefly" (#243).
  const accounts = await listAllPages<{ id: string; attributes: { name: string; type: string; currency_code: string | null } }>(
    url, token, '/api/v1/accounts', 'account list',
  );
  return accounts.map((a) => ({ id: a.id, name: a.attributes.name, type: a.attributes.type, currencyCode: a.attributes.currency_code }));
}

// #259 — creates one account (payload from new-account.ts). Throws
// FireflyPostError with Firefly's own error text on a non-2xx.
export async function createAccount(url: string, token: string, payload: Record<string, string>): Promise<FireflyAccount> {
  const res = await fireflyFetch(`${url}/api/v1/accounts`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  }, mkPostError);
  const body = await res.text().catch(() => '');
  if (!res.ok) throw new FireflyPostError(res.status, withFireflyDetail(`Firefly account create failed (${res.status})`, body), body);
  let data: { data?: { id?: string; attributes?: { name: string; type: string; currency_code: string | null } } };
  try {
    data = JSON.parse(body);
  } catch {
    throw new FireflyPostError(res.status, 'Firefly account create succeeded but response was not valid JSON', body);
  }
  const a = data.data;
  if (!a?.id || !a.attributes) throw new FireflyPostError(res.status, 'Firefly account create succeeded but returned no account', body);
  return { id: a.id, name: a.attributes.name, type: a.attributes.type, currencyCode: a.attributes.currency_code };
}

// HDD-TODO #160 — backs the Category autocomplete in the Edit-extracted-
// fields popup. Same JSON:API unwrap shape as listAccounts above.
export async function listCategories(url: string, token: string): Promise<string[]> {
  const res = await fireflyFetch(`${url}/api/v1/categories?limit=1000`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    redirect: 'manual',
  }, mkConnError);
  const body = await res.text().catch(() => '');
  if (!res.ok) {
    throw new FireflyConnectionError(res.status, withFireflyDetail(`Firefly category list failed: ${res.status} ${res.statusText}`, body));
  }
  let data: { data?: Array<{ attributes: { name: string } }> };
  try {
    data = JSON.parse(body);
  } catch {
    throw new FireflyConnectionError(res.status, 'Firefly category list response was not valid JSON');
  }
  return (data.data ?? []).map((c) => c.attributes.name);
}

// HDD-TODO #160 — backs the Tags multi-select in the Edit-extracted-fields
// popup. Firefly's own field for a tag's identity is `tag`, not `name` —
// see TagModel in Firefly's OpenAPI spec (confirmed directly, not assumed).
export async function listTags(url: string, token: string): Promise<string[]> {
  const res = await fireflyFetch(`${url}/api/v1/tags?limit=1000`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    redirect: 'manual',
  }, mkConnError);
  const body = await res.text().catch(() => '');
  if (!res.ok) {
    throw new FireflyConnectionError(res.status, withFireflyDetail(`Firefly tag list failed: ${res.status} ${res.statusText}`, body));
  }
  let data: { data?: Array<{ attributes: { tag: string } }> };
  try {
    data = JSON.parse(body);
  } catch {
    throw new FireflyConnectionError(res.status, 'Firefly tag list response was not valid JSON');
  }
  return (data.data ?? []).map((t) => t.attributes.tag);
}

export interface FireflyCurrency {
  code: string;
  name: string;
  symbol: string;
  decimalPlaces: number;
}

// HDD-TODO #217 — backs the manual-transaction currency dropdown. Enabled
// currencies only (a disabled one can't be used in a transaction). Same
// JSON:API unwrap shape as listAccounts above.
export async function listCurrencies(url: string, token: string): Promise<FireflyCurrency[]> {
  const res = await fireflyFetch(`${url}/api/v1/currencies?limit=1000`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    redirect: 'manual',
  }, mkConnError);
  const body = await res.text().catch(() => '');
  if (!res.ok) {
    throw new FireflyConnectionError(res.status, withFireflyDetail(`Firefly currency list failed: ${res.status} ${res.statusText}`, body));
  }
  let data: { data?: Array<{ attributes: { code: string; name: string; symbol: string; decimal_places: number; enabled: boolean } }> };
  try {
    data = JSON.parse(body);
  } catch {
    throw new FireflyConnectionError(res.status, 'Firefly currency list response was not valid JSON');
  }
  return (data.data ?? [])
    .filter((c) => c.attributes.enabled)
    .map((c) => ({
      code: c.attributes.code,
      name: c.attributes.name,
      symbol: c.attributes.symbol,
      decimalPlaces: c.attributes.decimal_places,
    }));
}

// #273 — every item of a paginated Firefly list (GET only), following
// meta.pagination.total_pages like listAccounts. `path` starts with /api/v1/
// and may carry a query string; `what` names the list in error messages.
export async function listAllPages<T>(url: string, token: string, path: string, what: string): Promise<T[]> {
  const out: T[] = [];
  const sep = path.includes('?') ? '&' : '?';
  for (let page = 1, totalPages = 1; page <= totalPages; page++) {
    const res = await fireflyFetch(`${url}${path}${sep}limit=1000&page=${page}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      redirect: 'manual',
    }, mkConnError);
    const body = await res.text().catch(() => '');
    if (!res.ok) {
      throw new FireflyConnectionError(res.status, withFireflyDetail(`Firefly ${what} failed: ${res.status} ${res.statusText}`, body));
    }
    let data: { data?: T[]; meta?: { pagination?: { total_pages?: number } } };
    try {
      data = JSON.parse(body);
    } catch {
      throw new FireflyConnectionError(res.status, `Firefly ${what} response was not valid JSON`);
    }
    totalPages = Number(data.meta?.pagination?.total_pages) || 1;
    out.push(...(data.data ?? []));
  }
  return out;
}
