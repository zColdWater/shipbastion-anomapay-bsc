import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { Resource, getCreatedResources } from '@anomaorg/anoma-app-sdk';
import { accountSeal, checkPaymentCode, createPersonaIdentity, initAnomaArmNode, preparePractice, type PaymentClaim } from '../dist/node.js';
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
    const other = createPersonaIdentity({ id: 'o', label: 'o', role: 'owner', randomize: true }).payAddress;
    for (const change of [{ amountRaw: usd(9200) }, { symbol: 'USDT' as const }, { payAddress: other }]) {
      assert.equal(fits({ ...claim, ...change }), false, Object.keys(change)[0]);
    }
  });

  // The page says "Someone who changes the amount and also makes a new code to fit isn't caught either". If this ever
  // fails, that sentence can go. Until then no text may say that a receipt "hasn't been changed".
  it('does not notice another amount with a new code made to fit', () => {
    const code = Resource.decode({ ...claim.opening, isEphemeral: false, quantity: usd(9200) }).commitment().toHex();
    assert.notEqual(code, claim.code);
    assert.equal(fits({ ...claim, amountRaw: usd(9200), code }), true);
  });
});
