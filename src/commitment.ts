import { aesDecrypt, aesEncrypt, isValidPayAddress } from '@anomaorg/anoma-app-sdk';
import { encodePacked, isAddress, isHex, keccak256, parseUnits, type Address, type Hex } from 'viem';
import { z } from 'zod';
import {
  BSC_CHAIN_ID,
  BSC_NETWORK,
  BSC_TOKENS,
  INVOICE_SCHEMA_VERSION,
  PRE_AUDIT_COMMITMENT_DOMAIN,
  SHIPBASTION_SECURITY_ENDPOINTS,
  type SupportedSymbol,
} from './constants.js';
import type {
  AuditBriefPlaintext,
  EncryptedAuditBrief,
  PreAuditCommitment,
  ShieldedAuditInvoice,
} from './types.js';

const Hex32Schema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, 'Must be a 32-byte 0x-prefixed hex digest');

const EvmAddressSchema = z
  .string()
  .refine((v) => isAddress(v), 'Must be a valid 20-byte EVM address');

export const ShieldedAuditInvoiceSchema = z.object({
  schemaVersion: z.literal(INVOICE_SCHEMA_VERSION),
  invoiceId: z.string().min(4).max(64),
  chainId: z.literal(BSC_CHAIN_ID),
  network: z.literal(BSC_NETWORK),
  tokenSymbol: z.enum(['USDC', 'USDT']),
  tokenAddress: EvmAddressSchema,
  amountRaw: z.string().regex(/^[1-9][0-9]*$/, 'Positive integer raw units required'),
  amountHuman: z.string().min(1),
  payeeLabel: z.string().min(1).max(80),
  payeePayAddress: z.string().refine((v) => isValidPayAddress(v), 'Invalid AnomaPay PayAddress'),
  commitmentHash: Hex32Schema,
  endpoints: z.array(z.string().startsWith('/v1/security/')).min(1),
  encryptedBriefHex: z.string().min(32).optional(),
  expiresAtIso: z.string().datetime(),
  createdAtIso: z.string().datetime(),
});

/**
 * Computes a hiding & binding cryptographic pre-audit commitment over the pre-launch
 * BSC target contract and its bytecode hash:
 *
 *   commitmentHash = keccak256(salt || uint256(chainId) || targetContract || bytecodeHash || keccak256(domain))
 *
 * Published on the shielded audit invoice instead of the target contract or deployer EOA,
 * preventing front-running, bytecode snooping, or deployer correlation on BscScan prior to launch.
 */
export function computePreAuditCommitment(params: {
  invoiceId: string;
  targetContract: Address;
  deployerEoa: Address;
  bytecodeHash: Hex;
  salt: Hex;
  chainId?: number;
}): PreAuditCommitment {
  if (!isAddress(params.targetContract)) {
    throw new TypeError(`Invalid targetContract address: ${params.targetContract}`);
  }
  if (!isAddress(params.deployerEoa)) {
    throw new TypeError(`Invalid deployerEoa address: ${params.deployerEoa}`);
  }
  if (!isHex(params.bytecodeHash) || params.bytecodeHash.length !== 66) {
    throw new TypeError('bytecodeHash must be a 32-byte hex string (0x + 64 hex chars).');
  }
  if (!isHex(params.salt) || params.salt.length !== 66) {
    throw new TypeError('salt must be a 32-byte hex string (0x + 64 hex chars).');
  }

  const chainId = params.chainId ?? BSC_CHAIN_ID;
  const domainTag = keccak256(encodePacked(['string'], [PRE_AUDIT_COMMITMENT_DOMAIN]));
  const commitmentHash = keccak256(
    encodePacked(
      ['bytes32', 'uint256', 'address', 'bytes32', 'bytes32'],
      [params.salt, BigInt(chainId), params.targetContract, params.bytecodeHash, domainTag]
    )
  );
  return {
    invoiceId: params.invoiceId,
    chainId,
    targetContract: params.targetContract,
    deployerEoa: params.deployerEoa,
    bytecodeHash: params.bytecodeHash,
    salt: params.salt,
    commitmentHash,
    createdAtIso: new Date().toISOString(),
  };
}

/**
 * Verifies a selective-disclosure opening `(targetContract, bytecodeHash, salt)` against
 * a previously committed `PreAuditCommitment` (or raw `commitmentHash`).
 */
