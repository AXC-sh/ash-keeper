// HDD-TODO #23 — draggable column width handles for Review/History/Triage/
// Ignored. One shared pair (ResizableHeaderCell + withColumnResize),
// imported into all four tables rather than reimplemented per file.
//
// Mechanism: antd's <Table components={{ header: { cell: ... } }}> lets a
// custom component stand in for every `<th>` the Table renders; antd still
// computes each column's own onHeaderCell(column) props and merges them
// into what that custom component receives. withColumnResize() wraps each
// resizable column's (possibly already-present) onHeaderCell to also carry
// the resize wiring (current width, floor, default, and the
// setWidth/resetWidth callbacks) — ResizableHeaderCell reads those off its
// props, strips them before spreading the rest onto the real `<th>`, and
// renders a thin drag handle positioned at the column's right edge.
//
// No resize library — package.json has none installed (and this app runs
// Preact via preact/compat, so a React-only one would be the wrong fit
// anyway), and the brief here is small enough that pointerdown/move/up with
// setPointerCapture covers it without one.
import { useRef } from 'preact/hooks';
import type { ColumnsType, ColumnType } from 'antd/es/table';
import {
  columnWidthsCoverAll,
  injectedColumnWidthTotal,
  minColumnWidth,
  nextWidthFromDrag,
  nextWidthFromKey,
  resizeBaseWidth,
  seedColumnWidths,
  slackColumnKey,
  SELECTION_COLUMN_WIDTH_KEY,
} from '../lib/column-resize.js';

interface ResizeHeaderExtraProps {
  resizeKey?: string;
  resizeMinWidth?: number;
  resizeDefaultWidth?: number;
  onResizeWidth?: (width: number) => void;
  onResetWidth?: () => void;
  // The Actions column (all four tables) is `fixed: 'right'`, which antd
  // renders sticky via its own `.ant-table-cell-fix-right` class (position:
  // sticky, set in antd's injected CSS, not inline) — confirmed by reading
  // antd/es/table/style/fixed.js. Our absolutely-positioned handle just
  // needs ANY positioned ancestor (sticky counts), and inline styles always
  // beat a stylesheet class regardless of specificity (the exact
  // inline-style-blocks-css-pseudo-state gotcha, applied to `position`
  // instead of a color/background) — forcing `position: relative` inline
  // on every `<th>` unconditionally would silently break that column's
  // sticky-on-scroll behavior. Set from `column.fixed` in withColumnResize.
  //
  // HDD-TODO #327 (finding 5) — currently always `false` at the one call
  // site that sets it: `6264b92` made `isExcluded()` exclude `key ===
  // 'actions'` outright, and Actions is the only `fixed` column across all
  // four tables, so no resizable column ever reaches withColumnResize with
  // `col.fixed` truthy any more. Kept rather than deleted — the hazard this
  // guards (an inline `position: relative` silently beating antd's sticky
  // class) is real and was a genuine near-miss during #23 — so this stays
  // live for the day a `fixed` column is made resizable again, at which
  // point this prop starts actually mattering.
  resizeAlreadyPositioned?: boolean;
  // HDD-TODO #324 — the width this column is currently stored/requested
  // at (`useColumnWidths`'s `widths[key]`), undefined for a column the
  // user has never resized. Fed to `resizeBaseWidth()` so a gesture bases
  // its math on what was last requested rather than on `measuredWidth()`
  // alone, which a hug column under `table-layout: auto` can pin above
  // the requested value (see resizeBaseWidth's own comment).
  resizeCurrentWidth?: number;
  // HDD-TODO #326 — set only while the table is still on `table-layout:
  // auto`. Called once, at the start of the first resize gesture on this
  // table, with every header cell's measured width in DOM order (this
  // `<th>`'s own siblings, which includes the columns antd injects and the
  // ones excluded from resizing). withColumnResize turns that array into a
  // key -> width map; storing a width for EVERY column is what makes the
  // switch to `fixed` invisible. Undefined once the table has switched, so
  // the measurement happens exactly once per table.
  resizeSeedWidths?: (measuredDomOrder: number[]) => void;
}

