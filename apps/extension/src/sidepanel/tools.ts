// The browser tools the model calls from the side panel. Each one finds the tab the user is looking at,
// checks the site is allowed (asking in the chat the first time), and runs a small script in the page.
import {
  EXPLORE_COLORS,
  type ExploreLive,
  type ExploreWin,
  type RunnerUi,
  type ToolCall,
  type ToolContent,
} from '@tome/ui-chat';

import { type ReadPage, pooled, readUrl } from './explore';
import {
  type ExploreLink,
  collectLinks,
  exploreEnd,
  exploreMark,
  exploreShow,
  trackPointer,
} from './explore-page';
import { glowAct, glowHide, glowShow } from './glow';
import { clickAt, pressKeys, readPage, scrollBy, typeInto, viewport } from './page-scripts';
import { fence, pageBlock } from './page-text';
import { blockedReason, ensureAllowed, mayListTabs } from './sites';

const MAX_PAGE_CHARS = 20_000;
const SHOT_MAX_W = 1280;
const SETTLE_MS = 450;

type Tab = chrome.tabs.Tab & { id: number };
let lastShot: { tabId: number; cssPerPx: number } | null = null;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const json = (v: unknown): ToolContent => JSON.stringify(v);

/** The tab the user is looking at; when focus is on an extension page, the most recently used web tab. */
export async function targetTab(tabId?: number): Promise<Tab> {
  if (tabId) return (await chrome.tabs.get(tabId)) as Tab;
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active?.id && active.url && /^https?:/.test(active.url)) return active as Tab;
  const web = (await chrome.tabs.query({}))
    .filter(t => t.id && t.url && /^https?:/.test(t.url))
    .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  if (!web[0]) throw new Error('no web page is open');
  return web[0] as Tab;
}

async function inPage<A extends unknown[], R>(
  tabId: number,
  func: (...a: A) => R,
  args: A
): Promise<R> {
  const [r] = await chrome.scripting.executeScript({
    target: { tabId },
    func: func as any,
    args: args as any,
  });
  if (!r) throw new Error('the page did not answer');
  return r.result as R;
}

function waitLoad(tabId: number, ms = 15_000): Promise<void> {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(t);
      chrome.tabs.onUpdated.removeListener(l);
      resolve();
    };
    const l = (id: number, info: chrome.tabs.TabChangeInfo) => {
      if (id === tabId && info.status === 'complete') done();
    };
    const t = setTimeout(done, ms);
    chrome.tabs.onUpdated.addListener(l);
  });
}

const host = (url?: string) => {
  try {
    return new URL(url ?? '').host;
  } catch {
    return '';
  }
};
async function shot(tab: Tab, ui: RunnerUi): Promise<ToolContent> {
  if (!tab.active) {
    await chrome.tabs.update(tab.id, { active: true });
    await sleep(300);
  }
  // the glow is tome's own mark, not part of the page: keep it out of the picture
  await glowHide(tab.id);
  let dataUrl: string;
  try {
    dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 75 });
  } catch (e) {
    // Chrome lets an extension capture a tab only with access to every site (tome does not ask for
    // that) or activeTab: the user opened tome from its icon or shortcut while on this tab
    if (/all_urls|activeTab/.test((e as Error).message))
      throw new Error(
        'Chrome lets tome take a screenshot of this tab only after the user opens tome from its toolbar icon or shortcut while on it; use page_read instead'
      );
    throw e;
  } finally {
    await glowShow(tab.id);
  }
  const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const scale = Math.min(1, SHOT_MAX_W / bmp.width);
  const w = Math.round(bmp.width * scale),
    h = Math.round(bmp.height * scale);
  const canvas = new OffscreenCanvas(w, h);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.75 });
  const b64 = await new Promise<string>(res => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(',')[1] ?? '');
    fr.readAsDataURL(blob);
  });
  const vp = await inPage(tab.id, viewport, []);
  lastShot = { tabId: tab.id, cssPerPx: vp.w / w };
  ui.note(host(tab.url));
  return [
    {
      type: 'text',
      text: `Screenshot of ${host(tab.url)} ("${tab.title ?? ''}"), ${w} x ${h} pixels. For click by position, use x and y in this image's pixels.`,
    },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64 } },
  ];
}

