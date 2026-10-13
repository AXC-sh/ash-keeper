import { useState } from 'preact/hooks';
import { CHEVRON_STROKE_COLOR } from './select-style.js';
import { TruncatedValue } from './TruncatedValue.js';
import { copyToClipboard } from '../lib/clipboard.js';
import { notify } from './notify.js';

// HDD-TODO #25/#26 — shared bordered-card rendering for every "KVP grid"
// in the app (ApiCallModal's KeyValueGrid, SmsBodyModal's ParsedFieldsGrid,
// and the standalone Bank/Message-type/Matched-type metadata rows in both
// modals). Extracted so the copy-button behavior (#26) and the half/full
// width heuristic (#25) live in one place instead of being re-implemented
// per caller.

const COPY_SUCCESS_COLOR = 'var(--color-success)'; // matches --color-success (tailwind.config)

function CopyIcon() {
  return (
    <svg
      width={13} height={13} viewBox="0 0 24 24" fill="none"
      stroke={CHEVRON_STROKE_COLOR} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"
      style={{ flexShrink: 0 }}
    >
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      width={13} height={13} viewBox="0 0 24 24" fill="none"
      stroke={COPY_SUCCESS_COLOR} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"
      style={{ flexShrink: 0 }}
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

// Revealed on hover via .ak-kvp-card:hover in global.css; devices that
// can't hover (touch) show it always through that same rule's
// `@media (hover: none)` branch — deliberately CSS-only rather than a
// useIsMobile() check, so it also covers hybrid/foldable devices and needs
// no extra plumbing here (HDD-TODO #26 mobile-equivalent judgment call).
function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy(e: MouseEvent) {
    e.stopPropagation();
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } else {
      // HDD-TODO #189 — copyToClipboard() already tried the legacy
      // execCommand fallback; if it still failed there's genuinely nothing
      // left to try, so say so instead of leaving the click looking like it
      // did nothing (the original bug report). The value stays visible and
      // manually selectable in the card either way.
      notify.error('Copy failed — clipboard unavailable');
    }
  }

  return (
    <button
      type="button"
      className="ak-kvp-copy-btn"
      onClick={handleCopy}
      title={copied ? 'Copied' : 'Copy value'}
      aria-label={copied ? 'Copied' : 'Copy value'}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        width: '22px', height: '22px', flexShrink: 0, padding: 0,
        border: 'none', background: 'transparent', cursor: 'pointer', borderRadius: '4px',
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}

// HDD-TODO #25 — length-based heuristic rather than a per-field name
// allowlist: this grid renders both fixed fields (Bank, Message type) and
// arbitrary flattened JSON keys, so a name list would need updating every
// time a new short field shows up. 28 chars is roughly what fits a ~295px
// half-column (a 2-column grid inside the 640px desktop modal, minus
// padding/gap) at the grid's 0.8rem mono value font without truncating —
// short categorical values (currency codes, statuses, card tails, slugs)
// clear it comfortably; UUIDs, ISO timestamps with offsets, and JSON paths
// regularly don't and fall back to a full-width row instead of truncating
// text that would otherwise fit given the space.
const SHORT_VALUE_MAX_LENGTH = 28;
export function isShortKvpValue(value: string): boolean {
  return value.length <= SHORT_VALUE_MAX_LENGTH;
}

// Two-column base grid — short (half-width) entries take one column,
// long (full-width) entries span both via KvpCard's own gridColumn. Used
// only by the fixed Bank/Message-type/Matched-type metadata blocks
// (ApiCallModal, SmsBodyModal) — HDD-TODO #60 explicitly keeps those
// "current special-cased layout untouched" rather than folding them into
// the wider 3-column grid below.
export const KVP_GRID_STYLE: preact.JSX.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, 1fr)',
  gap: '10px',
  marginBottom: '10px',
};

// HDD-TODO #60 — the generic, dynamic-entry grids (ApiCallModal's
// KeyValueGrid, SmsBodyModal's ParsedFieldsGrid) use 3 columns instead of
// 2; short entries take one column of three ("half" is now really a
// third), long entries still span the full row via gridColumn: '1 / -1'.
// Kept as a separate constant rather than changing KVP_GRID_STYLE in place
// so the Bank/Message-type/Matched-type blocks above are unaffected.
export const KVP_GRID_STYLE_WIDE: preact.JSX.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(3, 1fr)',
  gap: '10px',
  marginBottom: '10px',
};

interface KvpCardProps {
  label: string;
  // Full text shown on hover when the label itself is truncated (e.g. a
  // dotted JSON path) — defaults to the label when not given.
  labelTitle?: string;
  // Raw copyable value. Empty string suppresses the copy button (e.g. an
  // unmatched "Message type" card has nothing to copy).
  value: string;
  // Custom value rendering (a Tag, a link) — falls back to a
  // TruncatedValue(value) when omitted.
  children?: preact.ComponentChildren;
  half?: boolean;
  dir?: 'auto' | 'ltr' | 'rtl';
}

export function KvpCard({ label, labelTitle, value, children, half, dir = 'auto' }: KvpCardProps) {
  return (
    <div
      className="ak-kvp-card"
      style={{
        // HDD-TODO #85 — background/box-shadow now match SmsBodyWell.tsx's
        // "well" treatment (same #0a0908 fill, same inset shadow) instead of
        // a bare border on the modal's own background. Ticket's own wording
        // was "try it and see how that looks" — kept after checking it reads
        // as a deliberate recessed-card family across the app rather than a
        // mismatch, not a strict spec either way.
        background: '#0a0908',
        boxShadow: 'inset 0 2px 6px rgba(0,0,0,0.5)',
        border: '1px solid var(--color-border)',
        borderRadius: '6px',
        padding: '6px 10px',
        minWidth: 0,
        gridColumn: half ? 'span 1' : '1 / -1',
        display: 'flex',
        flexDirection: 'column',
        gap: '2px',
      }}
    >
      <div
        style={{
          color: 'var(--color-muted)', fontSize: '0.7rem', textTransform: 'uppercase',
          letterSpacing: '0.03em', whiteSpace: 'nowrap', overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
        title={labelTitle ?? label}
      >
        {label}
      </div>
      {/* HDD-TODO #58 — copy button sits on the value's line, not the
          label's; value/children and the button share this row, min-width:0
          on the value's wrapper so a long value still truncates instead of
          pushing the button out of the card. */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          {children ?? (
            <TruncatedValue
              value={value}
              dir={dir}
              style={{
                fontFamily: 'var(--font-mono)', fontSize: '0.8rem', color: 'var(--color-text)',
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              }}
            />
          )}
        </div>
        {value && <CopyButton value={value} />}
      </div>
    </div>
  );
}
