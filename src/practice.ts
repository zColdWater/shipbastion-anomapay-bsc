/**
 * The page's practice run.
 *
 * It goes down the same road as a real payment: `preparePayment`, then `submitPayment`. Two things
 * in it are pretend. The balance has no money behind it, and the service at the end of the road is
 * `createDemoBackend`, which sends nothing and never returns a transaction hash. A live payment
 * would swap in `createHttpBackend` and real notes; the code in between would not change.
 */
import { toHex } from '@anomaorg/anoma-app-sdk/primitives';
import { formatUnits, type Address } from 'viem';
import { createPersonaIdentity, ensureAnomaWasm, mintShieldedBscNote } from './anomaArm.js';
import { createDemoBackend, type AnomaPayBackend, type PaymentStatus } from './backend.js';
import { BSC_TOKENS, type SupportedSymbol } from './constants.js';
import { preparePayment, submitPayment, type PreparedPayment } from './payment.js';

export interface PracticeRun {
  backend: AnomaPayBackend;
  payment: PreparedPayment;
}

/** Builds, signs and checks the payment. Show `payment.totalRaw` to the person before going on. */
export async function preparePractice(params: {
  payAddress: string;
  amountRaw: bigint;
  symbol: SupportedSymbol;
}): Promise<PracticeRun> {
  await ensureAnomaWasm();
  const { decimals } = BSC_TOKENS[params.symbol];
  const backend = createDemoBackend();

  // A one-time client with a made-up balance: enough for the fee, with change left over.
  const client = createPersonaIdentity({ id: 'client', label: 'Practice client', role: 'owner', randomize: true });
  const { mintedNote } = mintShieldedBscNote({
    owner: client,
    deployerEoa: toHex(globalThis.crypto.getRandomValues(new Uint8Array(20))) as Address,
    symbol: params.symbol,
    amountHuman: formatUnits(params.amountRaw * 2n + 10n ** BigInt(decimals), decimals),
  });

  const payment = await preparePayment({
    backend,
    keyring: client.keyring,
    notes: [mintedNote],
    symbol: params.symbol,
    recipients: [{ payAddress: params.payAddress, amountRaw: params.amountRaw }],
  });
  return { backend, payment };
}

export interface PracticeOutcome {
  /** Starts with `demo-`. It is not a transaction hash and cannot be looked up anywhere. */
  reference: string;
  /** What the demo service said. It only counts through these; no proof is made. */
  steps: PaymentStatus['status'][];
}

export async function submitPractice(run: PracticeRun, confirmedTotalRaw: bigint): Promise<PracticeOutcome> {
  const steps: PracticeOutcome['steps'] = [];
  if (run.backend.mode !== 'demo') throw new Error('A practice run only works in demo mode.');
  const outcome = await submitPayment({
    ...run,
    confirmedTotalRaw,
    pollMs: 0,
    onStatus: (status) => steps.push(status),
  });
  return { reference: outcome.requestId, steps };
}
