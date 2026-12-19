import { useStickyOffset } from './useStickyOffset.js';
import { useState, useCallback, useMemo, useEffect, useRef } from 'preact/hooks';
import { ConfigProvider, Table, Tag, Empty, Tooltip, Button, Modal, Drawer, Input, DatePicker, TimePicker, Dropdown, AutoComplete, Select, Checkbox } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import {
  ReloadOutlined, EditOutlined, DeleteOutlined,
  LoadingOutlined, MoreOutlined, BugOutlined,
  RollbackOutlined, ThunderboltOutlined, TagsOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import type { FilterDropdownProps } from 'antd/es/table/interface';
import { notify } from './notify.js';
import { withFireflyAuthAction } from '../lib/firefly-auth.js';
import { useSSE, type SSEEvent } from './useSSE.js';
import { BonfireIcon } from './BonfireIcon.jsx';
import { StatusCountBadge } from './StatusCountBadge.jsx';
import { formatFriendlyDateTime, formatFullDateTime } from '../lib/format-date.js';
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
import { DirectionSuffix, DirectionSelect, editDirectionFor, type EditDirection } from './DirectionSuffix.js';
import { typeColumnLabel, isManualTxRow } from '../lib/manual-row.js';
import { MobileCardList } from './MobileCardList.jsx';
import { useIsMobile } from './useIsMobile.js';
import { useSwipeToClose } from './useSwipeToClose.js';
import { useFireflyAccountLookup } from './useFireflyAccountLookup.js';
import { useFireflyCategories, useFireflyTags, rememberFireflyCategoryAndTags } from './useFireflyCategoriesAndTags.js';
import { AccountCell } from './AccountCell.jsx';
import { requestAccountOverride } from '../lib/account-override-event.js';
import { TrailLine, autoApproveEntryTip, type TrailAlias, type TrailRow } from './TrailLine.jsx';
import { resolvedCurrencyText } from './CurrencyLabel.jsx';
import { useColumnWidths } from './useColumnWidths.js';
import { ResizableHeaderCell, withColumnResize } from './ColumnResize.jsx';
import {
  requestAutoTagRule, autoTagRuleDisabledReason, autoTagDetailFromRow, fetchAutoTagRuleSource,
} from '../lib/auto-tag-event.js';
import { FireflyAccountSelect, type AccountFieldValue } from './FireflyAccountSelect.js';
import { createStagedAccounts, pickedAccountId, idString, editSideRefusal } from './staged-accounts.js';
import { normalizeExtractedCurrency } from '../lib/firefly.js';
import { useRemoveSkeleton } from './useRemoveSkeleton.js';
import { useJumpToRow, MOBILE_HIGHLIGHT_STYLE } from './useJumpToRow.js';
import {
  SearchFilterDropdown, searchFilterIcon, textOnFilter,
  AmountRangeFilterDropdown, amountOnFilter,
  DateRangeFilterDropdown, dateRangeFilterIcon, dateRangeOnFilter,
} from './TableFilters.jsx';
import { AutoTagDialog } from './AutoTagDialog.jsx';
import { computeSelectionState, toggleSelectAll as computeToggleSelectAll } from '../lib/selection.js';
import { useMobileFilterChips, type MobileFilterDef } from './MobileFilterChips.jsx';

// HDD-TODO #143 — mobile filter chips, one per filterable column. Order
// here is the chip order on screen (From/To first — the pair a user scans
// by most often — then the rest in column order). Each `key` matches a
// column key defined below; From/To are skipped automatically on a dataset
// where those columns aren't rendered at all (see showFrom/showTo).
const MOBILE_FILTERS: MobileFilterDef[] = [
  { key: 'from', label: 'From', kind: 'text' },
  { key: 'to', label: 'To', kind: 'text' },
  { key: 'bank', label: 'Message Type' },
  { key: 'dateTime', label: 'Date / Time', kind: 'date' },
  { key: 'amount', label: 'Amount', kind: 'amount' },
  { key: 'status', label: 'Status' },
];

// HDD-TODO #97 — extractedDate/extractedTime edit fields render as
// DatePicker/TimePicker; same plugin extension ReviewTable.tsx needs for
// dayjs's strict multi-format parse.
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
  // HDD-TODO #131 — needed so ApiCallModal's knownAmounts (literal-masking
  // free-text like an error message) covers this figure the same way
  // ReviewTable.tsx's identical field already does. Already reaches this
  // client for free via getTableColumns(messages) spread in history.astro
  // and api/messages/index.ts — see
  // .claude/skills/messages-column-getTableColumns-spread/SKILL.md — this
  // is purely the client-side type/wiring half of the fix.
  computedBaseAmount: string | null;
  extractedDate: string | null;
  extractedTime: string | null;
  // Phase B — see ReviewTable.tsx's identical field; passed straight
  // through to SmsBodyModal, which parses it.
  tokenValues: string | null;
  // HDD-TODO #133 — see ReviewTable.tsx's identical Message fields for the
  // full rationale (manual override, decoupled from the raw extracted*
  // text above).
  manualFromAccount: string | null;
  manualFromAccountMappingId: number | null;
  manualToAccount: string | null;
  manualToAccountMappingId: number | null;
  // #262 — Firefly id of a manualFrom/ToAccount picked from the live list.
  manualFromAccountId?: number | null;
  manualToAccountId?: number | null;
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
  // #275 — messages.edited_auto_approve_kind
  editedAutoApproveKind?: 'none' | 'type' | 'entry';
  autoTagRule?: TrailRow['autoTagRule'];
  // HDD-TODO #116 — added so DiagnoseMatchModal can default its type
  // picker to the row's posted type, same as Review's identical field.
  typeId: number | null;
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
  fireflyTransactionId: string | null;
  fireflyPostError: string | null;
  hasFireflyRequest: boolean;
  fireflyResponseStatus: number | null;
  // Free-text note posted to Firefly's own `notes` field on the
  // transaction — see ReviewTable.tsx's identical field for the full
  // rationale.
  customNote: string | null;
  // HDD-TODO #217 — Firefly description; only editable on manual_tx rows.
  description: string | null;
  // HDD-TODO #160 — see ReviewTable.tsx's identical fields.
  category: string | null;
  tags: string | null;
  // HDD-TODO #200 — raw JSON SplitPart[] (length >= 2) or null.
  splits?: string | null;
}

interface Props {
  initialMessages: Message[];
  fireflyUrl?: string;
  // Mirrors ReviewTable.tsx's identical prop — needed so the Amount cell
  // can display the resolved ISO currency code instead of the raw
  // extracted string (see CurrencyLabel.tsx). Loaded server-side in
  // history.astro via fx.ts's loadCurrencyOverrides, same as review.astro.
  currencyOverrides: Record<string, string>;
  // #259 — the new-account form's currency when the row has none.
  preferredCurrency?: string;
}

function hasApiCallData(msg: Message): boolean {
  return msg.hasFireflyRequest || msg.fireflyPostError !== null;
}

