import { describe, it, expect, beforeEach } from 'vitest';
import {
  minColumnWidth,
  clampColumnWidth,
  nextWidthFromDrag,
  nextWidthFromKey,
  resizeBaseWidth,
  columnWidthStorageKey,
  loadColumnWidths,
  saveColumnWidths,
  seedColumnWidths,
  columnWidthsCoverAll,
  slackColumnKey,
  injectedColumnWidthTotal,
  injectedColumnWidthKey,
  SELECTION_COLUMN_WIDTH_KEY,
  columnWidthDefaultsStorageKey,
  loadColumnWidthDefaults,
  saveColumnWidthDefaults,
  widthsAfterResetToDefault,
} from './column-resize.js';

describe('minColumnWidth', () => {
  it('is twice the cell padding plus the content allowance', () => {
    expect(minColumnWidth(16)).toBe(16 * 2 + 24);
    expect(minColumnWidth(20)).toBe(20 * 2 + 24);
  });
});

describe('clampColumnWidth', () => {
  it('passes through a width above the floor', () => {
    expect(clampColumnWidth(200, 56)).toBe(200);
  });
  it('floors a width below the minimum', () => {
    expect(clampColumnWidth(10, 56)).toBe(56);
  });
  it('rounds fractional input', () => {
    expect(clampColumnWidth(100.6, 56)).toBe(101);
  });
  it('floors non-finite input to the minimum rather than NaN', () => {
    expect(clampColumnWidth(NaN, 56)).toBe(56);
  });
});

// HDD-TODO #197 (finding 4) — this was exported, commented, and tested here,
// but never actually called: ColumnResize.tsx's onPointerMove inlined
// `clampColumnWidth(drag.startWidth + (e.clientX - drag.startX), minWidth)`
// instead, an exact behavioral duplicate that could drift from this one and
// left the real drag path uncovered by these tests despite appearances.
// `onPointerMove` now calls this function directly with the same
// (startWidth, deltaX, minWidth) argument order asserted below, so the drag
// path these tests exercise is the one actually shipped.
describe('nextWidthFromDrag', () => {
  it('grows by a positive delta', () => {
    expect(nextWidthFromDrag(100, 40, 56)).toBe(140);
  });
  it('shrinks by a negative delta but never below the floor', () => {
    expect(nextWidthFromDrag(100, -1000, 56)).toBe(56);
  });
});

describe('nextWidthFromKey', () => {
  it('grows by the fixed step', () => {
    expect(nextWidthFromKey(100, 'grow', 56)).toBe(108);
  });
  it('shrinks by the fixed step, clamped at the floor', () => {
    expect(nextWidthFromKey(60, 'shrink', 56)).toBe(56);
  });

  // A sanity check that chaining nextWidthFromKey's own output back in as
  // the next call's currentWidth reaches the floor and clamps — this
  // function's math was never the actual #194 bug (see resizeBaseWidth's
  // test below for the real regression case), but it's worth pinning down
  // that the pure step function itself has no plateau of its own.
  it('repeated shrink gestures keep progressing toward the floor, then clamp', () => {
    const minWidth = 56;
    let width = 144;
    const seen: number[] = [];
    for (let i = 0; i < 20; i++) {
      width = nextWidthFromKey(width, 'shrink', minWidth);
      seen.push(width);
    }
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]).toBeLessThanOrEqual(seen[i - 1]);
    }
    expect(seen[seen.length - 1]).toBe(minWidth);
    expect(new Set(seen).size).toBeGreaterThan(1);
  });
});

describe('resizeBaseWidth', () => {
  it('prefers the stored/requested width when the column has been resized', () => {
    expect(resizeBaseWidth(136, 144)).toBe(136);
  });
  it('falls back to the measured width when nothing has been stored yet', () => {
    expect(resizeBaseWidth(undefined, 144)).toBe(144);
  });

  // HDD-TODO #194 — the actual regression. A single-gesture test can't
  // catch a plateau: it never calls the function twice, so it can't tell
  // "progresses each time" apart from "always recomputes the same clamp
  // from a pinned base". This simulates the real bug precisely: a hug
  // column under `table-layout: auto` where the DOM always reports the
  // same measured width (144) no matter what was last requested, because
  // the browser refuses to render it any narrower. Feeding
  // resizeBaseWidth's own stored output back in as the next gesture's
  // base (what ResizableHeaderCell's baseWidth() now does) must still
  // reach the floor; feeding the pinned measuredWidth() back in instead
  // (the pre-fix behavior) would plateau at 136 forever, exactly the
  // reported 144→136→136→…→136 symptom.
  it('repeated gestures progress even when measuredWidth stays pinned (simulated table-layout:auto refusal)', () => {
    const minWidth = 56;
    const pinnedMeasured = 144;
    let stored: number | undefined;
    const seen: number[] = [];
    for (let i = 0; i < 20; i++) {
      stored = nextWidthFromKey(resizeBaseWidth(stored, pinnedMeasured), 'shrink', minWidth);
      seen.push(stored);
    }
    expect(new Set(seen).size).toBeGreaterThan(1);
    expect(seen[seen.length - 1]).toBe(minWidth);
  });
});

