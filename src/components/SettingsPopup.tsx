import { useState, useEffect, useRef, useMemo } from 'preact/hooks';
// This file used to be the only place in the codebase that imported
// `preact/compat` by its literal module specifier (for the manual
// createPortal wrap this component no longer needs — see the Modal/Drawer
// switch below). Removing that import entirely broke `astro check`/`tsc`
// project-wide: preact/compat's own .d.ts is what pulls the global
// `JSX.IntrinsicElements` augmentation into the TS program, and nothing
// else in this app imports it by that specifier (antd's own react/
// react-dom imports resolve to preact/compat only via Vite's runtime
// alias, which the TS type-checker does not follow). Losing it silently
// turned every JSX tag in every .tsx file under src/components into a
// ts(7026) error. Kept as a side-effect-only import so this doesn't
// regress again — do not remove without adding an equivalent
// `import 'preact/compat'` elsewhere first and confirming
// `pnpm exec astro check` stays at 0 errors project-wide, not just for
// this file. See .claude/skills/preact-compat-jsx-namespace-import/SKILL.md.
import 'preact/compat';
import { ConfigProvider, Modal, Drawer, Input, Dropdown, Tooltip, AutoComplete, Select } from 'antd';
import {
  SettingOutlined, DeleteOutlined, EditOutlined, CheckOutlined, CloseOutlined,
  FileDoneOutlined, EyeOutlined, EyeInvisibleOutlined, QuestionCircleOutlined, PlusOutlined,
  CopyOutlined, CheckCircleOutlined, CloseCircleOutlined, UndoOutlined, DownloadOutlined,
  ReloadOutlined, LoadingOutlined, MoreOutlined, MenuOutlined,
} from '@ant-design/icons';
import { TypeBuilder, type EditType } from './TypeBuilder.jsx';
import { BulkImportPane } from './BulkImportPane.jsx';
import { FireflyAccountSelect, type AccountFieldValue } from './FireflyAccountSelect.jsx';
import { pickedId } from './staged-accounts.js';
import { resolveMappingChain, type StoredCardMapping } from '../lib/resolve-accounts.js';
import { buildAmoledTheme } from './antd-theme.js';
import { useFontSizePx } from './useFontSize.js';
import { useIsMobile } from './useIsMobile.js';
import { useSwipeToClose } from './useSwipeToClose.js';
import { notify } from './notify.js';
import { selectChevronStyle } from './select-style.js';
import { useFireflyCategories, useFireflyTags, rememberFireflyCategoryAndTags } from './useFireflyCategoriesAndTags.js';
import { parseTags } from '../lib/tags.js';
import { CollapseChevron } from './ApiCallModal.js';
import type { AccountOverrideEventDetail } from '../lib/account-override-event.js';
import type { AutoTagRuleEventDetail } from '../lib/auto-tag-event.js';
import type { AutoApproveEventDetail } from '../lib/auto-approve-event.js';
import {
  INPUT_STYLE, READONLY_FIELD_STYLE, LABEL_STYLE, AUTO_TAG_ACTION_WIDTH, AUTO_TAG_FIELD_GRID, AUTO_TAG_FIELD_GRID_MOBILE, AUTO_TAG_CARD_STYLE, AUTO_TAG_ADD_CARD_STYLE, AUTO_TAG_ACTION_ROW_STYLE, AUTO_TAG_ICON_BTN_STYLE, autoTagAccountName, DYNAMIC_TOKEN_ICON_BTN_STYLE,
} from './settings-styles.js';
import { RulesPane, ACCOUNT_OVERRIDE_FOCUS_TARGET_ID, AUTO_TAG_FOCUS_TARGET_ID, AUTO_APPROVE_FOCUS_TARGET_ID } from './RulesPane.jsx';
import type { FireflyTokenEventDetail } from '../lib/firefly-auth.js';
import type { ManualTxTemplate } from '../lib/manual-row.js';

type Pane = 'appearance' | 'firefly' | 'message-types' | 'rules' | 'manual-templates' | 'currency-overrides' | 'bulk-import' | 'tasker' | 'network';

// ONE prefill slot, discriminated — not one nullable state per source.
//
// This started as two independent props (accountOverridePrefill,
// autoTagPrefill) and code review found the bug that shape guarantees:
// SettingsButton holds the state and is NEVER unmounted (only SettingsPopup
// is), and nothing cleared the other one, so the initializer's
// `a ? ... : b ? ... : 'appearance'` chain tested truthiness rather than
// recency. One ⇄ override click anywhere on the page permanently shadowed
// every later ⚡ — and, once a ⚡ had fired, a plain gear click reopened on a
// stale prefilled rule.
//
// "Two nullable states that must never both be set" is an invariant nothing
// enforces and that a third prefill source would make worse. A single slot
// makes newest-wins structural: there is nowhere for a stale prefill to
// survive, so no precedence rule can be got wrong later.
export type SettingsPrefill =
  | { kind: 'account-override'; detail: AccountOverrideEventDetail }
  | { kind: 'auto-tag'; detail: AutoTagRuleEventDetail }
  | { kind: 'auto-approve'; detail: AutoApproveEventDetail }
  // HDD-TODO #229 — toast "Open Settings" button after a Firefly 401.
  | { kind: 'firefly-token'; detail: FireflyTokenEventDetail };

// Which pane a freshly-opened Settings lands on. Pure and exported so
// settings-prefill.test.ts can pin it — "newest wins" is exactly the kind of
// property a later refactor quietly inverts, and the no-prefill case (a
// plain gear click must still open on Appearance) is the one most likely to
// be lost in the process.
export function initialPaneForPrefill(prefill: SettingsPrefill | null | undefined): Pane {
  if (!prefill) return 'appearance';
  if (prefill.kind === 'firefly-token') return 'firefly';
  // #278 — the alias, auto tag and auto approve sources all open Settings → Rules.
  return 'rules';
}

// What the Drawer/Modal's afterOpenChange should do once the open transition
// settles, or null when there is nothing to reach for.
//
// The two actions are genuinely different and must not be unified: a real
// .click() on FireflyAccountSelect's plain trigger opens its picker panel,
// which is the point for an account override (the user still has to choose a
// target). A ⚡ prefill arrives complete, so its target is the add row's
// commit button and .focus() is correct — a synthetic .click() on an antd
// AutoComplete/Select inside a Modal's own open transition is #168 rounds 3-5.
// (HDD-TODO #182 — the desktop/mobile split for 'click' lives in
// runPrefillFocus below, not here: this function's verdict is about WHICH
// element to reach for, not which real DOM event to fire on it at a given
// breakpoint.)
export function focusTargetForPrefill(
  prefill: SettingsPrefill | null | undefined,
): { id: string; action: 'click' | 'focus' } | null {
  if (!prefill) return null;
  // Plain text input: .focus() is right on desktop and mobile alike.
  if (prefill.kind === 'firefly-token') return { id: FIREFLY_TOKEN_FOCUS_TARGET_ID, action: 'focus' };
  // The prefill arrives complete (alias + cap): focus the Add button.
  if (prefill.kind === 'auto-approve') return { id: AUTO_APPROVE_FOCUS_TARGET_ID, action: 'focus' };
  return prefill.kind === 'account-override'
    ? { id: ACCOUNT_OVERRIDE_FOCUS_TARGET_ID, action: 'click' }
    : { id: AUTO_TAG_FOCUS_TARGET_ID, action: 'focus' };
}

// Applies focusTargetForPrefill's verdict. Shared by both shells so the
// Drawer and Modal branches can't drift apart.
//
// HDD-TODO #182 — a 'click' target degrades to .focus() on mobile,
// regardless of which prefill kind it came from. Root cause: FireflyAccountSelect
// renders its picker as a Popover on desktop but as its OWN Drawer at the
// mobile breakpoint, with the mobile trigger's onClick calling setOpen(true)
// directly (see FireflyAccountSelect.tsx's isMobile branch) — a scripted
// .click() on that trigger from inside this already-open Settings Drawer
// stacks a second ant-drawer-open on top of the first. A real .click() on
// desktop is safe (a Popover isn't a modal surface, nothing stacks) and must
// keep opening the picker per #155, so only the mobile path is touched.
// #180 already settled for "focused but not opened" reading as ready-to-act
// on mobile for the auto-tag path (.focus() on a plain button); this applies
// the same tradeoff here rather than inventing a third mechanism, and fixes
// it once in the shared applier so any future 'click' target on a
// breakpoint-switching picker inherits the fix instead of repeating #182
// per call site.
function runPrefillFocus(prefill: SettingsPrefill | null | undefined, isMobile: boolean) {
  const target = focusTargetForPrefill(prefill);
  if (!target) return;
  // #278: a target marked data-prefill="focus" (a Rules card header) is only focused.
  const act = (el: HTMLElement) => (target.action === 'click' && !isMobile && el.dataset.prefill !== 'focus' ? el.click() : el.focus());
  const el = document.getElementById(target.id);
  if (el) return act(el);
  // #263 — every target renders only after its pane's fetches land; on a slow
  // server that is after the open transition. Wait for it, then act once
  // (a second .click() would close FireflyAccountSelect's Popover again).
  const obs = new MutationObserver(() => {
    const late = document.getElementById(target.id);
    if (late) { obs.disconnect(); act(late); }
  });
  obs.observe(document.body, { childList: true, subtree: true });
  // shortcut: watches 10 s even if the popup closed first; move to an unmount cleanup if that ever misfires.
  setTimeout(() => obs.disconnect(), 10_000);
}

const FIREFLY_TOKEN_FOCUS_TARGET_ID = 'ak-firefly-token-focus-target';

interface SettingsData {
  fireflyUrl: string;
  tokenConfigured: boolean;
  preferredCurrency?: string;
}

// HDD-TODO #27 — matches GET /api/firefly-ping's response shape exactly
// (src/pages/api/firefly-ping.ts). Always HTTP 200; ok/error carry the
// outcome, not the status code.
interface FireflyPingResult {
  ok: boolean;
  latencyMs?: number;
  error?: string;
}

// HDD-TODO #88 — separate from SettingsData above (that interface is
// FireflyPane's own shape and several call sites destructure it directly;
// extending it there would mean every consumer of GET /api/settings picks
// up an unused field). NetworkPane fetches the same endpoint and only reads
// this one key out of the response.
interface NetworkSettingsData {
  extraAllowedHosts?: string[];
}

interface TaskerSettingsData {
  cfAccessClientId: string;
  cfAccessSecretConfigured: boolean;
  webhookUrl: string;
  retryTriggerBssid: string;
  taskerProjectName: string;
  taskerExportFilename: string;
}

interface MessageType {
  id: number;
  bankSlug: string;
  name: string;
  direction: string;
  pattern: string;
  fieldMap: Record<string, string>;
  fromAccount: string | null;
  toAccount: string | null;
  // HDD-TODO #117 — mutually exclusive with fromAccount/toAccount
  // respectively.
  fromAccountMappingId: number | null;
  toAccountMappingId: number | null;
  fromAccountId: number | null;
  toAccountId: number | null;
  descriptionTemplate: string | null;
  cardResolvesSide: 'source' | 'destination' | 'none';
  autoApprove: boolean;
  ignored: boolean;
  staticCurrency: string | null;
  staticAmount: string | null;
  useExternalId: boolean;
  errorIfDuplicateHash: boolean;
  sampleSms: string;
  sortOrder: number;
}

interface Bank {
  slug: string;
  displayName: string;
}

interface Props {
  onClose: () => void;
  // HDD-TODO #155 — whichever open-and-prefill request last fired,
  // or null for a plain gear/Ctrl+, open. One slot, not one per source; see
  // SettingsPrefill's own comment for the bug the two-state version shipped.
  prefill?: SettingsPrefill | null;
}

// Item #8 — Cinzel is the default font, so it goes first: getStoredFont()'s
// fallback and this <select>'s displayed order both derive from
// MAIN_FONT_OPTIONS[0], and AppLayout.astro's own body-style fallback (for a
// fresh visitor with nothing in localStorage yet) is kept in sync with it.
// HDD-TODO #65 — IBM Plex Sans moved to last in this list.
// HDD-TODO #80 — these stacks no longer append 'Noto Sans Arabic'. That
// fallback is now scoped to SMS body text only (.ak-sms-text in
// global.css), not applied app-wide via --font-family — see the comment on
// --font-sans/--font-mono in global.css for why.
const MAIN_FONT_OPTIONS = [
  { label: 'Cinzel', value: "'Cinzel', serif" },
  { label: 'Geist', value: "'Geist', sans-serif" },
  { label: 'JetBrains Mono', value: "'JetBrains Mono', monospace" },
  { label: 'IBM Plex Sans', value: "'IBM Plex Sans', sans-serif" },
];

// HDD-TODO #64, scope revised — split out of the main list into its own
// dedicated dropdown, but no longer shares the `font`/applyFont state with
// the Latin dropdown above (it originally did: AppearancePane rendered two
// <select>s both driving the same app-wide --font-family, so picking an
// Arabic font here actually changed the whole UI's font, not just SMS body
// text — surfaced as a real bug once the Settings dialog itself started
// rendering in whatever font was picked). Now drives its own `arabicFont`
// state / --font-arabic CSS var, applied only to SMS body text (View SMS
// popup, the SMS Body column in Triage/Ignored, TriageTable/BulkImportPane/
// SearchPalette's inline previews, ManualMessageDialog's compose textarea,
// TypeBuilder's raw-sample text — see global.css's .ak-sms-text comment for
// the full list). Tajawal/Cairo/Noto Sans Arabic/Noto Kufi Arabic are all
// Google Fonts, self-hosted as of HDD-TODO #79 (Noto Kufi Arabic added
// under #164 — see src/styles/fonts.css). Kawkab Mono is the one
// exception: it isn't on Google Fonts at all, so it's vendored locally —
// see the @font-face block in global.css and
// public/fonts/kawkab-mono/LICENSE.txt for provenance. First 4 match #80's
// own ticket listing verbatim. HDD-TODO #215: Noto Kufi Arabic moved to
// index 0, which is also the default for a user with no stored choice
// (getStoredArabicFont); keep global.css's --font-arabic and AppLayout.astro's
// ARABIC_FONT_VALUES in step with this list.
const ARABIC_FONT_OPTIONS = [
  { label: 'Noto Kufi Arabic', value: "'Noto Kufi Arabic', sans-serif" },
  { label: 'Kawkab Mono', value: "'Kawkab Mono', monospace" },
  { label: 'Cairo', value: "'Cairo', sans-serif" },
  { label: 'Noto Sans Arabic', value: "'Noto Sans Arabic', sans-serif" },
  { label: 'Tajawal', value: "'Tajawal', sans-serif" },
];

// Item HDD-TODO #12 / #251 — per-family weight data for the weight slider
// (driven only by AppearancePane's Latin/UI `font` state). 'variable' families
// are served by fonts.css as one variable woff2 per subset, so any weight in
// [min, max] renders distinctly and the slider steps by 50. 'static' families
// (Tajawal: Google has no variable file; Kawkab Mono: self-hosted statics in
// global.css) only have the listed real weights, so the slider is an index
// into that list. Ranges mirror the font-weight range in fonts.css; keep both
// in step. Keyed by each font's own value string (not label).
type FontWeightSpec =
  | { kind: 'variable'; min: number; max: number }
  | { kind: 'static'; weights: number[] };

const FONT_WEIGHTS: Record<string, FontWeightSpec> = {
  "'Cinzel', serif": { kind: 'variable', min: 400, max: 900 },
  "'IBM Plex Sans', sans-serif": { kind: 'variable', min: 100, max: 700 },
  "'Geist', sans-serif": { kind: 'variable', min: 100, max: 900 },
  "'JetBrains Mono', monospace": { kind: 'variable', min: 100, max: 800 },
  "'Tajawal', sans-serif": { kind: 'static', weights: [200, 300, 400, 500, 700, 800, 900] },
  "'Cairo', sans-serif": { kind: 'variable', min: 200, max: 1000 },
  "'Noto Sans Arabic', sans-serif": { kind: 'variable', min: 100, max: 900 },
  "'Kawkab Mono', monospace": { kind: 'static', weights: [400, 700, 900] },
  "'Noto Kufi Arabic', sans-serif": { kind: 'variable', min: 100, max: 900 },
};

const WEIGHT_STEP = 50;

const DEFAULT_FONT_WEIGHT = 400;

const FALLBACK_WEIGHT_SPEC: FontWeightSpec = { kind: 'static', weights: [DEFAULT_FONT_WEIGHT] };

function weightSpecFor(fontValue: string): FontWeightSpec {
  return FONT_WEIGHTS[fontValue] ?? FALLBACK_WEIGHT_SPEC;
}

