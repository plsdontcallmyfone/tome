// Watching and collecting check (headless Chromium, throwaway profile; never a real browser).
// A mock tome API on 127.0.0.1:12225 (consent, program state, contributions) and a test exchange page on
// 12224, reached two ways: http://127.0.0.1:12224 is a site the user allowed (the check build grants Chrome
// access to 127.0.0.1 and tome's site list holds it), http://localhost:12224 is a site never allowed.
//
//   node scripts/collect-check.mjs        (screenshots in $SHOTS or screenshots/collect-*.png)
//
// Covers, per state: the panel open on an allowed site shows the watching glow; with Teach tome off it
// collects nothing; with it on the panel says "Collecting", the page script runs, and batches arrive with
// pointer samples, element kinds, pairs and a clean path, never a typed value; Pause stops it at once and
// shows paused; a site never allowed shows no glow and no collection; consent withdrawn stops it; closing
// the panel ends the glow (red, then gone) and the capture.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchExtension } from './launch.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS = process.env.SHOTS || path.join(ROOT, 'screenshots');
const API_PORT = 12225,
  SITE_PORT = 12224;
const API = `http://127.0.0.1:${API_PORT}`;
const ALLOWED = `http://127.0.0.1:${SITE_PORT}`;
const OTHER = `http://localhost:${SITE_PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
};

// ---- the test exchange ----
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>BTC/USDC perp | Test Exchange</title>
<style>body{font-family:sans-serif;margin:0;padding:24px;display:grid;grid-template-columns:640px 280px;gap:24px}
#tv-chart canvas{background:#eef;display:block}.mark{font-size:28px;display:inline-block;padding:8px}
form{display:grid;gap:8px;padding:12px;border:1px solid #ccc}input{padding:8px}</style></head><body>
<section><div id="tv-chart"><canvas width="640" height="320"></canvas></div>
<p>Last price <span class="mark">97,412.5</span></p>
<p>Funding on SOL-PERP turned negative overnight. Traders also watch $WIF and ETH-USD.</p></section>
<aside><form class="order-form"><label>Size <input name="size" type="text"></label>
<label>Note <input name="pw" type="password"></label><button type="button">Buy</button></form></aside>
</body></html>`;
const site = createServer((q, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(PAGE);
});
await new Promise((r, j) => site.listen(SITE_PORT, '127.0.0.1', r).on('error', j));

// ---- the mock API ----
const mock = { consent: false, enabled: true, batches: [], refused: 0 };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, API);
  let raw = '';
  for await (const c of req) raw += c;
  const send = (status, v) => {
    res.writeHead(status, {
      'content-type': 'application/json',
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
    });
    res.end(JSON.stringify(v));
  };
  if (req.method === 'OPTIONS') return send(204, {});
  const p = url.pathname;
  if (p === '/api/health') return send(200, { ok: true, devAuth: true });
  if (p === '/api/me') return send(200, { user: { id: 'u-owner', username: 'owner' } });
  if (p === '/api/consent')
    return send(200, { consent: mock.consent ? { active: true } : null, current: mock.consent });
  if (p === '/api/incentives')
    return send(200, {
      pool: null,
      weights: { activity: 1 },
      week: {},
      capture: { enabled: mock.enabled, sampleMs: 100, flushSecs: 5, maxPoints: 600, maxPairs: 20 },
    });
  if (p === '/api/contributions') {
    if (!mock.consent) {
      mock.refused++;
      return send(409, { error: 'Turn on Teach tome on the Data page first.' });
    }
    mock.batches.push({ at: Date.now(), raw, body: JSON.parse(raw) });
    return send(200, { id: 'c' + mock.batches.length, receipt: 'sha256:' + '0'.repeat(64) });
  }
  if (p === '/api/chats') return send(200, []);
  if (p === '/api/trades') return send(200, { trades: [] });
  return send(200, {});
});
await new Promise((r, j) => server.listen(API_PORT, '127.0.0.1', r).on('error', j));

