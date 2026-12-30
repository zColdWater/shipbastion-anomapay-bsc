/**
 * "Pay from your wallet", run against the real code of Permit2, AnomaPay's token contract, USDC
 * and USDT in a local copy of BNB Chain. See test/helpers/fork.mjs for what the copy leaves out.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { ActionTree, Digest } from '@anomaorg/anoma-app-sdk';
import { toHex } from '@anomaorg/anoma-app-sdk/primitives';
import { decodeFunctionData, erc20Abi, parseUnits, type Hex } from 'viem';
import {
  ANOMA_PERMIT2_ADDRESS,
  BSC_ANOMA_ERC20_FORWARDER,
  BSC_TOKENS,
  PaymentUnknownError,
  WalletStopError,
  checkPaymentCode,
  connectWallet,
  createDemoBackend,
  createHttpBackend,
  createPersonaIdentity,
  initAnomaArmNode,
  matchToChain,
  payFromWallet,
  preparePayment,
  prepareWalletPayment,
  readSettlement,
  type PaymentClaim,
  type PersonaIdentity,
  type PreparedWalletPayment,
  type RawReceipt,
  type SupportedSymbol,
  type WalletTie,
} from '../dist/node.js';
import { SERVICE_CONFIGURATION, forwarderInput, openFork } from './helpers/fork.mjs';

const usd = (s: string) => parseUnits(s, 18);
const INVOICE = 'INV-0042';
const isHandOver = (request: string) => request === 'POST /transactions/bsc';

let fork: Awaited<ReturnType<typeof openFork>>;
let freelancer: PersonaIdentity;
let stranger: PersonaIdentity;

before(async () => {
  await initAnomaArmNode();
  fork = await openFork();
  freelancer = createPersonaIdentity({ id: 'f', label: 'Freelancer', role: 'researcher', randomize: true });
  stranger = createPersonaIdentity({ id: 's', label: 'Stranger', role: 'researcher', randomize: true });
});
after(() => fork.save());

type Rules = Parameters<typeof fork.service>[0];
const live = (rules?: Rules) => {
  const service = fork.service(rules);
  return { service, backend: createHttpBackend({ baseUrl: 'https://service.test', fetch: service.fetch as typeof fetch }) };
};

interface Setup {
  symbol?: SupportedSymbol;
  amount?: string;
  funds?: string;
  wallet?: Parameters<typeof fork.wallet>[0];
  service?: Rules;
}
async function setUp({ symbol = 'USDC', amount = '3.25', funds = '10', wallet: rules, service: serviceRules }: Setup = {}) {
  const provider = fork.wallet(rules);
  await fork.fund(BSC_TOKENS[symbol].address, provider.address, usd(funds));
  const { service, backend } = live(serviceRules);
  const wallet = await connectWallet(provider);
  const payment = await prepareWalletPayment({
    backend,
    payAddress: freelancer.payAddress,
    wallet,
    symbol,
    amountRaw: usd(amount),
    boundTo: INVOICE,
  });
  const pay = () => payFromWallet({ provider, backend, payment, confirmedTotalRaw: usd(amount), pollMs: 1 });
  return { provider, service, backend, payment, pay, token: BSC_TOKENS[symbol].address };
}

const claimOf = (p: PreparedWalletPayment): PaymentClaim & { boundTo: string; tie: WalletTie } => ({
  symbol: p.symbol,
  amountRaw: p.amountRaw,
  payAddress: p.payAddress,
  ...p.proof,
  boundTo: INVOICE,
});
const onChain = (hash: string) => readSettlement(hash as Hex, (fork.receipts.get(hash) ?? null) as RawReceipt | null);

describe('Pay from a wallet, on a local copy of BNB Chain', () => {
  for (const symbol of ['USDC', 'USDT'] as const) {
    it(`moves exactly the invoice amount of ${symbol} and gives the freelancer money they can spend`, async () => {
      const { provider, payment, pay, token, service } = await setUp({ symbol });
      const pool = await fork.balance(token, BSC_ANOMA_ERC20_FORWARDER);
      const outcome = await pay();

      assert.equal(outcome.mode, 'live');
      assert.equal(await fork.balance(token, provider.address), usd('6.75'));
      assert.equal((await fork.balance(token, BSC_ANOMA_ERC20_FORWARDER)) - pool, usd('3.25'));
      assert.equal(await fork.read(token, 'allowance', [provider.address, ANOMA_PERMIT2_ADDRESS]), 0n, 'no approval is left over');
      assert.deepEqual(
        provider.asked.filter((m: string) => /send|sign/i.test(m)),
        ['eth_sendTransaction', 'eth_signTypedData_v4'],
        'one approval and one signature'
      );
      assert.equal(service.seen.filter(isHandOver).length, 1, 'handed over once');

      // The new private note belongs to the freelancer: they can pay someone else with it.
      const { opening } = payment.proof;
      const note = { ...opening, quantity: usd('3.25'), isEphemeral: false, chainId: 56, network: 'bsc' as const, erc20TokenAddress: token, forwarder: BSC_ANOMA_ERC20_FORWARDER };
      const next = (owner: PersonaIdentity) =>
        preparePayment({
          backend: createDemoBackend({ feeHuman: '0.05' }),
          keyring: owner.keyring,
          notes: [note],
          symbol,
          recipients: [{ payAddress: stranger.payAddress, amountRaw: usd('1') }],
        });
      assert.equal((await next(freelancer)).check.valid, true);
    });
  }

  it('asks the wallet for exactly this amount, for Permit2, and nothing else', async () => {
    const { payment } = await setUp();
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: payment.approval.data });
    assert.deepEqual([payment.approval.to, functionName, args], [BSC_TOKENS.USDC.address, 'approve', [ANOMA_PERMIT2_ADDRESS, usd('3.25')]]);
    const { domain, message } = payment.typedData;
    assert.deepEqual(domain, { name: 'Permit2', chainId: 56, verifyingContract: ANOMA_PERMIT2_ADDRESS });
    assert.deepEqual(message.permitted, { token: BSC_TOKENS.USDC.address, amount: usd('3.25') });
    assert.equal(message.spender.toLowerCase(), BSC_ANOMA_ERC20_FORWARDER.toLowerCase());
    assert.ok(Number(message.deadline) - Date.now() / 1000 <= 1_800, 'worthless after half an hour');
  });

  it('computes the same payment root as a real deposit on BNB Chain', () => {
    const { deposit } = JSON.parse(fs.readFileSync(new URL('./fixtures/settlements.json', import.meta.url), 'utf8'));
    const { codes } = readSettlement(deposit.hash, deposit.receipt);
    const root = toHex(new Uint8Array(new ActionTree(codes.map((c) => Digest.fromHex(c))).root().toBytes()));
    assert.ok(deposit.receipt.logs.some((l: { data: string }) => l.data.includes(root.slice(2))), 'the recorded wallet signature covered this root');
  });

  it('cannot be replayed, raised, pointed elsewhere, used late or used by anyone but AnomaPay', async () => {
    const { provider, payment, token } = await setUp();
    await fork.send({ from: provider.address, ...payment.approval });
    await fork.send({ from: provider.address, to: token, data: payment.approval.data });
    const signature = (await provider.request({ method: 'eth_signTypedData_v4', params: [provider.address, JSON.stringify(payment.typedData, (_, v) => (typeof v === 'bigint' ? v.toString() : v))] })) as Hex;
    const { message } = payment.typedData;
    const good = { token, amount: usd('3.25'), nonce: message.nonce, deadline: message.deadline, owner: provider.address, root: message.witness.actionTreeRoot, signature };
    const other = await setUp();
    const refused = async (change: object, from?: string) => assert.equal((await fork.forward(forwarderInput({ ...good, ...change }), from)).ok, false, JSON.stringify(Object.keys(change)));

    await refused({ amount: usd('3.26') });
    await refused({ amount: usd('3.24') });
    await refused({ root: other.payment.typedData.message.witness.actionTreeRoot });
    await refused({ owner: other.provider.address });
    await refused({ token: BSC_TOKENS.USDT.address });
    await refused({ deadline: message.deadline + 1n });
    await refused({}, provider.address);
    const clock = fork.now;
    fork.now = () => Number(message.deadline) + 1;
    await refused({});
    fork.now = clock;
    assert.equal(await fork.balance(token, provider.address), usd('10'), 'nothing moved so far');
    assert.equal((await fork.forward(forwarderInput(good))).ok, true, 'the untouched payment goes through');
    await refused({});
    assert.equal(await fork.balance(token, provider.address), usd('6.75'));
  });
});

describe('What stops a wallet payment before any money moves', () => {
  const stops = async (setup: Setup, problem: string | RegExp) => {
    const { provider, service, pay, token } = await setUp(setup);
    await assert.rejects(pay(), (e) => e instanceof WalletStopError && (typeof problem === 'string' ? e.problem === problem : problem.test(e.message)));
    assert.equal(service.seen.some(isHandOver), false, 'nothing was handed over');
    assert.equal(await fork.balance(token, provider.address), usd(setup.funds ?? '10'));
  };

  it('the person says no, to the approval or to the signature', async () => {
    await stops({ wallet: { refuse: 'eth_sendTransaction' } }, 'refused');
    await stops({ wallet: { refuse: 'eth_signTypedData_v4' } }, 'refused');
    await assert.rejects(connectWallet(fork.wallet({ refuse: 'eth_requestAccounts' })), { problem: 'refused' });
  });
  it('the wallet holds too little', () => stops({ funds: '3.24' }, 'balance'));
  it('the approval was changed to less, or failed', async () => {
    const less = async (params: Array<{ from: string; to: string; data: string }>) =>
      (await fork.send({ ...params[0], data: params[0].data.slice(0, -64) + '1'.padStart(64, '0') })).hash;
    await stops({ wallet: { answer: { eth_sendTransaction: less } } }, /smaller amount/);
    await stops({ wallet: { answer: { eth_sendTransaction: async () => fork.keep(false, []) } } }, /failed on BNB Chain/);
  });
  it('another key signed', async () => {
    const wrong = fork.wallet();
    await stops({ wallet: { answer: { eth_signTypedData_v4: (params: unknown[]) => wrong.request({ method: 'eth_signTypedData_v4', params }) } } }, /different wallet/);
  });
  it('the wallet stays on another network', async () => {
    await assert.rejects(connectWallet(fork.wallet({ chainId: '0x1', answer: { wallet_switchEthereumChain: async () => null } })), { problem: 'network' });
    assert.equal((await connectWallet(fork.wallet({ chainId: '0x1' }))).length, 42, 'and it asks the wallet to switch');
  });
  it('the amount is above 5, the address is damaged, or another total was on the screen', async () => {
    const { payment, provider, backend } = await setUp();
    const ask = { backend, wallet: provider.address, symbol: 'USDC' as const, payAddress: freelancer.payAddress };
    await assert.rejects(prepareWalletPayment({ ...ask, amountRaw: usd('5.01') }), /above the safety limit/);
    assert.equal((await prepareWalletPayment({ ...ask, amountRaw: usd('5') })).amountRaw, usd('5'));
    const { payAddress } = freelancer;
    const damaged = payAddress.slice(0, 50) + (payAddress[50] === 'x' ? 'y' : 'x') + payAddress.slice(51);
    await assert.rejects(prepareWalletPayment({ ...ask, amountRaw: usd('1'), payAddress: damaged }), /not a complete AnomaPay address/);
    await assert.rejects(payFromWallet({ provider, backend, payment, confirmedTotalRaw: usd('3') }), /does not match/);
  });
  it('the service refuses the region, is switched off, names another contract or asks a fee', async () => {
    const ask = { payAddress: freelancer.payAddress, wallet: fork.wallet().address, symbol: 'USDC' as const, amountRaw: usd('1') };
    await assert.rejects(prepareWalletPayment({ ...ask, backend: live({ status: 451 }).backend }), { status: 451 });
    const [bsc] = SERVICE_CONFIGURATION.configurations;
    const changed = (change: object) => live({ configuration: { configurations: [{ ...bsc, ...change }] } }).backend;
    await assert.rejects(prepareWalletPayment({ ...ask, backend: changed({ enabled: false }) }), /switched BNB Smart Chain off/);
    await assert.rejects(prepareWalletPayment({ ...ask, backend: changed({ forwarderAddress: BSC_TOKENS.USDC.address }) }), /different token forwarder/);
    await assert.rejects(prepareWalletPayment({ ...ask, backend: live({ fee: { baseFee: '50000000000000000', percentageFee: '0' } }).backend }), /asks a fee/);
  });
});

describe('When the answer after the hand-over is lost', () => {
  it('says it does not know, and the money can still arrive only once', async () => {
    const { provider, pay, token, service } = await setUp({ service: { loseReply: true } });
    await assert.rejects(pay(), (e) => e instanceof PaymentUnknownError && e.requestId === null);
    assert.equal(service.seen.filter(isHandOver).length, 1, 'never sent twice');
    assert.equal(await fork.balance(token, provider.address), usd('6.75'));
  });
});

describe("AnomaPay's real configuration", () => {
  it('is accepted by the live client, also without the two fee fields it no longer sends', async () => {
    const chain = await live().backend.configuration();
    assert.deepEqual([chain.chainId, chain.baseFee, chain.resourceFee, chain.percentageFee], [56, 0, 0, 0]);
  });
});

describe('Receipt of a wallet payment', () => {
  it('says paid only for this amount, account, invoice and transaction', async () => {
    const { payment, pay } = await setUp();
    const { transactionHash: hash } = await pay();
    const second = await setUp({ amount: '3.25' });
    const { transactionHash: otherHash } = await second.pay();
    const claim = claimOf(payment);
    const record = onChain(hash!);

    assert.equal(record.kind, 'deposit');
    assert.deepEqual([record.consumed, record.created], [1, 1]);
    assert.equal(matchToChain(claim, record), 'paid');

    const { payAddress } = stranger;
    assert.equal(matchToChain({ ...claim, amountRaw: usd('3.26') }, record), 'changed');
    assert.equal(matchToChain({ ...claim, symbol: 'USDT' }, record), 'changed');
    assert.equal(matchToChain({ ...claim, payAddress }, record), 'changed');
    assert.equal(matchToChain({ ...claim, code: second.payment.proof.code }, record), 'changed');
    assert.equal(matchToChain({ ...claim, boundTo: 'INV-0043' }, record), 'other-invoice');
    assert.equal(matchToChain({ ...claim, tie: { ...claim.tie, wallet: second.provider.address } }, record), 'other-invoice');
    assert.equal(matchToChain({ ...claim, tie: { ...claim.tie, key: 'x' } }, record), 'other-invoice');
    assert.equal(matchToChain(claim, onChain(otherHash!)), 'other-transaction', 'same amount and account, another payment');
    assert.equal(matchToChain(claim, onChain(`0x${'ab'.repeat(32)}`)), 'not-found');
    assert.equal(matchToChain(claim, { ...record, kind: 'failed' }), 'failed');

    // Someone else's real private payment is not it either.
    const { private: real } = JSON.parse(fs.readFileSync(new URL('./fixtures/settlements.json', import.meta.url), 'utf8'));
    assert.equal(matchToChain(claim, readSettlement(real.hash, real.receipt)), 'other-transaction');
  });

  it('is not fooled by a note made with a program AnomaPay does not run', async () => {
    const { payment } = await setUp();
    const claim = claimOf(payment);
    assert.equal(checkPaymentCode(claim).codeMatches, true);
    assert.equal(checkPaymentCode({ ...claim, opening: { ...claim.opening, logicRef: claim.opening.labelRef } }).codeMatches, false);
  });
});
