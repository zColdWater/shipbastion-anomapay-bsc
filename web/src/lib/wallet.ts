/**
 * Paying an invoice straight from a browser wallet. This moves real money.
 *
 * The payment is built, checked and handed over by src/walletPayment.ts. This file only connects
 * it to the page: which invoices qualify, which wallet to ask, and what the receipt keeps.
 * Switched off on the published page: see switches.ts.
 */
import { formatUnits, keccak256, parseUnits, stringToHex } from 'viem';
import { ensureAnomaWasm } from '../../../src/anomaArm';
import { AnomaPayServiceError, createHttpBackend, type AnomaPayBackend } from '../../../src/backend';
import { ANOMAPAY_SERVICE_URL, BSC_TOKENS } from '../../../src/constants';
import { DEFAULT_LIVE_LIMIT_RAW, PaymentUnknownError, waitForPayment } from '../../../src/payment';
import {
  WalletStopError,
  connectWallet,
  payFromWallet,
  prepareWalletPayment,
  type PreparedWalletPayment,
  type WalletProvider,
  type WalletStep,
} from '../../../src/walletPayment';
import { displayAmount, isoDate, type Invoice } from './invoice';
import type { Receipt } from './receipt';
import { PAY_FROM_WALLET } from './switches';

export interface WalletPayment {
  kind: 'wallet';
  paidOn: string;
  receipt: Receipt;
  /** The service's number for this payment, or null when its answer never arrived. */
  requestId: string | null;
  /** The transaction on BNB Chain, or null while there is no result. */
  hash: string | null;
  /** After this moment an unanswered payment can no longer go through. */
  until: string;
}

export const WALLET_LIMIT = displayAmount(formatUnits(DEFAULT_LIVE_LIMIT_RAW, 18)).replace('.00', '');

const rawAmount = (i: Invoice): bigint => parseUnits(i.amount, BSC_TOKENS[i.currency].decimals);

/** Null when this kind of invoice can't be paid from a wallet at all. */
export function walletAllowed(invoice: Invoice): 'yes' | 'too-much' | null {
  if (!PAY_FROM_WALLET || invoice.payTo.kind !== 'address') return null;
  return rawAmount(invoice) > DEFAULT_LIVE_LIMIT_RAW ? 'too-much' : 'yes';
}

/** A fingerprint of the whole invoice. The payment is tied to it, so its receipt fits no other invoice. */
export const sealOf = (invoice: Invoice): string => keccak256(stringToHex(JSON.stringify(invoice)));
export const tieText = (number: string, seal: string): string => `${number}|${seal}`;

const service = (): AnomaPayBackend => createHttpBackend({ baseUrl: ANOMAPAY_SERVICE_URL });

async function findWallet(): Promise<WalletProvider | null> {
  const w = window as Window & { ethereum?: WalletProvider };
  if (w.ethereum) return w.ethereum;
  // Newer wallets announce themselves instead of claiming window.ethereum.
  return new Promise((ok) => {
    const hear = (e: Event) => ok((e as CustomEvent<{ provider?: WalletProvider }>).detail?.provider ?? null);
    window.addEventListener('eip6963:announceProvider', hear, { once: true });
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    setTimeout(() => {
      window.removeEventListener('eip6963:announceProvider', hear);
      ok(null);
    }, 400);
  });
}

export interface WalletQuote {
  provider: WalletProvider;
  backend: AnomaPayBackend;
  payment: PreparedWalletPayment;
  fee: string;
}

/** Connects the wallet and gets the payment ready. Nothing is signed or sent yet. */
export async function quoteFromWallet(invoice: Invoice): Promise<WalletQuote> {
  if (walletAllowed(invoice) !== 'yes' || invoice.payTo.kind !== 'address') throw new Error('This invoice can’t be paid from a wallet.');
  const provider = await findWallet();
  if (!provider) throw new NoWalletError();
  await ensureAnomaWasm();
  const wallet = await connectWallet(provider);
  const backend = service();
  const payment = await prepareWalletPayment({
    backend,
    payAddress: invoice.payTo.address,
    wallet,
    symbol: invoice.currency,
    amountRaw: rawAmount(invoice),
    boundTo: tieText(invoice.number, sealOf(invoice)),
  });
  return { provider, backend, payment, fee: formatUnits(payment.feeRaw, BSC_TOKENS[invoice.currency].decimals) };
}

