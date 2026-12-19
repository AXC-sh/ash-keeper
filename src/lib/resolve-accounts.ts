export interface AccountResolutionMessage {
  bankSlug: string;
  extractedCard: string | null;
  extractedFromAccount: string | null;
  extractedToAccount: string | null;
}

export interface AccountResolutionType {
  fromAccount: string | null;
  toAccount: string | null;
  cardResolvesSide: 'source' | 'destination' | 'none';
  // HDD-TODO #204 — gates the deposit-only from_account literal fallback.
  // HDD-TODO #243 — 'dynamic' resolves like a non-deposit (no literal From):
  // the direction is decided from these names, so they can't depend on it.
  direction: 'withdrawal' | 'deposit' | 'transfer' | 'dynamic';
  // #262 — Firefly ids of fromAccount/toAccount when picked from the live list.
  fromAccountId?: number | null;
  toAccountId?: number | null;
}

// identifier holds either a card's last 4 digits (kind='card') or a raw/
// masked account number (kind='account') — see card_accounts' own comment
// in schema.ts for why the table (and this mapping shape) is shared rather
// than split into two.
//
// HDD-TODO #117 — accountName widened to nullable: a row can now either
// point directly at a Firefly account name (accountName set) or chain to
// another card_accounts row (targetMappingId set, only present on
// StoredCardMapping below — a raw CardMapping handed to resolveAccounts()
// directly is assumed already resolved to its final name). Breaking change
// to an already-exported interface — grepped every direct reader before
// merging (TypeBuilder.tsx/SettingsPopup.tsx declare their own local,
// unrelated CardMapping shape, not this one).
export interface CardMapping {
  bankSlug: string;
  kind: 'card' | 'account';
  identifier: string;
  accountName: string | null;
  // #262 — Firefly id of accountName when picked from the live list.
  accountId?: number | null;
}

// A card_accounts row as actually stored — adds the id/targetMappingId
// needed to walk a chain. Every real caller of resolveMessageAccounts/
// attachResolvedFrom/attachResolvedTo passes rows of this shape (a plain
// db.select().from(cardAccounts).all()); the plain CardMapping stays the
// minimal shape resolveAccounts() itself needs at its frozen, directly-
// unit-tested boundary.
export interface StoredCardMapping extends CardMapping {
  id: number;
  targetMappingId: number | null;
}

export interface ResolvedAccounts {
  source: string | null;
  destination: string | null;
}

// #262 — each side's Firefly id rides with the name that set it (null = post by name).
export interface ResolvedAccountIds {
  sourceId: number | null;
  destinationId: number | null;
}

// HDD-TODO #154, #278 — one alias: a Rule match (rule_matches row) joined to
// its Rule (rules row). Built by loadAliases (rules.ts); kept as plain fields
// so unit tests can pass bare pairs. id is the match's id, ruleId its Rule's.
export interface AccountOverrideRow {
  // Present on every real DB row; optional so unit tests can pass bare pairs.
  id?: number;
  ruleId?: number;
  // The SMS name (rule_matches.sms_name).
  originalAccountName: string;
  // The Rule's account name (rules.account_name).
  overrideAccountName: string;
  // #262 — the target's Firefly id when it was picked from the live list.
  overrideAccountId?: number | null;
  // #278 Q9 — set when the SMS name holds a {token} of the Tokens list.
  pattern?: RegExp | null;
}

// Tier "final" — applied after every existing tier (0-4), independently per
// side. Trimmed on both sides, case-sensitive. A null accountName (an
// explicit fails-loud override/broken chain from an earlier tier) is passed
// through unchanged — there is nothing to redirect. Not a competing tier: it
// never changes *whether* a side resolved, only *what name* an
// already-resolved side redirects to.
// #278 Q9 (owner): an exact SMS name wins; otherwise the oldest
// (lowest id — callers pass matches in id order) token pattern that matches.
// HDD-TODO #256 — returns the matched alias row (or null) rather than the
// redirected name, so resolveMessageAccounts can report which alias applied
// on each side (auto-approve and the Review/History trail key on it).
function findAccountOverride<O extends AccountOverrideRow>(accountName: string | null, overrides: O[]): O | null {
  if (accountName === null) return null;
  const trimmed = accountName.trim();
  return overrides.find((o) => !o.pattern && o.originalAccountName.trim() === trimmed)
    ?? overrides.find((o) => o.pattern?.test(trimmed))
    ?? null;
}

