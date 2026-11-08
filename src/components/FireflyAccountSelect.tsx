import { FIREFLY_ACCOUNTS_CHANGED_EVENT } from '../lib/firefly-accounts-event.js';
import { useState, useEffect, useLayoutEffect, useRef, useMemo } from 'preact/hooks';
import { theme as antdTheme, ConfigProvider, Popover, Drawer, Tabs, Input, Empty, Tooltip, Select, Button } from 'antd';
import type { InputRef } from 'antd';
import { SearchOutlined, CloseCircleFilled, CheckOutlined, WarningOutlined } from '@ant-design/icons';
import { createTransitionTokens } from './swap-transition.js';
import { buildAmoledTheme, FIELD_BG, FIELD_BG_HOVER, FIELD_BORDER_HOVER, POPUP_AMBIENT_SHADOW } from './antd-theme.js';
import { useFontSizePx } from './useFontSize.js';
import { useIsMobile } from './useIsMobile.js';
import { useSwipeToClose } from './useSwipeToClose.js';
import { CHEVRON_STROKE_COLOR } from './select-style.js';
import { choosePanelPlacement } from './panel-placement.js';
import { resolveMappingChain, type StoredCardMapping } from '../lib/resolve-accounts.js';
import type { FireflyAccount, FireflyCurrency } from '../lib/firefly.js';
import { fireflyKind, type NewAccountSpec } from '../lib/new-account.js';
import { indexAccountTypes, type AccountTypeIndex } from '../lib/account-kinds.js';

// HDD-TODO #117 — a static From/To Account (or a card_accounts row's own
// target) can now point at either a live Firefly account by name, or at
// another Ashkeeper card_accounts mapping by id (resolved fresh on every
// read via resolveMappingChain — see resolve-accounts.ts). Exactly one of
// the two shapes below, never a plain string, everywhere this used to be
// `value: string`.
//
// #259 — `create` marks a name staged for creation in Firefly (allowCreate):
// nothing exists yet; the Edit popup's Save creates it (staged-accounts.ts).
// #262 — `id` is the Firefly account id of a pick from the live list (absent
// for a typed name): two accounts of different kinds may share a name.
export type AccountFieldValue =
  | { kind: 'firefly'; name: string; id?: string; create?: NewAccountSpec }
  | { kind: 'mapping'; mappingId: number };

// Item #38 — antd's default Select suffixIcon (DownOutlined) renders as a
// bare, thin caret that reads as a jarring "V" against the AMOLED theme.
// Every native <select> in the app already draws a themed chevron via
// select-style.ts's selectChevronStyle(); this mirrors that exact SVG
// (shape, size, color) so the trigger here looks consistent with it.
function AccountSelectChevron() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke={CHEVRON_STROKE_COLOR} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

interface Props {
  value: AccountFieldValue | null;
  onChange: (value: AccountFieldValue | null) => void;
  placeholder?: string;
  style?: preact.JSX.CSSProperties;
  // Stamped onto the trigger <button> (whichever branch — mobile or
  // desktop — actually renders) so a caller can find and .focus() this
  // specific field once its own open transition finishes, overriding
  // whatever the enclosing Drawer/Modal would otherwise default-focus.
  id?: string;
  // Restrict to these Firefly account types (e.g. ['asset'] for the card
  // mapping UI, which only ever resolves to a real bank account). Omit to
  // show every type. Tab 1 (Firefly accounts) only — card_accounts rows
  // have no Firefly `type` of their own to filter by.
  types?: string[];
  // Group options under Asset/Expense/Revenue/Liabilities headings instead
  // of a flat list — used for the source/destination fields so a type
  // spanning all four Firefly account categories is browsable, not just
  // searchable. Tab 1 only.
  grouped?: boolean;
  // HDD-TODO #81 — when true, the Firefly-accounts tab also accepts a typed
  // name that isn't in the list yet, committed live as you type (matching
  // the old AutoComplete's behavior). message-types/[id].ts and
  // card-accounts.ts already store a free string on this side, and
  // firefly.ts posts it to Firefly as source_name/destination_name
  // (Firefly's by-name API, which auto-creates the account the first time a
  // transaction actually posts with that name). Tab 1 only — Tab 2 has no
  // free-text concept, every mapping row is a real existing card_accounts id.
  allowCustom?: boolean;
  // HDD-TODO #117 — enables the second tab (Ashkeeper mappings, i.e.
  // card_accounts rows for this bank). Omitted preserves the pre-#117
  // single-source behavior.
  showMappingTab?: boolean;
  // Required in practice whenever showMappingTab is true — scopes the Tab 2
  // GET /api/card-accounts?bank= fetch.
  bankSlug?: string;
  // #259 — a typed name matching no Firefly account also offers "Create
  // liability" / "Create asset account": a small form in the panel stages
  // the account (value.create). Needs allowCustom. defaultCurrency seeds
  // the form's Currency.
  allowCreate?: boolean;
  defaultCurrency?: string;
  // #262 — why Firefly would refuse an account of this type on this field
  // (null = accepted). A refused row (and a Create of that kind) is greyed,
  // can't be picked, and shows the reason in a tooltip (tap on phone).
  refusal?: (type: string, index: AccountTypeIndex) => string | null;
}

