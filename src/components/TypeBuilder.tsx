import { useState, useEffect, useRef } from 'preact/hooks';
import { Tooltip, Modal, Drawer, Popover } from 'antd';
import { EditOutlined, EyeOutlined, QuestionCircleOutlined, PlusOutlined, CloseOutlined, FileDoneOutlined, LeftOutlined } from '@ant-design/icons';
import { buildPattern, validatePattern, isTokenField, tokenName, extractGroupBody, type Span, type FieldName, type SpanField, type DynamicTokenRef } from '../lib/regex-builder.js';
import { FireflyAccountSelect, type AccountFieldValue } from './FireflyAccountSelect.js';
import { idString, pickedId } from './staged-accounts.js';
import { isPositiveDecimal } from '../lib/splits.js';
import { useIsMobile } from './useIsMobile.js';
import { useSwipeToClose } from './useSwipeToClose.js';
import { selectChevronStyle } from './select-style.js';

interface CardMapping {
  cardLast4: string;
  // HDD-TODO #117 — was a plain Firefly account name string; now either a
  // live Firefly account name or a reference to another card_accounts
  // mapping (a "chain"). Split back into accountName/targetMappingId on
  // save, see the POST /api/card-accounts call below.
  value: AccountFieldValue | null;
}

export interface EditType {
  id: number;
  name: string;
  direction: 'withdrawal' | 'deposit' | 'transfer' | 'dynamic';
  fromAccount: string | null;
  toAccount: string | null;
  // HDD-TODO #117 — mutually exclusive with fromAccount/toAccount
  // respectively (exactly one of the pair set per side).
  fromAccountMappingId: number | null;
  toAccountMappingId: number | null;
  // #262 — Firefly ids of fromAccount/toAccount when picked from the live list.
  fromAccountId?: number | null;
  toAccountId?: number | null;
  descriptionTemplate: string | null;
  cardResolvesSide: 'source' | 'destination' | 'none';
  staticCurrency: string | null;
  staticAmount: string | null;
  useExternalId: boolean;
  errorIfDuplicateHash: boolean;
  pattern: string;
  // a value of null marks an ignore_N wildcard group (no semantic
  // field), matching buildPattern's BuildResult.fieldMap shape in
  // regex-builder.ts.
  fieldMap: Record<string, string | null>;
}

interface Props {
  bankSlug: string;
  messageId?: number;
  initialSample?: string;
  editType?: EditType;
  onSave: () => void | Promise<void>;
  onCancel: () => void;
  // HDD-TODO #17 — SettingsPopup's Banks pane already places this "one
  // level deeper" inside its own dialog (a Back chevron replaces the old
  // Modal chrome there); TriageTable's "Add to workflow" call site instead
  // opens this as a genuine overlay on top of the full Triage page, which
  // still needs a real Modal. Defaults to the Modal path so that call site
  // is unaffected — only SettingsPopup opts into the inline pane.
  inline?: boolean;
}

const FIELD_NAMES: FieldName[] = ['amount', 'currency', 'date', 'time', 'from_account', 'card', 'available_balance', 'to_account'];

// the taggable set in the picker UI is the 8 semantic fields plus
// 'ignore', a non-singleton wildcard tag (see assignField/removeSpan below).
// Kept separate from FIELD_NAMES: the description-tag inserter further down
// still iterates FIELD_NAMES alone (an ignore span has no extracted value,
// so it makes no sense as a {field} in a description template).
const TAGGABLE_FIELDS: SpanField[] = [...FIELD_NAMES, 'ignore'];

// Exported (HDD-TODO #116) so DiagnoseMatchModal.tsx can reuse the exact
// same human-readable field labels for its "extracted fields" grid instead
// of inventing a second copy of this copy.
export const FIELD_LABEL: Record<SpanField, string> = {
  amount: 'Amount',
  currency: 'Currency',
  date: 'Date',
  time: 'Time',
  from_account: 'From Account',
  card: 'Card',
  available_balance: 'Available balance',
  to_account: 'To Account',
  ignore: 'Ignore / Variable',
};

export const FIELD_COLOR: Record<SpanField, string> = {
  amount: 'var(--color-success)',
  currency: 'var(--color-ember)',
  date: '#5a7b8a',
  time: '#6a5a8a',
  from_account: '#7b6f5a',
  card: '#8a7b5a',
  available_balance: '#4a7b6a',
  to_account: '#9a5a6e',
  // Muted neutral grey, deliberately distinct from the 8 semantic hues above
  // (all of which read as "this carries meaning") — reads as "discard" for
  // a wildcard segment like Example Bank's trailing REF/trace number.
  ignore: '#6b6b6b',
};

// Phase B — a single shared accent for every user-defined named
// token, distinct from both the 8 semantic field hues and ignore's grey.
// Every token gets this same color (the token's own name is what
// disambiguates it in the chip/mark label), rather than assigning each
// registered token its own hue — the registry is open-ended, so there's no
// fixed palette size to draw from.
const TOKEN_COLOR = '#a06fd6';

// A token span's field key IS its display label already (no lookup table
// entry — the registry is open-ended, unlike the 9 static FIELD_LABEL
// keys), so this reads that back out rather than indexing FIELD_LABEL with
// a key it was never populated for. Deleted-token spans (contract: still
// render, label = the raw name) fall out of this for free since the label
// never depended on the token still existing in the registry. isTokenField/
// tokenName are imported from regex-builder — the one owner of the marker
// convention.
function spanLabel(field: SpanField): string {
  return isTokenField(field) ? tokenName(field) : FIELD_LABEL[field];
}

function spanColor(field: SpanField): string {
  return isTokenField(field) ? TOKEN_COLOR : FIELD_COLOR[field];
}

// Drive-by fix (dynamic-token task) — FIELD_COLOR.amount/currency are CSS custom
// properties (var(--color-success)/var(--color-ember)), but every `${color}22`
// alpha-suffix use below assumed a hex literal; appending "22" to a var()
// string produces an invalid CSS color ("var(--color-success)22"), so those
// two marks/buttons rendered with no background tint at all (underline/
// border only) — inconsistent with the other 6 hex-based fields. color-mix
// works identically for both var() and hex inputs, so this single helper
// replaces every `${color}22` call site in this file rather than converting
// the two CSS-var fields to hex. ~13% alpha kept to match the previous
// "22" hex suffix's visual weight.
function tintBackground(color: string): string {
  return `color-mix(in srgb, ${color} 13%, transparent)`;
}

