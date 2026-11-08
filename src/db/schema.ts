import { sqliteTable, text, integer, real, unique, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

export const banks = sqliteTable('banks', {
  slug: text('slug').primaryKey(),
  displayName: text('display_name').notNull(),
  senderMatch: text('sender_match').notNull(),
  createdAt: integer('created_at', { mode: 'number' }).notNull(),
});

// HDD-TODO #217 — reserved banks row (created on first use by
// createManualTransaction, src/lib/manual-tx.ts) that owns
// every manual transaction, because messages.bank_slug is NOT NULL + FK. The
// '_' fails POST /api/banks' slug regex, so no user bank can collide.
// ponytail: every bank-listing site must filter it (GET /api/banks, Tasker
// export, bulk import, ingest, rename/delete); a new one has to as well.
// Upgrade path: a nullable messages.bank_slug, which needs a table rebuild.
export const MANUAL_BANK_SLUG = '_manual';

// message_types.direction values. Plain text column, no CHECK, so adding one
// needs no migration.
export const TYPE_DIRECTIONS = ['withdrawal', 'deposit', 'transfer', 'dynamic'] as const;

export const messageTypes = sqliteTable('message_types', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  bankSlug: text('bank_slug').notNull().references(() => banks.slug),
  name: text('name').notNull(),
  pattern: text('pattern').notNull(),
  fieldMap: text('field_map', { mode: 'json' }).notNull(),
  // Renamed from source_account/destination_account (migration 0014,
  // HDD-TODO #36) — same static-account-name fallback
  // semantics as before, just named to match the from_account/to_account
  // field vocabulary below instead of the old source/destination pair.
  fromAccount: text('from_account'),
  toAccount: text('to_account'),
  // HDD-TODO #117 — a live reference to a card_accounts row instead of a
  // frozen string, so a type's static From/To Account follows the
  // mapping's target if it's edited later. Mutually exclusive with
  // fromAccount/toAccount respectively (app-enforced in the POST/PUT
  // routes, no DB CHECK — matches messages.status' existing precedent of
  // enforcing enum-adjacent invariants in code, not schema).
  fromAccountMappingId: integer('from_account_mapping_id').references(() => cardAccounts.id),
  toAccountMappingId: integer('to_account_mapping_id').references(() => cardAccounts.id),
  // #262 — Firefly account id of fromAccount/toAccount when picked from the
  // live list (null for a typed name, a mapping, or a row saved before).
  // Set only with its name; posts as source_id/destination_id.
  fromAccountId: integer('from_account_id'),
  toAccountId: integer('to_account_id'),
  descriptionTemplate: text('description_template'),
  cardResolvesSide: text('card_resolves_side', { enum: ['source', 'destination', 'none'] }).notNull().default('none'),
  // HDD-TODO #243 — 'dynamic': the Firefly type is decided per row from the
  // resolved From/To accounts' Firefly types (src/lib/dynamic-direction.ts).
  direction: text('direction', { enum: TYPE_DIRECTIONS }).notNull(),
  autoApprove: integer('auto_approve', { mode: 'boolean' }).notNull().default(false),
  // A matching message is routed straight to 'ignored' (same outcome shape
  // as ignoreRules — no typeId attached, no extraction run) instead of
  // pending_review/auto_approved. Distinct from ignoreRules: this is a
  // per-type toggle in Settings > Banks, not a separate bank-scoped regex.
  ignored: integer('ignored', { mode: 'boolean' }).notNull().default(false),
  // Item 9.9 — fallback only, not an override: used when the pattern
  // captured no currency at all (a bank whose SMS never states one,
  // implicitly always local currency) — an actual extracted currency
  // still wins if the pattern happens to also tag one.
  staticCurrency: text('static_currency'),
  // HDD-TODO #205 — fallback amount (decimal string) when the pattern captures none.
  staticAmount: text('static_amount'),
  // Item 9.11 — per-type opt-in to send Firefly's own external_id field
  // (set to the Ashkeeper message id) on POST. Purely informational on
  // Firefly's side (a stored reference, not a dedup key) — the actual
  // duplicate-rejecting check is errorIfDuplicateHash below.
  useExternalId: integer('use_external_id', { mode: 'boolean' }).notNull().default(false),
  // Per-type opt-in for Firefly's own error_if_duplicate_hash flag: Firefly
  // always computes a content hash over every transaction it stores; when
  // this is set, a POST whose hash matches an existing transaction is
  // rejected (422) instead of creating a second one. Independent of
  // Ashkeeper's own ingest-side dedup_key and of useExternalId above — a
  // third, Firefly-enforced line of defense. Opt-in per type (not global)
  // because it has a real false-positive cost: two genuinely separate but
  // identical-looking transactions (same amount/date/description/accounts)
  // would also get rejected.
  errorIfDuplicateHash: integer('error_if_duplicate_hash', { mode: 'boolean' }).notNull().default(false),
  sampleSms: text('sample_sms').notNull(),
  // HDD-TODO #10 — within-bank card-list display order (drag reorder via
  // the ≡ handle). Independent of bankSlug/createdAt: two types can move
  // freely within a bank without touching when they were created. New
  // rows default to 0 at the DB level but the POST handler always sets an
  // explicit max+1 for the bank, so 0 only ever appears via a direct
  // insert bypassing that handler (defensive default, not a real value).
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at', { mode: 'number' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'number' }).notNull(),
});

