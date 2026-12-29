/**
 * Reads a transaction hash back from BNB Smart Chain and says what it really was.
 *
 * This is how the page proves its live payment instead of just printing a link: a hash only
 * counts as private when AnomaPay's production contract executed it, it succeeded, and every
 * event in its record comes from that contract, so no token moved in public. Deposits and withdrawals are recognised too, because their pages on BscScan
 * show the owner's wallet and must not be published by mistake.
 *
 * No SDK or WebAssembly needed, so the page can load this file on its own.
 */
import { decodeEventLog, isAddressEqual, parseAbi, type Address, type Hex } from 'viem';
import {
  ANOMA_BSC_TRANSFER_LOGIC_VK,
  BSC_ANOMA_ERC20_FORWARDER,
  BSC_ANOMA_PROTOCOL_ADAPTER,
  BSC_CHAIN_ID,
  BSC_EXPLORER_URL,
  BSC_RECEIPT_RPC_URLS,
} from './constants.js';

const EVENTS = parseAbi([
  'event TransactionExecuted(bytes32 indexed transactionId)',
  'event ActionExecuted(bytes32 actionTreeRoot, bytes32[] nullifiers, bytes32[] consumedLogicRefs, bytes32[] commitments, bytes32[] createdLogicRefs)',
  'event ForwarderCallExecuted(address indexed untrustedForwarder, bytes input, bytes output)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

export type SettlementKind =
  /** Private to private: no wallet and no amount on the public record. */
  | 'private'
  | 'deposit'
  | 'withdrawal'
  /** Swaps, contract calls, or programs other than the plain transfer. */
  | 'other'
  | 'failed'
  | 'not-anomapay'
  | 'not-found';

export interface Settlement {
  hash: Hex;
  kind: SettlementKind;
  blockNumber: number | null;
  timeIso: string | null;
  /** Notes used up and notes made. The public record shows these counts, never amounts. */
  consumed: number;
  created: number;
  /** Payment codes on the public record, lower-case hex without 0x. */
  codes: string[];
  bscScanUrl: string;
  anomaExplorerUrl: string | null;
}

interface RawLog {
  address: Address;
  topics: [Hex, ...Hex[]];
  data: Hex;
  logIndex?: Hex;
}
export interface RawReceipt {
  status: Hex;
  blockNumber: Hex;
  logs: RawLog[];
}

export const isTransactionHash = (value: string): value is Hex => /^0x[0-9a-fA-F]{64}$/.test(value);

/** Pure reading of a receipt, separate from the network so it can be tested. */
export function readSettlement(hash: Hex, receipt: RawReceipt | null): Settlement {
  const out: Settlement = {
    hash,
    kind: 'not-found',
    blockNumber: null,
    timeIso: null,
    consumed: 0,
    created: 0,
    codes: [],
    bscScanUrl: `${BSC_EXPLORER_URL}/tx/${hash}`,
    anomaExplorerUrl: null,
  };
  if (!receipt) return out;
  out.blockNumber = Number(receipt.blockNumber);
  if (receipt.status !== '0x1') return { ...out, kind: 'failed' };

  const logicRefs = new Set<string>();
  let executed = false;
  let forwarderCalls = 0;
  let fromOtherContracts = 0;
  let intoPool = 0;
  let outOfPool = 0;

  for (const log of receipt.logs) {
    if (!isAddressEqual(log.address, BSC_ANOMA_PROTOCOL_ADAPTER)) fromOtherContracts++;
    let event;
    try {
      event = decodeEventLog({ abi: EVENTS, topics: log.topics, data: log.data });
    } catch {
      continue; // Encrypted notes and other events that do not matter here.
    }
    if (event.eventName === 'Transfer') {
      if (isAddressEqual(event.args.to, BSC_ANOMA_ERC20_FORWARDER)) intoPool++;
      if (isAddressEqual(event.args.from, BSC_ANOMA_ERC20_FORWARDER)) outOfPool++;
      continue;
    }
    if (!isAddressEqual(log.address, BSC_ANOMA_PROTOCOL_ADAPTER)) continue;
    if (event.eventName === 'ForwarderCallExecuted') forwarderCalls++;
    if (event.eventName === 'TransactionExecuted') {
      executed = true;
      // The explorer names a payment by chain, hash and the index of this event.
      if (log.logIndex) {
        out.anomaExplorerUrl = `https://explorer.anoma.net/transactions/${BSC_CHAIN_ID}_${hash.toLowerCase()}_${Number(log.logIndex)}`;
      }
    }
    if (event.eventName === 'ActionExecuted') {
      const { nullifiers, commitments, consumedLogicRefs, createdLogicRefs } = event.args;
      out.consumed += nullifiers.length;
      out.created += commitments.length;
      out.codes.push(...[...nullifiers, ...commitments].map((c) => c.slice(2).toLowerCase()));
      for (const ref of [...consumedLogicRefs, ...createdLogicRefs]) logicRefs.add(ref.slice(2).toLowerCase());
    }
  }

  if (!executed || out.consumed === 0) return { ...out, kind: 'not-anomapay' };
  const plainTransfer = logicRefs.size === 1 && logicRefs.has(ANOMA_BSC_TRANSFER_LOGIC_VK);
  if (!plainTransfer) return { ...out, kind: 'other' };
  if (forwarderCalls === 0 && fromOtherContracts === 0) return { ...out, kind: 'private' };
  if (intoPool > 0 && outOfPool === 0) return { ...out, kind: 'deposit' };
  if (outOfPool > 0 && intoPool === 0) return { ...out, kind: 'withdrawal' };
  return { ...out, kind: 'other' };
}

async function rpc<T>(url: string, method: string, params: unknown[], send: typeof fetch): Promise<T | null> {
  const response = await send(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(12_000),
  });
  const reply = (await response.json()) as { result?: T | null; error?: { message?: string } };
  if (!response.ok || reply.error) throw new Error(reply.error?.message ?? `HTTP ${response.status}`);
  return reply.result ?? null;
}

/**
 * Looks the hash up on several public nodes and returns the first receipt found.
 * Throws when no node answered, so "could not check" is never shown as "not found".
 */
export async function checkSettlement(
  hash: string,
  options: { rpcUrls?: readonly string[]; fetch?: typeof fetch } = {}
): Promise<Settlement> {
  if (!isTransactionHash(hash)) throw new TypeError('A transaction hash is 0x followed by 64 letters and digits.');
  const send = options.fetch ?? globalThis.fetch;
  let answered = false;
  let lastError = '';
  for (const url of options.rpcUrls ?? BSC_RECEIPT_RPC_URLS) {
    try {
      const receipt = await rpc<RawReceipt>(url, 'eth_getTransactionReceipt', [hash], send);
      answered = true;
      if (!receipt) continue;
      const settlement = readSettlement(hash, receipt);
      const block = await rpc<{ timestamp: Hex }>(url, 'eth_getBlockByNumber', [receipt.blockNumber, false], send).catch(
        () => null
      );
      if (block) settlement.timeIso = new Date(Number(block.timestamp) * 1000).toISOString();
      return settlement;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  if (!answered) throw new Error(`No BNB Smart Chain node answered (${lastError}).`);
  return readSettlement(hash, null);
}
