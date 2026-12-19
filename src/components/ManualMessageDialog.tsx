import { useState, useEffect } from 'preact/hooks';
import { Modal, Drawer, DatePicker } from 'antd';
import type { Dayjs } from 'dayjs';
import { CloseOutlined, PlusOutlined } from '@ant-design/icons';
import { useIsMobile } from './useIsMobile.js';
import { useSwipeToClose } from './useSwipeToClose.js';
import { selectChevronStyle } from './select-style.js';

interface Bank {
  slug: string;
  displayName: string;
}

interface MessageType {
  id: number;
  name: string;
}

interface ManualIngestResult {
  outcome: 'duplicate' | 'ignored' | 'pending_triage' | 'pending_review' | 'auto_approved';
  messageId?: number;
  typeId?: number;
}

// New finding #6/#7 — hand-enter a bank + SMS pair (an SMS Tasker missed,
// for instance) and run it through the real classification pipeline via
// POST /api/manual-message -> ingest({ isManual: true }). This is real
// data, not a throwaway test: normal dedup applies, and a matched
// auto_approve type posts to Firefly for real, exactly like a webhook
// message. Self-contained (fetches its own banks/types) so it can be
// mounted from any page without the caller pre-loading that state.
export function ManualMessageDialog({ onClose }: { onClose: () => void }) {
  const isMobile = useIsMobile();
  const swipeScopeClass = useSwipeToClose(isMobile, onClose); // HDD-TODO #49 — mounted only while open
  const [banks, setBanks] = useState<Bank[]>([]);
  const [types, setTypes] = useState<MessageType[]>([]);
  const [bankSlug, setBankSlug] = useState('');
  const [sms, setSms] = useState('');
  const [date, setDate] = useState<Dayjs | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ManualIngestResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetch('/api/banks'), fetch('/api/message-types')])
      .then(async ([r1, r2]) => {
        if (cancelled) return;
        if (r1.ok) {
          const bs: Bank[] = await r1.json();
          setBanks(bs);
          setBankSlug(bs[0]?.slug ?? '');
        }
        if (r2.ok) setTypes(await r2.json());
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  async function handleSubmit() {
    if (!bankSlug || !sms.trim()) return;
    setSubmitting(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch('/api/manual-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // #277 — ts only when the Date field is filled; the typed wall-clock is
        // Amman time, in the smsTs convention (manual-ts-offset-convention).
        body: JSON.stringify({ bank: bankSlug, sms, ...(date && { ts: `${date.format('YYYY-MM-DDTHH:mm')}:00+03:00` }) }),
      });
      if (!res.ok) {
        setError(await res.text());
        return;
      }
      setResult(await res.json());
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  }

  const matchedType = result?.typeId ? types.find(t => t.id === result.typeId) : null;

  const title = <span style={{ fontFamily: 'var(--font-mono)' }}>Add a manual message</span>;

  const body = (
    <>
      <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: '0 0 16px' }}>
        Hand-enter a bank + SMS pair (for an SMS Tasker missed, for instance) and run it
        through the real classification pipeline — same rules as a genuine webhook message,
        tagged <strong style={{ color: 'var(--color-text)' }}>MANUAL</strong> in Triage/Review/History
        for provenance. A matched auto-approve type posts to Firefly for real, exactly like
        any other message.
      </p>

      <div style={{ marginBottom: '12px' }}>
          <label style={{ display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '4px' }}>
            Bank
          </label>
          <select
            value={bankSlug}
            onChange={(e: Event) => setBankSlug((e.target as HTMLSelectElement).value)}
            disabled={banks.length === 0}
            style={selectChevronStyle({
              width: '100%', boxSizing: 'border-box',
              background: '#0a0908', border: '1px solid var(--color-border)', borderRadius: '4px',
              padding: '8px 10px', color: 'var(--color-text)', fontSize: '0.875rem',
            })}
          >
            {banks.map(b => <option key={b.slug} value={b.slug}>{b.displayName}</option>)}
          </select>
        </div>

        <div style={{ marginBottom: '16px' }}>
          <label style={{ display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '4px' }}>
            SMS body
          </label>
          <textarea
            value={sms}
            dir="auto"
            className="ak-sms-text"
            onInput={(e: Event) => setSms((e.target as HTMLTextAreaElement).value)}
            placeholder="e.g. A Trx using Card XXXX1234 for JOD 42.500 at SUPERMART"
            rows={4}
            style={{
              width: '100%', boxSizing: 'border-box',
              background: '#0a0908', border: '1px solid var(--color-border)', borderRadius: '4px',
              padding: '8px 10px', color: 'var(--color-text)', fontSize: '0.875rem', resize: 'vertical',
            }}
          />
        </div>

        <div style={{ marginBottom: '16px' }}>
          <label style={{ display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '4px' }}>
            Date
          </label>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 12px' }}>
            <DatePicker
              showTime={{ format: 'HH:mm' }}
              format="YYYY-MM-DD HH:mm"
              placeholder="YYYY-MM-DD HH:mm"
              value={date}
              onChange={(d: Dayjs | null) => setDate(d)}
              classNames={{ popup: { root: isMobile ? 'ak-datetime-phone' : undefined } }}
              style={{ width: '220px' }}
            />
            <span style={{ color: 'var(--color-muted)', fontSize: '0.75rem' }}>(empty = from the SMS, else now)</span>
          </div>
        </div>

        {error && (
          <p style={{ color: '#c05040', fontSize: '0.8rem', margin: '0 0 12px' }}>{error}</p>
        )}

        {result && (
          <div style={{
            background: '#0a0908', border: '1px solid var(--color-border)', borderRadius: '6px',
            padding: '12px 14px', marginBottom: '16px', fontSize: '0.8rem', color: 'var(--color-text)',
          }}>
            {result.outcome === 'duplicate' && 'Duplicate — an identical message already exists.'}
            {result.outcome === 'ignored' && 'Ignored — matched an ignore rule.'}
            {result.outcome === 'pending_triage' && 'No message type matched — landed in Triage.'}
            {result.outcome === 'pending_review' && (
              <>Matched type <strong>{matchedType?.name ?? `#${result.typeId}`}</strong> — landed in Review.</>
            )}
            {result.outcome === 'auto_approved' && (
              <>Matched type <strong>{matchedType?.name ?? `#${result.typeId}`}</strong> — auto-approved and posted to Firefly.</>
            )}
          </div>
        )}

        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
          <button onClick={onClose} style={{
            padding: '8px 16px', border: '1px solid var(--color-border)', borderRadius: '4px',
            background: 'transparent', color: 'var(--color-muted)', cursor: 'pointer', fontSize: '0.875rem',
            display: 'inline-flex', alignItems: 'center', gap: '6px',
          }}>
            <CloseOutlined /> Close
          </button>
          <button
            onClick={() => void handleSubmit()}
            disabled={submitting || !bankSlug || !sms.trim()}
            style={{
              padding: '8px 16px', border: '1px solid var(--color-ember)', borderRadius: '4px',
              background: submitting ? '#3a2a10' : 'var(--color-ember)', color: 'var(--color-bg)',
              cursor: (submitting || !bankSlug || !sms.trim()) ? 'not-allowed' : 'pointer',
              fontSize: '0.875rem', fontWeight: 500,
              opacity: (submitting || !bankSlug || !sms.trim()) ? 0.6 : 1,
              display: 'inline-flex', alignItems: 'center', gap: '6px',
            }}
          >
            <PlusOutlined /> {submitting ? 'Adding…' : 'Add message'}
          </button>
        </div>
    </>
  );

  if (isMobile) {
    return (
      <Drawer
        open
        onClose={onClose}
        placement="bottom"
        title={title}
        size="60%"
        styles={{
          // colorBgElevated is intentionally translucent for a centered
          // desktop Modal dimmed by its mask — same token Drawer's panel
          // uses, so it ghosts against page content once flush to the
          // viewport bottom unless forced opaque here.
          section: { borderRadius: '16px 16px 0 0', backgroundColor: 'var(--color-surface)' },
          body: { paddingBottom: 'calc(20px + env(safe-area-inset-bottom))' },
        }}
        classNames={{ body: swipeScopeClass }}
      >
        {body}
      </Drawer>
    );
  }

  return (
    <Modal open onCancel={onClose} footer={null} title={title} width={560}>
      {body}
    </Modal>
  );
}