// Was card-only (cardLast4); generalized to also cover account-number
// mappings (kind='account') so a tagged `account` span can resolve to a
// real Firefly account the same way a tagged `card` already does —
// identifier holds either a card's last 4 digits or a raw/masked account
// number depending on kind, both scoped per bank.
export const cardAccounts = sqliteTable('card_accounts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  bankSlug: text('bank_slug').notNull().references(() => banks.slug),
  kind: text('kind', { enum: ['card', 'account'] }).notNull().default('card'),
  identifier: text('identifier').notNull(),
  // HDD-TODO #117 — widened NOT NULL -> nullable: a row can now either
  // point directly at a Firefly account name (accountName set) or chain
  // to another card_accounts row (targetMappingId set) — mutually
  // exclusive, app-enforced (see POST /api/card-accounts).
  accountName: text('account_name'),
  // Self-referential "chain" pointer. Same-bank only (app-enforced, not by
  // this FK). No real cycle detection — card_accounts has no edit/PUT
  // route today (create-only), so a cycle can't be constructed via the
  // existing write path; resolveMappingChain's MAX_MAPPING_CHAIN_DEPTH is
  // a defensive guard against a future edit capability, not a live threat
  // today. AnySQLiteColumn needed because the table can't reference its
  // own const binding directly (drizzle-orm/sqlite-core requirement for
  // self-referential FKs).
  targetMappingId: integer('target_mapping_id').references((): AnySQLiteColumn => cardAccounts.id),
  // #262 — Firefly account id of accountName when picked from the live list
  // (null for a typed name, a chain row, or a row saved before). A chain
  // posts by its final row's id.
  accountId: integer('account_id'),
  createdAt: integer('created_at', { mode: 'number' }).notNull(),
});

// HDD-TODO #154 — global, unscoped (no bankSlug/kind) post-hoc redirect on
// an already-resolved Firefly account name, distinct from cardAccounts above
// (which matches raw SMS text pre-resolution, per-bank). Applied as a final
// safety-net step inside resolveMessageAccounts (resolve-accounts.ts), after
// every existing tier — see that function's own precedence comment. No
// chaining (no targetMappingId-style column) — single-hop only, explicitly
// out of scope for v1. originalAccountName is free text (no FK), same
// unvalidated-free-text convention as cardAccounts.identifier — the whole
// point is to redirect a name that may not exist as a real Firefly account
// yet (see a real message's "SAMPLE RECIPIENT TWO", which hadn't posted).
export const accountOverrides = sqliteTable('account_overrides', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  originalAccountName: text('original_account_name').notNull(),
  overrideAccountName: text('override_account_name').notNull(),
  // #262 — Firefly account id of the alias target when it was picked from the
  // live list (null for a typed name or a pre-#262 row): posts by id, so a
  // same-named account of another kind can't be hit.
  overrideAccountId: integer('override_account_id'),
  createdAt: integer('created_at', { mode: 'number' }).notNull(),
});

