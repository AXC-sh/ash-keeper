// Shared Settings styles and small pieces, used by SettingsPopup.tsx panes and RulesPane.tsx
// (#278 moved them here so RulesPane needs no import cycle with SettingsPopup).
import { pluralize, agree } from './plural.js';
import type { AccountFieldValue } from './FireflyAccountSelect.jsx';

export const INPUT_STYLE = {
  width: '100%',
  boxSizing: 'border-box' as const,
  background: '#0a0908',
  border: '1px solid var(--color-border)',
  borderRadius: '4px',
  padding: '8px 10px',
  color: 'var(--color-text)',
  fontSize: '0.875rem',
};

// HDD-TODO #155 follow-up — the alias pane's committed-row <span>
// fields were styled identically to INPUT_STYLE, so a saved override and
// the genuinely-editable new-entry row looked like the same kind of
// control. This variant keeps the same box shape/spacing (so the grid
// alignment above still lines up) but swaps the solid input background for
// the app's surface token, mutes the border, and forces a default cursor —
// reads as "saved value," not "empty form field." Only used by
// saved-value rows (Rules' Tokens list, Currency overrides).
export const READONLY_FIELD_STYLE = {
  ...INPUT_STYLE,
  background: 'var(--color-surface)',
  border: '1px solid transparent',
  cursor: 'default',
};

export const LABEL_STYLE = {
  display: 'block',
  color: 'var(--color-label)',
  fontSize: '0.75rem',
  marginBottom: '4px',
};

// Three 32px icon buttons + two 4px gaps = 104px, so the trailing action
// column is 108px. The add card's "+ Add" button is the same width, so the
// saved card's bottom-right corner and the add card's action button align.
export const AUTO_TAG_ACTION_WIDTH = '108px';

// One shared template for the From/To line and the Category/Tags line —
// mandatory, not stylistic. See ACCOUNT_OVERRIDE_ROW_GRID's own 22-line
// rationale above (flex-equal-split-padding-asymmetry): two rows whose fields
// carry their padding/border at different DOM depths do NOT split equally
// under independent `flex: 1`, and a shared grid template is structurally
// immune to that instead of patching one instance of it. minmax(0, 1fr),
// never a bare 1fr — css-grid-minwidth-auto-overflow — so a long account name
// can't force the row wider than the pane.
//
// Card shape: WHEN line → Type spanning full width → From/To pair → THEN line
// → Category/Tags pair → action buttons horizontal at bottom-right. The saved
// card, the edit-in-place card, and the add card (dashed border) all use the
// same structure.
export const AUTO_TAG_FIELD_GRID = 'minmax(0, 1fr) minmax(0, 1fr)';
// Below 640px: one field per line, each with its own LABEL_STYLE label.
export const AUTO_TAG_FIELD_GRID_MOBILE = 'minmax(0, 1fr)';

