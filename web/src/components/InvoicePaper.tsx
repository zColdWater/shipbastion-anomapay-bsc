import { displayAmount, displayDate, type Currency } from '../lib/invoice';

/** `null` means hidden from this viewer. The hidden text never reaches this copy; other parts of the page may still show it. */
export interface PaperContents {
  number: string | null;
  from: string | null;
  client: string | null;
  work: string | null;
  amount: string | null;
  currency: Currency | null;
  dateLabel: string;
  date: string | null;
  paidTo?: string | null;
}

export type PaperTint = 'white' | 'canary' | 'pink' | 'blue' | 'grey';

interface Props {
  contents: PaperContents;
  title?: string;
  tint?: PaperTint;
  stamp?: string;
  copyName?: string;
  /** Shown in place of missing text while the form is being filled in. */
  draft?: boolean;
  /** Changing this replays the short blackout when the viewer changes. */
  viewKey?: string;
}

function Field({ label, value, bar, draft }: { label: string; value: string | null; bar: number; draft?: boolean }) {
  return (
    <div className="paper-field">
      <dt>{label}</dt>
      <dd>
        {value === null ? (
          <span className="blackout" style={{ width: `${bar}ch` }} role="img" aria-label="Hidden" />
        ) : value === '' && draft ? (
          <span className="blank-line" aria-label="Not filled in yet" role="img" />
        ) : (
          value
        )}
      </dd>
    </div>
  );
}

export function InvoicePaper({ contents: c, title = 'Invoice', tint = 'white', stamp, copyName, draft, viewKey }: Props) {
  return (
    <article className={`paper paper-${tint}`} aria-label={copyName ?? title} data-testid="paper">
      <header className="paper-head">
        <h2>{title}</h2>
        {stamp && <span className="stamp">{stamp}</span>}
      </header>
      <dl key={viewKey}>
        <div className="paper-pair">
          <Field label="Number" value={c.number} bar={8} draft={draft} />
          <Field label={c.dateLabel} value={c.date && displayDate(c.date)} bar={11} draft={draft} />
        </div>
        <Field label="From" value={c.from} bar={18} draft={draft} />
        <Field label="To" value={c.client} bar={22} draft={draft} />
        <Field label="For" value={c.work} bar={27} draft={draft} />
        {c.paidTo !== undefined && <Field label="Paid to account" value={c.paidTo} bar={16} />}
        <div className="paper-total">
          <dt>Total</dt>
          <dd data-testid="paper-total">
            {c.amount === null ? (
              <span className="blackout" style={{ width: '9ch' }} role="img" aria-label="Hidden" />
            ) : c.amount === '' ? (
              <span className="blank-line short" aria-label="Not filled in yet" role="img" />
            ) : (
              <span key={`${c.amount}${c.currency}`}>
                {displayAmount(c.amount)} <small>{c.currency}</small>
              </span>
            )}
          </dd>
        </div>
      </dl>
      {copyName && <footer className="paper-foot">{copyName}</footer>}
    </article>
  );
}

export const shortAccount = (address: string): string => `${address.slice(0, 6)}…${address.slice(-6)}`;
