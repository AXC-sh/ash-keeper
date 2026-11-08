import { useEffect, useRef } from 'preact/hooks';

// HDD-TODO #49 — a mobile bottom-sheet Drawer's own scrollable body
// silently swallows a downward swipe once it's already at scrollTop 0:
// there's nothing left to scroll, so the touch gesture reads as inert
// instead of closing the sheet (the behavior a user expects from a native
// bottom sheet). This hook detects that specific case — gesture starts
// with the sheet's content already scrolled to the top, and the swipe is
// predominantly downward past a small threshold — and calls onClose.
//
// A swipe that starts mid-scroll (scrollTop > 0) is left alone; that's a
// normal scroll gesture and must keep scrolling the content, not close
// the sheet.
//
// HDD-TODO #49 follow-up (nested Drawers): a bare `.ant-drawer-body`
// class-selector match is ambiguous when one bottom Drawer is opened from
// within another (e.g. TypeBuilder opened from inside Settings — both
// mounted, both with their own `useSwipeToClose` instance `active`).
// A swipe touch inside the topmost (child) Drawer's body used to resolve
// to the *same* `.ant-drawer-body` match for both hook instances, so both
// fired onClose and closed both Drawers at once instead of just the one
// the user actually swiped in.
//
// Fixed by scoping each hook instance to a unique class it generates and
// hands back to the caller (`swipeScopeClass`) — the caller applies it to
// its *own* Drawer via `classNames={{ body: swipeScopeClass }}` (antd
// merges this alongside its own `ant-drawer-body` class, see
// DrawerPanel.js: `clsx(`${prefixCls}-body`, mergedClassNames.body)`).
// `closest()` then only ever matches the body that carries this
// instance's own class, never a different, stacked Drawer's body.
// HDD-TODO #133 follow-up (nested scroll region): the scope-classed
// element is the Drawer's own `.ant-drawer-body` — but when the Drawer's
// content has its *own* inner scrollable region (e.g. FireflyAccountSelect's
// account list, `overflowY: auto` inside the panel), the outer body never
// scrolls at all, so its `scrollTop` sits at 0 permanently regardless of
// how far the user has scrolled the inner list. `startedAtTop` then reads
// true for every gesture, and the ordinary act of scrolling UP through a
// long list (a downward finger drag) gets misread as a close-swipe.
// Fixed by walking from the actual touch target up to (and including) the
// scope-classed body, using the nearest ancestor that's actually
// scrollable — falling back to the body itself when nothing nested
// scrolls, preserving the original behavior for plain (non-list) content.
function findScrollTarget(start: Element, boundary: HTMLElement): HTMLElement {
  let node: Element | null = start;
  while (node) {
    if (node instanceof HTMLElement) {
      const style = getComputedStyle(node);
      const scrollsY = (style.overflowY === 'auto' || style.overflowY === 'scroll') && node.scrollHeight > node.clientHeight;
      if (scrollsY) return node;
    }
    if (node === boundary) break;
    node = node.parentElement;
  }
  return boundary;
}

const CLOSE_THRESHOLD_PX = 60;

let scopeCounter = 0;

interface GestureState {
  startX: number;
  startY: number;
  startedAtTop: boolean;
  closed: boolean;
}

export function useSwipeToClose(active: boolean, onClose: () => void): string {
  const gesture = useRef<GestureState | null>(null);

  // Stable, unique per hook-instance (i.e. per mounted Drawer) — generated
  // once via a module-level counter rather than on every render.
  const scopeClassRef = useRef<string>();
  if (!scopeClassRef.current) {
    scopeCounter += 1;
    scopeClassRef.current = `ak-swipe-scope-${scopeCounter}`;
  }
  const scopeClass = scopeClassRef.current;

  useEffect(() => {
    if (!active) return;

    function scrollBodyFor(target: EventTarget | null): HTMLElement | null {
      return target instanceof Element ? target.closest<HTMLElement>(`.${scopeClass}`) : null;
    }

    function onTouchStart(e: TouchEvent) {
      const body = scrollBodyFor(e.target);
      if (!body || e.touches.length !== 1) {
        gesture.current = null;
        return;
      }
      const scrollTarget = e.target instanceof Element ? findScrollTarget(e.target, body) : body;
      const touch = e.touches[0];
      gesture.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        startedAtTop: scrollTarget.scrollTop <= 0,
        closed: false,
      };
    }

    function onTouchMove(e: TouchEvent) {
      const g = gesture.current;
      if (!g || g.closed || !g.startedAtTop || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const deltaX = touch.clientX - g.startX;
      const deltaY = touch.clientY - g.startY;
      // Require the swipe to be predominantly vertical/downward so a
      // horizontal scroll inside the sheet's content (e.g. a wide <pre>
      // block) that happens to start at scrollTop 0 doesn't get
      // misread as a close gesture.
      if (deltaY > CLOSE_THRESHOLD_PX && deltaY > Math.abs(deltaX)) {
        g.closed = true;
        onClose();
      }
    }

    function onTouchEnd() {
      gesture.current = null;
    }

    // passive: true — this never calls preventDefault. When startedAtTop
    // is true there's nothing above scrollTop 0 to rubber-band into
    // anyway, so no scroll-interference to suppress.
    document.addEventListener('touchstart', onTouchStart, { passive: true });
    document.addEventListener('touchmove', onTouchMove, { passive: true });
    document.addEventListener('touchend', onTouchEnd, { passive: true });
    document.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('touchend', onTouchEnd);
      document.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [active, onClose, scopeClass]);

  return scopeClass;
}
