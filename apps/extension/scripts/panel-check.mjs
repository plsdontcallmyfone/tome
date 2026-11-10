// Side panel e2e (headless Chromium, throwaway profile; never a real browser). Live model calls, so it
// costs a few chat turns. Starts:
//   - a test exchange page on 127.0.0.1:12224 (price, size field, a private "API secret" field, Preview)
//   - a tome API on 127.0.0.1:12226 against postgres:///tome_test (dev auth on, engine and ideas loops off)
// Then: onboard a test wallet, sign in from the panel with the wallet (approval window), ask about the
// page (site permission card, Allow), have tome fill the form and press Preview, check it refuses the
// private field, then remove the site. Screenshots in screenshots/panel-*.png.
//
//   pnpm build && node scripts/panel-check.mjs
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { answerNextApproval, launchWallet, seedWallet } from './seed-wallet.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DIST = path.join(ROOT, 'dist');
const SHOTS = path.join(ROOT, 'screenshots');
const PAGE_PORT = 12224,
  API_PORT = 12226;
const PHRASE = 'test test test test test test test test test test test junk'; // public test mnemonic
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
<script>
let size = '';
document.getElementById('size').addEventListener('input', (e) => { size = e.target.value; });
document.getElementById('preview').addEventListener('click', () => {
  document.getElementById('out').textContent = size ? 'Preview: buy ' + size + ' BTC at market' : 'Enter a size first';
});
</script></body></html>`;

const page = createServer((_q, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(EXCHANGE);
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

const profileDir = mkdtempSync(path.join(os.tmpdir(), 'tome-panel-'));
mkdirSync(SHOTS, { recursive: true });
const { ctx, sw, extensionId } = await launchWallet({
  dist: DIST,
  profileDir,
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
  await seedWallet(ctx, {
    extensionId,
    sw,
    phrase: PHRASE,
    password: 'correct horse battery staple 1',
    network: {
      id: 'test',
      name: 'Test',
      solanaChain: 'solana:devnet',
      solanaRpc: 'https://api.devnet.solana.com',
      hlApi: 'https://api.hyperliquid-testnet.xyz',
      tomeApi: `http://127.0.0.1:${API_PORT}`,
      builtin: false,
    },
  });
  const site = await ctx.newPage();
  await site.goto(`http://127.0.0.1:${PAGE_PORT}/`);
  const panel = await ctx.newPage();
  panel.on('console', m => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 200));
  });
  panel.on('pageerror', e => errors.push(e.message));
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);

  // sign in with the wallet: the approval window shows tome's sign-in text
  await panel.setViewportSize({ width: 380, height: 760 });
  await panel.getByRole('button', { name: 'Connect' }).waitFor({ timeout: 15000 });
  await sleep(1500); // the opening has drawn
  await panel.screenshot({ path: `${SHOTS}/panel-signin.png` });
  const approval = answerNextApproval(ctx);
  await panel.getByRole('button', { name: 'Connect' }).click();
  const ap = await approval;
  check(
    'sign-in approval shows the tome message',
    /Sign in to tome/.test(ap.body) && /does not move funds/.test(ap.body)
  );
  await panel.getByText('Ask about the page you are on').waitFor({ timeout: 15000 });
  check('signed in with the wallet', true);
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
  // the page glows while tome works on it: a white blink, then green; when the run ends, white, red, gone
  const glowOn = site
    .waitForSelector('#tome-glow[data-state="on"]', { state: 'attached', timeout: 60000 })
    .then(
      () => true,
      () => false
    );
  const glowOff = site
    .waitForSelector('#tome-glow[data-state="off"]', { state: 'attached', timeout: 180000 })
    .then(
      () => true,
      () => false
    );
  const shadow = () =>
    site.evaluate(() => {
      const el = document.getElementById('tome-glow');
      return el ? getComputedStyle(el).boxShadow : '';
    });
  await panel.getByRole('button', { name: 'Always on this site' }).click();
  check('page glows when tome starts on it', await glowOn);
  await sleep(1000);
  const green = await shadow();
  check('glow settles on green', /rgba?\(34, 197, 94/.test(green), green.slice(0, 60));
  await site.screenshot({ path: `${SHOTS}/glow-running.png` });
  check('glow turns off when the run ends', await glowOff);
  await sleep(800);
  const red = await shadow();
  check('glow goes red on the way out', /rgba?\(239, 68, 68/.test(red), red.slice(0, 60));
  await site.screenshot({ path: `${SHOTS}/glow-ending.png` });
  await waitDone();
  await sleep(1500);
  check('glow is gone afterwards', (await site.locator('#tome-glow').count()) === 0);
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

  // 4. sites list and removal
  await panel.getByRole('tab', { name: 'Sites' }).click();
  await panel.getByText(`127.0.0.1:${PAGE_PORT}`).waitFor({ timeout: 5000 });
  await panel.screenshot({ path: `${SHOTS}/panel-sites.png` });
  await panel.getByRole('button', { name: 'Remove' }).click();
  await panel.getByText('No sites yet').waitFor({ timeout: 5000 });
  check('removed the site', true);

  // 5. side panel only: a wallet page opened as a tab shows where to go; a site's request is answered in the panel
  const tab = await ctx.newPage();
  await tab.goto(`chrome-extension://${extensionId}/index.html#/`);
  await tab.getByText('tome works in the side panel').waitFor({ timeout: 10000 });
  check('a wallet page opened as a tab shows the side panel notice', true);
  await tab.screenshot({ path: `${SHOTS}/panel-only-notice.png` });
  await tab.close();
  const asked = site.evaluate(() => window.ethereum.request({ method: 'eth_requestAccounts' }));
  const ap2 = answerNextApproval(ctx);
  await panel.locator('iframe[title=Approval]').waitFor({ timeout: 15000 });
  await sleep(1200);
  await panel.screenshot({ path: `${SHOTS}/panel-approval.png` });
  await ap2;
  const accts = await asked;
  check(
    'a site connect is answered inside the panel',
    Array.isArray(accts) && /^0x[0-9a-f]{40}$/i.test(accts[0] ?? ''),
    JSON.stringify(accts)
  );
  await panel.locator('iframe[title=Approval]').waitFor({ state: 'detached', timeout: 10000 });
  check('the approval closes back to the panel', true);
  const stray = opened.filter(p => !p.isClosed() && /popup\.html|index\.html/.test(p.url()));
  check(
    'tome opened no windows or tabs of its own',
    stray.length === 0,
    stray.map(p => p.url()).join(', ')
  );

  // 6. wallet tab and dark mode
  await panel.getByRole('tab', { name: 'Wallet' }).click();
  await sleep(2500);
  await panel.screenshot({ path: `${SHOTS}/panel-wallet.png` });
  await panel.emulateMedia({ colorScheme: 'dark' });
  await panel.getByRole('tab', { name: 'Chat' }).click();
  await sleep(800);
  await panel.screenshot({ path: `${SHOTS}/panel-dark.png` });
  check('no console errors in the panel', errors.length === 0, errors.join(' | '));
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
  rmSync(profileDir, { recursive: true, force: true });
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
