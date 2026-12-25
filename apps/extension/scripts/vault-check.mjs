// The key vault in the panel's Settings, headless: create, import, lock, wrong password, unlock, forget.
// Also proves the key never leaves the browser: every request the extension makes is recorded and
// searched for the secret, and so is the stored vault.   pnpm build && node scripts/vault-check.mjs
// Keys are imported for mainnet (Live = mainnet, docs/MAINNET.md); registering one sends public data and a signed
// challenge only. E2E_API=http://127.0.0.1:<port> builds a copy against another dev-auth API (default: dist/ and 12201).
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchExtension } from './launch.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS = path.join(ROOT, 'screenshots');
const profileDir = mkdtempSync(path.join(os.tmpdir(), 'tome-vault-'));
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
};
const secret = randomBytes(32).toString('hex'); // a throwaway key made for this run
const PW = 'correct horse battery 9';
const sent = [];
const API = process.env.E2E_API ?? 'http://127.0.0.1:12201';
let dist = path.join(ROOT, 'dist');
if (process.env.E2E_API) {
  dist = path.join(profileDir, 'dist');
  execFileSync('npx', ['webpack', '--config', 'webpack/webpack.config.prod.js'], {
    cwd: ROOT,
    env: { ...process.env, TOME_API: API, TOME_DIST: dist },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}
const { ctx, extensionId } = await launchExtension({
  dist,
  profileDir,
  viewport: { width: 380, height: 860 },
});
ctx.on('request', r => sent.push(`${r.method()} ${r.url()} ${r.postData() ?? ''}`));
try {
  const panel = await ctx.newPage();
  const errors = [];
  panel.on('pageerror', e => errors.push(e.message));
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.getByRole('button', { name: 'Connect', exact: true }).click();
  await panel.getByRole('button', { name: 'Settings' }).click();
  await panel.getByText('Trading keys').waitFor({ timeout: 10000 });
  await panel.screenshot({ path: `${SHOTS}/vault-new.png` });

  await panel.getByLabel('Vault password', { exact: true }).fill('short');
  await panel.getByLabel('Vault password again').fill('short');
  check(
    'a short password cannot create the vault',
    await panel.getByRole('button', { name: 'Create the vault' }).isDisabled()
  );
  await panel.getByLabel('Vault password', { exact: true }).fill(PW);
  await panel.getByLabel('Vault password again').fill(PW);
  await panel.getByRole('button', { name: 'Create the vault' }).click();
  await panel.getByText('Unlocked').waitFor({ timeout: 20000 });
  check('vault created and unlocked', true);

  await panel.getByRole('button', { name: 'Import a key' }).click();
  await panel.getByLabel('Key name').fill('Test API key');
  await panel.getByLabel('Hyperliquid account address').fill('0x' + 'ab'.repeat(20));
  await panel.getByLabel('Private key').fill(secret);
  await panel.screenshot({ path: `${SHOTS}/vault-import.png` });
  await panel.getByRole('button', { name: 'Import', exact: true }).click();
  await panel.getByText('Test API key').waitFor({ timeout: 20000 });
  const row = await panel.locator('.set-row', { hasText: 'Test API key' }).innerText();
  check(
    'the key is listed with its kind, network and address',
    /Hyperliquid API key, mainnet, 0x[0-9a-fA-F]{4}\.\.\.[0-9a-fA-F]{4}/.test(row),
    row.replace(/\s+/g, ' ')
  );
  await panel
    .locator('.set-row', { hasText: 'Test API key' })
    .getByText('Connected')
    .waitFor({ timeout: 20000 });
  check('the key proved itself to tome and shows Connected', true);
  const listed = async () =>
    (
      await (
        await fetch(`${API}/api/keys/trading`, {
          headers: { 'x-tome-user': 'owner' },
        })
      ).json()
    ).keys;
  const addr = /0x[0-9a-fA-F]{4}\.\.\.[0-9a-fA-F]{4}/.exec(row)?.[0] ?? '';
  const mine = (await listed()).find(
    k => k.label === 'Test API key' && k.address.startsWith(addr.slice(0, 6))
  );
  check(
    'tome lists the signer: on, kept in the extension',
    mine?.enabled === true && mine?.location === 'extension',
    JSON.stringify(mine ?? null).slice(0, 140)
  );
  check(
    'what tome stored has no key material',
    mine && !JSON.stringify(mine).toLowerCase().includes(secret) && !('key_enc' in mine)
  );
  await panel.screenshot({ path: `${SHOTS}/vault-unlocked.png` });

  await panel.getByRole('button', { name: 'Lock now' }).click();
  await panel.getByText('Locked', { exact: true }).waitFor({ timeout: 5000 });
  check('lock now locks it', true);
  check(
    'a locked vault still shows which keys it holds',
    (await panel.getByText('Test API key').count()) === 1
  );
  check(
    'a locked vault offers no Forget or Import',
    (await panel.getByRole('button', { name: 'Forget' }).count()) === 0 &&
      (await panel.getByRole('button', { name: 'Import a key' }).count()) === 0
  );
  await panel.screenshot({ path: `${SHOTS}/vault-locked.png` });

  await panel.getByLabel('Vault password').fill('not the password 123');
  await panel.getByRole('button', { name: 'Unlock' }).click();
  await panel.getByRole('alert').waitFor({ timeout: 20000 });
  check(
    'a wrong password is refused',
    /password/i.test(await panel.getByRole('alert').innerText())
  );
  await panel.getByLabel('Vault password').fill(PW);
  await panel.getByRole('button', { name: 'Unlock' }).click();
  await panel.getByText('Unlocked').waitFor({ timeout: 20000 });
  check('the right password unlocks it', true);

  const stored = JSON.stringify(await panel.evaluate(() => chrome.storage.local.get(null)));
  check(
    'the stored vault does not contain the key in the clear',
    !stored.toLowerCase().includes(secret)
  );
  check('the stored vault holds an encrypted blob', stored.length > 300 && /salt/i.test(stored));
  check(
    'the key never appeared in any request',
    !sent.some(s => s.toLowerCase().includes(secret)),
    `${sent.length} requests checked`
  );

  await panel.reload();
  await panel.getByRole('button', { name: 'Settings' }).click();
  await panel.getByText('Locked', { exact: true }).waitFor({ timeout: 10000 });
  check('reopening the panel finds it locked', true);

  await panel.getByLabel('Vault password').fill(PW);
  await panel.getByRole('button', { name: 'Unlock' }).click();
  await panel.getByRole('button', { name: 'Forget' }).click();
  await panel.getByRole('button', { name: 'Forget it' }).click();
  await panel.getByText('No keys yet').waitFor({ timeout: 10000 });
  check('forget removes the key', true);
  check(
    "forget also takes it off tome's list",
    !(await listed()).some(k => k.label === 'Test API key')
  );
  check('no page errors', errors.length === 0, errors[0] ?? '');
} catch (e) {
  check(`run finished (${e.message.split('\n')[0]})`, false);
  for (const [i, p] of ctx.pages().entries())
    await p.screenshot({ path: `${SHOTS}/vault-fail-${i}.png` }).catch(() => {});
} finally {
  await ctx.close();
  rmSync(profileDir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
