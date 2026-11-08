import { useCallback, useRef, useState } from 'preact/hooks';
import { Button, Checkbox, Drawer, Space } from 'antd';
import { CheckOutlined, ClearOutlined } from '@ant-design/icons';
import type { ColumnsType, ColumnType } from 'antd/es/table';
import type { FilterDropdownProps } from 'antd/es/table/interface';
import { useSwipeToClose } from './useSwipeToClose.js';
import { summarizeAmountRange, summarizeDateRange } from './TableFilters.jsx';

// HDD-TODO #143 — mobile filter UI for the four card-view tables
// (Review/History/Triage/Ignored). Below the 640px breakpoint the desktop
// <Table> isn't rendered at all, so antd's own per-column filter dropdowns
// have nowhere to live; MobileCardList used to show every row unfiltered
// with no way to narrow it down.
//
// Design (all three points confirmed with the owner on the ticket, don't
// re-litigate):
//   1. Every filterable column becomes a chip — not just the discrete-value
//      ones. Message Type/Status (plain `filters` columns) and From/To/
//      Amount/Date-Time (custom `filterDropdown` columns) are all chips.
//   2. Tapping a chip opens a bottom-sheet Drawer holding that filter's
//      control, per .claude/skills/antd-modal-mobile-bottom-sheet.
//   3. Same treatment on all four tables.
//
// Single-source-of-truth rules this component follows deliberately:
//   - The filter *control* for From/To/Amount/Date is the table column's own
//     `filterDropdown` render prop, invoked directly. None of the three
//     components in TableFilters.tsx reads prefixCls/filters/close/visible,
//     so stubbing those four and wiring the four that matter
//     (selectedKeys/setSelectedKeys/confirm/clearFilters) to this
//     component's state is enough to reuse them verbatim. No duplicate
//     sheet-only copies of those controls exist.
//   - The *matching* logic is the column's own `onFilter` predicate, looked
//     up off the live `columns` array by key. Nothing here re-implements
//     "does this row match" for any filter.
//   - The option list for a checkbox-list filter is the column's own
//     `filters` array (already derived per-table from the loaded rows).
// The consequence is that a per-table filter definition is just a key and a
// label — everything else is read from the column that key names.

export type MobileFilterKind = 'list' | 'text' | 'amount' | 'date';

export interface MobileFilterDef {
  /** Must match the column's `key` in that table's own `columns` array. */
  key: string;
  /** Chip label. Usually the column title, but kept explicit — a column
   *  title can be a JSX node, and a chip needs a short plain string. */
  label: string;
  /** Defaults to 'list' (a plain antd `filters` column). The other three
   *  name which encoded-key format the column's `filterDropdown` produces,
   *  which is only used to summarize the active selection on the chip. */
  kind?: MobileFilterKind;
}

interface Active<T> {
  def: MobileFilterDef;
  column: ColumnType<T>;
  keys: string[];
}

// Multi-select is preserved for list filters (antd's `filterMultiple`
// defaults to true, and the desktop columns don't override it), so a row
// passes a single filter when it matches ANY of that filter's selected
// keys, and passes overall when it satisfies EVERY active filter — exactly
// what antd's own Table does internally.
function rowMatches<T>(active: Active<T>[], row: T): boolean {
  return active.every(({ column, keys }) => {
    if (keys.length === 0) return true;
    const onFilter = column.onFilter;
    if (!onFilter) return true;
    return keys.some((key) => onFilter(key, row));
  });
}

function chipLabel<T>({ def, column, keys }: Active<T>): string {
  if (keys.length === 0) return def.label;
  switch (def.kind) {
    case 'text':
      return `${def.label}: ${keys[0]}`;
    case 'amount':
      return `${def.label}: ${summarizeAmountRange(keys[0])}`;
    case 'date':
      return `${def.label}: ${summarizeDateRange(keys[0])}`;
    default: {
      if (keys.length > 1) return `${def.label} (${keys.length})`;
      const option = column.filters?.find((f) => String(f.value) === keys[0]);
      return `${def.label}: ${option ? String(option.text) : keys[0]}`;
    }
  }
}