// Snaps a stored weight to what the font really has: variable -> clamp to
// [min, max] and round to a multiple of 50; static -> nearest real weight
// (switching Cinzel 500 -> Tajawal lands on 400 or 700, whichever is nearer,
// not silently forced to one end). A stored 100s value stays valid as-is.
function snapWeight(weight: number, spec: FontWeightSpec): number {
  if (spec.kind === 'variable') {
    const stepped = Math.round(weight / WEIGHT_STEP) * WEIGHT_STEP;
    return Math.min(spec.max, Math.max(spec.min, stepped));
  }
  return spec.weights.reduce((best, w) =>
    Math.abs(w - weight) < Math.abs(best - weight) ? w : best, spec.weights[0]);
}

// HDD-TODO #80 — no 'Noto Sans Arabic' append here either; see the note on
// MAIN_FONT_OPTIONS above.
const MONO_FONT_OPTIONS = [
  { label: 'JetBrains Mono', value: "'JetBrains Mono', ui-monospace, monospace" },
  { label: 'Geist Mono', value: "'Geist Mono', ui-monospace, monospace" },
];

const SPACING_OPTIONS = [
  { label: 'Compact', value: '16px' },
  { label: 'Normal', value: '20px' },
  { label: 'Comfortable', value: '24px' },
];

const PANES: { id: Pane; label: string }[] = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'firefly', label: 'Firefly' },
  { id: 'message-types', label: 'Banks' },
  // #278 — one Rules pane replaces Account overrides, Auto tag, Auto approve and Dynamic tokens.
  { id: 'rules', label: 'Rules' },
  { id: 'manual-templates', label: 'Manual Transaction Templates' },
  { id: 'currency-overrides', label: 'Currency overrides' },
  { id: 'bulk-import', label: 'Bulk import' },
  { id: 'tasker', label: 'Tasker export' },
  { id: 'network', label: 'Network' },
];

// HDD-TODO #80 — a value stored before this ticket still has the old
// ", 'Noto Sans Arabic'" segment baked into it (e.g. "'Cinzel', 'Noto Sans
// Arabic', serif"), which no longer exact-matches anything in FONT_OPTIONS/
// FONT_WEIGHTS now that the fallback moved to .ak-sms-text. Stripping it
// back out on read is a one-time, harmless migration — the resulting string
// matches the new option list again so the <select> and weight slider don't
// silently show nothing selected for a returning user.
function stripArabicFallback(value: string): string {
  return value.replace(/,\s*'Noto Sans Arabic'/g, '');
}

// Scope fix, same session as the SMS-body-font split above — a value
// stored under the old shared-state design may be an ARABIC_FONT_OPTIONS
// entry (the user had picked e.g. Cairo as their app-wide font). The Latin
// dropdown must now only ever hold a MAIN_FONT_OPTIONS value, so an
// Arabic-font stored value falls back to the Latin default here; that same
// legacy value is picked up as the Arabic dropdown's own initial value in
// getStoredArabicFont() below, so the user's earlier choice carries over to
// its new correct scope instead of silently disappearing.
function getStoredFont() {
  try {
    const raw = stripArabicFallback(localStorage.getItem('ashkeeper-font') ?? MAIN_FONT_OPTIONS[0].value);
    return MAIN_FONT_OPTIONS.some(f => f.value === raw) ? raw : MAIN_FONT_OPTIONS[0].value;
  } catch { return MAIN_FONT_OPTIONS[0].value; }
}

function getStoredArabicFont() {
  try {
    const dedicated = localStorage.getItem('ashkeeper-font-arabic');
    if (dedicated && ARABIC_FONT_OPTIONS.some(f => f.value === dedicated)) return dedicated;
    // One-time migration: the old shared 'ashkeeper-font' key may hold an
    // Arabic-font value from before this scope fix — adopt it here rather
    // than losing the user's earlier choice.
    const legacy = stripArabicFallback(localStorage.getItem('ashkeeper-font') ?? '');
    if (ARABIC_FONT_OPTIONS.some(f => f.value === legacy)) return legacy;
    return ARABIC_FONT_OPTIONS[0].value;
  } catch { return ARABIC_FONT_OPTIONS[0].value; }
}

function getStoredMonoFont() {
  try { return stripArabicFallback(localStorage.getItem('ashkeeper-font-mono') ?? MONO_FONT_OPTIONS[0].value); } catch { return MONO_FONT_OPTIONS[0].value; }
}

function getStoredFontSize() {
  try { return localStorage.getItem('ashkeeper-font-size') ?? '18'; } catch { return '18'; }
}

function getStoredFontWeight() {
  try {
    const v = localStorage.getItem('ashkeeper-font-weight');
    return v ? parseInt(v, 10) : DEFAULT_FONT_WEIGHT;
  } catch { return DEFAULT_FONT_WEIGHT; }
}

function getStoredArabicWeight() {
  try {
    const v = localStorage.getItem('ashkeeper-font-weight-arabic');
    return v ? parseInt(v, 10) : DEFAULT_FONT_WEIGHT;
  } catch { return DEFAULT_FONT_WEIGHT; }
}

function getStoredSpacing() {
  try { return localStorage.getItem('ashkeeper-row-spacing') ?? SPACING_OPTIONS[1].value; } catch { return SPACING_OPTIONS[1].value; }
}

function getStoredAnimation() {
  try { return localStorage.getItem('ashkeeper-animation') !== 'off'; } catch { return true; }
}

// #251/#252 — one weight slider for both the Latin and Arabic faces.
function WeightSlider({ label, testId, font, weight, onChange, hint }: {
  label: string; testId: string; font: string; weight: number;
  onChange: (w: number) => void; hint: string;
}) {
  // Variable families: plain min..max range, step 50. Static families
  // (Tajawal skips 600, Kawkab Mono only 400/700/900): the slider position is
  // an index into the real weights.
  const spec = weightSpecFor(font);
  const isVar = spec.kind === 'variable';
  const staticWeights = spec.kind === 'static' ? spec.weights : [];
  const shown = snapWeight(weight, spec);
  return (
    <div>
      <label style={LABEL_STYLE}>{label}</label>
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', maxWidth: '320px' }}>
        <input
          type="range"
          data-testid={testId}
          min={spec.kind === 'variable' ? spec.min : 0}
          max={spec.kind === 'variable' ? spec.max : staticWeights.length - 1}
          step={isVar ? WEIGHT_STEP : 1}
          value={isVar ? shown : Math.max(0, staticWeights.indexOf(shown))}
          onChange={(e: Event) => {
            const v = Number((e.target as HTMLInputElement).value);
            onChange(isVar ? v : staticWeights[v]);
          }}
          style={{ flex: 1, accentColor: 'var(--color-ember)' }}
          disabled={!isVar && staticWeights.length <= 1}
        />
        <span style={{
          color: 'var(--color-text)', fontSize: '0.8rem', fontFamily: 'var(--font-mono)',
          minWidth: '4ch', whiteSpace: 'nowrap', flexShrink: 0,
        }}>
          {shown}
        </span>
      </div>
      <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
        {isVar
          ? 'Steps of 50 across the selected font\'s full weight range. '
          : 'This font only has these weights: ' + staticWeights.join(', ') + '. '}
        {hint}
      </p>
    </div>
  );
}

// ─── Appearance pane ──────────────────────────────────────────────────────────

function AppearancePane() {
  const [font, setFont] = useState(getStoredFont);
  const [arabicFont, setArabicFont] = useState(getStoredArabicFont);
  const [fontSize, setFontSize] = useState(getStoredFontSize);
  const [fontWeight, setFontWeight] = useState(getStoredFontWeight);
  const [arabicWeight, setArabicWeight] = useState(getStoredArabicWeight);
  const [monoFont, setMonoFont] = useState(getStoredMonoFont);
  const [spacing, setSpacing] = useState(getStoredSpacing);
  const [animation, setAnimation] = useState(getStoredAnimation);

  function applyFontWeight(value: number) {
    setFontWeight(value);
    try {
      localStorage.setItem('ashkeeper-font-weight', String(value));
      document.documentElement.style.setProperty('--font-weight-root', String(value));
    } catch {}
  }

  function applyArabicWeight(value: number) {
    setArabicWeight(value);
    try {
      localStorage.setItem('ashkeeper-font-weight-arabic', String(value));
      document.documentElement.style.setProperty('--font-weight-arabic', String(value));
    } catch {}
  }

  function applyFont(value: string) {
    setFont(value);
    try {
      localStorage.setItem('ashkeeper-font', value);
      document.documentElement.style.setProperty('--font-family', value);
    } catch {}
    // Item #12 — the weight slider only offers whatever's actually loaded
    // for the newly-selected font (see FONT_WEIGHTS/snapWeight); if the current weight
    // isn't one of those, snap to the nearest one rather than leaving the
    // slider on a value the new font was never loaded at.
    const snapped = snapWeight(fontWeight, weightSpecFor(value));
    if (snapped !== fontWeight) applyFontWeight(snapped);
  }

  // Independent of applyFont/--font-family — see the ARABIC_FONT_OPTIONS
  // comment above. SMS body text (.ak-sms-text and the few hardcoded
  // fontFamily elements in global.css's comment) is the only thing that
  // reads --font-arabic; general UI chrome never does.
  function applyArabicFont(value: string) {
    setArabicFont(value);
    try {
      localStorage.setItem('ashkeeper-font-arabic', value);
      document.documentElement.style.setProperty('--font-arabic', value);
    } catch {}
    const snapped = snapWeight(arabicWeight, weightSpecFor(value));
    if (snapped !== arabicWeight) applyArabicWeight(snapped);
  }

  function applyFontSize(value: string) {
    setFontSize(value);
    try {
      localStorage.setItem('ashkeeper-font-size', value);
      document.documentElement.style.setProperty('--font-size-root', `${value}px`);
      // antd's fontSize token is a literal px number, not the CSS var
      // above — see useFontSize.ts, same pattern as row spacing.
      window.dispatchEvent(new CustomEvent('ashkeeper:font-size-change', { detail: { value } }));
    } catch {}
  }

  function applyMonoFont(value: string) {
    setMonoFont(value);
    try {
      localStorage.setItem('ashkeeper-font-mono', value);
      document.documentElement.style.setProperty('--font-mono', value);
    } catch {}
  }

  function applySpacing(value: string) {
    setSpacing(value);
    try {
      localStorage.setItem('ashkeeper-row-spacing', value);
      document.documentElement.style.setProperty('--row-padding', value);
      // antd's Table theme tokens take a literal px number, not the CSS var
      // above, so the antd-based Review/History/Triage tables need their
      // own live signal — see useRowSpacing.ts.
      window.dispatchEvent(new CustomEvent('ashkeeper:row-spacing-change', { detail: { value } }));
    } catch {}
  }

  function applyAnimation(value: boolean) {
    setAnimation(value);
    try {
      localStorage.setItem('ashkeeper-animation', value ? 'on' : 'off');
      window.dispatchEvent(new CustomEvent('ashkeeper:animation-change', { detail: { enabled: value } }));
    } catch {}
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      <div>
        <label style={LABEL_STYLE}>Font</label>
        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
          <select
            value={font}
            onChange={(e: Event) => applyFont((e.target as HTMLSelectElement).value)}
            style={selectChevronStyle({ ...INPUT_STYLE, width: 'auto', minWidth: '220px' })}
          >
            <option value="" disabled>Latin fonts (UI)</option>
            {MAIN_FONT_OPTIONS.map(f => (
              <option key={f.value} value={f.value}>{f.label}</option>
            ))}
          </select>
          {/* HDD-TODO #64, scope revised — genuinely independent of the
              Latin dropdown now (see ARABIC_FONT_OPTIONS/applyArabicFont
              comments): this only sets --font-arabic, used by SMS body text
              elements, never the general UI's --font-family. Each select
              always shows its own real selection now, no shared-state
              placeholder trick needed. */}
          <select
            value={arabicFont}
            onChange={(e: Event) => applyArabicFont((e.target as HTMLSelectElement).value)}
            style={selectChevronStyle({ ...INPUT_STYLE, width: 'auto', minWidth: '220px' })}
          >
            <option value="" disabled>Arabic fonts (SMS body)</option>
            {ARABIC_FONT_OPTIONS.map(f => (
              <option key={f.value} value={f.value}>{f.label}</option>
            ))}
          </select>
        </div>
        <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
          Latin fonts apply to the app's UI. Arabic fonts apply only to SMS body text (View SMS, and the SMS Body column in Triage/Ignored) — Noto Sans Arabic is always appended after it there as a fallback for any character it doesn't cover.
        </p>
      </div>

      <WeightSlider
        label="Font weight" testId="font-weight-slider" font={font} weight={fontWeight}
        onChange={applyFontWeight}
        hint="Cinzel's default (400) reads thin at display sizes, try 700 or higher."
      />

      <WeightSlider
        label="Arabic font weight" testId="arabic-font-weight-slider" font={arabicFont} weight={arabicWeight}
        onChange={applyArabicWeight}
        hint="Applies only to SMS body text."
      />

      <div>
        <label style={LABEL_STYLE}>Font size</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', maxWidth: '320px' }}>
          <input
            type="range"
            min={14}
            max={22}
            step={1}
            value={fontSize}
            onChange={(e: Event) => applyFontSize((e.target as HTMLInputElement).value)}
            style={{ flex: 1, accentColor: 'var(--color-ember)' }}
          />
          <span style={{
            color: 'var(--color-text)', fontSize: '0.8rem', fontFamily: 'var(--font-mono)',
            minWidth: '3ch', whiteSpace: 'nowrap', flexShrink: 0,
          }}>
            {fontSize}px
          </span>
        </div>
        <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
          Applies across the whole app, including tables.
        </p>
      </div>

      <div>
        <label style={LABEL_STYLE}>Mono font</label>
        <select
          value={monoFont}
          onChange={(e: Event) => applyMonoFont((e.target as HTMLSelectElement).value)}
          style={selectChevronStyle({ ...INPUT_STYLE, width: 'auto', minWidth: '220px' })}
        >
          {MONO_FONT_OPTIONS.map(f => (
            <option key={f.value} value={f.value}>{f.label}</option>
          ))}
        </select>
        <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
          Used for amounts, transaction rates, and the Firefly API call inspector.
        </p>
      </div>

      <div>
        <label style={LABEL_STYLE}>Table row spacing</label>
        <div style={{ display: 'flex', gap: '8px' }}>
          {SPACING_OPTIONS.map(s => (
            <button
              key={s.value}
              onClick={() => applySpacing(s.value)}
              style={{
                padding: '6px 14px',
                border: `1px solid ${spacing === s.value ? 'var(--color-ember)' : 'var(--color-border)'}`,
                borderRadius: '4px',
                background: spacing === s.value ? '#2a2010' : 'transparent',
                color: spacing === s.value ? 'var(--color-ember)' : 'var(--color-muted)',
                cursor: 'pointer', fontSize: '0.8rem',
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <label style={{
          display: 'flex', alignItems: 'center', gap: '8px',
          cursor: 'pointer', color: 'var(--color-text)', fontSize: '0.875rem',
        }}>
          <input
            type="checkbox"
            checked={animation}
            onChange={(e: Event) => applyAnimation((e.target as HTMLInputElement).checked)}
          />
          Enable animations
        </label>
        <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0', paddingLeft: '24px' }}>
          Canvas effects — active from Phase 5 onward.
        </p>
      </div>
    </div>
  );
}

// ─── Firefly pane ─────────────────────────────────────────────────────────────

function FireflyPane() {
  const [data, setData] = useState<SettingsData | null>(null);
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [showApiKeyGuide, setShowApiKeyGuide] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [currency, setCurrency] = useState('JOD');
  const [savingCurrency, setSavingCurrency] = useState(false);
  const [currencyStatus, setCurrencyStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [ping, setPing] = useState<FireflyPingResult | null>(null);
  const isMobile = useIsMobile();

  useEffect(() => {
    fetch('/api/settings')
      .then(r => r.json() as Promise<SettingsData>)
      .then(d => { setData(d); setUrl(d.fireflyUrl); setCurrency(d.preferredCurrency ?? 'JOD'); });
  }, []);

  // HDD-TODO #27 — heartbeat poll backing the dot next to the "Connected"
  // banner below. Only polls once credentials are actually configured (no
  // point pinging an unset connection), and only while FireflyPane itself
  // is mounted — it's only rendered when activePane === 'firefly' (see the
  // SettingsPopup call site), so the interval starts/stops for free with
  // mount/unmount rather than needing its own visibility check.
  useEffect(() => {
    if (!data?.tokenConfigured) {
      setPing(null);
      return;
    }
    let cancelled = false;
    async function poll() {
      try {
        const res = await fetch('/api/firefly-ping');
        const body = await res.json() as FireflyPingResult;
        if (!cancelled) setPing(body);
      } catch (err) {
        if (!cancelled) setPing({ ok: false, error: String(err) });
      }
    }
    void poll();
    const intervalId = setInterval(() => void poll(), 20000);
    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, [data?.tokenConfigured]);

  // Item 16 — independent of the Firefly URL/token save above: doesn't need
  // a connection test, so it's its own small save action rather than being
  // bundled into handleSave (which requires both url and token to be set).
  async function handleSaveCurrency() {
    const code = currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) {
      setCurrencyStatus({ ok: false, msg: 'Enter a 3-letter currency code (e.g. JOD).' });
      return;
    }
    setSavingCurrency(true);
    setCurrencyStatus(null);
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferredCurrency: code }),
      });
      if (res.ok) {
        setCurrency(code);
        setCurrencyStatus({ ok: true, msg: 'Saved.' });
      } else {
        setCurrencyStatus({ ok: false, msg: await res.text() });
      }
    } catch (err) {
      setCurrencyStatus({ ok: false, msg: String(err) });
    } finally {
      setSavingCurrency(false);
    }
  }

  async function handleSave() {
    if (!url || !token) return;
    setSaving(true);
    setStatus(null);
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fireflyUrl: url, fireflyToken: token }),
      });
      const body = await res.json() as { error?: string; tokenConfigured?: boolean; retried?: number; stillFailed?: number };
      if (res.ok) {
        const retryNote = body.retried !== undefined
          ? (body.retried > 0 || body.stillFailed! > 0
            ? ` ${body.retried} previously-failed post${body.retried === 1 ? '' : 's'} retried, ${body.stillFailed} still failing.`
            : '')
          : '';
        setStatus({ ok: true, msg: `Connected and saved.${retryNote}` });
        setData({ fireflyUrl: url, tokenConfigured: true });
        setToken('');
      } else {
        setStatus({ ok: false, msg: body.error ?? `Error ${res.status}` });
      }
    } catch (err) {
      setStatus({ ok: false, msg: String(err) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', maxWidth: '480px' }}>
      {data && (
        <div style={{
          padding: '10px 14px', borderRadius: '6px',
          background: data.tokenConfigured ? '#1a2a1a' : '#1a1510',
          border: `1px solid ${data.tokenConfigured ? 'var(--color-success)' : 'var(--color-border)'}`,
          fontSize: '0.8rem',
          color: data.tokenConfigured ? '#9fd08a' : 'var(--color-muted)',
          display: 'flex', alignItems: 'center', gap: '8px',
        }}>
          <span>
            {data.tokenConfigured
              ? `Connected — ${data.fireflyUrl}`
              : 'Not configured'}
          </span>
          {data.tokenConfigured && (
            // HDD-TODO #27 — trigger is click on mobile since there's no
            // hover to reveal a Tooltip on touch; same tap-to-reveal
            // rationale as .claude/skills/truncated-value-tap-reveal, just
            // via Tooltip's own trigger prop rather than a Popover, since
            // there's no truncation-detection involved here.
            <Tooltip
              title={
                ping === null
                  ? 'Checking Firefly connection…'
                  : ping.ok
                    ? `${ping.latencyMs} ms`
                    : `Firefly unreachable${ping.error ? ` — ${ping.error}` : ''}`
              }
              trigger={isMobile ? 'click' : 'hover'}
            >
              <span
                className={`ak-heartbeat-dot ak-heartbeat-dot--${ping === null ? 'checking' : ping.ok ? 'ok' : 'error'}`}
                aria-label="Firefly connection heartbeat"
              />
            </Tooltip>
          )}
        </div>
      )}

      <div>
        <label style={LABEL_STYLE}>Preferred currency</label>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <input
            type="text"
            value={currency}
            maxLength={3}
            onInput={(e: Event) => setCurrency((e.target as HTMLInputElement).value.toUpperCase())}
            style={{ ...INPUT_STYLE, width: '80px', textTransform: 'uppercase' as const }}
          />
          <button
            onClick={() => void handleSaveCurrency()}
            disabled={savingCurrency}
            style={{
              padding: '8px 16px', border: 'none', borderRadius: '4px',
              background: savingCurrency ? 'var(--color-border)' : 'var(--color-ember)',
              color: savingCurrency ? 'var(--color-muted)' : 'var(--color-bg)',
              cursor: savingCurrency ? 'not-allowed' : 'pointer',
              fontWeight: 500, fontSize: '0.8rem',
              display: 'inline-flex', alignItems: 'center', gap: '6px',
            }}
          >
            <FileDoneOutlined /> {savingCurrency ? 'Saving…' : 'Save'}
          </button>
        </div>
        <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
          Transactions in any other currency need a resolved base amount (§7.7) before they can post.
        </p>
        {currencyStatus && (
          <p style={{ color: currencyStatus.ok ? '#9fd08a' : '#c05040', fontSize: '0.75rem', margin: '6px 0 0' }}>
            {currencyStatus.msg}
          </p>
        )}
      </div>

      <div>
        <label style={LABEL_STYLE}>Firefly URL</label>
        <input
          type="url"
          value={url}
          onInput={(e: Event) => setUrl((e.target as HTMLInputElement).value)}
          placeholder="http://firefly.lan"
          style={INPUT_STYLE}
        />
      </div>

      <div>
        <label style={LABEL_STYLE}>Personal Access Token</label>
        <div style={{ position: 'relative' }}>
          <input
            id={FIREFLY_TOKEN_FOCUS_TARGET_ID}
            className="ak-override-input"
            type={showToken ? 'text' : 'password'}
            value={token}
            onInput={(e: Event) => setToken((e.target as HTMLInputElement).value)}
            placeholder={data?.tokenConfigured ? '(token already saved — enter new to replace)' : 'Paste token here'}
            autocomplete="off"
            style={{ ...INPUT_STYLE, paddingRight: '60px' }}
          />
          <button
            onClick={() => setShowToken(v => !v)}
            style={{
              position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)',
              background: 'none', border: 'none', color: 'var(--color-muted)', cursor: 'pointer', fontSize: '0.75rem',
              display: 'inline-flex', alignItems: 'center', gap: '4px',
            }}
          >
            {showToken ? <EyeInvisibleOutlined /> : <EyeOutlined />} {showToken ? 'Hide' : 'Show'}
          </button>
        </div>
        <button
          onClick={() => setShowApiKeyGuide(v => !v)}
          style={{
            background: 'none', border: 'none', color: 'var(--color-ember)', cursor: 'pointer',
            fontSize: '0.8rem', padding: 0, textDecoration: 'underline', marginTop: '8px',
            display: 'inline-flex', alignItems: 'center', gap: '4px',
          }}
        >
          <QuestionCircleOutlined /> {showApiKeyGuide ? 'Hide guide' : 'How do I get this?'}
        </button>
        {showApiKeyGuide && (
          // Item #22 — a recessed "well" (same background/border pattern as
          // the mapping panels elsewhere in this file) instead of a bare
          // unstyled <ol>.
          <div style={{
            background: '#0a0908', border: '1px solid var(--color-border)', borderRadius: '8px',
            padding: '14px 14px 14px 30px', marginTop: '10px',
          }}>
            <ol style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: 0, paddingLeft: '18px' }}>
              <li>Options (left side menu)</li>
              <li>Profile</li>
              <li>OAuth (tab)</li>
              <li>Click "Create New Token"</li>
              <li>Enter a name for the token</li>
              <li>Copy the string of characters</li>
              <li>Paste it in the box above</li>
            </ol>
          </div>
        )}
      </div>

      <div>
        <button
          onClick={() => void handleSave()}
          disabled={saving || !url || !token}
          style={{
            padding: '8px 20px', border: 'none', borderRadius: '4px',
            background: (!saving && url && token) ? 'var(--color-ember)' : 'var(--color-border)',
            color: (!saving && url && token) ? 'var(--color-bg)' : 'var(--color-muted)',
            cursor: (!saving && url && token) ? 'pointer' : 'not-allowed',
            fontWeight: 500, fontSize: '0.875rem',
            display: 'inline-flex', alignItems: 'center', gap: '6px',
          }}
        >
          <FileDoneOutlined /> {saving ? 'Testing…' : 'Test & Save'}
        </button>
      </div>

      {status && (
        <div style={{
          padding: '10px 14px', borderRadius: '6px',
          background: status.ok ? '#1a2a1a' : '#2a1510',
          border: `1px solid ${status.ok ? 'var(--color-success)' : 'var(--color-danger)'}`,
          color: status.ok ? '#9fd08a' : '#c05040',
          fontSize: '0.8rem',
        }}>
          {status.msg}
        </div>
      )}
    </div>
  );
}

