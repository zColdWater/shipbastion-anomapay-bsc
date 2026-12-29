/**
 * Slot for the project owner's one real private payment on BNB Smart Chain.
 *
 * It is null until that payment exists. Do not edit it by hand: run
 *
 *   node --experimental-strip-types scripts/record-live-proof.ts 0x…
 *
 * which first checks the hash on the chain (see src/settlement.ts) and then fills it in.
 * While it is null, every payment shown by this project is a practice run and must say so.
 */
export interface LiveProof {
  transactionHash: `0x${string}`;
  blockNumber: number;
  timeIso: string;
  /** Notes used up and made. These counts are public; amounts and people are not. */
  consumed: number;
  created: number;
  bscScanUrl: string;
  anomaExplorerUrl: string | null;
}

/* live-proof:start */
export const LIVE_PROOF: LiveProof | null = null;
/* live-proof:end */
