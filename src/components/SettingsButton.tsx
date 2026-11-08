import { useEffect, useState } from 'preact/hooks';
import { SettingOutlined } from '@ant-design/icons';
import { SettingsPopup, type SettingsPrefill } from './SettingsPopup.jsx';
import { ACCOUNT_OVERRIDE_EVENT, type AccountOverrideEventDetail } from '../lib/account-override-event.js';
import { FIREFLY_TOKEN_EVENT, type FireflyTokenEventDetail } from '../lib/firefly-auth.js';
import { AUTO_APPROVE_EVENT, type AutoApproveEventDetail } from '../lib/auto-approve-event.js';
import { AUTO_TAG_RULE_EVENT, type AutoTagRuleEventDetail } from '../lib/auto-tag-event.js';

export function SettingsButton() {
  const [open, setOpen] = useState(false);
  // HDD-TODO #155 — ONE slot for whichever open-and-prefill request
  // fired most recently: the From/To cells' ⇄ "override this account" icon,
  // or the Edit popup's Category/Tags ⚡. See SettingsPrefill's own comment
  // for why this is not one nullable state per source — that version shipped
  // and code review found that a stale account-override prefill permanently
  // shadowed every later ⚡, because this component is never unmounted when
  // Settings closes and nothing cleared the other slot.
  //
  // Not nulled after the popup consumes it: SettingsPopup only exists while
  // `open`, so every dispatch is a fresh mount that re-reads it. What DOES
  // have to clear it is a plain, prefill-less open — see the gear button and
  // the Ctrl+, handler below.
  const [prefill, setPrefill] = useState<SettingsPrefill | null>(null);

  // Item #29 — Cmd/Ctrl+, opens Settings from anywhere, mirroring the
  // native-app convention. Global listener rather than scoped to this
  // button since the shortcut should work regardless of what's focused.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        // Clears any leftover prefill — Ctrl+, means "just open Settings",
        // and without this it would reopen on whatever pane the last ⇄ or ⚡
        // asked for, re-prefilled with stale values.
        setPrefill(null);
        setOpen(true);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // HDD-TODO #155 — the inward-flowing half of the account-override-event
  // idiom (see that file's own comment): a table cell dispatches this,
  // Settings reacts by opening (or staying open) and jumping panes.
  useEffect(() => {
    function handleAccountOverride(e: Event) {
      setPrefill({ kind: 'account-override', detail: (e as CustomEvent<AccountOverrideEventDetail>).detail });
      setOpen(true);
    }
    window.addEventListener(ACCOUNT_OVERRIDE_EVENT, handleAccountOverride);
    return () => window.removeEventListener(ACCOUNT_OVERRIDE_EVENT, handleAccountOverride);
  }, []);

  // mirrors the listener above. The dispatching side closes the
  // Edit popup as it fires, so this never stacks Settings on top of another
  // Modal with two masks and two focus traps.
  useEffect(() => {
    function handleAutoTagRule(e: Event) {
      setPrefill({ kind: 'auto-tag', detail: (e as CustomEvent<AutoTagRuleEventDetail>).detail });
      setOpen(true);
    }
    window.addEventListener(AUTO_TAG_RULE_EVENT, handleAutoTagRule);
    return () => window.removeEventListener(AUTO_TAG_RULE_EVENT, handleAutoTagRule);
  }, []);

  // HDD-TODO #256 — Review's "Always approve this payee" icon; same one-slot prefill.
  useEffect(() => {
    function handleAutoApprove(e: Event) {
      setPrefill({ kind: 'auto-approve', detail: (e as CustomEvent<AutoApproveEventDetail>).detail });
      setOpen(true);
    }
    window.addEventListener(AUTO_APPROVE_EVENT, handleAutoApprove);
    return () => window.removeEventListener(AUTO_APPROVE_EVENT, handleAutoApprove);
  }, []);

  // HDD-TODO #229 — the toast's "Open Settings" button after a Firefly 401.
  // Unlike the table-cell sources, the toast (z-index 2000) stays clickable
  // above an already-open Settings, so this one CAN arrive while mounted:
  // the key on <SettingsPopup> below remounts it on the new token so the
  // initial-pane + focus logic runs again.
  useEffect(() => {
    function handleFireflyToken(e: Event) {
      setPrefill({ kind: 'firefly-token', detail: (e as CustomEvent<FireflyTokenEventDetail>).detail });
      setOpen(true);
    }
    window.addEventListener(FIREFLY_TOKEN_EVENT, handleFireflyToken);
    return () => window.removeEventListener(FIREFLY_TOKEN_EVENT, handleFireflyToken);
  }, []);

  return (
    <>
      <button
        onClick={() => { setPrefill(null); setOpen(true); }}
        title="Settings (Ctrl/Cmd+,)"
        style={{
          marginLeft: 'auto',
          background: 'none',
          border: 'none',
          color: 'var(--color-muted)',
          cursor: 'pointer',
          fontSize: '1.1rem',
          padding: '16px 8px',
          lineHeight: 1,
          transition: 'color 0.15s',
          display: 'inline-flex',
          alignItems: 'center',
        }}
        onMouseOver={(e: MouseEvent) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--color-text)'; }}
        onMouseOut={(e: MouseEvent) => { (e.currentTarget as HTMLButtonElement).style.color = 'var(--color-muted)'; }}
      >
        {/* Item #32 — reuses the same SettingOutlined icon as the per-bank
            card-mapping gear in SettingsPopup's Banks pane, instead of the
            unicode "⚙" glyph, for a consistent icon vocabulary. */}
        <SettingOutlined />
      </button>
      {open && (
        <SettingsPopup key={prefill?.detail.token} onClose={() => setOpen(false)} prefill={prefill} />
      )}
    </>
  );
}
