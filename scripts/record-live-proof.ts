/**
 * Puts the hash of the owner's real private payment on the page.
 *
 *   npm run build && node --experimental-strip-types scripts/record-live-proof.ts 0x…
 *
 * The hash is checked on BNB Smart Chain first. Only a finished private-to-private payment is
 * accepted: the page of a deposit or withdrawal on BscScan shows the wallet that made it.
 * Changes local files only. Add --check to look without saving, or --clear to empty the slot.
 */
import fs from 'node:fs';
import { checkSettlement, type LiveProof, type Settlement } from '../dist/index.js';

const SLOT = new URL('../src/liveProof.ts', import.meta.url);
const REFUSED: Record<Exclude<Settlement['kind'], 'private'>, string> = {
  deposit: 'This is a deposit. Its public page shows your wallet and the amount. Use the hash of the private payment instead.',
  withdrawal: 'This is a withdrawal. Its public page shows a wallet and the amount. Use the hash of the private payment instead.',
  other: 'This is an AnomaPay transaction, but not a plain private payment (for example a swap).',
  failed: 'This transaction failed on the chain.',
  'not-anomapay': 'This transaction was not made through AnomaPay.',
  'not-found': 'BNB Smart Chain does not know this hash. If you paid seconds ago, wait a minute and try again.',
};

function save(proof: LiveProof | null) {
  const source = fs.readFileSync(SLOT, 'utf8');
  const block = /\/\* live-proof:start \*\/[\s\S]*?\/\* live-proof:end \*\//;
  if (!block.test(source)) throw new Error('The markers in src/liveProof.ts are missing.');
  const value = proof ? JSON.stringify(proof, null, 2) : 'null';
  const next = `/* live-proof:start */\nexport const LIVE_PROOF: LiveProof | null = ${value};\n/* live-proof:end */`;
  fs.writeFileSync(SLOT, source.replace(block, () => next));
}

const args = process.argv.slice(2);
const pasted = args.find((a) => !a.startsWith('--'));
// The bare hash, or a whole BscScan or Anoma explorer link.
const hash = pasted && /0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/.exec(pasted)?.[0];

if (args.includes('--clear')) {
  save(null);
  console.log('The slot is empty again. Every payment on the page counts as a practice run.');
} else if (!pasted) {
  console.error('Usage: node --experimental-strip-types scripts/record-live-proof.ts 0x… [--check]');
  process.exitCode = 2;
} else if (!hash) {
  console.error('Not saved. A transaction hash is 0x followed by 64 letters and digits. Copy it again.');
  process.exitCode = 2;
} else {
  const s = await checkSettlement(hash);
  if (s.kind !== 'private') {
    console.error(`Not saved. ${REFUSED[s.kind]}`);
    process.exitCode = 1;
  } else if (s.blockNumber === null || !s.timeIso) {
    console.error('Not saved. The payment is fine, but its block time could not be read. Try again.');
    process.exitCode = 1;
  } else {
    console.log(`Private payment confirmed in block ${s.blockNumber} (${s.timeIso}).`);
    console.log(`Public record: ${s.consumed} note(s) used, ${s.created} created. No names, wallets or amounts.`);
    console.log(s.bscScanUrl);
    if (args.includes('--check')) {
      console.log('Checked only. Nothing was saved.');
    } else {
      save({
        transactionHash: s.hash,
        blockNumber: s.blockNumber,
        timeIso: s.timeIso,
        consumed: s.consumed,
        created: s.created,
        bscScanUrl: s.bscScanUrl,
        anomaExplorerUrl: s.anomaExplorerUrl,
      });
      console.log('Saved in src/liveProof.ts. Rebuild the page with: npm run build:site');
    }
  }
}
