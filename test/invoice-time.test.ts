import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EXAMPLE_DRAFT, buildInvoice, paidBeforeInvoice, readInvoice } from '../web/src/lib/invoice.ts';

const invoice = buildInvoice(EXAMPLE_DRAFT, { kind: 'link', url: 'https://anomapay.app/' }, new Date('2027-01-10T01:00:00Z'));

describe('Is a payment older than the invoice?', () => {
  it('goes by the moment, not the calendar day', () => {
    assert.equal(paidBeforeInvoice('2026-12-28T15:59:53.000Z', invoice), true, 'days before');
    assert.equal(paidBeforeInvoice('2027-01-10T00:30:00.000Z', invoice), true, 'the same day, half an hour before');
    assert.equal(paidBeforeInvoice('2027-01-10T01:30:00.000Z', invoice), false, 'half an hour after');
    // Written in Singapore on 10 January, paid in New York half an hour later, where it is still 9 January.
    assert.equal(paidBeforeInvoice('2027-01-09T20:30:00-05:00', invoice), false, 'another time zone');
  });

  it('allows for a clock that is a few minutes off, and says when it does not know', () => {
    assert.equal(paidBeforeInvoice('2027-01-10T00:55:00.000Z', invoice), false);
    assert.equal(paidBeforeInvoice(null, invoice), null);
  });

  it('keeps the moment in the invoice link and refuses a link without a real one', () => {
    assert.deepEqual(readInvoice(JSON.parse(JSON.stringify(invoice))), invoice);
    for (const madeAt of [undefined, '', '2027-01-10', '2027-13-45T99:99:99Z', 7]) {
      assert.equal(readInvoice({ ...invoice, madeAt }), null, String(madeAt));
    }
  });
});
