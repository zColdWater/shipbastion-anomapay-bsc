import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { encodePacked, keccak256, parseUnits, type Address, type Hex } from 'viem';
import {
  BSC_TOKENS,
  BSC_USDC_ADDRESS,
  BSC_USDT_ADDRESS,
  analyzeEvmBytecode,
  auditPayloadForLeaks,
  buildAtomicShieldedSplit,
  buildAttestationGenericCall,
  computePreAuditCommitment,
  createDemoPersonas,
  createPersonaIdentity,
  createShieldedAuditInvoice,
  decryptAuditBrief,
  decryptRecipientReceiptWithKey,
  encryptAuditBrief,
  exportPersonaPublicSummary,
  initAnomaArmNode,
  inspectPayAddress,
  issueShipBastionAttestation,
  mintShieldedBscNote,
  planBpsSplit,
  randomBytes32Hex,
  validateShieldedAuditInvoice,
  verifyActionPayload,
  verifyPreAuditCommitment,
  verifyShipBastionAttestation,
  type PersonaIdentity,
  type PersonaRole,
} from '../dist/node.js';

const TARGET_CONTRACT: Address = '0x420000000000000000000000000000000000a0d7';
const DEPLOYER_EOA: Address = '0x999900000000000000000000000000000000d301';
const SAMPLE_BYTECODE: Hex = '0x6080604052600080fd';
const SAMPLE_BYTECODE_HASH: Hex = keccak256(SAMPLE_BYTECODE);

let personas: Record<PersonaRole, PersonaIdentity>;

before(async () => {
  const { readyMs } = await initAnomaArmNode();
  assert.ok(readyMs >= 1, 'ARM WASM init must complete');
  personas = createDemoPersonas(false);
});

describe('AnomaPay ARM Keyrings & 135-Byte CRC32 Pay Addresses', () => {
  it('derives deterministic 4-keypair personas and valid 135-byte CRC32 PayAddresses', () => {
    const again = createDemoPersonas(false);
    for (const role of ['owner', 'shipbastion', 'auditor', 'researcher', 'dao'] as const) {
      assert.equal(personas[role].payAddress, again[role].payAddress);
      const breakdown = inspectPayAddress(personas[role].payAddress);
      assert.equal(breakdown.valid, true);
      assert.equal(breakdown.byteLength, 135);
      assert.match(breakdown.authorityPublicKeyHex, /^0x[0-9a-f]{66}$/);
      assert.match(breakdown.discoveryPublicKeyHex, /^0x[0-9a-f]{66}$/);
      assert.match(breakdown.encryptionPublicKeyHex, /^0x[0-9a-f]{66}$/);
      assert.match(breakdown.nullifierKeyCommitmentHex, /^0x[0-9a-f]{64}$/);
      assert.match(breakdown.crc32Hex, /^0x[0-9a-f]{8}$/);

      const pub = exportPersonaPublicSummary(personas[role]);
      assert.equal('privateKey' in pub, false);
      assert.equal('nk' in pub, false);
    }
  });

  it('rejects corrupted PayAddress checksums and invalid strings', () => {
    const valid = personas.shipbastion.payAddress;
    const lastChar = valid.at(-1) === 'A' ? 'B' : 'A';
    const tampered = valid.slice(0, -1) + lastChar;
    assert.equal(inspectPayAddress(tampered).valid, false);
    assert.equal(inspectPayAddress('').valid, false);
    assert.equal(inspectPayAddress('0x1234').valid, false);
  });

  it('creates randomized distinct identities when randomize=true', () => {
    const a = createPersonaIdentity({ id: 'ephemeral', label: 'A', role: 'auditor', randomize: true });
    const b = createPersonaIdentity({ id: 'ephemeral', label: 'B', role: 'auditor', randomize: true });
    assert.notEqual(a.payAddress, b.payAddress);
  });
});

