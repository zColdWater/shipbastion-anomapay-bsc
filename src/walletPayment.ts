/**
 * Paying an AnomaPay account straight from an ordinary wallet, in one step.
 *
 * The client needs no AnomaPay account. Their wallet signs a Permit2 message that lets AnomaPay's
 * token contract take exactly this amount, for exactly this payment, until a deadline. AnomaPay's
 * service then makes the proof and sends the transaction. The signature covers the root of the
 * whole payment, so nobody, the service included, can point the money at another account.
 *
 * What stays public: the wallet and the amount, as in every move into AnomaPay. What does not:
 * the account that was paid.
 *
 * Built only from the SDK's own parts. The other side of it is AnomaPay's deposit, which has the
 * same shape: one public input, one private output, and no fee taken from the payment.
 */
import {
  NullifierKey,
  PayloadBuilder,
  Resource,
  calculateLabelRef,
  calculateValueRefFromUserAddress,
  decodePayAddress,
  getCreatedResources,
  isValidPayAddress,
  randomBytes,
  Digest,
  type Parameters,
} from '@anomaorg/anoma-app-sdk';
import { fromHex, toBase64 } from '@anomaorg/anoma-app-sdk/primitives';
import {
  decodeFunctionResult,
  encodeFunctionData,
  getTypesForEIP712Domain,
  hexToBigInt,
  isAddressEqual,
  isHex,
  keccak256,
  numberToHex,
  parseAbi,
  recoverTypedDataAddress,
  serializeTypedData,
  stringToHex,
  type Address,
  type Hex,
  type TypedDataDefinition,
} from 'viem';
import { getTransferBuilder, randomBytes32Hex } from './anomaArm.js';
import { AnomaPayServiceError, type AnomaPayBackend, type BackendMode } from './backend.js';
import { ANOMA_BSC_TRANSFER_LOGIC_VK, ANOMA_PERMIT2_ADDRESS, BSC_CHAIN_ID, BSC_TOKENS, type SupportedSymbol } from './constants.js';
import { DEFAULT_LIVE_LIMIT_RAW, PERMIT2_TYPES, submitPayment, type PreparedDeposit } from './payment.js';
import type { NoteOpening, WalletTie } from './paymentReceipt.js';
import { verifyActionPayload } from './privacyAudit.js';

const ERC20 = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function balanceOf(address owner) view returns (uint256)',
]);

/** Stands where the signature goes while the payment is only being priced. */
const PLACEHOLDER_SIGNATURE = new Uint8Array(65).fill(27, 64);

export interface PreparedWalletPayment {
  mode: BackendMode;
  symbol: SupportedSymbol;
  payAddress: string;
  wallet: Address;
  amountRaw: bigint;
  /** AnomaPay's own fee: asked for each payment, and always zero, because any other answer stops it here. */
  feeRaw: 0n;
  /** After this moment the signature is worthless, so an unanswered payment can no longer happen. */
  expiresAt: Date;
  /** Lets Permit2 move exactly this amount. Needed once, before signing. */
  approval: { to: Address; data: Hex };
  typedData: PreparedDeposit['typedData'];
  /** What the receipt needs to recognise this payment on BNB Chain later. */
  proof: { code: string; opening: NoteOpening; tie: WalletTie };
  /** Checks the wallet's signature and returns the finished payment. */
  finish(signature: Hex): Promise<Parameters>;
}