// antd/rc-table types onHeaderCell's return as plain HTMLAttributes, with
// no slot for the extra resize props above — GetComponentProps<T>'s return
// type has no index signature, so a literal carrying them would fail an
// excess-property check if checked directly against that type. Nothing
// here ever constructs such a literal against that contextual type (see
// withColumnResize below — the merged object's type is inferred, not
// pinned to GetComponentProps' return type, until the final `as unknown as
// ColumnsType<T>` cast on the function's return value), so this is a
// deliberate, scoped bypass rather than a blanket `any`.
// `style` narrowed to the same preact.JSX.CSSProperties type used
// everywhere else in this codebase (KvpCard.tsx etc.) — the inherited
// HTMLAttributes union otherwise admits a plain CSS-text `string`, which
// isn't spreadable as an object (the `{ ...style, position: 'relative' }`
// merge below).
type HeaderCellProps = Omit<preact.JSX.HTMLAttributes<HTMLTableCellElement>, 'style'> & ResizeHeaderExtraProps & {
  style?: preact.JSX.CSSProperties;
};

/** `components.header.cell` override — swapped in for every `<th>` a
 *  resizable Table renders. Columns excluded from resize (checkbox — never
 *  part of the `columns` array in the first place; SMS body; any
 *  icon-only/title `''` column; the trailing layout spacer) never get
 *  `resizeKey` set by withColumnResize, so they fall straight through to a
 *  plain `<th>` with no handle. */
