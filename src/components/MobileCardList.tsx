import { useEffect, useState } from 'preact/hooks';
import { Checkbox, Pagination, Popover } from 'antd';
import type { ColumnsType, ColumnType } from 'antd/es/table';
import { TABLE_PAGE_SIZE } from './antd-theme.js';
import { formatRelativeDate, formatFullDateTime } from '../lib/format-date.js';
import { ViewSmsButton } from './StatusPill.jsx';

export interface MobileRowSelection<T> {
  selectedRowKeys: number[];
  onChange: (keys: number[]) => void;
  getCheckboxProps?: (row: T) => { disabled?: boolean };
}

interface Props<T extends { id: number }> {
  rows: T[];
  columns: ColumnsType<T>;
  rowSelection?: MobileRowSelection<T>;
  emptyView?: preact.ComponentChildren;
  // Optional per-row style override (e.g. ReviewTable's new-arrival glow) —
  // merged over the card's own base style, generic like `rowSelection`
  // above rather than a one-off prop tied to a single caller's use case.
  getRowStyle?: (row: T) => preact.JSX.CSSProperties | undefined;
  // HDD-TODO #306 — this component is generic over T and deliberately knows
  // nothing about message status (see the doc block below), so a caller
  // supplies the *condition* for the Error FAHEDPIS state (card-spec-sheet.html
  // §01) and this component keeps ownership of what that state looks like —
  // same division of labor as `getRowStyle` above, not a raw-style escape
  // hatch. Only 'error' exists today (a `post_failed` row, ReviewTable-only —
  // History/Triage/Ignored can never hold one); the return type stays a
  // union so a second state could be added the same way later.
  getRowState?: (row: T) => 'error' | undefined;
  // HDD-TODO #307 — the View SMS click handler (setSmsModalTarget(msg), or
  // equivalent) lives in each table, not here: this component only knows
  // about the SMS Body column's *existence* (via its `smsBodyPreview` key),
  // never about a table's own modal state. Same caller-supplies-the-behavior
  // split as `getRowStyle`/`getRowState`/`rowSelection` above, rather than
  // this component reaching into a table's internals to find one. Only
  // Triage/Ignored pass this (they're the only tables with a `smsBodyPreview`
  // column); Review/History simply never render the block that would use it.
  onViewSms?: (row: T) => void;
}

