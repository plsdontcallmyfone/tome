// Chrome Web Store screenshots (1280x800): the page on the left, the tome side panel on the right, as Chrome shows
// them. Real data only: the real Wikipedia "Bitcoin" page (served under its own name by a local HTTPS proxy with a
// throwaway certificate, mapped only inside this headless browser, because Chrome's site permission prompt cannot
// be answered headless; the check build pre-grants that one host), live market
// data and the live model, against a local API on tome_test with dev sign-in (no production data, no real money;
// the trade card is a request nobody approves, so nothing is placed).
// Costs a few model turns on OpenRouter. Headless Chromium, throwaway profile.
//
//   node scripts/store-shots.mjs        -> store-listing/screenshots/*.png
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchExtension } from './launch.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(ROOT, 'store-listing/screenshots');
const API_PORT = 12236;
const PROXY_PORT = 12225;
const SITE = 'https://en.wikipedia.org/wiki/Bitcoin';
const W = 1280, H = 800, PANEL = 400;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// a plain reverse proxy for en.wikipedia.org (pages, styles, scripts); images come from upload.wikimedia.org directly
const certDir = mkdtempSync(path.join(os.tmpdir(), 'tome-shots-cert-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=en.wikipedia.org',
  '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem')], { stdio: 'ignore' });
const tls = { key: readFileSync(path.join(certDir, 'key.pem')), cert: readFileSync(path.join(certDir, 'cert.pem')) };
const proxy = createServer(tls, async (req, res) => {
  try {
    const r = await fetch(`https://en.wikipedia.org${req.url}`, { headers: { 'user-agent': 'tome-store-screenshots/1.0' }, redirect: 'manual' });
    const headers = {};
    for (const h of ['content-type', 'cache-control']) if (r.headers.get(h)) headers[h] = r.headers.get(h);
    const loc = r.headers.get('location');
    if (loc) headers.location = loc;
    res.writeHead(r.status, headers);
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch {
    res.writeHead(502); res.end();
  }
});
await new Promise((ok, bad) => proxy.listen(PROXY_PORT, '127.0.0.1', ok).on('error', bad));

const api = spawn('npx', ['tsx', 'src/server.ts'], {
  cwd: path.join(ROOT, '../../services/api'),
  env: {
    ...process.env, TOME_DATABASE_URL: 'postgres:///tome_test', TOME_API_PORT: String(API_PORT), TOME_DEV_AUTH: '1',
    TOME_ENGINE: '0', TOME_IDEAS: '0', TOME_SETTLE: '0', TOME_AGENTS: '0', TOME_RECEIPTS: '0', TOME_TELEGRAM: '0', TOME_LIVE: '1',
  },
  stdio: 'ignore',
  detached: true,
});
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`http://127.0.0.1:${API_PORT}/api/health`)).ok) break; } catch { /* starting */ }
  await sleep(500);
}

// a clean start: the dev user's requests still waiting from earlier runs would show above the chat
execFileSync('psql', ['postgres:///tome_test', '-qAtc',
  "update trade_requests set status = 'expired' where status = 'pending' and user_id = (select id from users where username = 'owner')"]);

const work = mkdtempSync(path.join(os.tmpdir(), 'tome-shots-'));
const DIST = path.join(work, 'dist');
execFileSync('npx', ['webpack', '--config', 'webpack/webpack.config.prod.js'], {
  cwd: ROOT,
  env: { ...process.env, TOME_API: `http://127.0.0.1:${API_PORT}`, TOME_DIST: DIST, TOME_CHECK_HOSTS: '1', TOME_CHECK_HOST_EXTRA: 'https://en.wikipedia.org/*' },
  stdio: ['ignore', 'ignore', 'inherit'],
});
mkdirSync(OUT, { recursive: true });
const { ctx, extensionId } = await launchExtension({
  dist: DIST, profileDir: path.join(work, 'profile'), viewport: { width: W - PANEL, height: H },
  // this browser only: en.wikipedia.org goes to the local proxy, whose throwaway certificate it accepts
  extraArgs: [`--host-resolver-rules=MAP en.wikipedia.org:443 127.0.0.1:${PROXY_PORT}`, '--ignore-certificate-errors'],
});

// one store image = the page (left) beside the panel (right), with Chrome's divider between them
const compose = async (name, site, panel) => {
  const s = (await site.screenshot()).toString('base64');
  const p = (await panel.screenshot()).toString('base64');
  const c = await ctx.newPage();
  await c.setViewportSize({ width: W, height: H });
  await c.setContent(`<body style="margin:0;display:flex;width:${W}px;height:${H}px;background:#fff">
    <img src="data:image/png;base64,${s}" style="width:${W - PANEL}px;height:${H}px;display:block">
    <div style="width:1px;background:#dadce0"></div>
    <img src="data:image/png;base64,${p}" style="width:${PANEL - 1}px;height:${H}px;display:block;object-fit:cover;object-position:left top"></body>`);
  await c.screenshot({ path: path.join(OUT, `${name}.png`) });
  await c.close();
  console.log('wrote', name);
};

let failed = false;
try {
  const site = await ctx.newPage();
  await site.goto(SITE, { waitUntil: 'domcontentloaded' });
  const panel = await ctx.newPage();
  await panel.setViewportSize({ width: PANEL - 1, height: H });
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.getByRole('button', { name: 'Connect', exact: true }).click({ timeout: 15000 });
  await panel.getByText('What can I watch for you?').waitFor({ timeout: 15000 });
  await site.bringToFront();
  await sleep(1500);
  await compose('1-start', site, panel);

  const box = panel.getByRole('textbox').first();
  const send = async text => { await box.fill(text); await panel.getByRole('button', { name: 'Send' }).click(); };
  const done = () => panel.getByRole('button', { name: 'Send' }).waitFor({ timeout: 240000 });

  // reads the page you are on, after asking for that site
  await send('Read this page and tell me in three short lines what it says about how bitcoin supply is limited.');
  await panel.getByRole('button', { name: 'Always on this site' }).click({ timeout: 120000 });
  await sleep(500);
  await done();
  await sleep(1500);
  await compose('2-reads-the-page', site, panel);

  // live markets
  await send('How is BTC trading right now? Short answer with the live price.');
  await done();
  await sleep(2500);
  await compose('3-live-market', site, panel);

  // asks before every trade (the request is left waiting: nothing is placed)
  await send('Propose a trade: long ETH with $50 of margin at 2x, stop 3% below entry.');
  await done();
  await sleep(2500);
  await compose('4-asks-before-trading', site, panel);

} catch (e) {
  failed = true;
  console.error('store-shots:', e.message);
} finally {
  await ctx.close().catch(() => {});
  try { process.kill(-api.pid, 'SIGKILL'); } catch { /* gone */ }
  rmSync(work, { recursive: true, force: true });
  rmSync(certDir, { recursive: true, force: true });
  proxy.close();
}
process.exit(failed ? 1 : 0);
