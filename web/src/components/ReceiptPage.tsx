import { useEffect, useState } from 'react';
import { checkSettlement, type Settlement } from '../../../src/settlement';
import type { ChainMatch, CodeCheck } from '../../../src/paymentReceipt';
import { checkReceipt, matchReceipt } from '../lib/anomapay';
import { displayAmount } from '../lib/invoice';
import type { Receipt } from '../lib/receipt';
import { loadAll } from '../lib/store';
import { PAY_FROM_WALLET } from '../lib/switches';
import { sealOf } from '../lib/wallet';
import { moment } from './ChainCheck';
import { InvoicePaper, shortAccount } from './InvoicePaper';
import { Problem } from './ui';

export function ReceiptPage({ receipt: r }: { receipt: Receipt }) {
  const [check, setCheck] = useState<CodeCheck | 'loading' | 'failed'>('loading');
  const [found, setFound] = useState<{ match: ChainMatch; settlement: Settlement } | null>(null);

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
              : !good
                ? 'This receipt was changed'
                : found?.match === 'paid'
                  ? 'This invoice was paid'
                  : found
                    ? 'This receipt doesn’t show a payment'
                    : 'This receipt hasn’t been changed'}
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
            What doesn’t match the payment:{' '}
            {[
              !done.codeMatches && 'the amount or the payment code',
              !done.accountMatches && 'the account',
              !done.currencyMatches && 'the currency',
            ]
              .filter(Boolean)
              .join(', ')}
            . Ask for the original link.
          </Problem>
        )}
        {good && !found && (
          <p className="lede">
            The amount, the currency and the account all match the payment code.
            {r.details ? ' The names, the work and the date were typed in by the sender and can’t be checked.' : ' The date can’t be checked.'}
          </p>
        )}
        {PAY_FROM_WALLET && good && r.chain && <OnChain receipt={r} found={found} onFound={setFound} />}
        {!r.chain && (
          <p className="notice">
            <strong>Practice receipt.</strong> No money moved, so this doesn’t show that anyone was paid.
          </p>
        )}
      </section>
      <aside className="preview always">
        <InvoicePaper
          tint="pink"
          stamp={r.chain ? (found?.match === 'paid' ? 'Paid' : undefined) : 'Practice'}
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

/** Looks for the payment in the public record of its transaction. Runs only when asked. */
function OnChain({
  receipt: r,
  found,
  onFound,
}: {
  receipt: Receipt;
  found: { match: ChainMatch; settlement: Settlement } | null;
  onFound: (found: { match: ChainMatch; settlement: Settlement } | null) => void;
}) {
  const [state, setState] = useState<'idle' | 'busy' | 'offline'>('idle');
  const amount = `${displayAmount(r.amount)} ${r.currency}`;

  const look = async () => {
    if (state === 'busy') return;
    setState('busy');
    try {
      const settlement = await checkSettlement(r.chain!.hash!);
      onFound({ match: matchReceipt(r, settlement), settlement });
      setState('idle');
    } catch {
      setState('offline');
    }
  };

  if (found?.match === 'paid') {
    const { settlement: s } = found;
    const mine = loadAll().find((saved) => saved.mine && sealOf(saved.invoice) === r.chain!.seal)?.invoice;
    return (
      <div className="answer" data-testid="receipt-result">
        <div>
          <strong>
            {amount} reached the account on this receipt{s.timeIso && ` on ${moment(s.timeIso)}`}.
          </strong>
          <p>
            It starts with <code>{r.paidTo.slice(0, 10)}</code> and ends with <code>{r.paidTo.slice(-10)}</code>.
            {mine
              ? ` It’s for ${mine.number}, the invoice you made for ${mine.client}.`
              : ' Make sure that it’s your account.'}
          </p>
          <p className="hint">
            This page found the payment and invoice {r.number} in block {s.blockNumber} on BNB Chain.{' '}
            <a href={s.bscScanUrl} target="_blank" rel="noopener noreferrer">
              See what the public sees
            </a>
          </p>
        </div>
      </div>
    );
  }
  return (
    <>
      {found && (
        <Problem title="Don’t count this as paid">
          {
            {
              'not-found': 'BNB Chain has no record of the transaction. If it was just made, try again in a few minutes.',
              failed: 'The transaction failed, so no money arrived.',
              'other-transaction': 'The transaction is real, but this payment isn’t in it.',
              'other-invoice': 'The payment is real, but it was made for another invoice or from another wallet.',
              changed: 'The amount, the currency or the account was changed.',
            }[found.match]
          }
        </Problem>
      )}
      {state === 'offline' && (
        <Problem title="Couldn’t reach BNB Chain">Nothing was checked. Try again in a minute.</Problem>
      )}
      <div className="actions">
        <button type="button" className="btn primary" onClick={() => void look()} aria-disabled={state === 'busy' || undefined} data-testid="receipt-check">
          {state === 'busy' ? 'Asking BNB Chain…' : 'Check that it was paid'}
        </button>
      </div>
      <p className="hint">This asks a public BNB Chain node about the transaction. The receipt isn’t sent.</p>
    </>
  );
}
