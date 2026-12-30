/**
 * Everything on the page that touches the AnomaPay SDK.
 *
 * The Pay button uses the library's own payment path in demo mode: src/practice.ts calls
 * preparePayment and submitPayment (src/payment.ts) with the demo service (src/backend.ts).
 * There is no second way to build a payment here. Nothing is sent and no real money moves.
 */
import {
  AuthorityVerifyingKey,
  Ciphertext,
  PublicKey,
  Resource,
  SecretKey,
  calculateLabelRef,
  calculateValueRefFromAuth,
  createUserKeyring,
  decodePayAddress,
  fromUserKeyringJson,
  getCreatedResources,
  getPayAddressFromKeyring,
  isValidPayAddress,
  toUserKeyringJson,
  type UserKeyringJson,
} from '@anomaorg/anoma-app-sdk';
import { bigIntReplacer, fromBase64, toBase64, toHex } from '@anomaorg/anoma-app-sdk/primitives';
import { formatUnits, parseUnits } from 'viem';
import { ensureAnomaWasm } from '../../../src/anomaArm';
import { BSC_ANOMA_ERC20_FORWARDER, BSC_TOKENS } from '../../../src/constants';
import { preparePractice, submitPractice, type PracticeRun } from '../../../src/practice';
import { buildRequestLink, readRequestLink } from '../../../src/requestLink';
import { isoDate, type Currency, type Invoice } from './invoice';
import type { Receipt } from './receipt';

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

const load = ensureAnomaWasm;

/** Fetches the SDK's binary early so the first button press doesn't wait for it. */
export const warmUp = (): void => void load().catch(() => undefined);

export async function createPracticeAccount(): Promise<{ address: string; key: PracticeKey }> {
  await load();
  const keyring = createUserKeyring();
  return { address: getPayAddressFromKeyring(keyring), key: toUserKeyringJson(keyring) };
}

export async function isRealAddress(address: string): Promise<boolean> {
  await load();
  try {
    return isValidPayAddress(address.trim());
  } catch {
    return false;
  }
}

/** AnomaPay's own page with this invoice's account and amount filled in, or null when no link can be made. */
export function requestLinkFor(invoice: Invoice, address: string): string | null {
  try {
    return buildRequestLink({ payAddress: address, symbol: invoice.currency, amount: invoice.amount });
  } catch {
    return null;
  }
}

/** Says so when a pasted request link asks for something else than the invoice does. */
export function linkMismatch(link: string, amount: string, currency: Currency): string | null {
  const asked = readRequestLink(link);
  if (!asked) return null; // Another kind of AnomaPay link: the page can't read it, and says to check.
  if (asked.symbol === null) return 'That link asks for another token or network. Make one for USDC or USDT on BNB Chain.';
  const { decimals } = BSC_TOKENS[currency];
  const same = asked.symbol === currency && parseUnits(asked.amount, decimals) === parseUnits(amount, decimals);
  return same ? null : `That link asks for ${asked.amount} ${asked.symbol}, and this invoice is for ${amount} ${currency}.`;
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
  const theirs = expectedOwner(invoice.payTo.address);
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

function expectedOwner(address: string): { valueRef: string; nkCommitment: string } {
  const keys = decodePayAddress(address);
  const valueRef = calculateValueRefFromAuth(
    new AuthorityVerifyingKey(keys.authorityPublicKey),
    toHex(keys.encryptionPublicKey)
  );
  return {
    valueRef: toBase64(new Uint8Array(valueRef.toBytes())),
    nkCommitment: toBase64(keys.nullifierKeyCommitment),
  };
}

const sameBytes = (a: string, b: string): boolean => toHex(fromBase64(a)) === toHex(fromBase64(b));

export interface ReceiptCheck {
  codeMatches: boolean;
  accountMatches: boolean;
  currencyMatches: boolean;
}

/**
 * Recomputes the payment code from the receipt. Changing the amount changes the
 * code; the account and currency are compared with the values sealed inside it.
 */
export async function checkReceipt(receipt: Receipt): Promise<ReceiptCheck> {
  await load();
  try {
    const token = BSC_TOKENS[receipt.currency];
    const code = Resource.decode({
      ...receipt.opening,
      isEphemeral: false,
      quantity: parseUnits(receipt.amount, token.decimals),
    })
      .commitment()
      .toHex();
    const owner = expectedOwner(receipt.paidTo);
    const label = calculateLabelRef(BSC_ANOMA_ERC20_FORWARDER, token.address);
    return {
      codeMatches: code === receipt.code,
      accountMatches:
        sameBytes(receipt.opening.valueRef, owner.valueRef) &&
        sameBytes(receipt.opening.nkCommitment, owner.nkCommitment),
      currencyMatches: sameBytes(receipt.opening.labelRef, toBase64(new Uint8Array(label.toBytes()))),
    };
  } catch {
    return { codeMatches: false, accountMatches: false, currencyMatches: false };
  }
}
