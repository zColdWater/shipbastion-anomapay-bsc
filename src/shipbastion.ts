import { isAddress, keccak256, type Address, type Hex } from 'viem';
import {
  BSC_CHAIN_ID,
  BSC_RPC_URL,
  BSC_USDC_ADDRESS,
  BSC_USDT_ADDRESS,
  SHIPBASTION_API_ORIGIN,
  SHIPBASTION_SECURITY_ENDPOINTS,
} from './constants.js';
import type {
  BscContractScanResult,
  LiveBscProbe,
  LiveShipBastionProbe,
  OpcodeRiskReport,
  ShipBastionEndpointResult,
} from './types.js';

// EIP-1967 implementation & admin storage slots
const EIP1967_IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const EIP1967_ADMIN_SLOT = '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103';

// Privileged 4-byte selectors frequently audited in BSC ERC-20 / Vault contracts
const PRIVILEGED_SELECTORS: Array<{ selector: string; name: string; penalty: number }> = [
  { selector: '40c10f19', name: 'mint(address,uint256)', penalty: 4 },
  { selector: '13af4035', name: 'setOwner(address)', penalty: 5 },
  { selector: '3659cfe6', name: 'upgradeTo(address)', penalty: 6 },
  { selector: '4f1ef286', name: 'upgradeToAndCall(address,bytes)', penalty: 6 },
  { selector: '8456cb59', name: 'pause()', penalty: 2 },
  { selector: 'f9f92be4', name: 'blacklist(address)', penalty: 8 },
  { selector: 'e47d6060', name: 'isBlacklisted(address)', penalty: 4 },
];

function cleanBytecodeHex(raw: string): string {
  const s = raw.trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]*$/.test(s) || s.length % 2 !== 0) {
    throw new TypeError('Bytecode must be an even-length hexadecimal string.');
  }
  return s;
}

/**
 * Strips trailing Solidity CBOR metadata (e.g. `a26469706673...0033`) before opcode
 * disassembly so embedded IPFS/Swarm hashes never trigger false-positive opcodes.
 */
export function stripSolidityMetadata(bytecodeHex: string): string {
  const clean = cleanBytecodeHex(bytecodeHex);
  if (clean.length < 8) return clean;
  const metaLenBytes = Number.parseInt(clean.slice(-4), 16);
  if (
    Number.isFinite(metaLenBytes) &&
    metaLenBytes >= 16 &&
    metaLenBytes <= 256 &&
    (metaLenBytes + 2) * 2 < clean.length
  ) {
    const startByteIdx = clean.length - (metaLenBytes + 2) * 2;
    const prefix = clean.slice(startByteIdx, startByteIdx + 2);
    // CBOR map headers emitted by solc (0xa1..0xa5)
    if (prefix === 'a1' || prefix === 'a2' || prefix === 'a3' || prefix === 'a4' || prefix === 'a5') {
      return clean.slice(0, startByteIdx);
    }
  }
  return clean;
}

export function computeBytecodeHash(bytecodeHex: Hex): Hex {
  const clean = cleanBytecodeHex(bytecodeHex);
  return keccak256(`0x${clean}`);
}

/**
 * PUSH-aware EVM bytecode disassembler (matching ShipBastion's `/v1/security/bytecode-scan`
 * & `/v1/security/evm-contract-bytecode-risk` methodology).
 * Properly skips `PUSH1 (0x60)`..`PUSH32 (0x7f)` immediate data bytes so literal constants
 * never false-positive as `SELFDESTRUCT (0xff)` or `DELEGATECALL (0xf4)`.
 */
