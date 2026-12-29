import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import {
  Ciphertext,
  PublicKey,
  Resource,
  SecretKey,
  createUserKeyring,
  extractUserPublicKeys,
  getConsumedResources,
  getCreatedResources,
  type Parameters,
} from '@anomaorg/anoma-app-sdk';
import { fromBase64, fromHex, toHex } from '@anomaorg/anoma-app-sdk/primitives';
import { hashTypedData, parseUnits, recoverAddress, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  ANOMA_BSC_GENERIC_CALL_VK,
  ANOMA_BSC_TRANSFER_LOGIC_VK,
  AnomaPayServiceError,
  BSC_ANOMA_ERC20_FORWARDER,
  BSC_ANOMA_GENERIC_FORWARDER,
  BSC_ANOMA_PROTOCOL_ADAPTER,
  BSC_CHAIN_ID,
  BSC_USDC_ADDRESS,
  BSC_USDT_ADDRESS,
  LIVE_PROOF,
  PaymentUnknownError,
  checkSettlement,
  createDemoBackend,
  createHttpBackend,
  createHttpIndexer,
  createPersonaIdentity,
  fetchSpendableNotes,
  initAnomaArmNode,
  mintShieldedBscNote,
  prepareDeposit,
  preparePayment,
  readSettlement,
  submitPayment,
  verifyActionPayload,
  type LiveProof,
  type PersonaIdentity,
  type RawReceipt,
} from '../dist/node.js';

const usd = (s: string) => parseUnits(s, 18);
const LIVE_HASH = `0x${'ab'.repeat(32)}` as Hex;
const WALLET = '0x999900000000000000000000000000000000d301';

let sender: PersonaIdentity;
let alice: PersonaIdentity;
let bob: PersonaIdentity;
const feeAccount = () => extractUserPublicKeys(service.feeKeyring);

/**
 * Stand-in for AnomaPay's proving service and indexer. It is strict on purpose: it rebuilds
 * every resource from the wire format and rejects what the real prover would reject.
 */
const service = {
  url: '',
  server: null as http.Server | null,
  feeKeyring: null as unknown as ReturnType<typeof createUserKeyring>,
  requests: [] as Array<{ method: string; path: string; headers: http.IncomingHttpHeaders; body: any }>,
  configPatch: {} as Record<string, unknown>,
  fee: { baseFee: usd('0.02').toString(), percentageFee: usd('0.01').toString() },
  statuses: [] as unknown[],
  submitReply: null as null | { code: number; body: unknown } | 'hang-up',
  notes: [] as unknown[],
  spent: [] as string[],

  configuration() {
    const f = feeAccount();
    const plain = (b: Uint8Array<ArrayBuffer>) => toHex(b).slice(2);
    return {
      configurations: [
        { chain: 'base', chainId: 8453 },
        {
          chain: 'bsc',
          chainId: 56,
          enabled: true,
          testnet: false,
          protocolAdapterAddress: BSC_ANOMA_PROTOCOL_ADAPTER.toLowerCase(),
          transferLogicVerifyingKey: ANOMA_BSC_TRANSFER_LOGIC_VK,
          forwarderAddress: BSC_ANOMA_ERC20_FORWARDER,
          percentageFee: 0.1,
          baseFee: 0.02,
          resourceFee: 0,
          feeDiscoveryPk: plain(f.discoveryPublicKey),
          feeEncryptionPk: plain(f.encryptionPublicKey),
          feeAuthorityPk: plain(f.authorityPublicKey),
          feeNullifierKeyCommitment: plain(f.nullifierKeyCommitment),
          genericCallForwarderAddress: BSC_ANOMA_GENERIC_FORWARDER,
          genericCallLogicVerifyingKey: ANOMA_BSC_GENERIC_CALL_VK,
          tokens: [
            { address: BSC_USDC_ADDRESS, decimals: 18, name: 'USD Coin', symbol: 'USDC', feeEnabled: true, apy: null },
            { address: BSC_USDT_ADDRESS, decimals: 18, name: 'Tether USD', symbol: 'USDT', feeEnabled: true },
          ],
          ...this.configPatch,
        },
      ],
    };
  },
};

