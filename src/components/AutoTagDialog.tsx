import { useState, useEffect } from 'preact/hooks';
import { Modal, Drawer, Tabs, Tag, Button, Spin, message } from 'antd';
import { LoadingOutlined, WarningOutlined } from '@ant-design/icons';
import { SplitEditor } from './SplitEditor.jsx';
import { checkDraftSplit, splitsPayload, draftSplitsFromJson, type DraftSplitPart } from './split-amounts.js';
import { useFireflyCategories, useFireflyTags } from './useFireflyCategoriesAndTags.js';
import { useIsMobile } from './useIsMobile.js';
import { formatFriendlyDateTime } from '../lib/format-date.js';
import { STATUS_PILL_TAG_STYLE } from './StatusPill.jsx';

// HDD-TODO #339 — History "Auto Tag" popup. Tab 1 previews (dryRun) then
// applies the matching auto-tag rules; tab 2 is hand-tagging for split rows.

export interface AutoTagRow {
  id: number;
  smsTs: string;
  extractedAmount: string | null;
  extractedCurrency: string | null;
  extractedToAccount: string | null;
  resolvedFrom: string | null;
  resolvedTo: string | null;
  customNote: string | null;
  splits?: string | null;
}

interface Result {
  id: number;
  outcome: 'will_change' | 'applied' | 'failed' | 'no_match' | 'already_set' | 'split' | 'not_posted' | 'not_found';
  category: string | null;
  tags: string[];
  error?: string;
  /** Account moves the push would cause (owner decision 10). Empty when none. */
  accountChanges?: Array<{ side: 'from' | 'to'; before: string | null; after: string | null }>;
}

async function callApplyPosted(ids: number[], dryRun: boolean): Promise<Result[]> {
  const res = await fetch('/api/auto-tag-rules/apply-posted', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids, dryRun }),
  });
  if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
  return ((await res.json()) as { results: Result[] }).results;
}

// Server caps a request at 50 ids; the apply is chunked smaller because each
// id is a sequential Firefly push and a long request dies behind the proxy timeout.
const PREVIEW_CHUNK = 50;
const APPLY_CHUNK = 20;

type Phase = 'loading' | 'preview' | 'applying' | 'done' | 'error';

const SKIP_REASON: Partial<Record<Result['outcome'], string>> = {
  no_match: 'no rule matches',
  already_set: 'already tagged',
  not_posted: 'not posted',
  not_found: 'not posted',
  split: 'split — see Split tab',
};

const muted = { color: 'var(--color-muted)', fontSize: '0.8rem' } as const;

