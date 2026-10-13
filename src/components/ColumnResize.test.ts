import { describe, it, expect } from 'vitest';
import { withColumnResize, type ColumnResizeOptions } from './ColumnResize.js';
import { widthsAfterResetToDefault } from '../lib/column-resize.js';

// HDD-TODO #326 — a column with no stored width, present in every fixture
// below that also passes a `widths` entry. Its only job is to keep that
// fixture's table on `table-layout: auto`: the auto -> fixed switchover is
// triggered by a stored width existing for EVERY column, so a one-column
// fixture with one stored width is a switched table, which is not what
// these pre-#326 cases were written to exercise. The switched path has its
// own describe block at the bottom of this file.
const UNTOUCHED = { title: 'Date / Time', key: 'dateTime', width: 100 };

// HDD-TODO #324 follow-up — the Actions column (fixed: 'right', a row of
// functional buttons) is a regression #324's own fix made reachable: it
// was never excluded from resize, and before #324 the plateau bug being
// fixed incidentally kept it from actually shrinking. Once both halves of
// #324 worked, dragging its handle down would hard-clip Approve/Reject/⋮
// — ellipsis does nothing to button elements. Fixed by excluding `key:
// 'actions'` in the shared `isExcluded()` predicate (one rule, not four
// per-table `excludeKeys` sets — same reasoning #23's own `newArrival`/
// `spacer` exclusions already used). `isExcluded` itself isn't exported;
// its effect is observed through `withColumnResize`'s return value
// instead — a plain data transform, no JSX rendering needed to test it.
describe('withColumnResize exclusions', () => {
  const baseOpts: ColumnResizeOptions = {
    widths: {},
    cellPaddingPx: 16,
    onResizeWidth: () => {},
    onResetWidth: () => {},
  };

  it('leaves an actions-shaped column untouched — identity, no resize wiring', () => {
    const actionsColumn = { title: 'Actions', key: 'actions', fixed: 'right' as const, width: 320 };
    // HDD-TODO #326 — a second, never-resized column keeps this fixture on
    // `table-layout: auto` (coverage of ALL columns is what switches a
    // table to `fixed`, where an excluded column DOES get an explicit
    // width — asserted in its own describe block below). Without it, a
    // one-column fixture with a stored width is by definition a fully
    // covered, i.e. switched, table.
    const amountColumn = { title: 'Amount', key: 'amount', width: 1 };
    const [mapped] = withColumnResize([actionsColumn, amountColumn], { ...baseOpts, widths: { actions: 200 } }).columns;
    // isResizeExcluded short-circuits to `return column` unchanged — same
    // object identity, not just equal shape, and in particular no
    // resizeKey/onHeaderCell/onCell wiring and no width override even
    // though a stored width is present in `widths`.
    expect(mapped).toBe(actionsColumn);
  });

  it('still resizes an ordinary data column with the same shape otherwise', () => {
    const amountColumn = { title: 'Amount', key: 'amount', width: 1 };
    const [mapped] = withColumnResize([amountColumn, UNTOUCHED], { ...baseOpts, widths: { amount: 100 } }).columns;
    expect(mapped).not.toBe(amountColumn);
    expect(mapped.width).toBe(100);
    expect(typeof (mapped as { onHeaderCell?: unknown }).onHeaderCell).toBe('function');
    expect(typeof (mapped as { onCell?: unknown }).onCell).toBe('function');
  });

  it('leaves the spacer and icon-only (title "") columns untouched too — pre-existing #23 rules', () => {
    const spacerColumn = { title: '', key: 'spacer' };
    const iconColumn = { title: '', key: 'newArrival', width: 32 };
    const [mappedSpacer, mappedIcon] = withColumnResize([spacerColumn, iconColumn], baseOpts).columns;
    expect(mappedSpacer).toBe(spacerColumn);
    expect(mappedIcon).toBe(iconColumn);
  });
});

