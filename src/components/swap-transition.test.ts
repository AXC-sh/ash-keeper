import { describe, it, expect } from 'vitest';
import { planSwap, createTransitionTokens } from './swap-transition';

describe('planSwap', () => {
  it('skips with reduced motion and when heights match', () => {
    expect(planSwap(100, 400, true)).toBe('skip');
    expect(planSwap(100, 100, false)).toBe('skip');
    expect(planSwap(100, 100.4, false)).toBe('skip');
  });
  it('animates a real height change either direction', () => {
    expect(planSwap(100, 400, false)).toBe('animate');
    expect(planSwap(400, 100, false)).toBe('animate');
  });
});

describe('transition tokens (rapid toggles)', () => {
  it('only the latest transition is current', () => {
    const t = createTransitionTokens();
    const a = t.begin();
    const b = t.begin();
    const c = t.begin(); // split -> unsplit -> split with no gap
    expect(t.isCurrent(a)).toBe(false);
    expect(t.isCurrent(b)).toBe(false);
    expect(t.isCurrent(c)).toBe(true);
  });
  it('unmount invalidates the in-flight transition', () => {
    const t = createTransitionTokens();
    const a = t.begin();
    t.cancelAll();
    expect(t.isCurrent(a)).toBe(false);
  });
});
