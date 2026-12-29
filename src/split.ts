import {
  AUTH_SIGNATURE_DOMAIN,
  ActionTree,
  AuthorityVerifyingKey,
  Digest,
  ParametersDraftResolver,
  PayloadBuilder,
  aesDecrypt,
  aesEncrypt,
  appendGenericCallLeg,
  calculateGenericCallLabelRef,
  calculateGenericCallValueRef,
  decodePayAddress,
  encodeGenericCalls,
  formatBalance,
  getConsumedResources,
  getCreatedResources,
  isValidPayAddress,
  type AppResource,
  type EvmCall,
  type SupportedChainConfig,
} from '@anomaorg/anoma-app-sdk';
import { bigIntReplacer, toBase64, toHex } from '@anomaorg/anoma-app-sdk/primitives';
import { encodeFunctionData, isAddress, parseAbi, parseUnits, type Address, type Hex } from 'viem';
import {
  BSC_ANOMA_GENERIC_FORWARDER,
  BSC_TOKENS,
  buildBscChainConfig,
  type SupportedSymbol,
} from './constants.js';
import { getTransferBuilder } from './anomaArm.js';
import type {
  AtomicSplitResult,
  EncryptedRecipientReceipt,
  GenericCallAttestationLeg,
  PersonaIdentity,
  PersonaRole,
  PlannedSplitAllocation,
  SplitRecipientInput,
} from './types.js';

const PRIVATE_AUDIT_REGISTRY_ABI = parseAbi([
  'function recordPrivateAudit(bytes32 commitmentHash, bytes32 invoiceIdHash, uint16 minScore)',
]);

/**
 * Computes exact integer basis-point shares summing to `totalRaw` with zero rounding loss.
 * Validates `1..16` recipients, positive integer bps summing to `10,000`, and valid
 * AnomaPay PayAddresses (or BSC EVM addresses for unwrap legs).
 */
export function planBpsSplit(params: {
  totalRaw: bigint;
  symbol: SupportedSymbol;
  recipients: SplitRecipientInput[];
}): PlannedSplitAllocation[] {
  if (params.totalRaw <= 0n) {
    throw new RangeError('Split total must be greater than 0.');
  }
  if (!Array.isArray(params.recipients) || params.recipients.length === 0) {
    throw new RangeError('At least one split recipient is required.');
  }
  if (params.recipients.length > 16) {
    throw new RangeError('At most 16 recipients are supported per atomic split action.');
  }

  let totalBps = 0;
  for (const r of params.recipients) {
    if (!Number.isInteger(r.bps) || r.bps <= 0) {
      throw new RangeError(`Recipient "${r.label}" must have a positive integer bps share (got ${r.bps}).`);
    }
    totalBps += r.bps;
    const dest = r.destinationType ?? 'AnomaAddress';
    if (dest === 'AnomaAddress') {
      if (!isValidPayAddress(r.payAddress)) {
        throw new TypeError(`Recipient "${r.label}" has an invalid 135-byte AnomaPay Pay Address.`);
      }
    } else if (!r.evmAddress || !isAddress(r.evmAddress)) {
      throw new TypeError(`Recipient "${r.label}" requires a valid BSC EVM address for unwrap destination.`);
    }
  }
  if (totalBps !== 10_000) {
    throw new RangeError(
      `Split basis points must sum to exactly 10,000 bps (100%). Currently ${totalBps} bps.`
    );
  }

  const token = BSC_TOKENS[params.symbol];
  let allocated = 0n;
  return params.recipients.map((recipient, idx) => {
    const share =
      idx === params.recipients.length - 1
        ? params.totalRaw - allocated
        : (params.totalRaw * BigInt(recipient.bps)) / 10_000n;
    allocated += share;
    return {
      recipient,
      amountRaw: share,
      amountDisplay: formatBalance(share, token.decimals, 2),
      bps: recipient.bps,
    };
  });
}

/**
 * Builds an optional AnomaPay V2 `GenericCallForwarder` EVM call leg that binds a privacy-preserving
 * `recordPrivateAudit(commitmentHash, invoiceIdHash, minScore)` call to the same ARM action tree
 * — exposing ONLY the opaque commitment hash on BSC while keeping target contract, deployer, and
 * payout recipients completely shielded.
 */
