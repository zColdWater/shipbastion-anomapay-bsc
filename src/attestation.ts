import {
  AuthoritySignature,
  AuthoritySigningKey,
  AuthorityVerifyingKey,
} from '@anomaorg/anoma-app-sdk';
import { fromBase64, fromHex, toBase64, toHex } from '@anomaorg/anoma-app-sdk/primitives';
import { encodePacked, keccak256, type Address, type Hex } from 'viem';
import { ATTESTATION_DOMAIN } from './constants.js';
import { verifyPreAuditCommitment } from './commitment.js';
import type {
  AttestationVerificationResult,
  AuditAttestation,
  AuditFinding,
  OpcodeRiskReport,
  PersonaIdentity,
  PreAuditCommitment,
} from './types.js';

/** Where the bytecode findings come from: `analyzeEvmBytecode` in shipbastion.ts, not an API call. */
const LOCAL_SCAN = 'local/analyzeEvmBytecode';

export function computeAttestationDigest(params: {
  commitmentHash: Hex;
  actionTreeRootHex: Hex;
  verdict: AuditAttestation['verdict'];
  score: number;
}): Hex {
  return keccak256(
    encodePacked(
      ['string', 'bytes32', 'bytes32', 'string', 'uint16'],
      [
        ATTESTATION_DOMAIN,
        params.commitmentHash,
        params.actionTreeRootHex,
        params.verdict,
        params.score,
      ]
    )
  );
}

/**
 * Issues a cryptographically signed ShipBastion Selective-Disclosure Audit Attestation.
 *
 * Binds:
 *   - Pre-audit bytecode commitment (`commitmentHash`)
 *   - AnomaPay shielded payment `ActionTree` root (`actionTreeRootHex`)
 *   - The findings and score of a bytecode scan, if a `bytecodeReport` of the committed code is given.
 *     Without one there is nothing to judge: score 0, grade NOT_SCANNED, verdict REVIEW_REQUIRED.
 *   - Rust-WASM ARM `AuthoritySigningKey.sign(ATTESTATION_DOMAIN, digestBytes)` signature
 *     independently verifiable by any third party via `verifyShipBastionAttestation()` without
 *     revealing the target contract or deployer EOA prior to launch.
 */