export function ResizableHeaderCell(props: HeaderCellProps) {
  const {
    resizeKey, resizeMinWidth, resizeDefaultWidth, onResizeWidth, onResetWidth,
    resizeAlreadyPositioned, resizeCurrentWidth, resizeSeedWidths,
    style, children, className, ...restProps
  } = props;
  const thRef = useRef<HTMLTableCellElement | null>(null);
  // Not reactive state — a drag only ever reads/writes this between its own
  // pointerdown and pointerup, never across a render, so a ref avoids a
  // throwaway re-render per pointermove.
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

  if (!resizeKey || !onResizeWidth) {
    return <th ref={thRef} style={style} className={className} {...restProps}>{children}</th>;
  }

  // Re-bound as its own const right at the narrowed point — TS doesn't
  // carry the `!onResizeWidth` early-return's narrowing into the nested
  // function declarations below (a closure could in principle run after
  // some later reassignment, so TS re-widens `onResizeWidth` itself back
  // to `(...) => void | undefined` inside them). `resize` is a fresh
  // binding whose type is fixed to the already-narrowed value right here.
  const resize = onResizeWidth;
  const minWidth = resizeMinWidth ?? 0;

  // The rendered `<th>`'s actual current width — not `column.width`, which
  // for a hug column (Amount/Status's `width: 1`) or a fill column
  // (From/To, unset) is a floor/absent value, never the real on-screen
  // size. Ticket's explicit requirement: a hug column needs a sensible
  // starting width "once the user grabs its handle", derived from measured
  // offsetWidth at drag start.
  function measuredWidth(): number {
    return thRef.current?.offsetWidth ?? resizeDefaultWidth ?? minWidth;
  }

  // The width a new gesture should start from — see resizeBaseWidth's own
  // comment. Not just measuredWidth(): once this column has been resized
  // at least once, the stored width wins even if the DOM re-rendered it
  // wider than requested.
  function baseWidth(): number {
    return resizeBaseWidth(resizeCurrentWidth, measuredWidth());
  }

  // HDD-TODO #326 — the switchover. Reads every `<th>` in this header row,
  // not just this one, so withColumnResize can store a width for every
  // column before the table flips to `table-layout: fixed`; a column left
  // without an explicit width under `fixed` would collapse (or, if it is
  // the slack column, silently take over the remainder) and the user would
  // see columns they never touched jump. `getBoundingClientRect().width`
  // rather than `offsetWidth` on purpose: the fractional widths sum to the
  // table's real width, so no rounding error has to be absorbed by the
  // slack column. No-op once `resizeSeedWidths` is undefined, which is how
  // withColumnResize gates it to the first gesture per table.
  //
  // `parentElement` is the `<tr>`: these tables have a single header row
  // (no ColumnGroup anywhere) and no `scroll.y`, so there is exactly one
  // header row and one table element — no second, measurement-only table
  // to pick the wrong `<th>` set from.
  function seedWidthsFromHeaderRow() {
    const row = thRef.current?.parentElement;
    if (!row || !resizeSeedWidths) return;
    resizeSeedWidths(Array.from(row.children).map((cell) => cell.getBoundingClientRect().width));
  }

  function onPointerDown(e: PointerEvent) {
    // Stops antd's own sort-on-header-click from firing when the drag
    // starts — the handle sits inside the same `<th>` as the sort trigger.
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    // Measured before the drag's own first width is applied, and before
    // `baseWidth()` below — which still reads the pre-seed props (the seed
    // only lands on the next render), so this column's own start width is
    // its current rendered width either way.
    seedWidthsFromHeaderRow();
    dragRef.current = { pointerId: e.pointerId, startX: e.clientX, startWidth: baseWidth() };
  }

  function onPointerMove(e: PointerEvent) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    resize(nextWidthFromDrag(drag.startWidth, e.clientX - drag.startX, minWidth));
  }

  function endDrag(e: PointerEvent) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const handle = e.currentTarget as HTMLElement;
    if (handle.hasPointerCapture?.(e.pointerId)) handle.releasePointerCapture(e.pointerId);
    dragRef.current = null;
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    // Same switchover as the pointer path — the keyboard-accessible resize
    // must not be the one route that leaves the table half-seeded.
    seedWidthsFromHeaderRow();
    resize(nextWidthFromKey(baseWidth(), e.key === 'ArrowRight' ? 'grow' : 'shrink', minWidth));
  }

  // Half 2 of #324: once a column carries a stored width, the cell must
  // actually be allowed to render at it under `table-layout: auto` — the
  // browser otherwise refuses to shrink a cell below its content's
  // natural width. Scoped to resizeCurrentWidth !== undefined (a column
  // the user has explicitly touched) only: an untouched hug column must
  // keep rendering at its full content width with no ellipsis, exactly
  // as before (#23's own onHeaderCell/onCell nowrap overrides stay
  // load-bearing for that case). #319 is the in-repo precedent for this
  // exact overflow/textOverflow/ellipsis combination.
  const shrinkStyle = resizeCurrentWidth !== undefined
    ? { overflow: 'hidden' as const, textOverflow: 'ellipsis' as const, maxWidth: resizeCurrentWidth }
    : undefined;
  const thStyle = {
    ...style,
    ...(resizeAlreadyPositioned ? {} : { position: 'relative' as const }),
    ...shrinkStyle,
  };
  // HDD-TODO #326 — `overflow: hidden` on the <th>/<td> box itself (above)
  // only constrains that box's own render; it does not stop
  // `table-layout: auto` from still sizing the COLUMN off an unbreakable
  // descendant one level deeper (full root-cause + per-column diagnosis
  // and why the CSS rule is scoped to the direct child only: global.css's
  // own comment on `.ak-col-resized`). Same gating as shrinkStyle: only a
  // column the user has actually resized gets the class, so an untouched
  // hug column keeps today's full-content-width rendering.
  const resizedClassName = resizeCurrentWidth !== undefined ? 'ak-col-resized' : undefined;
  const combinedClassName = [className, resizedClassName].filter(Boolean).join(' ') || undefined;

  return (
    <th ref={thRef} style={thStyle} className={combinedClassName} {...restProps}>
      {children}
      <span
        className="ak-col-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize column — drag, or use the arrow keys; double-click to reset"
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={onKeyDown}
        onDblClick={() => onResetWidth?.()}
      />
    </th>
  );
}

