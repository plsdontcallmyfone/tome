// Opening screen and sign-in check (headless Chromium, throwaway profile; never a real browser).
// Builds its own copy of the extension pointed at a mock tome API on 127.0.0.1:12227 (the mock also
// stands in for the web app's /connect page), so nothing else needs to be running.
//
//   node scripts/open-check.mjs
//
// Covers: the opening screen with the pixel field, Connect on a test API (dev auth), Connect with the
// code and the connect tab, resuming after the panel is reopened, an access key, a bad key, and a
// revoked token dropping back to the opening screen. Screenshots in screenshots/open-*.png.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchExtension } from './launch.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS = path.join(ROOT, 'screenshots');
const PORT = 12227;
const API = `http://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
};

// ---- the mock API (the contract in docs/KEYS.md N3) ----
const mock = { devAuth: true, connects: new Map(), tokens: new Map(), calls: [] };
const newToken = () => 'tome_' + randomBytes(32).toString('base64url');
const sha = s => createHash('sha256').update(s).digest('hex');
const server = createServer(async (req, res) => {
  const url = new URL(req.url, API);
  let raw = '';
  for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {};
  const send = (status, v, type = 'application/json') => {
    res.writeHead(status, {
      'content-type': type,
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
    });
    res.end(type === 'application/json' ? JSON.stringify(v) : v);
  };
  mock.calls.push(`${req.method} ${url.pathname}`);
  if (req.method === 'OPTIONS') return send(204, {});
  if (url.pathname === '/api/health') return send(200, { ok: true, devAuth: mock.devAuth });
  if (url.pathname === '/api/auth/connect/start') {
    if (!/^[0-9a-f]{64}$/.test(body.challenge ?? '')) return send(400, { error: 'bad challenge' });
    const code = 'K7M2QX';
    mock.connects.set(body.challenge, { code, approved: false, claimed: false });
    return send(200, { code });
  }
  if (url.pathname === '/api/auth/connect/claim') {
    const c = mock.connects.get(sha(String(body.verifier ?? '')));
    if (!c || c.claimed)
      return send(410, { error: 'This connect request is not known. Press Connect again.' });
    if (!c.approved) return send(202, { pending: true });
    c.claimed = true;
    const token = newToken();
    mock.tokens.set(token, 'owner');
    return send(200, { token, who: 'owner' });
  }
  if (url.pathname === '/connect') {
    const c = mock.connects.get(url.searchParams.get('c') ?? '');
    return send(
      c ? 200 : 404,
      `<!doctype html><title>Connect</title><p>Connect this browser to tome</p><p id="code">${c?.code ?? 'unknown'}</p>`,
      'text/html'
    );
  }
  if (url.pathname === '/api/me') {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const who = mock.tokens.get(token) ?? (mock.devAuth ? req.headers['x-tome-user'] : null);
    if (!who) return send(401, { error: 'Sign in first.' });
    return send(200, { user: { id: 'u-' + who, username: who } });
  }
  return send(200, {});
});
await new Promise((r, j) => server.listen(PORT, '127.0.0.1', r).on('error', j));

// ---- a build of the extension that talks to the mock ----
const work = mkdtempSync(path.join(os.tmpdir(), 'tome-open-'));
const dist = path.join(work, 'dist');
execFileSync('npx', ['webpack', '--config', 'webpack/webpack.config.prod.js'], {
  cwd: ROOT,
  env: { ...process.env, TOME_API: API, TOME_DIST: dist },
  stdio: ['ignore', 'ignore', 'inherit'],
});
const manifest = JSON.parse(readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
check(
  'manifest: side panel only, nothing injected into pages',
  !manifest.content_scripts &&
    !manifest.options_ui &&
    manifest.side_panel?.default_path === 'sidepanel.html' &&
    manifest.permissions.join() === 'storage,sidePanel,tabs,scripting,activeTab' &&
    // no site access at install: each site is asked for in the chat
    !manifest.host_permissions &&
    manifest.optional_host_permissions?.join() === '*://*/*' &&
    manifest.commands?._execute_action?.suggested_key?.default === 'Ctrl+Shift+Y' &&
    !readdirSync(dist).some(f => f.endsWith('.map')) &&
    existsSync(path.join(dist, 'THIRD-PARTY-NOTICES')) &&
    !/wallet/i.test(JSON.stringify(manifest)),
  manifest.permissions.join(' ')
);

mkdirSync(SHOTS, { recursive: true });
const { ctx, sw, extensionId } = await launchExtension({
  dist,
  profileDir: path.join(work, 'profile'),
  viewport: { width: 360, height: 880 },
});
const PANEL = `chrome-extension://${extensionId}/sidepanel.html`;
const errors = [];
let panel;
const openPanel = async () => {
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(e.message + ' @ ' + (e.stack ?? '').split('\n').slice(1, 4).join(' ')));
  p.on('console', m => {
    // the browser logs every failed request; the 401s here are the test's own
    if (m.type() === 'error' && !/status of 401/.test(m.text()))
      errors.push(m.text().slice(0, 200));
  });
  await p.goto(PANEL);
  return p;
};
const phase = p => p.locator('.open').getAttribute('data-phase');
const inChat = p => p.getByText('What can I watch for you?').waitFor({ timeout: 10000 });
const stored = key => sw.evaluate(async k => (await chrome.storage.local.get(k))[k] ?? null, key);
const signOut = async p => {
  await p.getByRole('button', { name: 'Settings' }).click();
  await p.getByRole('button', { name: 'Sign out' }).click();
  await p.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 5000 });
};