export async function issueShipBastionAttestation(params: {
  commitment: PreAuditCommitment;
  disclosedTarget: Address;
  disclosedBytecodeHash: Hex;
  disclosedSalt: Hex;
  actionTreeRootHex: Hex;
  auditorPersona: PersonaIdentity;
  bytecodeReport?: OpcodeRiskReport;
  endpointsExecuted?: string[];
}): Promise<AuditAttestation> {
  const commitmentVerified = verifyPreAuditCommitment(params.commitment, {
    targetContract: params.disclosedTarget,
    bytecodeHash: params.disclosedBytecodeHash,
    salt: params.disclosedSalt,
  });

  const findings: AuditFinding[] = [];
  let score = 0;
  let grade: AuditAttestation['grade'] = 'F';
  let verdict: AuditAttestation['verdict'] = 'REVIEW_REQUIRED';
  let isSafeToInteract = false;
  /** The scan the verdict rests on. Stays empty when none was given or it covers other code. */
  let scan: OpcodeRiskReport | undefined;

  if (!commitmentVerified) {
    findings.push({
      id: 'SB-ERR',
      severity: 'CRITICAL',
      check: 'Pre-Audit Commitment Mismatch Detected',
      endpoint: 'local/keccak256',
      detail:
        'Disclosed target contract, bytecode hash, or salt does NOT match the shielded invoice commitmentHash. Review required.',
    });
  } else {
    findings.push({
      id: 'SB-01',
      severity: 'PASS',
      check: 'Pre-Audit Bytecode Commitment Pre-Image',
      endpoint: 'local/keccak256',
      detail:
        'Disclosed target address + bytecode hash + salt opens the shielded invoice commitmentHash bit-for-bit.',
    });

    const rep = params.bytecodeReport;
    if (rep && rep.bytecodeHash.toLowerCase() === params.disclosedBytecodeHash.toLowerCase()) {
      scan = rep;
      score = rep.score;
      grade = rep.grade;
      isSafeToInteract = rep.isSafeToInteract;
      verdict = rep.isSafeToInteract ? 'SAFE_TO_LAUNCH' : 'REVIEW_REQUIRED';

      findings.push({
        id: 'SB-02',
        severity: rep.hasSelfDestruct || rep.callCodeCount > 0 ? 'CRITICAL' : rep.warnings.length > 0 ? 'LOW' : 'PASS',
        check: 'PUSH-Aware EVM Bytecode Disassembly & Opcode Audit',
        endpoint: LOCAL_SCAN,
        detail:
          rep.warnings.length === 0
            ? `Analyzed ${rep.bytecodeBytes} bytes: ${rep.selfDestructCount} SELFDESTRUCT, ${rep.callCodeCount} CALLCODE, ${rep.delegateCallCount} DELEGATECALL, ${rep.txOriginCount} tx.origin, ${rep.detectedTrapSelectors.length} privileged selectors.`
            : `Analyzed ${rep.bytecodeBytes} bytes (score ${rep.score}/100, grade ${rep.grade}): ${rep.warnings.join(' ')}`,
      });
      if (rep.detectedTrapSelectors.length > 0) {
        findings.push({
          id: 'SB-03',
          severity: 'MEDIUM',
          check: 'Privileged 4-Byte Selector Detection',
          endpoint: LOCAL_SCAN,
          detail: `Detected privileged selectors: ${rep.detectedTrapSelectors.join(', ')}. Verify multisig/timelock governance.`,
        });
      } else {
        findings.push({
          id: 'SB-03',
          severity: 'PASS',
          check: 'Privileged 4-Byte Selector Detection',
          endpoint: LOCAL_SCAN,
          detail: 'None of the privileged selectors this scan knows (mint, setOwner, upgrade, pause, blacklist) were found.',
        });
      }
    } else {
      grade = 'NOT_SCANNED';
      findings.push({
        id: 'SB-02',
        severity: rep ? 'HIGH' : 'INFO',
        check: 'Bytecode Not Scanned',
        endpoint: 'none',
        detail: rep
          ? 'The scan that was handed in belongs to different bytecode than the one committed to, so it was not used. Review required.'
          : 'No bytecode scan was handed in, so nothing is known about this contract. Review required.',
      });
    }

    findings.push({
      id: 'SB-04',
      severity: 'INFO',
      check: 'Bound To One AnomaPay Payment',
      endpoint: '@anomaorg/anoma-app-sdk',
      detail: `Signed together with ActionTree root ${params.actionTreeRootHex.slice(0, 18)}…. This does not show that the payment was sent.`,
    });
  }

  const attestationDigest = computeAttestationDigest({
    commitmentHash: params.commitment.commitmentHash,
    actionTreeRootHex: params.actionTreeRootHex,
    verdict,
    score,
  });

  // 1) SDK secp256k1 KeyPair signature (backward compatible with web console)
  const sigBytes = await params.auditorPersona.keyring.authorityKeyPair.sign(attestationDigest);

  // 2) Real Rust-WASM ARM AuthoritySigningKey signature (independently verifiable via AuthorityVerifyingKey)
  const armSigningKey = AuthoritySigningKey.fromBytes(
    params.auditorPersona.keyring.authorityKeyPair.privateKey
  );
  const armSig = armSigningKey.sign(ATTESTATION_DOMAIN, fromHex(attestationDigest));

  return {
    attestationId: `att_${params.commitment.invoiceId.replace(/[^a-zA-Z0-9]/g, '').slice(-8)}`,
    invoiceId: params.commitment.invoiceId,
    commitmentHash: params.commitment.commitmentHash,
    actionTreeRootHex: params.actionTreeRootHex,
    commitmentVerified,
    score,
    grade,
    verdict,
    isSafeToInteract,
    // Only what the caller says it called. This function calls no endpoint itself.
    endpointsExecuted: params.endpointsExecuted ?? [],
    findings,
    ...(scan ? { bytecodeReport: scan } : {}),
    attestationDigest,
    auditorAuthorityPubKeyHex: toHex(params.auditorPersona.publicKeys.authorityPublicKey),
    auditorSignatureBase64: toBase64(new Uint8Array(sigBytes)),
    armAuthoritySignatureBase64: toBase64(new Uint8Array(armSig.toBytes())),
    issuedAtIso: new Date().toISOString(),
  };
}

