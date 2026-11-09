// Functions the side panel injects into the user's tab with chrome.scripting.executeScript. Each one is
// serialized and run in the page, so it must be self-contained (no imports, no outer variables).
// Sensitive fields (passwords, seed phrases, keys, one-time codes) are never read or typed into.

export interface PageRead {
  url: string;
  title: string;
  text: string;
  truncated: boolean;
  selection: string;
}

/** Visible text plus interactive elements, each tagged with a stable ref (data-tome-ref) for click/type. */
export function readPage(query: string | null, maxChars: number): PageRead {
  const SENS =
    /pass(word|phrase)?|seed|mnemonic|private.?key|secret|recovery|2fa|otp|one.?time|cvv|card.?number/i;
  const root = document.documentElement;
  let n = Number(root.getAttribute('data-tome-n') || 0);
  const lines: string[] = [];
  let len = 0;
  let truncated = false;
  const words = query ? query.toLowerCase().split(/\s+/).filter(Boolean) : null;

  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0;
  };
  const isSensitive = (el: Element) => {
    const i = el as HTMLInputElement;
    return (
      i.type === 'password' ||
      SENS.test(
        [
          i.name,
          i.id,
          el.getAttribute('autocomplete'),
          el.getAttribute('aria-label'),
          i.placeholder,
        ].join(' ')
      )
    );
  };
  const clean = (s: string | null | undefined, max = 80) =>
    (s || '').replace(/\s+/g, ' ').trim().slice(0, max);
  const label = (el: Element) => {
    const i = el as HTMLInputElement;
    return clean(
      el.getAttribute('aria-label') ||
        (i.labels && i.labels[0] ? i.labels[0].innerText : '') ||
        el.getAttribute('placeholder') ||
        el.getAttribute('title') ||
        (el as HTMLElement).innerText ||
        el.getAttribute('name') ||
        el.getAttribute('alt')
    );
  };
  const INTERACTIVE =
    'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=radio],[role=combobox],[contenteditable=""],[contenteditable=true]';
  const role = (el: Element) => {
    const r = el.getAttribute('role');
    if (r) return r;
    const t = el.tagName.toLowerCase();
    if (t === 'a') return 'link';
    if (t === 'input') return `input ${(el as HTMLInputElement).type || 'text'}`;
    return t;
  };
  const ref = (el: Element) => {
    let r = el.getAttribute('data-tome-ref');
    if (!r) {
      r = `e${++n}`;
      el.setAttribute('data-tome-ref', r);
    }
    return r;
  };
  const push = (s: string) => {
    if (truncated) return;
    if (len + s.length > maxChars) {
      truncated = true;
      return;
    }
    lines.push(s);
    len += s.length + 1;
  };
  const describe = (el: Element) => {
    const parts = [`[${ref(el)} ${role(el)}]`, label(el)];
    const i = el as HTMLInputElement;
    if (
      (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') &&
      !isSensitive(el)
    ) {
      if (i.type === 'checkbox' || i.type === 'radio')
        parts.push(i.checked ? '(checked)' : '(not checked)');
      else if (i.value) parts.push(`value: "${clean(i.value, 60)}"`);
    } else if (isSensitive(el)) parts.push('(private field, not read)');
    if ((el as HTMLButtonElement).disabled) parts.push('(disabled)');
    return parts.filter(Boolean).join(' ');
  };

  if (words) {
    for (const el of Array.from(document.querySelectorAll(INTERACTIVE))) {
      if (!visible(el)) continue;
      const hay = `${role(el)} ${label(el)}`.toLowerCase();
      if (words.every(w => hay.includes(w))) push(describe(el));
    }
  } else {
    const SKIP = new Set([
      'SCRIPT',
      'STYLE',
      'NOSCRIPT',
      'TEMPLATE',
      'SVG',
      'CANVAS',
      'IFRAME',
      'HEAD',
    ]);
    const walk = (node: Node) => {
      if (truncated) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const t = clean(node.textContent, 400);
        if (t) push(t);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node as Element;
      if (SKIP.has(el.tagName.toUpperCase())) return;
      if (el.getAttribute('aria-hidden') === 'true' || !visible(el)) return;
      if (el.matches(INTERACTIVE)) {
        push(describe(el));
        return;
      }
      for (const c of Array.from(el.childNodes)) walk(c);
    };
    if (document.body) walk(document.body);
  }
  root.setAttribute('data-tome-n', String(n));
  // merge runs of short text pieces into readable lines
  const merged: string[] = [];
  for (const l of lines) {
    const prev = merged[merged.length - 1];
    if (
      prev !== undefined &&
      !l.startsWith('[') &&
      !prev.startsWith('[') &&
      prev.length + l.length < 160
    )
      merged[merged.length - 1] = `${prev} ${l}`;
    else merged.push(l);
  }
  const sel = window.getSelection ? String(window.getSelection() || '') : '';
  return {
    url: location.href,
    title: document.title,
    text: merged.join('\n'),
    truncated,
    selection: clean(sel, 4000),
  };
}

