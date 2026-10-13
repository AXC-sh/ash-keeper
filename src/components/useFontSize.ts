import { useState, useEffect } from 'preact/hooks';

function readStoredRootPx(): number {
  try {
    const v = localStorage.getItem('ashkeeper-font-size');
    return v ? parseInt(v, 10) : 18;
  } catch {
    return 18;
  }
}

// antd's theme tokens take a literal px number, not the app's
// --font-size-root CSS custom property, so the antd tables/buttons need
// their own live subscription to the slider — SettingsPopup's
// applyFontSize dispatches ashkeeper:font-size-change alongside setting
// the CSS var. Offset by -2 to preserve the existing default relationship
// (18px root -> antd's 16px token, antd's own base default is 14).
export function useFontSizePx(): number {
  // HDD-TODO #179 — see useRowSpacingPx's identical comment: every consumer
  // of this hook only ever mounts via a client:only="preact" island, so
  // there's no SSR render for a fixed default to protect against — reading
  // the real value synchronously via a lazy initializer avoids the
  // mount-then-correct antd dimension flash the old two-step version caused.
  const [px, setPx] = useState(() => readStoredRootPx() - 2);

  useEffect(() => {
    function onChange(e: Event) {
      const value = (e as CustomEvent<{ value: string }>).detail.value;
      setPx((parseInt(value, 10) || 18) - 2);
    }
    window.addEventListener('ashkeeper:font-size-change', onChange);
    return () => window.removeEventListener('ashkeeper:font-size-change', onChange);
  }, []);

  return px;
}
