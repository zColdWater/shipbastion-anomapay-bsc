import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ANOMAPAY_APP_URL } from '../../src/constants';
import { LIVE_PROOF as PROOF, type LiveProof } from '../../src/liveProof';
import { CreateInvoice } from './components/CreateInvoice';
import { WalletWaiting } from './components/PayFromWallet';
import { PayInvoice } from './components/PayInvoice';
import { ReceiptPage } from './components/ReceiptPage';
import { SendInvoice } from './components/SendInvoice';
import { WhoCanSee } from './components/WhoCanSee';
import { accountProblem } from './lib/anomapay';
import type { Receipt } from './lib/receipt';
import { linkTo, readInvoice, unpack, type Invoice } from './lib/invoice';
import { readReceipt } from './lib/receipt';
import { find, save, type Payment } from './lib/store';
import { PAY_FROM_WALLET } from './lib/switches';

type Route =
  | { page: 'create' }
  | { page: 'send' | 'pay'; invoice: Invoice }
  | { page: 'receipt'; receipt: Receipt }
  | { page: 'refused'; title: string; why: string }
  | { page: 'broken'; what: 'invoice' | 'receipt' };

function readRoute(hash: string): Route {
  const m = /^#(send|pay|receipt)=(.*)$/s.exec(hash);
  if (!m) return { page: 'create' };
  const [, page, data] = m;
  try {
    const raw = unpack(decodeURIComponent(data));
    if (page === 'receipt') {
      const receipt = readReceipt(raw);
      if (receipt?.chain && !PAY_FROM_WALLET) {
        return { page: 'refused', title: 'This receipt can’t be checked here', why: 'It says it is for a payment from a wallet, and this page doesn’t take those.' };
      }
      if (receipt) return { page, receipt };
    } else {
      const invoice = readInvoice(raw);
      const problem = invoice && accountProblem(invoice);
      if (problem) return { page: 'refused', title: 'This invoice can’t be paid', why: `${problem}. Don’t send any money. Ask ${invoice.from} for a new invoice.` };
      if (invoice) return { page: page as 'send' | 'pay', invoice };
    }
  } catch {
    // A link that was cut short, or altered without a new check sum, ends up on the page below.
  }
  return { page: 'broken', what: page === 'receipt' ? 'receipt' : 'invoice' };
}

/** Empty until the owner has made one real payment; see src/liveProof.ts. */
const LIVE_PROOF = PROOF as LiveProof | null;

const STEPS = ['Create and send', 'Client pays', 'Who can see it'];

/** On GitHub Pages the project address gives the source address, so none is written here. */
function sourceUrl(): string | null {
  const m = /^([^.]+)\.github\.io$/.exec(location.hostname);
  const repo = location.pathname.split('/')[1];
  return m && repo ? `https://github.com/${m[1]}/${repo}` : null;
}

