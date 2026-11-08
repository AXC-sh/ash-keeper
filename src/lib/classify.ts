export interface IgnoreRuleRow {
  pattern: string;
}

export interface MessageTypeRow {
  id: number;
  pattern: string;
  fieldMap: unknown;
  autoApprove: boolean;
  staticCurrency?: string | null;
  staticAmount?: string | null;
  ignored?: boolean;
}

export interface ExtractedFields {
  amount?: string;
  currency?: string;
  // Renamed from account/merchant (HDD-TODO #36) — from_account
  // always resolves the source side, to_account always resolves the
  // destination side (see resolve-accounts.ts). field_map's target-key
  // vocabulary changed to match; capture-group names inside stored regex
  // patterns did not need to change.
  from_account?: string;
  to_account?: string;
  card?: string;
  date?: string;
  time?: string;
  available_balance?: string;
}

export type ClassifyResult =
  | { outcome: 'ignored' }
  | { outcome: 'pending_triage' }
  | {
      outcome: 'pending_review' | 'auto_approved';
      typeId: number;
      extracted: ExtractedFields;
      // Dynamic-token Phase B — captured values for any `token:<name>`-tagged
      // spans in the matched type's pattern, keyed by the dynamic token's
      // own name (prefix stripped). Empty object, never undefined, when the
      // type has no token spans — mirrors extracted's own "always present,
      // possibly with no keys" shape.
      tokenValues: Record<string, string>;
    };

// The only field names projectFields is allowed to write into
// ExtractedFields — guards against a `token:<name>` fieldMap marker (dynamic tokens,
// Phase B), which is truthy but not a real ExtractedFields key,
// leaking in as a bogus property. Kept in sync with FieldName in
// regex-builder.ts by hand (no import — that file is the span/pattern
// vocabulary, this is the extracted-value vocabulary; same non-sharing
// precedent as the Arabic-name lookup tables noted in regex-builder.ts).
const KNOWN_FIELDS = new Set([
  'amount', 'currency', 'from_account', 'to_account', 'card', 'date', 'time', 'available_balance',
]);

// Projects a match's named capture groups onto Ashkeeper's extracted-field
// vocabulary via the type's field_map ({ captureGroupName: fieldName |
// null }). Shared between classify() (fresh ingest/rematch) and the
// HDD-TODO #116 diagnose-match path (actions.ts) — the same projection,
// just without classify()'s receivedTs/staticCurrency fallbacks layered on
// top, since diagnosis is about what the pattern itself captured.
export function projectFields(
  fieldMap: Record<string, string | null | undefined>,
  groups: Record<string, string>,
): ExtractedFields {
  const extracted: ExtractedFields = {};
  for (const [capture, field] of Object.entries(fieldMap)) {
    if (field && KNOWN_FIELDS.has(field) && groups[capture] !== undefined) {
      (extracted as Record<string, string | undefined>)[field] = groups[capture];
    }
  }
  return extracted;
}

// Dynamic-token Phase B — collects captured values for `token:<name>`-tagged
// spans (fieldMap value is the literal string `token:<name>`, see
// regex-builder.ts's buildPattern) into a plain { name: value } map, prefix
// stripped. Separate from projectFields (which now deliberately excludes
// these markers) since a token's name isn't one of Ashkeeper's 8 semantic
// fields and doesn't belong in ExtractedFields.
export function projectTokens(
  fieldMap: Record<string, string | null | undefined>,
  groups: Record<string, string>,
): Record<string, string> {
  const tokenValues: Record<string, string> = {};
  for (const [capture, field] of Object.entries(fieldMap)) {
    if (field && field.startsWith('token:') && groups[capture] !== undefined) {
      tokenValues[field.slice('token:'.length)] = groups[capture];
    }
  }
  return tokenValues;
}

// receivedTs — the webhook/import-provided timestamp (same string used as
// the message's smsTs elsewhere, e.g. YYYY-MM-DDTHH:MM:SS±HH:MM), sliced
// directly rather than round-tripped through Date/toISOString so the
// original local wall-clock time is preserved instead of being shifted to
// UTC — the same convention buildTransactionPayload already uses for the
// Firefly transaction date.
export function classify(
  sms: string,
  ignoreRules: IgnoreRuleRow[],
  types: MessageTypeRow[],
  receivedTs?: string,
): ClassifyResult {
  for (const rule of ignoreRules) {
    if (new RegExp(rule.pattern).test(sms)) {
      return { outcome: 'ignored' };
    }
  }

  for (const type of types) {
    const match = new RegExp(type.pattern, 'u').exec(sms);
    if (!match) continue;

    // Type-level ignore (Settings > Banks ⋮ menu) — same outcome shape as
    // an ignoreRules match: no typeId attached, no extraction run. Checked
    // after the match so an ignored type still "claims" the message ahead
    // of any later type in the list, exactly as a non-ignored match would.
    if (type.ignored) return { outcome: 'ignored' };

    const fieldMap = (typeof type.fieldMap === 'string'
      ? JSON.parse(type.fieldMap)
      : type.fieldMap) as Record<string, string | null | undefined>;
    const groups = match.groups ?? {};

    const extracted: ExtractedFields = projectFields(fieldMap, groups);
    const tokenValues = projectTokens(fieldMap, groups);

    // Item 9.10 (revised) — date/time fallback, not an override: a tagged
    // value always wins; the received (webhook/import) timestamp only
    // fills in when the pattern captured nothing for that field, so a
    // type doesn't need a Date/Time tag at all to still get a real value.
    if (receivedTs) {
      if (!extracted.date) extracted.date = receivedTs.slice(0, 10);
      if (!extracted.time) extracted.time = receivedTs.slice(11, 16);
    }

    // Item 9.9 — fallback, not an override: only fills in when the pattern
    // captured no currency at all (a bank whose SMS never states one).
    if (!extracted.currency && type.staticCurrency) {
      extracted.currency = type.staticCurrency;
    }
    // HDD-TODO #205 — same fallback-not-override rule: a tagged amount wins.
    if (!extracted.amount && type.staticAmount) extracted.amount = type.staticAmount;

    const outcome = type.autoApprove ? 'auto_approved' : ('pending_review' as const);
    return { outcome, typeId: type.id, extracted, tokenValues };
  }

  return { outcome: 'pending_triage' };
}

