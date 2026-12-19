import { useState, useEffect, useMemo } from 'preact/hooks';
import { ConfigProvider, Table, Button, Input, AutoComplete, Modal, Segmented, Select, Checkbox, DatePicker } from 'antd';
import { EditOutlined, DeleteOutlined, CopyOutlined, PlusOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs, { type Dayjs } from 'dayjs';
import { buildAmoledTheme, onRowElevation } from './antd-theme.js';
import { useRowSpacingPx } from './useRowSpacing.js';
import { useFontSizePx } from './useFontSize.js';
import { useRemoveSkeleton } from './useRemoveSkeleton.js';
import { useBalanceObfuscation } from './useBalanceObfuscation.js';
import { useIsMobile } from './useIsMobile.js';
import { maskAmount } from '../lib/obfuscate.js';
import { notify } from './notify.js';
import { copyToClipboard } from '../lib/clipboard.js';
import type { ReportFilter, ReportResult, SettlementResult, TotalsResult, Item } from '../lib/reports.js';

// #273 — Reports: the list (/reports) and one report (/reports/{id}).
// Data: /api/reports (DB) and /api/reports/{id}/run (Firefly GET or Ashkeeper rows).

type Kind = 'settlement' | 'totals';
type Source = 'firefly' | 'ashkeeper';
type Range = 'this_month' | 'last_month' | 'this_year' | 'last_year';
type GroupBy = 'none' | 'category' | 'month';
interface Report {
  id: number; name: string; kind: Kind; source: Source;
  owedFilter: ReportFilter | null; paysFilter: ReportFilter | null; filter: ReportFilter | null;
  defaultRange: Range; groupBy: GroupBy; includeWaiting: boolean;
}
type Draft = Omit<Report, 'id'>;

const EMPTY_FILTER: ReportFilter = { type: null, tag: null, category: null, from: null, to: null };
const NEW_REPORT: Draft = {
  name: '', kind: 'settlement', source: 'firefly', owedFilter: { ...EMPTY_FILTER, type: 'withdrawal' },
  paysFilter: { ...EMPTY_FILTER, type: 'deposit' }, filter: { ...EMPTY_FILTER }, defaultRange: 'this_month', groupBy: 'none', includeWaiting: false,
};
const KIND_LABEL: Record<Kind, string> = { settlement: 'Settlement', totals: 'Totals' };
const SOURCE_OPTIONS = [{ label: 'Firefly', value: 'firefly' }, { label: 'Ashkeeper', value: 'ashkeeper' }];
const GROUP_OPTIONS = [{ label: 'None', value: 'none' }, { label: 'Category', value: 'category' }, { label: 'Month', value: 'month' }];
const RANGE_OPTIONS = [
  { label: 'This month', value: 'this_month' }, { label: 'Last month', value: 'last_month' },
  { label: 'This year', value: 'this_year' }, { label: 'Last year', value: 'last_year' },
];
const TYPE_OPTIONS = [
  { label: 'Any', value: '' }, { label: 'Withdrawal', value: 'withdrawal' },
  { label: 'Deposit', value: 'deposit' }, { label: 'Transfer', value: 'transfer' },
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// The line's own calendar date (its ISO string's date part), no time zone shift.
const ymd = (iso: string) => iso.slice(0, 10).split('-').map(Number);
export const dayMonth = (iso: string) => { const [, m, d] = ymd(iso); return `${d} ${MONTHS[m - 1]}`; };
export const dayNum = (iso: string) => { const [, m, d] = ymd(iso); return `${d}/${m}`; };
const monthName = (key: string) => { const [y, m] = key.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function rangeDates(preset: Range, now: Dayjs = dayjs()): [Dayjs, Dayjs] {
  const unit = preset.endsWith('month') ? 'month' : 'year';
  const ref = preset.startsWith('last') ? now.subtract(1, unit) : now;
  return [ref.startOf(unit), ref.endOf(unit)];
}

export function settlementText(name: string, s: SettlementResult): string {
  const since = s.lastSettlement ? `Since ${dayMonth(s.lastSettlement.date)}` : 'All';
  const lines = [`${name}: ${s.owed} ${s.currency}`, `${since}: ${s.sinceTotal} (${plural(s.sinceCount, 'expense')})`];
  if (s.lastSettlement) lines.push(`Carried over: ${s.carriedOver}`);
  lines.push('', ...s.items.map((e) => `${dayNum(e.date)}  ${e.name}  ${e.amount}`));
  return lines.join('\n');
}

async function errorText(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try { return JSON.parse(text).error ?? text; } catch { return text || `HTTP ${res.status}`; }
}

const LABEL: preact.JSX.CSSProperties = { display: 'block', fontSize: '.8rem', color: 'var(--color-muted)', marginBottom: 6 };
const MUTED: preact.JSX.CSSProperties = { color: 'var(--color-muted)', fontSize: '.85rem' };
const NUM: preact.JSX.CSSProperties = { fontVariantNumeric: 'tabular-nums' };

function useThemed() {
  useRemoveSkeleton();
  const cellPaddingPx = useRowSpacingPx();
  const fontSizePx = useFontSizePx();
  return useMemo(() => buildAmoledTheme(cellPaddingPx, fontSizePx), [cellPaddingPx, fontSizePx]);
}

// ---------- Form ----------

function useNames(path: string, pick: (v: unknown) => string): string[] {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    fetch(path).then((r) => (r.ok ? r.json() : [])).then((v) => setNames(Array.isArray(v) ? [...new Set(v.map(pick))] : [])).catch(() => setNames([]));
  }, [path]);
  return names;
}

function NamePicker({ label, value, onChange, names }: { label: string; value: string | null; onChange: (v: string) => void; names: string[] }) {
  const v = value ?? '';
  const options = names.filter((n) => n.toLowerCase().includes(v.toLowerCase())).slice(0, 50).map((n) => ({ value: n }));
  return (
    <label style={{ display: 'block', minWidth: 0 }}>
      <span style={LABEL}>{label}</span>
      <AutoComplete value={v} onChange={onChange} options={options} style={{ width: '100%' }} aria-label={label} />
    </label>
  );
}

interface Names { tags: string[]; categories: string[]; accounts: string[] }

function FilterFields({ title, value, onChange, names }: { title: string; value: ReportFilter; onChange: (f: ReportFilter) => void; names: Names }) {
  const set = (k: keyof ReportFilter) => (v: string) => onChange({ ...value, [k]: v || null });
  return (
    <fieldset aria-label={title} style={{ border: '1px solid var(--color-border)', borderRadius: 4, padding: 16, margin: 0, display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
      <legend style={{ padding: '0 6px', fontWeight: 600 }}>{title}</legend>
      <p style={{ ...MUTED, margin: 0, gridColumn: '1 / -1' }}>Every field you fill in must match; leave a field empty for any.</p>
      <label style={{ display: 'block', minWidth: 0 }}>
        <span style={LABEL}>Type</span>
        <Select value={value.type ?? ''} options={TYPE_OPTIONS} onChange={set('type')} style={{ width: '100%' }} aria-label={`${title} type`} />
      </label>
      <NamePicker label="Tag" value={value.tag} names={names.tags} onChange={set('tag')} />
      <NamePicker label="Category" value={value.category} names={names.categories} onChange={set('category')} />
      <NamePicker label="From account" value={value.from} names={names.accounts} onChange={set('from')} />
      <NamePicker label="To account" value={value.to} names={names.accounts} onChange={set('to')} />
    </fieldset>
  );
}

function ReportForm({ initial, title, onSave, onCancel }: {
  initial: Draft; title: string; onSave: (d: Draft) => Promise<string | null>; onCancel: () => void;
}) {
  const [d, setD] = useState<Draft>({ ...initial, owedFilter: initial.owedFilter ?? NEW_REPORT.owedFilter, paysFilter: initial.paysFilter ?? NEW_REPORT.paysFilter, filter: initial.filter ?? { ...EMPTY_FILTER } });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const names: Names = {
    tags: useNames('/api/firefly-tags', String),
    categories: useNames('/api/firefly-categories', String),
    accounts: useNames('/api/firefly-accounts', (a) => (a as { name: string }).name),
  };
  const submit = async () => {
    setSaving(true);
    setError(await onSave(d));
    setSaving(false);
  };
  return (
    <section aria-label={title} style={{ display: 'grid', gap: 16, maxWidth: 960 }}>
      <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 600 }}>{title}</h3>
      <label style={{ display: 'block', maxWidth: 420 }}>
        <span style={LABEL}>Name</span>
        <Input value={d.name} dir="auto" aria-label="Name" onChange={(e: { target: { value: string } }) => setD({ ...d, name: e.target.value })} />
      </label>
      <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
        <div>
          <span style={LABEL}>Kind</span>
          <Segmented value={d.kind} options={[{ label: 'Settlement', value: 'settlement' }, { label: 'Totals', value: 'totals' }]} onChange={(kind: Kind) => setD({ ...d, kind })} aria-label="Kind" />
        </div>
        <div>
          <span style={LABEL}>Default source</span>
          <Segmented value={d.source} options={SOURCE_OPTIONS} onChange={(source: Source) => setD({ ...d, source })} aria-label="Default source" />
        </div>
      </div>
      {d.kind === 'settlement' ? (
        <>
          <p style={{ ...MUTED, margin: 0 }}>Owed = everything that adds to what's owed, minus everything that pays it off.</p>
          <FilterFields title="Adds to what's owed" value={d.owedFilter!} names={names} onChange={(owedFilter) => setD({ ...d, owedFilter })} />
          <FilterFields title="Pays it off" value={d.paysFilter!} names={names} onChange={(paysFilter) => setD({ ...d, paysFilter })} />
        </>
      ) : (
        <>
          <FilterFields title="Transactions" value={d.filter!} names={names} onChange={(filter) => setD({ ...d, filter })} />
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
            <label style={{ display: 'block', minWidth: 180 }}>
              <span style={LABEL}>Default date range</span>
              <Select value={d.defaultRange} options={RANGE_OPTIONS} onChange={(defaultRange: Range) => setD({ ...d, defaultRange })} style={{ width: '100%' }} aria-label="Default date range" />
            </label>
            <div>
              <span style={LABEL}>Group by</span>
              <Segmented value={d.groupBy} options={GROUP_OPTIONS} onChange={(groupBy: GroupBy) => setD({ ...d, groupBy })} aria-label="Group by" />
            </div>
          </div>
        </>
      )}
      <Checkbox checked={d.includeWaiting} onChange={(e: { target: { checked: boolean } }) => setD({ ...d, includeWaiting: e.target.checked })}>
        From Ashkeeper: also count rows still waiting for review
      </Checkbox>
      {error && <div role="alert" style={{ color: 'var(--color-danger)' }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <Button type="primary" loading={saving} onClick={submit}>Save</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </section>
  );
}

async function saveReport(id: number | null, d: Draft): Promise<{ id: number } | string> {
  const body = d.kind === 'settlement' ? { ...d, filter: null } : { ...d, owedFilter: null, paysFilter: null };
  const res = await fetch(id ? `/api/reports/${id}` : '/api/reports', {
    method: id ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).catch(() => null);
  if (!res?.ok) return res ? await res.text() : 'Network error';
  return res.json();
}

// ---------- List (/reports) ----------

export function ReportsList() {
  const theme = useThemed();
  const [reports, setReports] = useState<Report[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    fetch('/api/reports').then(async (res) => (res.ok ? setReports(await res.json()) : setError(await errorText(res)))).catch(() => setError('Network error'));
  }, []);

  const columns: ColumnsType<Report> = [
    { key: 'name', title: 'Name', dataIndex: 'name', render: (n: string, r) => <a href={`/reports/${r.id}`} dir="auto" style={{ color: 'var(--color-ember)' }}>{n}</a> },
    { key: 'kind', title: 'Kind', dataIndex: 'kind', render: (k: Kind) => KIND_LABEL[k] },
    { key: 'source', title: 'Default source', dataIndex: 'source', render: (s: Source) => (s === 'firefly' ? 'Firefly' : 'Ashkeeper') },
  ];

  return (
    <ConfigProvider theme={theme}>
      {error && <div role="alert" style={{ color: 'var(--color-danger)' }}>{error}</div>}
      {creating ? (
        <ReportForm
          title="New report"
          initial={NEW_REPORT}
          onCancel={() => setCreating(false)}
          onSave={async (d) => {
            const r = await saveReport(null, d);
            if (typeof r === 'string') return r;
            location.assign(`/reports/${r.id}`);
            return null;
          }}
        />
      ) : reports && (
        <div style={{ display: 'grid', gap: 16 }}>
          <div><Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>New report</Button></div>
          <div style={{ border: '1px solid var(--color-border)', borderRadius: '4px', overflow: 'hidden' }}>
            <Table rowKey="id" columns={columns} dataSource={reports} pagination={false} onRow={onRowElevation} scroll={{ x: 'max-content' }} locale={{ emptyText: 'No reports yet' }} />
          </div>
        </div>
      )}
    </ConfigProvider>
  );
}

// ---------- One report (/reports/{id}) ----------

// Fixed layout: Date and Amount keep their width, the name wraps, so the
// amount stays on screen on a phone (no sideways scroll inside the table).
const WRAP: preact.JSX.CSSProperties = { overflowWrap: 'anywhere' };

function ItemsTable({ items, money, showCategory }: { items: Item[]; money: (v: string) => string; showCategory: boolean }) {
  const columns: ColumnsType<Item> = [
    { key: 'date', title: 'Date', dataIndex: 'date', width: 84, render: (d: string) => dayNum(d) },
    {
      key: 'name', title: 'Name', dataIndex: 'name', render: (n: string, it) => (
        <div style={WRAP}>
          <div dir="auto">{n}</div>
          {showCategory && it.category && <div dir="auto" style={MUTED}>{it.category}</div>}
        </div>
      ),
    },
    { key: 'amount', title: 'Amount', dataIndex: 'amount', align: 'right', width: 116, render: (a: string) => <span style={NUM}>{money(a)}</span> },
  ];
  return (
    <div style={{ border: '1px solid var(--color-border)', borderRadius: '4px', overflow: 'hidden' }}>
      <Table rowKey="id" columns={columns} dataSource={items} pagination={false} onRow={onRowElevation} tableLayout="fixed" locale={{ emptyText: 'Nothing here' }} />
    </div>
  );
}

function SettlementView({ name, r, money }: { name: string; r: SettlementResult; money: (v: string) => string }) {
  const last = r.lastSettlement;
  const copy = async () => {
    if (await copyToClipboard(settlementText(name, r))) notify.success('Summary copied');
    else notify.error('Copy failed — clipboard unavailable');
  };
  return (
    <>
      <div data-testid="report-total" style={{ fontSize: '1.8rem', fontWeight: 700, color: 'var(--color-ember)', ...NUM }}>
        {money(r.owed)} <span style={{ fontSize: '1rem', fontWeight: 500 }}>{r.currency}</span>
      </div>
      <div data-testid="report-last" style={MUTED}>{last ? `last paid ${dayMonth(last.date)} (${money(last.amount)})` : 'not paid yet'}</div>
      <div data-testid="report-breakdown" style={{ display: 'grid', gridTemplateColumns: 'max-content max-content 1fr', columnGap: 16, rowGap: 4, ...NUM }}>
        <span style={MUTED}>{last ? `since ${dayMonth(last.date)}` : 'all'}</span>
        <span style={{ textAlign: 'right' }}>{money(r.sinceTotal)}</span>
        <span style={MUTED}>({plural(r.sinceCount, 'expense')})</span>
        {last && (
          <>
            <span style={MUTED}>carried over</span>
            <span style={{ textAlign: 'right' }}>{money(r.carriedOver)}</span>
            <span style={MUTED}>{r.carriedOver.startsWith('-') ? '(paid ahead)' : ''}</span>
          </>
        )}
      </div>
      <div><Button icon={<CopyOutlined />} onClick={copy}>Copy summary</Button></div>
      <ItemsTable items={r.items} money={money} showCategory={false} />
    </>
  );
}

function TotalsView({ r, money }: { r: TotalsResult; money: (v: string) => string }) {
  const groupColumns: ColumnsType<TotalsResult['groups'][number]> = [
    { key: 'key', title: r.groupBy === 'month' ? 'Month' : 'Category', dataIndex: 'key', render: (k: string) => <span dir="auto" style={WRAP}>{r.groupBy === 'month' ? monthName(k) : k || '(no category)'}</span> },
    { key: 'count', title: 'Count', dataIndex: 'count', align: 'right', width: 108 },
    { key: 'total', title: 'Total', dataIndex: 'total', align: 'right', width: 124, render: (a: string) => <span style={NUM}>{money(a)}</span> },
  ];
  return (
    <>
      <div data-testid="report-total" style={{ fontSize: '1.8rem', fontWeight: 700, color: 'var(--color-ember)', ...NUM }}>
        {money(r.total)} <span style={{ fontSize: '1rem', fontWeight: 500 }}>{r.currency}</span>
      </div>
      <div data-testid="report-count" style={MUTED}>{plural(r.count, 'transaction')}, {dayMonth(r.start)} – {dayMonth(r.end)}</div>
      {r.groupBy === 'none' ? <ItemsTable items={r.items} money={money} showCategory /> : (
        <div style={{ border: '1px solid var(--color-border)', borderRadius: '4px', overflow: 'hidden' }}>
          <Table rowKey="key" columns={groupColumns} dataSource={r.groups} pagination={false} onRow={onRowElevation} tableLayout="fixed" locale={{ emptyText: 'Nothing here' }} />
        </div>
      )}
    </>
  );
}

function ReportResultView({ report }: { report: Report }) {
  const isMobile = useIsMobile();
  const obfuscate = useBalanceObfuscation();
  const money = (v: string) => (obfuscate ? maskAmount(v) : v);
  const [source, setSource] = useState<Source>(report.source);
  const [groupBy, setGroupBy] = useState<GroupBy>(report.groupBy);
  const [range, setRange] = useState<[Dayjs, Dayjs]>(() => rangeDates(report.defaultRange));
  const [result, setResult] = useState<ReportResult | null>(null);
  const [error, setError] = useState<{ unreachable: boolean; text: string } | null>(null);

  const query = new URLSearchParams({ source, groupBy, start: range[0].format('YYYY-MM-DD'), end: range[1].format('YYYY-MM-DD') }).toString();
  useEffect(() => {
    let live = true;
    setResult(null);
    setError(null);
    fetch(`/api/reports/${report.id}/run?${query}`).then(async (res) => {
      if (!live) return;
      if (res.ok) setResult(await res.json());
      else setError({ unreachable: res.headers.get('X-Firefly-Status') === '0', text: await errorText(res) });
    }).catch((e) => live && setError({ unreachable: false, text: String(e) }));
    return () => { live = false; };
  }, [report, query]);

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'end' }}>
        <div>
          <span style={LABEL}>Source</span>
          <Segmented value={source} options={SOURCE_OPTIONS} onChange={setSource} aria-label="Source" />
        </div>
        {report.kind === 'totals' && (
          <>
            <div>
              <span style={LABEL}>Dates</span>
              <DatePicker.RangePicker
                value={range}
                allowClear={false}
                classNames={isMobile ? { popup: { root: 'ak-range-one-month' } } : undefined}
                onChange={(dates: [Dayjs | null, Dayjs | null] | null) => { if (dates?.[0] && dates[1]) setRange([dates[0], dates[1]]); }}
                aria-label="Dates"
              />
            </div>
            <div>
              <span style={LABEL}>Group by</span>
              <Segmented value={groupBy} options={GROUP_OPTIONS} onChange={setGroupBy} aria-label="Group by" />
            </div>
          </>
        )}
      </div>
      {source === 'ashkeeper' && (
        <div data-testid="report-source-note" role="note" style={MUTED}>
          Ashkeeper counts only what it posted, as it is in Firefly now: transactions entered directly in Firefly are missing.
          {report.includeWaiting ? ' Rows waiting for review are included.' : ''}
          {result && result.unread > 0 ? ` ${plural(result.unread, 'waiting row')} could not be read and ${result.unread === 1 ? 'is' : 'are'} not counted.` : ''}
          {result && result.missing > 0 ? ` ${plural(result.missing, 'posted row')} ${result.missing === 1 ? 'is' : 'are'} no longer in Firefly and not counted.` : ''}
        </div>
      )}
      {!result && !error && <div style={MUTED}>Loading…</div>}
      {error && (
        <div role="alert" style={{ border: '1px solid var(--color-danger)', borderRadius: 4, padding: 16 }}>
          <div style={{ fontWeight: 600 }}>{error.unreachable ? 'Firefly unreachable' : 'Could not run the report'}</div>
          <div style={{ ...MUTED, marginTop: 4, overflowWrap: 'anywhere' }}>{error.text}</div>
        </div>
      )}
      {result?.otherCurrencies.map((o) => (
        <div key={o.currency} role="note" style={{ ...MUTED, color: 'var(--color-text)' }}>
          Not in the total (another currency): {money(o.amount)} {o.currency}, {plural(o.count, 'transaction')}
        </div>
      ))}
      {result?.kind === 'settlement' && <SettlementView name={report.name} r={result} money={money} />}
      {result?.kind === 'totals' && <TotalsView r={result} money={money} />}
    </div>
  );
}

