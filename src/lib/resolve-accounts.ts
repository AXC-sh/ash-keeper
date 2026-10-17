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
  // HDD-TODO #334 — gates the deposit-only from_account literal fallback.
  direction: 'withdrawal' | 'deposit' | 'transfer';
}

// identifier holds either a card's last 4 digits (kind='card') or a raw/
// masked account number (kind='account') — see card_accounts' own comment
// in schema.ts for why the table (and this mapping shape) is shared rather
// than split into two.
//
// HDD-TODO #177 — accountName widened to nullable: a row can now either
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

// HDD-TODO #214 — a global, unscoped account_overrides row. Only the two
// fields resolveMessageAccounts actually matches/substitutes on are needed
// here (structurally compatible with the full db.select().from(accountOverrides)
// row shape every real caller passes, which also carries id/createdAt).
export interface AccountOverrideRow {
  originalAccountName: string;
  overrideAccountName: string;
}

// Tier "final" — applied after every existing tier (0-4), independently per
// side. Exact match, trimmed on both sides (mirrors the existing
// card_accounts.identifier unvalidated-free-text/exact-match convention),
// case-sensitive. A null accountName (an explicit fails-loud override/broken
// chain from an earlier tier) is passed through unchanged — there is nothing
// to redirect. Not a competing tier: it never changes *whether* a side
// resolved, only *what name* an already-resolved side redirects to.
function applyAccountOverride(accountName: string | null, overrides: AccountOverrideRow[]): string | null {
  if (accountName === null) return null;
  const trimmed = accountName.trim();
  const match = overrides.find((o) => o.originalAccountName.trim() === trimmed);
  return match ? match.overrideAccountName : accountName;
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
  let currentId: number | null = startId;
  for (let depth = 0; depth < MAX_MAPPING_CHAIN_DEPTH; depth++) {
    if (currentId === null) return null;
    const row = mappings.find((m) => m.id === currentId);
    if (!row) return null;
    if (row.accountName !== null) return row.accountName;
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
// #37) — a type can't misconfigure the side anymore, only whether it
// tags the field at all.
//
// Precedence per side, highest to lowest:
//   0. a per-message manual override (manualFromAccount/manualToAccount or
//      their *MappingId counterpart — HDD-TODO #193), set via the
//      Edit-extracted-fields popup. Checked independently per side in
//      resolveMessageAccounts, before any of tiers 1-4 below — see that
//      function's own comment for the exact fall-through semantics.
//   1. cardResolvesSide + a card mapping (unchanged from before the rename)
//   2. from_account/to_account + a matching card_accounts row
//   3. to_account literal fallback (only destination — only when nothing
//      above already set it; mirrors the old extractedMerchant fallback)
//   3b. from_account literal fallback — DEPOSITS ONLY (HDD-TODO #334): a
//      captured merchant name becomes the source, outranking the type's
//      static fromAccount. Firefly looks a deposit's source_name up only
//      among revenue/loan/debt/mortgage/cash accounts (never expense) and
//      auto-creates a revenue account when missing. Withdrawals/transfers
//      never get this: their from_account capture is the owner's masked
//      asset account number, and Firefly cannot auto-create asset accounts.
//   4. the type's static fromAccount/toAccount column (itself possibly
//      resolved through a live mapping reference — see
//      resolveEffectiveStaticAccounts)
// After tiers 0-4 above decide a side's name, a global account_overrides
// redirect (HDD-TODO #214) is applied as a final step — not a competing
// tier, a post-hoc "account X is always actually account Y" safety net that
// applies regardless of which tier produced X. See applyAccountOverride.
// Outside deposits, from_account has no literal fallback (unlike to_account) — this
// preserves a real, unexamined pre-existing gap: Cliq (type id 12)'s
// `account` capture never actually matched a card_accounts row (different
// masked-number digit grouping than the one mapping that exists), so its
// source has always silently stayed on the static 'Home Account' fallback. That
// behavior is carried forward here, not fixed — see HDD-TODO #37 report.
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
): ResolvedAccounts {
  let source = type.fromAccount;
  let destination = type.toAccount;

  // HDD-TODO #161 — tier 1 (cardResolvesSide) outranks tier 2 (from_account/
  // to_account tag mapping) per this function's own precedence comment
  // above. Track which side(s) tier 1 already claimed so tier 2 below only
  // fills in a side tier 1 left untouched, instead of unconditionally
  // overwriting it.
  let sourceClaimedByCard = false;
  let destinationClaimedByCard = false;

  if (msg.extractedCard && type.cardResolvesSide !== 'none' && cardMapping) {
    if (type.cardResolvesSide === 'source') { source = cardMapping.accountName; sourceClaimedByCard = true; }
    else if (type.cardResolvesSide === 'destination') { destination = cardMapping.accountName; destinationClaimedByCard = true; }
  }

  if (msg.extractedFromAccount && fromAccountMapping && !sourceClaimedByCard) {
    source = fromAccountMapping.accountName;
  } else if (msg.extractedFromAccount && type.direction === 'deposit' && !sourceClaimedByCard) {
    source = msg.extractedFromAccount;
  }

  if (msg.extractedToAccount) {
    if (toAccountMapping && !destinationClaimedByCard) {
      destination = toAccountMapping.accountName;
    } else if (!destinationClaimedByCard && !destination) {
      // Item 9.8 — a card/account-resolved or type-configured destination
      // always wins; the extracted to_account literal is only a fallback
      // for the common case (a card purchase whose type has no static
      // toAccount configured and no mapping match).
      destination = msg.extractedToAccount;
    }
  }

  return { source, destination };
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
  },
  mappings: StoredCardMapping[],
): { fromAccount: string | null; toAccount: string | null } {
  const fromAccount = type.fromAccount ?? (
    type.fromAccountMappingId != null ? resolveMappingChain(mappings, type.fromAccountMappingId) : null
  );
  const toAccount = type.toAccount ?? (
    type.toAccountMappingId != null ? resolveMappingChain(mappings, type.toAccountMappingId) : null
  );
  return { fromAccount, toAccount };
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
  // HDD-TODO #334 — null whenever the row has no type.
  typeDirection: 'withdrawal' | 'deposit' | 'transfer' | null;
  // HDD-TODO #177 — the type's live mapping references, feeding tier-4
  // resolution via resolveEffectiveStaticAccounts. Also null whenever the
  // row has no type (same as the fields above).
  typeFromAccountMappingId: number | null;
  typeToAccountMappingId: number | null;
  // HDD-TODO #193 — per-message tier-0 override, independent of typeId
  // (unlike the type* fields above, these are never null-because-no-type;
  // they're just null when the user hasn't set an override). See this
  // file's top-of-file precedence comment and resolveMessageAccounts below
  // for the exact semantics.
  manualFromAccount: string | null;
  manualFromAccountMappingId: number | null;
  manualToAccount: string | null;
  manualToAccountMappingId: number | null;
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
}

