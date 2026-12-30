/** The request link that opens AnomaPay with everything filled in: what goes in must come out again. */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import {
  hasNoAccount,
  buildRequestLink,
  createPersonaIdentity,
  initAnomaArmNode,
  readRequestLink,
  type PersonaIdentity,
} from '../dist/node.js';

const payees: PersonaIdentity[] = [];

before(async () => {
  await initAnomaArmNode();
  for (let i = 0; i < 12; i++) payees.push(createPersonaIdentity({ id: `p${i}`, label: 'Payee', role: 'researcher', randomize: true }));
});

describe('AnomaPay request link', () => {
  it('gives back exactly the account, token and amount that went in', () => {
    for (const { payAddress } of payees) {
      for (const [symbol, amount] of [['USDC', '1200'], ['USDT', '1200.50'], ['USDC', '0.01'], ['USDT', '1000000']] as const) {
        const link = buildRequestLink({ payAddress, symbol, amount });
        assert.match(link, /^https:\/\/anomapay\.app\/personal\/pay\/[1-9A-HJ-NP-Za-km-z]+$/);
        assert.deepEqual(readRequestLink(link), { payAddress, symbol, amount });
      }
    }
  });

  it('writes the same bytes as AnomaPay does: the address, then network:token|amount', () => {
    // Made from public key material that belongs to nobody; AnomaPay's own page showed 1200.50 USDC on BNB Chain for such a link.
    const { payAddress } = createPersonaIdentity({ id: 'fixed', label: 'Fixed', role: 'owner', salt: 'fixed' });
    const data = buildRequestLink({ payAddress, symbol: 'USDC', amount: '1200.50' }).split('/').at(-1)!;
    const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    const number = [...data].reduce((n, c) => n * 58n + BigInt(alphabet.indexOf(c)), 0n).toString(16);
    const bytes = Buffer.from(number.padStart(number.length + (number.length % 2), '0'), 'hex');
    assert.equal(bytes.length, 135 + 'bsc:usdc|1200.50'.length);
    assert.equal(bytes.subarray(135).toString(), 'bsc:usdc|1200.50');
  });

  it('refuses a damaged address and an amount that could be read two ways', () => {
    const { payAddress } = payees[0];
    const swapped = payAddress.slice(0, 40) + (payAddress[40] === 'x' ? 'y' : 'x') + payAddress.slice(41);
    assert.throws(() => buildRequestLink({ payAddress: swapped, symbol: 'USDC', amount: '5' }), /not a complete AnomaPay address/);
    for (const amount of ['', '0', '1,5', '1e3', '-1', ' 5', '5|bsc:xan']) {
      assert.throws(() => buildRequestLink({ payAddress, symbol: 'USDC', amount }), /plain number above zero/, amount);
    }
  });

  it('does not read other sites, other pages or edited links', () => {
    const link = buildRequestLink({ payAddress: payees[0].payAddress, symbol: 'USDC', amount: '5' });
    assert.equal(readRequestLink(link.replace('anomapay.app', 'anomapay.app.example.com')), null);
    assert.equal(readRequestLink(link.replace('https:', 'http:')), null);
    assert.equal(readRequestLink('https://anomapay.app/personal/dashboard'), null);
    assert.equal(readRequestLink('not a link'), null);
    const at = link.length - 120;
    const edited = link.slice(0, at) + (link[at] === 'x' ? 'y' : 'x') + link.slice(at + 1);
    assert.equal(readRequestLink(edited), null, 'one changed letter breaks the check sum of the account');
  });

  it('knows a payment link that names no valid account, and leaves other AnomaPay links alone', () => {
    const link = buildRequestLink({ payAddress: payees[0].payAddress, symbol: 'USDC', amount: '5' });
    assert.equal(hasNoAccount(link), false);
    assert.equal(hasNoAccount('https://anomapay.app/personal/dashboard'), false);
    for (const bad of ['abc', '', '0OIl', link.split('/').pop()!.slice(0, 100)]) {
      assert.equal(hasNoAccount(`https://anomapay.app/personal/pay/${bad}`), true, bad);
    }
  });
});