// Defensive guard only, not real cycle detection — card_accounts has no
// edit/PUT route today (create-only), so a genuine cycle can't be
// constructed via the existing write path. If edit capability is ever
// added to card_accounts, real cycle detection becomes mandatory; this
// guard exists purely so a future edit route (or a hand-edited DB row)
// can't hang resolution in an infinite loop in the meantime.
const MAX_MAPPING_CHAIN_DEPTH = 10;

// Walks targetMappingId starting at startId until landing on a row whose
// accountName is set (returns that name), or gives up — either the chain
// is broken (a targetMappingId that doesn't resolve to any row) or it
// exceeds MAX_MAPPING_CHAIN_DEPTH — and returns null in both cases. The
// caller (resolveMessageAccounts) treats a null result as an explicit
// override, not "no mapping matched" — see that function's own comment
// for why a broken chain fails loud instead of silently falling through
// to a type's static fallback.
export function resolveMappingChain(mappings: StoredCardMapping[], startId: number): string | null {
  return finalMappingRow(mappings, startId)?.accountName ?? null;
}

// #262 — the Firefly id the chain's final row was picked with (null: none).
export function resolveMappingChainId(mappings: StoredCardMapping[], startId: number): number | null {
  return finalMappingRow(mappings, startId)?.accountId ?? null;
}

function finalMappingRow(mappings: StoredCardMapping[], startId: number): StoredCardMapping | null {
  let currentId: number | null = startId;
  for (let depth = 0; depth < MAX_MAPPING_CHAIN_DEPTH; depth++) {
    if (currentId === null) return null;
    const row = mappings.find((m) => m.id === currentId);
    if (!row) return null;
    if (row.accountName !== null) return row;
    currentId = row.targetMappingId;
  }
  return null; // depth exceeded — likely a cycle or an unreasonably long chain
}

