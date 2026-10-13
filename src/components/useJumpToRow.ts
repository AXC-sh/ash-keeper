// Item #10 — shared "scroll to + briefly highlight a row" behavior for
// Review/History/Triage/Ignored, driven by jumpToRow.ts's pub-sub. Deliberately
// does DOM lookup rather than a ref map: antd's Table (@rc-component/table
// under the hood, confirmed in node_modules) already stamps each <tr> with
// data-row-key={id} since every one of these tables sets rowKey="id" —
// no onRow change needed, and no risk of clobbering the onRow prop each
// table already uses for row elevation (antd-theme.ts's onRowElevation).
// MobileCardList's card <div> has no equivalent attribute of its own, so it
// gets a matching id={`ak-row-${id}`} (see MobileCardList.tsx) as the mobile
// fallback target.
//
// If the row isn't present on the current page (wrong status/filter, or the
// toast's message belongs to a different table entirely), the query finds
// nothing and this silently no-ops — there is no cross-page navigation here.
import { useEffect, useRef, useState } from 'preact/hooks';
import { subscribeJumpToRow } from './jumpToRow.js';

const HIGHLIGHT_DURATION_MS = 1800;

// Mobile-card equivalent of the `tr.ak-row-highlight > td` CSS flash
// (global.css) — MobileCardList's cards are plain divs with no shared
// stylesheet hook the way antd's <tr>/<td> get one, so this is passed
// through each table's `getRowStyle` prop instead. Same color/intent, just
// inline since a card has no "cell boundary" to keep it off of.
export const MOBILE_HIGHLIGHT_STYLE: preact.JSX.CSSProperties = {
  background: 'linear-gradient(rgba(192, 109, 20, 0.18), rgba(192, 109, 20, 0.18)), rgba(19,17,16,0.6)',
  borderColor: 'rgba(192, 109, 20, 0.55)',
};

export function useJumpToRow() {
  const [highlightedId, setHighlightedId] = useState<number | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const highlight = (id: number): boolean => {
    const el = document.querySelector<HTMLElement>(`[data-row-key="${id}"]`)
      ?? document.getElementById(`ak-row-${id}`);
    if (!el) return false;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    setHighlightedId(id);
    timeoutRef.current = setTimeout(() => setHighlightedId(null), HIGHLIGHT_DURATION_MS);
    return true;
  };

  useEffect(() => subscribeJumpToRow(highlight), []);

  // #28 — cross-page counterpart of the same-page pub-sub above. Search
  // results can point at a row on a table other than the one currently
  // mounted (subscribeJumpToRow only reaches a listener that's already
  // alive, which a full page navigation kills), so SearchPalette instead
  // navigates with a `?highlight=<id>` query param and each table's own
  // useJumpToRow call picks it up here on mount.
  //
  // #28 follow-up (QA-found bug): this used to call highlight(id) directly
  // on mount, on the assumption that antd's <Table rowKey="id"> has already
  // stamped data-row-key on every <tr> by the time this effect runs (all
  // four tables receive `initialMessages` as a prop already resolved
  // server-side, so `rows` state is populated on the very first render —
  // no async data fetch to wait on). That assumption is false in practice:
  // rc-table (antd's Table implementation) does a ResizeObserver-driven
  // column-measurement pass after its first commit, and on a row count
  // large enough to need scrolling (QA's repro: 27 seeded History rows)
  // the target <tr> is sometimes not yet queryable — or not yet laid out
  // at its final vertical position — when this effect's first tick fires.
  // highlight() silently returns false in that case (by design, matching
  // the same-page pub-sub path above), so the scroll was a silent no-op:
  // /history?highlight=4 and /history?highlight=17 produced the identical
  // scrollY (both did nothing) rather than two different row-appropriate
  // positions.
  //
  // Fix: poll for the row via a bounded rAF loop instead of assuming it's
  // there on the first try. No "table finished loading" callback exists to
  // hook into instead — `rows` is synchronous from a prop, not an async
  // fetch, so there is no loading-state boundary to subscribe to; polling
  // the DOM directly is the only signal available for "rc-table's internal
  // layout pass has now settled enough that the row is at its resting
  // position." MAX_ATTEMPTS * one rAF tick is a low-cost, generous bound
  // (roughly 1.5s at 60fps) — normal case resolves within the first few
  // frames.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('highlight');
    if (!raw) return;
    const id = Number(raw);
    // Strip the param either way, even if the row is never found (matches
    // the pub-sub path's own documented silent no-op above) — leaving a
    // stale ?highlight= in the URL after a failed attempt has no retry
    // mechanism and would otherwise persist through refresh/back. Stripped
    // up front rather than after the poll settles, so a slow poll can't
    // race a manual navigation away from the page.
    params.delete('highlight');
    const qs = params.toString();
    window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''));

    if (!Number.isFinite(id)) return;

    const MAX_ATTEMPTS = 90;
    let attempts = 0;
    let rafId: number;
    const tryHighlight = () => {
      if (highlight(id)) return;
      attempts += 1;
      if (attempts < MAX_ATTEMPTS) rafId = requestAnimationFrame(tryHighlight);
    };
    rafId = requestAnimationFrame(tryHighlight);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return { highlightedId };
}
