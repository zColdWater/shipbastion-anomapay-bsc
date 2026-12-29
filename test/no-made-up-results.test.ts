/**
 * Nothing in this project may report a result it did not get. Covers the audit note, the Pay
 * button's demo mode, and what the scanner says when it could not read a contract.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getConsumedResources, getCreatedResources } from '@anomaorg/anoma-app-sdk';
import { keccak256, parseUnits, type Address, type Hex } from 'viem';
import {
  BSC_USDC_ADDRESS,
  analyzeEvmBytecode,
  computePreAuditCommitment,
  createPersonaIdentity,
  initAnomaArmNode,
  issueShipBastionAttestation,
  preparePractice,
  queryShipBastionSecurityEndpoint,
  randomBytes32Hex,
  scanBscContractViaRpc,
  submitPractice,
  verifyActionPayload,
  verifyShipBastionAttestation,
  type OpcodeRiskReport,
  type PersonaIdentity,
} from '../dist/node.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGET: Address = '0x420000000000000000000000000000000000a0d7';
const DEPLOYER: Address = '0x999900000000000000000000000000000000d301';
const CLEAN: Hex = '0x6080604052600080fd';
const usd = (s: string) => parseUnits(s, 18);

let auditor: PersonaIdentity;
let freelancer: PersonaIdentity;

before(async () => {
  await initAnomaArmNode();
  auditor = createPersonaIdentity({ id: 'auditor', label: 'Auditor', role: 'auditor', randomize: true });
  freelancer = createPersonaIdentity({ id: 'freelancer', label: 'Freelancer', role: 'researcher', randomize: true });
});

function attest(options: { code?: Hex; bytecodeReport?: OpcodeRiskReport } = {}) {
  const bytecodeHash = keccak256(options.code ?? CLEAN);
  const salt = randomBytes32Hex();
  const commitment = computePreAuditCommitment({
    invoiceId: 'SB-HONEST-1',
    targetContract: TARGET,
    deployerEoa: DEPLOYER,
    bytecodeHash,
    salt,
  });
  return issueShipBastionAttestation({
    commitment,
    disclosedTarget: TARGET,
    disclosedBytecodeHash: bytecodeHash,
    disclosedSalt: salt,
    actionTreeRootHex: keccak256('0x01'),
    auditorPersona: auditor,
    ...(options.bytecodeReport ? { bytecodeReport: options.bytecodeReport } : {}),
  });
}

describe('Audit note without a bytecode scan', () => {
  it('asks for a review instead of inventing a score', async () => {
    const note = await attest();
    assert.equal(note.commitmentVerified, true);
    assert.equal(note.verdict, 'REVIEW_REQUIRED');
    assert.equal(note.isSafeToInteract, false);
    assert.equal(note.score, 0);
    assert.equal(note.grade, 'NOT_SCANNED');
    assert.equal(note.bytecodeReport, undefined);
    assert.deepEqual(note.endpointsExecuted, [], 'no endpoint was called, so none is listed');
    // The only thing that passed is the check that really ran.
    assert.deepEqual(note.findings.filter((f) => f.severity === 'PASS').map((f) => f.id), ['SB-01']);
    assert.match(note.findings.find((f) => f.id === 'SB-02')?.detail ?? '', /nothing is known about this contract/);
    // The honest verdict is what gets signed, and it cannot be turned into a good one afterwards.
    assert.equal(verifyShipBastionAttestation(note).valid, true);
    assert.equal(verifyShipBastionAttestation({ ...note, verdict: 'SAFE_TO_LAUNCH', score: 94 }).valid, false);
  });

  it('does not accept the scan of some other contract', async () => {
    const note = await attest({ code: '0x33ff', bytecodeReport: analyzeEvmBytecode(CLEAN) });
    assert.equal(note.verdict, 'REVIEW_REQUIRED');
    assert.equal(note.grade, 'NOT_SCANNED');
    assert.equal(note.bytecodeReport, undefined);
    assert.match(note.findings.find((f) => f.id === 'SB-02')?.detail ?? '', /different bytecode/);
  });

  it('counts what the scan found instead of printing zeros', async () => {
    const mintOnly: Hex = '0x6340c10f195000'; // PUSH4 mint(address,uint256), no warnings
    const note = await attest({ code: mintOnly, bytecodeReport: analyzeEvmBytecode(mintOnly) });
    assert.match(note.findings.find((f) => f.id === 'SB-02')?.detail ?? '', /1 privileged selectors/);
    assert.equal(note.score, 96);
    assert.equal(note.verdict, 'SAFE_TO_LAUNCH');
  });
});

describe('Pay button in demo mode', () => {
  const quote = () => preparePractice({ payAddress: freelancer.payAddress, amountRaw: usd('1200'), symbol: 'USDC' });

  it('is a payment built by preparePayment and handed over by submitPayment, with no network', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (() => assert.fail('demo mode must not use the network')) as typeof fetch;
    try {
      const run = await quote();
      assert.equal(run.backend.mode, 'demo');
      assert.equal(run.payment.mode, 'demo');
      assert.match(run.backend.label, /nothing is sent and no money moves/);
      assert.equal(run.payment.amountRaw, usd('1200'));
      assert.equal(run.payment.feeRaw, usd('0.05'));
      assert.equal(run.payment.totalRaw, usd('1200.05'));
      assert.equal(run.payment.changeRaw, usd('1200.95'));

      // What the page shows comes from the finished payment, not from a script.
      const { check, parameters } = run.payment;
      assert.deepEqual(verifyActionPayload({ parameters }).codes, check.codes);
      assert.equal(check.valid, true);
      assert.deepEqual([check.consumedCount, check.createdCount], [1, 3]); // invoice, fee, change
      assert.equal(getConsumedResources(parameters).length + getCreatedResources(parameters).length, check.codes.length);

      const outcome = await submitPractice(run, run.payment.totalRaw);
      assert.match(outcome.reference, /^demo-[0-9a-f]{12}$/);
      assert.deepEqual(outcome.steps, ['validating', 'proofGeneration', 'completed']);
      assert.equal('transactionHash' in outcome, false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('keeps the safety rules of a real payment: exact total, handed over once, never live', async () => {
    const run = await quote();
    await assert.rejects(submitPractice(run, usd('1200')), /does not match/);
    await assert.rejects(
      submitPractice({ ...run, backend: { ...run.backend, mode: 'live' } }, run.payment.totalRaw),
      /only works in demo mode/
    );
    await submitPractice(run, run.payment.totalRaw);
    await assert.rejects(submitPractice(run, run.payment.totalRaw), /already handed over/);
  });

  it('is the only way the page can build a payment, and the built page says it is a demo', () => {
    const files = fs
      .readdirSync(path.join(ROOT, 'web/src'), { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f));
    const source = files.map((f) => fs.readFileSync(path.join(ROOT, 'web/src', f), 'utf8')).join('\n');
    for (const builder of ['PayloadBuilder', 'ParametersDraftResolver', 'TransferBuilder', 'withAuthorization']) {
      assert.equal(source.includes(builder), false, `web/src builds a payment by itself with ${builder}`);
    }
    assert.match(source, /from '..\/..\/..\/src\/practice'/);

    const { version } = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'node_modules/@anomaorg/anoma-app-sdk/package.json'), 'utf8')
    ) as { version: string };
    assert.ok(source.includes(`'@anomaorg/anoma-app-sdk ${version},`), 'the page names another SDK version than it uses');

    const assets = path.join(ROOT, 'docs/assets');
    const built = fs.readdirSync(assets).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(assets, f), 'utf8')).join('\n');
    for (const text of ['Demo mode.', 'Demo: nothing is sent and no money moves.', 'A practice run only works in demo mode.']) {
      assert.ok(built.includes(text), `docs/ is out of date, run npm run build:site (missing: ${text})`);
    }
  });
});

describe('When something could not be checked', () => {
  it('does not call a signature valid without a key to check it against', async () => {
    const { payment } = await preparePractice({ payAddress: freelancer.payAddress, amountRaw: usd('1'), symbol: 'USDT' });
    const unchecked = verifyActionPayload({ parameters: payment.parameters });
    assert.equal(unchecked.authoritySignatureValid, false);
    assert.equal(unchecked.valid, false);
    assert.match(unchecked.errors.join(), /not checked/);
  });

  it('reports no findings about a contract it could not read', async () => {
    const scan = (reply: () => Promise<Response>) =>
      scanBscContractViaRpc({ address: BSC_USDC_ADDRESS, fetchImpl: reply as unknown as typeof fetch });
    const offline = await scan(async () => {
      throw new Error('offline');
    });
    assert.deepEqual([offline.ok, offline.report, offline.error], [false, null, 'offline']);

    const refused = await scan(async () => Response.json([{ id: 2, error: { message: 'limit' } }]));
    assert.deepEqual([refused.ok, refused.report], [false, null]);

    // The proxy answers but the code behind it does not: the proxy's own score would mislead.
    const slot = `0x${'0'.repeat(24)}${'11'.repeat(20)}`;
    let calls = 0;
    const proxy = await scan(async () =>
      calls++ === 0
        ? Response.json([{ id: 1, result: '0x1' }, { id: 2, result: '0x6080604052' }, { id: 3, result: slot }])
        : Response.json({}, { status: 503 })
    );
    assert.deepEqual([proxy.ok, proxy.report], [false, null]);
    assert.match(proxy.error ?? '', /code behind it could not be read/);
  });

  it('shows the price the service asked for, or none', async () => {
    const ask = (accepts: unknown[]) =>
      queryShipBastionSecurityEndpoint({
        endpointKey: 'evmContractBytecodeRisk',
        query: {},
        fetchImpl: (async () => Response.json({ x402Version: 2, accepts }, { status: 402 })) as unknown as typeof fetch,
      });
    assert.equal((await ask([{ amount: '120000' }])).x402PriceUsd, 0.12);
    assert.equal((await ask([])).x402PriceUsd, undefined);
  });
});
