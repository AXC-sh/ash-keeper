import { useState } from 'preact/hooks';
import { Button, Dropdown, Drawer, Space } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useIsMobile } from './useIsMobile.js';
import { useSwipeToClose } from './useSwipeToClose.js';
import { CollapseChevron } from './ApiCallModal.jsx';
import { ManualMessageDialog } from './ManualMessageDialog.jsx';
import { ManualTransactionDialog } from './ManualTransactionDialog.jsx';
import type { ManualTxTemplate } from '../lib/manual-row.js';

// HDD-TODO #347 — Review/History's "Add Message" as a split button. The main
// part keeps opening ManualMessageDialog (SMS through the parser); the
// chevron lists saved manual-transaction templates plus "Raw transaction".
// Desktop: antd Dropdown menu. Mobile: a bottom Drawer with the same items.
// `onChanged` is the table's refresh(), called whenever a dialog closes —
// same as the old inline ManualMessageDialog wiring.
type Open = { kind: 'message' } | { kind: 'tx'; template: ManualTxTemplate | null } | null;

export function AddMessageButton({ onChanged, style }: { onChanged: () => void; style?: preact.JSX.CSSProperties }) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState<Open>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [templates, setTemplates] = useState<ManualTxTemplate[]>([]);
  const swipeScopeClass = useSwipeToClose(isMobile && sheetOpen, () => setSheetOpen(false));

  // Re-read on every open so a template saved a minute ago is listed.
  function loadTemplates() {
    fetch('/api/manual-tx-templates')
      .then(async (r) => { if (r.ok) setTemplates(await r.json()); })
      .catch(() => { /* list stays as-is; "Raw transaction" still works */ });
  }

  const pick = (template: ManualTxTemplate | null) => { setSheetOpen(false); setOpen({ kind: 'tx', template }); };
  const close = () => { setOpen(null); onChanged(); };

  const chevron = (
    <Button
      aria-label="More ways to add"
      icon={<CollapseChevron open={false} />}
      onClick={isMobile ? () => { loadTemplates(); setSheetOpen(true); } : undefined}
    />
  );

  return (
    <>
      <Space.Compact style={style}>
        <Button icon={<PlusOutlined />} onClick={() => setOpen({ kind: 'message' })}>
          Add Message
        </Button>
        {isMobile ? chevron : (
          <Dropdown
            trigger={['click']}
            placement="bottomRight"
            onOpenChange={(o: boolean) => { if (o) loadTemplates(); }}
            menu={{
              items: [
                ...templates.map((t) => ({ key: `t${t.id}`, label: <span dir="auto">{t.name}</span> })),
                ...(templates.length > 0 ? [{ type: 'divider' as const }] : []),
                { key: 'raw', label: 'Raw transaction' },
              ],
              onClick: ({ key }: { key: string }) =>
                pick(key === 'raw' ? null : templates.find((t) => `t${t.id}` === key) ?? null),
            }}
          >
            {chevron}
          </Dropdown>
        )}
      </Space.Compact>

      {isMobile && (
        <Drawer
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          placement="bottom"
          title="Add a transaction"
          size="60%"
          styles={{
            // Opaque for the same ghosting reason as ManualMessageDialog.
            section: { borderRadius: '16px 16px 0 0', backgroundColor: 'var(--color-surface)' },
            body: { paddingBottom: 'calc(20px + env(safe-area-inset-bottom))' },
          }}
          classNames={{ body: swipeScopeClass }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {templates.map((t) => (
              <Button key={t.id} block onClick={() => pick(t)}><span dir="auto">{t.name}</span></Button>
            ))}
            <Button block onClick={() => pick(null)}>Raw transaction</Button>
          </div>
        </Drawer>
      )}

      {open?.kind === 'message' && <ManualMessageDialog onClose={close} />}
      {open?.kind === 'tx' && <ManualTransactionDialog template={open.template} onClose={close} />}
    </>
  );
}