// Items 7/9.12 — banks were seed-only (src/db/seed.ts) until now. Slug
// auto-derives from the display name but stays editable — it's what
// webhook payloads and the generated Tasker project both key off, so it
// should be intentional, not just whatever slugify happened to produce.
function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function NewBankDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [displayName, setDisplayName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [senderMatch, setSenderMatch] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function handleDisplayNameChange(value: string) {
    setDisplayName(value);
    if (!slugTouched) setSlug(slugify(value));
  }

  async function handleSubmit() {
    if (!displayName.trim() || !slug.trim() || !senderMatch.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/banks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, displayName, senderMatch }),
      });
      if (!res.ok) {
        setError(await res.text());
        return;
      }
      onCreated();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{
      background: '#0a0908', border: '1px solid var(--color-border)', borderRadius: '8px',
      padding: '20px', marginTop: '16px',
    }}>
      <h3 style={{ color: 'var(--color-text)', margin: '0 0 16px', fontSize: '1rem' }}>
        Add a bank
      </h3>

      <div style={{ marginBottom: '12px' }}>
          <label style={{ display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '4px' }}>
            Display name
          </label>
          <input
            type="text"
            value={displayName}
            dir="auto"
            onInput={(e: Event) => handleDisplayNameChange((e.target as HTMLInputElement).value)}
            placeholder="e.g. Housing Bank"
            style={{
              width: '100%', boxSizing: 'border-box',
              background: '#0a0908', border: '1px solid var(--color-border)', borderRadius: '4px',
              padding: '8px 10px', color: 'var(--color-text)', fontSize: '0.875rem',
            }}
          />
        </div>

        <div style={{ marginBottom: '12px' }}>
          <label style={{ display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '4px' }}>
            Slug
          </label>
          <input
            type="text"
            value={slug}
            onInput={(e: Event) => { setSlugTouched(true); setSlug((e.target as HTMLInputElement).value); }}
            placeholder="e.g. housing-bank"
            style={{
              width: '100%', boxSizing: 'border-box',
              background: '#0a0908', border: '1px solid var(--color-border)', borderRadius: '4px',
              padding: '8px 10px', color: 'var(--color-text)', fontSize: '0.875rem', fontFamily: 'var(--font-mono)',
            }}
          />
          <p style={{ color: 'var(--color-muted)', fontSize: '0.7rem', margin: '4px 0 0' }}>
            Lowercase letters, digits, and hyphens only — this is the identifier the webhook
            payload's "bank" field and the generated Tasker project both use.
          </p>
        </div>

        <div style={{ marginBottom: '16px' }}>
          <label style={{ display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '4px' }}>
            Sender match (regex)
          </label>
          <input
            type="text"
            value={senderMatch}
            onInput={(e: Event) => setSenderMatch((e.target as HTMLInputElement).value)}
            placeholder="e.g. HousingBank|HOUSINGBANK"
            style={{
              width: '100%', boxSizing: 'border-box',
              background: '#0a0908', border: '1px solid var(--color-border)', borderRadius: '4px',
              padding: '8px 10px', color: 'var(--color-text)', fontSize: '0.875rem', fontFamily: 'var(--font-mono)',
            }}
          />
          <p style={{ color: 'var(--color-muted)', fontSize: '0.7rem', margin: '4px 0 0' }}>
            Checked against the SMS sender when a webhook message arrives — flags a
            mismatch (logged), never blocks ingestion on its own.
          </p>
        </div>

        {error && (
          <p style={{ color: '#c05040', fontSize: '0.8rem', margin: '0 0 12px' }}>{error}</p>
        )}

        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
          <button onClick={onClose} style={{
            padding: '8px 16px', border: '1px solid var(--color-border)', borderRadius: '4px',
            background: 'transparent', color: 'var(--color-muted)', cursor: 'pointer', fontSize: '0.875rem',
            display: 'inline-flex', alignItems: 'center', gap: '6px',
          }}>
            <CloseOutlined /> Cancel
          </button>
          <button
            onClick={() => void handleSubmit()}
            disabled={saving || !displayName.trim() || !slug.trim() || !senderMatch.trim()}
            style={{
              padding: '8px 16px', border: '1px solid var(--color-ember)', borderRadius: '4px',
              background: saving ? '#3a2a10' : 'var(--color-ember)', color: 'var(--color-bg)',
              cursor: (saving || !displayName.trim() || !slug.trim() || !senderMatch.trim()) ? 'not-allowed' : 'pointer',
              fontSize: '0.875rem', fontWeight: 500,
              opacity: (saving || !displayName.trim() || !slug.trim() || !senderMatch.trim()) ? 0.6 : 1,
              display: 'inline-flex', alignItems: 'center', gap: '6px',
            }}
          >
            <PlusOutlined /> {saving ? 'Adding…' : 'Add bank'}
          </button>
        </div>
    </div>
  );
}

// ─── Per-bank card → account mapping panel ─────────────────────────────────────
// StoredCardMapping/resolveMappingChain now live in resolve-accounts.ts (HDD-TODO
// #117 — single source of truth for the FK shape, shared with FireflyAccountSelect
// and the Firefly-posting path) rather than a local copy here.

// One kind's mappings (card or account) for a bank — the add-row, list, and
// remove behavior are identical between the two, only the input's shape
// and copy differ, so this is shared rather than duplicated per kind.
function MappingKindSection({
  bankSlug, kind, mappings, allMappings, onChange,
}: {
  bankSlug: string;
  kind: 'card' | 'account';
  mappings: StoredCardMapping[];
  // HDD-TODO #117 — the full, unfiltered per-bank mapping array (both
  // kinds), needed alongside the kind-filtered `mappings` above because a
  // card-kind row can chain to an account-kind row — kind-filtering before
  // resolving would break cross-kind chains.
  allMappings: StoredCardMapping[];
  onChange: () => Promise<void>;
}) {
  const [newIdentifier, setNewIdentifier] = useState('');
  const [newAccount, setNewAccount] = useState<AccountFieldValue | null>(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleAdd() {
    const identifier = newIdentifier.trim();
    if (!identifier || !newAccount) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/card-accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bankSlug,
          kind,
          identifier,
          accountName: newAccount.kind === 'firefly' ? newAccount.name : null,
          targetMappingId: newAccount.kind === 'mapping' ? newAccount.mappingId : null,
          accountId: pickedId(newAccount),
        }),
      });
      if (!res.ok) {
        setError(await res.text());
        return;
      }
      setNewIdentifier('');
      setNewAccount(null);
      await onChange();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  // HDD-TODO #117 — a blocked delete (409, the mapping is still referenced
  // by a message type's static From/To Account or by another mapping's own
  // chain pointer) used to be silently ignored here — the fetch's response
  // status was never checked, so a blocked delete no-op'd with zero user
  // feedback. Now surfaced via the same `error` state add-failures already use.
  async function handleRemove(id: number) {
    setRemoving(id);
    setError(null);
    try {
      const res = await fetch(`/api/card-accounts?id=${id}`, { method: 'DELETE' });
      if (!res.ok) {
        if (res.status === 409) {
          const body = await res.json().catch(() => null) as {
            error?: string;
            referencingTypes?: { id: number; name: string }[];
            referencingMappings?: { id: number; identifier: string }[];
          } | null;
          const types = body?.referencingTypes?.map(t => t.name).join(', ');
          const chains = body?.referencingMappings?.map(m => m.identifier).join(', ');
          const parts = [
            types ? `message type(s): ${types}` : null,
            chains ? `mapping(s): ${chains}` : null,
          ].filter(Boolean).join('; ');
          setError(
            (body?.error ?? 'Still referenced, cannot delete.') + (parts ? ` (${parts})` : ''),
          );
        } else {
          setError(await res.text());
        }
        return;
      }
      await onChange();
    } catch (err) {
      setError(String(err));
    } finally {
      setRemoving(null);
    }
  }

  const label = kind === 'card' ? 'Card' : 'Account';

  return (
    <div style={{ marginBottom: '16px' }}>
      <p style={{ color: 'var(--color-text)', fontSize: '0.8rem', fontWeight: 500, margin: '0 0 4px' }}>
        {label} mappings
      </p>
      <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '0 0 10px' }}>
        {kind === 'card'
          ? 'Resolves a tagged card\'s last 4 digits to a Firefly account, shared by every message type in this bank rather than set per type.'
          : 'Resolves a tagged From/To Account value (a masked account number like "500*1234", or captured merchant/reversal text) to a Firefly account, shared by every message type in this bank rather than set per type.'}
      </p>
      {mappings.length === 0 && (
        <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: '0 0 12px' }}>No mappings yet.</p>
      )}
      {mappings.map(m => (
        <div key={m.id} style={{ display: 'flex', gap: '8px', marginBottom: '6px', alignItems: 'center' }}>
          <span style={{
            ...INPUT_STYLE, width: kind === 'card' ? '110px' : '220px', flexShrink: 0, fontFamily: 'var(--font-mono)',
          }}>
            {m.identifier}
          </span>
          <span style={{ color: 'var(--color-muted)', fontSize: '0.875rem' }}>→</span>
          <span style={{ ...INPUT_STYLE, flex: 1 }} dir="auto">
            {resolveMappingChain(allMappings, m.id) ?? '(broken chain)'}
          </span>
          <button
            onClick={() => void handleRemove(m.id)}
            disabled={removing === m.id}
            style={{
              background: 'none', border: '1px solid var(--color-border)', borderRadius: '4px',
              color: 'var(--color-muted)', cursor: removing === m.id ? 'not-allowed' : 'pointer',
              padding: '6px 10px', fontSize: '0.8rem', opacity: removing === m.id ? 0.5 : 1,
            }}
          >
            ×
          </button>
        </div>
      ))}

      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '10px', flexWrap: 'wrap' }}>
        <input
          type="text"
          value={newIdentifier}
          maxLength={kind === 'card' ? 4 : 60}
          placeholder={kind === 'card' ? '1234' : 'e.g. 500*1234 or STREAMCO* STREAMCO-P'}
          onInput={(e: Event) => setNewIdentifier((e.target as HTMLInputElement).value)}
          style={{ ...INPUT_STYLE, width: kind === 'card' ? '80px' : '220px', flexShrink: 0 }}
        />
        <span style={{ color: 'var(--color-muted)', fontSize: '0.875rem' }}>→</span>
        <div style={{ flex: 1, minWidth: '160px' }}>
          <FireflyAccountSelect
            value={newAccount}
            onChange={setNewAccount}
            placeholder="Account name in Firefly"
            // 'liabilities' is the actual Firefly API type string (plural —
            // confirmed live, see TypeBuilder.tsx's SOURCE_ACCOUNT_TYPES
            // comment), not 'liability'. Widened alongside TypeBuilder's own
            // From/To dropdowns (HDD-TODO #36) — an "account" mapping now
            // also resolves merchant/reversal text tagged as from_account,
            // which needs to reach revenue accounts (e.g. a per-merchant
            // reversal source), and to_account, which needs expense.
            types={['asset', 'liabilities', 'revenue', 'expense']}
            showMappingTab
            bankSlug={bankSlug}
          />
        </div>
        <button
          onClick={() => void handleAdd()}
          disabled={saving || !newIdentifier.trim() || !newAccount}
          style={{
            background: 'none', border: '1px solid var(--color-border)', borderRadius: '4px',
            color: 'var(--color-muted)',
            cursor: (saving || !newIdentifier.trim() || !newAccount) ? 'not-allowed' : 'pointer',
            padding: '6px 12px', fontSize: '0.8rem',
            opacity: (saving || !newIdentifier.trim() || !newAccount) ? 0.5 : 1,
            display: 'inline-flex', alignItems: 'center', gap: '4px',
          }}
        >
          <PlusOutlined /> Add
        </button>
      </div>
      {error && (
        <p style={{ color: '#c05040', fontSize: '0.75rem', margin: '8px 0 0' }}>{error}</p>
      )}
    </div>
  );
}

