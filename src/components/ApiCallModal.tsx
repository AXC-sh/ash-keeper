import { useState, useEffect } from 'preact/hooks';
import { Modal, Drawer, Tag, Spin } from 'antd';
import { useIsMobile } from './useIsMobile.js';
import { useSwipeToClose } from './useSwipeToClose.js';
import { normalizeFireflyUrl } from '../lib/firefly.js';
import { useBalanceObfuscation } from './useBalanceObfuscation.js';
import { maskJsonAmounts, maskAmountsInText } from '../lib/obfuscate.js';
import { KvpCard, KVP_GRID_STYLE, KVP_GRID_STYLE_WIDE, isShortKvpValue } from './KvpCard.js';
import { CHEVRON_STROKE_COLOR } from './select-style.js';
import { typeColumnLabel } from '../lib/manual-row.js';

// Matches FireflyAccountSelect.tsx's AccountSelectChevron — same thin-stroke
// chevron treatment (HDD-TODO #37), reused here instead of antd's bold
// DownOutlined so the Response section's toggle looks consistent with it.
export function CollapseChevron({ open }: { open: boolean }) {
  return (
    <svg
      width={15} height={15} viewBox="0 0 24 24" fill="none"
      stroke={CHEVRON_STROKE_COLOR} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"
      style={{ flexShrink: 0, transform: open ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform .15s' }}
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

interface Props {
  open: boolean;
  onClose: () => void;
  responseStatus: number | null;
  // #247: list rows omit the bodies; the modal fetches them by id on open.
  messageId: number | null;
  errorMessage: string | null;
  // Item 11 — fixed metadata rows shown above the generic response grid,
  // mirroring SmsBodyModal's "Matched type" Tag line. Optional so existing
  // callers that don't have this data in scope don't need updating.
  bankSlug?: string;
  typeName?: string | null;
  // Item 3 — combined with the transaction id parsed out of responseBody
  // to link straight to the transaction in Firefly's own web UI. Empty/
  // absent degrades to plain text (no link) rather than a broken href.
  fireflyUrl?: string;
  // HDD-TODO #2 — literal amount/balance figures for this message
  // (extractedAmount, computedBaseAmount, extractedAvailableBalance), used
  // to mask money figures embedded in free-text payload fields (e.g. a
  // descriptionTemplate that interpolated {amount} into the transaction
  // description) that a key-name-based mask alone wouldn't catch — see
  // maskJsonAmounts's own comment. Optional/omittable like bankSlug/
  // typeName above; masking degrades to key-name-only when absent.
  knownAmounts?: (string | null | undefined)[];
}

// Item 3 — Firefly's raw response body always carries the posted
// transaction's id at data.id (confirmed against a real stored response).
// Firefly's web UI transaction view lives at /transactions/show/{id} —
// distinct from the API's own links[0].uri, which is a relative form of
// the *API* self-link (rel: "self"), not a browser route, so it is not
// used here.
function parseTransactionId(responseBody: string | null): string | null {
  if (!responseBody) return null;
  try {
    const parsed = JSON.parse(responseBody) as { data?: { id?: unknown } };
    const id = parsed?.data?.id;
    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  }
}

function statusColor(status: number | null): string {
  if (status === null) return 'default';
  if (status >= 200 && status < 300) return 'success';
  if (status >= 400 || status === 0) return 'error';
  return 'warning';
}

function prettyPrint(raw: string | null): string {
  if (!raw) return '—';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

// Flattens nested objects/arrays into dot/bracket-path key-value pairs for
// the quick-glance grid — generic rather than hardcoded to Firefly's
// request or response shape, since the two are structurally very
// different (a compact ~8-field request vs. Firefly's ~60-field
// transaction echo-back, most of which is null for a simple transaction).
// Null/undefined/empty-string values are skipped so the grid stays a
// useful summary instead of a wall of empty fields.
function flattenForGrid(raw: string | null): [string, string][] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  const entries: [string, string][] = [];
  function walk(value: unknown, path: string) {
    if (value === null || value === undefined || value === '') return;
    if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, `${path}[${i}]`));
    } else if (typeof value === 'object') {
      for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
        walk(v, path ? `${path}.${key}` : key);
      }
    } else {
      entries.push([path, String(value)]);
    }
  }
  walk(parsed, '');
  return entries;
}

