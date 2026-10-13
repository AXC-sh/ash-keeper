import { useState, useEffect } from 'preact/hooks';

const STORAGE_KEY = 'ashkeeper-obfuscate-balance';
export const OBFUSCATE_EVENT = 'ashkeeper:obfuscate-change';

function readStored(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

// Mirrors useFontSize.ts's module-level-localStorage-plus-window-event
// pattern exactly (see that file's own top-of-file comment) rather than
// React Context — every mounted island (any of the 4 tables, SmsBodyModal,
// ApiCallModal, this toggle button itself) subscribes independently and
// picks up a toggle from any other island live, no page reload needed.
export function setBalanceObfuscation(next: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
  } catch {
    // localStorage unavailable (private browsing, etc.) — the in-memory
    // event still fires so same-session islands stay in sync even though
    // the choice won't persist across a reload.
  }
  window.dispatchEvent(new CustomEvent(OBFUSCATE_EVENT, { detail: { value: next } }));
}

export function useBalanceObfuscation(): boolean {
  // HDD-TODO #179 — see useRowSpacingPx's identical comment: every consumer
  // (BalanceObfuscationToggle, the 4 data tables, SmsBodyModal,
  // ApiCallModal, SearchPalette) only ever mounts via a client:only="preact"
  // island, so there's no SSR render for a fixed default to protect
  // against — a lazy initializer reads the real stored value on first
  // render instead of flashing unmasked-then-masked (or vice versa) for one
  // frame after mount.
  const [obfuscated, setObfuscated] = useState(readStored);

  useEffect(() => {
    function onChange(e: Event) {
      setObfuscated((e as CustomEvent<{ value: boolean }>).detail.value);
    }
    window.addEventListener(OBFUSCATE_EVENT, onChange);
    return () => window.removeEventListener(OBFUSCATE_EVENT, onChange);
  }, []);

  return obfuscated;
}
