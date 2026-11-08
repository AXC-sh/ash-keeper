// HDD-TODO #23 — draggable column width handles (Review/History/Triage/
// Ignored). Pure width-math + persistence helpers, extracted the same way
// selection.ts was for #172: no antd/DOM/JSX here, so this is unit-testable
// without mounting a Table. The component layer (ResizableHeaderCell /
// withColumnResize in ColumnResize.tsx, useColumnWidths.ts) calls into this
// file rather than re-deriving any of this math per table.

// A column must never shrink below its own padding plus a sliver of real
// content — CLAUDE.md's "16px padding on all four sides, 16px between
// adjacent columns" is already guaranteed by antd-theme.ts's
// cellPaddingInline token (the cell's own CSS padding, unaffected by
// `width`), so this is specifically about leaving room for the padding to
// not visually collide with itself (left padding + right padding with zero
// content between them reads as a bare sliver, not a usable column). 24px
// is a deliberate minimum content allowance — enough for a short label or a
// single icon, not tuned further than that.
const MIN_CONTENT_PX = 24;

/** Narrowest a column is ever allowed to become, given the table's current
 *  cell padding (user-adjustable via the row-spacing setting, 16-24px). */
export function minColumnWidth(cellPaddingPx: number): number {
  return cellPaddingPx * 2 + MIN_CONTENT_PX;
}

/** Clamps to the floor and rounds to a whole pixel — fractional widths from
 *  pointer deltas don't render any more precisely and just add noise to
 *  what gets persisted. */
export function clampColumnWidth(width: number, minWidth: number): number {
  if (!Number.isFinite(width)) return Math.round(minWidth);
  return Math.max(Math.round(width), Math.round(minWidth));
}

/** Pointer-drag delta applied to the width measured at drag start (the
 *  rendered `<th>`'s actual offsetWidth, not the column's possibly-stale
 *  `width: 1` hug-floor value — see ResizableHeaderCell). */
export function nextWidthFromDrag(startWidth: number, deltaX: number, minWidth: number): number {
  return clampColumnWidth(startWidth + deltaX, minWidth);
}

// Arrow-key step for the keyboard-accessible resize path. A flat px value,
// not a percentage — a percentage step would make dense/narrow columns
// (Status, Amount) resize at a different felt rate than wide ones (From/To),
// with no accessibility benefit either way.
const KEYBOARD_STEP_PX = 8;

export function nextWidthFromKey(currentWidth: number, direction: 'grow' | 'shrink', minWidth: number): number {
  const delta = direction === 'grow' ? KEYBOARD_STEP_PX : -KEYBOARD_STEP_PX;
  return clampColumnWidth(currentWidth + delta, minWidth);
}

/** HDD-TODO #194 — which width a resize gesture should start its math from.
 *  A hug column (Amount/Status, `width: 1`) under the table's deliberately-
 *  kept `table-layout: auto` (see ColumnResize.tsx) refuses to *render*
 *  narrower than its content needs, so the rendered `<th>`/`<td>`
 *  `offsetWidth` can sit above the width that was actually last requested.
 *  Basing the next gesture on that pinned rendered value recomputes the
 *  same clamp every time and never progresses. Basing it on the
 *  stored/requested width instead (when the column has already been
 *  resized at least once) lets each gesture advance regardless of what
 *  the DOM chose to render, until the stored value itself reaches the
 *  floor. Falls back to the measured width only for a column the user has
 *  never touched, where there is no stored value yet. */
export function resizeBaseWidth(storedWidth: number | undefined, measuredWidth: number): number {
  return storedWidth ?? measuredWidth;
}

/** Per-table localStorage key — Review/History/Triage/Ignored each
 *  remember their own column widths independently (ticket's explicit
 *  decision; no server-side/settings-table sync). */
export function columnWidthStorageKey(tableKey: string): string {
  return `ashkeeper-column-widths-${tableKey}`;
}

/** HDD-TODO #196 — the switchover snapshot: every column's width as
 *  measured at the moment the table switched to `table-layout: fixed`.
 *  Deliberately a SECOND key rather than a nested `{ widths, defaults }`
 *  object under the existing one: the existing key's parse path is what
 *  guarantees a pre-#196 partial map (`{"status":72}`) still reads as an
 *  ordinary width map and therefore as un-switched, and the cheapest way to
 *  keep that guarantee is to not touch that path at all. A nested shape
 *  would also rewrite every user's stored value on first save for no gain,
 *  and the two maps have genuinely different lifetimes — widths change on
 *  every pointermove, defaults are written once per switchover. The
 *  out-of-sync case (defaults missing, widths present — blocked/partially
 *  cleared storage) degrades safely: see useColumnWidths' resetToDefaultWidth. */
export function columnWidthDefaultsStorageKey(tableKey: string): string {
  return `ashkeeper-column-width-defaults-${tableKey}`;
}

