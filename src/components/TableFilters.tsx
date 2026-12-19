import { useState } from 'preact/hooks';
import { Button, Checkbox, Input, InputNumber, DatePicker, Space } from 'antd';
import { SearchOutlined, CalendarOutlined, CheckOutlined, ClearOutlined } from '@ant-design/icons';
import type { FilterDropdownProps } from 'antd/es/table/interface';
import dayjs, { type Dayjs } from 'dayjs';

// HDD-TODO #4/#5/#6 — three small reusable antd Table filterDropdown
// implementations (account-name search, numeric amount range, date range),
// shared by Review/History (From/To/Amount) and Review/History/Triage/
// Ignored (Date/Time). Each follows antd's own documented custom-filter
// pattern (https://ant.design/components/table — "Custom Filter Panel"):
// a small control + Search/Apply + Reset in a padded box, driven entirely
// through `selectedKeys`/`setSelectedKeys`/`confirm`/`clearFilters` — no
// extra component-level state needed in the calling table, matching how
// the existing Message Type/Status `filters` columns already work.
//
// Mobile note (HDD-TODO #143): these no longer render only on desktop.
// MobileFilterChips.tsx reuses these exact three components inside its
// bottom-sheet Drawer (stubbing the FilterDropdownProps members none of
// them reads — prefixCls/filters/close/visible — and wiring the four they
// do read to its own mobile filter state), so there is still exactly one
// implementation of each filter control in the app. The only mobile-
// specific addition is the optional `sheet` prop below: it drops the
// popup chrome (which a Drawer already provides) and lets the controls
// fill the sheet's width. Desktop behavior is unchanged when it's unset,
// which is how every `<Table>` column passes these (`{...props}` only).

const ACTIVE_COLOR = 'var(--color-ember)'; // matches colorPrimary in antd-theme.ts

// HDD-TODO #68 — a custom `filterDropdown` render prop (all three below) is
// rendered raw inside antd's Dropdown popup with no Menu wrapper, so it
// never picks up the panel background antd normally supplies via Menu's own
// component tokens — the popup showed page content bleeding straight
// through. Same ghosting root cause as the Modal/Drawer bottom-sheet
// pattern (colorBgElevated is intentionally translucent app-wide — see
// antd-modal-mobile-bottom-sheet skill), fixed the same way: an explicit
// opaque background on the actual content container. Scoped to only these
// three filter dropdowns per the ticket — no other popover in the app has
// this problem, since Modal/Drawer/Popover/Popconfirm all render through
// antd's own panel component, which already sets its own background.
const FILTER_DROPDOWN_STYLE = {
  backgroundColor: 'var(--color-surface)',
  border: '1px solid var(--color-border)',
  borderRadius: '8px',
  boxShadow: '0 4px 20px rgba(0,0,0,0.6)',
};

// HDD-TODO #143 — inside a bottom-sheet Drawer the panel chrome above is
// redundant (the Drawer is already an opaque bordered surface), so the
// `sheet` variant drops it and unsets the fixed popup padding.
function containerStyle(sheet?: boolean) {
  return sheet ? { padding: 0 } : { padding: 8, ...FILTER_DROPDOWN_STYLE };
}

// --- Text search (From/To account name) ---------------------------------

interface SearchFilterDropdownProps extends FilterDropdownProps {
  placeholder: string;
  sheet?: boolean;
}

export function SearchFilterDropdown({
  setSelectedKeys, selectedKeys, confirm, clearFilters, placeholder, sheet,
}: SearchFilterDropdownProps) {
  return (
    <div style={containerStyle(sheet)} onKeyDown={(e: KeyboardEvent) => e.stopPropagation()}>
      <Input
        placeholder={placeholder}
        value={selectedKeys[0] as string}
        onChange={(e: { target: { value: string } }) =>
          setSelectedKeys(e.target.value ? [e.target.value] : [])}
        onPressEnter={() => confirm()}
        style={{ marginBottom: 8, display: 'block', width: sheet ? '100%' : 200 }}
      />
      <Space>
        <Button type="primary" icon={<SearchOutlined />} size="small" onClick={() => confirm()} style={{ width: 90 }}>
          Search
        </Button>
        <Button icon={<ClearOutlined />} size="small" onClick={() => { clearFilters?.(); confirm(); }} style={{ width: 90 }}>
          Reset
        </Button>
      </Space>
    </div>
  );
}

export function searchFilterIcon(filtered: boolean) {
  return <SearchOutlined style={{ color: filtered ? ACTIVE_COLOR : undefined }} />;
}

// Case-insensitive substring match against a value pulled from the record
// by the caller — From/To's actual displayed value is a small precedence
// chain (resolvedFrom, or resolvedTo/extractedToAccount), so the match
// target has to be computed the same way the cell renders it, not read off
// a single raw field.
export function textOnFilter<T>(getValue: (record: T) => string | null) {
  return (value: unknown, record: T): boolean => {
    const v = getValue(record);
    if (!v) return false;
    return v.toLowerCase().includes(String(value).toLowerCase());
  };
}

