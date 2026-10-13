import { useState, useCallback, useMemo } from 'preact/hooks';
import { ConfigProvider, Table, Button, Empty, Tooltip, Modal, Dropdown } from 'antd';
import { ReloadOutlined, EyeOutlined, DeleteOutlined, LoadingOutlined, MoreOutlined, BugOutlined } from '@ant-design/icons';
import { notify } from './notify.js';
import type { ColumnsType } from 'antd/es/table';
import type { FilterDropdownProps } from 'antd/es/table/interface';
import { useSSE, type SSEEvent } from './useSSE.js';
import { BonfireIcon } from './BonfireIcon.jsx';
import { formatFriendlyDateTime, formatFullDateTime } from '../lib/format-date.js';
import { buildAmoledTheme, onRowElevation, TABLE_PAGE_SIZE } from './antd-theme.js';
import { useRowSpacingPx } from './useRowSpacing.js';
import { useFontSizePx } from './useFontSize.js';
import { SmsBodyModal } from './SmsBodyModal.jsx';
import { DiagnoseMatchModal } from './DiagnoseMatchModal.jsx';
import { SmsBodyWell } from './SmsBodyWell.jsx';
import { ViewSmsButton } from './StatusPill.jsx';
import { MobileCardList } from './MobileCardList.jsx';
import { useIsMobile } from './useIsMobile.js';
import { useRemoveSkeleton } from './useRemoveSkeleton.js';
import { useJumpToRow, MOBILE_HIGHLIGHT_STYLE } from './useJumpToRow.js';
import { useBalanceObfuscation } from './useBalanceObfuscation.js';
import { maskAmountsInText } from '../lib/obfuscate.js';
import { DateRangeFilterDropdown, dateRangeFilterIcon, dateRangeOnFilter } from './TableFilters.jsx';
import { useMobileFilterChips, type MobileFilterDef } from './MobileFilterChips.jsx';
import { useColumnWidths } from './useColumnWidths.js';
import { ResizableHeaderCell, withColumnResize } from './ColumnResize.jsx';

// HDD-TODO #23 — see TriageTable.tsx's identical comment; this table's own
// "SMS Body" column is the same real (non-icon) exclusion case.
const RESIZE_EXCLUDED_KEYS = new Set(['smsBodyPreview']);

// HDD-TODO #203 — mobile-only filter chips. Only the two filterable columns
// this table has; each entry's `key` matches the column key below, and every
// other detail (options, control, match predicate) is read off that column.
const MOBILE_FILTERS: MobileFilterDef[] = [
  { key: 'bank', label: 'Message Type' },
  { key: 'dateTime', label: 'Date / Time', kind: 'date' },
];

interface Message {
  id: number;
  bankSlug: string;
  smsTs: string;
  smsBody: string;
  source: string;
  typeName: string | null;
  // HDD-TODO #176 — usually null (ignored rows rarely matched a type before
  // being ignored), but present at runtime whenever it did, so
  // DiagnoseMatchModal can default its type picker like it does elsewhere.
  typeId: number | null;
  rawPayload: string | null;
  // Present at runtime (the /api/messages and initial SSR queries spread
  // all `messages` table columns), though for ignored rows these are
  // currently always null — every path in pipeline.ts/actions.ts that
  // lands a message on 'ignored' status explicitly nulls (or never sets)
  // the extracted* fields. Declared here so SmsBodyModal's parsed-fields
  // section can read them (and will render nothing for an ignored row,
  // which is correct).
  extractedAmount: string | null;
  extractedCurrency: string | null;
  extractedCard: string | null;
  extractedFromAccount: string | null;
  extractedToAccount: string | null;
  extractedDate: string | null;
  extractedTime: string | null;
  // HDD-TODO #42 — needed so the new SMS Body column can mask literal
  // amount/balance substrings the same way SmsBodyModal does. Always null
  // for ignored rows today (nothing's been extracted yet — see the comment
  // on the other extracted* fields above), so the masking call below is
  // currently inert here, but wired up per the shared obfuscate.ts contract
  // for when it isn't.
  extractedAvailableBalance: string | null;
  computedBaseAmount: string | null;
}

interface Props {
  initialMessages: Message[];
}

