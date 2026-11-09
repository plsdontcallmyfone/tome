import { useEffect, useRef, useState } from 'react';

interface UiClipboard {
  value: string;
  onCopy(): void;
  hasCopied: boolean;
}

// execCommand fallback. The textarea goes inside the open dialog, if any: a dialog's focus
// trap keeps focus off anything outside it, so a textarea on <body> copies an empty selection.
function copyWithTextarea(value: string) {
  const el = document.createElement('textarea');
  el.value = value;
  el.setAttribute('readonly', '');
  el.style.position = 'absolute';
  el.style.left = '-9999px';
  const host = document.activeElement?.closest('[role="dialog"]') ?? document.body;
  host.appendChild(el);

  const curSelection = document.getSelection();
  const selected = curSelection && curSelection.rangeCount > 0 ? curSelection.getRangeAt(0) : false;
  el.focus();
  el.select();

  const ok = document.execCommand('copy');
  host.removeChild(el);
  if (selected) {
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(selected);
  }
  return ok;
}

/** Copies `value`; resolves false when the browser refused both ways. */
export async function copyToClipboard(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return copyWithTextarea(value);
  }
}

export function useClipboard(value: string): UiClipboard {
  const [hasCopied, setHasCopied] = useState(false);
  const timers = useRef<number[]>([]);

  function onCopy() {
    void copyToClipboard(value);
    setHasCopied(true);
    timers.current.push(window.setTimeout(() => setHasCopied(false), 1250));
  }

  useEffect(() => () => timers.current.forEach(timer => clearTimeout(timer)), []);

  return { value, onCopy, hasCopied };
}
