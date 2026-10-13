// HDD-TODO #330 — pure helpers behind SwapRegion (SplitEditor.tsx), split out
// so the lifecycle rules that caused the stuck states are unit-testable.

/** Below this many px of height difference there is nothing to animate. */
export const MIN_ANIMATED_DELTA_PX = 1;

export function planSwap(fromPx: number, toPx: number, reducedMotion: boolean): 'skip' | 'animate' {
  if (reducedMotion) return 'skip';
  return Math.abs(toPx - fromPx) < MIN_ANIMATED_DELTA_PX ? 'skip' : 'animate';
}

/**
 * One token per transition. begin() invalidates every earlier token; every
 * deferred callback (rAF, timeout, transitionend) checks isCurrent() before it
 * touches the DOM, so a callback from a superseded or unmounted transition is
 * inert. cancelAll() is the unmount path.
 */
export function createTransitionTokens() {
  let current = 0;
  return {
    begin(): number { return ++current; },
    isCurrent(token: number): boolean { return token === current; },
    cancelAll(): void { current++; },
  };
}
