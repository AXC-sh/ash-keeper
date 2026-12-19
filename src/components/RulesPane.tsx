// #278 — Settings → Rules: one card per Rule (the name a transaction posts
// under) with its SMS names, auto tag lines and auto approve; a wizard to add
// one (Match → Alias → Auto tag → Auto approve); and the shared Tokens list.
// Replaces the Account overrides, Auto tag, Auto approve and Dynamic tokens
// panes. API: /api/rules… (src/lib/rules.ts). Owner decisions are
// quoted where they shape the UI.
import { useState, useEffect, useMemo } from 'preact/hooks';
import { ConfigProvider, Modal, AutoComplete, Select, Switch, Button, Steps } from 'antd';
import {
  DeleteOutlined, EditOutlined, CheckOutlined, CloseOutlined, PlusOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import { FireflyAccountSelect, type AccountFieldValue } from './FireflyAccountSelect.jsx';
import { buildAmoledTheme } from './antd-theme.js';
import { useFontSizePx } from './useFontSize.js';
import { useIsMobile } from './useIsMobile.js';
import { notify } from './notify.js';
import { selectChevronStyle } from './select-style.js';
import { useFireflyCategories, useFireflyTags, rememberFireflyCategoryAndTags } from './useFireflyCategoriesAndTags.js';
import { pluralize } from './plural.js';
import { CollapseChevron } from './ApiCallModal.js';
import {
  INPUT_STYLE, LABEL_STYLE, READONLY_FIELD_STYLE, AUTO_TAG_CARD_STYLE, AUTO_TAG_ACTION_ROW_STYLE,
  AUTO_TAG_ICON_BTN_STYLE, AUTO_TAG_WHEN_STYLE, AUTO_TAG_VALUE_STYLE, AUTO_TAG_FIELD_GRID, AUTO_TAG_FIELD_GRID_MOBILE,
  AUTO_TAG_OUTLINE_BTN_STYLE, AUTO_TAG_EMBER_BTN_STYLE, DYNAMIC_TOKEN_ICON_BTN_STYLE,
  AutoTagPill, autoTagAccountName, autoTagPreviewText, type AutoTagApplyResult,
} from './settings-styles.js';
import { compileSmsName } from '../lib/sms-name.js';
import { formatFriendlyDateTime } from '../lib/format-date.js';
import { indexAccountTypes, isYourAccount, type AccountTypeIndex } from '../lib/account-kinds.js';
import type { FireflyAccount } from '../lib/firefly.js';
import type { AccountOverrideEventDetail } from '../lib/account-override-event.js';
import type { AutoTagRuleEventDetail } from '../lib/auto-tag-event.js';
import { AUTO_APPROVE_CHANGED_EVENT, type AutoApproveEventDetail } from '../lib/auto-approve-event.js';

// Prefill focus targets (SettingsPopup's runPrefillFocus finds them by id).
// One per source, as before #278: the alias picker is clicked (desktop) so its
// list opens; the other two are commit controls, focused so one key commits.
export const ACCOUNT_OVERRIDE_FOCUS_TARGET_ID = 'ak-account-override-focus-target';
export const AUTO_TAG_FOCUS_TARGET_ID = 'ak-auto-tag-focus-target';
export const AUTO_APPROVE_FOCUS_TARGET_ID = 'ak-auto-approve-focus-target';

export type RulesPrefill =
  | { kind: 'account-override'; detail: AccountOverrideEventDetail }
  | { kind: 'auto-tag'; detail: AutoTagRuleEventDetail }
  | { kind: 'auto-approve'; detail: AutoApproveEventDetail };

interface RuleMatch { id: number; smsName: string; isPattern: boolean }
interface TagLine {
  id: number; messageTypeId: number; typeName: string | null; bankSlug: string | null;
  fromAccount: string | null; category: string | null; tags: string[];
}
interface Rule {
  id: number; accountName: string; accountId: number | null;
  autoApprove: boolean; autoApproveMaxAmount: string | null;
  matches: RuleMatch[]; tagLines: TagLine[];
  kind: { alias: boolean; tag: boolean; approve: boolean };
  myAccount: boolean | null;
}
interface MessageTypeOption { id: number; name: string; bankSlug: string }
interface Token { id: number; name: string; shape: string }
interface TagDraft { typeId: number | null; from: AccountFieldValue | null; category: string; tags: string[] }
type Saved = { id?: number; waitingCount?: number; waitingIds?: number[]; deleted?: boolean };
// The Review row fields the waiting list shows (GET /api/messages, server-resolved).
interface WaitingRow {
  id: number; smsTs: string; resolvedFrom: string | null; resolvedTo: string | null;
  extractedAmount: string | null; extractedCurrency: string | null;
}

// #278 (owner): "The confirm lists each row (date, From → To, amount) before
// anything posts." Two lines per row so nothing scrolls sideways at 390px; a
// long list scrolls inside the dialog.
function WaitingList({ ids, rows }: { ids: number[]; rows: Map<number, WaitingRow> }) {
  return (
    <div data-testid="waiting-list">
      <p style={{ margin: 0 }}>They are in Review and match this Rule. Only these are approved; choose No to leave them there.</p>
      <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', maxHeight: '40vh', overflowY: 'auto' }}>
        {ids.map((id) => {
          const r = rows.get(id);
          return (
            <li key={id} data-testid="waiting-row" style={{ padding: '8px 0', borderTop: '1px solid var(--color-border)', overflowWrap: 'anywhere' }}>
              {r ? (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', color: 'var(--color-muted)', fontSize: '0.8rem' }}>
                    <span>{formatFriendlyDateTime(r.smsTs)}</span>
                    <span style={{ whiteSpace: 'nowrap' }}>{[r.extractedAmount, r.extractedCurrency].filter(Boolean).join(' ')}</span>
                  </div>
                  <div><span dir="auto">{r.resolvedFrom ?? '—'}</span> → <span dir="auto">{r.resolvedTo ?? '—'}</span></div>
                </>
              ) : <span style={{ color: 'var(--color-muted)' }}>Message {id} (details couldn't be loaded)</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// #280 (owner, T1): "a confirm lists the SMS names that will start matching as
// patterns; Yes saves, No leaves everything as it is." Same list shape as
// WaitingList: wraps at 390px, a long list scrolls inside the dialog.
interface PatternName { smsName: string; ruleName: string }
function PatternNameList({ names }: { names: PatternName[] }) {
  return (
    <div>
      <p style={{ margin: 0 }}>These SMS names will start matching as patterns. No leaves everything as it is.</p>
      <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', maxHeight: '40vh', overflowY: 'auto' }}>
        {names.map((n) => (
          <li key={n.smsName} data-testid="pattern-name-row" style={{ padding: '8px 0', borderTop: '1px solid var(--color-border)', overflowWrap: 'anywhere' }}>
            <div dir="auto">{n.smsName}</div>
            <div dir="auto" style={{ color: 'var(--color-muted)', fontSize: '0.8rem' }}>Rule "{n.ruleName}"</div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// The server's JSON 409 for a token that needs that confirm (tokenPatternConfirm), else null.
function patternNamesToConfirm(error: string): PatternName[] | null {
  try {
    const body = JSON.parse(error) as { confirmNeeded?: boolean; smsNames?: PatternName[] };
    return body?.confirmNeeded ? body.smsNames ?? [] : null;
  } catch {
    return null;
  }
}

const MUTED: preact.JSX.CSSProperties = { color: 'var(--color-muted)', fontSize: '0.75rem', margin: 0 };
const ERROR: preact.JSX.CSSProperties = { color: '#c05040', fontSize: '0.75rem', margin: '8px 0 0' };
const TEXT_INPUT: preact.JSX.CSSProperties = { ...INPUT_STYLE, background: undefined, border: undefined };
// The mockup's "+ Add" (#278 Mock278 ADD_BTN): same outline as the pane's icon buttons.
const ADD_BTN: preact.JSX.CSSProperties = {
  background: 'none', border: '1px solid var(--color-border)', borderRadius: '4px', color: 'var(--color-muted)',
  cursor: 'pointer', padding: '6px 12px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center',
  justifyContent: 'center', gap: '4px', alignSelf: 'flex-start',
};
const off = (disabled: boolean): preact.JSX.CSSProperties =>
  (disabled ? { opacity: 0.5, cursor: 'not-allowed' } : {});

// Same rule as the backend's parseStaticAmount: positive plain decimal, or empty (no cap).
const isValidCap = (v: string) => v === '' || (/^\d+(\.\d+)?$/.test(v) && /[1-9]/.test(v));

// Owner: the kind line is the steps a Rule has, e.g. "Alias + Auto tag + Auto approve".
export function kindLine(kind: Rule['kind']): string {
  return [kind.alias && 'Alias', kind.tag && 'Auto tag', kind.approve && 'Auto approve'].filter(Boolean).join(' + ');
}

const typeLabel = (l: { typeName: string | null; bankSlug: string | null; messageTypeId: number }) =>
  (l.typeName ? (l.bankSlug ? `${l.typeName} (${l.bankSlug})` : l.typeName) : `Message type ${l.messageTypeId}`);

// Covers line for an SMS name: which names seen in the SMS it turns into the Rule.
export function coversText(smsName: string, tokens: Map<string, string>, seen: string[]): string {
  const name = smsName.trim();
  if (!name) return '';
  const pattern = compileSmsName(name, tokens);
  const hits = pattern ? seen.filter((s) => pattern.test(s)) : seen.filter((s) => s === name);
  const unknown = [...name.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]).filter((t) => !tokens.has(t));
  const note = unknown.length ? ` · ${unknown.map((t) => `{${t}}`).join(', ')} is not a token, so it is plain text` : '';
  if (!hits.length) return `Covers no name seen in your messages yet${note}`;
  const shown = hits.slice(0, 3).map((h) => `${h} ✓`).join(' · ');
  return `Covers: ${shown}${hits.length > 3 ? ` · and ${hits.length - 3} more` : ''}${note}`;
}

async function sendJson(url: string, method: string, body?: unknown): Promise<{ ok: true; body: Saved & Record<string, unknown> } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, {
      method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) return { ok: false, error: await res.text() };
    return { ok: true, body: res.status === 204 ? {} : await res.json() };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

function TypeSelect({ value, onPick, types }: { value: number | null; onPick: (id: number | null) => void; types: MessageTypeOption[] }) {
  return (
    <select
      value={value ?? ''}
      onChange={(e: Event) => { const raw = (e.target as HTMLSelectElement).value; onPick(raw ? Number(raw) : null); }}
      // .ak-override-input owns idle/hover/focus (inline-style-blocks-css-pseudo-state); #189 ellipsis.
      className="ak-override-input"
      style={selectChevronStyle({ ...TEXT_INPUT, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' })}
      aria-label="Message type"
    >
      <option value="">Message type</option>
      {types.map((t) => <option key={t.id} value={t.id}>{`${t.name} (${t.bankSlug})`}</option>)}
    </select>
  );
}

// Category + tags inputs. #168 round 7: the remembered on-focus value keeps
// the AutoComplete's list from filtering itself empty on a filled field.
function CategoryTags({ draft, set }: { draft: TagDraft; set: (d: TagDraft) => void }) {
  const categories = useFireflyCategories();
  const tags = useFireflyTags();
  const [focusValue, setFocusValue] = useState('');
  return (
    <>
      <div style={{ minWidth: 0 }}>
        <label style={LABEL_STYLE}>Category</label>
        <AutoComplete
          value={draft.category}
          options={categories.map((c) => ({ value: c }))}
          onChange={(v: string) => set({ ...draft, category: v })}
          placeholder="Category"
          aria-label="Category"
          onFocus={() => setFocusValue(draft.category)}
          filterOption={(input: string, option?: { value: string }) =>
            input === focusValue || (option?.value ?? '').toLowerCase().includes(input.toLowerCase())}
          style={{ width: '100%' }}
        />
      </div>
      <div style={{ minWidth: 0 }}>
        <label style={LABEL_STYLE}>Tags</label>
        <Select
          mode="tags" value={draft.tags} options={tags.map((t) => ({ value: t }))}
          onChange={(v: string[]) => set({ ...draft, tags: v })} placeholder="Tags" aria-label="Tags" style={{ width: '100%' }} tokenSeparators={[',']}
        />
      </div>
    </>
  );
}

// Message type, "only From" (optional — owner: "Each auto tag line can add
// 'only From X' as a condition"), category and tags.
function TagLineFields({ draft, set, types, ruleName, isMobile }: {
  draft: TagDraft; set: (d: TagDraft) => void; types: MessageTypeOption[]; ruleName: string; isMobile: boolean;
}) {
  const grid: preact.JSX.CSSProperties = { display: 'grid', gridTemplateColumns: isMobile ? AUTO_TAG_FIELD_GRID_MOBILE : AUTO_TAG_FIELD_GRID, gap: '10px 12px' };
  return (
    <div style={grid}>
      <div style={{ minWidth: 0, gridColumn: '1 / -1' }}>
        <label style={LABEL_STYLE}>Message type</label>
        <TypeSelect value={draft.typeId} onPick={(typeId) => set({ ...draft, typeId })} types={types} />
      </div>
      <div style={{ minWidth: 0 }}>
        <label style={LABEL_STYLE}>Only From (optional)</label>
        <FireflyAccountSelect value={draft.from} onChange={(from) => set({ ...draft, from })} placeholder="Any From" allowCustom grouped showMappingTab={false} />
      </div>
      <div style={{ minWidth: 0 }}>
        <label style={LABEL_STYLE}>To</label>
        <span dir="auto" style={{ ...AUTO_TAG_VALUE_STYLE, color: 'var(--color-muted)' }}>{ruleName || '—'}</span>
      </div>
      <CategoryTags draft={draft} set={set} />
    </div>
  );
}

const tagDraftOk = (d: TagDraft) => d.typeId !== null && (!!d.category.trim() || d.tags.length > 0);
const tagDraftBody = (d: TagDraft) => ({
  messageTypeId: d.typeId, fromAccount: autoTagAccountName(d.from) || null, category: d.category.trim() || null, tags: d.tags,
});
const EMPTY_TAG: TagDraft = { typeId: null, from: null, category: '', tags: [] };

// Dry-run preview strip for retro-apply (a question, not an outcome). Inline,
// not a nested Modal: #168 round 4.
function ApplyStrip({ result, scope, busy, onApply, onClose }: {
  result: AutoTagApplyResult; scope: string; busy: boolean; onApply: () => void; onClose: () => void;
}) {
  const changes = result.categoriesSet + result.tagsSet > 0;
  return (
    <div data-testid="apply-strip" style={{
      padding: '10px 14px', borderRadius: '6px', background: '#1a1510', border: '1px solid var(--color-border)',
      fontSize: '0.8rem', color: 'var(--color-muted)', display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap',
    }}>
      <span>{autoTagPreviewText(result, scope)}</span>
      <span style={{ marginLeft: 'auto', display: 'flex', gap: '8px' }}>
        {changes && (
          <button onClick={onApply} disabled={busy} style={{ ...AUTO_TAG_EMBER_BTN_STYLE, ...off(busy) }}>{busy ? 'Applying…' : 'Apply'}</button>
        )}
        <button onClick={onClose} style={AUTO_TAG_OUTLINE_BTN_STYLE}>{changes ? 'Cancel' : 'Dismiss'}</button>
      </span>
    </div>
  );
}

interface CardCtx {
  types: MessageTypeOption[];
  currency: string;
  tokens: Map<string, string>;
  seen: string[];
  isMobile: boolean;
  reload: () => Promise<void>;
  confirmApproveOn: (name: string, unknown: boolean) => Promise<boolean>;
  offerWaiting: (saved: Saved | null) => Promise<void>;
  confirmDelete: (title: string, content: string, run: () => Promise<void>) => void;
  apply: { key: string | null; result: AutoTagApplyResult | null; busy: boolean; run: (key: string, body: Record<string, unknown>, dryRun: boolean) => void; close: () => void };
}

function RuleCard({ rule, open, onToggle, ctx, prefillTag, prefillCap, focusHead }: {
  rule: Rule; open: boolean; onToggle: () => void; ctx: CardCtx; prefillTag?: TagDraft; prefillCap?: string | null; focusHead?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newMatch, setNewMatch] = useState('');
  const [lineDraft, setLineDraft] = useState<TagDraft | null>(prefillTag ?? null);
  const [editLine, setEditLine] = useState<number | null>(null);
  const [capDraft, setCapDraft] = useState(prefillCap ?? rule.autoApproveMaxAmount ?? '');
  const [capEditing, setCapEditing] = useState(false);
  const [renaming, setRenaming] = useState<AccountFieldValue | null>(null);
  const capOk = isValidCap(capDraft.trim());
  const name = rule.accountName;

  // One write: show its error, or reload and report whether the Rule went away (Q7).
  async function write(url: string, method: string, body?: unknown): Promise<Saved | null> {
    setBusy(true);
    setError(null);
    const r = await sendJson(url, method, body);
    setBusy(false);
    if (!r.ok) { setError(r.error); return null; }
    const gone = r.body.deleted === true || r.body.ruleDeleted === true;
    // Owner Q7: "Empty cards disappear on their own."
    if (gone) notify.info(`"${name}" had nothing left, so it was removed.`);
    await ctx.reload();
    return r.body;
  }

  async function addMatch() {
    const smsName = newMatch.trim();
    if (!smsName) return;
    if (await write(`/api/rules/${rule.id}/matches`, 'POST', { smsName })) setNewMatch('');
  }

  async function saveLine(lineId: number | null) {
    if (!lineDraft || !tagDraftOk(lineDraft)) return;
    const saved = lineId === null
      ? await write(`/api/rules/${rule.id}/tag-lines`, 'POST', tagDraftBody(lineDraft))
      : await write(`/api/rules/${rule.id}/tag-lines/${lineId}`, 'PUT', tagDraftBody(lineDraft));
    if (!saved) return;
    rememberFireflyCategoryAndTags(lineDraft.category, lineDraft.tags);
    setLineDraft(null);
    setEditLine(null);
  }

  async function setApprove(on: boolean) {
    // #280: fail closed — null means Firefly's account list didn't load.
    if (on && rule.myAccount !== false && !(await ctx.confirmApproveOn(name, rule.myAccount === null))) return;
    if (on && !capOk) return;
    const saved = await write(`/api/rules/${rule.id}`, 'PUT', on ? { autoApprove: true, autoApproveMaxAmount: capDraft.trim() || null } : { autoApprove: false });
    if (on) void ctx.offerWaiting(saved);
  }

  async function saveCap() {
    if (!capOk) return;
    if (await write(`/api/rules/${rule.id}`, 'PUT', { autoApproveMaxAmount: capDraft.trim() || null })) setCapEditing(false);
  }

  async function rename() {
    const accountName = autoTagAccountName(renaming);
    if (!accountName) return;
    const id = renaming?.kind === 'firefly' && renaming.id ? Number(renaming.id) : null;
    if (await write(`/api/rules/${rule.id}`, 'PUT', { accountName, accountId: id })) setRenaming(null);
  }

  const cardStyle: preact.JSX.CSSProperties = { ...AUTO_TAG_CARD_STYLE, ...(ctx.isMobile ? { padding: '14px 12px' } : null) };
  const lineForm = (lineId: number | null) => lineDraft && (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '8px 0' }}>
      <TagLineFields draft={lineDraft} set={setLineDraft} types={ctx.types} ruleName={name} isMobile={ctx.isMobile} />
      <div style={AUTO_TAG_ACTION_ROW_STYLE}>
        <button
          id={lineId === null && prefillTag ? AUTO_TAG_FOCUS_TARGET_ID : undefined}
          onClick={() => void saveLine(lineId)}
          disabled={busy || !tagDraftOk(lineDraft)}
          aria-label={lineId === null ? 'Add auto tag line' : 'Save auto tag line'}
          title={lineId === null ? 'Add' : 'Save'}
          style={{ ...AUTO_TAG_ICON_BTN_STYLE, ...off(busy || !tagDraftOk(lineDraft)) }}
        ><CheckOutlined /></button>
        <button onClick={() => { setLineDraft(null); setEditLine(null); }} aria-label="Cancel" title="Cancel" style={AUTO_TAG_ICON_BTN_STYLE}><CloseOutlined /></button>
      </div>
    </div>
  );

  return (
    <div style={cardStyle} data-testid="rule-card" data-rule={name}>
      <button
        type="button" className="ak-autotag-head" aria-expanded={open} onClick={onToggle}
        // The ⇄ landing focuses the opened card's header; data-prefill="focus"
        // tells runPrefillFocus not to click it (a click would close the card).
        id={focusHead ? ACCOUNT_OVERRIDE_FOCUS_TARGET_ID : undefined} data-prefill={focusHead ? 'focus' : undefined}
        style={{
          margin: `-14px ${ctx.isMobile ? '-12px' : '-16px'} ${open ? '0' : '-14px'}`,
          padding: ctx.isMobile ? '14px 12px' : '14px 16px', borderRadius: open ? '7px 7px 0 0' : '7px',
        }}
      >
        <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' }}>
          <span dir="auto" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
          <span data-testid="rule-kind" style={MUTED}>{kindLine(rule.kind)}</span>
        </span>
        <span className="ak-autotag-chevron"><CollapseChevron open={open} /></span>
      </button>
      {open && (
        <>
          <div>
            <label style={LABEL_STYLE}>SMS names</label>
            {rule.matches.length === 0 && <p style={{ ...MUTED, marginBottom: '6px' }} dir="auto">None: this Rule applies to "{name}" as it comes.</p>}
            {rule.matches.map((m) => (
              <div key={m.id} style={{ marginBottom: '6px' }}>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <span dir="auto" style={{ ...AUTO_TAG_VALUE_STYLE, flex: 1, minWidth: 0 }}>{m.smsName}</span>
                  <button
                    onClick={() => void write(`/api/rules/${rule.id}/matches/${m.id}`, 'DELETE')} disabled={busy}
                    aria-label={`Remove SMS name ${m.smsName}`} title="Remove" style={{ ...AUTO_TAG_ICON_BTN_STYLE, ...off(busy) }}
                  ><CloseOutlined /></button>
                </div>
                {m.isPattern && <p dir="auto" style={{ ...MUTED, marginTop: '4px' }}>{coversText(m.smsName, ctx.tokens, ctx.seen)}</p>}
              </div>
            ))}
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <input
                type="text" value={newMatch} dir="auto" placeholder="Another SMS name, or one with {token}" aria-label="New SMS name"
                onInput={(e: Event) => setNewMatch((e.target as HTMLInputElement).value)}
                onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Enter') void addMatch(); }}
                className="ak-override-input" style={{ ...TEXT_INPUT, flex: 1, minWidth: 0, width: 'auto' }}
              />
              <button onClick={() => void addMatch()} disabled={busy || !newMatch.trim()} style={{ ...ADD_BTN, alignSelf: 'center', ...off(busy || !newMatch.trim()) }}>
                <PlusOutlined /> Add
              </button>
            </div>
            {newMatch.trim() && <p dir="auto" style={{ ...MUTED, marginTop: '4px' }}>{coversText(newMatch, ctx.tokens, ctx.seen)}</p>}
          </div>

          <div>
            <label style={LABEL_STYLE}>Auto tag</label>
            {rule.tagLines.map((l, i) => (
              <div key={l.id} data-testid="tag-line" style={{ padding: '8px 0', borderBottom: i === rule.tagLines.length - 1 ? 'none' : '1px solid var(--color-card-glass-border)' }}>
                {editLine === l.id ? lineForm(l.id) : (
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
                    <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      <span dir="auto" style={{ ...MUTED, fontSize: '0.8rem' }}>
                        {typeLabel(l)} · {l.fromAccount ? `only From ${l.fromAccount}` : 'any From'}
                      </span>
                      <span style={{ display: 'flex', flexWrap: 'wrap', rowGap: '4px' }}>
                        {l.category && <AutoTagPill text={l.category} />}
                        {l.tags.map((t) => <AutoTagPill key={t} text={t} />)}
                      </span>
                    </span>
                    <span style={AUTO_TAG_ACTION_ROW_STYLE}>
                      <button
                        onClick={() => ctx.apply.run(`line-${l.id}`, { tagLineId: l.id }, true)} disabled={ctx.apply.busy}
                        aria-label="Apply this line to matching pending messages" title="Apply this line to matching pending messages"
                        style={{ ...AUTO_TAG_ICON_BTN_STYLE, ...off(ctx.apply.busy) }}
                      ><ThunderboltOutlined /></button>
                      <button
                        onClick={() => { setEditLine(l.id); setLineDraft({ typeId: l.messageTypeId, from: l.fromAccount ? { kind: 'firefly', name: l.fromAccount } : null, category: l.category ?? '', tags: l.tags }); }}
                        aria-label="Edit auto tag line" title="Edit" style={AUTO_TAG_ICON_BTN_STYLE}
                      ><EditOutlined /></button>
                      <button
                        onClick={() => ctx.confirmDelete(
                          'Delete this auto tag line?',
                          'Messages it already tagged keep their category and tags. Only messages classified from now on stop being tagged by it.',
                          async () => { await write(`/api/rules/${rule.id}/tag-lines/${l.id}`, 'DELETE'); },
                        )}
                        disabled={busy} aria-label="Delete auto tag line" title="Delete" style={{ ...AUTO_TAG_ICON_BTN_STYLE, ...off(busy) }}
                      ><DeleteOutlined /></button>
                    </span>
                  </div>
                )}
                {ctx.apply.key === `line-${l.id}` && ctx.apply.result && (
                  <div style={{ marginTop: '8px' }}>
                    <ApplyStrip result={ctx.apply.result} scope="this line" busy={ctx.apply.busy}
                      onApply={() => ctx.apply.run(`line-${l.id}`, { tagLineId: l.id }, false)} onClose={ctx.apply.close} />
                  </div>
                )}
              </div>
            ))}
            {editLine === null && lineDraft ? lineForm(null) : (
              <button onClick={() => { setEditLine(null); setLineDraft({ ...EMPTY_TAG }); }} style={{ ...ADD_BTN, marginTop: rule.tagLines.length ? '4px' : 0 }}>
                <PlusOutlined /> Add auto tag
              </button>
            )}
          </div>

          <div>
            <label style={LABEL_STYLE}>Auto approve</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 12px' }}>
              <Switch
                id={prefillCap !== undefined && !rule.autoApprove ? AUTO_APPROVE_FOCUS_TARGET_ID : undefined}
                size="small" checked={rule.autoApprove} disabled={busy || (!rule.autoApprove && !capOk)}
                aria-label={`Auto approve ${name}`} onChange={(v: boolean) => void setApprove(v)}
              />
              {rule.autoApprove && !capEditing ? (
                <>
                  <span style={{ color: 'var(--color-muted)', fontSize: '0.8rem' }}>
                    {rule.autoApproveMaxAmount === null ? 'no limit' : `up to ${rule.autoApproveMaxAmount} ${ctx.currency}`}
                  </span>
                  <button onClick={() => { setCapDraft(rule.autoApproveMaxAmount ?? ''); setCapEditing(true); }} aria-label="Edit max amount" title="Edit max amount" style={AUTO_TAG_ICON_BTN_STYLE}><EditOutlined /></button>
                </>
              ) : (
                <>
                  <input
                    type="text" inputMode="decimal" value={capDraft} placeholder={`Max amount (${ctx.currency})`} aria-label="Max amount"
                    aria-invalid={!capOk} onInput={(e: Event) => setCapDraft((e.target as HTMLInputElement).value)}
                    className="ak-override-input" style={{ ...TEXT_INPUT, flex: '1 1 160px', minWidth: 0, width: 'auto' }}
                  />
                  {capEditing && (
                    <span style={AUTO_TAG_ACTION_ROW_STYLE}>
                      <button onClick={() => void saveCap()} disabled={busy || !capOk} aria-label="Save max amount" title="Save" style={{ ...AUTO_TAG_ICON_BTN_STYLE, ...off(busy || !capOk) }}><CheckOutlined /></button>
                      <button onClick={() => setCapEditing(false)} aria-label="Cancel" title="Cancel" style={AUTO_TAG_ICON_BTN_STYLE}><CloseOutlined /></button>
                    </span>
                  )}
                </>
              )}
            </div>
            {!capOk && <p style={ERROR}>Max amount must be a positive number like 15.000, or empty.</p>}
            <p style={{ ...MUTED, marginTop: '6px' }} dir="auto">
              Messages from or to {name} are approved and posted automatically, up to the max amount in {ctx.currency}
              {' '}(empty: no limit). Other currencies, and anything over it, go to Review.
            </p>
          </div>

          {renaming && (
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <FireflyAccountSelect value={renaming} onChange={setRenaming} placeholder="New name" allowCustom grouped showMappingTab={false} />
              </div>
              <span style={AUTO_TAG_ACTION_ROW_STYLE}>
                <button onClick={() => void rename()} disabled={busy || !autoTagAccountName(renaming)} aria-label="Save name" title="Save" style={{ ...AUTO_TAG_ICON_BTN_STYLE, ...off(busy || !autoTagAccountName(renaming)) }}><CheckOutlined /></button>
                <button onClick={() => setRenaming(null)} aria-label="Cancel" title="Cancel" style={AUTO_TAG_ICON_BTN_STYLE}><CloseOutlined /></button>
              </span>
            </div>
          )}
          {error && <p style={ERROR}>{error}</p>}
          <span style={AUTO_TAG_ACTION_ROW_STYLE}>
            <button onClick={() => setRenaming({ kind: 'firefly', name })} aria-label={`Rename ${name}`} title="Rename" style={AUTO_TAG_ICON_BTN_STYLE}><EditOutlined /></button>
            <button
              onClick={() => ctx.confirmDelete(
                `Delete the Rule "${name}"?`,
                'Its SMS names, auto tag lines and auto approve go with it. Messages keep the values it already set; transactions it approved stay in Firefly.',
                async () => { await write(`/api/rules/${rule.id}`, 'DELETE'); },
              )}
              disabled={busy} aria-label={`Delete ${name}`} title="Delete" style={{ ...AUTO_TAG_ICON_BTN_STYLE, ...off(busy) }}
            ><DeleteOutlined /></button>
          </span>
        </>
      )}
    </div>
  );
}

// ─── New rule wizard ────────────────────────────────────────────────────────
// Owner: "these are like a wizard and they complete each other". Match is
// required; Alias, Auto tag and Auto approve can be skipped.
const STEPS = ['Match', 'Alias', 'Auto tag', 'Auto approve'];

export interface WizardStart { step: number; match: string; alias: AccountFieldValue | null; tag: TagDraft; focus?: 'alias' | 'tag' }

function RuleWizard({ start, rules, ctx, accountIndex, onDone, onCancel }: {
  start: WizardStart; rules: Rule[]; ctx: CardCtx; accountIndex: AccountTypeIndex | null;
  onDone: (ruleName: string) => void; onCancel: () => void;
}) {
  const [step, setStep] = useState(start.step);
  const [match, setMatch] = useState(start.match);
  const [alias, setAlias] = useState<AccountFieldValue | null>(start.alias);
  const [aliasSkipped, setAliasSkipped] = useState(start.step > 1 && !start.alias);
  const [tag, setTag] = useState<TagDraft>(start.tag);
  const [tagSkipped, setTagSkipped] = useState(false);
  // Owner: "Off by default" — "You switch it on on purpose."
  const [approveOn, setApproveOn] = useState(false);
  // null = untouched: shows the joined Rule's own cap (#280).
  const [capEdited, setCapEdited] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const smsName = match.trim();
  const isPattern = compileSmsName(smsName, ctx.tokens) !== null;
  const owner = rules.find((r) => r.matches.some((m) => m.smsName === smsName));
  const aliasName = aliasSkipped ? '' : autoTagAccountName(alias);
  const ruleName = aliasName || smsName;
  const joins = rules.find((r) => r.accountName === ruleName);
  const pickedId = alias?.kind === 'firefly' && alias.id && !aliasSkipped ? Number(alias.id) : null;
  // #280 (owner): joining a Rule "keep[s] the existing cap unless you change it, and warn[s]".
  const cap = capEdited ?? joins?.autoApproveMaxAmount ?? '';
  const capOk = isValidCap(cap.trim());
  const capText = (c: string | null) => (c ? `up to ${c} ${ctx.currency}` : 'no limit');
  const joinWarning = joins?.autoApprove
    ? `"${joins.accountName}" already approves automatically, ${capText(joins.autoApproveMaxAmount)}.`
      + (capOk && cap.trim() !== (joins.autoApproveMaxAmount ?? '') ? ` Turning approve on here changes that to ${capText(cap.trim() || null)}.` : '')
    : null;
  const stepOk = [
    !!smsName && !owner,
    !!aliasName,
    tagDraftOk(tag),
    capOk,
  ][step];
  const used = [aliasName && aliasName !== smsName && 'Alias', !tagSkipped && step > 2 && 'Auto tag'].filter(Boolean);

  async function finish(approve: boolean) {
    if (approve) {
      const mine = joins ? joins.myAccount : (accountIndex ? isYourAccount(ruleName, accountIndex, pickedId) : null);
      if (mine !== false && !(await ctx.confirmApproveOn(ruleName, mine === null))) return;
    }
    const matches = aliasName && aliasName !== smsName ? [smsName] : [];
    const tagLines = tagSkipped ? [] : [tagDraftBody(tag)];
    setBusy(true);
    setError(null);
    let saved: Saved | null = null;
    let failed: string | null = null;
    if (joins) {
      // The alias is an existing Rule: this SMS name, line and approve join its
      // card in one request, all or nothing (#280), so Finish can be retried.
      if (!matches.length && !tagLines.length && !approve) failed = `"${ruleName}" already has a Rule; this adds nothing to it.`;
      else {
        const r = await sendJson(`/api/rules/${joins.id}`, 'PUT', {
          matches, tagLines,
          // The picked Firefly id fills a Rule that has none; an id it has stays.
          ...(pickedId !== null && joins.accountId === null ? { accountId: pickedId } : {}),
          ...(approve ? { autoApprove: true, autoApproveMaxAmount: cap.trim() || null } : {}),
        });
        if (r.ok) saved = r.body; else failed = r.error;
      }
    } else {
      const r = await sendJson('/api/rules', 'POST', {
        accountName: ruleName, accountId: pickedId, matches, tagLines,
        autoApprove: approve, autoApproveMaxAmount: approve ? cap.trim() || null : null,
      });
      if (r.ok) saved = r.body; else failed = r.error;
    }
    setBusy(false);
    await ctx.reload();
    if (failed) { setError(failed); return; }
    if (!tagSkipped) rememberFireflyCategoryAndTags(tag.category, tag.tags);
    if (approve) void ctx.offerWaiting(saved);
    onDone(ruleName);
  }

  function next(skip: boolean) {
    setError(null);
    if (step === 1) setAliasSkipped(skip);
    if (step === 2) setTagSkipped(skip);
    if (step === 3) { void finish(!skip && approveOn); return; }
    setStep(step + 1);
  }

  function back() {
    setError(null);
    if (step === 0) { onCancel(); return; }
    // Coming back to a step un-skips it, so its Next works again.
    if (step - 1 === 1) setAliasSkipped(false);
    if (step - 1 === 2) setTagSkipped(false);
    setStep(step - 1);
  }

  const field = (label: string, node: preact.ComponentChildren, hint?: string) => (
    <div style={{ minWidth: 0 }}>
      <label style={LABEL_STYLE}>{label}</label>
      {node}
      {hint && <p style={{ ...MUTED, marginTop: '4px' }} dir="auto">{hint}</p>}
    </div>
  );
  // Skip is not offered where the step can't be skipped: Match, and Alias for a {token} name.
  const canSkip = step > 0 && !(step === 1 && isPattern);

  return (
    <div data-testid="rule-wizard">
      <label style={LABEL_STYLE}>New rule</label>
      <div style={{ margin: '4px 0 16px' }}>
        <Steps
          size="small" responsive={false} titlePlacement={ctx.isMobile ? 'vertical' : 'horizontal'} current={step}
          items={STEPS.map((t, i) => ({ title: t, content: i === 0 || ctx.isMobile ? undefined : 'Optional' }))}
        />
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '16px' }}>
        {step === 0 && field('Name as it appears in the SMS', (
          <>
            <input
              type="text" value={match} dir="auto" aria-label="Name as it appears in the SMS" placeholder="e.g. SHOP NAME or SHOP {branch}"
              onInput={(e: Event) => setMatch((e.target as HTMLInputElement).value)}
              onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Enter' && stepOk) next(false); }}
              className="ak-override-input" style={TEXT_INPUT}
            />
            {smsName && <p data-testid="covers" dir="auto" style={{ ...MUTED, marginTop: '4px' }}>{coversText(smsName, ctx.tokens, ctx.seen)}</p>}
            {owner && <p style={ERROR} dir="auto">Already an SMS name of the Rule "{owner.accountName}".</p>}
          </>
        ), 'Put a {token} from the Tokens list where part of the name varies; one Rule then covers every variant.')}
        {step === 1 && field('Show as', (
          <FireflyAccountSelect id={ACCOUNT_OVERRIDE_FOCUS_TARGET_ID} value={alias} onChange={setAlias} placeholder="Name in Firefly" allowCustom grouped showMappingTab={false} />
        ), isPattern
          ? 'A name with a {token} needs the name it posts under in Firefly.'
          : `The name "${smsName}" posts under in Firefly. Skip to keep the SMS name. A new name only works as an expense destination or revenue source.`)}
        {step === 1 && aliasName && joins && <p style={MUTED} dir="auto">Joins the existing Rule "{joins.accountName}".</p>}
        {step === 2 && <TagLineFields draft={tag} set={setTag} types={ctx.types} ruleName={ruleName} isMobile={ctx.isMobile} />}
        {step === 3 && (
          <>
            {field(`Max amount (${ctx.currency})`, (
              <input
                type="text" inputMode="decimal" value={cap} aria-label="Max amount" aria-invalid={!capOk}
                onInput={(e: Event) => setCapEdited((e.target as HTMLInputElement).value)} className="ak-override-input" style={TEXT_INPUT}
              />
            ), 'Leave empty for no limit. Other currencies, and anything over it, go to Review.')}
            {joinWarning && <p data-testid="join-approve-warning" style={MUTED} dir="auto">{joinWarning}</p>}
            <span style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <Switch size="small" checked={approveOn} onChange={setApproveOn} aria-label="Approve automatically" />
              <span style={{ color: 'var(--color-muted)', fontSize: '0.8rem' }}>Approve automatically</span>
            </span>
            {!capOk && <p style={ERROR}>Max amount must be a positive number like 15.000, or empty.</p>}
          </>
        )}
        <p data-testid="wizard-kind" style={MUTED} dir="auto">{ruleName ? `${ruleName}: ` : ''}{[...used, step === 3 && approveOn && 'Auto approve'].filter(Boolean).join(' + ') || 'Match only'}</p>
      </div>
      {error && <p style={{ ...ERROR, marginBottom: '8px' }} dir="auto">{error}</p>}
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <Button onClick={() => back()} disabled={busy}>{step === 0 ? 'Cancel' : 'Back'}</Button>
        {canSkip && <Button onClick={() => next(true)} disabled={busy}>Skip</Button>}
        <Button
          id={start.focus === 'tag' && step === 2 ? AUTO_TAG_FOCUS_TARGET_ID : undefined}
          type="primary" onClick={() => next(false)} disabled={busy || !stepOk}
        >{step === 3 ? 'Create rule' : 'Next'}</Button>
      </div>
    </div>
  );
}

// ─── Tokens ─────────────────────────────────────────────────────────────────
// Owner: "One token list, managed in a 'Tokens' section of the Rules pane;
// usable in SMS names and in Message type patterns alike." Moved from the
// Dynamic tokens pane (same grid, same .ak-override-input inputs).

// Client-side pre-check only; POST/PUT /api/dynamic-tokens re-validate. The
// 'u' flag matches the server and classify().
function shapeCompiles(shape: string): boolean {
  try { new RegExp(shape, 'u'); return true; } catch { return false; }
}

const TOKEN_ACTION_WIDTH = '76px';
const TOKEN_ROW_GRID = `minmax(0, 1fr) minmax(0, 1fr) ${TOKEN_ACTION_WIDTH}`;

function TokensSection({ tokens, reload, confirmDelete, confirmPatterns }: {
  tokens: Token[]; reload: () => Promise<void>; confirmDelete: CardCtx['confirmDelete'];
  confirmPatterns: (title: string, names: PatternName[]) => Promise<boolean>;
}) {
  const [newName, setNewName] = useState('');
  const [newShape, setNewShape] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editShape, setEditShape] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // title: the #280 confirm's, shown when the name turns SMS names into patterns.
  async function save(url: string, method: string, name: string, shape: string, title: string, after: () => void, confirmed = false) {
    if (!name.trim()) return;
    if (shape.trim() && !shapeCompiles(shape.trim())) { setError(`"${shape.trim()}" isn't a valid regex.`); return; }
    setBusy(true);
    setError(null);
    const r = await sendJson(url, method, {
      ...(method === 'POST'
        ? { name: name.trim(), ...(shape.trim() ? { shape: shape.trim() } : {}) }
        : { name: name.trim(), shape: shape.trim() || '\\S+' }),
      ...(confirmed ? { confirm: true } : {}),
    });
    setBusy(false);
    if (!r.ok) {
      const names = confirmed ? null : patternNamesToConfirm(r.error);
      if (names) {
        if (await confirmPatterns(title, names)) await save(url, method, name, shape, title, after, true);
        return;
      }
      setError(r.error);
      return;
    }
    after();
    // A rename rewrites {old} to {new} in Rule SMS names (owner: "Rewrite the SMS names").
    await reload();
  }

  return (
    <div data-testid="tokens-section">
      <label style={LABEL_STYLE}>Tokens</label>
      <p style={{ ...MUTED, margin: '0 0 10px' }}>
        A token names a part that varies. Write <code>{'{name}'}</code> in a Rule's SMS name to cover every variant, or tag it
        in the message type builder, where its value is stored per message. Shape is the regex fragment it matches — leave
        blank for <code>\S+</code>. Renaming one updates the SMS names that use it.
      </p>
      {tokens.length === 0 && <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: '0 0 12px' }}>No tokens yet.</p>}
      {tokens.map((t) => (
        <div key={t.id} data-testid="token-row" style={{ display: 'grid', gridTemplateColumns: TOKEN_ROW_GRID, gap: '8px', marginBottom: '6px', alignItems: 'center' }}>
          {editingId === t.id ? (
            <>
              <input type="text" value={editName} aria-label="Token name" onInput={(e: Event) => setEditName((e.target as HTMLInputElement).value)} className="ak-override-input" style={TEXT_INPUT} dir="auto" />
              <input type="text" value={editShape} aria-label="Token shape" placeholder="\S+" onInput={(e: Event) => setEditShape((e.target as HTMLInputElement).value)} className="ak-override-input" style={{ ...TEXT_INPUT, fontFamily: 'var(--font-mono)' }} dir="ltr" />
              <div style={{ display: 'flex', gap: '4px' }}>
                <button onClick={() => void save(`/api/dynamic-tokens/${t.id}`, 'PUT', editName, editShape, `Rename token "${t.name}" to "${editName.trim()}"?`, () => setEditingId(null))} disabled={busy || !editName.trim()} aria-label="Save token" title="Save" style={{ ...DYNAMIC_TOKEN_ICON_BTN_STYLE, ...off(busy || !editName.trim()) }}><CheckOutlined /></button>
                <button onClick={() => setEditingId(null)} aria-label="Cancel" title="Cancel" style={DYNAMIC_TOKEN_ICON_BTN_STYLE}><CloseOutlined /></button>
              </div>
            </>
          ) : (
            <>
              <span style={READONLY_FIELD_STYLE} dir="auto">{t.name}</span>
              <span style={{ ...READONLY_FIELD_STYLE, fontFamily: 'var(--font-mono)' }} dir="ltr">{t.shape}</span>
              <div style={{ display: 'flex', gap: '4px' }}>
                <button onClick={() => { setEditingId(t.id); setEditName(t.name); setEditShape(t.shape); setError(null); }} aria-label={`Edit token ${t.name}`} title="Edit" style={DYNAMIC_TOKEN_ICON_BTN_STYLE}><EditOutlined /></button>
                <button
                  onClick={() => confirmDelete(
                    `Delete token "${t.name}"?`,
                    'Message types that already tag this token keep matching and posting normally; only new tags in the type builder lose it. A token a Rule SMS name uses can\'t be deleted.',
                    async () => {
                      const r = await sendJson(`/api/dynamic-tokens/${t.id}`, 'DELETE');
                      if (!r.ok) { notify.error(`Delete failed: ${r.error}`); return; }
                      await reload();
                    },
                  )}
                  aria-label={`Delete token ${t.name}`} title="Delete" style={DYNAMIC_TOKEN_ICON_BTN_STYLE}
                ><DeleteOutlined /></button>
              </div>
            </>
          )}
        </div>
      ))}
      <div style={{ display: 'grid', gridTemplateColumns: TOKEN_ROW_GRID, gap: '8px', alignItems: 'center', marginTop: '10px' }}>
        <input type="text" value={newName} placeholder="Token name (e.g. ref)" aria-label="New token name" onInput={(e: Event) => setNewName((e.target as HTMLInputElement).value)} className="ak-override-input" style={TEXT_INPUT} dir="auto" />
        <input type="text" value={newShape} placeholder="Shape — leave blank for \S+" aria-label="New token shape" onInput={(e: Event) => setNewShape((e.target as HTMLInputElement).value)} className="ak-override-input" style={{ ...TEXT_INPUT, fontFamily: 'var(--font-mono)' }} dir="ltr" />
        <button
          onClick={() => void save('/api/dynamic-tokens', 'POST', newName, newShape, `Add token "${newName.trim()}"?`, () => { setNewName(''); setNewShape(''); })}
          disabled={busy || !newName.trim()}
          style={{ ...ADD_BTN, alignSelf: 'center', padding: '6px 0', ...off(busy || !newName.trim()) }}
        ><PlusOutlined /> Add</button>
      </div>
      {error && <p style={ERROR}>{error}</p>}
    </div>
  );
}

// ─── The pane ───────────────────────────────────────────────────────────────

// Where a prefill lands. Pure, so the routing is unit-tested.
export function prefillLanding(prefill: RulesPrefill | null | undefined, rules: Rule[]):
  | { card: number; tag?: TagDraft; cap?: string | null; focusHead?: boolean }
  | { wizard: WizardStart }
  | null {
  if (!prefill) return null;
  if (prefill.kind === 'auto-approve') {
    const r = rules.find((x) => x.id === prefill.detail.ruleId) ?? rules.find((x) => x.accountName === prefill.detail.alias);
    return r ? { card: r.id, cap: prefill.detail.maxAmount } : null;
  }
  if (prefill.kind === 'auto-tag') {
    const d = prefill.detail;
    const tag: TagDraft = { typeId: d.typeId, from: d.fromAccount ? { kind: 'firefly', name: d.fromAccount } : null, category: d.category ?? '', tags: d.tags };
    const r = rules.find((x) => x.accountName === d.toAccount);
    // No Rule by that name yet: a new one named after it, alias skipped, on the Auto tag step.
    return r ? { card: r.id, tag } : { wizard: { step: 2, match: d.toAccount ?? '', alias: null, tag, focus: 'tag' } };
  }
  // "Override this account" on a name that already is a Rule's name or SMS name:
  // owner "Open that Rule's card" — "You land on the existing Rule instead of
  // starting a new one." Otherwise the name becomes an SMS name of the Rule
  // picked as its alias.
  const name = prefill.detail.accountName;
  const r = rules.find((x) => x.accountName === name) ?? rules.find((x) => x.matches.some((m) => m.smsName === name));
  if (r) return { card: r.id, focusHead: true };
  return { wizard: { step: 1, match: prefill.detail.accountName, alias: null, tag: { ...EMPTY_TAG }, focus: 'alias' } };
}

export function RulesPane({ prefill }: { prefill?: RulesPrefill | null }) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [types, setTypes] = useState<MessageTypeOption[]>([]);
  const [tokens, setTokens] = useState<Token[]>([]);
  const [seen, setSeen] = useState<string[]>([]);
  const [currency, setCurrency] = useState('');
  const [accountIndex, setAccountIndex] = useState<AccountTypeIndex | null>(null);
  const [loading, setLoading] = useState(true);
  const [openIds, setOpenIds] = useState<Set<number>>(() => new Set());
  const [query, setQuery] = useState('');
  const [wizard, setWizard] = useState<WizardStart | null>(null);
  const [landing, setLanding] = useState<ReturnType<typeof prefillLanding>>(null);
  const [applyState, setApplyState] = useState<{ key: string | null; result: AutoTagApplyResult | null; busy: boolean }>({ key: null, result: null, busy: false });
  const isMobile = useIsMobile();
  const fontSizePx = useFontSizePx();
  const theme = useMemo(() => buildAmoledTheme(16, fontSizePx), [fontSizePx]);
  // antd-themed-confirm-dialog: the hook form, so confirms render in the AMOLED theme.
  const [modal, modalContextHolder] = Modal.useModal();

  async function loadRules() {
    const [r, t] = await Promise.all([fetch('/api/rules'), fetch('/api/dynamic-tokens')]);
    if (r.ok) setRules(await r.json());
    if (t.ok) setTokens(await t.json());
    // Review re-reads which SMS names have approve on (useAutoApproveAliasIds).
    window.dispatchEvent(new Event(AUTO_APPROVE_CHANGED_EVENT));
  }

  useEffect(() => {
    void (async () => {
      try {
        const [r, ty, tk, st, sn] = await Promise.all([
          fetch('/api/rules'), fetch('/api/message-types'), fetch('/api/dynamic-tokens'), fetch('/api/settings'), fetch('/api/rules/seen-names'),
        ]);
        const list: Rule[] = r.ok ? await r.json() : [];
        setRules(list);
        if (ty.ok) setTypes(await ty.json());
        if (tk.ok) setTokens(await tk.json());
        if (st.ok) setCurrency(((await st.json()) as { preferredCurrency?: string }).preferredCurrency ?? 'JOD');
        if (sn.ok) setSeen(await sn.json());
        const land = prefillLanding(prefill, list);
        setLanding(land);
        if (land && 'wizard' in land) setWizard(land.wizard);
        if (land && 'card' in land) setOpenIds(new Set([land.card]));
      } finally {
        setLoading(false);
      }
    })();
    // Only for the wizard's My-accounts check on a new Rule; null when Firefly is unreachable.
    fetch('/api/firefly-accounts').then((res) => (res.ok ? res.json() : null))
      .then((a: FireflyAccount[] | null) => setAccountIndex(a ? indexAccountTypes(a) : null)).catch(() => {});
  }, []);

  // After the wizard: open the card it made or joined, once the reload has it.
  const [openName, setOpenName] = useState<string | null>(null);
  useEffect(() => {
    const r = openName ? rules.find((x) => x.accountName === openName) : undefined;
    if (r) { setOpenIds(new Set([r.id])); setOpenName(null); }
  }, [rules, openName]);

  const tokenShapes = useMemo(() => new Map(tokens.map((t) => [t.name, t.shape])), [tokens]);

  function confirmDelete(title: string, content: string, run: () => Promise<void>) {
    modal.confirm({ title, content, okText: 'Delete', okButtonProps: { danger: true }, onOk: run });
  }

  // Owner: turning it on for an own-account Rule "would approve every
  // <account> purchase, so the toggle there asks you to confirm."
  // #280 (owner): when Firefly's account list didn't load, "ask anyway (fail closed)".
  function confirmApproveOn(name: string, unknown: boolean): Promise<boolean> {
    return new Promise((resolve) => {
      modal.confirm({
        title: `Turn on auto approve for "${name}"?`,
        content: unknown
          ? `Firefly couldn't be checked, so it isn't known whether "${name}" is one of your own accounts. If it is, every transaction from or to it, up to the max amount, would be approved and posted without review.`
          : `"${name}" is one of your own accounts: every transaction from or to it, up to the max amount, would be approved and posted without review — every ${name} purchase too.`,
        okText: 'Turn on', cancelText: 'Cancel',
        onOk: () => resolve(true), onCancel: () => resolve(false),
      });
    });
  }

  function confirmPatterns(title: string, names: PatternName[]): Promise<boolean> {
    return new Promise((resolve) => {
      modal.confirm({
        title, content: <PatternNameList names={names} />, okText: 'Yes', cancelText: 'No',
        onOk: () => resolve(true), onCancel: () => resolve(false),
      });
    });
  }

  // #257 — after a switch-on, offer the rows already waiting in Review (the
  // server counts them, hand-set To included). The list is approved only on Yes.
  async function offerWaiting(saved: Saved | null) {
    const ids = saved?.waitingIds ?? [];
    const ruleId = saved?.id;
    if (!ruleId || ids.length === 0) return;
    let rows: WaitingRow[] = [];
    try {
      const res = await fetch('/api/messages?status=pending_review');
      if (res.ok) rows = (await res.json() as WaitingRow[]).filter((r) => ids.includes(r.id));
    } catch { /* the list falls back to "Message N" lines */ }
    const n = ids.length;
    modal.confirm({
      title: n === 1 ? 'Also approve this waiting message now?' : `Also approve these ${n} waiting messages now?`,
      content: <WaitingList ids={ids} rows={new Map(rows.map((r) => [r.id, r]))} />,
      okText: 'Yes', cancelText: 'No',
      onOk: async () => {
        const r = await sendJson(`/api/rules/${ruleId}/apply-waiting`, 'POST', { ids });
        if (!r.ok) { notify.error(r.error); return; }
        const b = r.body as unknown as { approved: number[]; failed: number[]; backToReview: number[] };
        const parts = [
          b.approved.length && `${b.approved.length} approved`,
          b.backToReview.length && `${b.backToReview.length} sent back to Review`,
          b.failed.length && `${b.failed.length} failed to post`,
        ].filter(Boolean);
        (b.failed.length ? notify.error : notify.success)(parts.length ? parts.join(', ') : 'Nothing approved: those messages changed meanwhile');
      },
    });
  }

  async function runApply(key: string, body: Record<string, unknown>, dryRun: boolean) {
    setApplyState((s) => ({ ...s, busy: true }));
    const r = await sendJson('/api/rules/apply', 'POST', { dryRun, ...body });
    if (!r.ok) { notify.error(r.error); setApplyState({ key: null, result: null, busy: false }); return; }
    const result = r.body as unknown as AutoTagApplyResult;
    if (dryRun) { setApplyState({ key, result, busy: false }); return; }
    setApplyState({ key: null, result: null, busy: false });
    if (result.failed.length > 0) {
      notify.error(`Auto tag applied to ${pluralize(result.changedIds.length, 'message')}, ${pluralize(result.failed.length, 'message')} failed.`);
    } else if (result.changedIds.length === 0) {
      notify.info('Auto tag — nothing to change.');
    } else {
      notify.success(`Auto tag applied — category on ${result.categoriesSet}, tags on ${result.tagsSet}.`);
    }
  }

  const ctx: CardCtx = {
    types, currency, tokens: tokenShapes, seen, isMobile, reload: loadRules, confirmApproveOn, offerWaiting, confirmDelete,
    apply: { ...applyState, run: (k, b, d) => void runApply(k, b, d), close: () => setApplyState({ key: null, result: null, busy: false }) },
  };

  const q = query.trim().toLowerCase();
  const shown = rules.filter((r) => !q || r.accountName.toLowerCase().includes(q) || r.matches.some((m) => m.smsName.toLowerCase().includes(q)));
  // Owner: "Any Rule whose name is one of your asset or liability accounts in
  // Firefly goes under 'My accounts'. Nothing stored; it follows Firefly."
  const payees = shown.filter((r) => !r.myAccount);
  const mine = shown.filter((r) => r.myAccount);
  const toggle = (id: number) => setOpenIds((prev) => { const n = new Set(prev); if (!n.delete(id)) n.add(id); return n; });
  const card = (r: Rule) => (
    <RuleCard
      key={r.id} rule={r} open={openIds.has(r.id)} onToggle={() => toggle(r.id)} ctx={ctx}
      prefillTag={landing && 'card' in landing && landing.card === r.id ? landing.tag : undefined}
      prefillCap={landing && 'card' in landing && landing.card === r.id && 'cap' in landing ? landing.cap : undefined}
      focusHead={!!(landing && 'card' in landing && landing.card === r.id && landing.focusHead)}
    />
  );
  const total = (f: (r: Rule) => number) => rules.reduce((n, r) => n + f(r), 0);
  const counts = [
    pluralize(rules.length, 'rule'), pluralize(total((r) => r.matches.length), 'SMS name'),
    pluralize(total((r) => r.tagLines.length), 'auto tag line'), `${total((r) => (r.autoApprove ? 1 : 0))} auto approve`,
  ].join(' · ');

  return (
    <ConfigProvider theme={theme}>
      {modalContextHolder}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
        <div>
          <label style={LABEL_STYLE}>Rules</label>
          <p style={{ ...MUTED, marginBottom: '10px' }}>
            One card per name a transaction posts under: the SMS names that turn into it, its auto tag lines and its auto approve.
            A value you set by hand is never overwritten.
          </p>
          {loading ? (
            <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: 0 }}>Loading…</p>
          ) : wizard ? (
            <RuleWizard
              start={wizard} rules={rules} ctx={ctx} accountIndex={accountIndex}
              onCancel={() => setWizard(null)}
              onDone={(name) => {
                setWizard(null);
                setLanding(null);
                setQuery('');
                setOpenName(name);
              }}
            />
          ) : (
            <>
              <div style={{ display: 'flex', gap: '8px', marginBottom: '12px', alignItems: 'center' }}>
                <input
                  type="text" value={query} dir="auto" placeholder="Search rules or SMS names" aria-label="Search rules"
                  onInput={(e: Event) => setQuery((e.target as HTMLInputElement).value)}
                  className="ak-override-input" style={{ ...TEXT_INPUT, flex: 1, minWidth: 0, width: 'auto' }}
                />
                <button
                  onClick={() => { setLanding(null); setWizard({ step: 0, match: query.trim(), alias: null, tag: { ...EMPTY_TAG } }); }}
                  style={{ ...ADD_BTN, alignSelf: 'center', whiteSpace: 'nowrap' }}
                ><PlusOutlined /> New rule</button>
              </div>
              <p data-testid="rules-counts" style={{ ...MUTED, marginBottom: '10px' }}>
                {q ? `Showing ${shown.length} of ${rules.length} · ` : ''}{counts}
              </p>
              {rules.length === 0 && <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: '0 0 12px' }}>No rules yet.</p>}
              {payees.map(card)}
              {mine.length > 0 && (
                <div data-testid="my-accounts" style={{ marginTop: '16px' }}>
                  <span style={AUTO_TAG_WHEN_STYLE}>My accounts</span>
                  <p style={{ ...MUTED, margin: '4px 0 10px' }}>Rules named after one of your asset or liability accounts in Firefly.</p>
                  {mine.map(card)}
                </div>
              )}
              {rules.some((r) => r.tagLines.length > 0) && (
                <div style={{ marginTop: '12px' }}>
                  {applyState.key === 'all' && applyState.result ? (
                    <ApplyStrip result={applyState.result} scope="any rule" busy={applyState.busy}
                      onApply={() => void runApply('all', {}, false)} onClose={ctx.apply.close} />
                  ) : (
                    <button onClick={() => void runApply('all', {}, true)} disabled={applyState.busy} style={{ ...AUTO_TAG_OUTLINE_BTN_STYLE, ...off(applyState.busy) }}>
                      <ThunderboltOutlined /> {applyState.busy ? 'Checking…' : 'Apply auto tag to matching pending messages'}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        {!loading && <TokensSection tokens={tokens} reload={loadRules} confirmDelete={confirmDelete} confirmPatterns={confirmPatterns} />}
      </div>
    </ConfigProvider>
  );
}