// Relocated from TypeBuilder's own per-type mapping list (item — Message
// types pane gear icon): mappings are keyed by (bankSlug, kind, identifier)
// in the DB already (src/pages/api/card-accounts.ts), so this is a
// bank-wide view of the same table rather than a schema change. Generalized
// to cover both card and account mappings (kind discriminator) — same
// underlying table and API, two labeled sub-sections. TypeBuilder's own
// create-mode-only card mapping list (search `cardMappings` there) is left
// in place for now — see report for why.
function BankCardMappingPanel({ bankSlug }: { bankSlug: string }) {
  const [mappings, setMappings] = useState<StoredCardMapping[]>([]);
  const [loading, setLoading] = useState(true);
  const fontSizePx = useFontSizePx();
  // #145 — see FireflyAccountSelect.tsx's #144 fix.
  const theme = useMemo(() => buildAmoledTheme(16, fontSizePx), [fontSizePx]);

  async function load() {
    setLoading(true);
    try {
      const res = await fetch(`/api/card-accounts?bank=${encodeURIComponent(bankSlug)}`);
      if (res.ok) setMappings(await res.json());
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [bankSlug]);

  return (
    <ConfigProvider theme={theme}>
      <div style={{
        background: '#0a0908', border: '1px solid var(--color-border)', borderRadius: '8px',
        padding: '16px', marginBottom: '12px',
      }}>
        {loading ? (
          <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: 0 }}>Loading…</p>
        ) : (
          <>
            <MappingKindSection
              bankSlug={bankSlug}
              kind="card"
              mappings={mappings.filter(m => m.kind === 'card')}
              allMappings={mappings}
              onChange={load}
            />
            <MappingKindSection
              bankSlug={bankSlug}
              kind="account"
              mappings={mappings.filter(m => m.kind === 'account')}
              allMappings={mappings}
              onChange={load}
            />
          </>
        )}
      </div>
    </ConfigProvider>
  );
}

// ─── Manual transaction templates pane ────────────────────────────────────────

// HDD-TODO #217 — CRUD over /api/manual-tx-templates. Same accordion-of-glass-
// cards look as the Rules cards (AUTO_TAG_CARD_STYLE, .ak-autotag-head); the
// "New template" card stays open. A saved card opens straight into its edit
// form (no separate read-only view): there is no Apply-style action to hang
// off a read-only face, so a view/edit toggle would only add a click.
// Date and time are deliberately not stored (the form opens at "now").
type TplDirection = 'withdrawal' | 'deposit' | 'transfer';

interface TplDraft {
  name: string;
  direction: TplDirection;
  from: AccountFieldValue | null;
  to: AccountFieldValue | null;
  amount: string;
  description: string;
  category: string;
  tags: string[];
  note: string;
  currency: string | null;
}

const EMPTY_TPL_DRAFT: TplDraft = {
  name: '', direction: 'withdrawal', from: null, to: null, amount: '',
  description: '', category: '', tags: [], note: '', currency: null,
};

const tplDraftFrom = (t: ManualTxTemplate): TplDraft => ({
  name: t.name,
  direction: t.direction,
  from: t.fromAccount ? { kind: 'firefly', name: t.fromAccount } : null,
  to: t.toAccount ? { kind: 'firefly', name: t.toAccount } : null,
  amount: t.amount ?? '',
  description: t.description ?? '',
  category: t.category ?? '',
  tags: parseTags(t.tags),
  note: t.note ?? '',
  currency: t.currency,
});

function tplSummary(t: ManualTxTemplate, isMobile: boolean): preact.JSX.Element {
  const route = `${t.fromAccount ?? '?'} → ${t.toAccount ?? '?'}${t.amount ? ` · ${t.amount}` : ''}`;
  return (
    <span className={isMobile ? 'ak-autotag-head-text ak-autotag-head-text-m' : 'ak-autotag-head-text'}>
      <span className="ak-autotag-head-to" dir="auto">{t.name}</span>
      <span
        dir="auto"
        style={isMobile
          ? { color: 'var(--color-muted)', whiteSpace: 'normal' }
          : { flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', padding: '0 0 0 10px', color: 'var(--color-muted)' }}
      >
        {route}
      </span>
    </span>
  );
}

function ManualTemplateCard({ template, currencies, categories, tags, isMobile, open, onToggle, onSaved, onDelete, onError }: {
  template: ManualTxTemplate | null; // null = the always-open "New template" card
  currencies: string[];
  categories: string[];
  tags: string[];
  isMobile: boolean;
  open: boolean;
  onToggle: () => void;
  onSaved: () => Promise<void>;
  onDelete: (t: ManualTxTemplate) => void;
  onError: (msg: string | null) => void;
}) {
  const [d, setD] = useState<TplDraft>(() => (template ? tplDraftFrom(template) : EMPTY_TPL_DRAFT));
  const [saving, setSaving] = useState(false);
  const [categoryFocusValue, setCategoryFocusValue] = useState('');
  const set = <K extends keyof TplDraft>(k: K, v: TplDraft[K]) => setD(prev => ({ ...prev, [k]: v }));

  const fromName = autoTagAccountName(d.from);
  const toName = autoTagAccountName(d.to);
  const amountOk = !d.amount.trim() || (/^\d+(\.\d+)?$/.test(d.amount.trim()) && /[1-9]/.test(d.amount));
  const canSave = !saving && !!d.name.trim() && amountOk;
  const accountTypes = ['asset', 'liabilities'];

  async function save() {
    if (!canSave) return;
    setSaving(true);
    onError(null);
    try {
      const res = await fetch(template ? `/api/manual-tx-templates/${template.id}` : '/api/manual-tx-templates', {
        method: template ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: d.name.trim(),
          direction: d.direction,
          fromAccount: fromName || null,
          toAccount: toName || null,
          amount: d.amount.trim() || null,
          description: d.description.trim() || null,
          category: d.category.trim() || null,
          tags: d.tags,
          note: d.note.trim() || null,
          currency: d.currency,
        }),
      });
      // Error bodies are text/plain (409 = name taken).
      if (!res.ok) { onError(await res.text()); return; }
      rememberFireflyCategoryAndTags(d.category, d.tags);
      if (!template) setD(EMPTY_TPL_DRAFT);
      await onSaved();
    } catch (err) {
      onError(String(err));
    } finally {
      setSaving(false);
    }
  }

  const grid: preact.JSX.CSSProperties = {
    display: 'grid',
    gridTemplateColumns: isMobile ? AUTO_TAG_FIELD_GRID_MOBILE : AUTO_TAG_FIELD_GRID,
    gap: '10px 12px',
  };
  const cell = (label: string, node: preact.JSX.Element, full?: boolean) => (
    <div style={full ? { minWidth: 0, gridColumn: '1 / -1' } : { minWidth: 0 }}>
      <label style={LABEL_STYLE}>{label}</label>
      {node}
    </div>
  );
  const account = (v: AccountFieldValue | null, on: (v: AccountFieldValue | null) => void, ph: string, restrict: boolean) => (
    <FireflyAccountSelect value={v} onChange={on} placeholder={ph} allowCustom grouped showMappingTab={false}
      types={restrict ? accountTypes : undefined} />
  );

  const form = (
    <>
      {template === null && <label style={{ ...LABEL_STYLE, marginBottom: 0 }}>New template</label>}
      <div style={grid}>
        {cell('Name', <Input value={d.name} dir="auto" placeholder="e.g. Tip"
          onChange={(e: { target: { value: string } }) => set('name', e.target.value)} />, true)}
        {cell('Type', (
          <Select value={d.direction} onChange={(v: TplDirection) => set('direction', v)} style={{ width: '100%' }}
            options={[
              { value: 'withdrawal', label: 'Withdrawal' },
              { value: 'deposit', label: 'Deposit' },
              { value: 'transfer', label: 'Transfer' },
            ]} />
        ), true)}
        {cell('From account', account(d.from, v => set('from', v), 'From account', d.direction !== 'deposit'))}
        {cell('To account', account(d.to, v => set('to', v), 'To account', d.direction !== 'withdrawal'))}
        {cell('Amount (optional)', (
          <Input value={d.amount} inputMode="decimal" placeholder="0.000" style={{ fontFamily: 'var(--font-mono)' }}
            status={amountOk ? undefined : 'error'}
            onChange={(e: { target: { value: string } }) => set('amount', e.target.value)} />
        ))}
        {cell('Currency', (
          <Select value={d.currency ?? undefined} allowClear showSearch placeholder="Account's currency"
            onChange={(v: string | undefined) => set('currency', v ?? null)}
            options={currencies.map(c => ({ value: c }))} style={{ width: '100%' }} />
        ))}
        {cell('Description', <Input value={d.description} dir="auto" placeholder="Defaults to name"
          onChange={(e: { target: { value: string } }) => set('description', e.target.value)} />, true)}
        {cell('Category', (
          <AutoComplete value={d.category} options={categories.map(c => ({ value: c }))}
            onChange={(v: string) => set('category', v)} placeholder="Category"
            onFocus={() => setCategoryFocusValue(d.category)}
            // Same on-focus short-circuit as RulesPane's CategoryTags (#168 round 7).
            filterOption={(input: string, option?: { value: string }) =>
              input === categoryFocusValue || (option?.value ?? '').toLowerCase().includes(input.toLowerCase())}
            style={{ width: '100%' }} />
        ))}
        {cell('Tags', (
          <Select mode="tags" value={d.tags} options={tags.map(t => ({ value: t }))}
            onChange={(v: string[]) => set('tags', v)} placeholder="Tags" style={{ width: '100%' }} tokenSeparators={[',']} />
        ))}
        {cell('Note', <Input.TextArea value={d.note} dir="auto" autoSize={{ minRows: 2, maxRows: 3 }}
          onChange={(e: { target: { value: string } }) => set('note', e.target.value)} />, true)}
      </div>
      <div style={AUTO_TAG_ACTION_ROW_STYLE}>
        <button onClick={() => void save()} disabled={!canSave} title={template ? 'Save' : 'Add'}
          style={template
            ? { ...AUTO_TAG_ICON_BTN_STYLE, opacity: canSave ? 1 : 0.5 }
            : { ...AUTO_TAG_ICON_BTN_STYLE, width: AUTO_TAG_ACTION_WIDTH, gap: '4px', opacity: canSave ? 1 : 0.5, cursor: canSave ? 'pointer' : 'not-allowed' }}>
          {template ? <CheckOutlined /> : <><PlusOutlined /> Add</>}
        </button>
        {template && (
          <button onClick={() => onDelete(template)} title="Delete" style={AUTO_TAG_ICON_BTN_STYLE}>
            <DeleteOutlined />
          </button>
        )}
      </div>
    </>
  );

  const cardStyle: preact.JSX.CSSProperties = {
    ...(template ? AUTO_TAG_CARD_STYLE : AUTO_TAG_ADD_CARD_STYLE),
    ...(isMobile ? { padding: '14px 12px' } : null),
  };

  return (
    <div style={cardStyle}>
      {template && (
        // Header geometry as the Rules cards' (RulesPane.tsx) (negative margin = the
        // card's padding so the hover/focus surface covers the card top).
        <button
          type="button"
          className="ak-autotag-head"
          aria-expanded={open}
          onClick={onToggle}
          style={{
            margin: `-14px ${isMobile ? '-12px' : '-16px'} ${open ? '0' : '-14px'}`,
            padding: isMobile ? '14px 12px' : '14px 16px',
            borderRadius: open ? '7px 7px 0 0' : '7px',
          }}
        >
          {tplSummary(template, isMobile)}
          <span className="ak-autotag-chevron"><CollapseChevron open={open} /></span>
        </button>
      )}
      {(template === null || open) && form}
    </div>
  );
}

function ManualTemplatesPane() {
  const [templates, setTemplates] = useState<ManualTxTemplate[]>([]);
  const [currencies, setCurrencies] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openIds, setOpenIds] = useState<Set<number>>(() => new Set());
  const [newKey, setNewKey] = useState(0); // remount the New card to clear it after an add
  const isMobile = useIsMobile();
  const fontSizePx = useFontSizePx();
  const theme = useMemo(() => buildAmoledTheme(16, fontSizePx), [fontSizePx]);
  const fireflyCategories = useFireflyCategories();
  const fireflyTags = useFireflyTags();
  // antd-themed-confirm-dialog skill — Modal.useModal(), never static Modal.confirm.
  const [modal, modalContextHolder] = Modal.useModal();

  async function load() {
    try {
      const res = await fetch('/api/manual-tx-templates');
      if (res.ok) setTemplates(await res.json());
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
    // Failure (Firefly unconfigured/unreachable) just leaves the dropdown empty.
    fetch('/api/firefly-currencies')
      .then(async r => { if (r.ok) setCurrencies(((await r.json()) as { code: string }[]).map(c => c.code)); })
      .catch(() => {});
  }, []);

  const toggleOpen = (id: number) => setOpenIds(prev => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  function handleDelete(t: ManualTxTemplate) {
    modal.confirm({
      title: `Delete the template "${t.name}"?`,
      content: 'Transactions already created from it are not affected.',
      okText: 'Delete',
      okButtonProps: { danger: true },
      onOk: async () => {
        const res = await fetch(`/api/manual-tx-templates/${t.id}`, { method: 'DELETE' });
        if (!res.ok) { void notify.error(`Delete failed: ${await res.text()}`); return; }
        await load();
      },
    });
  }

  const common = { currencies, categories: fireflyCategories, tags: fireflyTags, isMobile, onDelete: handleDelete, onError: setError };

  return (
    <ConfigProvider theme={theme}>
      {modalContextHolder}
      <div>
        <label style={LABEL_STYLE}>Manual transaction templates</label>
        <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '0 0 10px' }}>
          Saved starting points for transactions you enter by hand (cash, no SMS). Pick one from the
          arrow next to "Add Message" in Review or History; the form opens pre-filled and editable.
          Date and time are not stored. Description defaults to the name when left blank.
        </p>
        {loading ? (
          <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: 0 }}>Loading…</p>
        ) : (
          <>
            {templates.length === 0 && (
              <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: '0 0 12px' }}>No templates yet.</p>
            )}
            {templates.map(t => (
              // key includes updatedAt so a save re-seeds the draft from the stored row.
              <ManualTemplateCard key={`${t.id}:${t.updatedAt}`} {...common} template={t}
                open={openIds.has(t.id)} onToggle={() => toggleOpen(t.id)} onSaved={load} />
            ))}
            <ManualTemplateCard key={`new${newKey}`} {...common} template={null} open
              onToggle={() => {}} onSaved={async () => { setNewKey(k => k + 1); await load(); }} />
          </>
        )}
        {error && <p dir="auto" style={{ color: '#c05040', fontSize: '0.75rem', margin: '8px 0 0' }}>{error}</p>}
      </div>
    </ConfigProvider>
  );
}

