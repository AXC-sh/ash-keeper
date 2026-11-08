import { describe, it, expect } from 'vitest';
import { trailSteps } from './TrailLine.js';

const A = { id: 1, original: 'PERSON ORIGINAL', alias: 'SHOP ALIAS' };
const R = { alias: 'SHOP ALIAS', original: 'PERSON ORIGINAL' };
const base = { status: 'auto_approved', extractedAmount: '12.500' };

describe('trailSteps', () => {
  it('shows nothing when nothing applied', () => {
    expect(trailSteps({ ...base, status: 'approved' }, 'JOD')).toEqual([]);
  });
  it('lists only applied steps, in order, with tooltips', () => {
    const s = trailSteps({ ...base, aliasedTo: A, autoTagged: true, autoApproveRule: { id: 1, maxAmount: '15.000', ...R } }, 'JOD');
    expect(s.map((x) => x.label)).toEqual(['Aliased', 'Auto-tagged', 'Auto-approved']);
    expect(s[0].tip).toBe('PERSON ORIGINAL → SHOP ALIAS');
    expect(s[2].tip).toBe('Auto-approved by the entry for SHOP ALIAS, 12.500 ≤ 15.000 JOD');
  });
  it('says "no limit" for an uncapped entry', () => {
    const s = trailSteps({ ...base, aliasedFrom: A, autoApproveRule: { id: 1, maxAmount: null, ...R } }, 'JOD');
    expect(s[1].tip).toBe('Auto-approved by the entry for SHOP ALIAS, no limit');
  });
  it('Auto-approved needs both a rule-carrying status and the rule', () => {
    for (const status of ['auto_approved', 'approved', 'edit_failed']) {
      expect(trailSteps({ ...base, status, autoApproveRule: null }, 'JOD')).toEqual([]);
    }
    for (const status of ['post_failed', 'deleted', 'pending_review']) {
      expect(trailSteps({ ...base, status, autoApproveRule: { id: 1, maxAmount: null, ...R } }, 'JOD')).toEqual([]);
    }
  });
  it('auto_approved: plain step, no edit marker', () => {
    const [s] = trailSteps({ ...base, autoApproveRule: { id: 1, maxAmount: null, ...R } }, 'JOD');
    expect(s).toEqual({ key: 'approved', label: 'Auto-approved', tip: 'Auto-approved by the entry for SHOP ALIAS, no limit' });
  });
  // Owner decision: a rule-posted row edited in History.
  it('approved / edit_failed with the rule: ✏️ and an "Edited after auto-approval" tooltip line', () => {
    for (const status of ['approved', 'edit_failed']) {
      const [s] = trailSteps({ ...base, status, autoApproveRule: { id: 1, maxAmount: '15.000', ...R } }, 'JOD');
      expect(s).toEqual({
        key: 'approved', label: 'Auto-approved ✏️',
        tip: 'Auto-approved by the entry for SHOP ALIAS, 12.500 ≤ 15.000 JOD\nEdited after auto-approval',
      });
    }
  });
  // Review finding 1.
  it('both sides aliased: Auto-approved names the entry\'s own alias, not the To alias', () => {
    const from = { id: 2, original: 'MAIN CARD', alias: 'Household' };
    const s = trailSteps({ ...base, aliasedFrom: from, aliasedTo: A, autoApproveRule: { id: 1, maxAmount: null, alias: 'Household', original: 'MAIN CARD' } }, 'JOD');
    expect(s[1].tip).toBe('Auto-approved by the entry for Household, no limit');
  });
  it('Auto-tagged names the matched rule route and its category/tags', () => {
    const s = trailSteps({ ...base, status: 'approved', autoTagged: true, autoTagRule: { fromAccount: 'Household', toAccount: 'SHOP ALIAS', category: '🍽️ Takeout', tags: ['food'] } }, 'JOD');
    expect(s[0].tip).toBe('Rule: Household → SHOP ALIAS, 🍽️ Takeout, food');
  });
});
