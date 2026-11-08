import { useState, useEffect, useMemo } from 'preact/hooks';
import { Modal, Drawer, Input, Select, DatePicker, TimePicker, Checkbox, Button, AutoComplete } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { SendOutlined, PlusOutlined, CloseOutlined } from '@ant-design/icons';
import { useIsMobile } from './useIsMobile.js';
import { useSwipeToClose } from './useSwipeToClose.js';
import { FireflyAccountSelect, type AccountFieldValue } from './FireflyAccountSelect.jsx';
import { pickedId } from './staged-accounts.js';
import { useFireflyCategories, useFireflyTags, rememberFireflyCategoryAndTags } from './useFireflyCategoriesAndTags.js';
import { parseTags } from '../lib/tags.js';
import type { ManualTxTemplate } from '../lib/manual-row.js';

// HDD-TODO #217 — hand-entered transaction (cash, no SMS) that skips the
// parser: POST /api/manual-transactions. `template` pre-fills the form (still
// fully editable); null opens it empty. Date/time always open at "now".

type Direction = 'withdrawal' | 'deposit' | 'transfer';

interface Currency { code: string; name: string; symbol: string }
interface AccountInfo { name: string; currencyCode: string | null }
interface PostResult {
  id: number;
  status: 'pending_review' | 'approved' | 'post_failed';
  error: string | null;
}

const LABEL_STYLE: preact.JSX.CSSProperties = {
  display: 'block', color: 'var(--color-label)', fontSize: '0.75rem', marginBottom: '4px',
};
// Shared grid template for the paired rows (amount/currency, date/time);
// minmax(0, 1fr) per css-grid-minwidth-auto-overflow.
const PAIR_GRID: preact.JSX.CSSProperties = {
  display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '12px',
};
const AMOUNT_RE = /^\d+(\.\d+)?$/;
const isPositiveAmount = (s: string) => AMOUNT_RE.test(s.trim()) && /[1-9]/.test(s);
const nameOf = (v: AccountFieldValue | null) => (v?.kind === 'firefly' ? v.name.trim() : '');
const toField = (name: string | null): AccountFieldValue | null => (name ? { kind: 'firefly', name } : null);

