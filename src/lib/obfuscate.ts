// HDD-TODO #2 — shared masking policy for the balance/amount obfuscation
// toggle. Kept in one module so every render site (the four data tables,
// SmsBodyModal, ApiCallModal) applies exactly the same rule rather than
// each hand-rolling its own mask string or key-matching regex.

// Fixed-width mask, deliberately not proportional to the real value's
// digit count — a variable-length mask (e.g. one dot per digit) would leak
// the magnitude of the hidden number, defeating the point of the toggle.
export const AMOUNT_MASK = '••••••';

// Matches the last path segment of a flattened JSON key/label against the
// two vocabulary words Firefly's own payload and Ashkeeper's own schema use
// for money fields: "amount" (amount, foreign_amount, computedBaseAmount)
// and "balance" (available_balance, extractedAvailableBalance).
// Deliberately substring/case-insensitive rather than an exact-name
// allowlist, so a new money-shaped field added later (on either side) is
// masked by default instead of silently leaking until someone remembers to
// extend a list.
const AMOUNT_KEY_RE = /amount|balance/i;

export function isAmountKey(key: string): boolean {
  const lastSegment = key.split('.').pop() ?? key;
  const withoutIndex = lastSegment.replace(/\[\d+\]$/, '');
  return AMOUNT_KEY_RE.test(withoutIndex);
}

// For an already-formatted numeric display string (a table cell, a
// KeyValueGrid/ParsedFieldsGrid value) — replaces the whole value with the
// fixed mask. Currency codes/symbols are deliberately NOT part of this
// string at any current call site (they're rendered as a separate sibling
// span in every table/modal), so nothing here needs to special-case
// stripping them out — masking the amount alone already keeps the currency
// visible, matching the "keep currency visible" judgment call.
export function maskAmount(_value: string): string {
  return AMOUNT_MASK;
}

// For free-text prose (an SMS body, an interpolated Firefly transaction
// description) — masks only the literal substrings actually known to be
// amount/balance figures for this specific message, rather than a generic
// "any digit run" regex over the whole text. Those known values
// (extractedAmount, extractedAvailableBalance, computedBaseAmount) are
// either verbatim regex capture-group text out of the SMS body itself
// (classify.ts's `groups[capture]` — see regex-builder.ts's amount/
// available_balance field pattern) or derived directly from it, so an
// exact literal match is reliable and — unlike a generic digit-run regex —
// never touches a card/account number, date, or phone number that also
// appears in the same text.
// Fallback net for free text where knownAmounts is empty or incomplete —
// notably Triage/Ignored's SMS Body preview, where nothing has been
// extracted yet (extractedAmount/extractedAvailableBalance are null at
// those pre-classification pipeline stages), so the literal-substring pass
// above has nothing to match against. Every currency figure in these bank
// SMS messages is a decimal with 2-3 fraction digits (e.g. "68.500",
// "1,204.375"); card numbers, dates, and reference IDs in the same prose
// never carry a decimal point, so this stays precise without needing a
// known literal value. Digit-only lookaround (not \b) on both ends: these
// SMS templates often butt a currency code directly against the figure
// with no space ("352.055JOD"), and \b doesn't fire at a digit→letter
// transition (both are \w), so a trailing \b silently let those through.
// Dropping the leading `{1,3}` cap in favor of `\d+` also stops missing a
// bare 4+-digit integer part with no thousands comma ("1000.000",
// "3000.500").
const DECIMAL_AMOUNT_RE = /(?<!\d)\d+(?:,\d{3})*\.\d{2,3}(?!\d)/g;

export function maskAmountsInText(text: string, knownAmounts: (string | null | undefined)[] = []): string {
  let result = text;
  for (const amount of knownAmounts) {
    if (!amount) continue;
    result = result.split(amount).join(AMOUNT_MASK);
  }
  result = result.replace(DECIMAL_AMOUNT_RE, AMOUNT_MASK);
  return result;
}

// Masks amount/balance figures inside a raw JSON string (a Firefly
// request/response payload, or Ashkeeper's own webhook rawPayload) —
// two passes, combined, over every string leaf value:
//   1. Key-based: a leaf whose key matches isAmountKey (Firefly's own
//      "amount"/"foreign_amount"/etc.) is masked outright regardless of
//      content.
//   2. Literal-substring: every string leaf (regardless of key — this is
//      what catches a money figure embedded in prose inside a
//      "description"/"notes"/"sms" field, e.g. a descriptionTemplate that
//      interpolated {amount} into free text) gets knownAmounts substrings
//      masked via maskAmountsInText.
// Falls back to returning the input unchanged if it isn't valid JSON —
// mirrors ApiCallModal/SmsBodyModal's own prettyPrint try/catch fallback.
export function maskJsonAmounts(raw: string, knownAmounts: (string | null | undefined)[] = []): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw;
  }

  function walk(value: unknown, key: string | null): unknown {
    if (Array.isArray(value)) return value.map((v) => walk(v, key));
    if (value !== null && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = walk(v, k);
      }
      return out;
    }
    if (key && isAmountKey(key) && (typeof value === 'string' || typeof value === 'number')) {
      return AMOUNT_MASK;
    }
    if (typeof value === 'string') {
      return maskAmountsInText(value, knownAmounts);
    }
    return value;
  }

  return JSON.stringify(walk(parsed, null), null, 2);
}
