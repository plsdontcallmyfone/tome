// Explore, the part that runs in the side panel: read the pages behind the links the cursors visit.
// Pages are fetched without the user's cookies (credentials omitted), so only what anyone can see is
// read, and nothing is opened or changed in the browser.
import { blockedReason } from './sites';

const PAGE_CHARS = 3500;
const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 10_000;

export interface ReadPage {
  url: string;
  title: string;
  text: string;
}

/** The readable text of an HTML document: scripts, styles and page furniture removed. */
export function readableText(html: string, limit = PAGE_CHARS): { title: string; text: string } {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc
    .querySelectorAll(
      'script, style, noscript, template, svg, iframe, nav, header, footer, aside, form'
    )
    .forEach(n => n.remove());
  // blocks end their line, so a heading and its paragraph do not run together in textContent
  doc
    .querySelectorAll(
      'p, h1, h2, h3, h4, h5, h6, li, div, section, article, br, tr, dt, dd, blockquote, pre'
    )
    .forEach(n => n.after(doc.createTextNode('\n')));
  const main = doc.querySelector('article, main, [role="main"]') ?? doc.body;
  const text = (main?.textContent ?? '')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
  return {
    title: (doc.title || '').replace(/\s+/g, ' ').trim().slice(0, 160),
    text: text.length > limit ? text.slice(0, limit) + ' ...' : text,
  };
}

export async function readUrl(url: string): Promise<ReadPage> {
  const why = blockedReason(url);
  if (why) throw new Error(why);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { credentials: 'omit', redirect: 'follow', signal: ac.signal });
    if (!res.ok) throw new Error(`the page answered ${res.status}`);
    if (!/text\/html|application\/xhtml/i.test(res.headers.get('content-type') ?? '')) {
      throw new Error('not a web page');
    }
    const html = (await res.text()).slice(0, MAX_BYTES);
    const { title, text } = readableText(html);
    if (text.length < 80)
      throw new Error('nothing readable (the page may need a sign-in or scripts)');
    return { url: res.url || url, title, text };
  } finally {
    clearTimeout(timer);
  }
}

/** Run `job` over the items, a few at a time, in order of arrival. */
export async function pooled<T, R>(
  items: T[],
  size: number,
  job: (item: T, i: number) => Promise<R>
) {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await job(items[i], i);
      }
    })
  );
  return out;
}
