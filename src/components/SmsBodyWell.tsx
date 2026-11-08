// HDD-TODO #41 — shared single-line "well" for a table cell showing an SMS
// body preview (Triage, Ignored). Visually mirrors ApiCallModal.tsx's own
// `Well` (dark inset background, 1px border, border-radius) but at table-cell
// scale: single line via nowrap/ellipsis instead of a scrollable multi-line
// block, and not exported from ApiCallModal since that one is sized and
// positioned for a modal body, not a table cell.
//
// #3/#41 follow-up: optional `onClick` so the well itself opens the same
// SmsBodyModal the adjacent "View SMS" icon button already opens — callers
// pass their existing setSmsModalTarget(msg)-style handler through
// unchanged rather than this component owning any modal state itself.
export function SmsBodyWell({ text, onClick }: { text: string; onClick?: () => void }) {
  return (
    <div
      dir="auto"
      title={text}
      onClick={onClick}
      style={{
        background: '#0a0908',
        border: '1px solid var(--color-border)',
        borderRadius: '6px',
        padding: '6px 10px',
        boxShadow: 'inset 0 2px 6px rgba(0,0,0,0.5)',
        // HDD-TODO #80/revised — SMS body text uses the user's chosen
        // Arabic font (--font-arabic), never the general UI --font-family
        // (this element intentionally always falls back to --font-sans,
        // not the user's chosen Latin font, pre-existing and unrelated).
        fontFamily: 'var(--font-arabic), var(--font-sans), var(--font-arabic-fallback)',
        fontWeight: 'var(--font-weight-arabic, 400)',
        fontSize: '0.8rem',
        lineHeight: '1.5',
        color: 'var(--color-text)',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        maxWidth: '100%',
        // dir="auto" alone left each row's text edge-aligned per its own
        // script direction (Arabic-RTL rows right-aligned, English-LTR rows
        // left-aligned), which read as jarringly inconsistent row-to-row.
        // Centering is direction-agnostic — keeps dir="auto" for correct
        // bidi character ordering (never force ltr/rtl on SMS body text,
        // see CLAUDE.md) while making every row's well look the same
        // regardless of the SMS's language.
        textAlign: 'center',
        cursor: onClick ? 'pointer' : undefined,
      }}
    >
      {text}
    </div>
  );
}
