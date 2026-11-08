import { Modal, Drawer, Tag, Button } from 'antd';
import { AimOutlined, CloseOutlined } from '@ant-design/icons';
import { useIsMobile } from './useIsMobile.js';
import { useSwipeToClose } from './useSwipeToClose.js';
import { useBalanceObfuscation } from './useBalanceObfuscation.js';
import { maskAmount, maskAmountsInText, maskJsonAmounts } from '../lib/obfuscate.js';
import { KvpCard, KVP_GRID_STYLE, KVP_GRID_STYLE_WIDE, isShortKvpValue } from './KvpCard.js';

interface Props {
  open: boolean;
  onClose: () => void;
  // HDD-TODO #53 — Ashkeeper's own message id, shown as a chip in the title
  // row regardless of whether the message has been posted to Firefly yet
  // (ApiCallModal's "Ashkeeper ID" KVP row only exists once a request has
  // actually been sent, since it's read out of the request/response JSON —
  // this is the same underlying id, sourced directly from the row instead).
  messageId: number;
  smsBody: string | null;
  rawPayload?: string | null;
  // Item #10 — top-right button in the title area, mirroring ApiCallModal's
  // justifyContent: space-between title pattern. Only rendered when passed;
  // the sole current caller (IncomingMessageToast) only passes it when the
  // message's status maps to a table on the page currently open — jumping
  // to a row on a different page isn't supported (no cross-page nav here).
  onJumpToRow?: () => void;
  // HDD-TODO #86 — mirrors ApiCallModal's own "Bank" KvpCard (its Bank +
  // Message type sit side-by-side in the same fixed metadata row); this
  // modal never had a Bank card in any caller at all, not only History as
  // the ticket described — dispatched as a History-only gap, but tracing
  // through all 4 callers (Review/History/Triage/Ignored) found none of
  // them wired it up. Fixed for all 4 rather than just History.
  bankSlug?: string;
  // Parsed/matched fields — optional since not every future caller may have
  // them, but all 4 current callers (Review/History/Triage/Ignored tables)
  // do. typeName is null (not undefined) when the message is unmatched
  // (in triage); undefined means the caller doesn't supply matched-type
  // data at all, in which case the section is omitted rather than showing
  // a misleading "no match" line.
  typeName?: string | null;
  // HDD-TODO #82 — replaces the "MANUAL" Tag that used to sit in the
  // Message Type column of every table (Review/History/Triage/Ignored).
  // Optional, same reasoning as typeName: not every future caller may pass
  // it. Humanized to a full label (Webhook/Bulk import/Manual entry) rather
  // than only showing something when the value is 'manual' — the other two
  // sources were previously invisible in the UI entirely, which reads as an
  // odd omission once this is a KVP card sitting right next to Matched type.
  // Typed as a bare string, not the narrower union, because every caller's
  // own Message interface already declares `source: string` (mirroring the
  // db column's actual enum loosely) rather than the 3-value union —
  // narrowing just this prop would fight those without fixing anything.
  source?: string;
  extractedAmount?: string | null;
  extractedCurrency?: string | null;
  extractedCard?: string | null;
  extractedFromAccount?: string | null;
  extractedToAccount?: string | null;
  extractedDate?: string | null;
  extractedTime?: string | null;
  // HDD-TODO #2 — not surfaced as its own ParsedFieldsGrid row (it never
  // was, pre-existing gap unrelated to this change), but needed here so the
  // obfuscation toggle can mask its literal occurrence inline in the raw
  // SMS body prose below.
  extractedAvailableBalance?: string | null;
  // Phase B — raw JSON text from messages.token_values
  // (`{"<name>":"<value>"}`), or null when the type has no token spans /
  // hasn't been classified yet. Parsed defensively below (never assume a
  // stored value round-trips as valid JSON).
  tokenValues?: string | null;
}

// Phase B — messages.token_values is stored as JSON.stringify'd
// text (same convention as rawPayload); parsed defensively since it's a
// stored value, not a value this component itself just produced.
function parseTokenValues(raw: string | null | undefined): [string, string][] {
  if (!raw) return [];
  try {
    const obj = JSON.parse(raw) as Record<string, string>;
    return Object.entries(obj);
  } catch {
    return [];
  }
}

