import { EditOutlined } from '@ant-design/icons';
import { parseTags } from '../lib/tags.js';
import { draftSplitsFromJson } from './split-amounts.js';

// Chat-originated (HDD-TODO #237, mockup approved before building): a
// compact way to surface #229's category/tags on the Review/History row
// itself without a new column — two small squares under the Amount value,
// each showing only the first grapheme of its value (so an emoji-led name
// like "🚗 Commute" collapses to 🚗), full text on hover/focus. An empty
// category/tags list still renders its square, just visually inactive —
// the two-slot footprint stays constant whether a row is tagged or not, so
// the eye learns a fixed position rather than the row reflowing.
//
// Follow-up ask: clicking a badge opens the row's Edit-extracted-fields
// popup with that field focused/opened, same as the existing From/To
// pencil-icon entry points (ReviewTable/HistoryTable's editFocusField
// mechanism) — so these ARE real <button>s now, matching
// ViewSmsButton/StatusPillButton's precedent (StatusPill.tsx) rather than
// the earlier static-icon-only design (see git history on this file for
// that version, before onCategoryClick/onTagsClick existed). No exclusion
// class needed in global.css's blanket button:not(.ant-btn):hover rule —
// its !important beats our idle inline background/border same as it does
// for every other plain icon button, so Hover/Active/Focus (FAHEDPI) come
// free from that one shared rule rather than needing a bespoke state here.
//
// Hover also overlays a pencil-edit icon under an opaque ember fill,
// covering the glyph — there's no room in a 24px square for AccountCell's
// adjacent-icon pattern (HDD-TODO #178), so this swaps in place instead.
// Real CSS :hover (global.css's .ak-category-tag-badge-edit-icon rules),
// not inline styles — an inline style on the same property would block a
// stylesheet :hover rule from ever applying, see
// .claude/skills/inline-style-blocks-css-pseudo-state/SKILL.md. Only
// rendered when the corresponding onClick is provided — a disabled
// (non-editable) badge gets no edit affordance at all.
//
// Full-name-on-hover is a plain native `title` attribute, NOT antd's
// `<Tooltip>` (unlike this file's own earlier version — see git history) —
// AccountCell's edit icon a few files over uses the same plain-`title`
// convention. QA-found, live-root-caused: wrapping these buttons in antd
// `<Tooltip>` reliably threw "Hook can only be invoked from render
// methods" (preact/compat, antd.js, thrown from inside a class-component
// constructor) and left TWO "Edit extracted fields" Modals mounted
// simultaneously, every time a real click (hover-then-click, not a bare
// synthetic .click()) opened the Edit popup — isolated by removing every
// other prop this ticket's click-to-edit work added (id/open/onOpenChange/
// the focus useEffect) one at a time; only removing the Tooltip wrapper
// itself made the crash and the duplicate stop. Read as three antd portal
// systems (Tooltip's own hide transition, this Modal's open, and the
// Category/Tags AutoComplete/Select's own internal portal) colliding
// specifically when a Tooltip-wrapped trigger opens a Modal that itself
// contains another antd overlay component — ViewSmsButton (StatusPill.tsx)
// also wraps a Tooltip around a button that opens a Modal and has never
// hit this, but that Modal (SmsBodyModal) has no nested Select/AutoComplete
// inside it, unlike this one.

// Exported separately from the component so it's unit-testable without
// rendering antd — Array.from() (not string indexing/.slice) so a
// surrogate-pair emoji doesn't get sliced in half. Does not attempt to
// merge multi-codepoint ZWJ sequences (e.g. family emoji) into one visual
// grapheme; Array.from's UTF-16 code-point splitting is enough for every
// example this app has actually seen (single-codepoint emoji, plain text).
export function firstGrapheme(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return Array.from(trimmed)[0] ?? null;
}

// `??` alone would let an empty string (reachable via edit.ts, which — unlike
// tags' empty-array→null coercion — accepts category as any string with no
// ''→null normalization) through as a blank tooltip instead of the fallback.
export function categoryTooltipText(category: string | null): string {
  return category || 'No category set';
}

// parseTags now lives in src/lib/tags.ts (src/lib/auto-tag.ts
// needs it, and a src/lib module importing this .tsx would pull preact and
// @ant-design/icons into the server-side classification path). Re-exported
// from here so ReviewTable/HistoryTable's existing
// `import { CategoryTagBadges, parseTags } from './CategoryTagBadges.jsx'`
// keeps working unchanged — one owner, one binding, no second copy.
// Imported and then re-exported, not `export { x } from`: this component
// also calls parseTags itself below, and a bare re-export creates no local
// binding.
export { parseTags };