// Single source of truth for the source/destination account a message
// actually posts to Firefly under. Used by attemptFireflyPost (actions.ts)
// to build the real payload, and by the Review/History/Triage/Ignored
// table queries to display the effective "From"/"To" accounts — these must
// never drift out of sync, since a display-only reimplementation of this
// logic would silently go stale the next time card_accounts resolution
// changes (already a known landmine — see ashkeeper-backend.md).
//
// Side is now implicit in which field was tagged (from_account always
// resolves source, to_account always resolves destination) rather than a
// per-type accountResolvesSide dropdown (dropped in HDD-TODO
// #36) — a type can't misconfigure the side anymore, only whether it
// tags the field at all.
//
// Precedence per side, highest to lowest:
//   0. a per-message manual override (manualFromAccount/manualToAccount or
//      their *MappingId counterpart — HDD-TODO #133), set via the
//      Edit-extracted-fields popup. Checked independently per side in
//      resolveMessageAccounts, before any of tiers 1-4 below — see that
//      function's own comment for the exact fall-through semantics.
//   1. cardResolvesSide + a card mapping (unchanged from before the rename)
//   2. from_account/to_account + a matching card_accounts row
//   3. to_account literal fallback (only destination — only when nothing
//      above already set it; mirrors the old extractedMerchant fallback)
//   3b. from_account literal fallback — DEPOSITS ONLY (HDD-TODO #204): a
//      captured merchant name becomes the source, outranking the type's
//      static fromAccount. Firefly looks a deposit's source_name up only
//      among revenue/loan/debt/mortgage/cash accounts (never expense) and
//      auto-creates a revenue account when missing. Withdrawals/transfers
//      never get this: their from_account capture is the owner's masked
//      asset account number, and Firefly cannot auto-create asset accounts.
//   4. the type's static fromAccount/toAccount column (itself possibly
//      resolved through a live mapping reference — see
//      resolveEffectiveStaticAccounts)
// After tiers 0-4 above decide a side's name, a global alias (Rule SMS name)
// redirect (HDD-TODO #154, #278) is applied as a final step — not a competing
// tier, a post-hoc "account X is always actually account Y" safety net that
// applies regardless of which tier produced X. See findAccountOverride.
// Outside deposits, from_account has no literal fallback (unlike to_account) — this
// preserves a real, unexamined pre-existing gap: Cliq (type id 12)'s
// `account` capture never actually matched a card_accounts row (different
// masked-number digit grouping than the one mapping that exists), so its
// source has always silently stayed on the static 'Home Account' fallback. That
// behavior is carried forward here, not fixed — see HDD-TODO #36 report.
//
// A mapping arg whose accountName is null (a matched row that turned out
// to be an unresolvable chain pointer — see resolveMessageAccounts) is
// still treated as a match here: the affected side is explicitly set to
// null rather than left on a lower-precedence fallback. This function's
// own signature is frozen (directly unit-tested) — callers are
// responsible for pre-resolving a mapping to its final accountName (or
// null) before calling in; this function does not itself walk chains.
export function resolveAccounts(
  msg: AccountResolutionMessage,
  type: AccountResolutionType,
  cardMapping: CardMapping | undefined,
  fromAccountMapping: CardMapping | undefined,
  toAccountMapping: CardMapping | undefined,
): ResolvedAccounts & ResolvedAccountIds {
  let source = type.fromAccount;
  let destination = type.toAccount;
  // #262 — every assignment below sets the side's id from the same source as its name.
  let sourceId = type.fromAccountId ?? null;
  let destinationId = type.toAccountId ?? null;

  // HDD-TODO #101 — tier 1 (cardResolvesSide) outranks tier 2 (from_account/
  // to_account tag mapping) per this function's own precedence comment
  // above. Track which side(s) tier 1 already claimed so tier 2 below only
  // fills in a side tier 1 left untouched, instead of unconditionally
  // overwriting it.
  let sourceClaimedByCard = false;
  let destinationClaimedByCard = false;

  if (msg.extractedCard && type.cardResolvesSide !== 'none' && cardMapping) {
    if (type.cardResolvesSide === 'source') { source = cardMapping.accountName; sourceId = cardMapping.accountId ?? null; sourceClaimedByCard = true; }
    else if (type.cardResolvesSide === 'destination') { destination = cardMapping.accountName; destinationId = cardMapping.accountId ?? null; destinationClaimedByCard = true; }
  }

  if (msg.extractedFromAccount && fromAccountMapping && !sourceClaimedByCard) {
    source = fromAccountMapping.accountName;
    sourceId = fromAccountMapping.accountId ?? null;
  } else if (msg.extractedFromAccount && type.direction === 'deposit' && !sourceClaimedByCard) {
    source = msg.extractedFromAccount;
    sourceId = null;
  }

  if (msg.extractedToAccount) {
    if (toAccountMapping && !destinationClaimedByCard) {
      destination = toAccountMapping.accountName;
      destinationId = toAccountMapping.accountId ?? null;
    } else if (!destinationClaimedByCard && !destination) {
      // Item 9.8 — a card/account-resolved or type-configured destination
      // always wins; the extracted to_account literal is only a fallback
      // for the common case (a card purchase whose type has no static
      // toAccount configured and no mapping match).
      destination = msg.extractedToAccount;
      destinationId = null;
    }
  }

  return { source, destination, sourceId, destinationId };
}

