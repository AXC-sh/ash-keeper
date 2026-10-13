import { useState, useCallback } from 'preact/hooks';
import { useSSE, type SSEEvent } from './useSSE.js';

interface Props {
  statuses: string[];
  initialCount: number;
}

// Fixes a real staleness bug found in the Playwright pass: the
// heading count badge on Review and History used to be rendered once,
// server-side — so it never reflected approve/reject actions or new webhook
// arrivals until a full page reload, even though the table itself updated
// live via SSE. Hydrating just the count (not the whole heading) keeps the
// rest of the heading zero-JS per CLAUDE.md's layout-chrome rule.
export function StatusCountBadge({ statuses, initialCount }: Props) {
  const [count, setCount] = useState(initialCount);

  const refresh = useCallback(async () => {
    const results = await Promise.all(
      statuses.map((s) => fetch(`/api/messages?status=${s}`)),
    );
    const bodies = await Promise.all(
      results.map((r) => (r.ok ? r.json() as Promise<unknown[]> : Promise.resolve([]))),
    );
    setCount(bodies.reduce((sum, rows) => sum + rows.length, 0));
  }, [statuses.join(',')]);

  useSSE((ev: SSEEvent) => {
    if (ev.type === 'message:new' || ev.type === 'message:update') {
      void refresh();
    }
  });

  if (count === 0) return null;

  return (
    <span style={{
      marginLeft: '8px', background: 'var(--color-border)', color: 'var(--color-muted)',
      borderRadius: '12px', padding: '2px 10px', fontSize: '0.75rem', fontWeight: 700,
    }}>
      {count}
    </span>
  );
}
