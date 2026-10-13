import { useState } from 'preact/hooks';
import { Tooltip, Popover, Input, Button } from 'antd';
import { LoadingOutlined, FileDoneOutlined, SwapOutlined } from '@ant-design/icons';
import { notify } from './notify.js';
import { normalizeExtractedCurrency } from '../lib/firefly.js';

// Amount cells (Review/History) show the RESOLVED ISO currency code next
// to the figure (e.g. "JOD"), not the raw extracted text (e.g. "دينار
// أردني") — same normalization the backend already applies when deciding
// whether a row is foreign (actions.ts's assertBaseAmountResolved,
// ReviewTable.tsx's own isForeignCurrency). One owner for this specific
// "what code do we show" decision, shared by both tables rather than
// reimplemented per file.
export function resolvedCurrencyText(raw: string | null, currencyOverrides: Record<string, string>): string | null {
  if (!raw) return null;
  return normalizeExtractedCurrency(raw, currencyOverrides) ?? raw;
}

// Currency-overrides inline mapper — pure predicate for "does this raw
// currency text need the override affordance", i.e. normalizeExtractedCurrency
// can't resolve it to an ISO code either directly (3-letter passthrough) or
// via the existing overrides registry. Exported separately from the
// component so it's unit-testable without rendering antd.
export function needsCurrencyOverride(raw: string | null, currencyOverrides: Record<string, string>): boolean {
  if (!raw) return false;
  return normalizeExtractedCurrency(raw, currencyOverrides) === null;
}

const ISO_CODE_RE = /^[A-Za-z]{3}$/;

interface CurrencyLabelProps {
  raw: string | null;
  currencyOverrides: Record<string, string>;
  // When provided, an unresolved row (needsCurrencyOverride === true) shows
  // a hover-reveal override icon (mirrors AccountCell's From/To override
  // icon) that opens an in-cell Popover — same self-contained
  // Popover-with-Input-and-Save pattern as ReviewTable's base-amount
  // manual-override cell, not a global event/modal. POSTs directly to
  // /api/currency-overrides and, on success, calls this setter so every
  // row sharing the same raw text re-resolves immediately (React/Preact
  // state update, no page reload) — pass the table's own currencyOverrides
  // useState setter directly, same shape as its Dispatch<SetStateAction>.
  onOverrideMapped?: (updater: (prev: Record<string, string>) => Record<string, string>) => void;
  // When set, renders ONLY the hover-reveal override icon+Popover (no
  // resolved/raw text) -- for a caller whose primary displayed currency
  // text isn't the raw extracted one (e.g. Review/HistoryTable's
  // foreign-with-computedBaseAmount Amount branch, which shows
  // preferredCurrency next to the converted figure and hosts this as a
  // sibling of a separate FX "Original:" tooltip rather than folding it
  // into that tooltip's content). Still wrapped in its own .ak-currency-cell
  // span so the existing hover-reveal CSS targets it the same way -- see
  // global.css's ".ak-currency-cell .ak-currency-cell-override-btn" rule.
  iconOnly?: boolean;
}

// Wraps the resolved code in a Tooltip showing the original raw text, but
// ONLY when an override actually fired (resolved !== raw) — a row already
// in plain ISO form (or with no matching override) renders bare text, no
// tooltip chrome for a value that's identical to what it resolved from.
// dir="auto" on the raw text per the project's bidi rule (never force
// rtl/ltr on SMS-derived free text). Plain antd Tooltip (hover-only, not
// tap-triggered) mirrors the existing Date/Time full-date and Amount's own
// FX "Original:" tooltips in these same tables — same reachability
// characteristics as established precedent, not a new gap.
export function CurrencyLabel({ raw, currencyOverrides, onOverrideMapped, iconOnly }: CurrencyLabelProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  if (!raw) return null;
  const resolved = resolvedCurrencyText(raw, currencyOverrides);
  const showOverrideIcon = !!onOverrideMapped && needsCurrencyOverride(raw, currencyOverrides);
  const valid = ISO_CODE_RE.test(draft.trim());

  async function save() {
    if (!valid || !onOverrideMapped) return;
    const isoCode = draft.trim().toUpperCase();
    setSaving(true);
    try {
      const res = await fetch('/api/currency-overrides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawText: raw, isoCode }),
      });
      if (res.status === 201) {
        const row: { rawText: string; isoCode: string } = await res.json();
        onOverrideMapped((prev) => ({ ...prev, [row.rawText]: row.isoCode }));
        notify.success(`Mapped ${raw} → ${row.isoCode}`);
        setOpen(false);
        setDraft('');
        return;
      }
      const text = await res.text();
      if (res.status === 409) {
        // Shouldn't normally happen — the icon only shows for currencies
        // that don't already resolve — but if another tab/row raced this
        // one, re-fetch the full registry so this row resolves anyway
        // rather than leaving it stuck showing the icon.
        notify.info(text || `${raw} is already mapped.`);
        const listRes = await fetch('/api/currency-overrides');
        if (listRes.ok) {
          const rows: { rawText: string; isoCode: string }[] = await listRes.json();
          const map: Record<string, string> = {};
          for (const r of rows) map[r.rawText] = r.isoCode;
          onOverrideMapped(() => map);
        }
        setOpen(false);
        setDraft('');
        return;
      }
      notify.error(`Save failed: ${text}`);
    } catch {
      notify.error('Save failed: network error');
    } finally {
      setSaving(false);
    }
  }

  const overrideIcon = showOverrideIcon ? (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={(next: boolean) => { setOpen(next); if (!next) setDraft(''); }}
      title="Map currency to ISO"
      content={
        <span style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxWidth: 220 }}>
          <span dir="auto" style={{ color: 'var(--color-muted)', fontSize: '0.85rem' }}>{raw}</span>
          <span style={{ display: 'flex', gap: '6px' }}>
            <Input
              size="small"
              maxLength={3}
              placeholder="ISO code"
              style={{ width: 90, fontFamily: 'var(--font-mono)', textTransform: 'uppercase' }}
              value={draft}
              onChange={(e: { target: { value: string } }) => setDraft(e.target.value)}
              onPressEnter={() => void save()}
            />
            <Button
              size="small"
              icon={saving ? <LoadingOutlined /> : <FileDoneOutlined />}
              disabled={!valid || saving}
              onClick={() => void save()}
            >
              Save
            </Button>
          </span>
        </span>
      }
    >
      <button
        type="button"
        className="ak-currency-cell-override-btn"
        onClick={(e: MouseEvent) => e.stopPropagation()}
        title="Map this currency to an ISO code"
        aria-label="Map this currency to an ISO code"
      >
        <SwapOutlined />
      </button>
    </Popover>
  ) : null;

  if (iconOnly) {
    if (!overrideIcon) return null;
    return (
      <span className="ak-currency-cell" style={{ display: 'inline-flex', alignItems: 'center' }}>
        {overrideIcon}
      </span>
    );
  }

  const text = resolved === raw
    ? <span dir="auto">{resolved}</span>
    : (
      <Tooltip title={<span dir="auto">{raw}</span>}>
        <span style={{ cursor: 'default' }}>{resolved}</span>
      </Tooltip>
    );

  if (!overrideIcon) return text;

  return (
    <span className="ak-currency-cell" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
      {text}
      {overrideIcon}
    </span>
  );
}
