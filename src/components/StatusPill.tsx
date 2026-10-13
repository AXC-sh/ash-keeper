import type { ComponentChildren } from 'preact';
import { MessageOutlined } from '@ant-design/icons';
import { Tooltip } from 'antd';

// HDD-TODO #186/#190 — shared between ReviewTable and HistoryTable, the
// only two tables with a Status column. Two related gaps fixed together:
//
// (#186) The "view SMS" icon (a bare <MessageOutlined onClick>) and the
// Status column's colored Tag ("pill", clickable to open ApiCallModal via a
// plain <span onClick>) were neither one a real <button> — so neither
// picked up #183's FAHEDPI button:not(.ant-btn) hover/focus/active rules in
// global.css, which only apply to actual <button> elements. Fixed by making
// both real <button> markup instead of adding any new CSS — reuses the
// existing centralized rule set exactly as that ticket intended, rather
// than duplicating it per-component.
//
// (#190) The status Tag itself had no border, reading as flat/blended
// against the table's translucent row background. STATUS_PILL_TAG_STYLE
// adds one, using the app's standard colorBorder/colorBorderSecondary value
// (#3a332c, antd-theme.ts) rather than a color-matched-per-variant border —
// consistent with every other bordered "well"/card surface in the app
// (KvpCard, SmsBodyModal's <pre> wells, etc.), all of which use this same
// literal value.
// Owner ask (2026-08) — the four possible labels (Approved/Auto/Edit
// failed/Deleted) vary enough in character count that the pills visibly
// jump in width column-to-column. minWidth + centered text gives every
// pill the same footprint regardless of label — sized to fit "EDIT
// FAILED" (the longest, uppercase) with its own padding, not just eyeballed.
export const STATUS_PILL_TAG_STYLE: preact.JSX.CSSProperties = {
  textTransform: 'uppercase',
  border: '1px solid var(--color-border)',
  minWidth: '96px',
  textAlign: 'center',
};

export function ViewSmsButton({ onClick }: { onClick: () => void }) {
  return (
    <Tooltip title="View SMS">
      <button
        type="button"
        aria-label="View SMS"
        onClick={onClick}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: '26px', height: '26px', padding: 0,
          border: 'none', borderRadius: '4px', background: 'transparent',
          color: 'var(--color-muted)', cursor: 'pointer', fontSize: '1rem',
        }}
      >
        <MessageOutlined />
      </button>
    </Tooltip>
  );
}

// Only used when the pill is actually clickable (hasApiCallData(msg) true in
// both callers) — a non-interactive Tag renders bare, same as before, since
// there's nothing to make focusable/hoverable if it does nothing on click.
//
// Owner-reported bug (2026-08) — this bare <button> had no CSS class, so it
// matched global.css's blanket button:not(.ant-btn):hover rule (a full
// opaque cream (#e8dfd0) fill), which was designed for plain icon buttons,
// not a button that just wraps an already-colored antd Tag — the opaque
// cream box clashed with the Tag's own success/gold/error/default color
// underneath it. Given its own class (ak-status-pill-btn), added to that
// rule's :not() exclusion list, with its own hover/active treatment in
// global.css that lifts/brightens the Tag itself instead of painting over
// it — see the rule's own comment there for the exact treatment.
export function StatusPillButton({ onClick, title, children }: {
  onClick: () => void;
  title: string;
  children: ComponentChildren;
}) {
  return (
    <button
      type="button"
      className="ak-status-pill-btn"
      onClick={onClick}
      title={title}
      style={{
        display: 'inline-flex', alignItems: 'center', padding: '2px',
        border: 'none', borderRadius: '4px', background: 'transparent', cursor: 'pointer',
      }}
    >
      {children}
    </button>
  );
}