// Reuses each table's existing antd `columns` array wholesale rather than
// re-implementing cell rendering for a card layout — every column's
// render() (Approve/Reject loading state, the FX tooltip/popover on
// Amount, click-to-inspect on Status) already carries real business logic,
// so a parallel reimplementation would only be a second place for that
// logic to drift out of sync. Column shapes get special positions in the
// card; everything else becomes a plain label/value stack:
//   - key === 'newArrival' -> shares a row with the selection checkbox.
//     When From/To are both present (see below) that's the From/To row's
//     own leading grid track; otherwise (Triage/Ignored, which have no
//     From/To) it's still its own top row, same as before HDD-TODO #242.
//   - key === 'from' and key === 'to' (both present) -> one paired row,
//     side by side with an arrow between. As of #242 this row is a CSS
//     Grid subgrid of the card's own 4-track template (checkbox/flame |
//     From | arrow | To) rather than an independent flex row, so the
//     selection checkbox and the Date/Time + Message Type row below it
//     (also a subgrid of the same template) share real column tracks
//     instead of hand-tuned padding that could drift out of alignment.
//   - key === 'dateTime' and key === 'bank' -> merged into one row right
//     after From/To, date on the From column's own track and type on the
//     To column's own track (#242) — same subgrid mechanism as above. The
//     date does NOT reuse the desktop cell's own render(): that's a
//     Tooltip, built for hover, which a touchscreen can't reach. Instead
//     it's a relative label (formatRelativeDate) with a dotted-underline
//     tap affordance, and the precise formatFullDateTime value lives in a
//     click-triggered Popover. Message Type has no such problem — it
//     already renders fine standalone — so it still goes through the
//     shared cellValue() helper like every generic column below.
//   - key === 'amount' -> bottom-left, opposite Actions, styled as the
//     card's prominent headline figure (no label above it — the fixed
//     position is enough). Absent on tables with no Amount column
//     (Triage/Ignored); that side of the bottom row is then empty.
//   - key === 'actions' -> a button row along the bottom-right
//   - key === 'smsBodyPreview' (Triage/Ignored only — Review/History have no
//     SMS Body column at all) -> HDD-TODO #307: a "SMS BODY" label/value
//     block like any other, except the value row is a flex row with the
//     column's own cellValue() (still masked/truncated exactly as its
//     render() already does it) on the left and a real `ViewSmsButton`
//     (StatusPill.tsx) on the right, wired to the caller-supplied
//     `onViewSms`. This replaced the standalone View SMS button those two
//     tables used to also render inside their Actions column on mobile —
//     each now gates that sibling button on `!isMobile` (same
//     isMobile-inside-render() precedent IgnoredTable's mobile-only Delete
//     button already used) so the icon exists exactly once per card, next
//     to the text it opens, not doubled between the body and the Actions
//     row. Review/History's Actions column keeps its ViewSmsButton
//     unconditional — they have no body block for it to move next to.
//   - everything else (including any title === '' icon-only column) ->
//     a plain "LABEL"/value block, or — for a title === '' column
//     specifically — nothing at all: as of #209 no other icon-only column
//     renders generically here. As of the owner request, this
//     block starts at the card grid's column line 2 (`gridColumn: '2 / -1'`),
//     not column 1 — lining its left edge up with From's own block and with
//     dateTime's explicit `gridColumn: '2'` below, rather than sitting under
//     the checkbox/flame track. Today the only column that ever reaches this
//     path is Status (Review and History; Triage/Ignored's four columns are
//     all special-cased above and never fall through here).
// Sorting (antd's column `sorter`) has no mobile UI here — an intentional
// simplification, not an oversight: row counts in this app are small, and
// the desktop Table already covers that need. Filtering *does* have a
// mobile UI as of HDD-TODO #203, but deliberately not inside this
// component: each caller runs `useMobileFilterChips` (MobileFilterChips.tsx)
// itself, renders the chip row above this list, and passes the already-
// filtered rows in as `rows` — so this component stays a pure renderer of
// whatever it's given, same as it is on the desktop-parity side.
function cellValue<T>(column: ColumnType<T>, row: T, index: number): preact.ComponentChildren {
  if (typeof column.render === 'function') {
    const dataIndex = column.dataIndex as keyof T | undefined;
    const value = dataIndex !== undefined ? row[dataIndex] : undefined;
    return column.render(value as never, row, index) as preact.ComponentChildren;
  }
  if (column.dataIndex !== undefined) {
    const value = row[column.dataIndex as keyof T];
    return value === null || value === undefined ? null : String(value);
  }
  return null;
}

// Shared uppercase label style for every generic and From/To block — kept
// as a function (not a hoisted constant) because From/To needs one extra
// property (lineHeight) the generic blocks don't.
function labelStyle(extra?: preact.JSX.CSSProperties): preact.JSX.CSSProperties {
  return {
    color: 'var(--color-muted)', fontSize: '0.7rem', textTransform: 'uppercase',
    letterSpacing: '0.03em', marginBottom: '3px', ...extra,
  };
}