// Resolves a type's static from/to fields (tier 4): the plain text field
// wins if set; otherwise, if a live mapping-id reference is set, follows
// it through resolveMappingChain. Exported so actions.ts's
// buildFireflyPayloadForMessage uses the identical logic — single source
// of truth per this file's own "must never drift" comment above.
export function resolveEffectiveStaticAccounts(
  type: {
    fromAccount: string | null;
    toAccount: string | null;
    fromAccountMappingId: number | null;
    toAccountMappingId: number | null;
    fromAccountId?: number | null;
    toAccountId?: number | null;
  },
  mappings: StoredCardMapping[],
): { fromAccount: string | null; toAccount: string | null; fromAccountId: number | null; toAccountId: number | null } {
  const side = (name: string | null, id: number | null | undefined, mappingId: number | null) =>
    name != null ? { name, id: id ?? null }
      : mappingId != null ? { name: resolveMappingChain(mappings, mappingId), id: resolveMappingChainId(mappings, mappingId) }
      : { name: null, id: null };
  const from = side(type.fromAccount, type.fromAccountId, type.fromAccountMappingId);
  const to = side(type.toAccount, type.toAccountId, type.toAccountMappingId);
  return { fromAccount: from.name, toAccount: to.name, fromAccountId: from.id, toAccountId: to.id };
}

export interface RowForResolution {
  bankSlug: string;
  extractedCard: string | null;
  extractedFromAccount: string | null;
  extractedToAccount: string | null;
  // From a left join against message_types — null when the row has no
  // typeId (e.g. every Triage row, by definition unclassified).
  typeFromAccount: string | null;
  typeToAccount: string | null;
  typeCardResolvesSide: 'source' | 'destination' | 'none' | null;
  // HDD-TODO #204 — null whenever the row has no type.
  typeDirection: 'withdrawal' | 'deposit' | 'transfer' | 'dynamic' | null;
  // HDD-TODO #117 — the type's live mapping references, feeding tier-4
  // resolution via resolveEffectiveStaticAccounts. Also null whenever the
  // row has no type (same as the fields above).
  typeFromAccountMappingId: number | null;
  typeToAccountMappingId: number | null;
  // #262 — the type's picked Firefly ids for typeFromAccount/typeToAccount.
  // Optional so hand-built rows (tests) need not carry them.
  typeFromAccountId?: number | null;
  typeToAccountId?: number | null;
  // HDD-TODO #133 — per-message tier-0 override, independent of typeId
  // (unlike the type* fields above, these are never null-because-no-type;
  // they're just null when the user hasn't set an override). See this
  // file's top-of-file precedence comment and resolveMessageAccounts below
  // for the exact semantics.
  manualFromAccount: string | null;
  manualFromAccountMappingId: number | null;
  manualToAccount: string | null;
  manualToAccountMappingId: number | null;
  // #262 — Firefly id of a manualFrom/ToAccount picked from the live list.
  // Optional so hand-built rows (tests) need not carry it.
  manualFromAccountId?: number | null;
  manualToAccountId?: number | null;
}

// Resolves one side's manual override (tier 0). Returns hasOverride: false
// when neither the literal field nor the mapping id is set — the caller
// must then fall through to tiers 1-4 unchanged. Returns hasOverride: true
// with account possibly null when a mappingId is set but its chain is
// broken/too deep — same fails-loud precedent as the tier 1-3 matched-
// mapping case in resolveMessageAccounts below (an explicit override that
// resolves to nothing must not silently fall through to a lower tier and
// mask the misconfiguration behind a plausible-looking account).
function resolveManualSide(
  literalAccount: string | null,
  mappingId: number | null,
  mappings: StoredCardMapping[],
): { hasOverride: boolean; account: string | null } {
  if (literalAccount != null) return { hasOverride: true, account: literalAccount };
  if (mappingId != null) return { hasOverride: true, account: resolveMappingChain(mappings, mappingId) };
  return { hasOverride: false, account: null };
}

// The message-row fields toResolutionRow reads. Structurally satisfied by a
// full `db.select().from(messages)` row (and by actions.ts's MessageRow),
// declared narrowly here so a caller can also hand in a purpose-built
// object without dragging in the other 30-odd message columns.
export interface ResolutionSourceMessage {
  bankSlug: string;
  extractedCard: string | null;
  extractedFromAccount: string | null;
  extractedToAccount: string | null;
  manualFromAccount: string | null;
  manualFromAccountMappingId: number | null;
  manualToAccount: string | null;
  manualToAccountMappingId: number | null;
  manualFromAccountId?: number | null;
  manualToAccountId?: number | null;
}

