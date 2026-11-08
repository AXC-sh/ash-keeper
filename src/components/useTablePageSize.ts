import { useState } from 'preact/hooks';
import { TABLE_PAGE_SIZE } from './antd-theme.js';

// HDD-TODO #211 — rows-per-page, remembered per browser. ONE key shared by
// Review and History (owner's call), so a size picked on either table is
// what the other opens with. Read on that table's next load; no live
// cross-tab sync. Both islands are client:only, so reading localStorage in
// the initial state cannot cause a hydration mismatch.
const KEY = 'ak.tablePageSize';
export const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

export function readTablePageSize(): number {
  try {
    const n = Number(localStorage.getItem(KEY));
    return PAGE_SIZE_OPTIONS.includes(n) ? n : TABLE_PAGE_SIZE;
  } catch {
    return TABLE_PAGE_SIZE;
  }
}

export function useTablePageSize(): [number, (n: number) => void] {
  const [size, setSize] = useState(readTablePageSize);
  return [
    size,
    (n) => {
      setSize(n);
      try { localStorage.setItem(KEY, String(n)); } catch { /* private mode / quota: keep in-memory only */ }
    },
  ];
}