// --- Numeric range (Amount) — plus Category/Tags (HDD-TODO #168 follow-up) --
//
// Category/Tags have no column of their own (they render as glyph badges
// inside the Amount cell — CategoryTagBadges.tsx), so per the owner's own
// call, their filter lives in Amount's existing filter icon rather than a
// second one. One encoded-key format, one onFilter, all three dimensions
// combined with AND (an amount range AND a category AND a tag, all
// optional) — categories/tags are themselves OR'd within their own
// checklist (matching every other checklist filter in this app, e.g.
// Message Type/Status: checking two categories broadens to "either", it
// doesn't narrow to "both", since a row only ever has one category anyway).

interface AmountCategoryTagFilter {
  min: number | null;
  max: number | null;
  categories: string[];
  tags: string[];
}

// JSON, not the old pipe-delimited format — category/tag names are free
// text (Firefly auto-creates whatever a user types), so a fixed delimiter
// risks colliding with a real value. Selection state is never persisted
// past this session (antd's own in-memory FilterValue), so there's no
// back-compat format to preserve across the encoding change.
function encodeAmountFilter(f: AmountCategoryTagFilter): string {
  return JSON.stringify(f);
}

function decodeAmountFilter(key: string): AmountCategoryTagFilter {
  try {
    const parsed = JSON.parse(key) as Partial<AmountCategoryTagFilter>;
    return {
      min: typeof parsed.min === 'number' ? parsed.min : null,
      max: typeof parsed.max === 'number' ? parsed.max : null,
      categories: Array.isArray(parsed.categories) ? parsed.categories : [],
      tags: Array.isArray(parsed.tags) ? parsed.tags : [],
    };
  } catch {
    return { min: null, max: null, categories: [], tags: [] };
  }
}