// Item 13 — ignored messages (matched an ignore rule, or "Ignore this
// once"/"Ignore always" from Triage) had no view once ignored, and no way
// back if a rule turned out to be wrong. Unignore routes back to
// pending_triage rather than re-classifying — see unignoreMessage's own
// comment for why (an ignoreAlways-created rule would otherwise instantly
// re-match and bounce the row straight back to ignored).
export function IgnoredTable({ initialMessages }: Props) {
  const [rows, setRows] = useState<Message[]>(initialMessages);
  const [unignoringId, setUnignoringId] = useState<number | null>(null);
  const [smsModalTarget, setSmsModalTarget] = useState<Message | null>(null);
  const [diagnoseTarget, setDiagnoseTarget] = useState<Message | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const isMobile = useIsMobile();
  useRemoveSkeleton();
  const cellPaddingPx = useRowSpacingPx();
  const fontSizePx = useFontSizePx();
  // #205 — buildAmoledTheme() was called fresh on every render (same
  // uncached-object antd-cssinjs cost as #204's FireflyAccountSelect fix).
  const theme = useMemo(() => buildAmoledTheme(cellPaddingPx, fontSizePx), [cellPaddingPx, fontSizePx]);
  const { highlightedId } = useJumpToRow();
  const [modal, modalContextHolder] = Modal.useModal();
  // HDD-TODO #23 — see ReviewTable.tsx's identical wiring.
  const {
    widths: columnWidths, setWidth: setColumnWidth, resetWidth: resetColumnWidth,
    // HDD-TODO #326 — the table-layout: auto -> fixed switchover, and
    // double-click-to-reset's switched-table variant (restores one column
    // to its switchover-measured width).
    seedWidths: seedColumnWidths, resetToDefaultWidth: resetColumnToDefaultWidth,
  } = useColumnWidths('ignored');
  const obfuscateBalance = useBalanceObfuscation();

  const refresh = useCallback(async () => {
    let res: Response;
    try {
      res = await fetch('/api/messages?status=ignored');
    } catch (err) {
      // #211 — a network-level failure (dropped connection, dev-server
      // reload mid-request) makes fetch() reject outright rather than
      // resolve with a bad status — must be caught separately from the
      // res.ok branch below, or it throws uncaught and skips the toast.
      void notify.error(`Failed to load ignored list (${String(err)}) — showing last known data.`);
      return;
    }
    if (res.ok) {
      setRows(await res.json());
    } else {
      // Previously silent: a failed refresh left the table showing stale
      // data forever with no indication anything was wrong.
      void notify.error(`Failed to load ignored list (${res.status}) — showing last known data.`);
    }
  }, []);

  useSSE((ev: SSEEvent) => {
    if (ev.type === 'message:new' || ev.type === 'message:update') void refresh();
  });

  async function unignore(id: number) {
    setUnignoringId(id);
    try {
      const res = await fetch(`/api/messages/${id}/unignore`, { method: 'POST' });
      if (!res.ok) void notify.error(`Unignore failed: ${await res.text()}`);
      await refresh();
    } finally {
      setUnignoringId(null);
    }
  }

  // Same generic status-agnostic delete endpoint ReviewTable/TriageTable use.
  async function doDelete(id: number) {
    setDeletingId(id);
    try {
      const res = await fetch(`/api/messages/${id}/delete`, { method: 'POST' });
      if (!res.ok) void notify.error(`Delete failed: ${await res.text()}`);
      await refresh();
    } finally {
      setDeletingId(null);
    }
  }

  // HDD-TODO #209 — extracted so the mobile-only Delete item added to the
  // mini-⋮ menu can call the exact same confirm dialog the visible Delete
  // button already triggers, instead of a second copy of this config.
  function confirmDelete(msg: Message) {
    modal.confirm({
      title: 'Delete this message?',
      content: "This permanently removes it — it won't appear in History or be recoverable.",
      okText: 'Delete',
      okButtonProps: { danger: true },
      onOk: () => doDelete(msg.id),
    });
  }

  const renderEmpty = () => (
    <Empty image={<BonfireIcon />} description="No ignored messages.">
      <Button icon={<ReloadOutlined />} onClick={() => void refresh()}>Refresh</Button>
    </Empty>
  );

  // Filter list must match what the column actually renders (typeName,
  // falling back to bankSlug) — see HDD-TODO #156. Filtering on bankSlug
  // alone only ever offered bank names, never real message types.
  const typeFilters = [...new Set(rows.map((m) => m.typeName ?? m.bankSlug))]
    .sort()
    .map((label) => ({ text: label, value: label }));

  const columns: ColumnsType<Message> = [
    {
      title: 'Message Type',
      dataIndex: 'bankSlug',
      key: 'bank',
      // HDD-TODO #3 — see TriageTable.tsx's identical column for the full
      // explanation (rc-table auto-layout: `width` here is a floor, not a
      // target; unset-`width` columns absorb the leftover space).
      // #3/#42 follow-up — see ReviewTable.tsx's identical Message Type
      // column for why: two-word header + sort/filter icons wrapped at the
      // bare `width: 1` floor; onHeaderCell nowrap plus a small width bump
      // fixes it.
      width: 120,
      onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      sorter: (a, b) => a.bankSlug.localeCompare(b.bankSlug),
      filters: typeFilters,
      onFilter: (value, msg) => (msg.typeName ?? msg.bankSlug) === value,
      // HDD-TODO #83 — MANUAL Tag moved to SmsBodyModal's Source KVP card.
      render: (_, msg) => (
        <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.3 }}>
          <span>{msg.typeName ?? msg.bankSlug}</span>
          {msg.typeName && <span style={{ fontSize: '0.75rem', color: 'var(--color-muted)' }}>{msg.bankSlug}</span>}
        </span>
      ),
    },
    {
      title: 'Date / Time',
      dataIndex: 'smsTs',
      key: 'dateTime',
      align: 'right',
      // #3/#42 follow-up — see ReviewTable.tsx's identical Date/Time column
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
    {
      // HDD-TODO #42 — the only column in this table left with no explicit
      // `width` (see antd-table-hug-vs-fill-columns skill): it replaces the
      // old trailing spacer column as the fill sink now that there's real
      // content to put there. Every other column here keeps its `width: 1`
      // hug treatment.
      title: 'SMS Body',
      dataIndex: 'smsBody',
      key: 'smsBodyPreview',
      render: (smsBody: string, msg: Message) => (
        <SmsBodyWell
          text={
            obfuscateBalance
              ? maskAmountsInText(smsBody, [msg.extractedAmount, msg.extractedAvailableBalance, msg.computedBaseAmount])
              : smsBody
          }
          onClick={() => setSmsModalTarget(msg)}
        />
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      // HDD-TODO — pinned right (same as ReviewTable.tsx); explicit width
      // fits View SMS + Unignore + Delete (desktop) + ⋮ on one line —
      // nowrap flex row below (coordinator feedback: a plain non-flex
      // wrapper let this wrap).
      fixed: 'right',
      width: 260,
      onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      render: (_, msg) => (
        <span style={{ display: 'flex', flexWrap: 'nowrap', alignItems: 'center', gap: '8px' }}>
          {/* HDD-TODO — merged in from the removed standalone View SMS
              column; leftmost control in the Actions group.
              HDD-TODO #307 — mobile: hidden here, moved to sit beside the SMS
              Body text itself (MobileCardList's smsBodyPreview special case,
              wired via `onViewSms` below) so it isn't duplicated between the
              body block and this Actions row. Desktop keeps it unconditionally. */}
          {!isMobile && <ViewSmsButton onClick={() => setSmsModalTarget(msg)} />}
          <Button
            size="small"
            icon={unignoringId === msg.id ? <LoadingOutlined /> : <EyeOutlined />}
            disabled={unignoringId === msg.id || deletingId === msg.id}
            onClick={() => void unignore(msg.id)}
          >
            Unignore
          </Button>
          {/* HDD-TODO #209 — mobile: hidden, moved into the mini-⋮ below,
              reusing the exact same modal.confirm(...doDelete(msg.id))
              call unchanged. Desktop keeps this exactly as before. */}
          {!isMobile && (
            <Button
              size="small"
              danger
              icon={deletingId === msg.id ? <LoadingOutlined /> : <DeleteOutlined />}
              disabled={unignoringId === msg.id || deletingId === msg.id}
              onClick={() => confirmDelete(msg)}
            >
              Delete
            </Button>
          )}
          {/* HDD-TODO #176 — this table had no ⋮ menu at all before (a flat
              Button row); Diagnose match is diagnostic, not an action on the
              row's own lifecycle, so it doesn't belong mixed into those two
              existing buttons — added as a small Dropdown alongside them
              instead, mirroring ReviewTable/TriageTable's ⋮ Dropdown shape
              for visual consistency across tables. */}
          <Dropdown
            trigger={['click']}
            // HDD-TODO #179 — see ReviewTable's identical Dropdown for why:
            // this rightmost Actions-column ⋮ needs an explicit placement
            // rather than antd's default bottomLeft + post-layout
            // autoAdjustOverflow correction.
            placement="bottomRight"
            menu={{
              items: [
                { key: 'diagnose', label: 'Diagnose match', icon: <BugOutlined /> },
                // HDD-TODO #209 — mobile only: Delete, reusing the exact
                // same modal.confirm(...doDelete(msg.id)) the now-hidden
                // visible Delete button above already calls. The View SMS
                // entry that used to live here was removed (coordinator
                // decision): ViewSmsButton now renders
                // unconditionally as the leftmost Actions control on both
                // desktop and mobile — see ReviewTable.tsx's identical
                // removal for the full rationale.
                ...(isMobile
                  ? [{ type: 'divider' as const }, { key: 'delete', label: 'Delete', icon: <DeleteOutlined />, danger: true }]
                  : []),
              ],
              onClick: ({ key }: { key: string }) => {
                if (key === 'diagnose') setDiagnoseTarget(msg);
                else if (key === 'delete') confirmDelete(msg);
              },
            }}
          >
            <Button size="small" icon={<MoreOutlined />} />
          </Dropdown>
        </span>
      ),
    },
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
    excludeKeys: RESIZE_EXCLUDED_KEYS,
  });
  // HDD-TODO #326 — `columns` stays the name the <Table> reads; the
  // sibling scroll.x / tableLayout / selection-width values travel with
  // it because all four only make sense together (see ColumnResizeResult).
  const desktopColumns = desktopResize.columns;

  // HDD-TODO #203 — desktop's <Table dataSource={rows}> is untouched and
  // keeps filtering internally through antd's own uncontrolled state; only
  // the mobile card list consumes these locally-filtered rows.
  const { chips, filteredRows } = useMobileFilterChips(rows, columns, MOBILE_FILTERS, isMobile);

  return (
    <ConfigProvider theme={theme} renderEmpty={renderEmpty}>
      {modalContextHolder}
      {isMobile ? (
        <>
          {chips}
          <MobileCardList
            rows={filteredRows}
            columns={columns}
            emptyView={renderEmpty()}
            getRowStyle={(msg) => (highlightedId === msg.id ? MOBILE_HIGHLIGHT_STYLE : undefined)}
            onViewSms={(msg) => setSmsModalTarget(msg)}
          />
        </>
      ) : (
        // Item #7 — see ReviewTable.tsx's identical wrapper for why this is
        // a div border, not antd's `bordered` prop.
        <div style={{ border: '1px solid var(--color-border)', borderRadius: '4px', overflow: 'hidden' }}>
          <Table
            rowKey="id"
            columns={desktopColumns}
            components={{ header: { cell: ResizableHeaderCell } }}
            dataSource={rows}
            pagination={{ defaultPageSize: TABLE_PAGE_SIZE }}
            onRow={onRowElevation}
            rowClassName={(msg: Message) => (highlightedId === msg.id ? 'ak-row-highlight' : '')}
            // HDD-TODO #326 — 'max-content' until this table's first
            // resize, then the explicit widths' pixel total; see
            // ColumnResizeResult. Still always set, so the table scrolls
            // within itself instead of blowing out the page
            // (antd-table-responsive-width skill).
            scroll={{ x: desktopResize.scrollX }}
            tableLayout={desktopResize.tableLayout}
          />
        </div>
      )}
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
      />
      <DiagnoseMatchModal
        open={diagnoseTarget !== null}
        onClose={() => setDiagnoseTarget(null)}
        message={diagnoseTarget}
      />
    </ConfigProvider>
  );
}