// HDD-TODO #97 — statuses History's table now covers: a row that started
// 'approved' can move to 'edit_failed' (local correction saved, re-push to
// Firefly failed) or 'deleted' (removed from Firefly, row kept for the
// record) via the new Edit/Delete-posted actions below. Both are real
// reachable states, not error conditions the table should hide.
const HISTORY_STATUSES = ['approved', 'auto_approved', 'edit_failed', 'deleted'] as const;

// #275 — rows "Edit the posted transaction" accepts (editPostedMessage's own
// gate): approved / edit_failed, plus a posted auto_approved row.
function canEditPosted(msg: Message): boolean {
  return msg.status === 'approved' || msg.status === 'edit_failed' || (msg.status === 'auto_approved' && !!msg.fireflyTransactionId);
}

// #275 — an auto-approved row edited in History (now 'approved') still shows,
// and filters, as Auto with ✏️; edit_failed keeps its red pill until a resync.
function editedAuto(msg: Message): boolean {
  return msg.status === 'approved' && (msg.editedAutoApproveKind ?? 'none') !== 'none';
}
function shownStatus(msg: Message): string {
  return editedAuto(msg) ? 'auto_approved' : msg.status;
}

// Same 7-field editable set as ReviewTable's pre-post EditDraft — see
// edit-posted.ts's EDITABLE_KEYS, which mirrors edit.ts's own list exactly.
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
  customNote: string;
  description: string; // HDD-TODO #217 — manual_tx rows only
  category: string;
  // HDD-TODO #160 — see ReviewTable.tsx's identical field.
  tags: string[];
}

// Mirrors ReviewTable.tsx's identical EDIT_FOCUS_TARGET_ID — see its
// comment for why this needs to win the race against
// @rc-component/drawer|dialog's own initial focus-lock pass.
const EDIT_FOCUS_TARGET_ID = 'ak-history-edit-focus-target';

// The ⚡'s label when it is usable. Deliberately NOT ReviewTable's wording:
// this table's save path is edit-posted, which re-syncs the transaction to
// the already-posted Firefly record. A button that pushes to Firefly has to
// say so before it is pressed, not in the toast afterwards.
const AUTO_TAG_BTN_TITLE = 'Save this transaction, re-sync it to Firefly, and create an auto-tag rule from it';

const EDIT_FIELD_LABEL: Record<keyof EditDraft, string> = {
  extractedAmount: 'Amount',
  extractedCurrency: 'Currency',
  extractedCard: 'Card',
  manualFrom: 'From Account',
  manualTo: 'To Account',
  extractedDate: 'Date',
  extractedTime: 'Time',
  customNote: 'Note',
  description: 'Description',
  category: 'Category',
  tags: 'Tags',
};

// Mirrors ReviewTable.tsx's identical helper — see its comment for why
// this falls back to resolvedFrom/resolvedTo (display-only seed, gated at
// save time by manualFromTouched/manualToTouched) when no explicit
// override exists yet.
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
    customNote: msg.customNote ?? '',
    description: msg.description ?? '',
    category: msg.category ?? '',
    tags: msg.tags ? (JSON.parse(msg.tags) as string[]) : [],
  };
}

// Same recognized date/time formats as ReviewTable.tsx's identical helpers
// (kept in sync manually with firefly.ts's normalizeExtractedDate — see
// that file's comment for why this can't just import a shared list).
const EXTRACTED_DATE_FORMATS = ['YYYY-MM-DD', 'DD/MM/YYYY', 'DD-MM-YYYY', 'DD.MM.YYYY', 'DD-MMM-YYYY'];

function parseExtractedDate(value: string): Dayjs | null {
  if (!value) return null;
  const parsed = dayjs(value, EXTRACTED_DATE_FORMATS, true);
  return parsed.isValid() ? parsed : null;
}

function parseExtractedTime(value: string): Dayjs | null {
  if (!value) return null;
  const parsed = dayjs(value, 'HH:mm', true);
  return parsed.isValid() ? parsed : null;
}

// Type-to-confirm content for deleting an already-posted transaction — same
// pattern as SettingsPopup.tsx's BankDeleteConfirmContent (see
// .claude/skills/antd-themed-confirm-dialog/SKILL.md), but there is no
// natural per-transaction "name" to type (unlike a bank's display name), so
// this gates on the literal word DELETE instead.
function DeletePostedConfirmContent({ onValidityChange }: { onValidityChange: (valid: boolean) => void }) {
  const [value, setValue] = useState('');
  return (
    <div style={{ marginTop: '8px' }}>
      <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: '0 0 12px' }}>
        This removes the transaction from Firefly. The row stays in History, marked Deleted, but the
        posted transaction itself is gone and cannot be recovered from here. Type{' '}
        <strong style={{ color: 'var(--color-text)' }}>DELETE</strong> to confirm.
      </p>
      <Input
        placeholder="DELETE"
        value={value}
        onChange={(e: { target: { value: string } }) => {
          const v = e.target.value;
          setValue(v);
          onValidityChange(v === 'DELETE');
        }}
      />
    </div>
  );
}

// HDD-TODO #97 — type-to-confirm content for sending a posted transaction
// back to review. Same shape as DeletePostedConfirmContent above (this also
// deletes the live Firefly transaction, same real-data-loss weight), but a
// distinct confirmation word so it can't be triggered by muscle-memory from
// the Delete dialog.
function SendBackToReviewConfirmContent({ onValidityChange }: { onValidityChange: (valid: boolean) => void }) {
  const [value, setValue] = useState('');
  return (
    <div style={{ marginTop: '8px' }}>
      <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: '0 0 12px' }}>
        This removes the transaction from Firefly and puts the message back in the pending-review queue —
        it is not a cosmetic status change, the posted transaction itself is gone. Type{' '}
        <strong style={{ color: 'var(--color-text)' }}>SEND BACK</strong> to confirm.
      </p>
      <Input
        placeholder="SEND BACK"
        value={value}
        onChange={(e: { target: { value: string } }) => {
          const v = e.target.value;
          setValue(v);
          onValidityChange(v === 'SEND BACK');
        }}
      />
    </div>
  );
}

