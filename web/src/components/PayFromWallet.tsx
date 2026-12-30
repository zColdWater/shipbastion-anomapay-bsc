import { useState } from 'react';
import type { WalletStep } from '../../../src/walletPayment';
import { displayAmount, type Invoice } from '../lib/invoice';
import { find, save, type Payment } from '../lib/store';
import {
  WALLET_LIMIT,
  lookAgain,
  payQuote,
  quoteFromWallet,
  walletAllowed,
  whyStopped,
  type WalletPayment,
  type WalletQuote,
} from '../lib/wallet';
import { shortAccount } from './InvoicePaper';
import { Problem } from './ui';

const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { timeStyle: 'short' });

/** Pays an invoice from an ordinary wallet, for clients without an AnomaPay account. Real money, small amounts. */
export function PayFromWallet({ invoice, onPaid }: { invoice: Invoice; onPaid: (payment: Payment) => void }) {
  const [quote, setQuote] = useState<WalletQuote | null>(null);
  const [step, setStep] = useState<'connect' | WalletStep | null>(null);
  const [problem, setProblem] = useState<{ title: string; text: string } | null>(null);
  const allowed = walletAllowed(invoice);
  if (!allowed) return null;
  const total = `${displayAmount(invoice.amount)} ${invoice.currency}`;

  const keep = (payment: WalletPayment | null) =>
    save({ ...(find(invoice) ?? { invoice, mine: false }), payment: payment ?? undefined });

  const connect = async () => {
    if (step) return;
    setStep('connect');
    setProblem(null);
    try {
      setQuote(await quoteFromWallet(invoice));
    } catch (err) {
      setProblem(whyStopped(err, invoice));
    } finally {
      setStep(null);
    }
  };

  const pay = async () => {
    if (!quote || step) return;
    setProblem(null);
    try {
      const paid = await payQuote(invoice, quote, { step: setStep, keep });
      keep(paid);
      onPaid(paid);
    } catch (err) {
      const waiting = find(invoice)?.payment;
      if (waiting) return onPaid(waiting); // Handed over, no answer: the next screen says not to pay twice.
      setQuote(null); // A payment is handed over once. Trying again builds a new one.
      setProblem(whyStopped(err, invoice));
    } finally {
      setStep(null);
    }
  };

  const busy = {
    connect: 'Connecting…',
    approve: `Allow ${total} in your wallet…`,
    approving: 'Waiting for BNB Chain…',
    sign: 'Confirm the payment in your wallet…',
    send: 'AnomaPay is making the payment…',
  };

  return (
    <section className="from-wallet" aria-labelledby="from-wallet">
      <h2 id="from-wallet">
        Pay from your wallet <span className="tag">Beta</span>
      </h2>
      {allowed === 'too-much' ? (
        <p className="hint">
          Without an AnomaPay account, a client can pay up to {WALLET_LIMIT} {invoice.currency} straight from an ordinary
          wallet. This invoice is above that.
        </p>
      ) : (
        <>
          {!quote && (
            <p className="hint">
              No AnomaPay account needed. This pays with real money, up to {WALLET_LIMIT} {invoice.currency}. You see the
              fee and what stays public before you agree to anything.
            </p>
          )}
          {quote && (
            <dl className="terms" data-testid="wallet-terms">
              <div>
                <dt>From</dt>
                <dd>
                  <code>{shortAccount(quote.payment.wallet)}</code>, your wallet
                </dd>
              </div>
              <div>
                <dt>Amount</dt>
                <dd>{total}</dd>
              </div>
              <div>
                <dt>AnomaPay’s fee</dt>
                <dd>
                  {displayAmount(quote.fee)} {invoice.currency}
                </dd>
              </div>
              <div>
                <dt>The public will see</dt>
                <dd>Your wallet and the amount</dd>
              </div>
              <div>
                <dt>The public won’t see</dt>
                <dd>That it went to {invoice.from}, or what for</dd>
              </div>
            </dl>
          )}
          {quote && (
            <p className="hint">
              Your wallet asks twice: to allow this exact amount, which costs a little BNB, and to confirm the payment. We
              have tested this on a copy of BNB Chain and not yet with real money.
            </p>
          )}
          <button
            type="button"
            className="btn wide"
            onClick={() => void (quote ? pay() : connect())}
            aria-disabled={step !== null || undefined}
            data-testid="wallet-pay"
          >
            <span aria-live="polite">{step ? busy[step] : quote ? `Pay ${total} from this wallet` : 'Connect wallet'}</span>
          </button>
          {step === 'send' && <p className="hint">Keep this page open until it’s done.</p>}
          {problem && <Problem title={problem.title}>{problem.text}</Problem>}
        </>
      )}
    </section>
  );
}

/** A payment that was handed over and has no result yet. The one thing to prevent here is paying twice. */
export function WalletWaiting({
  invoice,
  payment,
  onChange,
}: {
  invoice: Invoice;
  payment: WalletPayment;
  onChange: (payment: Payment | undefined) => void;
}) {
  const [state, setState] = useState<'idle' | 'busy' | 'nothing' | 'failed'>('idle');
  const over = Date.parse(payment.until) < Date.now();

  const look = async () => {
    if (state === 'busy') return;
    setState('busy');
    try {
      onChange(await lookAgain(payment));
    } catch (err) {
      setState(/could not complete/.test(String(err)) ? 'failed' : 'nothing');
    }
  };

  return (
    <div className="message">
      <h1 tabIndex={-1}>Don’t pay this again yet</h1>
      <p className="lede">
        Your payment of {displayAmount(invoice.amount)} {invoice.currency} was handed to AnomaPay, and we don’t know the
        result. {over ? 'Its time is up, so it can no longer go through later.' : `It can still go through until ${clock(payment.until)}. After that it can’t, and you can open this page to pay again.`}{' '}
        Look at your wallet’s balance to see if the money left.
      </p>
      <div className="actions">
        {payment.requestId && (
          <button type="button" className="btn primary" onClick={() => void look()} aria-disabled={state === 'busy' || undefined}>
            {state === 'busy' ? 'Asking AnomaPay…' : 'Ask for the result'}
          </button>
        )}
        {(over || state === 'failed') && (
          <button type="button" className="btn" onClick={() => onChange(undefined)}>
            The money didn’t leave. Pay again
          </button>
        )}
      </div>
      <div aria-live="polite">
        {state === 'nothing' && <p className="hint">Still no result. Ask again in a minute.</p>}
        {state === 'failed' && <p className="hint">AnomaPay says it couldn’t complete this payment.</p>}
      </div>
    </div>
  );
}