export interface ColumnResizeOptions {
  widths: Record<string, number>;
  cellPaddingPx: number;
  onResizeWidth: (key: string, width: number) => void;
  onResetWidth: (key: string) => void;
  /** Column keys to leave non-resizable beyond the automatic exclusions
   *  (icon-only `title: ''` columns, and the `'spacer'`/`'actions'` keys)
   *  — e.g. Triage/Ignored's real "SMS Body" column. */
  excludeKeys?: ReadonlySet<string>;
  /** HDD-TODO #326 — receives a width for EVERY column (measured, DOM
   *  order already mapped to keys) at the first resize gesture on this
   *  table. Omitting it keeps the table on `table-layout: auto` forever,
   *  which is what the unit tests do. */
  onSeedWidths?: (widths: Record<string, number>) => void;
  /** HDD-TODO #326 — double-click-to-reset, once the table has switched to
   *  `fixed`: restores this one column to its switchover-measured width.
   *  See the `onResetWidth` call site below, and the hook's
   *  `resetToDefaultWidth`. Omitting it keeps the pre-#326 per-column
   *  behaviour (drop the entry), which is what the unit tests assert for
   *  the `auto` path. */
  onResetToDefaultWidth?: (key: string) => void;
}

/** HDD-TODO #326 — everything the `<Table>` itself needs, alongside the
 *  mapped columns. Before the switchover these are exactly the values the
 *  tables hardcoded previously (`scroll={{ x: 'max-content' }}`, no
 *  `tableLayout`, antd's own selection-column width). */
export interface ColumnResizeResult<T> {
  columns: ColumnsType<T>;
  /** `scroll.x`. Stays `'max-content'` (which is what makes rc-table pick
   *  `table-layout: auto`) until the switchover; afterwards it must be the
   *  pixel total of the explicit widths, because `fixed` + `max-content`
   *  would leave the table's own width resolving off content again. */
  scrollX: 'max-content' | number;
  /** `tableLayout`. `undefined` lets rc-table keep choosing `auto`. */
  tableLayout: 'fixed' | undefined;
  /** `rowSelection.columnWidth` — the checkbox column is injected by antd,
   *  never present in `columns`, and has no default width, so under `fixed`
   *  it needs this or it becomes a second elastic column. `undefined`
   *  before the switchover and for the three tables with no rowSelection. */
  selectionColumnWidth: number | undefined;
}

// HDD-TODO #324 follow-up — a column of functional controls (Approve/
// Reject/⋮, "View SMS", etc.) has no shrink semantics: `text-overflow:
// ellipsis` (the #324 fix's half 2) does nothing to button elements, it
// just hard-clips them, and the plateau bug this ticket fixed was the
// only thing that had been keeping the Actions column from actually
// shrinking that far. All four tables (Review/History/Triage/Ignored)
// key it identically (`key: 'actions'`, `fixed: 'right'`), so this is one
// rule in the shared predicate, not four per-table `excludeKeys` entries
// — same reasoning #23's own Done entry already recorded for the
// `newArrival`/`spacer` exclusions.
//
// HDD-TODO #326 — renamed from `isExcluded` to make the distinction this
// predicate now has to carry explicit: it answers "may the user DRAG this
// column?", not "does this column get a width?". Under `table-layout:
// fixed` every column needs an explicit width or it collapses/stretches,
// including the checkbox, the flame icon column, the trailing spacer,
// Actions, and Triage/Ignored's SMS Body. Width assignment is handled
// separately in withColumnResize and deliberately does NOT consult this.
function isResizeExcluded<T>(column: ColumnType<T>, key: string, excludeKeys?: ReadonlySet<string>): boolean {
  return column.title === '' || key === 'spacer' || key === 'actions' || (excludeKeys?.has(key) ?? false);
}

/** Maps a table's `columns` array to one where every resizable column
 *  carries live width + a resize handle, and returns the `<Table>`-level
 *  props that go with it (`scroll.x`, `tableLayout`, the selection
 *  column's width). Checkbox is never in this array (antd injects it
 *  separately via `rowSelection`), so it's excluded from resizing for
 *  free; SMS body, icon-only, and Actions columns are excluded per the
 *  rules above — none of which stops them being ASSIGNED a width once the
 *  table has switched to `fixed` (see isResizeExcluded's comment). */
