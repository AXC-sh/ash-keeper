import { useState, useEffect, useMemo } from 'preact/hooks';
import { ConfigProvider, Upload, Button } from 'antd';
import { UploadOutlined, ImportOutlined, BugOutlined } from '@ant-design/icons';
import { buildAmoledTheme, rowElevationBackground } from './antd-theme.js';
import { useFontSizePx } from './useFontSize.js';
import { selectChevronStyle } from './select-style.js';
import { DiagnoseMatchModal } from './DiagnoseMatchModal.jsx';

interface Batch {
  id: number;
  filename: string;
  uploadedAt: number;
  totalParsed: number;
  totalStaged: number;
}

interface StagedRow {
  id: number;
  bankSlug: string;
  smsTs: string;
  smsBody: string;
  typeId: number | null;
  typeName: string | null;
  previewDuplicate: boolean | null;
  previewIgnore: boolean | null;
}

const CELL: preact.JSX.CSSProperties = {
  padding: 'var(--row-padding, 16px)',
  borderBottom: '1px solid #1a1815',
  color: 'var(--color-text)',
  fontSize: '0.875rem',
  verticalAlign: 'top',
};

const TH: preact.JSX.CSSProperties = {
  ...CELL,
  color: 'var(--color-muted)',
  fontWeight: 500,
  background: '#0d0c0b',
  fontSize: '0.75rem',
  whiteSpace: 'nowrap',
  position: 'sticky',
  top: 0,
};

const INPUT_STYLE: preact.JSX.CSSProperties = {
  background: '#0a0908',
  border: '1px solid var(--color-border)',
  borderRadius: '4px',
  padding: '6px 10px',
  color: 'var(--color-text)',
  fontSize: '0.8rem',
};

function fmt(isoTs: string): string {
  const d = new Date(isoTs);
  return `${d.toLocaleDateString(undefined, { dateStyle: 'medium' })} ${d.toLocaleTimeString(undefined, { timeStyle: 'short', hour12: false })}`;
}

function UploadArea({ onUploaded }: { onUploaded: (result: { batchId: number; totalParsed: number; totalStaged: number }) => void }) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fontSizePx = useFontSizePx();
  // #145 — see FireflyAccountSelect.tsx's #144 fix: avoid rebuilding an
  // uncached antd theme object (and its cssinjs recompute) every render.
  const theme = useMemo(() => buildAmoledTheme(16, fontSizePx), [fontSizePx]);

  async function handleFile(file: File) {
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setError('Select a .zip archive from the SMS Import/Export app.');
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/import/upload', { method: 'POST', body: fd });
      const data = await res.json() as { batchId?: number; totalParsed?: number; totalStaged?: number; error?: string };
      if (!res.ok) {
        setError(data.error ?? `Upload failed (${res.status})`);
      } else {
        onUploaded({ batchId: data.batchId!, totalParsed: data.totalParsed!, totalStaged: data.totalStaged! });
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setUploading(false);
    }
  }

  return (
    <div style={{ marginBottom: '24px' }}>
      <label style={{ display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '8px' }}>
        Upload SMS export (.zip from SMS Import/Export app)
      </label>
      <ConfigProvider theme={theme}>
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <Upload
            accept=".zip"
            disabled={uploading}
            showUploadList={false}
            beforeUpload={(file: File) => { void handleFile(file); return false; }}
          >
            <Button icon={<UploadOutlined />} loading={uploading}>
              {uploading ? 'Uploading…' : 'Choose file'}
            </Button>
          </Upload>
        </div>
      </ConfigProvider>
      {error && (
        <p style={{ color: '#c05040', fontSize: '0.8rem', margin: '8px 0 0' }}>{error}</p>
      )}
    </div>
  );
}