export function AutoTagDialog({ targets, onClose, onApplied, onSplitSaved }: {
  targets: AutoTagRow[];
  onClose: () => void;
  /** Called once an apply produced at least one applied row (clears the table selection). */
  onApplied: () => void;
  /** Called after a split row was saved through edit-posted (table refresh). */
  onSplitSaved: () => void;
}) {
  const isMobile = useIsMobile();
  const categories = useFireflyCategories();
  const tags = useFireflyTags();
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  const [results, setResults] = useState<Result[]>([]);
  const [applied, setApplied] = useState<Result[]>([]);
  const [progress, setProgress] = useState(0);
  // Ids never sent because a chunk request errored.
  const [notAttempted, setNotAttempted] = useState<number[]>([]);
  const [activeTab, setActiveTab] = useState(targets.length === 1 && targets[0].splits ? 'split' : 'tag');
  const [drafts, setDrafts] = useState<Record<number, DraftSplitPart[]>>(() => {
    const out: Record<number, DraftSplitPart[]> = {};
    for (const r of targets) {
      const d = draftSplitsFromJson(r.splits);
      if (d) out[r.id] = d;
    }
    return out;
  });
  // 'saving' | 'saved' | error text. A saved row's editor is replaced by a summary:
  // its draft journalIds are stale after the PUT, so a second save from them could mis-map parts.
  const [splitStatus, setSplitStatus] = useState<Record<number, string>>({});

  useEffect(() => {
    let live = true;
    (async () => {
      const all: Result[] = [];
      const ids = targets.map((t) => t.id);
      for (let i = 0; i < ids.length; i += PREVIEW_CHUNK) {
        all.push(...await callApplyPosted(ids.slice(i, i + PREVIEW_CHUNK), true));
      }
      return all;
    })()
      .then((r) => { if (live) { setResults(r); setPhase('preview'); } })
      .catch((e) => { if (live) { setError(String(e instanceof Error ? e.message : e)); setPhase('error'); } });
    return () => { live = false; };
  }, []);

  const byId = new Map(targets.map((t) => [t.id, t]));
  const willChange = results.filter((r) => r.outcome === 'will_change');
  const count = (...o: Result['outcome'][]) => results.filter((r) => o.includes(r.outcome)).length;
  const driftCount = willChange.filter((r) => (r.accountChanges ?? []).length > 0).length;
  const cantApply = results.filter((r) => r.outcome === 'failed');
  const splitIds = results.filter((r) => r.outcome === 'split' && drafts[r.id]).map((r) => r.id);

  async function confirm() {
    setPhase('applying');
    setProgress(0);
    const ids = willChange.map((r) => r.id);
    const out: Result[] = [];
    try {
      for (let i = 0; i < ids.length; i += APPLY_CHUNK) {
        out.push(...await callApplyPosted(ids.slice(i, i + APPLY_CHUNK), false));
        setProgress(out.length);
      }
    } catch (e) {
      // Keep what was already received; list the rest as not attempted.
      setError(String(e instanceof Error ? e.message : e));
      const done = new Set(out.map((r) => r.id));
      setNotAttempted(ids.filter((id) => !done.has(id)));
    }
    setApplied(out);
    setPhase('done');
    if (out.some((r) => r.outcome === 'applied')) onApplied();
  }

  async function saveSplit(id: number) {
    setSplitStatus((s) => ({ ...s, [id]: 'saving' }));
    try {
      const res = await fetch(`/api/messages/${id}/edit-posted`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ splits: splitsPayload(drafts[id]) }),
      });
      if (!res.ok) {
        const msg = await res.text();
        setSplitStatus((s) => ({ ...s, [id]: `Failed: ${msg}` }));
        return;
      }
      const { status } = (await res.json()) as { status: string };
      setSplitStatus((s) => ({ ...s, [id]: status === 'edit_failed' ? 'Saved locally, Firefly re-sync failed' : 'saved' }));
      onSplitSaved();
    } catch (e) {
      setSplitStatus((s) => ({ ...s, [id]: `Failed: ${String(e)}` }));
    }
  }

  const rowHead = (r: AutoTagRow) => (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', alignItems: 'baseline' }}>
      <span style={muted}>{formatFriendlyDateTime(r.smsTs)}</span>
      <span dir="auto" style={{ color: 'var(--color-text)' }}>
        {r.resolvedFrom ?? '—'} → {r.resolvedTo ?? r.extractedToAccount ?? '—'}
      </span>
      {r.extractedAmount && <span style={{ ...muted, fontFamily: 'var(--font-mono)' }}>{r.extractedAmount} {r.extractedCurrency}</span>}
    </div>
  );

  const listItemStyle = { padding: '16px', borderBottom: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: '8px' } as const;
  const listBox = { border: '1px solid var(--color-border)', borderRadius: '4px', maxHeight: '45vh', overflowY: 'auto' } as const;

  const writes = (r: Result) => (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
      {r.category && <Tag dir="auto" style={STATUS_PILL_TAG_STYLE}>Category: {r.category}</Tag>}
      {r.tags.map((t) => <Tag dir="auto" key={t} style={STATUS_PILL_TAG_STYLE}>{t}</Tag>)}
    </div>
  );

  // Warning treatment copied from ReviewTable's WarningOutlined (var(--color-ember)).
  const driftWarning = (r: Result) => (r.accountChanges ?? []).map((c) => (
    <div key={c.side} style={{ display: 'flex', gap: '8px', alignItems: 'baseline', fontSize: '0.8rem', color: 'var(--color-text)' }}>
      <WarningOutlined style={{ color: 'var(--color-ember)', flexShrink: 0 }} />
      <span>
        {c.before === null
          ? <>Also sets {c.side === 'from' ? 'From' : 'To'}: <span dir="auto">{c.after ?? '—'}</span> (last sent value unknown)</>
          : <>Also changes {c.side === 'from' ? 'From' : 'To'}: <span dir="auto">{c.before}</span> → <span dir="auto">{c.after ?? '—'}</span></>}
      </span>
    </div>
  ));

  const tagTab = phase === 'loading' || phase === 'applying' ? (
    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '24px 0' }}>
      <Spin indicator={<LoadingOutlined />} />
      <span style={muted}>{phase === 'loading' ? 'Checking rules…' : `Applying ${progress} / ${willChange.length}…`}</span>
    </div>
  ) : phase === 'error' ? (
    <p role="alert" style={{ color: 'var(--color-danger)', margin: 0 }}>{error}</p>
  ) : phase === 'done' ? (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
    {notAttempted.length > 0 && (
      <p role="alert" style={{ color: 'var(--color-danger)', margin: 0 }}>
        Stopped after {applied.length} of {applied.length + notAttempted.length}: {error}. Rows below marked "Not attempted" were not sent.
      </p>
    )}
    <div style={listBox}>
      {applied.map((r) => (
        <div key={r.id} style={listItemStyle}>
          {byId.get(r.id) && rowHead(byId.get(r.id)!)}
          {r.outcome === 'applied'
            ? <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}><div><Tag color="success" style={STATUS_PILL_TAG_STYLE}>Applied</Tag></div>{driftWarning(r)}</div>
            : r.outcome === 'failed'
              ? <div><Tag color="error" style={STATUS_PILL_TAG_STYLE}>Failed</Tag><span dir="auto" style={{ color: 'var(--color-danger)', fontSize: '0.8rem' }}>{r.error ?? r.outcome}</span></div>
              : <div><Tag style={STATUS_PILL_TAG_STYLE}>Skipped — {SKIP_REASON[r.outcome] ?? r.outcome}</Tag></div>}
        </div>
      ))}
      {notAttempted.map((id) => (
        <div key={id} style={listItemStyle}>
          {byId.get(id) && rowHead(byId.get(id)!)}
          <div><Tag style={STATUS_PILL_TAG_STYLE}>Not attempted</Tag></div>
        </div>
      ))}
    </div>
    {applied.some((r) => r.outcome === 'failed') && (
      <p style={{ ...muted, margin: 0 }}>Failed rows keep the new value in Ashkeeper — Resync them from History to retry.</p>
    )}
    </div>
  ) : (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {willChange.length === 0
        ? <p style={{ ...muted, margin: 0 }}>Nothing to change.</p>
        : (
          <div style={listBox}>
            {willChange.map((r) => (
              <div key={r.id} style={listItemStyle}>
                {byId.get(r.id) && rowHead(byId.get(r.id)!)}
                {writes(r)}
                {driftWarning(r)}
              </div>
            ))}
          </div>
        )}
      <div style={muted}>
        Skipped: {count('no_match')} no rule matches · {count('already_set')} already tagged · {count('not_posted', 'not_found')} not posted · {count('split')} split — see Split tab
        {cantApply.length > 0 && <> · {cantApply.length} can't apply</>}
        {driftCount > 0 && <> · {driftCount} also change accounts</>}
      </div>
      {cantApply.map((r) => (
        <div key={r.id} dir="auto" style={{ ...muted, color: 'var(--color-danger)' }}>
          {byId.get(r.id) ? `${formatFriendlyDateTime(byId.get(r.id)!.smsTs)}: ` : ''}can't apply — {r.error ?? 'unknown error'}
        </div>
      ))}
    </div>
  );

  const splitTab = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', maxHeight: '55vh', overflowY: 'auto' }}>
      {splitIds.map((id) => {
        const row = byId.get(id)!;
        const st = splitStatus[id];
        const check = checkDraftSplit(row.extractedAmount ?? '', drafts[id]);
        return (
          <div key={id} style={{ border: '1px solid var(--color-border)', borderRadius: '4px', padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {rowHead(row)}
            {st === 'saved' || st?.startsWith('Saved') ? (
              <div><Tag color={st === 'saved' ? 'success' : 'error'} style={STATUS_PILL_TAG_STYLE}>{st === 'saved' ? 'Saved and synced' : st}</Tag></div>
            ) : (
              <>
                <SplitEditor
                  total={row.extractedAmount ?? ''}
                  currency={row.extractedCurrency ?? ''}
                  defaultNote={row.customNote ?? ''}
                  parts={drafts[id]}
                  onChange={(p) => setDrafts((d) => ({ ...d, [id]: p }))}
                  onUnsplit={() => void message.info('To un-split, use Edit on the row in History.')}
                  categories={categories}
                  tags={tags}
                />
                {st && st !== 'saving' && <span role="alert" style={{ color: 'var(--color-danger)', fontSize: '0.8rem' }}>{st}</span>}
                <div>
                  <Button type="primary" disabled={!check.ok || st === 'saving'} loading={st === 'saving'} onClick={() => void saveSplit(id)}>
                    Save and sync to Firefly
                  </Button>
                </div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );

  const body = phase === 'loading' || phase === 'error' || splitIds.length === 0
    ? tagTab
    : (
      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          { key: 'tag', label: 'Auto tag', children: tagTab },
          { key: 'split', label: `Split (${splitIds.length})`, children: splitTab },
        ]}
      />
    );

  const busy = phase === 'applying';
  const footer = phase === 'preview' ? (
    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
      <Button onClick={onClose}>Cancel</Button>
      <Button type="primary" disabled={willChange.length === 0} onClick={() => void confirm()}>
        Apply & sync {willChange.length} to Firefly
      </Button>
    </div>
  ) : (
    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
      <Button disabled={busy} onClick={onClose}>{phase === 'done' ? 'Close' : 'Cancel'}</Button>
    </div>
  );

  const title = 'Auto Tag';
  return isMobile ? (
    <Drawer
      open
      onClose={busy ? undefined : onClose}
      maskClosable={!busy}
      closable={!busy}
      placement="bottom"
      title={title}
      size="80%"
      footer={footer}
      styles={{
        // Opaque, see .claude/skills/antd-modal-mobile-bottom-sheet/SKILL.md.
        section: { borderRadius: '16px 16px 0 0', backgroundColor: 'var(--color-surface)' },
        body: { paddingBottom: 'calc(20px + env(safe-area-inset-bottom))' },
      }}
    >
      {body}
    </Drawer>
  ) : (
    <Modal open title={title} width={680} onCancel={busy ? undefined : onClose} footer={footer}>
      {body}
    </Modal>
  );
}