// A minimal localStorage stub — these tests run under vitest's default
// node environment, which has no real localStorage global.
function installFakeLocalStorage(): Storage {
  const store = new Map<string, string>();
  const fake = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
    get length() { return store.size; },
    key: () => null,
  } as unknown as Storage;
  (globalThis as unknown as { localStorage: Storage }).localStorage = fake;
  return fake;
}

describe('columnWidthStorageKey', () => {
  it('namespaces by table so Review/History/Triage/Ignored never collide', () => {
    expect(columnWidthStorageKey('review')).toBe('ashkeeper-column-widths-review');
    expect(columnWidthStorageKey('history')).not.toBe(columnWidthStorageKey('review'));
  });
});

describe('loadColumnWidths / saveColumnWidths', () => {
  beforeEach(() => {
    installFakeLocalStorage();
  });

  it('round-trips a saved width map', () => {
    saveColumnWidths('review', { amount: 120, status: 80 });
    expect(loadColumnWidths('review')).toEqual({ amount: 120, status: 80 });
  });

  it('returns {} when nothing has been saved', () => {
    expect(loadColumnWidths('history')).toEqual({});
  });

  it('ignores a corrupt/non-object value instead of throwing', () => {
    localStorage.setItem(columnWidthStorageKey('triage'), 'not json{{{');
    expect(loadColumnWidths('triage')).toEqual({});
    localStorage.setItem(columnWidthStorageKey('triage'), '[1,2,3]');
    expect(loadColumnWidths('triage')).toEqual({});
  });

  it('drops non-numeric or non-positive entries but keeps valid ones', () => {
    localStorage.setItem(
      columnWidthStorageKey('ignored'),
      JSON.stringify({ good: 100, bad: 'nope', zero: 0, negative: -5 }),
    );
    expect(loadColumnWidths('ignored')).toEqual({ good: 100 });
  });

  it('loadColumnWidths never throws when localStorage.getItem throws', () => {
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: () => { throw new Error('blocked'); },
    } as unknown as Storage;
    expect(loadColumnWidths('review')).toEqual({});
  });

  it('saveColumnWidths never throws when localStorage.setItem throws', () => {
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      setItem: () => { throw new Error('quota'); },
    } as unknown as Storage;
    expect(() => saveColumnWidths('review', { amount: 100 })).not.toThrow();
  });
});

// HDD-TODO #196 — the pure half of the auto -> fixed switchover. Both of
// these are the things that break silently rather than loudly: an off-by-one
// in the DOM-order mapping shifts every column's width by one position and
// still renders a plausible-looking table, and a coverage predicate that is
// too loose puts a user with a pre-#196 partial map straight into `fixed`
// with most columns unmanaged.
describe('seedColumnWidths', () => {
  it('maps a header row 1:1 when there are no injected columns', () => {
    expect(seedColumnWidths(['bank', 'dateTime', 'smsBodyPreview'], [120, 100, 400]))
      .toEqual({ bank: 120, dateTime: 100, smsBodyPreview: 400 });
  });

  it('absorbs antd\'s leading injected columns instead of shifting every key', () => {
    // Review: one extra `<th>` for the rowSelection checkbox, which antd
    // renders itself and never puts in the `columns` array.
    const seeded = seedColumnWidths(['newArrival', 'amount', 'status'], [48, 32, 150.83, 118.44]);
    expect(seeded).toEqual({
      [SELECTION_COLUMN_WIDTH_KEY]: 48, newArrival: 32, amount: 150.83, status: 118.44,
    });
    expect(SELECTION_COLUMN_WIDTH_KEY).toBe(injectedColumnWidthKey(0));
  });

  it('keeps fractional measurements rather than rounding each column', () => {
    // Rounding per column would move the accumulated error onto the
    // elastic column, which is the one thing the switchover must not do.
    const seeded = seedColumnWidths(['amount'], [150.83]);
    expect(seeded.amount).toBe(150.83);
  });

  it('skips a keyless or zero-width column and bails on a short measurement array', () => {
    expect(seedColumnWidths(['amount', undefined], [150, 10])).toEqual({ amount: 150 });
    expect(seedColumnWidths(['amount', 'status'], [150, 0])).toEqual({ amount: 150 });
    // Fewer cells than columns can't be mapped safely in either direction.
    expect(seedColumnWidths(['amount', 'status'], [150])).toEqual({});
  });
});

describe('columnWidthsCoverAll', () => {
  it('is false for a pre-#196 partial map — the migration guarantee', () => {
    expect(columnWidthsCoverAll(['status', 'amount', 'actions'], { status: 72 })).toBe(false);
  });

  it('is true only once every keyed column has a stored width', () => {
    const keys = ['status', 'amount', 'actions'];
    expect(columnWidthsCoverAll(keys, { status: 72, amount: 150 })).toBe(false);
    expect(columnWidthsCoverAll(keys, { status: 72, amount: 150, actions: 320 })).toBe(true);
  });

  it('is false when any column is keyless, or when there are no columns', () => {
    expect(columnWidthsCoverAll(['status', undefined], { status: 72 })).toBe(false);
    expect(columnWidthsCoverAll([], {})).toBe(false);
  });
});