export function clickAt(
  refOrNull: string | null,
  x: number | null,
  y: number | null
): { ok: boolean; what?: string; error?: string } {
  let el: Element | null = refOrNull
    ? document.querySelector(`[data-tome-ref="${refOrNull}"]`)
    : null;
  if (!el && x !== null && y !== null) el = document.elementFromPoint(x, y);
  if (!el)
    return {
      ok: false,
      error: refOrNull
        ? `no element ${refOrNull} on the page now; read the page again`
        : 'nothing at that point',
    };
  (el as HTMLElement).scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  const cx = x !== null && !refOrNull ? x : r.left + r.width / 2;
  const cy = y !== null && !refOrNull ? y : r.top + r.height / 2;
  const opts = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: cx,
    clientY: cy,
    button: 0,
    view: window,
  };
  el.dispatchEvent(
    new PointerEvent('pointerdown', { ...opts, pointerType: 'mouse', isPrimary: true })
  );
  el.dispatchEvent(new MouseEvent('mousedown', opts));
  if (el instanceof HTMLElement) el.focus({ preventScroll: true });
  el.dispatchEvent(
    new PointerEvent('pointerup', { ...opts, pointerType: 'mouse', isPrimary: true })
  );
  el.dispatchEvent(new MouseEvent('mouseup', opts));
  el.dispatchEvent(new MouseEvent('click', opts));
  const what = (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.tagName)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return { ok: true, what };
}

export function typeInto(
  ref: string,
  text: string,
  submit: boolean
): { ok: boolean; error?: string } {
  const SENS =
    /pass(word|phrase)?|seed|mnemonic|private.?key|secret|recovery|2fa|otp|one.?time|cvv|card.?number/i;
  const el = document.querySelector<HTMLElement>(`[data-tome-ref="${ref}"]`);
  if (!el) return { ok: false, error: `no element ${ref} on the page now; read the page again` };
  const i = el as HTMLInputElement;
  if (
    i.type === 'password' ||
    SENS.test(
      [
        i.name,
        i.id,
        el.getAttribute('autocomplete'),
        el.getAttribute('aria-label'),
        i.placeholder,
      ].join(' ')
    )
  )
    return { ok: false, error: 'tome never types into password, seed phrase, key or code fields' };
  el.scrollIntoView({ block: 'center' });
  el.focus();
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    // the native setter makes React and other frameworks see the change
    const proto =
      el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (set) set.call(el, text);
    else el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  } else if (el instanceof HTMLSelectElement) {
    const opt = Array.from(el.options).find(
      o => o.text.trim().toLowerCase() === text.trim().toLowerCase() || o.value === text
    );
    if (!opt) return { ok: false, error: `no option "${text}"` };
    el.value = opt.value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  } else if (el.isContentEditable) {
    document.execCommand('selectAll', false);
    document.execCommand('insertText', false, text);
  } else return { ok: false, error: `${ref} is not something you can type into` };
  if (submit) {
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })
    );
    el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
    const form = (el as HTMLInputElement).form;
    if (form) form.requestSubmit();
  }
  return { ok: true };
}

export function pressKeys(keys: string): { ok: boolean } {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  const key = keys.trim();
  if (key === 'Tab' || key === 'Shift+Tab') {
    const f = Array.from(
      document.querySelectorAll<HTMLElement>(
        'a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])'
      )
    ).filter(e => !(e as HTMLButtonElement).disabled);
    const at = f.indexOf(target);
    const next = f[(at + (key === 'Tab' ? 1 : -1) + f.length) % f.length];
    next?.focus();
    return { ok: true };
  }
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
  if (key === 'Enter' && (target as HTMLInputElement).form)
    (target as HTMLInputElement).form!.requestSubmit();
  return { ok: true };
}

export function scrollBy(
  direction: string,
  pages: number,
  ref: string | null
): { ok: boolean; error?: string } {
  if (ref) {
    const el = document.querySelector(`[data-tome-ref="${ref}"]`);
    if (!el) return { ok: false, error: `no element ${ref}` };
    el.scrollIntoView({ block: 'center' });
    return { ok: true };
  }
  window.scrollBy({ top: (direction === 'up' ? -1 : 1) * window.innerHeight * 0.85 * pages });
  return { ok: true };
}

export function viewport(): { w: number; h: number } {
  return { w: window.innerWidth, h: window.innerHeight };
}