/** Wrapped in try/catch per call site's own requirement — a blocked or
 *  cleared localStorage must degrade to "no saved widths", never throw and
 *  break the table's render. */
function loadWidthMap(storageKey: string): Record<string, number> {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveWidthMap(storageKey: string, widths: Record<string, number>): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(widths));
  } catch {
    // Blocked/cleared store (private browsing, quota, disabled storage) —
    // the resize still works for the rest of this session, it just won't
    // survive a reload. Never let this throw into the render path.
  }
}

export function loadColumnWidths(tableKey: string): Record<string, number> {
  return loadWidthMap(columnWidthStorageKey(tableKey));
}

export function saveColumnWidths(tableKey: string, widths: Record<string, number>): void {
  saveWidthMap(columnWidthStorageKey(tableKey), widths);
}

/** Same validation and same never-throw contract as the live widths — the
 *  defaults snapshot has to survive a reload or double-click-to-reset has
 *  nothing to restore to. */
export function loadColumnWidthDefaults(tableKey: string): Record<string, number> {
  return loadWidthMap(columnWidthDefaultsStorageKey(tableKey));
}

export function saveColumnWidthDefaults(tableKey: string, defaults: Record<string, number>): void {
  saveWidthMap(columnWidthDefaultsStorageKey(tableKey), defaults);
}

// ===========================================================================
// HDD-TODO #196 — the auto -> fixed switchover ("hybrid", owner's choice (c))
// ===========================================================================
// Why any of this exists: all four tables pass `scroll.x`, and rc-table
// resolves `scroll.x === 'max-content'` to `table-layout: auto` (confirmed
// in @rc-component/table/lib/Table.js's `mergedTableLayout`). Under `auto`
// with no width scarcity the browser lays every column out at its cells'
// max-content width, so a column's `width` is a *floor* only and an inline
// `max-width` is never enforced (`max-width` doesn't even apply to a
// display: table-cell box). That is why #194's and 9e5a939's overflow/
// min-width work could narrow a column's *preferred* width but never make
// the stored floor reachable — measured 118.44px rendered against a 72px
// stored floor. Ruled out by measurement, not theory.
//
// `table-layout: fixed` does honour explicit widths, but #23 rejected it
// outright because it inverts the hug (`width: 1`) and fill (width unset)
// idioms these tables are built on. The hybrid keeps `auto` until the user
// first drags/arrow-keys a handle on a given table; at that moment every
// column's *rendered* width is measured and stored, and from then on that
// table renders `table-layout: fixed` with those explicit widths plus a
// `scroll.x` equal to their total. Seeding every column (not just the
// dragged one) is what makes the switchover invisible: each column is told
// to be exactly the width it already was.
//
// ponytail: a switched table's widths are frozen at the values measured at
// switchover — `fixed` ignores content by definition, so a later font-size
// change, a longer account name, or a sort/page change no longer re-sizes
// columns the way `auto` did. The escape hatch is the same double-click
// that resets, which reverts the whole table to `auto` and re-measures on
// the next drag; re-seeding automatically on a font-size change would mean
// dropping to `auto`, waiting a frame to measure, then switching back, and
// that's only worth building if it's actually reported as a problem. Row
// spacing specifically is already handled, via #197's live floor re-clamp.

/** Width-map key for a column antd injects itself rather than taking from
 *  the `columns` array — index 0 is the `rowSelection` checkbox column
 *  (Review is the only table with one today). These are measured and
 *  totalled like any other column because under `fixed` they too need an
 *  explicit width (`rowSelection.columnWidth`), or they collapse. */
export function injectedColumnWidthKey(index: number): string {
  return `__injected${index}`;
}

export const SELECTION_COLUMN_WIDTH_KEY = injectedColumnWidthKey(0);

/** Sum of the injected columns' stored widths — the part of the table's
 *  total width that doesn't come from the `columns` array. */
export function injectedColumnWidthTotal(widths: Record<string, number>): number {
  let total = 0;
  for (const [key, value] of Object.entries(widths)) {
    if (key.startsWith('__injected') && Number.isFinite(value)) total += value;
  }
  return total;
}

/** Maps a header row's measured `<th>` widths (DOM order) onto column keys.
 *  antd renders its injected columns (selection/expand) first, so the
 *  leading `cells.length - columnKeys.length` measurements belong to those
 *  and the rest line up 1:1 with the `columns` array. Widths are kept
 *  fractional on purpose: rounding each one would move the per-column
 *  rounding error onto the slack column (it absorbs the difference between
 *  the table's width and the explicit columns' total), which is exactly
 *  the "nothing else moves" guarantee the switchover has to keep. */
