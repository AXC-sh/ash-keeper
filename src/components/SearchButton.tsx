import { useEffect, useState } from 'preact/hooks';
import { SearchOutlined } from '@ant-design/icons';
import { SearchPalette } from './SearchPalette.jsx';

interface Props {
  activeTab?: 'review' | 'history' | 'triage' | 'ignored';
}

// #28 — magnifying-glass search. Mirrors SettingsButton.tsx's item #29
// Cmd/Ctrl+, keybinding exactly: a global keydown listener (not scoped to
// this button, since the shortcut must fire regardless of what's focused)
// and the same icon-button color/padding/hover treatment as
// SettingsButton/BalanceObfuscationToggle, for a consistent top-bar icon
// vocabulary. Placed first in the icon group (before the balance-eye
// toggle) in AppLayout.astro.
export function SearchButton({ activeTab }: Props) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(true);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        title="Search (Ctrl/Cmd+K)"
        style={{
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
        <SearchOutlined />
      </button>
      {open && <SearchPalette onClose={() => setOpen(false)} activeTab={activeTab} />}
    </>
  );
}
