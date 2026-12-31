/**
 * Everything on the page that touches the AnomaPay SDK.
 *
 * The Pay button uses the library's own payment path in demo mode: src/practice.ts calls
 * preparePayment and submitPayment (src/payment.ts) with the demo service (src/backend.ts).
 * There is no second way to build a payment here. Nothing is sent and no real money moves.
 */
import {
  Ciphertext,
  PublicKey,
  Resource,
  SecretKey,
  createUserKeyring,
  decodePayAddress,
  fromUserKeyringJson,
  getCreatedResources,
  getPayAddressFromKeyring,
  isValidPayAddress,
  toUserKeyringJson,
  type UserKeyringJson,
} from '@anomaorg/anoma-app-sdk';
import { bigIntReplacer } from '@anomaorg/anoma-app-sdk/primitives';
import { formatUnits, parseUnits } from 'viem';
import { ensureAnomaWasm } from '../../../src/anomaArm';
import { BSC_TOKENS } from '../../../src/constants';
import { accountSeal, checkPaymentCode, matchToChain, type ChainMatch, type CodeCheck, type PaymentClaim } from '../../../src/paymentReceipt';
import { preparePractice, submitPractice, type PracticeRun } from '../../../src/practice';
import { buildRequestLink, hasNoAccount, readRequestLink } from '../../../src/requestLink';
import { isoDate, type Currency, type Invoice } from './invoice';
import type { Settlement } from '../../../src/settlement';
import type { Receipt } from './receipt';
import { tieText } from './wallet';

export type PracticeKey = UserKeyringJson;

export interface PracticePayment {
  kind: 'practice';
  paidOn: string;
  receipt: Receipt;
  /** Every code a real payment like this would put on the public record. */
  publicCodes: string[];
  /** null when the freelancer's practice account is not in this browser. */
  freelancerOpenedNote: boolean | null;
  strangerOpenedNote: boolean;
  amountsBalance: boolean;
  approvalValid: boolean;
  inputs: number;
  outputs: number;
  payload: string;
  /** Made up by the demo service. */
  fee: string;
  /** The demo service's own number for this run. Not a transaction hash. */
  reference: string;
  /** What the demo service said while "handling" the payment. */
  steps: string[];
}

/** Loads the SDK's binary. Fails when the browser is offline and has not loaded it before. */
export const load = ensureAnomaWasm;

/** Fetches it early so the first button press doesn't wait for it. */
export const warmUp = (): void => void load().catch(() => undefined);

export async function createPracticeAccount(): Promise<{ address: string; key: PracticeKey }> {
  await load();
  const keyring = createUserKeyring();
  return { address: getPayAddressFromKeyring(keyring), key: toUserKeyringJson(keyring) };
}

export const isRealAddress = (address: string): boolean => isValidPayAddress(address);

/**
 * Anyone can write an invoice link, so the account on it is checked before it is shown to a client.
 * Returns what is wrong with it, or null. Needs no connection.
 */
export function accountProblem({ payTo, amount, currency }: Invoice): string | null {
  if (payTo.kind !== 'link') return isRealAddress(payTo.address) ? null : 'The account on it isn’t a valid AnomaPay account';
  const wrong = linkMismatch(payTo.url, amount, currency);
  return wrong && `The AnomaPay link on it ${wrong}`;
}

/** AnomaPay's own page with this invoice's account and amount filled in, or null when no link can be made. */
export function requestLinkFor(invoice: Invoice, address: string): string | null {
  try {
    return buildRequestLink({ payAddress: address, symbol: invoice.currency, amount: invoice.amount });
  } catch {
    return null;
  }
}

/** Says so when a request link is damaged or asks for something else than the invoice does. */
export function linkMismatch(link: string, amount: string, currency: Currency): string | null {
  const asked = readRequestLink(link);
  // Another kind of AnomaPay link: the page can't read it, and says to check.
  if (!asked) return hasNoAccount(link) ? 'is incomplete or damaged' : null;
  if (asked.symbol === null) return 'doesn’t ask for USDC or USDT on BNB Chain';
  const { decimals } = BSC_TOKENS[currency];
  const same = asked.symbol === currency && parseUnits(asked.amount, decimals) === parseUnits(amount, decimals);
  return same ? null : `asks for ${asked.amount} ${asked.symbol}, and this invoice is for ${amount} ${currency}`;
}