// HDD-TODO #256 — "always approve this payee". Anchored on an alias
// (account_overrides row): a pending_review message whose resolved From or To
// was redirected by that alias is auto-approved at ingest/triage when the
// rule is enabled, the currency is the base currency and the amount is within
// max_amount. One rule per alias (unique). max_amount is a plain decimal
// string in the base currency, null = no cap. Deleting the alias is blocked
// (409) while a rule uses it — see api/account-overrides.ts.
export const autoApproveRules = sqliteTable('auto_approve_rules', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountOverrideId: integer('account_override_id').notNull().references(() => accountOverrides.id),
  maxAmount: text('max_amount'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('created_at', { mode: 'number' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'number' }).notNull(),
}, (t) => [
  uniqueIndex('auto_approve_rules_override_unq').on(t.accountOverrideId),
]);

// Auto-tag rules — the auto-tag rule registry, placed next to accountOverrides
// above because the two are the same kind of thing: a small, global,
// user-managed table consulted by the classification pipeline. A rule
// reads "when the message type is X and the resolved From account is Y and
// the resolved To account is Z, set category C and/or tags T".
//
// Decisions, argued:
//   - All three criteria are NOT NULL (owner Decision 3 — no "Any"
//     wildcard in v1). That is what makes the real DB UNIQUE index below
//     possible: SQLite treats NULLs as distinct in a unique index, so a
//     nullable criterion would let (type, NULL, NULL) be inserted any
//     number of times without the constraint firing. account_overrides
//     could not have one for exactly that reason; this table can. The API
//     route enforces the same triple app-side as well, so the user gets a
//     clean 409 instead of a raw SQLite constraint error.
//   - messageTypeId is a real FK, not a type name — names are not unique
//     across banks. Because it's NOT NULL, the "null the FK then delete
//     the parent" pattern used for messages.typeId is unavailable; both
//     message-type deletion paths cascade-delete these rows instead (see
//     message-types/[id].ts DELETE and actions.ts deleteBank).
//   - fromAccount/toAccount hold *resolved* Firefly account names (what
//     Review/History display in the From/To columns), not raw extracted
//     lookup keys — free text, no FK, same unvalidated-free-text
//     convention as accountOverrides.originalAccountName, since a
//     resolved name can be an account_overrides target or a bare merchant
//     literal that doesn't exist in Firefly yet.
//   - tags is JSON-in-TEXT, mirroring messages.tags/messages.tokenValues,
//     not a join table: the table is read whole on a hot path, and a join
//     table would enforce integrity against nothing (Ashkeeper has no tags
//     table — Firefly auto-creates tag names).
//   - category and tags are both nullable, with "at least one set"
//     enforced app-side in the route (no DB CHECK — same convention as
//     messageTypes' own mutually-exclusive account/mappingId pairing).
export const autoTagRules = sqliteTable('auto_tag_rules', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  messageTypeId: integer('message_type_id').notNull().references(() => messageTypes.id),
  fromAccount: text('from_account').notNull(),
  toAccount: text('to_account').notNull(),
  category: text('category'),
  // JSON string array, same convention as messages.tags.
  tags: text('tags'),
  createdAt: integer('created_at', { mode: 'number' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'number' }).notNull(),
}, (t) => [
  uniqueIndex('auto_tag_rules_criteria_unq').on(t.messageTypeId, t.fromAccount, t.toAccount),
]);

