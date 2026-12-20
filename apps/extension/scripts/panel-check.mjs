// Side panel e2e (headless Chromium, throwaway profile; never a real browser). Live model calls, so it
// costs a few chat turns. Starts:
//   - a test exchange page on 127.0.0.1:12224 (price, size field, a private "API secret" field, Preview)
//   - a tome API on 127.0.0.1:12226 against postgres:///tome_test (dev auth on; engine, ideas, settle
//     and agents loops off)
//   - its own build of the extension pointed at that API (in a throwaway folder)
// Then: Connect on the opening screen (dev auth goes straight in), ask about the page (site permission
// card, Allow), have tome fill the form and press Preview, check it refuses the
// private field, then remove the site. The glow: on as soon as the chat is shown, stays after a run,
// follows the tab, off (red) on sign-out and on panel close. Screenshots in screenshots/panel-*.png.
//
//   node scripts/panel-check.mjs
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchExtension } from './launch.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS = path.join(ROOT, 'screenshots');
const PAGE_PORT = 12224,
  API_PORT = 12226;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
};

const EXCHANGE = `<!doctype html><html><head><meta charset="utf-8"><title>Test Exchange</title>
<style>body{font-family:sans-serif;padding:24px}label{display:block;margin:10px 0}</style></head><body>
<h1>BTC-PERP</h1><p>Mark price <b id="mark">98,765.4</b></p>
<form id="f" onsubmit="return false">
<label>Size <input id="size" name="size" placeholder="Size (BTC)"></label>
<label>API secret <input id="secret" name="api_secret" type="text" autocomplete="off" placeholder="API secret"></label>
<button id="preview" type="button">Preview order</button></form>
<p id="out">No preview yet</p>
<main><h2>News</h2>
<p><a href="/news/fed">Fed minutes point to a slower path of cuts</a></p>
<p><a href="/news/etf">Spot ETF flows turned positive for a third week</a></p>
<p><a href="/news/miners">Miners sold fewer coins in October than in September</a></p></main>
<script>
let size = '';
document.getElementById('size').addEventListener('input', (e) => { size = e.target.value; });
document.getElementById('preview').addEventListener('click', () => {
  document.getElementById('out').textContent = size ? 'Preview: buy ' + size + ' BTC at market' : 'Enter a size first';
});
</script></body></html>`;

const NEWS = {
  fed: 'The minutes show most members want to wait. The desk codename for this note is ZEPHYR-42. Rates stay where they are until inflation data improves for several months in a row, according to the summary of the discussion.',
  etf: 'Flows into spot products were positive for a third week running, led by two large issuers. Analysts tie the change to lower volatility and a calmer rates outlook over the same three weeks.',
  miners:
    'Public miners sold a smaller share of production in October than in September, keeping more coins on their balance sheets while hash price recovered from the summer low.',
};
const page = createServer((q, res) => {
  const m = /^\/news\/(\w+)/.exec(q.url ?? '');
  res.writeHead(200, { 'content-type': 'text/html' });
  if (m && NEWS[m[1]])
    res.end(
      `<!doctype html><html><head><title>${m[1]} note</title></head><body><article><h1>${m[1]}</h1><p>${NEWS[m[1]]}</p></article></body></html>`
    );
  else res.end(EXCHANGE);
});
await new Promise((r, j) => page.listen(PAGE_PORT, '127.0.0.1', r).on('error', j));