export async function prepareWalletPayment(params: {
  backend: AnomaPayBackend;
  payAddress: string;
  wallet: Address;
  symbol: SupportedSymbol;
  amountRaw: bigint;
  /** Text this payment belongs to, such as an invoice. Its receipt then fits no other text. */
  boundTo?: string;
  liveLimitRaw?: bigint;
  validForSeconds?: number;
}): Promise<PreparedWalletPayment> {
  const { backend, payAddress, wallet, symbol, amountRaw } = params;
  if (!isValidPayAddress(payAddress)) throw new TypeError('That is not a complete AnomaPay address.');
  if (amountRaw <= 0n) throw new RangeError('The amount must be above zero.');
  if (backend.mode === 'live' && amountRaw > (params.liveLimitRaw ?? DEFAULT_LIVE_LIMIT_RAW)) {
    throw new RangeError('This is above the safety limit for a live payment.');
  }

  // Refuses a service that names other contracts than the ones in src/constants.ts.
  const chain = await backend.configuration();
  const token = BSC_TOKENS[symbol];
  const payee = decodePayAddress(payAddress);
  const { client } = getTransferBuilder();

  const oneTimeKey = new NullifierKey(randomBytes());
  const money = Resource.create(
    Digest.fromHex(ANOMA_BSC_TRANSFER_LOGIC_VK),
    calculateLabelRef(chain.forwarderAddress, token.address),
    amountRaw,
    calculateValueRefFromUserAddress(wallet),
    true,
    params.boundTo === undefined ? Digest.fromBytes(randomBytes()) : tieNonce(params.boundTo),
    oneTimeKey.commit()
  );
  const note = client.createTransferResource({
    forwarderAddress: chain.forwarderAddress,
    quantity: amountRaw,
    receiverPublicKeys: payee,
    token: token.address,
  });

  const nonceHex = randomBytes32Hex();
  const deadline = Math.floor(Date.now() / 1000) + (params.validForSeconds ?? 1_800);
  const assemble = (signature: string) =>
    new PayloadBuilder({
      intents: [
        {
          consume: {
            type: 'EvmAddress',
            address: wallet,
            permit2Data: { deadline, nonce: toBase64(fromHex(nonceHex)), signature },
            resource: money,
            nullifierKey: oneTimeKey,
            token,
          },
        },
        { create: { resource: note, receiver: { type: 'AnomaAddress', userPublicKeys: payee, quantity: amountRaw, token } } },
      ],
    });

  // The root and the codes are read back from the assembled payment, not taken from the parts.
  const draft = assemble(toBase64(PLACEHOLDER_SIGNATURE)).build();
  const { actionTreeRootHex: root, codes } = verifyActionPayload({ parameters: draft });
  const created = getCreatedResources(draft)[0];
  const code = codes[1]; // one public input, then one private output
  if (!created || !code || codes.length !== 2) throw new Error('The payment could not be built.');
  const { quantity: _q, isEphemeral: _e, ...opening } = created.resource;

  // On 30 December 2026 the service named a fee of zero for a payment of this shape. If that
  // changes, the person has to pay inside AnomaPay, where the fee is part of the payment.
  const fee = await backend.estimateFee(token.address, draft);
  if (fee > 0n) throw new AnomaPayServiceError('AnomaPay now asks a fee for payments from a wallet.');

  const typedData: PreparedWalletPayment['typedData'] = {
    domain: { name: 'Permit2', chainId: BSC_CHAIN_ID, verifyingContract: ANOMA_PERMIT2_ADDRESS },
    types: PERMIT2_TYPES,
    primaryType: 'PermitWitnessTransferFrom',
    message: {
      permitted: { token: token.address, amount: amountRaw },
      spender: chain.forwarderAddress,
      nonce: hexToBigInt(nonceHex),
      deadline: BigInt(deadline),
      witness: { actionTreeRoot: root },
    },
  };

  return {
    mode: backend.mode,
    symbol,
    payAddress,
    wallet,
    amountRaw,
    feeRaw: 0n,
    expiresAt: new Date(deadline * 1000),
    approval: {
      to: token.address,
      data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [ANOMA_PERMIT2_ADDRESS, amountRaw] }),
    },
    typedData,
    proof: {
      code,
      opening,
      tie: { wallet, key: oneTimeKey.toBase64(), randSeed: money.encode().randSeed },
    },
    async finish(signature) {
      const signer = await recoverTypedDataAddress({ ...typedData, signature });
      if (!isAddressEqual(signer, wallet)) throw new Error('That signature came from a different wallet.');
      const parameters = assemble(toBase64(fromHex(signature))).build();
      // Second look, starting again from the finished payment: same root, and nothing gained or lost.
      const check = verifyActionPayload({ parameters });
      if (check.actionTreeRootHex !== root || !check.conservationBalanced || !check.noncesMatchArmSpec) {
        throw new Error('The payment did not pass its own checks.');
      }
      return parameters;
    },
  };
}

/** Where the text a payment belongs to goes in: the one free number of its public input. */
export const tieNonce = (text: string): Digest => Digest.fromHex(keccak256(stringToHex(`private-invoice/1|${text}`)).slice(2));

/* ------------------------------------------------------------------ */
/* Talking to the wallet                                               */
/* ------------------------------------------------------------------ */

/** What browser wallets put on the page (EIP-1193). */
export interface WalletProvider {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
}

export type WalletProblem = 'refused' | 'network' | 'account' | 'balance' | 'approval' | 'signature';

/** Something stopped before the payment was handed over. No money moved. */
export class WalletStopError extends Error {
  readonly problem: WalletProblem;
  constructor(problem: WalletProblem, message: string) {
    super(message);
    this.name = 'WalletStopError';
    this.problem = problem;
  }
}

