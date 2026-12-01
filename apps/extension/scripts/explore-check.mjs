// Explore windows check, no model needed (headless Chromium, throwaway profile; never a real browser).
// A mock tome API on 127.0.0.1:12228 plays the model: it asks the panel to run `explore`, then answers.
// A test site on 12229 has seven news links (one slow, one missing). The real extension runs the tool:
// cursors on the page, one window per cursor in the panel, in the cursor's colour, showing the text read.
//
//   node scripts/explore-check.mjs        (screenshots in screenshots/explore-*.png)
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchExtension } from './launch.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS = path.join(ROOT, 'screenshots');
const API_PORT = 12228,
  SITE_PORT = 12229;
const API = `http://127.0.0.1:${API_PORT}`;
const SITE = `http://127.0.0.1:${SITE_PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
};

// ---- the test site ----
const NEWS = {
  fed: [
    'Fed minutes point to a slower path of cuts',
    'The minutes show most members want to wait. The desk codename for this note is ZEPHYR-42. Rates stay where they are until inflation data improves for several months in a row, according to the summary of the discussion. Two members asked for a faster path and were outvoted.',
  ],
  etf: [
    'Spot ETF flows turned positive for a third week',
    'Flows into spot products were positive for a third week running, led by two large issuers. Analysts tie the change to lower volatility and a calmer rates outlook over the same three weeks.',
  ],
  miners: [
    'Miners sold fewer coins in October than in September',
    'Public miners sold a smaller share of production in October than in September, keeping more coins on their balance sheets while hash price recovered from the summer low.',
  ],
  funding: [
    'Perp funding flipped negative on three majors',
    'Funding on the three largest perpetual markets turned negative over the weekend as open interest fell. Shorts now pay longs on each of them, the first time since August.',
  ],
  options: [
    'Options desks see demand for December puts',
    'Desks report steady buying of December puts below spot, with skew at its widest in two months. Call open interest is flat.',
  ],
  slow: [
    'Stablecoin supply reached a new high',
    'Total stablecoin supply rose for a ninth straight week and reached a new high, with most of the growth on two chains.',
  ],
  gone: ['Exchange reserves fell again', ''],
};
const HOME = `<!doctype html><html><head><meta charset="utf-8"><title>Test Markets</title>
<style>body{font-family:sans-serif;padding:24px;max-width:720px}main p{margin:14px 0}</style></head><body>
<h1>Markets today</h1><main><h2>News</h2>
${Object.entries(NEWS)
  .map(([k, [t]]) => `<p><a href="/news/${k}">${t}</a></p>`)
  .join('\n')}