function canOpen(sealed: Uint8Array, privateKey: Uint8Array): boolean {
  try {
    Ciphertext.fromBytes(sealed).decrypt(new SecretKey(privateKey));
    return true;
  } catch {
    return false;
  }
}

/** A payment that is built, signed and checked, but not handed over yet. */
export interface PracticeQuote {
  run: PracticeRun;
  /** Amounts for the screen, in the invoice's currency. The person agrees to `total`. */
  fee: string;
  total: string;
}

export async function quotePractice(invoice: Invoice): Promise<PracticeQuote> {
  if (invoice.payTo.kind !== 'practice') throw new Error('This invoice is paid inside AnomaPay.');
  const { decimals } = BSC_TOKENS[invoice.currency];
  const run = await preparePractice({
    payAddress: invoice.payTo.address,
    amountRaw: parseUnits(invoice.amount, decimals),
    symbol: invoice.currency,
  });
  return {
    run,
    fee: formatUnits(run.payment.feeRaw, decimals),
    total: formatUnits(run.payment.totalRaw, decimals),
  };
}

/** Hands the payment over once, for exactly the total that was on the screen. */
export async function payPractice(
  invoice: Invoice,
  quote: PracticeQuote,
  freelancerKey?: PracticeKey
): Promise<PracticePayment> {
  if (invoice.payTo.kind !== 'practice') throw new Error('This invoice is paid inside AnomaPay.');
  const { decimals } = BSC_TOKENS[invoice.currency];
  const { parameters, check } = quote.run.payment;
  const payee = decodePayAddress(invoice.payTo.address);
  const amount = parseUnits(invoice.amount, decimals);
  const theirs = accountSeal(invoice.payTo.address);
  const paid = getCreatedResources(parameters).find(
    (o) => o.resource.valueRef === theirs.valueRef && o.resource.quantity === amount
  );
  if (!paid) throw new Error('The payment did not pass its own checks.');

  const { reference, steps } = await submitPractice(quote.run, parseUnits(quote.total, decimals));
  const paidCode = Resource.decode(paid.resource).commitment().toHex();

  // The note that tells the freelancer they were paid, locked to their address. In a real payment
  // AnomaPay's service locks it; here the page does the same with the SDK, to test who can open it.
  const note = new TextEncoder().encode(JSON.stringify(paid.resource, bigIntReplacer));
  const oneTime = createUserKeyring().encryptionKeyPair.privateKey;
  const sealed = Ciphertext.encrypt(note, new PublicKey(payee.encryptionPublicKey), new SecretKey(oneTime)).inner();

  const { quantity: _q, isEphemeral: _e, ...opening } = paid.resource;
  const paidOn = isoDate();
  return {
    kind: 'practice',
    paidOn,
    receipt: {
      number: invoice.number,
      amount: invoice.amount,
      currency: invoice.currency,
      paidOn,
      paidTo: invoice.payTo.address,
      code: paidCode,
      opening,
    },
    publicCodes: check.codes,
    freelancerOpenedNote: freelancerKey
      ? canOpen(sealed, fromUserKeyringJson(freelancerKey).encryptionKeyPair.privateKey)
      : null,
    strangerOpenedNote: canOpen(sealed, createUserKeyring().encryptionKeyPair.privateKey),
    amountsBalance: check.conservationBalanced,
    approvalValid: check.authoritySignatureValid,
    inputs: check.consumedCount,
    outputs: check.createdCount,
    payload: JSON.stringify(parameters, bigIntReplacer, 2),
    fee: quote.fee,
    reference,
    steps,
  };
}

const claimOf = (r: Receipt): PaymentClaim => ({
  symbol: r.currency,
  amountRaw: parseUnits(r.amount, BSC_TOKENS[r.currency].decimals),
  payAddress: r.paidTo,
  code: r.code,
  opening: r.opening,
});

/** Do the amount, the currency and the account fit the payment code? It is worked out again from those three (see accountSeal for the account). */
export async function checkReceipt(receipt: Receipt): Promise<CodeCheck> {
  await load();
  return checkPaymentCode(claimOf(receipt));
}

/** Is the payment on this receipt really in the transaction it names? */
export function matchReceipt(receipt: Receipt, settlement: Settlement): ChainMatch {
  if (!receipt.chain) throw new Error('A practice receipt has no transaction.');
  const { seal, tie } = receipt.chain;
  return matchToChain({ ...claimOf(receipt), boundTo: tieText(receipt.number, seal), tie }, settlement);
}
