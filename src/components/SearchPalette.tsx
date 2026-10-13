// #28 — global transaction search, opened by SearchButton.tsx (icon click
// or Cmd/Ctrl+K). Mirrors SettingsPopup.tsx's own Modal/Drawer + root
// ConfigProvider pattern: this is a globally-mounted overlay (AppLayout.astro),
// so it needs its own themed ConfigProvider rather than relying on some
// other antd component elsewhere on the page having rendered first (see
// SettingsPopup's comment on the same wrapper for why that ordering
// dependency is real, not defensive).
import { useEffect, useRef, useState, useMemo } from 'preact/hooks';
import { ConfigProvider, Modal, Drawer, Input, Empty, Tag, Spin } from 'antd';
import type { InputRef } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { useIsMobile } from './useIsMobile.js';
import { useFontSizePx } from './useFontSize.js';
import { buildAmoledTheme } from './antd-theme.js';
import { useBalanceObfuscation } from './useBalanceObfuscation.js';
import { maskAmount } from '../lib/obfuscate.js';
import { formatFriendlyDateTime } from '../lib/format-date.js';
import { requestJumpToRow } from './jumpToRow.js';

interface SearchResult {
  id: number;
  status: string;
  smsTs: string;
  smsBody: string;
  typeName: string | null;
  extractedAmount: string | null;
  extractedCurrency: string | null;
  extractedToAccount: string | null;
  resolvedFrom: string | null;
  resolvedTo: string | null;
}

// Mirrors IncomingMessageToast.tsx's identical map (status -> the tab/table
// that status's row lands on) — kept as its own local copy per that
// component's own stated reasoning (drift here would just mean a missing
// or wrong navigation target for one status, an independent, small failure
// mode, not worth a shared import). The search API
// (src/pages/api/messages/index.ts's SEARCHABLE_STATUSES) restricts results
// to exactly these statuses, so every result this component receives has an
// entry here in practice — the `tab` undefined branch in selectResult below
// is defensive, not expected to fire.
const STATUS_TO_TAB: Record<string, 'review' | 'history' | 'triage' | 'ignored'> = {
  pending_review: 'review',
  post_failed: 'review',
  approved: 'history',
  auto_approved: 'history',
  pending_triage: 'triage',
  ignored: 'ignored',
};

const STATUS_LABEL: Record<string, string> = {
  pending_review: 'Pending review',
  post_failed: 'Post failed',
  approved: 'Approved',
  auto_approved: 'Auto-approved',
  pending_triage: 'Triage',
  ignored: 'Ignored',
};

const STATUS_TAG_COLOR: Record<string, string> = {
  pending_review: 'processing',
  post_failed: 'error',
  approved: 'success',
  auto_approved: 'gold',
  pending_triage: 'default',
  ignored: 'default',
};

const DEBOUNCE_MS = 250;

interface Props {
  onClose: () => void;
  activeTab?: 'review' | 'history' | 'triage' | 'ignored';
}

