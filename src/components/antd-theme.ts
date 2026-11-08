import { theme } from 'antd';

// HDD-TODO #128 — Review/History/Triage/Ignored used to render every row in
// `dataSource` with pagination disabled, so a long queue grew the table (and
// the whole page under it) past the viewport instead of being capped, with
// no way to page through it. A fixed page size (rather than measuring actual
// available height at mount) is a deliberate simplification: row height
// varies with the user's own row-spacing/font-size settings (useRowSpacing/
// useFontSize), so no single pixel-derived count would be exact for every
// combination anyway, and "capped to the initial screen height, pagination
// below" only needs an approximate fit, not a pixel-perfect one. 20 rows at
// the default (20px) spacing/16px font approximates one normal laptop
// screen's height once the fixed header/heading/action-row chrome above the
// table is accounted for. One shared constant so all four tables agree on
// it rather than drifting to different numbers over time.
export const TABLE_PAGE_SIZE = 20;

// HDD-TODO #202 — the From/To account picker's field + panel surface (the
// trigger's idle background). One owner: FireflyAccountSelect reads it, and
// HDD-TODO #203 will point antd's field tokens at it so every form field
// shares this look.
export const FIELD_BG = '#0a0908';
// HDD-TODO #203 — the rest of the From/To trigger's treatment, now the default
// for every antd field: hover/pressed backgrounds and the hover border step.
// (Idle border is colorBorder #3a332c; the trigger's border while pressed is
// the ember colour.) global.css's `--ak-field-bg` rule mirrors FIELD_BG —
// split-amounts-style drift is guarded by field-tokens.test.ts.
// HDD-TODO #203 — placeholder text colour: 72% of --color-muted (#8a8177) over
// FIELD_BG, 3.17:1 on the field. global.css's --color-placeholder is the same
// colour as a color-mix; field-tokens.test.ts checks the two stay in step.
export const PLACEHOLDER_COLOR = '#665f58';
export const FIELD_BG_HOVER = '#0f0d0b';
export const FIELD_BG_PRESSED = '#141210';
export const FIELD_BORDER_HOVER = '#5a4f42';
// HDD-TODO #242 — FAHEDPIS Focus for antd text fields: antd's default
// activeShadow is an OUTER 2px ring in the translucent controlOutline
// (rgba(249,177,88,0.28)); this is opaque colorPrimary (= --color-ember) and
// inset, so a scroll pane/Modal body can't clip it (same look as
// .ak-override-input:focus-visible in global.css).
export const FIELD_ACTIVE_SHADOW = 'inset 0 0 0 2px #c06d14';
const FIELD_ACTIVE = { activeBorderColor: '#c06d14', activeShadow: FIELD_ACTIVE_SHADOW };

// The soft ambient layer of the popup shadow (boxShadow/boxShadowSecondary
// below are this plus a 1px hairline ring). Exported so a popup that draws a
// real border (the From/To picker, HDD-TODO #202) can take the ambient layer
// alone instead of stacking a second, differently-coloured ring on its border.
export const POPUP_AMBIENT_SHADOW = '0 8px 20px rgba(0, 0, 0, 0.45)';

