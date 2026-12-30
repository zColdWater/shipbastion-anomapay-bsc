import { displayAmount, linkTo, type Invoice } from '../lib/invoice';
import { ChainCheck } from './ChainCheck';
import { invoiceContents } from './contents';
import { InvoicePaper } from './InvoicePaper';
import { CopyButton } from './ui';

export function SendInvoice({ invoice }: { invoice: Invoice }) {
  const link = linkTo('pay', invoice);
  const practice = invoice.payTo.kind === 'practice';
  return (
    <div className="split">
      <section>
        <h1 tabIndex={-1}>Your invoice is ready</h1>
        <p className="lede">
          The whole invoice is inside this link. Anyone who has the link can read it, so send it straight to{' '}
          {invoice.client}.
        </p>
        <div className="field">
          <label htmlFor="link">Invoice link</label>
          <input id="link" readOnly value={link} onFocus={(e) => e.target.select()} data-testid="invoice-link" />
        </div>
        <div className="actions">
          <CopyButton text={link} label="Copy invoice link" className={practice ? 'btn' : 'btn primary'} />
          <a className={practice ? 'btn primary' : 'btn'} href={link} data-testid="open-as-client">
            {practice ? 'Open it as the client' : 'See what your client sees'}
          </a>
        </div>
        {practice && (
          <p className="hint">This is a practice invoice, so you can play the client yourself and pay it now.</p>
        )}
        {!practice && (
          <p className="notice" data-testid="client-needs">
            <strong>
              To pay in AnomaPay, {invoice.client} needs an account there with at least {displayAmount(invoice.amount)}{' '}
              {invoice.currency} in it.
            </strong>{' '}
            Without one, they sign up first. Adding the money shows their wallet and the amount to the public.
          </p>
        )}
        {!practice && (
          <section className="afterwards" aria-labelledby="afterwards">
            <h2 id="afterwards">Once {invoice.client} has paid</h2>
            <ChainCheck invoice={invoice} />
          </section>
        )}
      </section>
      <aside className="preview always">
        <InvoicePaper contents={invoiceContents(invoice)} stamp={practice ? 'Practice' : undefined} />
      </aside>
    </div>
  );
}
