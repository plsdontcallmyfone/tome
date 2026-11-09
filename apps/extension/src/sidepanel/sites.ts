// Which sites tome may read and act on. The first time the agent touches a site it asks in the chat:
// allow once (until the panel closes), always, or no. "Always" is stored and listed in the panel's Sites
// view, where it can be removed. Some pages are never allowed.
import type { RunnerUi } from '@tome/ui-chat';

const KEY = 'tome:agent-sites';
export interface SiteGrant {
  origin: string;
  grant: 'always';
  at: number;
}

const once = new Set<string>();

/** Why tome may never touch this url, or null when it may (with permission). */
export function blockedReason(url: string | undefined): string | null {
  if (!url) return 'no page is open';
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'this is not a web page';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:')
    return 'tome only works on web pages (not browser, file or extension pages)';
  if (
    u.hostname === 'chromewebstore.google.com' ||
    (u.hostname === 'chrome.google.com' && u.pathname.startsWith('/webstore'))
  )
    return 'the Chrome Web Store cannot be read or used by extensions';
  return null;
}

export async function grants(): Promise<SiteGrant[]> {
  const r = await chrome.storage.local.get(KEY);
  return Object.values((r[KEY] as Record<string, SiteGrant> | undefined) ?? {}).sort(
    (a, b) => b.at - a.at
  );
}

async function setAlways(origin: string) {
  const r = await chrome.storage.local.get(KEY);
  const all = (r[KEY] as Record<string, SiteGrant> | undefined) ?? {};
  all[origin] = { origin, grant: 'always', at: Date.now() };
  await chrome.storage.local.set({ [KEY]: all });
}

export async function revokeSite(origin: string) {
  once.delete(origin);
  const r = await chrome.storage.local.get(KEY);
  const all = (r[KEY] as Record<string, SiteGrant> | undefined) ?? {};
  delete all[origin];
  await chrome.storage.local.set({ [KEY]: all });
}

/** Resolves when tome may use this page; throws a plain-words error when it may not. */
export async function ensureAllowed(url: string | undefined, ui: RunnerUi): Promise<string> {
  const why = blockedReason(url);
  if (why) throw new Error(why);
  const origin = new URL(url!).origin;
  if (once.has(origin)) return origin;
  if ((await grants()).some(g => g.origin === origin)) return origin;
  const host = new URL(url!).host;
  const choice = await ui.ask({
    title: `Let tome use ${host}?`,
    body: 'tome can read this page and click or type on it for you. It never types passwords or keys, and it never signs anything: your wallet asks you for that.',
    choices: [
      { id: 'always', label: 'Always on this site', primary: true },
      { id: 'once', label: 'Allow for now' },
      { id: 'deny', label: 'No' },
    ],
  });
  if (choice === 'always') {
    await setAlways(origin);
    return origin;
  }
  if (choice === 'once') {
    once.add(origin);
    return origin;
  }
  throw new Error(`the user did not allow tome on ${host}; do not use the browser on this site`);
}