export function seedColumnWidths(
  columnKeys: ReadonlyArray<string | undefined>,
  measuredDomOrder: readonly number[],
): Record<string, number> {
  const offset = measuredDomOrder.length - columnKeys.length;
  if (offset < 0) return {};
  const out: Record<string, number> = {};
  for (let i = 0; i < offset; i += 1) {
    const width = measuredDomOrder[i];
    if (Number.isFinite(width) && width > 0) out[injectedColumnWidthKey(i)] = width;
  }
  for (let i = 0; i < columnKeys.length; i += 1) {
    const key = columnKeys[i];
    const width = measuredDomOrder[offset + i];
    if (key && Number.isFinite(width) && width > 0) out[key] = width;
  }
  return out;
}

/** Whether a stored width map covers *every* keyed column — the switchover
 *  flag itself, deliberately derived rather than persisted separately.
 *
 *  This doubles as the migration story for maps saved before #196: those
 *  only ever held columns the user had actually dragged, and the
 *  resize-excluded columns (`actions` in all four tables, `newArrival` in
 *  Review, `spacer`, `smsBodyPreview`) could never get an entry because the
 *  old `isExcluded()` short-circuited before any width was stored. So a
 *  pre-#196 map can never satisfy this predicate, and such a table keeps
 *  rendering `auto` with its stored widths as floors — byte-identical
 *  behaviour to today, with no stored-data rewrite. It also self-heals: if
 *  a column is added to a table later (or a conditional column like
 *  From/To appears), coverage lapses and the table falls back to `auto`
 *  until the next resize re-seeds it, instead of leaving the new column as
 *  a second, unmanaged auto column under `fixed`. */
export function columnWidthsCoverAll(
  columnKeys: ReadonlyArray<string | undefined>,
  widths: Record<string, number>,
): boolean {
  if (columnKeys.length === 0) return false;
  return columnKeys.every((key) => key !== undefined && widths[key] !== undefined);
}

/** Which column absorbs leftover horizontal space under `fixed`.
 *
 *  `fixed` gives every column with an explicit width exactly that width and
 *  divides whatever is left among the columns that have none — which is the
 *  fill role From/To (and the trailing `spacer`, and Triage/Ignored's SMS
 *  Body) already play under `auto`. Picking the LAST width-less column (not
 *  all of them) is deliberate: `fixed` splits the remainder *equally*
 *  between several auto columns, which would visibly jump two differently-
 *  sized fill columns to the same width at switchover. The others get their
 *  measured width like everyone else; only one stays elastic.
 *
 *  Returns undefined if every column declares a width — then the table has
 *  no elastic column and the browser distributes any surplus over all of
 *  them proportionally, which is the pre-#196 `auto` outcome anyway. */
export function slackColumnKey(
  columns: ReadonlyArray<{ key?: string; width?: unknown }>,
): string | undefined {
  for (let i = columns.length - 1; i >= 0; i -= 1) {
    const column = columns[i];
    if (column.key !== undefined && column.width === undefined) return column.key;
  }
  return undefined;
}

function widthMapsEqual(a: Record<string, number>, b: Record<string, number>): boolean {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((key) => a[key] === b[key]);
}

/** HDD-TODO #196 (owner's revision) — double-click-to-reset on a switched
 *  table: restore ONE column to its switchover-measured width and leave
 *  every other column's deliberate width alone. #23's meaning of
 *  double-click then holds in both layout modes, instead of meaning
 *  "reset the whole table" in one of them — the case that actually hurt
 *  being: resize five columns, want to undo one, lose all five.
 *
 *  The two hazards this is built around, both of which the snapshot is
 *  what prevents:
 *  - The restored value is the measured width, never the column's own
 *    declared `width`. A hug column declares `width: 1`, which under
 *    `fixed` renders as a 1px sliver.
 *  - The key is reassigned, never deleted. Deleting it would leave the
 *    column with no explicit width, i.e. a SECOND elastic column silently
 *    splitting the remainder with the designated one (and, because the
 *    switched flag is derived from full coverage, would also drop the whole
 *    table back to `auto` on an unrelated column's reset).
 *
 *  Returns `{}` — i.e. "clear everything" — when this reset was the last
 *  one still differing from the snapshot. At that point the user has undone
 *  every deliberate width, so coverage is dropped deliberately and the
 *  table returns to `table-layout: auto`, which re-measures naturally on
 *  the next drag rather than staying frozen at a stale snapshot forever.
 *  That is also what keeps the full-revert path reachable from the UI now
 *  that double-click no longer triggers it directly.
 *
 *  Returns `undefined` when the snapshot has no entry for that column
 *  (defaults map missing or partially cleared — the two localStorage keys
 *  can in principle diverge); the caller falls back to the pre-#196
 *  per-column behaviour of dropping the entry. */
export function widthsAfterResetToDefault(
  widths: Record<string, number>,
  defaults: Record<string, number>,
  key: string,
): Record<string, number> | undefined {
  const target = defaults[key];
  if (target === undefined) return undefined;
  const next = { ...widths, [key]: target };
  return widthMapsEqual(next, defaults) ? {} : next;
}