// ─── Currency overrides pane ─────────────────────────────────────────────────

// Mirrors RulesPane's Tokens section — same CRUD-list-against-an-API
// shape, same shared-grid-template + ak-override-input styling. Registry of
// raw SMS-spelled currency names (e.g. "دينار أردني") mapped to a 3-letter
// ISO code (e.g. "JOD"), fed into regex-builder.ts's buildPattern() so the
// type builder's currency-field tagging generalizes a new spelling into an
// alternation instead of freezing one sample's literal text — the same
// failure class fixed earlier for dynamic tokens/REF numbers.
interface CurrencyOverride {
  id: number;
  rawText: string;
  isoCode: string;
  createdAt: number;
  updatedAt: number;
}

const CURRENCY_OVERRIDE_ACTION_WIDTH = '76px';
const CURRENCY_OVERRIDE_ROW_GRID = `minmax(0, 1fr) minmax(0, 1fr) ${CURRENCY_OVERRIDE_ACTION_WIDTH}`;

function CurrencyOverridesPane() {
  const [overrides, setOverrides] = useState<CurrencyOverride[]>([]);
  const [loading, setLoading] = useState(true);
  const [newRawText, setNewRawText] = useState('');
  const [newIsoCode, setNewIsoCode] = useState('');
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editRawText, setEditRawText] = useState('');
  const [editIsoCode, setEditIsoCode] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fontSizePx = useFontSizePx();
  // #145 — see FireflyAccountSelect.tsx's #144 fix.
  const theme = useMemo(() => buildAmoledTheme(16, fontSizePx), [fontSizePx]);
  // antd-themed-confirm-dialog skill — Modal.useModal(), not the static
  // Modal.confirm, so the delete confirm renders inside this pane's own
  // ConfigProvider/AMOLED theme instead of antd's default light theme.
  const [modal, modalContextHolder] = Modal.useModal();

  async function load() {
    setLoading(true);
    try {
      const res = await fetch('/api/currency-overrides');
      if (res.ok) setOverrides(await res.json());
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function handleAdd() {
    const rawText = newRawText.trim();
    const isoCode = newIsoCode.trim().toUpperCase();
    if (!rawText || !isoCode) return;
    setAdding(true);
    setError(null);
    try {
      const res = await fetch('/api/currency-overrides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawText, isoCode }),
      });
      if (!res.ok) {
        setError(await res.text());
        return;
      }
      setNewRawText('');
      setNewIsoCode('');
      await load();
    } catch (err) {
      setError(String(err));
    } finally {
      setAdding(false);
    }
  }

  function startEdit(c: CurrencyOverride) {
    setEditingId(c.id);
    setEditRawText(c.rawText);
    setEditIsoCode(c.isoCode);
    setError(null);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditRawText('');
    setEditIsoCode('');
  }

  async function saveEdit(id: number) {
    const rawText = editRawText.trim();
    const isoCode = editIsoCode.trim().toUpperCase();
    if (!rawText || !isoCode) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/currency-overrides/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawText, isoCode }),
      });
      if (!res.ok) {
        setError(await res.text());
        return;
      }
      cancelEdit();
      await load();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  function handleDelete(c: CurrencyOverride) {
    modal.confirm({
      title: `Delete currency override "${c.rawText}"?`,
      // Backend guarantees existing types keep working (task spec) — stated
      // explicitly here so the user isn't scared off deleting an unused entry.
      content: 'Message types that already tag this currency keep matching and posting normally — '
        + "their pattern already has the old alternation baked in. Only new tagging in the type "
        + 'builder and future currency normalization stop using this spelling.',
      okText: 'Delete',
      okButtonProps: { danger: true },
      onOk: async () => {
        setDeleting(c.id);
        try {
          const res = await fetch(`/api/currency-overrides/${c.id}`, { method: 'DELETE' });
          if (!res.ok) {
            void notify.error(`Delete failed: ${await res.text()}`);
            return;
          }
          await load();
        } finally {
          setDeleting(null);
        }
      },
    });
  }

  return (
    <ConfigProvider theme={theme}>
      {modalContextHolder}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
        <div>
          <label style={LABEL_STYLE}>Currency overrides</label>
          <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '0 0 10px' }}>
            Known currency-name spellings as they appear in SMS bodies (raw text), mapped to a
            3-letter ISO code. Feeds the type builder's currency-field tagging so a new spelling
            generalizes into an alternation instead of freezing to one sample's literal text.
          </p>
          {loading ? (
            <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: 0 }}>Loading…</p>
          ) : (
            <>
              {overrides.length === 0 && (
                <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: '0 0 12px' }}>
                  No currency overrides yet.
                </p>
              )}
              {overrides.map(c => (
                <div key={c.id} style={{ display: 'grid', gridTemplateColumns: CURRENCY_OVERRIDE_ROW_GRID, gap: '8px', marginBottom: '6px', alignItems: 'center' }}>
                  {editingId === c.id ? (
                    <>
                      <input
                        type="text"
                        value={editRawText}
                        onInput={(e: Event) => setEditRawText((e.target as HTMLInputElement).value)}
                        className="ak-override-input"
                        style={{ ...INPUT_STYLE, background: undefined, border: undefined }}
                        dir="auto"
                      />
                      <input
                        type="text"
                        value={editIsoCode}
                        placeholder="JOD"
                        maxLength={3}
                        onInput={(e: Event) => setEditIsoCode((e.target as HTMLInputElement).value)}
                        className="ak-override-input"
                        style={{ ...INPUT_STYLE, background: undefined, border: undefined, fontFamily: 'var(--font-mono)', textTransform: 'uppercase' }}
                        dir="ltr"
                      />
                      <div style={{ display: 'flex', gap: '4px' }}>
                        <button
                          onClick={() => void saveEdit(c.id)}
                          disabled={saving || !editRawText.trim() || !editIsoCode.trim()}
                          title="Save"
                          style={DYNAMIC_TOKEN_ICON_BTN_STYLE}
                        >
                          <CheckOutlined />
                        </button>
                        <button onClick={cancelEdit} title="Cancel" style={DYNAMIC_TOKEN_ICON_BTN_STYLE}>
                          <CloseOutlined />
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <span style={READONLY_FIELD_STYLE} dir="auto">{c.rawText}</span>
                      <span style={{ ...READONLY_FIELD_STYLE, fontFamily: 'var(--font-mono)' }} dir="ltr">{c.isoCode}</span>
                      <div style={{ display: 'flex', gap: '4px' }}>
                        <button onClick={() => startEdit(c)} title="Edit" style={DYNAMIC_TOKEN_ICON_BTN_STYLE}>
                          <EditOutlined />
                        </button>
                        <button
                          onClick={() => handleDelete(c)}
                          disabled={deleting === c.id}
                          title="Delete"
                          style={DYNAMIC_TOKEN_ICON_BTN_STYLE}
                        >
                          <DeleteOutlined />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ))}

              <div style={{ display: 'grid', gridTemplateColumns: CURRENCY_OVERRIDE_ROW_GRID, gap: '8px', alignItems: 'center', marginTop: '10px' }}>
                <input
                  type="text"
                  value={newRawText}
                  placeholder="Raw text (e.g. دينار أردني)"
                  onInput={(e: Event) => setNewRawText((e.target as HTMLInputElement).value)}
                  className="ak-override-input"
                  style={{ ...INPUT_STYLE, background: undefined, border: undefined }}
                  dir="auto"
                />
                <input
                  type="text"
                  value={newIsoCode}
                  placeholder="ISO code (e.g. JOD)"
                  maxLength={3}
                  onInput={(e: Event) => setNewIsoCode((e.target as HTMLInputElement).value)}
                  className="ak-override-input"
                  style={{ ...INPUT_STYLE, background: undefined, border: undefined, fontFamily: 'var(--font-mono)', textTransform: 'uppercase' }}
                  dir="ltr"
                />
                <button
                  onClick={() => void handleAdd()}
                  disabled={adding || !newRawText.trim() || !newIsoCode.trim()}
                  style={{
                    background: 'none', border: '1px solid var(--color-border)', borderRadius: '4px',
                    color: 'var(--color-muted)',
                    cursor: (adding || !newRawText.trim() || !newIsoCode.trim()) ? 'not-allowed' : 'pointer',
                    padding: '6px 0', fontSize: '0.8rem',
                    opacity: (adding || !newRawText.trim() || !newIsoCode.trim()) ? 0.5 : 1,
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px',
                  }}
                >
                  <PlusOutlined /> Add
                </button>
              </div>
            </>
          )}
          {error && (
            <p style={{ color: '#c05040', fontSize: '0.75rem', margin: '8px 0 0' }}>{error}</p>
          )}
        </div>
      </div>
    </ConfigProvider>
  );
}

// ─── Message types pane ───────────────────────────────────────────────────────

// Type-to-confirm gate for bank deletion — no existing precedent in this
// codebase does this (the closest is TriageTable's IgnoreAlwaysDialog, a
// validated-input disabling a button, but that's a hand-rolled overlay, not
// a themed antd modal). State lives in this child component, not in the
// modal.confirm config itself, so the Input keeps focus/value across the
// instance.update() calls below — re-passing `content` on every keystroke
// would remount this component and drop what the user typed.
function BankDeleteConfirmContent({
  displayName,
  onValidityChange,
}: {
  displayName: string;
  onValidityChange: (valid: boolean) => void;
}) {
  const [value, setValue] = useState('');
  return (
    <div style={{ marginTop: '8px' }}>
      <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: '0 0 12px' }}>
        This permanently deletes the bank and its message templates and card mappings
        (a bank with any message history is refused instead — delete or move its
        messages first). Type <strong style={{ color: 'var(--color-text)' }}>{displayName}</strong> to confirm.
      </p>
      <Input
        placeholder={displayName}
        value={value}
        onChange={(e: { target: { value: string } }) => {
          const v = e.target.value;
          setValue(v);
          onValidityChange(v === displayName);
        }}
      />
    </div>
  );
}

