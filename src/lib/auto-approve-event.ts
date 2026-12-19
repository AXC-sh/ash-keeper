// HDD-TODO #256 — cross-island signal for AccountCell's "Always approve this
// payee" icon (Review). Same idiom as account-override-event.ts: separate
// Preact roots, so a window CustomEvent opens Settings → Rules on that Rule's card
// (#278), its Auto approve prefilled.
export const AUTO_APPROVE_EVENT = 'ashkeeper:open-auto-approve';
// Fired by Settings → Rules after a change so Review's row action re-checks which SMS names have approve on.
export const AUTO_APPROVE_CHANGED_EVENT = 'ashkeeper:auto-approve-changed';

export interface AutoApproveEventDetail {
  // #278: the Rule the row's SMS name turns into (aliasedTo/From.ruleId) and its name.
  ruleId: number;
  alias: string;
  // The row's amount in the base currency, as the cap prefill; null = leave empty.
  maxAmount: string | null;
  token: number;
}

export function requestAutoApprove(detail: Omit<AutoApproveEventDetail, 'token'>) {
  window.dispatchEvent(new CustomEvent<AutoApproveEventDetail>(AUTO_APPROVE_EVENT, {
    detail: { ...detail, token: Date.now() },
  }));
}
