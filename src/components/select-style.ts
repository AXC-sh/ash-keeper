// Item #33 — every native <select> in the app rendered its chevron flush
// against the box's right edge. `padding-right` alone doesn't fix this: it
// only pushes the *text*, never the browser-drawn arrow, which the UA
// paints in its own reserved area regardless of CSS padding. The only way
// to actually add a gap next to the arrow is `appearance: none` plus a
// hand-drawn arrow image we position ourselves — so this hands back a
// merged style object rather than a plain constant, since it needs to layer
// on top of each caller's own INPUT_STYLE (several near-identical local
// copies across SettingsPopup/TypeBuilder/BulkImportPane/ManualMessageDialog,
// not one shared constant — this only touches the <select>-specific bits).
//
// Ordering matters here: `background` (the shorthand color already in every
// caller's base style) must appear before the `backgroundImage` etc. keys
// below in the resulting style object, so the browser applies the color
// first and the image/position/size after, rather than the shorthand
// clobbering them. Object spread preserves that — base's keys keep their
// original position, new keys are appended after.
// Exported so anything rendering its own foreground chevron (e.g. an antd
// Select's suffixIcon, which paints via SVG markup rather than a CSS
// background-image) can match this exact color instead of re-guessing it —
// see FireflyAccountSelect.tsx (item #38).
export const CHEVRON_STROKE_COLOR = '#8a8177';

const CHEVRON_SVG =
  `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23${CHEVRON_STROKE_COLOR.slice(1)}' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E`;

export function selectChevronStyle(base: preact.JSX.CSSProperties): preact.JSX.CSSProperties {
  return {
    ...base,
    paddingRight: '34px',
    appearance: 'none',
    WebkitAppearance: 'none',
    MozAppearance: 'none',
    backgroundImage: `url("${CHEVRON_SVG}")`,
    backgroundRepeat: 'no-repeat',
    backgroundPosition: 'right 10px center',
    backgroundSize: '14px',
  } as preact.JSX.CSSProperties;
}
