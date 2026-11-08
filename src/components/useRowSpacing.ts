import { useState, useEffect } from 'preact/hooks';

function readStoredSpacingPx(): number {
  try {
    const v = localStorage.getItem('ashkeeper-row-spacing');
    return v ? parseInt(v, 10) : 20;
  } catch {
    return 20;
  }
}

// antd's theme tokens take a literal px number, not the app's --row-padding
// CSS custom property, so the antd tables need their own live subscription
// to the Compact/Normal/Comfortable setting — SettingsPopup's applySpacing
// dispatches ashkeeper:row-spacing-change alongside setting the CSS var.
export function useRowSpacingPx(): number {
  // HDD-TODO #119 — every consumer of this hook (Review/History/Triage/
  // Ignored/BulkImportPane, and FireflyAccountSelect/SearchPalette/
  // SettingsPopup nested inside them) only ever mounts via a
  // client:only="preact" island (see AppLayout.astro/review.astro etc.) —
  // there's no SSR render to mismatch against, so the "start at a fixed
  // default, correct in an effect one tick later" pattern this used to
  // follow bought nothing but a visible antd-dimension recalculation on
  // every page load (the exact "styles applied in real time" complaint).
  // Lazy useState initializer reads the real stored value synchronously on
  // first render instead — still falls back to 16px (also satisfies the
  // hard minimum from CLAUDE.md) if localStorage is empty/unavailable.
  const [px, setPx] = useState(readStoredSpacingPx);

  useEffect(() => {
    function onChange(e: Event) {
      const value = (e as CustomEvent<{ value: string }>).detail.value;
      setPx(parseInt(value, 10) || 16);
    }
    window.addEventListener('ashkeeper:row-spacing-change', onChange);
    return () => window.removeEventListener('ashkeeper:row-spacing-change', onChange);
  }, []);

  return px;
}