/** What the service does with a body: back to SDK form, then the same checks the circuit makes. */
function rebuild(body: any): Parameters {
  const camel = (r: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(r).map(([k, v]) => {
        assert.doesNotMatch(k, /[A-Z]/, `resource field ${k} is not snake_case`);
        const key = k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
        return [key, key === 'quantity' ? BigInt(v as string) : v];
      })
    );
  return {
    resources: body.resources.map((e: any) =>
      e.consumed
        ? { consumed: { ...e.consumed, resource: camel(e.consumed.resource) } }
        : { created: { ...e.created, resource: camel(e.created.resource) } }
    ),
  } as Parameters;
}

before(async () => {
  await initAnomaArmNode();
  service.feeKeyring = createUserKeyring();
  const who = (id: string) => createPersonaIdentity({ id, label: id, role: 'auditor', randomize: true });
  [sender, alice, bob] = [who('sender'), who('alice'), who('bob')];

  service.server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString();
    const body = text ? JSON.parse(text) : undefined;
    const path = (req.url ?? '').replace('/api/v1', '');
    service.requests.push({ method: req.method ?? '', path, headers: req.headers, body });
    const reply = (code: number, value: unknown) =>
      res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(value));

    // A body the service cannot read is refused, as the real one would.
    let parameters: Parameters | null = null;
    try {
      if (path.startsWith('/transactions/bsc')) parameters = rebuild(body.transaction ?? body);
    } catch (err) {
      return reply(422, { error: err instanceof Error ? err.message : 'unreadable' });
    }

    if (path === '/configuration/all') return reply(200, service.configuration());
    if (path === '/transactions/bsc/estimate-fee') {
      return reply(200, { ...service.fee, token: { name: 'x', symbol: 'x', decimals: 18 } });
    }
    if (path === '/transactions/bsc') {
      if (service.submitReply === 'hang-up') return req.socket.destroy();
      if (service.submitReply) return reply(service.submitReply.code, service.submitReply.body);
      assert.ok(parameters);
      const deposit = getConsumedResources(parameters).some((c) => c.witnessData.TokenTransferEphemeralWrap);
      if (!deposit) {
        const check = verifyActionPayload({
          parameters,
          expectedAuthorityPublicKey: sender.publicKeys.authorityPublicKey,
        });
        if (!check.valid) return reply(422, { error: check.errors.join('; ') });
      }
      return reply(200, { requestId: '11111111-2222-4333-8444-555555555555' });
    }
    if (path.startsWith('/transactions/')) {
      const next = service.statuses.length > 1 ? service.statuses.shift() : service.statuses[0];
      if (next === 'error-500') return reply(500, { error: 'temporary' });
      return reply(200, { requestId: path.split('/')[2], ...(next as object) });
    }
    if (path === '/tags') return reply(200, { resources: service.notes });
    if (path === '/add_key') return reply(200, { status: 'ok' });
    if (path === '/nullifying-transactions') {
      const nullifiers = service.spent
        .filter((s) => body.nullifiers.includes(s))
        .map((tag) => ({ tag: `0x${tag.toUpperCase()}`, timestamp: 1, transaction_hash: LIVE_HASH }));
      return reply(200, [{ chain_id: 56, contract_address: BSC_ANOMA_PROTOCOL_ADAPTER, nullifiers }]);
    }
    return reply(404, { error: 'unknown path' });
  });
  await new Promise<void>((resolve) => service.server?.listen(0, '127.0.0.1', resolve));
  service.url = `http://127.0.0.1:${(service.server.address() as AddressInfo).port}/api/v1/`;
});

after(() => new Promise((resolve) => service.server?.close(resolve)));

beforeEach(() => {
  service.requests.length = 0;
  service.configPatch = {};
  service.fee = { baseFee: usd('0.02').toString(), percentageFee: usd('0.01').toString() };
  service.statuses = [
    { status: 'pending' },
    { status: 'proofGeneration', transactionHash: null },
    { status: 'completed', transactionHash: LIVE_HASH, error: null },
  ];
  service.submitReply = null;
  service.notes = [];
  service.spent = [];
});