const said = (err: unknown): string => {
  const message = (err as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message.slice(0, 200) : 'no reason given';
};
const isRefusal = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === 4001;

async function ask(provider: WalletProvider, problem: WalletProblem, method: string, params?: unknown[]): Promise<unknown> {
  try {
    return await provider.request({ method, ...(params ? { params } : {}) });
  } catch (err) {
    if (isRefusal(err)) throw new WalletStopError('refused', 'The request was refused in the wallet.');
    throw new WalletStopError(problem, `The wallet answered: ${said(err)}`);
  }
}

const onBnbChain = async (provider: WalletProvider): Promise<boolean> =>
  Number(await ask(provider, 'network', 'eth_chainId')) === BSC_CHAIN_ID;

/** Asks for an account and moves the wallet to BNB Chain. */
export async function connectWallet(provider: WalletProvider): Promise<Address> {
  const accounts = await ask(provider, 'account', 'eth_requestAccounts');
  const wallet = Array.isArray(accounts) ? (accounts[0] as unknown) : undefined;
  if (!isHex(wallet) || wallet.length !== 42) throw new WalletStopError('account', 'The wallet named no account.');
  if (!(await onBnbChain(provider))) {
    await ask(provider, 'network', 'wallet_switchEthereumChain', [{ chainId: numberToHex(BSC_CHAIN_ID) }]);
    if (!(await onBnbChain(provider))) throw new WalletStopError('network', 'The wallet is not on BNB Chain.');
  }
  return wallet as Address;
}

const pause = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

/** `approve`: the wallet asks for the approval. `sign`: it asks for the signature. `send`: the service has it next. */
export type WalletStep = 'approve' | 'approving' | 'sign' | 'send';

/**
 * Runs a prepared payment: approval if needed, signature, hand-over. Everything that throws a
 * `WalletStopError` happened before the hand-over, so nothing was paid.
 */
export async function payFromWallet(params: {
  provider: WalletProvider;
  backend: AnomaPayBackend;
  payment: PreparedWalletPayment;
  /** The amount the person saw and agreed to. */
  confirmedTotalRaw: bigint;
  onStep?: (step: WalletStep) => void;
  onAccepted?: (requestId: string) => void;
  pollMs?: number;
  timeoutMs?: number;
}): ReturnType<typeof submitPayment> {
  const { provider, backend, payment, onStep, pollMs = 3_000 } = params;
  const { wallet, amountRaw, approval } = payment;
  if (params.confirmedTotalRaw !== amountRaw) {
    throw new Error('The confirmed total does not match this payment. Show the new total and ask again.');
  }
  if (!(await onBnbChain(provider))) throw new WalletStopError('network', 'The wallet is not on BNB Chain.');

  const read = async (functionName: 'balanceOf' | 'allowance'): Promise<bigint> => {
    const data =
      functionName === 'balanceOf'
        ? encodeFunctionData({ abi: ERC20, functionName, args: [wallet] })
        : encodeFunctionData({ abi: ERC20, functionName, args: [wallet, ANOMA_PERMIT2_ADDRESS] });
    const result = await ask(provider, 'network', 'eth_call', [{ to: approval.to, data }, 'latest']);
    try {
      return decodeFunctionResult({ abi: ERC20, functionName, data: result as Hex });
    } catch {
      throw new WalletStopError('network', 'The wallet could not read BNB Chain.');
    }
  };

  if ((await read('balanceOf')) < amountRaw) {
    throw new WalletStopError('balance', `This wallet holds less ${payment.symbol} than the invoice asks for.`);
  }
  if ((await read('allowance')) < amountRaw) {
    onStep?.('approve');
    const hash = await ask(provider, 'approval', 'eth_sendTransaction', [{ from: wallet, ...approval, value: '0x0' }]);
    onStep?.('approving');
    for (;;) {
      if (payment.expiresAt.getTime() - Date.now() < 60_000) {
        throw new WalletStopError('approval', 'The approval took too long.');
      }
      const receipt = (await ask(provider, 'approval', 'eth_getTransactionReceipt', [hash])) as { status?: unknown } | null;
      if (receipt?.status !== undefined) {
        if (Number(receipt.status) !== 1) throw new WalletStopError('approval', 'The approval failed on BNB Chain.');
        break;
      }
      await pause(pollMs);
    }
    // Some wallets let the person type a smaller amount.
    if ((await read('allowance')) < amountRaw) throw new WalletStopError('approval', 'The approval was for a smaller amount.');
  }

  onStep?.('sign');
  const { domain, types, primaryType, message } = payment.typedData;
  // Wallets need the domain's own type in the list; without it the signature is for no contract at all.
  const full = { domain, primaryType, message, types: { EIP712Domain: getTypesForEIP712Domain({ domain }), ...types } };
  const text = serializeTypedData(full as unknown as TypedDataDefinition);
  const signature = await ask(provider, 'signature', 'eth_signTypedData_v4', [wallet, text]);
  let parameters: Parameters;
  try {
    parameters = await payment.finish(signature as Hex);
  } catch (err) {
    throw new WalletStopError('signature', said(err));
  }

  onStep?.('send');
  return submitPayment({
    backend,
    payment: { mode: payment.mode, totalRaw: amountRaw, parameters },
    confirmedTotalRaw: params.confirmedTotalRaw,
    ...(params.onAccepted ? { onAccepted: params.onAccepted } : {}),
    pollMs,
    ...(params.timeoutMs === undefined ? {} : { timeoutMs: params.timeoutMs }),
  });
}
