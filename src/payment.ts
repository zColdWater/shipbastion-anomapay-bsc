/**
 * Turns a list of people and amounts into one private AnomaPay payment and sends it through
 * an `AnomaPayBackend` (demo or live).
 *
 *   preparePayment  picks the notes, adds AnomaPay's fee, signs, and re-checks the result.
 *   submitPayment   sends exactly that payment once and waits for the outcome.
 *   prepareDeposit  makes the request a wallet signs to move USDC/USDT into the private pool.
 */
import {
  ParametersDraftResolver,
  PayloadBuilder,
  decodePayAddress,
  extractUserPublicKeys,
  getConsumedResources,
  isValidPayAddress,
  type AppResource,
  type Parameters,
  type UserKeyring,
} from '@anomaorg/anoma-app-sdk';
import { fromHex, toBase64, toHex } from '@anomaorg/anoma-app-sdk/primitives';
import { hexToBigInt, isAddressEqual, parseUnits, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { getTransferBuilder, randomBytes32Hex } from './anomaArm.js';
import { AnomaPayServiceError, type AnomaPayBackend, type BackendMode, type PaymentStatus } from './backend.js';
import { ANOMA_PERMIT2_ADDRESS, BSC_CHAIN_ID, BSC_TOKENS, type SupportedSymbol } from './constants.js';
import { verifyActionPayload } from './privacyAudit.js';
import type { ActionPayloadVerification } from './types.js';

export interface PaymentRecipient {
  payAddress: string;
  amountRaw: bigint;
}

export interface PreparedPayment {
  mode: BackendMode;
  symbol: SupportedSymbol;
  recipients: PaymentRecipient[];
  /** What the recipients receive, together. */
  amountRaw: bigint;
  feeRaw: bigint;
  /** amount + fee: what leaves the sender's private balance. */
  totalRaw: bigint;
  /** What comes back to the sender as a new note. */
  changeRaw: bigint;
  actionTreeRootHex: Hex;
  parameters: Parameters;
  /** The second look at the finished payment, starting again from its raw form. */
  check: ActionPayloadVerification;
}

/** Largest live payment allowed unless the caller raises it on purpose. */
export const DEFAULT_LIVE_LIMIT_RAW = parseUnits('5', 18);

const MAX_FEE_ROUNDS = 6;

export async function preparePayment(params: {
  backend: AnomaPayBackend;
  keyring: UserKeyring;
  notes: AppResource[];
  symbol: SupportedSymbol;
  recipients: PaymentRecipient[];
}): Promise<PreparedPayment> {
  const { backend, keyring, notes, symbol, recipients } = params;
  if (recipients.length < 1 || recipients.length > 16) {
    throw new RangeError('A payment needs 1 to 16 recipients.');
  }
  for (const r of recipients) {
    if (!isValidPayAddress(r.payAddress)) throw new TypeError('One of the AnomaPay addresses is not valid.');
    if (r.amountRaw <= 0n) throw new RangeError('Every recipient needs an amount above zero.');
  }

  const token = BSC_TOKENS[symbol];
  const publicKeys = extractUserPublicKeys(keyring);
  const chain = await backend.configuration();
  const amountRaw = recipients.reduce((sum, r) => sum + r.amountRaw, 0n);

  const build = (fee: bigint): Parameters => {
    const draft = new ParametersDraftResolver(getTransferBuilder(), publicKeys, keyring.nullifierKeyPair.nk, chain);
    for (const r of recipients) {
      draft.addReceiver({ type: 'AnomaAddress', userPublicKeys: decodePayAddress(r.payAddress), quantity: r.amountRaw, token });
    }
    if (fee > 0n) {
      draft.addReceiver({ type: 'AnomaAddress', userPublicKeys: chain.feePublicKeys, quantity: fee, token });
    }
    return new PayloadBuilder(draft.build(notes)).withAuthorization(keyring.authorityKeyPair.privateKey).build();
  };

  // The fee depends on the size of the payment, and adding the fee changes the size.
  // Like AnomaPay's app, stop once the fee paid is within 5% of the fee asked.
  let feeRaw = 0n;
  let parameters = build(feeRaw);
  for (let round = 0; ; round++) {
    const asked = await backend.estimateFee(token.address, parameters);
    if (feeRaw * 100n >= asked * 95n) break;
    if (round >= MAX_FEE_ROUNDS) throw new AnomaPayServiceError('The fee kept changing. Try again in a minute.');
    feeRaw = asked;
    parameters = build(feeRaw);
  }

  const check = verifyActionPayload({ parameters, expectedAuthorityPublicKey: publicKeys.authorityPublicKey });
  if (!check.valid) throw new Error(`The payment did not pass its own checks: ${check.errors.join('; ')}`);

  const consumed = getConsumedResources(parameters).reduce((sum, c) => sum + c.resource.quantity, 0n);
  const totalRaw = amountRaw + feeRaw;
  return {
    mode: backend.mode,
    symbol,
    recipients: recipients.map((r) => ({ ...r })),
    amountRaw,
    feeRaw,
    totalRaw,
    changeRaw: consumed - totalRaw,
    actionTreeRootHex: check.actionTreeRootHex,
    parameters,
    check,
  };
}

export type PaymentOutcome =
  | { mode: 'demo'; requestId: string; transactionHash: null }
  | { mode: 'live'; requestId: string; transactionHash: Hex };

/** The payment was handed over, but its result is not known yet. */
export class PaymentUnknownError extends Error {
  readonly requestId: string | null;
  constructor(message: string, requestId: string | null) {
    super(message);
    this.name = 'PaymentUnknownError';
    this.requestId = requestId;
  }
}

const alreadySent = new WeakSet<object>();

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });

export async function submitPayment(params: {
  backend: AnomaPayBackend;
  payment: Pick<PreparedPayment, 'mode' | 'totalRaw' | 'parameters'>;
  /** The total the person saw and agreed to. Must equal `payment.totalRaw`. */
  confirmedTotalRaw: bigint;
  liveLimitRaw?: bigint;
  pollMs?: number;
  timeoutMs?: number;
  /** Called once, as soon as the service has the payment and gave it a number. */
  onAccepted?: (requestId: string) => void;
  onStatus?: (status: PaymentStatus['status']) => void;
  signal?: AbortSignal;
}): Promise<PaymentOutcome> {
  const { backend, payment, signal } = params;
  if (payment.mode !== backend.mode) {
    throw new Error(`This payment was prepared for ${payment.mode} mode, not ${backend.mode} mode.`);
  }
  if (params.confirmedTotalRaw !== payment.totalRaw) {
    throw new Error('The confirmed total does not match this payment. Show the new total and ask again.');
  }
  if (backend.mode === 'live' && payment.totalRaw > (params.liveLimitRaw ?? DEFAULT_LIVE_LIMIT_RAW)) {
    throw new RangeError('This is above the safety limit for a live payment.');
  }
  if (signal?.aborted) throw new Error('Stopped before anything was sent.');
  if (alreadySent.has(payment)) throw new Error('This payment was already handed over once.');
  alreadySent.add(payment);

  let requestId: string;
  try {
    ({ requestId } = await backend.submit(payment.parameters));
  } catch (err) {
    // A clear refusal means nothing was accepted. No answer means we do not know.
    if (err instanceof AnomaPayServiceError && err.status !== null && err.status < 500) throw err;
    throw new PaymentUnknownError(
      `The service did not confirm it received the payment (${err instanceof Error ? err.message : 'unknown error'}). ` +
        'Check the balance before trying again.',
      null
    );
  }

  params.onAccepted?.(requestId);
  return waitForPayment({ ...params, requestId });
}