export function buildAttestationGenericCall(params: {
  registryAddress: Address;
  commitmentHash: Hex;
  invoiceIdHash: Hex;
  minScore?: number;
  forwarderAddress?: Address;
}): GenericCallAttestationLeg {
  if (!isAddress(params.registryAddress)) {
    throw new TypeError(`Invalid attestation registry address: ${params.registryAddress}`);
  }
  const forwarderAddress = params.forwarderAddress ?? BSC_ANOMA_GENERIC_FORWARDER;
  const calldata = encodeFunctionData({
    abi: PRIVATE_AUDIT_REGISTRY_ABI,
    functionName: 'recordPrivateAudit',
    args: [params.commitmentHash, params.invoiceIdHash, params.minScore ?? 80],
  });
  const calls: EvmCall[] = [
    {
      to: params.registryAddress,
      value: 0n,
      data: calldata,
    },
  ];
  const encodedCallsHex = encodeGenericCalls(calls);
  const labelRef = calculateGenericCallLabelRef(forwarderAddress);
  const valueRef = calculateGenericCallValueRef(calls);

  return {
    forwarderAddress,
    labelRefHex: toHex(new Uint8Array(labelRef.toBytes())),
    valueRefHex: toHex(new Uint8Array(valueRef.toBytes())),
    calls,
    encodedCallsHex,
  };
}

/**
 * Builds and signs one shielded payment to several people with the real
 * `@anomaorg/anoma-app-sdk@2.0.1` Rust-WASM ARM primitives. It sends nothing and has no
 * service fee in it; `preparePayment` + `submitPayment` in payment.ts do that part.
 *
 *   1. Optimal UTXO selection (`ParametersDraftResolver` -> `selectUTXOs`) across 1+ shielded notes
 *   2. Multiple shielded `AnomaAddress` outputs (and optional `EvmAddress` unwrap outputs)
 *   3. Automatic shielded change output back to the protocol owner
 *   4. Optional `GenericCallForwarder` private commitment-anchor leg (`appendGenericCallLeg`)
 *   5. Deterministic `ARM_NONCE_DERIVATION` + `PayloadBuilder.withAuthorization(authorityPrivateKey)`
 *   6. Independent `ActionTree` + `AuthorityVerifyingKey.verify()` verification
 *   7. Per-recipient isolated AES-256-GCM encrypted receipts (`aesEncrypt`). Demo shortcut: this
 *      uses each recipient's private key, which only made-up `personas` can hand over. In a real
 *      payment AnomaPay seals the note to the recipient's public key.
 */