// The sheet body for a plain `filters` column (Message Type, Status) — the
// one filter shape with no existing shared control to reuse, since those
// columns rely on antd's built-in dropdown rather than a `filterDropdown`.
// Apply/Reset deliberately mirror the shape (icons, order, sizes) the three
// TableFilters.tsx controls already use, so all six sheets read the same.
function CheckboxListSheet({
  options, selectedKeys, setSelectedKeys, confirm, clearFilters,
}: {
  options: { text: string; value: string }[];
  selectedKeys: string[];
  setSelectedKeys: (keys: string[]) => void;
  confirm: () => void;
  clearFilters: () => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {options.map((option) => (
          <Checkbox
            key={option.value}
            checked={selectedKeys.includes(option.value)}
            onChange={(e: { target: { checked: boolean } }) => {
              setSelectedKeys(e.target.checked
                ? [...selectedKeys, option.value]
                : selectedKeys.filter((k) => k !== option.value));
            }}
          >
            {/* dir="auto" — a message-type name is user-authored and can be
                Arabic (PRD §12). */}
            <span dir="auto">{option.text}</span>
          </Checkbox>
        ))}
        {options.length === 0 && (
          <span style={{ color: 'var(--color-muted)' }}>No values to filter by yet.</span>
        )}
      </div>
      <Space>
        <Button type="primary" icon={<CheckOutlined />} size="small" style={{ width: 90 }} onClick={() => confirm()}>
          Apply
        </Button>
        <Button icon={<ClearOutlined />} size="small" style={{ width: 90 }} onClick={() => { clearFilters(); confirm(); }}>
          Reset
        </Button>
      </Space>
    </div>
  );
}

interface Result<T> {
  /** Chip row — render between the page header and <MobileCardList>. Null
   *  when `enabled` is false, so the desktop path renders nothing. */
  chips: preact.ComponentChildren;
  /** Pass to <MobileCardList rows={...}>. Identical to the input `rows`
   *  when `enabled` is false or no filter is active — the desktop <Table>
   *  keeps getting the raw array and stays uncontrolled. */
  filteredRows: T[];
}