// Phase B of the dynamic-token feature (dynamic tokens). Phase A (regex-builder's
// 'ignore' span) already let a type builder tag a wildcard segment that
// captures but discards its value. This table is the user-defined registry
// for NAMED tokens that also capture — a span tagged `token:<name>` in
// regex-builder.ts looks up its `shape` here at build time and, once
// matched, the captured value is stored on messages.tokenValues keyed by
// `name` (see classify.ts's projectTokens). `name` doubles as both the
// human label and the marker key embedded in a type's stored fieldMap
// (`token:<name>`) — unique so that marker is unambiguous.
export const dynamicTokens = sqliteTable('dynamic_tokens', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  // Regex fragment used as the capture group's body, e.g. `\d+`, `\S+`.
  // Validated (compiles via `new RegExp(shape, 'u')`) at write time by the
  // API route, not enforced at the DB level.
  shape: text('shape').notNull().default('\\S+'),
  createdAt: integer('created_at', { mode: 'number' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'number' }).notNull(),
});

// User-editable Arabic (or any non-ISO) currency-name → ISO 4217 code
// registry — same "user-editable instead of hardcoded, requiring a
// redeploy" idea as dynamicTokens above and cardAccounts' account
// overrides. Replaces firefly.ts's old hardcoded ARABIC_CURRENCY map and
// regex-builder.ts's ARABIC_CURRENCY_NAMES/ARABIC_CURRENCY_ALT constants,
// which required a source edit + redeploy for every new spelling. Global
// (no bank_slug) — a currency name means the same ISO code regardless of
// which bank's SMS spelled it out, confirmed with the project owner.
// Migration 0023 seeds the 3 pre-existing hardcoded entries as data so
// existing types/messages don't regress the moment the hardcoded map is
// retired.
export const currencyOverrides = sqliteTable('currency_overrides', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  // The exact SMS-spelled string, e.g. "دينار أردني".
  rawText: text('raw_text').notNull().unique(),
  // 3-letter ISO 4217 code, e.g. "JOD". Validated (uppercase A-Z x3) at the
  // API layer, not a DB constraint — same convention as dynamicTokens.shape
  // being regex-validated at the route rather than the schema.
  isoCode: text('iso_code').notNull(),
  createdAt: integer('created_at', { mode: 'number' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'number' }).notNull(),
});

export const ignoreRules = sqliteTable('ignore_rules', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  bankSlug: text('bank_slug').notNull().references(() => banks.slug),
  pattern: text('pattern').notNull(),
  note: text('note'),
  createdAt: integer('created_at', { mode: 'number' }).notNull(),
});

export const importBatches = sqliteTable('import_batches', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  filename: text('filename').notNull(),
  uploadedAt: integer('uploaded_at', { mode: 'number' }).notNull(),
  totalParsed: integer('total_parsed').notNull(),
  totalStaged: integer('total_staged').notNull(),
});

