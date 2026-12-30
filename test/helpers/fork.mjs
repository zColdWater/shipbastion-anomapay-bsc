/**
 * A small copy of BNB Chain that lives in this process.
 *
 * It runs the real code of Permit2, AnomaPay's token contract, USDC and USDT, copied from BNB
 * Chain at one block (test/fixtures/fork.json), in EthereumJS. Nothing leaves the computer.
 *
 * What is not here: AnomaPay's proving service and the proof check in its main contract. The
 * stand-in service below reads the payment as the page sends it and calls AnomaPay's token
 * contract in the main contract's name. So these tests show that wallet, approval, signature,
 * amount and account fit the real contracts, not that AnomaPay will accept the proof.
 *
 *   FORK_RPC=https://bsc-dataseed.bnbchain.org  read the current chain instead of the copy
 *   FORK_SAVE=1                                 and store what was read as the new copy
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionTree, NullifierKey, Resource } from '@anomaorg/anoma-app-sdk';
import { fromBase64, toHex } from '@anomaorg/anoma-app-sdk/primitives';
import { Mainnet, createCustomCommon } from '@ethereumjs/common';
import { createEVM } from '@ethereumjs/evm';
import { SimpleStateManager } from '@ethereumjs/statemanager';
import { Account, Address, bytesToHex, hexToBytes, setLengthLeft } from '@ethereumjs/util';
import { concatHex, encodeAbiParameters, encodeEventTopics, encodeFunctionData, keccak256, numberToHex, parseAbi, toHex as hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(HERE, '..', 'fixtures', 'fork.json');
export const SERVICE_CONFIGURATION = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'fixtures', 'service-configuration.json'), 'utf8'));

const ADAPTER = '0x96F77C57a9fD3C3bD9fa249dEd3D81335BFD053b';
const FORWARDER = '0x4902fDf89CaA9F5957892367FE6ef2fa65Daa607';
const LOGIC = '0xbcab4a348e091a47923a602d09d79077ff8a31f227355c9acdf628b6900db9f3';

export const ABI = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function forwardCall(bytes32 logicRef, bytes input) returns (bytes)',
]);
const EVENTS = parseAbi([
  'event TransactionExecuted(bytes32 indexed transactionId)',
  'event ActionExecuted(bytes32 actionTreeRoot, bytes32[] nullifiers, bytes32[] consumedLogicRefs, bytes32[] commitments, bytes32[] createdLogicRefs)',
  'event ForwarderCallExecuted(address indexed untrustedForwarder, bytes input, bytes output)',
]);

/** Answers from the copy of the chain until a test changes something. Empty slots are zero, as on chain. */
class ForkState extends SimpleStateManager {
  copy;
  rpc;
  constructor(copy, rpc) {
    super();
    this.copy = copy;
    this.rpc = rpc;
  }
  async #code(address) {
    const key = address.toString().toLowerCase();
    if (!(key in this.copy.code) && this.rpc) this.copy.code[key] = await this.rpc('eth_getCode', [key, this.copy.at]);
    return this.copy.code[key] ?? '0x';
  }
  async getAccount(address) {
    const own = await super.getAccount(address);
    if (own) return own;
    const code = await this.#code(address);
    return code === '0x' ? undefined : new Account(1n, 0n, undefined, hexToBytes(keccak256(code)));
  }
  async getCode(address) {
    const own = await super.getCode(address);
    return own.length > 0 ? own : hexToBytes(await this.#code(address));
  }
  async getStorage(address, slot) {
    if (this.topStorageStack().has(this.storageKey(address.bytes, setLengthLeft(slot, 32)))) return super.getStorage(address, slot);
    const key = `${address.toString().toLowerCase()} ${bytesToHex(setLengthLeft(slot, 32))}`;
    if (!(key in this.copy.storage) && this.rpc) {
      const [where, at] = key.split(' ');
      this.copy.storage[key] = await this.rpc('eth_getStorageAt', [where, at, this.copy.at]);
    }
    const value = BigInt(this.copy.storage[key] ?? 0);
    return value === 0n ? new Uint8Array() : hexToBytes(numberToHex(value, { size: value > 0xffn ? undefined : 1 }).replace(/^0x(.(..)*)$/, '0x0$1'));
  }
}

