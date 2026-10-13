// HDD-TODO #23 — per-table column-width state, backed by localStorage via
// column-resize.ts's load/save helpers. One hook, imported by all four
// tables with their own table key, rather than four copies of the same
// useState+useEffect wiring.
import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  loadColumnWidths,
  loadColumnWidthDefaults,
  saveColumnWidths,
  saveColumnWidthDefaults,
  widthsAfterResetToDefault,
} from '../lib/column-resize.js';

export interface ColumnWidths {
  widths: Record<string, number>;
  setWidth: (key: string, width: number) => void;
  /** Double-click-to-reset while the table is on `table-layout: auto` —
   *  drops the saved override so the column falls back to its own default
   *  `width` on the next render. */
  resetWidth: (key: string) => void;
  /** HDD-TODO #326 (owner's revision) — double-click-to-reset while the
   *  table is switched to `fixed`: restores ONE column to its
   *  switchover-measured width and leaves every other column's deliberate
   *  width alone, so #23's meaning of double-click holds in both layout
   *  modes. See widthsAfterResetToDefault for the two hazards the snapshot
   *  is what prevents, and for when this cascades into a full revert. */
  resetToDefaultWidth: (key: string) => void;
  /** HDD-TODO #326 — stores a measured width for every column at once (the
   *  `table-layout: auto` -> `fixed` switchover). Replaces the map rather
   *  than merging into it: the seed is a complete snapshot of what is
   *  currently on screen, so a leftover entry from a pre-#326 partial map
   *  must not survive it. The same snapshot is kept, separately and
   *  immutably, as the per-column reset target. */
  seedWidths: (widths: Record<string, number>) => void;
  /** HDD-TODO #326 — full revert: clears every width AND the defaults
   *  snapshot, which drops the table back to `table-layout: auto`
   *  (coverage is what selects `fixed` — see columnWidthsCoverAll). No
   *  longer wired directly to double-click (that is per-column now);
   *  reached when a per-column reset is the last one still differing from
   *  the snapshot, i.e. the user has undone every deliberate width. */
  resetAllWidths: () => void;
}

export function useColumnWidths(tableKey: string): ColumnWidths {
  // Lazy initializer — reads the real stored value synchronously on first
  // render (same reasoning as useRowSpacingPx: every table here only ever
  // mounts via a client:only island, so there's no SSR snapshot to match).
  const [widths, setWidths] = useState<Record<string, number>>(() => loadColumnWidths(tableKey));
  // HDD-TODO #326 — the switchover snapshot, in its own localStorage key
  // (see columnWidthDefaultsStorageKey for why it is not nested into the
  // widths value). Written exactly twice in a table's life: once when the
  // table switches, and once as `{}` on a full revert — never on a drag, so
  // it stays the immutable "what did this table look like before I started
  // resizing it" record that per-column reset restores from.
  const [defaults, setDefaults] = useState<Record<string, number>>(() => loadColumnWidthDefaults(tableKey));

  // HDD-TODO #327 (finding 2) — persisted from an effect, not inside the
  // setWidths updater above. The updater used to call saveColumnWidths()
  // directly, but setWidth is called from onPointerMove during a drag
  // (ColumnResize.tsx) — that's a synchronous, blocking localStorage write
  // (JSON.stringify + setItem) on roughly every pointermove, ~60/sec, during
  // the one gesture most sensitive to main-thread jank. An effect keyed on
  // `widths` instead fires once per committed render, and still covers the
  // keyboard-arrow path — both setWidth call sites (drag and arrow-key) only
  // ever go through this same state, so there's one persistence path, not
  // two to keep in sync.
  useEffect(() => {
    saveColumnWidths(tableKey, widths);
  }, [tableKey, widths]);

  // Same persist-from-an-effect rule as the widths above (#327 finding 2),
  // though this one only ever fires on a switchover or a full revert.
  useEffect(() => {
    saveColumnWidthDefaults(tableKey, defaults);
  }, [tableKey, defaults]);

  const setWidth = useCallback((key: string, width: number) => {
    setWidths((prev) => {
      if (prev[key] === width) return prev;
      return { ...prev, [key]: width };
    });
  }, []);

  const resetWidth = useCallback((key: string) => {
    setWidths((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const seedWidths = useCallback((seeded: Record<string, number>) => {
    setWidths(seeded);
    setDefaults(seeded);
  }, []);

  const resetAllWidths = useCallback(() => {
    setWidths((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    setDefaults((prev) => (Object.keys(prev).length === 0 ? prev : {}));
  }, []);

  // Computed from `widths`/`defaults` in the closure rather than inside a
  // setWidths updater: the full-revert case has to clear the defaults map
  // too, and an updater that also calls another setter is exactly the
  // impure-updater pattern #327's finding 2 removed from this file. Safe
  // from staleness because withColumnResize() runs in each table's render
  // body, so the handler reaching this is always the current render's.
  const resetToDefaultWidth = useCallback((key: string) => {
    const next = widthsAfterResetToDefault(widths, defaults, key);
    // No snapshot entry for this column (defaults key missing or partially
    // cleared — the two localStorage keys can diverge in principle). Fall
    // back to the pre-#326 behaviour: drop the entry, which lapses coverage
    // and returns the table to `auto` rather than leaving one column with
    // no explicit width under `fixed`.
    if (next === undefined) {
      resetWidth(key);
      return;
    }
    setWidths(next);
    if (Object.keys(next).length === 0) setDefaults({});
  }, [widths, defaults, resetWidth]);

  return { widths, setWidth, resetWidth, resetToDefaultWidth, seedWidths, resetAllWidths };
}
