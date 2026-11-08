// Pure "select all" tri-state logic for ReviewTable's mobile card view
// (HDD-TODO #30/#128/#143/#172). Extracted out of ReviewTable.tsx so it can
// be unit-tested without mounting an antd Table/MobileCardList — the
// component itself only ever calls these three functions with the row/id
// data it already has.

export interface Selectable {
  id: number;
}

/** The ids a "select all" gesture is allowed to touch: every row in `rows`
 *  (already narrowed to whatever's visible — HDD-TODO #143, a mobile chip
 *  filter shrinks this) whose own checkbox isn't disabled. */
export function computeSelectableIds<T extends Selectable>(
  rows: T[],
  isDisabled: (row: T) => boolean,
): number[] {
  return rows.filter((row) => !isDisabled(row)).map((row) => row.id);
}

export interface SelectionState {
  /** True once every selectable id is present in `selectedIds`. False for
   *  an empty selectable set — nothing to be "all" of. */
  allSelected: boolean;
  /** True for a non-empty, incomplete overlap — the checkbox's
   *  indeterminate dash. */
  someSelected: boolean;
}

export function computeSelectionState(selectedIds: number[], selectableIds: number[]): SelectionState {
  const selectableSet = new Set(selectableIds);
  const selectedSelectableCount = selectedIds.filter((id) => selectableSet.has(id)).length;
  const allSelected = selectableIds.length > 0 && selectedSelectableCount === selectableIds.length;
  const someSelected = selectedSelectableCount > 0 && !allSelected;
  return { allSelected, someSelected };
}

/** The next full `selectedRowKeys` array after a tap on the "Select all" /
 *  "Deselect all" control — clears to empty when every selectable id is
 *  already selected, otherwise selects exactly the current selectable set. */
export function toggleSelectAll(selectedIds: number[], selectableIds: number[]): number[] {
  const { allSelected } = computeSelectionState(selectedIds, selectableIds);
  return allSelected ? [] : selectableIds;
}