export async function runBrowserTool(
  call: ToolCall,
  ui: RunnerUi
): Promise<{ content: ToolContent; isError?: boolean }> {
  const i = call.input ?? {};
  try {
    if (call.name === 'tabs') {
      if (i.action === 'list') {
        // every tab's title and address goes to the model only after the user allows it (asked once)
        if (!(await mayListTabs(ui))) {
          const t = await targetTab();
          return {
            content: json({
              tabs: [{ tabId: t.id, title: t.title, url: t.url, active: true }],
              note: 'The user has not allowed tome to see their other tabs, so only the tab they are on is listed.',
            }),
          };
        }
        const tabs = await chrome.tabs.query({ currentWindow: true });
        return {
          content: json(
            tabs
              .filter(t => t.url && /^https?:/.test(t.url))
              .map(t => ({ tabId: t.id, title: t.title, url: t.url, active: t.active }))
          ),
        };
      }
      if (i.action === 'open') {
        const why = blockedReason(i.url);
        if (why) throw new Error(why);
        const t = await chrome.tabs.create({ url: i.url, active: true });
        if (t.id !== undefined) {
          await waitLoad(t.id);
          await glowAct(t.id);
        }
        ui.note(host(i.url));
        return { content: json({ ok: true, tabId: t.id }) };
      }
      if (i.action === 'switch' && i.tabId) {
        await chrome.tabs.update(i.tabId, { active: true });
        return { content: json({ ok: true }) };
      }
      throw new Error('tabs needs action list, open (with url) or switch (with tabId)');
    }

    const tab = await targetTab(call.name === 'page_read' ? i.tabId : undefined);
    if (call.name === 'navigate') {
      if (i.url) {
        const why = blockedReason(i.url);
        if (why) throw new Error(why);
        await chrome.tabs.update(tab.id, { url: i.url });
      } else if (i.action === 'back') await chrome.tabs.goBack(tab.id);
      else if (i.action === 'forward') await chrome.tabs.goForward(tab.id);
      else await chrome.tabs.reload(tab.id);
      await waitLoad(tab.id);
      await glowAct(tab.id);
      const t = await chrome.tabs.get(tab.id);
      ui.note(host(t.url));
      return { content: json({ ok: true, url: t.url, title: t.title }) };
    }

    await ensureAllowed(tab.url, ui);
    await glowAct(tab.id);
    ui.note(host(tab.url));
    switch (call.name) {
      case 'page_read': {
        const p = await inPage(tab.id, readPage, [null, MAX_PAGE_CHARS]);
        return { content: pageBlock(p) };
      }
      case 'find': {
        const p = await inPage(tab.id, readPage, [String(i.query ?? ''), 4000]);
        return {
          content: pageBlock(p, p.text ? undefined : `Nothing on the page matches "${i.query}".`),
        };
      }
      case 'screenshot':
        return { content: await shot(tab, ui) };
      case 'click': {
        let x: number | null = null,
          y: number | null = null;
        if (!i.ref && typeof i.x === 'number' && typeof i.y === 'number') {
          const f = lastShot?.tabId === tab.id ? lastShot.cssPerPx : 1;
          x = i.x * f;
          y = i.y * f;
        }
        const r = await inPage(tab.id, clickAt, [i.ref ?? null, x, y]);
        if (!r.ok) throw new Error(r.error);
        await sleep(SETTLE_MS);
        if (r.what) ui.note(`"${r.what}"`);
        return { content: json({ ok: true, clicked: r.what }) };
      }
      case 'type': {
        const r = await inPage(tab.id, typeInto, [
          String(i.ref),
          String(i.text ?? ''),
          Boolean(i.submit),
        ]);
        if (!r.ok) throw new Error(r.error);
        await sleep(SETTLE_MS);
        return { content: json({ ok: true }) };
      }
      case 'key': {
        await inPage(tab.id, pressKeys, [String(i.keys ?? '')]);
        await sleep(SETTLE_MS);
        return { content: json({ ok: true }) };
      }
      case 'explore': {
        // the pointer tracker goes in only now, while Explore runs (cursors start from the pointer if it
        // moves over the page, else from the middle); nothing is left running on watched pages
        await inPage(tab.id, trackPointer, []).catch(() => {});
        const links = await inPage(tab.id, collectLinks, [
          i.focus ? String(i.focus) : null,
          Number(i.max ?? 6),
        ]);
        if (links.length === 0) throw new Error('no links worth visiting on this page');
        await inPage(tab.id, exploreShow, [links.map(l => ({ x: l.x, y: l.y })), EXPLORE_COLORS]);
        // one window per cursor in the panel: it opens when its cursor lands and shows the exact text read
        const wins: ExploreWin[] = links.map(l => ({ url: l.url, link: l.text, state: 'flying' }));
        const show = () => ui.live?.({ windows: wins.map(w => ({ ...w })) } satisfies ExploreLive);
        show();
        // a fast page must not beat its cursor: a result is shown once the cursor has landed
        const t0 = Date.now();
        const landed = (n: number) => sleep(Math.max(0, t0 + 1300 + n * 170 - Date.now()));
        const read = await pooled(links, 4, async (l, n) => {
          let done = false;
          void landed(n).then(() => {
            if (done) return;
            wins[n].state = 'reading';
            show();
          });
          let r: { link: ExploreLink; page: ReadPage | null; error: string | null };
          try {
            r = { link: l, page: await readUrl(l.url), error: null };
          } catch (e) {
            r = { link: l, page: null, error: (e as Error).message };
          }
          await landed(n);
          done = true;
          wins[n] = r.page
            ? { ...wins[n], state: 'read', title: r.page.title, text: r.page.text }
            : { ...wins[n], state: 'skipped', error: r.error ?? undefined };
          show();
          void inPage(tab.id, exploreMark, [n, Boolean(r.page)]).catch(() => {});
          return r;
        });
        // leave the last marks on screen for a moment, then take the cursors away
        await sleep(1100);
        await inPage(tab.id, exploreEnd, []).catch(() => {});
        const ok = read.filter(r => r.page);
        ui.note(`${ok.length} of ${read.length} pages read`);
        const blocks = read.map(r =>
          r.page
            ? pageBlock(
                { ...r.page, truncated: false, selection: '' },
                `Link "${fence(r.link.text)}":`
              )
            : `Link "${fence(r.link.text)}" (${fence(r.link.url)}) could not be read: ${r.error}.`
        );
        return {
          content:
            `Explored ${read.length} links from ${host(tab.url)}; ${ok.length} could be read. ` +
            "Read without the user's sign-in, so only public content is here.\n\n" +
            blocks.join('\n\n'),
        };
      }
      case 'scroll': {
        const r = await inPage(tab.id, scrollBy, [
          String(i.direction ?? 'down'),
          Number(i.pages ?? 1),
          i.ref ?? null,
        ]);
        if (!r.ok) throw new Error(r.error);
        return { content: json({ ok: true }) };
      }
      default:
        throw new Error(`unknown browser tool ${call.name}`);
    }
  } catch (e) {
    const msg = (e as Error).message;
    ui.note(msg.length > 80 ? msg.slice(0, 79) + '...' : msg);
    return { content: json({ error: msg }), isError: true };
  }
}