// ---- a check build pointed at the mock ----
const work = mkdtempSync(path.join(os.tmpdir(), 'tome-collect-'));
const dist = path.join(work, 'dist');
execFileSync('npx', ['webpack', '--config', 'webpack/webpack.config.prod.js'], {
  cwd: ROOT,
  env: { ...process.env, TOME_API: API, TOME_DIST: dist, TOME_CHECK_HOSTS: '1' },
  stdio: ['ignore', 'ignore', 'inherit'],
});
mkdirSync(SHOTS, { recursive: true });
const { ctx, sw, extensionId } = await launchExtension({
  dist,
  profileDir: path.join(work, 'profile'),
  viewport: { width: 1200, height: 800 },
});
const PANEL = `chrome-extension://${extensionId}/sidepanel.html`;
const errors = [];
// the extension's worker may be restarted by Chrome between calls: use the current one, and retry once
const inWorker = async (fn, arg) => {
  for (let i = 0; ; i++) {
    const w = ctx.serviceWorkers().at(-1) ?? sw;
    try {
      return await w.evaluate(fn, arg);
    } catch (e) {
      if (i >= 3) throw e;
      await sleep(700);
    }
  }
};

// tome's site list holds the allowed origin as an "always" site; the never-allowed one is not in it
await inWorker(
  async o =>
    chrome.storage.local.set({
      'tome:agent-sites': { [o]: { origin: o, grant: 'always', at: Date.now() } },
    }),
  ALLOWED
);

const tabIdOf = prefix =>
  inWorker(
    async u => (await chrome.tabs.query({})).find(t => t.url?.startsWith(u))?.id ?? null,
    prefix
  );
// whether the capture runs in a tab: read in the extension's isolated world, where the page script lives
const capturing = async prefix => {
  const id = await tabIdOf(prefix);
  if (!id) return null;
  return inWorker(async tabId => {
    try {
      const [r] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => Boolean(window.__tomeCapture),
      });
      return r.result;
    } catch {
      return 'no access';
    }
  }, id);
};
const glow = page =>
  page.evaluate(() => document.getElementById('tome-glow')?.dataset.state ?? 'none');
const line = panel =>
  panel
    .locator('.collect')
    .getAttribute('data-state')
    .catch(() => null);
const openPanel = async () => {
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 360, height: 760 });
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(PANEL);
  const connect = p.getByRole('button', { name: 'Connect', exact: true });
  const first = await Promise.race([
    connect.waitFor({ timeout: 15000 }).then(() => 'connect'),
    p
      .getByText('What can I watch for you?')
      .waitFor({ timeout: 15000 })
      .then(() => 'chat'),
  ]).catch(() => null);
  if (first === 'connect') await connect.click();
  try {
    await p.getByText('What can I watch for you?').waitFor({ timeout: 10000 });
  } catch (e) {
    await p.screenshot({ path: path.join(SHOTS, 'collect-failed-open.png') });
    throw new Error(
      `the panel did not reach the chat: ${(await p.locator('body').innerText()).slice(0, 200)}`
    );
  }
  return p;
};
const moveOver = async (page, sel) => {
  const b = await page.locator(sel).boundingBox();
  for (let i = 0; i < 6; i++) {
    await page.mouse.move(b.x + (b.width * (i + 1)) / 8, b.y + b.height / 2);
    await sleep(130);
  }
};
const shot = (p, name) => p.screenshot({ path: path.join(SHOTS, `collect-${name}.png`) });

