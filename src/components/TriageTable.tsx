import { useState, useCallback, useMemo } from 'preact/hooks';
import { ConfigProvider, Table, Button, Empty, Tooltip, Modal, Dropdown } from 'antd';
import { MoreOutlined, LoadingOutlined, PlusCircleOutlined, EyeInvisibleOutlined, MinusCircleOutlined, DeleteOutlined, ReloadOutlined, CloseOutlined, RetweetOutlined, BugOutlined } from '@ant-design/icons';
import { notify } from './notify.js';
import type { ColumnsType } from 'antd/es/table';
import type { FilterDropdownProps } from 'antd/es/table/interface';
import { useSSE, type SSEEvent } from './useSSE.js';
import { TypeBuilder } from './TypeBuilder.jsx';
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

// HDD-TODO #23 — the owner's two named exclusions are checkbox (this table
// never has one — no rowSelection) and SMS body. This table's real "SMS
// Body" column (unlike Review/History, which only ever open the body in a
// modal via the Actions row) is the one explicit exclusion needed here;
// the icon-column/spacer rules in ColumnResize.tsx cover the rest
// automatically.
const RESIZE_EXCLUDED_KEYS = new Set(['smsBodyPreview']);

// HDD-TODO #203 — mobile filter chips, one per filterable column (this
// table has two). Each `key` matches the column key below; the options,
// control and match predicate all come from that column.
const MOBILE_FILTERS: MobileFilterDef[] = [
  { key: 'bank', label: 'Message Type' },
  { key: 'dateTime', label: 'Date / Time', kind: 'date' },
];

interface Message {
  id: number;
  bankSlug: string;
  smsTs: string;
  smsBody: string;
  status: string;
  source: string;
  typeName: string | null;
  // HDD-TODO #176 — always null for a pending_triage row (nothing has
  // matched yet), declared so DiagnoseMatchModal can default its type
  // picker to "nothing selected" the same way it does for Review/History
  // rows that already have one.
  typeId: number | null;
  rawPayload: string | null;
  // Present at runtime (the /api/messages and initial SSR queries spread
  // all `messages` table columns), though for pending_triage rows these
  // are always null — pipeline.ts only populates extracted* fields once a
  // type has matched (pending_review/auto_approved outcome), never on the
  // triage insert path. Declared here so SmsBodyModal's parsed-fields
  // section can read them (and will render nothing for a triage row,
  // which is correct — nothing was extracted yet).
  extractedAmount: string | null;
  extractedCurrency: string | null;
  extractedCard: string | null;
  extractedFromAccount: string | null;
  extractedToAccount: string | null;
  extractedDate: string | null;
  extractedTime: string | null;
  // HDD-TODO #42 — needed so the new SMS Body column can mask literal
  // amount/balance substrings the same way SmsBodyModal does. Always null
  // for pending_triage rows today (nothing's been extracted yet at this
  // stage — see the comment on the other extracted* fields above), so the
  // masking call below is currently inert here, but wired up per the
  // shared obfuscate.ts contract for when it isn't.
  extractedAvailableBalance: string | null;
  computedBaseAmount: string | null;
}

interface Props {
  initialMessages: Message[];
}