// The message_types fields toResolutionRow reads — structurally satisfied
// by a full `db.select().from(messageTypes)` row.
export interface ResolutionSourceType {
  fromAccount: string | null;
  toAccount: string | null;
  cardResolvesSide: 'source' | 'destination' | 'none';
  direction: 'withdrawal' | 'deposit' | 'transfer' | 'dynamic';
  fromAccountMappingId: number | null;
  toAccountMappingId: number | null;
  fromAccountId?: number | null;
  toAccountId?: number | null;
}

// Builds the RowForResolution argument resolveMessageAccounts expects out of
// a raw messages row plus its message_types row. Extracted (auto-tag rules) from
// what used to be an inline object literal inside
// buildFireflyPayloadForMessage: two callers now construct this argument —
// the real Firefly-posting path and the auto-tag rule matcher (auto-tag.ts)
// — and if they build it even slightly differently, a rule matches on names
// that differ from what actually posts, which presents to the user as "the
// rule sometimes doesn't fire" rather than as an obvious bug. That is the
// same class of drift this file's own "must never drift out of sync"
// comment above warns about, made structural instead of advisory.
//
// includeManual (default true) selects which tiers participate:
//   - true  — every tier, including tier 0 (the per-message manual
//             From/To redirect set in the Edit-extracted-fields popup).
//             What actually posts to Firefly.
//   - false — tier 0 nulled out, so tiers 1-4 plus the alias (Rule SMS name)
//             redirect decide the name. This is the owner's Decision
//             4: auto-tag rules match the ingest-time resolved name, since
//             a manual redirect is a later per-message human decision that
//             does not exist yet when seeding runs, and matching on it
//             would let the UI write rules that can never fire.
export function toResolutionRow(
  msg: ResolutionSourceMessage,
  type: ResolutionSourceType,
  opts: { includeManual?: boolean } = {},
): RowForResolution {
  const row: RowForResolution = {
    bankSlug: msg.bankSlug,
    extractedCard: msg.extractedCard,
    extractedFromAccount: msg.extractedFromAccount,
    extractedToAccount: msg.extractedToAccount,
    typeFromAccount: type.fromAccount,
    typeToAccount: type.toAccount,
    typeCardResolvesSide: type.cardResolvesSide,
    typeDirection: type.direction,
    typeFromAccountMappingId: type.fromAccountMappingId,
    typeToAccountMappingId: type.toAccountMappingId,
    typeFromAccountId: type.fromAccountId ?? null,
    typeToAccountId: type.toAccountId ?? null,
    manualFromAccount: msg.manualFromAccount,
    manualFromAccountMappingId: msg.manualFromAccountMappingId,
    manualToAccount: msg.manualToAccount,
    manualToAccountMappingId: msg.manualToAccountMappingId,
    manualFromAccountId: msg.manualFromAccountId ?? null,
    manualToAccountId: msg.manualToAccountId ?? null,
  };
  return (opts.includeManual ?? true) ? row : withoutManualAccounts(row);
}

// The single owner of "which fields constitute tier 0". Nulls both halves
// of BOTH pairs (the literal and the mapping-id form, from-side and
// to-side), which makes resolveManualSide report hasOverride: false and
// fall through to tiers 1-4 plus the alias (Rule SMS name) redirect.
//
// Exported and shared rather than re-nulled inline at each call site,
// because there are now two places that need a tier-0-stripped resolution —
// toResolutionRow's includeManual: false branch (auto-tag.ts's matcher) and
// attachResolvedFrom/attachResolvedTo's ingestResolved* fields below — and
// those two MUST agree by construction. If they ever disagree, the ⚡
// button prefills a name the matcher will never see, and the resulting rule
// validates, lists correctly, and silently never fires. That is the exact
// drift this file's own "must never drift out of sync" comment warns about.
export function withoutManualAccounts<T extends RowForResolution>(row: T): T {
  return {
    ...row,
    manualFromAccount: null,
    manualFromAccountMappingId: null,
    manualToAccount: null,
    manualToAccountMappingId: null,
    manualFromAccountId: null,
    manualToAccountId: null,
  };
}