// Card base style: saved and edit-in-place rules render in the same
// glass-panel Idle look as the mobile review card (MobileCardList.tsx's row
// root, card-spec-sheet §01 Idle; the spec sheet now lives in the separate
// private UI-research project) — an owner request:
// port Idle only, no Error/Disabled/Selected/hover states (this
// card has no post_failed equivalent and no checkbox). Tokens from
// global.css:224-226, same ones MobileCardList reads; the three-layer
// boxShadow stays inline for the same reason it does there (composes
// multiple rgba values via commas, not a standalone reusable color).
// Flattening the fill over this popup's own background (measured, not
// assumed: desktop Modal `container` is #1a1815, mobile Drawer `section` is
// var(--color-surface) = #131110 — see the Modal/Drawer `styles={{...}}`
// blocks below) puts the card at ~rgb(39,37,34) desktop / ~rgb(32,30,29)
// mobile — both lighter than READONLY_FIELD_STYLE's #131110 fill, but only
// by 13-20 out of 255, too subtle to rely on alone. AUTO_TAG_VALUE_STYLE
// below adds a --color-card-glass-border edge to the field itself so it
// still reads as a field against the new card background.
//
// HDD-TODO #186: the fourth boxShadow layer below (ember, 0 0 14px -2px)
// is an always-on outer glow, added AFTER the two black drop shadows so it
// doesn't get painted over, and before the inset layer which is a separate
// concern and stays last. This is a deliberate, auto-tag-only deviation
// from card-spec-sheet.html §01 Idle, which MobileCardList.tsx still
// follows exactly (no glow there) — do not port this layer back to
// MobileCardList or the spec sheet without a fresh owner decision.
export const AUTO_TAG_CARD_STYLE: preact.JSX.CSSProperties = {
  border: '1px solid var(--color-card-glass-border)',
  background: 'var(--color-card-glass)',
  boxShadow: '0 4px 6px -1px rgba(0,0,0,0.35), 0 8px 18px -4px rgba(0,0,0,0.5), 0 0 14px -2px color-mix(in srgb, var(--color-ember) 18%, transparent), inset 0 1px var(--color-card-glass-inset)',
  borderRadius: '8px',
  padding: '14px 16px',
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  marginBottom: '10px',
  // HDD-TODO #187: the card sat flush against the pane's own left padding
  // (2px, both breakpoints — see SettingsPopup's mobile/desktop content
  // wrappers below), which is only a minimal breathing-room value from
  // 9028908, not anything reserved for a focus ring — verified via git
  // history and global.css: the one place this exact scroll container's
  // focus-clipping was actually addressed (.ak-override-input, #155) used
  // an inset box-shadow ring specifically BECAUSE outline+offset rings get
  // clipped by overflow:auto regardless of padding, so there was never a
  // padding-based reservation to preserve here. The ember glow above
  // (~12-14px reach) was clipped to a single pixel of bleed at that 2px
  // edge; the plain black shadow before it had equal-or-greater reach and
  // was clipped identically, just invisible (near-black on near-black).
  // Scoped to the card itself (margin, not pane padding) rather than
  // widening the pane's shared content wrapper — that wrapper is reused by
  // every Settings pane (Appearance, Firefly, Banks, Network, ...), none of
  // which need the extra room. 14px reuses this same style object's own
  // padding value above rather than inventing a new number; it costs the
  // card's full-width message-type row (#183) 14px off its 564px inner
  // width at the Modal's 590px pane width, which #183's QA pass measured as
  // comfortably single-line with far more slack than that.
  marginLeft: '14px',
};
// Add card: same glass fill/shadow as saved, but dashed border is the entire
// "what I already added vs. what I can add" distinction and must survive —
// still the glass border colour, just dashed instead of solid.
export const AUTO_TAG_ADD_CARD_STYLE: preact.JSX.CSSProperties = {
  ...AUTO_TAG_CARD_STYLE,
  borderStyle: 'dashed',
  marginBottom: 0,
};
// Action buttons clustered at the card's bottom-right corner.
export const AUTO_TAG_ACTION_ROW_STYLE: preact.JSX.CSSProperties = {
  display: 'flex',
  gap: '4px',
  alignSelf: 'flex-end',
};

// Twin of DYNAMIC_TOKEN_ICON_BTN_STYLE (below) — same 32px icon button, kept
// as its own constant so the two panes' action columns can diverge without
// one silently restyling the other.
export const AUTO_TAG_ICON_BTN_STYLE: preact.JSX.CSSProperties = {
  background: 'none', border: '1px solid var(--color-border)', borderRadius: '4px',
  color: 'var(--color-muted)', cursor: 'pointer', padding: '4px 6px', fontSize: '0.8rem',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '32px',
};

// The WHEN/THEN micro-label. On its own line each marker is a group heading,
// not a row marker. Both values already used in this file: fontSize 0.8rem at
// :790 and :1151, fontWeight 700 on the active nav item at :4260. Do not
// invent 600 — the font is user-selectable with a weight slider.
export const AUTO_TAG_WHEN_STYLE: preact.JSX.CSSProperties = {
  color: 'var(--color-muted)', fontSize: '0.8rem', fontWeight: 700,
  textTransform: 'uppercase', letterSpacing: '0.03em',
};

// READONLY_FIELD_STYLE carries `width: '100%'` but no `display`, which is
// only harmless when the <span> is itself a grid item (grid blockifies its
// children). Every cell here is wrapped in a positioning div so the desktop
// and mobile branches share one cell structure, which would leave the span
// inline — and `width: 100%` on an inline element is ignored. Blockified
// explicitly instead.
//
// `border` overridden from READONLY_FIELD_STYLE's transparent to the same
// --color-card-glass-border token AUTO_TAG_CARD_STYLE's own border uses.
// Needed once the card gained the glass fill above: READONLY_FIELD_STYLE's
// #131110 fill is still darker than the card's flattened glass background,
// but only by 13-20 out of 255 (measured, see AUTO_TAG_CARD_STYLE's
// comment) — too subtle alone. A visible edge, not a new fill, keeps this
// reading as a field rather than plain text without touching the shared
// READONLY_FIELD_STYLE (the Tokens rows use that one unchanged).
export const AUTO_TAG_VALUE_STYLE: preact.JSX.CSSProperties = {
  ...READONLY_FIELD_STYLE,
  display: 'block',
  border: '1px solid var(--color-card-glass-border)',
};

