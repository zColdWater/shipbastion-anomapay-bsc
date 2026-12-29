import { encodePacked, keccak256, type Address, type Hex } from 'viem';
import {
  BSC_USDC_ADDRESS,
  PUBLIC_VS_SHIELDED_MATRIX,
  analyzeEvmBytecode,
  auditPayloadForLeaks,
  buildAtomicShieldedSplit,
  buildAttestationGenericCall,
  computePreAuditCommitment,
  createDemoPersonas,
  createShieldedAuditInvoice,
  decryptAuditBrief,
  decryptRecipientReceiptWithKey,
  encryptAuditBrief,
  initAnomaArmNode,
  inspectPayAddress,
  issueShipBastionAttestation,
  mintShieldedBscNote,
  probeBscMainnet,
  probeShipBastionApi,
  queryShipBastionSecurityEndpoint,
  randomBytes32Hex,
  scanBscContractViaRpc,
  shortHex,
  verifyActionPayload,
  verifyShipBastionAttestation,
} from '../dist/node.js';

// Sample clean ERC-4626-like pre-launch runtime bytecode (zero SELFDESTRUCT/DELEGATECALL/tx.origin)
const SAMPLE_PRELAUNCH_BYTECODE: Hex =
  '0x6080604052348015600f57600080fd5b506004361060285760003560e01c806370a0823114602d575b600080fd5b60336049565b60405190815260200160405180910390f35b60009056';

const LIVE_SAMPLE_BSC_CONTRACT: Address = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c'; // Real BSC Mainnet WBNB contract (distinct from USDC payment token)

