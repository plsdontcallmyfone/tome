// Which sites tome may read and act on. The first time the agent touches a site it asks in the chat:
// allow once (until the panel closes), always, or no. "Always" is stored and listed in the panel's Sites
// view, where it can be removed. Some pages are never allowed.
//
// The extension asks Chrome for no site access up front (manifest: optional_host_permissions only). A yes
// in the chat also asks Chrome for that one origin (chrome.permissions.request), which Chrome allows only
// during a user gesture: the request is the first thing that runs after the button click resolves the
// ask, with no other await in between, so it stays inside the click's activation. Removing a site (or
// the end of an "Allow for now") gives Chrome's access back (chrome.permissions.remove).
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

/** The Chrome host permission pattern for one origin, e.g. https://example.com/* */
export const originPattern = (origin: string) => `${origin}/*`;

/** Whether Chrome lets tome script this origin now. */
export async function hasHostAccess(origin: string): Promise<boolean> {
  try {
    return await chrome.permissions.contains({ origins: [originPattern(origin)] });
  } catch {
    return false;
  }
}

/** Ask Chrome for one origin. Must run inside a user gesture (see the note at the top). */
export async function requestHostAccess(origin: string): Promise<boolean> {
  try {
    return await chrome.permissions.request({ origins: [originPattern(origin)] });
  } catch {
    return false;
  }
}

async function dropHostAccess(origin: string) {
  try {
    await chrome.permissions.remove({ origins: [originPattern(origin)] });
  } catch {
    // not granted, or granted by the manifest itself (check builds): nothing to give back
  }
}

/**
 * Give back Chrome access to every origin that is not an "always" site. Run when the panel starts, so an
 * "Allow for now" from a panel that has since closed does not outlive it.
 */
export async function tidyHostAccess(): Promise<void> {
  try {
    const keep = new Set((await grants()).map(g => originPattern(g.origin)));
    for (const o of once) keep.add(originPattern(o));
    const { origins = [] } = await chrome.permissions.getAll();
    const stale = origins.filter(o => /^https?:\/\/[^*/]+\/\*$/.test(o) && !keep.has(o));
    if (stale.length > 0) await chrome.permissions.remove({ origins: stale }).catch(() => false);
  } catch {
    // best effort
  }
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

async function forget(origin: string) {
  once.delete(origin);
  const r = await chrome.storage.local.get(KEY);
  const all = (r[KEY] as Record<string, SiteGrant> | undefined) ?? {};
  if (!all[origin]) return;
  delete all[origin];
  await chrome.storage.local.set({ [KEY]: all });
}

/** Settings > Sites, Remove: tome forgets the site and Chrome's access to it is given back. */
export async function revokeSite(origin: string) {
  await forget(origin);
  await dropHostAccess(origin);
}

/** Resolves when tome may use this page; throws a plain-words error when it may not. */
export async function ensureAllowed(url: string | undefined, ui: RunnerUi): Promise<string> {
  const why = blockedReason(url);
  if (why) throw new Error(why);
  const origin = new URL(url!).origin;
  const host = new URL(url!).host;
  if (once.has(origin) || (await grants()).some(g => g.origin === origin)) {
    if (await hasHostAccess(origin)) return origin;
    // allowed in tome, but Chrome's access was taken away (chrome://extensions): ask again
    await forget(origin);
  }
  const choice = await ui.ask({
    title: `Let tome use ${host}?`,
    body: 'tome can read this page and click or type on it for you. It never types passwords or keys.',
    choices: [
      { id: 'always', label: 'Always on this site', primary: true },
      { id: 'once', label: 'Allow for now' },
      { id: 'deny', label: 'No' },
    ],
  });
  if (choice === 'deny')
    throw new Error(`the user did not allow tome on ${host}; do not use the browser on this site`);
  // first thing after the click: still inside its user gesture
  if (!(await requestHostAccess(origin)))
    throw new Error(
      `Chrome did not give tome access to ${host}; do not use the browser on this site`
    );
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

// Open tabs. Listing every tab sends each one's title and address to the model, so tome asks once
// first ("Let tome see your open tabs?"). Until the user allows it, the tabs tool lists only the tab
// they are on. "Always" is stored (chrome.storage.local `tome:see-tabs`) and can be removed in
// Settings > Sites; "Allow for now" and "Only this tab" last until the panel closes.
const TABS_KEY = 'tome:see-tabs';
let tabsThisPanel: 'once' | 'deny' | null = null;

export async function seeTabsGrant(): Promise<{ at: number } | null> {
  const r = await chrome.storage.local.get(TABS_KEY);
  const g = r[TABS_KEY] as { at?: unknown } | undefined;
  return g && typeof g.at === 'number' ? { at: g.at } : null;
}

export async function revokeSeeTabs() {
  tabsThisPanel = null;
  await chrome.storage.local.remove(TABS_KEY);
}

/** Whether tome may list all open tabs; asks in the chat the first time (once per panel if refused). */
export async function mayListTabs(ui: RunnerUi): Promise<boolean> {
  if (await seeTabsGrant()) return true;
  if (tabsThisPanel) return tabsThisPanel === 'once';
  const choice = await ui.ask({
    title: 'Let tome see your open tabs?',
    body: 'tome would see the title and address of every tab in this window. Until you allow it, tome only sees the tab you are on.',
    choices: [
      { id: 'always', label: 'Always', primary: true },
      { id: 'once', label: 'Allow for now' },
      { id: 'deny', label: 'Only this tab' },
    ],
  });
  if (choice === 'always') {
    await chrome.storage.local.set({ [TABS_KEY]: { at: Date.now() } });
    return true;
  }
  tabsThisPanel = choice === 'once' ? 'once' : 'deny';
  return tabsThisPanel === 'once';
}

/**
 * The sites the user allowed tome to see: "always" sites plus this panel's "Allow for now" ones, each only
 * while Chrome still gives tome access to it. The companion's collection runs on these and nowhere else
 * (the tab tome was opened on through activeTab is not one of them).
 */
export async function allowedOrigins(): Promise<string[]> {
  const all = [...new Set([...(await grants()).map(g => g.origin), ...once])];
  const ok = await Promise.all(all.map(o => hasHostAccess(o)));
  return all.filter((_, i) => ok[i]);
}

/** Test hook: forget the panel's in-memory answers. */
export function resetPanelGrants() {
  once.clear();
  tabsThisPanel = null;
}