describe('Pre-Audit Commitment, AES-256-GCM Brief & Shielded BSC Invoice', () => {
  it('commits and opens pre-launch contract pre-image and rejects any tampering', () => {
    const salt = randomBytes32Hex();
    const commitment = computePreAuditCommitment({
      invoiceId: 'SB-BSC-001',
      targetContract: TARGET_CONTRACT,
      deployerEoa: DEPLOYER_EOA,
      bytecodeHash: SAMPLE_BYTECODE_HASH,
      salt,
    });

    assert.equal(
      verifyPreAuditCommitment(commitment, {
        targetContract: TARGET_CONTRACT,
        bytecodeHash: SAMPLE_BYTECODE_HASH,
        salt,
      }),
      true
    );

    // Wrong contract address fails
    assert.equal(
      verifyPreAuditCommitment(commitment, {
        targetContract: BSC_USDC_ADDRESS,
        bytecodeHash: SAMPLE_BYTECODE_HASH,
        salt,
      }),
      false
    );

    // Wrong bytecode hash fails
    assert.equal(
      verifyPreAuditCommitment(commitment, {
        targetContract: TARGET_CONTRACT,
        bytecodeHash: keccak256('0x6001'),
        salt,
      }),
      false
    );

    // Wrong chainId fails
    assert.equal(
      verifyPreAuditCommitment(commitment, {
        targetContract: TARGET_CONTRACT,
        bytecodeHash: SAMPLE_BYTECODE_HASH,
        salt,
        chainId: 1,
      }),
      false
    );
  });

  it('encrypts & decrypts confidential audit brief with AES-256-GCM and blocks unauthorized peers', async () => {
    const salt = randomBytes32Hex();
    const commitment = computePreAuditCommitment({
      invoiceId: 'SB-BSC-002',
      targetContract: TARGET_CONTRACT,
      deployerEoa: DEPLOYER_EOA,
      bytecodeHash: SAMPLE_BYTECODE_HASH,
      salt,
    });

    const encrypted = await encryptAuditBrief({
      brief: {
        invoiceId: 'SB-BSC-002',
        chainId: 56,
        targetContract: TARGET_CONTRACT,
        deployerEoa: DEPLOYER_EOA,
        bytecodeHash: SAMPLE_BYTECODE_HASH,
        salt,
        repoUrl: 'https://github.com/stealth/vault',
      },
      commitmentHash: commitment.commitmentHash,
      encryptionKey: personas.shipbastion.keyring.encryptionKeyPair.privateKey,
    });

    // Authorized auditor decrypts and verifies commitment opening
    const okRes = await decryptAuditBrief({
      encrypted,
      encryptionKey: personas.shipbastion.keyring.encryptionKeyPair.privateKey,
    });
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.commitmentMatches, true);
      assert.equal(okRes.brief.targetContract, TARGET_CONTRACT);
    }

    // Unauthorized researcher cannot decrypt
    const denied = await decryptAuditBrief({
      encrypted,
      encryptionKey: personas.researcher.keyring.encryptionKeyPair.privateKey,
    });
    assert.equal(denied.ok, false);

    // Shielded invoice contains zero plaintext targetContract or deployerEoa
    const invoice = createShieldedAuditInvoice({
      invoiceId: 'SB-BSC-002',
      tokenSymbol: 'USDT',
      amountHuman: '1250',
      payeeLabel: personas.shipbastion.label,
      payeePayAddress: personas.shipbastion.payAddress,
      commitment,
      encryptedBriefHex: encrypted.ciphertextHex,
    });
    const validated = validateShieldedAuditInvoice(invoice);
    assert.equal(validated.valid, true);
    assert.equal(invoice.tokenAddress, BSC_USDT_ADDRESS);
    assert.equal(invoice.amountRaw, parseUnits('1250', 18).toString());

    const invoiceLeak = auditPayloadForLeaks({
      payload: invoice,
      secrets: { targetContract: TARGET_CONTRACT, deployerEoa: DEPLOYER_EOA, salt },
    });
    assert.equal(invoiceLeak.clean, true, `Invoice leaked secrets: ${JSON.stringify(invoiceLeak.leakedFields)}`);
  });
});