const live = () => createHttpBackend({ baseUrl: service.url });
const note = (amount: string, owner = sender) =>
  mintShieldedBscNote({ owner, deployerEoa: WALLET, symbol: 'USDC', amountHuman: amount }).mintedNote;
const pay = (backend = live(), notes = [note('4')]) =>
  preparePayment({
    backend,
    keyring: sender.keyring,
    notes,
    symbol: 'USDC',
    recipients: [
      { payAddress: alice.payAddress, amountRaw: usd('1.5') },
      { payAddress: bob.payAddress, amountRaw: usd('0.5') },
    ],
  });
const submissions = () => service.requests.filter((r) => r.path === '/transactions/bsc');

describe('Sending a private payment through the live client (mock service)', () => {
  it('prices, signs, sends once and returns the on-chain hash', async () => {
    const backend = live();
    const payment = await pay(backend);
    assert.equal(payment.mode, 'live');
    assert.equal(payment.amountRaw, usd('2'));
    assert.equal(payment.feeRaw, usd('0.02'), 'the larger of the two fee parts applies');
    assert.equal(payment.totalRaw, usd('2.02'));
    assert.equal(payment.changeRaw, usd('1.98'));
    assert.equal(getCreatedResources(payment.parameters).length, 4); // two people, fee, change

    const seen: string[] = [];
    const outcome = await submitPayment({
      backend,
      payment,
      confirmedTotalRaw: payment.totalRaw,
      pollMs: 1,
      onStatus: (s) => seen.push(s),
    });
    assert.deepEqual(outcome, { mode: 'live', requestId: '11111111-2222-4333-8444-555555555555', transactionHash: LIVE_HASH });
    assert.deepEqual(seen, ['pending', 'proofGeneration', 'completed']);
    assert.equal(submissions().length, 1);

    // What crossed the wire is the payment that was checked, in the service's own spelling.
    const sent = submissions()[0].body;
    assert.deepEqual(rebuild(sent), payment.parameters);
    assert.ok('nk_commitment' in sent.resources[0].consumed.resource);
    assert.equal(typeof sent.resources[0].consumed.resource.quantity, 'string');
  });

  it('never sends without the exact confirmed total, above the limit, or twice', async () => {
    const backend = live();
    const payment = await pay(backend);
    await assert.rejects(submitPayment({ backend, payment, confirmedTotalRaw: usd('2') }), /does not match/);
    await assert.rejects(
      submitPayment({ backend, payment, confirmedTotalRaw: payment.totalRaw, liveLimitRaw: usd('1') }),
      /safety limit/
    );
    await assert.rejects(
      submitPayment({ backend: createDemoBackend(), payment, confirmedTotalRaw: payment.totalRaw }),
      /prepared for live mode/
    );
    assert.equal(submissions().length, 0);

    await submitPayment({ backend, payment, confirmedTotalRaw: payment.totalRaw, pollMs: 1 });
    await assert.rejects(submitPayment({ backend, payment, confirmedTotalRaw: payment.totalRaw }), /already handed over/);
    assert.equal(submissions().length, 1);
  });

  it('refuses a service that names other contracts than the checked ones', async () => {
    service.configPatch = { forwarderAddress: '0x3434F865e2e56c5Fb889CC935Dd4d0c087C4F916' }; // Anoma's staging forwarder
    await assert.rejects(pay(), /different token forwarder/);
    service.configPatch = { enabled: false };
    await assert.rejects(pay(), /switched BNB Smart Chain off/);
    service.configPatch = { transferLogicVerifyingKey: 'zz' };
    await assert.rejects(pay(), AnomaPayServiceError);
  });

  it('keeps "refused", "failed" and "unknown" apart', async () => {
    const send = async (options = {}) => {
      const backend = live();
      const payment = await pay(backend);
      return submitPayment({ backend, payment, confirmedTotalRaw: payment.totalRaw, pollMs: 1, ...options });
    };
    service.submitReply = { code: 400, body: { error: 'bad nonce' } };
    await assert.rejects(send(), (e: unknown) => e instanceof AnomaPayServiceError && /400: bad nonce/.test(e.message));

    service.submitReply = { code: 451, body: { error: 'x' } };
    await assert.rejects(send(), /not offered in this location/);

    service.submitReply = 'hang-up';
    await assert.rejects(send(), (e: unknown) => e instanceof PaymentUnknownError && e.requestId === null);

    service.submitReply = null;
    service.statuses = [{ status: 'failed', error: 'proof rejected' }];
    await assert.rejects(send(), /proof rejected/);

    service.statuses = [{ status: 'proofGeneration' }];
    await assert.rejects(
      send({ timeoutMs: 30 }),
      (e: unknown) => e instanceof PaymentUnknownError && e.requestId !== null && /do not send it again/.test(e.message)
    );

    // A dropped status reply, or "completed" before the hash is ready, only means: ask again.
    service.statuses = ['error-500', { status: 'completed', transactionHash: null }, { status: 'completed', transactionHash: LIVE_HASH }];
    assert.equal((await send()).transactionHash, LIVE_HASH);
  });

  it('rejects bad input and unencrypted service addresses', async () => {
    assert.throws(() => createHttpBackend({ baseUrl: 'http://pay.example' }), /https/);
    const one = (payAddress: string, amountRaw: bigint) =>
      preparePayment({ backend: live(), keyring: sender.keyring, notes: [note('1')], symbol: 'USDC', recipients: [{ payAddress, amountRaw }] });
    await assert.rejects(one('not-an-address', 1n), /not valid/);
    await assert.rejects(one(alice.payAddress, 0n), /above zero/);
    await assert.rejects(one(alice.payAddress, usd('1')), /[Ii]nsufficient|resources/); // enough for the amount, not for the fee
  });
});

