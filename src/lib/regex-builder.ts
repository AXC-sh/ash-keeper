export type FieldName = 'amount' | 'date' | 'time' | 'currency' | 'from_account' | 'card' | 'available_balance' | 'to_account';

// A span tags either one of the 8 semantic fields (singleton per type),
// 'ignore' — a wildcard segment whose value varies message-to-message (e.g.
// a trailing REF/trace number) but carries no semantic meaning to extract —
// or (dynamic tokens, Phase B) `token:<name>`, a user-defined NAMED token that DOES
// capture and store its value (see classify.ts's projectTokens), keyed by
// the dynamic_tokens registry row of that name. Unlike the semantic fields,
// a type may contain multiple ignore spans and multiple distinct token
// spans.
export type SpanField = FieldName | 'ignore' | `token:${string}`;

export interface Span {
  start: number;  // logical char offset in sample (inclusive)
  end: number;    // exclusive
  field: SpanField;
  // Regex fragment for the capture group's body — used by the ignore and
  // token branches only (semantic fields still infer their own shape from
  // the sample text via fieldPattern). Falls back to '\S+' when omitted, so
  // ignore/token spans are symmetric.
  shape?: string;
}

// TS doesn't narrow a template-literal union member via .startsWith() calls
// on its own (unlike typeof/equality checks) — an explicit type predicate
// is what lets the `else` branch below see `span.field` as plain
// `FieldName` again instead of still-possibly-`token:${string}`.
// Exported as the single owner of the `token:` marker convention — classify.ts
// and TypeBuilder.tsx import these rather than re-deriving `startsWith('token:')`
// / `.slice(6)` locally, so a change to the marker prefix has one edit site.
export function isTokenField(field: SpanField): field is `token:${string}` {
  return field.startsWith('token:');
}

// The registry name embedded in a `token:<name>` marker.
export function tokenName(field: `token:${string}`): string {
  return field.slice('token:'.length);
}

// Minimal registry-row shape TypeBuilder/SmsBodyModal need from
// GET /api/dynamic-tokens (SettingsPopup extends it with id/timestamps for its
// CRUD). One owner for the field set the regex layer cares about.
export interface DynamicTokenRef {
  name: string;
  shape: string;
}

// Recover the regex source of a named group's body straight out of a built
// pattern string — used when reconstructing spans for editing, so a token
// span's shape comes from the pattern that was actually saved, NOT a
// registry lookup that can be stale, empty (a failed GET), or re-aliased by a
// delete+recreate of the name. Balanced-paren scan over the source (shapes are
// normally trivial like \d+ / \S+ but may contain their own groups), honoring
// backslash escapes and skipping `(?<name>` / `(?:` / `(?=`… openers. Returns
// null if the group isn't found or the parens don't balance.
export function extractGroupBody(pattern: string, groupName: string): string | null {
  const open = `(?<${groupName}>`;
  const at = pattern.indexOf(open);
  if (at < 0) return null;
  const bodyStart = at + open.length;
  let depth = 1;
  for (let i = bodyStart; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\') { i++; continue; } // escaped char — skip the next
    if (ch === '[') { // character class — ] inside doesn't close a group
      i++;
      for (; i < pattern.length && pattern[i] !== ']'; i++) {
        if (pattern[i] === '\\') i++;
      }
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return pattern.slice(bodyStart, i);
    }
  }
  return null;
}

export interface BuildResult {
  pattern: string;
  // capture group name → semantic field name, or null for an ignore_N group
  // (no semantic field to project — see classify.ts's projectFields, which
  // already no-ops on a null field).
  fieldMap: Record<string, string | null>;
}

// Default capture body for an ignore/token span with no explicit shape.
// A segment containing whitespace (a multi-word name/description) can't be
// matched by \S+ — it stops at the first space — so a space-capable
// non-greedy `.+?` is used instead, bounded by whatever literal follows the
// span in the template (no dotall at validate/classify time, so `.` never
// crosses a newline). A single-token segment keeps the tighter \S+, which
// won't accidentally reach into adjacent fields.
export function defaultWildcard(text: string): string {
  return /\s/.test(text) ? '.+?' : '\\S+';
}

