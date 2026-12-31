/**
 * The invoice itself: what is on it, how it is checked, and how it travels.
 *
 * An invoice travels inside its own link, after the `#`. Browsers never send
 * that part of a link to the server, so this site does not receive or store it.
 * The link is readable by anyone who has it, and the page says so.
 */

export type Currency = 'USDC' | 'USDT';

export type PayTo =
  /** An account made in this browser for a practice run. It holds no real money. */
  | { kind: 'practice'; address: string }
  /** The freelancer's own AnomaPay address. */
  | { kind: 'address'; address: string }
  /** A payment request link the freelancer made inside AnomaPay. */
  | { kind: 'link'; url: string };

export interface Invoice {
  id: string;
  number: string;
  from: string;
  client: string;
  work: string;
  amount: string;
  currency: Currency;
  issued: string;
  /** The moment it was made, in UTC. Tells an older payment apart, also on the same day or in another time zone. */
  madeAt: string;
  due?: string;
  payTo: PayTo;
}

export interface InvoiceDraft {
  from: string;
  client: string;
  work: string;
  amount: string;
  currency: Currency;
  due: string;
  payMode: 'practice' | 'real';
  payTarget: string;
}

export type DraftField = 'from' | 'client' | 'work' | 'amount' | 'due' | 'payTarget';
export type DraftErrors = Partial<Record<DraftField, string>>;

export const EMPTY_DRAFT: InvoiceDraft = {
  from: '',
  client: '',
  work: '',
  amount: '',
  currency: 'USDC',
  due: '',
  payMode: 'practice',
  payTarget: '',
};

/** Clearly invented names. The page and its form start with them, and a real invoice may not carry them. */
export const EXAMPLE_DRAFT: InvoiceDraft = {
  from: 'Sample Studio',
  client: 'Example Client Ltd',
  work: 'Landing page design, two rounds of changes',
  amount: '1200',
  currency: 'USDC',
  due: '',
  payMode: 'practice',
  payTarget: '',
};

/** What the example fills in. */
export const EXAMPLE_FIELDS = ['from', 'client', 'work', 'amount'] as const satisfies readonly DraftField[];

/**
 * A real invoice never starts from the example: this empties every field that still holds the example's own text.
 * `typed` names the fields the person wrote in, so an amount of 1200 that they typed themselves stays.
 */
export function withoutExample(draft: InvoiceDraft, typed: ReadonlySet<string>): InvoiceDraft {
  const next = { ...draft };
  for (const f of EXAMPLE_FIELDS) if (!typed.has(f) && draft[f] === EXAMPLE_DRAFT[f]) next[f] = '';
  return next;
}

export const LIMITS = { name: 60, work: 160, maxAmount: 1_000_000 } as const;