describe('Shielded BSC USDC/USDT Wrap, Atomic Multi-Recipient Split & Independent ARM Verification', () => {
  it('enforces exact 10,000 bps sum with zero bigint rounding loss on odd amounts', () => {
    const totalRaw = 1_000_000_000_000_000_003n; // odd wei amount
    const planned = planBpsSplit({
      totalRaw,
      symbol: 'USDC',
      recipients: [
        { id: 'a', label: 'A', role: 'shipbastion', payAddress: personas.shipbastion.payAddress, bps: 3333 },
        { id: 'b', label: 'B', role: 'auditor', payAddress: personas.auditor.payAddress, bps: 3333 },
        { id: 'c', label: 'C', role: 'dao', payAddress: personas.dao.payAddress, bps: 3334 },
      ],
    });
    const sum = planned.reduce((s, p) => s + p.amountRaw, 0n);
    assert.equal(sum, totalRaw);

    assert.throws(
      () =>
        planBpsSplit({
          totalRaw,
          symbol: 'USDC',
          recipients: [
            { id: 'a', label: 'A', role: 'shipbastion', payAddress: personas.shipbastion.payAddress, bps: 9999 },
          ],
        }),
      /10,000 bps/
    );
  });

  it('builds a deposit and a 4-way split, verifies the payload, and keeps audit details out of it', async () => {
    const salt = randomBytes32Hex();
    const commitment = computePreAuditCommitment({
      invoiceId: 'SB-BSC-ATOMIC-1',
      targetContract: TARGET_CONTRACT,
      deployerEoa: DEPLOYER_EOA,
      bytecodeHash: SAMPLE_BYTECODE_HASH,
      salt,
    });

    const deposit = mintShieldedBscNote({
      owner: personas.owner,
      deployerEoa: DEPLOYER_EOA,
      symbol: 'USDC',
      amountHuman: '5000',
    });
    assert.equal(deposit.token.address, BSC_TOKENS.USDC.address);
    assert.equal(deposit.token.decimals, 18);
    assert.match(deposit.actionTreeRootHex, /^0x[0-9a-f]{64}$/);
    assert.ok(deposit.permit2WitnessHex.length >= 64);

    const split = await buildAtomicShieldedSplit({
      invoiceId: 'SB-BSC-ATOMIC-1',
      commitmentHash: commitment.commitmentHash,
      owner: personas.owner,
      personas,
      symbol: 'USDC',
      invoiceTotalHuman: '2500',
      mintedNote: deposit.mintedNote,
      recipients: [
        { id: 'r1', label: 'ShipBastion', role: 'shipbastion', payAddress: personas.shipbastion.payAddress, bps: 5000 },
        { id: 'r2', label: 'Lead Auditor', role: 'auditor', payAddress: personas.auditor.payAddress, bps: 2500 },
        { id: 'r3', label: 'Researcher', role: 'researcher', payAddress: personas.researcher.payAddress, bps: 1500 },
        { id: 'r4', label: 'DAO Reserve', role: 'dao', payAddress: personas.dao.payAddress, bps: 1000 },
      ],
    });

    assert.equal(split.signatureVerified, true);
    assert.equal(split.consumedCount, 1);
    assert.equal(split.createdCount, 5); // 4 contributors + 1 automatic shielded change
    assert.equal(split.changeRaw, parseUnits('2500', 18));

    // Independent ARM wire-level verification (conservation + ARM_NONCE_DERIVATION + AuthorityVerifyingKey)
    const wire = verifyActionPayload({
      parameters: split.parameters,
      authoritySignatureBase64: split.authoritySignatureBase64,
      expectedAuthorityPublicKey: personas.owner.publicKeys.authorityPublicKey,
    });
    assert.equal(wire.valid, true, `Wire errors: ${wire.errors.join('; ')}`);
    assert.equal(wire.conservationBalanced, true);
    assert.equal(wire.noncesMatchArmSpec, true);
    assert.equal(wire.authoritySignatureValid, true);
    assert.equal(wire.actionTreeRootHex, split.actionTreeRootHex);

    // Wrong authority key MUST fail verification
    const wrongKeyWire = verifyActionPayload({
      parameters: split.parameters,
      authoritySignatureBase64: split.authoritySignatureBase64,
      expectedAuthorityPublicKey: personas.auditor.publicKeys.authorityPublicKey,
    });
    assert.equal(wrongKeyWire.valid, false);
    assert.equal(wrongKeyWire.authoritySignatureValid, false);

    // The payload sent to the proving service must not carry the audit details.
    // (It does carry amounts and receiver keys: the service needs them to build the proof.)
    const leaks = auditPayloadForLeaks({
      payload: split.parameters,
      secrets: {
        targetContract: TARGET_CONTRACT,
        deployerEoa: DEPLOYER_EOA,
        salt,
        bytecodeHash: SAMPLE_BYTECODE_HASH,
        invoiceId: 'SB-BSC-ATOMIC-1',
      },
    });
    assert.equal(leaks.clean, true, `Payload leaked: ${JSON.stringify(leaks.leakedFields)}`);
    assert.equal(leaks.checkedSecretsCount, 5);

    // Peer receipt isolation: ShipBastion decrypts its own receipt; Researcher is blocked by AES-GCM
    const ownDecrypt = await decryptRecipientReceiptWithKey(
      personas.shipbastion.keyring.encryptionKeyPair.privateKey,
      split.recipients[0].encryptedBlobHex
    );
    assert.equal(ownDecrypt.ok, true);
    const crossDecrypt = await decryptRecipientReceiptWithKey(
      personas.researcher.keyring.encryptionKeyPair.privateKey,
      split.recipients[0].encryptedBlobHex
    );
    assert.equal(crossDecrypt.ok, false);
  });

  it('supports multi-UTXO selection, mixed AnomaAddress + EvmAddress unwrap, and GenericCallForwarder leg', async () => {
    const salt = randomBytes32Hex();
    const commitment = computePreAuditCommitment({
      invoiceId: 'SB-BSC-MULTI-2',
      targetContract: TARGET_CONTRACT,
      deployerEoa: DEPLOYER_EOA,
      bytecodeHash: SAMPLE_BYTECODE_HASH,
      salt,
    });

    // Two separate shielded USDT notes (1000 + 800 = 1800 USDT) funding a 1500 USDT split -> 300 USDT change
    const note1 = mintShieldedBscNote({
      owner: personas.owner,
      deployerEoa: DEPLOYER_EOA,
      symbol: 'USDT',
      amountHuman: '1000',
    }).mintedNote;
    const note2 = mintShieldedBscNote({
      owner: personas.owner,
      deployerEoa: DEPLOYER_EOA,
      symbol: 'USDT',
      amountHuman: '800',
    }).mintedNote;

    const invoiceIdHash = keccak256(encodePacked(['string'], ['SB-BSC-MULTI-2']));
    const genericCallLeg = buildAttestationGenericCall({
      registryAddress: '0x0000000000000000000000000000000000056a77',
      commitmentHash: commitment.commitmentHash,
      invoiceIdHash,
      minScore: 85,
    });
    assert.match(genericCallLeg.labelRefHex, /^0x[0-9a-f]{64}$/);
    assert.match(genericCallLeg.valueRefHex, /^0x[0-9a-f]{64}$/);

    const split = await buildAtomicShieldedSplit({
      invoiceId: 'SB-BSC-MULTI-2',
      commitmentHash: commitment.commitmentHash,
      owner: personas.owner,
      personas,
      symbol: 'USDT',
      invoiceTotalHuman: '1500',
      ownerNotes: [note1, note2],
      attestationGenericCall: genericCallLeg,
      recipients: [
        {
          id: 'shielded-1',
          label: 'ShipBastion (Shielded)',
          role: 'shipbastion',
          payAddress: personas.shipbastion.payAddress,
          bps: 7000,
          destinationType: 'AnomaAddress',
        },
        {
          id: 'unwrap-2',
          label: 'DAO Multisig (BSC Unwrap)',
          role: 'dao',
          payAddress: personas.dao.payAddress,
          bps: 3000,
          destinationType: 'EvmAddress',
          evmAddress: '0x1111111111111111111111111111111111115600',
        },
      ],
    });

    assert.equal(split.signatureVerified, true);
    assert.equal(split.consumedCount, 3); // 2 USDT notes + 1 ephemeral GenericCall resource
    assert.equal(split.createdCount, 3); // 1 shielded + 1 unwrap + 1 change
    assert.equal(split.changeRaw, parseUnits('300', 18));
    assert.ok(split.genericCallLeg);

    const wire = verifyActionPayload({
      parameters: split.parameters,
      authoritySignatureBase64: split.authoritySignatureBase64,
      expectedAuthorityPublicKey: personas.owner.publicKeys.authorityPublicKey,
    });
    assert.equal(wire.valid, true, `Multi-UTXO + GenericCall wire failed: ${wire.errors.join('; ')}`);
  });
});