export function ReportPage({ reportId }: { reportId: number }) {
  const theme = useThemed();
  const [modal, modalContextHolder] = Modal.useModal();
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const load = () => fetch(`/api/reports/${reportId}`).then(async (res) => (res.ok ? setReport(await res.json()) : setError(await errorText(res)))).catch(() => setError('Network error'));
  useEffect(() => { void load(); }, [reportId]);

  const remove = (r: Report) => modal.confirm({
    title: `Delete ${r.name}?`,
    content: 'Only the report is deleted. Nothing in Firefly changes.',
    okText: 'Delete',
    okButtonProps: { danger: true },
    onOk: async () => {
      const res = await fetch(`/api/reports/${r.id}`, { method: 'DELETE' }).catch(() => null);
      if (res?.ok) location.assign('/reports');
      else notify.error(`Delete failed: ${res ? await res.text() : 'Network error'}`);
    },
  });

  return (
    <ConfigProvider theme={theme}>
      {modalContextHolder}
      {error && <div role="alert" style={{ color: 'var(--color-danger)' }}>{error}</div>}
      {report && (editing ? (
        <ReportForm
          title={`Edit ${report.name}`}
          initial={report}
          onCancel={() => setEditing(false)}
          onSave={async (d) => {
            const r = await saveReport(report.id, d);
            if (typeof r === 'string') return r;
            setEditing(false);
            await load();
            return null;
          }}
        />
      ) : (
        <section data-testid="report" aria-label={report.name} style={{ display: 'grid', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <h3 dir="auto" style={{ margin: 0, fontSize: '1.3rem', fontWeight: 600 }}>{report.name}</h3>
            <span style={MUTED}>{KIND_LABEL[report.kind]}</span>
            <span style={{ display: 'flex', gap: 8 }}>
              <Button size="small" icon={<EditOutlined />} aria-label={`Edit ${report.name}`} title="Edit" onClick={() => setEditing(true)} />
              <Button size="small" icon={<DeleteOutlined />} aria-label={`Delete ${report.name}`} title="Delete" onClick={() => remove(report)} />
            </span>
          </div>
          <ReportResultView report={report} />
        </section>
      ))}
    </ConfigProvider>
  );
}
