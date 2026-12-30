/** Invoices kept in this browser. Nothing here leaves the device. */
import type { PracticeKey, PracticePayment } from './anomapay';
import { readInvoice, type Invoice } from './invoice';
import type { WalletPayment } from './wallet';

export type Payment = PracticePayment | WalletPayment | { kind: 'marked'; paidOn: string };

export interface SavedInvoice {
  invoice: Invoice;
  /** True when it was created here, false when it was opened from a link to pay. */
  mine: boolean;
  key?: PracticeKey;
  payment?: Payment;
}

const KEY = 'private-invoices-v2';
let memory: SavedInvoice[] | null = null;
let blocked = false;

/** True when the browser refuses to save, for example in some private windows. */
export const storageBlocked = (): boolean => blocked;

export function loadAll(): SavedInvoice[] {
  if (memory) return memory;
  let found: SavedInvoice[] = [];
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (Array.isArray(raw)) {
      found = raw.flatMap((r: SavedInvoice) => {
        const invoice = readInvoice(r?.invoice);
        return invoice ? [{ ...r, invoice, mine: Boolean(r.mine) }] : [];
      });
    }
  } catch {
    // Unreadable or blocked storage: start with an empty list instead of failing.
  }
  memory = found;
  return found;
}

function write(next: SavedInvoice[]): void {
  memory = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
    blocked = false;
  } catch {
    blocked = true;
  }
}

/** Same id but different contents means the link was altered, so it is a different invoice. */
const same = (a: Invoice, b: Invoice): boolean => JSON.stringify(a) === JSON.stringify(b);

export const find = (invoice: Invoice): SavedInvoice | undefined =>
  loadAll().find((s) => same(s.invoice, invoice));

export function save(entry: SavedInvoice): void {
  write([entry, ...loadAll().filter((s) => !same(s.invoice, entry.invoice))]);
}

export function clearAll(): void {
  write([]);
}