export async function openFork() {
  let copy = { block: 0, at: 'latest', code: {}, storage: {} };
  let rpc = null;
  if (process.env.FORK_RPC) {
    rpc = async (method, params) => {
      const r = await fetch(process.env.FORK_RPC, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const { result, error } = await r.json();
      if (error) throw new Error(`${method}: ${error.message}`);
      return result;
    };
    copy.block = Number(await rpc('eth_blockNumber', [])) - 3;
    copy.at = numberToHex(copy.block);
  } else {
    copy = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  }
  const state = new ForkState(copy, rpc);
  const evm = await createEVM({ common: createCustomCommon({ chainId: 56 }, Mainnet, { hardfork: 'cancun' }), stateManager: state });
  return new LocalFork(evm, copy, Boolean(rpc));
}

class LocalFork {
  evm;
  copy;
  live;
  /** Seconds since 1970 on this chain. Tests may move it. */
  now = () => Math.floor(Date.now() / 1000);
  receipts = new Map();
  height;
  constructor(evm, copy, live) {
    this.evm = evm;
    this.copy = copy;
    this.live = live;
    this.height = copy.block;
  }

  async call({ from, to, data }) {
    const zero = new Address(new Uint8Array(20));
    const { execResult } = await this.evm.runCall({
      caller: new Address(hexToBytes(from)),
      origin: new Address(hexToBytes(from)),
      to: new Address(hexToBytes(to)),
      data: hexToBytes(data),
      gasLimit: 3_000_000n,
      skipBalance: true,
      block: { header: { number: BigInt(this.height), timestamp: BigInt(this.now()), coinbase: zero, difficulty: 0n, prevRandao: new Uint8Array(32), gasLimit: 30_000_000n, baseFeePerGas: 0n, getBlobGasPrice: () => 1n } },
    });
    const logs = (execResult.logs ?? []).map(([address, topics, bytes]) => ({ address: hex(address), topics: topics.map((t) => hex(t)), data: hex(bytes) }));
    return { ok: !execResult.exceptionError, output: hex(execResult.returnValue), logs };
  }
  /** Runs a call as its own transaction and keeps its record. */
  async send(tx) {
    const { ok, output, logs } = await this.call(tx);
    return { ok, output, hash: this.keep(ok, logs) };
  }
  keep(ok, logs) {
    this.height++;
    const hash = keccak256(numberToHex(this.height));
    this.receipts.set(hash, {
      status: ok ? '0x1' : '0x0',
      blockNumber: numberToHex(this.height),
      logs: ok ? logs.map((l, i) => ({ ...l, logIndex: numberToHex(i) })) : [],
    });
    return hash;
  }

  async read(token, functionName, args) {
    const { output } = await this.call({ from: ADAPTER, to: token, data: encodeFunctionData({ abi: ABI, functionName, args }) });
    return BigInt(output);
  }
  balance(token, owner) {
    return this.read(token, 'balanceOf', [owner]);
  }
  /** Pretend money: taken from AnomaPay's pool on this copy, never on the real chain. */
  async fund(token, wallet, amount) {
    const { ok } = await this.call({ from: FORWARDER, to: token, data: encodeFunctionData({ abi: ABI, functionName: 'transfer', args: [wallet, amount] }) });
    if (!ok) throw new Error('could not fund the test wallet');
  }

  /** What a public BNB Chain node would say about this copy. */
  async node(method, params) {
    switch (method) {
      case 'eth_chainId': return '0x38';
      case 'eth_blockNumber': return numberToHex(this.height);
      case 'eth_call': return (await this.call({ from: params[0].from ?? ADAPTER, to: params[0].to, data: params[0].data })).output;
      case 'eth_getTransactionReceipt': return this.receipts.get(params[0].toLowerCase()) ?? null;
      case 'eth_getBlockByNumber': return { timestamp: numberToHex(this.now()) };
      default: throw new Error(`the test node does not answer ${method}`);
    }
  }

  /** A browser wallet with a throwaway key. `rules` can make it refuse, be on another network, and so on. */
  wallet(rules = {}) {
    const account = privateKeyToAccount(generatePrivateKey());
    const asked = [];
    let chainId = rules.chainId ?? '0x38';
    return {
      address: account.address,
      asked,
      request: async ({ method, params = [] }) => {
        asked.push(method);
        if (rules.refuse === method) throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
        if (rules.answer?.[method]) return rules.answer[method](params, account);
        switch (method) {
          case 'eth_requestAccounts': return [account.address];
          case 'eth_chainId': return chainId;
          case 'wallet_switchEthereumChain': chainId = params[0].chainId; return null;
          case 'eth_sendTransaction': return (await this.send(params[0])).hash;
          case 'eth_signTypedData_v4': {
            const { domain, types, primaryType, message } = JSON.parse(params[1]);
            const { EIP712Domain: _, ...rest } = types;
            return account.signTypedData({ domain, types: rest, primaryType, message });
          }
          default: return this.node(method, params);
        }
      },
    };
  }

  /** Stands in for AnomaPay's service: same addresses and shapes, no proof. `rules` can make it fail. */
  service(rules = {}) {
    const requests = new Map();
    const seen = [];
    const reply = (body, status = 200) => ({ status, body });
    const handle = async (method, pathname, body) => {
      seen.push(`${method} ${pathname}`);
      if (rules.status) return reply({ error: rules.error ?? 'refused' }, rules.status);
      if (pathname === '/configuration/all') return reply(rules.configuration ?? SERVICE_CONFIGURATION);
      if (pathname === '/transactions/bsc/estimate-fee') return reply(rules.fee ?? { baseFee: '0', percentageFee: '0' });
      if (method === 'POST' && pathname === '/transactions/bsc') {
        if (rules.submitStatus) return reply({ error: 'refused' }, rules.submitStatus);
        const id = `test-${requests.size + 1}`;
        requests.set(id, { polls: 0, ...(await this.settle(body)) });
        if (rules.loseReply) return reply({ error: 'gateway timeout' }, 504);
        return reply({ requestId: id });
      }
      const request = requests.get(pathname.split('/').at(-1));
      if (!request) return reply({ error: 'unknown' }, 404);
      const status = ['validating', 'proofGeneration', 'broadcast'][request.polls++];
      if (status || rules.neverFinish) return reply({ status: status ?? 'broadcast', transactionHash: null, error: null });
      return reply({ status: request.ok ? 'completed' : 'failed', transactionHash: request.ok ? request.hash : null, error: request.ok ? null : 'reverted' });
    };
    return {
      seen,
      handle,
      fetch: async (url, init = {}) => {
        const { status, body } = await handle(init.method ?? 'GET', new URL(url).pathname, init.body ? JSON.parse(init.body) : undefined);
        return Response.json(body, { status });
      },
    };
  }

  /** The step after the proof: AnomaPay's main contract asks its token contract to take the money. */
  async settle({ resources }) {
    const decode = (r) =>
      Resource.decode({
        logicRef: r.logic_ref, labelRef: r.label_ref, valueRef: r.value_ref, quantity: BigInt(r.quantity),
        isEphemeral: r.is_ephemeral, nonce: r.nonce, randSeed: r.rand_seed, nkCommitment: r.nk_commitment,
      });
    const [{ consumed }, { created }] = resources;
    const nullifier = decode(consumed.resource).nullifier(NullifierKey.fromBase64(consumed.nullifierKey));
    const commitment = decode(created.resource).commitment();
    const root = toHex(new Uint8Array(new ActionTree([nullifier, commitment]).root().toBytes()));
    const wrap = consumed.witnessData.TokenTransferEphemeralWrap;
    const input = forwarderInput({
      token: wrap.tokenContractAddress,
      amount: BigInt(consumed.resource.quantity),
      nonce: BigInt(toHex(fromBase64(wrap.permit2Data.nonce))),
      deadline: BigInt(wrap.permit2Data.deadline),
      owner: wrap.senderWalletAddress,
      root,
      signature: toHex(fromBase64(wrap.permit2Data.signature)),
    });
    const { ok, logs } = await this.forward(input);
    const event = (eventName, args, values) => ({
      address: ADAPTER,
      topics: encodeEventTopics({ abi: EVENTS, eventName, args }),
      data: values.length ? encodeAbiParameters(EVENTS.find((e) => e.name === eventName).inputs.filter((i) => !i.indexed), values) : '0x',
    });
    const digest = (d) => `0x${d.toHex()}`;
    const hash = this.keep(ok, [
      ...logs,
      event('ForwarderCallExecuted', { untrustedForwarder: FORWARDER }, [input, '0x']),
      event('ActionExecuted', undefined, [root, [digest(nullifier)], [LOGIC], [digest(commitment)], [LOGIC]]),
      event('TransactionExecuted', { transactionId: root }, []),
    ]);
    return { ok, hash };
  }
  forward(input, from = ADAPTER) {
    return this.call({ from, to: FORWARDER, data: encodeFunctionData({ abi: ABI, functionName: 'forwardCall', args: [LOGIC, input] }) });
  }

  save() {
    if (!this.live || !process.env.FORK_SAVE) return;
    const storage = Object.fromEntries(Object.entries(this.copy.storage).filter(([, v]) => BigInt(v) !== 0n));
    const code = Object.fromEntries(Object.entries(this.copy.code).filter(([, v]) => v !== '0x'));
    const _note = 'Public code and storage of Permit2, AnomaPay token contract, USDC and USDT on BNB Smart Chain, copied for tests that run offline.';
    fs.writeFileSync(FILE, `${JSON.stringify({ _note, block: this.copy.block, at: this.copy.at, code, storage }, null, 1)}\n`);
  }
}

/** The ten words AnomaPay's token contract expects for "take money from a wallet". */
export function forwarderInput({ token, amount, nonce, deadline, owner, root, signature }) {
  const words = ['uint8', 'address', 'uint128', 'uint256', 'uint256', 'address', 'bytes32', 'bytes32', 'bytes32', 'uint8'].map((type) => ({ type }));
  const [r, s, v] = [signature.slice(2, 66), signature.slice(66, 130), signature.slice(130, 132)];
  return concatHex([encodeAbiParameters(words, [0, token, amount, nonce, deadline, owner, root, `0x${r}`, `0x${s}`, Number(`0x${v}`)])]);
}