describe('slackColumnKey', () => {
  it('picks the LAST width-less column, not all of them', () => {
    // Review with both fill columns present: `fixed` splits the remainder
    // equally between several auto columns, which would jump two
    // differently-sized fill columns to the same width at switchover.
    expect(slackColumnKey([
      { key: 'newArrival', width: 32 },
      { key: 'from' },
      { key: 'to' },
      { key: 'actions', width: 320 },
    ])).toBe('to');
  });

  it('finds a mid-table fill column — Triage/Ignored\'s SMS Body', () => {
    expect(slackColumnKey([
      { key: 'bank', width: 120 },
      { key: 'smsBodyPreview' },
      { key: 'actions', width: 100 },
    ])).toBe('smsBodyPreview');
  });

  it('returns undefined when every column declares a width', () => {
    expect(slackColumnKey([{ key: 'amount', width: 1 }, { key: 'actions', width: 320 }]))
      .toBeUndefined();
  });
});

describe('injectedColumnWidthTotal', () => {
  it('counts only the injected keys, never a real column', () => {
    expect(injectedColumnWidthTotal({ __injected0: 48, status: 118.44 })).toBe(48);
    expect(injectedColumnWidthTotal({ status: 118.44 })).toBe(0);
  });
});

// HDD-TODO #196 (owner's revision) — double-click stays a PER-COLUMN reset
// after the switchover, with the switchover-measured snapshot as each
// column's default. The earlier shipped behaviour reverted the whole table,
// which lost four deliberate widths when the user wanted to undo the fifth.
describe('widthsAfterResetToDefault', () => {
  // A switchover snapshot: what every column measured when the table
  // switched to `table-layout: fixed`.
  const defaults = { status: 118.44, amount: 150.83, actions: 320 };

  it('restores one column and leaves the others deliberate widths alone', () => {
    const dragged = { status: 56, amount: 80, actions: 320 };
    expect(widthsAfterResetToDefault(dragged, defaults, 'status'))
      .toEqual({ status: 118.44, amount: 80, actions: 320 });
  });

  it('never drops the key — a deleted key would mean a second elastic column', () => {
    // Under `fixed` a column with no explicit width shares the remainder
    // with the designated elastic column, AND lapses the full-coverage
    // flag that selects `fixed` in the first place.
    // Amount is also off its default here on purpose: with status as the
    // ONLY difference, the full-revert cascade below fires instead and {}
    // is the correct answer — caught by this test's first draft.
    const next = widthsAfterResetToDefault({ ...defaults, status: 56, amount: 80 }, defaults, 'status');
    expect(next).toBeDefined();
    expect(Object.keys(next as Record<string, number>)).toContain('status');
  });

  it('clears everything when that reset was the last one still differing', () => {
    // Every deliberate width undone -> coverage dropped on purpose, so the
    // table returns to `auto` and re-measures on the next drag instead of
    // staying frozen at a stale snapshot. This is also what keeps the
    // full-revert path reachable now that double-click is per-column.
    const almost = { ...defaults, status: 56 };
    expect(widthsAfterResetToDefault(almost, defaults, 'status')).toEqual({});
  });

  it('returns undefined when the snapshot has no entry for that column', () => {
    // The two localStorage keys can diverge (blocked/partially cleared
    // store); the caller falls back to the pre-#196 drop-the-entry path.
    expect(widthsAfterResetToDefault({ status: 56 }, {}, 'status')).toBeUndefined();
    expect(widthsAfterResetToDefault({ status: 56 }, defaults, 'dateTime')).toBeUndefined();
  });
});

describe('column width defaults persistence', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    } as unknown as Storage;
  });

  it('uses its own key, separate from the live widths', () => {
    expect(columnWidthDefaultsStorageKey('review')).not.toBe(columnWidthStorageKey('review'));
    expect(columnWidthDefaultsStorageKey('review')).toBe('ashkeeper-column-width-defaults-review');
  });

  it('survives a reload — double-click has nothing to restore to otherwise', () => {
    const snapshot = { status: 118.44, amount: 150.83, actions: 320 };
    saveColumnWidthDefaults('review', snapshot);
    // Fresh read, as a reload would do (same mock store, no in-memory state).
    expect(loadColumnWidthDefaults('review')).toEqual(snapshot);
    expect(loadColumnWidthDefaults('history')).toEqual({});
  });

  it('is empty for a pre-#196 install, so a partial widths map still reads as un-switched', () => {
    // The migration guarantee, end to end: only the OLD key exists.
    saveColumnWidths('review', { status: 72 });
    expect(loadColumnWidths('review')).toEqual({ status: 72 });
    expect(loadColumnWidthDefaults('review')).toEqual({});
    expect(columnWidthsCoverAll(['status', 'amount', 'actions'], loadColumnWidths('review'))).toBe(false);
  });
});