// Mirrors the AMOLED token table from PRD §11 — the one place antd's own
// default (light) theme gets overridden, so its tables read as part of the
// same app rather than an embedded widget. Shared by Review/History/Triage.
export function buildAmoledTheme(cellPaddingPx: number, fontSizePx: number = 16) {
  return {
    algorithm: theme.darkAlgorithm,
    token: {
      // Item HDD-TODO #47 dropped this from 0.85 to 0.6 so the Bonfire ember
      // canvas (fixed behind main content, z-index 0 — see AppLayout.astro)
      // read through the table's own container/edit-input surfaces.
      // HDD-TODO #120 raised it to 0.85, then briefly solid — the owner's actual
      // ask was more transparency than #47 ever had, not less. Lowered to
      // 0.4. colorBgElevated is deliberately NOT this same translucency —
      // see its own comment just below (this used to say "deliberately
      // untouched"; that stopped being true 2026-08).
      colorBgContainer: 'rgba(19, 17, 16, 0.4)',
      // Owner-reported bug (2026-08), second independent report of the same
      // root cause (first: SettingsPopup's Modal/Drawer, HDD-TODO #122/mobile
      // bottom sheet work) — antd's default colorBgElevated (Modal/Dropdown/
      // Popover/Tooltip/the Table's own built-in filter-checkbox dropdown)
      // was 90% alpha, `rgba(26, 24, 21, 0.9)`. Fine for a centered desktop
      // Modal dimmed by its own mask, but any popup sitting flush against
      // page content with no dimming gap (a mobile bottom-sheet Drawer, an
      // antd Table column filter dropdown) let dense content directly behind
      // it bleed through and overlap with the popup's own text/checkboxes —
      // confirmed here for the built-in Message Type filter dropdown
      // specifically, but the token is shared by every surface listed above.
      // By the time this was found, ~10 separate components had each
      // independently patched around it with their own local opaque
      // `backgroundColor` override (FireflyAccountSelect, MobileFilterChips,
      // ApiCallModal, ManualMessageDialog, TypeBuilder, SearchPalette,
      // SmsBodyModal, ReviewTable, HistoryTable, DiagnoseMatchModal,
      // SettingsPopup — grep `colorBgElevated` across src/components for the
      // full list) — every one of those comments describes working around
      // the translucency as a bug, never relying on it as a deliberate
      // "layered glass" effect. No surface in the app was found that needs
      // colorBgElevated to stay translucent, so per CLAUDE.md's "one owner
      // per fact" this is now fixed at the token itself instead of a
      // now-11th local patch (the built-in Table filter dropdown had none
      // yet). Same RGB, alpha bumped to 1 (`rgba(26,24,21,1)` == `#1a1815`)
      // — only the transparency changes, not the color. The existing local
      // overrides above are now redundant (each already forces the same
      // effectively-opaque result) but were left in place rather than
      // removed in this pass — harmless duplication, and touching ~10 files
      // to delete a comment block each isn't this ticket's job.
      colorBgElevated: '#1a1815',
      colorBgLayout: '#000000',
      colorPrimary: '#c06d14',
      colorText: '#e8dfd0',
      colorTextSecondary: '#8a8177',
      colorBorder: '#3a332c',
      colorBorderSecondary: '#3a332c',
      // HDD-TODO #127 — darkAlgorithm's default colorShadow is
      // rgba(255,255,255,0.2) (antd/es/theme/themes/dark/colors.js), a
      // WHITE-tinted shadow meant to read as "elevation" against a lighter
      // dark-gray page. Every popup surface's boxShadow/boxShadowSecondary/
      // dropShadowPopover token is 3 stacked shadow layers built from that
      // color at different offsets/blurs/alphas (antd/es/theme/util/
      // alias.js) — against true #000 AMOLED black those layers don't blend
      // into a soft ambient shadow the way they do on a gray page; they read
      // as distinct bright rings, which is the "two opaque borders" this
      // ticket describes (verified from antd's own token source, not a live
      // screenshot — no browser tool in this pass, see task report).
      // Dimmed and re-hued to the app's own border color rather than left
      // white, so any shadow token this doesn't explicitly override below
      // (Card, Drawer, Tabs overflow) also stops reading as a stray white
      // halo on black.
      colorShadow: 'rgba(58, 51, 44, 0.35)',
      // Explicit single-layer override for the two tokens Modal/Dropdown
      // actually consume (Modal: token.boxShadow: antd/es/modal/style/
      // index.js; Dropdown menu: token.boxShadowSecondary: antd/es/dropdown/
      // style/index.js) — collapses the 3-layer stack to exactly one thin
      // ring so only one edge is visible ("only one should show"). A
      // `0 0 0 Npx` spread-only shadow with no blur always exactly traces
      // the element's own border-radius (no separate radius value to
      // "harmonize" — it's inherited automatically), unlike a blurred shadow
      // whose blur can visually spill past a rounded corner.
      boxShadow: `0 0 0 1px rgba(58, 51, 44, 0.85), ${POPUP_AMBIENT_SHADOW}`,
      boxShadowSecondary: `0 0 0 1px rgba(58, 51, 44, 0.85), ${POPUP_AMBIENT_SHADOW}`,
      // Popover/Tooltip use dropShadowPopover (a CSS filter: drop-shadow()
      // stack, antd/es/popover/style/index.js + tooltip/style/index.js) —
      // filter shadows can't take a spread value like box-shadow's
      // `0 0 0 1px` trick, but a 0-offset/near-0-blur drop-shadow traces the
      // element's actual rendered (already-rounded) alpha shape just as
      // tightly. Same single-layer collapse as boxShadow above.
      dropShadowPopover: 'drop-shadow(0 0 1px rgba(58, 51, 44, 0.9))',
      colorError: '#8b3a2a',
      // HDD-TODO #123 — darkAlgorithm auto-derives these from colorPrimary/
      // colorError, but the auto tints/shades read muddy against true
      // #000 (they're tuned for a lighter dark-mode gray, not AMOLED
      // black), so they're set explicitly instead of left computed. Used by
      // every antd Button/Tag/link's hover+active state (colorPrimaryHover/
      // Active) and every danger Button's (colorErrorHover/Active) across
      // the app — one edit here, not per-component overrides.
      colorPrimaryHover: '#d9832a',
      colorPrimaryActive: '#9c5610',
      // HDD-TODO #123 (revised spec, added to CLAUDE.md as a standing
      // "FAHEDPI" convention) — Focus must be a fully OPAQUE colorPrimary
      // ring, not a translucent overlay. Feeds antd's own :focus-visible
      // outline (genFocusOutline in antd's shared style helpers uses
      // colorPrimaryBorder + lineWidthFocus) — set equal to colorPrimary
      // itself, opaque, rather than the softer translucent tint antd
      // normally derives this token as (meant for subtle input/select
      // hover borders elsewhere, not a focus ring). global.css carries the
      // matching opaque-ring rule for plain, non-antd buttons.
      colorPrimaryBorder: '#c06d14',
      lineWidthFocus: 2,
      colorErrorHover: '#a3493a',
      colorErrorActive: '#6f2e21',
      // Dimmer than colorTextSecondary (#8a8177) so a disabled control is
      // unambiguously less prominent than an idle-but-enabled one, not just
      // a different color at the same weight.
      colorTextDisabled: '#5a5550',
      colorBgContainerDisabled: 'rgba(19, 17, 16, 0.2)',
      colorTextPlaceholder: PLACEHOLDER_COLOR,
      borderRadius: 4,
      fontFamily: 'var(--font-family, inherit)',
      // Mirrors the --font-size-root value in global.css (see
      // useFontSize.ts) — antd's token is literal px, not rem, so it
      // doesn't inherit that scaling and needs its own live value.
      fontSize: fontSizePx,
    },
    components: {
      Table: {
        cellPaddingBlock: cellPaddingPx,
        cellPaddingInline: cellPaddingPx,
        // See colorBgContainer comment above (HDD-TODO #47/#120). rowHoverBg
        // kept more opaque than base so hover still reads as distinct.
        headerBg: 'rgba(19, 17, 16, 0.4)',
        headerColor: '#8a8177',
        rowHoverBg: 'rgba(26, 24, 21, 0.55)',
        // filterDropdownBg defaults to colorBgContainer (translucent, meant
        // for row backgrounds), not colorBgElevated — the built-in column
        // filter dropdown (Message Type/Status/Amount) was missed by the
        // colorBgElevated opacity fix and still bled table text through.
        // Same opaque value as colorBgElevated above.
        filterDropdownBg: '#1a1815',
      },
      // HDD-TODO #203 — form fields take the From/To trigger's look. Component
      // tokens only for the states antd exposes as tokens (hover/active bg,
      // hover border); the IDLE background reads the global colorBgContainer
      // (shared with Table/Card/Button, so it must not change), and is set by
      // global.css's `--ak-field-bg` rule instead. Active (focus) border and
      // ring stay antd's colorPrimary treatment (FAHEDPIS Focus).
      Input: { hoverBg: FIELD_BG_HOVER, activeBg: FIELD_BG, hoverBorderColor: FIELD_BORDER_HOVER, ...FIELD_ACTIVE },
      InputNumber: { hoverBg: FIELD_BG_HOVER, activeBg: FIELD_BG, hoverBorderColor: FIELD_BORDER_HOVER, ...FIELD_ACTIVE },
      DatePicker: { hoverBg: FIELD_BG_HOVER, activeBg: FIELD_BG, hoverBorderColor: FIELD_BORDER_HOVER },
      Select: { selectorBg: FIELD_BG, clearBg: FIELD_BG, hoverBorderColor: FIELD_BORDER_HOVER },
      Button: {
        fontWeight: 500,
        // HDD-TODO #123, revised — Hover is a full background↔foreground
        // INVERSION (the owner's explicit spec, now a standing CLAUDE.md
        // convention), not the softer tint/lift this used to be. Default-
        // type buttons (the vast majority in this app — every table's icon
        // action buttons are plain <Button icon={...} />, not
        // type="primary") swap their own two idle colors: idle is
        // colorText-on-colorBgContainer (light text, translucent dark bg —
        // defaultColor/defaultBg both default to those two tokens when
        // unset), so hover becomes colorText's own value AS the background
        // (#e8dfd0, opaque) with an opaque dark solid AS the text
        // (#131110 — the solid hex colorBgContainer's rgba(19,17,16,…) is
        // built from, since the translucent value itself can't serve as an
        // opaque hover text color). Border matches the new bg so the
        // result reads as a clean solid pill, not a mismatched thin line.
        // Primary/danger (solid-variant) buttons need the identical
        // inversion but antd's own solid-variant CSS (button/style/
        // variant.js) hardcodes text-color-hover = text-color with no
        // ComponentToken slot to override it — that half of the inversion
        // is done via global.css's `.ant-btn-variant-solid` rules instead,
        // not here.
        defaultHoverBg: '#e8dfd0',
        defaultHoverColor: '#131110',
        defaultHoverBorderColor: '#e8dfd0',
        // Active/Pressed unchanged by this revision — still themed via
        // colorPrimaryActive above plus these dedicated component tokens.
        defaultActiveBg: 'rgba(58, 51, 44, 0.75)',
        defaultActiveColor: '#9c5610',
        defaultActiveBorderColor: '#9c5610',
        defaultBgDisabled: 'rgba(19, 17, 16, 0.2)',
      },
    },
  };
}