const INPUT_STYLE = {
  width: '100%',
  boxSizing: 'border-box' as const,
  background: '#0a0908',
  border: '1px solid var(--color-border)',
  borderRadius: '4px',
  padding: '8px 10px',
  color: 'var(--color-text)',
  fontSize: '0.875rem',
};

const LABEL_STYLE = {
  display: 'block',
  color: 'var(--color-label)',
  fontSize: '0.75rem',
  marginBottom: '4px',
};

// Item 4 — allowlists derived from Firefly's own transaction-type rules
// (docs.firefly-iii.org/references/firefly-iii/transaction-types), keyed
// by this type's direction. Firefly's account `type` attribute values are
// confirmed live against a real instance (GET /api/v1/accounts): plural
// "liabilities", not "liability" as the docs table's shorthand might
// suggest. Deliberately excludes initial-balance/reconciliation/import
// account types for every direction — those aren't valid transaction
// endpoints a user should pick from this dropdown regardless of direction.
// "cash" is included on both sides by owner decision: real
// history contains a withdrawal to a cash destination (message id 4), and
// the owner chose full visibility over a destination-only exception.
//
// HDD-TODO #36 (owner-confirmed twice via AskUserQuestion) — widened so all
// of asset/expense/revenue/liabilities/cash are selectable in both the
// From and To dropdowns regardless of direction, since account resolution
// no longer gates on a per-type resolves-side setting. Original
// direction-specific entries kept first in their existing order (so "the
// first option stays the default/first"), with whichever of
// asset/expense/revenue weren't already present appended in that fixed
// order.
// 'dynamic' (HDD-TODO #243): union of the three — every type is already offered in all three.
const SOURCE_ACCOUNT_TYPES: Record<'withdrawal' | 'deposit' | 'transfer' | 'dynamic', string[]> = {
  dynamic: ['asset', 'liabilities', 'cash', 'expense', 'revenue'],
  withdrawal: ['asset', 'liabilities', 'cash', 'expense', 'revenue'],
  deposit: ['revenue', 'liabilities', 'cash', 'asset', 'expense'],
  transfer: ['asset', 'liabilities', 'cash', 'expense', 'revenue'],
};
const DESTINATION_ACCOUNT_TYPES: Record<'withdrawal' | 'deposit' | 'transfer' | 'dynamic', string[]> = {
  dynamic: ['asset', 'liabilities', 'cash', 'expense', 'revenue'],
  withdrawal: ['expense', 'liabilities', 'cash', 'asset', 'revenue'],
  deposit: ['asset', 'liabilities', 'cash', 'expense', 'revenue'],
  transfer: ['asset', 'liabilities', 'cash', 'expense', 'revenue'],
};

// Cast type for RegExp match with d-flag indices (ES2022 RegExp.exec with /d flag)
type MatchWithIndices = {
  indices?: { groups?: Record<string, [number, number] | undefined> };
} | null;

function getOffsetsFromSelection(container: HTMLElement): { start: number; end: number } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);

  if (!container.contains(range.commonAncestorContainer)) return null;

  const preRange = document.createRange();
  preRange.setStart(container, 0);
  preRange.setEnd(range.startContainer, range.startOffset);
  const start = preRange.toString().length;
  const end = start + range.toString().length;

  if (start === end) return null;
  return { start, end };
}

// Phase B — GET /api/dynamic-tokens rows. Extends the shared
// DynamicTokenRef (name+shape, owned by regex-builder) with the row id.
interface DynamicToken extends DynamicTokenRef {
  id: number;
}

function reconstructSpans(
  pattern: string,
  fieldMap: Record<string, string | null>,
  sample: string,
  tokens: DynamicToken[],
): Span[] {
  try {
    const m = new RegExp(pattern, 'du').exec(sample) as MatchWithIndices;
    if (!m?.indices?.groups) return [];
    const spans: Span[] = [];
    for (const groupName of Object.keys(fieldMap)) {
      const idx = m.indices.groups[groupName];
      if (!idx) continue;
      const mapped = fieldMap[groupName];
      // Phase B — a tok_N group's fieldMap value is 'token:<name>'
      // (regex-builder.ts's buildPattern). Recover the span's shape from the
      // SAVED pattern's own group body (extractGroupBody) rather than a
      // registry lookup: the registry can be stale, empty (a transiently
      // failed GET would otherwise flip every token span to \S+), or
      // re-aliased by a delete+recreate of the name — and re-saving would
      // then silently broaden the type's capture regex. The pattern is the
      // source of truth for what this type actually captures; the registry
      // is only a fallback for a hand-built/legacy pattern that lacks the
      // group body, and \S+ the last resort. Deleted-token spans still
      // reconstruct (label = the raw name via spanLabel, no registry needed).
      if (mapped !== null && isTokenField(mapped as SpanField)) {
        const shape =
          extractGroupBody(pattern, groupName) ??
          tokens.find(t => `token:${t.name}` === mapped)?.shape ??
          '\\S+';
        spans.push({ start: idx[0], end: idx[1], field: mapped as SpanField, shape });
        continue;
      }
      // An ignore_N group's fieldMap value is null (see regex-builder.ts's
      // buildPattern); the groupName prefix is the other tell, checked too
      // in case fieldMap ever carries a null for some other reason. Either
      // way this reconstructs as an 'ignore' span rather than casting null
      // to FieldName.
      const field: SpanField = mapped === null || groupName.startsWith('ignore_') ? 'ignore' : (mapped as FieldName);
      spans.push({ start: idx[0], end: idx[1], field });
    }
    return spans;
  } catch {
    return [];
  }
}