// The full dotted/bracketed path (e.g. "transactions[0].source_name") is
// useful but noisy as a visible label — shown on hover instead. The label
// itself is just the last path segment, snake_case/camelCase split into
// Title Case words.
function shortLabel(path: string): string {
  const lastSegment = path.split('.').pop() ?? path;
  const withoutIndex = lastSegment.replace(/\[\d+\]$/, '');
  // HDD-TODO #40 — Firefly's own external_id field is populated (opt-in,
  // see useExternalId in firefly.ts) with Ashkeeper's own message id, not
  // an id Firefly assigned — "External Id" reads as if it were Firefly's,
  // so it's relabeled here rather than left to the generic word-split
  // below. Label-only: the underlying JSON key stays external_id, since
  // that's Firefly's API field name, not ours to rename.
  if (withoutIndex === 'external_id') return 'Ashkeeper ID';
  const words = withoutIndex
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[_\s]+/)
    .filter(Boolean);
  if (words.length === 0) return lastSegment;
  return words.map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

// HDD-TODO #58 (superseded by #83) — Firefly's own "date" field (both
// request and, especially, the response's echoed transactions[0].date) is a
// full ISO datetime ("2031-07-08T00:00:00+02:00", 26 chars), not a bare
// date. #58 forced this to always span the full row so a half/third-width
// card could never clip the trailing time/offset. #83: that's no longer the
// right tradeoff — TruncatedValue (HDD-TODO #24, added after #58) already
// makes a genuinely-truncated value tap-to-reveal via a Popover rather than
// silently hiding it, so the full-row span was solving a problem that no
// longer exists and was costing the date its own dedicated row for no
// benefit. Date entries now always get a single (1-of-3) column instead.
function isDateKey(key: string): boolean {
  const lastSegment = key.split('.').pop() ?? key;
  return lastSegment.replace(/\[\d+\]$/, '') === 'date';
}

// Item 3 — when the entry is the response's transaction id (path "data.id")
// and a Firefly base URL is available, render it as a link straight to
// that transaction in Firefly's web UI instead of generic-flattened text.
function KeyValueGrid({ entries, transactionUrl }: { entries: [string, string][]; transactionUrl?: string | null }) {
  if (entries.length === 0) return null;
  return (
    <div style={KVP_GRID_STYLE_WIDE}>
      {entries.map(([key, value]) => {
        const isTransactionLink = key === 'data.id' && !!transactionUrl;
        return (
          <KvpCard
            key={key}
            label={shortLabel(key)}
            labelTitle={key}
            value={value}
            half={isDateKey(key) || isShortKvpValue(value)}
            children={isTransactionLink ? (
              <a
                href={transactionUrl!}
                target="_blank"
                rel="noopener"
                dir="auto"
                style={{
                  fontFamily: 'var(--font-mono)', fontSize: '0.8rem', color: 'var(--color-ember)',
                  whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                  display: 'block', textDecoration: 'underline',
                }}
                title={transactionUrl!}
              >
                {value}
              </a>
            ) : undefined}
          />
        );
      })}
    </div>
  );
}

function Well({ children }: { children: string }) {
  return (
    <pre
      style={{
        margin: 0,
        background: '#0a0908',
        border: '1px solid var(--color-border)',
        borderRadius: '6px',
        padding: '12px 14px',
        maxHeight: '240px',
        overflow: 'auto',
        boxShadow: 'inset 0 2px 6px rgba(0,0,0,0.5)',
        fontFamily: 'var(--font-mono)',
        fontSize: '0.8rem',
        lineHeight: '1.5',
        color: 'var(--color-text)',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
      }}
    >
      {children}
    </pre>
  );
}