export function buildPattern(sample: string, spans: Span[], currencyNames: string[] = []): BuildResult {
  const sorted = [...spans].sort((a, b) => a.start - b.start);

  let pattern = '';
  let pos = 0;
  const fieldMap: Record<string, string | null> = {};
  let ignoreCount = 0;
  let tokenCount = 0;

  for (const span of sorted) {
    if (pos < span.start) {
      pattern += escapeRegex(sample.slice(pos, span.start));
    }

    if (span.field === 'ignore') {
      // Wildcard: no per-field pattern inference. Default shape is
      // whitespace-aware (defaultWildcard): \S+ for a single-token segment
      // (REF/trace/auth-style IDs) but a space-capable non-greedy `.+?` when
      // the highlighted text itself contains whitespace — a multi-word
      // variable segment like a sender name ("SAMPLE SENDER
      // THREE" in the Incoming Cliq template) can't be spanned by \S+,
      // which stops at the first space and fails to match its own sample. An
      // explicit shape override still wins. Numbered in sorted
      // (start-ascending) order across ignore spans only.
      const groupName = `ignore_${ignoreCount}`;
      ignoreCount++;
      pattern += `(?<${groupName}>${span.shape ?? defaultWildcard(sample.slice(span.start, span.end))})`;
      fieldMap[groupName] = null;
    } else if (isTokenField(span.field)) {
      // Dynamic-token Phase B — a user-defined named token: captures AND stores
      // its value (unlike 'ignore', which discards). Group name is
      // index-based (tok_N), not the token's own name, to avoid regex
      // named-group charset restrictions on arbitrary user-chosen names —
      // the real name lives in fieldMap's value instead. Numbered
      // (start-ascending) across token spans only, independent of
      // ignoreCount.
      const groupName = `tok_${tokenCount}`;
      tokenCount++;
      // Tokens normally carry an explicit shape from the registry; the
      // fallback is whitespace-aware for the same reason as ignore, so a
      // token created without a custom shape still spans a multi-word value.
      pattern += `(?<${groupName}>${span.shape ?? defaultWildcard(sample.slice(span.start, span.end))})`;
      fieldMap[groupName] = span.field;
    } else {
      const captureText = sample.slice(span.start, span.end);
      const capturePat = fieldPattern(span.field, captureText, currencyNames);
      const groupName = span.field; // each field is a singleton per type

      pattern += `(?<${groupName}>${capturePat})`;
      fieldMap[groupName] = span.field;
    }

    pos = span.end;
  }

  if (pos < sample.length) {
    pattern += escapeRegex(sample.slice(pos));
  }

  return { pattern, fieldMap };
}

export interface ValidationError {
  field: string;
  expected: string;
  got: string | undefined;
}

export interface ValidateResult {
  ok: boolean;
  errors: ValidationError[];
}

export function validatePattern(pattern: string, sample: string, spans: Span[]): ValidateResult {
  let match: RegExpExecArray | null;
  try {
    match = new RegExp(pattern, 'u').exec(sample);
  } catch {
    return { ok: false, errors: [{ field: 'pattern', expected: 'valid regex', got: 'syntax error' }] };
  }

  if (!match) {
    return { ok: false, errors: [{ field: 'pattern', expected: `match against sample`, got: 'no match' }] };
  }

  const errors: ValidationError[] = [];
  for (const span of spans) {
    // Ignore spans, and token spans (dynamic tokens, Phase B), have no semantic
    // field name to look up a captured value under in match.groups by
    // (their group names are ignore_N/tok_N, not span.field) — a token's
    // shape is user-defined (e.g. `\d+`) and may legitimately not
    // equal-capture the tagged sample text, so only the overall match
    // (checked above) matters for either kind of span.
    if (span.field === 'ignore' || span.field.startsWith('token:')) continue;
    const expected = sample.slice(span.start, span.end);
    const got = match.groups?.[span.field];
    if (got !== expected) {
      errors.push({ field: span.field, expected, got });
    }
  }

  return { ok: errors.length === 0, errors };
}

export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function fieldPattern(field: FieldName, text: string, currencyNames: string[] = []): string {
  switch (field) {
    case 'amount':
    case 'available_balance':
      return '[\\d.,]+';

    case 'currency':
      // 3-letter ISO code → general pattern; a known currency name (from the
      // user-editable currency_overrides registry, HDD-TODO #159/currency
      // overrides feature) → alternation across all known names, same shape
      // as inferDatePattern's ARABIC_MONTH_ALT below; otherwise escape the
      // literal (an unrecognized non-ISO string — same fallback as before).
      // The registry itself (not a module-level constant here) is now the
      // sole source of known names — see the currencyNames param.
      if (/^[A-Z]{3}$/.test(text)) return '[A-Z]{3}';
      if (currencyNames.includes(text)) {
        // Registry entries are free-form user text (Settings > Currency
        // overrides has no character restriction), so each alternative must
        // be regex-escaped — an unescaped '(' or '.' from one entry would
        // otherwise break or silently widen every currency-tagged pattern
        // across every bank, not just the one being tagged right now.
        // Longest-first ordering prevents a shorter entry that's a string
        // prefix of another (e.g. "دينار" before "دينار أردني") from
        // shadowing it — regex alternation is first-match, left-to-right,
        // so the short form would otherwise win and truncate the capture.
        const sorted = [...currencyNames].sort((a, b) => b.length - a.length);
        return `(?:${sorted.map(escapeRegex).join('|')})`;
      }
      return escapeRegex(text);

    case 'card':
      // Fixed-width digit sequence matching the highlighted span's exact length
      return `\\d{${[...text].length}}`;

    // Item — account numbers are routinely masked with a literal separator
    // baked into the bank's own template (e.g. "500*1234"), not pure
    // digits like a card's last-4. A fixed \d{N} pattern can never match
    // that text (no digit class matches "*"), producing a permanently
    // non-matching pattern — confirmed live: tagging "500*1234" as account
    // built \d{8}, which fails to match its own source. Build per-run
    // instead: consecutive digits become \d{n}, anything else (the mask
    // character) is escaped as a literal. Still generalizes across
    // different real account numbers sharing the same masked shape — it
    // just stops assuming the whole span is digits.
    case 'from_account':
      return accountPattern(text);

    case 'date':
      return inferDatePattern(text);

    case 'time':
      return inferTimePattern(text);

    // Item 9.1 — merchant/shop names routinely contain spaces
    // ("SKLEP SPOZYWCZY", "BEAN CAFE"); a fixed-width or \S+-style
    // pattern breaks on those. Greedy .+ (no dotall flag applied at
    // validate/classify time, so it still stops at a line break) is safe
    // here regardless of what literal text follows in the pattern —
    // backtracking shrinks the match to let any trailing literal match,
    // the same way it already does for the fixed-width digit fields.
    // (HDD-TODO #37) — this field was called 'merchant', now 'to_account';
    // same free-text pattern, still typically a merchant/payee name.
    case 'to_account':
      return '.+';
  }
}

