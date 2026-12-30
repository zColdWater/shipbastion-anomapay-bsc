/**
 * Who can see what in a real AnomaPay payment on BNB Chain.
 *
 * This one table drives both the paper copies and the summary, so they cannot
 * disagree. Sources, read on 29 Dec 2026:
 *   https://docs.anoma.net/anoma-pay-trust-model
 *     Observers "cannot see the sender, receiver, token, or amount"; the
 *     processing operator and its data centre see them for a short time.
 *   https://docs.anoma.net/anoma-pay-privacy-guarantees
 *     Deposit and withdrawal addresses are public.
 * The invoice text is never part of the payment, so nobody learns it from there.
 */

export type ViewerId = 'freelancer' | 'client' | 'public' | 'anomapay' | 'accountant';
export type FactId = 'work' | 'parties' | 'amount' | 'when' | 'rest';

/** yes: sees it. no: does not. part: sees some of it, or only for a short time. */
export type Level = 'yes' | 'no' | 'part';

export interface Sight {
  level: Level;
  text: string;
}

export const VIEWERS: ViewerId[] = ['freelancer', 'client', 'public', 'anomapay', 'accountant'];

export const FACTS: Array<{ id: FactId; label: string }> = [
  { id: 'work', label: 'What the work was' },
  { id: 'parties', label: 'Who paid whom' },
  { id: 'amount', label: 'How much' },
  { id: 'when', label: 'When it was paid' },
  { id: 'rest', label: 'The freelancer’s balance and other clients' },
];

const yes = (text = 'Yes'): Sight => ({ level: 'yes', text });
const no = (text = 'No'): Sight => ({ level: 'no', text });
const part = (text: string): Sight => ({ level: 'part', text });

/** `fromWallet`: paid straight from an ordinary wallet, which puts that wallet and the amount in public. */
export function sights(receiptHasDetails: boolean, fromWallet = false): Record<ViewerId, Record<FactId, Sight>> {
  return {
    freelancer: { work: yes(), parties: yes(), amount: yes(), when: yes(), rest: yes() },
    client: { work: yes(), parties: yes(), amount: yes(), when: yes(), rest: no() },
    public: {
      work: no(),
      parties: fromWallet ? part('Only the wallet that paid') : no(),
      amount: fromWallet ? yes() : no(),
      when: fromWallet ? yes() : part('Only that some private payment was made'),
      rest: part('Only money moved in or out of AnomaPay'),
    },
    anomapay: {
      work: no(),
      parties: part('Account codes, not names, for a short time'),
      amount: part('For a short time'),
      when: yes(),
      rest: part('Only payments it handles'),
    },
    accountant: {
      work: receiptHasDetails ? yes('Yes, you added it') : no('No, unless you add it'),
      parties: receiptHasDetails ? yes('Yes, you added it') : part('Only the account that was paid'),
      amount: yes(),
      when: yes(),
      rest: no(),
    },
  };
}