// Whether a given side actually carries a tier-0 override. Used only to skip
// a second resolution pass that cannot possibly differ — see
// attachResolvedFrom/attachResolvedTo. Per-side, not per-row:
// resolveManualSide checks each side independently, so a to-side redirect
// can never change what the from side resolves to.
function hasManualOverride(row: RowForResolution, side: 'from' | 'to'): boolean {
  return side === 'from'
    ? row.manualFromAccount != null || row.manualFromAccountMappingId != null
    : row.manualToAccount != null || row.manualToAccountMappingId != null;
}

// Resolves the effective source/destination for a single message-shaped
// row, given the full set of card_accounts rows for its bank (or wider —
// resolveMappingChain itself filters by id, not bank, so passing every
// mapping for the message's bank is sufficient). Exported (renamed from
// the former private resolveRow) so actions.ts's buildFireflyPayloadForMessage
// converges onto this exact path instead of duplicating the matching
// predicates — this is what makes chain resolution actually apply to the
// real Firefly-posting path, not just the Review/History display.
// sourceAlias/destinationAlias (HDD-TODO #256): the alias row (#278: a Rule match)
// that redirected that side, null when none applied. Names are unchanged by it.
// sourceId/destinationId (#262): the Firefly id that side posts by — the id
// picked with whichever name decided the side (tier 0, a card mapping or its
// chain's final row, the type's From/To), or the alias target's id once an
// alias redirects the side. null = post by name (typed names, literals).
export function resolveMessageAccounts<O extends AccountOverrideRow>(
  row: RowForResolution,
  cardMappings: StoredCardMapping[],
  accountOverrides: O[],
): ResolvedAccounts & { sourceAlias: O | null; destinationAlias: O | null; sourceId: number | null; destinationId: number | null } {
  const cardMappingRow = cardMappings.find(
    (m) => m.kind === 'card' && m.bankSlug === row.bankSlug && m.identifier === row.extractedCard,
  );
  const fromAccountMappingRow = cardMappings.find(
    (m) => m.kind === 'account' && m.bankSlug === row.bankSlug && m.identifier === row.extractedFromAccount,
  );
  const toAccountMappingRow = cardMappings.find(
    (m) => (m.kind === 'card' || m.kind === 'account') && m.bankSlug === row.bankSlug && m.identifier === row.extractedToAccount,
  );

  // Tiers 1-3: a matched card/account-tag row may itself be a chain
  // pointer rather than a direct Firefly account name — resolve it to its
  // final target (or null, if the chain is broken/too deep) before handing
  // off to resolveAccounts. A null result here is passed through as an
  // explicit override, not treated as "no mapping matched" — a broken
  // mapping fails loud (an invalid Firefly payload / post_failed, visible
  // on the exact row where the misconfiguration is) rather than silently
  // falling through to the type's static tier-4 default and masking the
  // breakage behind a plausible-looking account.
  // #262 — a chain posts by its final row's picked id, like its name.
  const resolved = (m: StoredCardMapping) =>
    ({ ...m, accountName: resolveMappingChain(cardMappings, m.id), accountId: resolveMappingChainId(cardMappings, m.id) });
  const cardMapping = cardMappingRow ? resolved(cardMappingRow) : undefined;
  const fromAccountMapping = fromAccountMappingRow ? resolved(fromAccountMappingRow) : undefined;
  const toAccountMapping = toAccountMappingRow ? resolved(toAccountMappingRow) : undefined;

  const { fromAccount, toAccount, fromAccountId, toAccountId } = resolveEffectiveStaticAccounts(
    {
      fromAccount: row.typeFromAccount,
      toAccount: row.typeToAccount,
      fromAccountMappingId: row.typeFromAccountMappingId,
      toAccountMappingId: row.typeToAccountMappingId,
      fromAccountId: row.typeFromAccountId,
      toAccountId: row.typeToAccountId,
    },
    cardMappings,
  );

  const { source: tieredSource, destination: tieredDestination, sourceId: tieredSourceId, destinationId: tieredDestinationId } = resolveAccounts(
    row,
    {
      fromAccount,
      toAccount,
      fromAccountId,
      toAccountId,
      cardResolvesSide: row.typeCardResolvesSide ?? 'none',
      direction: row.typeDirection ?? 'withdrawal',
    },
    cardMapping,
    fromAccountMapping,
    toAccountMapping,
  );

  // Tier 0 — HDD-TODO #133. Checked independently per side, after tiers
  // 1-4 are computed (cheap, and keeps resolveAccounts' own frozen/
  // directly-unit-tested signature untouched) so a manual override on one
  // side never has to reason about the other side's tiered result.
  const manualFrom = resolveManualSide(row.manualFromAccount, row.manualFromAccountMappingId, cardMappings);
  const manualTo = resolveManualSide(row.manualToAccount, row.manualToAccountMappingId, cardMappings);

  const source = manualFrom.hasOverride ? manualFrom.account : tieredSource;
  const destination = manualTo.hasOverride ? manualTo.account : tieredDestination;
  // #262 — the picked id rides with its own literal name; a mapping-id
  // override takes its chain's final row id; a lower tier its own (above).
  const manualSideId = (literal: string | null, pickedId: number | null | undefined, mappingId: number | null) =>
    literal != null ? pickedId ?? null : mappingId != null ? resolveMappingChainId(cardMappings, mappingId) : null;
  const sourceIdBeforeAlias = manualFrom.hasOverride
    ? manualSideId(row.manualFromAccount, row.manualFromAccountId, row.manualFromAccountMappingId) : tieredSourceId;
  const destinationIdBeforeAlias = manualTo.hasOverride
    ? manualSideId(row.manualToAccount, row.manualToAccountId, row.manualToAccountMappingId) : tieredDestinationId;

  // HDD-TODO #154 — final safety-net redirect, applied after every tier
  // above (including the tier-0 manual override) has already decided the
  // resolved name.
  const sourceAlias = findAccountOverride(source, accountOverrides);
  const destinationAlias = findAccountOverride(destination, accountOverrides);
  return {
    source: sourceAlias ? sourceAlias.overrideAccountName : source,
    destination: destinationAlias ? destinationAlias.overrideAccountName : destination,
    sourceAlias,
    destinationAlias,
    // An alias replaces the name, so its own id (or none) replaces the picked one.
    sourceId: sourceAlias ? sourceAlias.overrideAccountId ?? null : sourceIdBeforeAlias,
    destinationId: destinationAlias ? destinationAlias.overrideAccountId ?? null : destinationIdBeforeAlias,
  };
}