// The stored rawPayload is already valid JSON text (JSON.stringify(payload)
// at ingest time) — re-parsing and re-stringifying here just adds the
// indentation, it never needs to recover from malformed input.
function formatRawPayload(rawPayload: string): string {
  try {
    return JSON.stringify(JSON.parse(rawPayload), null, 2);
  } catch {
    return rawPayload;
  }
}

// Compact key-value grid for the fields actually extracted from the
// message — mirrors ApiCallModal.tsx's KeyValueGrid visual style for
// consistency, but the entries here are a fixed, human-labeled list
// rather than a generic flattened JSON tree.
function ParsedFieldsGrid({ entries }: { entries: [string, string][] }) {
  if (entries.length === 0) return null;
  return (
    <div style={{ ...KVP_GRID_STYLE_WIDE, marginBottom: '14px' }}>
      {entries.map(([label, value]) => (
        // HDD-TODO #58 (superseded by #83) — Date used to always get the
        // full row so a longer time/offset value could never be clipped by
        // a narrow column; TruncatedValue's tap-to-reveal Popover (#24,
        // added after #58) already covers that case, so #83 gives Date a
        // single (1-of-3) column like everything else instead.
        <KvpCard key={label} label={label} value={value} half={label === 'Date' || isShortKvpValue(value)} />
      ))}
    </div>
  );
}

// HDD-TODO bug fix — shared style for every Tag rendered as a KvpCard's
// custom `children` in the Bank/Matched-type/Source metadata block below.
// These KvpCards are hardcoded `half` width (unlike ParsedFieldsGrid, which
// picks half/full per value length via isShortKvpValue), so any Tag whose
// text content is wider than that half column previously rendered at full
// content width with no clipping at all — visually escaping the KvpCard's
// bordered/background "well". antd's Tag has no built-in max-width, so this
// caps it at the parent's width and ellipsizes overflow instead.
const KVP_TAG_STYLE: preact.JSX.CSSProperties = {
  fontFamily: 'var(--font-mono)',
  margin: 0,
  display: 'inline-block',
  maxWidth: '100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  verticalAlign: 'top',
};

const SOURCE_LABEL: Record<string, string> = {
  webhook: 'Webhook',
  bulk_import: 'Bulk import',
  manual: 'Manual entry',
  manual_tx: 'Manual transaction', // HDD-TODO #217
};

// Falls back to the raw value itself for anything not in the map above,
// rather than silently rendering "undefined" — defensive since `source` is
// a bare string prop (see the Props interface comment on it).
function sourceLabel(source: string): string {
  return SOURCE_LABEL[source] ?? source;
}

// HDD-TODO #85 — the desktop (Modal) path renders its own close button
// instead of relying on antd's default `closable` icon. antd's default is
// absolutely positioned using a *computed* header height (fontSize/
// lineHeight/padding tokens), not the actual rendered height of our custom
// header row below — the two only coincide by chance, which is exactly why
// the X ended up visually "wonky" (misaligned) before this rewrite. Putting
// a real button inside the header row's own flex layout means its position
// is never guesswork. Mirrors KvpCard.tsx's CopyButton sizing/hover
// treatment for a consistent small-icon-button feel.
function HeaderCloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Close"
      title="Close"
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        width: '26px', height: '26px', flexShrink: 0, padding: 0,
        border: 'none', borderRadius: '4px', background: 'transparent',
        color: 'var(--color-muted)', cursor: 'pointer', fontSize: '14px',
      }}
    >
      <CloseOutlined />
    </button>
  );
}