function IgnoreAlwaysDialog({
  message,
  onConfirm,
  onCancel,
}: {
  message: Message;
  onConfirm: (pattern: string, note: string) => void;
  onCancel: () => void;
}) {
  const [pattern, setPattern] = useState(() => escapePattern(message.smsBody));
  const [note, setNote] = useState('');
  const [patternError, setPatternError] = useState<string | null>(null);

  function validate(p: string) {
    try { new RegExp(p); setPatternError(null); }
    catch { setPatternError('Invalid regex'); }
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000,
    }}
      onClick={(e: MouseEvent) => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <div style={{
        background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: '8px',
        padding: '24px', width: '100%', maxWidth: '560px', maxHeight: '80vh',
        overflowY: 'auto',
      }}>
        <h3 style={{ color: 'var(--color-text)', margin: '0 0 16px', fontSize: '1rem' }}>
          Ignore always — add ignore rule
        </h3>
        <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: '0 0 16px' }}>
          Future messages from <strong style={{ color: 'var(--color-text)' }}>{message.bankSlug}</strong> matching this regex will be silently discarded.
        </p>

        <div style={{ marginBottom: '12px' }}>
          <label style={{ display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '4px' }}>
            SMS body (for reference)
          </label>
          <div
            className="ak-sms-text"
            style={{
              background: '#0a0908', border: '1px solid var(--color-border)', borderRadius: '4px',
              padding: '10px 12px', fontSize: '0.8rem', color: 'var(--color-muted)',
              wordBreak: 'break-word', whiteSpace: 'pre-wrap',
            }}
            dir="auto"
          >
            {message.smsBody}
          </div>
        </div>

        <div style={{ marginBottom: '12px' }}>
          <label style={{ display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '4px' }}>
            Regex pattern
          </label>
          <input
            type="text"
            value={pattern}
            onInput={(e: Event) => {
              const v = (e.target as HTMLInputElement).value;
              setPattern(v);
              validate(v);
            }}
            style={{
              width: '100%', boxSizing: 'border-box',
              background: '#0a0908', border: `1px solid ${patternError ? 'var(--color-danger)' : 'var(--color-border)'}`,
              borderRadius: '4px', padding: '8px 10px',
              color: 'var(--color-text)', fontFamily: 'monospace', fontSize: '0.8rem',
            }}
          />
          {patternError && (
            <span style={{ color: '#c05040', fontSize: '0.75rem' }}>{patternError}</span>
          )}
        </div>

        <div style={{ marginBottom: '20px' }}>
          <label style={{ display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '4px' }}>
            Note (optional)
          </label>
          <input
            type="text"
            value={note}
            placeholder="e.g. Promotional messages from branch"
            dir="auto"
            onInput={(e: Event) => setNote((e.target as HTMLInputElement).value)}
            style={{
              width: '100%', boxSizing: 'border-box',
              background: '#0a0908', border: '1px solid var(--color-border)', borderRadius: '4px',
              padding: '8px 10px', color: 'var(--color-text)', fontSize: '0.8rem',
            }}
          />
        </div>

        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
          <Button icon={<CloseOutlined />} onClick={onCancel}>Cancel</Button>
          <Button
            danger
            icon={<EyeInvisibleOutlined />}
            onClick={() => { if (!patternError) onConfirm(pattern, note); }}
            disabled={!!patternError || !pattern}
          >
            Ignore always
          </Button>
        </div>
      </div>
    </div>
  );
}

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function TriageTable({ initialMessages }: Props) {
  const [rows, setRows] = useState<Message[]>(initialMessages);
  const [loading, setLoading] = useState<Record<number, boolean>>({});
  const [ignoreAlwaysTarget, setIgnoreAlwaysTarget] = useState<Message | null>(null);
  const [typeBuilderTarget, setTypeBuilderTarget] = useState<Message | null>(null);
  const [smsModalTarget, setSmsModalTarget] = useState<Message | null>(null);
  const [diagnoseTarget, setDiagnoseTarget] = useState<Message | null>(null);
  const isMobile = useIsMobile();
  useRemoveSkeleton();
  const cellPaddingPx = useRowSpacingPx();
  const fontSizePx = useFontSizePx();
  // #205 — buildAmoledTheme() was called fresh on every render (same
  // uncached-object antd-cssinjs cost as #204's FireflyAccountSelect fix).
  const theme = useMemo(() => buildAmoledTheme(cellPaddingPx, fontSizePx), [cellPaddingPx, fontSizePx]);
  const { highlightedId } = useJumpToRow();
  // HDD-TODO #23 — see ReviewTable.tsx's identical wiring.
  const {
    widths: columnWidths, setWidth: setColumnWidth, resetWidth: resetColumnWidth,
    // HDD-TODO #326 — the table-layout: auto -> fixed switchover, and
    // double-click-to-reset's switched-table variant (restores one column
    // to its switchover-measured width).
    seedWidths: seedColumnWidths, resetToDefaultWidth: resetColumnToDefaultWidth,
  } = useColumnWidths('triage');
  const [modal, modalContextHolder] = Modal.useModal();
  const obfuscateBalance = useBalanceObfuscation();

  const refresh = useCallback(async () => {
    let res: Response;
    try {
      res = await fetch('/api/messages?status=pending_triage');
    } catch (err) {
      // #211 — a network-level failure (dropped connection, dev-server
      // reload mid-request) makes fetch() reject outright rather than
      // resolve with a bad status — must be caught separately from the
      // res.ok branch below, or it throws uncaught and skips the toast.
      void notify.error(`Failed to load triage queue (${String(err)}) — showing last known data.`);
      return;
    }
    if (res.ok) {
      setRows(await res.json());
    } else {
      // Previously silent: a failed refresh left the table showing stale
      // data forever with no indication anything was wrong.
      void notify.error(`Failed to load triage queue (${res.status}) — showing last known data.`);
    }
  }, []);

  useSSE((ev: SSEEvent) => {
    if (ev.type === 'message:new' && ev.status === 'pending_triage') void refresh();
    if (ev.type === 'message:update') void refresh();
  });

  async function doIgnoreOnce(id: number) {
    setLoading(l => ({ ...l, [id]: true }));
    try {
      await fetch(`/api/messages/${id}/ignore-once`, { method: 'POST' });
      await refresh();
    } finally {
      setLoading(l => ({ ...l, [id]: false }));
    }
  }

  async function doIgnoreAlways(id: number, pattern: string, note: string) {
    setLoading(l => ({ ...l, [id]: true }));
    setIgnoreAlwaysTarget(null);
    try {
      await fetch(`/api/messages/${id}/ignore-always`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pattern, note: note || null }),
      });
      await refresh();
    } finally {
      setLoading(l => ({ ...l, [id]: false }));
    }
  }

  async function doRematch(id: number) {
    setLoading(l => ({ ...l, [id]: true }));
    try {
      const res = await fetch(`/api/messages/${id}/rematch-triage`, { method: 'POST' });
      if (!res.ok) {
        void notify.error(`Re-match failed: ${await res.text()}`);
        return;
      }
      const { changed, status } = await res.json();
      if (!changed) {
        void notify.info('No change — this message still matches no type.');
      } else if (status === 'ignored') {
        void notify.info('This message now matches an ignore rule and was moved to Ignored.');
      } else if (status === 'auto_approved') {
        void notify.success('Matched an auto-approve type — posted automatically.');
      } else {
        void notify.success('Matched a type — moved to Review.');
      }
      await refresh();
    } finally {
      setLoading(l => ({ ...l, [id]: false }));
    }
  }

  // Same generic status-agnostic delete endpoint ReviewTable uses — no
  // backend change needed to delete a still-unclassified triage row.
  async function doDelete(id: number) {
    setLoading(l => ({ ...l, [id]: true }));
    try {
      const res = await fetch(`/api/messages/${id}/delete`, { method: 'POST' });
      if (!res.ok) void notify.error(`Delete failed: ${await res.text()}`);
      await refresh();
    } finally {
      setLoading(l => ({ ...l, [id]: false }));
    }
  }

  const renderEmpty = () => (
    <Empty image={<BonfireIcon />} description="Nothing in triage — all messages have been classified.">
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
      // HDD-TODO #3 — antd's default auto table-layout (rc-table's ColGroup,
      // confirmed by reading its source) treats a column `width` as a lower
      // bound only: rendered width = max(specified, min-content). Combined
      // with the nowrap onCell below, any small `width` here makes the
      // column hug its true content width with no excess whitespace.
      // Columns left with no `width` (the trailing spacer column further
      // down) absorb 100% of whatever horizontal space is left over —
      // that's the browser's auto-table-layout algorithm, not antd-specific
      // behavior. The actual pixel value below is a floor, not a target;
      // it never needs tuning for label length or font-size changes.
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
      // fits View SMS + ⋮ on one line (nowrap flex row in render() below —
      // coordinator feedback: a plain non-flex wrapper let this wrap).
      fixed: 'right',
      width: 100,
      onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      render: (_, msg) => {
        const busy = loading[msg.id] ?? false;
        return (
          <span style={{ display: 'flex', flexWrap: 'nowrap', alignItems: 'center', gap: '8px' }}>
            {/* HDD-TODO — merged in from the removed standalone View SMS
                column; leftmost control in the Actions group.
                HDD-TODO #307 — mobile: hidden here, moved to sit beside the
                SMS Body text itself (MobileCardList's smsBodyPreview special
                case, wired via `onViewSms` below) so it isn't duplicated
                between the body block and this Actions row. Desktop (which
                has no card / no body-adjacent icon) keeps it unconditionally. */}
            {!isMobile && <ViewSmsButton onClick={() => setSmsModalTarget(msg)} />}
            {/* HDD-TODO #44 — single ⋮ trigger replacing the old vertical
                button stack, mirroring ReviewTable.tsx's Actions column
                Dropdown pattern. All four actions kept their exact handlers;
                Delete still routes through modal.confirm (Modal.useModal(),
                themed — see antd-themed-confirm-dialog skill) rather than a
                Popconfirm, same as before, just invoked from the menu's
                onClick instead of a button's onClick. */}
            <Dropdown
              trigger={['click']}
              disabled={busy}
              // HDD-TODO #179 — see ReviewTable's identical Dropdown for why:
              // this rightmost Actions-column ⋮ needs an explicit placement
              // rather than antd's default bottomLeft + post-layout
              // autoAdjustOverflow correction.
              placement="bottomRight"
              menu={{
                items: [
                  // HDD-TODO #209 — mobile-only View SMS menu item removed
                  // (coordinator decision): ViewSmsButton now
                  // renders unconditionally as the leftmost Actions control
                  // on both desktop and mobile — see ReviewTable.tsx's
                  // identical removal for the full rationale.
                  { key: 'addToWorkflow', label: 'Add to workflow', icon: <PlusCircleOutlined /> },
                  { key: 'rematch', label: 'Re-match against current message types', icon: <RetweetOutlined /> },
                  { key: 'diagnose', label: 'Diagnose match', icon: <BugOutlined /> },
                  { key: 'ignoreAlways', label: 'Ignore always', icon: <EyeInvisibleOutlined /> },
                  { key: 'ignoreOnce', label: 'Ignore this once', icon: <MinusCircleOutlined />, danger: true },
                  { type: 'divider' },
                  { key: 'delete', label: 'Delete', icon: <DeleteOutlined />, danger: true },
                ],
                onClick: ({ key }: { key: string }) => {
                  if (key === 'addToWorkflow') setTypeBuilderTarget(msg);
                  else if (key === 'rematch') void doRematch(msg.id);
                  else if (key === 'diagnose') setDiagnoseTarget(msg);
                  else if (key === 'ignoreAlways') setIgnoreAlwaysTarget(msg);
                  else if (key === 'ignoreOnce') void doIgnoreOnce(msg.id);
                  else if (key === 'delete') {
                    modal.confirm({
                      title: 'Delete this message?',
                      content: "This permanently removes it — it won't appear in History or be recoverable.",
                      okText: 'Delete',
                      okButtonProps: { danger: true },
                      onOk: () => doDelete(msg.id),
                    });
                  }
                },
              }}
            >
              <Button size="small" icon={busy ? <LoadingOutlined /> : <MoreOutlined />} />
            </Dropdown>
          </span>
        );
      },
    },
  ];

  // HDD-TODO #23 — desktop-only resizable variant; see ReviewTable.tsx's
  // identical wiring for why `columns` itself stays unwrapped (mobile's
  // MobileCardList just above reads neither onHeaderCell nor the resized
  // width).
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

  // HDD-TODO #203 — mobile-only chip filters; desktop's <Table
  // dataSource={rows}> is untouched and keeps antd's own uncontrolled
  // filter state.
  const { chips, filteredRows } = useMobileFilterChips(rows, columns, MOBILE_FILTERS, isMobile);

  return (
    <ConfigProvider theme={theme} renderEmpty={renderEmpty}>
      {modalContextHolder}
      {ignoreAlwaysTarget && (
        <IgnoreAlwaysDialog
          message={ignoreAlwaysTarget}
          onConfirm={(pattern, note) => void doIgnoreAlways(ignoreAlwaysTarget.id, pattern, note)}
          onCancel={() => setIgnoreAlwaysTarget(null)}
        />
      )}

      {typeBuilderTarget && (
        <TypeBuilder
          bankSlug={typeBuilderTarget.bankSlug}
          messageId={typeBuilderTarget.id}
          initialSample={typeBuilderTarget.smsBody}
          onSave={async () => {
            setTypeBuilderTarget(null);
            await refresh();
          }}
          onCancel={() => setTypeBuilderTarget(null)}
        />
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
    </ConfigProvider>
  );
}
