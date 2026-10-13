import { useState, useEffect } from 'preact/hooks';

// Matches the `sm:` breakpoint (640px) AppLayout.astro's bottom-tab-bar
// switch already uses, so the nav and the table->card switch never
// disagree about what counts as "mobile."
const MOBILE_QUERY = '(max-width: 639px)';

export function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches,
  );

  useEffect(() => {
    const mql = window.matchMedia(MOBILE_QUERY);
    const onChange = () => setIsMobile(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  return isMobile;
}
