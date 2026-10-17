import { useEffect, useState } from 'preact/hooks';
import type { RefObject } from 'preact';

// Pinned stack above a table header: navbar + banner + heading row. Measured,
// not hardcoded (banner appears/disappears, nav height follows the font-size
// slider). Publishes --ak-sticky-nav-h / --ak-sticky-banner-h for the
// .ak-sticky-banner / .ak-sticky-heading rules in global.css and returns the
// total for antd's `sticky={{ offsetHeader }}`. Shared by History and Review.
export function useStickyOffset(headingRef: RefObject<HTMLElement>): number {
  const [stickyOffset, setStickyOffset] = useState(0);
  useEffect(() => {
    const nav = document.querySelector('header');
    const banner = document.getElementById('ak-sticky-banner');
    const heading = headingRef.current;
    if (!nav || !heading) return;
    const root = document.documentElement.style;
    const measure = () => {
      const navH = nav.getBoundingClientRect().height;
      const bannerH = banner?.getBoundingClientRect().height ?? 0;
      root.setProperty('--ak-sticky-nav-h', `${navH}px`);
      root.setProperty('--ak-sticky-banner-h', `${bannerH}px`);
      setStickyOffset(navH + bannerH + heading.getBoundingClientRect().height);
    };
    measure();
    const ro = new ResizeObserver(measure);
    [nav, banner, heading].forEach((el) => el && ro.observe(el));
    return () => ro.disconnect();
  }, []);
  return stickyOffset;
}
