import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { checkSettlement, type Settlement } from '../../../src/settlement';
import { paidBeforeInvoice, type Invoice } from '../lib/invoice';
import { PAY_FROM_WALLET } from '../lib/switches';
import { Problem } from './ui';

/**
 * Optional check of a real payment against BNB Chain. Runs only when asked,
 * because the question itself goes to a public BNB Chain node.
 * Without an invoice it only says what kind of payment it was.
 */
export function ChainCheck({ invoice }: { invoice?: Invoice }) {
  const id = useId();
  const [text, setText] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'incomplete' | 'offline' | Settlement>('idle');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (state === 'busy') return;
    // Accepts the code itself or a whole BscScan link.
    const hash = /0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/.exec(text)?.[0];
    if (!hash) return setState('incomplete');
    setState('busy');
    try {
      setState(await checkSettlement(hash));
    } catch {
      setState('offline');
    }
  };

  return (
    <form className="chain-check" onSubmit={(e) => void submit(e)} noValidate>
      <div className="field">
        <label htmlFor={id}>{invoice ? 'Check a payment on BNB Chain (optional)' : 'Check any payment on BNB Chain'}</label>
        <div className="amount wide-button">
          <input
            id={id}
            placeholder="Transaction code or BscScan link"
            autoComplete="off"
            spellCheck={false}
            value={text}
            aria-invalid={state === 'incomplete' || undefined}
            aria-describedby={`${id}-note`}
            onChange={(e) => {
              setText(e.target.value);
              if (state !== 'busy') setState('idle');
            }}
          />
          <button type="submit" className="btn" aria-disabled={state === 'busy' || undefined} data-testid="chain-check">
            {state === 'busy' ? 'Checking…' : 'Check'}
          </button>
        </div>
        <p className={state === 'incomplete' ? 'field-error' : 'hint'} id={`${id}-note`}>
          {state === 'incomplete'
            ? 'Paste the whole code. It starts with 0x and has 64 letters and numbers after that.'
            : `This asks a public BNB Chain node about the code.${invoice ? ' Your invoice isn’t sent.' : ''}`}
        </p>
      </div>
      <div aria-live="polite">
        {state === 'offline' && (
          <Problem title="Couldn’t reach BNB Chain">Nothing was checked. Try again in a minute.</Problem>
        )}
        {typeof state === 'object' && <Result settlement={state} invoice={invoice} />}
      </div>
    </form>
  );
}

export const moment = (iso: string) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

/** What the record on BNB Chain says about privacy: the answer, what it means, and what was seen there. */
const PRIVACY = {
  private: {
    title: 'This payment is private.',
    meaning: 'BNB Chain doesn’t show who paid, who got paid or how much.',
    seen: 'It ran inside AnomaPay, and no money went in or out.',
  },
  withdrawal: {
    title: 'This payment is public.',
    meaning: 'It sent money out of AnomaPay to an ordinary wallet, so anyone can see that wallet and the amount.',
    seen: 'It shows money going out of AnomaPay.',
  },
  deposit: {
    title: 'This moved money into AnomaPay.',
    meaning: 'Anyone can see the wallet it came from and the amount. They can’t see whose AnomaPay account it went to.',
    seen: 'It shows money going into AnomaPay.',
  },
  other: {
    title: 'This isn’t a plain private payment.',
    meaning:
      'It went through AnomaPay but did something else as well, such as a swap or a move from an older version of AnomaPay.',
    seen: 'Parts of it aren’t from a plain payment.',
  },
};

function Result({ settlement: s, invoice }: { settlement: Settlement; invoice?: Invoice }) {
  switch (s.kind) {
    case 'failed':
      return <Problem title="This transaction failed">It didn’t pay anyone. Check AnomaPay before trying again.</Problem>;
    case 'not-found':
      return (
        <Problem title="BNB Chain has no record of this code">
          A new payment can take a few minutes to appear. If it’s older than that, copy the code again.
        </Problem>
      );
    case 'not-anomapay':
      return <Problem title="This isn’t an AnomaPay payment">It was made some other way and may be public.</Problem>;
    default:
      return invoice ? <Answer settlement={s} kind={s.kind} invoice={invoice} /> : <AnswerBox settlement={s} />;
  }
}

/** What the record says about privacy, with room for a second answer underneath. */
export function AnswerBox({
  settlement: s,
  read,
  warn = false,
  children,
}: {
  settlement: Settlement;
  /** Said after the block and the date, for example how long the lookup took. */
  read?: string;
  /** Colours the second answer as a warning. */
  warn?: boolean;
  children?: ReactNode;
}) {
  if (!(s.kind in PRIVACY)) return null;
  const { title, meaning, seen } = PRIVACY[s.kind as keyof typeof PRIVACY];
  const exposed = s.kind !== 'private';
  return (
    <div className={`answer${exposed || warn ? ' warn' : ''}`} data-testid="chain-result">
      <div className={exposed ? 'bad' : undefined}>
        <strong>{title}</strong>
        <p>{meaning}</p>
        <p className="hint">
          This page read its record on BNB Chain: block {s.blockNumber}
          {s.timeIso && `, ${moment(s.timeIso)}`}
          {read && `, ${read}`}. {seen}{' '}
          <a href={s.bscScanUrl} target="_blank" rel="noopener noreferrer">
            See what the public sees
          </a>
        </p>
      </div>
      {children && <div className={warn ? 'bad' : undefined}>{children}</div>}
    </div>
  );
}

/**
 * Two answers in one frame: is it private, and can it be the payment for this invoice?
 * They stay together, so "private" is never read as "this invoice is paid".
 */
function Answer({
  settlement: s,
  kind,
  invoice,
}: {
  settlement: Settlement;
  kind: keyof typeof PRIVACY;
  invoice: Invoice;
}) {
  const match = matchToInvoice(kind, paidBeforeInvoice(s.timeIso, invoice), invoice);
  return (
    <AnswerBox settlement={s} warn={match.warn}>
      <strong>{match.title}</strong>
      <p>{match.text}</p>
    </AnswerBox>
  );
}

/** A payment is never called the right one. The most this check can say is that it isn't too old. */
function matchToInvoice(kind: keyof typeof PRIVACY, older: boolean | null, invoice: Invoice) {
  if (older) {
    return {
      warn: true,
      title: 'It can’t be the payment for this invoice.',
      text: `It was made before the invoice, which is from ${moment(invoice.madeAt)}. Check that you copied the right code.`,
    };
  }
  if (kind === 'deposit') {
    return {
      warn: true,
      title: 'This doesn’t show who it was for.',
      text: `It may be a client moving their own money in.${PAY_FROM_WALLET ? ' If they paid from their wallet on this page, ask for the receipt link instead: it can be checked.' : ''}`,
    };
  }
  if (older === null) {
    return {
      warn: true,
      title: 'We couldn’t read when it was made.',
      text: 'It may be older than this invoice. Press Check again in a minute.',
    };
  }
  return {
    warn: false,
    title: 'This doesn’t show that it was for this invoice.',
    text: `A payment made in AnomaPay’s own app can’t be matched to an invoice here. Only ${invoice.from} can confirm it, by looking in AnomaPay${kind === 'withdrawal' ? ' and in their wallet' : ''}.`,
  };
}
