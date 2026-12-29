import { useEffect, useRef, useState, type ReactNode } from 'react';

/** The older way to copy, for pages opened inside chat apps that block the newer one. */
function copyOldWay(text: string): boolean {
  const back = document.activeElement as HTMLElement | null;
  const box = document.createElement('textarea');
  box.value = text;
  box.readOnly = true;
  box.style.cssText = 'position:fixed;top:0;opacity:0';
  document.body.append(box);
  box.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    box.remove();
    back?.focus({ preventScroll: true });
  }
}

interface CopyProps {
  text: string;
  label: string;
  className?: string;
  /** Names the text. Give it when the page doesn't already show the whole text, so it can appear if copying fails. */
  what?: string;
}

export function CopyButton({ text, label, className = 'btn', what }: CopyProps) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState(copyOldWay(text) ? 'copied' : 'failed');
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState((s) => (s === 'copied' ? 'idle' : s)), 4000);
  };

  return (
    <>
      <button type="button" className={className} onClick={() => void copy()}>
        <span aria-live="polite">
          {state === 'copied' ? 'Copied' : state === 'failed' ? 'Couldn’t copy. Select the text instead.' : label}
        </span>
      </button>
      {state === 'failed' && what && (
        <input className="copy-by-hand" readOnly value={text} aria-label={what} onFocus={(e) => e.target.select()} />
      )}
    </>
  );
}

export function Problem({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="problem" role="alert">
      <strong>{title}</strong>
      <p>{children}</p>
      {action}
    </div>
  );
}
