import { useState } from 'react';
import { checkSettlement, type Settlement } from '../../../src/settlement';
import { EXAMPLE_DRAFT, buildInvoice, isoDate } from '../lib/invoice';
import { AnswerBox, ChainCheck, moment } from './ChainCheck';
import { contentsFor, invoiceContents, ordinaryTransferContents } from './contents';
import { InvoicePaper } from './InvoicePaper';
import { Problem } from './ui';

/** A private payment that a stranger made on 28 December 2026. Public on BNB Chain, used only as something to look up. */
export const EXAMPLE_PAYMENT = '0x79385c62cbe04e6d722fae0d48f439e225ce64cb6d98493e899ae388561dfe11';

const EXAMPLE = { ...buildInvoice(EXAMPLE_DRAFT, { kind: 'practice', address: '' }), number: 'INV-0042' };

/** The first screen: what the page does, shown on a finished example, and a check that really runs. */
export function Opening({ onTry, trying, failed }: { onTry: () => void; trying: boolean; failed: boolean }) {
  const [ordinary, setOrdinary] = useState(false);
  const today = isoDate();

  return (
    <div className="opening">
      <section>
        <h1>Get paid without publishing your income</h1>
        <p className="lede">
          Pay a freelancer on BNB Chain and anyone can read the amount and both wallets. With this invoice your client
          pays you inside AnomaPay instead. They need an AnomaPay account with money in it.
        </p>
        <p className="lede point">
          It doesn’t stop at the payment link: paste the payment’s code and it says whether the public can see that
          payment, and whether it is older than your invoice.
        </p>
        <LiveCheck onTry={onTry} trying={trying} />
        {failed && (
          <Problem title="The practice invoice wasn’t created">
            The payment tool didn’t load. Check your connection, then try again.
          </Problem>
        )}
      </section>

      <section className="copies" aria-labelledby="copies-title">
        <fieldset className="switch">
          <legend id="copies-title">The same invoice, paid with</legend>
          {[
            [false, 'AnomaPay'],
            [true, 'an ordinary transfer'],
          ].map(([value, label]) => (
            <label key={String(value)}>
              <input
                type="radio"
                name="paid-with"
                checked={ordinary === value}
                onChange={() => setOrdinary(value as boolean)}
              />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
        <div className="pair">
          <div>
            <h2>What you send your client</h2>
            <InvoicePaper stamp="Example" contents={invoiceContents(EXAMPLE)} />
          </div>
          <div className="copy" data-testid="public-copy" aria-live="polite">
            <h2>What anyone online sees</h2>
            <InvoicePaper
              tint="grey"
              viewKey={String(ordinary)}
              contents={ordinary ? ordinaryTransferContents(EXAMPLE, today) : contentsFor('public', EXAMPLE, today, false)}
            />
          </div>
        </div>
      </section>
    </div>
  );
}

/** One press, and the page reads a real private payment from BNB Chain while you watch. */
function LiveCheck({ onTry, trying }: { onTry: () => void; trying: boolean }) {
  const [state, setState] = useState<'idle' | 'busy' | 'offline' | { settlement: Settlement; seconds: string }>('idle');
  const [another, setAnother] = useState(false);

  const run = async () => {
    if (state === 'busy') return;
    setState('busy');
    const asked = performance.now();
    try {
      const settlement = await checkSettlement(EXAMPLE_PAYMENT);
      setState({ settlement, seconds: ((performance.now() - asked) / 1000).toFixed(1) });
    } catch {
      setState('offline');
    }
  };
  const done = typeof state === 'object' ? state : null;

  return (
    <div className="live">
      <div className="actions">
        <button
          type="button"
          className="btn primary"
          onClick={() => void run()}
          aria-disabled={state === 'busy' || undefined}
          data-testid="live-check"
        >
          {state === 'busy' ? 'Asking BNB Chain…' : 'Check a real private payment now'}
        </button>
        <button
          type="button"
          className="btn"
          onClick={onTry}
          aria-disabled={trying || undefined}
          data-testid="try-example"
        >
          {trying ? 'Creating…' : 'Pay this example in practice'}
        </button>
      </div>
      {!done && (
        <p className="hint">
          The check is live and uses a stranger’s payment. Practice needs no sign-up, no wallet and no real money.
        </p>
      )}
      <div aria-live="polite">
        {state === 'offline' && (
          <Problem title="Couldn’t reach BNB Chain">Nothing was checked. Try again in a minute.</Problem>
        )}
        {done && (
          <AnswerBox settlement={done.settlement} read={`read live in ${done.seconds} s`}>
            <strong>It isn’t ours.</strong>
            <p>
              A stranger made it{done.settlement.timeIso && ` on ${moment(done.settlement.timeIso)}`}. We can’t see who
              paid whom, or how much, and neither can you.
            </p>
          </AnswerBox>
        )}
      </div>
      {done && !another && (
        <button type="button" className="link-button another" onClick={() => setAnother(true)}>
          Check another payment
        </button>
      )}
      {another && <ChainCheck />}
    </div>
  );
}