// HDD-TODO #327 (finding 3) — a persisted width is never re-clamped to the
// CURRENT floor. Repro from the ticket: drag Status to the 56px floor at
// 16px row padding, then switch row spacing to a setting whose floor is
// larger (72px at 24px padding) — the stored 56 survived unclamped, leaving
// less than the module's own MIN_CONTENT_PX of real content room. Fixed by
// re-deriving `currentWidth` as `Math.max(storedWidth, minWidth)` inside
// withColumnResize itself (not only inside an active drag/keyboard
// gesture), so every render — including one triggered purely by a
// row-spacing change via useRowSpacingPx — re-clamps on read.
describe('withColumnResize re-clamps a persisted width to the current floor', () => {
  const baseOpts: ColumnResizeOptions = {
    widths: {},
    cellPaddingPx: 16,
    onResizeWidth: () => {},
    onResetWidth: () => {},
  };

  it('raises a stored width below the current floor at both the width and onCell/onHeaderCell sites', () => {
    // cellPaddingPx 24 -> minColumnWidth = 2*24+24 = 72. 56 was a valid
    // floor at 16px padding but is now stale.
    const statusColumn = { title: 'Status', key: 'status', width: 1 };
    const [mapped] = withColumnResize([statusColumn, UNTOUCHED], { ...baseOpts, cellPaddingPx: 24, widths: { status: 56 } }).columns;
    expect(mapped.width).toBe(72);

    const headerCell = mapped as unknown as {
      onHeaderCell: (c: unknown) => { resizeCurrentWidth?: number };
      onCell: (record: unknown) => { style?: { maxWidth?: number } };
    };
    expect(headerCell.onHeaderCell(statusColumn).resizeCurrentWidth).toBe(72);
    expect(headerCell.onCell({}).style?.maxWidth).toBe(72);
  });

  it('leaves a stored width that is already above the current floor untouched', () => {
    const amountColumn = { title: 'Amount', key: 'amount', width: 1 };
    const [mapped] = withColumnResize([amountColumn, UNTOUCHED], { ...baseOpts, cellPaddingPx: 16, widths: { amount: 150 } }).columns;
    expect(mapped.width).toBe(150);
  });
});

// HDD-TODO #326 — Status/Amount's rendered width plateaued well above the
// stored floor because table-layout:auto sizes a column off whichever
// descendant box owns the unbreakable content, and an ancestor <td>'s own
// `overflow: hidden` (#324 half 2) doesn't retroactively shrink that
// descendant. Fix is a CSS class (`.ak-col-resized`, global.css) that
// relaxes descendants' min-width/overflow — gated here at the onCell/
// onHeaderCell level, identically to shrinkStyle's own existing
// `resizeCurrentWidth !== undefined` gate, so an untouched column's cells
// never carry it.
describe('withColumnResize only applies ak-col-resized to an actually-resized column', () => {
  const baseOpts: ColumnResizeOptions = {
    widths: {},
    cellPaddingPx: 16,
    onResizeWidth: () => {},
    onResetWidth: () => {},
  };

  // The <th>'s own `ak-col-resized` class is applied inside
  // ResizableHeaderCell (a Preact component, not pure data) off this same
  // `resizeCurrentWidth` value — not independently rendered here, but the
  // onHeaderCell callback's output (what the component receives) is pure
  // data and asserted directly. The <td>'s className is itself plain data
  // (withColumnResize's onCell return), asserted end to end.
  it('adds the class to onCell, and feeds resizeCurrentWidth to the header cell, once a width is stored', () => {
    const statusColumn = { title: 'Status', key: 'status', width: 1 };
    const [mapped] = withColumnResize([statusColumn, UNTOUCHED], { ...baseOpts, widths: { status: 72 } }).columns;
    const col = mapped as unknown as {
      onHeaderCell: (c: unknown) => { resizeCurrentWidth?: number };
      onCell: (record: unknown) => { className?: string };
    };
    expect(col.onHeaderCell(statusColumn).resizeCurrentWidth).toBe(72);
    expect(col.onCell({}).className).toContain('ak-col-resized');
  });

  it('omits the class/undefined resizeCurrentWidth entirely for a column never resized', () => {
    const statusColumn = { title: 'Status', key: 'status', width: 1 };
    const [mapped] = withColumnResize([statusColumn], baseOpts).columns;
    const col = mapped as unknown as {
      onHeaderCell: (c: unknown) => { resizeCurrentWidth?: number };
      onCell: (record: unknown) => { className?: string };
    };
    expect(col.onHeaderCell(statusColumn).resizeCurrentWidth).toBeUndefined();
    expect(col.onCell({}).className).toBeUndefined();
  });

  it('preserves an existing onCell className (merged, not replaced) once resized', () => {
    const column = {
      title: 'Status', key: 'status', width: 1,
      onCell: () => ({ className: 'existing-class' }),
    };
    const [mapped] = withColumnResize([column, UNTOUCHED], { ...baseOpts, widths: { status: 72 } }).columns;
    const col = mapped as unknown as { onCell: (record: unknown) => { className?: string } };
    const className = col.onCell({}).className ?? '';
    expect(className).toContain('existing-class');
    expect(className).toContain('ak-col-resized');
  });
});

