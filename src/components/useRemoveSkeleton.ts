import { useEffect } from 'preact/hooks';

// Removes the static #table-skeleton placeholder (TableSkeleton.astro) once
// a client:only table island has mounted and is about to render its real
// content — the skeleton is a plain sibling element with no framework tie
// to the island's lifecycle, so nothing else would ever hide it.
export function useRemoveSkeleton(): void {
  useEffect(() => {
    document.getElementById('table-skeleton')?.remove();
  }, []);
}