export function HistoryTable({ initialMessages, fireflyUrl, currencyOverrides: initialCurrencyOverrides, preferredCurrency }: Props) {
  const [rows, setRows] = useState<Message[]>(initialMessages);
  // Currency-overrides inline mapper — see ReviewTable.tsx's identical
  // comment. Converted to state so a successful POST from the Amount
  // cell's override Popover (CurrencyLabel.tsx) can mutate it live.
  const [currencyOverrides, setCurrencyOverrides] = useState<Record<string, string>>(initialCurrencyOverrides);
  const [apiCallTarget, setApiCallTarget] = useState<Message | null>(null);
  const [smsModalTarget, setSmsModalTarget] = useState<Message | null>(null);
  const [diagnoseTarget, setDiagnoseTarget] = useState<Message | null>(null);
  const [editTarget, setEditTarget] = useState<Message | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  // HDD-TODO #243 — same Direction field as Review's Edit; 'auto' = null on the wire.
  const [editDirection, setEditDirection] = useState<EditDirection>('auto');
  const editIsDynamic = editTarget != null && (editTarget.typeDirection === 'dynamic' || editTarget.directionSource === 'override');
  const [editSaving, setEditSaving] = useState(false);
  // HDD-TODO #200 — see ReviewTable.tsx's identical state. Edits to an already-posted
  // split round-trip each part's journalId (server-managed) untouched.
  const [editSplits, setEditSplits] = useState<DraftSplitPart[] | null>(null);
  // Mirrors ReviewTable.tsx — tracks actual user interaction with the
  // From/To picker, gating whether draftFromMessage's resolvedFrom/
  // resolvedTo display seed gets sent as a real override on save.
  const [manualFromTouched, setManualFromTouched] = useState(false);
  const [manualToTouched, setManualToTouched] = useState(false);
  // Mirrors ReviewTable.tsx's editFocusField — see its comment.
  const [editFocusField, setEditFocusField] = useState<'manualFrom' | 'manualTo' | 'category' | 'tags' | null>(null);
  // HDD-TODO #190 — mirrors ReviewTable.tsx's identical editFocusFieldReady;
  // see its declaration comment for the full sticky-8px-dropdown race this
  // gates against. Reset to false in openEdit(), flipped true only once
  // the Modal/Drawer's own afterOpenChange(true) fires (below).
  const [editFocusFieldReady, setEditFocusFieldReady] = useState(false);
  // See ReviewTable.tsx's identical state for the full reasoning —
  // Category's AutoComplete uses its `value` as both the committed value
  // and the search-box text, so reopening an already-set category
  // over-filters the suggestion list down to near-nothing until this
  // matches. Real state, not a ref — AutoComplete recomputes its filtered
  // list during render, not reactively off a mutated ref.
  const [categoryFocusValue, setCategoryFocusValue] = useState('');
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [sendingBackId, setSendingBackId] = useState<number | null>(null);
  // HDD-TODO #209 — desktop-only row selection + the Auto Tag popup's targets.
  const [selectedRowKeys, setSelectedRowKeys] = useState<number[]>([]);
  // The table's active column filters (antd onChange), keyed by column key. The
  // filtered id list is DERIVED from this + live `rows` each render, never
  // snapshotted, so SSE row changes are reflected.
  const [activeFilters, setActiveFilters] = useState<Record<string, unknown[] | null>>({});
  const [autoTagTargets, setAutoTagTargets] = useState<Message[] | null>(null);
  const isMobile = useIsMobile();
  const [tablePageSize, setTablePageSize] = useTablePageSize();
  const headingRef = useRef<HTMLDivElement>(null);
  const stickyOffset = useStickyOffset(headingRef);
  const closeEditDrawer = useCallback(() => { setEditTarget(null); setEditDraft(null); setEditFocusField(null); }, []);
  const swipeScopeClass = useSwipeToClose(isMobile && editTarget !== null, closeEditDrawer);
  const { lookup: accountTypeLookup, ready: accountLookupReady } = useFireflyAccountLookup();
  // HDD-TODO #160 — backs the Category/Tags fields below.
  const fireflyCategories = useFireflyCategories();
  const fireflyTags = useFireflyTags();
  useRemoveSkeleton();
  const cellPaddingPx = useRowSpacingPx();
  const fontSizePx = useFontSizePx();
  // #145 — buildAmoledTheme() was called fresh on every render (same
  // uncached-object antd-cssinjs cost as #144's FireflyAccountSelect fix).
  const theme = useMemo(() => buildAmoledTheme(cellPaddingPx, fontSizePx), [cellPaddingPx, fontSizePx]);
  const obfuscateBalance = useBalanceObfuscation();
  const { highlightedId } = useJumpToRow();
  const [modal, modalContextHolder] = Modal.useModal();
  // HDD-TODO #23 — see ReviewTable.tsx's identical wiring.
  const {
    widths: columnWidths, setWidth: setColumnWidth, resetWidth: resetColumnWidth,
    // HDD-TODO #196 — the table-layout: auto -> fixed switchover, and
    // double-click-to-reset's switched-table variant (restores one column
    // to its switchover-measured width).
    seedWidths: seedColumnWidths, resetToDefaultWidth: resetColumnToDefaultWidth,
  } = useColumnWidths('history');

  const refresh = useCallback(async () => {
    // #151 — try/catch wraps the fetch() calls themselves, not just the
    // res.ok check below: a network-level failure (dropped connection,
    // dev-server HMR reload mid-request, backgrounded-tab throttling)
    // makes fetch() reject outright rather than resolve with a bad status,
    // which would otherwise throw uncaught and skip the error toast entirely.
    let results: Response[];
    try {
      results = await Promise.all(
        HISTORY_STATUSES.map((s) => fetch(`/api/messages?status=${s}`)),
      );
    } catch (err) {
      void notify.error(`Failed to load history (${String(err)}) — showing last known data.`);
      return;
    }
    const failed = results.filter((r) => !r.ok);
    if (failed.length > 0) {
      // Previously silent: a failed status fetch resolved to `[]` and got
      // merged in anyway, so one bad request could blank rows that were
      // actually there a moment ago, with no error shown.
      void notify.error(
        `Failed to load history (status ${failed[0].status}) — showing last known data.`,
      );
      return;
    }
    const bodies = await Promise.all(results.map((r) => r.json() as Promise<Message[]>));
    setRows(bodies.flat().sort(
      (a, b) => new Date(b.smsTs).getTime() - new Date(a.smsTs).getTime(),
    ));
  }, []);

  useSSE((ev: SSEEvent) => {
    if (ev.type === 'message:update' && ev.status !== undefined && (HISTORY_STATUSES as readonly string[]).includes(ev.status)) {
      void refresh();
    }
  });

  const editSplitBlocked = editSplits !== null && !checkDraftSplit(editDraft?.extractedAmount ?? '', editSplits).ok;

  function openEdit(msg: Message, focusField: 'manualFrom' | 'manualTo' | 'category' | 'tags' | null = null) {
    setEditTarget(msg);
    setEditDraft(draftFromMessage(msg));
    setEditDirection(editDirectionFor(msg));
    setEditSplits(draftSplitsFromJson(msg.splits));
    setManualFromTouched(false);
    setManualToTouched(false);
    setEditFocusField(focusField);
    setEditFocusFieldReady(false); // HDD-TODO #190 — see its own declaration comment
  }

  // category/tags focus — see ReviewTable.tsx's identical effect for the
  // full reasoning (live-verified: tying this to the Modal/Drawer's own
  // afterOpenChange was inconsistent between the two fields, and
  // releasing editFocusField on this same timer closed the dropdown
  // again within ~350ms, before there was ever a real chance to use it).
  // HDD-TODO #190 — also gated on editFocusFieldReady now; see
  // ReviewTable.tsx's identical effect comment for why.
  useEffect(() => {
    if ((editFocusField !== 'category' && editFocusField !== 'tags') || !editFocusFieldReady) return;
    const timer = setTimeout(() => {
      (document.getElementById(EDIT_FOCUS_TARGET_ID) as HTMLElement | null)?.focus();
    }, 350);
    return () => clearTimeout(timer);
  }, [editFocusField, editFocusFieldReady]);

  // Returns true when the edit was committed locally — see ReviewTable's
  // identical note. 'Committed locally' deliberately includes the
  // edit_failed branch below: the Ashkeeper row DID update, only the
  // Firefly re-sync didn't, and the popup closes either way.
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
      // strings — split into the 4 flat columns the API expects. Mirrors
      // ReviewTable.tsx's identical saveEdit split, including the
      // touched-or-had-original gate that stops the resolvedFrom/resolvedTo
      // display seed from silently freezing into a real override.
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
        // HDD-TODO #160 — the real array; edit-posted.ts stringifies it at
        // the route boundary, same convention as ReviewTable.tsx.
        tags: editDraft.tags,
      };
      for (const key of Object.keys(editDraft) as (keyof EditDraft)[]) {
        if (key === 'manualFrom' || key === 'manualTo' || key === 'tags') continue;
        if (key === 'description') continue; // sent below, manual rows only
        body[key] = editDraft[key].trim() || null;
      }
      // HDD-TODO #217 — a manual transaction's description is required; never blank it.
      if (isManualTxRow(editTarget) && editDraft.description.trim()) body.description = editDraft.description.trim();
      body.splits = editSplits ? splitsPayload(editSplits) : null;
      if (editIsDynamic) body.direction = editDirection === 'auto' ? null : editDirection;
      const res = await fetch(`/api/messages/${editTarget.id}/edit-posted`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        void notify.error(staged.created
          ? `Account created in Firefly; the transaction wasn't saved: ${await res.text()}`
          : `Edit failed: ${await res.text()}`, withFireflyAuthAction(res));
        return false;
      }
      const result: { status: 'approved' | 'edit_failed' } = await res.json();
      if (result.status === 'edit_failed') {
        void notify.error('Saved locally, but re-syncing to Firefly failed — see the Failed tag for details.', withFireflyAuthAction(res));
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

  function confirmDeletePosted(msg: Message) {
    const instance = modal.confirm({
      title: 'Delete this posted transaction?',
      content: (
        <DeletePostedConfirmContent
          onValidityChange={(valid) => instance.update({ okButtonProps: { danger: true, disabled: !valid } })}
        />
      ),
      okText: 'Delete',
      okButtonProps: { danger: true, disabled: true },
      onOk: async () => {
        setDeletingId(msg.id);
        try {
          const res = await fetch(`/api/messages/${msg.id}/delete-posted`, { method: 'POST' });
          if (!res.ok) {
            void notify.error(`Delete failed: ${await res.text()}`, withFireflyAuthAction(res));
            return;
          }
          await refresh();
        } finally {
          setDeletingId(null);
        }
      },
    });
  }

  // HDD-TODO #97 — third row action alongside Edit/Delete-posted. On
  // success the row's status is now 'pending_review' server-side, which
  // isn't in HISTORY_STATUSES, so refresh() (same reconciliation refresh()
  // Delete already awaits above) naturally drops it from `rows` — no
  // separate manual filter needed.
  function confirmSendBackToReview(msg: Message) {
    const instance = modal.confirm({
      title: 'Send this transaction back to review?',
      content: (
        <SendBackToReviewConfirmContent
          onValidityChange={(valid) => instance.update({ okButtonProps: { danger: true, disabled: !valid } })}
        />
      ),
      okText: 'Send back',
      okButtonProps: { danger: true, disabled: true },
      onOk: async () => {
        setSendingBackId(msg.id);
        try {
          const res = await fetch(`/api/messages/${msg.id}/send-back-to-review`, { method: 'POST' });
          if (!res.ok) {
            void notify.error(`Send back to review failed: ${await res.text()}`, withFireflyAuthAction(res));
            return;
          }
          void notify.success('Sent back to review.');
          await refresh();
        } finally {
          setSendingBackId(null);
        }
      },
    });
  }

  const renderEmpty = () => (
    <Empty image={<BonfireIcon />} description="No transactions in history yet.">
      <Button icon={<ReloadOutlined />} onClick={() => void refresh()}>Refresh</Button>
    </Empty>
  );

  // Filter list must match what the column actually renders (typeName,
  // falling back to bankSlug) — see HDD-TODO #96. Filtering on bankSlug
  // alone only ever offered bank names, never real message types.
  const typeFilters = [...new Set(rows.map(typeColumnLabel))]
    .sort()
    .map((label) => ({ text: label, value: label }));

  // HDD-TODO #168 follow-up — mirrors ReviewTable.tsx's identical branch.
  const categoryFilterOptions = [...new Set(rows.map((m) => m.category).filter((c): c is string => !!c))].sort();
  const tagFilterOptions = [...new Set(rows.flatMap((m) => parseTags(m.tags)))].sort();

  // Item 3 — optional columns auto-show based on whether any currently
  // loaded row actually has the field populated, rather than a user-facing
  // toggle. Derived fresh on every render (table sizes here are small, no
  // memoization needed) so a column appears/disappears as rows refresh via
  // SSE without any persisted preference to get out of sync.
  //
  // #3/#41 follow-up: same empty-array fix as ReviewTable — `rows.some(...)`
  // over an empty array is always `false`, which would otherwise drop both
  // columns for an empty History result set instead of showing them (empty)
  // in their normal fill-column role.
  const showFrom = rows.length === 0 || rows.some((r) => !!r.resolvedFrom);
  // HDD-TODO #36 — extractedFromAccount is source-side only (never a "To"
  // fallback candidate, see resolve-accounts.ts), so only extractedToAccount
  // is checked here alongside resolvedTo.
  const showTo = rows.length === 0
    || rows.some((r) => !!r.resolvedTo || !!r.extractedToAccount);
  // HDD-TODO #3 — From/To are the intended "fill" columns (their `width`
  // is deliberately left unset below, see the hug columns' comment on why
  // that matters); when neither is present for the currently loaded rows,
  // nothing is left to absorb the browser's leftover table width, so a
  // blank spacer column takes over that role instead — same one
  // Triage/IgnoredTable always carry, since neither of those ever has
  // From/To at all.
  // HDD-TODO #46 — `width` staying unset is still correct (fill behavior
  // preserved), but the rendered value is now capped at a fixed px ceiling
  // inside AccountCell.tsx rather than left to grow unbounded — see that
  // file's comment for why an uncapped fill column could push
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
  const fromColumn: ColumnsType<Message>[number] = {
    title: 'From',
    key: 'from',
    onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
    // HDD-TODO #4 — see ReviewTable.tsx's identical fromColumn for why the
    // search target is the resolved value, not a raw field.
    filterDropdown: (props: FilterDropdownProps) => <SearchFilterDropdown {...props} placeholder="Search From" />,
    filterIcon: searchFilterIcon,
    onFilter: textOnFilter((msg: Message) => msg.resolvedFrom),
    render: (_, msg) => (
      <AccountCell
        value={msg.resolvedFrom}
        categoryLabel={msg.resolvedFrom ? accountTypeLookup.get(msg.resolvedFrom, msg.resolvedFromId) : undefined}
        // HDD-TODO #118 — the Actions column's own canEditPosted gate (rows
        // with a live Firefly transaction the backend guard will accept an
        // edit for); omitted
        // (not disabled) for any other status so the icon never appears
        // where clicking it would just 409.
        onEdit={canEditPosted(msg) ? () => openEdit(msg, 'manualFrom') : undefined}
        // HDD-TODO #155 — no status gating (unlike onEdit above): reading a
        // display value is always safe to redirect, regardless of row status.
        onOverride={() => requestAccountOverride(msg.resolvedFrom)}
      />
    ),
  };

  // Account and Merchant merged into one "To" column: a row's destination
  // is one or the other, never genuinely both (a transfer resolves to an
  // account number, a card purchase resolves to a merchant name) — showing
  // them as separate columns left one of the pair blank on every row.
  // resolvedTo already applies the full precedence server-side — see
  // ReviewTable's toColumn for the detailed rationale.
  // HDD-TODO #36 — extractedToAccount is now the single destination-side
  // raw field (masked account number and merchant name were unified into
  // one tag); extractedFromAccount is source-side only and never a "To"
  // fallback candidate, per resolve-accounts.ts.
  // HDD-TODO #4 — see ReviewTable.tsx's identical toValueFor.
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
      // See ReviewTable's toColumn for why: an unmatched merchant name isn't
      // an error, Firefly auto-creates the Expense account on POST.
      // HDD-TODO #36 — with account/merchant merged into one extractedToAccount
      // field, "merchant-driven" now means the shown value is exactly the raw
      // fallback (resolve-accounts.ts case 3: no card/account mapping and no
      // static toAccount configured), not a real resolved Firefly account name.
      const isMerchantDriven = !!msg.extractedToAccount && value === msg.extractedToAccount;
      const categoryLabel = matched ?? (isMerchantDriven && value && accountLookupReady ? 'Will default to Expense account' : undefined);
      return (
        <AccountCell
          value={value}
          categoryLabel={categoryLabel}
          labelPending={isMerchantDriven && !matched && !accountLookupReady}
          onEdit={canEditPosted(msg) ? () => openEdit(msg, 'manualTo') : undefined}
          onOverride={() => requestAccountOverride(value)}
        />
      );
    },
  };

  const columns: ColumnsType<Message> = [
    {
      title: 'Message Type',
      dataIndex: 'bankSlug',
      key: 'bank',
      // HDD-TODO #3 — see TriageTable.tsx's identical column for the full
      // explanation (rc-table auto-layout: `width` here is a floor, not a
      // target; unset-`width` columns — From/To below — absorb the
      // leftover space instead).
      // #3/#41 follow-up — see ReviewTable.tsx's identical Message Type
      // column for why: two-word header + sort/filter icons wrapped at the
      // bare `width: 1` floor; onHeaderCell nowrap plus a small width bump
      // fixes it.
      width: 120,
      onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      sorter: (a, b) => a.bankSlug.localeCompare(b.bankSlug),
      filters: typeFilters,
      onFilter: (value, msg) => typeColumnLabel(msg) === value,
      // HDD-TODO #82 — MANUAL Tag moved to SmsBodyModal's Source KVP card.
      render: (_, msg) => (
        <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.3 }}>
          <span>{typeColumnLabel(msg)}<DirectionSuffix msg={msg} /></span>
          {msg.typeName && <span style={{ fontSize: '0.75rem', color: 'var(--color-muted)' }}>{msg.bankSlug}</span>}
          <TrailLine msg={msg} currency={resolvedCurrencyText(msg.extractedCurrency, currencyOverrides)} />
          {/* HDD-TODO #217 — a manual row has no SMS, so its description is the only identifying text. */}
          {isManualTxRow(msg) && msg.description && (
            <span dir="auto" style={{ fontSize: '0.75rem', color: 'var(--color-muted)' }}>{msg.description}</span>
          )}
        </span>
      ),
    },
    {
      title: 'Date / Time',
      dataIndex: 'smsTs',
      key: 'dateTime',
      align: 'right',
      // #3/#41 follow-up — see ReviewTable.tsx's identical Date/Time column
      // for why: multi-word header + sort icon wrapped at the bare
      // `width: 1` floor.
      width: 100,
      onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      sorter: (a, b) => new Date(a.smsTs).getTime() - new Date(b.smsTs).getTime(),
      defaultSortOrder: 'descend',
      // HDD-TODO #6 — see ReviewTable.tsx's identical Date/Time column.
      filterDropdown: (props: FilterDropdownProps) => <DateRangeFilterDropdown {...props} />,
      filterIcon: dateRangeFilterIcon,
      onFilter: dateRangeOnFilter((msg: Message) => msg.smsTs),
      render: (smsTs: string) => (
        <Tooltip title={formatFullDateTime(smsTs)}>
          <span>{formatFriendlyDateTime(smsTs)}</span>
        </Tooltip>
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
      // #3/#41 follow-up — see ReviewTable.tsx's identical Amount column
      // for why: sorter + HDD-TODO #5 filter icon together need this.
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      sorter: (a, b) => (parseFloat(a.extractedAmount ?? '0') - parseFloat(b.extractedAmount ?? '0')),
      // HDD-TODO #5 — see ReviewTable.tsx's identical Amount column.
      filterDropdown: (props: FilterDropdownProps) => (
        <AmountRangeFilterDropdown {...props} categoryOptions={categoryFilterOptions} tagOptions={tagFilterOptions} />
      ),
      onFilter: amountOnFilter(
        (msg: Message) => msg.extractedAmount,
        (msg: Message) => msg.category,
        (msg: Message) => parseTags(msg.tags),
      ),
      render: (_, msg) => msg.extractedAmount
        ? (
          <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
            <span style={{ fontFamily: 'var(--font-mono)' }}>
              {obfuscateBalance ? maskAmount(msg.extractedAmount) : msg.extractedAmount} <CurrencyLabel raw={msg.extractedCurrency} currencyOverrides={currencyOverrides} onOverrideMapped={setCurrencyOverrides} />
            </span>
            <CategoryTagBadges
              category={msg.category}
              tags={msg.tags}
              splits={msg.splits}
              // #97's canEditPosted gate — mirrors AccountCell's own onEdit prop a few lines up in
              // this file, same precedent.
              onCategoryClick={canEditPosted(msg) ? () => openEdit(msg, 'category') : undefined}
              onTagsClick={canEditPosted(msg) ? () => openEdit(msg, 'tags') : undefined}
            />
          </span>
        )
        : <span style={{ color: 'var(--color-muted)' }}>—</span>,
    },
    {
      title: 'Status',
      key: 'status',
      width: 1,
      onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      // HDD-TODO #97 — edit_failed/deleted are real reachable states for a
      // row that started 'approved' (see HISTORY_STATUSES above), not error
      // conditions to hide from the filter.
      filters: [
        { text: 'Approved', value: 'approved' },
        { text: 'Auto-approved', value: 'auto_approved' },
        { text: 'Edit failed', value: 'edit_failed' },
        { text: 'Deleted', value: 'deleted' },
      ],
      onFilter: (value, msg) => shownStatus(msg) === value,
      render: (_, msg) => {
        let tag;
        if (shownStatus(msg) === 'auto_approved') {
          tag = <Tag color="gold" style={STATUS_PILL_TAG_STYLE}>Auto</Tag>;
        } else if (msg.status === 'edit_failed') {
          // Distinct from post_failed (ReviewTable) — this row already has a
          // live Firefly transaction, just out of sync with a local edit.
          tag = <Tag color="error" style={STATUS_PILL_TAG_STYLE}>Edit failed</Tag>;
        } else if (msg.status === 'deleted') {
          tag = <Tag color="default" style={STATUS_PILL_TAG_STYLE}>Deleted</Tag>;
        } else {
          tag = <Tag color="success" style={STATUS_PILL_TAG_STYLE}>Approved</Tag>;
        }
        const pill = !hasApiCallData(msg) ? tag : (
          <StatusPillButton
            onClick={() => setApiCallTarget(msg)}
            title="Click to inspect the Firefly API call"
          >
            {tag}
          </StatusPillButton>
        );
        if (!editedAuto(msg)) return pill;
        // #275 — same ✏️ + tooltip idiom as TrailLine's "Auto-approved ✏️".
        const why = msg.editedAutoApproveKind === 'type'
          ? 'Auto-approved by the message type'
          : msg.autoApproveRule
            ? autoApproveEntryTip(msg.autoApproveRule, msg.extractedAmount, resolvedCurrencyText(msg.extractedCurrency, currencyOverrides))
            : 'Auto-approved by an entry (since deleted)';
        return (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            {pill}
            <Tooltip title={<span style={{ whiteSpace: 'pre-line' }}>{`${why}\nEdited after auto-approval`}</span>} trigger={['hover', 'click']}>
              <span data-testid="status-edited-auto" aria-label="Edited after auto-approval" style={{ cursor: 'help' }}>✏️</span>
            </Tooltip>
          </span>
        );
      },
    },
    // HDD-TODO #97 — edit/delete an already-posted transaction. Edit:
    // canEditPosted (#275 adds posted auto_approved rows). Delete / Send back:
    // canRemovePosted below. 'deleted' rows have nothing left to edit/delete.
    {
      title: 'Actions',
      key: 'actions',
      // HDD-TODO — pinned right, same as ReviewTable.tsx's identical
      // change; requires scroll.x (already set below). Explicit width
      // (up from the old hug-column `width: 1`) reserves space for the
      // merged-in View SMS button plus Send-back/⋮ on a single line —
      // see the flex wrapper in render() below (coordinator feedback:
      // a plain <span> with per-button marginRight let the group wrap).
      fixed: 'right',
      // Hug column (`width` is only a floor under table-layout: auto): the cell is
      // flex-nowrap, so the column sizes to the widest button group + cell padding,
      // tracking button size and font-size settings with no hardcoded px.
      width: 1,
      align: 'right',
      onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      render: (_, msg) => {
        const isDeletingThis = deletingId === msg.id;
        const isSendingBackThis = sendingBackId === msg.id;
        const rowBusy = isDeletingThis || isSendingBackThis;
        const canEdit = canEditPosted(msg);
        // HDD-TODO #256 — Send back / Delete also for a posted row an Auto approve entry approved
        // (not for one its message type auto-approved: isRemovablePosted in actions.ts).
        const canRemovePosted = msg.status === 'approved' || msg.status === 'edit_failed'
          || (msg.status === 'auto_approved' && !!msg.autoApproveRule && !!msg.fireflyTransactionId);
        return (
          <span style={{ display: 'flex', flexWrap: 'nowrap', alignItems: 'center', justifyContent: 'flex-end', gap: '8px' }}>
            {/* HDD-TODO — merged in from the removed standalone View SMS
                column; leftmost control in the Actions group. */}
            {/* HDD-TODO #217 — a manual transaction has no SMS to view. */}
            {!isManualTxRow(msg) && <ViewSmsButton onClick={() => setSmsModalTarget(msg)} />}
            {/* HDD-TODO #209 — a split row opens the popup on its Split tab.
                Deleted rows can never be auto-tagged, so no button there. */}
            {msg.status !== 'deleted' && (
              <Tooltip title="Auto Tag">
                <Button
                  size="small"
                  icon={<TagsOutlined />}
                  disabled={rowBusy}
                  aria-label="Auto Tag"
                  onClick={() => setAutoTagTargets([msg])}
                />
              </Tooltip>
            )}
            {canRemovePosted && (
              <Tooltip title="Send back to review">
                <Button
                  size="small"
                  icon={isSendingBackThis ? <LoadingOutlined /> : <RollbackOutlined />}
                  disabled={rowBusy}
                  onClick={() => confirmSendBackToReview(msg)}
                />
              </Tooltip>
            )}
            {/* HDD-TODO #116 — Diagnose match is independent of the edit/
                delete-posted gating above: it's diagnostic (never touches the
                live Firefly transaction), so it stays available regardless
                of row status, including 'deleted' rows that canEditPosted
                excludes. */}
            <Dropdown
              trigger={['click']}
              // HDD-TODO #119 — see ReviewTable's identical Dropdown for why:
              // this rightmost Actions-column ⋮ needs an explicit placement
              // rather than antd's default bottomLeft + post-layout
              // autoAdjustOverflow correction.
              placement="bottomRight"
              menu={{
                items: [
                  // HDD-TODO #150 — Edit/Delete used to be standalone visible
                  // buttons (Delete was already mobile-only-menu'd by #149);
                  // both now live in the ⋮ menu on every viewport instead.
                  ...(canEdit ? [{ key: 'edit', label: 'Edit the posted transaction', icon: <EditOutlined /> }] : []),
                  // #217 — nothing to diagnose on a row that never went through the parser.
                  ...(isManualTxRow(msg) ? [] : [{ key: 'diagnose', label: 'Diagnose match', icon: <BugOutlined /> }]),
                  // HDD-TODO #149 — mobile-only View SMS menu item removed
                  // (coordinator decision): ViewSmsButton now
                  // renders unconditionally as the leftmost Actions control
                  // on both desktop and mobile — see ReviewTable.tsx's
                  // identical removal for the full rationale.
                  ...(canRemovePosted
                    ? [{ type: 'divider' as const }, { key: 'delete', label: 'Delete the posted transaction', icon: <DeleteOutlined />, danger: true }]
                    : []),
                ],
                onClick: ({ key }: { key: string }) => {
                  if (key === 'edit') openEdit(msg);
                  else if (key === 'diagnose') setDiagnoseTarget(msg);
                  else if (key === 'delete') confirmDeletePosted(msg);
                },
              }}
            >
              <Button size="small" icon={isDeletingThis ? <LoadingOutlined /> : <MoreOutlined />} />
            </Dropdown>
          </span>
        );
      },
    },
    // Only when From/To are both absent — see needsSpacer's comment above.
    ...(needsSpacer ? [{ key: 'spacer', render: () => null }] : []),
  ];

  // HDD-TODO #23 — desktop-only resizable variant; see ReviewTable.tsx's
  // identical wiring for why `columns` itself stays unwrapped.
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

  // HDD-TODO #209 — "select all" = every row the table's filters leave, across
  // all pages (antd's default header checkbox is page-scoped, see
  // .claude/skills/antd-table-pagination-select-all). Intersected with the live
  // rows so an SSE refresh that dropped a row can't leave a stale id selectable.
  // Same onFilter functions the columns use; a row passes a column when any of
  // that column's selected filter values matches (antd's own semantics).
  const filteredIds = rows.filter((r) => columns.every((col) => {
    const vals = activeFilters[String(col.key)];
    return !vals || vals.length === 0 || !('onFilter' in col) || !col.onFilter
      || vals.some((v) => (col.onFilter as (value: unknown, rec: Message) => boolean)(v, r));
  })).map((r) => r.id);
  const selectedSet = new Set(selectedRowKeys);
  const { allSelected, someSelected } = computeSelectionState(selectedRowKeys, filteredIds);
  // Drop selected keys a filter change (or refresh) removed from the filtered set.
  useEffect(() => {
    const keep = new Set(filteredIds);
    if (selectedRowKeys.some((k) => !keep.has(k))) setSelectedRowKeys((ks) => ks.filter((k) => keep.has(k)));
  });
  const rowSelection = {
    // antd's default 32px is narrower than checkbox + 2x cell padding; with the
    // global th/td overflow:hidden that clips the checkbox to a sliver. Floor it.
    columnWidth: Math.max(desktopResize.selectionColumnWidth ?? 0, 2 * cellPaddingPx + 16),
    selectedRowKeys,
    onChange: (keys: (string | number)[]) => setSelectedRowKeys(keys as number[]),
    columnTitle: (
      <Checkbox
        checked={allSelected}
        indeterminate={someSelected}
        onChange={() => setSelectedRowKeys(computeToggleSelectAll(selectedRowKeys, filteredIds))}
      />
    ),
  };

  // HDD-TODO #143 — mobile-only chip filters. Desktop's <Table
  // dataSource={rows}> below is untouched and still filters internally via
  // antd's own uncontrolled Table state.
  const { chips, filteredRows } = useMobileFilterChips(rows, columns, MOBILE_FILTERS, isMobile);

  // the Category/Tags ⚡ shortcut. Owner Decision 4 and the
  // disabled-reason copy both live in autoTagRuleDisabledReason
  // (src/lib/auto-tag-event.ts), shared with ReviewTable rather than written
  // out twice, since a second copy is a copy free to drift.
  const autoTagDisabledReason = autoTagRuleDisabledReason(editTarget);

  // The ⚡ writes now, so it takes the same in-flight gate the Save button
  // has (disabled={editSaving}) — without it a double-click fires two saves
  // and two dispatches. Kept out of autoTagRuleDisabledReason deliberately:
  // that helper answers "can this ROW support a rule", which is a property
  // of the row, not a transient busy flag, and folding the two together
  // would make its unit tests mean less than they do.
  const autoTagBtnDisabled = autoTagDisabledReason !== null || editSaving;
  const autoTagBtnTitle = autoTagDisabledReason ?? (editSaving ? 'Saving…' : AUTO_TAG_BTN_TITLE);

  // Save-then-dispatch, mirroring ReviewTable.tsx's identical handler — read
  // that one for the full reasoning. The difference that matters here: this
  // table's save path is edit-posted, which RE-SYNCS the transaction to
  // Firefly, so the button's own title has to say so rather than mirroring
  // Review's wording.
  //
  // saveEdit() returns true on its edit_failed branch too, deliberately: the
  // Ashkeeper row did update and the popup closed either way, so the rule is
  // still built from real committed values. The user already has the
  // "re-syncing to Firefly failed" toast; refusing to create the rule on top
  // of that would lose their intent for no benefit.
  async function createAutoTagRule(focus: 'category' | 'tags') {
    if (!editTarget || !editDraft || autoTagBtnDisabled) return;
    const messageId = editTarget.id;
    if (!await saveEdit()) return;
    const saved = await fetchAutoTagRuleSource(messageId);
    const detail = saved && autoTagDetailFromRow(saved, focus);
    if (!detail) {
      void notify.error('Saved, but this transaction\'s details couldn\'t be read back — open Settings → Rules to add the line by hand.');
      return;
    }
    requestAutoTagRule(detail);
  }

  // Already a single-column vertical stack — no layout change needed for
  // the mobile Drawer branch, only the surrounding chrome (Modal vs.
  // Drawer) differs. Mirrors ReviewTable.tsx's identical editFormBody.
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
              {EDIT_FIELD_LABEL[key]}
            </label>
          )}
          {key === 'extractedDate' ? (
            <DatePicker
              style={{ width: '100%' }}
              format="YYYY-MM-DD"
              value={parseExtractedDate(editDraft.extractedDate)}
              onChange={(_date: Dayjs | null, dateString: string | null) =>
                setEditDraft(d => d && { ...d, extractedDate: dateString ?? '' })}
            />
          ) : key === 'extractedTime' ? (
            <TimePicker
              style={{ width: '100%' }}
              format="HH:mm"
              value={parseExtractedTime(editDraft.extractedTime)}
              onChange={(_time: Dayjs | null, timeString: string | null) =>
                setEditDraft(d => d && { ...d, extractedTime: timeString ?? '' })}
            />
          ) : key === 'manualFrom' || key === 'manualTo' ? (
            // HDD-TODO #133 — manual override. Mirrors ReviewTable.tsx's
            // identical branch.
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
            // Free-text note posted to Firefly's `notes` field — mirrors
            // ReviewTable.tsx's identical branch (Input.TextArea instead
            // of the single-line Input other fields get below).
            <Input.TextArea
              value={editDraft.customNote}
              onChange={(e: { target: { value: string } }) =>
                setEditDraft(d => d && { ...d, customNote: e.target.value })}
              autoSize={{ minRows: 2, maxRows: 3 }}
              dir="auto"
            />
          ) : key === 'category' ? (
            // HDD-TODO #160 — mirrors ReviewTable.tsx's identical branch.
            <AutoComplete
              className="ak-ellipsis-input"
              id={key === editFocusField ? EDIT_FOCUS_TARGET_ID : undefined}
              // See ReviewTable.tsx's identical branch for why this is a
              // declarative `open`, not the manualFrom/manualTo
              // click-trigger — a .click() on a Select/AutoComplete's
              // internal input loses a race against the Modal's own focus
              // trap (QA-found, #168 follow-up).
              //
              // HDD-TODO #190 — also requires editFocusFieldReady, not
              // just `key === editFocusField` — see ReviewTable.tsx's
              // identical branch and editFocusFieldReady's own declaration
              // comment for the sticky-8px-dropdown race this closes.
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
            // HDD-TODO #160 — mirrors ReviewTable.tsx's identical branch.
            // HDD-TODO #190 — open also gated on editFocusFieldReady, see
            // the category branch above.
            <Select
              id={key === editFocusField ? EDIT_FOCUS_TARGET_ID : undefined}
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
              onChange={(e: { target: { value: string } }) => setEditDraft(d => d && { ...d, [key]: e.target.value })}
              style={{ fontFamily: key === 'extractedAmount' || key === 'extractedCard' ? 'var(--font-mono)' : undefined }}
            />
          )}
        </div>
    );
  }

  const editFormBody = editDraft && (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: isMobile ? 0 : '8px' }}>
      {(Object.keys(EDIT_FIELD_LABEL) as (keyof EditDraft)[]).filter((key) => key !== 'category' && key !== 'tags' && (key !== 'description' || (editTarget !== null && isManualTxRow(editTarget)))).map((key) => renderEditField(key))}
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
      saveLabel="Resync"
      split={{
        show: !editSplits,
        disabledReason: editTarget?.computedBaseAmount != null ? 'Not available for foreign-currency transactions.' : null,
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
          // HDD-TODO #171 — same hardening as ReviewTable's identical row:
          // `ashkeeper-qa` measured this row actually wrapping onto two
          // lines at 320px (h2 top 202.02, button top 241.70) — "History" +
          // badge is shorter than "Pending Review" + badge, so it happened
          // to still fit at 390px, but that was coincidence (unchanged
          // CSS), not a guarantee, and it broke at 320px exactly like
          // Review's did before that fix. `nowrap` + the heading's own
          // ellipsis (below) makes the heading the side that gives way —
          // the button never wraps to a second line regardless of width.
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
            History
          </span>
          <StatusCountBadge statuses={[...HISTORY_STATUSES]} initialCount={initialMessages.length} />
        </h2>
        {/* HDD-TODO #171 — shortened for consistency with ReviewTable's
            identical button, and (per `ashkeeper-qa`'s 320px measurement)
            this row needed the same nowrap/ellipsis/flexShrink treatment
            Review got, not just the label — see the row's own comment
            above. `flexShrink: 0` here is Review's button-group treatment
            applied directly to this single button, since there's no
            bulk-actions bar sharing this row to group it with. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', flexShrink: 0 }}>
          {!isMobile && selectedRowKeys.length > 0 && (
            <>
              <span style={{ color: 'var(--color-muted)', fontSize: '0.8rem' }}>{selectedRowKeys.length} selected</span>
              <Button
                icon={<TagsOutlined />}
                onClick={() => setAutoTagTargets(rows.filter((r) => selectedSet.has(r.id)))}
                style={{ flexShrink: 0 }}
              >
                Auto Tag
              </Button>
            </>
          )}
          <AddMessageButton onChanged={() => void refresh()} style={{ flexShrink: 0 }} />
        </div>
      </div>
      {isMobile ? (
        <>
          {chips}
          <MobileCardList
            rows={filteredRows}
            columns={columns}
            emptyView={renderEmpty()}
            getRowStyle={(msg) => (highlightedId === msg.id ? MOBILE_HIGHLIGHT_STYLE : undefined)}
          />
        </>
      ) : (
        // Item #7 — see ReviewTable.tsx's identical wrapper for why this is
        // a div border, not antd's `bordered` prop.
        // overflow: clip, not hidden: hidden makes this a scroll container and breaks the table's sticky header.
        // position+z-index 0: own stacking context, so no antd internal z-index can rise above the pinned banner/heading.
        <div style={{ border: '1px solid var(--color-border)', borderRadius: '4px', borderTop: 'none', overflow: 'clip', position: 'relative', zIndex: 0 }}>
          <Table
            rowKey="id"
            columns={desktopColumns}
            components={{ header: { cell: ResizableHeaderCell } }}
            dataSource={rows}
            rowSelection={rowSelection}
            sticky={{ offsetHeader: stickyOffset }}
            onChange={(_p: unknown, filters: Record<string, unknown[] | null>) => setActiveFilters(filters)}
            pagination={{ pageSize: tablePageSize, pageSizeOptions: PAGE_SIZE_OPTIONS, onChange: (_page: number, size: number) => setTablePageSize(size) }}
            onRow={onRowElevation}
            rowClassName={(msg: Message) => (highlightedId === msg.id ? 'ak-row-highlight' : '')}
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
      {autoTagTargets && (
        <AutoTagDialog
          targets={autoTagTargets}
          onClose={() => setAutoTagTargets(null)}
          onApplied={() => setSelectedRowKeys([])}
          onSplitSaved={() => void refresh()}
        />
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
          // See ReviewTable.tsx's identical prop — fires after this
          // Drawer's own initial focus-lock pass, so it wins the race. A
          // real .click() opens the From/To picker's own panel too, not
          // just a focus ring on the still-collapsed trigger.
          afterOpenChange={(isOpen: boolean) => {
            // See ReviewTable.tsx's identical afterOpenChange for why
            // manualFrom/manualTo (a real .click()) and category/tags (a
            // declarative `open` prop, released only by the field's own
            // onOpenChange below — NOT here, that snapped it straight
            // back closed, verified live) need different mechanisms —
            // #168 follow-up, QA-found.
            if (isOpen && (editFocusField === 'manualFrom' || editFocusField === 'manualTo')) {
              document.getElementById(EDIT_FOCUS_TARGET_ID)?.click();
            }
            // category/tags: never call a method on the control here —
            // see ReviewTable.tsx's identical afterOpenChange comment for
            // why (lost race against this Modal/Drawer's own focus trap,
            // inconsistently between the two fields). Keyboard focus is
            // still handled by the separate fixed-delay useEffect keyed on
            // editFocusField, for that same reason.
            //
            // HDD-TODO #190 — this callback DOES now gate those two
            // fields' dropdown-open state via editFocusFieldReady, same
            // mechanism as ReviewTable.tsx — see its identical comment and
            // editFocusFieldReady's own declaration comment.
            if (isOpen) setEditFocusFieldReady(true);
          }}
          placement="bottom"
          title="Edit posted transaction"
          size="80%"
          styles={{
            // Same ghosting fix as ReviewTable.tsx's identical Drawer — see
            // .claude/skills/antd-modal-mobile-bottom-sheet/SKILL.md.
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
          title="Edit posted transaction"
          width={640}
          open={editTarget !== null}
          afterOpenChange={(isOpen: boolean) => {
            // See ReviewTable.tsx's identical afterOpenChange for why
            // manualFrom/manualTo (a real .click()) and category/tags (a
            // declarative `open` prop, released only by the field's own
            // onOpenChange below — NOT here, that snapped it straight
            // back closed, verified live) need different mechanisms —
            // #168 follow-up, QA-found.
            if (isOpen && (editFocusField === 'manualFrom' || editFocusField === 'manualTo')) {
              document.getElementById(EDIT_FOCUS_TARGET_ID)?.click();
            }
            // category/tags: never call a method on the control here —
            // see ReviewTable.tsx's identical afterOpenChange comment for
            // why (lost race against this Modal/Drawer's own focus trap,
            // inconsistently between the two fields). Keyboard focus is
            // still handled by the separate fixed-delay useEffect keyed on
            // editFocusField, for that same reason.
            //
            // HDD-TODO #190 — this callback DOES now gate those two
            // fields' dropdown-open state via editFocusFieldReady, same
            // mechanism as ReviewTable.tsx — see its identical comment and
            // editFocusFieldReady's own declaration comment.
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