export function SmsBodyModal({
  open, onClose, messageId, smsBody, rawPayload, onJumpToRow,
  bankSlug, typeName, source, extractedAmount, extractedCurrency, extractedCard,
  extractedFromAccount, extractedToAccount, extractedDate, extractedTime,
  extractedAvailableBalance, tokenValues,
}: Props) {
  const isMobile = useIsMobile();
  const swipeScopeClass = useSwipeToClose(isMobile && open, onClose); // HDD-TODO #49
  const obfuscateBalance = useBalanceObfuscation();
  // Known literal amount/balance substrings for this message — both are
  // verbatim regex capture-group text out of the body itself (see
  // obfuscate.ts's own comment), so an exact-substring replace is precise
  // and never touches an account/card number or date in the same text.
  const knownAmounts = [extractedAmount, extractedAvailableBalance];

  // HDD-TODO #85 — rewrite of what used to be a single `title` block shared
  // (via the Modal/Drawer `title` prop) between desktop and mobile. Two
  // separate bugs traced back to that sharing:
  //   (a) the #54 divider (borderBottom/paddingBottom below) duplicated
  //       antd's own built-in Drawer header border — `.ant-drawer-header`
  //       always renders one (colorSplit), regardless of theme, unlike
  //       Modal's header which has none in this app's non-wireframe theme.
  //       Two dividers stacked on mobile is the "wrongly also appears in
  //       mobile" bug.
  //   (b) the close (X) button on desktop is antd's default `closable`
  //       icon, absolutely positioned from a *computed* modalHeaderHeight
  //       token (fontSize/lineHeight/padding), not the actual rendered
  //       height of this custom header row — the two only lined up by
  //       coincidence, hence "wonky" placement. Drawer's own close button
  //       isn't affected (it's laid out inline in the header flex row, not
  //       absolutely positioned), which is why this half of the bug was
  //       desktop-only.
  // Fix: build the header's inner content once (headerInner), then two
  // deliberately different wrappers — mobileTitle (passed to Drawer's own
  // `title`, no custom divider, no custom close button, since Drawer
  // supplies both) and desktopHeader (rendered as a literal Modal child
  // alongside a full-bleed divider and Modal's own `closable={false}`, with
  // our own HeaderCloseButton living in the same flex row as everything
  // else — "everything within the header div", not split across a
  // custom title and an antd-positioned button bolted on separately).
  const headerInner = (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
      <span style={{ fontFamily: 'var(--font-mono)' }}>SMS</span>
      {/* HDD-TODO #53 — Ashkeeper's own id, shown regardless of Firefly
          post status, styled like the HTTP-status Tag in ApiCallModal's
          title. Chip text is "#<id>" — a product-judgment call (the
          ticket didn't specify exact wording), flagged in the task report
          rather than resolved silently. */}
      <span style={{ color: 'var(--color-muted)' }}>•</span>
      <Tag style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem', margin: 0 }} color="var(--color-border)">
        #{messageId}
      </Tag>
    </div>
  );

  const mobileTitle = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
      {headerInner}
      {onJumpToRow && (
        <Button size="small" icon={<AimOutlined />} onClick={onJumpToRow}>
          Jump to row
        </Button>
      )}
    </div>
  );

  const desktopHeader = (
    <div
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px',
        padding: '20px 24px 14px',
      }}
    >
      {headerInner}
      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
        {onJumpToRow && (
          <Button size="small" icon={<AimOutlined />} onClick={onJumpToRow}>
            Jump to row
          </Button>
        )}
        <HeaderCloseButton onClick={onClose} />
      </div>
    </div>
  );

  const parsedEntries = ([
    ['Amount', extractedAmount ? (obfuscateBalance ? maskAmount(extractedAmount) : extractedAmount) : extractedAmount],
    ['Currency', extractedCurrency],
    ['Card', extractedCard],
    ['From Account', extractedFromAccount],
    ['To Account', extractedToAccount],
    ['Date', extractedDate],
    ['Time', extractedTime],
  ] as [string, string | null | undefined][]).filter(
    (pair): pair is [string, string] => !!pair[1],
  );

  // Phase B — captured dynamic-token values, kept as a separate
  // grid from parsedEntries above rather than merged into it: the 7
  // semantic entries are a fixed, always-the-same-order list regardless of
  // message type, but tokenEntries varies per type (a type with no tokens
  // renders nothing here at all, per the task's "don't invent a new
  // always-on column" instruction). Empty captures are dropped (a token
  // shape like `\d*` can match ""), mirroring the `!!pair[1]` filter the
  // semantic parsedEntries grid applies — otherwise a blank-valued row
  // renders with a label and no value.
  const tokenEntries = parseTokenValues(tokenValues).filter(pair => !!pair[1]);

  const content = (
    <>
      <pre
        dir="auto"
        style={{
          margin: '0 0 14px',
          background: '#0a0908',
          border: '1px solid var(--color-border)',
          borderRadius: '6px',
          padding: '12px 14px',
          maxHeight: '320px',
          overflow: 'auto',
          boxShadow: 'inset 0 2px 6px rgba(0,0,0,0.5)',
          // HDD-TODO #80/revised — SMS body text uses the user's chosen
          // Arabic font (--font-arabic), not app-wide (see global.css's
          // .ak-sms-text/--font-arabic comment).
          fontFamily: 'var(--font-arabic), var(--font-sans), var(--font-arabic-fallback)',
          fontWeight: 'var(--font-weight-arabic, 400)',
          fontSize: '0.9rem',
          lineHeight: '1.6',
          color: 'var(--color-text)',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
        }}
      >
        {smsBody ? (obfuscateBalance ? maskAmountsInText(smsBody, knownAmounts) : smsBody) : '—'}
      </pre>
      <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '0 0 6px' }}>
        Resolved fields
      </p>
      {(bankSlug !== undefined || typeName !== undefined || source !== undefined) && (
        // HDD-TODO #25 — same half-row KVP card treatment as ApiCallModal's
        // Bank/Message type block, for the same reason: consistent shape,
        // free copy button (#26). HDD-TODO #86 adds a third possible card
        // (Bank) to what used to max out at 2 (Matched type, Source) — a
        // literal KVP_GRID_STYLE (2 columns) would wrap a 3rd card onto its
        // own half-empty row, so this switches to 3 columns whenever
        // bankSlug is actually supplied. Kept as a local override rather
        // than reusing the imported KVP_GRID_STYLE_WIDE constant, per
        // HDD-TODO #59's own note that this fixed metadata block is
        // deliberately not folded into the generic dynamic-entry grid.
        <div style={{ ...KVP_GRID_STYLE, ...(bankSlug !== undefined && { gridTemplateColumns: 'repeat(3, 1fr)' }), marginBottom: '14px' }}>
          {bankSlug !== undefined && (
            <KvpCard
              label="Bank"
              value={bankSlug}
              half
              children={
                <Tag color="var(--color-border)" style={KVP_TAG_STYLE} title={bankSlug}>
                  {bankSlug}
                </Tag>
              }
            />
          )}
          {typeName !== undefined && (
            <KvpCard
              label="Matched type"
              value={typeName ?? ''}
              half
              children={typeName ? (
                // Bug: this Tag had no width constraint of its own, so a
                // type name too long for the "half" (1-of-2/3 column) width
                // this KvpCard is hardcoded to (unlike ParsedFieldsGrid,
                // which picks half/full via isShortKvpValue) rendered at its
                // full content width and spilled past the KvpCard's own
                // bordered/background "well" rather than respecting it.
                // Repro'd on a real message ("Settle Credit Card", 19 chars).
                // KVP_TAG_STYLE below caps the Tag at its container's width
                // and ellipsizes instead of overflowing; `title` restores a
                // hover way to read the full value now that the text itself
                // may be clipped.
                <Tag color="var(--color-ember)" style={KVP_TAG_STYLE} title={typeName}>
                  {typeName}
                </Tag>
              ) : (
                <span style={{ color: 'var(--color-muted)', fontSize: '0.85rem', fontStyle: 'italic' }}>
                  No message type matched
                </span>
              )}
            />
          )}
          {source !== undefined && (
            <KvpCard
              label="Source"
              value={sourceLabel(source)}
              half
              children={
                <Tag color="var(--color-border)" style={KVP_TAG_STYLE} title={sourceLabel(source)}>
                  {sourceLabel(source)}
                </Tag>
              }
            />
          )}
        </div>
      )}
      <ParsedFieldsGrid entries={parsedEntries} />
      {tokenEntries.length > 0 && (
        <>
          <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '0 0 6px' }}>
            Captured tokens
          </p>
          <ParsedFieldsGrid entries={tokenEntries} />
        </>
      )}
      <p style={{ color: 'var(--color-muted)', fontSize: '0.75rem', margin: '14px 0 6px' }}>
        Raw webhook payload
      </p>
      <pre
        style={{
          margin: 0,
          background: '#0a0908',
          border: '1px solid var(--color-border)',
          borderRadius: '6px',
          padding: '12px 14px',
          maxHeight: '220px',
          overflow: 'auto',
          boxShadow: 'inset 0 2px 6px rgba(0,0,0,0.5)',
          fontFamily: 'var(--font-mono)',
          fontSize: '0.8rem',
          lineHeight: '1.6',
          color: 'var(--color-text)',
        }}
      >
        {rawPayload
          ? (obfuscateBalance ? formatRawPayload(maskJsonAmounts(rawPayload, knownAmounts)) : formatRawPayload(rawPayload))
          : 'No raw payload recorded for this message.'}
      </pre>
    </>
  );

  if (isMobile) {
    return (
      <Drawer
        open={open}
        onClose={onClose}
        placement="bottom"
        size="85%"
        title={mobileTitle}
        styles={{
          // .ant-drawer-section carries the panel background (colorBgElevated,
          // a translucent rgba token fine for a centered Modal dimmed by its
          // mask). A bottom sheet sits flush against page content with no
          // dimming gap, so that same translucency lets the row behind it
          // bleed through — force opaque here, same fix ApiCallModal's Modal
          // needed on styles.container. See
          // .claude/skills/antd-modal-mobile-bottom-sheet/SKILL.md.
          section: {
            backgroundColor: 'var(--color-surface)',
            borderRadius: '16px 16px 0 0',
            overflow: 'hidden',
          },
          body: {
            paddingBottom: 'calc(20px + env(safe-area-inset-bottom))',
          },
        }}
        classNames={{ body: swipeScopeClass }}
      >
        {content}
      </Drawer>
    );
  }

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      closable={false}
      width={520}
      centered
      style={{ marginTop: -60 }}
      // HDD-TODO #85 — 'container' (not 'content' — no such semantic key on
      // Modal; @rc-component/dialog's SemanticName is 'header' | 'body' |
      // 'footer' | 'container' | 'title' | 'wrapper' | 'mask' | 'close') is
      // the actual .ant-modal-container element carrying antd's default
      // contentPadding token. Zeroed out so desktopHeader/the divider/the
      // content wrapper below own 100% of their own padding instead of
      // sharing one inherited box — that's what lets the divider span the
      // full modal width edge-to-edge rather than stopping short by
      // whatever contentPadding happened to resolve to (that token scales
      // with the user's font-size setting, see antd-theme.ts, so hardcoding
      // a negative-margin offset to counteract it would silently drift).
      // overflow: 'hidden' added alongside — antd's own container CSS never
      // clips overflow itself, relying on its default padding to keep
      // square-cornered children away from the rounded corners. With that
      // padding now zero, desktopHeader's square top corners would poke
      // past the modal's rounded ones without this (same fix the Drawer
      // path below already applies to its own 'section' key).
      // HDD-TODO #87 — backgroundColor/backdropFilter: colorBgElevated
      // (antd-theme.ts) is already translucent (rgba, 90% alpha) but with
      // no blur behind it, which read as a slightly-off flat dark box
      // rather than an intentional glass panel, especially against the
      // page's own pure #000 background + ember canvas. Local override
      // here (not a colorBgElevated change) since that token is shared by
      // every Popover/Dropdown in the app — scoped to just this Modal's
      // own container so it doesn't ripple into unrelated surfaces.
      // -webkit- prefix kept for Safari, which still requires it for
      // backdrop-filter.
      styles={{
        container: {
          padding: 0,
          overflow: 'hidden',
          backgroundColor: 'rgba(19, 17, 16, 0.75)',
          backdropFilter: 'blur(16px)',
          WebkitBackdropFilter: 'blur(16px)',
        },
      }}
    >
      {desktopHeader}
      <div style={{ borderBottom: '1px solid var(--color-border)' }} />
      <div style={{ padding: '14px 24px 20px' }}>
        {content}
      </div>
    </Modal>
  );
}
