// Auto-tag rules — moved verbatim from CategoryTagBadges.test.ts when parseTags
// moved to src/lib/tags.ts; the assertions are unchanged, they just now
// exercise the owning module directly instead of the re-export.
import { describe, it, expect } from 'vitest';
import { parseTags } from './tags.js';

describe('parseTags', () => {
  it('parses a JSON string array', () => {
    expect(parseTags('["recurring","shared"]')).toEqual(['recurring', 'shared']);
  });

  it('returns an empty array for null', () => {
    expect(parseTags(null)).toEqual([]);
  });

  it('returns an empty array for malformed JSON rather than throwing', () => {
    expect(parseTags('not json')).toEqual([]);
  });

  it('drops non-string entries rather than passing them through', () => {
    expect(parseTags('["ok", 5, null, "also-ok"]')).toEqual(['ok', 'also-ok']);
  });

  it('returns an empty array when the parsed JSON is not an array', () => {
    expect(parseTags('{"not":"an array"}')).toEqual([]);
  });
});

// Guards the re-export CategoryTagBadges.tsx keeps for ReviewTable/
// HistoryTable — if that line is ever dropped, those importers break at
// runtime, and this is the cheapest place to notice.
describe('CategoryTagBadges re-export', () => {
  it('still exposes the same parseTags binding', async () => {
    const badges = await import('../components/CategoryTagBadges.js');
    expect(badges.parseTags).toBe(parseTags);
  });
});