export function BulkImportPane() {
  const [batches, setBatches] = useState<Batch[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<number | null>(null);
  const [rows, setRows] = useState<StagedRow[]>([]);
  const [batchInfo, setBatchInfo] = useState<Batch | null>(null);
  const [loadingRows, setLoadingRows] = useState(false);

  // Filters (client-side)
  const [filterBank, setFilterBank] = useState('');
  const [filterDateFrom, setFilterDateFrom] = useState('');
  const [filterType, setFilterType] = useState('all');

  // Selection
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  // HDD-TODO #116 — the row whose "Diagnose match" affordance was clicked.
  // typeId, when present, is this row's own preview-computed match (already
  // on StagedRow) — used as DiagnoseMatchModal's default type-picker
  // selection, same "row's current type" convention as every other table.
  const [diagnoseTarget, setDiagnoseTarget] = useState<StagedRow | null>(null);
  const fontSizePx = useFontSizePx();
  // #145 — see FireflyAccountSelect.tsx's #144 fix.
  const theme = useMemo(() => buildAmoledTheme(16, fontSizePx), [fontSizePx]);

  // Commit state
  const [committing, setCommitting] = useState(false);
  const [commitResult, setCommitResult] = useState<{ committed: number; byOutcome: Record<string, number>; failed: { id: number; error: string }[] } | null>(null);

  async function loadBatches() {
    const res = await fetch('/api/import/batches');
    if (res.ok) {
      const data = await res.json() as Batch[];
      setBatches(data);
      if (data.length > 0 && selectedBatchId === null) {
        setSelectedBatchId(data[0].id);
      }
    }
  }

  async function loadStagedRows(batchId: number) {
    setLoadingRows(true);
    setSelectedIds(new Set());
    setCommitResult(null);
    try {
      const res = await fetch(`/api/import/staged?batchId=${batchId}`);
      if (res.ok) {
        const data = await res.json() as { batch: Batch; rows: StagedRow[] };
        setBatchInfo(data.batch);
        setRows(data.rows);
      }
    } finally {
      setLoadingRows(false);
    }
  }

  useEffect(() => { void loadBatches(); }, []);

  useEffect(() => {
    if (selectedBatchId !== null) void loadStagedRows(selectedBatchId);
  }, [selectedBatchId]);

  function handleUploaded(result: { batchId: number; totalParsed: number; totalStaged: number }) {
    void loadBatches().then(() => {
      setSelectedBatchId(result.batchId);
    });
  }

  // Derived: filtered rows
  const allBanks = [...new Set(rows.map(r => r.bankSlug))];
  const allTypes = [...new Map(rows.filter(r => r.typeName).map(r => [r.typeName!, r.typeName!])).values()];

  const filtered = rows.filter(r => {
    if (filterBank && r.bankSlug !== filterBank) return false;
    if (filterDateFrom && r.smsTs < filterDateFrom) return false;
    if (filterType === 'unmatched' && r.typeId !== null) return false;
    if (filterType === 'duplicate' && !r.previewDuplicate) return false;
    if (filterType === 'ignored' && !r.previewIgnore) return false;
    if (filterType !== 'all' && filterType !== 'unmatched' && filterType !== 'duplicate' && filterType !== 'ignored') {
      if (r.typeName !== filterType) return false;
    }
    return true;
  });

  const allFilteredSelected = filtered.length > 0 && filtered.every(r => selectedIds.has(r.id));

  function toggleSelectAll() {
    if (allFilteredSelected) {
      setSelectedIds(prev => {
        const next = new Set(prev);
        for (const r of filtered) next.delete(r.id);
        return next;
      });
    } else {
      setSelectedIds(prev => {
        const next = new Set(prev);
        for (const r of filtered) next.add(r.id);
        return next;
      });
    }
  }

  function toggleRow(id: number) {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function handleCommit() {
    const ids = [...selectedIds].filter(id => filtered.some(r => r.id === id));
    if (ids.length === 0) return;
    setCommitting(true);
    setCommitResult(null);
    try {
      const res = await fetch('/api/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      if (res.ok) {
        const result = await res.json() as { committed: number; byOutcome: Record<string, number>; failed: { id: number; error: string }[] };
        setCommitResult(result);
        // Remove only the rows that actually succeeded — a row can come back
        // in result.failed (its per-row transaction rolled back to `staged`
        // in the DB), and must stay visible/retriable in the staging list
        // rather than silently vanishing as if it had committed.
        const failedIds = new Set(result.failed.map(f => f.id));
        const succeededSet = new Set(ids.filter(id => !failedIds.has(id)));
        setRows(prev => prev.filter(r => !succeededSet.has(r.id)));
        setSelectedIds(new Set());
        // Update batch info staged count
        if (batchInfo) {
          setBatchInfo({ ...batchInfo, totalStaged: batchInfo.totalStaged - result.committed });
        }
      }
    } finally {
      setCommitting(false);
    }
  }

  const selectedInFiltered = filtered.filter(r => selectedIds.has(r.id)).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <UploadArea onUploaded={handleUploaded} />

      {batches.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <label style={{ color: 'var(--color-label)', fontSize: '0.75rem' }}>Batch</label>
          <select
            value={selectedBatchId ?? ''}
            onChange={(e: Event) => setSelectedBatchId(parseInt((e.target as HTMLSelectElement).value, 10))}
            style={selectChevronStyle({ ...INPUT_STYLE })}
          >
            {batches.map(b => (
              <option key={b.id} value={b.id}>
                {b.filename} — {new Date(b.uploadedAt).toLocaleDateString()} ({b.totalStaged} staged)
              </option>
            ))}
          </select>
          {batchInfo && (
            <span style={{ color: 'var(--color-muted)', fontSize: '0.8rem' }}>
              {batchInfo.totalParsed} messages parsed, {batchInfo.totalStaged} staged
            </span>
          )}
        </div>
      )}

      {commitResult && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{
            padding: '10px 14px', borderRadius: '6px',
            background: '#1a2a1a', border: '1px solid var(--color-success)',
            fontSize: '0.8rem', color: '#9fd08a',
          }}>
            {commitResult.committed} committed{
              Object.keys(commitResult.byOutcome).length > 0 ? ' — ' + (
                Object.entries(commitResult.byOutcome)
                  .map(([k, v]) => `${v} ${k.replace(/_/g, ' ')}`)
                  .join(', ')
              ) : ''
            }
          </div>
          {commitResult.failed.length > 0 && (
            <div style={{
              padding: '10px 14px', borderRadius: '6px',
              background: '#2a1a16', border: '1px solid #5a3a2a',
              fontSize: '0.8rem', color: '#c05040',
            }}>
              <div>{commitResult.failed.length} row{commitResult.failed.length !== 1 ? 's' : ''} failed to commit — still staged, retriable:</div>
              <ul style={{ margin: '6px 0 0', paddingLeft: '18px' }}>
                {commitResult.failed.map(f => (
                  <li key={f.id}>#{f.id}: {f.error}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {selectedBatchId !== null && (
        <>
          {/* Filter bar */}
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
            {allBanks.length > 1 && (
              <select
                value={filterBank}
                onChange={(e: Event) => { setFilterBank((e.target as HTMLSelectElement).value); setSelectedIds(new Set()); }}
                style={selectChevronStyle({ ...INPUT_STYLE })}
              >
                <option value="">All banks</option>
                {allBanks.map(b => <option key={b} value={b}>{b}</option>)}
              </select>
            )}
            <input
              type="date"
              value={filterDateFrom}
              onInput={(e: Event) => { setFilterDateFrom((e.target as HTMLInputElement).value); setSelectedIds(new Set()); }}
              style={{ ...INPUT_STYLE }}
            />
            <select
              value={filterType}
              onChange={(e: Event) => { setFilterType((e.target as HTMLSelectElement).value); setSelectedIds(new Set()); }}
              style={selectChevronStyle({ ...INPUT_STYLE })}
            >
              <option value="all">All types</option>
              <option value="unmatched">Unmatched</option>
              <option value="duplicate">Duplicate</option>
              <option value="ignored">Would ignore</option>
              {allTypes.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
            <span style={{ color: 'var(--color-muted)', fontSize: '0.75rem', marginLeft: 'auto' }}>
              {filtered.length} row{filtered.length !== 1 ? 's' : ''}
            </span>
          </div>

          {loadingRows ? (
            <p style={{ color: 'var(--color-muted)', fontSize: '0.875rem' }}>Loading…</p>
          ) : rows.length === 0 ? (
            <p style={{ color: 'var(--color-muted)', fontSize: '0.875rem' }}>
              No staged rows — all messages from this batch have been committed.
            </p>
          ) : filtered.length === 0 ? (
            <p style={{ color: 'var(--color-muted)', fontSize: '0.875rem' }}>No rows match the current filters.</p>
          ) : (
            <div style={{ overflowX: 'auto', maxHeight: '55vh', overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', minWidth: '600px' }}>
                <colgroup>
                  <col style={{ width: '36px' }} />
                  <col style={{ width: '100px' }} />
                  <col style={{ width: '130px' }} />
                  <col />
                  <col style={{ width: '130px' }} />
                  <col style={{ width: '90px' }} />
                  <col style={{ width: '44px' }} />
                </colgroup>
                <thead>
                  <tr>
                    <th style={{ ...TH, padding: 'var(--row-padding, 16px)' }}>
                      <input
                        type="checkbox"
                        checked={allFilteredSelected}
                        onChange={toggleSelectAll}
                        title="Select all filtered"
                      />
                    </th>
                    <th style={TH}>Bank</th>
                    <th style={{ ...TH, textAlign: 'right' }}>Date / Time</th>
                    <th style={TH}>SMS</th>
                    <th style={TH}>Type</th>
                    <th style={TH}>Flags</th>
                    <th style={TH}></th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((row, idx) => (
                    <tr
                      key={row.id}
                      // HDD-TODO #124 — same zebra-striping alpha the antd
                      // Tables use (onRowElevation/rowElevationBackground in
                      // antd-theme.ts), so staging reads consistently with
                      // Review/History/Triage/Ignored rather than staying
                      // flat 'transparent'. Selection highlight still wins.
                      style={{ background: selectedIds.has(row.id) ? '#1a1510' : rowElevationBackground(idx), cursor: 'pointer' }}
                      onClick={() => toggleRow(row.id)}
                    >
                      <td style={{ ...CELL, paddingTop: 'var(--row-padding, 16px)', paddingBottom: 'var(--row-padding, 16px)' }}
                        onClick={(e: MouseEvent) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={selectedIds.has(row.id)}
                          onChange={() => toggleRow(row.id)}
                        />
                      </td>
                      <td style={{ ...CELL, color: 'var(--color-muted)', fontSize: '0.8rem' }}>{row.bankSlug}</td>
                      <td style={{ ...CELL, color: 'var(--color-muted)', fontSize: '0.8rem', whiteSpace: 'nowrap', textAlign: 'right' }}>
                        {fmt(row.smsTs)}
                      </td>
                      <td style={{ ...CELL, wordBreak: 'break-word', whiteSpace: 'pre-wrap', maxWidth: 0 }}>
                        {/* HDD-TODO #80 — Arabic fallback scoped to SMS body text only */}
                        <span className="ak-sms-text" dir="auto">{row.smsBody}</span>
                      </td>
                      <td style={{ ...CELL, fontSize: '0.8rem', color: row.typeName ? 'var(--color-text)' : 'var(--color-muted)' }}>
                        {row.typeName ?? 'Unmatched'}
                      </td>
                      <td style={{ ...CELL, fontSize: '0.75rem' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                          {row.previewDuplicate && (
                            <span style={{
                              padding: '2px 7px', borderRadius: '10px',
                              border: '1px solid #5a5550', color: 'var(--color-muted)',
                              whiteSpace: 'nowrap', display: 'inline-block',
                            }}>Dup</span>
                          )}
                          {row.previewIgnore && (
                            <span style={{
                              padding: '2px 7px', borderRadius: '10px',
                              border: '1px solid #5a3a2a', color: '#c05040',
                              whiteSpace: 'nowrap', display: 'inline-block',
                            }}>Ignore</span>
                          )}
                        </div>
                      </td>
                      <td
                        style={{ ...CELL, textAlign: 'center' }}
                        onClick={(e: MouseEvent) => e.stopPropagation()}
                      >
                        {/* HDD-TODO #116 — this table has no Actions column
                            or ⋮ menu concept at all (a raw <table>, not an
                            antd Table with columns/render()); a single
                            icon-only button is the minimal affordance for
                            the one available action here, sized/colored to
                            match the existing MessageOutlined-style icon
                            triggers other tables use rather than pulling in
                            a full Dropdown for a menu of one item. */}
                        <button
                          type="button"
                          onClick={() => setDiagnoseTarget(row)}
                          title="Diagnose match"
                          aria-label="Diagnose match"
                          style={{
                            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                            width: '28px', height: '28px', padding: 0,
                            border: 'none', borderRadius: '4px', background: 'transparent',
                            color: 'var(--color-muted)', cursor: 'pointer', fontSize: '0.95rem',
                          }}
                        >
                          <BugOutlined />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Commit action */}
          {rows.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', paddingTop: '8px' }}>
              <button
                onClick={() => void handleCommit()}
                disabled={committing || selectedInFiltered === 0}
                style={{
                  padding: '8px 20px', border: 'none', borderRadius: '4px',
                  background: (!committing && selectedInFiltered > 0) ? 'var(--color-ember)' : 'var(--color-border)',
                  color: (!committing && selectedInFiltered > 0) ? 'var(--color-bg)' : 'var(--color-muted)',
                  cursor: (!committing && selectedInFiltered > 0) ? 'pointer' : 'not-allowed',
                  fontWeight: 500, fontSize: '0.875rem',
                  display: 'inline-flex', alignItems: 'center', gap: '6px',
                }}
              >
                <ImportOutlined /> {committing ? 'Importing…' : `Import selected (${selectedInFiltered})`}
              </button>
              {selectedInFiltered === 0 && rows.length > 0 && (
                <span style={{ color: 'var(--color-muted)', fontSize: '0.75rem' }}>Select rows above to import</span>
              )}
            </div>
          )}
        </>
      )}

      {batches.length === 0 && (
        <p style={{ color: 'var(--color-muted)', fontSize: '0.875rem' }}>
          No imports yet. Upload an SMS export archive above.
        </p>
      )}

      {/* HDD-TODO #116 — DiagnoseMatchModal renders real antd (Modal/Drawer/
          Tag) content, which needs buildAmoledTheme in scope to pick up the
          app's dark palette instead of antd's default light theme. This
          component has no top-level ConfigProvider of its own (only
          UploadArea wraps its own antd Upload/Button locally) — same local
          wrap, not a structural change to the rest of the file. */}
      <ConfigProvider theme={theme}>
        <DiagnoseMatchModal
          open={diagnoseTarget !== null}
          onClose={() => setDiagnoseTarget(null)}
          message={diagnoseTarget}
        />
      </ConfigProvider>
    </div>
  );
}