/**
 * Independently verifies a ShipBastion Selective-Disclosure Audit Attestation:
 *   1. Recomputes `attestationDigest` (catches any tampering with score, verdict, commitment, or actionTreeRoot)
 *   2. Verifies the Rust-WASM ARM `AuthoritySignature` against `auditorAuthorityPubKeyHex` (and optional `expectedAuditorPubKeyHex`)
 *   3. Optionally verifies post-launch selective disclosure opening `(targetContract, bytecodeHash, salt, chainId)` against `commitmentHash`
 */
export function verifyShipBastionAttestation(
  attestation: AuditAttestation,
  opts: {
    expectedAuditorPubKeyHex?: Hex;
    disclosed?: {
      targetContract: Address;
      deployerEoa: Address;
      bytecodeHash: Hex;
      salt: Hex;
      chainId?: number;
    };
  } = {}
): AttestationVerificationResult {
  const errors: string[] = [];

  const expectedDigest = computeAttestationDigest({
    commitmentHash: attestation.commitmentHash,
    actionTreeRootHex: attestation.actionTreeRootHex,
    verdict: attestation.verdict,
    score: attestation.score,
  });
  const digestMatches = expectedDigest.toLowerCase() === attestation.attestationDigest.toLowerCase();
  if (!digestMatches) {
    errors.push('Attestation digest mismatch: score, verdict, commitmentHash, or actionTreeRoot was tampered.');
  }

  if (
    opts.expectedAuditorPubKeyHex &&
    opts.expectedAuditorPubKeyHex.toLowerCase() !== attestation.auditorAuthorityPubKeyHex.toLowerCase()
  ) {
    errors.push('Auditor authority public key does not match trusted ShipBastion key.');
  }

  let armSignatureValid = false;
  try {
    const pkBytes = fromHex(attestation.auditorAuthorityPubKeyHex);
    const sigBytes = fromBase64(attestation.armAuthoritySignatureBase64);
    const verifier = new AuthorityVerifyingKey(pkBytes);
    const sigObj = AuthoritySignature.fromBytes(sigBytes);
    verifier.verify(ATTESTATION_DOMAIN, fromHex(expectedDigest), sigObj);
    armSignatureValid = true;
  } catch (err) {
    errors.push(
      `ARM AuthoritySignature verification failed: ${err instanceof Error ? err.message : 'invalid signature'}`
    );
  }

  let preImageChecked = false;
  let preImageMatches: boolean | null = null;
  if (opts.disclosed) {
    preImageChecked = true;
    preImageMatches = verifyPreAuditCommitment(
      {
        invoiceId: attestation.invoiceId,
        chainId: opts.disclosed.chainId ?? 56,
        deployerEoa: opts.disclosed.deployerEoa,
        commitmentHash: attestation.commitmentHash,
      },
      {
        targetContract: opts.disclosed.targetContract,
        bytecodeHash: opts.disclosed.bytecodeHash,
        salt: opts.disclosed.salt,
        chainId: opts.disclosed.chainId ?? 56,
      }
    );
    if (!preImageMatches) {
      errors.push('Selective-disclosure pre-image does NOT open attestation commitmentHash.');
    }
  }

  return {
    valid: errors.length === 0 && digestMatches && armSignatureValid && (!preImageChecked || preImageMatches === true),
    digestMatches,
    armSignatureValid,
    preImageChecked,
    preImageMatches,
    errors,
  };
}