export function analyzeEvmBytecode(bytecodeHex: Hex): OpcodeRiskReport {
  const fullClean = cleanBytecodeHex(bytecodeHex);
  const bytecodeHash = keccak256(`0x${fullClean}`);
  const stripped = stripSolidityMetadata(fullClean);
  const bytes = new Uint8Array(stripped.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(stripped.slice(i * 2, i * 2 + 2), 16);
  }

  // Detect EIP-1167 minimal proxy clone runtime (`363d3d373d3d3d363d73<20B>5af43d82803e903d91602b57fd5bf3`)
  const isMinimalProxy1167 =
    fullClean.startsWith('363d3d373d3d3d363d73') && fullClean.includes('5af43d82803e903d91602b57fd5bf3');

  let selfDestructCount = 0;
  let delegateCallCount = 0;
  let callCodeCount = 0;
  let create2Count = 0;
  let txOriginCount = 0;
  const push4Values = new Set<string>();

  for (let pc = 0; pc < bytes.length; ) {
    const op = bytes[pc];
    if (op >= 0x60 && op <= 0x7f) {
      const immLen = op - 0x5f; // PUSH1=1 .. PUSH32=32
      if (op === 0x63 && pc + 4 < bytes.length) {
        let sel = '';
        for (let k = 1; k <= 4; k++) sel += bytes[pc + k].toString(16).padStart(2, '0');
        push4Values.add(sel);
      }
      pc += 1 + immLen;
      continue;
    }
    if (op === 0xff) selfDestructCount++;
    else if (op === 0xf4) delegateCallCount++;
    else if (op === 0xf2) callCodeCount++;
    else if (op === 0xf5) create2Count++;
    else if (op === 0x32) txOriginCount++;
    pc += 1;
  }

  const detectedTrapSelectors: string[] = [];
  const warnings: string[] = [];
  let penalty = 0;

  if (bytes.length === 0) {
    warnings.push('No runtime bytecode found (EOA or self-destructed contract).');
    penalty += 60;
  }
  if (selfDestructCount > 0) {
    warnings.push(`Detected ${selfDestructCount} SELFDESTRUCT (0xff) opcode(s).`);
    penalty += 45;
  }
  if (callCodeCount > 0) {
    warnings.push(`Detected ${callCodeCount} legacy CALLCODE (0xf2) opcode(s).`);
    penalty += 25;
  }
  if (delegateCallCount > 0 && !isMinimalProxy1167) {
    warnings.push(`Detected ${delegateCallCount} DELEGATECALL (0xf4) opcode(s) — verify proxy/admin timelock.`);
    penalty += 10;
  }
  if (txOriginCount > 0) {
    warnings.push(`Detected ${txOriginCount} ORIGIN (0x32 / tx.origin) opcode(s) — phishing auth risk.`);
    penalty += 15;
  }
  if (create2Count > 0) {
    warnings.push(`Detected ${create2Count} CREATE2 (0xf5) opcode(s) — review metamorphic redeploy risk.`);
    penalty += 4;
  }

  for (const s of PRIVILEGED_SELECTORS) {
    if (push4Values.has(s.selector)) {
      detectedTrapSelectors.push(s.name);
      penalty += s.penalty;
    }
  }

  const score = Math.max(0, Math.min(100, 100 - penalty));
  const grade: OpcodeRiskReport['grade'] =
    score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 50 ? 'C' : 'F';
  const isSafeToInteract = score >= 70 && selfDestructCount === 0 && callCodeCount === 0 && bytes.length > 0;

  return {
    bytecodeBytes: fullClean.length / 2,
    bytecodeHash,
    isMinimalProxy1167,
    hasSelfDestruct: selfDestructCount > 0,
    selfDestructCount,
    delegateCallCount,
    callCodeCount,
    create2Count,
    txOriginCount,
    detectedTrapSelectors,
    score,
    grade,
    isSafeToInteract,
    warnings,
  };
}

