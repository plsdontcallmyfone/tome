// A live trade approved from the panel: the server prepares, the vault on this device signs, the server
// checks the signature and relays. The throwaway key has no funds, so the exchange itself is expected to
// refuse the order; what this proves is that signing and the signature check work end to end in a browser.
// Uses the real API (12201, dev auth) and one live model turn.   pnpm build && node scripts/sign-check.mjs
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchExtension } from './launch.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS = path.join(ROOT, 'screenshots');
const profileDir = mkdtempSync(path.join(os.tmpdir(), 'tome-sign-'));
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
};
const secret = randomBytes(32).toString('hex');
const PW = 'correct horse battery 9';
const sent = [];
const { ctx, extensionId } = await launchExtension({
  dist: path.join(ROOT, 'dist'),
  profileDir,
  viewport: { width: 380, height: 900 },
});
ctx.on('request', r => sent.push(`${r.method()} ${r.url()} ${r.postData() ?? ''}`));
try {
  const panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.getByRole('button', { name: 'Connect', exact: true }).click();
  await panel.getByRole('button', { name: 'Settings' }).click();
  await panel.getByLabel('Vault password', { exact: true }).fill(PW);
  await panel.getByLabel('Vault password again').fill(PW);
  await panel.getByRole('button', { name: 'Create the vault' }).click();
  await panel.getByRole('button', { name: 'Import a key' }).click();
  await panel.getByLabel('Kind of key').selectOption('evm_pk');
  await panel.getByLabel('Key name').fill('Sign test key');
  await panel.getByLabel('Private key').fill(secret);
  await panel.getByRole('button', { name: 'Import', exact: true }).click();
  await panel
    .locator('.set-row', { hasText: 'Sign test key' })
    .getByText('Connected')
    .waitFor({ timeout: 20000 });
  check('key imported and connected', true);

  await panel.getByRole('button', { name: 'Back to chat' }).click();
  await panel.fill(
    'textarea',
    'Propose this exact trade now with propose_trade, live mode, no questions: long BTC on Hyperliquid, $20, 2x leverage, stop 5%, target 10%. Plan: test of signing.'
  );
  await panel.keyboard.press('Enter');
  const approve = panel.getByRole('button', { name: 'Approve' });
  await approve.waitFor({ timeout: 150000 });
  await panel.screenshot({ path: `${SHOTS}/sign-ask.png` });
  const card = panel.locator('.trade').last();
  const before = (await card.innerText()).replace(/\s+/g, ' ');
  check('the ask is for a live trade with this key', /live/i.test(before), before.slice(0, 200));
  await approve.click();
  let seen = '';
  for (let i = 0; i < 80; i++) {
    const t = (await card.innerText()).replace(/\s+/g, ' ');
    if (/Signing|Sending/.test(t)) seen += t.includes('Signing') ? 'S' : 's';
    if (!/Approve|Signing|Sending/.test(t)) break;
    await panel.waitForTimeout(250);
  }
  await panel.waitForTimeout(1500);
  const after = (await card.innerText()).replace(/\s+/g, ' ');
  await panel.screenshot({ path: `${SHOTS}/sign-result.png` });
  console.log('card after:', after.slice(0, 400));
  const approveCall = sent.find(s => /\/api\/trades\/[^/]+\/approve/.test(s));
  const submitCall = sent.find(s => /\/api\/trades\/[^/]+\/submit/.test(s));
  check('the panel asked the server for the payload', Boolean(approveCall));
  check(
    'the panel sent back a signature, not a key',
    Boolean(submitCall) && /"signature":\{"r":"0x/.test(submitCall ?? ''),
    (submitCall ?? '').slice(0, 160)
  );
  check(
    'the signature was not refused as the wrong signer',
    Boolean(submitCall) && !/wrong signer|did not sign|not signed by/i.test(after),
    after.slice(0, 200)
  );
  check(
    'the key never appeared in any request',
    !sent.some(s => s.toLowerCase().includes(secret)),
    `${sent.length} requests checked`
  );
} catch (e) {
  check(`run finished (${e.message.split('\n')[0]})`, false);
  for (const [i, p] of ctx.pages().entries())
    await p.screenshot({ path: `${SHOTS}/sign-fail-${i}.png` }).catch(() => {});
} finally {
  await ctx.close();
  rmSync(profileDir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
