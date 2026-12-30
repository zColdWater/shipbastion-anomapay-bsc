/**
 * AnomaPay's own payment request link: opens AnomaPay with the account, the token and the amount
 * already filled in, so a client presses one button instead of copying three things.
 *
 *   https://anomapay.app/personal/pay/<base58( 135 address bytes, then "bsc:usdc|1200" )>
 *
 * AnomaPay does not document the format. It was read from the public code of its web app on
 * 30 December 2026 (the pair of functions behind its "Request" page) and tried there with a
 * throwaway address. If AnomaPay changes it, its page asks for the details instead, and the
 * invoice still shows them to copy.
 */
import { PAY_ADDRESS_BYTE_LENGTH, isValidPayAddress } from '@anomaorg/anoma-app-sdk';
import { BSC_NETWORK, BSC_TOKENS, type SupportedSymbol } from './constants.js';

const ORIGIN = 'https://anomapay.app';
const PATH = /^\/(?:personal|business)\/pay\/([1-9A-HJ-NP-Za-km-z]{180,400})\/?$/;
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function toBase58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = '';
  for (; n > 0n; n /= 58n) out = ALPHABET[Number(n % 58n)] + out;
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}

function fromBase58(text: string): Uint8Array {
  let n = 0n;
  for (const c of text) {
    const digit = ALPHABET.indexOf(c);
    if (digit < 0) throw new Error('not base58');
    n = n * 58n + BigInt(digit);
  }
  const out: number[] = [];
  for (; n > 0n; n >>= 8n) out.unshift(Number(n & 0xffn));
  for (const c of text) {
    if (c !== '1') break;
    out.unshift(0);
  }
  return Uint8Array.from(out);
}

export interface PaymentRequest {
  payAddress: string;
  symbol: SupportedSymbol;
  /** Plain decimal text such as "1200.50". */
  amount: string;
}

export function buildRequestLink({ payAddress, symbol, amount }: PaymentRequest): string {
  if (!isValidPayAddress(payAddress)) throw new TypeError('That is not a complete AnomaPay address.');
  if (!/^\d+(\.\d{1,18})?$/.test(amount) || !(Number(amount) > 0)) throw new RangeError('The amount must be a plain number above zero.');
  const details = new TextEncoder().encode(`${BSC_NETWORK}:${symbol.toLowerCase()}|${amount}`);
  return `${ORIGIN}/personal/pay/${toBase58(Uint8Array.from([...fromBase58(payAddress), ...details]))}`;
}

/**
 * What a request link asks for, or null when it is some other link. `symbol` is null for a token
 * or network this project does not bill in.
 */
export function readRequestLink(link: string): (Omit<PaymentRequest, 'symbol'> & { symbol: SupportedSymbol | null }) | null {
  try {
    const url = new URL(link);
    const data = url.origin === ORIGIN ? PATH.exec(url.pathname)?.[1] : undefined;
    if (!data) return null;
    const bytes = fromBase58(data);
    const payAddress = toBase58(bytes.slice(0, PAY_ADDRESS_BYTE_LENGTH));
    const m = /^([a-z0-9-]+):([^|]+)\|(\d+(?:\.\d+)?)$/i.exec(new TextDecoder().decode(bytes.slice(PAY_ADDRESS_BYTE_LENGTH)));
    if (!m || !isValidPayAddress(payAddress)) return null;
    const symbol = m[1] === BSC_NETWORK ? (Object.keys(BSC_TOKENS) as SupportedSymbol[]).find((s) => s === m[2].toUpperCase()) : undefined;
    return { payAddress, symbol: symbol ?? null, amount: m[3] };
  } catch {
    return null;
  }
}

/** True for a link to AnomaPay's payment page that carries no valid account, so nobody could be paid with it. */
export function hasNoAccount(link: string): boolean {
  const { origin, pathname } = new URL(link);
  const data = origin === ORIGIN ? /^\/(?:personal|business)\/pay\/([^/]*)\/?$/.exec(pathname)?.[1] : undefined;
  if (data === undefined) return false;
  try {
    return !isValidPayAddress(toBase58(fromBase58(data).slice(0, PAY_ADDRESS_BYTE_LENGTH)));
  } catch {
    return true;
  }
}