// Body rows one step darker than the header (#0a0908 vs #131110) — the
// elevation hierarchy from the "dp-0/dp-1" feedback: page (black) < body <
// header. Pass to <Table onRow={onRowElevation} />.
// Item HDD-TODO #47 dropped this to 0.55 so the Bonfire ember canvas shows
// through body rows in the gaps between text. HDD-TODO #120 raised then
// dropped again — final ask was more transparent than #47, landed on 0.4.
// ReviewTable.tsx's NEW_ROW_BACKGROUND mirrors this base color for the
// newly-arrived-row glow and must be updated alongside this if it changes.
const ROW_BASE_ALPHA = 0.4;
// HDD-TODO #124 originally bumped alpha on the same near-black base color
// (rgba(10, 9, 8, ...)) for odd rows. #142: confirmed live (screenshot +
// getComputedStyle) that this is imperceptible — the base color is already
// near-black, so more alpha just makes it marginally darker, not
// distinguishable, especially with the bonfire ember canvas bleeding
// through underneath (#47/#120). Switched to a warm tint pulled from the
// same rgba(58, 51, 44, ...) family already used elsewhere in this file
// (defaultActiveBg) — a lighter stripe reads clearly against the dark base
// without fighting the deliberate translucency. Index-based (antd's onRow
// receives (record, index)) rather than a global nth-child CSS rule so it
// composes with MobileCardList/glow overrides that already key off index or
// id, not DOM position.
const ROW_ZEBRA_STRIPE = 'rgba(58, 51, 44, 0.35)';

// Exported separately from onRowElevation so BulkImportPane's raw <table>
// (not an antd Table, so it never gets an onRow callback) can stripe with
// the exact same color rather than duplicating the constant.
export function rowElevationBackground(index?: number): string {
  if (typeof index === 'number' && index % 2 === 1) return ROW_ZEBRA_STRIPE;
  return `rgba(10, 9, 8, ${ROW_BASE_ALPHA})`;
}

export function onRowElevation(_record?: unknown, index?: number) {
  return { style: { background: rowElevationBackground(index) } };
}
