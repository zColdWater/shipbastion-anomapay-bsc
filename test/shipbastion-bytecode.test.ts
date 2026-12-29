import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Hex } from 'viem';
import {
  BSC_USDC_ADDRESS,
  analyzeEvmBytecode,
  probeBscMainnet,
  probeShipBastionApi,
  queryShipBastionSecurityEndpoint,
  scanBscContractViaRpc,
  stripSolidityMetadata,
} from '../dist/node.js';

describe('ShipBastion PUSH-Aware EVM Bytecode Risk Disassembler', () => {
  it('ignores 0xff/0xf4/0x32 bytes embedded inside PUSH immediate data (zero false positives)', () => {
    // PUSH32 containing 0xff (SELFDESTRUCT), 0xf4 (DELEGATECALL), 0x32 (ORIGIN) as literal data, then STOP
    const push32Data = 'ff'.repeat(16) + 'f4'.repeat(8) + '32'.repeat(8);
    const cleanCode = `0x7f${push32Data}5000` as Hex;
    const report = analyzeEvmBytecode(cleanCode);
    assert.equal(report.selfDestructCount, 0);
    assert.equal(report.delegateCallCount, 0);
    assert.equal(report.txOriginCount, 0);
    assert.equal(report.score, 100);
    assert.equal(report.grade, 'A');
    assert.equal(report.isSafeToInteract, true);
  });

  it('flags real executable SELFDESTRUCT, tx.origin, and privileged trap selectors', () => {
    // PUSH4 0x40c10f19 (mint), PUSH4 0xf9f92be4 (blacklist), ORIGIN (0x32), SELFDESTRUCT (0xff)
    const riskyCode = '0x6340c10f195063f9f92be4503250ff' as Hex;
    const report = analyzeEvmBytecode(riskyCode);
    assert.equal(report.hasSelfDestruct, true);
    assert.equal(report.selfDestructCount, 1);
    assert.equal(report.txOriginCount, 1);
    assert.ok(report.detectedTrapSelectors.includes('mint(address,uint256)'));
    assert.ok(report.detectedTrapSelectors.includes('blacklist(address)'));
    assert.equal(report.isSafeToInteract, false);
    assert.equal(report.grade, 'F');
  });

  it('strips trailing Solidity CBOR metadata cleanly before disassembly', () => {
    const body = '608060405200';
    // Fake 20-byte CBOR metadata containing 0xff bytes + 2-byte length 0x0014
    const meta = 'a2' + 'ff'.repeat(19) + '0014';
    const stripped = stripSolidityMetadata(`0x${body}${meta}`);
    assert.equal(stripped, body);
    const rep = analyzeEvmBytecode(`0x${body}${meta}` as Hex);
    assert.equal(rep.selfDestructCount, 0);
    assert.equal(rep.score, 100);
  });

  it('detects EIP-1167 minimal proxy clones without penalizing DELEGATECALL', () => {
    const clone = '0x363d3d373d3d3d363d7311111111111111111111111111111111111111115af43d82803e903d91602b57fd5bf3' as Hex;
    const rep = analyzeEvmBytecode(clone);
    assert.equal(rep.isMinimalProxy1167, true);
    assert.equal(rep.delegateCallCount, 1);
    assert.equal(rep.score, 100);
    assert.equal(rep.isSafeToInteract, true);
  });
});

describe('ShipBastion /v1/security/* x402 Wrapper & BSC RPC Scanner (Mocked Fetch)', () => {
  it('parses an HTTP 402 (x402 v2) price quote', async () => {
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          x402Version: 2,
          accepts: [
            {
              scheme: 'exact',
              network: 'eip155:8453',
              payTo: '0x2222222222222222222222222222222222222222',
              amount: '80000',
            },
          ],
        }),
        { status: 402, headers: { 'content-type': 'application/json' } }
      )) as unknown as typeof fetch;

    const res = await queryShipBastionSecurityEndpoint({
      endpointKey: 'evmContractBytecodeRisk',
      query: { address: BSC_USDC_ADDRESS, chain: 'bsc' },
      fetchImpl: mockFetch,
    });
    assert.equal(res.httpStatus, 402);
    assert.equal(res.mode, 'x402_payment_required');
    assert.equal(res.x402PriceUsd, 0.08);
    assert.equal(res.x402PayTo, '0x2222222222222222222222222222222222222222');
  });

  it('follows EIP-1967 proxy implementation slot on BSC RPC and scores implementation bytecode', async () => {
    const implAddr = '0x000000000000000000000000000000000000beef';
    const paddedImpl = `0x${'0'.repeat(24)}${implAddr.slice(2)}`;
    const mockFetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (Array.isArray(body)) {
        return new Response(
          JSON.stringify([
            { jsonrpc: '2.0', id: 1, result: '0x35c9c20' },
            { jsonrpc: '2.0', id: 2, result: '0x6080604052f400' }, // proxy has DELEGATECALL
            { jsonrpc: '2.0', id: 3, result: paddedImpl },
            { jsonrpc: '2.0', id: 4, result: '0x' + '0'.repeat(64) },
          ]),
          { status: 200 }
        );
      }
      // Implementation bytecode is clean
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 5, result: '0x608060405200' }), { status: 200 });
    }) as unknown as typeof fetch;

    const scan = await scanBscContractViaRpc({ address: BSC_USDC_ADDRESS, fetchImpl: mockFetch });
    assert.equal(scan.ok, true);
    assert.equal(scan.implementationAddress, implAddr);
    assert.equal(scan.report.score, 100);
    assert.equal(scan.report.isSafeToInteract, true);
  });

  it('probes BSC Mainnet and ShipBastion API cleanly', async () => {
    const mockRpc = (async () =>
      new Response(
        JSON.stringify([
          { jsonrpc: '2.0', id: 1, result: '0x38' },
          { jsonrpc: '2.0', id: 2, result: '0x2b12345' },
          { jsonrpc: '2.0', id: 3, result: '0x12' },
          { jsonrpc: '2.0', id: 4, result: '0x12' },
        ]),
        { status: 200 }
      )) as unknown as typeof fetch;

    const bsc = await probeBscMainnet('https://bsc-rpc.publicnode.com', mockRpc);
    assert.equal(bsc.ok, true);
    assert.equal(bsc.chainId, 56);
    assert.equal(bsc.usdcVerified, true);
    assert.equal(bsc.usdtVerified, true);

    const mockSb = (async () =>
      new Response(
        JSON.stringify({ ok: true, version: '2.0.0', routesCount: 62, origin: 'https://api.shipbastion.com' }),
        { status: 200 }
      )) as unknown as typeof fetch;

    const sb = await probeShipBastionApi('https://api.shipbastion.com', mockSb);
    assert.equal(sb.ok, true);
    assert.equal(sb.routesCount, 62);
  });
});
