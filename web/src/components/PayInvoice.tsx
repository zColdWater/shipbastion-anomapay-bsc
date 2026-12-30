import { useEffect, useState } from 'react';
import { ANOMAPAY_APP_URL } from '../../../src/constants';
import { isRealAddress, payPractice, quotePractice, requestLinkFor, type PracticeQuote } from '../lib/anomapay';
import { displayAmount, displayDate, isoDate, type Invoice } from '../lib/invoice';
import { find, save, type Payment } from '../lib/store';
import { invoiceContents } from './contents';
import { InvoicePaper } from './InvoicePaper';
import { PayFromWallet } from './PayFromWallet';
import { CopyButton, Problem } from './ui';

export function PayInvoice({ invoice, onPaid }: { invoice: Invoice; onPaid: (payment: Payment) => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<'load' | 'address' | 'other' | null>(null);
  const [quote, setQuote] = useState<PracticeQuote | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { payTo } = invoice;

  // Build the practice payment first, so its fee and total are on the screen before Pay is pressed.
  useEffect(() => {
    if (payTo.kind !== 'practice') return;
    let current = true;
    void (async () => {
      let failure: 'load' | 'address' | 'other' = 'load';
      try {
        const good = await isRealAddress(payTo.address);
        failure = good ? 'other' : 'address';
        if (!good) throw new Error('bad address');
        const next = await quotePractice(invoice);
        if (current) setQuote(next);
      } catch {
        if (current) setProblem(failure);
      }
    })();
    return () => {
      current = false;
    };
  }, [invoice, payTo, attempt]);
  const total = `${displayAmount(invoice.amount)} ${invoice.currency}`;
  const late = invoice.due !== undefined && invoice.due < isoDate();

  const finish = (payment: Payment) => {
    const saved = find(invoice);
    save({ ...(saved ?? { invoice, mine: false }), payment });
    onPaid(payment);
  };

  const pay = async () => {
    if (!quote || busy) return;
    setBusy(true);
    try {
      finish(await payPractice(invoice, quote, find(invoice)?.key));
    } catch {
      setQuote(null); // A payment is handed over once. Trying again builds a new one.
      setProblem('other');
    } finally {
      setBusy(false);
    }
  };
  const tryAgain = () => {
    setProblem(null);
    setAttempt((n) => n + 1);
  };

  return (
    <div className="split pay">
      <section>
        <h1 tabIndex={-1}>{invoice.from} sent you an invoice</h1>
        <p className="lede">
          {late ? `This was due on ${displayDate(invoice.due!)}. ` : ''}
          Pay through AnomaPay and the public won’t see who you paid, how much, or what for.
        </p>

        {payTo.kind === 'practice' && (
          <>
            {!problem && (
              <button
                type="button"
                className="btn primary wide"
                onClick={() => void pay()}
                aria-disabled={busy || !quote || undefined}
                data-testid="pay"
              >
                {busy ? 'Paying…' : quote ? `Pay ${total} privately` : 'Getting the payment ready…'}
              </button>
            )}
            <div aria-live="polite">
              {quote && (
                <p className="hint" data-testid="practice-total">
                  With a made-up fee of {displayAmount(quote.fee)}, {displayAmount(quote.total)} {invoice.currency}{' '}
                  leaves the practice balance.
                </p>
              )}
            </div>
            <p className="hint">
              <strong>Demo mode.</strong> This is a practice payment: no real money moves and nothing is sent to BNB
              Chain.
            </p>
          </>
        )}

        {payTo.kind === 'link' && (
          <>
            <a className="btn primary wide" href={payTo.url} target="_blank" rel="noopener noreferrer">
              Pay {total} in AnomaPay
            </a>
            <p className="hint">
              AnomaPay opens in a new tab. Check that it asks for {total}. It shows the fee before you confirm.
            </p>
          </>
        )}

        {payTo.kind === 'address' && <PayAddress invoice={invoice} address={payTo.address} total={total} />}

        {payTo.kind !== 'practice' && (
          <>
            <button
              type="button"
              className="btn wide"
              onClick={() => finish({ kind: 'marked', paidOn: isoDate() })}
              data-testid="mark-paid"
            >
              I’ve paid it
            </button>
            <p className="hint">Only pay if you were expecting this. Anyone can make an invoice link.</p>
          </>
        )}

        <PayFromWallet invoice={invoice} onPaid={onPaid} />

        {(problem === 'load' || problem === 'other') && (
          <Problem
            title="Nothing was paid"
            action={
              <button type="button" className="btn" onClick={tryAgain}>
                Try again
              </button>
            }
          >
            {problem === 'load'
              ? 'The payment tool didn’t load. Check your connection and try again.'
              : 'The practice payment didn’t pass its own checks. Try again, or make a new invoice.'}
          </Problem>
        )}
        {problem === 'address' && (
          <Problem title="Nothing was paid">
            The account on this invoice isn’t valid. Ask {invoice.from} to make a new invoice.
          </Problem>
        )}
      </section>
      <aside className="preview always">
        <InvoicePaper
          contents={invoiceContents(invoice)}
          stamp={payTo.kind === 'practice' ? 'Practice' : undefined}
        />
      </aside>
    </div>
  );
}

/** One button when AnomaPay can fill everything in, and the same details to copy when it can't. */
function PayAddress({ invoice, address, total }: { invoice: Invoice; address: string; total: string }) {
  const link = requestLinkFor(invoice, address);
  const copy = (
    <ol className="steps-list">
      <li>
        <span>Copy the account to pay.</span>
        <CopyButton text={address} label="Copy account" what="Account to pay" />
      </li>
      <li>
        <span>
          Copy the amount: <code>{total}</code>
        </span>
        <CopyButton text={invoice.amount} label="Copy amount" what="Amount" />
      </li>
      <li>
        <span>Send it from your AnomaPay account on BNB Chain. The fee is shown before you confirm.</span>
        <a className={link ? 'btn' : 'btn primary'} href={ANOMAPAY_APP_URL} target="_blank" rel="noopener noreferrer">
          Open AnomaPay
        </a>
      </li>
    </ol>
  );
  return (
    <>
      {link && (
        <>
          <a className="btn primary wide" href={link} target="_blank" rel="noopener noreferrer" data-testid="pay-in-app">
            Pay {total} in AnomaPay
          </a>
          <p className="hint">
            AnomaPay opens in a new tab with the account and the amount filled in. It shows the fee before you confirm.
          </p>
        </>
      )}
      <p className="account">
        The account to pay starts with <code>{address.slice(0, 10)}</code> and ends with{' '}
        <code>{address.slice(-10)}</code>. Compare both wherever AnomaPay shows an account.
      </p>
      {link ? (
        <details className="fallback">
          <summary>AnomaPay didn’t fill it in?</summary>
          {copy}
        </details>
      ) : (
        copy
      )}
    </>
  );
}
