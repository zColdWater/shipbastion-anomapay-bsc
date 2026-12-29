import { useEffect, useState } from 'react';
import { checkReceipt, type ReceiptCheck } from '../lib/anomapay';
import type { Receipt } from '../lib/receipt';
import { InvoicePaper, shortAccount } from './InvoicePaper';
import { Problem } from './ui';

export function ReceiptPage({ receipt: r }: { receipt: Receipt }) {
  const [check, setCheck] = useState<ReceiptCheck | 'loading' | 'failed'>('loading');

  useEffect(() => {
    let live = true;
    checkReceipt(r)
      .then((c) => live && setCheck(c))
      .catch(() => live && setCheck('failed'));
    return () => {
      live = false;
    };
  }, [r]);

  const done = typeof check === 'object' ? check : null;
  const good = done && done.codeMatches && done.accountMatches && done.currencyMatches;

  return (
    <div className="split">
      <section>
        <h1 tabIndex={-1} aria-live="polite" data-testid="receipt-title">
          {check === 'loading'
            ? 'Checking this receipt…'
            : check === 'failed'
              ? 'This receipt couldn’t be checked'
              : good
                ? 'This receipt hasn’t been changed'
                : 'This receipt was changed'}
        </h1>
        {check === 'failed' && (
          <Problem
            title="The checking tool didn’t load"
            action={
              <button type="button" className="btn" onClick={() => location.reload()}>
                Try again
              </button>
            }
          >
            Check your connection and try again.
          </Problem>
        )}
        {done && !good && (
          <Problem title="Don’t rely on it">
            {[
              !done.codeMatches && 'The amount or payment code',
              !done.accountMatches && 'The account that was paid',
              !done.currencyMatches && 'The currency',
            ]
              .filter(Boolean)
              .join('. ')}{' '}
            doesn’t match the payment. Ask for the original link.
          </Problem>
        )}
        {good && (
          <p className="lede">
            The amount, the currency and the account that was paid all match the payment code.
            {r.details ? ' The names, the work and the date were typed in by the sender and can’t be checked.' : ' The date can’t be checked.'}
          </p>
        )}
        <p className="notice">
          <strong>Practice receipt.</strong> No money moved, so this doesn’t show that anyone was paid.
        </p>
      </section>
      <aside className="preview always">
        <InvoicePaper
          tint="pink"
          stamp="Practice"
          title="Receipt"
          contents={{
            number: r.number,
            dateLabel: 'Paid',
            date: r.paidOn,
            from: r.details?.from ?? null,
            client: r.details?.client ?? null,
            work: r.details?.work ?? null,
            amount: r.amount,
            currency: r.currency,
            paidTo: shortAccount(r.paidTo),
          }}
        />
      </aside>
    </div>
  );
}
