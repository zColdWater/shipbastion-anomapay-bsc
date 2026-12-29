import {
  NullifierKey,
  PAY_ADDRESS_BYTE_LENGTH,
  TransferBuilder,
  createUserKeyring,
  createUserKeyringFromIkm,
  decodePayAddress,
  extractUserPublicKeys,
  formatBalance,
  getPayAddressFromKeyring,
  initSdk,
  isValidPayAddress,
  type AppResource,
} from '@anomaorg/anoma-app-sdk';
import { fromHex, toBase64, toHex } from '@anomaorg/anoma-app-sdk/primitives';
import { encodePacked, isAddress, keccak256, parseUnits, type Address, type Hex } from 'viem';
import {
  ANOMA_BSC_TRANSFER_LOGIC_VK,
  BSC_ANOMA_ERC20_FORWARDER,
  BSC_CHAIN_ID,
  BSC_NETWORK,
  BSC_TOKENS,
  type SupportedSymbol,
} from './constants.js';
import type {
  PayAddressBreakdown,
  PersonaIdentity,
  PersonaPublicSummary,
  PersonaRole,
  ShieldedDepositResult,
} from './types.js';

let wasmInitPromise: Promise<{ readyMs: number }> | null = null;
let cachedTransferBuilder: TransferBuilder | null = null;

/**
 * Initializes the Rust-WASM Anoma Resource Machine (`@anomaorg/arm-bindings`)
 * and instantiates the BSC `TransferBuilder` once per process/page.
 *
 * Browser-safe: uses standard WebAssembly fetch in browsers; in Node.js 22,
 * call `initAnomaArmNode()` from `./node.js` (or install the `file:` fetch shim first).
 */
export async function ensureAnomaWasm(
  transferLogicVk: string = ANOMA_BSC_TRANSFER_LOGIC_VK
): Promise<{ readyMs: number }> {
  if (!wasmInitPromise) {
    wasmInitPromise = (async () => {
      const t0 = performance.now();
      await initSdk();
      cachedTransferBuilder = await TransferBuilder.init(transferLogicVk);
      return { readyMs: Math.max(1, Math.round(performance.now() - t0)) };
    })();
    // Forget a failed load, so pressing a button again really tries again.
    wasmInitPromise.catch(() => {
      wasmInitPromise = null;
    });
  }
  return wasmInitPromise;
}

export function getTransferBuilder(): TransferBuilder {
  if (!cachedTransferBuilder) {
    throw new Error('Anoma ARM WASM is not initialized yet. Call ensureAnomaWasm() first.');
  }
  return cachedTransferBuilder;
}

export function randomBytes32Hex(): Hex {
  const buf = new Uint8Array(32);
  globalThis.crypto.getRandomValues(buf);
  return toHex(buf);
}

function deriveDeterministicIkm(label: string): Uint8Array<ArrayBuffer> {
  const digest = keccak256(encodePacked(['string'], [`shipbastion-anomapay-bsc-demo-v1:${label}`]));
  return fromHex(digest);
}

/**
 * Derives an AnomaPay 4-keypair keyring (Authority, Discovery, Encryption, Nullifier)
 * and 135-byte CRC32-checksummed PayAddress.
 *
 * Without `randomize` the keys come from the public `id`, so anyone can work them out. That is
 * for repeatable demos only: never send money to such an address.
 */
export function createPersonaIdentity(params: {
  id: string;
  label: string;
  role: PersonaRole;
  salt?: string;
  randomize?: boolean;
}): PersonaIdentity {
  const keyring = params.randomize
    ? createUserKeyring()
    : createUserKeyringFromIkm(
        deriveDeterministicIkm(params.id),
        params.salt ?? `${params.id}-v1`
      );
  const publicKeys = extractUserPublicKeys(keyring);
  return {
    id: params.id,
    label: params.label,
    role: params.role,
    keyring,
    publicKeys,
    payAddress: getPayAddressFromKeyring(keyring),
  };
}

