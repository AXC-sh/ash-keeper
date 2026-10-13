import { EyeOutlined, EyeInvisibleOutlined } from '@ant-design/icons';
import { useBalanceObfuscation, setBalanceObfuscation } from './useBalanceObfuscation.js';

// HDD-TODO #2 — eye toggle next to SettingsButton in the top bar. Same
// icon-button treatment (color/padding/hover) as SettingsButton.tsx, kept
// as its own island rather than folded into that component so the two
// stay independently testable/composable — mirrors NavUnreadDots sitting
// alongside SettingsButton as its own small island rather than growing an
// existing one.
export function BalanceObfuscationToggle() {
  const obfuscated = useBalanceObfuscation();
  const idleColor = obfuscated ? 'var(--color-ember)' : 'var(--color-muted)';

  return (
    <button
      onClick={() => setBalanceObfuscation(!obfuscated)}
      title={obfuscated ? 'Show balances and amounts' : 'Hide balances and amounts'}
      aria-pressed={obfuscated}
      style={{
        background: 'none',
        border: 'none',
        color: idleColor,
        cursor: 'pointer',
        fontSize: '1.1rem',
        padding: '16px 8px',
        lineHeight: 1,
        transition: 'color 0.15s',
        display: 'inline-flex',
        alignItems: 'center',
      }}
      onMouseOver={(e: MouseEvent) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--color-text)'; }}
      onMouseOut={(e: MouseEvent) => { (e.currentTarget as HTMLButtonElement).style.color = idleColor; }}
    >
      {obfuscated ? <EyeInvisibleOutlined /> : <EyeOutlined />}
    </button>
  );
}