/** Local calendar date as YYYY-MM-DD (never shifted by the UTC offset). */
export function isoDate(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function displayDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * Accepts `1200`, `1200.50`, `1,200.50`, `1 200` and `$1200`. Returns null for anything that could
 * be read two ways, such as `1,5`, so nobody is billed a hundred times too much.
 */
export function parseAmount(raw: string): string | null {
  let s = raw.trim().replace(/^\$\s*/, '');
  if (/^\d{1,3}(\s\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/\s/g, '');
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole, cents = ''] = s.split('.');
  const clean = whole.replace(/^0+(?=\d)/, '');
  const value = Number(`${clean}.${cents || '0'}`);
  if (!(value > 0) || value > LIMITS.maxAmount) return null;
  return cents ? `${clean}.${cents.padEnd(2, '0')}` : clean;
}

export function displayAmount(amount: string): string {
  const [whole, cents] = amount.split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${(cents ?? '').padEnd(2, '0')}`;
}

/** Only links to AnomaPay itself are accepted, so an invoice cannot send a client elsewhere. */
export function isAnomaPayLink(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.port &&
      (u.hostname === 'anomapay.app' || u.hostname.endsWith('.anomapay.app'))
    );
  } catch {
    return false;
  }
}

export function checkDraft(draft: InvoiceDraft, today = isoDate()): DraftErrors {
  const errors: DraftErrors = {};
  if (!draft.from.trim()) errors.from = 'Enter your name or business name.';
  if (!draft.client.trim()) errors.client = 'Enter your client’s name.';
  if (!draft.work.trim()) errors.work = 'Say what the work was.';
  if (!draft.amount.trim()) errors.amount = 'Enter the amount.';
  else if (!parseAmount(draft.amount)) {
    errors.amount = 'Enter an amount from 0.01 to 1,000,000, like 1200 or 1200.50.';
  }
  if (draft.due && draft.due < today) errors.due = 'Pick today or a later date.';
  if (draft.payMode === 'real') {
    if (draft.from.trim() === EXAMPLE_DRAFT.from) errors.from = 'That is the example’s name. Enter your own.';
    if (draft.client.trim() === EXAMPLE_DRAFT.client) errors.client = 'That is the example’s client. Enter your own.';
  }
  if (draft.payMode === 'real' && !draft.payTarget.trim()) {
    errors.payTarget = 'Paste your AnomaPay request link or address.';
  }
  return errors;
}

export function buildInvoice(draft: InvoiceDraft, payTo: PayTo, now = new Date()): Invoice {
  const rand = new Uint8Array(6);
  crypto.getRandomValues(rand);
  const id = Array.from(rand, (b) => b.toString(16).padStart(2, '0')).join('');
  return {
    id,
    number: `INV-${String((rand[0] * 256 + rand[1]) % 10_000).padStart(4, '0')}`,
    from: draft.from.trim(),
    client: draft.client.trim(),
    work: draft.work.trim().replace(/\s+/g, ' '),
    amount: parseAmount(draft.amount)!,
    currency: draft.currency,
    issued: isoDate(now),
    madeAt: now.toISOString(),
    ...(draft.due ? { due: draft.due } : {}),
    payTo,
  };
}

/** Computer clocks can be a few minutes off, so a payment this close to the invoice is not called older. */
const CLOCK_SLACK_MS = 10 * 60_000;

/** Was this payment made before the invoice? Null when the time of the payment is not known. */
export function paidBeforeInvoice(paidAt: string | null, invoice: Pick<Invoice, 'madeAt'>): boolean | null {
  if (!paidAt) return null;
  return Date.parse(paidAt) < Date.parse(invoice.madeAt) - CLOCK_SLACK_MS;
}

/* ---------- links ---------- */

function checksum(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Packs data for a link. The short ending lets us notice a link that was cut off. */
export function pack(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const body = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${body}.${checksum(body)}`;
}

export function unpack(text: string): unknown {
  const dot = text.lastIndexOf('.');
  const body = text.slice(0, dot);
  if (dot < 1 || checksum(body) !== text.slice(dot + 1)) throw new Error('damaged link');
  const bin = atob(body.replace(/-/g, '+').replace(/_/g, '/'));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
}

const isText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;
const isIso = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isMoment = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(v) && !Number.isNaN(Date.parse(v));

function readPayTo(raw: unknown): PayTo | null {
  const p = raw as { kind?: unknown; address?: unknown; url?: unknown } | null;
  if (!p || typeof p !== 'object') return null;
  if (p.kind === 'link' && isText(p.url, 2000) && isAnomaPayLink(p.url)) return { kind: 'link', url: p.url };
  if ((p.kind === 'practice' || p.kind === 'address') && isText(p.address, 400)) {
    return { kind: p.kind, address: p.address };
  }
  return null;
}

/** A link can be typed or altered by anyone, so every field is checked again here. */
export function readInvoice(raw: unknown): Invoice | null {
  const i = raw as Record<string, unknown> | null;
  if (!i || typeof i !== 'object') return null;
  const payTo = readPayTo(i.payTo);
  const amount = typeof i.amount === 'string' ? parseAmount(i.amount) : null;
  if (
    !payTo ||
    !amount ||
    !isText(i.id, 32) ||
    !isText(i.number, 32) ||
    !isText(i.from, LIMITS.name) ||
    !isText(i.client, LIMITS.name) ||
    !isText(i.work, LIMITS.work) ||
    (i.currency !== 'USDC' && i.currency !== 'USDT') ||
    !isIso(i.issued) ||
    !isMoment(i.madeAt) ||
    (i.due !== undefined && !isIso(i.due))
  ) {
    return null;
  }
  return {
    id: i.id,
    number: i.number,
    from: i.from,
    client: i.client,
    work: i.work,
    amount,
    currency: i.currency,
    issued: i.issued,
    madeAt: i.madeAt,
    ...(i.due ? { due: i.due as string } : {}),
    payTo,
  };
}

export function linkTo(route: 'send' | 'pay' | 'receipt', value: unknown): string {
  return `${location.origin}${location.pathname}#${route}=${pack(value)}`;
}