export function createDemoPersonas(randomize = false): Record<PersonaRole, PersonaIdentity> {
  const defs: Array<{ id: string; label: string; role: PersonaRole; salt: string }> = [
    { id: 'owner', label: 'Protocol Owner Treasury', role: 'owner', salt: 'owner-treasury-v1' },
    { id: 'shipbastion', label: 'ShipBastion Audit Engine', role: 'shipbastion', salt: 'shipbastion-engine-v1' },
    { id: 'auditor', label: 'Lead Security Auditor', role: 'auditor', salt: 'lead-auditor-v1' },
    { id: 'researcher', label: 'Independent Researcher', role: 'researcher', salt: 'co-researcher-v1' },
    { id: 'dao', label: 'DAO Security Fix Reserve', role: 'dao', salt: 'dao-reserve-v1' },
  ];

  const out = {} as Record<PersonaRole, PersonaIdentity>;
  for (const d of defs) {
    out[d.role] = createPersonaIdentity({ ...d, randomize });
  }
  return out;
}

/**
 * Exports strictly public persona keys & PayAddress (never private or nullifier secret keys).
 */
export function exportPersonaPublicSummary(persona: PersonaIdentity): PersonaPublicSummary {
  return {
    id: persona.id,
    label: persona.label,
    role: persona.role,
    payAddress: persona.payAddress,
    authorityPublicKeyHex: toHex(persona.publicKeys.authorityPublicKey),
    discoveryPublicKeyHex: toHex(persona.publicKeys.discoveryPublicKey),
    encryptionPublicKeyHex: toHex(persona.publicKeys.encryptionPublicKey),
    nullifierKeyCommitmentHex: toHex(persona.publicKeys.nullifierKeyCommitment),
  };
}

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP = new Map<string, bigint>(
  [...BASE58_ALPHABET].map((ch, idx) => [ch, BigInt(idx)])
);

function decodeBase58Bytes(input: string): Uint8Array {
  let num = 0n;
  for (const ch of input) {
    const digit = BASE58_MAP.get(ch);
    if (digit === undefined) throw new Error(`Invalid Base58 character: ${ch}`);
    num = num * 58n + digit;
  }
  const bytes: number[] = [];
  while (num > 0n) {
    bytes.push(Number(num & 0xffn));
    num >>= 8n;
  }
  bytes.reverse();
  let leadingZeros = 0;
  for (const ch of input) {
    if (ch === '1') leadingZeros++;
    else break;
  }
  const out = new Uint8Array(leadingZeros + bytes.length);
  out.set(bytes, leadingZeros);
  return out;
}