export async function buildAtomicShieldedSplit(params: {
  invoiceId: string;
  commitmentHash: Hex;
  owner: PersonaIdentity;
  personas: Record<PersonaRole, PersonaIdentity>;
  symbol: SupportedSymbol;
  invoiceTotalHuman: string;
  mintedNote?: AppResource;
  ownerNotes?: AppResource[];
  recipients: SplitRecipientInput[];
  chainConfigOverride?: SupportedChainConfig;
  attestationGenericCall?: GenericCallAttestationLeg;
}): Promise<AtomicSplitResult> {
  const tb = getTransferBuilder();
  const token = BSC_TOKENS[params.symbol];
  const totalInvoiceRaw = parseUnits(params.invoiceTotalHuman, token.decimals);

  const availableNotes =
    params.ownerNotes && params.ownerNotes.length > 0
      ? params.ownerNotes
      : params.mintedNote
        ? [params.mintedNote]
        : [];
  if (availableNotes.length === 0) {
    throw new Error('At least one shielded BSC note is required to fund the split.');
  }

  const totalAvailable = availableNotes.reduce((sum, n) => sum + n.quantity, 0n);
  if (totalAvailable < totalInvoiceRaw) {
    throw new Error(
      `Insufficient shielded balance: notes hold ${formatBalance(totalAvailable, token.decimals, 2)} ${token.symbol}, invoice requires ${params.invoiceTotalHuman} ${token.symbol}.`
    );
  }

  const planned = planBpsSplit({
    totalRaw: totalInvoiceRaw,
    symbol: params.symbol,
    recipients: params.recipients,
  });

  const chainConfig =
    params.chainConfigOverride ?? buildBscChainConfig(params.personas.shipbastion.publicKeys);
  const resolver = new ParametersDraftResolver(
    tb,
    params.owner.publicKeys,
    params.owner.keyring.nullifierKeyPair.nk,
    chainConfig
  );

  for (const alloc of planned) {
    const dest = alloc.recipient.destinationType ?? 'AnomaAddress';
    if (dest === 'EvmAddress' && alloc.recipient.evmAddress) {
      resolver.addReceiver({
        type: 'EvmAddress',
        address: alloc.recipient.evmAddress,
        quantity: alloc.amountRaw,
        token,
      });
    } else {
      const receiverPubKeys = decodePayAddress(alloc.recipient.payAddress);
      resolver.addReceiver({
        type: 'AnomaAddress',
        userPublicKeys: receiverPubKeys,
        quantity: alloc.amountRaw,
        token,
      });
    }
  }

  let resolved = resolver.build(availableNotes);
  if (params.attestationGenericCall) {
    resolved = appendGenericCallLeg(resolved, {
      chain: chainConfig,
      calls: params.attestationGenericCall.calls,
    });
  }

  const payloadBuilder = new PayloadBuilder(resolved).withAuthorization(
    params.owner.keyring.authorityKeyPair.privateKey
  );
  const parameters = payloadBuilder.build();

  // Reconstruct the exact ActionTree leaves in action order to verify AuthoritySignature
  const orderedTags: Digest[] = [];
  let consumedIdx = 0;
  for (const intent of payloadBuilder.intents) {
    if ('consume' in intent) {
      orderedTags.push(payloadBuilder.nullifiers[consumedIdx++]);
    } else {
      orderedTags.push(intent.create.resource.commitment());
    }
  }
  const actionTree = new ActionTree(orderedTags);
  const rootBytes = new Uint8Array(actionTree.root().toBytes());
  const actionTreeRootHex = toHex(rootBytes);

  let signatureVerified = false;
  if (payloadBuilder.authorizationSignature) {
    const verifier = new AuthorityVerifyingKey(params.owner.publicKeys.authorityPublicKey);
    verifier.verify(AUTH_SIGNATURE_DOMAIN, rootBytes, payloadBuilder.authorizationSignature);
    signatureVerified = true;
  }

  const consumedList = getConsumedResources(parameters);
  const createdList = getCreatedResources(parameters);

  const nullifierTagsHex = payloadBuilder.nullifiers.map((d) => toHex(new Uint8Array(d.toBytes())));
  const createdIntents = payloadBuilder.intents.filter(
    (i): i is Extract<typeof i, { create: unknown }> => 'create' in i
  );
  const createdCommitmentsHex = createdIntents.map((i) =>
    toHex(new Uint8Array(i.create.resource.commitment().toBytes()))
  );

  // Encrypt each recipient's private receipt under their own encryption key via SDK `aesEncrypt`
  const recipients: EncryptedRecipientReceipt[] = [];
  for (let i = 0; i < planned.length; i++) {
    const alloc = planned[i];
    const persona = params.personas[alloc.recipient.role];
    const dest = alloc.recipient.destinationType ?? 'AnomaAddress';
    const receiptPayload = JSON.stringify({
      invoiceId: params.invoiceId,
      commitmentHash: params.commitmentHash,
      recipientRole: alloc.recipient.role,
      destinationType: dest,
      amount: `${alloc.amountDisplay} ${token.symbol}`,
      bps: alloc.bps,
      resourceCommitment: createdCommitmentsHex[i] ?? '0x',
      actionTreeRoot: actionTreeRootHex,
    });
    const encryptedBlobHex = await aesEncrypt(
      persona.keyring.encryptionKeyPair.privateKey,
      receiptPayload
    );
    const decryptedPreview = await aesDecrypt(
      persona.keyring.encryptionKeyPair.privateKey,
      encryptedBlobHex
    );
    recipients.push({
      id: alloc.recipient.id,
      label: alloc.recipient.label,
      role: alloc.recipient.role,
      bps: alloc.bps,
      amountRaw: alloc.amountRaw,
      amountDisplay: alloc.amountDisplay,
      destinationType: dest,
      payAddress: alloc.recipient.payAddress,
      ...(alloc.recipient.evmAddress ? { evmAddress: alloc.recipient.evmAddress } : {}),
      createdCommitmentHex: createdCommitmentsHex[i] ?? ('0x' as Hex),
      encryptedBlobHex,
      decryptedPreview,
    });
  }

  const consumedTotal = payloadBuilder.intents.reduce(
    (sum, i) => ('consume' in i && i.consume.type !== 'GenericCall' ? sum + i.consume.resource.encode().quantity : sum),
    0n
  );
  const changeRaw = consumedTotal - totalInvoiceRaw;

  return {
    invoiceId: params.invoiceId,
    token,
    totalInvoiceRaw,
    totalInvoiceDisplay: formatBalance(totalInvoiceRaw, token.decimals, 2),
    changeRaw,
    changeDisplay: formatBalance(changeRaw, token.decimals, 2),
    consumedCount: consumedList.length,
    createdCount: createdList.length,
    nullifierTagsHex,
    createdCommitmentsHex,
    actionTreeRootHex,
    authoritySignatureBase64: payloadBuilder.authorizationSignature
      ? toBase64(new Uint8Array(payloadBuilder.authorizationSignature.toBytes()))
      : '',
    signatureVerified,
    recipients,
    ...(params.attestationGenericCall ? { genericCallLeg: params.attestationGenericCall } : {}),
    parameters,
    serializedParametersJson: JSON.stringify(parameters, bigIntReplacer, 2),
  };
}

export async function decryptRecipientReceiptWithKey(
  keyBytes: Uint8Array<ArrayBuffer>,
  encryptedBlobHex: string
): Promise<{ ok: true; plaintext: string } | { ok: false; error: string }> {
  try {
    const plaintext = await aesDecrypt(keyBytes, encryptedBlobHex);
    return { ok: true, plaintext };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `AES-GCM authentication failed (${err.name}): unauthorized key cannot decrypt peer payout.`
          : 'AES-GCM decryption rejected.',
    };
  }
}