// Labels for the #259 create form; values are new-account.ts's own.
const LIABILITY_TYPE_OPTIONS = [
  { value: 'debt', label: 'Debt' }, { value: 'loan', label: 'Loan' }, { value: 'mortgage', label: 'Mortgage' },
];
const LIABILITY_DIRECTION_OPTIONS = [
  { value: 'debit', label: 'I owe' }, { value: 'credit', label: "I'm owed" },
];
const ASSET_ROLE_OPTIONS = [
  { value: 'defaultAsset', label: 'Default' }, { value: 'savingAsset', label: 'Savings' },
  { value: 'sharedAsset', label: 'Shared' }, { value: 'cashWalletAsset', label: 'Cash wallet' },
];
const FORM_LABEL_STYLE: preact.JSX.CSSProperties = { display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', margin: '10px 0 4px' };

// Firefly's `type` attribute is finer-grained than the four categories the
// UI groups by (loan/debt/mortgage/liability/cash/reconciliation/
// initial-balance all exist as distinct API types). Bucket anything that
// isn't asset/expense/revenue under Liabilities rather than silently
// dropping it from the grouped dropdown.
function categoryLabel(type: string): string {
  switch (type) {
    case 'asset': return 'Asset Accounts';
    case 'expense': return 'Expense Accounts';
    case 'revenue': return 'Revenue Accounts';
    default: return 'Liabilities';
  }
}

const CATEGORY_ORDER = ['Asset Accounts', 'Expense Accounts', 'Revenue Accounts', 'Liabilities'];

// Slack added to the measured panel height when deciding whether the panel
// fits below the trigger (see desktopPlacement below): the 2px `align`
// offset plus the popup wrapper's own border/shadow, none of which are
// inside the element we measure.
const PANEL_EDGE_SLACK_PX = 8;

// HDD-TODO #202 — field + panel share one surface (FIELD_BG, antd-theme.ts):
// clearly darker than the #1a1815 Modal it opens inside (relative luminance
// ~0.0028 vs ~0.0092; 1.12:1), above true #000. Opaque, nothing to flatten.
const PANEL_SURFACE = FIELD_BG;

const PANEL_LIST_STYLE: preact.JSX.CSSProperties = {
  maxHeight: '320px',
  overflowY: 'auto',
  marginTop: '8px',
};

const PANEL_OPTION_STYLE: preact.JSX.CSSProperties = {
  padding: '8px 10px',
  borderRadius: '2px',
  cursor: 'pointer',
  fontSize: '0.875rem',
  color: 'var(--color-text)',
};

const PANEL_GROUP_LABEL_STYLE: preact.JSX.CSSProperties = {
  color: 'var(--color-muted)',
  fontSize: '0.7rem',
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  margin: '10px 0 2px',
  padding: '0 10px',
};

// HDD-TODO #137 follow-up — keyboard navigation. `highlighted` marks the
// row the ArrowDown/ArrowUp/Enter combobox pattern (wired on the search
// Input, see handleSearchKeyDown) currently has active — scrolled into
// view automatically since a keyboard-driven highlight can move outside
// the panel's own scrolled viewport (PANEL_LIST_STYLE's maxHeight/overflow)
// with no mouse movement to naturally reveal it.
//
// HDD-TODO #140 — `highlighted` (keyboard/hover cursor) and `selected`
// (this row IS the field's current value) are two different things and now
// look different: highlighted is a flat accent-tinted background (no
// left-bar/box-shadow, no darker fill — the previous combination read as a
// bordered card rather than a dropdown row), selected gets a checkmark on
// the right instead, so a row can show either, neither, or both without
// visually merging into "a card".
function OptionRow({
  label, sub, highlighted, selected, ambiguous, onClick, disabledReason, tapTooltip,
}: {
  label: string; sub?: string; highlighted?: boolean; selected?: boolean;
  // #262 — set: the row is Disabled (antd colorTextDisabled, no hover), can't
  // be picked, and explains why in a tooltip; tapTooltip opens it by tap.
  disabledReason?: string | null;
  tapTooltip?: boolean;
  // true when another account in this same list shares the exact
  // name (a real live Firefly duplicate, e.g. two accounts both named "Cash
  // wallet"). AccountFieldValue stores only the account NAME for a live
  // Firefly account (see the type's own doc comment), so `selected` below
  // can only match by name — it cannot tell which specific duplicate was
  // originally chosen. Rather than silently showing a confident checkmark on
  // every same-named row (confirmed live: looked like the picker "mapped to
  // two accounts"), an ambiguous+selected row gets a distinct warning marker
  // instead, so the picker is honest about what it does and doesn't know.
  // #262: a pick from the list now carries the account id, so only a
  // name-only value (typed, or stored before #262) is ambiguous.
  ambiguous?: boolean;
  onClick: () => void;
}) {
  const [hover, setHover] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { token } = antdTheme.useToken();
  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [highlighted]);
  const row = (
    <div
      ref={ref}
      role="option"
      aria-selected={highlighted}
      aria-disabled={disabledReason ? true : undefined}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={disabledReason ? undefined : onClick}
      style={{
        ...PANEL_OPTION_STYLE,
        ...(disabledReason ? { color: token.colorTextDisabled, cursor: 'not-allowed' } : {}),
        background: !disabledReason && (highlighted || hover) ? 'rgba(192,109,20,0.14)' : 'transparent',
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
      }}
    >
      <span style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
        <span dir="auto" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
        {sub && <span style={{ color: 'var(--color-muted)', fontSize: '0.7rem' }}>{sub}</span>}
      </span>
      {selected && ambiguous && (
        <Tooltip title="Another account shares this exact name — Firefly resolves which one a post uses by name, not by this pick specifically. Rename one of them in Firefly to remove the ambiguity.">
          <WarningOutlined style={{ color: 'var(--color-error, #d4544a)', fontSize: '12px', flexShrink: 0 }} />
        </Tooltip>
      )}
      {selected && !ambiguous && <CheckOutlined style={{ color: 'var(--color-ember)', fontSize: '12px', flexShrink: 0 }} />}
    </div>
  );
  return disabledReason
    ? <Tooltip title={disabledReason} trigger={tapTooltip ? 'click' : 'hover'} placement="top">{row}</Tooltip>
    : row;
}

