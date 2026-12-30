import { useState, type ReactNode } from 'react';
import type { PracticePayment } from '../lib/anomapay';
import { displayAmount, linkTo, type Invoice } from '../lib/invoice';
import type { Receipt } from '../lib/receipt';
import type { Payment } from '../lib/store';
import { FACTS, VIEWERS, sights, type ViewerId } from '../lib/visibility';
import { contentsFor, ordinaryTransferContents } from './contents';
import { ChainCheck } from './ChainCheck';
import { InvoicePaper, type PaperTint } from './InvoicePaper';
import { TechnicalDetails } from './TechnicalDetails';
import { CopyButton } from './ui';

const TINT: Record<ViewerId, PaperTint> = {
  freelancer: 'white',
  client: 'canary',
  public: 'grey',
  anomapay: 'blue',
  accountant: 'pink',
};

export function WhoCanSee({
  invoice,
  payment,
  onUndo,
}: {
  invoice: Invoice;
  payment: Payment;
  onUndo: () => void;
}) {
  const [viewer, setViewer] = useState<ViewerId>('public');
  const [ordinary, setOrdinary] = useState(false);
  const [withDetails, setWithDetails] = useState(false);
  const practice = payment.kind === 'practice' ? payment : null;
  const wallet = payment.kind === 'wallet' ? payment : null;
  const receipt = (practice ?? wallet)?.receipt;
  const viewers = receipt ? VIEWERS : VIEWERS.filter((v) => v !== 'accountant');
  const table = sights(withDetails, wallet !== null);

  const name: Record<ViewerId, string> = {
    freelancer: invoice.from,
    client: invoice.client,
    public: 'Anyone online',
    anomapay: 'AnomaPay',
    accountant: 'Accountant',
  };
  const about: Record<ViewerId, string> = {
    freelancer: 'did the work',
    client: 'paid for it',
    public: 'looking at BNB Chain',
    anomapay: 'handles the payment',
    accountant: 'gets a receipt from you',
  };
  const showOrdinary = viewer === 'public' && ordinary;

  return (
    <div className="result">
      <h1 tabIndex={-1}>
        {practice
          ? 'Practice payment done. Here’s who could see it.'
          : wallet
            ? 'Paid from your wallet. Here’s who can see it.'
            : 'Marked as paid. Here’s who can see it.'}
      </h1>
      <p className="lede">
        {practice ? (
          'No real money moved. Pick a person to see their copy of this invoice, as it would look if the payment were real.'
        ) : wallet ? (
          `Send ${invoice.from} the receipt link. It opens a page that finds this payment on BNB Chain and shows that it paid this invoice.`
        ) : (
          <>
            This page can’t look inside AnomaPay, so {invoice.from} should check that the money arrived.{' '}
            <button type="button" className="link-button" onClick={onUndo}>
              Not paid yet? Go back
            </button>
          </>
        )}
      </p>
      {wallet && receipt && <ReceiptActions invoice={invoice} receipt={receipt} withDetails={withDetails} />}
      {!receipt && <ChainCheck invoice={invoice} />}
      {!receipt && <p className="hint">The copies below are for a payment from an AnomaPay balance.</p>}

      <div className="viewer-layout">
        <fieldset className="viewers">
          <legend className="sr-only">Whose copy to show</legend>
          {viewers.map((v) => (
            <label key={v} className={`viewer tint-${TINT[v]}`}>
              <input type="radio" name="viewer" checked={viewer === v} onChange={() => setViewer(v)} value={v} />
              <span className="viewer-name">{name[v]}</span>
              <span className="viewer-about">{about[v]}</span>
            </label>
          ))}
        </fieldset>

        <div className="copy">
          <InvoicePaper
            title={viewer === 'accountant' ? 'Receipt' : 'Invoice'}
            viewKey={`${viewer}-${showOrdinary}-${withDetails}`}
            tint={TINT[viewer]}
            stamp={practice ? 'Practice' : undefined}
            contents={
              showOrdinary
                ? ordinaryTransferContents(invoice, payment.paidOn)
                : contentsFor(viewer, invoice, payment.paidOn, withDetails, wallet !== null)
            }
            copyName={
              showOrdinary
                ? 'Ordinary transfer: what anyone online sees'
                : viewer === 'public'
                  ? 'What anyone online sees'
                  : `${name[viewer]}’s copy`
            }
          />
          <div className="caption" aria-live="polite" data-testid="caption">
            {/* The key swaps the whole caption, so it keeps working when the browser has translated the page. */}
            <Caption
              key={`${viewer}-${showOrdinary}`}
              viewer={viewer}
              ordinary={showOrdinary}
              invoice={invoice}
              practice={practice}
              fromWallet={wallet !== null}
            />
          </div>
          {viewer === 'public' && (
            <label className="check">
              <input type="checkbox" checked={ordinary} onChange={(e) => setOrdinary(e.target.checked)} />
              Show an ordinary transfer instead
            </label>
          )}
          {viewer === 'accountant' && (
            <label className="check">
              <input type="checkbox" checked={withDetails} onChange={(e) => setWithDetails(e.target.checked)} />
              Add names and what the work was
            </label>
          )}
          {viewer === 'accountant' && practice && (
            <ReceiptActions invoice={invoice} receipt={practice.receipt} withDetails={withDetails} />
          )}
        </div>
      </div>

      <section aria-labelledby="everyone">
        <h2 id="everyone">Everyone at once</h2>
        <table className="matrix" data-testid="matrix">
          <thead>
            <tr>
              <td />
              {viewers.map((v) => (
                <th key={v} scope="col">
                  <span>{name[v]}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {FACTS.map((f) => (
              <tr key={f.id}>
                <th scope="row">{f.label}</th>
                {viewers.map((v) => (
                  <td key={v} data-viewer={name[v]} className={`level-${table[v][f.id].level}`}>
                    <span>{table[v][f.id].text}</span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section aria-labelledby="careful">
        <h2 id="careful">What isn’t private</h2>
        <ul className="careful">
          <li>
            <strong>Moving money in or out of AnomaPay.</strong> Anyone can see that wallet and that amount. If{' '}
            {displayAmount(invoice.amount)} {invoice.currency} goes in and the same amount comes out soon after, people
            can guess the two belong together.
          </li>
          <li>
            <strong>The invoice link.</strong> Anyone who has it can read the invoice.
          </li>
          <li>
            <strong>AnomaPay itself.</strong> Its service sees the accounts and the amount while it handles a payment, and
            so does the data centre it runs in. AnomaPay says that its service can’t spend the money.{' '}
            <a href="https://docs.anoma.net/anoma-pay-trust-model" target="_blank" rel="noopener noreferrer">
              Read AnomaPay’s own explanation
            </a>
          </li>
        </ul>
      </section>

      {practice && <TechnicalDetails payment={practice} />}
    </div>
  );
}

function Caption({
  viewer,
  ordinary,
  invoice,
  practice,
  fromWallet,
}: {
  viewer: ViewerId;
  ordinary: boolean;
  invoice: Invoice;
  practice: PracticePayment | null;
  fromWallet: boolean;
}): ReactNode {
  if (ordinary) {
    return (
      <p>
        With an ordinary transfer, anyone could see both wallets, the amount, and every other payment those wallets have
        made.
      </p>
    );
  }
  switch (viewer) {
    case 'freelancer':
      return (
        <>
          <p>{invoice.from} sees the whole invoice and the money that arrives.</p>
          {practice?.freelancerOpenedNote && (
            <p className="tested">Tested when this was paid: the payment note opened with {invoice.from}’s account.</p>
          )}
        </>
      );
    case 'client':
      return (
        <p>
          {invoice.client} sees the invoice and what they paid. They can’t see {invoice.from}’s balance or other
          clients.
        </p>
      );
    case 'public':
      if (fromWallet) {
        return <p>People can see which wallet paid, how much and when. They can’t see who was paid, or what for.</p>;
      }
      return (
        <>
          <p>
            {practice ? 'People' : 'If it was paid from an AnomaPay balance, people'} can tell that some private payment
            went through AnomaPay. They can’t tell who paid, who was paid, or how much.
          </p>
          {practice && !practice.strangerOpenedNote && (
            <p className="tested">Tested when this was paid: a stranger’s account couldn’t open the payment note.</p>
          )}
        </>
      );
    case 'anomapay':
      return (
        <p>
          AnomaPay’s service sees both accounts and the amount while it handles the payment, by its own account for a short
          time. The invoice isn’t sent to it.
        </p>
      );
    case 'accountant':
      return <p>An accountant sees only the receipt you give them. The names and the work aren’t in it unless you add them.</p>;
  }
}

function ReceiptActions({
  invoice,
  receipt,
  withDetails,
}: {
  invoice: Invoice;
  receipt: Receipt;
  withDetails: boolean;
}) {
  const link = linkTo('receipt', {
    ...receipt,
    ...(withDetails ? { details: { from: invoice.from, client: invoice.client, work: invoice.work } } : {}),
  });
  return (
    <div className="actions">
      <CopyButton text={link} label="Copy receipt link" what="Receipt link" className="btn primary" />
      <a className="btn" href={link} data-testid="open-receipt">
        Open receipt
      </a>
    </div>
  );
}
