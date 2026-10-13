// Auto-tag rules — cross-island signal for the ⚡ "create an auto-tag rule from
// this message" button on the Edit-extracted-fields popup's Category and
// Tags rows (ReviewTable/HistoryTable). ReviewTable/HistoryTable and
// SettingsButton are separate Preact roots (client:only, no shared
// component tree), so a window CustomEvent is the established idiom —
// mirroring account-override-event.ts, the first inward-flowing use of it
// (a table telling Settings to open and prefill itself).
import { parseTags } from './tags.js';

export const AUTO_TAG_RULE_EVENT = 'ashkeeper:open-auto-tag-rule';

export interface AutoTagRuleEventDetail {
  typeId: number | null;
  // Display label for the message type — "<name> (<bankSlug>)", matching
  // the Auto tag pane's own <select> option labels. Carried so the pane can
  // show the prefilled type immediately, before its own
  // GET /api/message-types has resolved; without it the <select> would sit
  // blank for the first frames of a dialog opened specifically to show a
  // finished rule.
  typeLabel: string | null;
  // Owner Decision 4 — these are the row's `ingestResolvedFrom` /
  // `ingestResolvedTo`, NOT `resolvedFrom`/`resolvedTo`. The ingest* pair is
  // tier-0-excluded: card mappings, the type's static defaults and the
  // global account_overrides redirect all apply, the per-message manual
  // From/To redirect does not. That is exactly what matchAutoTagRules
  // matches on, and resolve-accounts.test.ts pins the two together so a
  // drift fails a unit test instead of producing a rule that silently never
  // fires.
  //
  // Both are computed server-side by attachResolvedFrom/attachResolvedTo and
  // shipped on the row. Do NOT reintroduce any client-side derivation of
  // them — see .claude/skills/derived-server-value-not-invertible-client-side.
  fromAccount: string | null;
  toAccount: string | null;
  // From the LIVE editDraft, not the saved message row — the flow is "I just
  // typed 🍽️ Takeout, now make it a rule".
  category: string | null;
  tags: string[];
  focus: 'category' | 'tags';
  // Date.now(), not just a dedupe key — same rationale as
  // account-override-event.ts's: clicking the shortcut again for a
  // *different* message while Settings is already open on the Auto tag pane
  // needs to re-fire the prefill effect even though the pane itself doesn't
  // unmount. A payload built only from the rule's own fields wouldn't change
  // if the user clicked the same field twice in a row.
  token: number;
}

// Guards the incomplete-criteria case here (not only at each call site) so a
// future caller doesn't have to remember: owner Decision 3 makes all three
// criteria required, so a payload missing any of them describes a rule the
// API would reject and the matcher could never fire.
//
// An ingestResolved* side is still legitimately null on some rows — a row
// with no message type, or one whose mapping chain is broken and fails loud
// per HDD-TODO #177 rather than falling through to a plausible default. The
// guard is "this name didn't resolve", not "this row was redirected".
export function requestAutoTagRule(detail: Omit<AutoTagRuleEventDetail, 'token'>) {
  if (detail.typeId === null || !detail.fromAccount || !detail.toAccount) return;
  window.dispatchEvent(new CustomEvent<AutoTagRuleEventDetail>(AUTO_TAG_RULE_EVENT, {
    detail: { ...detail, token: Date.now() },
  }));
}

// The message-row fields the ⚡ button needs to build a rule. Structurally
// satisfied by a full row from GET /api/messages (and by ReviewTable's /
// HistoryTable's own Message interface), declared narrowly so the pure
// helpers below can be unit-tested without a 40-field fixture.
export interface AutoTagRuleSourceRow {
  typeId: number | null;
  typeName: string | null;
  bankSlug: string;
  category: string | null;
  // Raw JSON text, same convention as messages.tags.
  tags: string | null;
  ingestResolvedFrom: string | null;
  ingestResolvedTo: string | null;
}

// Why the ⚡ is disabled, or null when it is usable. A string here is both
// the reason and the button's own `title`, so a disabled button explains
// itself instead of just looking broken.
//
// Shared by both tables rather than written twice: these are the same three
// cases either way, and a copy in each file is a copy free to drift.
export function autoTagRuleDisabledReason(row: AutoTagRuleSourceRow | null): string | null {
  if (!row) return 'No transaction selected.';
  if (row.typeId === null) return 'This transaction has no message type yet — an auto-tag rule needs one.';
  // NOT "this row was redirected" — a manually redirected row prefills
  // fine, because ingestResolved* is the tier-0-excluded name. This is the
  // genuinely-unresolved case: a broken card/account mapping chain, which
  // fails loud per HDD-TODO #177 rather than falling back to a plausible
  // default.
  if (!row.ingestResolvedFrom || !row.ingestResolvedTo) {
    return "This transaction's From or To account doesn't resolve — an auto-tag rule needs both.";
  }
  return null;
}

// Builds the event payload from a message row. Returns null when the row
// can't support a rule, mirroring autoTagRuleDisabledReason's own verdict so
// the two can't disagree about whether a row is usable.
//
// Every field comes off the row. category/tags are read from the row rather
// than from the live edit draft because the ⚡ now SAVES the draft first
// (owner's call, code-review finding 2) and then re-reads the row — so the
// row IS the draft, committed, and there is only one source for the values.
export function autoTagDetailFromRow(
  row: AutoTagRuleSourceRow,
  focus: 'category' | 'tags',
): Omit<AutoTagRuleEventDetail, 'token'> | null {
  if (autoTagRuleDisabledReason(row) !== null) return null;
  return {
    typeId: row.typeId,
    typeLabel: row.typeName ? `${row.typeName} (${row.bankSlug})` : null,
    fromAccount: row.ingestResolvedFrom,
    toAccount: row.ingestResolvedTo,
    category: row.category?.trim() || null,
    tags: parseTags(row.tags),
    focus,
  };
}

// Re-reads one message after the ⚡'s save, so the rule is built from the
// committed row rather than from the pre-save one.
//
// This is not belt-and-braces. `extractedCard` is editable in that very
// popup and feeds resolution tiers 1-3, so a save genuinely CAN change
// ingestResolvedFrom/ingestResolvedTo — reusing the pre-save values would
// reintroduce exactly the silently-never-firing rule this feature spent a
// round removing. GET /api/messages?id= runs the same attachResolvedFrom/
// attachResolvedTo pass every table row goes through, so the values are the
// server's, never derived here.
export async function fetchAutoTagRuleSource(messageId: number): Promise<AutoTagRuleSourceRow | null> {
  try {
    const res = await fetch(`/api/messages?id=${messageId}`);
    if (!res.ok) return null;
    const rows = await res.json() as AutoTagRuleSourceRow[];
    return rows[0] ?? null;
  } catch {
    return null;
  }
}