</main></body></html>`;
const site = createServer(async (q, res) => {
  const m = /^\/news\/(\w+)/.exec(q.url ?? '');
  if (m?.[1] === 'gone') {
    res.writeHead(404, { 'content-type': 'text/html' });
    return res.end('<!doctype html><title>Not found</title><p>Not found</p>');
  }
  if (m?.[1] === 'slow') await sleep(2500);
  res.writeHead(200, { 'content-type': 'text/html' });
  if (m && NEWS[m[1]])
    res.end(
      `<!doctype html><html><head><title>${NEWS[m[1]][0]}</title></head><body><nav>Home Markets</nav><article><h1>${NEWS[m[1]][0]}</h1><p>${NEWS[m[1]][1]}</p></article></body></html>`
    );
  else res.end(HOME);
});
await new Promise((r, j) => site.listen(SITE_PORT, '127.0.0.1', r).on('error', j));

// ---- the mock API: one chat turn that runs explore, then a summary ----
const seen = { toolResult: '' };
const api = createServer(async (req, res) => {
  const url = new URL(req.url, API);
  let raw = '';
  for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {};
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  const send = (status, v) => {
    res.writeHead(status, { 'content-type': 'application/json', ...cors });
    res.end(JSON.stringify(v));
  };
  const sse = events => {
    res.writeHead(200, { 'content-type': 'text/event-stream', ...cors });
    for (const [ev, data] of events) res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
    res.end();
  };
  if (req.method === 'OPTIONS') return send(204, {});
  if (url.pathname === '/api/health') return send(200, { ok: true, devAuth: true });
  if (url.pathname === '/api/me') return send(200, { user: { id: 'u-owner', username: 'owner' } });
  if (url.pathname === '/api/chats') return send(200, { chats: [] });
  if (url.pathname === '/api/chat' && req.method === 'POST')
    return sse([
      ['chat', { chatId: 'c-explore' }],
      ['tool_request', { calls: [{ id: 'tu-1', name: 'explore', input: { max: 8 } }] }],
    ]);
  if (url.pathname === '/api/chat/c-explore/tool-results') {
    const c = body.results?.[0]?.content;
    seen.toolResult = typeof c === 'string' ? c : JSON.stringify(c);
    return sse([
      ['text', 'The linked notes lean cautious: the Fed minutes (ZEPHYR-42) point to waiting.'],
    ]);
  }
  return send(200, {});
});
await new Promise((r, j) => api.listen(API_PORT, '127.0.0.1', r).on('error', j));

// ---- a build of the extension that talks to the mock ----
const work = mkdtempSync(path.join(os.tmpdir(), 'tome-explore-'));
const dist = path.join(work, 'dist');
execFileSync('npx', ['webpack', '--config', 'webpack/webpack.config.prod.js'], {
  cwd: ROOT,
  env: { ...process.env, TOME_API: API, TOME_DIST: dist, TOME_CHECK_HOSTS: '1' },
  stdio: ['ignore', 'ignore', 'inherit'],
});
mkdirSync(SHOTS, { recursive: true });
const { ctx, extensionId } = await launchExtension({
  dist,
  profileDir: path.join(work, 'profile'),
  viewport: { width: 1100, height: 760 },
});
const errors = [];
try {
  const pagesBefore = ctx.pages().length;
  const tab = await ctx.newPage();
  await tab.goto(SITE + '/');
  await tab.mouse.move(520, 120);
  const panel = await ctx.newPage();
  await panel.setViewportSize({ width: 380, height: 900 });
  panel.on('pageerror', e => errors.push(e.message));
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.getByRole('button', { name: 'Connect', exact: true }).click();
  await panel.getByRole('button', { name: 'Explore' }).waitFor({ timeout: 15000 });
  await panel.getByRole('button', { name: 'Explore' }).click();
  await panel.getByRole('button', { name: 'Always on this site' }).click({ timeout: 15000 });

  const cursors = await tab
    .waitForFunction(
      () => document.querySelectorAll('#tome-explore [data-i]').length >= 6,
      undefined,
      { timeout: 15000, polling: 50 }
    )
    .then(
      () => true,
      () => false
    );
  check('cursors fly out on the page', cursors);
  const noWindowsYet = (await panel.locator('.xw').count()) === 0;
  check('no window before a cursor has landed', noWindowsYet);
  await sleep(1500);
  await tab.screenshot({ path: `${SHOTS}/explore-page.png` });
  await panel.screenshot({ path: `${SHOTS}/explore-panel-live.png` });
  const reading = await panel
    .locator('.xw.reading')
    .first()
    .waitFor({ timeout: 8000 })
    .then(
      () => true,
      () => false
    );
  await panel.screenshot({ path: `${SHOTS}/explore-panel-reading.png` });
  check('the slow page shows as reading while it loads', reading);

  await panel.getByText('The linked notes lean cautious').waitFor({ timeout: 30000 });
  await sleep(2800); // let the take-in finish
  const n = await panel.locator('.xw').count();
  check('one window per cursor', n === 7, `${n} windows`);
  check('the missing page is marked skipped', (await panel.locator('.xw.skipped').count()) === 1);
  const fed = panel.locator('.xw', { hasText: 'Fed minutes' });
  const fedText = await fed.locator('.xw-text').innerText();
  check(
    'a window shows the exact text tome took in',
    fedText.includes('ZEPHYR-42') && seen.toolResult.includes('ZEPHYR-42')
  );
  const colours = await panel
    .locator('.xw')
    .evaluateAll(els => els.map(e => getComputedStyle(e).getPropertyValue('--xw').trim()));
  check('each window has its own cursor colour', new Set(colours).size === 7, colours.join(' '));
  check(
    'the page was not navigated or clicked',
    tab.url() === SITE + '/' && ctx.pages().length === pagesBefore + 2
  );
  check('the cursors are gone afterwards', (await tab.locator('#tome-explore').count()) === 0);
  await panel.locator('.msg-a').last().scrollIntoViewIfNeeded();
  await panel.screenshot({ path: `${SHOTS}/explore-panel-done.png` });
  await fed.locator('.xw-bar').click();
  await sleep(500);
  check('a window opens to show all of its text', (await panel.locator('.xw.open').count()) === 1);
  await fed.scrollIntoViewIfNeeded();
  await panel.screenshot({ path: `${SHOTS}/explore-panel-open.png` });
  const over = await panel.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  check('no sideways scroll in the panel', !over);
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
} finally {
  await ctx.close();
  site.close();
  api.close();
  rmSync(work, { recursive: true, force: true });
}
const bad = results.filter(r => !r.ok).length;
console.log(`\n${results.length - bad}/${results.length} passed`);
process.exit(bad ? 1 : 0);
