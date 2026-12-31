import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { Resource, calculateLabelRef, decodePayAddress, encodePayAddress, getCreatedResources } from '@anomaorg/anoma-app-sdk';
import { toBase64 } from '@anomaorg/anoma-app-sdk/primitives';
import { BSC_ANOMA_ERC20_FORWARDER, BSC_TOKENS, accountSeal, checkPaymentCode, createPersonaIdentity, initAnomaArmNode, preparePractice, type PaymentClaim } from '../dist/node.js';
import { EXAMPLE_DRAFT, EXAMPLE_FIELDS, checkDraft, withoutExample, type InvoiceDraft } from '../web/src/lib/invoice.ts';

describe('A real invoice never carries the example', () => {
  const real = (change: Partial<InvoiceDraft> = {}): InvoiceDraft => ({ ...EXAMPLE_DRAFT, payMode: 'real', payTarget: 'x', ...change });

  it('empties what is left of the example, and keeps what the person typed', () => {
    const untouched = withoutExample(EXAMPLE_DRAFT, new Set());
    assert.deepEqual(EXAMPLE_FIELDS.map((f) => untouched[f]), ['', '', '', '']);
    assert.deepEqual(Object.keys(checkDraft(real(untouched))).sort(), ['amount', 'client', 'from', 'work'], 'an emptied form makes no invoice');

    // They wrote their name, and typed an amount that happens to be the example's.
    const half = withoutExample({ ...EXAMPLE_DRAFT, from: 'My Studio' }, new Set(['from', 'amount']));
    assert.deepEqual(EXAMPLE_FIELDS.map((f) => half[f]), ['My Studio', '', '', '1200']);
  });

  it("refuses the example's names for real money, also when somebody types them, and allows them in practice", () => {
    assert.deepEqual(Object.keys(checkDraft(real())).sort(), ['client', 'from']);
    assert.deepEqual(Object.keys(checkDraft(real({ from: `  ${EXAMPLE_DRAFT.from} `, client: 'My Client Ltd' }))), ['from']);
    assert.deepEqual(checkDraft(real({ from: 'My Studio', client: 'My Client Ltd' })), {});
    assert.deepEqual(checkDraft(EXAMPLE_DRAFT), {});
  });
});

describe('What a payment code can show, and what it can’t', () => {
  let claim: PaymentClaim;
  const usd = (n: number) => BigInt(n) * 10n ** 18n;
  const fits = (c: PaymentClaim) => Object.values(checkPaymentCode(c)).every(Boolean);
  const newAccount = () => createPersonaIdentity({ id: 'o', label: 'o', role: 'owner', randomize: true }).payAddress;
  before(async () => {
    await initAnomaArmNode();
    const { payAddress } = createPersonaIdentity({ id: 'f', label: 'f', role: 'owner', randomize: true });
    const { payment } = await preparePractice({ payAddress, amountRaw: usd(1200), symbol: 'USDC' });
    const { valueRef } = accountSeal(payAddress);
    const note = getCreatedResources(payment.parameters).map((c) => c.resource).find((n) => n.valueRef === valueRef && n.quantity === usd(1200))!;
    const { quantity: _q, isEphemeral: _e, ...opening } = note;
    claim = { symbol: 'USDC', amountRaw: usd(1200), payAddress, code: Resource.decode(note).commitment().toHex(), opening };
  });

  it('notices another amount, currency or account next to the same code', () => {
    assert.equal(fits(claim), true);
    for (const change of [{ amountRaw: usd(9200) }, { symbol: 'USDT' as const }, { payAddress: newAccount() }]) {
      assert.equal(fits({ ...claim, ...change }), false, Object.keys(change)[0]);
    }
  });

  it('names only what does not fit', () => {
    const [yes, no] = [true, false];
    for (const [change, codeMatches, accountMatches, currencyMatches] of [
      [{ amountRaw: usd(9200) }, no, yes, yes],
      [{ payAddress: newAccount() }, yes, no, yes],
      [{ payAddress: `${claim.payAddress.slice(0, -1)}${claim.payAddress.endsWith('x') ? 'y' : 'x'}` }, yes, no, yes],
      [{ symbol: 'USDT' }, yes, yes, no],
    ] as Array<[Partial<PaymentClaim>, boolean, boolean, boolean]>) {
      assert.deepEqual(checkPaymentCode({ ...claim, ...change }), { codeMatches, accountMatches, currencyMatches });
    }
  });

  // The page says "One part of the account address isn't in the code, so a change there isn't noticed".
  it('notices a change in three of the four keys of the account, and not in its discovery key', () => {
    const [mine, theirs] = [claim.payAddress, newAccount()].map((a) => decodePayAddress(a));
    const unnoticed = (Object.keys(mine) as Array<keyof typeof mine>).filter((key) => {
      const payAddress = encodePayAddress({ ...mine, [key]: theirs[key] });
      assert.notEqual(payAddress, claim.payAddress);
      return fits({ ...claim, payAddress });
    });
    assert.equal(Object.keys(mine).length, 4);
    assert.deepEqual(unnoticed, ['discoveryPublicKey']);
  });

  // The page says "Someone who also makes a new code to fit can change the amount, the currency and the account without
  // being caught". If this ever fails, that sentence can go. Until then no text may say that a receipt "hasn't been changed".
  it('does not notice another amount, currency and account with a new code made to fit', () => {
    const label = calculateLabelRef(BSC_ANOMA_ERC20_FORWARDER, BSC_TOKENS.USDT.address).toBytes();
    for (const [amount, symbol, payAddress] of [[9200, 'USDC', claim.payAddress], [777, 'USDT', newAccount()]] as const) {
      const labelRef = symbol === 'USDT' ? toBase64(new Uint8Array(label)) : claim.opening.labelRef;
      const opening = { ...claim.opening, labelRef, ...accountSeal(payAddress) };
      const code = Resource.decode({ ...opening, isEphemeral: false, quantity: usd(amount) }).commitment().toHex();
      assert.notEqual(code, claim.code);
      assert.equal(fits({ symbol, amountRaw: usd(amount), payAddress, code, opening }), true);
    }
  });
});