export function ApiCallModal({
  open, onClose, responseStatus, messageId, errorMessage,
  bankSlug, typeName, fireflyUrl, knownAmounts = [],
}: Props) {
  const isMobile = useIsMobile();
  const swipeScopeClass = useSwipeToClose(isMobile && open, onClose); // HDD-TODO #49
  const [responseOpen, setResponseOpen] = useState(false);
  const obfuscateBalance = useBalanceObfuscation();
  const [bodies, setBodies] = useState<{ req: string | null; res: string | null }>({ req: null, res: null });
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  // Once per open / per row; cleanup drops a reply that lands after close or
  // after another row was opened.
  useEffect(() => {
    if (!open || messageId === null) return;
    let stale = false;
    setBodies({ req: null, res: null });
    setFetchError(null);
    setLoading(true);
    fetch(`/api/messages/${messageId}/api-call`)
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.text()) || `HTTP ${r.status}`);
        return r.json() as Promise<{ fireflyRequestPayload: string | null; fireflyResponseBody: string | null }>;
      })
      .then((d) => { if (!stale) setBodies({ req: d.fireflyRequestPayload, res: d.fireflyResponseBody }); })
      .catch((e) => { if (!stale) setFetchError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [open, messageId]);
  const requestPayload = bodies.req;
  const responseBody = bodies.res;

  // Transaction id parsed from the ORIGINAL (unmasked) responseBody — "data.id"
  // never matches isAmountKey and knownAmounts substrings would only ever
  // collide with it by coincidence, but parsing before masking removes any
  // doubt rather than relying on that.
  const transactionId = parseTransactionId(responseBody);
  const normalizedFireflyUrl = fireflyUrl ? normalizeFireflyUrl(fireflyUrl) : '';
  const transactionUrl = transactionId && normalizedFireflyUrl
    ? `${normalizedFireflyUrl}/transactions/show/${transactionId}`
    : null;

  // Everything rendered below (KeyValueGrid + Well, for both request and
  // response) derives from these two already-masked strings rather than
  // masking twice in two different render paths.
  const displayRequestPayload = requestPayload && obfuscateBalance
    ? maskJsonAmounts(requestPayload, knownAmounts)
    : requestPayload;
  const displayResponseBody = responseBody && obfuscateBalance
    ? maskJsonAmounts(responseBody, knownAmounts)
    : responseBody;
  // HDD-TODO #125 — the Well's fallback (no responseBody, e.g. a
  // post_failed row) rendered errorMessage completely unmasked: it's a
  // plain string, not JSON, so maskJsonAmounts (JSON.parse-or-bail) would
  // silently no-op on it. maskAmountsInText is the free-text masker
  // SmsBodyModal already uses for prose for exactly this reason. Today
  // errorMessage is FireflyPostError's "Firefly POST failed (422)" template
  // plus, since HDD-TODO #229, Firefly's own message after a colon. That
  // text is Firefly's validation prose and can quote a submitted figure, so
  // masking is now load-bearing (maskAmountsInText works on any text; pinned
  // in firefly-auth.test.ts). Before #125 it was the one value in this modal that
  // skipped masking entirely, and the Response section is collapsed by default —
  // exactly the path someone diagnosing a failed post hits first.
  const displayErrorMessage = errorMessage && obfuscateBalance
    ? maskAmountsInText(errorMessage, knownAmounts)
    : errorMessage;

  const title = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingRight: isMobile ? 0 : '32px' }}>
      <span style={{ fontFamily: 'var(--font-mono)' }}>Firefly API call</span>
      <Tag
        color={statusColor(responseStatus)}
        style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem', margin: 0 }}
      >
        {responseStatus ?? 'no response'}
      </Tag>
    </div>
  );

  const loadingBlock = <div style={{ textAlign: 'center', padding: '24px 0' }}><Spin /></div>;

  const body = (
    <>
      {(bankSlug !== undefined || typeName !== undefined) && (
        // HDD-TODO #25 — Bank/Message type as half-row KVP cards (same
        // bordered-card shape as the generic grid below) instead of an
        // inline flex/Tag pair, so they read as part of the same KVP
        // system and pick up the copy button (#26) for free.
        <div style={{ ...KVP_GRID_STYLE, marginBottom: '14px' }}>
          {bankSlug !== undefined && (
            <KvpCard
              label="Bank"
              value={typeColumnLabel({ typeName: null, bankSlug })}
              half
              children={
                <Tag color="var(--color-border)" style={{ fontFamily: 'var(--font-mono)', margin: 0 }}>
                  {typeColumnLabel({ typeName: null, bankSlug })}
                </Tag>
              }
            />
          )}
          {typeName !== undefined && (
            <KvpCard
              label="Message type"
              value={typeName ?? ''}
              half
              children={typeName ? (
                <Tag color="var(--color-ember)" style={{ fontFamily: 'var(--font-mono)', margin: 0 }}>
                  {typeName}
                </Tag>
              ) : (
                <span style={{ color: 'var(--color-muted)', fontSize: '0.85rem', fontStyle: 'italic' }}>
                  No message type matched
                </span>
              )}
            />
          )}
        </div>
      )}
      <div style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '4px 0 6px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
        Request body
      </div>
      {fetchError ? (
        <p role="alert" dir="auto" style={{ color: 'var(--color-danger)', margin: 0 }}>Could not load the API call: {fetchError}</p>
      ) : loading ? loadingBlock : (
        <>
          <KeyValueGrid entries={flattenForGrid(displayRequestPayload)} />
          <Well>{prettyPrint(displayRequestPayload)}</Well>
        </>
      )}

      <div
        onClick={() => setResponseOpen((v) => !v)}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          color: 'var(--color-muted)', fontSize: '0.75rem', margin: '18px 0 6px',
          textTransform: 'uppercase', letterSpacing: '0.04em', cursor: 'pointer',
        }}
      >
        Response
        <CollapseChevron open={responseOpen} />
      </div>
      {responseOpen && (fetchError ? null : loading ? loadingBlock : (
        <>
          <KeyValueGrid entries={flattenForGrid(displayResponseBody)} transactionUrl={transactionUrl} />
          <Well>{displayResponseBody ? prettyPrint(displayResponseBody) : (displayErrorMessage ?? '—')}</Well>
        </>
      ))}
    </>
  );

  if (isMobile) {
    return (
      <Drawer
        open={open}
        onClose={onClose}
        placement="bottom"
        title={title}
        size="85%"
        styles={{
          // colorBgElevated is intentionally translucent (rgba, 90% alpha)
          // for a centered desktop Modal dimmed by its mask — same token
          // Drawer's panel uses, so it has the identical ghosting problem
          // once flush against page content: force opaque here too.
          section: { borderRadius: '16px 16px 0 0', backgroundColor: 'var(--color-surface)' },
          body: { paddingBottom: 'calc(20px + env(safe-area-inset-bottom))' },
        }}
        classNames={{ body: swipeScopeClass }}
      >
        {body}
      </Drawer>
    );
  }

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      title={title}
      width={640}
      // HDD-TODO #87 — colorBgElevated (antd-theme.ts) is already
      // translucent (rgba, 90% alpha) but with no blur behind it, reading
      // as a slightly-off flat dark box against the page's pure #000
      // background + ember canvas rather than an intentional glass panel.
      // Local override on this Modal's own 'container' (the actual
      // .ant-modal-container element — see SmsBodyModal.tsx's identical
      // note for why it's 'container' and not 'content'), not a
      // colorBgElevated change, since that token is shared by every
      // Popover/Dropdown in the app. WebkitBackdropFilter kept for Safari,
      // which still requires the prefix.
      styles={{
        container: {
          backgroundColor: 'rgba(19, 17, 16, 0.75)',
          backdropFilter: 'blur(16px)',
          WebkitBackdropFilter: 'blur(16px)',
        },
      }}
    >
      {body}
    </Modal>
  );
}