function MessageTypesPane() {
  const [types, setTypes] = useState<MessageType[]>([]);
  const [banks, setBanks] = useState<Bank[]>([]);
  const [loading, setLoading] = useState(true);
  const [editTarget, setEditTarget] = useState<{ type: MessageType } | null>(null);
  const [addBank, setAddBank] = useState<string | null>(null);
  const [newBankOpen, setNewBankOpen] = useState(false);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [togglingAutoApprove, setTogglingAutoApprove] = useState<number | null>(null);
  const [togglingIgnored, setTogglingIgnored] = useState<number | null>(null);
  const [cloning, setCloning] = useState<number | null>(null);
  const [draggedTypeId, setDraggedTypeId] = useState<number | null>(null);
  const [dragOverBank, setDragOverBank] = useState<string | null>(null);
  // Live "other cards push aside" preview while dragging within a bank —
  // dragOverCardId/dragOverAfter track the current hover target and which
  // half of it the pointer is over, purely for the translateY preview
  // below (handleCardDrop recomputes drop position itself from the drop
  // event's own clientY, independent of this state).
  const [dragOverCardId, setDragOverCardId] = useState<number | null>(null);
  const [dragOverAfter, setDragOverAfter] = useState(false);
  // Cards are always single-line (name/direction truncates with an
  // ellipsis, never wraps — see the flex row below), so every card in the
  // list is the same height; measuring the first one covers all of them.
  // 46px fallback (~row content height + 10px*2 padding) until measured.
  const [cardRowHeight, setCardRowHeight] = useState(46);
  const CARD_GAP = 8;
  const measuredCardHeight = useRef(false);
  const [moving, setMoving] = useState(false);
  const [mappingOpenBank, setMappingOpenBank] = useState<string | null>(null);
  const [renamingBank, setRenamingBank] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);
  const isMobile = useIsMobile();
  const fontSizePx = useFontSizePx();
  // #145 — see FireflyAccountSelect.tsx's #144 fix.
  const theme = useMemo(() => buildAmoledTheme(16, fontSizePx), [fontSizePx]);
  const [modal, modalContextHolder] = Modal.useModal();

  async function load() {
    setLoading(true);
    try {
      const [r1, r2] = await Promise.all([
        fetch('/api/message-types'),
        fetch('/api/banks'),
      ]);
      if (r1.ok) setTypes(await r1.json());
      if (r2.ok) setBanks(await r2.json());
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  function handleDelete(id: number) {
    modal.confirm({
      title: 'Delete this message type?',
      content: 'Existing messages referencing it will remain but lose the type association.',
      okText: 'Delete',
      okButtonProps: { danger: true },
      onOk: async () => {
        setDeleting(id);
        try {
          await fetch(`/api/message-types/${id}`, { method: 'DELETE' });
          await load();
        } finally {
          setDeleting(null);
        }
      },
    });
  }

  function handleToggleAutoApprove(t: MessageType) {
    const next = !t.autoApprove;
    modal.confirm({
      title: next ? `Enable auto-approve for "${t.name}"?` : `Disable auto-approve for "${t.name}"?`,
      content: next
        ? 'Every future match will be sent to Firefly immediately with no review.'
        : 'Future matches will go back to Review for manual approval.',
      okText: next ? 'Enable' : 'Disable',
      onOk: async () => {
        setTogglingAutoApprove(t.id);
        try {
          await fetch(`/api/message-types/${t.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ autoApprove: next }),
          });
          await load();
        } finally {
          setTogglingAutoApprove(null);
        }
      },
    });
  }

  function handleToggleIgnored(t: MessageType) {
    const next = !t.ignored;
    modal.confirm({
      title: next ? `Ignore "${t.name}"?` : `Un-ignore "${t.name}"?`,
      content: next
        ? 'Every future matching message is dropped straight to Ignored — no extraction, no Review/Triage. Existing pending_triage messages for this bank are re-evaluated immediately; messages already sitting in Review/History are untouched.'
        : 'Future matches go back to being classified normally.',
      okText: next ? 'Ignore' : 'Un-ignore',
      onOk: async () => {
        setTogglingIgnored(t.id);
        try {
          await fetch(`/api/message-types/${t.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ignored: next }),
          });
          await load();
        } finally {
          setTogglingIgnored(null);
        }
      },
    });
  }

  async function handleClone(id: number) {
    setCloning(id);
    try {
      await fetch(`/api/message-types/${id}/clone`, { method: 'POST' });
      await load();
    } finally {
      setCloning(null);
    }
  }

  // Item 9.13 — HTML5 native drag-and-drop, no library: draggable rows,
  // drop targets are each bank's own section.
  async function handleMoveToBank(typeId: number, targetSlug: string) {
    setMoving(true);
    try {
      const res = await fetch(`/api/message-types/${typeId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bankSlug: targetSlug }),
      });
      if (!res.ok) {
        void notify.error(`Move failed: ${await res.text()}`);
        return;
      }
      await load();
    } finally {
      setMoving(false);
    }
  }

  // HDD-TODO #10 — persists a new within-bank card order. Optimistic:
  // reflects the reorder locally right away (so the dragged card doesn't
  // visually snap back while the PATCH is in flight) and only re-fetches
  // from the server if the request actually fails.
  async function handleReorder(bankSlug: string, orderedIds: number[]) {
    setTypes(prev => {
      const orderMap = new Map(orderedIds.map((id, idx) => [id, idx]));
      return prev
        .map(t => (orderMap.has(t.id) ? { ...t, sortOrder: orderMap.get(t.id)! } : t))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
    });
    try {
      const res = await fetch('/api/message-types/reorder', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bankSlug, orderedIds }),
      });
      if (!res.ok) await load();
    } catch {
      await load();
    }
  }

  // HDD-TODO #10 — unifies the two drag outcomes that used to be handled
  // only at the bank-section level: dropping precisely on a card within
  // the *same* bank reorders the list (insert before/after that card
  // depending on which half was dropped on); dropping on a card in a
  // *different* bank still relocates the type there exactly like dropping
  // on that bank's empty section already does (item 9.13), just also
  // reachable by landing on one of its cards instead of blank space.
  // Shared by handleCardDrop (commits) and the render-time push preview
  // below (doesn't commit, just previews) — same insert-before/after logic
  // either way, so the cards visually settle exactly where a drop would
  // actually land them.
  function previewOrderedIds(bankSlug: string, draggedId: number, targetId: number, after: boolean): number[] | null {
    if (draggedId === targetId) return null;
    const orderedIds = types.filter(t => t.bankSlug === bankSlug).map(t => t.id);
    const fromIdx = orderedIds.indexOf(draggedId);
    if (fromIdx === -1) return null;
    orderedIds.splice(fromIdx, 1);
    let toIdx = orderedIds.indexOf(targetId);
    if (toIdx === -1) return null;
    if (after) toIdx += 1;
    orderedIds.splice(toIdx, 0, draggedId);
    return orderedIds;
  }

  function handleCardDrop(e: DragEvent, bankSlug: string, targetId: number) {
    e.preventDefault();
    e.stopPropagation();
    setDragOverBank(null);
    setDragOverCardId(null);
    if (draggedTypeId === null || moving) return;
    const draggedType = types.find(t => t.id === draggedTypeId);
    if (!draggedType) return;

    if (draggedType.bankSlug !== bankSlug) {
      void handleMoveToBank(draggedTypeId, bankSlug);
      return;
    }
    if (draggedTypeId === targetId) return;

    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const dropAfter = e.clientY > rect.top + rect.height / 2;
    const orderedIds = previewOrderedIds(bankSlug, draggedTypeId, targetId, dropAfter);
    if (!orderedIds) return;
    void handleReorder(bankSlug, orderedIds);
  }

  // Type-to-confirm rather than a plain yes/no — deleting a bank is harder
  // to walk back than deleting a single message type (item 7/14 of the
  // 2026-07 backlog). Endpoint contract: DELETE /api/banks/:slug -> 204 on
  // success, 404 if the slug is already gone.
  function handleDeleteBank(slug: string) {
    const displayName = bankLabel(slug);
    const instance = modal.confirm({
      title: `Delete bank "${displayName}"?`,
      content: (
        <BankDeleteConfirmContent
          displayName={displayName}
          onValidityChange={(valid) => instance.update({ okButtonProps: { danger: true, disabled: !valid } })}
        />
      ),
      okText: 'Delete',
      okButtonProps: { danger: true, disabled: true },
      onOk: async () => {
        const res = await fetch(`/api/banks/${encodeURIComponent(slug)}`, { method: 'DELETE' });
        if (!res.ok) {
          void notify.error(res.status === 404 ? 'Bank not found — it may already be deleted.' : `Delete failed: ${await res.text()}`);
          return;
        }
        await load();
      },
    });
  }

  // Item HDD-TODO #18 — inline rename, not a modal: renaming a bank's
  // display name isn't destructive (unlike delete, above), so a lightweight
  // click-pencil-to-edit affordance in place is enough; no type-to-confirm
  // gate needed.
  function startRenameBank(slug: string) {
    setRenamingBank(slug);
    setRenameValue(bankLabel(slug));
  }

  function cancelRenameBank() {
    setRenamingBank(null);
    setRenameValue('');
  }

  async function saveRenameBank(slug: string) {
    const displayName = renameValue.trim();
    if (!displayName) {
      void notify.error('Bank name cannot be empty.');
      return;
    }
    setRenaming(true);
    try {
      const res = await fetch(`/api/banks/${encodeURIComponent(slug)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName }),
      });
      if (!res.ok) {
        void notify.error(res.status === 404 ? 'Bank not found — it may already be deleted.' : `Rename failed: ${await res.text()}`);
        return;
      }
      setRenamingBank(null);
      await load();
    } finally {
      setRenaming(false);
    }
  }

  if (editTarget) {
    const t = editTarget.type;
    const editTypeObj: EditType = {
      id: t.id,
      name: t.name,
      direction: t.direction as EditType['direction'],
      fromAccount: t.fromAccount,
      toAccount: t.toAccount,
      fromAccountMappingId: t.fromAccountMappingId,
      toAccountMappingId: t.toAccountMappingId,
      fromAccountId: t.fromAccountId,
      toAccountId: t.toAccountId,
      descriptionTemplate: t.descriptionTemplate,
      cardResolvesSide: t.cardResolvesSide,
      staticCurrency: t.staticCurrency,
      staticAmount: t.staticAmount,
      useExternalId: t.useExternalId,
      errorIfDuplicateHash: t.errorIfDuplicateHash,
      pattern: t.pattern,
      fieldMap: t.fieldMap,
    };
    return (
      <TypeBuilder
        bankSlug={t.bankSlug}
        initialSample={t.sampleSms}
        editType={editTypeObj}
        onSave={async () => { setEditTarget(null); await load(); }}
        onCancel={() => setEditTarget(null)}
        inline
      />
    );
  }

  if (addBank) {
    return (
      <TypeBuilder
        bankSlug={addBank}
        onSave={async () => { setAddBank(null); await load(); }}
        onCancel={() => setAddBank(null)}
        inline
      />
    );
  }

  if (loading) {
    return <p style={{ color: 'var(--color-muted)', fontSize: '0.875rem' }}>Loading…</p>;
  }

  // Group by bank
  const bankSlugs = [...new Set(banks.map(b => b.slug))];
  // Also include banks that have types but aren't in the banks list (shouldn't happen, but safe)
  for (const t of types) {
    if (!bankSlugs.includes(t.bankSlug)) bankSlugs.push(t.bankSlug);
  }

  const bankLabel = (slug: string) => banks.find(b => b.slug === slug)?.displayName ?? slug;

  return (
    <ConfigProvider theme={theme}>
      {modalContextHolder}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
        {bankSlugs.map(slug => {
        const bankTypes = types.filter(t => t.bankSlug === slug);
        const isDropTarget = dragOverBank === slug && draggedTypeId !== null
          && types.find(t => t.id === draggedTypeId)?.bankSlug !== slug;
        // Live push preview — only meaningful for a same-bank drag (a
        // cross-bank drag inserts into a bank whose own order isn't being
        // rearranged; that case keeps the existing dashed-border highlight
        // instead). previewOrderedIds returns null (falls back to actual
        // order below) whenever the dragged/target cards aren't both in
        // this bank, so this is a no-op for every other section.
        const previewIds = (draggedTypeId !== null && dragOverCardId !== null)
          ? previewOrderedIds(slug, draggedTypeId, dragOverCardId, dragOverAfter)
          : null;
        return (
          <div
            key={slug}
            onDragOver={(e: DragEvent) => {
              if (draggedTypeId === null) return;
              e.preventDefault();
              setDragOverBank(slug);
            }}
            onDragLeave={() => {
              setDragOverBank(cur => (cur === slug ? null : cur));
              setDragOverCardId(cur => (bankTypes.some(t => t.id === cur) ? null : cur));
            }}
            onDrop={(e: DragEvent) => {
              e.preventDefault();
              setDragOverBank(null);
              // Reaches here only for a drop on the section's empty space
              // (a drop on a card itself is handled — and stops
              // propagation — in handleCardDrop). Only a genuine cross-bank
              // move belongs here; a same-bank drop on empty space is a
              // no-op rather than silently reordering to some arbitrary end
              // position.
              if (draggedTypeId === null || moving) return;
              const draggedType = types.find(t => t.id === draggedTypeId);
              if (draggedType && draggedType.bankSlug !== slug) void handleMoveToBank(draggedTypeId, slug);
            }}
            style={{
              border: isDropTarget ? '1px dashed var(--color-ember)' : '1px solid transparent',
              borderRadius: '6px', padding: '12px',
              transition: 'border-color 0.1s',
            }}
          >
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px',
              // HDD-TODO #18 — at a 390px mobile viewport, the rename Input's
              // fixed 180px width plus the check/close buttons left no room
              // for "+ New Template" on the same row (its right edge landed
              // ~6.5px past the viewport edge). flexWrap lets that button drop
              // to its own line instead of overflowing — a fixed-px shrink
              // alone isn't safe here since font size is user-adjustable
              // (useFontSizePx) and bank names vary in length.
              flexWrap: isMobile ? 'wrap' : 'nowrap',
              rowGap: '8px',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                {renamingBank === slug ? (
                  <>
                    <Input
                      size="small"
                      value={renameValue}
                      autoFocus
                      disabled={renaming}
                      onChange={(e: { target: { value: string } }) => setRenameValue(e.target.value)}
                      onKeyDown={(e: KeyboardEvent) => {
                        if (e.key === 'Enter') void saveRenameBank(slug);
                        if (e.key === 'Escape') {
                          // HDD-TODO #16 — without stopPropagation, this keydown
                          // bubbles to document, where antd's Drawer/Modal also
                          // listens for Escape and closes the whole Settings
                          // dialog instead of just cancelling the rename.
                          e.stopPropagation();
                          cancelRenameBank();
                        }
                      }}
                      style={{ width: isMobile ? '120px' : '180px' }}
                    />
                    <button
                      onClick={() => void saveRenameBank(slug)}
                      disabled={renaming}
                      title="Save"
                      style={{
                        background: 'none', border: 'none',
                        color: 'var(--color-success)',
                        cursor: renaming ? 'not-allowed' : 'pointer', fontSize: '0.9rem', padding: '2px 4px',
                        display: 'flex', alignItems: 'center',
                      }}
                    >
                      <CheckOutlined />
                    </button>
                    <button
                      onClick={cancelRenameBank}
                      disabled={renaming}
                      title="Cancel"
                      style={{
                        background: 'none', border: 'none',
                        color: 'var(--color-muted)',
                        cursor: renaming ? 'not-allowed' : 'pointer', fontSize: '0.9rem', padding: '2px 4px',
                        display: 'flex', alignItems: 'center',
                      }}
                    >
                      <CloseOutlined />
                    </button>
                  </>
                ) : (
                  <>
                    <span style={{ color: 'var(--color-ember)', fontSize: '0.875rem', fontWeight: 500 }}>
                      {bankLabel(slug)}
                    </span>
                    <button
                      onClick={() => startRenameBank(slug)}
                      title="Rename this bank"
                      style={{
                        background: 'none', border: 'none',
                        color: 'var(--color-muted)',
                        cursor: 'pointer', fontSize: '0.9rem', padding: '2px 4px',
                        display: 'flex', alignItems: 'center',
                      }}
                    >
                      <EditOutlined />
                    </button>
                    <button
                      onClick={() => setMappingOpenBank(cur => (cur === slug ? null : slug))}
                      title="Card → account mappings for this bank"
                      style={{
                        background: 'none', border: 'none',
                        color: mappingOpenBank === slug ? 'var(--color-ember)' : 'var(--color-muted)',
                        cursor: 'pointer', fontSize: '0.9rem', padding: '2px 4px',
                        display: 'flex', alignItems: 'center',
                      }}
                    >
                      <SettingOutlined />
                    </button>
                    <button
                      onClick={() => handleDeleteBank(slug)}
                      title="Delete this bank"
                      style={{
                        background: 'none', border: 'none',
                        color: 'var(--color-muted)',
                        cursor: 'pointer', fontSize: '0.9rem', padding: '2px 4px',
                        display: 'flex', alignItems: 'center',
                      }}
                    >
                      <DeleteOutlined />
                    </button>
                  </>
                )}
              </div>
              <button
                onClick={() => setAddBank(slug)}
                style={{
                  padding: '4px 12px', border: '1px solid var(--color-border)', borderRadius: '4px',
                  background: 'transparent', color: 'var(--color-muted)', cursor: 'pointer', fontSize: '0.75rem',
                  display: 'inline-flex', alignItems: 'center', gap: '4px',
                }}
              >
                <PlusOutlined /> New Template
              </button>
            </div>

            {mappingOpenBank === slug && <BankCardMappingPanel bankSlug={slug} />}

            {bankTypes.length === 0 ? (
              <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: 0 }}>No types defined.</p>
            ) : (
              // HDD-TODO #9/#10 — thin single-line cards instead of a
              // <table>. No overflow-x wrapper: the old table's fixed-width
              // columns were what forced horizontal scroll on a narrow
              // sheet; this is a flex row whose name/direction text
              // truncates with an ellipsis instead of pushing the action
              // buttons off-screen, so no scrollbar is ever needed here.
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {bankTypes.map((t, idx) => {
                  const isDragged = draggedTypeId === t.id;
                  // Other cards' push-aside offset: where this card sits in
                  // the live preview order vs. where it actually sits now.
                  // The dragged card itself stays put (opacity-dimmed, not
                  // translated) — the native drag ghost already shows it
                  // following the cursor.
                  const previewIdx = previewIds ? previewIds.indexOf(t.id) : idx;
                  const offset = isDragged || previewIdx === -1 ? 0 : (previewIdx - idx) * (cardRowHeight + CARD_GAP);
                  return (
                  <div
                    key={t.id}
                    data-type-card
                    ref={(el: HTMLDivElement | null) => {
                      if (el && !measuredCardHeight.current) {
                        measuredCardHeight.current = true;
                        setCardRowHeight(el.offsetHeight);
                      }
                    }}
                    onDragOver={(e: DragEvent) => {
                      if (draggedTypeId === null) return;
                      e.preventDefault();
                      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                      // HDD-TODO #121 — rect is this card's LIVE screen
                      // position, which includes whatever push-preview
                      // translateY(offset) is currently applied/animating
                      // (the `offset` this same render pass computed above,
                      // still in closure scope here). Splitting on the live
                      // midpoint let the push animation destabilize its own
                      // input: as an adjacent card's translateY transitions
                      // in response to the *previous* dragover, THIS card's
                      // measured midpoint moves out from under a stationary
                      // cursor, flipping dragOverAfter back and forth on
                      // every subsequent dragover near the boundary — the
                      // reported jitter, and why overshooting past the card
                      // (into the dead space above/below the whole list,
                      // where nothing is animating) was the only way to get
                      // a stable read. Subtracting the known offset recovers
                      // this card's settled (untransformed) position, so the
                      // hit-test no longer reacts to its own animation.
                      const settledTop = rect.top - offset;
                      setDragOverCardId(t.id);
                      setDragOverAfter(e.clientY > settledTop + rect.height / 2);
                    }}
                    onDrop={(e: DragEvent) => handleCardDrop(e, slug, t.id)}
                    // Padding/border/radius/background/shadow live in
                    // global.css's .ak-list-card (shared with the split editor).
                    className="ak-list-card"
                    style={{
                      display: 'flex', alignItems: 'center', gap: '10px',
                      opacity: isDragged ? 0.4 : 1,
                      transform: offset ? `translateY(${offset}px)` : undefined,
                      transition: isDragged ? 'opacity 0.1s' : 'opacity 0.1s, transform 0.15s ease',
                    }}
                  >
                    {/* HDD-TODO #10 — drag now starts from this handle
                        specifically, not the whole card (so a click on Edit
                        or the ⋮ menu elsewhere on the card never begins a
                        drag). setDragImage swaps the native ghost preview
                        for the full card instead of just this small icon. */}
                    <span
                      draggable
                      onDragStart={(e: DragEvent) => {
                        setDraggedTypeId(t.id);
                        e.dataTransfer?.setData('text/plain', String(t.id));
                        const card = (e.currentTarget as HTMLElement).closest('[data-type-card]') as HTMLElement | null;
                        if (card && e.dataTransfer) {
                          const rect = card.getBoundingClientRect();
                          e.dataTransfer.setDragImage(card, e.clientX - rect.left, e.clientY - rect.top);
                        }
                      }}
                      onDragEnd={() => { setDraggedTypeId(null); setDragOverBank(null); setDragOverCardId(null); }}
                      title="Drag to reorder within this bank, or drop on another bank to move it there"
                      style={{
                        cursor: 'grab', color: 'var(--color-muted)', fontSize: '0.95rem', flexShrink: 0,
                        display: 'flex', alignItems: 'center', padding: '2px',
                      }}
                    >
                      <MenuOutlined />
                    </span>

                    <div style={{ flex: 1, minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
                      <span style={{ color: 'var(--color-text)', fontSize: '0.875rem', fontWeight: 500 }}>{t.name}</span>
                      <span style={{ color: 'var(--color-muted)', fontSize: '0.8rem', textTransform: 'capitalize' }}> • {t.direction}</span>
                      {t.ignored && (
                        <span style={{ color: 'var(--color-muted)', fontSize: '0.8rem' }}> • Ignored</span>
                      )}
                    </div>

                    <button
                      onClick={() => setEditTarget({ type: t })}
                      style={{
                        padding: '4px 10px', border: '1px solid var(--color-border)', borderRadius: '4px',
                        background: 'transparent', color: 'var(--color-text)', cursor: 'pointer', fontSize: '0.75rem',
                        display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0,
                      }}
                    >
                      <EditOutlined /> Edit
                    </button>

                    <Dropdown
                      trigger={['click']}
                      menu={{
                        items: [
                          {
                            key: 'autoApprove',
                            label: t.autoApprove ? 'Disable auto-approve' : 'Enable auto-approve',
                            icon: t.autoApprove ? <CheckCircleOutlined /> : <CloseCircleOutlined />,
                            disabled: togglingAutoApprove === t.id,
                          },
                          {
                            key: 'ignored',
                            label: t.ignored ? 'Un-ignore' : 'Ignore',
                            icon: t.ignored ? <EyeOutlined /> : <EyeInvisibleOutlined />,
                            disabled: togglingIgnored === t.id,
                          },
                          { key: 'clone', label: 'Clone', icon: <CopyOutlined />, disabled: cloning === t.id },
                          { type: 'divider' },
                          { key: 'delete', label: 'Delete', icon: <DeleteOutlined />, danger: true, disabled: deleting === t.id },
                        ],
                        onClick: ({ key }: { key: string }) => {
                          if (key === 'autoApprove') void handleToggleAutoApprove(t);
                          else if (key === 'ignored') void handleToggleIgnored(t);
                          else if (key === 'clone') void handleClone(t.id);
                          else if (key === 'delete') void handleDelete(t.id);
                        },
                      }}
                    >
                      <button
                        title="More actions"
                        style={{
                          background: 'transparent', border: '1px solid var(--color-border)', borderRadius: '4px',
                          color: 'var(--color-muted)', cursor: 'pointer', padding: '4px 8px',
                          display: 'flex', alignItems: 'center', flexShrink: 0,
                        }}
                      >
                        <MoreOutlined />
                      </button>
                    </Dropdown>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}

      {bankSlugs.length === 0 && (
        <p style={{ color: 'var(--color-muted)', fontSize: '0.875rem' }}>No banks configured yet.</p>
      )}
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button
          onClick={() => setNewBankOpen(v => !v)}
          style={{
            padding: '6px 14px', border: '1px solid var(--color-border)', borderRadius: '4px',
            background: 'transparent', color: 'var(--color-muted)', cursor: 'pointer', fontSize: '0.8rem',
            display: 'inline-flex', alignItems: 'center', gap: '4px',
          }}
        >
          <PlusOutlined /> New bank
        </button>
      </div>
      {newBankOpen && (
        <NewBankDialog
          onClose={() => setNewBankOpen(false)}
          onCreated={async () => { setNewBankOpen(false); await load(); }}
        />
      )}
      </div>
    </ConfigProvider>
  );
}

// ─── Tasker export pane ───────────────────────────────────────────────────────

function TaskerPane() {
  const [data, setData] = useState<TaskerSettingsData | null>(null);
  const [banks, setBanks] = useState<Bank[]>([]);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [bssid, setBssid] = useState('');
  const [projectName, setProjectName] = useState('');
  const [exportFilename, setExportFilename] = useState('');
  const [selectedBankSlugs, setSelectedBankSlugs] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [generateStatus, setGenerateStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [showGuide, setShowGuide] = useState(false);

  // Blank taskerExportFilename means "use the computed default" — mirrors the
  // server-side fallback in api/tasker/export.ts so the Revert button's
  // comparison and the actual downloaded filename never disagree.
  const defaultExportFilename = `${projectName || 'Ashkeeper'}.prj.xml`;

  useEffect(() => {
    Promise.all([
      fetch('/api/settings').then(r => r.json() as Promise<TaskerSettingsData>),
      fetch('/api/banks').then(r => r.json() as Promise<Bank[]>),
    ]).then(([settingsData, bankData]) => {
      setData(settingsData);
      setClientId(settingsData.cfAccessClientId);
      // Prefill from the browser's origin as a convenience default — editable,
      // since the webhook's CF Access app may live on a different host (§13).
      setWebhookUrl(settingsData.webhookUrl || `${window.location.origin}/api/webhook`);
      setBssid(settingsData.retryTriggerBssid);
      setProjectName(settingsData.taskerProjectName || 'Ashkeeper');
      setExportFilename(settingsData.taskerExportFilename || '');
      setBanks(bankData);
      // Ephemeral, not persisted — resets to "every bank" on every mount by design.
      setSelectedBankSlugs(new Set(bankData.map(b => b.slug)));
    });
  }, []);

  async function handleSaveConfig() {
    setSaving(true);
    setSaveStatus(null);
    try {
      const payload: Record<string, string> = {
        cfAccessClientId: clientId,
        webhookUrl,
        retryTriggerBssid: bssid,
        taskerProjectName: projectName,
        taskerExportFilename: exportFilename,
      };
      if (clientSecret) payload.cfAccessClientSecret = clientSecret;

      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await res.json() as TaskerSettingsData & { error?: string };
      if (res.ok) {
        setSaveStatus({ ok: true, msg: 'Saved.' });
        setData(body);
        setClientSecret('');
      } else {
        setSaveStatus({ ok: false, msg: body.error ?? `Error ${res.status}` });
      }
    } catch (err) {
      setSaveStatus({ ok: false, msg: String(err) });
    } finally {
      setSaving(false);
    }
  }

  function toggleBankSlug(slug: string) {
    setSelectedBankSlugs(prev => {
      const next = new Set(prev);
      if (next.has(slug)) next.delete(slug); else next.add(slug);
      return next;
    });
  }

  async function handleGenerate() {
    setGenerating(true);
    setGenerateStatus(null);
    try {
      // Always pass the explicit slug list — equivalent to omitting the param
      // when every bank is selected, and avoids a separate "all vs. subset"
      // branch here duplicating the server's own omit-means-all semantics.
      const slugs = Array.from(selectedBankSlugs);
      const query = slugs.length > 0 ? `?banks=${encodeURIComponent(slugs.join(','))}` : '';
      const res = await fetch(`/api/tasker/export${query}`);
      if (!res.ok) {
        const text = await res.text();
        setGenerateStatus({ ok: false, msg: text || `Error ${res.status}` });
        return;
      }
      // Filename comes from the server's Content-Disposition header (item #5) —
      // no client-side override, so a custom taskerExportFilename actually shows up.
      const disposition = res.headers.get('Content-Disposition') ?? '';
      const match = /filename="?([^"]+)"?/.exec(disposition);
      const filename = match ? match[1] : defaultExportFilename;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      setGenerateStatus({ ok: true, msg: `Downloaded ${filename}` });
    } catch (err) {
      setGenerateStatus({ ok: false, msg: String(err) });
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', maxWidth: '520px' }}>
      <div>
        <label style={LABEL_STYLE}>Project name</label>
        <input
          type="text"
          value={projectName}
          onInput={(e: Event) => setProjectName((e.target as HTMLInputElement).value)}
          placeholder="Ashkeeper"
          style={INPUT_STYLE}
        />
        <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
          The generated .prj.xml's project name — change it if you already have a Tasker
          project called "Ashkeeper" and don't want the import to collide with it.
        </p>
      </div>

      <div>
        <label style={LABEL_STYLE}>Webhook URL</label>
        <input
          type="url"
          value={webhookUrl}
          onInput={(e: Event) => setWebhookUrl((e.target as HTMLInputElement).value)}
          placeholder="https://ashkeeper.example.com/api/webhook"
          style={INPUT_STYLE}
        />
        <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
          Prefilled from this browser's address — correct it if the webhook's Cloudflare Access
          application lives on a different hostname than the UI.
        </p>
      </div>

      <div>
        <label style={LABEL_STYLE}>Cloudflare Access Client ID (optional)</label>
        <input
          type="text"
          value={clientId}
          onInput={(e: Event) => setClientId((e.target as HTMLInputElement).value)}
          placeholder="Service token client_id"
          style={INPUT_STYLE}
        />
        <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
          Leave both Client ID and Secret blank for a LAN-only export — the generated project
          skips the CF-Access headers entirely and only works for a webhook reachable directly
          on your network, not behind the tunnel.
        </p>
      </div>

      <div>
        <label style={LABEL_STYLE}>Cloudflare Access Client Secret (optional)</label>
        <div style={{ position: 'relative' }}>
          <input
            type={showSecret ? 'text' : 'password'}
            value={clientSecret}
            onInput={(e: Event) => setClientSecret((e.target as HTMLInputElement).value)}
            placeholder={data?.cfAccessSecretConfigured ? '(already saved — enter new to replace)' : 'Service token client_secret'}
            autocomplete="off"
            style={{ ...INPUT_STYLE, paddingRight: '60px' }}
          />
          <button
            onClick={() => setShowSecret(v => !v)}
            style={{
              position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)',
              background: 'none', border: 'none', color: 'var(--color-muted)', cursor: 'pointer', fontSize: '0.75rem',
              display: 'inline-flex', alignItems: 'center', gap: '4px',
            }}
          >
            {showSecret ? <EyeInvisibleOutlined /> : <EyeOutlined />} {showSecret ? 'Hide' : 'Show'}
          </button>
        </div>
        <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
          Never the Firefly token — this is a Cloudflare Access service credential scoped only to
          the webhook, independently revocable from the Cloudflare dashboard (§8.4).
        </p>
      </div>

      <div>
        <label style={LABEL_STYLE}>Retry trigger — Wifi BSSID</label>
        <input
          type="text"
          value={bssid}
          onInput={(e: Event) => setBssid((e.target as HTMLInputElement).value)}
          placeholder="aa:bb:cc:dd:ee:ff"
          style={INPUT_STYLE}
        />
        <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
          The access point MAC address the Retry task's Wifi-connected trigger matches against —
          your phone retries queued messages whenever it joins this network.
        </p>
      </div>

      <div>
        <button
          onClick={() => void handleSaveConfig()}
          disabled={saving}
          style={{
            padding: '8px 20px', border: 'none', borderRadius: '4px',
            background: !saving ? 'var(--color-ember)' : 'var(--color-border)',
            color: !saving ? 'var(--color-bg)' : 'var(--color-muted)',
            cursor: !saving ? 'pointer' : 'not-allowed',
            fontWeight: 500, fontSize: '0.875rem',
            display: 'inline-flex', alignItems: 'center', gap: '6px',
          }}
        >
          <FileDoneOutlined /> {saving ? 'Saving…' : 'Save'}
        </button>
      </div>

      {saveStatus && (
        <div style={{
          padding: '10px 14px', borderRadius: '6px',
          background: saveStatus.ok ? '#1a2a1a' : '#2a1510',
          border: `1px solid ${saveStatus.ok ? 'var(--color-success)' : 'var(--color-danger)'}`,
          color: saveStatus.ok ? '#9fd08a' : '#c05040',
          fontSize: '0.8rem',
        }}>
          {saveStatus.msg}
        </div>
      )}

      <hr style={{ border: 'none', borderTop: '1px solid var(--color-border)', margin: '4px 0' }} />

      <div>
        <label style={LABEL_STYLE}>Configured banks</label>
        {banks.length === 0 ? (
          <p style={{ color: 'var(--color-muted)', fontSize: '0.875rem' }}>No banks configured yet.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {banks.map(b => (
              <label
                key={b.slug}
                style={{
                  display: 'flex', alignItems: 'center', gap: '8px',
                  color: 'var(--color-text)', fontSize: '0.875rem', cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={selectedBankSlugs.has(b.slug)}
                  onChange={() => toggleBankSlug(b.slug)}
                />
                {b.displayName}
              </label>
            ))}
          </div>
        )}
        <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
          Every generation produces one shared project covering only the checked banks above,
          plus one shared retry task — not an incremental per-bank export. All banks are checked
          by default; this selection resets each time Settings is opened.
        </p>
      </div>

      {/* Item #20 — moved here, immediately before the Generate button, from
          its previous spot right after Project name. It's still persisted
          via Save (above), not Generate — the help text below points up at
          Save now that the two aren't adjacent any more. */}
      <div>
        <label style={LABEL_STYLE}>Export filename</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <input
            type="text"
            value={exportFilename}
            onInput={(e: Event) => setExportFilename((e.target as HTMLInputElement).value)}
            placeholder={defaultExportFilename}
            style={INPUT_STYLE}
          />
          {exportFilename !== '' && exportFilename !== defaultExportFilename && (
            <button
              onClick={() => setExportFilename(defaultExportFilename)}
              style={{
                background: 'none', border: 'none', color: 'var(--color-ember)', cursor: 'pointer',
                fontSize: '0.75rem', padding: 0, textDecoration: 'underline', whiteSpace: 'nowrap',
                display: 'inline-flex', alignItems: 'center', gap: '4px',
              }}
            >
              <UndoOutlined /> Revert
            </button>
          )}
        </div>
        <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
          The downloaded file's name — leave blank to use "{defaultExportFilename}". Must not
          contain "/" or "\". Remember to click Save above after changing it.
        </p>
      </div>

      <div>
        <button
          onClick={() => void handleGenerate()}
          disabled={generating || selectedBankSlugs.size === 0}
          title={selectedBankSlugs.size === 0 ? 'Select at least one bank first' : undefined}
          style={{
            padding: '8px 20px', border: 'none', borderRadius: '4px',
            background: !generating && selectedBankSlugs.size > 0 ? 'var(--color-ember)' : 'var(--color-border)',
            color: !generating && selectedBankSlugs.size > 0 ? 'var(--color-bg)' : 'var(--color-muted)',
            cursor: !generating && selectedBankSlugs.size > 0 ? 'pointer' : 'not-allowed',
            fontWeight: 500, fontSize: '0.875rem',
            display: 'inline-flex', alignItems: 'center', gap: '6px',
          }}
        >
          {/* Item #21 */}
          <DownloadOutlined /> {generating ? 'Generating…' : 'Generate & Download Tasker Project'}
        </button>
      </div>

      {generateStatus && (
        <div style={{
          padding: '10px 14px', borderRadius: '6px',
          background: generateStatus.ok ? '#1a2a1a' : '#2a1510',
          border: `1px solid ${generateStatus.ok ? 'var(--color-success)' : 'var(--color-danger)'}`,
          color: generateStatus.ok ? '#9fd08a' : '#c05040',
          fontSize: '0.8rem',
        }}>
          {generateStatus.msg}
        </div>
      )}

      <div>
        <button
          onClick={() => setShowGuide(v => !v)}
          style={{
            background: 'none', border: 'none', color: 'var(--color-ember)', cursor: 'pointer',
            fontSize: '0.8rem', padding: 0, textDecoration: 'underline',
            display: 'inline-flex', alignItems: 'center', gap: '4px',
          }}
        >
          <QuestionCircleOutlined /> {showGuide ? 'Hide import guide' : 'How to import'}
        </button>
        {showGuide && (
          <ol style={{ color: 'var(--color-muted)', fontSize: '0.8rem', marginTop: '10px', paddingLeft: '18px' }}>
            <li>Download the project above onto your Android phone.</li>
            <li>In Tasker, long-press the home icon in the bottom navigation bar.</li>
            <li>Tap Import Project.</li>
            <li>Select the downloaded <code>{exportFilename || defaultExportFilename}</code> file.</li>
          </ol>
        )}
      </div>
    </div>
  );
}

// ─── Network pane ─────────────────────────────────────────────────────────────

// HDD-TODO #88 — extraAllowedHosts is a JSON array of bare hostnames the
// server accepts requests for, beyond whatever's already hardcoded/derived
// (src/middleware.ts's hostname allowlist — see project_csrf_tunnel_fix
// memory). The ticket's original wording allowed "host:port" too, but the
// backend's actual validation (src/pages/api/settings.ts, read directly —
// see isValidExtraHost) rejects any colon outside a bracketed IPv6 literal:
// the allowlist this feeds compares against a parsed URL's .hostname alone,
// which never includes a port, so a host:port entry could never match
// anything and would be silently useless. A bracketed IPv6 literal
// (e.g. "[::1]") is the one exception (HDD-TODO #111) — .hostname keeps the
// brackets for an IPv6 host, so that form is exactly what's ever compared
// against. Copy below matches that real behavior rather than the ticket's
// original wording. Validation (rejects blank/whitespace/protocol-bearing
// entries, dedupes) happens server-side in src/pages/api/settings.ts; this
// pane only does a "not blank" check before sending, and surfaces whatever
// 400 text the server sends back rather than re-deriving the same rules
// client-side.
function NetworkPane() {
  const [hosts, setHosts] = useState<string[]>([]);
  const [newHost, setNewHost] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [restartStatus, setRestartStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const fontSizePx = useFontSizePx();
  // #145 — see FireflyAccountSelect.tsx's #144 fix.
  const theme = useMemo(() => buildAmoledTheme(16, fontSizePx), [fontSizePx]);
  const [modal, modalContextHolder] = Modal.useModal();

  useEffect(() => {
    fetch('/api/settings')
      .then(r => r.json() as Promise<NetworkSettingsData>)
      .then(d => setHosts(d.extraAllowedHosts ?? []))
      .finally(() => setLoading(false));
  }, []);

  // Single shared persist path for both add and remove — the field is
  // saved in full each time (matches the "only send what changed" merge
  // pattern in api/settings.ts: this pane always sends extraAllowedHosts
  // since it's the one field it owns, everything else is omitted).
  async function persist(next: string[]) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ extraAllowedHosts: next }),
      });
      if (!res.ok) {
        setError(await res.text());
        return;
      }
      // Prefer whatever the server actually stored (post-dedup/validation)
      // over the locally-optimistic `next` — the POST response mirrors
      // GET's shape for every other field in this file's other panes, so
      // this stays consistent with that pattern rather than assuming the
      // round-trip is a no-op.
      const body = await res.json() as NetworkSettingsData;
      setHosts(body.extraAllowedHosts ?? next);
      setNewHost('');
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  function handleAdd() {
    const value = newHost.trim();
    // Only a "not blank" check here — dedup and every other rejection
    // (protocol-bearing entries, etc.) is the server's job per the
    // HDD-TODO #88 contract; a duplicate round-trips through persist()
    // and comes back deduped in the response like any other save.
    if (!value) return;
    void persist([...hosts, value]);
  }

  function handleRemove(host: string) {
    void persist(hosts.filter(h => h !== host));
  }

  // Real consequence (kills the live server process) — gated behind a
  // themed confirm per .claude/skills/antd-themed-confirm-dialog/SKILL.md,
  // not a plain click. A plain yes/no is enough here (unlike bank deletion's
  // type-to-confirm) since this doesn't destroy any data, just interrupts
  // availability for a few seconds.
  function handleRestart() {
    modal.confirm({
      title: 'Restart Ashkeeper?',
      content: 'The server process exits and respawns immediately — the app is briefly '
        + 'unreachable, and this page reloads by itself once it is back. Any unsaved changes '
        + 'in other open tabs are not affected by this restart itself, but act as if the app '
        + 'is offline for a few seconds.',
      okText: 'Restart',
      okButtonProps: { danger: true },
      onOk: async () => {
        setRestarting(true);
        setRestartStatus(null);
        try {
          const res = await fetch('/api/system/restart', { method: 'POST' });
          if (res.ok) {
            // Not awaited: the confirm dialog must close now; spinner stays on until the reload.
            void waitForNewProcess((await res.json()).boot);
            return;
          } else {
            setRestartStatus({ ok: false, msg: await res.text() });
          }
        } catch (err) {
          setRestartStatus({ ok: false, msg: String(err) });
        }
        setRestarting(false);
      },
    });
  }

  // Wait for a different boot id (the old process answers for ~300 ms after the 200), then reload (#255).
  async function waitForNewProcess(boot: string) {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1000));
      try {
        const p = await fetch('/api/system/restart', { signal: AbortSignal.timeout(2000) });
        if (p.ok && (await p.json()).boot !== boot) { location.reload(); return; }
      } catch { /* server is down — keep polling */ }
    }
    setRestartStatus({ ok: false, msg: "The server didn't come back within 60 s — check the service, then reload." });
    setRestarting(false);
  }

  return (
    <ConfigProvider theme={theme}>
      {modalContextHolder}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '24px', maxWidth: '480px' }}>
        <div>
          <label style={LABEL_STYLE}>Extra allowed hosts</label>
          <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '0 0 10px' }}>
            Additional hostnames this server accepts requests for — bare hostname only, no
            protocol, path, or port (e.g. "ashkeeper.example.com"): the allowlist this feeds
            compares against the request's hostname alone, so a port would never match anything.
            IPs work at once; a new domain name needs a restart below in dev mode only.
          </p>
          {loading ? (
            <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: 0 }}>Loading…</p>
          ) : (
            <>
              {hosts.length === 0 && (
                <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: '0 0 10px' }}>
                  No extra hosts configured.
                </p>
              )}
              {hosts.map(h => (
                <div key={h} style={{ display: 'flex', gap: '8px', marginBottom: '6px', alignItems: 'center' }}>
                  <span style={{ ...INPUT_STYLE, flex: 1, fontFamily: 'var(--font-mono)' }}>{h}</span>
                  <button
                    onClick={() => handleRemove(h)}
                    disabled={saving}
                    style={{
                      background: 'none', border: '1px solid var(--color-border)', borderRadius: '4px',
                      color: 'var(--color-muted)', cursor: saving ? 'not-allowed' : 'pointer',
                      padding: '6px 10px', fontSize: '0.8rem', opacity: saving ? 0.5 : 1,
                    }}
                  >
                    ×
                  </button>
                </div>
              ))}
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '10px', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  value={newHost}
                  placeholder="e.g. ashkeeper.example.com"
                  onInput={(e: Event) => setNewHost((e.target as HTMLInputElement).value)}
                  onKeyDown={(e: KeyboardEvent) => {
                    if (e.key === 'Enter') { e.preventDefault(); handleAdd(); }
                  }}
                  style={{ ...INPUT_STYLE, flex: 1, minWidth: '160px' }}
                />
                <button
                  onClick={handleAdd}
                  disabled={saving || !newHost.trim()}
                  style={{
                    background: 'none', border: '1px solid var(--color-border)', borderRadius: '4px',
                    color: 'var(--color-muted)',
                    cursor: (saving || !newHost.trim()) ? 'not-allowed' : 'pointer',
                    padding: '6px 12px', fontSize: '0.8rem',
                    opacity: (saving || !newHost.trim()) ? 0.5 : 1,
                    display: 'inline-flex', alignItems: 'center', gap: '4px',
                  }}
                >
                  <PlusOutlined /> Add
                </button>
              </div>
            </>
          )}
          {error && (
            <p style={{ color: '#c05040', fontSize: '0.75rem', margin: '8px 0 0' }}>{error}</p>
          )}
        </div>

        <hr style={{ border: 'none', borderTop: '1px solid var(--color-border)', margin: '4px 0' }} />

        <div>
          <label style={LABEL_STYLE}>Server</label>
          <button
            onClick={handleRestart}
            disabled={restarting}
            style={{
              // Outlined red, same tokens as this file's other destructive
              // actions (e.g. the per-type Delete button in MessageTypesPane)
              // rather than inventing a new solid-red combo — the actual
              // "this is dangerous" signal is the themed confirm dialog
              // (okButtonProps: { danger: true }), not the trigger button.
              padding: '8px 20px', border: `1px solid ${restarting ? 'var(--color-border)' : 'var(--color-danger)'}`, borderRadius: '4px',
              background: 'transparent',
              color: restarting ? 'var(--color-muted)' : '#c05040',
              cursor: !restarting ? 'pointer' : 'not-allowed',
              fontWeight: 500, fontSize: '0.875rem',
              opacity: restarting ? 0.6 : 1,
              display: 'inline-flex', alignItems: 'center', gap: '6px',
            }}
          >
            {restarting ? <LoadingOutlined /> : <ReloadOutlined />} {restarting ? 'Restarting…' : 'Restart Ashkeeper'}
          </button>
          <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '6px 0 0' }}>
            Restarts the server process (for config needing a fresh process). The app is briefly unreachable — the page reloads
            by itself once it is back.
          </p>
          {restartStatus && (
            <div style={{
              padding: '10px 14px', borderRadius: '6px', marginTop: '10px',
              background: restartStatus.ok ? '#1a2a1a' : '#2a1510',
              border: `1px solid ${restartStatus.ok ? 'var(--color-success)' : 'var(--color-danger)'}`,
              color: restartStatus.ok ? '#9fd08a' : '#c05040',
              fontSize: '0.8rem',
            }}>
              {restartStatus.msg}
            </div>
          )}
        </div>
      </div>
    </ConfigProvider>
  );
}

