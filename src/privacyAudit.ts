import {
  AUTH_SIGNATURE_DOMAIN,
  ActionTree,
  AuthoritySignature,
  AuthorityVerifyingKey,
  Digest,
  NullifierKey,
  Resource,
  deriveNonceFromNullifiers,
  type Parameters,
} from '@anomaorg/anoma-app-sdk';
import { bigIntReplacer, fromBase64, toHex } from '@anomaorg/anoma-app-sdk/primitives';
import type {
  ActionPayloadVerification,
  PrivacyLeakReport,
  PublicVsShieldedComparison,
} from './types.js';

/**
 * Independently verifies an AnomaPay ARM `Parameters` action payload from raw wire form:
 *   1. Decodes every consumed & created `EncodedResource` back into Rust-WASM `Resource` objects
 *   2. Verifies exact conservation of value per asset kind (`(logicRef, labelRef)`)
 *   3. Verifies every created resource's nonce strictly equals `deriveNonceFromNullifiers(createdIdx, nullifiers)`
 *   4. Rebuilds the exact `ActionTree(orderedTags)` root in action order
 *   5. Verifies the `AuthoritySignature` over `(AUTH_SIGNATURE_DOMAIN, actionTree.root())` against
 *      `expectedAuthorityPublicKey`. Without that key the signature counts as not valid.
 */
export function verifyActionPayload(params: {
  parameters: Parameters;
  authoritySignatureBase64?: string;
  expectedAuthorityPublicKey?: Uint8Array;
}): ActionPayloadVerification {
  const errors: string[] = [];
  const consumedByKind = new Map<string, bigint>();
  const createdByKind = new Map<string, bigint>();

  const nullifiers: Digest[] = [];
  const commitments: Digest[] = [];
  const orderedTags: Digest[] = [];
  const createdResources: Array<{ resource: Resource; nonceB64: string }> = [];

  let consumedCount = 0;
  let createdCount = 0;

  for (const entry of params.parameters.resources) {
    if ('consumed' in entry) {
      consumedCount++;
      const enc = entry.consumed.resource;
      const res = Resource.decode(enc);
      const nk = NullifierKey.fromBase64(entry.consumed.nullifierKey);
      const nf = res.nullifier(nk);
      nullifiers.push(nf);
      orderedTags.push(nf);

      if (enc.quantity > 0n) {
        const kindKey = `${enc.logicRef}:${enc.labelRef}`;
        consumedByKind.set(kindKey, (consumedByKind.get(kindKey) ?? 0n) + enc.quantity);
      }
    } else {
      createdCount++;
      const enc = entry.created.resource;
      const res = Resource.decode(enc);
      const cm = res.commitment();
      commitments.push(cm);
      orderedTags.push(cm);
      createdResources.push({ resource: res, nonceB64: enc.nonce });

      if (enc.quantity > 0n) {
        const kindKey = `${enc.logicRef}:${enc.labelRef}`;
        createdByKind.set(kindKey, (createdByKind.get(kindKey) ?? 0n) + enc.quantity);
      }
    }
  }

  // 1) Verify conservation of value per kind (zero inflation or burn mismatch)
  let conservationBalanced = consumedByKind.size === createdByKind.size;
  for (const [kind, totalIn] of consumedByKind.entries()) {
    const totalOut = createdByKind.get(kind) ?? 0n;
    if (totalIn !== totalOut) {
      conservationBalanced = false;
      errors.push(`Kind balance mismatch for ${kind.slice(0, 16)}…: consumed ${totalIn} != created ${totalOut}`);
    }
  }
  for (const [kind, totalOut] of createdByKind.entries()) {
    if (!consumedByKind.has(kind)) {
      conservationBalanced = false;
      errors.push(`Unbacked created kind ${kind.slice(0, 16)}… with quantity ${totalOut}`);
    }
  }

  // 2) Verify ARM_NONCE_DERIVATION spec on every created resource
  let noncesMatchArmSpec = true;
  if (nullifiers.length > 0) {
    createdResources.forEach(({ nonceB64 }, idx) => {
      const expected = deriveNonceFromNullifiers(idx, nullifiers);
      const actualHex = toHex(fromBase64(nonceB64)).slice(2).toLowerCase();
      const expectedHex = expected.toHex().toLowerCase();
      if (actualHex !== expectedHex) {
        noncesMatchArmSpec = false;
        errors.push(`Created resource #${idx} nonce mismatch: expected ${expectedHex.slice(0, 14)}…, got ${actualHex.slice(0, 14)}…`);
      }
    });
  } else if (createdResources.length > 0) {
    noncesMatchArmSpec = false;
    errors.push('Action has created resources without any consumed nullifiers.');
  }

  // 3) Reconstruct ActionTree root
  const actionTree = new ActionTree(orderedTags);
  const rootBytes = new Uint8Array(actionTree.root().toBytes());
  const actionTreeRootHex = toHex(rootBytes);

  // 4) Verify AuthoritySignature if provided (or extract from first persistent consumed witness)
  let sigB64 = params.authoritySignatureBase64;
  if (!sigB64) {
    for (const entry of params.parameters.resources) {
      if ('consumed' in entry && entry.consumed.witnessData.TokenTransferPersistent?.senderAuthorizationSignature) {
        sigB64 = entry.consumed.witnessData.TokenTransferPersistent.senderAuthorizationSignature;
        break;
      }
    }
  }

  let authoritySignatureValid = false;
  if (params.expectedAuthorityPublicKey && sigB64) {
    try {
      const verifier = new AuthorityVerifyingKey(params.expectedAuthorityPublicKey);
      const sigObj = AuthoritySignature.fromBytes(fromBase64(sigB64));
      verifier.verify(AUTH_SIGNATURE_DOMAIN, rootBytes, sigObj);
      authoritySignatureValid = true;
    } catch (err) {
      errors.push(
        `AuthoritySignature verification failed: ${err instanceof Error ? err.message : 'invalid signature'}`
      );
    }
  } else if (!params.expectedAuthorityPublicKey) {
    errors.push('The signature was not checked, because no public key was given to check it against.');
  } else {
    errors.push('Missing authority signature on shielded action.');
  }

  return {
    valid: errors.length === 0 && conservationBalanced && noncesMatchArmSpec && authoritySignatureValid,
    consumedCount,
    createdCount,
    conservationBalanced,
    noncesMatchArmSpec,
    actionTreeRootHex,
    codes: [...nullifiers, ...commitments].map((d) => d.toHex().toLowerCase()),
    authoritySignatureValid,
    errors,
  };
}

