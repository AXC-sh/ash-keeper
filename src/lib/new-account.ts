// #259 — a Firefly account staged from the Review/History Edit popup's
// From/To picker and created on Save. One owner for the values the page
// sends and POST /api/firefly-accounts checks.
//
// Values are Firefly's own (app/Api/V1/Requests/Models/Account/StoreRequest.php,
// config/firefly.php accountRoles). liability_direction per Firefly's
// resources/lang/en_US/firefly.php: debit = "I owe this debt to somebody
// else", credit = "I am owed this debt".
export const LIABILITY_TYPES = ['debt', 'loan', 'mortgage'] as const;
export const LIABILITY_DIRECTIONS = ['debit', 'credit'] as const;
export const ASSET_ROLES = ['defaultAsset', 'savingAsset', 'sharedAsset', 'cashWalletAsset'] as const;

export type NewAccountSpec =
  | { kind: 'liability'; liabilityType: typeof LIABILITY_TYPES[number]; direction: typeof LIABILITY_DIRECTIONS[number]; currency: string }
  | { kind: 'asset'; role: typeof ASSET_ROLES[number]; currency: string };

export type NewAccountRequest = { name: string } & NewAccountSpec;

const MAX_NAME = 1024; // Firefly's own name rule: required|min:1|max:1024
const CURRENCY_RE = /^[A-Z]{3}$/;

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);

// Returns the parsed request, or an error string for a 400.
export function parseNewAccountRequest(body: unknown): NewAccountRequest | string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'Body must be a JSON object';
  const b = body as Record<string, unknown>;
  const allowed = b.kind === 'liability'
    ? ['name', 'kind', 'liabilityType', 'direction', 'currency']
    : b.kind === 'asset' ? ['name', 'kind', 'role', 'currency'] : null;
  if (!allowed) return 'kind must be "liability" or "asset"';
  const extra = Object.keys(b).filter((k) => !allowed.includes(k));
  if (extra.length) return `Unexpected field: ${extra.join(', ')}`;
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > MAX_NAME) return `name must be 1-${MAX_NAME} characters`;
  if (typeof b.currency !== 'string' || !CURRENCY_RE.test(b.currency)) return 'currency must be a 3-letter code';
  if (b.kind === 'liability') {
    if (!oneOf(LIABILITY_TYPES, b.liabilityType)) return `liabilityType must be one of ${LIABILITY_TYPES.join(', ')}`;
    if (!oneOf(LIABILITY_DIRECTIONS, b.direction)) return `direction must be one of ${LIABILITY_DIRECTIONS.join(', ')}`;
    return { name, kind: 'liability', liabilityType: b.liabilityType, direction: b.direction, currency: b.currency };
  }
  if (!oneOf(ASSET_ROLES, b.role)) return `role must be one of ${ASSET_ROLES.join(', ')}`;
  return { name, kind: 'asset', role: b.role, currency: b.currency };
}

// POST /api/v1/accounts body. No opening_balance: the account starts at 0 and
// the row being saved is its first transaction.
export function fireflyAccountPayload(req: NewAccountRequest): Record<string, string> {
  return req.kind === 'liability'
    ? { name: req.name, type: 'liability', liability_type: req.liabilityType, liability_direction: req.direction, currency_code: req.currency }
    : { name: req.name, type: 'asset', account_role: req.role, currency_code: req.currency };
}

// #262 — the kind group a live Firefly account `type` belongs to. Firefly
// keeps names unique only within a group (FireflyValidator::
// validateByAccountTypeString, config firefly.accountTypeByIdentifier), so an
// expense and a liability may share a name. GET /api/v1/accounts reports every
// debt/loan/mortgage/credit card as 'liabilities' (firefly-api-response-shape §2).
export type AccountKind = 'asset' | 'liability' | 'external' | 'other';
export function fireflyKind(type: string): AccountKind {
  if (type === 'asset') return 'asset';
  if (type === 'liabilities') return 'liability';
  if (type === 'expense' || type === 'revenue') return 'external';
  return 'other';
}

// #262 — a Firefly account id sent beside a picked name: a positive integer,
// or null/absent for a typed name. undefined = invalid (→ 400).
export function parsePickedId(v: unknown): number | null | undefined {
  if (v == null) return null;
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined;
}
