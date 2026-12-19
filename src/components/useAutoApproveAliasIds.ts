import { useEffect, useState } from 'preact/hooks';
import { AUTO_APPROVE_CHANGED_EVENT } from '../lib/auto-approve-event.js';

// HDD-TODO #256 — alias ids that already have an Auto approve entry, so Review
// can hide "Always approve this payee" on them. Fetched once, re-fetched when
// the Settings pane changes an entry.
export function useAutoApproveAliasIds(): Set<number> {
  const [ids, setIds] = useState<Set<number>>(new Set());
  useEffect(() => {
    const load = () => {
      // #278 — approve lives on the Rule: every SMS name (match id, what
      // AliasTrail.id holds) of a Rule with auto approve on.
      // #280: ?myAccount=0 — no wait on Firefly for a field this doesn't use.
      fetch('/api/rules?myAccount=0')
        .then((r) => (r.ok ? r.json() : []))
        .then((rows: { autoApprove: boolean; matches: { id: number }[] }[]) =>
          setIds(new Set(rows.filter((x) => x.autoApprove).flatMap((x) => x.matches.map((m) => m.id)))))
        .catch(() => {});
    };
    load();
    window.addEventListener(AUTO_APPROVE_CHANGED_EVENT, load);
    return () => window.removeEventListener(AUTO_APPROVE_CHANGED_EVENT, load);
  }, []);
  return ids;
}
