import { displayDate, parseAmount, type Currency } from './invoice';

export interface Receipt {
  number: string;
  amount: string;
  currency: Currency;
  paidOn: string;
  /** The account that received the payment. */
  paidTo: string;
  /** The payment code that would appear on BNB Chain. */
  code: string;
  /** The sealed values behind that code. They cannot be used to spend the money. */
  opening: Record<'logicRef' | 'labelRef' | 'valueRef' | 'nonce' | 'randSeed' | 'nkCommitment', string>;
  /** Added only when the sender chooses to. */
  details?: { from: string; client: string; work: string };
}

/** A receipt link can be altered by anyone, so its shape is checked before use. */
export function readReceipt(raw: unknown): Receipt | null {
  const r = raw as Partial<Receipt> | null;
  if (!r || typeof r !== 'object' || !r.opening || typeof r.opening !== 'object') return null;
  const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
  const o = r.opening;
  const amount = typeof r.amount === 'string' ? parseAmount(r.amount) : null;
  const d = r.details;
  if (
    !amount ||
    !text(r.number, 32) ||
    (r.currency !== 'USDC' && r.currency !== 'USDT') ||
    !text(r.paidOn, 10) ||
    displayDate(r.paidOn) === 'Invalid Date' ||
    !text(r.paidTo, 400) ||
    !text(r.code, 80) ||
    ![o.logicRef, o.labelRef, o.valueRef, o.nonce, o.randSeed, o.nkCommitment].every((v) => text(v, 100)) ||
    (d !== undefined && !(d && text(d.from, 60) && text(d.client, 60) && text(d.work, 160)))
  ) {
    return null;
  }
  return { ...(r as Receipt), amount };
}