export function tagsTooltipText(tagList: string[]): string {
  return tagList.length ? tagList.join(', ') : 'No tags set';
}

const badgeStyle: preact.JSX.CSSProperties = {
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '24px',
  height: '24px',
  padding: 0,
  fontFamily: 'inherit',
  borderRadius: '5px',
  overflow: 'hidden',
  border: '1px solid var(--color-border)',
  background: 'var(--color-surface)',
  color: 'var(--color-text)',
  fontSize: '13px',
  lineHeight: 1,
  cursor: 'pointer',
};

const emptyBadgeStyle: preact.JSX.CSSProperties = {
  ...badgeStyle,
  opacity: 0.4,
  borderStyle: 'dashed',
};

export function CategoryTagBadges({ category, tags, splits, onCategoryClick, onTagsClick }: {
  category: string | null;
  tags: string | null;
  // HDD-TODO #330 — raw JSON SplitPart[]; when it parses to >= 2 parts the
  // single category/tags pair is replaced by one category square per part
  // plus a "Split ×N" chip (each part's tags are in the tooltips).
  splits?: string | null;
  // Optional — undefined on a HistoryTable row that the canEditPosted gate
  // excludes (deleted/auto_approved), same precedent as AccountCell's own
  // onEdit prop a few lines up in that file. Badge still renders (the
  // category/tag value is still informative on a non-editable row), just
  // disabled rather than clickable — disabled also opts it out of the
  // blanket hover/active rule automatically (`:not(:disabled)` in its
  // selector), so a non-editable badge doesn't look interactive.
  onCategoryClick?: () => void;
  onTagsClick?: () => void;
}) {
  const tagList = parseTags(tags);
  const parts = draftSplitsFromJson(splits);
  const categoryGlyph = firstGrapheme(category);
  const tagGlyph = tagList.length ? firstGrapheme(tagList[0]) : null;

  if (parts) {
    const summary = parts
      .map((p, i) => `${p.category || 'No category'}${p.tags.length ? ` [${p.tags.join(', ')}]` : ''}${i === parts.length - 1 ? ' (rest)' : ''}`)
      .join(' / ');
    return (
      <span style={{ display: 'flex', gap: '5px', alignItems: 'center' }}>
        {parts.map((p, i) => {
          const glyph = firstGrapheme(p.category);
          return (
            <span
              key={i}
              style={{ ...(glyph ? badgeStyle : emptyBadgeStyle), cursor: 'default' }}
              title={p.category || 'No category set'}
            >
              {glyph}
            </span>
          );
        })}
        {/* No .ak-category-tag-badge class: that class's hover pencil overlay
            is sized for a 24px square. The blanket button:not(.ant-btn) rules
            in global.css still supply Hover/Active/Focus/Disabled. */}
        <button
          type="button"
          onClick={onCategoryClick}
          disabled={!onCategoryClick}
          style={{ ...badgeStyle, width: 'auto', padding: '0 6px', fontSize: '11px', whiteSpace: 'nowrap' }}
          title={summary}
          aria-label={`Split into ${parts.length} parts: ${summary}`}
        >
          Split ×{parts.length}
        </button>
      </span>
    );
  }

  return (
    <span style={{ display: 'flex', gap: '5px' }}>
      <button
        type="button"
        className="ak-category-tag-badge"
        onClick={onCategoryClick}
        disabled={!onCategoryClick}
        style={categoryGlyph ? badgeStyle : emptyBadgeStyle}
        title={categoryTooltipText(category)}
        aria-label={category ? `Edit category (currently ${category})` : 'Set a category'}
      >
        {categoryGlyph}
        {onCategoryClick && (
          <span className="ak-category-tag-badge-edit-icon"><EditOutlined /></span>
        )}
      </button>
      <button
        type="button"
        className="ak-category-tag-badge"
        onClick={onTagsClick}
        disabled={!onTagsClick}
        style={tagGlyph ? badgeStyle : emptyBadgeStyle}
        title={tagsTooltipText(tagList)}
        aria-label={tagList.length ? `Edit tags (currently ${tagList.join(', ')})` : 'Set tags'}
      >
        {tagGlyph}
        {onTagsClick && (
          <span className="ak-category-tag-badge-edit-icon"><EditOutlined /></span>
        )}
      </button>
    </span>
  );
}
