import type { Invoice } from '../lib/invoice';
import { sights, type ViewerId } from '../lib/visibility';
import { shortAccount, type PaperContents } from './InvoicePaper';

export function invoiceContents(i: Invoice): PaperContents {
  return {
    number: i.number,
    dateLabel: i.due ? 'Due' : 'Date',
    date: i.due ?? i.issued,
    from: i.from,
    client: i.client,
    work: i.work,
    amount: i.amount,
    currency: i.currency,
  };
}

/** The same invoice as one viewer would see it, taken from the visibility table. */
export function contentsFor(
  viewer: ViewerId,
  i: Invoice,
  paidOn: string,
  receiptHasDetails: boolean,
  fromWallet = false
): PaperContents {
  const s = sights(receiptHasDetails, fromWallet)[viewer];
  const names = s.parties.level === 'yes';
  const code = viewer === 'anomapay' ? 'Account code, no name' : null;
  const showsAmount = s.amount.level !== 'no';
  return {
    number: s.work.level === 'yes' || viewer === 'accountant' ? i.number : null,
    dateLabel: 'Paid',
    date: paidOn,
    from: names ? i.from : code,
    client: names ? i.client : viewer === 'public' && fromWallet ? 'Full wallet address' : code,
    work: s.work.level === 'yes' ? i.work : null,
    amount: showsAmount ? i.amount : null,
    currency: showsAmount ? i.currency : null,
    ...(viewer === 'accountant' && i.payTo.kind !== 'link' ? { paidTo: shortAccount(i.payTo.address) } : {}),
  };
}

/** The same payment made as an ordinary transfer on BNB Chain, as the public sees it. */
export function ordinaryTransferContents(i: Invoice, paidOn: string): PaperContents {
  return {
    number: null,
    dateLabel: 'Paid',
    date: paidOn,
    from: 'Full wallet address',
    client: 'Full wallet address',
    work: null,
    amount: i.amount,
    currency: i.currency,
  };
}
