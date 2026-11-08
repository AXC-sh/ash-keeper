// #267 — fired after an account is really created in Firefly (staged-accounts.ts) so every
// client-side copy of the account list (the From/To kind labels, an open picker) refetches.
export const FIREFLY_ACCOUNTS_CHANGED_EVENT = 'ashkeeper:firefly-accounts-changed';
