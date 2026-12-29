import type {
  AppResource,
  EvmCall,
  Parameters,
  TokenRegistry,
  UserKeyring,
  UserPublicKeys,
} from '@anomaorg/anoma-app-sdk';
import type { Address, Hex } from 'viem';
import type { SupportedSymbol } from './constants.js';

export type PersonaRole = 'owner' | 'shipbastion' | 'auditor' | 'researcher' | 'dao';

export interface PersonaIdentity {
  id: string;
  label: string;
  role: PersonaRole;
  keyring: UserKeyring;
  publicKeys: UserPublicKeys;
  payAddress: string;
}

export interface PersonaPublicSummary {
  id: string;
  label: string;
  role: PersonaRole;
  payAddress: string;
  authorityPublicKeyHex: Hex;
  discoveryPublicKeyHex: Hex;
  encryptionPublicKeyHex: Hex;
  nullifierKeyCommitmentHex: Hex;
}

export interface PayAddressBreakdown {
  valid: boolean;
  payAddress: string;
  byteLength: number;
  authorityPublicKeyHex: string;
  discoveryPublicKeyHex: string;
  encryptionPublicKeyHex: string;
  nullifierKeyCommitmentHex: string;
  crc32Hex: string;
  error?: string;
}

export interface PreAuditCommitment {
  invoiceId: string;
  chainId: number;
  targetContract: Address;
  deployerEoa: Address;
  bytecodeHash: Hex;
  salt: Hex;
  commitmentHash: Hex;
  createdAtIso: string;
}

export interface AuditBriefPlaintext {
  invoiceId: string;
  chainId: number;
  targetContract: Address;
  deployerEoa: Address;
  bytecodeHash: Hex;
  salt: Hex;
  domain?: string;
  repoUrl?: string;
  notes?: string;
}

export interface EncryptedAuditBrief {
  invoiceId: string;
  commitmentHash: Hex;
  ciphertextHex: string;
  algorithm: 'AES-256-GCM';
}

export interface ShieldedAuditInvoice {
  schemaVersion: string;
  invoiceId: string;
  chainId: number;
  network: 'bsc';
  tokenSymbol: SupportedSymbol;
  tokenAddress: Address;
  amountRaw: string;
  amountHuman: string;
  payeeLabel: string;
  payeePayAddress: string;
  commitmentHash: Hex;
  endpoints: string[];
  encryptedBriefHex?: string;
  expiresAtIso: string;
  createdAtIso: string;
}

export interface ShieldedDepositResult {
  token: TokenRegistry;
  depositRaw: bigint;
  depositDisplay: string;
  actionTreeRootHex: Hex;
  permit2WitnessHex: string;
  consumedNullifierHex: Hex;
  createdCommitmentHex: Hex;
  mintedNote: AppResource;
  mintParameters: Parameters;
}

export interface SplitRecipientInput {
  id: string;
  label: string;
  role: Exclude<PersonaRole, 'owner'>;
  payAddress: string;
  bps: number;
  /** Optional explicit destination type (defaults to shielded 'AnomaAddress'). */
  destinationType?: 'AnomaAddress' | 'EvmAddress';
  /** Required only when destinationType === 'EvmAddress' for direct BSC unwrap leg. */
  evmAddress?: Address;
}

export interface PlannedSplitAllocation {
  recipient: SplitRecipientInput;
  amountRaw: bigint;
  amountDisplay: string;
  bps: number;
}

export interface EncryptedRecipientReceipt {
  id: string;
  label: string;
  role: string;
  bps: number;
  amountRaw: bigint;
  amountDisplay: string;
  destinationType: 'AnomaAddress' | 'EvmAddress';
  payAddress: string;
  evmAddress?: Address;
  createdCommitmentHex: Hex;
  encryptedBlobHex: string;
  decryptedPreview: string;
}

export interface GenericCallAttestationLeg {
  forwarderAddress: Address;
  labelRefHex: Hex;
  valueRefHex: Hex;
  calls: EvmCall[];
  encodedCallsHex: Hex;
}