export function useMobileFilterChips<T>(
  rows: T[],
  columns: ColumnsType<T>,
  defs: MobileFilterDef[],
  enabled: boolean,
): Result<T> {
  const [applied, setApplied] = useState<Record<string, string[]>>({});
  const [openKey, setOpenKey] = useState<string | null>(null);
  // Draft (in-sheet, uncommitted) selection. Mirrored into a ref because
  // the reused controls' Reset button calls `clearFilters()` then
  // `confirm()` synchronously in the same handler — reading committed
  // state inside confirm() would commit the pre-reset value.
  const draftRef = useRef<string[]>([]);
  const [draft, setDraftState] = useState<string[]>([]);
  const closeSheet = useCallback(() => setOpenKey(null), []);
  const swipeScopeClass = useSwipeToClose(enabled && openKey !== null, closeSheet);

  const setDraft = useCallback((keys: string[]) => {
    draftRef.current = keys;
    setDraftState(keys);
  }, []);

  const flatColumns = columns.filter((c): c is ColumnType<T> => !('children' in c));
  // A def whose column isn't currently rendered is skipped rather than
  // shown as an inert chip — Review/History drop their From/To columns
  // entirely when no loaded row has that side populated (see showFrom/
  // showTo in those files), and a chip for a column that isn't there could
  // filter rows against a predicate the user can't see the effect of.
  const active: Active<T>[] = defs.flatMap((def) => {
    const column = flatColumns.find((c) => c.key === def.key);
    if (!column) return [];
    return [{ def, column, keys: applied[def.key] ?? [] }];
  });

  const filteredRows = enabled && active.some((a) => a.keys.length > 0)
    ? rows.filter((row) => rowMatches(active, row))
    : rows;

  if (!enabled) return { chips: null, filteredRows };

  const openDef = active.find((a) => a.def.key === openKey);

  function confirm() {
    if (openKey) {
      const keys = draftRef.current;
      setApplied((prev) => ({ ...prev, [openKey]: keys }));
    }
    setOpenKey(null);
  }

  function openSheet(a: Active<T>) {
    setDraft(a.keys);
    setOpenKey(a.def.key);
  }

  let sheetBody: preact.ComponentChildren = null;
  if (openDef) {
    if ((openDef.def.kind ?? 'list') === 'list') {
      sheetBody = (
        <CheckboxListSheet
          options={(openDef.column.filters ?? []).map((f) => ({ text: String(f.text), value: String(f.value) }))}
          selectedKeys={draft}
          setSelectedKeys={setDraft}
          confirm={confirm}
          clearFilters={() => setDraft([])}
        />
      );
    } else if (typeof openDef.column.filterDropdown === 'function') {
      // The column's own render prop, invoked with a full FilterDropdownProps
      // object: the four members the shared controls actually read are wired
      // to this component's state, the four they never read are stubbed.
      // `sheet: true` is an extra member the controls accept (see
      // TableFilters.tsx) and rides through the column callback's own
      // `{...props}` spread — it drops the popup chrome the Drawer already
      // provides.
      const dropdownProps: FilterDropdownProps & { sheet: true } = {
        prefixCls: '',
        setSelectedKeys: (keys) => setDraft(keys.map(String)),
        selectedKeys: draft,
        confirm: () => confirm(),
        clearFilters: () => setDraft([]),
        filters: [],
        close: () => {},
        visible: true,
        sheet: true,
      };
      sheetBody = openDef.column.filterDropdown(dropdownProps) as preact.ComponentChildren;
    }
  }

  const chips = (
    <>
      {/* Horizontally scrollable within itself — six chips don't fit a 390px
          viewport, and the page itself must not grow (same page-level
          overflow rule the tables' scroll={{x:'max-content'}} enforces). */}
      <div
        style={{
          display: 'flex', gap: '8px', overflowX: 'auto', flexWrap: 'nowrap',
          marginBottom: '20px', paddingBottom: '12px',
        }}
      >
        {active.map((a) => (
          <Button
            key={a.def.key}
            size="small"
            shape="round"
            // Active state uses antd's own primary treatment rather than a
            // hand-rolled highlight, so it picks up colorPrimary (#c06d14)
            // and all seven FAHEDPI states from antd-theme.ts centrally.
            type={a.keys.length > 0 ? 'primary' : 'default'}
            style={{
              flexShrink: 0, maxWidth: '200px', overflow: 'hidden',
              textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}
            onClick={() => openSheet(a)}
          >
            {chipLabel(a)}
          </Button>
        ))}
      </div>
      <Drawer
        open={openKey !== null}
        onClose={closeSheet}
        placement="bottom"
        title={openDef ? `Filter by ${openDef.def.label}` : ''}
        size="60%"
        // destroyOnHidden — the Amount/Date controls seed their own internal
        // state from `selectedKeys` at mount, so they must remount when a
        // different chip's sheet opens; keeping them mounted would show the
        // previous filter's values.
        destroyOnHidden
        styles={{
          // Ghosting fix — colorBgElevated is translucent by design (see
          // .claude/skills/antd-modal-mobile-bottom-sheet/SKILL.md); a sheet
          // flush against page content needs an opaque background. `section`,
          // not `content` — antd 6.5's runtime deprecates the latter.
          section: { borderRadius: '16px 16px 0 0', backgroundColor: 'var(--color-surface)' },
          body: { paddingBottom: 'calc(20px + env(safe-area-inset-bottom))' },
        }}
        // Required — the hook's own per-instance scope class. Omitting it
        // silently disables this Drawer's swipe-to-close, and (with the
        // tables' edit Drawers also mountable) would risk one swipe closing
        // the wrong sheet.
        classNames={{ body: swipeScopeClass }}
      >
        {sheetBody}
      </Drawer>
    </>
  );

  return { chips, filteredRows };
}
