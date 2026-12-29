/**
 * Walks one split payment through the whole sending path in demo mode.
 *
 *   npm run build && node --experimental-strip-types scripts/submission-demo.ts
 *
 * The notes, signatures and checks are made by the real AnomaPay SDK. The balance is made up,
 * nothing is sent, and there is no transaction hash at the end, because there is no transaction.
 */
import { formatUnits, parseUnits } from 'viem';
import {
  createDemoBackend,
  createDemoPersonas,
  initAnomaArmNode,
  mintShieldedBscNote,
  planBpsSplit,
  preparePayment,
  submitPayment,
} from '../dist/node.js';

await initAnomaArmNode();
const backend = createDemoBackend();
const people = createDemoPersonas(true);
const money = (raw: bigint) => `${formatUnits(raw, 18)} USDC`;
console.log(`${backend.label}\n`);

const note = mintShieldedBscNote({
  owner: people.owner,
  deployerEoa: '0x999900000000000000000000000000000000d301',
  symbol: 'USDC',
  amountHuman: '4',
}).mintedNote;

const shares = planBpsSplit({
  totalRaw: parseUnits('3', 18),
  symbol: 'USDC',
  recipients: [
    { id: 'auditor', label: 'Lead auditor', role: 'auditor', payAddress: people.auditor.payAddress, bps: 7000 },
    { id: 'researcher', label: 'Researcher', role: 'researcher', payAddress: people.researcher.payAddress, bps: 3000 },
  ],
});
const payment = await preparePayment({
  backend,
  keyring: people.owner.keyring,
  notes: [note],
  symbol: 'USDC',
  recipients: shares.map((s) => ({ payAddress: s.recipient.payAddress, amountRaw: s.amountRaw })),
});
for (const s of shares) console.log(`${s.recipient.label.padEnd(14)} ${money(s.amountRaw)}`);
console.log(`${'Service fee'.padEnd(14)} ${money(payment.feeRaw)} (made up in demo mode)`);
console.log(`${'Change to you'.padEnd(14)} ${money(payment.changeRaw)}\n`);

const outcome = await submitPayment({
  backend,
  payment,
  confirmedTotalRaw: payment.totalRaw,
  pollMs: 50,
  onStatus: (status) => console.log(`status: ${status}`),
});
console.log(`\nDemo reference ${outcome.requestId}. Transaction hash: ${outcome.transactionHash ?? 'none, this was a demo'}.`);
