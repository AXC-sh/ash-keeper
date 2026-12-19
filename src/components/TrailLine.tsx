// HDD-TODO #256 — the "Aliased → Auto-tagged → Auto-approved" trail under the
// template name (Review, History and, via the shared Message Type column
// render, MobileCardList). Only steps that applied are shown.
import { Tooltip } from 'antd';

export interface TrailAlias { id: number | null; ruleId?: number | null; original: string; alias: string }
export interface TrailRow {
  status: string;
  extractedAmount: string | null;
  aliasedFrom?: TrailAlias | null;
  aliasedTo?: TrailAlias | null;
  autoTagged?: boolean;
  autoApproveRule?: { id: number; maxAmount: string | null; alias: string } | null;
  autoTagRule?: { fromAccount: string | null; toAccount: string | null; category: string | null; tags: string[] } | null;
}

// "Auto-approved by the entry for …" — also the History Status ✏️ tooltip (#275).
export function autoApproveEntryTip(rule: NonNullable<TrailRow['autoApproveRule']>, amount: string | null, currency: string | null): string {
  const cap = rule.maxAmount === null ? 'no limit' : `${amount ?? '?'} ≤ ${rule.maxAmount} ${currency ?? ''}`.trim();
  return `Auto-approved by the entry for ${rule.alias}, ${cap}`;
}

export function trailSteps(m: TrailRow, currency: string | null): { key: string; label: string; tip: string }[] {
  const steps: { key: string; label: string; tip: string }[] = [];
  const aliases = [m.aliasedFrom, m.aliasedTo].filter((a): a is TrailAlias => !!a);
  if (aliases.length) {
    steps.push({ key: 'aliased', label: 'Aliased', tip: aliases.map((a) => `${a.original} → ${a.alias}`).join('; ') });
  }
  if (m.autoTagged) {
    const r = m.autoTagRule;
    const tip = r
      ? `Rule: ${r.fromAccount ?? 'any'} → ${r.toAccount ?? 'any'}, ${[r.category, ...r.tags].filter(Boolean).join(', ')}`
      : 'Category/tags set by an Auto Tag rule';
    steps.push({ key: 'tagged', label: 'Auto-tagged', tip });
  }
  // An approved/edit_failed row keeps the rule id only after a History edit of
  // a row the rule posted (see messages.auto_approve_rule_id).
  const edited = m.status === 'approved' || m.status === 'edit_failed';
  if (m.autoApproveRule && (m.status === 'auto_approved' || edited)) {
    const tip = autoApproveEntryTip(m.autoApproveRule, m.extractedAmount, currency);
    steps.push(edited
      ? { key: 'approved', label: 'Auto-approved ✏️', tip: `${tip}\nEdited after auto-approval` }
      : { key: 'approved', label: 'Auto-approved', tip });
  }
  return steps;
}

export function TrailLine({ msg, currency }: { msg: TrailRow; currency: string | null }) {
  const steps = trailSteps(msg, currency);
  if (!steps.length) return null;
  return (
    <span data-testid="trail-line" style={{ fontSize: '0.75rem', color: 'var(--color-muted)' }}>
      {steps.map((s, i) => (
        <span key={s.key}>
          {i > 0 && ' → '}
          <Tooltip title={<span dir="auto" style={{ whiteSpace: 'pre-line' }}>{s.tip}</span>} trigger={['hover', 'click']}>
            <span data-testid={`trail-${s.key}`} style={{ cursor: 'help', textDecoration: 'underline dotted', textUnderlineOffset: '3px' }}>{s.label}</span>
          </Tooltip>
        </span>
      ))}
    </span>
  );
}
