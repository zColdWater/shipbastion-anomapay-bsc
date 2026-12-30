/**
 * The door between this project and AnomaPay's proving service.
 *
 * `@anomaorg/anoma-app-sdk` 2.x builds and signs a payment but no longer ships the HTTP
 * client that sends it (the `./api` entry was removed in 1.0.0). This file puts a typed
 * client back, behind one interface with two implementations:
 *
 *   createHttpBackend  mode 'live'  talks to a real AnomaPay service. The caller names the
 *                                   address. ANOMAPAY_SERVICE_URL is the one AnomaPay's own
 *                                   web app uses; the published page does not contain it.
 *   createDemoBackend  mode 'demo'  runs in memory. Nothing is sent, no money moves, and it
 *                                   never returns a transaction hash.
 *
 * Endpoint names and payload shapes follow the Apache-2.0 client in SDK 0.18.1, updated to the
 * 2.x `{ resources: [...] }` action format that AnomaPay's own web app sends today.
 */
import {
  attachNullifiers,
  createUserKeyringFromIkm,
  deserializeResourcesPayload,
  extractUserPublicKeys,
  NullifierKey,
  pickNonEphemeralResources,
  type AppResource,
  type EncryptedResource,
  type Parameters,
  type SupportedChainConfig,
  type UserKeyring,
} from '@anomaorg/anoma-app-sdk';
import { bigIntReplacer, fromHex, toBase64, toHex } from '@anomaorg/anoma-app-sdk/primitives';
import { isAddressEqual, keccak256, parseUnits, stringToHex, type Address, type Hex } from 'viem';
import { z } from 'zod';
import {
  ANOMA_BSC_GENERIC_CALL_VK,
  ANOMA_BSC_TRANSFER_LOGIC_VK,
  BSC_ANOMA_ERC20_FORWARDER,
  BSC_ANOMA_GENERIC_FORWARDER,
  BSC_ANOMA_PROTOCOL_ADAPTER,
  BSC_CHAIN_ID,
  BSC_EXPLORER_URL,
  BSC_NETWORK,
  buildBscChainConfig,
} from './constants.js';

export type BackendMode = 'demo' | 'live';

export const PAYMENT_STATUSES = [
  'pending',
  'validating',
  'proofGeneration',
  'broadcast',
  'completed',
  'failed',
] as const;

export interface PaymentStatus {
  status: (typeof PAYMENT_STATUSES)[number];
  /** Always null in demo mode. */
  transactionHash: Hex | null;
  error: string | null;
}

export interface AnomaPayBackend {
  readonly mode: BackendMode;
  /** Plain sentence for the screen, so nobody mistakes a demo for a payment. */
  readonly label: string;
  /** BNB Smart Chain settings, including the real fee account. */
  configuration(): Promise<SupportedChainConfig>;
  /** Fee in the smallest unit of `feeToken`. */
  estimateFee(feeToken: Address, parameters: Parameters): Promise<bigint>;
  submit(parameters: Parameters): Promise<{ requestId: string }>;
  status(requestId: string): Promise<PaymentStatus>;
}

export class AnomaPayServiceError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'AnomaPayServiceError';
    this.status = status;
  }
}

/** The service expects resource fields in snake_case; everything around them stays as built. */
export function toWireParameters(parameters: Parameters): { resources: unknown[] } {
  const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  const convert = <T extends { resource: object }>({ resource, ...rest }: T) => ({
    ...rest,
    resource: Object.fromEntries(Object.entries(resource).map(([k, v]) => [snake(k), v])),
  });
  return {
    resources: parameters.resources.map((entry) =>
      'consumed' in entry ? { consumed: convert(entry.consumed) } : { created: convert(entry.created) }
    ),
  };
}

const hex = (bytes: number) =>
  z
    .string()
    .transform((s) => s.toLowerCase().replace(/^0x/, ''))
    .refine((s) => s.length === bytes * 2 && /^[0-9a-f]+$/.test(s), `expected ${bytes} bytes of hex`);
const address = hex(20).transform((s) => `0x${s}` as Address);
const txHash = hex(32).transform((s) => `0x${s}` as Hex);

