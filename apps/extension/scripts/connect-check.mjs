// The real "connect this browser" flow, end to end: the built extension, the running web app (12200) and
// the running API (12201, dev auth). Headless Chromium, throwaway profile.
//   pnpm build && node scripts/connect-check.mjs
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchExtension } from './launch.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS = path.join(ROOT, 'screenshots');
const API = 'http://127.0.0.1:12201';
const profileDir = mkdtempSync(path.join(os.tmpdir(), 'tome-connect-'));
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
};
const { ctx, extensionId } = await launchExtension({
  dist: path.join(ROOT, 'dist'),
  profileDir,
  viewport: { width: 1100, height: 800 },
});
try {
  const panel = await ctx.newPage();
  await panel.setViewportSize({ width: 380, height: 800 });
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  const opened = ctx.waitForEvent('page', { timeout: 15000 });
  await panel.getByRole('button', { name: 'Connect through the web app' }).click();
  const web = await opened;
  await web.waitForLoadState('load');
  check(
    'Connect opens the web connect page',
    /\/connect\?c=[0-9a-f]{64}$/.test(web.url()),
    web.url().slice(0, 60)
  );
  const code = (await panel.locator('.open-code').innerText({ timeout: 10000 })).trim();
  check('the panel shows a code', /^[A-Z0-9]{6}$/.test(code), code);
  await panel.screenshot({ path: `${SHOTS}/connect-panel-code.png` });

  // the web app is signed out in this fresh profile: sign in (local test name), then the connect page shows
  await web.getByLabel('Local user name').fill('owner');
  await web.getByRole('button', { name: 'Continue' }).click();
  const webCode = (await web.locator('.open-code').innerText({ timeout: 15000 })).trim();
  check('the web page shows the same code', webCode === code, `${webCode} vs ${code}`);
  await web.screenshot({ path: `${SHOTS}/connect-web.png` });
  await web.getByRole('button', { name: 'Connect' }).click();
  await web.getByText('Connected').waitFor({ timeout: 10000 });
  check('the web page confirms', true);

  await panel.getByText('What can I watch for you?').waitFor({ timeout: 15000 });
  check('the panel enters the chat on its own', true);
  const session = await panel.evaluate(
    async () => (await chrome.storage.local.get('tome:session'))['tome:session']
  );
  check(
    'the panel holds an access token, not a test name',
    typeof session?.token === 'string' && session.token.startsWith('tome_')
  );
  const dev = await panel.evaluate(
    async () => (await chrome.storage.local.get('tome:dev-user'))['tome:dev-user']
  );
  check('no test user was set', !dev);

  const mine = await (
    await fetch(`${API}/api/access`, { headers: { authorization: `Bearer ${session.token}` } })
  ).json();
  const row = (mine.tokens ?? []).find(t => t.kind === 'browser');
  check(
    'the token works against the API and is listed as a connected browser',
    Boolean(row),
    JSON.stringify(row ?? mine).slice(0, 120)
  );

  // revoke it from the web side: the panel must fall back to the opening screen
  const r = await fetch(`${API}/api/access/${row.id}/revoke`, {
    method: 'POST',
    headers: { 'x-tome-user': 'owner', 'content-type': 'application/json' },
    body: '{}',
  });
  check('revoke from the web account', r.ok, String(r.status));
  await panel.reload();
  await panel.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 15000 });
  check('a revoked browser is signed out', true);
} catch (e) {
  check(`run finished (${e.message.split('\n')[0]})`, false);
  for (const [i, p] of ctx.pages().entries())
    await p.screenshot({ path: `${SHOTS}/connect-fail-${i}.png` }).catch(() => {});
} finally {
  await ctx.close();
  rmSync(profileDir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
