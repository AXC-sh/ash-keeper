// HDD-TODO #243 — " • Transfer" / " • Pick direction" after a message-type
// name on Review/History rows whose template is dynamic or overridden.
// Same muted " • Direction" pattern as the Settings → Banks cards.
import { Select } from 'antd';

export type DecidedFields = {
  decidedDirection?: 'withdrawal' | 'deposit' | 'transfer' | null;
  directionSource?: 'template' | 'dynamic' | 'override';
  // Firefly's accounts could not be read for this row (down, slow, unconfigured).
  directionUnknown?: boolean;
};

export type EditDirection = 'auto' | 'withdrawal' | 'deposit' | 'transfer';

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// true = dynamic template with nothing decided: Approve must wait for a pick.
// An unknown row is not undecidable: the backend decides (or refuses) on Approve.
export const needsDirectionPick = (m: DecidedFields) =>
  m.directionSource === 'dynamic' && !m.decidedDirection && !m.directionUnknown;

const MUTED = { color: 'var(--color-muted)', fontSize: '0.8rem' };

export function DirectionSuffix({ msg }: { msg: DecidedFields }) {
  if (msg.directionSource !== 'dynamic' && msg.directionSource !== 'override') return null;
  if (msg.directionSource === 'dynamic' && !msg.decidedDirection && msg.directionUnknown) {
    return <span data-testid="direction-suffix" style={MUTED}> • Firefly unreachable</span>;
  }
  if (needsDirectionPick(msg)) {
    // antd's computed colorWarning (the theme sets no custom one).
    return <span data-testid="direction-suffix" style={{ color: 'var(--ant-color-warning, #d89614)' }}> • Pick direction</span>;
  }
  return <span data-testid="direction-suffix" style={MUTED}> • {cap(msg.decidedDirection!)}</span>;
}

// Initial Edit-popup value: the row's own override, else automatic.
export const editDirectionFor = (m: DecidedFields): EditDirection =>
  m.directionSource === 'override' && m.decidedDirection ? m.decidedDirection : 'auto';

// Edit popup's Direction field (Review and History), dynamic templates only.
export function DirectionSelect({ target, value, onChange }: {
  target: DecidedFields | null;
  value: EditDirection;
  onChange: (v: EditDirection) => void;
}) {
  const auto = target?.directionSource !== 'dynamic'
    ? 'from accounts'
    : target.decidedDirection ? cap(target.decidedDirection) : target.directionUnknown ? 'Firefly unreachable' : 'undecided';
  return (
    <div>
      <label style={{ display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '4px' }}>Direction</label>
      <Select
        data-testid="edit-direction"
        aria-label="Direction"
        style={{ width: '100%' }}
        value={value}
        onChange={onChange}
        options={[
          { value: 'auto', label: `Automatic (${auto})` },
          { value: 'withdrawal', label: 'Withdrawal' },
          { value: 'deposit', label: 'Deposit' },
          { value: 'transfer', label: 'Transfer' },
        ]}
      />
    </div>
  );
}
