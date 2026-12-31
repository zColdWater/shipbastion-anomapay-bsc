import type { WalletTie } from '../../../src/paymentReceipt';
import { displayDate, parseAmount, type Currency } from './invoice';

export interface Receipt {
  number: string;
  amount: string;
  currency: Currency;
  paidOn: string;
  /** The account that received the payment. */
  paidTo: string;
  /** The payment code that would appear on BNB Chain. Anyone can make one for another amount, currency and account, so on its own it proves nothing. */
  code: string;
  /** The sealed values behind that code. They cannot be used to spend the money. */
  opening: Record<'logicRef' | 'labelRef' | 'valueRef' | 'nonce' | 'randSeed' | 'nkCommitment', string>;
  /** Only on a payment made from a wallet on this page: where to find it on BNB Chain, and for which invoice. */
  chain?: { hash: string | null; seal: string; tie: WalletTie };
  /** Added only when the sender chooses to. */
  details?: { from: string; client: string; work: string };
}

/**
 * What the page prints on a receipt and can't check at all. The payment code is made from the amount, the currency and
 * the account (all but its discovery key, which the page says too), and from nothing else here. Finding the payment on
 * BNB Chain also settles the invoice number.
 */
export function uncheckedOn(receipt: Pick<Receipt, 'details'>, foundOnChain = false): string[] {
  return [
    ...(foundOnChain ? [] : ['the invoice number']),
    ...(receipt.details ? ['the names', 'the work'] : []),
    'the date',
  ];
}

/** A receipt link can be altered by anyone, so its shape is checked before use. */
export function readReceipt(raw: unknown): Receipt | null {
  const r = raw as Partial<Receipt> | null;
  if (!r || typeof r !== 'object' || !r.opening || typeof r.opening !== 'object') return null;
  const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
  const o = r.opening;
  const amount = typeof r.amount === 'string' ? parseAmount(r.amount) : null;
  const d = r.details;
  const c = r.chain;
  if (
    !amount ||
    !text(r.number, 32) ||
    (r.currency !== 'USDC' && r.currency !== 'USDT') ||
    !text(r.paidOn, 10) ||
    displayDate(r.paidOn) === 'Invalid Date' ||
    !text(r.paidTo, 400) ||
    !text(r.code, 80) ||
    ![o.logicRef, o.labelRef, o.valueRef, o.nonce, o.randSeed, o.nkCommitment].every((v) => text(v, 100)) ||
    (c !== undefined &&
      !(c && text(c.seal, 66) && /^0x[0-9a-fA-F]{64}$/.test(c.hash ?? '') && c.tie && text(c.tie.wallet, 42) && text(c.tie.key, 100) && text(c.tie.randSeed, 100))) ||
    (d !== undefined && !(d && text(d.from, 60) && text(d.client, 60) && text(d.work, 160)))
  ) {
    return null;
  }
  return { ...(r as Receipt), amount };
}
