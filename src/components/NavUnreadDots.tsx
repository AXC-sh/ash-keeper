// Item #9 — unread-tab indicator dots. Deliberately adds JS to nav chrome,
// a stated deviation from the "layout chrome ships zero JS by default"
// convention (AppLayout.astro's <header>/bottom-bar <a> tags are otherwise
// plain zero-JS Astro markup) — flagged in the commit message, not a
// blocker; there's no other way to react to a live SSE event from static
// markup.
//
// Positioning: a fixed-position overlay keyed by tab id, computed from the
// real nav <a> elements' getBoundingClientRect(), rather than converting
// the nav links themselves into island-rendered components. AppLayout has
// TWO physical instances of each tab link (desktop header, hidden below
// 640px via `hidden sm:inline-block`; mobile bottom bar, hidden above via
// `sm:hidden`) — an overlay recomputed on resize covers both without
// duplicating nav markup into two separate Preact components, and without
// touching the anchors' own zero-JS rendering beyond adding a
// `data-nav-tab` attribute to query them by.
//
// No antd/React-compat library touched here (plain DOM + Preact hooks
// only), so this mounts client:load in AppLayout.astro, same as
// NotificationHost — it renders nothing until state changes, so server and
// first-client-paint output match.
import { useEffect, useState } from 'preact/hooks';
import { useSSE, type SSEEvent } from './useSSE.js';

type Tab = 'review' | 'history' | 'triage' | 'ignored';
const TABS: Tab[] = ['review', 'history', 'triage', 'ignored'];

// SSE's message:new payload only carries the message's resulting status
// (see IncomingMessageToast's own comment on the same payload shape) —
// mapped here to whichever tab's table that status lands the row on.
const STATUS_TO_TAB: Record<string, Tab> = {
  pending_review: 'review',
  post_failed: 'review',
  approved: 'history',
  auto_approved: 'history',
  pending_triage: 'triage',
  ignored: 'ignored',
};

interface Props {
  activeTab?: Tab;
}

interface DotPosition {
  top: number;
  left: number;
}

// HDD-TODO #13 — a wide count ("9+") can't render legibly inside a 7px dot,
// so anything double-digit is capped and rendered in a pill instead of a
// circle. Cap chosen so the badge text never exceeds 3 characters ("99+"),
// keeping the pill a fixed, predictable width regardless of how many
// events actually arrived.
const MAX_DISPLAY_COUNT = 99;
function formatCount(n: number): string {
  return n > MAX_DISPLAY_COUNT ? `${MAX_DISPLAY_COUNT}+` : String(n);
}

export function NavUnreadDots({ activeTab }: Props) {
  // Ephemeral by design — no persistence across page loads. A full page
  // nav (the only way to change activeTab in this zero-JS-nav app) remounts
  // this island with fresh empty state, which is exactly "the badge
  // cleared because you navigated there."
  //
  // HDD-TODO #13 — was a Set<Tab> (presence only, rendered as a plain
  // dot). Now a per-tab counter so the badge can show how many arrivals
  // were missed, not just that at least one was.
  const [unreadCounts, setUnreadCounts] = useState<Partial<Record<Tab, number>>>({});
  const [positions, setPositions] = useState<Partial<Record<Tab, DotPosition[]>>>({});

  useSSE((ev: SSEEvent) => {
    if (ev.type !== 'message:new' || !ev.status) return;
    const tab = STATUS_TO_TAB[ev.status];
    // Never flag the tab the user is already looking at — there's nothing
    // "unread" about a row arriving on the page currently open.
    if (!tab || tab === activeTab) return;
    setUnreadCounts((prev) => ({ ...prev, [tab]: (prev[tab] ?? 0) + 1 }));
  });

  useEffect(() => {
    function recompute() {
      const next: Partial<Record<Tab, DotPosition[]>> = {};
      for (const tab of TABS) {
        const els = document.querySelectorAll<HTMLElement>(`[data-nav-tab="${tab}"]`);
        const visible: DotPosition[] = [];
        els.forEach((el) => {
          // offsetParent is null for the currently `display:none` instance
          // of this tab's link (desktop vs. mobile bottom bar swap at the
          // 640px breakpoint) — skip it rather than positioning a dot over
          // markup that isn't actually rendered.
          if (el.offsetParent === null) return;
          const rect = el.getBoundingClientRect();
          // Anchor point is the link's own top-right corner; the badge
          // itself is centered on that point via a CSS transform at render
          // time (see below) rather than baked into this offset — that
          // way a wider pill badge (2+ digit counts) grows outward evenly
          // instead of needing its own width subtracted here. Clamped so
          // the anchor itself never sits within half a worst-case badge
          // width ("99+" pill, ~23px wide) of the viewport's right edge —
          // 'ignored' is both the last desktop tab and the rightmost
          // mobile bottom-bar tab, so unlike the other three its right
          // edge can legitimately be flush with the viewport edge, and
          // the badge would otherwise render half off-screen there.
          const left = Math.min(rect.right, window.innerWidth - 16);
          visible.push({ top: rect.top, left });
        });
        next[tab] = visible;
      }
      setPositions(next);
    }
    recompute();
    window.addEventListener('resize', recompute);
    return () => window.removeEventListener('resize', recompute);
  }, []);

  return (
    <>
      {TABS.filter((tab) => (unreadCounts[tab] ?? 0) > 0).flatMap((tab) => {
        const label = formatCount(unreadCounts[tab] ?? 0);
        // Single-digit counts stay a small circle (matches the old dot's
        // footprint); anything double-digit ("10"–"99+") switches to a
        // pill so the wider text doesn't get clipped by a fixed circular
        // radius.
        const isPill = label.length >= 2;
        return (positions[tab] ?? []).map((pos, i) => (
          <span
            key={`${tab}-${i}`}
            aria-hidden="true"
            style={{
              position: 'fixed',
              top: `${pos.top}px`,
              left: `${pos.left}px`,
              transform: 'translate(-50%, -50%)',
              boxSizing: 'border-box',
              minWidth: '15px',
              height: '15px',
              padding: isPill ? '0 4px' : '0',
              borderRadius: isPill ? '7.5px' : '50%',
              background: 'var(--color-ember)',
              boxShadow: '0 0 4px rgba(192, 109, 20, 0.85)',
              color: '#0a0908',
              fontSize: '9px',
              fontWeight: 700,
              lineHeight: '15px',
              textAlign: 'center',
              fontVariantNumeric: 'tabular-nums',
              zIndex: 3,
              pointerEvents: 'none',
            }}
          >
            {label}
          </span>
        ));
      })}
    </>
  );
}