function parseSlotAddress(slotHex: string | undefined): Address | null {
  if (!slotHex || !/^0x[0-9a-fA-F]{64}$/.test(slotHex)) return null;
  const addr = `0x${slotHex.slice(-40)}`.toLowerCase();
  if (addr === '0x0000000000000000000000000000000000000000') return null;
  return addr as Address;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 6000,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<Response> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export async function probeBscMainnet(
  rpcUrl: string = BSC_RPC_URL,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<LiveBscProbe> {
  const started = performance.now();
  try {
    const res = await fetchWithTimeout(
      rpcUrl,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify([
          { jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] },
          { jsonrpc: '2.0', id: 2, method: 'eth_blockNumber', params: [] },
          { jsonrpc: '2.0', id: 3, method: 'eth_call', params: [{ to: BSC_USDC_ADDRESS, data: '0x313ce567' }, 'latest'] },
          { jsonrpc: '2.0', id: 4, method: 'eth_call', params: [{ to: BSC_USDT_ADDRESS, data: '0x313ce567' }, 'latest'] },
        ]),
      },
      6000,
      fetchImpl
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const batch = (await res.json()) as Array<{ id: number; result?: string }>;
    const byId = new Map(batch.map((r) => [r.id, r.result]));
    const chainId = byId.get(1) ? Number.parseInt(byId.get(1)!, 16) : null;
    const blockNumber = byId.get(2) ? Number.parseInt(byId.get(2)!, 16) : null;
    const usdcDec = byId.get(3) ? Number.parseInt(byId.get(3)!, 16) : 0;
    const usdtDec = byId.get(4) ? Number.parseInt(byId.get(4)!, 16) : 0;
    return {
      ok: chainId === BSC_CHAIN_ID && Boolean(blockNumber),
      chainId,
      blockNumber,
      rpcUrl,
      latencyMs: Math.round(performance.now() - started),
      usdcVerified: usdcDec === 18,
      usdtVerified: usdtDec === 18,
    };
  } catch (err) {
    return {
      ok: false,
      chainId: null,
      blockNumber: null,
      rpcUrl,
      latencyMs: Math.round(performance.now() - started),
      usdcVerified: false,
      usdtVerified: false,
      error: err instanceof Error ? err.message : 'BSC RPC unreachable',
    };
  }
}

/**
 * Fetches live runtime bytecode & EIP-1967 proxy slots from BNB Smart Chain Mainnet
 * (following proxy implementation bytecode automatically) and runs PUSH-aware risk disassembly.
 */
export async function scanBscContractViaRpc(params: {
  address: Address;
  rpcUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<BscContractScanResult> {
  if (!isAddress(params.address)) {
    throw new TypeError(`Invalid BSC contract address: ${params.address}`);
  }
  const rpcUrl = params.rpcUrl ?? BSC_RPC_URL;
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;
  const started = performance.now();

  try {
    const res = await fetchWithTimeout(
      rpcUrl,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify([
          { jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] },
          { jsonrpc: '2.0', id: 2, method: 'eth_getCode', params: [params.address, 'latest'] },
          { jsonrpc: '2.0', id: 3, method: 'eth_getStorageAt', params: [params.address, EIP1967_IMPL_SLOT, 'latest'] },
          { jsonrpc: '2.0', id: 4, method: 'eth_getStorageAt', params: [params.address, EIP1967_ADMIN_SLOT, 'latest'] },
        ]),
      },
      7000,
      fetchImpl
    );
    if (!res.ok) throw new Error(`BSC RPC HTTP ${res.status}`);
    const batch = (await res.json()) as Array<{ id: number; result?: string }>;
    const byId = new Map(batch.map((r) => [r.id, r.result]));
    const blockNumber = byId.get(1) ? Number.parseInt(byId.get(1)!, 16) : null;
    const code = byId.get(2);
    if (typeof code !== 'string') throw new Error('The node did not return the contract code.');
    let bytecode = code as Hex;
    const implementationAddress = parseSlotAddress(byId.get(3));
    const adminAddress = parseSlotAddress(byId.get(4));

    if (implementationAddress) {
      const implRes = await fetchWithTimeout(
        rpcUrl,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 5,
            method: 'eth_getCode',
            params: [implementationAddress, 'latest'],
          }),
        },
        6000,
        fetchImpl
      );
      const implJson = implRes.ok ? ((await implRes.json()) as { result?: string }) : {};
      if (!implJson.result || implJson.result.length <= 2) {
        // Scoring the thin proxy instead would say nothing about the code behind it.
        throw new Error('This is a proxy, and the code behind it could not be read.');
      }
      bytecode = implJson.result as Hex;
    }

    const report = analyzeEvmBytecode(bytecode);
    return {
      ok: true,
      chainId: BSC_CHAIN_ID,
      address: params.address,
      rpcUrl,
      blockNumber,
      implementationAddress,
      adminAddress,
      bytecode,
      report,
      latencyMs: Math.round(performance.now() - started),
    };
  } catch (err) {
    return {
      ok: false,
      chainId: BSC_CHAIN_ID,
      address: params.address,
      rpcUrl,
      blockNumber: null,
      implementationAddress: null,
      adminAddress: null,
      bytecode: '0x',
      report: null,
      latencyMs: Math.round(performance.now() - started),
      error: err instanceof Error ? err.message : 'BSC RPC scan failed',
    };
  }
}

