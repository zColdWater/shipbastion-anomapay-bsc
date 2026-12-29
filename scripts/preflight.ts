/**
 * Is AnomaPay on BNB Smart Chain ready for a payment right now?
 *
 *   npm run build && node --experimental-strip-types scripts/preflight.ts
 *
 * Reads public chain data only. No wallet, no key, no cost. Exit code 0 means ready.
 */
import { createPublicClient, erc20Abi, fallback, formatUnits, http, parseAbi } from 'viem';
import {
  ANOMAPAY_APP_URL,
  ANOMA_BSC_TRANSFER_LOGIC_VK,
  ANOMA_PERMIT2_ADDRESS,
  BSC_ANOMA_ERC20_FORWARDER,
  BSC_ANOMA_GENERIC_FORWARDER,
  BSC_ANOMA_PROTOCOL_ADAPTER,
  BSC_RECEIPT_RPC_URLS,
  BSC_TOKENS,
} from '../dist/index.js';

const adapterAbi = parseAbi([
  'function paused() view returns (bool)',
  'function riscZeroVerifierPaused() view returns (bool)',
  'function commitmentCount() view returns (uint256)',
  'function isLogicRefDenied(bytes32 logicRef, bool consumed) view returns (bool)',
]);

const client = createPublicClient({
  transport: fallback(BSC_RECEIPT_RPC_URLS.map((url) => http(url, { timeout: 12_000 }))),
});

let ready = true;
function report(ok: boolean, text: string) {
  if (!ok) ready = false;
  console.log(`${ok ? 'ok  ' : 'STOP'}  ${text}`);
}

const chainId = await client.getChainId();
report(chainId === 56, `BNB Smart Chain answers (chain ${chainId})`);

for (const [name, address] of [
  ['AnomaPay protocol adapter', BSC_ANOMA_PROTOCOL_ADAPTER],
  ['AnomaPay token forwarder', BSC_ANOMA_ERC20_FORWARDER],
  ['AnomaPay call forwarder', BSC_ANOMA_GENERIC_FORWARDER],
  ['Permit2', ANOMA_PERMIT2_ADDRESS],
] as const) {
  const code = await client.getCode({ address });
  report(Boolean(code && code !== '0x'), `${name} exists at ${address}`);
}

const adapter = { address: BSC_ANOMA_PROTOCOL_ADAPTER, abi: adapterAbi } as const;
const transfer = `0x${ANOMA_BSC_TRANSFER_LOGIC_VK}` as const;
report(!(await client.readContract({ ...adapter, functionName: 'paused' })), 'Payments are not paused');
report(!(await client.readContract({ ...adapter, functionName: 'riscZeroVerifierPaused' })), 'The proof verifier is not paused');
for (const consumed of [true, false]) {
  const denied = await client.readContract({ ...adapter, functionName: 'isLogicRefDenied', args: [transfer, consumed] });
  report(!denied, `The transfer program may ${consumed ? 'spend' : 'create'} notes`);
}

const count = await client.readContract({ ...adapter, functionName: 'commitmentCount' });
console.log(`\nNotes created on this chain so far: ${count}`);
for (const token of Object.values(BSC_TOKENS)) {
  const held = await client.readContract({
    address: token.address,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [BSC_ANOMA_ERC20_FORWARDER],
  });
  console.log(`${token.symbol} in the private pool: ${Number(formatUnits(held, token.decimals)).toFixed(2)}`);
}

console.log(
  ready
    ? `\nReady. Next: open ${ANOMAPAY_APP_URL} and follow scripts/LIVE_TRANSFER_RUNBOOK.md`
    : '\nNot ready. Do not move money. Check https://x.com/AnomaPay and try again later.'
);
process.exitCode = ready ? 0 : 1;
