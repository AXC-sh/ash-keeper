// messages.tags is stored as a raw JSON string array (same raw-text-column
// convention as tokenValues — see that column's schema.ts comment), so
// every reader has to parse it defensively.
//
// Auto-tag rules — this helper used to live in src/components/CategoryTagBadges.tsx.
// It moved here because src/lib/auto-tag.ts needs it and a src/lib module
// must not import from a .tsx component: that import would pull preact and
// @ant-design/icons into the server-side classification path (auto-tag.ts is
// reached from pipeline.ts's ingest and from API routes), which is a real
// runtime coupling, not a style preference.
//
// Per mirror-vs-import-lookup-table, the alternative (a second copy in
// src/lib with a cross-reference comment) was rejected: this is a parser
// whose behaviour on malformed input is load-bearing in two places at once
// (the never-clobber "tags are empty" test in auto-tag.ts and the badge
// display), and two copies of it would be free to drift. CategoryTagBadges
// re-exports this binding, so every existing importer is untouched.
//
// Only parseTags moved. firstGrapheme/categoryTooltipText/tagsTooltipText
// stayed in CategoryTagBadges.tsx — nothing in src/lib needs them, and two
// of them carry user-visible UI copy ("No category set"), which does not
// belong in the lib layer.
export function parseTags(tags: string | null): string[] {
  if (!tags) return [];
  try {
    const parsed = JSON.parse(tags) as unknown;
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}