// The message_types fields toResolutionRow reads — structurally satisfied
// by a full `db.select().from(messageTypes)` row.
export interface ResolutionSourceType {
  fromAccount: string | null;
  toAccount: string | null;
  cardResolvesSide: 'source' | 'destination' | 'none';
  direction: 'withdrawal' | 'deposit' | 'transfer';
  fromAccountMappingId: number | null;
  toAccountMappingId: number | null;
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
//   - false — tier 0 nulled out, so tiers 1-4 plus the account_overrides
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
    manualFromAccount: msg.manualFromAccount,
    manualFromAccountMappingId: msg.manualFromAccountMappingId,
    manualToAccount: msg.manualToAccount,
    manualToAccountMappingId: msg.manualToAccountMappingId,
  };
  return (opts.includeManual ?? true) ? row : withoutManualAccounts(row);
}

// The single owner of "which fields constitute tier 0". Nulls both halves
// of BOTH pairs (the literal and the mapping-id form, from-side and
// to-side), which makes resolveManualSide report hasOverride: false and
// fall through to tiers 1-4 plus the account_overrides redirect.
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
export function resolveMessageAccounts(
  row: RowForResolution,
  cardMappings: StoredCardMapping[],
  accountOverrides: AccountOverrideRow[],
): ResolvedAccounts {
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
  const cardMapping = cardMappingRow
    ? { ...cardMappingRow, accountName: resolveMappingChain(cardMappings, cardMappingRow.id) }
    : undefined;
  const fromAccountMapping = fromAccountMappingRow
    ? { ...fromAccountMappingRow, accountName: resolveMappingChain(cardMappings, fromAccountMappingRow.id) }
    : undefined;
  const toAccountMapping = toAccountMappingRow
    ? { ...toAccountMappingRow, accountName: resolveMappingChain(cardMappings, toAccountMappingRow.id) }
    : undefined;

  const { fromAccount, toAccount } = resolveEffectiveStaticAccounts(
    {
      fromAccount: row.typeFromAccount,
      toAccount: row.typeToAccount,
      fromAccountMappingId: row.typeFromAccountMappingId,
      toAccountMappingId: row.typeToAccountMappingId,
    },
    cardMappings,
  );

  const { source: tieredSource, destination: tieredDestination } = resolveAccounts(
    row,
    {
      fromAccount,
      toAccount,
      cardResolvesSide: row.typeCardResolvesSide ?? 'none',
      direction: row.typeDirection ?? 'withdrawal',
    },
    cardMapping,
    fromAccountMapping,
    toAccountMapping,
  );

  // Tier 0 — HDD-TODO #193. Checked independently per side, after tiers
  // 1-4 are computed (cheap, and keeps resolveAccounts' own frozen/
  // directly-unit-tested signature untouched) so a manual override on one
  // side never has to reason about the other side's tiered result.
  const manualFrom = resolveManualSide(row.manualFromAccount, row.manualFromAccountMappingId, cardMappings);
  const manualTo = resolveManualSide(row.manualToAccount, row.manualToAccountMappingId, cardMappings);

  const source = manualFrom.hasOverride ? manualFrom.account : tieredSource;
  const destination = manualTo.hasOverride ? manualTo.account : tieredDestination;

  // HDD-TODO #214 — final safety-net redirect, applied after every tier
  // above (including the tier-0 manual override) has already decided the
  // resolved name.
  return {
    source: applyAccountOverride(source, accountOverrides),
    destination: applyAccountOverride(destination, accountOverrides),
  };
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
// card_accounts, the type's static accounts and the whole account_overrides
// table, none of which review.astro/history.astro send to the browser.
// Without it the ⚡ "create a rule from this message" button would have to
// disable itself on every redirected row — including every
// redirected Fooddash rows, i.e. the feature's own motivating case.
export function attachResolvedFrom<T extends RowForResolution>(
  rows: T[],
  cardMappings: StoredCardMapping[],
  accountOverrides: AccountOverrideRow[],
): (T & { resolvedFrom: string | null; ingestResolvedFrom: string | null })[] {
  return rows.map((row) => {
    // No type: no auto-tag rule can match it (ingest name null), and only
    // tier 0 can resolve — which is where a manual transaction (HDD-TODO
    // #347) keeps its From/To.
    if (row.typeCardResolvesSide === null) {
      const resolvedFrom = hasManualOverride(row, 'from')
        ? resolveMessageAccounts(row, cardMappings, accountOverrides).source
        : null;
      return { ...row, resolvedFrom, ingestResolvedFrom: null };
    }
    const { source } = resolveMessageAccounts(row, cardMappings, accountOverrides);
    // With no tier-0 override on this side, the two are identical by
    // construction — resolveManualSide would report hasOverride: false and
    // fall straight through to the same tiers. Skip the second pass rather
    // than resolving every row twice; these helpers run over whole tables.
    const ingestSource = hasManualOverride(row, 'from')
      ? resolveMessageAccounts(withoutManualAccounts(row), cardMappings, accountOverrides).source
      : source;
    return { ...row, resolvedFrom: source, ingestResolvedFrom: ingestSource };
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
): (T & { resolvedTo: string | null; ingestResolvedTo: string | null })[] {
  return rows.map((row) => {
    // No type: no auto-tag rule can match it (ingest name null), and only
    // tier 0 can resolve — which is where a manual transaction (HDD-TODO
    // #347) keeps its From/To.
    if (row.typeCardResolvesSide === null) {
      const resolvedTo = hasManualOverride(row, 'to')
        ? resolveMessageAccounts(row, cardMappings, accountOverrides).destination
        : null;
      return { ...row, resolvedTo, ingestResolvedTo: null };
    }
    const { destination } = resolveMessageAccounts(row, cardMappings, accountOverrides);
    // Same skip-when-it-cannot-differ shortcut as the from side.
    const ingestDestination = hasManualOverride(row, 'to')
      ? resolveMessageAccounts(withoutManualAccounts(row), cardMappings, accountOverrides).destination
      : destination;
    return { ...row, resolvedTo: destination, ingestResolvedTo: ingestDestination };
  });
}