// ─── Root popup ───────────────────────────────────────────────────────────────

export function SettingsPopup({ onClose, prefill }: Props) {
  // HDD-TODO #155 — starts on the prefill's pane ('rules' since #278) directly
  // (not via a mount effect) when this popup is being freshly opened for a
  // prefill: the pane needs to already be part of the very first render
  // so it exists in the DOM by the time the outer Drawer/Modal's own
  // afterOpenChange (below) fires the focus-target .click() once the open
  // transition settles — an effect-driven pane switch after mount would
  // still work in practice (plenty of margin before a CSS transition ends)
  // but would flash the 'appearance' pane first for no reason.
  //
  // HDD-TODO #155, simplified — this used to also cover a "Settings already
  // open on a different pane, re-target on a second dispatch" branch (an
  // outerHandlesTokenRef one-time-per-mount ref + a matching effect on
  // the then Account overrides pane). QA confirmed live (Playwright, both viewports)
  // that branch is unreachable: this Drawer/Modal's own mask covers every
  // table row's swap icon underneath it, with no keyboard path around the
  // focus-trap either, so nothing can dispatch a second
  // ashkeeper:open-account-override while Settings is mounted.
  // SettingsButton.tsx only ever renders `{open && <SettingsPopup/>}`, so
  // every dispatch reaching this component is a fresh mount — the
  // initializer above is the only case that needs handling.
  //
  // The auto tag and auto approve prefills follow the same terms — same initializer
  // (not an effect), same reasoning, same unreachable already-open path. The
  // mapping itself lives in initialPaneForPrefill so it is unit-testable.
  const [activePane, setActivePane] = useState<Pane>(() => initialPaneForPrefill(prefill));
  const isMobile = useIsMobile();

  // HDD-TODO #49 — mounted only while open. The returned scope class is
  // applied to this Drawer's own body below so a swipe inside a *nested*
  // Drawer (e.g. TypeBuilder opened from Banks) doesn't also close this one.
  const swipeScopeClass = useSwipeToClose(isMobile, onClose);
  const fontSizePx = useFontSizePx();
  // #145 — see FireflyAccountSelect.tsx's #144 fix.
  const theme = useMemo(() => buildAmoledTheme(16, fontSizePx), [fontSizePx]);

  const paneContent = (
    <>
      {activePane === 'appearance' && <AppearancePane />}
      {activePane === 'firefly' && <FireflyPane />}
      {activePane === 'message-types' && <MessageTypesPane />}
      {activePane === 'rules' && <RulesPane prefill={prefill?.kind === 'firefly-token' ? null : prefill} />}
      {activePane === 'manual-templates' && <ManualTemplatesPane />}
      {activePane === 'currency-overrides' && <CurrencyOverridesPane />}
      {activePane === 'bulk-import' && <BulkImportPane />}
      {activePane === 'tasker' && <TaskerPane />}
      {activePane === 'network' && <NetworkPane />}
    </>
  );

  // Mobile: the 180px vertical sidebar next to a content pane doesn't work
  // in a narrow bottom sheet — a wide fixed nav column would eat most of a
  // 375px-wide sheet, leaving almost nothing for the pane itself. Replaced
  // with a horizontal, scrollable tab strip above the content, mobile-only;
  // desktop keeps the vertical sidebar unchanged.
  const body = isMobile ? (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{
        display: 'flex', gap: '6px', overflowX: 'auto', flexShrink: 0,
        paddingBottom: '12px', marginBottom: '12px', borderBottom: '1px solid var(--color-border)',
        WebkitOverflowScrolling: 'touch',
      }}>
        {PANES.map(p => (
          <button
            key={p.id}
            onClick={() => setActivePane(p.id)}
            style={{
              flexShrink: 0, padding: '8px 14px', border: 'none', borderRadius: '6px',
              whiteSpace: 'nowrap', cursor: 'pointer', fontSize: '0.8rem',
              transition: 'background 0.1s',
              background: activePane === p.id ? '#2a2520' : 'transparent',
              color: activePane === p.id ? 'var(--color-ember)' : 'var(--color-muted)',
              fontWeight: activePane === p.id ? 700 : 500,
            }}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div style={{ flex: 1, overflowY: 'auto', minHeight: 0, padding: '2px 12px 20px 2px' }}>
        {paneContent}
      </div>
    </div>
  ) : (
    <div style={{ display: 'flex', height: '560px' }}>
      {/* Sidebar */}
      <nav style={{
        width: '180px', flexShrink: 0, padding: '4px 8px 4px 0',
        borderRight: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: '2px',
        marginRight: '20px',
      }}>
        {PANES.map(p => (
          <button
            key={p.id}
            onClick={() => setActivePane(p.id)}
            onMouseEnter={(e: MouseEvent) => { (e.currentTarget as HTMLElement).style.background = '#2a2520'; }}
            onMouseLeave={(e: MouseEvent) => { (e.currentTarget as HTMLElement).style.background = activePane === p.id ? '#2a2520' : 'transparent'; }}
            style={{
              display: 'block', width: '100%', padding: '8px 12px',
              border: 'none', borderRadius: '6px', textAlign: 'left', cursor: 'pointer',
              fontSize: '0.875rem', transition: 'background 0.1s',
              background: activePane === p.id ? '#2a2520' : 'transparent',
              color: activePane === p.id ? 'var(--color-ember)' : 'var(--color-muted)',
              fontWeight: activePane === p.id ? 700 : 500,
            }}
          >
            {p.label}
          </button>
        ))}
      </nav>

      {/* Content — right/bottom padding here (not just the outer Modal's
          uniform 24px/20px container padding) so the native scrollbar has a
          gutter instead of sitting flush against the text, and the last row
          gets breathing room before the fixed-height (560px) clip instead of
          being cut off abruptly. */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '2px 20px 24px 2px' }}>
        {paneContent}
      </div>
    </div>
  );

  // Root-level ConfigProvider — this Modal/Drawer is often the very first
  // antd component mounted on the page (e.g. opening Settings straight to
  // the Appearance pane, which has no antd components of its own). Found
  // live: without this wrapper, antd's cssVar theme tokens fall back to
  // stock light-theme values (a white modal) until *some* themed
  // ConfigProvider elsewhere on the page (e.g. Message types' own) happens
  // to render first and sets the shared CSS custom properties — a real
  // ordering dependency, not a one-off glitch. Wrapping here makes the
  // dialog's own chrome correctly AMOLED-dark regardless of what else has
  // rendered yet.
  if (isMobile) {
    return (
      <ConfigProvider theme={theme}>
        <Drawer
          open
          rootClassName="ak-settings-root"
          onClose={onClose}
          // HDD-TODO #155 — fires once, when this Drawer's own open
          // transition finishes. This is the only trigger path — see the
          // activePane initializer's comment above for why a second,
          // already-open dispatch is unreachable.
          // HDD-TODO #182 — unlike ReviewTable's desktop-only
          // EDIT_FOCUS_TARGET_ID, a 'click' target reaching this branch
          // degrades to .focus() inside runPrefillFocus (isMobile=true
          // here): FireflyAccountSelect's mobile trigger opens its OWN
          // Drawer directly on click, which would stack a second
          // ant-drawer-open inside this one. See runPrefillFocus's own
          // comment for the full root cause.
          afterOpenChange={(isOpen: boolean) => { if (isOpen) runPrefillFocus(prefill, true); }}
          placement="bottom"
          title="Settings"
          size="90%"
          styles={{
            // colorBgElevated is intentionally translucent (rgba, 90% alpha) —
            // fine for a centered desktop Modal dimmed by its mask, but once
            // this sheet sits flush against page content the transparency
            // lets content behind it bleed through. Force opaque here — see
            // .claude/skills/antd-modal-mobile-bottom-sheet/SKILL.md.
            // (HDD-TODO #122 briefly overrode this to translucent on a
            // misread of the owner's ask, then reverted — solid was the correct
            // reading all along, matching every other Drawer in the app.)
            section: { borderRadius: '16px 16px 0 0', backgroundColor: 'var(--color-surface)' },
            body: { paddingBottom: 'calc(20px + env(safe-area-inset-bottom))' },
          }}
          classNames={{ body: swipeScopeClass }}
        >
          {body}
        </Drawer>
      </ConfigProvider>
    );
  }

  return (
    <ConfigProvider theme={theme}>
      <Modal
        open
        rootClassName="ak-settings-root"
        onCancel={onClose}
        // HDD-TODO #155 — see the Drawer branch's identical comment above.
        // HDD-TODO #182 — isMobile=false here: FireflyAccountSelect's
        // desktop trigger opens a Popover, not a Drawer, so a real .click()
        // stays safe and must keep opening the picker per #155.
        afterOpenChange={(isOpen: boolean) => { if (isOpen) runPrefillFocus(prefill, false); }}
        footer={null}
        title="Settings"
        width={860}
        // HDD-TODO #122 — the owner wants this dialog fully solid/opaque, not
        // translucent — colorBgElevated's default 90% alpha (antd-theme.ts,
        // shared app-wide by every Modal/Dropdown/Popover) still let a hint
        // of page content bleed through. Forced fully opaque here, scoped to
        // Settings only rather than touching the shared token.
        // NOTE: antd v6.5.0's Modal has no `content` semantic key (checked
        // node_modules/antd/es/modal/interface.d.ts's ModalSemanticType —
        // valid keys are root/header/body/footer/container/title/wrapper/
        // mask/close). `styles={{ content: {...} }}` is a silent no-op; the
        // actual painted panel is `.ant-modal-container`, which is what
        // reads --ant-modal-content-bg. Use `container`, not `content`.
        styles={{ container: { backgroundColor: '#1a1815' } }}
      >
        {body}
      </Modal>
    </ConfigProvider>
  );
}