try {
  // 1. the opening screen, on a test API
  panel = await openPanel();
  await panel.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 15000 });
  await sleep(1500);
  await panel.screenshot({ path: `${SHOTS}/open-idle.png` });
  const px = await panel.evaluate(() => {
    const c = document.querySelector('canvas.pixel-field');
    if (!c) return null;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let colored = 0;
    for (let i = 0; i < d.length; i += 4)
      if (d[i] < 250 || d[i + 1] < 250 || d[i + 2] < 250) colored++;
    // the clearing: the middle of the name must be on white
    const r = document.querySelector('.open-mark').getBoundingClientRect();
    const k = c.width / c.getBoundingClientRect().width;
    const m = c
      .getContext('2d')
      .getImageData((r.left + r.width / 2) * k, (r.top + r.height / 2) * k, 1, 1).data;
    return { share: colored / (d.length / 4), middle: [m[0], m[1], m[2]] };
  });
  check(
    'the pixel field is drawn',
    Boolean(px) && px.share > 0.05,
    `${Math.round((px?.share ?? 0) * 100)}% colored`
  );
  check(
    'the name sits in a white clearing',
    px?.middle.every(v => v >= 250),
    String(px?.middle)
  );
  check(
    'no header on the opening screen',
    (await panel.getByRole('button', { name: 'Settings' }).isVisible()) === false
  );
  check(
    'fits the panel width',
    await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
  );
  check('no wallet wording', !/wallet/i.test(await panel.locator('body').innerText()));
  await panel.getByRole('button', { name: 'Connect', exact: true }).click();
  await sleep(250);
  check('the line turns green before the chat', (await phase(panel)) === 'ok');
  await panel.screenshot({ path: `${SHOTS}/open-connected.png` });
  await inChat(panel);
  check('Connect goes straight to the chat on a test API', true);
  check(
    'the header has chats, new chat and settings',
    (await panel.getByRole('button', { name: 'Chats' }).count()) === 1 &&
      (await panel.getByRole('button', { name: 'New chat' }).count()) === 1 &&
      (await panel.getByRole('button', { name: 'Settings' }).count()) === 1
  );
  check('no wallet wording in the chat', !/wallet/i.test(await panel.locator('body').innerText()));
  await panel.screenshot({ path: `${SHOTS}/open-chat.png` });
  await signOut(panel);
  check('Sign out returns to the opening screen', (await phase(panel)) === 'idle');
  await panel.close();

  // 2. a real API: Connect shows a code and opens the connect page
  mock.devAuth = false;
  panel = await openPanel();
  await panel.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 15000 });
  check(
    'no Test name link without dev auth',
    (await panel.getByRole('button', { name: 'Test name' }).count()) === 0
  );
  const tabOpened = ctx.waitForEvent('page', { timeout: 10000 });
  await panel.getByRole('button', { name: 'Connect', exact: true }).click();
  const tab = await tabOpened;
  await tab.waitForLoadState();
  const challenge = [...mock.connects.keys()][0];
  check(
    'Connect opens the connect page with the challenge',
    tab.url() === `${API}/connect?c=${challenge}`,
    tab.url()
  );
  await panel.bringToFront();
  await panel.locator('.open-code').waitFor({ timeout: 5000 });
  check(
    'the panel shows the same code as the page',
    (await panel.locator('.open-code').innerText()) === (await tab.locator('#code').innerText())
  );
  check(
    'it says what to do',
    (await panel.locator('.open-say').innerText()) ===
      'Approve in the tab that opened. Check the code matches.'
  );
  check('the line shows waiting', (await phase(panel)) === 'busy');
  check(
    'fits the panel width while waiting',
    await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
  );
  await sleep(700);
  await panel.screenshot({ path: `${SHOTS}/open-code.png` });
  check('nothing is stored before approval', (await stored('tome:session')) === null);

  // closing the panel stops the polling; reopening picks the same request up
  await sleep(2200);
  await panel.close();
  await sleep(500);
  const before = mock.calls.filter(c => c.endsWith('/claim')).length;
  await sleep(4500);
  const during = mock.calls.filter(c => c.endsWith('/claim')).length;
  check(
    'polling stops when the panel closes',
    before > 0 && during === before,
    `${before} then ${during}`
  );
  panel = await openPanel();
  await panel.locator('.open-code').waitFor({ timeout: 5000 });
  check(
    'a reopened panel resumes the same request',
    (await panel.locator('.open-code').innerText()) === 'K7M2QX' && mock.connects.size === 1
  );

  mock.connects.get(challenge).approved = true;
  await panel.locator('.open[data-phase="ok"]').waitFor({ timeout: 6000 });
  await panel.screenshot({ path: `${SHOTS}/open-approved.png` });
  await inChat(panel);
  check('after approval the panel enters the chat', true);
  const s1 = await stored('tome:session');
  check('the token and name are stored', mock.tokens.has(s1?.token) && s1?.who === 'owner');
  await panel.getByRole('button', { name: 'Settings' }).click();
  await panel.getByText('Signed in as owner').waitFor({ timeout: 5000 });
  check('Sites shows who is signed in', true);
  await panel.screenshot({ path: `${SHOTS}/open-sites.png` });
  await tab.close();

  // 3. a token the API stops accepting drops back to the opening screen
  mock.tokens.clear();
  await panel.reload();
  await panel.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 10000 });
  check('a revoked token returns to the opening screen', (await stored('tome:session')) === null);

  // 4. access keys
  await panel.getByRole('button', { name: 'Use an access key' }).click();
  const field = panel.getByLabel('Access key');
  await field.fill('hunter2');
  await field.press('Enter');
  await panel.getByText('An access key starts with tome_').waitFor({ timeout: 5000 });
  check('a key of the wrong shape is refused', (await phase(panel)) === 'err');
  await field.fill(newToken());
  await field.press('Enter');
  await panel.getByText('That key is not valid, or it was revoked.').waitFor({ timeout: 5000 });
  check(
    'a bad key shows an error',
    (await phase(panel)) === 'err' && (await stored('tome:session')) === null
  );
  await sleep(300);
  await panel.screenshot({ path: `${SHOTS}/open-key-bad.png` });
  const good = newToken();
  mock.tokens.set(good, 'ada');
  await field.fill(good);
  await field.press('Enter');
  await inChat(panel);
  const s2 = await stored('tome:session');
  check('a good access key is accepted', s2?.token === good && s2?.who === 'ada');

  // 5. cancel a connect
  await signOut(panel);
  await panel.getByRole('button', { name: 'Connect', exact: true }).click();
  await panel.locator('.open-code').waitFor({ timeout: 5000 });
  await panel.getByRole('button', { name: 'Cancel' }).click();
  check(
    'Cancel returns to idle',
    (await phase(panel)) === 'idle' && (await panel.locator('.open-code').count()) === 0
  );
  // a browser without WebGL logs this from three.js; the face catches it and keeps the still logo
  const real = errors.filter((x) => !/WebGL/.test(x));
  check('no page errors', real.length === 0, real.join(' | '));
} catch (e) {
  check('run finished', false, e.message.split('\n')[0]);
  try { await panel?.screenshot({ path: `${SHOTS}/open-failed.png` }); } catch {}
  if (errors.length) console.log('page errors:', errors.filter((x) => !/WebGL/.test(x)).join(' | ').slice(0, 1500));
  let k = 0;
  for (const p of ctx.pages())
    await p.screenshot({ path: `${SHOTS}/open-fail-${k++}.png` }).catch(() => {});
} finally {
  await ctx.close();
  server.close();
  rmSync(work, { recursive: true, force: true });
}
const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