function accountPattern(text: string): string {
  let pattern = '';
  let runLength = 0;
  const flushDigitRun = () => {
    if (runLength > 0) pattern += `\\d{${runLength}}`;
    runLength = 0;
  };
  for (const ch of text) {
    if (/\d/.test(ch)) {
      runLength++;
    } else {
      flushDigitRun();
      pattern += escapeRegex(ch);
    }
  }
  flushDigitRun();
  return pattern;
}

// Levantine Arabic month names (Example Bank Jordan SMS templates use these,
// not the numeric or Latin-abbreviation forms) — HDD-TODO #155. Kept as its
// own copy rather than importing firefly.ts's ARABIC_MONTH_NUM (this file
// only needs the name list for a regex alternation, not the name→number
// mapping, and the two files don't otherwise share lookup tables — same
// non-sharing precedent as MONTH_ABBR/dd-Mon-yyyy above). Four names are
// two words (تشرين الأول / تشرين الثاني / كانون الأول / كانون الثاني) — the
// literal space inside them is part of the name, not the day/month/year
// separator, so the alternation must match it as-is.
const ARABIC_MONTHS = [
  'كانون الثاني', 'شباط', 'آذار', 'نيسان', 'أيار', 'حزيران',
  'تموز', 'آب', 'أيلول', 'تشرين الأول', 'تشرين الثاني', 'كانون الأول',
];
const ARABIC_MONTH_ALT = ARABIC_MONTHS.join('|');
const ARABIC_DATE_TEST_RE = new RegExp(`^\\d{2}-(?:${ARABIC_MONTH_ALT})-\\d{4}$`);

function inferDatePattern(text: string): string {
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(text)) return '\\d{2}\\/\\d{2}\\/\\d{4}';
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return '\\d{4}-\\d{2}-\\d{2}';
  if (/^\d{2}-\d{2}-\d{4}$/.test(text)) return '\\d{2}-\\d{2}-\\d{4}';
  if (/^\d{2}\.\d{2}\.\d{4}$/.test(text)) return '\\d{2}\\.\\d{2}\\.\\d{4}';
  // dd-Mon-yyyy, e.g. "10-Jul-2031" — a three-letter month abbreviation,
  // common in bank SMS templates. Found via a live usability test: tagging
  // this format previously fell through to the numeric-only fallback
  // below, which can't match its own source text (no letters allowed),
  // producing a permanently non-matching pattern with no clear error path
  // for the user to work around from the UI alone.
  if (/^\d{2}-[A-Za-z]{3}-\d{4}$/.test(text)) return '\\d{2}-[A-Za-z]{3}-\\d{4}';
  // dd-<Arabic month name>-yyyy, e.g. "25-تموز-2031" — Example Bank Jordan SMS
  // date format (HDD-TODO #155). Same failure class as dd-Mon-yyyy above:
  // the numeric-only fallback below can't match Arabic letters at all,
  // producing a permanently non-matching capture group. Built as an
  // alternation of the known month names (not a literal-escape of just the
  // one tagged sample's month) so the pattern still matches messages dated
  // in a different month, the same way dd-Mon-yyyy generalizes via
  // [A-Za-z]{3} instead of hardcoding e.g. "Jul".
  if (ARABIC_DATE_TEST_RE.test(text)) return `\\d{2}-(?:${ARABIC_MONTH_ALT})-\\d{4}`;
  return '[\\d/\\-.]+';
}

function inferTimePattern(text: string): string {
  if (/^\d{2}:\d{2}:\d{2}$/.test(text)) return '\\d{2}:\\d{2}:\\d{2}';
  if (/^\d{1,2}:\d{2}\s*[AaPp][Mm]$/.test(text)) return '\\d{1,2}:\\d{2}\\s*[AaPp][Mm]';
  if (/^\d{2}:\d{2}$/.test(text)) return '\\d{2}:\\d{2}';
  return '[\\d:]+\\s*[APMapm]*';
}