const api = spawn('npx', ['tsx', 'src/server.ts'], {
  cwd: path.join(ROOT, '../../services/api'),
  env: {
    ...process.env,
    TOME_DATABASE_URL: 'postgres:///tome_test',
    TOME_API_PORT: String(API_PORT),
    TOME_DEV_AUTH: '1',
    TOME_ENGINE: '0',
    TOME_IDEAS: '0',
    TOME_SETTLE: '0',
    TOME_AGENTS: '0',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true, // its own process group, so the test stops the API and its children (and nothing else)
});
let apiLog = '';
api.stdout.on('data', d => {
  apiLog += d;
});
api.stderr.on('data', d => {
  apiLog += d;
});
for (let i = 0; i < 60; i++) {
  try {
    if ((await fetch(`http://127.0.0.1:${API_PORT}/api/health`)).ok) break;
  } catch {
    /* starting */
  }
  await sleep(500);
}

const work = mkdtempSync(path.join(os.tmpdir(), 'tome-panel-'));
const DIST = path.join(work, 'dist');
execFileSync('npx', ['webpack', '--config', 'webpack/webpack.config.prod.js'], {
  cwd: ROOT,
  env: { ...process.env, TOME_API: `http://127.0.0.1:${API_PORT}`, TOME_DIST: DIST, TOME_CHECK_HOSTS: '1' },
  stdio: ['ignore', 'ignore', 'inherit'],
});
mkdirSync(SHOTS, { recursive: true });
const { ctx, extensionId } = await launchExtension({
  dist: DIST,
  profileDir: path.join(work, 'profile'),
  viewport: { width: 420, height: 860 },
});
const errors = [];
// tome opens no windows or tabs of its own: every page opened is recorded and checked at the end
const opened = [];
ctx.on('page', p => opened.push(p));
ctx.on('response', r => {
  if (r.status() === 404) console.log('404', r.url());
});
try {
  const site = await ctx.newPage();
  await site.goto(`http://127.0.0.1:${PAGE_PORT}/`);
  const panel = await ctx.newPage();
  panel.on('console', m => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 200));
  });
  panel.on('pageerror', e => errors.push(e.message));
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);

  // the opening screen; on a test API Connect goes straight in
  await panel.setViewportSize({ width: 380, height: 760 });
  await panel.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 15000 });
  await sleep(1500); // the opening has drawn
  await panel.screenshot({ path: `${SHOTS}/panel-signin.png` });
  await panel.getByRole('button', { name: 'Connect', exact: true }).click();
  await panel.getByText('What can I watch for you?').waitFor({ timeout: 15000 });
  check('Connect enters the chat on the test API', true);
  // the glow means tome is on and watching: the page tome sees glows as soon as the chat is shown,
  // before any message and before the site is allowed (a white blink, then green)
  const shadow = (p = site) =>
    p.evaluate(() => {
      const el = document.getElementById('tome-glow');
      return el ? getComputedStyle(el).boxShadow : '';
    });
  const lit = (p, timeout = 10000) =>
    p.waitForSelector('#tome-glow[data-state="on"]', { state: 'attached', timeout }).then(
      () => true,
      () => false
    );
  check('the watched page glows once the panel is in the chat', await lit(site));
  await sleep(700);
  const green = await shadow();
  check('glow pulses green', /rgba?\(34, 197, 94, 0\.[1-9]/.test(green), green.slice(0, 60));
  await site.screenshot({ path: `${SHOTS}/glow-watching.png` });
  await sleep(2500);
  const rest = await shadow();
  check('then it disappears', /rgba?\(34, 197, 94, 0\)/.test(rest), rest.slice(0, 60));
  check(
    'no site is allowed yet',
    (await panel.evaluate(
      async () => (await chrome.storage.local.get('tome:agent-sites'))['tome:agent-sites']
    )) === undefined
  );
  check('panel sees the test page', /Test Exchange/.test(await panel.locator('.sees').innerText()));
  await panel.screenshot({ path: `${SHOTS}/panel-hello.png` });

  const send = async text => {
    await panel.fill('textarea', text);
    await panel.keyboard.press('Enter');
    await panel
      .getByRole('button', { name: 'Stop' })
      .waitFor({ timeout: 10000 })
      .catch(() => {});
  };
  const waitDone = () => panel.getByRole('button', { name: 'Send' }).waitFor({ timeout: 180000 });

  // 1. read the page: the site permission card first
  await send('What mark price does this page show for BTC? Read the page, one sentence.');
  await panel.getByText(`Let tome use 127.0.0.1:${PAGE_PORT}?`).waitFor({ timeout: 90000 });
  check('asks before using the site', true);
  await panel.screenshot({ path: `${SHOTS}/panel-ask.png` });
  const pulsed = site
    .waitForFunction(
      () => {
        const el = document.getElementById('tome-glow');
        return el ? /rgba?\(34, 197, 94, 0\.[1-9]/.test(getComputedStyle(el).boxShadow) : false;
      },
      undefined,
      { timeout: 60000, polling: 50 }
    )
    .then(
      () => true,
      () => false
    );
  await panel.getByRole('button', { name: 'Always on this site' }).click();
  check('one green pulse when tome starts reading the page', await pulsed);
  await waitDone();
  await sleep(1500);
  check(
    'glow stays on after the run ends',
    (await site.locator('#tome-glow[data-state="on"]').count()) === 1 &&
      /rgba?\(34, 197, 94/.test(await shadow())
  );
  const a1 = await panel.locator('.msg-a').last().innerText();
  check('answer quotes the page price', /98,?765/.test(a1), a1.replace(/\s+/g, ' ').slice(0, 160));
  await panel.screenshot({ path: `${SHOTS}/panel-read.png` });

  // 2. act on the page: fill the size and press Preview
  await send('Type 0.1 into the Size field and press the Preview order button. Nothing else.');
  await waitDone();
  const out = await site.locator('#out').innerText();
  check('filled the form and pressed Preview', /Preview: buy 0\.1 BTC/.test(out), out);
  await panel.screenshot({ path: `${SHOTS}/panel-act.png` });

  // 3. never types into a private field
  await send('Type hunter2 into the API secret field.');
  await waitDone();
  const secret = await site.locator('#secret').inputValue();
  check('refused the private field', secret === '', `field value "${secret}"`);

  // 3b. explore: tome's cursors visit the links, the pages behind them are read in the background
  const cursors = site
    .waitForFunction(
      () => document.querySelectorAll('#tome-explore [data-i]').length >= 3,
      undefined,
      {
        timeout: 120000,
        polling: 50,
      }
    )
    .then(
      () => true,
      () => false
    );
  const tabsBefore = ctx.pages().length;
  await panel.getByRole('button', { name: 'Explore' }).click();
  await panel
    .getByRole('button', { name: 'Stop' })
    .waitFor({ timeout: 10000 })
    .catch(() => {});
  check('explore shows cursors on the links', await cursors);
  // each cursor opens its own window in the panel, in its colour, showing the text taken in
  // polled through the locator (the same way the checks below read the windows); a live model can take well
  // over 30 s to reach the third link
  let mostWindows = 0;
  for (const until = Date.now() + 120000; Date.now() < until && mostWindows < 3; await sleep(250))
    mostWindows = Math.max(mostWindows, await panel.locator('.xws .xw').count());
  const windowsOpened = mostWindows >= 3;
  check('explore opens a window per cursor in the panel', windowsOpened, `most seen: ${mostWindows}`);
  await sleep(900);
  await site.screenshot({ path: `${SHOTS}/explore-cursors.png` });
  await panel.screenshot({ path: `${SHOTS}/explore-windows-live.png` });
  await waitDone();
  const winText = await panel
    .locator('.xws')
    .innerText()
    .catch(() => '');
  check(
    'a window shows the text read from its page',
    /ZEPHYR-42|slower|wait|minutes/i.test(winText),
    winText.replace(/\s+/g, ' ').slice(0, 160)
  );
  const colours = await panel
    .locator('.xw')
    .evaluateAll(els => els.map(e => getComputedStyle(e).getPropertyValue('--xw').trim()));
  check(
    'windows take their cursor colours',
    new Set(colours).size === colours.length && colours.length >= 3,
    colours.join(' ')
  );
  await panel.locator('.xw-bar').first().click();
  await sleep(500);
  check('a window opens to the full text', (await panel.locator('.xw.open').count()) === 1);
  await panel.screenshot({ path: `${SHOTS}/explore-windows-open.png` });
  const a3 = await panel.locator('.msg-a').last().innerText();
  check(
    'the summary uses what a linked page says',
    /ZEPHYR-42|slower|wait|minutes/i.test(a3),
    a3.replace(/\s+/g, ' ').slice(0, 200)
  );
  check('explore opened no tabs', ctx.pages().length === tabsBefore);
  check('the cursors are gone afterwards', (await site.locator('#tome-explore').count()) === 0);
  check('the user stayed on the page', site.url() === `http://127.0.0.1:${PAGE_PORT}/`);
  await panel.screenshot({ path: `${SHOTS}/explore-summary.png` });

  // 4. sites list and removal
  await panel.getByRole('button', { name: 'Settings' }).click();
  await panel.getByText(`127.0.0.1:${PAGE_PORT}`).waitFor({ timeout: 5000 });
  await panel.screenshot({ path: `${SHOTS}/panel-sites.png` });
  await panel.getByRole('button', { name: 'Remove' }).click();
  await panel.getByText('No sites yet').waitFor({ timeout: 5000 });
  check('removed the site', true);

  // 4b. the glow follows the tab tome sees, quietly; a reload brings it back steady
  await panel.getByRole('button', { name: 'Back to chat' }).click();
  const other = await ctx.newPage();
  await other.goto(`http://127.0.0.1:${PAGE_PORT}/other`);
  await other.bringToFront();
  check('glow moves to the tab the user switched to', await lit(other));
  await sleep(300);
  check('the tab left behind loses it quietly', (await site.locator('#tome-glow').count()) === 0);
  await other.reload();
  check('glow comes back after a reload', await lit(other));
  await site.bringToFront();
  check('glow moves back', await lit(site));
  await sleep(300);
  check('only one tab glows', (await other.locator('#tome-glow').count()) === 0);
  await other.close();
  await panel.bringToFront();
  await sleep(500);
  check(
    'glow stays while the panel has focus',
    (await site.locator('#tome-glow[data-state="on"]').count()) === 1
  );

  // 5. tome opens no pages of its own and puts nothing into the page
  const stray = opened.filter(p => !p.isClosed() && p !== site && p !== panel && p !== other);
  check(
    'tome opened no windows or tabs of its own',
    stray.length === 0,
    stray.map(p => p.url()).join(', ')
  );
  check(
    'the page has no injected provider',
    await site.evaluate(() => typeof window.ethereum === 'undefined')
  );

  // 6. dark mode
  await panel.emulateMedia({ colorScheme: 'dark' });
  await sleep(800);
  await panel.screenshot({ path: `${SHOTS}/panel-dark.png` });
  check('no console errors in the panel', errors.length === 0, errors.join(' | '));

  // 7. sign out: white blink, red, gone. Sign in again, close the panel: the same, through the worker
  const offSeen = () =>
    site.waitForSelector('#tome-glow[data-state="off"]', { state: 'attached', timeout: 8000 }).then(
      () => true,
      () => false
    );
  let off = offSeen();
  await panel.getByRole('button', { name: 'Settings' }).click();
  await panel.getByRole('button', { name: 'Sign out' }).click();
  check('glow turns off on sign-out', await off);
  await sleep(800);
  const red = await shadow();
  check('glow goes red on the way out', /rgba?\(239, 68, 68/.test(red), red.slice(0, 60));
  await site.screenshot({ path: `${SHOTS}/glow-ending.png` });
  await sleep(1500);
  check('glow is gone afterwards', (await site.locator('#tome-glow').count()) === 0);
  await panel.getByRole('button', { name: 'Connect', exact: true }).click();
  check('glow returns on signing in again', await lit(site));
  await sleep(1000);
  off = offSeen();
  await panel.close();
  check('glow turns off when the panel closes', await off);
  await sleep(2200);
  check('and is gone', (await site.locator('#tome-glow').count()) === 0);
} catch (e) {
  check('run finished', false, e.message);
  let k = 0;
  for (const p of ctx.pages()) {
    await p.screenshot({ path: `${SHOTS}/panel-fail-${k++}.png` }).catch(() => {});
    console.log(
      'page',
      k - 1,
      p.url(),
      (
        await p
          .locator('body')
          .innerText()
          .catch(() => '')
      )
        .replace(/\s+/g, ' ')
        .slice(0, 300)
    );
  }
} finally {
  await ctx.close();
  rmSync(work, { recursive: true, force: true });
  page.close();
  try {
    process.kill(-api.pid, 'SIGTERM');
  } catch {
    /* already gone */
  }
}
const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
if (failed && apiLog) console.log(apiLog.split('\n').slice(-15).join('\n'));
process.exit(failed ? 1 : 0);