export function AmountRangeFilterDropdown({
  setSelectedKeys, selectedKeys, confirm, clearFilters, sheet, categoryOptions, tagOptions,
}: FilterDropdownProps & { sheet?: boolean; categoryOptions?: string[]; tagOptions?: string[] }) {
  const initial = typeof selectedKeys[0] === 'string' ? decodeAmountFilter(selectedKeys[0]) : { min: null, max: null, categories: [], tags: [] };
  const [min, setMin] = useState<number | null>(initial.min);
  const [max, setMax] = useState<number | null>(initial.max);
  const [categories, setCategories] = useState<string[]>(initial.categories);
  const [tags, setTags] = useState<string[]>(initial.tags);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: sheet ? '100%' : 220, ...containerStyle(sheet) }} onKeyDown={(e: KeyboardEvent) => e.stopPropagation()}>
      {/* Plain flex row rather than <Space> so the two inputs can share the
          available width (`flex: 1`) — in the popup that resolves to the
          same ~90px each the fixed widths used to give, and in the sheet
          variant they grow to fill it. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <InputNumber placeholder="Min" value={min} onChange={(v: number | null) => setMin(v)} style={{ flex: 1, minWidth: 0 }} />
        <span style={{ color: 'var(--color-muted)' }}>–</span>
        <InputNumber placeholder="Max" value={max} onChange={(v: number | null) => setMax(v)} style={{ flex: 1, minWidth: 0 }} />
      </div>
      {!!categoryOptions?.length && (
        <div>
          <div style={{ fontSize: '0.75rem', color: 'var(--color-muted)', marginBottom: 4 }}>Category</div>
          <Checkbox.Group
            value={categories}
            onChange={(v: string[]) => setCategories(v)}
            options={categoryOptions.map((c) => ({ label: c, value: c }))}
            style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 140, overflowY: 'auto' }}
          />
        </div>
      )}
      {!!tagOptions?.length && (
        <div>
          <div style={{ fontSize: '0.75rem', color: 'var(--color-muted)', marginBottom: 4 }}>Tags</div>
          <Checkbox.Group
            value={tags}
            onChange={(v: string[]) => setTags(v)}
            options={tagOptions.map((t) => ({ label: t, value: t }))}
            style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 140, overflowY: 'auto' }}
          />
        </div>
      )}
      <Space>
        <Button
          type="primary"
          icon={<CheckOutlined />}
          size="small"
          style={{ width: 90 }}
          onClick={() => {
            const hasFilter = min !== null || max !== null || categories.length > 0 || tags.length > 0;
            setSelectedKeys(hasFilter ? [encodeAmountFilter({ min, max, categories, tags })] : []);
            confirm();
          }}
        >
          Apply
        </Button>
        <Button
          icon={<ClearOutlined />}
          size="small"
          style={{ width: 90 }}
          onClick={() => { setMin(null); setMax(null); setCategories([]); setTags([]); clearFilters?.(); confirm(); }}
        >
          Reset
        </Button>
      </Space>
    </div>
  );
}

// Amount comparisons deliberately ignore currency/base-amount conversion —
// this filters the raw extractedAmount magnitude shown in the cell (the
// primary figure a user scans), same simplification the column's own
// sorter already makes (see ReviewTable/HistoryTable's amount sorter).
// getCategory/getTags mirror CategoryTagBadges.tsx's own reading of these
// fields (tags stored as JSON text, parsed at point of use).
export function amountOnFilter<T>(
  getRawAmount: (record: T) => string | null,
  getCategory: (record: T) => string | null,
  getTags: (record: T) => string[],
) {
  return (value: unknown, record: T): boolean => {
    const { min, max, categories, tags } = decodeAmountFilter(String(value));
    const raw = getRawAmount(record);
    if (min !== null || max !== null) {
      if (!raw) return false;
      const n = parseFloat(raw);
      if (Number.isNaN(n)) return false;
      if (min !== null && n < min) return false;
      if (max !== null && n > max) return false;
    }
    if (categories.length > 0) {
      const category = getCategory(record);
      if (!category || !categories.includes(category)) return false;
    }
    if (tags.length > 0) {
      const recordTags = getTags(record);
      if (!tags.some((t) => recordTags.includes(t))) return false;
    }
    return true;
  };
}

// HDD-TODO #143 — the mobile filter chip shows what's currently selected in
// its own label. Decoding lives here, next to encodeAmountFilter, so the
// encoded-key format stays owned by one file.
export function summarizeAmountRange(key: string): string {
  const { min, max, categories, tags } = decodeAmountFilter(key);
  const parts: string[] = [];
  if (min !== null && max !== null) parts.push(`${min}–${max}`);
  else if (min !== null) parts.push(`≥ ${min}`);
  else if (max !== null) parts.push(`≤ ${max}`);
  if (categories.length > 0) parts.push(`${categories.length} categor${categories.length === 1 ? 'y' : 'ies'}`);
  if (tags.length > 0) parts.push(`${tags.length} tag${tags.length === 1 ? '' : 's'}`);
  return parts.join(', ');
}

// --- Date range (Date / Time) ---------------------------------------------

const { RangePicker } = DatePicker;

function encodeDateRange(start: Dayjs, end: Dayjs): string {
  return `${start.startOf('day').toISOString()}|${end.endOf('day').toISOString()}`;
}

export function DateRangeFilterDropdown({
  setSelectedKeys, selectedKeys, confirm, clearFilters, sheet,
}: FilterDropdownProps & { sheet?: boolean }) {
  const raw = typeof selectedKeys[0] === 'string' ? selectedKeys[0] : null;
  const initial: [Dayjs, Dayjs] | null = raw
    ? (() => {
      const [s, e] = raw.split('|');
      return [dayjs(s), dayjs(e)];
    })()
    : null;
  const [range, setRange] = useState<[Dayjs, Dayjs] | null>(initial);
  const buttons = (
    <Space>
      <Button
        type="primary"
        icon={<CheckOutlined />}
        size="small"
        style={{ width: 90 }}
        onClick={() => {
          setSelectedKeys(range ? [encodeDateRange(range[0], range[1])] : []);
          confirm();
        }}
      >
        Apply
      </Button>
      <Button
        icon={<ClearOutlined />}
        size="small"
        style={{ width: 90 }}
        onClick={() => { setRange(null); clearFilters?.(); confirm(); }}
      >
        Reset
      </Button>
    </Space>
  );
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, ...containerStyle(sheet) }} onKeyDown={(e: KeyboardEvent) => e.stopPropagation()}>
      <RangePicker
        style={sheet ? { width: '100%' } : undefined}
        // #276 option B — on the phone sheet the calendar opens above the field, so Apply/Reset
        // stay in their usual place under it, uncovered; it may cover the sheet's title and ×.
        placement={sheet ? 'topLeft' : undefined}
        // #276 — the phone sheet shows one month (global.css .ak-range-one-month).
        classNames={sheet ? { popup: { root: 'ak-range-one-month' } } : undefined}
        value={range}
        onChange={(dates: [Dayjs | null, Dayjs | null] | null) => {
          setRange(dates && dates[0] && dates[1] ? [dates[0], dates[1]] : null);
        }}
      />
      {buttons}
    </div>
  );
}

// HDD-TODO #143 — chip-label counterpart to encodeDateRange, same reasoning
// as summarizeAmountRange above.
export function summarizeDateRange(key: string): string {
  const [startIso, endIso] = key.split('|');
  return `${dayjs(startIso).format('D MMM')} – ${dayjs(endIso).format('D MMM')}`;
}

export function dateRangeFilterIcon(filtered: boolean) {
  return <CalendarOutlined style={{ color: filtered ? ACTIVE_COLOR : undefined }} />;
}

// Whole-day inclusive range, compared in the browser's local timezone —
// matches formatFriendlyDateTime/formatFullDateTime (format-date.ts), which
// both render smsTs via `new Date(iso)` + local getHours/getDate, so a
// day the user sees a row's date/time land on is the same day this filter
// includes it under.
export function dateRangeOnFilter<T>(getIso: (record: T) => string) {
  return (value: unknown, record: T): boolean => {
    const [startIso, endIso] = String(value).split('|');
    const t = new Date(getIso(record)).getTime();
    return t >= new Date(startIso).getTime() && t <= new Date(endIso).getTime();
  };
}