// HDD-TODO #116 — explains WHY a type's pattern did or didn't match a given
// SMS body, for a diagnostic UI. matchedPrefix is the sms substring
// successfully consumed by the segments before the one that broke the
// match; segmentLabel is the literal text verbatim for a literal segment,
// or the capture-group's name for a group segment.
export interface PatternDiagnosis {
  matched: boolean;
  groups?: Record<string, string>;
  failure?: {
    segmentIndex: number;
    segmentKind: 'literal' | 'group';
    segmentLabel: string;
    matchedPrefix: string;
  };
}

interface PatternSegment {
  kind: 'literal' | 'group';
  text: string;
  name?: string;
}

function tryExec(pattern: string, sms: string): RegExpExecArray | null {
  try {
    return new RegExp(pattern, 'u').exec(sms);
  } catch {
    // An incomplete prefix of the original pattern (e.g. one that leaves a
    // character class unclosed) can be invalid regex syntax on its own —
    // treated the same as "did not match" for diagnosis purposes.
    return null;
  }
}

// Splits a pattern into top-level segments by scanning character-by-character
// and tracking paren depth: a `(` at depth 0 that starts a named group
// (`(?<name>`) opens a group segment running to its own matching `)`;
// everything else at depth 0 is literal text, kept verbatim (no attempt to
// interpret escapes). Deliberately not a full regex parser — the patterns
// this codebase generates (see regex-builder.ts) never nest named groups at
// the top level, so a paren-depth scan is sufficient for real patterns, even
// though it isn't a complete regex grammar (e.g. it doesn't special-case
// parens inside a `[...]` character class, which don't need escaping there).
// Exported only for direct unit-testing of the zero-segment defensive
// branch below (segments.length === 0 is unreachable via diagnosePattern's
// public path for any non-empty pattern — this parser always yields at
// least one literal segment for non-empty input, and an empty pattern
// always matches trivially via the full-pattern attempt before segment
// parsing is ever reached, so diagnosePattern never actually calls this
// with '' in practice). Kept as a real safety net for a pathological input
// this parser doesn't yet anticipate, not dead code to be removed.
export function parsePatternSegments(pattern: string): PatternSegment[] {
  const segments: PatternSegment[] = [];
  let literalBuf = '';
  const flushLiteral = () => {
    if (literalBuf) {
      segments.push({ kind: 'literal', text: literalBuf });
      literalBuf = '';
    }
  };

  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i];

    // Skip escaped characters as a pair so an escaped paren never confuses
    // depth tracking (e.g. a literal `\(` in the SMS text being matched).
    if (c === '\\' && i + 1 < pattern.length) {
      literalBuf += pattern.slice(i, i + 2);
      i += 2;
      continue;
    }

    if (c === '(') {
      const namedGroup = /^\(\?<([^>]+)>/.exec(pattern.slice(i));
      if (namedGroup) {
        let depth = 1;
        let j = i + 1;
        while (j < pattern.length && depth > 0) {
          const cj = pattern[j];
          if (cj === '\\' && j + 1 < pattern.length) {
            j += 2;
            continue;
          }
          if (cj === '(') depth++;
          else if (cj === ')') depth--;
          j++;
        }
        flushLiteral();
        segments.push({ kind: 'group', text: pattern.slice(i, j), name: namedGroup[1] });
        i = j;
        continue;
      }
    }

    literalBuf += c;
    i++;
  }
  flushLiteral();
  return segments;
}

export function diagnosePattern(pattern: string, sms: string): PatternDiagnosis {
  const fullMatch = tryExec(pattern, sms);
  if (fullMatch) {
    return { matched: true, groups: fullMatch.groups ?? {} };
  }

  const segments = parsePatternSegments(pattern);
  if (segments.length === 0) {
    return {
      matched: false,
      failure: { segmentIndex: 0, segmentKind: 'literal', segmentLabel: pattern, matchedPrefix: '' },
    };
  }

  // Grow the prefix segment-by-segment to find the largest k whose joined
  // pattern still matches somewhere in the string; the first k+1 that fails
  // pins down the failing segment. Known imperfection (best-effort, not a
  // full regex parser): if the last-good segment ends in an unconstrained
  // greedy group (e.g. `(?<to_account>.+)`) with nothing after it in that
  // prefix, match[0] can overshoot past that group's "intended" boundary
  // and swallow the rest of the string — matchedPrefix is still a true,
  // literal substring of what actually matched, just not minimal.
  let lastGoodK = 0;
  let lastGoodMatch: RegExpExecArray | null = null;
  for (let k = 1; k <= segments.length; k++) {
    const partial = segments.slice(0, k).map((s) => s.text).join('');
    const m = tryExec(partial, sms);
    if (!m) break;
    lastGoodK = k;
    lastGoodMatch = m;
  }

  const failingSegment = segments[lastGoodK];
  return {
    matched: false,
    failure: {
      segmentIndex: lastGoodK,
      segmentKind: failingSegment.kind,
      segmentLabel: failingSegment.kind === 'group' ? (failingSegment.name ?? '') : failingSegment.text,
      matchedPrefix: lastGoodMatch ? lastGoodMatch[0] : '',
    },
  };
}