export function verifyPreAuditCommitment(
  commitment: Pick<PreAuditCommitment, 'invoiceId' | 'chainId' | 'commitmentHash' | 'deployerEoa'>,
  disclosed: { targetContract: Address; bytecodeHash: Hex; salt: Hex; chainId?: number }
): boolean {
  try {
    const recomputed = computePreAuditCommitment({
      invoiceId: commitment.invoiceId,
      targetContract: disclosed.targetContract,
      deployerEoa: commitment.deployerEoa,
      bytecodeHash: disclosed.bytecodeHash,
      salt: disclosed.salt,
      chainId: disclosed.chainId ?? commitment.chainId,
    });
    return recomputed.commitmentHash.toLowerCase() === commitment.commitmentHash.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * Encrypts the sensitive pre-launch audit brief (`targetContract`, `deployerEoa`, `salt`,
 * `bytecodeHash`, optional domain/repo) with AnomaPay SDK's AES-256-GCM cipher so it
 * can travel alongside the shielded invoice without exposing secrets to public observers.
 * Both sides need the same `encryptionKey`; how they come to share it is not solved here.
 */
export async function encryptAuditBrief(params: {
  brief: AuditBriefPlaintext;
  commitmentHash: Hex;
  encryptionKey: Uint8Array<ArrayBuffer>;
}): Promise<EncryptedAuditBrief> {
  const plaintext = JSON.stringify(params.brief);
  const ciphertextHex = await aesEncrypt(params.encryptionKey, plaintext);
  return {
    invoiceId: params.brief.invoiceId,
    commitmentHash: params.commitmentHash,
    ciphertextHex,
    algorithm: 'AES-256-GCM',
  };
}

/**
 * Decrypts an `EncryptedAuditBrief` and verifies its contents open the invoice's `commitmentHash`.
 */
export async function decryptAuditBrief(params: {
  encrypted: EncryptedAuditBrief;
  encryptionKey: Uint8Array<ArrayBuffer>;
}): Promise<{ ok: true; brief: AuditBriefPlaintext; commitmentMatches: boolean } | { ok: false; error: string }> {
  try {
    const raw = await aesDecrypt(params.encryptionKey, params.encrypted.ciphertextHex);
    const brief = JSON.parse(raw) as AuditBriefPlaintext;
    const commitmentMatches = verifyPreAuditCommitment(
      {
        invoiceId: brief.invoiceId,
        chainId: brief.chainId,
        deployerEoa: brief.deployerEoa,
        commitmentHash: params.encrypted.commitmentHash,
      },
      {
        targetContract: brief.targetContract,
        bytecodeHash: brief.bytecodeHash,
        salt: brief.salt,
        chainId: brief.chainId,
      }
    );
    return { ok: true, brief, commitmentMatches };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `AES-GCM decryption failed (${err.name}): unauthorized key cannot read confidential audit brief.`
          : 'AES-GCM decryption failed.',
    };
  }
}

/**
 * Builds a validated, privacy-preserving Shielded BSC Audit Invoice.
 * Contains ONLY `commitmentHash` and AnomaPay `payeePayAddress` — zero plaintext target contract or deployer EOA.
 */
export function createShieldedAuditInvoice(params: {
  invoiceId: string;
  tokenSymbol: SupportedSymbol;
  amountHuman: string;
  payeeLabel: string;
  payeePayAddress: string;
  commitment: Pick<PreAuditCommitment, 'commitmentHash' | 'chainId'>;
  endpoints?: string[];
  encryptedBriefHex?: string;
  ttlMinutes?: number;
}): ShieldedAuditInvoice {
  if (!isValidPayAddress(params.payeePayAddress)) {
    throw new TypeError('payeePayAddress must be a valid 135-byte CRC32 AnomaPay Pay Address.');
  }
  const token = BSC_TOKENS[params.tokenSymbol];
  const amountRaw = parseUnits(params.amountHuman, token.decimals);
  if (amountRaw <= 0n) {
    throw new RangeError('Invoice amount must be greater than 0.');
  }
  const now = Date.now();
  const ttlMs = Math.max(5, params.ttlMinutes ?? 60) * 60_000;
  const endpoints =
    params.endpoints && params.endpoints.length > 0
      ? params.endpoints
      : [
          SHIPBASTION_SECURITY_ENDPOINTS.evmContractBytecodeRisk.path,
          SHIPBASTION_SECURITY_ENDPOINTS.bytecodeScan.path,
          SHIPBASTION_SECURITY_ENDPOINTS.vibeshieldAudit.path,
        ];

  const invoice: ShieldedAuditInvoice = {
    schemaVersion: INVOICE_SCHEMA_VERSION,
    invoiceId: params.invoiceId,
    chainId: BSC_CHAIN_ID,
    network: BSC_NETWORK,
    tokenSymbol: params.tokenSymbol,
    tokenAddress: token.address,
    amountRaw: amountRaw.toString(),
    amountHuman: params.amountHuman,
    payeeLabel: params.payeeLabel,
    payeePayAddress: params.payeePayAddress,
    commitmentHash: params.commitment.commitmentHash,
    endpoints,
    ...(params.encryptedBriefHex ? { encryptedBriefHex: params.encryptedBriefHex } : {}),
    createdAtIso: new Date(now).toISOString(),
    expiresAtIso: new Date(now + ttlMs).toISOString(),
  };

  return ShieldedAuditInvoiceSchema.parse(invoice) as ShieldedAuditInvoice;
}

export function validateShieldedAuditInvoice(input: unknown): {
  valid: boolean;
  invoice?: ShieldedAuditInvoice;
  errors: string[];
} {
  const res = ShieldedAuditInvoiceSchema.safeParse(input);
  if (res.success) {
    return { valid: true, invoice: res.data as ShieldedAuditInvoice, errors: [] };
  }
  return {
    valid: false,
    errors: res.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`),
  };
}