export function withColumnResize<T>(columns: ColumnsType<T>, opts: ColumnResizeOptions): ColumnResizeResult<T> {
  const minWidth = minColumnWidth(opts.cellPaddingPx);
  const columnKeys = columns.map((column) => (
    typeof (column as ColumnType<T>).key === 'string' ? (column as ColumnType<T>).key as string : undefined
  ));
  // HDD-TODO #326 — the switchover flag, derived rather than persisted:
  // the table is on `fixed` exactly while a stored width exists for every
  // keyed column. See columnWidthsCoverAll for why that is also the whole
  // migration story for pre-#326 partial maps, and why it self-heals.
  const fixedLayout = columnWidthsCoverAll(columnKeys, opts.widths);
  // Exactly one column stays elastic under `fixed` so leftover width has
  // somewhere to go — the fill role From/To / spacer / SMS Body already
  // play under `auto`. See slackColumnKey.
  const slackKey = fixedLayout
    ? slackColumnKey(columns.map((column, i) => ({ key: columnKeys[i], width: (column as ColumnType<T>).width })))
    : undefined;
  // The explicit widths' total, accumulated below so it uses the SAME
  // per-column rules the rendered widths do (notably: #327's floor clamp
  // applies to resizable columns only, so totalling the raw stored map
  // instead would over-report by the clamp delta on e.g. Review's 32px
  // flame column and push that error onto the slack column as a visible
  // jump). Seeded with the injected columns, which aren't in `columns`.
  let widthTotal = injectedColumnWidthTotal(opts.widths);

  const seedWidths = opts.onSeedWidths;
  const seedFromHeaderRow = !fixedLayout && seedWidths
    ? (measuredDomOrder: number[]) => seedWidths(seedColumnWidths(columnKeys, measuredDomOrder))
    : undefined;

  const mapped = columns.map((column, index) => {
    const col = column as ColumnType<T>;
    const key = columnKeys[index];
    const storedWidth = key !== undefined ? opts.widths[key] : undefined;
    const resizeExcluded = key === undefined || isResizeExcluded(col, key, opts.excludeKeys);

    // Width assignment, step 1 — the total. Runs for every column,
    // including the ones excluded from resizing, before any early return.
    if (fixedLayout && storedWidth !== undefined) {
      widthTotal += resizeExcluded ? storedWidth : Math.max(storedWidth, minWidth);
    }

    // Width assignment, step 2 — a column the user can't drag still needs
    // an explicit width under `fixed` (the flame column would collapse to
    // a sliver, Actions would stretch). Deliberately NOT clamped to the
    // resize floor: it is seeded from its own measured width, and raising
    // e.g. the 32px flame column to the 56px floor would be a visible jump
    // at switchover on a column the floor was never meant to govern.
    // `width: undefined` for the slack column, which takes the remainder.
    if (resizeExcluded) {
      if (!fixedLayout || storedWidth === undefined) return column;
      return { ...col, width: key === slackKey ? undefined : storedWidth };
    }

    // Type narrowing only: `resizeExcluded` is already true for a keyless
    // column, so this branch is unreachable at runtime.
    if (key === undefined) return column;

    const defaultWidth = typeof col.width === 'number' ? col.width : undefined;
    const prevOnHeaderCell = col.onHeaderCell;
    const prevOnCell = col.onCell;
    // HDD-TODO #327 (finding 3) — a persisted width is captured at whatever
    // the floor was *when it was saved*, but `minWidth` above is recomputed
    // fresh every render from the table's *current* `cellPaddingPx` (itself
    // live via useRowSpacingPx's event listener — see that hook's own
    // comment). Re-clamping here, not just inside an active drag/keyboard
    // gesture, is what makes a stored width react to a later row-spacing
    // change instead of staying pinned at a now-stale, too-small floor —
    // `minWidth` is never a stale closure value because withColumnResize()
    // itself is called fresh in each table's render body (not memoized), so
    // this re-runs on every render that changes cellPaddingPx.
    const currentWidth = storedWidth !== undefined ? Math.max(storedWidth, minWidth) : undefined;

    return {
      ...col,
      // HDD-TODO #326 — the slack column is the one resizable column that
      // must NOT carry an explicit width under `fixed`; it renders at
      // `scroll.x` minus every other column's width, which (since
      // `widthTotal` includes its own stored value) is exactly its stored
      // width, and absorbs any surplus when the viewport is wider. So
      // dragging it still works — it moves the table's total — while every
      // other column's stored width is honoured to the pixel.
      width: key === slackKey ? undefined : (currentWidth ?? col.width),
      onHeaderCell: (c: ColumnType<T>) => ({
        ...(prevOnHeaderCell ? prevOnHeaderCell(c) : {}),
        resizeKey: key,
        resizeMinWidth: minWidth,
        resizeDefaultWidth: defaultWidth,
        // Always `false` today — see resizeAlreadyPositioned's own comment
        // on ResizeHeaderExtraProps for why, and why this is kept anyway.
        resizeAlreadyPositioned: Boolean(col.fixed),
        resizeCurrentWidth: currentWidth,
        resizeSeedWidths: seedFromHeaderRow,
        onResizeWidth: (w: number) => opts.onResizeWidth(key, w),
        // HDD-TODO #326 — a column's "default" under `fixed` is NOT its own
        // declared `width` (a hug column declares `width: 1`, which renders
        // as a 1px sliver) and must not be "no width at all" (that would
        // make it a second elastic column, and would drop the whole table
        // back to `auto` because the switched flag is derived from full
        // coverage). The real default is the width measured at switchover,
        // which the hook keeps as a separate immutable snapshot — so
        // double-click stays a PER-COLUMN reset in both layout modes, and
        // resizing five columns then undoing one no longer loses the other
        // four. The full revert still happens, one level down, when that
        // reset is the last one differing from the snapshot (see
        // widthsAfterResetToDefault).
        onResetWidth: () => {
          if (fixedLayout && opts.onResetToDefaultWidth) opts.onResetToDefaultWidth(key);
          else opts.onResetWidth(key);
        },
      }),
      // Half 2 of #324 (see ResizableHeaderCell's shrinkStyle comment) —
      // the data `<td>` needs the same shrink-enabling style as the `<th>`,
      // or the body cell's own content keeps forcing the column wide even
      // once the header renders at the requested width (table-layout:
      // auto sizes a column off the widest cell in it, header or body).
      // Merges with the column's own onCell (every table here already
      // sets one for `whiteSpace: nowrap`) rather than replacing it, same
      // reasoning as the onHeaderCell merge above. No-op (prevOnCell's
      // own return, untouched) for a column never explicitly resized.
      onCell: (record: T, index?: number) => {
        const prev = prevOnCell ? prevOnCell(record, index) : {};
        if (currentWidth === undefined) return prev;
        const prevTyped = prev as { style?: preact.JSX.CSSProperties; className?: string };
        return {
          ...prev,
          // HDD-TODO #326 — see ResizableHeaderCell's matching comment;
          // same class, same gating, applied to the data <td> too since
          // table-layout: auto takes the max of a column's header AND body
          // cells when computing its intrinsic minimum.
          className: [prevTyped.className, 'ak-col-resized'].filter(Boolean).join(' '),
          style: {
            ...prevTyped.style,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            maxWidth: currentWidth,
          },
        };
      },
    };
  });
  return {
    columns: mapped as unknown as ColumnsType<T>,
    // `'max-content'` is the value that makes rc-table resolve
    // `table-layout: auto` (its own `mergedTableLayout`, confirmed in
    // source) — which is why it has to be replaced, not kept, once the
    // table switches. `minWidth: 100%` on rc-table's own scroll table
    // style means the table still fills a wider viewport; the surplus goes
    // to the slack column rather than inflating the resized ones.
    scrollX: fixedLayout ? widthTotal : 'max-content',
    tableLayout: fixedLayout ? 'fixed' : undefined,
    selectionColumnWidth: fixedLayout ? opts.widths[SELECTION_COLUMN_WIDTH_KEY] : undefined,
  };
}