export async function probeShipBastionApi(
  origin: string = SHIPBASTION_API_ORIGIN,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<LiveShipBastionProbe> {
  const started = performance.now();
  try {
    const res = await fetchWithTimeout(`${origin}/health`, { method: 'GET' }, 6000, fetchImpl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as {
      ok?: boolean;
      version?: string;
      routesCount?: number;
      origin?: string;
    };
    return {
      ok: Boolean(data.ok),
      origin: data.origin || origin,
      version: data.version ?? null,
      routesCount: typeof data.routesCount === 'number' ? data.routesCount : null,
      latencyMs: Math.round(performance.now() - started),
    };
  } catch (err) {
    return {
      ok: false,
      origin,
      version: null,
      routesCount: null,
      latencyMs: Math.round(performance.now() - started),
      error: err instanceof Error ? err.message : 'ShipBastion API unreachable',
    };
  }
}

/**
 * Queries a live ShipBastion `/v1/security/*` endpoint.
 * Handles both pre-authorized `200 OK` responses and live x402 v2 `402 Payment Required`
 * quotes cleanly — enabling AnomaPay shielded settlement wrapping without ever exposing
 * the target contract or deployer EOA on BscScan.
 */
export async function queryShipBastionSecurityEndpoint(params: {
  endpointKey: keyof typeof SHIPBASTION_SECURITY_ENDPOINTS;
  query: Record<string, string>;
  origin?: string;
  paymentHeader?: string;
  fetchImpl?: typeof fetch;
}): Promise<ShipBastionEndpointResult> {
  const spec = SHIPBASTION_SECURITY_ENDPOINTS[params.endpointKey];
  const origin = params.origin ?? SHIPBASTION_API_ORIGIN;
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;
  const qs = new URLSearchParams(params.query).toString();
  const url = `${origin}${spec.path}${qs ? `?${qs}` : ''}`;
  const started = performance.now();

  try {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (params.paymentHeader) headers['PAYMENT-SIGNATURE'] = params.paymentHeader;
    const res = await fetchWithTimeout(url, { method: 'GET', headers }, 7000, fetchImpl);
    const body = await res.json().catch(() => null);

    if (res.status === 402) {
      const accepts =
        body && typeof body === 'object' && Array.isArray((body as { accepts?: unknown[] }).accepts)
          ? ((body as { accepts: Array<Record<string, unknown>> }).accepts[0] ?? null)
          : null;
      // ShipBastion quotes in USDC, which has 6 decimals on the networks it accepts.
      const quoted = typeof accepts?.amount === 'string' && /^\d+$/.test(accepts.amount) ? Number(accepts.amount) / 1e6 : undefined;
      return {
        endpoint: spec.path,
        url,
        httpStatus: 402,
        mode: 'x402_payment_required',
        x402PriceUsd: quoted,
        x402PayTo: typeof accepts?.payTo === 'string' ? accepts.payTo : undefined,
        x402Network: typeof accepts?.network === 'string' ? accepts.network : undefined,
        payload: body,
        latencyMs: Math.round(performance.now() - started),
      };
    }

    if (res.ok) {
      return {
        endpoint: spec.path,
        url,
        httpStatus: res.status,
        mode: 'live_200',
        payload: body,
        latencyMs: Math.round(performance.now() - started),
      };
    }

    return {
      endpoint: spec.path,
      url,
      httpStatus: res.status,
      mode: 'offline_fallback',
      error: `HTTP ${res.status}`,
      latencyMs: Math.round(performance.now() - started),
    };
  } catch (err) {
    return {
      endpoint: spec.path,
      url,
      httpStatus: 0,
      mode: 'offline_fallback',
      error: err instanceof Error ? err.message : 'Network error',
      latencyMs: Math.round(performance.now() - started),
    };
  }
}
