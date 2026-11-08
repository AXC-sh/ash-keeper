import { useEffect, useState } from 'preact/hooks';
import { AUTO_APPROVE_CHANGED_EVENT } from '../lib/auto-approve-event.js';

// HDD-TODO #256 — alias ids that already have an Auto approve entry, so Review
// can hide "Always approve this payee" on them. Fetched once, re-fetched when
// the Settings pane changes an entry.
export function useAutoApproveAliasIds(): Set<number> {
  const [ids, setIds] = useState<Set<number>>(new Set());
  useEffect(() => {
    const load = () => {
      fetch('/api/auto-approve-rules')
        .then((r) => (r.ok ? r.json() : []))
        .then((rows: { accountOverrideId: number }[]) => setIds(new Set(rows.map((x) => x.accountOverrideId))))
        .catch(() => {});
    };
    load();
    window.addEventListener(AUTO_APPROVE_CHANGED_EVENT, load);
    return () => window.removeEventListener(AUTO_APPROVE_CHANGED_EVENT, load);
  }, []);
  return ids;
}