export function App() {
  const [hash, setHash] = useState(location.hash);
  const route = useMemo(() => readRoute(hash), [hash]);
  const [payment, setPayment] = useState<Payment | undefined>();
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);

  useEffect(() => {
    const onHash = () => setHash(location.hash);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const invoice = route.page === 'send' || route.page === 'pay' ? route.invoice : null;
  const paid = payment ?? (invoice ? find(invoice)?.payment : undefined);
  useEffect(() => setPayment(undefined), [hash]);

  const waiting = PAY_FROM_WALLET && route.page === 'pay' && paid?.kind === 'wallet' && !paid.hash ? paid : null;
  const showsResult = route.page === 'pay' && Boolean(paid) && !waiting;
  const step = route.page === 'create' || route.page === 'send' ? 0 : route.page === 'pay' ? (showsResult ? 2 : 1) : -1;

  // Move to the top and to the new heading whenever the screen changes.
  useEffect(() => {
    document.title = `${
      { create: 'New invoice', send: 'Invoice ready', pay: showsResult ? 'Who can see it' : 'Pay invoice', receipt: 'Receipt', refused: 'Link problem', broken: 'Link problem' }[route.page]
    } – Private Invoice`;
    if (first.current) {
      first.current = false;
      return;
    }
    window.scrollTo(0, 0);
    const heading = main.current?.querySelector('h1');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }, [route, showsResult]);

  const go = useCallback((page: 'send', i: Invoice) => {
    location.hash = new URL(linkTo(page, i)).hash;
  }, []);

  const source = sourceUrl();

  return (
    <>
      <header className="top">
        <a className="brand" href="#">
          <svg viewBox="0 0 28 28" width="28" height="28" aria-hidden="true">
            <rect x="9" y="8" width="16" height="19" fill="#f7c6cf" stroke="currentColor" strokeWidth="1.5" />
            <rect x="6" y="4.5" width="16" height="19" fill="#fbe88a" stroke="currentColor" strokeWidth="1.5" />
            <rect x="3" y="1" width="16" height="19" fill="#fff" stroke="currentColor" strokeWidth="1.5" />
            <rect x="6" y="6" width="10" height="3" fill="currentColor" />
            <rect x="6" y="12" width="6" height="3" fill="currentColor" />
          </svg>
          <span>
            Private Invoice <small>by ShipBastion</small>
          </span>
        </a>
        {step >= 0 && (
          <ol className="stepper" aria-label="Progress">
            {STEPS.map((label, i) => (
              <li key={label} className={i < step ? 'done' : undefined} aria-current={i === step ? 'step' : undefined}>
                <span className="step-no" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="step-label">
                  {i < step && <span className="sr-only">Done: </span>}
                  <span>{label}</span>
                </span>
              </li>
            ))}
          </ol>
        )}
        {route.page !== 'create' && (
          <a className="new" href="#">
            New invoice
          </a>
        )}
      </header>

      <main ref={main}>
        <Boundary key={hash}>
          {route.page === 'create' && <CreateInvoice onCreated={(i) => go('send', i)} />}
          {route.page === 'send' && <SendInvoice invoice={route.invoice} />}
          {route.page === 'pay' &&
            (waiting ? (
              <WalletWaiting
                invoice={route.invoice}
                payment={waiting}
                onChange={(next) => {
                  const saved = find(route.invoice);
                  if (saved) save({ ...saved, payment: next });
                  setPayment(next);
                }}
              />
            ) : paid ? (
              <WhoCanSee
                invoice={route.invoice}
                payment={paid}
                onUndo={() => {
                  const saved = find(route.invoice);
                  if (saved) save({ ...saved, payment: undefined });
                  setPayment(undefined);
                }}
              />
            ) : (
              <PayInvoice invoice={route.invoice} onPaid={setPayment} />
            ))}
          {route.page === 'receipt' && <ReceiptPage receipt={route.receipt} />}
          {route.page === 'refused' && (
            <div className="message">
              <h1 tabIndex={-1}>{route.title}</h1>
              <p className="lede">{route.why}</p>
              <a className="btn" href="#">
                Make an invoice instead
              </a>
            </div>
          )}
          {route.page === 'broken' && (
            <div className="message">
              <h1 tabIndex={-1}>This {route.what} link is incomplete or was changed</h1>
              <p className="lede">
                Some apps cut long links short. Go back to the message, copy the whole link and open it again. If that
                doesn’t work, ask the sender for a new one.
              </p>
              <a className="btn" href="#">
                Make an invoice instead
              </a>
            </div>
          )}
        </Boundary>
      </main>

      <footer className="bottom">
        <p>
          Your invoices stay in this browser and in the links you send.{' '}
          {LIVE_PROOF ? (
            <a href={LIVE_PROOF.bscScanUrl} target="_blank" rel="noopener noreferrer">
              See our own private payment on BNB Chain
            </a>
          ) : (
            'Practice payments never touch BNB Chain.'
          )}
        </p>
        <nav aria-label="More">
          <a href={ANOMAPAY_APP_URL} target="_blank" rel="noopener noreferrer">
            AnomaPay
          </a>
          {source && (
            <a href={source} target="_blank" rel="noopener noreferrer">
              Source code
            </a>
          )}
        </nav>
      </footer>
    </>
  );
}

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="message">
        <h1>This page stopped working</h1>
        <p className="lede">Your invoices are still saved in this browser. Reload the page to carry on.</p>
        <button type="button" className="btn primary" onClick={() => location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