// HDD-TODO #326 — the auto -> fixed switchover itself. The measured plateau
// that reopened this ticket (stored floor 56/64/72 vs. rendered 106/112/118
// on Status) was not a missed selector: `scroll.x: 'max-content'` makes
// rc-table pick `table-layout: auto`, under which a column's `width` is a
// floor and an inline `max-width` on a table-cell box is inert. The hybrid
// keeps `auto` until the first resize gesture on a table, then switches
// THAT table to `fixed` with an explicit width for every column. These are
// the two things most likely to break silently: seeding all columns from
// one measurement pass, and a pre-#326 partial stored map.
describe('withColumnResize auto -> fixed switchover', () => {
  // Review's real column shape, which is the one that exercises every case
  // at once: an icon column (title ''), hug columns (`width: 1`), two fill
  // columns (no width), a fixed Actions column, and an antd-injected
  // selection column that isn't in the array at all.
  const reviewColumns = [
    { title: '', key: 'newArrival', width: 32 },
    { title: 'Date / Time', key: 'dateTime', width: 100 },
    { title: 'From', key: 'from' },
    { title: 'To', key: 'to' },
    { title: 'Amount', key: 'amount', width: 1 },
    { title: 'Status', key: 'status', width: 1 },
    { title: 'Actions', key: 'actions', fixed: 'right' as const, width: 320 },
  ];
  // What one measurement pass at switchover would store — fractional
  // widths straight from getBoundingClientRect, including the real
  // measured Status/Amount values from the failed gate.
  const seeded: Record<string, number> = {
    __injected0: 48, newArrival: 32, dateTime: 100, from: 180, to: 180,
    amount: 150.83, status: 118.44, actions: 320,
  };
  const baseOpts: ColumnResizeOptions = {
    widths: {},
    cellPaddingPx: 16,
    onResizeWidth: () => {},
    onResetWidth: () => {},
  };

  it('stays on auto with a pre-#326 partial stored map — the migration case', () => {
    // A map saved before this ticket only ever held columns the user had
    // actually dragged, and could never hold `actions`/`newArrival` (the
    // old isExcluded short-circuited before storing anything), so coverage
    // is unreachable for old data by construction and such a table keeps
    // today's behaviour: auto layout, stored width as a floor.
    const result = withColumnResize(reviewColumns, { ...baseOpts, widths: { status: 72 } });
    expect(result.tableLayout).toBeUndefined();
    expect(result.scrollX).toBe('max-content');
    expect(result.selectionColumnWidth).toBeUndefined();
    // Still untouched, including the excluded columns.
    expect(result.columns[0]).toBe(reviewColumns[0]);
    expect(result.columns[6]).toBe(reviewColumns[6]);
    expect(result.columns[5].width).toBe(72);
  });

  it('switches to fixed and assigns a width to every column once all are stored', () => {
    const result = withColumnResize(reviewColumns, { ...baseOpts, widths: seeded });
    expect(result.tableLayout).toBe('fixed');
    // Resize-exclusion is not width-exclusion: the icon column and Actions
    // get explicit widths too, or they would collapse/stretch under fixed.
    expect(result.columns[0].width).toBe(32);
    expect(result.columns[6].width).toBe(320);
    // ...and are NOT raised to the resize floor (56 at 16px padding) —
    // they are seeded from their own rendered width, and clamping them
    // would be a visible jump on a column the floor never governed.
    expect(result.columns[0].width).not.toBe(56);
    // Hug/fill columns take the measured width over their own declared
    // one: `width: 1` would render as 1px under fixed, and an unset width
    // would make a second column elastic.
    expect(result.columns[4].width).toBe(150.83);
    expect(result.columns[5].width).toBe(118.44);
    expect(result.columns[2].width).toBe(180);
    // The last width-less column stays elastic so surplus width has
    // somewhere to go — exactly its fill role under auto.
    expect(result.columns[3].width).toBeUndefined();
    // scroll.x must be the pixel total (INCLUDING the elastic column's own
    // seeded width and the injected checkbox), or the table's own width
    // resolves off content again and nothing is honoured.
    expect(result.scrollX).toBeCloseTo(1129.27, 2);
    expect(result.selectionColumnWidth).toBe(48);
  });

  it('keeps #327 floor re-clamping, in the applied width AND in the scroll.x total', () => {
    // Status dragged to the 16px-spacing floor, then row spacing raised to
    // 24px (floor 72). The clamp has to reach both the column and the
    // total, or the 16px difference silently lands on the elastic column.
    const widths = { ...seeded, status: 56 };
    const atSixteen = withColumnResize(reviewColumns, { ...baseOpts, cellPaddingPx: 16, widths });
    const atTwentyFour = withColumnResize(reviewColumns, { ...baseOpts, cellPaddingPx: 24, widths });
    expect(atSixteen.columns[5].width).toBe(56);
    expect(atTwentyFour.columns[5].width).toBe(72);
    expect((atTwentyFour.scrollX as number) - (atSixteen.scrollX as number)).toBeCloseTo(16, 2);
  });

  it('offers the seed callback only while on auto, and maps DOM order to keys', () => {
    let seedResult: Record<string, number> | undefined;
    const onAuto = withColumnResize(reviewColumns, {
      ...baseOpts,
      onSeedWidths: (w) => { seedResult = w; },
    });
    const headerProps = (onAuto.columns[5] as unknown as {
      onHeaderCell: (c: unknown) => { resizeSeedWidths?: (m: number[]) => void };
    }).onHeaderCell({});
    expect(typeof headerProps.resizeSeedWidths).toBe('function');
    // One extra leading cell (the injected checkbox `<th>`) — the mapping
    // has to absorb that offset rather than shifting every column by one.
    headerProps.resizeSeedWidths?.([48, 32, 100, 180, 180, 150.83, 118.44, 320]);
    expect(seedResult).toEqual(seeded);

    // Already switched: no second measurement pass, so a later drag can't
    // overwrite the seed with post-switch widths.
    const onFixed = withColumnResize(reviewColumns, {
      ...baseOpts, widths: seeded, onSeedWidths: () => {},
    });
    const fixedHeaderProps = (onFixed.columns[5] as unknown as {
      onHeaderCell: (c: unknown) => { resizeSeedWidths?: (m: number[]) => void };
    }).onHeaderCell({});
    expect(fixedHeaderProps.resizeSeedWidths).toBeUndefined();
  });

  it('routes double-click to a per-column reset in BOTH layout modes', () => {
    // HDD-TODO #326, owner's revision. The earlier version of this made a
    // switched table revert wholesale, which meant double-click did two
    // different things depending on whether the table had been resized
    // yet — and lost four deliberate widths when the user wanted to undo
    // the fifth. It now always resets one column; only the TARGET differs
    // (the column's own declared width on `auto`, its switchover-measured
    // width on `fixed`).
    const resetKeys: string[] = [];
    const resetToDefaultKeys: string[] = [];
    const opts = {
      ...baseOpts,
      onResetWidth: (key: string) => { resetKeys.push(key); },
      onResetToDefaultWidth: (key: string) => { resetToDefaultKeys.push(key); },
    };
    const onAuto = withColumnResize(reviewColumns, { ...opts, widths: { status: 72 } });
    (onAuto.columns[5] as unknown as {
      onHeaderCell: (c: unknown) => { onResetWidth: () => void };
    }).onHeaderCell({}).onResetWidth();
    expect(resetKeys).toEqual(['status']);
    expect(resetToDefaultKeys).toEqual([]);

    const onFixed = withColumnResize(reviewColumns, { ...opts, widths: seeded });
    (onFixed.columns[5] as unknown as {
      onHeaderCell: (c: unknown) => { onResetWidth: () => void };
    }).onHeaderCell({}).onResetWidth();
    expect(resetToDefaultKeys).toEqual(['status']);
    // Not a whole-table revert: no other column's reset was triggered.
    expect(resetKeys).toEqual(['status']);
  });

  it('restores a hug column to its measured width, not width: 1, and keeps the table on fixed', () => {
    // The two hazards the snapshot exists to prevent, asserted end to end:
    // Status dragged to its floor, then double-clicked, with Amount
    // deliberately resized and expected to survive.
    const dragged = { ...seeded, status: 56, amount: 80 };
    const next = widthsAfterResetToDefault(dragged, seeded, 'status');
    expect(next).toBeDefined();
    const result = withColumnResize(reviewColumns, { ...baseOpts, widths: next as Record<string, number> });
    // Hazard 1: restored to the measured 118.44, never to the column's own
    // declared `width: 1` (which renders as a 1px sliver under fixed).
    expect(result.columns[5].width).toBe(118.44);
    expect(result.columns[5].width).not.toBe(1);
    // Hazard 2: the key is reassigned, not deleted — so coverage holds,
    // the table stays on fixed, and the reset column does NOT become a
    // second elastic column.
    expect(result.tableLayout).toBe('fixed');
    expect(result.columns[5].width).not.toBeUndefined();
    // The one designated elastic column is still the only one.
    expect(result.columns[3].width).toBeUndefined();
    expect(result.columns.filter((c) => c.width === undefined)).toHaveLength(1);
    // Amount's deliberate width survives — the whole point of the revision.
    expect(result.columns[4].width).toBe(80);
  });
});