const configurationSchema = z.object({
  configurations: z.array(z.looseObject({ chainId: z.number() })),
});

const bscSchema = z.object({
  chain: z.string(),
  chainId: z.literal(BSC_CHAIN_ID),
  enabled: z.boolean(),
  testnet: z.boolean(),
  protocolAdapterAddress: address,
  transferLogicVerifyingKey: hex(32),
  forwarderAddress: address,
  percentageFee: z.number(),
  // Optional: the service stopped sending these two (seen on 30 December 2026).
  baseFee: z.number().default(0),
  resourceFee: z.number().default(0),
  feeDiscoveryPk: hex(33),
  feeEncryptionPk: hex(33),
  feeAuthorityPk: hex(33),
  feeNullifierKeyCommitment: hex(32),
  genericCallForwarderAddress: address,
  genericCallLogicVerifyingKey: hex(32),
  tokens: z.array(
    z.object({
      address,
      decimals: z.number().int(),
      name: z.string(),
      symbol: z.string(),
      feeEnabled: z.boolean(),
    })
  ),
});

const feeSchema = z.object({
  baseFee: z.string().regex(/^\d+$/),
  percentageFee: z.string().regex(/^\d+$/),
});
const submitSchema = z.object({ requestId: z.string().min(1) });
const statusSchema = z.object({
  status: z.enum(PAYMENT_STATUSES),
  transactionHash: txHash.nullish(),
  error: z.string().nullish(),
});

/**
 * Refuses a configuration that names other contracts than the ones this project checked.
 * A wrong forwarder address would send a deposit to a stranger.
 */