// HDD-TODO #256 — the "Aliased" step of the Review/History trail: which alias
// redirected the displayed From/To (tier 0 included, same pass as resolved*).
// id: the match; ruleId: its Rule (#278).
export interface AliasTrail {
  id: number | null;
  ruleId: number | null;
  original: string;
  alias: string;
}

function aliasTrail(o: AccountOverrideRow | null): AliasTrail | null {
  return o ? { id: o.id ?? null, ruleId: o.ruleId ?? null, original: o.originalAccountName, alias: o.overrideAccountName } : null;
}

// Attaches the effective "From" account to a batch of already-fetched rows
// — the display-side counterpart to resolveAccounts, used by the
// Review/History/Triage/Ignored queries so the "From" column always shows
// exactly what a post would actually use.
//
// TWO values are attached, and they are deliberately not the same thing —
// do not "clean this up" by collapsing them:
//   - resolvedFrom       — every tier INCLUDING tier 0 (the per-message
//                          manual redirect). What the From column displays
//                          and what actually posts to Firefly.
//   - ingestResolvedFrom — tier 0 EXCLUDED. The name this message resolves
//                          to at classify time, which is the name an
//                          auto-tag rule matches on (auto-tag rules, owner
//                          Decision 4 — a manual redirect is a later
//                          per-message human decision that does not exist
//                          yet when seeding runs).
// The two differ on exactly the rows that carry a manual redirect, and the
// client cannot derive the second from the first: that needs the bank's
// card_accounts, the type's static accounts and the whole alias (Rule SMS name)
// table, none of which review.astro/history.astro send to the browser.
// Without it the ⚡ "create a rule from this message" button would have to
// disable itself on every redirected row — including every
// redirected Fooddash rows, i.e. the feature's own motivating case.
export function attachResolvedFrom<T extends RowForResolution>(
  rows: T[],
  cardMappings: StoredCardMapping[],
  accountOverrides: AccountOverrideRow[],
): (T & { resolvedFrom: string | null; resolvedFromId: number | null; ingestResolvedFrom: string | null; aliasedFrom: AliasTrail | null })[] {
  return rows.map((row) => {
    // No type: no auto-tag rule can match it (ingest name null), and only
    // tier 0 can resolve — which is where a manual transaction (HDD-TODO
    // #217) keeps its From/To.
    if (row.typeCardResolvesSide === null) {
      const r = hasManualOverride(row, 'from') ? resolveMessageAccounts(row, cardMappings, accountOverrides) : null;
      return { ...row, resolvedFrom: r?.source ?? null, resolvedFromId: r?.sourceId ?? null, ingestResolvedFrom: null, aliasedFrom: aliasTrail(r?.sourceAlias ?? null) };
    }
    const { source, sourceAlias, sourceId } = resolveMessageAccounts(row, cardMappings, accountOverrides);
    // With no tier-0 override on this side, the two are identical by
    // construction — resolveManualSide would report hasOverride: false and
    // fall straight through to the same tiers. Skip the second pass rather
    // than resolving every row twice; these helpers run over whole tables.
    const ingestSource = hasManualOverride(row, 'from')
      ? resolveMessageAccounts(withoutManualAccounts(row), cardMappings, accountOverrides).source
      : source;
    return { ...row, resolvedFrom: source, resolvedFromId: sourceId, ingestResolvedFrom: ingestSource, aliasedFrom: aliasTrail(sourceAlias) };
  });
}