function bytesToHexString(bytes: Uint8Array): string {
  let out = '0x';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Decodes and validates a 135-byte AnomaPay Base58 Pay Address:
 *   33B Authority PK || 33B Discovery PK || 33B Encryption PK || 32B Nullifier Commitment || 4B CRC32.
 */
export function inspectPayAddress(payAddress: string): PayAddressBreakdown {
  const trimmed = payAddress.trim();
  if (!trimmed) {
    return {
      valid: false,
      payAddress: trimmed,
      byteLength: 0,
      authorityPublicKeyHex: '',
      discoveryPublicKeyHex: '',
      encryptionPublicKeyHex: '',
      nullifierKeyCommitmentHex: '',
      crc32Hex: '',
      error: 'Enter an AnomaPay 135-byte Base58 Pay Address.',
    };
  }
  try {
    if (!isValidPayAddress(trimmed)) {
      return {
        valid: false,
        payAddress: trimmed,
        byteLength: 0,
        authorityPublicKeyHex: '',
        discoveryPublicKeyHex: '',
        encryptionPublicKeyHex: '',
        nullifierKeyCommitmentHex: '',
        crc32Hex: '',
        error: 'CRC32 checksum or 135-byte Base58 structure failed validation.',
      };
    }
    const decoded = decodePayAddress(trimmed);
    const raw = decodeBase58Bytes(trimmed);
    const crcBytes = raw.slice(Math.max(0, raw.length - 4));
    return {
      valid: true,
      payAddress: trimmed,
      byteLength: raw.length || PAY_ADDRESS_BYTE_LENGTH,
      authorityPublicKeyHex: bytesToHexString(decoded.authorityPublicKey),
      discoveryPublicKeyHex: bytesToHexString(decoded.discoveryPublicKey),
      encryptionPublicKeyHex: bytesToHexString(decoded.encryptionPublicKey),
      nullifierKeyCommitmentHex: bytesToHexString(decoded.nullifierKeyCommitment),
      crc32Hex: bytesToHexString(crcBytes),
    };
  } catch (err) {
    return {
      valid: false,
      payAddress: trimmed,
      byteLength: 0,
      authorityPublicKeyHex: '',
      discoveryPublicKeyHex: '',
      encryptionPublicKeyHex: '',
      nullifierKeyCommitmentHex: '',
      crc32Hex: '',
      error: err instanceof Error ? err.message : 'Invalid Pay Address',
    };
  }
}

export function shortHex(hex: string, head = 10, tail = 8): string {
  if (!hex) return '—';
  if (hex.length <= head + tail + 3) return hex;
  return `${hex.slice(0, head)}…${hex.slice(-tail)}`;
}

/**
 * Makes a practice balance: a correctly formed AnomaPay note with no money behind it, built with
 * `TransferBuilder.createMintResources` + `buildMintParameters`. The Permit2 signature in it is
 * a blank placeholder, so the chain would refuse it. For a real deposit use `prepareDeposit`.
 */
export function mintShieldedBscNote(params: {
  owner: PersonaIdentity;
  deployerEoa: Address;
  symbol: SupportedSymbol;
  amountHuman: string;
  forwarderAddress?: Address;
}): ShieldedDepositResult {
  if (!isAddress(params.deployerEoa)) {
    throw new TypeError(`Invalid BSC deployer address: ${params.deployerEoa}`);
  }
  const tb = getTransferBuilder();
  const token = BSC_TOKENS[params.symbol];
  const forwarder = params.forwarderAddress ?? BSC_ANOMA_ERC20_FORWARDER;
  const depositRaw = parseUnits(params.amountHuman, token.decimals);
  if (depositRaw <= 0n) {
    throw new RangeError('Shielded deposit amount must be greater than 0.');
  }

  const mintResources = tb.client.createMintResources({
    userAddress: params.deployerEoa,
    forwarderAddress: forwarder,
    token: token.address,
    quantity: depositRaw,
    keyring: params.owner.keyring,
  });

  // Blank signature: enough to form the note offline, never enough to move a token.
  const placeholderSig = new Uint8Array(65);
  placeholderSig[64] = 27;
  const permit2Data = {
    deadline: Math.floor(Date.now() / 1000) + 1_800,
    nonce: toBase64(fromHex(randomBytes32Hex())),
    signature: toBase64(placeholderSig),
  };

  const mintParameters = tb.buildMintParameters(
    mintResources,
    permit2Data,
    params.deployerEoa,
    token.address,
    params.owner.keyring
  );

  const encodedCreated = mintResources.createdResource.encode();
  const mintedNote: AppResource = {
    ...encodedCreated,
    chainId: BSC_CHAIN_ID,
    network: BSC_NETWORK,
    erc20TokenAddress: token.address,
    forwarder,
  };

  const nk = new NullifierKey(params.owner.keyring.nullifierKeyPair.nk);
  const rootBytes = mintResources.actionTree.root().toBytes();
  const createdCmtBytes = mintResources.createdResource.commitment().toBytes();
  const consumedNullifierBytes = mintResources.consumedResource.nullifier(nk).toBytes();

  return {
    token,
    depositRaw,
    depositDisplay: formatBalance(depositRaw, token.decimals, 2),
    actionTreeRootHex: toHex(new Uint8Array(rootBytes)),
    permit2WitnessHex: mintResources.actionTree.toWitness(),
    consumedNullifierHex: toHex(new Uint8Array(consumedNullifierBytes)),
    createdCommitmentHex: toHex(new Uint8Array(createdCmtBytes)),
    mintedNote,
    mintParameters,
  };
}