export function SearchPalette({ onClose, activeTab }: Props) {
  const isMobile = useIsMobile();
  const fontSizePx = useFontSizePx();
  // #205 — see FireflyAccountSelect.tsx's #204 fix.
  const theme = useMemo(() => buildAmoledTheme(16, fontSizePx), [fontSizePx]);
  const obfuscateBalance = useBalanceObfuscation();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Guards against an earlier, slower request's response landing after a
  // newer one already did — fetch has no built-in cancel-and-replace here.
  const requestIdRef = useRef(0);
  // Input's own `autoFocus` prop loses a race against Modal/Drawer's
  // internal focus-trap (which focuses the Close button, or the panel
  // container itself, once its open transition settles) — that trap runs
  // *after* autoFocus's initial-paint focus and wins, so the first
  // keystroke(s) after opening land nowhere. Focusing explicitly from
  // afterOpenChange (fires once the open transition/focus-trap has
  // finished) sidesteps the race instead of guessing at a timeout.
  const inputRef = useRef<InputRef>(null);
  function focusInput(open: boolean) {
    if (open) inputRef.current?.focus();
  }

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const q = query.trim();
    if (!q) {
      setResults([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    debounceRef.current = setTimeout(() => {
      const thisRequest = ++requestIdRef.current;
      fetch(`/api/messages?q=${encodeURIComponent(q)}`)
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
        .then((rows: SearchResult[]) => {
          if (thisRequest !== requestIdRef.current) return;
          setResults(rows);
        })
        .catch(() => {
          if (thisRequest !== requestIdRef.current) return;
          setResults([]);
        })
        .finally(() => {
          if (thisRequest === requestIdRef.current) setLoading(false);
        });
    }, DEBOUNCE_MS);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [query]);

  function selectResult(result: SearchResult) {
    const tab = STATUS_TO_TAB[result.status];
    if (!tab) {
      onClose();
      return;
    }
    if (tab === activeTab) {
      // Already on the destination page — the table island is live and
      // subscribed, so use the same same-page pub-sub the toast's "Jump to
      // row" button uses (jumpToRow.ts), no navigation needed.
      requestJumpToRow(result.id);
      onClose();
      return;
    }
    // Different page: a full navigation is the only option (no shared
    // component tree across pages), so the cross-page half of
    // useJumpToRow.ts picks the id back up from this URL param once the
    // destination table mounts.
    window.location.href = `/${tab}?highlight=${result.id}`;
  }

  const title = (
    <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
      <SearchOutlined />
      Search transactions
    </span>
  );

  const body = (
    <div>
      <Input
        ref={inputRef}
        allowClear
        value={query}
        onChange={(e: Event) => setQuery((e.target as HTMLInputElement).value)}
        placeholder="SMS body, merchant, account, card, or type…"
        prefix={<SearchOutlined style={{ color: 'var(--color-muted)' }} />}
        style={{ marginBottom: '14px' }}
      />
      <div style={{ maxHeight: isMobile ? undefined : '420px', overflowY: 'auto' }}>
        {loading ? (
          <div style={{ textAlign: 'center', padding: '32px 0' }}>
            <Spin />
          </div>
        ) : query.trim() === '' ? (
          <p style={{ color: 'var(--color-muted)', fontSize: '0.85rem', textAlign: 'center', padding: '24px 0' }}>
            Start typing to search across Review, History, Triage, and Ignored.
          </p>
        ) : results.length === 0 ? (
          <Empty description="No matching transactions" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          results.map((r) => {
            const amount = r.extractedAmount
              ? (obfuscateBalance ? maskAmount(r.extractedAmount) : r.extractedAmount)
              : null;
            const parties = r.resolvedFrom || r.resolvedTo || r.extractedToAccount;
            return (
              <div
                key={r.id}
                role="button"
                tabIndex={0}
                onClick={() => selectResult(r)}
                onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Enter') selectResult(r); }}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  padding: '16px',
                  borderRadius: '6px',
                  border: '1px solid var(--color-border)',
                  marginBottom: '10px',
                  cursor: 'pointer',
                  background: 'rgba(19, 17, 16, 0.4)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flexWrap: 'wrap' }}>
                    <Tag color={STATUS_TAG_COLOR[r.status] ?? 'default'} style={{ margin: 0 }}>
                      {STATUS_LABEL[r.status] ?? r.status}
                    </Tag>
                    {r.typeName && (
                      <Tag color="var(--color-ember)" style={{ margin: 0, fontFamily: 'var(--font-mono)' }}>
                        {r.typeName}
                      </Tag>
                    )}
                  </span>
                  <span style={{ color: 'var(--color-muted)', fontSize: '0.75rem', flexShrink: 0 }}>
                    {formatFriendlyDateTime(r.smsTs)}
                  </span>
                </div>
                {(amount || parties) && (
                  <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem', color: 'var(--color-text)' }}>
                    {amount && <span>{amount}{r.extractedCurrency ? ` ${r.extractedCurrency}` : ''}</span>}
                    {parties && (
                      <span style={{ color: 'var(--color-muted)' }}>
                        {amount ? ' — ' : ''}
                        {r.resolvedFrom ?? '?'} → {r.resolvedTo ?? r.extractedToAccount ?? '?'}
                      </span>
                    )}
                  </div>
                )}
                <div
                  dir="auto"
                  className="ak-sms-text"
                  style={{
                    color: 'var(--color-muted)',
                    fontSize: '0.8rem',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                  }}
                >
                  {r.smsBody}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  if (isMobile) {
    return (
      <ConfigProvider theme={theme}>
        <Drawer
          open
          onClose={onClose}
          afterOpenChange={focusInput}
          placement="bottom"
          title={title}
          size="85%"
          styles={{
            // .ant-drawer-section carries colorBgElevated (translucent,
            // fine for a mask-dimmed centered Modal) — a flush bottom sheet
            // needs an opaque override or page content bleeds through. See
            // .claude/skills/antd-modal-mobile-bottom-sheet/SKILL.md.
            section: { backgroundColor: 'var(--color-surface)', borderRadius: '16px 16px 0 0', overflow: 'hidden' },
            body: { paddingBottom: 'calc(20px + env(safe-area-inset-bottom))' },
          }}
        >
          {body}
        </Drawer>
      </ConfigProvider>
    );
  }

  return (
    <ConfigProvider theme={theme}>
      <Modal
        open
        onCancel={onClose}
        afterOpenChange={focusInput}
        footer={null}
        title={title}
        width={640}
        style={{ marginTop: -60 }}
      >
        {body}
      </Modal>
    </ConfigProvider>
  );
}