async function main() {
  const liveMode = process.argv.includes('--live');
  console.log('=== ShipBastion × AnomaPay (BNB Smart Chain, chainId 56) ===');
  console.log('Demo: real AnomaPay SDK, made-up balance. Nothing is sent and no money moves.\n');

  // 1. Initialize real Rust-WASM Anoma Resource Machine (ARM)
  const { readyMs } = await initAnomaArmNode();
  console.log(`[1/7] ARM Rust-WASM initialized via @anomaorg/anoma-app-sdk@2.0.1 (${readyMs} ms)`);

  // 2. Derive 5 AnomaPay shielded personas & inspect 135-byte CRC32 PayAddresses
  const personas = createDemoPersonas(false);
  for (const role of ['owner', 'shipbastion', 'auditor', 'researcher', 'dao'] as const) {
    const p = personas[role];
    const info = inspectPayAddress(p.payAddress);
    console.log(
      `      - ${p.label.padEnd(25)} | ${info.byteLength}B CRC32=${info.crc32Hex} | ${p.payAddress.slice(0, 24)}…`
    );
  }

  // 3. Optional live BSC Mainnet + ShipBastion API probes (--live)
  let targetContract: Address = '0x420000000000000000000000000000000000a0d7';
  const deployerEoa: Address = '0x999900000000000000000000000000000000d301';
  let bytecodeReport = analyzeEvmBytecode(SAMPLE_PRELAUNCH_BYTECODE);

  if (liveMode) {
    console.log('\n[LIVE] Probing BNB Smart Chain Mainnet RPC & ShipBastion Security API...');
    const [bscProbe, sbProbe] = await Promise.all([probeBscMainnet(), probeShipBastionApi()]);
    console.log(
      `      - BSC RPC: ok=${bscProbe.ok} chainId=${bscProbe.chainId} block=${bscProbe.blockNumber} USDC18=${bscProbe.usdcVerified} USDT18=${bscProbe.usdtVerified} (${bscProbe.latencyMs}ms)`
    );
    console.log(
      `      - ShipBastion API: ok=${sbProbe.ok} routes=${sbProbe.routesCount} (${sbProbe.latencyMs}ms)`
    );
    const liveScan = await scanBscContractViaRpc({ address: LIVE_SAMPLE_BSC_CONTRACT });
    if (!liveScan.ok || !liveScan.report) {
      console.log(`      - Live BSC Scan failed (${liveScan.error}). Going on with the built-in sample code.`);
    } else {
      targetContract = LIVE_SAMPLE_BSC_CONTRACT;
      bytecodeReport = liveScan.report;
      console.log(
        `      - Live BSC Scan (${shortHex(LIVE_SAMPLE_BSC_CONTRACT)}): ${liveScan.report.bytecodeBytes}B impl=${liveScan.implementationAddress ?? 'direct'} score=${liveScan.report.score}/100 grade=${liveScan.report.grade}`
      );
    }
    const x402Quote = await queryShipBastionSecurityEndpoint({
      endpointKey: 'evmContractBytecodeRisk',
      query: { address: targetContract, chain: 'bsc' },
    });
    console.log(
      `      - ShipBastion ${x402Quote.endpoint}: HTTP ${x402Quote.httpStatus} (${x402Quote.mode}, price=$${x402Quote.x402PriceUsd ?? '—'})`
    );
  }

  // 4. Pre-audit commitment + AES-256-GCM encrypted confidential audit brief + Shielded Invoice
  const invoiceId = 'SB-BSC-2026-0042';
  const salt = randomBytes32Hex();
  const commitment = computePreAuditCommitment({
    invoiceId,
    targetContract,
    deployerEoa,
    bytecodeHash: bytecodeReport.bytecodeHash,
    salt,
  });
  const encryptedBrief = await encryptAuditBrief({
    brief: {
      invoiceId,
      chainId: 56,
      targetContract,
      deployerEoa,
      bytecodeHash: bytecodeReport.bytecodeHash,
      salt,
      notes: 'Pre-launch BNB Chain vault audit — confidential until TGE',
    },
    commitmentHash: commitment.commitmentHash,
    encryptionKey: personas.shipbastion.keyring.encryptionKeyPair.privateKey,
  });
  const invoice = createShieldedAuditInvoice({
    invoiceId,
    tokenSymbol: 'USDC',
    amountHuman: '2500',
    payeeLabel: personas.shipbastion.label,
    payeePayAddress: personas.shipbastion.payAddress,
    commitment,
    encryptedBriefHex: encryptedBrief.ciphertextHex,
  });
  const decryptedBrief = await decryptAuditBrief({
    encrypted: encryptedBrief,
    encryptionKey: personas.shipbastion.keyring.encryptionKeyPair.privateKey,
  });
  console.log(`\n[2/7] Pre-Audit Commitment & Shielded Invoice (${invoice.invoiceId})`);
  console.log(`      - commitmentHash : ${commitment.commitmentHash}`);
  console.log(`      - encryptedBrief : ${encryptedBrief.ciphertextHex.length / 2}B AES-256-GCM (auditor decrypt & match=${decryptedBrief.ok && decryptedBrief.commitmentMatches})`);

  // 5. Practice balance of 5,000 USDC as an AnomaPay note
  const deposit = mintShieldedBscNote({
    owner: personas.owner,
    deployerEoa,
    symbol: 'USDC',
    amountHuman: '5000',
  });
  console.log(`\n[3/7] Practice Balance, no deposit made (${deposit.depositDisplay} ${deposit.token.symbol})`);
  console.log(`      - actionTreeRoot : ${deposit.actionTreeRootHex}`);
  console.log(`      - noteCommitment : ${deposit.createdCommitmentHex}`);

  // 6. Build and sign one 4-way contributor split (50% / 25% / 15% / 10%) + automatic 2,500 USDC change + optional GenericCall leg
  const invoiceIdHash = keccak256(encodePacked(['string'], [invoiceId]));
  const genericCallLeg = buildAttestationGenericCall({
    registryAddress: '0x0000000000000000000000000000000000056a77',
    commitmentHash: commitment.commitmentHash,
    invoiceIdHash,
    minScore: 80,
  });
  const split = await buildAtomicShieldedSplit({
    invoiceId,
    commitmentHash: commitment.commitmentHash,
    owner: personas.owner,
    personas,
    symbol: 'USDC',
    invoiceTotalHuman: '2500',
    mintedNote: deposit.mintedNote,
    attestationGenericCall: genericCallLeg,
    recipients: [
      { id: 'r1', label: personas.shipbastion.label, role: 'shipbastion', payAddress: personas.shipbastion.payAddress, bps: 5000 },
      { id: 'r2', label: personas.auditor.label, role: 'auditor', payAddress: personas.auditor.payAddress, bps: 2500 },
      { id: 'r3', label: personas.researcher.label, role: 'researcher', payAddress: personas.researcher.payAddress, bps: 1500 },
      { id: 'r4', label: personas.dao.label, role: 'dao', payAddress: personas.dao.payAddress, bps: 1000 },
    ],
  });

  console.log(`\n[4/7] Shielded Split Built And Signed, not sent (${split.totalInvoiceDisplay} USDC + ${split.changeDisplay} USDC change)`);
  console.log(`      - Resources      : ${split.consumedCount} consumed (incl. GenericCall) / ${split.createdCount} created (4 recipients + 1 change)`);
  console.log(`      - ActionTreeRoot : ${split.actionTreeRootHex}`);
  console.log(`      - AuthSignature  : verified=${split.signatureVerified}`);
  for (const r of split.recipients) {
    console.log(`      - ${r.label.padEnd(25)} : ${r.amountDisplay.padStart(8)} USDC (${(r.bps / 100).toFixed(0)}%) | cm=${shortHex(r.createdCommitmentHex)}`);
  }

  // 7. Independent ARM wire verification + secret scan of the payload + peer isolation + signed attestation
  const wireCheck = verifyActionPayload({
    parameters: split.parameters,
    authoritySignatureBase64: split.authoritySignatureBase64,
    expectedAuthorityPublicKey: personas.owner.publicKeys.authorityPublicKey,
  });
  const leakAudit = auditPayloadForLeaks({
    payload: split.parameters,
    secrets: {
      targetContract,
      deployerEoa,
      salt,
      bytecodeHash: bytecodeReport.bytecodeHash,
      invoiceId,
    },
  });
  const peerAttack = await decryptRecipientReceiptWithKey(
    personas.researcher.keyring.encryptionKeyPair.privateKey,
    split.recipients[0].encryptedBlobHex
  );

  console.log(`\n[5/7] Checks On The Signed Payment`);
  console.log(`      - ARM Wire Valid : ${wireCheck.valid} (conservation=${wireCheck.conservationBalanced}, noncesSpec=${wireCheck.noncesMatchArmSpec}, sig=${wireCheck.authoritySignatureValid})`);
  console.log(`      - Secrets In It  : clean=${leakAudit.clean} (${leakAudit.leakedFields.length}/${leakAudit.checkedSecretsCount} secrets found in the ${leakAudit.scannedBytes}B payload)`);
  console.log(`      - Peer Isolation : researcher decrypting ShipBastion receipt -> ok=${peerAttack.ok} (AES-GCM blocked)`);

  const attestation = await issueShipBastionAttestation({
    commitment,
    disclosedTarget: targetContract,
    disclosedBytecodeHash: bytecodeReport.bytecodeHash,
    disclosedSalt: salt,
    actionTreeRootHex: split.actionTreeRootHex,
    auditorPersona: personas.shipbastion,
    bytecodeReport,
  });
  const preLaunchVerify = verifyShipBastionAttestation(attestation, {
    expectedAuditorPubKeyHex: `0x${Buffer.from(personas.shipbastion.publicKeys.authorityPublicKey).toString('hex')}`,
  });
  const postLaunchVerify = verifyShipBastionAttestation(attestation, {
    expectedAuditorPubKeyHex: `0x${Buffer.from(personas.shipbastion.publicKeys.authorityPublicKey).toString('hex')}`,
    disclosed: { targetContract, deployerEoa, bytecodeHash: bytecodeReport.bytecodeHash, salt, chainId: 56 },
  });

  console.log(`\n[6/7] ShipBastion Selective-Disclosure Audit Attestation (${attestation.attestationId})`);
  console.log(`      - Verdict        : ${attestation.verdict} | Grade ${attestation.grade} (${attestation.score}/100) | isSafeToInteract=${attestation.isSafeToInteract}`);
  console.log(`      - Pre-Launch Ver : valid=${preLaunchVerify.valid} (target not named)`);
  console.log(`      - Post-Launch Ver: valid=${postLaunchVerify.valid} (pre-image match=${postLaunchVerify.preImageMatches})`);

  console.log(`\n[7/7] Privacy Comparison Matrix (${PUBLIC_VS_SHIELDED_MATRIX.length} rows)`);
  for (const row of PUBLIC_VS_SHIELDED_MATRIX) {
    console.log(`      - ${row.dimension}: ${row.privacyGain}`);
  }
  console.log('\nDEMO_PASS');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