export const messages = sqliteTable('messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  bankSlug: text('bank_slug').notNull().references(() => banks.slug),
  smsTs: text('sms_ts').notNull(),
  receivedAt: integer('received_at', { mode: 'number' }).notNull(),
  smsBody: text('sms_body').notNull(),
  // 'manual' = a hand-typed SMS that still runs the parser (ManualMessageDialog).
  // 'manual_tx' = HDD-TODO #217, a hand-entered transaction with no SMS at all:
  // never classified, typeId null, smsBody '', bankSlug MANUAL_BANK_SLUG
  // (src/lib/manual-tx.ts), and the fields below carry what a type would.
  source: text('source', { enum: ['webhook', 'bulk_import', 'manual', 'manual_tx'] }).notNull(),
  importBatchId: integer('import_batch_id').references(() => importBatches.id),
  dedupKey: text('dedup_key').notNull(),
  // The ingest()-level payload ({bank, ts, sms, sender?}) exactly as
  // received — webhook.ts and manual-message.ts both funnel through
  // ingest(), so this is the real request shape for both, not a
  // reconstruction. Null for bulk_import rows (no webhook payload exists).
  rawPayload: text('raw_payload'),
  status: text('status', {
    enum: [
      'staged',
      'pending_triage',
      'pending_review',
      'approved',
      'rejected',
      'ignored',
      'auto_approved',
      'post_failed',
      'duplicate',
      // HDD-TODO #97 — an already-Approved (posted) row whose local edit
      // saved but whose Firefly-side PUT failed partway. Distinct from
      // 'post_failed' (the *original* post never succeeded at all) — this
      // row already has a real fireflyTransactionId and a live Firefly
      // transaction, just one that's now out of sync with the local fields.
      'edit_failed',
      // A previously-approved row whose Firefly transaction was deleted via
      // deletePostedMessage(). Kept, not hard-deleted, so History still
      // shows it happened — distinct from 'rejected' (never posted at all).
      'deleted',
    ],
  }).notNull(),
  previewDuplicate: integer('preview_duplicate', { mode: 'boolean' }),
  previewIgnore: integer('preview_ignore', { mode: 'boolean' }),
  typeId: integer('type_id').references(() => messageTypes.id),
  extractedAmount: text('extracted_amount'),
  extractedCurrency: text('extracted_currency'),
  // Renamed from extracted_account (migration 0014, HDD-TODO
  // #36) — a tagged `from_account` span always resolves the source side
  // (against cardAccounts rows where kind='account'); the old
  // accountResolvesSide dropdown that used to make this ambiguous is gone.
  extractedFromAccount: text('extracted_from_account'),
  extractedCard: text('extracted_card'),
  extractedDate: text('extracted_date'),
  extractedTime: text('extracted_time'),
  extractedAvailableBalance: text('extracted_available_balance'),
  // Renamed from extracted_merchant (migration 0014, HDD-TODO
  // #36) — unifies the old real-merchant-name concept with the old tagged
  // `account`-as-destination concept into one destination-side field.
  // Looked up against cardAccounts (both kind='card' and kind='account')
  // first; falls back to the literal captured text unchanged when no
  // mapping row matches (preserves the old real-merchant behavior, e.g.
  // "Water Supplier", which has no mapping row and isn't meant to have
  // one). Item 9.1/9.8's original destination_name-fallback role is
  // unchanged, just renamed.
  extractedToAccount: text('extracted_to_account'),
  // HDD-TODO #133 — per-message highest-precedence account override, set via
  // the Edit-extracted-fields popup's account picker
  // (ReviewTable.tsx/HistoryTable.tsx). Distinct from
  // extractedFromAccount/extractedToAccount above, which are raw lookup keys
  // matched against card_accounts.identifier (tiers 1-3 in
  // resolve-accounts.ts) and keep their existing meaning unchanged — a
  // manually-picked Firefly account name would be silently ignored if
  // written into those columns (extractedFromAccount has no literal
  // fallback at all; extractedToAccount's fallback risks a coincidental
  // identifier collision). manualFromAccount/manualToAccount hold a literal
  // Firefly account name directly (mirrors messageTypes.fromAccount/
  // toAccount); manualFromAccountMappingId/manualToAccountMappingId hold a
  // live reference to a card_accounts row instead (mirrors
  // messageTypes.fromAccountMappingId/toAccountMappingId, HDD-TODO #117).
  // Mutually exclusive within each pair, app-enforced (no DB CHECK — same
  // convention as messageTypes' own pairing) — see edit.ts/edit-posted.ts.
  manualFromAccount: text('manual_from_account'),
  manualFromAccountMappingId: integer('manual_from_account_mapping_id').references(() => cardAccounts.id),
  manualToAccount: text('manual_to_account'),
  manualToAccountMappingId: integer('manual_to_account_mapping_id').references(() => cardAccounts.id),
  // #262 — Firefly account id of a manualFromAccount/manualToAccount picked
  // from the live list in the Edit popup (null for a typed name, a mapping, or
  // a pre-#262 row). Set only with its name; the payload then sends
  // source_id/destination_id, so a same-named account of another kind
  // (expense "X" vs liability "X") can't be hit.
  manualFromAccountId: integer('manual_from_account_id'),
  manualToAccountId: integer('manual_to_account_id'),
  // Dynamic-token Phase B — JSON string `{"<dynamic token name>":"<captured
  // value>",...}` for every `token:<name>`-tagged span the matched type's
  // pattern captured (see classify.ts's projectTokens). Null when the type
  // has no token spans, or none matched (kept null rather than '{}' so an
  // empty case is a fast falsy check at every read site, same convention as
  // rawPayload/fireflyPostError elsewhere in this table).
  tokenValues: text('token_values'),
  computedBaseAmount: text('computed_base_amount'),
  fireflyTransactionId: text('firefly_transaction_id'),
  fireflyPostError: text('firefly_post_error'),
  // Captured on every post attempt (success or failure) so Review/History can
  // show the actual API call, not just a flattened error string.
  fireflyRequestPayload: text('firefly_request_payload'),
  fireflyResponseStatus: integer('firefly_response_status'),
  fireflyResponseBody: text('firefly_response_body'),
  // Free-text per-message note, posted verbatim into Firefly's own `notes`
  // field on the transaction split — distinct from descriptionTemplate's
  // interpolated `description`. Settable both pre-post (Review edit popup)
  // and post-post (History edit-posted popup); never passed through
  // interpolateDescription, this is literal user text, not a template.
  customNote: text('custom_note'),
  // Firefly `category_name` on the transaction split — plain string, Firefly
  // auto-creates the category if the name doesn't already exist there
  // (same auto-create precedent as an unmatched source_name/destination_name
  // — see FireflyAccountSelect.tsx's #81 comment). Settable pre- and
  // post-post, same as customNote above.
  category: text('category'),
  // Firefly `tags` on the transaction split — a JSON-encoded string array,
  // same raw-text-column convention as `tokenValues` above (parsed only at
  // the point of use: draftFromMessage/saveEdit in the UI, and
  // buildFireflyPayloadForMessage when constructing the real Firefly
  // payload). Firefly auto-creates any tag name that doesn't already exist.
  tags: text('tags'),
  // HDD-TODO #200 — Firefly split transaction: raw JSON SplitPart[] (length
  // >= 2, see src/lib/splits.ts), same raw-text convention as `tags`. null =
  // not split. While set, the top-level category/tags above are ignored by
  // the payload builder — each part carries its own.
  splits: text('splits'),
  // HDD-TODO #217 — set on source='manual_tx' rows, which have no type
  // to supply a Firefly direction or description template. HDD-TODO #243 —
  // also the per-row override on a row whose type is 'dynamic' (null = auto).
  // Ignored for any other row; the payload builder reads the type's value.
  direction: text('direction', { enum: ['withdrawal', 'deposit', 'transfer'] }),
  description: text('description'),
  // Auto-tag rules — provenance for the two columns above. Non-null means "this
  // field's current value was written by an auto-tag rule, not by a human";
  // edit.ts/edit-posted.ts clear the matching one back to null the moment a
  // human writes that field, so ownership transfers permanently.
  //
  // TWO columns, per-field, not one shared flag — deliberately, because
  // never-clobber is applied per field: a row can legitimately carry a
  // hand-typed category alongside rule-seeded tags, and one flag could not
  // describe that state.
  //
  // Timestamps rather than a rule-id FK, also deliberately: deleting a rule
  // then needs no cascade here, and the value's provenance survives the
  // rule that produced it. No FK for the same reason.
  categoryAutoTaggedAt: integer('category_auto_tagged_at', { mode: 'number' }),
  tagsAutoTaggedAt: integer('tags_auto_tagged_at', { mode: 'number' }),
  // HDD-TODO #256 — the auto_approve_rules row that auto-approved this message.
  // Set only by applyAutoApproveRule (pending_review → auto_approved); never
  // for template auto-approve or human approval. Kept through the rule's own
  // post (auto_approved) or failed post (post_failed), through a History edit
  // (editPostedMessage → approved / edit_failed: the only way those statuses
  // carry it, shown as "Auto-approved ✏️") and through History Delete
  // (deleted). Cleared by: a human Approve or Settings retry of a failed post,
  // any return to pending_review (Send back, rematch, rejected-row edit,
  // undecidable direction), and deleting the rule (its unposted post_failed
  // rows also go to pending_review then).
  autoApproveRuleId: integer('auto_approve_rule_id').references(() => autoApproveRules.id),
  createdAt: integer('created_at', { mode: 'number' }).notNull(),
});