/** Asks for the outcome of a payment that was already handed over. Sends nothing new. */
export async function waitForPayment(params: {
  backend: AnomaPayBackend;
  requestId: string;
  pollMs?: number;
  timeoutMs?: number;
  onStatus?: (status: PaymentStatus['status']) => void;
  signal?: AbortSignal;
}): Promise<PaymentOutcome> {
  const { backend, requestId, onStatus, signal } = params;
  const deadline = Date.now() + (params.timeoutMs ?? 10 * 60_000);
  let last: PaymentStatus['status'] | null = null;
  while (Date.now() < deadline && !signal?.aborted) {
    let current: PaymentStatus | null = null;
    try {
      current = await backend.status(requestId);
    } catch (err) {
      if (!(err instanceof AnomaPayServiceError)) throw err;
      // A missed status reply says nothing about the payment; ask again.
    }
    if (current && current.status !== last) {
      last = current.status;
      onStatus?.(last);
    }
    if (current?.status === 'failed') {
      throw new AnomaPayServiceError(`AnomaPay could not complete the payment: ${current.error ?? 'no reason given'}`);
    }
    if (current?.status === 'completed') {
      if (backend.mode === 'demo') return { mode: 'demo', requestId, transactionHash: null };
      if (current.transactionHash) return { mode: 'live', requestId, transactionHash: current.transactionHash };
      // Marked complete before the hash is attached; the next poll has it.
    }
    await pause(params.pollMs ?? 5_000, signal);
  }
  throw new PaymentUnknownError('Still no final result. The payment may yet go through; do not send it again.', requestId);
}

/* ------------------------------------------------------------------ */
/* Moving USDC/USDT into the private pool                              */
/* ------------------------------------------------------------------ */

export const PERMIT2_TYPES = {
  PermitWitnessTransferFrom: [
    { name: 'permitted', type: 'TokenPermissions' },
    { name: 'spender', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
    { name: 'witness', type: 'Witness' },
  ],
  TokenPermissions: [
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
  ],
  Witness: [{ name: 'actionTreeRoot', type: 'bytes32' }],
} as const;

export interface PreparedDeposit {
  /** Hand this to the wallet (`eth_signTypedData_v4`). It is valid for one deposit only. */
  typedData: {
    domain: { name: 'Permit2'; chainId: number; verifyingContract: Address };
    types: typeof PERMIT2_TYPES;
    primaryType: 'PermitWitnessTransferFrom';
    message: {
      permitted: { token: Address; amount: bigint };
      spender: Address;
      nonce: bigint;
      deadline: bigint;
      witness: { actionTreeRoot: Hex };
    };
  };
  /** Checks the wallet's signature and returns the parameters to submit. */
  finish(signature: Hex): Promise<Parameters>;
}

/**
 * Deposits are public: BscScan shows the wallet and the amount. The wallet must already have
 * allowed the Permit2 contract to move the token. Works for ordinary wallets (65-byte
 * signatures), not for smart-contract wallets.
 */
export async function prepareDeposit(params: {
  backend: AnomaPayBackend;
  keyring: UserKeyring;
  wallet: Address;
  symbol: SupportedSymbol;
  amountRaw: bigint;
  validForSeconds?: number;
}): Promise<PreparedDeposit> {
  const { backend, keyring, wallet, symbol, amountRaw } = params;
  if (amountRaw <= 0n) throw new RangeError('The deposit must be above zero.');
  const chain = await backend.configuration();
  const token = BSC_TOKENS[symbol].address;
  const builder = getTransferBuilder();
  const mint = builder.client.createMintResources({
    userAddress: wallet,
    forwarderAddress: chain.forwarderAddress,
    token,
    quantity: amountRaw,
    keyring,
  });
  const nonceHex = randomBytes32Hex();
  const deadline = Math.floor(Date.now() / 1000) + (params.validForSeconds ?? 1_800);
  const typedData: PreparedDeposit['typedData'] = {
    domain: { name: 'Permit2', chainId: BSC_CHAIN_ID, verifyingContract: ANOMA_PERMIT2_ADDRESS },
    types: PERMIT2_TYPES,
    primaryType: 'PermitWitnessTransferFrom',
    message: {
      permitted: { token, amount: amountRaw },
      spender: chain.forwarderAddress,
      nonce: hexToBigInt(nonceHex),
      deadline: BigInt(deadline),
      witness: { actionTreeRoot: toHex(new Uint8Array(mint.actionTree.root().toBytes())) },
    },
  };
  return {
    typedData,
    async finish(signature) {
      const signer = await recoverTypedDataAddress({ ...typedData, signature });
      if (!isAddressEqual(signer, wallet)) throw new Error('That signature came from a different wallet.');
      return builder.buildMintParameters(
        mint,
        { deadline, nonce: toBase64(fromHex(nonceHex)), signature: toBase64(fromHex(signature)) },
        wallet,
        token,
        keyring
      );
    },
  };
}