describe('ShipBastion Selective-Disclosure Audit Attestation & Tamper Resistance', () => {
  it('issues, verifies pre-launch & post-launch, and rejects tampered scores or forged auditor keys', async () => {
    const salt = randomBytes32Hex();
    const commitment = computePreAuditCommitment({
      invoiceId: 'SB-BSC-ATT-1',
      targetContract: TARGET_CONTRACT,
      deployerEoa: DEPLOYER_EOA,
      bytecodeHash: SAMPLE_BYTECODE_HASH,
      salt,
    });
    const actionRoot = keccak256('0xdeadbeef');

    const att = await issueShipBastionAttestation({
      commitment,
      disclosedTarget: TARGET_CONTRACT,
      disclosedBytecodeHash: SAMPLE_BYTECODE_HASH,
      disclosedSalt: salt,
      actionTreeRootHex: actionRoot,
      auditorPersona: personas.shipbastion,
      bytecodeReport: analyzeEvmBytecode(SAMPLE_BYTECODE),
    });

    assert.equal(att.commitmentVerified, true);
    assert.equal(att.isSafeToInteract, true);
    assert.equal(att.verdict, 'SAFE_TO_LAUNCH');

    // Pre-launch verification (no target contract revealed!)
    const pre = verifyShipBastionAttestation(att);
    assert.equal(pre.valid, true);
    assert.equal(pre.armSignatureValid, true);
    assert.equal(pre.preImageChecked, false);

    // Post-launch selective disclosure verification
    const post = verifyShipBastionAttestation(att, {
      disclosed: {
        targetContract: TARGET_CONTRACT,
        deployerEoa: DEPLOYER_EOA,
        bytecodeHash: SAMPLE_BYTECODE_HASH,
        salt,
      },
    });
    assert.equal(post.valid, true);
    assert.equal(post.preImageMatches, true);

    // Tampering with score breaks digest & ARM signature
    const tamperedScore = verifyShipBastionAttestation({ ...att, score: att.score - 1 });
    assert.equal(tamperedScore.valid, false);
    assert.equal(tamperedScore.digestMatches, false);

    // Wrong disclosed contract breaks selective disclosure
    const wrongContract = verifyShipBastionAttestation(att, {
      disclosed: {
        targetContract: BSC_USDC_ADDRESS,
        deployerEoa: DEPLOYER_EOA,
        bytecodeHash: SAMPLE_BYTECODE_HASH,
        salt,
      },
    });
    assert.equal(wrongContract.valid, false);
    assert.equal(wrongContract.preImageMatches, false);

    // Mismatched commitment at issuance produces REVIEW_REQUIRED
    const rejectedAtt = await issueShipBastionAttestation({
      commitment,
      disclosedTarget: BSC_USDC_ADDRESS,
      disclosedBytecodeHash: SAMPLE_BYTECODE_HASH,
      disclosedSalt: salt,
      actionTreeRootHex: actionRoot,
      auditorPersona: personas.shipbastion,
    });
    assert.equal(rejectedAtt.commitmentVerified, false);
    assert.equal(rejectedAtt.isSafeToInteract, false);
    assert.equal(rejectedAtt.verdict, 'REVIEW_REQUIRED');
  });
});