export class NoWalletError extends Error {}

/**
 * Asks the wallet, then hands the payment over once. `keep` is called before the hand-over and
 * again with every new fact, so closing the page never loses a payment that is under way.
 */
export async function payQuote(
  invoice: Invoice,
  { provider, backend, payment }: WalletQuote,
  on: { step: (step: WalletStep) => void; keep: (payment: WalletPayment | null) => void }
): Promise<WalletPayment> {
  const paidOn = isoDate();
  let current: WalletPayment = {
    kind: 'wallet',
    paidOn,
    receipt: {
      number: invoice.number,
      amount: invoice.amount,
      currency: invoice.currency,
      paidOn,
      paidTo: payment.payAddress,
      code: payment.proof.code,
      opening: payment.proof.opening,
      chain: { hash: null, seal: sealOf(invoice), tie: payment.proof.tie },
    },
    requestId: null,
    hash: null,
    until: payment.expiresAt.toISOString(),
  };
  const update = (change: Partial<WalletPayment>) => on.keep((current = { ...current, ...change }));
  try {
    const outcome = await payFromWallet({
      provider,
      backend,
      payment,
      confirmedTotalRaw: rawAmount(invoice),
      onStep: (step) => {
        if (step === 'send') update({});
        on.step(step);
      },
      onAccepted: (requestId) => update({ requestId }),
    });
    return complete(current, outcome.transactionHash);
  } catch (err) {
    if (!(err instanceof PaymentUnknownError)) on.keep(null); // A clear no: nothing is under way.
    throw err;
  }
}

function complete(payment: WalletPayment, hash: string | null): WalletPayment {
  if (!hash || !payment.receipt.chain) throw new Error('AnomaPay named no transaction.');
  return { ...payment, hash, receipt: { ...payment.receipt, chain: { ...payment.receipt.chain, hash } } };
}

/** Asks for the result of a payment that was handed over earlier. Sends nothing new. */
export async function lookAgain(payment: WalletPayment): Promise<WalletPayment> {
  if (!payment.requestId) throw new Error('There is nothing to ask about.');
  const outcome = await waitForPayment({ backend: service(), requestId: payment.requestId, timeoutMs: 20_000 });
  return complete(payment, outcome.transactionHash);
}

/** One plain sentence about what stopped a payment, and whether money may have moved. */
export function whyStopped(err: unknown, invoice: Invoice): { title: string; text: string } {
  const nothing = 'Nothing was paid';
  if (err instanceof NoWalletError) {
    return { title: 'No wallet found in this browser', text: 'Open this invoice in your wallet app’s own browser, or pay in AnomaPay.' };
  }
  if (err instanceof WalletStopError) {
    const text = {
      refused: 'You said no in your wallet.',
      network: 'Your wallet isn’t on BNB Chain, or can’t reach it.',
      account: 'Your wallet didn’t share an account.',
      balance: `This wallet doesn’t hold ${displayAmount(invoice.amount)} ${invoice.currency} on BNB Chain.`,
      approval: 'Your wallet didn’t allow the whole amount, or BNB Chain didn’t confirm it in time.',
      signature: 'Your wallet couldn’t sign this kind of payment. Smart-contract wallets don’t work here yet.',
    }[err.problem];
    return { title: nothing, text };
  }
  if (err instanceof AnomaPayServiceError) {
    if (err.status === 451) return { title: nothing, text: 'AnomaPay isn’t offered where you are.' };
    if (/could not complete/.test(err.message)) {
      return { title: 'AnomaPay couldn’t complete the payment', text: 'Look at your wallet’s balance before you try again.' };
    }
    if (/asks a fee/.test(err.message)) return { title: nothing, text: 'AnomaPay now asks a fee for this. Pay in AnomaPay instead.' };
    return { title: nothing, text: 'AnomaPay’s service didn’t accept it. Try again later, or pay in AnomaPay.' };
  }
  return { title: nothing, text: 'The payment tool stopped. Check your connection and try again.' };
}