export function MobileCardList<T extends { id: number }>({ rows, columns, rowSelection, emptyView, getRowStyle, getRowState, onViewSms }: Props<T>) {
  // HDD-TODO #208 — unlike the desktop <Table pagination={{pageSize:
  // TABLE_PAGE_SIZE}}> this reuses `columns` from (HDD-TODO #188), this
  // component never had any pagination of its own: it rendered every row in
  // `rows` as a full card, unbounded. Confirmed live (Playwright + a
  // PerformanceObserver longtask listener) that this is the real cause of
  // "tapping a filter chip is dog slow" — opening a chip's sheet is a
  // setState inside the *same* table component that owns the row list
  // (useMobileFilterChips's hooks run in ReviewTable/HistoryTable's own
  // render), so every tap forces full reconciliation of every card (70 on
  // /history's real dataset) — 200-250ms long tasks measured on unthrottled
  // desktop Chromium, zero on a page with few rows. Capped the same way
  // desktop already is, same shared constant so the two never drift apart.
  const [page, setPage] = useState(1);
  const rowIdsKey = rows.map((r) => r.id).join(',');
  useEffect(() => { setPage(1); }, [rowIdsKey]);

  if (rows.length === 0) return <>{emptyView}</>;

  const pageRows = rows.slice((page - 1) * TABLE_PAGE_SIZE, page * TABLE_PAGE_SIZE);

  const flatColumns = columns.filter((c): c is ColumnType<T> => !('children' in c));
  // key === 'newArrival' (ReviewTable's flame indicator) gets its own special
  // case rather than falling into the generic icon-column bucket below —
  // same precedent as the from/to pairing just below: it needs to sit next
  // to the selection checkbox (mirroring its desktop position immediately
  // after the checkbox column), not buried in the bottom icon/actions strip
  // where the SMS icon lives.
  const newArrivalColumn = flatColumns.find((c) => c.key === 'newArrival');
  const actionsColumn = flatColumns.find((c) => c.key === 'actions');
  const fromColumn = flatColumns.find((c) => c.key === 'from');
  const toColumn = flatColumns.find((c) => c.key === 'to');
  const pairFromTo = !!fromColumn && !!toColumn;
  // HDD-TODO #209 — Amount gets its own fixed bottom-left slot (see the doc
  // comment above), excluded here alongside from/to/actions/newArrival so
  // it isn't also rendered a second time as a generic label/value block.
  // HDD-TODO #242 — dateTime/bank get their own merged row below From/To,
  // excluded here for the same reason.
  const amountColumn = flatColumns.find((c) => c.key === 'amount');
  const dateTimeColumn = flatColumns.find((c) => c.key === 'dateTime');
  const bankColumn = flatColumns.find((c) => c.key === 'bank');
  // HDD-TODO #307 — pulled out of the generic label/value loop below for the
  // same reason amount/dateTime/bank are: it gets its own layout (text +
  // ViewSmsButton in a flex row) rather than the plain stacked block every
  // other column falls into.
  const smsBodyColumn = flatColumns.find((c) => c.key === 'smsBodyPreview');
  const labelColumns = flatColumns.filter((c) =>
    c.title !== '' && c.key !== 'actions' && c.key !== 'newArrival' && c.key !== 'amount'
    && c.key !== 'dateTime' && c.key !== 'bank' && c.key !== 'smsBodyPreview'
    && !(pairFromTo && (c.key === 'from' || c.key === 'to')),
  );

  function labelValueBlock(c: ColumnType<T>, row: T, index: number) {
    const value = cellValue(c, row, index);
    if (value === null || value === undefined) return null;
    return (
      // Owner request (HDD-TODO #TBD) — starts at column line 2,
      // not 1: track 1 is the checkbox/flame track (see the grid template
      // comment below), and every other row that carries real content —
      // the From block, and dateTime's explicit `gridColumn: '2'` a few
      // blocks down — starts there too. A generic block starting at '1 / -1'
      // instead sat flush under the checkbox, one track left of everything
      // else on the card. Confirmed the only column that ever reaches this
      // function today is `status` (Review and History both route every
      // other column through a special-cased block above; Triage/Ignored's
      // four columns are all special-cased too, so this function is
      // currently dead code for them) — so this only moves Status, as asked.
      <div key={String(c.key ?? c.dataIndex)} style={{ gridColumn: '2 / -1' }}>
        <div style={labelStyle()}>
          {c.title as preact.ComponentChildren}
        </div>
        <div>{value}</div>
      </div>
    );
  }

  // HDD-TODO #307 — same "LABEL"/value shape as labelValueBlock above, but
  // the value row is a flex row with the (already masked/truncated, via
  // cellValue -> the column's own render()) body text on the left and a
  // real ViewSmsButton on the right, so the icon sits right next to the
  // text it opens rather than two taps away in the Actions row. `flex: 1,
  // minWidth: 0` on the text wrapper (not the button) lets SmsBodyWell's own
  // `maxWidth: 100%`/ellipsis actually have a shrinkable box to ellipsize
  // against instead of pushing the button off the card — same minWidth: 0
  // floor issue documented at length on the #242 grid comment above.
  // `onViewSms` is optional so a caller that (hypothetically) has this
  // column but no modal wiring yet degrades to plain text, not a crash.
  function smsBodyValueBlock(c: ColumnType<T>, row: T, index: number) {
    const value = cellValue(c, row, index);
    if (value === null || value === undefined) return null;
    return (
      <div key={String(c.key ?? c.dataIndex)} style={{ gridColumn: '1 / -1' }}>
        <div style={labelStyle()}>
          {c.title as preact.ComponentChildren}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <div style={{ flex: 1, minWidth: 0 }}>{value}</div>
          {onViewSms && <ViewSmsButton onClick={() => onViewSms(row)} />}
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {pageRows.map((row, index) => {
        const checkboxProps = rowSelection?.getCheckboxProps?.(row) ?? {};
        const fromValue = pairFromTo ? cellValue(fromColumn, row, index) : null;
        const toValue = pairFromTo ? cellValue(toColumn, row, index) : null;
        const checkboxEl = rowSelection && (
          <Checkbox
            checked={rowSelection.selectedRowKeys.includes(row.id)}
            disabled={checkboxProps.disabled}
            onChange={(e: { target: { checked: boolean } }) => {
              const checked = e.target.checked;
              const next = checked
                ? [...rowSelection.selectedRowKeys, row.id]
                : rowSelection.selectedRowKeys.filter((k) => k !== row.id);
              rowSelection.onChange(next);
            }}
          />
        );
        const newArrivalEl = newArrivalColumn && <span>{cellValue(newArrivalColumn, row, index)}</span>;
        const smsTs = dateTimeColumn
          ? (row[dateTimeColumn.dataIndex as keyof T] as unknown as string)
          : undefined;
        // HDD-TODO #306 — the three implemented FAHEDPIS states beyond Idle.
        const rowState = getRowState?.(row);
        const isSelectedRow = !!rowSelection?.selectedRowKeys.includes(row.id);
        // Error wins over Disabled's dimming filter, not the other way
        // round: every post_failed row's checkbox comes back disabled from
        // ReviewTable's own getCheckboxProps (disabled whenever status !==
        // 'pending_review'), but Approve/Retry and Reject stay fully live on
        // it (actions.ts — post_failed is retryable) — dimming the whole
        // card via opacity+grayscale would misrepresent urgency on exactly
        // the row that most needs the human's attention. Disabled's own
        // filter still applies normally to a non-error disabled row (e.g. a
        // pending_review row awaiting a manual base-amount entry).
        const applyDisabledFilm = !!checkboxProps.disabled && rowState !== 'error';
        return (
          // Selected's ember wash+border (card-spec-sheet.html §01) has to
          // sit outside whatever element carries Disabled's `filter`, since
          // CSS `filter` flattens and re-renders its entire subtree — a
          // wash painted as a child of the filtered card would itself get
          // grayscaled/dimmed, exactly the "selection unreadable" outcome
          // CLAUDE.md's Selected rule warns against. So this outer div is a
          // plain positioning wrapper (no visual of its own); the actual
          // card — background/border/shadow/content, optionally filtered —
          // is one child, and the selected overlay (rendered only when
          // selected) is an unfiltered sibling painted on top of it.
          <div key={row.id} style={{ position: 'relative' }}>
          <div
            id={`ak-row-${row.id}`}
            style={{
              // #242 — one CSS Grid, 4 tracks (checkbox/flame | From | arrow
              // | To), so the From/To row and the Date/Type row below it
              // can each be a `subgrid` of it and genuinely share column
              // boundaries instead of two independently-padded rows that
              // can drift apart. Track 1 is `auto`, not a fixed checkbox
              // width, because it also has to fit ReviewTable's wider
              // newArrival flame when both share it.
              // minmax(0, 1fr), not a bare 1fr — see
              // .claude/skills/css-grid-minwidth-auto-overflow/SKILL.md.
              // Grid items default to min-width: auto (their content's
              // min-content size), so a bare 1fr still let a long From/To
              // AccountCell (name + subtitle + two icon buttons, all
              // nowrap) set a floor the track couldn't shrink below —
              // confirmed live as 123px of page overflow at 390px. The
              // explicit 0 overrides that floor; minWidth: 0 on the actual
              // grid-item divs below (From/To blocks, date/type cells) is
              // still required too, since the auto floor is contributed at
              // every level of the box tree, not just the track itself.
              display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr) auto minmax(0, 1fr)',
              columnGap: '10px', rowGap: '10px',
              borderRadius: '8px', padding: '14px 16px',
              // #242 — glass-panel fill, card-spec-sheet.html §01 Idle. The
              // three shadow layers stay inline (they compose multiple rgba
              // values via commas rather than standing alone as a single
              // reusable color) — only the flat color values became tokens,
              // per CLAUDE.md's "named tokens, not raw hex" rule.
              // #306 — Error (post_failed, §01) swaps all three for the
              // danger-token equivalents; the sheet's Error card carries no
              // inset highlight layer, unlike Idle's third shadow layer.
              ...(rowState === 'error'
                ? {
                    border: '1px solid var(--color-card-error-border)',
                    background: 'var(--color-card-error-fill)',
                    boxShadow: '0 4px 6px -1px color-mix(in srgb, var(--color-danger) 18%, transparent), 0 8px 18px -4px color-mix(in srgb, var(--color-danger) 28%, transparent)',
                  }
                : {
                    border: '1px solid var(--color-card-glass-border)',
                    background: 'var(--color-card-glass)',
                    boxShadow: '0 4px 6px -1px rgba(0,0,0,0.35), 0 8px 18px -4px rgba(0,0,0,0.5), inset 0 1px var(--color-card-glass-inset)',
                  }),
              // #306 — Disabled (§01): opacity + grayscale over whatever's
              // already rendering underneath, not a separate fill of its
              // own — see the `applyDisabledFilm` comment above for why
              // Error is exempt.
              ...(applyDisabledFilm ? { opacity: 0.45, filter: 'grayscale(0.5)' } : {}),
              ...getRowStyle?.(row),
            }}
          >
            {/* Triage/Ignored have no From/To, so the checkbox/flame keep
                their own top row exactly as before #242 — merging them onto
                a From/To line only makes sense when that line exists. */}
            {!pairFromTo && (checkboxEl || newArrivalEl) && (
              <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: '8px' }}>
                {checkboxEl}
                {newArrivalEl}
              </div>
            )}
            {pairFromTo && (fromValue !== null || toValue !== null) && (
              <div style={{ display: 'grid', gridTemplateColumns: 'subgrid', gridColumn: '1 / -1', alignItems: 'start' }}>
                {/* Track 1 always gets an element (even an empty one) so
                    From doesn't auto-flow into the checkbox's track when
                    neither checkbox nor flame is present (plain HistoryTable
                    rows, which pass no rowSelection). */}
                {(checkboxEl || newArrivalEl) ? (
                  <div style={{
                    display: 'flex', alignItems: 'center', gap: '8px', alignSelf: 'start',
                    // Pinned to the From/To label's own line box (0.7rem
                    // text at line-height 1.15) and centred, rather than
                    // top-offsetting a box whose rendered height we'd have
                    // to guess. A first pass used marginTop: calc((0.7rem *
                    // 1.15 - 16px) / 2) against an assumed 16px checkbox
                    // height, but antd's actual .ant-checkbox-wrapper box is
                    // 24px tall (it centres the 16px visual checkbox inside
                    // itself) — measured live as the checkbox sitting 4px
                    // low. Fixing the wrapper's own height to the label's
                    // line box sidesteps needing to know antd's wrapper
                    // height at all: alignItems: 'center' centres whatever's
                    // inside against this box's centre, and this box's top
                    // already lines up with the label's top via the shared
                    // alignSelf/alignItems: 'start' on the row above. No
                    // overflow: hidden here — ReviewTable's newArrival flame
                    // (0.95rem) is taller than this box and must be allowed
                    // to visibly extend past it, not get clipped.
                    height: 'calc(0.7rem * 1.15)',
                  }}>
                    {checkboxEl}
                    {newArrivalEl}
                  </div>
                ) : <span />}
                <div style={{ minWidth: 0 }}>
                  <div style={labelStyle({ lineHeight: 1.15 })}>From</div>
                  <div>{fromValue ?? <span style={{ color: 'var(--color-muted)' }}>—</span>}</div>
                </div>
                <span style={{
                  color: 'var(--color-ember)', fontSize: '1rem', flexShrink: 0,
                  alignSelf: 'start',
                  // Sits beside the From/To *values*, not the labels above
                  // them: the label's own line box (0.7rem * 1.15) plus its
                  // existing 3px margin-bottom.
                  marginTop: 'calc(0.7rem * 1.15 + 3px)',
                }} aria-hidden="true">→</span>
                <div style={{ minWidth: 0 }}>
                  <div style={labelStyle({ lineHeight: 1.15 })}>To</div>
                  <div>{toValue ?? <span style={{ color: 'var(--color-muted)' }}>—</span>}</div>
                </div>
              </div>
            )}
            {(dateTimeColumn || bankColumn) && (
              <div style={{ display: 'grid', gridTemplateColumns: 'subgrid', gridColumn: '1 / -1' }}>
                {/* Explicit gridColumn on each (rather than relying on
                    subgrid auto-flow across all 4 tracks) is what lets this
                    row degrade gracefully on Triage/Ignored: tracks 1 and 3
                    simply have no item and collapse, leaving a plain
                    date-left/type-left two-up split with no From/To above
                    it to align against. */}
                {dateTimeColumn && smsTs !== undefined && (
                  <Popover content={formatFullDateTime(smsTs)} trigger="click">
                    <span style={{
                      gridColumn: '2', justifySelf: 'start', minWidth: 0, cursor: 'pointer',
                      textDecorationLine: 'underline', textDecorationStyle: 'dotted',
                      textUnderlineOffset: '3px',
                    }}>
                      {formatRelativeDate(smsTs)}
                    </span>
                  </Popover>
                )}
                {bankColumn && (
                  // minWidth: 0 + overflow: hidden so a long type name can't
                  // set a min-content floor on this track — the bank
                  // column's own render() (ReviewTable/HistoryTable/
                  // TriageTable/IgnoredTable, out of scope here) has no
                  // ellipsis of its own, it's a plain two-line flex column,
                  // so this only guarantees "doesn't push the track", not a
                  // guaranteed single-line ellipsis on the name itself.
                  <span style={{ gridColumn: '4', justifySelf: 'start', minWidth: 0, maxWidth: '100%', overflow: 'hidden' }}>
                    {cellValue(bankColumn, row, index)}
                  </span>
                )}
              </div>
            )}
            {labelColumns.map((c) => labelValueBlock(c, row, index))}
            {smsBodyColumn && smsBodyValueBlock(smsBodyColumn, row, index)}
            {(amountColumn || actionsColumn) && (
              // flexWrap: 'wrap' here (not on the desktop antd Table's Actions
              // column, which must stay nowrap per antd-table-actions-fixed-
              // right-nowrap skill) — when the Amount block's own content
              // (base amount + FX globe icon + currency-override icon) grows
              // wide enough that it and the untouched nowrap Actions button
              // group can't share one line within the card's ~354px content
              // width, the Actions block drops to its own line below instead
              // of forcing the card wider than the viewport. `marginLeft:
              // 'auto'` on the actions block (replacing `justify-content:
              // space-between` on the row) keeps it flush right whether it's
              // sharing the line with Amount or alone on a wrapped second
              // line — space-between has no "other item" to space against
              // once wrap puts Actions on its own line, so it would otherwise
              // collapse to the left edge there.
              <div style={{
                gridColumn: '1 / -1',
                display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px',
                paddingTop: '8px', borderTop: '1px solid var(--color-border)',
              }}>
                <div style={{ minWidth: 0 }}>
                  {amountColumn && (
                    // #306 — Error recolors the amount to danger (§01 "the
                    // one text value that must read as wrong"). This div is
                    // MobileCardList's own wrapper around the column's
                    // render() output, not the render() itself — the actual
                    // amount spans (ReviewTable.tsx) never set their own
                    // `color`, so they inherit this one. That's what makes
                    // this reachable at all without editing the column's
                    // render(): see inline-style-blocks-css-pseudo-state
                    // skill for the general trap this sidesteps.
                    <div style={{ fontSize: '0.95rem', fontWeight: 600, color: rowState === 'error' ? 'var(--color-danger)' : 'var(--color-text)' }}>
                      {cellValue(amountColumn, row, index)}
                    </div>
                  )}
                </div>
                {actionsColumn && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', justifyContent: 'flex-end', marginLeft: 'auto' }}>
                    {cellValue(actionsColumn, row, index)}
                  </div>
                )}
              </div>
            )}
          </div>
          {isSelectedRow && (
            // #306 — Selected (§01): "not a ninth state — a wash over
            // whatever state is showing" (CLAUDE.md). Unfiltered sibling of
            // the card above (see the comment on the outer wrapper), so it
            // stays fully legible even when Disabled's grayscale is active
            // on the card underneath it.
            <div aria-hidden="true" style={{
              position: 'absolute', inset: 0, borderRadius: '8px', pointerEvents: 'none',
              background: 'var(--color-card-selected-wash)',
              border: '1px solid var(--color-card-selected-border)',
            }} />
          )}
          </div>
        );
      })}
      {rows.length > TABLE_PAGE_SIZE && (
        <div style={{ display: 'flex', justifyContent: 'center', paddingTop: '4px' }}>
          <Pagination
            simple
            current={page}
            pageSize={TABLE_PAGE_SIZE}
            total={rows.length}
            onChange={setPage}
          />
        </div>
      )}
    </div>
  );
}