export function ManualTransactionDialog({ template, onClose }: {
  template: ManualTxTemplate | null;
  onClose: () => void;
}) {
  const isMobile = useIsMobile();
  const swipeScopeClass = useSwipeToClose(isMobile, onClose);
  const fireflyCategories = useFireflyCategories();
  const fireflyTags = useFireflyTags();

  const [direction, setDirection] = useState<Direction>(template?.direction ?? 'withdrawal');
  const [from, setFrom] = useState<AccountFieldValue | null>(() => toField(template?.fromAccount ?? null));
  const [to, setTo] = useState<AccountFieldValue | null>(() => toField(template?.toAccount ?? null));
  const [amount, setAmount] = useState(template?.amount ?? '');
  // null = follow the own-side account's currency.
  const [currency, setCurrency] = useState<string | null>(template?.currency ?? null);
  const [baseAmount, setBaseAmount] = useState('');
  const [date, setDate] = useState<Dayjs>(() => dayjs());
  const [time, setTime] = useState<Dayjs>(() => dayjs());
  const [description, setDescription] = useState(template ? (template.description || template.name) : '');
  const [category, setCategory] = useState(template?.category ?? '');
  const [tags, setTags] = useState<string[]>(() => parseTags(template?.tags ?? null));
  const [note, setNote] = useState(template?.note ?? '');
  // Checked every time the form opens (owner decision), never remembered.
  const [send, setSend] = useState(true);
  const [saveTpl, setSaveTpl] = useState(false);
  const [tplName, setTplName] = useState('');
  const [categoryFocusValue, setCategoryFocusValue] = useState('');

  const [accounts, setAccounts] = useState<AccountInfo[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PostResult | null>(null);

  // Both silently stay empty on failure: the currency Select then offers only
  // the account's own currency, and the form still submits.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/firefly-accounts')
      .then(async (r) => { if (!cancelled && r.ok) setAccounts(await r.json()); })
      .catch(() => {});
    fetch('/api/firefly-currencies')
      .then(async (r) => { if (!cancelled && r.ok) setCurrencies(await r.json()); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const fromName = nameOf(from);
  const toName = nameOf(to);
  // Own side: source for withdrawal/transfer, destination for a deposit.
  const ownName = direction === 'deposit' ? toName : fromName;
  const ownCurrency = useMemo(
    () => accounts.find((a) => a.name.toLowerCase() === ownName.toLowerCase())?.currencyCode ?? null,
    [accounts, ownName],
  );
  const effectiveCurrency = currency ?? ownCurrency;
  const foreign = currency !== null && ownCurrency !== null && currency !== ownCurrency;

  const currencyOptions = useMemo(() => {
    const codes = new Set<string>(currencies.map((c) => c.code));
    if (ownCurrency) codes.add(ownCurrency);
    if (currency) codes.add(currency);
    return [...codes].sort().map((code) => {
      const c = currencies.find((x) => x.code === code);
      return { value: code, label: c ? `${code} — ${c.name}` : code };
    });
  }, [currencies, ownCurrency, currency]);

  const canSubmit = !submitting && !result
    && !!fromName && !!toName && isPositiveAmount(amount) && !!description.trim()
    && (!foreign || isPositiveAmount(baseAmount))
    && (!saveTpl || !!tplName.trim());

  async function handleSubmit() {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/manual-transactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction,
          fromAccount: fromName,
          toAccount: toName,
          // #262 — the picked accounts' ids, so a same-named account of another kind can't be hit.
          fromAccountId: pickedId(from),
          toAccountId: pickedId(to),
          amount: amount.trim(),
          currency: foreign ? currency : null,
          baseAmount: foreign ? baseAmount.trim() : null,
          date: date.format('YYYY-MM-DD'),
          time: time.format('HH:mm'),
          description: description.trim(),
          category: category.trim() || null,
          tags: tags.length > 0 ? tags : null,
          note: note.trim() || null,
          sendToFirefly: send,
          saveAsTemplate: saveTpl ? { name: tplName.trim() } : null,
        }),
      });
      // 400/409 bodies are text/plain.
      if (!res.ok) { setError(await res.text()); return; }
      rememberFireflyCategoryAndTags(category, tags);
      setResult(await res.json());
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  }

  function changeDirection(d: Direction) {
    setDirection(d);
    setCurrency(null);
    setBaseAmount('');
  }

  const accountTypes = ['asset', 'liabilities'];
  const field = (label: string, node: preact.JSX.Element, extra?: preact.JSX.CSSProperties) => (
    <div style={{ minWidth: 0, ...extra }}>
      <label style={LABEL_STYLE}>{label}</label>
      {node}
    </div>
  );
  const pairStyle: preact.JSX.CSSProperties = isMobile ? { ...PAIR_GRID, gridTemplateColumns: 'minmax(0, 1fr)' } : PAIR_GRID;

  const outcome = result && (
    <div style={{
      background: '#0a0908', border: '1px solid var(--color-border)', borderRadius: '6px',
      padding: '12px 14px', fontSize: '0.8rem', color: 'var(--color-text)',
    }}>
      {result.status === 'approved' && <>Posted to Firefly (transaction #{result.id}).</>}
      {result.status === 'pending_review' && (
        <>Added to Review as #{result.id}{result.error ? '' : '.'}</>
      )}
      {result.status === 'post_failed' && <>Saved as #{result.id}, but posting to Firefly failed.</>}
      {result.error && (
        <div dir="auto" style={{ color: '#c05040', marginTop: '6px' }}>{result.error}</div>
      )}
    </div>
  );

  const title = <span style={{ fontFamily: 'var(--font-mono)' }}>
    {template ? `Manual transaction — ${template.name}` : 'Manual transaction'}
  </span>;

  const body = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: 0 }}>
        Enter a transaction by hand (cash, no SMS). It skips the message parser.
      </p>

      {field('Type', (
        <Select
          value={direction}
          onChange={(v: Direction) => changeDirection(v)}
          style={{ width: '100%' }}
          options={[
            { value: 'withdrawal', label: 'Withdrawal' },
            { value: 'deposit', label: 'Deposit' },
            { value: 'transfer', label: 'Transfer' },
          ]}
        />
      ))}

      {field('From account', (
        <FireflyAccountSelect
          value={from}
          onChange={(v) => { setFrom(v); if (direction !== 'deposit') { setCurrency(null); setBaseAmount(''); } }}
          placeholder="From account"
          allowCustom
          grouped
          types={direction === 'deposit' ? undefined : accountTypes}
        />
      ))}
      {field('To account', (
        <FireflyAccountSelect
          value={to}
          onChange={(v) => { setTo(v); if (direction === 'deposit') { setCurrency(null); setBaseAmount(''); } }}
          placeholder="To account"
          allowCustom
          grouped
          types={direction === 'withdrawal' ? undefined : accountTypes}
        />
      ))}

      <div style={pairStyle}>
        {field('Amount', (
          <Input
            value={amount}
            inputMode="decimal"
            placeholder="0.000"
            onChange={(e: { target: { value: string } }) => setAmount(e.target.value)}
            style={{ fontFamily: 'var(--font-mono)' }}
            status={amount && !isPositiveAmount(amount) ? 'error' : undefined}
          />
        ))}
        {field('Currency', (
          <Select
            value={effectiveCurrency ?? undefined}
            placeholder={ownName ? 'Account currency' : 'Pick an account first'}
            onChange={(v: string) => setCurrency(v)}
            options={currencyOptions}
            showSearch
            style={{ width: '100%' }}
          />
        ))}
      </div>

      {foreign && field(`Amount in ${ownCurrency} (required)`, (
        <Input
          value={baseAmount}
          inputMode="decimal"
          placeholder="0.000"
          onChange={(e: { target: { value: string } }) => setBaseAmount(e.target.value)}
          style={{ fontFamily: 'var(--font-mono)' }}
          status={baseAmount && !isPositiveAmount(baseAmount) ? 'error' : undefined}
        />
      ))}

      <div style={pairStyle}>
        {field('Date', (
          <DatePicker
            style={{ width: '100%' }}
            format="YYYY-MM-DD"
            allowClear={false}
            value={date}
            onChange={(d: Dayjs | null) => { if (d) setDate(d); }}
          />
        ))}
        {field('Time', (
          <TimePicker
            style={{ width: '100%' }}
            format="HH:mm"
            allowClear={false}
            value={time}
            onChange={(t: Dayjs | null) => { if (t) setTime(t); }}
          />
        ))}
      </div>

      {field('Description', (
        <Input value={description} dir="auto" placeholder="e.g. Tip"
          onChange={(e: { target: { value: string } }) => setDescription(e.target.value)} />
      ))}
      {field('Category', (
        <AutoComplete
          className="ak-ellipsis-input"
          value={category}
          options={fireflyCategories.map((c) => ({ value: c }))}
          onChange={(v: string) => setCategory(v)}
          onFocus={() => setCategoryFocusValue(category)}
          // Same on-focus short-circuit as the Edit popup (#168 round 7).
          filterOption={(input: string, option?: { value: string }) =>
            input === categoryFocusValue || (option?.value ?? '').toLowerCase().includes(input.toLowerCase())}
          style={{ width: '100%' }}
        />
      ))}
      {field('Tags', (
        <Select
          mode="tags"
          value={tags}
          options={fireflyTags.map((t) => ({ value: t }))}
          onChange={(v: string[]) => setTags(v)}
          style={{ width: '100%' }}
          tokenSeparators={[',']}
        />
      ))}
      {field('Note', (
        <Input.TextArea value={note} dir="auto" autoSize={{ minRows: 2, maxRows: 3 }}
          onChange={(e: { target: { value: string } }) => setNote(e.target.value)} />
      ))}

      <Checkbox checked={send} onChange={(e: { target: { checked: boolean } }) => setSend(e.target.checked)} disabled={!!result}>
        Send straight to Firefly
      </Checkbox>
      <Checkbox checked={saveTpl} onChange={(e: { target: { checked: boolean } }) => setSaveTpl(e.target.checked)} disabled={!!result}>
        Save as template
      </Checkbox>
      {saveTpl && field('Template name (required)', (
        <Input value={tplName} dir="auto" placeholder="e.g. Tip"
          onChange={(e: { target: { value: string } }) => setTplName(e.target.value)} />
      ))}

      {error && <p dir="auto" style={{ color: '#c05040', fontSize: '0.8rem', margin: 0 }}>{error}</p>}
      {outcome}

      <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
        <Button icon={<CloseOutlined />} onClick={onClose}>Close</Button>
        {!result && (
          <Button
            type="primary"
            icon={send ? <SendOutlined /> : <PlusOutlined />}
            loading={submitting}
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {send ? 'Send to Firefly' : 'Add to Review'}
          </Button>
        )}
      </div>
    </div>
  );

  if (isMobile) {
    return (
      <Drawer
        open
        onClose={onClose}
        placement="bottom"
        title={title}
        size="85%"
        styles={{
          // Opaque for the same ghosting reason as ManualMessageDialog.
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
    <Modal open onCancel={onClose} footer={null} title={title} width={560}>
      {body}
    </Modal>
  );
}
