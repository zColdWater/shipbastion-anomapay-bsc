/**
 * Is this receipt true? Two questions, answered from the receipt and from BNB Chain alone.
 *
 *   checkPaymentCode  recomputes the payment code from the amount, the currency and three of the
 *                     four keys in the account address. If one of those was edited and the code was
 *                     not, the receipt no longer fits. The fourth key, the discovery key, isn't in
 *                     the code, so a change there isn't noticed.
 *                     It can't show that a receipt is the original: everything that goes into the
 *                     code is on the receipt, so anyone can make a new code for another amount,
 *                     currency and account.
 *   matchToChain      looks for that code, and for the invoice it was made for, in the public
 *                     record of the transaction. A made-up code isn't there.
 */
import {
  AuthorityVerifyingKey,
  NullifierKey,
  Resource,
  calculateLabelRef,
  calculateValueRefFromAuth,
  calculateValueRefFromUserAddress,
  decodePayAddress,
} from '@anomaorg/anoma-app-sdk';
import { fromBase64, fromHex, toBase64, toHex } from '@anomaorg/anoma-app-sdk/primitives';
import type { Address } from 'viem';
import { ANOMA_BSC_TRANSFER_LOGIC_VK, BSC_ANOMA_ERC20_FORWARDER, BSC_TOKENS, type SupportedSymbol } from './constants.js';
import type { Settlement } from './settlement.js';
import { tieNonce } from './walletPayment.js';

/** The sealed values behind a payment code. They cannot be used to spend the money. */
export type NoteOpening = Record<'logicRef' | 'labelRef' | 'valueRef' | 'nonce' | 'randSeed' | 'nkCommitment', string>;

/** What ties a wallet payment to one wallet and one invoice. The key was used once and opens nothing else. */
export interface WalletTie {
  wallet: Address;
  key: string;
  randSeed: string;
}

export interface PaymentClaim {
  symbol: SupportedSymbol;
  amountRaw: bigint;
  payAddress: string;
  code: string;
  opening: NoteOpening;
}

export interface CodeCheck {
  codeMatches: boolean;
  accountMatches: boolean;
  currencyMatches: boolean;
}

const base64 = (value: { toBytes(): ArrayBuffer | Uint8Array }): string => toBase64(new Uint8Array(value.toBytes()));
const sameBytes = (a: string, b: string): boolean => toHex(fromBase64(a)) === toHex(fromBase64(b));
const transferLogic = () => toBase64(fromHex(`0x${ANOMA_BSC_TRANSFER_LOGIC_VK}`));

/** The account as the payment code holds it: its authority, encryption and nullifier keys. Not its discovery key. */
export function accountSeal(payAddress: string): { valueRef: string; nkCommitment: string } {
  const keys = decodePayAddress(payAddress);
  return {
    valueRef: base64(calculateValueRefFromAuth(new AuthorityVerifyingKey(keys.authorityPublicKey), toHex(keys.encryptionPublicKey))),
    nkCommitment: toBase64(keys.nullifierKeyCommitment),
  };
}

/** What can't be read doesn't match. */
const holds = (check: () => boolean): boolean => {
  try {
    return check();
  } catch {
    return false;
  }
};

/** Three separate answers, so a damaged account is not reported as a wrong amount or currency. */
export function checkPaymentCode({ symbol, amountRaw, payAddress, code, opening }: PaymentClaim): CodeCheck {
  return {
    codeMatches: holds(() => {
      const note = Resource.decode({ ...opening, isEphemeral: false, quantity: amountRaw });
      return note.commitment().toHex().toLowerCase() === code.toLowerCase() && sameBytes(opening.logicRef, transferLogic());
    }),
    accountMatches: holds(() => {
      const owner = accountSeal(payAddress);
      return sameBytes(opening.valueRef, owner.valueRef) && sameBytes(opening.nkCommitment, owner.nkCommitment);
    }),
    currencyMatches: holds(() =>
      sameBytes(opening.labelRef, base64(calculateLabelRef(BSC_ANOMA_ERC20_FORWARDER, BSC_TOKENS[symbol].address)))
    ),
  };
}

export type ChainMatch =
  | 'paid'
  /** The amount, the currency or the account doesn't fit the code on the receipt. */
  | 'changed'
  /** The payment is in this transaction, but it was made for another invoice or from another wallet. */
  | 'other-invoice'
  /** The transaction is real and does not contain this payment. */
  | 'other-transaction'
  | 'failed'
  | 'not-found';

/** Says "paid" only when the amount, the account (without its discovery key), the invoice and the transaction all fit together. */
export function matchToChain(claim: PaymentClaim & { boundTo: string; tie: WalletTie }, settlement: Settlement): ChainMatch {
  const { codeMatches, accountMatches, currencyMatches } = checkPaymentCode(claim);
  if (!codeMatches || !accountMatches || !currencyMatches) return 'changed';
  if (settlement.kind === 'not-found' || settlement.kind === 'failed') return settlement.kind;
  // A payment from a wallet is always a move into AnomaPay made by AnomaPay's own transfer program.
  if (settlement.kind !== 'deposit' || !settlement.codes.includes(claim.code.toLowerCase())) return 'other-transaction';
  try {
    const key = NullifierKey.fromBase64(claim.tie.key);
    const input = Resource.decode({
      logicRef: transferLogic(),
      labelRef: claim.opening.labelRef,
      quantity: claim.amountRaw,
      valueRef: base64(calculateValueRefFromUserAddress(claim.tie.wallet)),
      isEphemeral: true,
      nonce: base64(tieNonce(claim.boundTo)),
      randSeed: claim.tie.randSeed,
      nkCommitment: key.commit().toBase64(),
    });
    return settlement.codes.includes(input.nullifier(key).toHex().toLowerCase()) ? 'paid' : 'other-invoice';
  } catch {
    return 'other-invoice';
  }
}