export function assertProductionContracts(chain: SupportedChainConfig): void {
  const same: Array<[string, boolean]> = [
    ['protocol adapter', isAddressEqual(chain.protocolAdapterAddress, BSC_ANOMA_PROTOCOL_ADAPTER)],
    ['token forwarder', isAddressEqual(chain.forwarderAddress, BSC_ANOMA_ERC20_FORWARDER)],
    ['call forwarder', isAddressEqual(chain.genericCallForwarderAddress, BSC_ANOMA_GENERIC_FORWARDER)],
    ['transfer program', chain.transferLogicVerifyingKey === ANOMA_BSC_TRANSFER_LOGIC_VK],
    ['call program', chain.genericCallLogicVerifyingKey === ANOMA_BSC_GENERIC_CALL_VK],
  ];
  const wrong = same.filter(([, ok]) => !ok).map(([name]) => name);
  if (wrong.length > 0) {
    throw new AnomaPayServiceError(
      `The service named a different ${wrong.join(', ')} than the one checked in src/constants.ts. ` +
        'Anoma may have upgraded; run scripts/preflight.ts and update the constants before sending money.'
    );
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new AnomaPayServiceError(
    `Unexpected ${what} from the service: ${issue?.path.join('.') || 'reply'} ${issue?.message ?? ''}`.trim()
  );
}

interface HttpOptions {
  /** Base address including any version prefix, for example https://service.example/api/v1 */
  baseUrl: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

function httpClient({ baseUrl, fetch: customFetch, timeoutMs = 30_000 }: HttpOptions) {
  const url = new URL(baseUrl);
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !local) {
    throw new TypeError('The AnomaPay service address must use https: payment details travel through it.');
  }
  const base = url.href.replace(/\/+$/, '');

  return async (path: string, init: { headers?: Record<string, string>; body?: unknown } = {}): Promise<unknown> => {
    const send = customFetch ?? globalThis.fetch;
    let response: Response;
    try {
      response = await send(`${base}${path}`, {
        method: init.body === undefined ? 'GET' : 'POST',
        headers: {
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...init.headers,
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body, bigIntReplacer) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new AnomaPayServiceError(`No answer from the service: ${err instanceof Error ? err.message : 'network error'}`);
    }
    const text = await response.text();
    let json: unknown = text;
    try {
      json = JSON.parse(text);
    } catch {
      // Some error replies are plain text.
    }
    if (!response.ok) {
      if (response.status === 451) {
        throw new AnomaPayServiceError('AnomaPay is not offered in this location.', 451);
      }
      const detail =
        json && typeof json === 'object' && 'error' in json && typeof json.error === 'string' ? `: ${json.error.slice(0, 200)}` : '';
      throw new AnomaPayServiceError(`The service answered ${response.status}${detail}`, response.status);
    }
    return json;
  };
}

/** Live client. Never retries a submission by itself. */
export function createHttpBackend(options: HttpOptions): AnomaPayBackend {
  const request = httpClient(options);
  return {
    mode: 'live',
    label: 'Live: this moves real money on BNB Smart Chain.',
    async configuration() {
      const { configurations } = parse(configurationSchema, await request('/configuration/all'), 'configuration');
      const entry = configurations.find((c) => c.chainId === BSC_CHAIN_ID);
      if (!entry) throw new AnomaPayServiceError('The service does not list BNB Smart Chain.');
      const c = parse(bscSchema, entry, 'BNB Smart Chain configuration');
      if (!c.enabled) throw new AnomaPayServiceError('AnomaPay has switched BNB Smart Chain off for now.');
      const bytes = (h: string) => fromHex(`0x${h}`);
      const { chain, feeDiscoveryPk, feeEncryptionPk, feeAuthorityPk, feeNullifierKeyCommitment, tokens, ...rest } = c;
      const config: SupportedChainConfig = {
        ...rest,
        network: chain,
        networkName: 'BNB Smart Chain Mainnet',
        tokens: tokens.map((t) => ({ ...t, network: chain })),
        feePublicKeys: {
          discoveryPublicKey: bytes(feeDiscoveryPk),
          encryptionPublicKey: bytes(feeEncryptionPk),
          authorityPublicKey: bytes(feeAuthorityPk),
          nullifierKeyCommitment: bytes(feeNullifierKeyCommitment),
        },
        explorerUrl: BSC_EXPLORER_URL,
        explorerName: 'BscScan',
      };
      assertProductionContracts(config);
      return config;
    },
    async estimateFee(feeToken, parameters) {
      const body = { feeToken, transaction: toWireParameters(parameters) };
      const fee = parse(feeSchema, await request(`/transactions/${BSC_NETWORK}/estimate-fee`, { body }), 'fee');
      // AnomaPay's own app charges whichever of the two is larger.
      const [flat, share] = [BigInt(fee.baseFee), BigInt(fee.percentageFee)];
      return flat > share ? flat : share;
    },
    async submit(parameters) {
      const body = toWireParameters(parameters);
      return parse(submitSchema, await request(`/transactions/${BSC_NETWORK}`, { body }), 'submission reply');
    },
    async status(requestId) {
      const r = parse(statusSchema, await request(`/transactions/${encodeURIComponent(requestId)}`), 'status');
      return { status: r.status, transactionHash: r.transactionHash ?? null, error: r.error ?? null };
    },
  };
}

/** Practice backend. Same interface, made-up fee, no network and no transaction hash. */
export function createDemoBackend(options: { feeHuman?: string } = {}): AnomaPayBackend {
  const fee = parseUnits(options.feeHuman ?? '0.05', 18);
  const steps: PaymentStatus['status'][] = ['validating', 'proofGeneration', 'completed'];
  const progress = new Map<string, number>();
  return {
    mode: 'demo',
    label: 'Demo: nothing is sent and no money moves.',
    async configuration() {
      const feeAccount = createUserKeyringFromIkm(fromHex(keccak256(stringToHex('demo-fee-account'))), 'demo-only');
      return buildBscChainConfig(extractUserPublicKeys(feeAccount));
    },
    async estimateFee() {
      return fee;
    },
    async submit(parameters) {
      // Serialise exactly as the live client would, so a demo run catches format errors too.
      const body = JSON.stringify(toWireParameters(parameters), bigIntReplacer);
      const requestId = `demo-${keccak256(stringToHex(body)).slice(2, 14)}`;
      progress.set(requestId, 0);
      return { requestId };
    },
    async status(requestId) {
      const step = progress.get(requestId);
      if (step === undefined) throw new AnomaPayServiceError('Unknown demo payment.', 404);
      progress.set(requestId, Math.min(step + 1, steps.length - 1));
      return { status: steps[step] ?? 'completed', transactionHash: null, error: null };
    },
  };
}

/* ------------------------------------------------------------------ */
/* Finding the private balance                                         */
/* ------------------------------------------------------------------ */

export interface AnomaPayIndexer {
  /** Lets the indexer recognise incoming payments for this account. Needed once per account. */
  registerAccount(keyring: UserKeyring): Promise<void>;
  encryptedNotes(discoveryPrivateKey: Uint8Array<ArrayBuffer>): Promise<EncryptedResource[]>;
  /** Of the given payment codes, those already spent (lower-case hex, no 0x). */
  spent(nullifiers: string[]): Promise<Set<string>>;
}

const plainHex = (s: string) => s.toLowerCase().replace(/^0x/, '');

const notesSchema = z.object({
  resources: z.array(
    z.object({
      chain: z.number(),
      resources: z.array(
        z.object({
          resource_payload: z.object({ blob: z.string() }),
          transaction_hash: z.string(),
          transaction_timestamp: z.number().default(0),
        })
      ),
    })
  ),
});
const spentSchema = z.array(z.object({ nullifiers: z.array(z.object({ tag: z.string() })) }));

/**
 * Live indexer client. Privacy note: the discovery key it sends lets the indexer see that
 * payments arrived for this account. It cannot open or spend them.
 */
export function createHttpIndexer(options: HttpOptions): AnomaPayIndexer {
  const request = httpClient(options);
  return {
    async registerAccount({ discoveryKeyPair }) {
      await request('/add_key', {
        body: { public_key: toHex(discoveryKeyPair.publicKey), secret_key: toHex(discoveryKeyPair.privateKey) },
      });
    },
    async encryptedNotes(discoveryPrivateKey) {
      const reply = await request('/tags', { headers: { 'x-discovery-key': toHex(discoveryPrivateKey) } });
      return parse(notesSchema, reply, 'note list').resources.flatMap((group) =>
        group.resources.map((r) => ({
          payload: `0x${plainHex(r.resource_payload.blob)}` as Hex,
          transactionHash: r.transaction_hash,
          transactionTimestamp: r.transaction_timestamp,
          chainId: group.chain,
        }))
      );
    },
    async spent(nullifiers) {
      const out = new Set<string>();
      for (let i = 0; i < nullifiers.length; i += 1000) {
        const reply = await request('/nullifying-transactions', { body: { nullifiers: nullifiers.slice(i, i + 1000) } });
        for (const group of parse(spentSchema, reply, 'spent list')) {
          for (const n of group.nullifiers) out.add(plainHex(n.tag));
        }
      }
      return out;
    },
  };
}

/** Unspent private balance on BNB Smart Chain, ready to pass to `preparePayment`. */
export async function fetchSpendableNotes(indexer: AnomaPayIndexer, keyring: UserKeyring): Promise<AppResource[]> {
  const encrypted = await indexer.encryptedNotes(keyring.discoveryKeyPair.privateKey);
  const opened = await deserializeResourcesPayload(keyring.encryptionKeyPair.privateKey, encrypted);
  const transferLogic = toBase64(fromHex(`0x${ANOMA_BSC_TRANSFER_LOGIC_VK}`));
  const ours = pickNonEphemeralResources(opened).filter(
    (n) =>
      n.chainId === BSC_CHAIN_ID &&
      n.encoded.logicRef === transferLogic &&
      isAddressEqual(n.forwarder, BSC_ANOMA_ERC20_FORWARDER)
  );
  const tagged = attachNullifiers(ours, new NullifierKey(keyring.nullifierKeyPair.nk));
  const spent = await indexer.spent(tagged.map((n) => n.nullifierHex));
  return tagged
    .filter((n) => !spent.has(plainHex(n.nullifierHex)))
    .map((n) => ({
      ...n.encoded,
      chainId: n.chainId,
      network: BSC_NETWORK,
      erc20TokenAddress: n.erc20TokenAddress,
      forwarder: n.forwarder,
    }));
}
