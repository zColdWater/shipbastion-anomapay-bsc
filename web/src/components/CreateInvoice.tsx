import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPracticeAccount, isRealAddress, linkMismatch, warmUp } from '../lib/anomapay';
import {
  EMPTY_DRAFT,
  EXAMPLE_DRAFT,
  LIMITS,
  buildInvoice,
  checkDraft,
  displayAmount,
  isAnomaPayLink,
  isoDate,
  parseAmount,
  withoutExample,
  type Currency,
  type DraftErrors,
  type DraftField,
  type Invoice,
  type InvoiceDraft,
  type PayTo,
} from '../lib/invoice';
import { clearAll, loadAll, save, storageBlocked, type SavedInvoice } from '../lib/store';
import { PAY_FROM_WALLET } from '../lib/switches';
import { WALLET_LIMIT } from '../lib/wallet';
import { InvoicePaper } from './InvoicePaper';
import { Opening } from './Opening';
import { Problem } from './ui';

const STATUS = { practice: 'Practice paid', wallet: 'Paid from a wallet', marked: 'Marked as paid' };

const ORDER: DraftField[] = ['from', 'client', 'work', 'amount', 'due', 'payTarget'];

export function CreateInvoice({ onCreated }: { onCreated: (invoice: Invoice) => void }) {
  const [draft, setDraft] = useState<InvoiceDraft>(EXAMPLE_DRAFT);
  /** The fields the person wrote in. The others may still hold the example. */
  const [typed, setTyped] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<DraftErrors>({});
  /** Which of the two ways to create an invoice is running, or failed: the button at the top or the form. */
  const [busy, setBusy] = useState<'top' | 'form' | null>(null);
  const [failed, setFailed] = useState<'top' | 'form' | null>(null);
  const form = useRef<HTMLFormElement>(null);
  useEffect(warmUp, []);

  const set = <K extends keyof InvoiceDraft>(key: K, value: InvoiceDraft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setTyped((t) => new Set(t).add(key));
    setErrors((e) => ({ ...e, [key]: undefined }));
  };

  /** Real money: what is left of the example goes, so nobody bills a client with it by accident. */
  const chooseRealAccount = () => {
    setDraft((d) => ({ ...withoutExample(d, typed), payMode: 'real' }));
    setErrors({});
  };

  const show = (found: DraftErrors): boolean => {
    setErrors(found);
    const first = ORDER.find((f) => found[f]);
    if (first) form.current?.querySelector<HTMLElement>(`#${first}`)?.focus();
    return Boolean(first);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!busy && !show(checkDraft(draft))) void create('form', draft);
  };

  const create = async (from: 'top' | 'form', draft: InvoiceDraft) => {
    setBusy(from);
    setFailed(null);
    try {
      let payTo: PayTo;
      let key: SavedInvoice['key'];
      const target = draft.payTarget.trim();
      if (draft.payMode === 'real' && isAnomaPayLink(target)) {
        const mismatch = linkMismatch(target, parseAmount(draft.amount)!, draft.currency);
        if (mismatch) return void show({ payTarget: `That link ${mismatch}. Get the right one from AnomaPay.` });
        payTo = { kind: 'link', url: target };
      } else if (draft.payMode === 'practice') {
        const account = await createPracticeAccount();
        payTo = { kind: 'practice', address: account.address };
        key = account.key;
      } else if (isRealAddress(target)) {
        payTo = { kind: 'address', address: target };
      } else {
        show({
          payTarget: /^https?:/i.test(target)
            ? 'That link isn’t from anomapay.app. Copy the request link from inside AnomaPay.'
            : /^0x[0-9a-f]{40}$/i.test(target)
              ? 'That is an ordinary wallet address, which is public. Use your AnomaPay address or request link.'
              : 'That isn’t a complete AnomaPay address. Copy it again from AnomaPay.',
        });
        return;
      }
      const invoice = buildInvoice(draft, payTo);
      save({ invoice, mine: true, ...(key ? { key } : {}) });
      onCreated(invoice);
    } catch {
      setFailed(from);
    } finally {
      setBusy(null);
    }
  };

  const field = (id: DraftField, label: string, control: ReactNode, hint?: string) => (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {control}
      {errors[id] ? (
        <p className="field-error" id={`${id}-note`}>
          {errors[id]}
        </p>
      ) : (
        hint && (
          <p className="hint" id={`${id}-note`}>
            {hint}
          </p>
        )
      )}
    </div>
  );
  const aria = (id: DraftField, hasHint = false) => ({
    id,
    'aria-invalid': errors[id] ? true : undefined,
    'aria-describedby': errors[id] || hasHint ? `${id}-note` : undefined,
  });

  const blank = !(draft.from || draft.client || draft.work || draft.amount);
  const real = draft.payMode === 'real';

  return (
    <>
      <Opening
        onTry={() => void (busy || create('top', EXAMPLE_DRAFT))}
        trying={busy === 'top'}
        failed={failed === 'top'}
      />
      <div className="split">
        <section>
          <form ref={form} onSubmit={submit} noValidate className="form">
            <div className="form-head">
              <h2>New invoice</h2>
              {/* The example is for practice only, so a real invoice can't be filled with it. */}
              {!(blank && real) && (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    setDraft((d) => ({ ...(blank ? EXAMPLE_DRAFT : EMPTY_DRAFT), payMode: d.payMode, payTarget: d.payTarget }));
                    setTyped(new Set());
                    setErrors({});
                    if (!blank) form.current?.querySelector<HTMLElement>('#from')?.focus();
                  }}
                >
                  {blank ? 'Fill in the example' : 'Clear and write your own'}
                </button>
              )}
            </div>

            <div className="two">
              {field(
                'from',
                'Your name or business',
                <input
                  {...aria('from')}
                  maxLength={LIMITS.name}
                  autoComplete="organization"
                  value={draft.from}
                  onChange={(e) => set('from', e.target.value)}
                />
              )}
              {field(
                'client',
                'Client',
                <input
                  {...aria('client')}
                  maxLength={LIMITS.name}
                  autoComplete="off"
                  value={draft.client}
                  onChange={(e) => set('client', e.target.value)}
                />
              )}
            </div>
            {field(
              'work',
              'What was the work?',
              <input
                {...aria('work')}
                maxLength={LIMITS.work}
                autoComplete="off"
                value={draft.work}
                onChange={(e) => set('work', e.target.value)}
              />
            )}
            <div className="two">
              {field(
                'amount',
                'Amount',
                <div className="amount">
                  <input
                    {...aria('amount')}
                    inputMode="decimal"
                    autoComplete="off"
                    value={draft.amount}
                    onChange={(e) => set('amount', e.target.value)}
                  />
                  <select
                    aria-label="Currency"
                    value={draft.currency}
                    onChange={(e) => set('currency', e.target.value as Currency)}
                  >
                    <option>USDC</option>
                    <option>USDT</option>
                  </select>
                </div>
              )}
              {field(
                'due',
                'Due date (optional)',
                <input
                  {...aria('due')}
                  type="date"
                  min={isoDate()}
                  value={draft.due}
                  data-empty={draft.due ? undefined : ''}
                  onChange={(e) => set('due', e.target.value)}
                />
              )}
            </div>

            <fieldset className="choices">
              <legend>Where should the money go?</legend>
              <label>
                <input
                  type="radio"
                  name="payMode"
                  checked={draft.payMode === 'practice'}
                  onChange={() => set('payMode', 'practice')}
                />
                <span>
                  <strong>Practice account</strong>
                  Try the whole flow. No real money, no sign-up.
                </span>
              </label>
              <label>
                <input
                  type="radio"
                  name="payMode"
                  checked={draft.payMode === 'real'}
                  onChange={chooseRealAccount}
                />
                <span>
                  <strong>My AnomaPay account</strong>
                  Your client pays you for real, in AnomaPay{PAY_FROM_WALLET && ' or, for small amounts, from an ordinary wallet'}.
                  {PAY_FROM_WALLET ? ' To pay in AnomaPay they' : ' They'} need an account there with money in it. Without one,
                  they sign up first, and adding the money is public.
                </span>
              </label>
            </fieldset>
            {real && !(draft.from && draft.client && draft.work && draft.amount) && (
              <p className="notice" role="status">
                <strong>This one is for real money, so the example is gone.</strong> Write your own names, work and amount
                above.
              </p>
            )}
            {real &&
              field(
                'payTarget',
                'Your AnomaPay request link or address',
                <input
                  {...aria('payTarget', true)}
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.payTarget}
                  onChange={(e) => set('payTarget', e.target.value)}
                />,
                `You get this from your account at anomapay.app.${PAY_FROM_WALLET ? ` With the address, your client can also pay up to ${WALLET_LIMIT} ${draft.currency} from an ordinary wallet (beta).` : ''}`
              )}

            {failed === 'form' && (
              <Problem title="The invoice wasn’t created">
                The payment tool didn’t load. Check your connection, then press Create invoice again. What you typed is
                still here.
              </Problem>
            )}
            <button
              type="submit"
              className="btn primary wide"
              aria-disabled={busy !== null || undefined}
              data-testid="create"
            >
              {busy === 'form' ? 'Creating…' : 'Create invoice'}
            </button>
          </form>
        </section>

        <aside className="preview" aria-label="Preview">
          <InvoicePaper
            draft
            stamp={draft.payMode === 'practice' ? 'Practice' : undefined}
            contents={{
              number: '',
              dateLabel: 'Date',
              date: isoDate(),
              from: draft.from.trim(),
              client: draft.client.trim(),
              work: draft.work.trim(),
              amount: parseAmount(draft.amount) ?? '',
              currency: draft.currency,
            }}
          />
        </aside>

        <SavedList onOpen={onCreated} />
      </div>
    </>
  );
}