// Attaches the effective "To" account to a batch of already-fetched rows —
// the destination-side counterpart to attachResolvedFrom above, so the "To"
// column shows the real resolved Firefly account (once a mapping exists)
// instead of always falling back to the raw extracted account number.
//
// Also attaches ingestResolvedTo — tier 0 excluded — for the reasons spelled
// out on attachResolvedFrom above. This is the side that matters most in
// practice: the manual redirect is overwhelmingly a destination-side
// correction (Fooddash -> the real restaurant), so resolvedTo and
// ingestResolvedTo differ on far more rows than the from-side pair does.
export function attachResolvedTo<T extends RowForResolution>(
  rows: T[],
  cardMappings: StoredCardMapping[],
  accountOverrides: AccountOverrideRow[],
): (T & { resolvedTo: string | null; resolvedToId: number | null; ingestResolvedTo: string | null; aliasedTo: AliasTrail | null })[] {
  return rows.map((row) => {
    // No type: no auto-tag rule can match it (ingest name null), and only
    // tier 0 can resolve — which is where a manual transaction (HDD-TODO
    // #217) keeps its From/To.
    if (row.typeCardResolvesSide === null) {
      const r = hasManualOverride(row, 'to') ? resolveMessageAccounts(row, cardMappings, accountOverrides) : null;
      return { ...row, resolvedTo: r?.destination ?? null, resolvedToId: r?.destinationId ?? null, ingestResolvedTo: null, aliasedTo: aliasTrail(r?.destinationAlias ?? null) };
    }
    const { destination, destinationAlias, destinationId } = resolveMessageAccounts(row, cardMappings, accountOverrides);
    // Same skip-when-it-cannot-differ shortcut as the from side.
    const ingestDestination = hasManualOverride(row, 'to')
      ? resolveMessageAccounts(withoutManualAccounts(row), cardMappings, accountOverrides).destination
      : destination;
    return { ...row, resolvedTo: destination, resolvedToId: destinationId, ingestResolvedTo: ingestDestination, aliasedTo: aliasTrail(destinationAlias) };
  });
}
