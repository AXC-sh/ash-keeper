import { CheckCircleOutlined, EditOutlined, SwapOutlined } from '@ant-design/icons';
import { TruncatedValue } from './TruncatedValue.jsx';

interface Props {
  value: string | null;
  categoryLabel?: string;
  // #266: lookup still loading. Reserves the label line (invisible text sized like the likeliest
  // real label, so it wraps the same) without showing any kind label.
  labelPending?: boolean;
  // HDD-TODO #118 — opens the row's existing edit flow (ReviewTable/
  // HistoryTable's own openEdit(msg), the same one the ⋮ menu's "Edit
  // extracted fields" / row Actions column already trigger) rather than a
  // new per-field edit path. Omitted entirely (not just disabled) when the
  // caller has no edit flow to offer for this row — HistoryTable only
  // passes it for 'approved'/'edit_failed' rows, mirroring its Actions
  // column's own canEditPosted gate.
  onEdit?: () => void;
  // HDD-TODO #155 — one-click shortcut to Settings' alias editor (#278: the Rules wizard),
  // prefilled with this cell's own account name. Unlike onEdit, never
  // status-gated by the caller — it's just reading a display value, not
  // touching a live Firefly transaction, so both tables wire it
  // unconditionally whenever there's a non-empty value (the !value early
  // return below already keeps it off the "—" placeholder case).
  onOverride?: () => void;
  // HDD-TODO #256 — "Always approve this payee"; passed only on a Review row whose
  // aliased side is this cell and that has no Auto approve entry yet.
  onAutoApprove?: () => void;
}

// Shared From/To cell renderer (ReviewTable + HistoryTable): a resolved
// account/merchant/card name on top, with the matching Firefly account's
// type as dim subtext underneath when useFireflyAccountLookup() finds one —
// mirrors the Message Type column's name-over-bank two-line pattern. No
// second line at all when nothing matches (no id/number mapping exists yet,
// see useFireflyAccountLookup.ts), rather than guessing a type.
export function AccountCell({ value, categoryLabel, labelPending, onEdit, onOverride, onAutoApprove }: Props) {
  if (!value) return <span style={{ color: 'var(--color-muted)' }}>—</span>;
  return (
    <span
      dir="auto"
      className="ak-account-cell"
      style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '4px', lineHeight: 1.3 }}
    >
      <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        {/* HDD-TODO #46 — was maxWidth: '100%' (tracked whatever width the
            From/To fill column happened to grow to — see
            antd-table-hug-vs-fill-columns skill). A single long account name
            has no wrap-shrink under `white-space: nowrap`, so under the
            browser's native auto-table-layout algorithm that unbounded
            intrinsic content width became the column's own max-content
            floor, which could push Amount/SMS-icon/Status/Actions off the
            table's right edge and force horizontal scroll — the opposite of
            what the fill mechanism was meant to do. A fixed px ceiling
            bounds this cell's own max-content contribution regardless of how
            wide the column is otherwise allowed to grow; it still fills up
            to that cap (or less, on a narrower container/mobile card —
            min(container, cap) applies either way, same as the old 100%
            case). Swapped the plain span+title to TruncatedValue so long
            values also get a tap-to-reveal Popover — the old hover-only
            `title` was unreachable on a touchscreen. */}
        <TruncatedValue
          value={value}
          dir="auto"
          style={{
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '240px',
          }}
        />
        {!categoryLabel && labelPending && <span aria-hidden="true" style={{ fontSize: '0.75rem', visibility: 'hidden' }}>Expense account</span>}
        {categoryLabel && <span style={{ fontSize: '0.75rem', color: 'var(--color-muted)' }}>{categoryLabel}</span>}
      </span>
      {onOverride && (
        // Left of the edit icon (rendered first in this row-flex layout —
        // see AccountCell's flexDirection: 'row' wrapper above). Same
        // hover-reveal rule as the edit button below (global.css groups
        // both classes together so they show/hide as a pair).
        <button
          type="button"
          className="ak-account-cell-override-btn"
          onClick={(e: MouseEvent) => { e.stopPropagation(); onOverride(); }}
          title="Override this account"
          aria-label="Override this account"
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            width: '20px', height: '20px', flexShrink: 0, padding: 0,
            border: 'none', background: 'transparent', color: 'var(--color-muted)',
            cursor: 'pointer', fontSize: '0.8rem', borderRadius: '4px',
          }}
        >
          <SwapOutlined />
        </button>
      )}
      {onAutoApprove && (
        <button
          type="button"
          className="ak-account-cell-override-btn"
          onClick={(e: MouseEvent) => { e.stopPropagation(); onAutoApprove(); }}
          title="Always approve this payee"
          aria-label="Always approve this payee"
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            width: '20px', height: '20px', flexShrink: 0, padding: 0,
            border: 'none', background: 'transparent', color: 'var(--color-muted)',
            cursor: 'pointer', fontSize: '0.8rem', borderRadius: '4px',
          }}
        >
          <CheckCircleOutlined />
        </button>
      )}
      {onEdit && (
        // Revealed on hover via .ak-account-cell:hover in global.css, same
        // hover-reveal pattern as KvpCard's copy button — touch devices (no
        // hover capability) show it always through that rule's
        // @media (hover: none) branch.
        <button
          type="button"
          className="ak-account-cell-edit-btn"
          onClick={(e: MouseEvent) => { e.stopPropagation(); onEdit(); }}
          title="Edit this field"
          aria-label="Edit this field"
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            width: '20px', height: '20px', flexShrink: 0, padding: 0,
            border: 'none', background: 'transparent', color: 'var(--color-muted)',
            cursor: 'pointer', fontSize: '0.8rem', borderRadius: '4px',
          }}
        >
          <EditOutlined />
        </button>
      )}
    </span>
  );
}