function SavedList({ onOpen }: { onOpen: (invoice: Invoice) => void }) {
  const [items, setItems] = useState(() => loadAll().filter((s) => s.mine));
  const [asking, setAsking] = useState(false);

  return (
    <section className="saved" aria-labelledby="saved-title">
      <div className="form-head">
        <h2 id="saved-title">Your invoices</h2>
        {items.length > 0 && !asking && (
          <button type="button" className="link-button" onClick={() => setAsking(true)}>
            Remove all
          </button>
        )}
      </div>
      {asking && (
        <div className="ask">
          <p>
            Remove {items.length === 1 ? 'this invoice' : `all ${items.length} invoices`} from this browser? This can’t
            be undone.
          </p>
          <button
            type="button"
            className="btn"
            onClick={() => {
              clearAll();
              setItems([]);
              setAsking(false);
            }}
          >
            Remove
          </button>
          <button type="button" className="btn" onClick={() => setAsking(false)}>
            Keep
          </button>
        </div>
      )}
      {items.length === 0 ? (
        <p className="empty" data-testid="saved-empty">
          No invoices yet. The ones you create are kept in this browser only.
        </p>
      ) : (
        <ul data-testid="saved-list">
          {items.map(({ invoice, payment }) => (
            <li key={`${invoice.id}-${invoice.issued}`}>
              <button type="button" onClick={() => onOpen(invoice)}>
                <span>
                  <strong>{invoice.client}</strong>
                  <small>{invoice.number}</small>
                </span>
                <span className="right">
                  <strong>
                    {displayAmount(invoice.amount)} {invoice.currency}
                  </strong>
                  <small>
                    {payment ? STATUS[payment.kind] : 'Not paid yet'}
                  </small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {storageBlocked() && (
        <p className="hint">This browser isn’t saving data, so this list will be gone when you close the tab.</p>
      )}
    </section>
  );
}