export interface AtomicSplitResult {
  invoiceId: string;
  token: TokenRegistry;
  totalInvoiceRaw: bigint;
  totalInvoiceDisplay: string;
  changeRaw: bigint;
  changeDisplay: string;
  consumedCount: number;
  createdCount: number;
  nullifierTagsHex: Hex[];
  createdCommitmentsHex: Hex[];
  actionTreeRootHex: Hex;
  authoritySignatureBase64: string;
  signatureVerified: boolean;
  recipients: EncryptedRecipientReceipt[];
  genericCallLeg?: GenericCallAttestationLeg;
  parameters: Parameters;
  serializedParametersJson: string;
}

export interface OpcodeRiskReport {
  bytecodeBytes: number;
  bytecodeHash: Hex;
  isMinimalProxy1167: boolean;
  hasSelfDestruct: boolean;
  selfDestructCount: number;
  delegateCallCount: number;
  callCodeCount: number;
  create2Count: number;
  txOriginCount: number;
  detectedTrapSelectors: string[];
  score: number;
  grade: 'A' | 'B' | 'C' | 'F';
  isSafeToInteract: boolean;
  warnings: string[];
}

export interface BscContractScanResult {
  ok: boolean;
  chainId: number;
  address: Address;
  rpcUrl: string;
  blockNumber: number | null;
  implementationAddress: Address | null;
  adminAddress: Address | null;
  bytecode: Hex;
  /** null when the code could not be read. A failed lookup is not a finding about the contract. */
  report: OpcodeRiskReport | null;
  latencyMs: number;
  error?: string;
}

export interface ShipBastionEndpointResult {
  endpoint: string;
  url: string;
  httpStatus: number;
  /** offline_fallback: no answer came back, and none is made up. */
  mode: 'live_200' | 'x402_payment_required' | 'offline_fallback';
  /** The price in the reply itself, not the one listed in constants.ts. */
  x402PriceUsd?: number;
  x402PayTo?: string;
  x402Network?: string;
  payload?: unknown;
  latencyMs: number;
  error?: string;
}

export interface AuditFinding {
  id: string;
  severity: 'PASS' | 'INFO' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  check: string;
  endpoint: string;
  detail: string;
}

export interface AuditAttestation {
  attestationId: string;
  invoiceId: string;
  commitmentHash: Hex;
  actionTreeRootHex: Hex;
  commitmentVerified: boolean;
  score: number;
  /** NOT_SCANNED: no usable bytecode scan was given, so the score of 0 is not a measurement. */
  grade: 'A' | 'B' | 'C' | 'F' | 'NOT_SCANNED';
  verdict: 'SAFE_TO_LAUNCH' | 'REVIEW_REQUIRED';
  isSafeToInteract: boolean;
  /** API endpoints the caller reports having called. Empty when none were. */
  endpointsExecuted: string[];
  findings: AuditFinding[];
  bytecodeReport?: OpcodeRiskReport;
  attestationDigest: Hex;
  auditorAuthorityPubKeyHex: Hex;
  auditorSignatureBase64: string;
  armAuthoritySignatureBase64: string;
  issuedAtIso: string;
}

export interface AttestationVerificationResult {
  valid: boolean;
  digestMatches: boolean;
  armSignatureValid: boolean;
  preImageChecked: boolean;
  preImageMatches: boolean | null;
  errors: string[];
}

export interface ActionPayloadVerification {
  valid: boolean;
  consumedCount: number;
  createdCount: number;
  conservationBalanced: boolean;
  noncesMatchArmSpec: boolean;
  actionTreeRootHex: Hex;
  /** Payment codes this would put on the public record, in the form `Settlement.codes` uses. */
  codes: string[];
  authoritySignatureValid: boolean;
  errors: string[];
}

export interface PrivacyLeakReport {
  clean: boolean;
  leakedFields: Array<{ field: string; matchedValue: string; location: 'json' | 'decoded_base64' }>;
  scannedBytes: number;
  checkedSecretsCount: number;
}

export interface PublicVsShieldedComparison {
  dimension: string;
  publicBscErc20: string;
  anomaPayShielded: string;
  privacyGain: string;
}

export interface LiveBscProbe {
  ok: boolean;
  chainId: number | null;
  blockNumber: number | null;
  rpcUrl: string;
  latencyMs: number;
  usdcVerified: boolean;
  usdtVerified: boolean;
  error?: string;
}

export interface LiveShipBastionProbe {
  ok: boolean;
  origin: string;
  version: string | null;
  routesCount: number | null;
  latencyMs: number;
  error?: string;
}