let panel;
try {
  const ex = await ctx.newPage();
  await ex.goto(`${ALLOWED}/trade/BTC?ref=secret-ref#frag`);
  await ex.locator('input[name=size]').fill('4242.42');
  await ex.locator('input[name=pw]').fill('hunter2-private');

  // 1. Teach tome off: watching (glow), not collecting
  panel = await openPanel();
  await panel.locator('.collect').waitFor({ timeout: 10000 });
  await sleep(800);
  check('consent off: the panel says it is not collecting', (await line(panel)) === 'consent');
  check('consent off: tome still watches the allowed tab (glow on)', (await glow(ex)) === 'on');
  check('consent off: no capture script runs in the page', (await capturing(ALLOWED)) === false);
  await shot(panel, 'consent-off');
  await panel.close();
  await sleep(400);
  check('panel closed: the glow goes red and fades', (await glow(ex)) === 'off');
  await sleep(1800);
  check('panel closed: the glow is gone', (await glow(ex)) === 'none');

  // 2. Teach tome on: collecting on the allowed site
  mock.consent = true;
  panel = await openPanel();
  await panel.locator('.collect[data-state="collecting"]').waitFor({ timeout: 10000 });
  check(
    'consent on: the panel says Collecting on the site',
    /Collecting on 127\.0\.0\.1:12224/.test(await panel.locator('.collect').innerText())
  );
  check('consent on: the glow watches the tab', (await glow(ex)) === 'on');
  check(
    'consent on: the Sees dot is green',
    (await panel.locator('.sees .dot').count()) === 1 &&
      (await panel.locator('.sees .dot.off').count()) === 0
  );
  await sleep(500);
  check('consent on: the capture script runs in the page', (await capturing(ALLOWED)) === true);
  await ex.bringToFront();
  await moveOver(ex, '#tv-chart canvas');
  await moveOver(ex, '.mark');
  await moveOver(ex, 'input[name=size]');
  await moveOver(ex, 'input[name=pw]');
  await panel.bringToFront();
  await panel
    .locator('.collect .dot.beat')
    .waitFor({ timeout: 5000 })
    .catch(() => {});
  check(
    'the dot pulses on real captured samples',
    (await panel.locator('.collect .dot.beat').count()) === 1
  );
  await shot(panel, 'collecting');
  await ex.screenshot({ path: path.join(SHOTS, 'collect-site-watched.png') });
  const t0 = Date.now();
  while (mock.batches.length === 0 && Date.now() - t0 < 12000) await sleep(250);
  const b = mock.batches[0]?.body;
  check('a batch arrives within the flush interval', Boolean(b), `${mock.batches.length} batches`);
  if (b) {
    const kinds = new Set(b.pointer.map(p => p.over));
    check(
      'samples are normalized to the viewport',
      b.pointer.length > 0 && b.pointer.every(p => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1),
      `${b.pointer.length} samples`
    );
    check(
      'element kinds: chart, price and order form',
      kinds.has('chart') && kinds.has('price') && kinds.has('order_form'),
      [...kinds].join(',')
    );
    check(
      'pairs found on the page',
      ['BTC/USDC', 'SOL-PERP', '$WIF', 'ETH/USD'].every(x => b.pairs.includes(x)),
      b.pairs.join(',')
    );
    check('the path has no query or fragment', b.path === '/trade/BTC', b.path);
    check('origin and allowed list', b.origin === ALLOWED && b.allowedSites.includes(ALLOWED));
    check('dwell time is counted', b.dwellMs > 0, String(b.dwellMs));
    const all = mock.batches.map(x => x.raw).join('');
    check(
      'no typed value, password or query ever leaves',
      !/4242\.42|hunter2|secret-ref|frag/.test(all)
    );
    check(
      'only the batch fields are sent',
      Object.keys(b).sort().join() === 'allowedSites,dwellMs,origin,pairs,path,pointer,title'
    );
  }
  await panel.screenshot({ path: path.join(SHOTS, 'collect-collecting-counted.png') });

  // 3. Pause: stops at once
  await panel.getByRole('button', { name: 'Pause' }).click();
  await panel.locator('.collect[data-state="paused"]').waitFor({ timeout: 5000 });
  await sleep(600);
  check(
    'paused: the panel says Collection paused',
    /Collection paused/.test(await panel.locator('.collect').innerText())
  );
  check('paused: the capture script is gone from the page', (await capturing(ALLOWED)) === false);
  const nPaused = mock.batches.length;
  await ex.bringToFront();
  await moveOver(ex, '#tv-chart canvas');
  await sleep(6500);
  await panel.bringToFront();
  check(
    'paused: nothing is sent',
    mock.batches.length === nPaused,
    `${nPaused} then ${mock.batches.length}`
  );
  check(
    'paused: the pause is remembered',
    await inWorker(
      async () =>
        (await chrome.storage.local.get('tome:collect-paused'))['tome:collect-paused'] === true
    )
  );
  await shot(panel, 'paused');
  await panel.getByRole('button', { name: 'Resume' }).click();
  await panel.locator('.collect[data-state="collecting"]').waitFor({ timeout: 5000 });
  await sleep(500);
  check('resume: collecting again', (await capturing(ALLOWED)) === true);

  // 4. A site never allowed: no glow, no collection
  const other = await ctx.newPage();
  await other.goto(`${OTHER}/trade/ETH`);
  await other.bringToFront();
  await sleep(1500);
  await panel.bringToFront();
  await panel
    .locator('.collect[data-state="blocked"]')
    .waitFor({ timeout: 6000 })
    .catch(() => {});
  check(
    'not allowed: the panel says it is not collecting there',
    (await line(panel)) === 'blocked',
    await panel
      .locator('.collect')
      .innerText()
      .catch(() => '')
  );
  check('not allowed: no glow on that page', (await glow(other)) === 'none');
  check(
    'not allowed: the Sees dot is grey, not the watching green',
    (await panel.locator('.sees .dot.off').count()) === 1
  );
  check('not allowed: tome cannot run anything there', (await capturing(OTHER)) === 'no access');
  check(
    'not allowed: the allowed tab stopped capturing when left',
    (await capturing(ALLOWED)) === false
  );
  const nOther = mock.batches.length;
  await other.bringToFront();
  await moveOver(other, '#tv-chart canvas');
  await sleep(6000);
  await panel.bringToFront();
  check(
    'not allowed: nothing from it is sent',
    mock.batches.slice(nOther).every(x => x.body.origin === ALLOWED)
  );
  await shot(panel, 'not-allowed');
  await other.screenshot({ path: path.join(SHOTS, 'collect-site-not-allowed.png') });
  await other.close();
  await sleep(1500);
  await panel
    .locator('.collect[data-state="collecting"]')
    .waitFor({ timeout: 6000 })
    .catch(() => {});
  check('back on the allowed site: collecting', (await line(panel)) === 'collecting');

  // 5. Consent withdrawn: the next batch is refused and collection stops
  mock.consent = false;
  await ex.bringToFront();
  await moveOver(ex, '.mark');
  await panel.bringToFront();
  await panel
    .locator('.collect[data-state="consent"]')
    .waitFor({ timeout: 12000 })
    .catch(() => {});
  check('withdrawn: the panel stops and says so', (await line(panel)) === 'consent');
  await sleep(500);
  check('withdrawn: the capture script is gone', (await capturing(ALLOWED)) === false);
  mock.consent = true;
  await panel.reload();
  await panel.locator('.collect[data-state="collecting"]').waitFor({ timeout: 10000 });
  await sleep(600);
  check('reopened with consent: collecting', (await capturing(ALLOWED)) === true);

  // 6. Closing the panel ends watching and collecting
  await panel.close();
  await sleep(500);
  check('panel closed: the glow goes red', (await glow(ex)) === 'off');
  await sleep(600);
  check('panel closed: the capture script is stopped', (await capturing(ALLOWED)) === false);
  await sleep(1500);
  check('panel closed: the glow is gone', (await glow(ex)) === 'none');
  check(
    'no page errors',
    errors.filter(x => !/WebGL/.test(x)).length === 0,
    errors.join(' | ').slice(0, 300)
  );
} catch (e) {
  check('run finished', false, e.message.split('\n')[0]);
  try {
    await panel?.screenshot({ path: path.join(SHOTS, 'collect-failed.png') });
  } catch {}
} finally {
  await ctx.close();
  server.close();
  site.close();
  rmSync(work, { recursive: true, force: true });
}
const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