// HDD-TODO #217 — saved starting points for a manual transaction (cash with
// no SMS). Pure form presets: nothing references this table, and a message
// created from a template keeps no link back to it. No date/time column by
// design — the form always opens at "now". currency null = use the asset
// account's own currency; amount is a decimal string like messages.extractedAmount.
export const manualTxTemplates = sqliteTable('manual_tx_templates', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  direction: text('direction', { enum: ['withdrawal', 'deposit', 'transfer'] }).notNull(),
  fromAccount: text('from_account'),
  toAccount: text('to_account'),
  amount: text('amount'),
  description: text('description'),
  category: text('category'),
  // JSON string array, same convention as messages.tags.
  tags: text('tags'),
  note: text('note'),
  currency: text('currency'),
  createdAt: integer('created_at', { mode: 'number' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'number' }).notNull(),
});

export const settings = sqliteTable('settings', {
  id: integer('id').primaryKey().default(1),
  fireflyUrl: text('firefly_url').notNull().default(''),
  fireflyToken: text('firefly_token').notNull().default(''),
  // §15 open question resolved: folded into the single-row settings table
  // alongside the Firefly fields rather than a separate table, since it's
  // the same small fixed field set pattern.
  cfAccessClientId: text('cf_access_client_id').notNull().default(''),
  cfAccessClientSecret: text('cf_access_client_secret').notNull().default(''),
  // Webhook URL the Tasker export POSTs to. Prefilled from the browser's
  // origin in the settings UI but stored explicitly and editable, since the
  // webhook's CF Access application may live on a different hostname than
  // the UI (§13 — separate Access applications, not guaranteed same host).
  webhookUrl: text('webhook_url').notNull().default(''),
  // BSSID (access point MAC) for the Retry task's Wifi-Connected trigger —
  // mirrors the user's own proven Tasker config (State code 160) rather than
  // an unverified generic connectivity-change event code. Personal network
  // data, so it lives in this private settings row, not in generator source.
  retryTriggerBssid: text('retry_trigger_bssid').notNull().default(''),
  // Item 5/6/7.1 — the generated .prj.xml's <name>, editable so it doesn't
  // silently collide with an existing "Ashkeeper" project on import.
  taskerProjectName: text('tasker_project_name').notNull().default('Ashkeeper'),
  // Every known-working reference .prj.xml carries a
  // top-level <dmetric>WIDTH,HEIGHT</dmetric> (target device's own screen
  // resolution in pixels) that the generator has no way to know on its own.
  // Empty string = omit the element entirely (prior, still-untested-as-a-
  // fix behavior). UNCONFIRMED whether this is required for import to
  // succeed — see tasker-export.ts's round-2 changelog comment.
  taskerScreenDmetric: text('tasker_screen_dmetric').notNull().default(''),
  // Item 5 — the Content-Disposition filename for the
  // generated .prj.xml download. Empty string = compute a default of
  // `${taskerProjectName || 'Ashkeeper'}.prj.xml` at export time rather than
  // storing a duplicate of that default here.
  taskerExportFilename: text('tasker_export_filename').notNull().default(''),
  // §7.6/§15 — was a hardcoded 'JOD' constant in fx.ts (single-tenant
  // assumption). Item 16: user-configurable so a foreign-currency check
  // isn't hardcoded to one deployment's home currency.
  preferredCurrency: text('preferred_currency').notNull().default('JOD'),
  // HDD-TODO #88 — user-added hostnames merged into TUNNEL_HOSTNAMES/
  // CSRF_ALLOWED_HOSTNAMES (src/lib/allowed-hosts.ts) at process start only;
  // a value saved here has no effect until the process is restarted (see
  // that file's own comment and the /api/system/restart endpoint). JSON-
  // encoded array of bare hostnames, e.g. '["192.168.1.50"]'.
  extraAllowedHosts: text('extra_allowed_hosts').notNull().default('[]'),
  updatedAt: integer('updated_at', { mode: 'number' }).notNull().default(0),
});