// HDD-TODO #117 — trigger + panel architecture, not "two Selects side by
// side under Tabs": FireflyAccountSelect renders a single trigger control
// (looks like the old Select, shows the current value's resolved display
// label) and opens a picker panel on click/tap. The panel's content is one
// shared component tree — an antd Tabs with the live-Firefly-accounts list
// (Tab 1) and, when showMappingTab is set, the Ashkeeper card_accounts
// mapping list (Tab 2) — reused unmodified by both the desktop popover
// branch and the mobile Drawer branch below (antd-modal-mobile-bottom-sheet
// skill's "factor body into a shared variable" rule).
export function FireflyAccountSelect({
  value, onChange, placeholder, style, types, grouped, allowCustom, showMappingTab, bankSlug, id, allowCreate, defaultCurrency, refusal,
}: Props) {
  const isMobile = useIsMobile();
  const fontSizePx = useFontSizePx();
  // Every keystroke in the parent edit form (even in an unrelated field)
  // re-renders this component via its own state changes propagating down —
  // buildAmoledTheme() built a fresh object on every render, so antd's
  // cssinjs (keyed by theme object identity) missed its cache and
  // recomputed darkAlgorithm's token derivation + re-injected a <style> tag
  // every keystroke. Memoized so it's stable across renders that don't
  // actually change the font size.
  const theme = useMemo(() => buildAmoledTheme(16, fontSizePx), [fontSizePx]);
  // HDD-TODO #202 — the border a focused/open antd Select draws: its
  // activeBorderColor is the DERIVED colorPrimary (darkAlgorithm turns the
  // #c06d14 seed into #a66014), so read it from antd instead of hardcoding.
  // antd's 2px activeShadow glow is deliberately not used: a glow on the field
  // and another on the panel would each draw across the seam.
  const activeBorder = useMemo(() => antdTheme.getDesignToken(theme).colorPrimary, [theme]);
  const [open, setOpen] = useState(false);
  // HDD-TODO #202 — "visually open": the field + panel are ONE shape, so the
  // field keeps its open geometry (square attached corners, transparent seam
  // side) until the panel's close motion has really finished, not the instant
  // `open` goes false. Ends on Popover's afterOpenChange(false) (rc-trigger's
  // onVisibleChanged, fired when the leave motion ends); a timeout backs it up
  // in case that callback never fires. Token-guarded so reopening mid-close
  // cancels the pending switch.
  const [shapeOpen, setShapeOpen] = useState(false);
  // Hover/press colour fades are allowed only while the field is NOT in the joined
  // shape, and not on the frame the shape flips either way: fxOn goes false in the
  // same layout pass that raises shapeOpen and only comes back a frame AFTER it
  // drops, so the ember-on / ember-off colour change is never transitioned.
  const [fxOn, setFxOn] = useState(true);
  const openRef = useRef(false);
  const shapeTokens = useRef(createTransitionTokens()).current;
  const shapeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const endShape = () => {
    if (openRef.current) return;
    shapeTokens.cancelAll();
    if (shapeTimer.current !== null) { clearTimeout(shapeTimer.current); shapeTimer.current = null; }
    setShapeOpen(false);
  };
  useLayoutEffect(() => {
    openRef.current = open;
    const token = shapeTokens.begin();
    if (shapeTimer.current !== null) { clearTimeout(shapeTimer.current); shapeTimer.current = null; }
    if (open) { setFxOn(false); setShapeOpen(true); }
    else shapeTimer.current = setTimeout(() => { if (shapeTokens.isCurrent(token)) endShape(); }, 800); // fallback only; afterOpenChange(false) normally ends it
  }, [open]);
  useEffect(() => {
    if (shapeOpen) return;
    const id = requestAnimationFrame(() => requestAnimationFrame(() => setFxOn(true)));
    return () => cancelAnimationFrame(id);
  }, [shapeOpen]);
  useEffect(() => () => { shapeTokens.cancelAll(); if (shapeTimer.current !== null) clearTimeout(shapeTimer.current); }, []);
  const swipeScopeClass = useSwipeToClose(isMobile && open, () => setOpen(false));
  // HDD-TODO #138 — local hover/pressed tracking for the trigger's own
  // subtler treatment, see triggerStyle's comment below.
  const [triggerHover, setTriggerHover] = useState(false);
  const [triggerPressed, setTriggerPressed] = useState(false);
  // HDD-TODO #140 follow-up — #138 excluded the whole trigger <button> from
  // global.css's blanket hover-invert rule (correct at the button's own
  // size), but that took the little clear ("x") icon's hover feedback with
  // it — it's not its own <button>, just an icon inside this one, so it
  // never had independent hover styling to begin with. Give it the same
  // circular light-fill treatment #139 gave .ant-picker-clear, scoped to
  // just this icon rather than the whole field.
  const [clearHover, setClearHover] = useState(false);
  // Fix 3 (2026-08) — same JS-driven pattern as triggerPressed above: this
  // icon had a bespoke Hover treatment but no Active/Pressed feedback at
  // all before this, same gap .ak-kvp-copy-btn had before its own :active
  // rule was added.
  const [clearPressed, setClearPressed] = useState(false);

  // HDD-TODO #140 — the desktop popover panel used to have its own fixed
  // width (320/360px) independent of the trigger field's actual width. A
  // one-shot measurement taken only at open time (the first attempt at this
  // fix) went stale whenever the trigger's real width differed from that
  // snapshot — e.g. inside a Modal/grid layout where the field is much
  // wider than the fallback — so the panel could still render narrower or
  // wider than the field. Track the trigger's actual rendered width
  // continuously via ResizeObserver instead (covers window resize, modal
  // resize, grid reflow — not just the moment the panel opens), and clamp
  // the panel's own box (overflow hidden, border-box sizing) so no inner
  // content — the Tabs nav, an unusually long option label — can ever push
  // the rendered panel wider than that measured width regardless of what's
  // inside it.
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Desktop Popover's getPopupContainer target (see the #137 comment below)
  // — a div this component owns and controls the position of, rather than
  // the caller's own wrapping element (whose `position` this component has
  // no say over).
  const popupContainerRef = useRef<HTMLDivElement>(null);
  const [panelWidth, setPanelWidth] = useState<number | null>(null);

  const [accounts, setAccounts] = useState<FireflyAccount[] | null>(null);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [fireflySearch, setFireflySearch] = useState('');
  // #259 — the create form shown in Tab 1 instead of the list (null = list),
  // and the currency codes it offers (fetched the first time it opens).
  const [creating, setCreating] = useState<({ name: string } & NewAccountSpec) | null>(null);
  const [currencies, setCurrencies] = useState<string[] | null>(null);
  useEffect(() => {
    if (!creating || currencies) return;
    fetch('/api/firefly-currencies')
      .then(async (r) => setCurrencies(r.ok ? (await r.json() as FireflyCurrency[]).map((c) => c.code) : []))
      .catch(() => setCurrencies([]));
  }, [creating !== null]);

  useEffect(() => {
    let cancelled = false;
    const load = () => fetch('/api/firefly-accounts')
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          const body = await res.json().catch(() => ({} as { error?: string }));
          setAccountsError(body.error ?? `Error ${res.status}`);
          return;
        }
        setAccounts(await res.json());
      })
      .catch((err) => { if (!cancelled) setAccountsError(String(err)); });
    load();
    // #267 — an account created elsewhere (another popup's Save) shows up here too.
    window.addEventListener(FIREFLY_ACCOUNTS_CHANGED_EVENT, load);
    return () => { cancelled = true; window.removeEventListener(FIREFLY_ACCOUNTS_CHANGED_EVENT, load); };
  }, []);

  // Tab 2's own independent fetch — degrades separately from Tab 1's
  // /api/firefly-accounts fetch above so one outage doesn't disable the
  // whole control.
  const [mappings, setMappings] = useState<StoredCardMapping[] | null>(null);
  const [mappingsError, setMappingsError] = useState<string | null>(null);
  const [mappingSearch, setMappingSearch] = useState('');
  // Refs so a caller (this file's own afterOpenChange handlers below) can
  // land keyboard focus in whichever tab's search box is actually active,
  // the same InputRef.focus() pattern SearchPalette.tsx uses for its own
  // Modal-open race.
  const fireflySearchRef = useRef<InputRef>(null);
  const mappingSearchRef = useRef<InputRef>(null);

  useEffect(() => {
    if (!showMappingTab || !bankSlug) return;
    let cancelled = false;
    setMappings(null);
    setMappingsError(null);
    fetch(`/api/card-accounts?bank=${encodeURIComponent(bankSlug)}`)
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          setMappingsError(`Error ${res.status}`);
          return;
        }
        setMappings(await res.json());
      })
      .catch((err) => { if (!cancelled) setMappingsError(String(err)); });
    return () => { cancelled = true; };
  }, [showMappingTab, bankSlug]);

  // HDD-TODO #137 follow-up — the option list is a bespoke div/OptionRow
  // list (not a native <select>), so ArrowDown/ArrowUp/Enter need to be
  // implemented by hand rather than coming for free. Tracked as a plain
  // index into whichever tab's currently-filtered list is active — reset
  // to 0 whenever that list's contents could change out from under a
  // stale index (search text, active tab, or the panel opening fresh).
  const [activeTab, setActiveTab] = useState<'firefly' | 'mapping'>('firefly');
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  // Reset each tab's own search box whenever the panel (re)opens, and land
  // on whichever tab actually holds the field's current value instead of
  // always resurfacing "Firefly accounts" even when the stored value is an
  // Ashkeeper mapping — allowCustom seeds Tab 1's box with the current
  // typed value, matching the old AutoComplete's behavior of showing
  // exactly what's stored.
  useEffect(() => {
    if (!open) return;
    setFireflySearch(allowCustom && value?.kind === 'firefly' ? value.name : '');
    setMappingSearch('');
    setCreating(null);
    setActiveTab(showMappingTab && value?.kind === 'mapping' ? 'mapping' : 'firefly');
  }, [open]);

  // Tab 2's search box can't seed synchronously with the effect above —
  // its label comes from resolveMappingChain() against `mappings`, which
  // is still mid-fetch (null) the instant the panel opens. Backfills once
  // the fetch resolves; the prev-check means it never clobbers something
  // the user already typed themselves in the meantime.
  useEffect(() => {
    if (!open || !mappings || value?.kind !== 'mapping') return;
    setMappingSearch((prev) => prev || (resolveMappingChain(mappings, value.mappingId) ?? ''));
  }, [open, mappings, value]);
  useEffect(() => {
    setHighlightedIndex(0);
  }, [fireflySearch, mappingSearch, activeTab, open]);

  const accountsDisabled = accountsError !== null || accounts === null;
  const mappingsDisabled = mappingsError !== null || mappings === null;

  // #262 — built once per accounts fetch for the refusal callback.
  const kindIndex = useMemo(() => (accounts ? indexAccountTypes(accounts) : null), [accounts]);
  const refusalOf = (type: string) => (refusal && kindIndex ? refusal(type, kindIndex) : null);
  const createType = (kind: NewAccountSpec['kind']) => (kind === 'liability' ? 'liabilities' : 'asset');

  function selectFirefly(a: FireflyAccount) {
    onChange({ kind: 'firefly', name: a.name, id: a.id });
    setOpen(false);
  }
  // #262 — a value carrying an id marks only that account; a name-only value
  // marks every account with the name (it can't tell them apart).
  const isSelected = (a: FireflyAccount) => value?.kind === 'firefly' && (value.id ? value.id === a.id : value.name === a.name);
  const pickedById = value?.kind === 'firefly' && !!value.id;
  function selectMapping(id: number) {
    onChange({ kind: 'mapping', mappingId: id });
    setOpen(false);
  }
  function handleClear(e: MouseEvent) {
    e.stopPropagation();
    onChange(null);
  }

  function handleFireflySearchInput(v: string) {
    setFireflySearch(v);
    if (allowCustom) onChange(v ? { kind: 'firefly', name: v } : null);
  }

  // Mirrors SearchPalette.tsx's identical afterOpenChange-focus pattern —
  // fires once this panel's own open transition settles, later than
  // @rc-component's own initial focus-lock pass, so it actually sticks.
  function focusActiveSearch(isOpen: boolean) {
    if (!isOpen) return;
    (activeTab === 'mapping' ? mappingSearchRef : fireflySearchRef).current?.focus();
    // Belt and braces for desktopPlacement: the post-open commit should
    // already have measured a real panel height (an un-aligned popup is
    // parked at -1000vw/-1000vh, not display:none, so it does lay out),
    // but if it ever reads 0 there is no second render to retry on until
    // the user types. Re-measuring once the transition settles costs a
    // no-op setState when the first measurement was already right.
    if (!isMobile) measurePlacement();
  }

  const displayLabel = value?.kind === 'firefly'
    ? value.name
    : value?.kind === 'mapping'
      ? (mappings ? (resolveMappingChain(mappings, value.mappingId) ?? '(broken chain)') : '…')
      : '';

  const placeholderText = (accountsDisabled && (!showMappingTab || mappingsDisabled))
    ? (accountsError ? `Firefly not reachable — ${accountsError}` : 'Loading accounts…')
    : (placeholder ?? (allowCustom ? 'Search or type a new account name…' : 'Search accounts…'));

  // ─── Tab 1: live Firefly accounts ──────────────────────────────────────
  const fireflyNeedle = fireflySearch.trim().toLowerCase();
  const filteredFirefly = (accounts ?? [])
    .filter((a) => !types || types.includes(a.type))
    .filter((a) => !fireflyNeedle || a.name.toLowerCase().includes(fireflyNeedle));

  // a real live Firefly duplicate name (e.g. two accounts both
  // named "Cash wallet") is otherwise indistinguishable once selected, since
  // AccountFieldValue stores only the name. Counted over filteredFirefly (not
  // the full account list) so a `types`-restricted picker (e.g. the card
  // mapping UI's asset-only view) only flags a name as ambiguous when two
  // VISIBLE options actually collide, not an unrelated same-named account of
  // a filtered-out type.
  const fireflyNameCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of filteredFirefly) counts.set(a.name, (counts.get(a.name) ?? 0) + 1);
    return counts;
  }, [filteredFirefly]);
  // Flattened into the same order the list actually renders in (grouped
  // by category, or flat) — this is what ArrowDown/ArrowUp/Enter index
  // against, so keyboard order always matches visual order regardless of
  // the `grouped` prop.
  const orderedFirefly = grouped
    ? CATEGORY_ORDER.flatMap((label) => filteredFirefly.filter((a) => categoryLabel(a.type) === label))
    : filteredFirefly;

  // #259 — "Create …" entries, after the list. #262: a same-named account is
  // allowed only beside an expense/revenue (case-insensitive), so an asset or
  // liability of that name hides both kinds — no asset/liability twins.
  const typedName = fireflySearch.trim();
  const nameIsYours = !!accounts?.some((a) => ['asset', 'liability'].includes(fireflyKind(a.type))
    && a.name.trim().toLowerCase() === typedName.toLowerCase());
  const createKinds: NewAccountSpec['kind'][] = allowCreate && typedName && accounts && !nameIsYours
    ? ['liability', 'asset']
    : [];
  function startCreate(kind: NewAccountSpec['kind']) {
    // Reopening a staged pick of the same kind shows what was staged.
    const prev = value?.kind === 'firefly' && value.create?.kind === kind && value.name === typedName ? value.create : null;
    const currency = defaultCurrency ?? '';
    setCreating({
      name: typedName,
      ...(prev ?? (kind === 'liability'
        ? { kind, liabilityType: 'debt', direction: 'debit', currency }
        : { kind, role: 'defaultAsset', currency })),
    });
  }
  function commitCreate() {
    if (!creating) return;
    const { name, ...spec } = creating;
    onChange({ kind: 'firefly', name, create: spec as NewAccountSpec });
    setOpen(false);
  }

  // ─── Tab 2: Ashkeeper card_accounts mappings ──────────────────────────
  const mappingNeedle = mappingSearch.trim().toLowerCase();
  const orderedMapping = (mappings ?? [])
    .map((m) => ({ m, label: resolveMappingChain(mappings ?? [], m.id) }))
    .filter(({ m, label }) => {
      const hay = `${m.identifier} ${label ?? ''}`.toLowerCase();
      return !mappingNeedle || hay.includes(mappingNeedle);
    });

  // HDD-TODO #165 / #188 — which side of the trigger the desktop panel
  // opens on is decided here, not by antd's own autoAdjustOverflow (which
  // is switched off on the Popover below). Read the long comment above the
  // Popover before changing any of this; the short version is that
  // rc-trigger's flip decision is sticky for as long as the popup stays
  // open, so it cannot move the panel back below the trigger once a
  // search narrows the list, and the only non-destructive way to get that
  // is to own the decision.
  //
  // The decision itself is choosePanelPlacement() in panel-placement.ts
  // (pure, unit-tested); this only feeds it live measurements.
  const [measuredPlacement, setDesktopPlacement] = useState<'bottomLeft' | 'topLeft'>('bottomLeft');
  // Frozen for the whole joined-shape lifetime: once `open` goes false the
  // placement the trigger shape, the Popover and the motion name use is the
  // one the panel was last OPEN with, so nothing can re-resolve it between
  // close start and afterOpenChange(false) (QA saw the trigger switch to the
  // below-shape under a still-visible flipped-above panel).
  const lastOpenPlacement = useRef(measuredPlacement);
  if (open) lastOpenPlacement.current = measuredPlacement;
  const desktopPlacement = open ? measuredPlacement : lastOpenPlacement.current;
  const panelRef = useRef<HTMLDivElement>(null);
  const measurePlacement = () => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!trigger || !panel) return;
    const panelHeight = panel.offsetHeight;
    // 0 while the popup's open transition hasn't laid out yet — keep the
    // previous decision rather than briefly snapping to bottomLeft.
    if (panelHeight === 0) return;
    const rect = trigger.getBoundingClientRect();
    setDesktopPlacement(choosePanelPlacement({
      triggerTop: rect.top,
      triggerBottom: rect.bottom,
      panelHeight: panelHeight + PANEL_EDGE_SLACK_PX,
      viewportHeight: window.innerHeight,
    }));
  };
  // No dependency array on purpose: the panel's height only ever changes as
  // the result of a render (the filtered list growing/shrinking, a tab
  // switch, the font-size slider), so re-measuring after every commit
  // covers every content change without a ResizeObserver, and also catches
  // the panel's very first layout right after `open` flips true.
  // Layout effect, not a passive one: a flip decided after paint is a visible
  // second layout (panel below, then above) — decide before the first paint.
  useLayoutEffect(() => {
    if (!isMobile && open) measurePlacement();
  });
  // Scroll and window-resize move the trigger without re-rendering, so
  // those two need real listeners. `capture` so a scroll inside the
  // enclosing Modal body counts, not just the document's own.
  useEffect(() => {
    if (isMobile || !open) return;
    const onViewportChange = () => measurePlacement();
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [isMobile, open]);

  // Live-measured trigger width, mirrored onto the desktop panel below so
  // it never renders narrower than the field it's anchored to (found via
  // Playwright: an Edit-popup's panel measured 280px — the hard floor —
  // against a 472px-wide trigger). Root cause: this effect used to sit
  // right after triggerRef's declaration with a `[]` dependency array, so
  // it ran ResizeObserver.observe() exactly once, against whichever DOM
  // node triggerRef pointed to at FireflyAccountSelect's OWN first mount.
  // But the trigger button lives inside `<Popover key={popoverSizeBucket}>`
  // just below — the moment that key's value is first computed (as soon as
  // `mappings`/`filteredFirefly` finish loading), Preact tears down and
  // rebuilds the entire keyed subtree, trigger button included. The old
  // effect's `[]` deps meant it never reran to reattach to the NEW button,
  // so the observer stayed watching a detached node forever — frozen at
  // whatever (often near-zero, pre-layout) width it caught before that
  // first remount. HDD-TODO #188 removed that `key` (and with it the
  // remount), so the trigger button now keeps its identity for the whole
  // life of the component — but it is still rendered by one of two
  // branches (mobile Drawer vs. desktop Popover), so this stays keyed on
  // `isMobile` to reattach if that switch ever flips under it.
  useEffect(() => {
    const el = triggerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      // getBoundingClientRect (not entry.contentRect, which excludes
      // border/padding) so this matches the button's actual outer width —
      // triggerStyle sets box-sizing: border-box, so offsetWidth/
      // getBoundingClientRect are the ones that reflect what's visually
      // drawn.
      setPanelWidth(Math.round(el.getBoundingClientRect().width));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [isMobile]);

  // HDD-TODO #137 follow-up — the option list has no native <select>
  // keyboard handling to fall back on, so ArrowDown/ArrowUp move
  // highlightedIndex and Enter commits whatever's currently highlighted
  // (falling back to just closing the panel when nothing's highlighted —
  // allowCustom already live-commits the typed text on every keystroke via
  // handleFireflySearchInput, so there's nothing left to "confirm" in that
  // case beyond dismissing the panel).
  function handleSearchKeyDown(e: KeyboardEvent, tab: 'firefly' | 'mapping') {
    const list = tab === 'firefly' ? orderedFirefly : orderedMapping;
    const total = list.length + (tab === 'firefly' ? createKinds.length : 0);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (total > 0) setHighlightedIndex((i) => Math.min(i + 1, total - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (list.length > 0) setHighlightedIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (tab === 'firefly' && highlightedIndex >= list.length && createKinds[highlightedIndex - list.length]) {
        const kind = createKinds[highlightedIndex - list.length];
        if (!refusalOf(createType(kind))) startCreate(kind);
        return;
      }
      const item = list[highlightedIndex];
      if (!item) { setOpen(false); return; }
      if (tab === 'firefly' && refusalOf((item as FireflyAccount).type)) return; // greyed: not pickable
      if (tab === 'firefly') selectFirefly(item as FireflyAccount);
      else selectMapping((item as { m: StoredCardMapping }).m.id);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    }
  }

  function renderCreateForm(c: { name: string } & NewAccountSpec) {
    const set = (patch: Record<string, string>) => setCreating((prev) => prev && ({ ...prev, ...patch } as typeof prev));
    const currencyOptions = [...new Set([c.currency, ...(currencies ?? [])].filter(Boolean))].map((code) => ({ value: code, label: code }));
    return (
      <div data-testid="account-create-form">
        <div style={{ fontSize: '0.875rem', color: 'var(--color-text)', overflowWrap: 'anywhere' }}>
          {c.kind === 'liability' ? 'New liability' : 'New asset account'} "<span dir="auto">{c.name}</span>"
        </div>
        {c.kind === 'liability' ? (
          <>
            <label style={FORM_LABEL_STYLE}>Type</label>
            <Select aria-label="Type" style={{ width: '100%' }} value={c.liabilityType} options={LIABILITY_TYPE_OPTIONS} onChange={(v: string) => set({ liabilityType: v })} />
            <label style={FORM_LABEL_STYLE}>Direction</label>
            <Select aria-label="Direction" style={{ width: '100%' }} value={c.direction} options={LIABILITY_DIRECTION_OPTIONS} onChange={(v: string) => set({ direction: v })} />
          </>
        ) : (
          <>
            <label style={FORM_LABEL_STYLE}>Role</label>
            <Select aria-label="Role" style={{ width: '100%' }} value={c.role} options={ASSET_ROLE_OPTIONS} onChange={(v: string) => set({ role: v })} />
          </>
        )}
        <label style={FORM_LABEL_STYLE}>Currency</label>
        <Select aria-label="Currency" style={{ width: '100%' }} value={c.currency || undefined} placeholder="Currency" options={currencyOptions} onChange={(v: string) => set({ currency: v })} />
        <div style={{ color: 'var(--color-muted)', fontSize: '0.75rem', marginTop: '10px' }}>
          {c.kind === 'liability' ? 'Starting debt: 0 — this transaction creates the debt' : 'Starting balance: 0'}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
          <Button onClick={() => setCreating(null)}>Cancel</Button>
          <Button type="primary" disabled={!c.currency} onClick={commitCreate}>Create</Button>
        </div>
      </div>
    );
  }

  function renderFireflyTab() {
    if (creating) return renderCreateForm(creating);
    const createRows = createKinds.map((kind, i) => (
      <OptionRow
        key={`create-${kind}`}
        label={kind === 'liability' ? `＋ Create liability "${typedName}"` : `＋ Create asset account "${typedName}"`}
        highlighted={orderedFirefly.length + i === highlightedIndex}
        onClick={() => startCreate(kind)}
        disabledReason={refusalOf(createType(kind))}
        tapTooltip={isMobile}
      />
    ));
    let listContent: preact.VNode;
    if (accountsError) {
      listContent = <Empty description={`Firefly not reachable — ${accountsError}`} image={Empty.PRESENTED_IMAGE_SIMPLE} />;
    } else if (accounts === null) {
      listContent = <Empty description="Loading accounts…" image={Empty.PRESENTED_IMAGE_SIMPLE} />;
    } else if (orderedFirefly.length === 0) {
      listContent = createRows.length ? <></> : <Empty description="No matching accounts" image={Empty.PRESENTED_IMAGE_SIMPLE} />;
    } else if (grouped) {
      listContent = (
        <>
          {CATEGORY_ORDER
            .map((label) => ({ label, options: orderedFirefly.filter((a) => categoryLabel(a.type) === label) }))
            .filter((g) => g.options.length > 0)
            .map((g) => (
              <div key={g.label}>
                <div style={PANEL_GROUP_LABEL_STYLE}>{g.label}</div>
                {g.options.map((a) => (
                  <OptionRow
                    key={a.id}
                    label={a.name}
                    sub={(fireflyNameCounts.get(a.name) ?? 0) > 1 ? `#${a.id}` : undefined}
                    ambiguous={!pickedById && (fireflyNameCounts.get(a.name) ?? 0) > 1}
                    highlighted={orderedFirefly.indexOf(a) === highlightedIndex}
                    selected={isSelected(a)}
                    onClick={() => selectFirefly(a)}
                    disabledReason={refusalOf(a.type)}
                    tapTooltip={isMobile}
                  />
                ))}
              </div>
            ))}
        </>
      );
    } else {
      listContent = (
        <>
          {orderedFirefly.map((a, i) => (
            <OptionRow
              key={a.id}
              label={a.name}
              sub={(fireflyNameCounts.get(a.name) ?? 0) > 1 ? `#${a.id}` : undefined}
              ambiguous={!pickedById && (fireflyNameCounts.get(a.name) ?? 0) > 1}
              highlighted={i === highlightedIndex}
              selected={isSelected(a)}
              onClick={() => selectFirefly(a)}
              disabledReason={refusalOf(a.type)}
              tapTooltip={isMobile}
            />
          ))}
        </>
      );
    }

    return (
      <div>
        <Input
          ref={fireflySearchRef}
          value={fireflySearch}
          onChange={(e: { target: { value: string } }) => handleFireflySearchInput(e.target.value)}
          onKeyDown={(e: KeyboardEvent) => handleSearchKeyDown(e, 'firefly')}
          placeholder={allowCustom ? 'Search or type a new account name…' : 'Search accounts…'}
          prefix={<SearchOutlined style={{ color: CHEVRON_STROKE_COLOR }} />}
          allowClear
          disabled={accountsDisabled}
          dir="auto"
        />
        <div style={PANEL_LIST_STYLE}>{listContent}{createRows}</div>
      </div>
    );
  }

  function renderMappingTab() {
    let listContent: preact.VNode;
    if (mappingsError) {
      listContent = <Empty description={`Not reachable — ${mappingsError}`} image={Empty.PRESENTED_IMAGE_SIMPLE} />;
    } else if (mappings === null) {
      listContent = <Empty description="Loading mappings…" image={Empty.PRESENTED_IMAGE_SIMPLE} />;
    } else if (orderedMapping.length === 0) {
      listContent = <Empty description="No mappings for this bank yet" image={Empty.PRESENTED_IMAGE_SIMPLE} />;
    } else {
      listContent = (
        <>
          {orderedMapping.map(({ m, label }, i) => (
            <OptionRow
              key={m.id}
              label={label ?? '(broken chain)'}
              sub={`${m.kind === 'card' ? 'Card' : 'Account'} · ${m.identifier}`}
              highlighted={i === highlightedIndex}
              selected={value?.kind === 'mapping' && value.mappingId === m.id}
              onClick={() => selectMapping(m.id)}
            />
          ))}
        </>
      );
    }

    return (
      <div>
        <Input
          ref={mappingSearchRef}
          value={mappingSearch}
          onChange={(e: { target: { value: string } }) => setMappingSearch(e.target.value)}
          onKeyDown={(e: KeyboardEvent) => handleSearchKeyDown(e, 'mapping')}
          placeholder="Search mappings…"
          prefix={<SearchOutlined style={{ color: CHEVRON_STROKE_COLOR }} />}
          allowClear
          disabled={mappingsDisabled}
          dir="auto"
        />
        <div style={PANEL_LIST_STYLE}>{listContent}</div>
      </div>
    );
  }

  const desktopPanelWidth = Math.max(panelWidth ?? 320, 280);
  // box-sizing: border-box + overflow: hidden — the panel's own padding is
  // moved in here (off the Popover's styles.content, which added its own
  // 12px on top of this div's width, one of the two things that made the
  // panel measurably wider than the trigger) and clamped so no inner
  // content (Tabs nav, a long option label) can push the rendered box past
  // desktopPanelWidth regardless of what it contains.
  const desktopPanelBoxStyle: preact.JSX.CSSProperties = {
    // -2: the popup container's 1px side borders, so its outer width equals the field's.
    width: desktopPanelWidth - 2, boxSizing: 'border-box', padding: '12px', overflow: 'hidden',
  };
  const panelBody = showMappingTab ? (
    <div ref={panelRef} style={isMobile ? undefined : desktopPanelBoxStyle}>
      <Tabs
        activeKey={activeTab}
        onChange={(k: string) => setActiveTab(k as 'firefly' | 'mapping')}
        items={[
          { key: 'firefly', label: 'Firefly accounts', children: renderFireflyTab() },
          { key: 'mapping', label: 'Ashkeeper mappings', children: renderMappingTab() },
        ]}
      />
    </div>
  ) : (
    <div ref={panelRef} style={isMobile ? undefined : desktopPanelBoxStyle}>
      {renderFireflyTab()}
    </div>
  );

  const triggerInner = (
    <>
      <span dir="auto" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {displayLabel || placeholderText}
      </span>
      <span style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
        {value?.kind === 'firefly' && value.create && (
          <span
            data-testid="account-new-marker"
            title={`Created in Firefly as a new ${value.create.kind === 'liability' ? 'liability' : 'asset account'} when you save`}
            style={{ color: 'var(--color-ember)', border: '1px solid currentColor', borderRadius: '4px', fontSize: '0.7rem', lineHeight: 1.3, padding: '0 4px' }}
          >
            new
          </span>
        )}
        {value && (
          <span
            onClick={handleClear}
            onMouseEnter={() => setClearHover(true)}
            onMouseLeave={() => { setClearHover(false); setClearPressed(false); }}
            onMouseDown={() => setClearPressed(true)}
            onMouseUp={() => setClearPressed(false)}
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              width: '18px', height: '18px', borderRadius: '50%',
              background: clearHover ? 'var(--color-text)' : 'transparent',
              transition: 'background-color 120ms ease',
              // Fix 3 (2026-08) — same shared --ak-press-transform every
              // other clickable element in the app uses.
              transform: clearPressed ? 'var(--ak-press-transform)' : undefined,
            }}
          >
            <CloseCircleFilled
              style={{ color: clearHover ? '#0a0908' : CHEVRON_STROKE_COLOR, fontSize: '12px' }}
            />
          </span>
        )}
        <AccountSelectChevron />
      </span>
    </>
  );

  // HDD-TODO #138 — this trigger is a plain <button>, so without an
  // explicit exclusion it would inherit global.css's blanket
  // button:not(.ant-btn):hover rule: a full opaque #e8dfd0 background swap,
  // !important. That rule exists for small icon-only affordances (see its
  // own comment) — at this control's actual size (a full-width form field)
  // the same treatment reads as a jarring flash, not a hover cue. Given the
  // .ak-account-select-trigger class below (added to global.css's :not()
  // exclusion list alongside .ak-kvp-copy-btn/.ak-account-cell-edit-btn),
  // this control gets its own quieter hover/pressed state instead: a
  // border-color step, not a background inversion.
  const triggerStyle: preact.JSX.CSSProperties = {
    width: '100%', boxSizing: 'border-box', display: 'flex', alignItems: 'center',
    justifyContent: 'space-between', gap: '8px',
    // Open = the open state only: no hover/pressed fill, no press transform.
    // (Before: mousedown painted FIELD_BG_PRESSED, an ember border and the
    // press transform, then the panel opened on click — read as a jarring flash.)
    background: shapeOpen && !isMobile ? PANEL_SURFACE : triggerPressed ? FIELD_BG_HOVER : triggerHover ? FIELD_BG_HOVER : PANEL_SURFACE,
    // Four explicit side colours every render — never the `border` shorthand
    // plus per-side longhands. With the shorthand, a longhand set on one render
    // (borderBottomColor: transparent, below placement) and omitted on the next
    // (flipped above) is REMOVED by Preact's style diff, which clears the side
    // to currentColor instead of restoring the shorthand's colour: a bright
    // 1px line at the trigger's bottom edge after a below -> above flip.
    //
    // Colour: open = the focused-Select border (field and panel are one shape);
    // otherwise pressed/hover/idle. Deterministic seam: the attached side's
    // border keeps its 1px of geometry but is transparent while open, over the
    // trigger's own FIELD_BG fill (same as the panel). The trigger's height is
    // fractional (41.625px at the default size), so the panel's edge lands
    // mid-pixel on that row; transparent = no line at any font size or zoom.
    borderStyle: 'solid', borderWidth: '1px',
    ...(() => {
      const joined = shapeOpen && !isMobile;
      const base = joined ? activeBorder : triggerPressed ? activeBorder : triggerHover ? FIELD_BORDER_HOVER : 'var(--color-border)';
      const seamTop = joined && desktopPlacement === 'topLeft';
      const seamBottom = joined && desktopPlacement !== 'topLeft';
      return {
        borderTopColor: seamTop ? 'transparent' : base,
        borderRightColor: base,
        borderBottomColor: seamBottom ? 'transparent' : base,
        borderLeftColor: base,
      };
    })(),
    // While the desktop panel is open the field and panel are one shape:
    // square corners on the side the panel attaches to.
    borderRadius: shapeOpen && !isMobile ? (desktopPlacement === 'topLeft' ? '0 0 4px 4px' : '4px 4px 0 0') : '4px',
    padding: '8px 10px', color: displayLabel ? 'var(--color-text)' : 'var(--color-muted)',
    fontSize: '0.875rem', cursor: 'pointer', textAlign: 'left',
    // Hover/press fade (120ms) only outside the joined shape and not on a flip
    // frame (see fxOn). Ember-on at open and ember-off at afterOpenChange(false)
    // switch instantly, on the same frames as the panel. border-radius is never in
    // the list, so the attached-side corners never animate.
    transition: !shapeOpen && fxOn ? 'background-color 120ms ease, border-color 120ms ease' : 'none',
    // No press transform: this trigger always opens the picker, and a 3% scale
    // pulse before the panel appeared read as jarring (#202). The press cue is
    // the border switching to the ember colour only.
    ...style,
  };
  const triggerHoverHandlers = {
    className: 'ak-account-select-trigger',
    onMouseEnter: () => setTriggerHover(true),
    onMouseLeave: () => { setTriggerHover(false); setTriggerPressed(false); },
    onMouseDown: () => setTriggerPressed(true),
    onMouseUp: () => setTriggerPressed(false),
  };

  return (
    <ConfigProvider theme={theme}>
      {isMobile ? (
        <>
          {/* Mobile: no Popover involved, so the trigger owns opening the
              Drawer directly via its own onClick. */}
          <button
            ref={triggerRef}
            id={id}
            type="button"
            onClick={() => setOpen(true)}
            disabled={accountsDisabled && !showMappingTab}
            style={triggerStyle}
            {...triggerHoverHandlers}
          >
            {triggerInner}
          </button>
          <Drawer
            open={open}
            onClose={() => setOpen(false)}
            afterOpenChange={focusActiveSearch}
            placement="bottom"
            title="Choose account"
            size="85%"
            styles={{
              // colorBgElevated is intentionally translucent — fine for a
              // centered desktop dialog dimmed by its mask, but this sheet
              // sits flush against page content with no dimming gap, so the
              // transparency lets content behind it bleed through. Force
              // opaque here (see antd-modal-mobile-bottom-sheet skill).
              section: { borderRadius: '16px 16px 0 0', backgroundColor: 'var(--color-surface)' },
              body: { paddingBottom: 'calc(20px + env(safe-area-inset-bottom))' },
            }}
            classNames={{ body: swipeScopeClass }}
          >
            {panelBody}
          </Drawer>
        </>
      ) : (
        // Desktop: Popover owns the open/close click detection on its own
        // trigger child (click-to-open, click-outside/Escape-to-close) —
        // the button below intentionally has no onClick of its own so the
        // two don't fight over toggling `open`.
        //
        // the panel rendered detached from the
        // trigger, up near the top of the Edit-extracted-fields popup
        // instead of right under this field. Root cause: getPopupContainer
        // below used to return `trigger.parentElement` — a plain div this
        // component doesn't own, in ReviewTable.tsx's field-loop, with no
        // `position` of its own. antd positions the popup with
        // `position: absolute` relative to that container's own nearest
        // *positioned* ancestor — with the immediate parent left at the
        // CSS default `position: static`, that math resolved against
        // whatever positioned ancestor was next up the tree (the Modal's
        // own wrapper), landing the panel far from the actual trigger.
        // Fixed by giving the container a `position: relative` div this
        // component owns and controls directly, instead of trusting every
        // caller's own wrapping element to happen to have one.
        <div ref={popupContainerRef} style={{ position: 'relative', width: '100%' }}>
          {/*
            HDD-TODO #188 — there used to be a `key={popoverSizeBucket}`
            here, #165's fix for the panel staying stuck above the trigger
            after a search narrowed a long list back down. Do not put it
            back. It worked by making Preact tear down and rebuild this
            whole subtree whenever the filtered result count crossed ~6
            rows — which also tore down the live search <input> the user
            was typing into, and any keystroke that landed in the window
            between the old input being detached and the new one regaining
            focus was silently dropped (fast-typing "abdul" into a 113-
            account list reliably left the field at "abd").

            What #165 was actually working around, read out of
            @rc-component/trigger 3.9.1's source: alignment is NOT the
            problem — the popup element is ResizeObserved
            (trigger/es/Popup/index.js) and onAlign() does re-run on every
            content-height change. The flip DECISION is what's sticky.
            useAlign.js keeps a `prevFlipRef` memo so a flipped popup
            re-evaluates its flip on every align, and the tie-break there
            retains the flip whenever the flipped and unflipped positions
            are equally visible — which is exactly the case once the list
            is short enough to fit on either side. That memo is cleared in
            one place only, `if (!open) resetFlipCache()`, so nothing
            short of closing the popup or remounting the Trigger can undo
            a flip. There is no prop for it: forceAlign / onPopupAlign /
            a resize nudge all re-run the same sticky decision.

            So the decision is taken away from antd instead:
            autoAdjustOverflow={false} means rc-trigger never flips and
            never populates that memo, and `placement` is driven from our
            own measurement (see desktopPlacement above). A placement prop
            change realigns in place — trigger/es/index.js has
            useLayoutEffect(triggerAlign, [mousePos, popupPlacement]) — so
            the panel still moves between above/below as the list resizes,
            with no remount and no torn-down input.

            Consequence to keep in mind: with autoAdjustOverflow off,
            antd no longer backstops a panel that fits on neither side.
            desktopPlacement handles that by picking whichever side has
            more room; if that math is ever removed, the panel can hang
            off the viewport.
          */}
          <Popover
            open={open}
            onOpenChange={(next: boolean) => {
              // Measure the field synchronously on the opening click, so the
              // panel's very first render already has the final width (the
              // ResizeObserver's value can lag a Modal's open transition).
              if (next && triggerRef.current) setPanelWidth(Math.round(triggerRef.current.getBoundingClientRect().width));
              setOpen(next);
            }}
            afterOpenChange={(isOpen: boolean) => { if (!isOpen) endShape(); focusActiveSearch(isOpen); }}
            trigger="click"
            placement={desktopPlacement}
            autoAdjustOverflow={false}
            // HDD-TODO #140 — the default arrow (pointer tail) plus its
            // built-in offset left a gap and a triangle above the panel,
            // reading as floating rather than attached to the field. Drop the
            // arrow so the panel sits flush against the trigger's bottom
            // edge instead.
            arrow={false}
            // Offset 0: the panel is flush against the field. The container's
            // 1px ring (boxShadowSecondary) then lands exactly on the trigger's
            // own border row, so the seam is a single 1px line, not two.
            align={{ offset: [0, 0] }}
            // HDD-TODO #202 — the panel grows out of the field. Popover forwards
            // `motion.motionName` (antd/es/popover/index.js) to rc-trigger, which
            // puts <name>-enter/-enter-active/-leave/-leave-active on the popup
            // root; global.css's .ak-expand-* rules (clip-path from the attached
            // edge) own the keyframes. Direction follows the self-computed
            // placement; nothing remounts, so the search input keeps focus.
            motion={{ motionName: desktopPlacement === 'topLeft' ? 'ak-expand-up' : 'ak-expand-down' }}
            content={panelBody}
            // HDD-TODO #202 — elevation. Popover's own shadow is the root's
            // `filter: dropShadowPopover`, which antd-theme.ts collapses to a
            // 1px hairline (HDD-TODO #127) — right for a Tooltip, but it left
            // this panel (same #1a1815 colorBgElevated as the Modal behind it)
            // with no depth cue, i.e. flat. The Select/AutoComplete/Dropdown
            // panels beside it use boxShadowSecondary (hairline ring + soft
            // ambient layer), so give this panel that exact token on its
            // container and switch the root filter off — keeping both would
            // stack two rings, the #127 symptom.
            styles={{
              content: { padding: 0 },
              root: { filter: 'none' },
              // padding: 0 — antd's popover container carries its own 12px
              // (innerPadding), which the measured panel div sat inside, so
              // the popup's outer box was trigger width + 24px. The panel div
              // already has its own 12px padding and the trigger's width.
              container: {
                // The panel draws the SAME real border as the field
                // (1px solid var(--color-border)) instead of a box-shadow
                // ring at a different alpha; only the ambient shadow layer
                // is taken from the theme. No border on the seam side: the
                // field's own border row is the single divider.
                boxShadow: POPUP_AMBIENT_SHADOW,
                backgroundColor: PANEL_SURFACE,
                padding: 0,
                // No `border` shorthand: it mixed with a per-side `none` longhand
                // that Preact REMOVED on a flip, leaving the free edge at 0px
                // (same bug as the trigger, d73dbaf). All four widths and
                // colours explicit every render. Ember is on for exactly the
                // joined-shape lifetime (the panel only exists inside it) — no
                // fade: rc-trigger does not repaint a leaving popup with new
                // `styles`, so a panel-side fade can't match the field's.
                borderStyle: 'solid',
                borderTopWidth: desktopPlacement === 'topLeft' ? '1px' : '0px',
                borderBottomWidth: desktopPlacement === 'topLeft' ? '0px' : '1px',
                borderLeftWidth: '1px',
                borderRightWidth: '1px',
                borderColor: activeBorder,
                // Square on the seam side, 4px (borderRadius token) outside.
                borderRadius: desktopPlacement === 'topLeft' ? '4px 4px 0 0' : '0 0 4px 4px',
              },
            }}
            // HDD-TODO #137 — when this control is opened inside an antd Modal
            // (the Edit-extracted-fields popup), Popover's default portal
            // target is document.body — a DOM sibling of the Modal's own
            // portal, not a descendant of it. The Modal's focus-trap treats
            // any focus landing outside its own subtree as "escaped" and
            // forcibly redirects it back to itself (observed: focus jumping
            // to .ant-modal-close the instant the search Input is focused),
            // so typing silently went nowhere. Scoping the popup's container
            // to a div this component owns (see the comment above) keeps
            // it inside whichever DOM tree the trigger itself already lives
            // in (the Modal's, when nested there) instead of escaping to a
            // separate top-level portal — while also anchoring correctly.
            getPopupContainer={() => popupContainerRef.current ?? document.body}
          >
            <button
              ref={triggerRef}
              id={id}
              type="button"
              disabled={accountsDisabled && !showMappingTab}
              style={triggerStyle}
              {...triggerHoverHandlers}
            >
              {triggerInner}
            </button>
          </Popover>
        </div>
      )}
    </ConfigProvider>
  );
}
