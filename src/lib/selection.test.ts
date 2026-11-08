import { describe, it, expect } from 'vitest';
import { computeSelectableIds, computeSelectionState, toggleSelectAll } from './selection.js';

interface Row {
  id: number;
  disabled: boolean;
}

function row(id: number, disabled = false): Row {
  return { id, disabled };
}

const isDisabled = (r: Row) => r.disabled;

// HDD-TODO #172 — "Select all" reportedly only selected the first card on
// mobile. These pin down the actual reducer (computeSelectableIds /
// computeSelectionState / toggleSelectAll) that ReviewTable.tsx now calls
// instead of computing this inline, so a regression here fails a test
// instead of only showing up by tapping the app.
describe('toggleSelectAll', () => {
  it('selects all N selectable rows from an empty selection (N>1)', () => {
    const rows = [row(1), row(2), row(3), row(4)];
    const selectableIds = computeSelectableIds(rows, isDisabled);
    const next = toggleSelectAll([], selectableIds);
    expect(next).toEqual([1, 2, 3, 4]);
  });

  it('deselects all back to empty when every selectable row is already selected', () => {
    const rows = [row(1), row(2), row(3)];
    const selectableIds = computeSelectableIds(rows, isDisabled);
    const next = toggleSelectAll([1, 2, 3], selectableIds);
    expect(next).toEqual([]);
  });

  it('excludes disabled rows from both the selectable set and "select all"', () => {
    const rows = [row(1), row(2, true), row(3), row(4, true)];
    const selectableIds = computeSelectableIds(rows, isDisabled);
    expect(selectableIds).toEqual([1, 3]);
    expect(toggleSelectAll([], selectableIds)).toEqual([1, 3]);
  });

  // HDD-TODO #143 — a mobile chip filter narrows the row set "select all"
  // is computed from *before* it reaches these helpers (ReviewTable passes
  // `visiblePending`, not the full `pending` array); this pins the
  // downstream half of that rule, that a smaller/filtered `rows` list
  // really does shrink "select all" to just the filtered rows.
  it('narrows "select all" to a filtered subset of rows', () => {
    const allRows = [row(1), row(2), row(3), row(4), row(5)];
    const filteredRows = allRows.filter((r) => r.id % 2 === 1); // simulates a chip filter
    const selectableIds = computeSelectableIds(filteredRows, isDisabled);
    expect(selectableIds).toEqual([1, 3, 5]);
    expect(toggleSelectAll([], selectableIds)).toEqual([1, 3, 5]);
  });

  it('selecting all is a no-op on ids the current view can no longer see', () => {
    // Previously selected id 99 belonged to a row that's since left the
    // visible/selectable set (filtered out, approved, etc.) — "select all"
    // should not resurrect it, only add the currently selectable ids.
    const rows = [row(1), row(2)];
    const selectableIds = computeSelectableIds(rows, isDisabled);
    expect(toggleSelectAll([99], selectableIds)).toEqual([1, 2]);
  });
});

describe('computeSelectionState (tri-state)', () => {
  const rows = [row(1), row(2), row(3), row(4)];
  const selectableIds = computeSelectableIds(rows, isDisabled);

  it('is neither all nor some at 0 selected', () => {
    expect(computeSelectionState([], selectableIds)).toEqual({ allSelected: false, someSelected: false });
  });

  it('is "some" (indeterminate) at 1 selected', () => {
    expect(computeSelectionState([1], selectableIds)).toEqual({ allSelected: false, someSelected: true });
  });

  it('is "some" (indeterminate) at N-1 selected', () => {
    expect(computeSelectionState([1, 2, 3], selectableIds)).toEqual({ allSelected: false, someSelected: true });
  });

  it('is "all" at N selected', () => {
    expect(computeSelectionState([1, 2, 3, 4], selectableIds)).toEqual({ allSelected: true, someSelected: false });
  });

  it('is never "all" when there are zero selectable rows', () => {
    expect(computeSelectionState([], [])).toEqual({ allSelected: false, someSelected: false });
  });
});
