import { useState, useCallback } from 'preact/hooks';
import { useSSE, type SSEEvent } from './useSSE.js';

interface Props {
  initialPendingReviewCount: number;
  /** HDD-TODO — pin under the navbar on desktop (History). The wrapper always
   *  renders, even at zero height, so HistoryTable can observe it. */
  sticky?: boolean;
}

// Server-rendered initialPendingReviewCount and this component's first
// client render always agree (same value, no effect has run yet), so
// client:load is safe here — same reasoning as StatusCountBadge.
export function ReviewEmptyBanner({ initialPendingReviewCount, sticky }: Props) {
  const [count, setCount] = useState(initialPendingReviewCount);

  const refresh = useCallback(async () => {
    const res = await fetch('/api/messages?status=pending_review');
    const rows = res.ok ? (await res.json() as unknown[]) : [];
    setCount(rows.length);
  }, []);

  useSSE((ev: SSEEvent) => {
    if (ev.type === 'message:new' || ev.type === 'message:update') {
      void refresh();
    }
  });

  if (count > 0) return sticky ? <div id="ak-sticky-banner" class="ak-sticky-banner" /> : null;

  const banner = (
    <div style={{
      border: '1px solid var(--color-success)', borderRadius: '8px',
      padding: '14px 16px', marginBottom: sticky ? 0 : '20px',
      color: '#9fd08a', fontSize: '0.9rem', lineHeight: 1.4,
    }}>
      Review queue is empty — nothing waiting on you right now.
    </div>
  );
  return sticky
    ? <div id="ak-sticky-banner" class="ak-sticky-banner" style={{ paddingBottom: '20px' }}>{banner}</div>
    : banner;
}