// SettingsPopup's own outlined-secondary button (:963-978). There is no antd
// <Button> anywhere in this file; this pair is its real button vocabulary.
export const AUTO_TAG_OUTLINE_BTN_STYLE: preact.JSX.CSSProperties = {
  padding: '8px 16px', border: '1px solid var(--color-border)', borderRadius: '4px',
  background: 'transparent', color: 'var(--color-muted)', cursor: 'pointer', fontSize: '0.875rem',
  display: 'inline-flex', alignItems: 'center', gap: '6px',
};
export const AUTO_TAG_EMBER_BTN_STYLE: preact.JSX.CSSProperties = {
  padding: '8px 16px', border: '1px solid var(--color-ember)', borderRadius: '4px',
  background: 'var(--color-ember)', color: 'var(--color-bg)', cursor: 'pointer',
  fontSize: '0.875rem', fontWeight: 500,
  display: 'inline-flex', alignItems: 'center', gap: '6px',
};

// POST /api/rules/apply's response, field for field. Exported
// alongside autoTagPreviewText below so auto-tag-copy.test.ts can pin the
// real strip sentences rather than a reimplementation of them.
export interface AutoTagApplyResult {
  dryRun: boolean;
  scanned: number;
  matched: number;
  categoriesSet: number;
  tagsSet: number;
  skippedAlreadySet: number;
  changedIds: number[];
  failed: { id: number; error: string }[];
}

// allowCustom is on and showMappingTab is off for both account fields (a
// rule is global — there is no bankSlug in scope to fetch Tab 2's mappings
// for), so a non-null value is always the 'firefly' shape in practice.
// Narrowed explicitly rather than assuming the union away.
export function autoTagAccountName(value: AccountFieldValue | null): string {
  return value && value.kind === 'firefly' ? value.name.trim() : '';
}

// Copy for the inline confirm strip. Written against apply.ts's real
// response fields, not guessed: `scanned` counts every pre-post reviewable
// message looked at, `matched` how many a rule fired on, categoriesSet/
// tagsSet how many would actually be written, and skippedAlreadySet the
// never-clobber count — a message a rule matched whose category/tags a human
// already filled in.
//
// Every count here is rendered through pluralize()/agree() (plural.ts) and
// none of it appends an -s by hand. This function shipped once with a local
// naive-plural helper and rendered "4 matchs this rule" live; plural.test.ts
// now pins these exact sentences at n = 1 and n > 1.
//
// `matched` is a VERB position, not a noun one — "4 match this rule", "1
// matches this rule" — matching the `none match ${scope}` branch directly
// above it. Written as a bare count plus an agreeing verb rather than
// "4 messages match", which would repeat "message" one clause after
// "pending messages".
export function autoTagPreviewText(result: AutoTagApplyResult, scope: string): string {
  const checked = `Checked ${pluralize(result.scanned, 'pending message')}`;
  if (result.matched === 0) return `${checked} — none match ${scope}.`;
  if (result.categoriesSet === 0 && result.tagsSet === 0) {
    return `${checked} — ${result.matched} ${agree(result.matched, 'matches', 'match')} ${scope}, `
      + `but ${agree(result.matched, 'it already has', 'all of them already have')} a value. `
      + 'Nothing to change.';
  }
  const skipped = result.skippedAlreadySet > 0
    ? ` ${pluralize(result.skippedAlreadySet, 'message')} already `
      + `${agree(result.skippedAlreadySet, 'has', 'have')} a value and will be left alone.`
    : '';
  return `${checked}. Will set a category on ${result.categoriesSet} and tags on ${result.tagsSet}.${skipped}`;
}

// Display-only twin of antd's Select `mode="tags"` selection item (see
// .ak-autotag-pill in global.css for the source of every value). Not
// interactive, so no FAHEDPIS states.
export function AutoTagPill({ text }: { text: string }) {
  return <span className="ak-autotag-pill" dir="auto">{text}</span>;
}

export const DYNAMIC_TOKEN_ICON_BTN_STYLE: preact.JSX.CSSProperties = {
  background: 'none', border: '1px solid var(--color-border)', borderRadius: '4px',
  color: 'var(--color-muted)', cursor: 'pointer', padding: '4px 6px', fontSize: '0.8rem',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '32px',
};
