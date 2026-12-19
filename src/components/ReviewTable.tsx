import { useState, useCallback, useMemo, useEffect, useRef } from 'preact/hooks';
import { useStickyOffset } from './useStickyOffset.js';
import { ConfigProvider, Table, Button, Tag, Empty, Tooltip, Popover, Popconfirm, Input, Modal, Drawer, Dropdown, DatePicker, TimePicker, Checkbox, AutoComplete, Select } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import { notify } from './notify.js';
import { withFireflyAuthAction } from '../lib/firefly-auth.js';
import {
  LoadingOutlined, GlobalOutlined, WarningOutlined, EditOutlined, RetweetOutlined,
  DeleteOutlined, MoreOutlined, FireFilled, ReloadOutlined,
  FileDoneOutlined, CheckOutlined, CloseOutlined, SendOutlined,
  BugOutlined, EyeInvisibleOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import type { FilterDropdownProps } from 'antd/es/table/interface';
import { useSSE, type SSEEvent } from './useSSE.js';
import { BonfireIcon } from './BonfireIcon.jsx';
import { formatFriendlyDateTime, formatFullDateTime } from '../lib/format-date.js';
import { normalizeExtractedCurrency } from '../lib/firefly.js';
import { buildAmoledTheme, onRowElevation } from './antd-theme.js';
import { useTablePageSize, PAGE_SIZE_OPTIONS } from './useTablePageSize.js';
import { useRowSpacingPx } from './useRowSpacing.js';
import { useFontSizePx } from './useFontSize.js';
import { useBalanceObfuscation } from './useBalanceObfuscation.js';
import { maskAmount } from '../lib/obfuscate.js';
import { ApiCallModal } from './ApiCallModal.jsx';
import { SmsBodyModal } from './SmsBodyModal.jsx';
import { ViewSmsButton, StatusPillButton, STATUS_PILL_TAG_STYLE } from './StatusPill.jsx';
import { CurrencyLabel } from './CurrencyLabel.jsx';
import { CategoryTagBadges, parseTags } from './CategoryTagBadges.jsx';
import { SplitEditor, EditDialogFooter, SwapRegion } from './SplitEditor.jsx';
import { checkDraftSplit, seedSplit, splitsPayload, draftSplitsFromJson, type DraftSplitPart } from './split-amounts.js';
import { DiagnoseMatchModal } from './DiagnoseMatchModal.jsx';
import { AddMessageButton } from './AddMessageButton.jsx';
import { DirectionSuffix, DirectionSelect, needsDirectionPick, editDirectionFor, type EditDirection } from './DirectionSuffix.js';
import { typeColumnLabel, isManualTxRow } from '../lib/manual-row.js';
import { StatusCountBadge } from './StatusCountBadge.jsx';
import { MobileCardList } from './MobileCardList.jsx';
import { useIsMobile } from './useIsMobile.js';
import { useSwipeToClose } from './useSwipeToClose.js';
import { useFireflyAccountLookup } from './useFireflyAccountLookup.js';
import { useFireflyCategories, useFireflyTags, rememberFireflyCategoryAndTags } from './useFireflyCategoriesAndTags.js';
import { AccountCell } from './AccountCell.jsx';
import { requestAccountOverride } from '../lib/account-override-event.js';
import { requestAutoApprove } from '../lib/auto-approve-event.js';
import { TrailLine, type TrailAlias, type TrailRow } from './TrailLine.jsx';
import { useAutoApproveAliasIds } from './useAutoApproveAliasIds.js';
import { useColumnWidths } from './useColumnWidths.js';
import { ResizableHeaderCell, withColumnResize } from './ColumnResize.jsx';
import {
  requestAutoTagRule, autoTagRuleDisabledReason, autoTagDetailFromRow, fetchAutoTagRuleSource,
} from '../lib/auto-tag-event.js';
import { FireflyAccountSelect, type AccountFieldValue } from './FireflyAccountSelect.js';
import { createStagedAccounts, pickedAccountId, idString, editSideRefusal } from './staged-accounts.js';
import { useRemoveSkeleton } from './useRemoveSkeleton.js';
import { useJumpToRow, MOBILE_HIGHLIGHT_STYLE } from './useJumpToRow.js';
import { computeSelectableIds, computeSelectionState, toggleSelectAll as computeToggleSelectAll } from '../lib/selection.js';
import {
  SearchFilterDropdown, searchFilterIcon, textOnFilter,
  AmountRangeFilterDropdown, amountOnFilter,
  DateRangeFilterDropdown, dateRangeFilterIcon, dateRangeOnFilter,
} from './TableFilters.jsx';
import { useMobileFilterChips, type MobileFilterDef } from './MobileFilterChips.jsx';

// HDD-TODO #143 — mobile filter chips, one per filterable column. Order
// here is the chip order on screen. Each `key` matches a column key defined
// below; From/To are skipped automatically when those columns aren't
// rendered for the current dataset (see showFrom/showTo).
const MOBILE_FILTERS: MobileFilterDef[] = [
  { key: 'from', label: 'From', kind: 'text' },
  { key: 'to', label: 'To', kind: 'text' },
  { key: 'bank', label: 'Message Type' },
  { key: 'dateTime', label: 'Date / Time', kind: 'date' },
  { key: 'amount', label: 'Amount', kind: 'amount' },
  { key: 'status', label: 'Status' },
];

// HDD-TODO #60/#61 — extractedDate/extractedTime edit fields render as
// antd DatePicker/TimePicker instead of plain Input; dayjs's strict
// multi-format parse (`dayjs(value, formats, true)`) needs this plugin
// extended before use, or it silently misparses instead of throwing.
dayjs.extend(customParseFormat);

interface Message {
  id: number;
  bankSlug: string;
  smsTs: string;
  smsBody: string;
  status: string;
  source: string;
  extractedAmount: string | null;
  extractedCurrency: string | null;
  extractedCard: string | null;
  extractedFromAccount: string | null;
  extractedToAccount: string | null;
  extractedAvailableBalance: string | null;
  extractedDate: string | null;
  extractedTime: string | null;
  // Phase B — raw JSON text from messages.token_values, passed
  // straight through to SmsBodyModal (which parses it) rather than parsed
  // here; ReviewTable itself never reads individual token values.
  tokenValues: string | null;
  // HDD-TODO #133 — a manual From/To override picked in the Edit form,
  // decoupled from the raw extractedFromAccount/extractedToAccount above
  // (which keep their existing meaning — raw lookup keys, still used for
  // search/SmsBodyModal diagnostics). Mutually exclusive within each pair,
  // same shape as messageTypes' fromAccount/fromAccountMappingId (#117).
  manualFromAccount: string | null;
  manualFromAccountMappingId: number | null;
  manualToAccount: string | null;
  manualToAccountMappingId: number | null;
  // #262 — Firefly id of a manualFrom/ToAccount picked from the live list.
  manualFromAccountId?: number | null;
  manualToAccountId?: number | null;
  typeId: number | null;
  typeName: string | null;
  // HDD-TODO #243
  typeDirection?: string | null;
  direction?: string | null;
  decidedDirection?: 'withdrawal' | 'deposit' | 'transfer' | null;
  directionSource?: 'template' | 'dynamic' | 'override';
  directionUnknown?: boolean;
  // HDD-TODO #256
  aliasedFrom?: TrailAlias | null;
  aliasedTo?: TrailAlias | null;
  autoTagged?: boolean;
  autoApproveRule?: TrailRow['autoApproveRule'];
  autoTagRule?: TrailRow['autoTagRule'];
  resolvedFrom: string | null;
  resolvedTo: string | null;
  // #262 — the Firefly id that side posts by, when known (attachResolvedFrom/To).
  resolvedFromId?: number | null;
  resolvedToId?: number | null;
  // the tier-0-EXCLUDED twins of the two above, attached by the
  // same attachResolvedFrom/attachResolvedTo pass. They differ from
  // resolvedFrom/resolvedTo on exactly the rows carrying a per-message
  // manual From/To redirect, and they are what matchAutoTagRules matches
  // on, so the ⚡ rule-prefill button reads these and never the display
  // pair. A global alias (Rule SMS name) redirect IS included here — it was
  // already in force when the message was classified, so it is not tier 0.
  ingestResolvedFrom: string | null;
  ingestResolvedTo: string | null;
  rawPayload: string | null;
  fireflyPostError: string | null;
  computedBaseAmount: string | null;
  hasFireflyRequest: boolean;
  fireflyResponseStatus: number | null;
  // Free-text note posted to Firefly's own `notes` field on the
  // transaction — parallel backend task adds the DB column and payload
  // wiring; this is the pure client-side type addition.
  customNote: string | null;
  // HDD-TODO #217 — Firefly description; only editable on manual_tx rows.
  description: string | null;
  // HDD-TODO #160 — Firefly category_name, plain string.
  category: string | null;
  // HDD-TODO #160 — raw JSON text (same convention as tokenValues), parsed
  // only at the point of use (draftFromMessage below).
  tags: string | null;
  // HDD-TODO #200 — raw JSON SplitPart[] (length >= 2) or null; same raw-text convention as tags.
  splits?: string | null;
}

function hasApiCallData(msg: Message): boolean {
  return msg.hasFireflyRequest || msg.fireflyPostError !== null;
}

interface Props {
  initialMessages: Message[];
  preferredCurrency: string;
  // HDD-TODO #98 UI follow-up — the rawText → isoCode currency-overrides
  // registry (Settings), needed so the same normalization the backend
  // already applies (actions.ts's assertBaseAmountResolved) also decides
  // "is this row foreign" here, instead of comparing the raw extracted
  // string. Loaded server-side in review.astro via fx.ts's
  // loadCurrencyOverrides, same pattern as preferredCurrency itself.
  currencyOverrides: Record<string, string>;
  fireflyUrl?: string;
}

// HDD-TODO #98 UI follow-up — normalizes before comparing, so a raw
// extracted string that maps (via the overrides registry) to the same ISO
// code as the base currency isn't wrongly treated as foreign. Falls back to
// the raw text when unrecognized, mirroring assertBaseAmountResolved's
// fallback on the backend.
function isForeignCurrency(extractedCurrency: string | null, preferredCurrency: string, currencyOverrides: Record<string, string>): boolean {
  if (!extractedCurrency) return false;
  const normalized = normalizeExtractedCurrency(extractedCurrency, currencyOverrides) ?? extractedCurrency;
  return normalized !== preferredCurrency;
}

function needsBaseAmount(msg: Message, preferredCurrency: string, currencyOverrides: Record<string, string>): boolean {
  return isForeignCurrency(msg.extractedCurrency, preferredCurrency, currencyOverrides) && !msg.computedBaseAmount;
}

interface EditDraft {
  extractedAmount: string;
  extractedCurrency: string;
  extractedCard: string;
  // HDD-TODO #133 — a manual override, not the raw extracted text (see
  // Message interface's manualFromAccount* comment above).
  manualFrom: AccountFieldValue | null;
  manualTo: AccountFieldValue | null;
  extractedDate: string;
  extractedTime: string;
  // HDD-TODO #141 — the §7.7 converted (base-currency) amount, only shown/
  // editable when the row's currency is foreign (see editFieldKeys' filter
  // below). Only actually sent to the API when baseAmountTouched — see
  // saveEdit's comment for why blindly resending it on every save would be
  // wrong.
  computedBaseAmount: string;
  customNote: string;
  description: string; // HDD-TODO #217 — manual_tx rows only
  category: string;
  // HDD-TODO #160 — a real array in the draft (unlike Message.tags, which
  // stays raw JSON text) — draftFromMessage/saveEdit are the two points
  // that convert between the two.
  tags: string[];
}

// DOM id stamped onto whichever field editFocusField names, so the edit
// Drawer/Modal's afterOpenChange can focus it directly once the open
// transition finishes — see openEdit's editFocusField comment.
const EDIT_FOCUS_TARGET_ID = 'ak-review-edit-focus-target';

// The ⚡'s label when it is usable. It performs a real save before opening
// Settings (see createAutoTagRule), so it cannot claim to only create a rule
// — a button that writes has to say it writes.
const AUTO_TAG_BTN_TITLE = 'Save this transaction and create an auto-tag rule from it';

const EDIT_FIELD_LABEL: Record<keyof EditDraft, string> = {
  extractedAmount: 'Amount',
  extractedCurrency: 'Currency',
  extractedCard: 'Card',
  manualFrom: 'From Account',
  manualTo: 'To Account',
  extractedDate: 'Date',
  extractedTime: 'Time',
  computedBaseAmount: 'Converted amount',
  customNote: 'Note',
  description: 'Description',
  category: 'Category',
  tags: 'Tags',
};

// Falls back to the message's currently-*resolved* account (tiers 1-4,
// server-computed) when no explicit manual override exists yet — the
// picker should show what's actually bound to this message right now, not
// sit blank just because nobody has overridden it before. This seed is
// display-only: saveEdit() only writes it as a real override if the field
// was actually touched (see manualFromTouched/manualToTouched below) or a
// real override already existed, so opening and closing this form without
// touching From/To never freezes a dynamic resolution into a static one.
function draftFromMessage(msg: Message): EditDraft {
  return {
    extractedAmount: msg.extractedAmount ?? '',
    extractedCurrency: msg.extractedCurrency ?? '',
    extractedCard: msg.extractedCard ?? '',
    manualFrom: msg.manualFromAccountMappingId != null
      ? { kind: 'mapping', mappingId: msg.manualFromAccountMappingId }
      : msg.manualFromAccount ? { kind: 'firefly', name: msg.manualFromAccount, id: idString(msg.manualFromAccountId) }
      : msg.resolvedFrom ? { kind: 'firefly', name: msg.resolvedFrom, id: idString(msg.resolvedFromId) } : null,
    manualTo: msg.manualToAccountMappingId != null
      ? { kind: 'mapping', mappingId: msg.manualToAccountMappingId }
      : msg.manualToAccount ? { kind: 'firefly', name: msg.manualToAccount, id: idString(msg.manualToAccountId) }
      : msg.resolvedTo ? { kind: 'firefly', name: msg.resolvedTo, id: idString(msg.resolvedToId) } : null,
    extractedDate: msg.extractedDate ?? '',
    extractedTime: msg.extractedTime ?? '',
    computedBaseAmount: msg.computedBaseAmount ?? '',
    customNote: msg.customNote ?? '',
    description: msg.description ?? '',
    category: msg.category ?? '',
    tags: msg.tags ? (JSON.parse(msg.tags) as string[]) : [],
  };
}

// HDD-TODO #60 — same date formats firefly.ts's normalizeExtractedDate()
// recognizes (kept in sync manually — that function returns a normalized
// output string, not a dayjs parse-format list, so it can't be imported
// and reused directly here). Strict multi-format parse: an unrecognized
// or malformed extractedDate yields null rather than a wrong guess, and
// the DatePicker just shows empty in that case (same as the old Input
// showing the raw unparseable text would have looked wrong in a date UI).
const EXTRACTED_DATE_FORMATS = ['YYYY-MM-DD', 'DD/MM/YYYY', 'DD-MM-YYYY', 'DD.MM.YYYY', 'DD-MMM-YYYY'];

function parseExtractedDate(value: string): Dayjs | null {
  if (!value) return null;
  const parsed = dayjs(value, EXTRACTED_DATE_FORMATS, true);
  return parsed.isValid() ? parsed : null;
}

// HDD-TODO #61 — extractedTime is always a bare 24-hour HH:MM (see
// firefly.ts's hasValidTime check, /^\d{2}:\d{2}$/) — no format variance
// to handle here, unlike the date field.
function parseExtractedTime(value: string): Dayjs | null {
  if (!value) return null;
  const parsed = dayjs(value, 'HH:mm', true);
  return parsed.isValid() ? parsed : null;
}

export function ReviewTable({ initialMessages, preferredCurrency, currencyOverrides: initialCurrencyOverrides, fireflyUrl }: Props) {
  const [rows, setRows] = useState<Message[]>(initialMessages);
  const aliasIdsWithRule = useAutoApproveAliasIds();
  // Currency-overrides inline mapper — Props.currencyOverrides is server-
  // computed, static per page load (review.astro's loadCurrencyOverrides).
  // Converted to state so a successful POST from the Amount cell's override
  // Popover (CurrencyLabel.tsx's onOverrideMapped) can mutate it live: every
  // row sharing the same raw currency text re-resolves immediately, no page
  // reload. Every other consumer below (isForeignCurrency, needsBaseAmount,
  // CurrencyLabel) reads this stateful `currencyOverrides`, not the prop.
  const [currencyOverrides, setCurrencyOverrides] = useState<Record<string, string>>(initialCurrencyOverrides);
  // Tracks which row AND which action (approve vs reject) is in flight —
  // a single loadingId shared by both buttons made Reject visually spin
  // whenever Approve was clicked on the same row, and vice versa.
  const [loadingAction, setLoadingAction] = useState<{ id: number; action: 'approve' | 'reject' | 'delete' } | null>(null);
  const [baseAmountDrafts, setBaseAmountDrafts] = useState<Record<number, string>>({});
  const [savingBaseAmountId, setSavingBaseAmountId] = useState<number | null>(null);
  const [bulkSending, setBulkSending] = useState(false);
  const [apiCallTarget, setApiCallTarget] = useState<Message | null>(null);
  const [smsModalTarget, setSmsModalTarget] = useState<Message | null>(null);
  const [diagnoseTarget, setDiagnoseTarget] = useState<Message | null>(null);
  const [editTarget, setEditTarget] = useState<Message | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  // HDD-TODO #243 — 'auto' = null on the wire; only shown/sent for dynamic templates.
  const [editDirection, setEditDirection] = useState<EditDirection>('auto');
  const editIsDynamic = editTarget != null && (editTarget.typeDirection === 'dynamic' || editTarget.directionSource === 'override');
  // HDD-TODO #200 — null = not split. Kept apart from editDraft so the draft's
  // all-strings key loops (save body, EDIT_FIELD_LABEL) stay untouched.
  const [editSplits, setEditSplits] = useState<DraftSplitPart[] | null>(null);
  // HDD-TODO — which field the edit Drawer/Modal should focus once its open
  // transition finishes, when opened via a From/To cell's pencil icon
  // rather than the row's ⋮ menu. Null keeps the library's own default
  // (rc-component/util's useLockFocus.syncFocus falls back to the first
  // focusable descendant, i.e. Amount) untouched for every other entry point.
  const [editFocusField, setEditFocusField] = useState<'manualFrom' | 'manualTo' | 'category' | 'tags' | null>(null);
  // HDD-TODO #190 — gates category/tags' declarative `open` prop (below)
  // so it can only ever flip true AFTER the Modal/Drawer's own open
  // transition has fully settled (set from `afterOpenChange(true)`, same
  // callback the manualFrom/manualTo .click() already uses). Reset to
  // false in openEdit(), i.e. false for the whole render where the
  // Modal/Drawer and the AutoComplete/Select first mount.
  //
  // Root cause this fixes: editFocusField used to gate `open` on its own,
  // which made it true on that same mount render — the Category/Tags
  // AutoComplete/Select's very first render, DURING the Modal's own
  // enter transition. rc-trigger's stretch feature measures the trigger
  // element's width exactly once per open transition
  // (getBoundingClientRect() inside its CSSMotion "prepare" phase) and
  // never re-measures afterward unless the trigger's own box size later
  // changes — which it doesn't, since the Modal/Drawer transition
  // animates the dialog shell, not the field. A bad measurement taken
  // mid-transition (the field's true width isn't settled yet) froze the
  // popup at 8px wide, and because this Modal reuses the same
  // AutoComplete/Select instance across every row's edit (editFormBody is
  // the only thing that remounts, gated on editDraft, not on this field),
  // that bad width stuck for every subsequent open of the same field for
  // the rest of the page session, not just the one that triggered it.
  // Gating `open` on this flag instead means the control mounts first
  // with `open` falsy (its first-ever render is a normal, unforced
  // mount), and only gets forced open once afterOpenChange(true) proves
  // the dialog's own transition — and therefore the trigger's final
  // layout — has already settled.
  //
  // Do NOT drive this by calling a method on the control from inside
  // afterOpenChange (e.g. a synthetic .click()/.focus()) — that's the
  // approach already tried and reverted for this exact afterOpenChange
  // (see the Modal/Drawer's own comment below): it raced the Modal's
  // focus trap and left the tags Select's input stuck open. This is a
  // different use of the same callback — it only flips a boolean gate
  // that an already-declarative `open` prop reads, it never imperatively
  // operates on the control — so it doesn't reproduce that bug.
  const [editFocusFieldReady, setEditFocusFieldReady] = useState(false);
  // Category's AutoComplete uses its own `value` as both the committed
  // category AND the search-box text (no separate concept, unlike Tags'
  // Select which keeps committed chips and typed search text apart) — so
  // reopening an already-set category pre-fills the search box with the
  // saved value, and filterOption then narrows the suggestion list down
  // to whatever (often just itself) contains that exact text, reading as
  // an empty/near-empty dropdown. Owner-reported live, root-caused via
  // direct measurement (dropdown showed exactly 1 option: the current
  // value). Fix: filterOption always matches everything as long as the
  // input hasn't diverged from whatever it was AT FOCUS TIME — captured
  // here on the field's own onFocus, not tied to the editFocusField
  // mechanism, so this fixes every entry point (badge, ⋮ menu), not just
  // the new one. Real substring filtering kicks in the moment the user
  // actually types something different. A plain ref doesn't work here —
  // AutoComplete recomputes its filtered list during render, not
  // reactively when a ref's value mutates, so onFocus needs to trigger a
  // real re-render for the next filterOption call to see the update.
  const [categoryFocusValue, setCategoryFocusValue] = useState('');
  // Tracks whether the user actually interacted with the From/To picker
  // this edit session, as opposed to it merely showing a display-only seed
  // (see draftFromMessage's resolvedFrom/resolvedTo fallback comment).
  const [manualFromTouched, setManualFromTouched] = useState(false);
  const [manualToTouched, setManualToTouched] = useState(false);
  // HDD-TODO #141 — same touched-flag pattern as manualFrom/manualTo (#136):
  // distinguishes a genuine edit to the converted-amount field from the
  // display-only seed draftFromMessage fills in from the row's existing
  // computedBaseAmount, so saving an unrelated field (Date, say) doesn't
  // silently resend a now-stale converted amount as a fresh explicit
  // override every time this form is used.
  const [baseAmountTouched, setBaseAmountTouched] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<number[]>([]);
  const [rematchingId, setRematchingId] = useState<number | null>(null);
  // Chat-originated — ignore this row's message *type* directly from the
  // Review row's ⋮ menu, no trip to Settings → Banks required. Same
  // `PUT /api/message-types/[id] {ignored}` endpoint #158 already wired up
  // for the Settings ⋮ menu — this is just a second, faster entry point to
  // the identical toggle, not a new mechanism.
  const [togglingIgnoreTypeId, setTogglingIgnoreTypeId] = useState<number | null>(null);
  const [bulkRematching, setBulkRematching] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  // Ids that arrived via a live 'message:new' SSE event since this
  // component mounted — deliberately NOT seeded from initialMessages, so a
  // row present on page load never gets flagged "new". Clearing policy:
  // no explicit removal. An id keeps its flame for as long as the row
  // stays in the pending queue (the literal ask was "stands out from ones
  // that were already there when the page loaded", not "arrived in the
  // last N seconds") — and once the row leaves pending_review/post_failed
  // (approved/rejected/deleted), it drops out of `pending` and the flame
  // stops rendering regardless of whether the id lingers in this set.
  const [newlyArrivedIds, setNewlyArrivedIds] = useState<Set<number>>(new Set());
  const isMobile = useIsMobile();
  const [tablePageSize, setTablePageSize] = useTablePageSize();
  const headingRef = useRef<HTMLDivElement>(null);
  const stickyOffset = useStickyOffset(headingRef);
  const closeEditDrawer = useCallback(() => { setEditTarget(null); setEditDraft(null); setEditFocusField(null); }, []);
  const swipeScopeClass = useSwipeToClose(isMobile && editTarget !== null, closeEditDrawer); // HDD-TODO #49
  const { lookup: accountTypeLookup, ready: accountLookupReady } = useFireflyAccountLookup();
  // HDD-TODO #160 — backs the Category/Tags fields in the Edit-extracted-
  // fields popup below.
  const fireflyCategories = useFireflyCategories();
  const fireflyTags = useFireflyTags();
  useRemoveSkeleton();
  const cellPaddingPx = useRowSpacingPx();
  const fontSizePx = useFontSizePx();
  // #145 — buildAmoledTheme() was called fresh on every render (same
  // uncached-object antd-cssinjs cost as #144's FireflyAccountSelect fix).
  const theme = useMemo(() => buildAmoledTheme(cellPaddingPx, fontSizePx), [cellPaddingPx, fontSizePx]);
  // HDD-TODO #23 — persisted per-column widths, desktop only (see
  // desktopColumns below; `columns` itself stays unwrapped for
  // MobileCardList/useMobileFilterChips, neither of which reads
  // onHeaderCell or cares about a resized width).
  const {
    widths: columnWidths, setWidth: setColumnWidth, resetWidth: resetColumnWidth,
    // HDD-TODO #196 — the table-layout: auto -> fixed switchover, and
    // double-click-to-reset's switched-table variant (restores one column
    // to its switchover-measured width).
    seedWidths: seedColumnWidths, resetToDefaultWidth: resetColumnToDefaultWidth,
  } = useColumnWidths('review');
  const obfuscateBalance = useBalanceObfuscation();
  const [modal, modalContextHolder] = Modal.useModal();
  const { highlightedId } = useJumpToRow();

  // HDD-TODO #200 — Save stays blocked while a split's parts don't validate.
  const editSplitBlocked = editSplits !== null && !checkDraftSplit(editDraft?.extractedAmount ?? '', editSplits).ok;

  function openEdit(msg: Message, focusField: 'manualFrom' | 'manualTo' | 'category' | 'tags' | null = null) {
    setEditTarget(msg);
    setEditDraft(draftFromMessage(msg));
    setEditDirection(editDirectionFor(msg));
    setEditSplits(draftSplitsFromJson(msg.splits));
    setManualFromTouched(false);
    setManualToTouched(false);
    setBaseAmountTouched(false);
    setEditFocusField(focusField);
    setEditFocusFieldReady(false); // HDD-TODO #190 — see its own declaration comment
  }

  // category/tags focus — decoupled from the Modal/Drawer's own
  // afterOpenChange (see that callback's comment for why: live-verified
  // inconsistent between the two fields, the tags Select never releasing
  // in one run). The `open` prop on the AutoComplete/Select itself (their
  // own branches below) already forces the dropdown visibly open the
  // instant editFocusField is set, well before this fires — this effect
  // only needs to win the literal keyboard-focus race against the Modal's
  // own focus trap. 350ms comfortably exceeds antd's default Modal/Drawer
  // transition duration (~300ms) so the field is guaranteed mounted.
  //
  // Deliberately does NOT release editFocusField itself (an earlier
  // version did, on this same timer) — owner-reported live: that closed
  // the dropdown again within ~350ms, before there was ever a real chance
  // to see or use it. Release is the field's own onOpenChange below,
  // firing only on a genuine close (the user selects something, clicks
  // away, or presses Escape) — the dropdown now stays open exactly as
  // long as a normal Select would once a user has it open.
  // HDD-TODO #190 — also gated on editFocusFieldReady now (previously
  // just editFocusField): the 350ms delay exists to win the keyboard-
  // focus race against the Modal's own focus trap, not to wait for the
  // dropdown to be open — but firing before editFocusFieldReady is true
  // would try to focus a field whose dropdown the `open` prop hasn't
  // been allowed to show yet. Keying the timer off the same
  // transition-settled signal the `open` prop itself uses (rather than a
  // fixed delay from mount, guessing it outlasts the transition) means
  // this can't fire early on a slower device/transition either.
  useEffect(() => {
    if ((editFocusField !== 'category' && editFocusField !== 'tags') || !editFocusFieldReady) return;
    const timer = setTimeout(() => {
      (document.getElementById(EDIT_FOCUS_TARGET_ID) as HTMLElement | null)?.focus();
    }, 350);
    return () => clearTimeout(timer);
  }, [editFocusField, editFocusFieldReady]);

  // Returns true when the edit was committed. The ⚡ button needs that
  // answer so a failed save can leave the popup open with the draft
  // intact instead of silently proceeding — the Save button itself
  // ignores the value and is unaffected.
  async function saveEdit(): Promise<boolean> {
    if (!editTarget || !editDraft) return false;
    if (editSplitBlocked) return false;
    setEditSaving(true);
    try {
      // #259 — accounts staged in the From/To pickers are created in Firefly
      // first; a failed create stops here with the draft intact.
      const staged = await createStagedAccounts([editDraft.manualFrom, editDraft.manualTo]);
      if (!staged) return false;
      // manualFrom/manualTo are AccountFieldValue|null, not plain trimmed
      // strings — split into the 4 flat columns the API expects (same
      // splitting pattern #117 used for messageTypes' fromAccount fields).
      // Only actually sent as an override if the field was touched this
      // session or a real override already existed — otherwise editDraft's
      // resolvedFrom/resolvedTo display seed (see draftFromMessage) would
      // silently freeze a dynamic tier-1-4 resolution the first time this
      // form gets saved for an unrelated field (Amount, Date, ...).
      const hadFromOverride = editTarget.manualFromAccountMappingId != null || !!editTarget.manualFromAccount;
      const hadToOverride = editTarget.manualToAccountMappingId != null || !!editTarget.manualToAccount;
      const sendFrom = manualFromTouched || hadFromOverride;
      const sendTo = manualToTouched || hadToOverride;
      const body: Record<string, unknown> = {
        manualFromAccount: sendFrom && editDraft.manualFrom?.kind === 'firefly' ? staged.rename(editDraft.manualFrom.name) : null,
        manualFromAccountMappingId: sendFrom && editDraft.manualFrom?.kind === 'mapping' ? editDraft.manualFrom.mappingId : null,
        manualFromAccountId: sendFrom ? pickedAccountId(editDraft.manualFrom, staged) : null,
        manualToAccount: sendTo && editDraft.manualTo?.kind === 'firefly' ? staged.rename(editDraft.manualTo.name) : null,
        manualToAccountMappingId: sendTo && editDraft.manualTo?.kind === 'mapping' ? editDraft.manualTo.mappingId : null,
        manualToAccountId: sendTo ? pickedAccountId(editDraft.manualTo, staged) : null,
        // HDD-TODO #160 — the real array; edit.ts stringifies it at the
        // route boundary, same convention as the rest of this feature.
        tags: editDraft.tags,
      };
      for (const key of Object.keys(editDraft) as (keyof EditDraft)[]) {
        if (key === 'manualFrom' || key === 'manualTo' || key === 'computedBaseAmount' || key === 'tags') continue;
        if (key === 'description') continue; // sent below, manual rows only
        body[key] = editDraft[key].trim() || null;
      }
      // HDD-TODO #217 — a manual transaction's description is required; never blank it.
      if (isManualTxRow(editTarget) && editDraft.description.trim()) body.description = editDraft.description.trim();
      // HDD-TODO #141 — only sent when the user actually edited the
      // converted-amount field this session (see baseAmountTouched's own
      // comment). Omitting the key entirely when untouched — rather than
      // resending editDraft's unchanged seed value — is what lets
      // editMessage's existing amount/currency-changed auto-clear-and-
      // recompute keep working normally for every edit that doesn't touch
      // this field.
      // HDD-TODO #200 — array to split/keep split, null to unsplit.
      body.splits = editSplits ? splitsPayload(editSplits) : null;
      if (editIsDynamic) body.direction = editDirection === 'auto' ? null : editDirection;
      if (baseAmountTouched) {
        body.computedBaseAmount = editDraft.computedBaseAmount.trim() || null;
      }
      const res = await fetch(`/api/messages/${editTarget.id}/edit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        void notify.error(staged.created
          ? `Account created in Firefly; the transaction wasn't saved: ${await res.text()}`
          : `Edit failed: ${await res.text()}`);
        return false;
      }
      rememberFireflyCategoryAndTags(editDraft.category, editDraft.tags);
      setEditTarget(null);
      setEditDraft(null);
      setEditFocusField(null);
      await refresh();
      return true;
    } finally {
      setEditSaving(false);
    }
  }

  // Item 10 — re-runs classification for a row that's already in Review,
  // for when a newly-created (more specific) type should really claim it
  // instead of whatever matched it originally. Never auto-posts even if
  // the newly-matched type has auto_approve on — see rematchMessage's own
  // comment for why.
  async function rematch(id: number) {
    setRematchingId(id);
    try {
      const res = await fetch(`/api/messages/${id}/rematch`, { method: 'POST' });
      if (!res.ok) {
        void notify.error(`Re-match failed: ${await res.text()}`);
        return;
      }
      const { changed, newTypeId } = await res.json();
      if (!changed) void notify.info('No change — this message already has the best match.');
      else if (newTypeId === null) void notify.info('This message now matches an ignore rule and was moved to Ignored.');
      else void notify.success('Matched a different type — fields updated.');
      await refresh();
    } finally {
      setRematchingId(null);
    }
  }

  // Same confirm copy/shape as SettingsPopup's handleToggleIgnored — one
  // fact (what the toggle does), two entry points. This row's own message
  // isn't touched (#158 precedent: only future pending_triage messages are
  // affected), so no local refresh() beyond the type list is needed here.
  function ignoreType(msg: Message) {
    if (msg.typeId == null) return;
    const typeId = msg.typeId;
    const typeName = msg.typeName ?? msg.bankSlug;
    modal.confirm({
      title: `Ignore "${typeName}"?`,
      content: 'Every future matching message is dropped straight to Ignored — no extraction, no Review/Triage. Existing pending_triage messages for this bank are re-evaluated immediately; messages already sitting in Review/History (including this one) are untouched.',
      okText: 'Ignore',
      onOk: async () => {
        setTogglingIgnoreTypeId(typeId);
        try {
          const res = await fetch(`/api/message-types/${typeId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ignored: true }),
          });
          if (!res.ok) {
            void notify.error(`Failed to ignore type: ${await res.text()}`);
            return;
          }
          void notify.success(`"${typeName}" is now ignored.`);
        } finally {
          setTogglingIgnoreTypeId(null);
        }
      },
    });
  }

  const refresh = useCallback(async (): Promise<Message[]> => {
    // Mirrors review.astro's initial query (pending_review OR post_failed) —
    // the single-status endpoint was dropping post_failed rows on every
    // client-side refresh, pre-existing bug surfaced while testing Phase 9.
    // #151 — try/catch around the fetch() calls themselves, not just the
    // res.ok check below: a network-level failure (dropped connection,
    // dev-server HMR reload mid-request, backgrounded-tab throttling)
    // makes fetch() reject outright, which would otherwise throw uncaught
    // and skip the error toast entirely.
    let reviewRes: Response, failedRes: Response;
    try {
      [reviewRes, failedRes] = await Promise.all([
        fetch('/api/messages?status=pending_review'),
        fetch('/api/messages?status=post_failed'),
      ]);
    } catch (err) {
      void notify.error(`Failed to load review queue (${String(err)}) — showing last known data.`);
      return [];
    }
    if (reviewRes.ok && failedRes.ok) {
      const [reviewRows, failedRows] = await Promise.all([reviewRes.json(), failedRes.json()]);
      // Each fetch is individually newest-first (server-side orderBy in
      // /api/messages), but concatenating two separately-sorted lists
      // doesn't interleave them correctly — re-sort the merged set, same
      // pattern as HistoryTable's refresh().
      const nextRows: Message[] = [...reviewRows, ...failedRows].sort(
        (a, b) => new Date(b.smsTs).getTime() - new Date(a.smsTs).getTime(),
      );
      setRows(nextRows);
      // Prune selection of any row that left pending_review (approved/
      // rejected/etc. by another action or another session) since the
      // last refresh — a stale selected id would otherwise silently
      // inflate the "N selected" count without a matching visible row.
      const stillPending = new Set(nextRows.filter(r => r.status === 'pending_review').map(r => r.id));
      setSelectedRowKeys(keys => keys.filter(id => stillPending.has(id)));
      return nextRows;
    }
    // #151 — previously swallowed silently: the table just kept showing
    // whatever it last had, no error, no indication a refresh failed.
    void notify.error(
      `Failed to load review queue (${!reviewRes.ok ? reviewRes.status : failedRes.status}) — showing last known data.`,
    );
    return [];
  }, []);

  useSSE((ev: SSEEvent) => {
    if (ev.type === 'message:new') {
      if (ev.id !== undefined) {
        setNewlyArrivedIds((prev) => (prev.has(ev.id!) ? prev : new Set(prev).add(ev.id!)));
      }
      void refresh();
    } else if (ev.type === 'message:update') {
      void refresh();
    }
  });

  async function approve(id: number) {
    setLoadingAction({ id, action: 'approve' });
    try {
      const res = await fetch(`/api/messages/${id}/approve`, { method: 'POST' });
      const errorText = res.ok ? null : await res.text();
      const nextRows = await refresh();
      if (errorText !== null) {
        // Same popup a click on the row's own Status tag opens — the
        // updated row (with the Firefly request/response Approve just
        // recorded) is only available after refresh(), not from `res`
        // itself, which is just the plain-text error from the approve
        // endpoint.
        const updated = nextRows.find(r => r.id === id);
        void notify.error(`Approve failed: ${errorText}`, withFireflyAuthAction(res, {
          onClick: updated && hasApiCallData(updated) ? () => setApiCallTarget(updated) : undefined,
        }));
      }
    } finally {
      setLoadingAction(null);
    }
  }

  async function saveBaseAmount(id: number) {
    const amount = baseAmountDrafts[id];
    if (!amount || isNaN(parseFloat(amount))) return;
    setSavingBaseAmountId(id);
    try {
      const res = await fetch(`/api/messages/${id}/base-amount`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount }),
      });
      if (!res.ok) void notify.error(`Save failed: ${await res.text()}`);
      await refresh();
    } finally {
      setSavingBaseAmountId(null);
    }
  }

  async function sendAllToFirefly() {
    if (selectedRowKeys.length === 0) return;
    setBulkSending(true);
    try {
      const res = await fetch('/api/messages/bulk-approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: selectedRowKeys }),
      });
      if (!res.ok) {
        void notify.error(`Bulk send failed: ${await res.text()}`);
        return;
      }
      const { sent, failed, skipped, skippedNeedsDirection = 0, skippedInProgress = 0 } = await res.json();
      const parts = [`${sent} sent`, `${failed} failed`];
      const missingBase = skipped - skippedNeedsDirection - skippedInProgress;
      if (missingBase > 0) parts.push(`${missingBase} skipped (missing base amount)`);
      if (skippedNeedsDirection > 0) parts.push(`${skippedNeedsDirection} skipped (need a direction, pick it in Edit)`);
      if (skippedInProgress > 0) parts.push(`${skippedInProgress} skipped (already being posted)`);
      // X-Firefly-Status is set on the 200 when any post failed.
      void notify.info(parts.join(', '), withFireflyAuthAction(res));
      setSelectedRowKeys([]);
      await refresh();
    } finally {
      setBulkSending(false);
    }
  }

  async function reject(id: number) {
    setLoadingAction({ id, action: 'reject' });
    try {
      const res = await fetch(`/api/messages/${id}/reject`, { method: 'POST' });
      if (!res.ok) void notify.error(`Reject failed: ${await res.text()}`);
      await refresh();
    } finally {
      setLoadingAction(null);
    }
  }

  // Bulk Rematch/Delete: client-side fan-out over the existing single-row
  // endpoints (same approach TypeBuilder uses for saving several card
  // mappings at once) rather than new dedicated bulk endpoints — each row's
  // own validation already lives server-side per-id, no bulk-specific logic
  // to duplicate. No bulk Edit: extracted-field edits are inherently
  // per-row (different messages have different field values), there's no
  // sensible single form for editing several at once.
  async function rematchSelected() {
    // HDD-TODO #217 — manual transactions never went through the parser.
    const manualIds = new Set(pending.filter(isManualTxRow).map((m) => m.id));
    const ids = selectedRowKeys.filter((id) => !manualIds.has(Number(id)));
    if (ids.length === 0) return;
    setBulkRematching(true);
    try {
      const results = await Promise.all(
        ids.map((id) => fetch(`/api/messages/${id}/rematch`, { method: 'POST' })),
      );
      const failed = results.filter((r) => !r.ok).length;
      void notify.info(failed > 0
        ? `${results.length - failed} re-matched, ${failed} failed`
        : `${results.length} re-matched`);
      await refresh();
    } finally {
      setBulkRematching(false);
    }
  }

  async function deleteSelected() {
    if (selectedRowKeys.length === 0) return;
    setBulkDeleting(true);
    try {
      const results = await Promise.all(
        selectedRowKeys.map((id) => fetch(`/api/messages/${id}/delete`, { method: 'POST' })),
      );
      const failed = results.filter((r) => !r.ok).length;
      void notify.info(failed > 0
        ? `${results.length - failed} deleted, ${failed} failed`
        : `${results.length} deleted`);
      setSelectedRowKeys([]);
      await refresh();
    } finally {
      setBulkDeleting(false);
    }
  }

  async function deleteMsg(id: number) {
    setLoadingAction({ id, action: 'delete' });
    try {
      const res = await fetch(`/api/messages/${id}/delete`, { method: 'POST' });
      if (!res.ok) void notify.error(`Delete failed: ${await res.text()}`);
      await refresh();
    } finally {
      setLoadingAction(null);
    }
  }

  const pending = rows.filter((r) => r.status === 'pending_review' || r.status === 'post_failed');

  // Empty state via ConfigProvider's renderEmpty (antd's own documented
  // pattern: https://ant.design/components/table.md). No "toggle data"
  // concept exists in Ashkeeper, so the action button is a real Refresh
  // against /api/messages instead of a demo dummy-dataset swap.
  const renderEmpty = () => (
    <Empty image={<BonfireIcon />} description="No messages pending review.">
      <Button icon={<ReloadOutlined />} onClick={() => void refresh()}>Refresh</Button>
    </Empty>
  );

  // Filter options built from what's actually present, not a hardcoded bank
  // list — stays correct as banks are added/removed in Settings. Filter must
  // match what the column renders (typeName, falling back to bankSlug) —
  // see HDD-TODO #96.
  const typeFilters = [...new Set(pending.map(typeColumnLabel))]
    .sort()
    .map((label) => ({ text: label, value: label }));

  // HDD-TODO #168 follow-up — options for Amount's Category/Tags filter
  // section, same "built from what's actually present" precedent as
  // typeFilters just above.
  const categoryFilterOptions = [...new Set(pending.map((m) => m.category).filter((c): c is string => !!c))].sort();
  const tagFilterOptions = [...new Set(pending.flatMap((m) => parseTags(m.tags)))].sort();

  // Item 3 — optional columns auto-show based on whether any currently
  // loaded row actually has the field populated, rather than a user-facing
  // toggle. Derived fresh on every render (table sizes here are small, no
  // memoization needed) so a column appears/disappears as rows refresh via
  // SSE without any persisted preference to get out of sync.
  //
  // #3/#41 follow-up: `rows.some(...)` over an empty array is always
  // `false`, so an empty Review queue silently dropped both columns
  // entirely instead of showing them (empty) in their normal fill-column
  // role — the `rows.length === 0` clause forces both back on for that
  // case specifically, without touching the original "hide when loaded
  // rows genuinely carry no From/To data" behavior for the non-empty case.
  const showFrom = rows.length === 0 || rows.some((r) => !!r.resolvedFrom);
  // HDD-TODO #36 — extractedFromAccount is source-side only (never a "To"
  // fallback candidate, see resolve-accounts.ts), so only extractedToAccount
  // is checked here alongside resolvedTo.
  const showTo = rows.length === 0
    || rows.some((r) => !!r.resolvedTo || !!r.extractedToAccount);
  // HDD-TODO #3 — From/To are the intended "fill" columns (their `width`
  // is deliberately left unset below — see the hug columns' comment on why
  // that matters); when neither is present for the currently loaded rows,
  // a blank spacer column takes over that role instead. Same pattern as
  // HistoryTable.tsx's identical needsSpacer.
  // HDD-TODO #46 — `width` staying unset here is still correct (fill
  // behavior preserved), but the rendered value itself is now capped at a
  // fixed px ceiling inside AccountCell.tsx, not left to grow unbounded —
  // see that file's comment for why an uncapped fill column could push
  // Amount/Status/Actions off the table's right edge.
  const needsSpacer = !showFrom && !showTo;

  // Item — renamed from "Card" to "From": not every type resolves its
  // source from a card (e.g. Home Account is a plain static fromAccount, no
  // card tag involved), so showing raw card digits was misleading for
  // those rows. resolvedFrom is the actual effective account a post would
  // use — the card_accounts mapping when cardResolvesSide is 'source' and
  // one exists, the type's static fromAccount otherwise — computed
  // server-side by the same resolveAccounts() attemptFireflyPost uses, so
  // this column can never show something different from what actually posts.
  // HDD-TODO #256 — "Always approve this payee" on each aliased side (From and
  // To independently), hidden once that side's alias has an entry. The cap
  // prefill is the row's amount in the base currency (a foreign row's base
  // amount, if set).
  function autoApproveFor(msg: Message, side: 'from' | 'to'): (() => void) | undefined {
    const a = side === 'to' ? msg.aliasedTo : msg.aliasedFrom;
    const aliasId = a?.id;
    const ruleId = a?.ruleId;
    if (!a || aliasId == null || ruleId == null || aliasIdsWithRule.has(aliasId)) return undefined;
    const amount = isForeignCurrency(msg.extractedCurrency, preferredCurrency, currencyOverrides) ? msg.computedBaseAmount : msg.extractedAmount;
    return () => requestAutoApprove({
      ruleId, alias: a.alias,
      maxAmount: amount && /^\d+(\.\d+)?$/.test(amount) ? amount : null,
    });
  }

  const fromColumn: ColumnsType<Message>[number] = {
    title: 'From',
    key: 'from',
    onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
    // HDD-TODO #4 — search by the resolved account name actually shown in
    // this column (see the render() just below), not a raw field; a row
    // with no resolved source never matches any non-empty search term.
    filterDropdown: (props: FilterDropdownProps) => <SearchFilterDropdown {...props} placeholder="Search From" />,
    filterIcon: searchFilterIcon,
    onFilter: textOnFilter((msg: Message) => msg.resolvedFrom),
    render: (_, msg) => (
      <AccountCell
        value={msg.resolvedFrom}
        categoryLabel={msg.resolvedFrom ? accountTypeLookup.get(msg.resolvedFrom, msg.resolvedFromId) : undefined}
        // HDD-TODO #118 — same openEdit(msg) the ⋮ menu's "Edit extracted
        // fields" item already triggers; every Review row is editable
        // (no status gating here, unlike HistoryTable's canEditPosted).
        // Passing 'manualFrom' focuses this exact field once the Drawer/
        // Modal opens, instead of the library's own first-field default.
        onEdit={() => openEdit(msg, 'manualFrom')}
        // HDD-TODO #155 — no status gating, unlike onEdit above: reading a
        // display value is always safe to redirect.
        onOverride={() => requestAccountOverride(msg.resolvedFrom)}
        onAutoApprove={autoApproveFor(msg, 'from')}
      />
    ),
  };

  // Account and Merchant merged into one "To" column: a row's destination
  // is one or the other, never genuinely both (a transfer resolves to an
  // account number, a card purchase resolves to a merchant name) — showing
  // them as separate columns left one of the pair blank on every row.
  // resolvedTo (server-side, resolve-accounts.ts) already applies the full
  // precedence — a static toAccount, then a card/account mapping, then the
  // to_account literal fallback — so it's the value to show whenever a real
  // type matched; the raw extracted field is only a fallback for
  // unclassified rows (Triage), where resolvedTo is always null.
  // HDD-TODO #36 — extractedFromAccount is source-side only and never a
  // "To" fallback candidate (see resolve-accounts.ts); extractedToAccount
  // is now the single destination-side raw field (previously split across
  // extractedAccount/extractedMerchant).
  // HDD-TODO #4 — same resolvedTo/extractedToAccount precedence the
  // render() below applies, so search matches what the user actually reads
  // in the cell.
  function toValueFor(msg: Message): string | null {
    return msg.resolvedTo ?? msg.extractedToAccount ?? null;
  }

  const toColumn: ColumnsType<Message>[number] = {
    title: 'To',
    key: 'to',
    filterDropdown: (props: FilterDropdownProps) => <SearchFilterDropdown {...props} placeholder="Search To" />,
    filterIcon: searchFilterIcon,
    onFilter: textOnFilter(toValueFor),
    render: (_, msg) => {
      const value = toValueFor(msg);
      const matched = value ? accountTypeLookup.get(value, value === msg.resolvedTo ? msg.resolvedToId : null) : undefined;
      // Merchant-driven destinations (no static account/card mapping) that
      // don't match an existing Firefly account yet aren't unresolvable —
      // Firefly auto-creates an Expense account by that name on POST. Say
      // so instead of showing nothing, since "no match" alone reads as an
      // error rather than the expected first-time-merchant case.
      // HDD-TODO #36 — with account/merchant merged into one
      // extractedToAccount field, "merchant-driven" now means the shown
      // value is exactly the raw fallback (resolve-accounts.ts case 3: no
      // card/account mapping and no static toAccount configured), not a
      // real resolved Firefly account name.
      const isMerchantDriven = !!msg.extractedToAccount && value === msg.extractedToAccount;
      const categoryLabel = matched ?? (isMerchantDriven && value && accountLookupReady ? 'Will default to Expense account' : undefined);
      return (
        <AccountCell
          value={value}
          categoryLabel={categoryLabel}
          labelPending={isMerchantDriven && !matched && !accountLookupReady}
          onEdit={() => openEdit(msg, 'manualTo')}
          onOverride={() => requestAccountOverride(value)}
          onAutoApprove={autoApproveFor(msg, 'to')}
        />
      );
    },
  };

  // "New arrival" flame — sits immediately after the row-selection checkbox
  // (the checkbox itself isn't part of this `columns` array; antd injects
  // it as its own leftmost column via the `rowSelection` prop), ahead of
  // Date/Time and Message Type. Conditional like showFrom/showTo just below
  // — no permanently-empty 32px column when nothing's arrived live yet.
  const showNewColumn = pending.some((r) => newlyArrivedIds.has(r.id));
  const newArrivalColumn: ColumnsType<Message>[number] = {
    title: '',
    key: 'newArrival',
    width: 32,
    render: (_, msg) =>
      newlyArrivedIds.has(msg.id) ? (
        <Tooltip title="Arrived just now — new since you opened this page">
          {/* Item #8 — spark-rise (global.css) adds a few drifting/fading
              particles alongside the existing glow pulse, not instead of
              it. .ak-spark-wrap positions the 3 .ak-spark dots relative
              to the icon; both animations run independently. */}
          <span className="ak-spark-wrap">
            <FireFilled
              style={{
                color: 'var(--color-ember)',
                fontSize: '0.95rem',
                // Reuses the existing bonfire-glow-pulse keyframe (global.css)
                // rather than inventing a new animation — same slow, dim
                // "living firelight" language the app already uses.
                animation: 'bonfire-glow-pulse 4.5s ease-in-out infinite',
              }}
            />
            <span className="ak-spark" />
            <span className="ak-spark" />
            <span className="ak-spark" />
          </span>
        </Tooltip>
      ) : null,
  };

  const columns: ColumnsType<Message> = [
    ...(showNewColumn ? [newArrivalColumn] : []),
    {
      title: 'Date / Time',
      dataIndex: 'smsTs',
      key: 'dateTime',
      align: 'right',
      // HDD-TODO #3 — antd's default auto table-layout (rc-table's
      // ColGroup, confirmed by reading its source) treats a column `width`
      // as a lower bound only: rendered width = max(specified, min-content).
      // Combined with the nowrap onCell below, any small `width` here makes
      // the column hug its true content width with no excess whitespace.
      // From/To below are left with no `width` (unset), so they absorb
      // 100% of whatever horizontal space is left over — the browser's
      // auto-table-layout algorithm, not antd-specific behavior. The pixel
      // value below is a floor, not a target; it never needs tuning for
      // label length or font-size changes.
      //
      // #3/#41 follow-up: "Date / Time" is a space-separated multi-word
      // header label, and antd adds its own sort icon into the `<th>` —
      // confirmed by testing that this combination wraps to a second line
      // at the `width: 1` floor (unlike single-word headers like "Amount"
      // or "Status", which can't wrap without a hyphenation break browsers
      // don't insert). onCell's nowrap only ever covered the data `<td>`;
      // onHeaderCell applies the identical fix to the `<th>` itself. The
      // floor is also bumped from the bare `1` to a small headroom value —
      // still far short of the pre-#3 bloated width — so the column isn't
      // relying purely on forced overflow to stay single-line.
      width: 100,
      onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      sorter: (a, b) => new Date(a.smsTs).getTime() - new Date(b.smsTs).getTime(),
      defaultSortOrder: 'descend',
      // HDD-TODO #6 — range filter alongside the existing sorter; both
      // icons land in the same nowrap'd header, same fix #3/#41 already
      // applied to Message Type's sorter+filters combination.
      filterDropdown: (props: FilterDropdownProps) => <DateRangeFilterDropdown {...props} />,
      filterIcon: dateRangeFilterIcon,
      onFilter: dateRangeOnFilter((msg: Message) => msg.smsTs),
      render: (smsTs: string) => (
        <Tooltip title={formatFullDateTime(smsTs)}>
          <span>{formatFriendlyDateTime(smsTs)}</span>
        </Tooltip>
      ),
    },
    {
      title: 'Message Type',
      dataIndex: 'bankSlug',
      key: 'bank',
      // #3/#41 follow-up: same wrap fix as the Date/Time column just above
      // — "Message Type" is a two-word header, and this column also gets
      // both a sort icon and a filter-trigger icon from antd (sorter +
      // filters below), so it needs slightly more headroom than Date/Time.
      width: 120,
      onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      sorter: (a, b) => a.bankSlug.localeCompare(b.bankSlug),
      filters: typeFilters,
      onFilter: (value, msg) => typeColumnLabel(msg) === value,
      // HDD-TODO #82 — this used to also show a "MANUAL" Tag (msg.source ===
      // 'manual') via a flex row; that's now a Source KVP card in
      // SmsBodyModal instead (see the SmsBodyModal source={} prop below),
      // so the extra flex wrapper this column needed just to position that
      // Tag is gone too.
      render: (_, msg) => (
        <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.3 }}>
          <span>{typeColumnLabel(msg)}<DirectionSuffix msg={msg} /></span>
          {msg.typeName && <span style={{ fontSize: '0.75rem', color: 'var(--color-muted)' }}>{msg.bankSlug}</span>}
          <TrailLine msg={msg} currency={preferredCurrency} />
          {/* HDD-TODO #217 — a manual row has no SMS, so its description is the only identifying text. */}
          {isManualTxRow(msg) && msg.description && (
            <span dir="auto" style={{ fontSize: '0.75rem', color: 'var(--color-muted)' }}>{msg.description}</span>
          )}
        </span>
      ),
    },
    ...(showFrom ? [fromColumn] : []),
    ...(showTo ? [toColumn] : []),
    {
      title: 'Amount',
      key: 'amount',
      width: 1,
      align: 'right',
      onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      // #3/#41 follow-up — same header-wrap fix as Date/Time and Message
      // Type: adding the HDD-TODO #5 range filter next to the existing
      // sorter puts two icons in this header, which can wrap at the bare
      // `width: 1` floor without this.
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      sorter: (a, b) => (parseFloat(a.extractedAmount ?? '0') - parseFloat(b.extractedAmount ?? '0')),
      // HDD-TODO #5 — filters the raw extractedAmount magnitude, same
      // simplification the sorter above already makes (no FX conversion).
      filterDropdown: (props: FilterDropdownProps) => (
        <AmountRangeFilterDropdown {...props} categoryOptions={categoryFilterOptions} tagOptions={tagFilterOptions} />
      ),
      onFilter: amountOnFilter(
        (msg: Message) => msg.extractedAmount,
        (msg: Message) => msg.category,
        (msg: Message) => parseTags(msg.tags),
      ),
      // Item 16.1/16.2 — the separate Base amount column is gone; a foreign-
      // currency row now shows its resolved base amount as the primary
      // value (still computedBaseAmount driving the actual Firefly post,
      // unchanged from Phase 9) with a small icon to the right instead of
      // a whole column. Hovering the icon reveals the original foreign
      // amount, mirroring the old column's tooltip content.
      render: (_, msg) => {
        if (!msg.extractedAmount) {
          return <span style={{ color: 'var(--color-muted)' }}>—</span>;
        }
        // HDD-TODO #2 — masks the displayed number only; the currency code
        // (a separate sibling span at every branch below) stays visible per
        // the "keep currency visible" judgment call in obfuscate.ts.
        const displayAmount = (v: string) => (obfuscateBalance ? maskAmount(v) : v);
        const isForeign = isForeignCurrency(msg.extractedCurrency, preferredCurrency, currencyOverrides);
        if (!isForeign) {
          return (
            <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
              <span style={{ fontFamily: 'var(--font-mono)' }}>
                {displayAmount(msg.extractedAmount)} <CurrencyLabel raw={msg.extractedCurrency} currencyOverrides={currencyOverrides} onOverrideMapped={setCurrencyOverrides} />
              </span>
              <CategoryTagBadges
                category={msg.category}
                tags={msg.tags}
                splits={msg.splits}
                onCategoryClick={() => openEdit(msg, 'category')}
                onTagsClick={() => openEdit(msg, 'tags')}
              />
            </span>
          );
        }
        if (msg.computedBaseAmount) {
          return (
            <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontFamily: 'var(--font-mono)' }}>{displayAmount(msg.computedBaseAmount)} {preferredCurrency}</span>
                <Tooltip
                  title={
                    <>
                      Original: {displayAmount(msg.extractedAmount)}{' '}
                      <CurrencyLabel raw={msg.extractedCurrency} currencyOverrides={currencyOverrides} />
                    </>
                  }
                >
                  <GlobalOutlined style={{ color: 'var(--color-muted)', cursor: 'default' }} />
                </Tooltip>
                <CurrencyLabel raw={msg.extractedCurrency} currencyOverrides={currencyOverrides} onOverrideMapped={setCurrencyOverrides} iconOnly />
              </span>
              <CategoryTagBadges
                category={msg.category}
                tags={msg.tags}
                splits={msg.splits}
                onCategoryClick={() => openEdit(msg, 'category')}
                onTagsClick={() => openEdit(msg, 'tags')}
              />
            </span>
          );
        }
        // Foreign currency, no resolved base amount yet — the icon opens a
        // Popover with the same manual-override input the old Base amount
        // column carried (§7.7), just relocated rather than removed. The
        // "needs base amount" hint used to live in the Actions column next
        // to the disabled Approve button; moved here, under the value it
        // actually describes, so it isn't stranded next to an unrelated
        // action column.
        return (
          <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontFamily: 'var(--font-mono)' }}>
                {displayAmount(msg.extractedAmount)} <CurrencyLabel raw={msg.extractedCurrency} currencyOverrides={currencyOverrides} onOverrideMapped={setCurrencyOverrides} />
              </span>
              <Popover
                trigger="click"
                title="Enter base amount"
                content={
                  <span style={{ display: 'flex', gap: '6px' }}>
                    <Input
                      size="small"
                      inputMode="decimal"
                      placeholder={`Amount in ${preferredCurrency}`}
                      style={{ width: 110, fontFamily: 'var(--font-mono)' }}
                      value={baseAmountDrafts[msg.id] ?? ''}
                      onChange={(e: { target: { value: string } }) => {
                        const v = e.target.value;
                        setBaseAmountDrafts((d) => ({ ...d, [msg.id]: v }));
                      }}
                      onPressEnter={() => void saveBaseAmount(msg.id)}
                    />
                    <Button
                      size="small"
                      icon={savingBaseAmountId === msg.id ? <LoadingOutlined /> : <FileDoneOutlined />}
                      disabled={savingBaseAmountId === msg.id}
                      onClick={() => void saveBaseAmount(msg.id)}
                    >
                      Save
                    </Button>
                  </span>
                }
              >
                <WarningOutlined style={{ color: 'var(--color-ember)', cursor: 'pointer' }} />
              </Popover>
            </span>
            <span style={{ color: 'var(--color-muted)', fontSize: '0.75rem' }}>needs base amount</span>
            <CategoryTagBadges
              category={msg.category}
              tags={msg.tags}
              splits={msg.splits}
              onCategoryClick={() => openEdit(msg, 'category')}
              onTagsClick={() => openEdit(msg, 'tags')}
            />
          </span>
        );
      },
    },
    {
      title: 'Status',
      key: 'status',
      width: 1,
      onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      filters: [
        { text: 'Pending', value: 'pending_review' },
        { text: 'Failed', value: 'post_failed' },
      ],
      onFilter: (value, msg) => msg.status === value,
      render: (_, msg) => {
        const tag = msg.status === 'post_failed'
          ? <Tag color="error" style={STATUS_PILL_TAG_STYLE}>Failed</Tag>
          : <Tag color="default" style={STATUS_PILL_TAG_STYLE}>pending</Tag>;
        if (!hasApiCallData(msg)) return tag;
        return (
          <StatusPillButton
            onClick={() => setApiCallTarget(msg)}
            title="Click to inspect the Firefly API call"
          >
            {tag}
          </StatusPillButton>
        );
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      // HDD-TODO — pinned to the right edge (antd fixed columns:
      // https://ant.design/components/table) so the row's controls stay
      // reachable while scrolling a wide table horizontally. Requires
      // scroll.x on the <Table> below (already set — see
      // antd-table-responsive-width skill) and an explicit width so the
      // fixed column reserves the correct space; bumped from the old
      // hug-column `width: 1` to fit the merged-in View SMS button plus
      // Approve/Reject/⋮. Now back to a hug column (see width below).
      fixed: 'right',
      // Coordinator feedback (post-initial-pass) — the button group was
      // wrapping onto two lines: the old per-button `marginRight` spacing
      // inside a plain (non-flex) <span> doesn't force a single line by
      // itself, and 220px wasn't wide enough for View SMS + Approve +
      // Reject + ⋮ side by side. Widened to fit all four controls on one
      // row with real gap spacing (see the flex wrapper in render() below).
      // Hug column like History's: `width` is only a floor under table-layout:
      // auto, so with the nowrap flex group below it sizes to the widest button
      // group + cell padding (no hardcoded px, tracks font-size).
      width: 1,
      align: 'right',
      onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      render: (_, msg) => {
        const blocked = needsBaseAmount(msg, preferredCurrency, currencyOverrides);
        const pickDirection = needsDirectionPick(msg); // HDD-TODO #243
        const otherActionBusy = loadingAction !== null && loadingAction.id !== msg.id;
        const isApproving = loadingAction?.id === msg.id && loadingAction.action === 'approve';
        const isRejecting = loadingAction?.id === msg.id && loadingAction.action === 'reject';
        const isDeleting = loadingAction?.id === msg.id && loadingAction.action === 'delete';
        const rowBusy = isApproving || isRejecting || isDeleting || otherActionBusy;
        // icon prop instead of antd's own `loading` boolean: `loading` routes
        // the spinner through antd's CSSMotion width-transition wrapper,
        // which under preact/compat gets stuck mid-transition and renders
        // the spinner glyph on top of the label instead of reflowing it —
        // a plain icon swap lays out through normal flex, no transition.
        const approveButton = (
          <Button
            type="primary"
            size="small"
            icon={isApproving ? <LoadingOutlined /> : <CheckOutlined />}
            disabled={blocked || pickDirection || rowBusy}
            onClick={() => void approve(msg.id)}
          >
            Approve
          </Button>
        );
        return (
          // Explicit flex row, nowrap — a plain <span> with per-button
          // marginRight let inline content wrap once the group's combined
          // width exceeded the cell, even with onCell's whiteSpace:nowrap
          // (that only guards text runs, not block/inline-flex children
          // like antd Buttons). gap replaces the old marginRight spacing.
          <span style={{ display: 'flex', flexWrap: 'nowrap', alignItems: 'center', justifyContent: 'flex-end', gap: '8px' }}>
            {/* HDD-TODO — merged in from the removed standalone View SMS
                column; leftmost control in the Actions group, same
                ViewSmsButton/onClick wiring the old column used. */}
            {/* HDD-TODO #217 — a manual transaction has no SMS to view. */}
            {!isManualTxRow(msg) && <ViewSmsButton onClick={() => setSmsModalTarget(msg)} />}
            {blocked
              ? <Tooltip title="Enter a base amount before approving (§7.7)">{approveButton}</Tooltip>
              : pickDirection
                ? <Tooltip title="Pick a direction in Edit">{approveButton}</Tooltip>
                : approveButton}
            <Button
              danger
              size="small"
              icon={isRejecting ? <LoadingOutlined /> : <CloseOutlined />}
              disabled={rowBusy}
              onClick={() => void reject(msg.id)}
            >
              Reject
            </Button>
            <Dropdown
              trigger={['click']}
              disabled={rowBusy || rematchingId !== null}
              // HDD-TODO #119 — antd's default placement (bottomLeft) grows
              // the menu rightward from the trigger; this ⋮ button is the
              // rightmost element in the Actions column, so on a narrow
              // viewport that overflows the right edge and antd's
              // autoAdjustOverflow only corrects it *after* first layout —
              // the jarring "grows right then snaps left" repaint. Explicit
              // bottomRight grows leftward from the start, matching where
              // there's actually room, so there's nothing to correct.
              placement="bottomRight"
              menu={{
                items: [
                  // HDD-TODO #149 — mobile-only View SMS menu item removed
                  // (coordinator decision): ViewSmsButton now
                  // renders unconditionally as the leftmost Actions control
                  // on both desktop and mobile (MobileCardList reuses this
                  // same render() output), so a separate menu entry was a
                  // true duplicate. One canonical way to open the SMS body.
                  { key: 'edit', label: 'Edit extracted fields', icon: <EditOutlined /> },
                  // HDD-TODO #217 — manual rows never went through the parser.
                  ...(isManualTxRow(msg) ? [] : [
                    { key: 'rematch', label: 'Re-match against current message types', icon: <RetweetOutlined /> },
                    { key: 'diagnose', label: 'Diagnose match', icon: <BugOutlined /> },
                  ]),
                  {
                    key: 'ignoreType',
                    label: 'Ignore this message template',
                    icon: <EyeInvisibleOutlined />,
                    disabled: msg.typeId == null || togglingIgnoreTypeId === msg.typeId,
                  },
                  { type: 'divider' },
                  { key: 'delete', label: 'Delete permanently', icon: <DeleteOutlined />, danger: true },
                ],
                onClick: ({ key }: { key: string }) => {
                  if (key === 'edit') openEdit(msg);
                  else if (key === 'rematch') void rematch(msg.id);
                  else if (key === 'diagnose') setDiagnoseTarget(msg);
                  else if (key === 'ignoreType') ignoreType(msg);
                  else if (key === 'delete') {
                    modal.confirm({
                      title: 'Delete this transaction?',
                      content: "This permanently removes it — it won't appear in History or be recoverable.",
                      okText: 'Delete',
                      okButtonProps: { danger: true },
                      onOk: () => deleteMsg(msg.id),
                    });
                  }
                },
              }}
            >
              <Button
                size="small"
                icon={(isDeleting || rematchingId === msg.id) ? <LoadingOutlined /> : <MoreOutlined />}
              />
            </Dropdown>
          </span>
        );
      },
    },
    // Only when From/To are both absent — see needsSpacer's comment above.
    ...(needsSpacer ? [{ key: 'spacer', render: () => null }] : []),
  ];

  // HDD-TODO #23 — desktop-only resizable variant of `columns`. Checkbox is
  // never in this array (antd injects it via `rowSelection` below); the
  // flame-icon `newArrival` column (title: '') and the conditional
  // `spacer` are excluded automatically by withColumnResize's own rules.
  const desktopResize = withColumnResize(columns, {
    widths: columnWidths,
    cellPaddingPx,
    onResizeWidth: setColumnWidth,
    onResetWidth: resetColumnWidth,
    onSeedWidths: seedColumnWidths,
    onResetToDefaultWidth: resetColumnToDefaultWidth,
  });
  // HDD-TODO #196 — `columns` stays the name the <Table> reads; the
  // sibling scroll.x / tableLayout / selection-width values travel with
  // it because all four only make sense together (see ColumnResizeResult).
  const desktopColumns = desktopResize.columns;

  // HDD-TODO #143 — mobile-only chip filters. Desktop's <Table
  // dataSource={pending}> below is untouched and keeps filtering internally
  // through antd's own uncontrolled Table state; `visiblePending` is
  // identical to `pending` whenever isMobile is false, or when no chip
  // filter is active.
  const { chips, filteredRows: visiblePending } = useMobileFilterChips(pending, columns, MOBILE_FILTERS, isMobile);

  // Item 17 — only pending_review rows without a missing-base-amount block
  // are selectable; post_failed rows go through Approve/Retry individually
  // (bulkApproveMessages only ever touches pending_review server-side too).
  // Row glow for newly-arrived rows — a dim warm background wash, not a
  // box-shadow: box-shadow on a <tr> is unreliable under antd's
  // border-collapse table layout (silently clips at cell boundaries or
  // doesn't paint), while background is the mechanism onRowElevation
  // itself already relies on for the row-elevation effect. Layered as two
  // background values (a translucent ember wash over the existing
  // elevation color) rather than blending to a single flat color, so it
  // still reads correctly if onRowElevation's own base color ever changes.
  // Base alpha (last rgba) mirrors onRowElevation()'s own base in
  // antd-theme.ts (HDD-TODO #47/#120) — keep the two in sync if either changes.
  // HDD-TODO #124 — the glow deliberately overrides zebra striping rather
  // than layering on top of it (a third background variant per parity would
  // be more visual noise than the newly-arrived state needs); NEW_ROW_
  // BACKGROUND's own base alpha only needs to track onRowElevation's even-
  // row (non-striped) base, per the comment above.
  const NEW_ROW_BACKGROUND = 'linear-gradient(rgba(192, 109, 20, 0.07), rgba(192, 109, 20, 0.07)), rgba(10, 9, 8, 0.4)';
  function rowPropsWithGlow(msg: Message, index?: number) {
    const elevation = onRowElevation(msg, index);
    if (!newlyArrivedIds.has(msg.id)) return elevation;
    return { style: { ...elevation.style, background: NEW_ROW_BACKGROUND } };
  }

  // Mirrors rowPropsWithGlow's background wash for MobileCardList's <div>
  // cards, where box-shadow (or a tinted border) does paint reliably —
  // unlike the antd <tr> case above, a card is a plain div with no
  // border-collapse involved.
  function cardStyleForRow(msg: Message): preact.JSX.CSSProperties | undefined {
    // Item #10 — jump-to-row highlight takes priority over the new-arrival
    // glow when both would apply to the same card; it's the more transient
    // of the two and the one the user just triggered on purpose.
    if (highlightedId === msg.id) return MOBILE_HIGHLIGHT_STYLE;
    if (!newlyArrivedIds.has(msg.id)) return undefined;
    return {
      background: 'linear-gradient(rgba(192, 109, 20, 0.08), rgba(192, 109, 20, 0.08)), rgba(19,17,16,0.6)',
      borderColor: 'rgba(192, 109, 20, 0.4)',
    };
  }

  function getCheckboxProps(msg: Message) {
    // HDD-TODO #243 — same direction gate as the row's Approve button.
    return { disabled: msg.status !== 'pending_review' || needsBaseAmount(msg, preferredCurrency, currencyOverrides) || needsDirectionPick(msg) };
  }

  // HDD-TODO #30 — antd's desktop <Table> used to get a header "select all"
  // checkbox for free from rowSelection; MobileCardList has no header row at
  // all, so the same tri-state (all/some/none) control was built here
  // instead, scoped to ReviewTable's own mobile branch (Triage/History/
  // Ignored never pass rowSelection at all).
  // HDD-TODO #128 — desktop's <Table> now paginates (pagination={{pageSize}}
  // below), and antd's own built-in header checkbox only ever selects rows
  // on the *current page* once pagination is active (its selection hook
  // derives "select all" from the rendered page slice, not the full
  // dataSource — confirmed in antd/es/table/hooks/useSelection.js). That
  // would silently narrow "select all" to "select this page" on desktop,
  // diverging from both the previous no-pagination behavior and from
  // mobile's own full-dataset toggleSelectAll below. Fix: this same
  // full-`pending`-aware tri-state control is now also passed as
  // rowSelection.columnTitle, replacing antd's default page-scoped checkbox
  // on desktop too, so "select all" means the same thing regardless of
  // pagination or viewport.
  // HDD-TODO #143 — derived from `visiblePending`, not `pending`: with a
  // mobile chip filter active, "select all" must mean the rows the user can
  // actually see, never rows a filter is currently hiding (these feed
  // money-adjacent bulk actions). Identical to `pending` on desktop and on
  // mobile with no filter active, so neither path changes behavior.
  // HDD-TODO #172 — this tri-state math (and the "select all" toggle
  // itself) now lives in src/lib/selection.ts as plain, unit-tested
  // functions instead of being computed inline here — see that file's
  // tests for the cases this is expected to get right (N>1 select-all,
  // deselect-all, a filtered subset, disabled-row exclusion, tri-state at
  // 0/1/N-1/N).
  const selectableIds = computeSelectableIds(visiblePending, (msg) => getCheckboxProps(msg).disabled);
  const { allSelected, someSelected } = computeSelectionState(selectedRowKeys, selectableIds);
  function toggleSelectAll() {
    setSelectedRowKeys(computeToggleSelectAll(selectedRowKeys, selectableIds));
  }

  const rowSelection = {
    // HDD-TODO #196 — antd injects this column itself and gives it no
    // default width, so under `table-layout: fixed` it would be a second
    // elastic column splitting the remainder with the slack column. Fed
    // the width measured at switchover; `undefined` (antd's own default)
    // while the table is still on `auto`, and ignored by MobileCardList,
    // which shares this same object but renders no header row.
    columnWidth: desktopResize.selectionColumnWidth,
    selectedRowKeys,
    onChange: (keys: (string | number)[]) => setSelectedRowKeys(keys as number[]),
    getCheckboxProps,
    columnTitle: (
      <Checkbox
        checked={allSelected}
        indeterminate={someSelected}
        onChange={toggleSelectAll}
      />
    ),
  };

  // Already a single-column vertical stack (unlike TypeBuilder's fixed
  // `1fr 1fr` grid, which needed an isMobile fix to avoid overflow in a
  // narrow sheet) — no layout change needed for the mobile Drawer branch,
  // only the surrounding chrome (Modal vs. Drawer) differs.
  // HDD-TODO #141 — the converted-amount field only makes sense (and is
  // only shown) for a foreign-currency row — checked against the *live*
  // editDraft currency, not the row's original one, so toggling Currency
  // in the same session shows/hides it immediately rather than requiring a
  // re-open of the form.
  const editDraftIsForeign = isForeignCurrency(editDraft?.extractedCurrency ?? null, preferredCurrency, currencyOverrides);
  // HDD-TODO #200 — splitting is refused on foreign-currency rows.
  const splitDisabledReason = editDraftIsForeign || editTarget?.computedBaseAmount != null
    ? 'Not available for foreign-currency transactions.'
    : null;
  const editFieldKeys = (Object.keys(EDIT_FIELD_LABEL) as (keyof EditDraft)[])
    .filter((key) => key !== 'description' || (editTarget !== null && isManualTxRow(editTarget)))
    .filter((key) => key !== 'computedBaseAmount' || editDraftIsForeign)
    ;

  // the Category/Tags ⚡ shortcut. Owner Decision 4: a rule matches
  // the account name as it resolves AT INGEST, so the per-message manual
  // From/To redirect (tier 0) is excluded. resolvedFrom/resolvedTo include
  // it; ingestResolvedFrom/ingestResolvedTo are the tier-0-excluded pair
  // attachResolvedFrom/attachResolvedTo compute alongside them, and
  // resolve-accounts.test.ts pins those to what toResolutionRow feeds the
  // matcher. The disabled-reason copy and the row->payload mapping live in
  // src/lib/auto-tag-event.ts, shared with HistoryTable.
  const autoTagDisabledReason = autoTagRuleDisabledReason(editTarget);

  // The ⚡ writes now, so it takes the same in-flight gate the Save button
  // has (disabled={editSaving}) — without it a double-click fires two saves
  // and two dispatches. Kept out of autoTagRuleDisabledReason deliberately:
  // that helper answers "can this ROW support a rule", which is a property
  // of the row, not a transient busy flag, and folding the two together
  // would make its unit tests mean less than they do.
  const autoTagBtnDisabled = autoTagDisabledReason !== null || editSaving;
  const autoTagBtnTitle = autoTagDisabledReason ?? (editSaving ? 'Saving…' : AUTO_TAG_BTN_TITLE);

  // The ⚡ SAVES the open edit first, then dispatches (owner's call,
  // code-review finding 2). It used to end in closeEditDrawer(), a pure
  // discard — and this handler's own reason for existing is that the user
  // has just typed a category they want to keep, so it threw away exactly
  // what motivated the click, plus any Amount/Note edits in the same popup.
  //
  // Three things this ordering has to get right:
  //   1. A FAILED save must not proceed. saveEdit() already surfaces the
  //      error and leaves the popup open with the draft intact, so a false
  //      return simply stops here and the user can retry.
  //   2. The rule is built from the SAVED row, re-read from the server —
  //      extractedCard is editable in this very popup and feeds resolution
  //      tiers 1-3, so a save can change ingestResolvedFrom/To.
  //   3. Nothing is derived client-side; fetchAutoTagRuleSource re-reads the
  //      same attachResolved* output every table row already carries.
  //
  // saveEdit() also performs the close (setEditTarget/setEditDraft/
  // setEditFocusField all null, the same three Cancel clears — #168 round 8),
  // so there is no separate closeEditDrawer() call here and no sixth close
  // path that could skip the focus clear.
  async function createAutoTagRule(focus: 'category' | 'tags') {
    if (!editTarget || !editDraft || autoTagBtnDisabled) return;
    const messageId = editTarget.id;
    if (!await saveEdit()) return;
    const saved = await fetchAutoTagRuleSource(messageId);
    const detail = saved && autoTagDetailFromRow(saved, focus);
    if (!detail) {
      // The edit is committed either way, so this is never data loss — but
      // say so rather than opening Settings → Rules with no
      // explanation.
      void notify.error('Saved, but this transaction\'s details couldn\'t be read back — open Settings → Rules to add the line by hand.');
      return;
    }
    requestAutoTagRule(detail);
  }

  function renderEditField(key: keyof EditDraft) {
    if (!editDraft) return null;
    return (
        <div key={key}>
          {(key === 'category' || key === 'tags') ? (
            // the label and the ⚡ share one flex row so the button
            // sits on the label's own line, right-aligned, directly above the
            // full-width control; `marginBottom: 4px` moves off the label onto
            // this wrapper. Only Category and Tags — every other field keeps
            // its plain label. Not beside the control (would shrink the
            // AutoComplete and break the form's universal full-width rule) and
            // not below (an extra row, taller mobile Drawer).
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px' }}>
              <label style={{ display: 'block', color: 'var(--color-label)', fontSize: '0.75rem' }}>
                {EDIT_FIELD_LABEL[key]}
              </label>
              {/* Geometry cloned from AccountCell's own 20px override icon
                  button. Always visible, not hover-revealed — that reveal exists
                  to declutter a dense table cell, and there is nothing to
                  declutter in a one-field-per-row form. No class and no idle
                  background/border, so global.css's blanket
                  `button:not(.ant-btn)` rules supply Hover (a full background/
                  foreground inversion, per CLAUDE.md's FAHEDPIS rule for a small
                  control), Active and Focus for free.

                  A plain `title`, NEVER an antd <Tooltip>: #168 round 4
                  root-caused a hard crash ("Hook can only be invoked from render
                  methods") plus two simultaneously-mounted Modals from exactly
                  this shape — a Tooltip-wrapped trigger opening a Modal that
                  contains a nested antd Select. */}
              <button
                type="button"
                onClick={() => void createAutoTagRule(key)}
                disabled={autoTagBtnDisabled}
                title={autoTagBtnTitle}
                aria-label={autoTagBtnTitle}
                style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  width: '20px', height: '20px', flexShrink: 0, padding: 0,
                  border: 'none', background: 'transparent', color: 'var(--color-muted)',
                  cursor: autoTagBtnDisabled ? 'not-allowed' : 'pointer',
                  fontSize: '0.8rem', borderRadius: '4px',
                  opacity: autoTagBtnDisabled ? 0.5 : 1,
                }}
              >
                <ThunderboltOutlined />
              </button>
            </div>
          ) : (
            <label style={{ display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '4px' }}>
              {EDIT_FIELD_LABEL[key]}{key === 'computedBaseAmount' ? ` (${preferredCurrency})` : ''}
            </label>
          )}
          {key === 'extractedDate' ? (
            // HDD-TODO #60
            <DatePicker
              style={{ width: '100%' }}
              format="YYYY-MM-DD"
              value={parseExtractedDate(editDraft.extractedDate)}
              onChange={(_date: Dayjs | null, dateString: string | null) =>
                setEditDraft(d => d && { ...d, extractedDate: dateString ?? '' })}
            />
          ) : key === 'extractedTime' ? (
            // HDD-TODO #61
            <TimePicker
              style={{ width: '100%' }}
              format="HH:mm"
              value={parseExtractedTime(editDraft.extractedTime)}
              onChange={(_time: Dayjs | null, timeString: string | null) =>
                setEditDraft(d => d && { ...d, extractedTime: timeString ?? '' })}
            />
          ) : key === 'manualFrom' || key === 'manualTo' ? (
            // HDD-TODO #133 — manual override, decoupled from the raw
            // extractedFromAccount/extractedToAccount text. allowCustom is
            // required (typed free text must still work, matching Tab 1's
            // pre-#117 behavior); showMappingTab enables Tab 2 (Ashkeeper
            // card_accounts mappings for this row's bank).
            <FireflyAccountSelect
              id={key === editFocusField ? EDIT_FOCUS_TARGET_ID : undefined}
              value={editDraft[key]}
              onChange={(v) => {
                setEditDraft(d => d && { ...d, [key]: v });
                (key === 'manualFrom' ? setManualFromTouched : setManualToTouched)(true);
              }}
              allowCustom
              allowCreate
              defaultCurrency={normalizeExtractedCurrency(editDraft.extractedCurrency, currencyOverrides) ?? preferredCurrency}
              grouped
              showMappingTab
              bankSlug={editTarget?.bankSlug}
              refusal={editTarget ? editSideRefusal(editTarget, editDirection,
                key === 'manualFrom' ? editDraft.manualTo : editDraft.manualFrom,
                key === 'manualFrom' ? 'source' : 'destination') : undefined}
            />
          ) : key === 'description' ? (
            <Input
              value={editDraft.description}
              dir="auto"
              onChange={(e: { target: { value: string } }) =>
                setEditDraft(d => d && { ...d, description: e.target.value })}
            />
          ) : key === 'customNote' ? (
            // Free-text note posted to Firefly's `notes` field — a full
            // Input.TextArea rather than the single-line Input other
            // fields below get, since a note runs meaningfully longer
            // than a card number or currency code. rows kept small (2-3)
            // so it doesn't push the popup taller than the mobile
            // Drawer's scrollable body can comfortably hold.
            <Input.TextArea
              value={editDraft.customNote}
              onChange={(e: { target: { value: string } }) =>
                setEditDraft(d => d && { ...d, customNote: e.target.value })}
              autoSize={{ minRows: 2, maxRows: 3 }}
              dir="auto"
            />
          ) : key === 'category' ? (
            // HDD-TODO #160 — free text (Firefly auto-creates an unknown
            // category name), with existing categories offered as
            // suggestions rather than a closed dropdown.
            <AutoComplete
              className="ak-ellipsis-input"
              id={key === editFocusField ? EDIT_FOCUS_TARGET_ID : undefined}
              // Declarative open, not the manualFrom/manualTo click-trigger
              // — see the afterOpenChange comment above for why a
              // synthetic .click() doesn't reliably open an antd
              // Select/AutoComplete from inside a Modal's own open
              // transition. Normal release is the fixed-delay useEffect
              // near openEdit(); this only handles the user closing it
              // (a real click-away or Escape) *before* that timer fires —
              // gated on `open === false` specifically, since releasing on
              // *every* change (including the initial true) is what
              // caused the stuck-open/snapped-closed bugs this whole
              // mechanism went through — see that effect's own comment.
              //
              // HDD-TODO #190 — also requires editFocusFieldReady, not
              // just `key === editFocusField`: see that state's own
              // declaration comment for the sticky-8px-dropdown race this
              // closes.
              open={key === editFocusField && editFocusFieldReady && !editSplits ? true : undefined}
              onOpenChange={(open: boolean) => { if (!open && key === editFocusField) setEditFocusField(null); }}
              value={editDraft.category}
              options={fireflyCategories.map(c => ({ value: c }))}
              onChange={(v: string) => setEditDraft(d => d && { ...d, category: v })}
              onFocus={() => setCategoryFocusValue(editDraft?.category ?? '')}
              filterOption={(input: string, option?: { value: string }) =>
                input === categoryFocusValue || (option?.value ?? '').toLowerCase().includes(input.toLowerCase())}
              style={{ width: '100%' }}
            />
          ) : key === 'tags' ? (
            // HDD-TODO #160 — antd's own "tags" mode: existing tags are
            // offered as suggestions, typing anything else adds it as a
            // new tag chip (Firefly auto-creates an unknown tag name).
            <Select
              id={key === editFocusField ? EDIT_FOCUS_TARGET_ID : undefined}
              // See the category AutoComplete branch above for why this is
              // a declarative `open`, not the manualFrom/manualTo
              // click-trigger, and why onOpenChange only acts on `false`
              // — and HDD-TODO #190 for why editFocusFieldReady also gates it.
              open={key === editFocusField && editFocusFieldReady && !editSplits ? true : undefined}
              onOpenChange={(open: boolean) => { if (!open && key === editFocusField) setEditFocusField(null); }}
              mode="tags"
              value={editDraft.tags}
              options={fireflyTags.map(t => ({ value: t }))}
              onChange={(v: string[]) => setEditDraft(d => d && { ...d, tags: v })}
              style={{ width: '100%' }}
              tokenSeparators={[',']}
            />
          ) : (
            <Input
              value={editDraft[key] as string}
              onChange={(e: { target: { value: string } }) => {
                setEditDraft(d => d && { ...d, [key]: e.target.value });
                if (key === 'computedBaseAmount') setBaseAmountTouched(true);
              }}
              style={{ fontFamily: key === 'extractedAmount' || key === 'extractedCard' || key === 'computedBaseAmount' ? 'var(--font-mono)' : undefined }}
            />
          )}
        </div>
    );
  }

  const editFormBody = editDraft && (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: isMobile ? 0 : '8px' }}>
      {editFieldKeys.filter((key) => key !== 'category' && key !== 'tags').map((key) => renderEditField(key))}
      {/* HDD-TODO #243 — dynamic templates only. */}
      {editIsDynamic && <DirectionSelect target={editTarget} value={editDirection} onChange={setEditDirection} />}
      {/* HDD-TODO #200 — Category/Tags <-> split editor: one height-animated region. */}
      <SwapRegion swapKey={editSplits ? 'split' : 'single'}>
        {editSplits ? (
          <SplitEditor
              total={editDraft.extractedAmount}
              currency={editDraft.extractedCurrency}
              defaultNote={editDraft.customNote}
              parts={editSplits}
              onChange={setEditSplits}
              onUnsplit={(p) => {
                setEditSplits(null);
                setEditDraft(d => d && { ...d, category: p.category, tags: p.tags });
              }}
              categories={fireflyCategories}
              tags={fireflyTags}
            />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {renderEditField('category')}
            {renderEditField('tags')}
          </div>
        )}
      </SwapRegion>
    </div>
  );

  const editFooter = (
    <EditDialogFooter
      onCancel={() => { setEditTarget(null); setEditDraft(null); setEditFocusField(null); }}
      onSave={() => void saveEdit()}
      saving={editSaving}
      saveBlocked={editSplitBlocked}
      saveLabel="Save"
      split={{
        show: !editSplits,
        disabledReason: splitDisabledReason,
        onClick: () => editDraft && setEditSplits(seedSplit(editDraft.category, editDraft.tags)),
      }}
    />
  );

  return (
    <ConfigProvider theme={theme} renderEmpty={renderEmpty}>
      {modalContextHolder}
      <div
        ref={headingRef}
        class="ak-sticky-heading"
        style={{
          paddingBottom: '20px', display: 'flex', alignItems: 'center',
          // HDD-TODO #171 — was `justify-content: space-between,
          // flex-wrap: wrap`: on mobile the bulk-actions bar is pulled out
          // of this row entirely (position: fixed, see .ak-bulk-actions-bar
          // in global.css), so the only two items actually competing for
          // width here are the heading and the manual-message button — the
          // wrap this row used to fall back to just moved the button onto
          // its own line once "Add a manual message" didn't fit next to
          // "Pending Review" at mobile widths. Shortening the label
          // (below) closes most of that gap, but rather than trust an
          // exact px fit at every viewport, `nowrap` + the heading's own
          // ellipsis (immediately below) makes the heading the side that
          // gives way — the button never wraps to a second line regardless
          // of how narrow the screen gets.
          justifyContent: 'space-between', flexWrap: 'nowrap', gap: '10px',
        }}
      >
        <h2 style={{
          fontSize: '1.1rem', fontWeight: 600, color: 'var(--color-text)', margin: 0,
          display: 'flex', alignItems: 'center', minWidth: 0, flex: '1 1 auto', overflow: 'hidden',
        }}>
          {/* Only the text itself truncates — the count badge is a sibling
              flex item outside this span, so it never gets clipped. */}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
            Pending Review
          </span>
          <StatusCountBadge statuses={['pending_review', 'post_failed']} initialCount={pending.length} />
        </h2>
        {/* HDD-TODO #44 — manual-message button stays in its normal toolbar
            position on the right; the bulk-actions bar (when a selection is
            active) sits alongside it in the same right-hand group rather
            than replacing it, so neither ever overlaps or hides the other. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', flexShrink: 0 }}>
          {selectedRowKeys.length > 0 && (
            // Item #31 — .ak-bulk-actions-bar pins this above the fixed mobile
            // bottom nav (see global.css); no-op above the 640px breakpoint,
            // where it stays inline here next to the heading.
            <div className="ak-bulk-actions-bar" style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <span style={{ color: 'var(--color-muted)', fontSize: '0.8rem' }}>{selectedRowKeys.length} selected</span>
              <Button
                type="primary"
                icon={bulkSending ? <LoadingOutlined /> : <SendOutlined />}
                disabled={bulkSending}
                onClick={() => void sendAllToFirefly()}
              >
                Send selected to Firefly
              </Button>
              <Button
                icon={bulkRematching ? <LoadingOutlined /> : <RetweetOutlined />}
                disabled={bulkRematching}
                onClick={() => void rematchSelected()}
              >
                Re-match selected
              </Button>
              <Popconfirm
                title="Delete selected transactions?"
                description="This permanently removes them — they won't appear in History or be recoverable."
                okText="Delete"
                okType="danger"
                onConfirm={() => void deleteSelected()}
              >
                <Button danger icon={bulkDeleting ? <LoadingOutlined /> : <DeleteOutlined />} disabled={bulkDeleting}>
                  Delete selected
                </Button>
              </Popconfirm>
              {/* HDD-TODO #174 — trailing, icon-only X (owner's explicit call
                  over a leading/top-right position): last control in the
                  group, after Delete selected. On the stacked mobile bar it
                  falls onto its own row at the bottom; on the desktop inline
                  bar it trails the three action buttons. No visible text, so
                  `title`/`aria-label` carry the accessible name. Plain
                  default antd Button (no `type`/`danger`) — inherits the
                  theme's `borderRadius: 4` squircle token and all eight
                  FAHEDPIS states for free, so there's no bespoke icon-button
                  to build or theme by hand.
                  Deliberately never disabled by bulkSending/bulkRematching/
                  bulkDeleting: each of those async functions captures
                  `selectedRowKeys` in its own closure before its first
                  `await`, so clearing the selection mid-flight doesn't alter
                  an already-kicked-off request's id list — only what's left
                  selected once it finishes. Disabling this here would trap
                  the user in selection mode until a slow bulk call resolves,
                  which is the exact failure this control exists to prevent. */}
              <Button
                icon={<CloseOutlined />}
                title="Clear selection"
                aria-label="Clear selection"
                onClick={() => setSelectedRowKeys([])}
              />
            </div>
          )}
          {/* HDD-TODO #171 — "Add a manual message" was too long to sit next
              to "Pending Review" at mobile widths; shortened wording only
              (the leading "+" in the ticket text is the existing
              PlusOutlined icon, not literal text to add). Same label used
              on HistoryTable's identical button, for consistency. */}
          {/* HDD-TODO #44/#217 — split button; refresh() on dialog close re-pulls
              pending_review/post_failed so a new row shows without a reload. */}
          <AddMessageButton onChanged={() => void refresh()} />
        </div>
      </div>
      {isMobile ? (
        <>
          {chips}
          {selectableIds.length > 0 && (
            <div
              style={{
                display: 'flex', alignItems: 'center', gap: '8px',
                padding: '10px 4px', marginBottom: '4px',
              }}
            >
              <Checkbox
                checked={allSelected}
                indeterminate={someSelected}
                onChange={toggleSelectAll}
              />
              <span style={{ color: 'var(--color-muted)', fontSize: '0.8rem' }} onClick={toggleSelectAll}>
                {allSelected ? 'Deselect all' : 'Select all'}
              </span>
            </div>
          )}
          <MobileCardList
            rows={visiblePending}
            columns={columns}
            rowSelection={rowSelection}
            emptyView={renderEmpty()}
            getRowStyle={cardStyleForRow}
            // HDD-TODO #176 — Error FAHEDPIS state. Only Review can ever hold
            // a post_failed row (History/Triage/Ignored's own status sets
            // never include it — checked before wiring, see MobileCardList's
            // getRowState doc comment).
            getRowState={(msg) => (msg.status === 'post_failed' ? 'error' : undefined)}
          />
        </>
      ) : (
        // Item #7 — 1px surrounding border, matching antd-theme.ts's
        // colorBorderSecondary (the same #3a332c the table's own row
        // dividers already use) rather than antd's `bordered` prop, which
        // draws internal cell gridlines instead of a single outer border.
        // Sticky header: see HistoryTable's identical wrapper (overflow: clip, own stacking
        // context, border-top carried by .ant-table-sticky-holder).
        <div style={{ border: '1px solid var(--color-border)', borderRadius: '4px', borderTop: 'none', overflow: 'clip', position: 'relative', zIndex: 0 }}>
          <Table
            rowKey="id"
            columns={desktopColumns}
            components={{ header: { cell: ResizableHeaderCell } }}
            dataSource={pending}
            pagination={{ pageSize: tablePageSize, pageSizeOptions: PAGE_SIZE_OPTIONS, onChange: (_page: number, size: number) => setTablePageSize(size) }}
            onRow={rowPropsWithGlow}
            rowClassName={(msg: Message) => (highlightedId === msg.id ? 'ak-row-highlight' : '')}
            rowSelection={rowSelection}
            sticky={{ offsetHeader: stickyOffset }}
            // HDD-TODO #196 — 'max-content' until this table's first
            // resize, then the explicit widths' pixel total; see
            // ColumnResizeResult. Still always set, so the table scrolls
            // within itself instead of blowing out the page
            // (antd-table-responsive-width skill).
            scroll={{ x: desktopResize.scrollX }}
            tableLayout={desktopResize.tableLayout}
          />
        </div>
      )}
      <ApiCallModal
        open={apiCallTarget !== null}
        onClose={() => setApiCallTarget(null)}
        responseStatus={apiCallTarget?.fireflyResponseStatus ?? null}
        messageId={apiCallTarget?.id ?? null}
        errorMessage={apiCallTarget?.fireflyPostError ?? null}
        bankSlug={apiCallTarget?.bankSlug}
        typeName={apiCallTarget?.typeName}
        fireflyUrl={fireflyUrl}
        knownAmounts={[apiCallTarget?.extractedAmount, apiCallTarget?.computedBaseAmount, apiCallTarget?.extractedAvailableBalance]}
      />
      <SmsBodyModal
        open={smsModalTarget !== null}
        onClose={() => setSmsModalTarget(null)}
        messageId={smsModalTarget?.id ?? 0}
        smsBody={smsModalTarget?.smsBody ?? null}
        rawPayload={smsModalTarget?.rawPayload ?? null}
        bankSlug={smsModalTarget?.bankSlug}
        typeName={smsModalTarget?.typeName ?? null}
        source={smsModalTarget?.source}
        extractedAmount={smsModalTarget?.extractedAmount ?? null}
        extractedCurrency={smsModalTarget?.extractedCurrency ?? null}
        extractedCard={smsModalTarget?.extractedCard ?? null}
        extractedFromAccount={smsModalTarget?.extractedFromAccount ?? null}
        extractedToAccount={smsModalTarget?.extractedToAccount ?? null}
        extractedDate={smsModalTarget?.extractedDate ?? null}
        extractedTime={smsModalTarget?.extractedTime ?? null}
        extractedAvailableBalance={smsModalTarget?.extractedAvailableBalance ?? null}
        tokenValues={smsModalTarget?.tokenValues ?? null}
      />
      <DiagnoseMatchModal
        open={diagnoseTarget !== null}
        onClose={() => setDiagnoseTarget(null)}
        message={diagnoseTarget}
      />
      {isMobile ? (
        <Drawer
          open={editTarget !== null}
          onClose={() => { setEditTarget(null); setEditDraft(null); setEditFocusField(null); }}
          // Fires after the slide-up transition finishes — later than
          // @rc-component/drawer's own initial focus-lock pass, so this
          // wins the race and actually sticks (see EDIT_FOCUS_TARGET_ID's
          // comment above). A real .click() (not just .focus()) so the
          // From/To picker's own Popover/Drawer panel opens immediately
          // too, not just a focus ring on the still-collapsed trigger.
          afterOpenChange={(isOpen: boolean) => {
            // Only manualFrom/manualTo (FireflyAccountSelect's own button)
            // want a synthetic .click() here — clicking it both focuses the
            // trigger AND opens its Popover via that component's own React
            // state, so the open survives even if the Modal's focus trap
            // later reclaims literal DOM focus. category/tags are antd
            // Select/AutoComplete: a .click() on their internal input lost
            // that same race (QA-found, #168 follow-up) — Select's open
            // state depends on the input staying focused, and the Modal's
            // own focus management was winning that race, leaving the
            // dropdown never-opened and focus stranded on the Modal's
            // close button instead. Those two fields use a declarative
            // `open` prop instead (see their own branches below), immune
            // to the same race by construction.
            if (isOpen && (editFocusField === 'manualFrom' || editFocusField === 'manualTo')) {
              document.getElementById(EDIT_FOCUS_TARGET_ID)?.click();
            }
            // category/tags: never call a method on the control here —
            // that's the manualFrom/manualTo approach above, and it's
            // already documented (this comment, historically) as
            // unreliable for category/tags specifically: a synthetic
            // .click()/.focus() on their internal input lost the race
            // against this Modal/Drawer's own focus trap, inconsistently
            // between the two fields. Those two fields' keyboard focus is
            // still handled by the separate fixed-delay useEffect keyed on
            // editFocusField, for that same reason.
            //
            // HDD-TODO #190 — this callback DOES now gate those two
            // fields' dropdown-open state, but only by flipping a boolean
            // (editFocusFieldReady) that their own declarative `open` prop
            // reads — it never touches the control directly, so it
            // doesn't reproduce the bug above. This is what stops the
            // AutoComplete/Select's `open` prop going true on the same
            // render the control first mounts (DURING this dialog's own
            // enter transition, when rc-trigger's one-shot stretch
            // measurement of the trigger's width isn't reliable yet) — see
            // editFocusFieldReady's own declaration comment for the full
            // mechanism and the sticky-8px-wide-dropdown symptom it fixes.
            if (isOpen) setEditFocusFieldReady(true);
          }}
          placement="bottom"
          title="Edit extracted fields"
          // 80%, taller than ManualMessageDialog's 60% — this form has 7
          // fields vs. that dialog's bank dropdown + textarea, needs more
          // room to avoid the body itself scrolling awkwardly inside a
          // short sheet.
          size="80%"
          styles={{
            // Same ghosting fix as ApiCallModal/SmsBodyModal/
            // ManualMessageDialog — colorBgElevated (antd-theme.ts) is
            // translucent by design for a centered, mask-dimmed Modal; a
            // bottom sheet flush against page content needs an opaque
            // background instead. See antd-modal-mobile-bottom-sheet skill.
            section: { borderRadius: '16px 16px 0 0', backgroundColor: 'var(--color-surface)' },
            body: { paddingBottom: 'calc(20px + env(safe-area-inset-bottom))' },
          }}
          classNames={{ body: swipeScopeClass }}
          footer={editFooter}
        >
          {editFormBody}
        </Drawer>
      ) : (
        <Modal
          title="Edit extracted fields"
          width={640}
          open={editTarget !== null}
          // Same .click()-not-.focus() reasoning as the Drawer branch above.
          afterOpenChange={(isOpen: boolean) => {
            // Only manualFrom/manualTo (FireflyAccountSelect's own button)
            // want a synthetic .click() here — clicking it both focuses the
            // trigger AND opens its Popover via that component's own React
            // state, so the open survives even if the Modal's focus trap
            // later reclaims literal DOM focus. category/tags are antd
            // Select/AutoComplete: a .click() on their internal input lost
            // that same race (QA-found, #168 follow-up) — Select's open
            // state depends on the input staying focused, and the Modal's
            // own focus management was winning that race, leaving the
            // dropdown never-opened and focus stranded on the Modal's
            // close button instead. Those two fields use a declarative
            // `open` prop instead (see their own branches below), immune
            // to the same race by construction.
            if (isOpen && (editFocusField === 'manualFrom' || editFocusField === 'manualTo')) {
              document.getElementById(EDIT_FOCUS_TARGET_ID)?.click();
            }
            // category/tags: never call a method on the control here —
            // that's the manualFrom/manualTo approach above, and it's
            // already documented (this comment, historically) as
            // unreliable for category/tags specifically: a synthetic
            // .click()/.focus() on their internal input lost the race
            // against this Modal/Drawer's own focus trap, inconsistently
            // between the two fields. Those two fields' keyboard focus is
            // still handled by the separate fixed-delay useEffect keyed on
            // editFocusField, for that same reason.
            //
            // HDD-TODO #190 — this callback DOES now gate those two
            // fields' dropdown-open state, but only by flipping a boolean
            // (editFocusFieldReady) that their own declarative `open` prop
            // reads — it never touches the control directly, so it
            // doesn't reproduce the bug above. This is what stops the
            // AutoComplete/Select's `open` prop going true on the same
            // render the control first mounts (DURING this dialog's own
            // enter transition, when rc-trigger's one-shot stretch
            // measurement of the trigger's width isn't reliable yet) — see
            // editFocusFieldReady's own declaration comment for the full
            // mechanism and the sticky-8px-wide-dropdown symptom it fixes.
            if (isOpen) setEditFocusFieldReady(true);
          }}
          onCancel={() => { setEditTarget(null); setEditDraft(null); setEditFocusField(null); }}
          footer={editFooter}
        >
          {editFormBody}
        </Modal>
      )}
    </ConfigProvider>
  );
}
