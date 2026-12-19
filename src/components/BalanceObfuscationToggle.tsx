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

  return (
    <button
      onClick={() => setBalanceObfuscation(!obfuscated)}
      title={obfuscated ? 'Show balances and amounts' : 'Hide balances and amounts'}
      aria-pressed={obfuscated}
      className="ak-header-icon-btn"
    >
      {obfuscated ? <EyeInvisibleOutlined /> : <EyeOutlined />}
    </button>
  );
}