export function TypeBuilder({ bankSlug, initialSample = '', editType, onSave, onCancel, inline = false }: Props) {
  const isMobile = useIsMobile();
  // HDD-TODO #49 — mounted only while open. Scope class applied to this
  // Drawer's body below so it doesn't also close a *parent* Drawer (e.g.
  // Settings) when this is opened as a nested bottom sheet on top of it.
  const swipeScopeClass = useSwipeToClose(isMobile, onCancel);
  // Back chevron (inline mode only) — reverses ak-settings-pane-in instead
  // of hard-unmounting on click. onCancel actually removes this component
  // from SettingsPopup's tree, so it has to fire *after* the exit animation
  // plays, not before — 180ms matches ak-pane-slide-out's duration below.
  const [closing, setClosing] = useState(false);
  function handleBack() {
    setClosing(true);
    setTimeout(onCancel, 180);
  }
  const [sample, setSample] = useState(editType ? (initialSample || '') : initialSample);
  const [spans, setSpans] = useState<Span[]>([]);
  const [pendingRange, setPendingRange] = useState<{ start: number; end: number } | null>(null);
  const [tagError, setTagError] = useState<string | null>(null);
  // Item 9.4 — the textarea and the highlighted tagging view used to
  // render simultaneously once any sample text existed (confirmed live:
  // both showed the identical text stacked on top of each other, jarring
  // and easy to mistake for a duplicate field). Now mutually exclusive:
  // raw text entry until a paste commits it, then the tagging view alone,
  // with an explicit way back for corrections.
  const [rawEditMode, setRawEditMode] = useState(!initialSample && !editType);
  const [name, setName] = useState(editType?.name ?? '');
  const [direction, setDirection] = useState<'withdrawal' | 'deposit' | 'transfer' | 'dynamic'>(editType?.direction ?? 'withdrawal');
  // HDD-TODO #117 — seeded from whichever of the mapping-id/plain-string
  // pair is actually set (mapping-id wins if somehow both were present,
  // matching the mutual-exclusivity the backend enforces on save).
  const [fromAccountValue, setFromAccountValue] = useState<AccountFieldValue | null>(
    editType?.fromAccountMappingId != null ? { kind: 'mapping', mappingId: editType.fromAccountMappingId }
      : editType?.fromAccount ? { kind: 'firefly', name: editType.fromAccount, id: idString(editType.fromAccountId) }
      : null,
  );
  const [toAccountValue, setToAccountValue] = useState<AccountFieldValue | null>(
    editType?.toAccountMappingId != null ? { kind: 'mapping', mappingId: editType.toAccountMappingId }
      : editType?.toAccount ? { kind: 'firefly', name: editType.toAccount, id: idString(editType.toAccountId) }
      : null,
  );
  const [descriptionTemplate, setDescriptionTemplate] = useState(editType?.descriptionTemplate ?? '');
  const descriptionInputRef = useRef<HTMLInputElement>(null);

  function insertDescriptionTag(field: FieldName | 'sms') {
    const tag = `{${field}}`;
    const el = descriptionInputRef.current;
    const start = el?.selectionStart ?? descriptionTemplate.length;
    const end = el?.selectionEnd ?? descriptionTemplate.length;
    const next = descriptionTemplate.slice(0, start) + tag + descriptionTemplate.slice(end);
    setDescriptionTemplate(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + tag.length, start + tag.length);
    });
  }
  const [cardResolvesSide, setCardResolvesSide] = useState<'source' | 'destination' | 'none'>(editType?.cardResolvesSide ?? 'none');
  const [staticCurrency, setStaticCurrency] = useState(editType?.staticCurrency ?? '');
  const [staticAmount, setStaticAmount] = useState(editType?.staticAmount ?? '');
  const [useExternalId, setUseExternalId] = useState(editType?.useExternalId ?? false);
  const [errorIfDuplicateHash, setErrorIfDuplicateHash] = useState(editType?.errorIfDuplicateHash ?? false);
  const [cardMappings, setCardMappings] = useState<CardMapping[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const textRef = useRef<HTMLDivElement>(null);

  // Phase B — the token registry, loaded once per mount so the tag
  // picker can offer each registered token as its own assignable tag
  // alongside the 8 semantic fields and 'ignore'.
  const [tokens, setTokens] = useState<DynamicToken[]>([]);
  const [tokensLoaded, setTokensLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/dynamic-tokens')
      .then(res => (res.ok ? res.json() : []))
      .then((data: DynamicToken[]) => { if (!cancelled) setTokens(data); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setTokensLoaded(true); });
    return () => { cancelled = true; };
  }, []);

  // Currency-overrides registry — same "user-editable, no redeploy" idea as
  // the token registry above. Fed into buildPattern() below so the currency
  // field's tagging generalizes a new SMS-spelled currency name into an
  // alternation instead of freezing to one sample's literal text. Only the
  // raw text strings are needed here (buildPattern infers the field's own
  // regex from the tagged sample text, not from a per-span shape override),
  // so this doesn't need the reconstructSpans treatment tokens gets above.
  const [currencyNames, setCurrencyNames] = useState<string[]>([]);
  const [currencyOverridesLoaded, setCurrencyOverridesLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/currency-overrides')
      .then(res => (res.ok ? res.json() : []))
      .then((data: { rawText: string }[]) => { if (!cancelled) setCurrencyNames(data.map(c => c.rawText)); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setCurrencyOverridesLoaded(true); });
    return () => { cancelled = true; };
  }, []);

  // Reconstruct spans from stored pattern when opening in edit mode. Gated
  // on tokensLoaded (not just mount) — a token span's shape (needed for
  // re-save) comes from the registry fetched above, and that fetch is
  // async, so reconstructing before it resolves would treat every token
  // span as if its token had been deleted (shape falls back to '\S+'
  // instead of whatever custom shape it actually has). tokensLoaded flips
  // exactly once per mount (true whether the fetch succeeded or failed),
  // so this still only ever runs once for a given editType/sample.
  useEffect(() => {
    if (editType && sample && tokensLoaded) {
      setSpans(reconstructSpans(editType.pattern, editType.fieldMap, sample, tokens));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokensLoaded]);

  const hasCard = spans.some(s => s.field === 'card');
  const isEditing = !!editType;

  // Gated on currencyOverridesLoaded — same race-condition care as
  // tokensLoaded above. Without it, a save landing before the registry
  // fetch resolves would build (and persist) a pattern with an empty
  // currencyNames list, freezing whatever currency spelling happened to be
  // in the sample as a literal instead of generalizing it into the
  // alternation the loaded registry would have produced.
  // #205 — a valid Fixed amount lets a type save with zero tagged spans
  // (literal-only pattern, empty fieldMap), e.g. an eStatement SMS.
  const hasFixedAmount = staticAmount.trim() !== '' && isPositiveDecimal(staticAmount.trim());
  const builtPattern = sample && (spans.length > 0 || hasFixedAmount) && currencyOverridesLoaded ? (() => {
    try { return buildPattern(sample, spans, currencyNames); } catch { return null; }
  })() : null;

  const validation = builtPattern && sample
    ? validatePattern(builtPattern.pattern, sample, spans)
    : null;

  // Shared by onMouseUp (desktop mouse-drag release) and the selectionchange
  // effect below (mobile long-press + selection-handle drag). Split out so
  // both paths apply the exact same offset math and whitespace-only-
  // selection rejection (item 9.3).
  function commitSelection() {
    setTagError(null);
    if (!textRef.current) return;
    const offsets = getOffsetsFromSelection(textRef.current);
    if (!offsets) { setPendingRange(null); return; }
    const start = Math.max(0, Math.min(offsets.start, sample.length));
    const end = Math.max(0, Math.min(offsets.end, sample.length));
    if (start === end) { setPendingRange(null); return; }
    // A double-click landing on/near a word boundary can select nothing but
    // whitespace (confirmed via live testing — this is the root cause behind
    // item 9.3's "no match" report: a whitespace or partial-word selection
    // tagged as a field either silently corrupts the pattern or, for the
    // fixed-width card/account fields below, makes it structurally unable
    // to match its own source text). Reject it before the tag picker even
    // opens rather than accepting a selection with nothing meaningful in it.
    if (sample.slice(start, end).trim().length === 0) { setPendingRange(null); return; }
    setPendingRange({ start, end });
  }

  function onMouseUp() {
    commitSelection();
  }

  // Mobile long-press + drag-handle text selection does not reliably fire a
  // 'mouseup' event on the container (confirmed live: highlighting sample
  // text on a phone opened only Android's native Copy/Share toolbar — the
  // tag picker never appeared, since onMouseUp alone never ran). 'selectionchange'
  // on `document` is the standards-based, cross-browser way to detect a
  // settled selection regardless of mouse vs. touch/handle-drag input;
  // getOffsetsFromSelection already guards `container.contains(...)`, so this
  // is a no-op for any selection elsewhere on the page. Only attached while
  // the tagging view is actually showing (sample present, not raw-edit mode).
  useEffect(() => {
    if (!sample || rawEditMode) return;
    function onSelectionChange() {
      if (!textRef.current) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
      if (!textRef.current.contains(sel.getRangeAt(0).commonAncestorContainer)) return;
      commitSelection();
    }
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sample, rawEditMode]);

  // shape is only ever passed for a token tag (the registry row's own
  // shape, so a re-save reproduces the same capture regex rather than
  // falling back to \S+) — the 8 semantic fields infer their shape from
  // the sample text instead (fieldPattern in regex-builder.ts), and
  // 'ignore' has no registry to draw one from.
  function assignField(field: SpanField, shape?: string) {
    if (!pendingRange) return;
    const text = sample.slice(pendingRange.start, pendingRange.end);
    // Card becomes a fixed-width \d{N} pattern (regex-builder.ts) — a
    // selection that isn't pure digits (e.g. grabbing part of a masked
    // "XXXX" prefix along with the real digits) produces a pattern that
    // can never match its own source text. Catch it here with a clear
    // reason instead of letting it through to a cryptic "no match" later.
    if (field === 'card' && !/^\d+$/.test(text)) {
      setTagError(`"${text}" isn't digits-only — ${FIELD_LABEL[field]} needs a purely numeric selection.`);
      return;
    }
    // from_account used to mean only a masked account number (digit + no
    // letters, guarding against accidentally grabbing part of adjacent
    // free text). HDD-TODO #36 merged the old account/merchant tags into
    // from_account/to_account, and #92's Card Reversal type legitimately
    // tags free-text merchant/payee text (e.g. "ONLINE*PAYMENTS TEMP") as
    // from_account — so that shape restriction no longer holds and was
    // dropped here and from card-accounts.ts's POST validation together.
    setSpans(prev => {
      // the 8 semantic fields stay singleton (tagging a new
      // selection replaces any existing span for that field, same as
      // before). 'ignore' is NOT singleton — a type may carry several
      // wildcard segments (e.g. more than one variable trace number in the
      // same SMS), so tagging always ADDS a span rather than replacing.
      if (field === 'ignore') {
        return [...prev, { ...pendingRange, field, ...(shape ? { shape } : {}) }];
      }
      // Phase B — a named token is singleton PER NAME: a type may
      // tag several DISTINCT tokens, but the same token twice makes no sense
      // — token_values is keyed by name, so a second `token:ref` span would
      // just clobber the first's captured value in classify.ts's
      // projectTokens (last group wins). Replace any existing span of the
      // same token, keeping other tokens, then add — carrying the registry
      // row's shape along.
      if (isTokenField(field)) {
        return [
          ...prev.filter(s => s.field !== field),
          { ...pendingRange, field, ...(shape ? { shape } : {}) },
        ];
      }
      return [
        ...prev.filter(s => s.field !== field),
        { ...pendingRange, field },
      ];
    });
    setPendingRange(null);
    setTagError(null);
    window.getSelection()?.removeAllRanges();
  }

  // targets the specific span by its own start/end rather than
  // "the span for this field", since multiple ignore spans can share the
  // same field value. Works identically for the 8 singleton fields too
  // (each has exactly one span, so matching by position is equivalent to
  // matching by field there).
  function removeSpan(span: Span) {
    setSpans(prev => prev.filter(s => !(s.start === span.start && s.end === span.end)));
  }

  function renderSampleText() {
    if (!sample) return null;
    const sorted = [...spans].sort((a, b) => a.start - b.start);
    const parts: preact.VNode[] = [];
    let pos = 0;

    for (const span of sorted) {
      if (pos < span.start) {
        parts.push(<span key={`t${pos}`}>{sample.slice(pos, span.start)}</span>);
      }
      const color = spanColor(span.field);
      parts.push(
        <mark
          key={`s${span.start}`}
          title={`${spanLabel(span.field)} — click to remove`}
          onClick={(e: MouseEvent) => { e.preventDefault(); removeSpan(span); }}
          style={{
            background: tintBackground(color),
            borderBottom: `2px solid ${color}`,
            borderRadius: '2px',
            cursor: 'pointer',
            color: 'inherit',
            padding: '1px 0',
          }}
        >
          {sample.slice(span.start, span.end)}
        </mark>
      );
      pos = span.end;
    }
    if (pos < sample.length) {
      parts.push(<span key={`t${pos}`}>{sample.slice(pos)}</span>);
    }
    return parts;
  }

  async function handleSave() {
    if (!sample || !name || !direction || !builtPattern || !validation?.ok) return;
    setSaving(true);
    setSaveError(null);

    try {
      const url = isEditing ? `/api/message-types/${editType!.id}` : '/api/message-types';
      const method = isEditing ? 'PUT' : 'POST';

      const payload: Record<string, unknown> = {
        name,
        pattern: builtPattern.pattern,
        fieldMap: builtPattern.fieldMap,
        fromAccount: fromAccountValue?.kind === 'firefly' ? fromAccountValue.name : null,
        fromAccountMappingId: fromAccountValue?.kind === 'mapping' ? fromAccountValue.mappingId : null,
        fromAccountId: pickedId(fromAccountValue),
        toAccount: toAccountValue?.kind === 'firefly' ? toAccountValue.name : null,
        toAccountMappingId: toAccountValue?.kind === 'mapping' ? toAccountValue.mappingId : null,
        toAccountId: pickedId(toAccountValue),
        descriptionTemplate: descriptionTemplate || null,
        cardResolvesSide: hasCard ? cardResolvesSide : 'none',
        direction,
        staticCurrency: staticCurrency.trim().toUpperCase() || null,
        staticAmount: staticAmount.trim() || null,
        useExternalId,
        errorIfDuplicateHash,
        sampleSms: sample,
      };
      if (!isEditing) payload.bankSlug = bankSlug;

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const text = await res.text();
        setSaveError(`Server error: ${text}`);
        return;
      }

      await res.json();

      // Persist new card mappings (create-mode only — edit mode manages them separately)
      if (!isEditing && hasCard && cardMappings.length > 0) {
        await Promise.all(cardMappings
          .filter(m => m.cardLast4 && m.value)
          .map(m => fetch('/api/card-accounts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              bankSlug,
              kind: 'card',
              identifier: m.cardLast4,
              accountName: m.value!.kind === 'firefly' ? m.value!.name : null,
              targetMappingId: m.value!.kind === 'mapping' ? m.value!.mappingId : null,
              accountId: pickedId(m.value),
            }),
          }))
        );
      }

      await onSave();
    } catch (err) {
      setSaveError(String(err));
    } finally {
      setSaving(false);
    }
  }

  const staticAmountInvalid = staticAmount.trim() !== '' && !isPositiveDecimal(staticAmount.trim());
  const canSave = !!sample && !!name && !!direction && (spans.length > 0 || hasFixedAmount)
    && !!validation?.ok && !saving && !staticAmountInvalid;

  const title = `${isEditing ? 'Edit' : 'New'} message type — ${bankSlug}`;

  const body = (
    <>
        {/* HDD-TODO #159 — moved above Sample SMS (was paired with Direction
            in the metadata grid below, which now starts with Direction
            alone — see that grid's own comment for why it doesn't need
            rebalancing beyond that). */}
        <div style={{ marginBottom: '20px' }}>
          <label style={LABEL_STYLE}>Name *</label>
          <input
            type="text"
            value={name}
            onInput={(e: Event) => setName((e.target as HTMLInputElement).value)}
            placeholder="e.g. Card purchase"
            style={INPUT_STYLE}
          />
        </div>

        {/* Sample SMS */}
        <div style={{ marginBottom: '20px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <label style={{ ...LABEL_STYLE, marginBottom: 0 }}>
              Sample SMS — select text then click a field type to tag it
            </label>
            {sample && (
              <Tooltip title={rawEditMode ? 'Preview tagged text' : 'Edit sample text'}>
                <button
                  onClick={() => setRawEditMode(v => !v)}
                  style={{
                    background: 'none', border: 'none', color: 'var(--color-muted)', cursor: 'pointer',
                    fontSize: '0.9rem', padding: '2px 4px', display: 'flex', alignItems: 'center',
                  }}
                >
                  {rawEditMode ? <EyeOutlined /> : <EditOutlined />}
                </button>
              </Tooltip>
            )}
          </div>
          {!isEditing && rawEditMode && (
            <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '4px 0 8px' }}>
              Tip: please use a transaction that has spaces in shop names — it's the best way to
              confirm the Merchant tag handles multi-word names correctly.
            </p>
          )}
          {rawEditMode && (
            <textarea
              value={sample}
              onInput={(e: Event) => {
                setSample((e.target as HTMLTextAreaElement).value);
                setSpans([]);
              }}
              onPaste={(e: ClipboardEvent) => {
                const text = e.clipboardData?.getData('text/plain');
                if (text) {
                  e.preventDefault();
                  setSample(text);
                  setSpans([]);
                  setRawEditMode(false);
                }
              }}
              placeholder="Paste an SMS message here…"
              dir="auto"
              rows={3}
              style={{
                // HDD-TODO #80/revised — SMS body text uses the user's
                // chosen Arabic font (--font-arabic), not applied via
                // --font-family app-wide.
                ...INPUT_STYLE, fontFamily: 'var(--font-arabic), var(--font-mono, monospace), var(--font-arabic-fallback)', fontWeight: 'var(--font-weight-arabic, 400)',
                resize: 'vertical', margin: '8px 0', display: 'block',
              }}
            />
          )}
          {sample && !rawEditMode && (
            <div
              ref={textRef}
              onMouseUp={onMouseUp}
              dir="auto"
              className="ak-sms-text"
              style={{
                background: '#0a0908', border: '1px solid var(--color-border)', borderRadius: '4px',
                padding: '10px 12px', fontSize: '0.875rem', lineHeight: '1.7', marginTop: '8px',
                userSelect: 'text', cursor: 'text', whiteSpace: 'pre-wrap',
                wordBreak: 'break-word', minHeight: '60px', color: 'var(--color-text)',
              }}
            >
              {renderSampleText()}
            </div>
          )}
        </div>

        {/* Field type picker */}
        {pendingRange && sample && (
          <div style={{
            background: '#1a1815', border: '1px solid var(--color-ember)', borderRadius: '6px',
            padding: '12px', marginBottom: '16px',
          }}>
            <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '0 0 8px' }}>
              Tag selection <strong style={{ color: 'var(--color-text)', fontFamily: 'monospace' }}>
                "{sample.slice(pendingRange.start, pendingRange.end)}"
              </strong> as:
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {TAGGABLE_FIELDS.map(field => (
                <button
                  key={field}
                  onClick={() => assignField(field)}
                  style={{
                    padding: '5px 12px', borderRadius: '4px',
                    border: `1px solid ${FIELD_COLOR[field]}`,
                    background: tintBackground(FIELD_COLOR[field]),
                    color: FIELD_COLOR[field],
                    cursor: 'pointer', fontSize: '0.8rem',
                  }}
                >
                  {FIELD_LABEL[field]}
                </button>
              ))}
              {/* Phase B — each registered dynamic token is its own
                  assignable tag, alongside the 8 semantic fields and
                  'ignore' above. Shares TOKEN_COLOR (a single accent) rather
                  than one hue per token — the registry is open-ended. */}
              {tokens.map(token => (
                <button
                  key={`token:${token.name}`}
                  onClick={() => assignField(`token:${token.name}`, token.shape)}
                  style={{
                    padding: '5px 12px', borderRadius: '4px',
                    border: `1px solid ${TOKEN_COLOR}`,
                    background: tintBackground(TOKEN_COLOR),
                    color: TOKEN_COLOR,
                    cursor: 'pointer', fontSize: '0.8rem',
                  }}
                >
                  {token.name}
                </button>
              ))}
              <button
                onClick={() => { setPendingRange(null); setTagError(null); }}
                style={{
                  padding: '5px 12px', borderRadius: '4px',
                  border: '1px solid var(--color-border)', background: 'transparent',
                  color: 'var(--color-muted)', cursor: 'pointer', fontSize: '0.8rem',
                  display: 'inline-flex', alignItems: 'center', gap: '4px',
                }}
              >
                <CloseOutlined /> Cancel
              </button>
            </div>
            {tagError && (
              <p style={{ color: '#c05040', fontSize: '0.75rem', margin: '8px 0 0' }}>
                {tagError}
              </p>
            )}
          </div>
        )}

        {/* Tagged spans summary */}
        {spans.length > 0 && (
          <div style={{ marginBottom: '16px', display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {spans.map(span => (
              <span
                // span.field alone isn't unique (multiple ignore
                // spans share the field value 'ignore'); start is, since
                // spans never overlap.
                key={`${span.field}-${span.start}`}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: '4px',
                  padding: '3px 10px', borderRadius: '12px',
                  border: `1px solid ${spanColor(span.field)}`,
                  color: spanColor(span.field), fontSize: '0.75rem',
                }}
              >
                {spanLabel(span.field)}
                <button
                  onClick={() => removeSpan(span)}
                  style={{
                    background: 'none', border: 'none', padding: 0,
                    color: 'inherit', cursor: 'pointer', lineHeight: 1, fontSize: '0.9rem',
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Pattern preview */}
        {builtPattern && (
          <div style={{ marginBottom: '20px' }}>
            <label style={LABEL_STYLE}>Generated pattern</label>
            <div style={{
              background: '#0a0908', border: `1px solid ${validation?.ok ? 'var(--color-success)' : 'var(--color-danger)'}`,
              borderRadius: '4px', padding: '10px 12px',
              fontFamily: 'monospace', fontSize: '0.8rem',
              color: validation?.ok ? '#9fd08a' : '#c05040',
              wordBreak: 'break-all',
            }}>
              {builtPattern.pattern}
            </div>
            {validation && !validation.ok && (
              <div style={{ color: '#c05040', fontSize: '0.75rem', marginTop: '4px' }}>
                {validation.errors.map(e =>
                  <div key={e.field}>
                    {e.field}: expected "{e.expected}", got "{e.got ?? '(missing)'}"
                  </div>
                )}
              </div>
            )}
            {validation?.ok && (
              <div style={{ color: 'var(--color-success)', fontSize: '0.75rem', marginTop: '4px' }}>
                ✓ Pattern matches all tagged fields
              </div>
            )}
          </div>
        )}

        <hr style={{ border: 'none', borderTop: '1px solid var(--color-border)', margin: '20px 0' }} />

        {/* Type metadata form */}
        {/* HDD-TODO #50 — 'isMobile ? "1fr" : ...' alone still overflowed:
            grid items (like flex items) default to min-width: auto, i.e.
            they refuse to shrink below their content's min-content size. The
            From/To Account fields' FireflyAccountSelect trigger has a
            nowrap, non-ellipsizing-until-constrained placeholder ("Leave
            blank to resolve from the To Account tag"), so the single 1fr
            track grew to fit that text's full intrinsic width (~447px)
            instead of the 390px viewport. minmax(0, 1fr) caps the track at
            the actually-available space regardless of content, which also
            lets the trigger's own text-overflow: ellipsis kick in properly
            once it has a real width to clip against. Mobile-only — desktop's
            720px modal never hit this, so its '1fr 1fr' stays untouched. */}
        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
          <div>
            <label style={{ ...LABEL_STYLE, display: 'flex', alignItems: 'center', gap: '4px' }}>
              Direction *
              <Popover
                trigger="click"
                title="Direction"
                content={
                  <div style={{ maxWidth: 320, fontSize: '0.8rem', lineHeight: 1.6 }}>
                    <p style={{ margin: '0 0 8px' }}>
                      <strong>Withdrawal:</strong> From an asset account (or a liability) to an expense
                      account or a liability, e.g. a card payment from your current account to your
                      credit card.
                    </p>
                    <p style={{ margin: '0 0 8px' }}>
                      <strong>Deposit:</strong> From a revenue account, or from a liability, to an asset
                      account (or a liability), e.g. a salary.
                    </p>
                    <p style={{ margin: '0 0 8px' }}>
                      <strong>Transfer:</strong> Between your asset accounts, or between your liabilities.
                    </p>
                    <p style={{ margin: 0 }}>
                      <strong>Dynamic:</strong> Ashkeeper picks one of the above from the From and To
                      accounts: both yours → Transfer, or Withdrawal from an asset to a liability; yours
                      → expense or a new name → Withdrawal; revenue or a new name → yours → Deposit. If
                      neither side is yours, the message waits in Review.
                    </p>
                  </div>
                }
              >
                <QuestionCircleOutlined style={{ color: 'var(--color-muted)', cursor: 'pointer' }} />
              </Popover>
            </label>
            <select
              value={direction}
              onChange={(e: Event) => setDirection((e.target as HTMLSelectElement).value as typeof direction)}
              style={selectChevronStyle({ ...INPUT_STYLE })}
            >
              <option value="withdrawal">Withdrawal</option>
              <option value="deposit">Deposit</option>
              <option value="transfer">Transfer</option>
              <option value="dynamic">Dynamic</option>
            </select>
          </div>
          <div>
            <label style={LABEL_STYLE}>From Account</label>
            {/* HDD-TODO #81 — allowCustom: a typed name that isn't in the
                Firefly list yet is accepted as-is (source_name is a free
                string on post — see FireflyAccountSelect.tsx's own comment
                on the prop). Firefly auto-creates the matching account type
                (e.g. a revenue account for an unmatched deposit source) the
                first time a transaction actually posts with that name. */}
            <FireflyAccountSelect
              value={fromAccountValue}
              onChange={setFromAccountValue}
              placeholder="e.g. Main Card"
              types={SOURCE_ACCOUNT_TYPES[direction]}
              grouped
              allowCustom
              showMappingTab
              bankSlug={bankSlug}
            />
          </div>
          <div>
            <label style={LABEL_STYLE}>To Account</label>
            <FireflyAccountSelect
              value={toAccountValue}
              onChange={setToAccountValue}
              placeholder="Leave blank to resolve from the To Account tag"
              types={DESTINATION_ACCOUNT_TYPES[direction]}
              grouped
              allowCustom
              showMappingTab
              bankSlug={bankSlug}
            />
          </div>
        </div>

        {/* Item 9.2 — reordered: identity (above) -> money flow (card
            resolve side + mappings, right where source/destination were
            just set) -> extraction fallbacks (static currency, date/time
            source — decisions about how fields get filled in) ->
            presentation (description, which can reference any of those
            fields via tags) -> behavior toggles (track balance, external
            id) last, since they're the least commonly touched. */}

        {/* Card resolve side — shown only when a card is tagged. HDD-TODO
            #36 dropped the equivalent account-side control entirely: an
            account tag now always resolves a fixed side (from_account ->
            source, to_account -> destination, see resolve-accounts.ts), so
            there's nothing left for this dropdown to cross-disable against. */}
        {hasCard && (
          <div style={{ marginBottom: '16px', display: 'flex', gap: '20px', flexWrap: 'wrap' }}>
            <div>
              <label style={LABEL_STYLE}>Card resolves account on side</label>
              <select
                value={cardResolvesSide}
                onChange={(e: Event) => setCardResolvesSide((e.target as HTMLSelectElement).value as typeof cardResolvesSide)}
                style={selectChevronStyle({ ...INPUT_STYLE, width: 'auto' })}
              >
                <option value="source">Source</option>
                <option value="destination">Destination</option>
                <option value="none">None</option>
              </select>
            </div>
          </div>
        )}

        {/* Card account mappings — create mode only */}
        {!isEditing && hasCard && (
          <div style={{ marginBottom: '20px' }}>
            <label style={LABEL_STYLE}>
              Card → account mappings
              <span style={{ color: 'var(--color-border)', marginLeft: '8px' }}>(last 4 digits → Firefly account name)</span>
            </label>
            {cardMappings.map((m, i) => (
              <div key={i} style={{ display: 'flex', gap: '8px', marginBottom: '6px', alignItems: 'center' }}>
                <input
                  type="text"
                  value={m.cardLast4}
                  maxLength={4}
                  placeholder="1234"
                  onInput={(e: Event) => {
                    const v = (e.target as HTMLInputElement).value;
                    setCardMappings(ms => ms.map((x, j) => j === i ? { ...x, cardLast4: v } : x));
                  }}
                  style={{ ...INPUT_STYLE, width: '80px', flexShrink: 0 }}
                />
                <span style={{ color: 'var(--color-muted)', fontSize: '0.875rem' }}>→</span>
                <div style={{ flex: 1 }}>
                  <FireflyAccountSelect
                    value={m.value}
                    onChange={(v) => setCardMappings(ms => ms.map((x, j) => j === i ? { ...x, value: v } : x))}
                    placeholder="Account name in Firefly"
                    types={['asset', 'liabilities']}
                    showMappingTab
                    bankSlug={bankSlug}
                  />
                </div>
                <button
                  onClick={() => setCardMappings(ms => ms.filter((_, j) => j !== i))}
                  style={{
                    background: 'none', border: '1px solid var(--color-border)', borderRadius: '4px',
                    color: 'var(--color-muted)', cursor: 'pointer', padding: '6px 10px', fontSize: '0.8rem',
                  }}
                >
                  ×
                </button>
              </div>
            ))}
            <button
              onClick={() => setCardMappings(ms => [...ms, { cardLast4: '', value: null }])}
              style={{
                background: 'none', border: '1px solid var(--color-border)', borderRadius: '4px',
                color: 'var(--color-muted)', cursor: 'pointer', padding: '5px 12px', fontSize: '0.8rem',
                display: 'inline-flex', alignItems: 'center', gap: '4px',
              }}
            >
              <PlusOutlined /> Add mapping
            </button>
          </div>
        )}

        {/* Item 9.9 — fallback, not an override: only used when the
            pattern captures no currency at all (a bank whose SMS never
            states one). */}
        <div style={{ marginBottom: '16px' }}>
          <label style={LABEL_STYLE}>Static currency</label>
          <input
            type="text"
            value={staticCurrency}
            onInput={(e: Event) => setStaticCurrency((e.target as HTMLInputElement).value)}
            placeholder="e.g. JOD — leave blank if the SMS always states one"
            maxLength={3}
            style={{ ...INPUT_STYLE, width: '160px' }}
          />
          <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
            Used only when the sample has no Currency tag — an actual tagged currency
            always wins over this.
          </p>
        </div>

        {/* HDD-TODO #205 — fallback, not an override: only used when the
            pattern captures no Amount (e.g. an eStatement SMS that posts a
            fixed bank commission). */}
        <div style={{ marginBottom: '16px' }}>
          <label style={LABEL_STYLE}>Fixed amount</label>
          <input
            type="text"
            inputMode="decimal"
            value={staticAmount}
            onInput={(e: Event) => setStaticAmount((e.target as HTMLInputElement).value)}
            placeholder="e.g. 3.5 — leave blank to use the Amount tag"
            aria-invalid={staticAmountInvalid}
            style={{ ...INPUT_STYLE, width: '160px' }}
          />
          {staticAmountInvalid && (
            <p style={{ color: 'var(--color-danger)', fontSize: '0.75rem', margin: '6px 0 0' }}>
              Enter a positive number, e.g. 3.5.
            </p>
          )}
          <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
            Used only when the sample has no Amount tag — a tagged amount always wins.
          </p>
        </div>

        <div style={{ marginBottom: '16px' }}>
          <label style={LABEL_STYLE}>Description</label>
          <input
            ref={descriptionInputRef}
            type="text"
            value={descriptionTemplate}
            onInput={(e: Event) => setDescriptionTemplate((e.target as HTMLInputElement).value)}
            placeholder={`Leave blank to use the type name ("${name || 'Card purchase'}")`}
            dir="auto"
            style={INPUT_STYLE}
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '6px' }}>
            {FIELD_NAMES.map(field => (
              <button
                key={field}
                type="button"
                onClick={() => insertDescriptionTag(field)}
                style={{
                  border: `1px solid ${FIELD_COLOR[field]}`, background: tintBackground(FIELD_COLOR[field]),
                  color: FIELD_COLOR[field], borderRadius: '4px', padding: '2px 8px',
                  fontSize: '0.7rem', cursor: 'pointer',
                }}
              >
                +{FIELD_LABEL[field]}
              </button>
            ))}
            <button
              type="button"
              onClick={() => insertDescriptionTag('sms')}
              style={{
                border: '1px solid var(--color-muted)', background: '#8a817722',
                color: 'var(--color-muted)', borderRadius: '4px', padding: '2px 8px',
                fontSize: '0.7rem', cursor: 'pointer',
              }}
            >
              +SMS body
            </button>
          </div>
          <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
            Static text, tags like <code>{'{to_account}'}</code>, or a mix — tags resolve from
            this message's extracted fields at post time, and <code>{'{sms}'}</code> resolves to
            the full raw SMS text. A tag with nothing extracted for it is dropped rather than
            posted literally.
          </p>
        </div>

        <div style={{ marginBottom: '20px' }}>
          <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: 0 }}>
            Auto-approve is a separate, deliberate action — set it from the "Auto Approve" button
            on this type in the Message types list, after you've seen it match correctly at least once.
          </p>
        </div>

        {/* Item 9.11 — Firefly's own external_id, set to the Ashkeeper
            message id. Purely a stored reference on Firefly's side, not a
            dedup key — see errorIfDuplicateHash below for that. */}
        <div style={{ marginBottom: '20px' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', color: 'var(--color-text)', fontSize: '0.875rem' }}>
            <input
              type="checkbox"
              checked={useExternalId}
              onChange={(e: Event) => setUseExternalId((e.target as HTMLInputElement).checked)}
            />
            Send Firefly external ID
          </label>
          <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
            Adds Ashkeeper's message id as Firefly's own external_id field — a stored reference
            on Firefly's side, useful for cross-checking, but not itself a duplicate check.
          </p>
        </div>

        {/* Firefly's error_if_duplicate_hash: Firefly always computes a
            content hash over every transaction it stores; this asks it to
            reject (422) a POST whose hash matches an existing one instead
            of creating a second transaction. Opt-in per type, not global —
            two genuinely separate but identical-looking transactions
            (same amount/date/description/accounts) would also get
            rejected, so this is a real tradeoff, not a strict upgrade. */}
        <div style={{ marginBottom: '20px' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', color: 'var(--color-text)', fontSize: '0.875rem' }}>
            <input
              type="checkbox"
              checked={errorIfDuplicateHash}
              onChange={(e: Event) => setErrorIfDuplicateHash((e.target as HTMLInputElement).checked)}
            />
            Error on duplicate hash
          </label>
          <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
            Firefly rejects the post instead of creating a transaction if its own content hash
            matches one already in your ledger. Two separate but identical-looking transactions
            (same amount, date, description, and accounts) would also be rejected — enable only
            where that's an acceptable tradeoff.
          </p>
        </div>

        {saveError && (
          <div style={{ color: '#c05040', fontSize: '0.8rem', marginBottom: '12px' }}>
            {saveError}
          </div>
        )}

        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
          <button
            onClick={onCancel}
            style={{
              padding: '8px 16px', border: '1px solid var(--color-border)', borderRadius: '4px',
              background: 'transparent', color: 'var(--color-muted)', cursor: 'pointer',
              display: 'inline-flex', alignItems: 'center', gap: '6px',
            }}
          >
            <CloseOutlined /> Cancel
          </button>
          <button
            onClick={() => void handleSave()}
            disabled={!canSave}
            style={{
              padding: '8px 16px', border: 'none', borderRadius: '4px',
              background: canSave ? 'var(--color-ember)' : 'var(--color-border)',
              color: canSave ? 'var(--color-bg)' : 'var(--color-muted)',
              cursor: canSave ? 'pointer' : 'not-allowed',
              fontWeight: 500,
              display: 'inline-flex', alignItems: 'center', gap: '6px',
            }}
          >
            <FileDoneOutlined /> {saving ? 'Saving…' : isEditing ? 'Save changes' : 'Save type'}
          </button>
        </div>
    </>
  );

  if (isMobile) {
    return (
      <Drawer
        open
        onClose={onCancel}
        placement="bottom"
        title={title}
        size="90%"
        styles={{
          // colorBgElevated is intentionally translucent (rgba, 90% alpha) —
          // fine for a centered desktop Modal dimmed by its mask, but once
          // this sheet sits flush against page content the transparency
          // lets content behind it bleed through. Force opaque here.
          section: { borderRadius: '16px 16px 0 0', backgroundColor: 'var(--color-surface)' },
          body: { paddingBottom: 'calc(20px + env(safe-area-inset-bottom))' },
        }}
        classNames={{ body: swipeScopeClass }}
      >
        {body}
      </Drawer>
    );
  }

  // HDD-TODO #17 — desktop no longer renders this as a Modal-over-Modal
  // for the SettingsPopup Banks pane specifically (that pane already
  // places this "one level deeper" inside its own dialog; a Back chevron
  // replaces the old Modal chrome there). A Back chevron does what the old
  // Modal's close button/backdrop-click used to do, calling the same
  // onCancel prop either way. Delete stays the one exception routed
  // through a popup (modal.confirm in SettingsPopup.tsx) — untouched here.
  // TriageTable's "Add to workflow" call site opens this as a real overlay
  // on top of the full page, so it keeps the Modal (inline defaults false).
  if (inline) {
    return (
      <div className={closing ? 'ak-settings-pane-out' : 'ak-settings-pane-in'}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '20px' }}>
          <button
            onClick={handleBack}
            title="Back"
            style={{
              background: 'none', border: 'none', color: 'var(--color-muted)', cursor: 'pointer',
              fontSize: '1.1rem', padding: '4px', display: 'flex', alignItems: 'center',
              borderRadius: '4px',
            }}
          >
            <LeftOutlined />
          </button>
          <h3 style={{ margin: 0, color: 'var(--color-text)', fontSize: '1rem', fontWeight: 600 }}>{title}</h3>
        </div>
        {body}
      </div>
    );
  }

  return (
    <Modal open onCancel={onCancel} footer={null} title={title} width={720}>
      {body}
    </Modal>
  );
}