function collectBase64Strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    if (value.length >= 16 && /^[A-Za-z0-9+/=_-]+$/.test(value)) {
      out.push(value);
    }
  } else if (Array.isArray(value)) {
    for (const item of value) collectBase64Strings(item, out);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectBase64Strings(v, out);
  }
  return out;
}

/**
 * Audits a serialized AnomaPay shielded payload (both raw JSON text AND base64-decoded byte fields)
 * against sensitive pre-launch secrets (`targetContract`, `deployerEoa`, `salt`, `bytecodeHash`,
 * `invoiceId`, etc.). A clean result means none of the given values appears in this payload. It
 * says nothing about amounts and keys, which AnomaPay's proving service does receive, or about
 * the deposit, which is public.
 */
export function auditPayloadForLeaks(params: {
  payload: unknown;
  secrets: Record<string, string>;
}): PrivacyLeakReport {
  const jsonText =
    typeof params.payload === 'string'
      ? params.payload
      : JSON.stringify(params.payload, bigIntReplacer);
  const lowerJson = jsonText.toLowerCase();

  const b64Fields = collectBase64Strings(
    typeof params.payload === 'string' ? JSON.parse(params.payload) : params.payload
  );
  const decodedHexBlobs: string[] = [];
  const decodedUtf8Blobs: string[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: false });

  for (const b64 of b64Fields) {
    try {
      const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
      const bytes = fromBase64(normalized);
      decodedHexBlobs.push(toHex(bytes).slice(2).toLowerCase());
      decodedUtf8Blobs.push(decoder.decode(bytes).toLowerCase());
    } catch {
      // non-base64 identifier string; ignore
    }
  }

  const leakedFields: PrivacyLeakReport['leakedFields'] = [];
  let checkedSecretsCount = 0;

  for (const [field, rawVal] of Object.entries(params.secrets)) {
    const trimmed = rawVal.trim();
    if (trimmed.length < 4) continue;
    checkedSecretsCount++;

    const variants = new Set<string>([trimmed.toLowerCase()]);
    if (/^0x[0-9a-fA-F]{8,}$/.test(trimmed)) {
      variants.add(trimmed.slice(2).toLowerCase());
    }

    let foundJson = false;
    for (const v of variants) {
      if (lowerJson.includes(v)) {
        leakedFields.push({ field, matchedValue: trimmed, location: 'json' });
        foundJson = true;
        break;
      }
    }
    if (foundJson) continue;

    for (const v of variants) {
      const inB64 =
        decodedHexBlobs.some((h) => h.includes(v)) || decodedUtf8Blobs.some((u) => u.includes(v));
      if (inB64) {
        leakedFields.push({ field, matchedValue: trimmed, location: 'decoded_base64' });
        break;
      }
    }
  }

  return {
    clean: leakedFields.length === 0,
    leakedFields,
    scannedBytes: jsonText.length,
    checkedSecretsCount,
  };
}

export const PUBLIC_VS_SHIELDED_MATRIX: PublicVsShieldedComparison[] = [
  {
    dimension: 'Protocol Deployer EOA',
    publicBscErc20: 'Exposed in msg.sender & ERC-20 Transfer(from, to, value) logs',
    anomaPayShielded: 'The deposit is public. Later payments show only an opaque nullifier tag',
    privacyGain: 'BscScan does not link the payment to the auditor',
  },
  {
    dimension: 'Pre-Launch Target Contract',
    publicBscErc20: 'Correlated via invoice memo, calldata, or auditor payment timing',
    anomaPayShielded: 'Committed via salted keccak256(salt || chainId || target || bytecodeHash) + AES-256-GCM brief',
    privacyGain: 'The contract is not named until the team reveals it',
  },
  {
    dimension: 'Multi-Contributor Split (DAO / Auditors)',
    publicBscErc20: 'Public Disperse / multisend exposes every contributor EOA & exact USD share',
    anomaPayShielded: 'Single atomic ARM Action creates N shielded resource commitments + encrypted change',
    privacyGain: 'Peer contributors cannot even decrypt each other’s payout shares',
  },
  {
    dimension: 'Audit Verification Proof',
    publicBscErc20: 'All-or-nothing public PDF report tied to public deployer wallet',
    anomaPayShielded: 'Signed ARM AuthoritySignature over commitmentHash + ActionTree root (selective disclosure at launch)',
    privacyGain: 'Show the signed audit result before naming the contract',
  },
];