describe('Demo mode', () => {
  it('runs the same path, touches no network, and never claims a transaction', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (() => assert.fail('demo mode must not use the network')) as typeof fetch;
    try {
      const backend = createDemoBackend();
      assert.match(backend.label, /^Demo: nothing is sent/);
      const payment = await pay(backend, [note('3000')]);
      assert.equal(payment.mode, 'demo');
      const outcome = await submitPayment({ backend, payment, confirmedTotalRaw: payment.totalRaw, pollMs: 1 });
      assert.equal(outcome.mode, 'demo');
      assert.equal(outcome.transactionHash, null);
      assert.match(outcome.requestId, /^demo-/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('Finding the private balance through the indexer (mock service)', () => {
  /** Encrypts a note the way it is stored on the chain: bincode(resource, forwarder, token). */
  function onChainBlob(n: ReturnType<typeof note>, owner: PersonaIdentity, forwarder: Hex = BSC_ANOMA_ERC20_FORWARDER): string {
    const quantity = new Uint8Array(16);
    let q = n.quantity;
    for (let i = 0; i < 16; i++, q >>= 8n) quantity[i] = Number(q & 0xffn);
    const vec = (h: Hex) => [20, 0, 0, 0, 0, 0, 0, 0, ...fromHex(h.toLowerCase() as Hex)];
    const plain = new Uint8Array([
      ...fromBase64(n.logicRef),
      ...fromBase64(n.labelRef),
      ...quantity,
      ...fromBase64(n.valueRef),
      n.isEphemeral ? 1 : 0,
      ...fromBase64(n.nonce),
      ...fromBase64(n.nkCommitment),
      ...fromBase64(n.randSeed),
      ...vec(forwarder),
      ...vec(n.erc20TokenAddress),
    ]);
    const oneTime = new SecretKey(createUserKeyring().encryptionKeyPair.privateKey);
    const sealed = Ciphertext.encrypt(plain, new PublicKey(owner.publicKeys.encryptionPublicKey), oneTime);
    return toHex(new Uint8Array(sealed.inner())).slice(2).toUpperCase();
  }

  it('opens own notes, drops spent, foreign and other-chain ones, and can spend the result', async () => {
    const mine = note('3');
    const used = note('7');
    const entry = (blob: string) => ({ resource_payload: { blob, id: '1' }, transaction_hash: 'AA', transaction_timestamp: 1 });
    service.notes = [
      {
        chain: BSC_CHAIN_ID,
        contract: 'x',
        resources: [
          entry(onChainBlob(mine, sender)),
          entry(onChainBlob(used, sender)),
          entry(onChainBlob(note('9', bob), bob)), // sealed for someone else
          entry(onChainBlob(note('5'), sender, '0x1111111111111111111111111111111111111111')), // unknown forwarder
        ],
      },
      { chain: 1, contract: 'x', resources: [entry(onChainBlob(note('11'), sender))] },
    ];
    const { NullifierKey } = await import('@anomaorg/anoma-app-sdk');
    service.spent = [Resource.decode(used).nullifier(new NullifierKey(sender.keyring.nullifierKeyPair.nk)).toHex().toLowerCase()];

    const indexer = createHttpIndexer({ baseUrl: service.url });
    await indexer.registerAccount(sender.keyring);
    const notes = await fetchSpendableNotes(indexer, sender.keyring);
    assert.deepEqual(notes.map((n) => n.quantity), [usd('3')]);
    assert.equal(notes[0].erc20TokenAddress, BSC_USDC_ADDRESS.toLowerCase());

    const backend = live();
    const payment = await pay(backend, notes);
    const outcome = await submitPayment({ backend, payment, confirmedTotalRaw: payment.totalRaw, pollMs: 1 });
    assert.equal(outcome.transactionHash, LIVE_HASH);

    // The spending keys never leave: only the discovery key goes to the indexer.
    const indexerTraffic = JSON.stringify(service.requests.filter((r) => /add_key|tags|nullifying/.test(r.path)));
    assert.ok(indexerTraffic.includes(toHex(sender.keyring.discoveryKeyPair.privateKey)));
    const allTraffic = JSON.stringify(service.requests);
    for (const secret of [sender.keyring.authorityKeyPair.privateKey, sender.keyring.encryptionKeyPair.privateKey]) {
      assert.equal(allTraffic.includes(toHex(secret).slice(2)), false);
    }
  });
});

describe('Depositing into the private pool', () => {
  it('asks the wallet for a Permit2 signature bound to this one deposit, and checks who signed', async () => {
    const wallet = privateKeyToAccount(generatePrivateKey()); // throwaway key made for this test run
    const backend = live();
    const deposit = await prepareDeposit({
      backend,
      keyring: sender.keyring,
      wallet: wallet.address,
      symbol: 'USDT',
      amountRaw: usd('3'),
    });
    const { typedData } = deposit;
    assert.equal(typedData.message.spender, BSC_ANOMA_ERC20_FORWARDER.toLowerCase());
    assert.equal(typedData.message.permitted.amount, usd('3'));
    assert.equal(typedData.domain.chainId, 56);

    const signature = await wallet.signTypedData(typedData);
    assert.equal(await recoverAddress({ hash: hashTypedData(typedData), signature }), wallet.address);
    const parameters = await deposit.finish(signature);
    const wrap = getConsumedResources(parameters)[0].witnessData.TokenTransferEphemeralWrap;
    assert.equal(toHex(fromBase64(wrap!.permit2Data.signature)), signature);
    assert.equal(BigInt(toHex(fromBase64(wrap!.permit2Data.nonce))), typedData.message.nonce);
    // The signature covers exactly these resources: same action tree root as the payload.
    const root = verifyActionPayload({ parameters }).actionTreeRootHex;
    assert.equal(typedData.message.witness.actionTreeRoot, root);
    assert.ok((await backend.submit(parameters)).requestId);

    const stranger = privateKeyToAccount(generatePrivateKey());
    await assert.rejects(deposit.finish(await stranger.signTypedData(typedData)), /different wallet/);
  });
});

describe('Reading a transaction hash back from BNB Smart Chain', () => {
  const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/settlements.json', import.meta.url), 'utf8')) as Record<
    'private' | 'deposit',
    { hash: Hex; receipt: RawReceipt }
  >;
  const copy = (r: RawReceipt): RawReceipt => JSON.parse(JSON.stringify(r)) as RawReceipt;

  it('recognises a real private payment and links to both explorers', () => {
    const s = readSettlement(fixtures.private.hash, fixtures.private.receipt);
    assert.equal(s.kind, 'private');
    assert.deepEqual([s.consumed, s.created, s.codes.length], [1, 3, 4]);
    assert.equal(s.bscScanUrl, `https://bscscan.com/tx/${fixtures.private.hash}`);
    assert.equal(s.anomaExplorerUrl, `https://explorer.anoma.net/transactions/56_${fixtures.private.hash}_432`);
  });

  it('does not accept deposits, withdrawals, failures or other contracts as a private payment', () => {
    const { hash, receipt } = fixtures.deposit;
    assert.equal(readSettlement(hash, receipt).kind, 'deposit');

    const withdrawal = copy(receipt);
    for (const log of withdrawal.logs) {
      if (log.topics.length === 3) log.topics = [log.topics[0], log.topics[2], log.topics[1]] as typeof log.topics;
    }
    assert.equal(readSettlement(hash, withdrawal).kind, 'withdrawal');

    assert.equal(readSettlement(hash, { ...fixtures.private.receipt, status: '0x0' }).kind, 'failed');
    assert.equal(readSettlement(hash, null).kind, 'not-found');

    // The same events from a copycat contract prove nothing.
    const copycat = copy(fixtures.private.receipt);
    for (const log of copycat.logs) log.address = '0x2222222222222222222222222222222222222222';
    assert.equal(readSettlement(hash, copycat).kind, 'not-anomapay');

    // A private payment with a public token transfer in the same transaction is not private any more.
    const mixed = copy(fixtures.private.receipt);
    mixed.logs.push(copy(receipt).logs.find((log) => log.topics.length === 3)!);
    mixed.logs.at(-1)!.topics[2] = `0x${'0'.repeat(24)}${'22'.repeat(20)}`;
    assert.equal(readSettlement(hash, mixed).kind, 'other');
  });

  it('moves on to the next node, and says "could not check" when none answers', async () => {
    const calls: string[] = [];
    const node = (async (url: string, init: RequestInit) => {
      calls.push(url);
      if (url.includes('old')) return Response.json({ error: { message: 'Archive requests require a personal token' } }, { status: 403 });
      const { method } = JSON.parse(String(init.body)) as { method: string };
      return Response.json({ result: method === 'eth_getTransactionReceipt' ? fixtures.private.receipt : { timestamp: '0x6a80d280' } });
    }) as typeof fetch;
    const s = await checkSettlement(fixtures.private.hash, { rpcUrls: ['https://old.test', 'https://good.test'], fetch: node });
    assert.equal(s.kind, 'private');
    assert.match(s.timeIso ?? '', /^20\d\d-/);
    assert.equal(calls[0], 'https://old.test');
    await assert.rejects(checkSettlement(fixtures.private.hash, { rpcUrls: ['https://old.test'], fetch: node }), /No BNB Smart Chain node answered/);
    await assert.rejects(checkSettlement('0x1234'), /64 letters/);
  });
});

describe('Slot for the owner’s live payment', () => {
  it('is empty, or holds a full record whose links match its hash', () => {
    if (LIVE_PROOF === null) return;
    const proof = LIVE_PROOF as LiveProof;
    assert.match(proof.transactionHash, /^0x[0-9a-fA-F]{64}$/);
    assert.equal(proof.bscScanUrl, `https://bscscan.com/tx/${proof.transactionHash}`);
    assert.ok(proof.blockNumber > 0 && proof.consumed > 0 && proof.created > 0);
    // The receipts used as test data belong to other people and must never fill the slot.
    const others = JSON.parse(fs.readFileSync(new URL('./fixtures/settlements.json', import.meta.url), 'utf8'));
    assert.notEqual(proof.transactionHash.toLowerCase(), others.private.hash);
  });

  it('keeps the markers the recording script needs', () => {
    const source = fs.readFileSync(new URL('../src/liveProof.ts', import.meta.url), 'utf8');
    assert.match(source, /\/\* live-proof:start \*\/\nexport const LIVE_PROOF: LiveProof \| null = [\s\S]*?;\n\/\* live-proof:end \*\//);
  });
});
