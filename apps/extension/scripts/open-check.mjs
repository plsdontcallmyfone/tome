// Opening screen check (headless Chromium, throwaway profile). Needs the local API on 12201 with dev auth.
//   pnpm build && node scripts/open-check.mjs
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchWallet } from './seed-wallet.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS = path.join(ROOT, 'screenshots');
const profileDir = mkdtempSync(path.join(os.tmpdir(), 'tome-open-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const check = (name, ok) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
};
const { ctx, extensionId } = await launchWallet({
  dist: path.join(ROOT, 'dist'),
  profileDir,
  viewport: { width: 360, height: 880 },
});
try {
  const panel = await ctx.newPage();
  const errors = [];
  panel.on('pageerror', e => errors.push(e.message));
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.getByRole('button', { name: 'Connect' }).waitFor({ timeout: 15000 });
  await sleep(1500);
  await panel.screenshot({ path: `${SHOTS}/open-idle.png` });
  await sleep(6000);
  await panel.screenshot({ path: `${SHOTS}/open-later.png` });
  check('no tabs on the opening screen', (await panel.getByRole('tab').count()) === 0);
  check(
    'fits the panel width',
    await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
  );
  await panel.getByRole('button', { name: 'Connect' }).click();
  await sleep(250);
  await panel.screenshot({ path: `${SHOTS}/open-connected.png` });
  await panel.getByText('Ask about the page you are on').waitFor({ timeout: 10000 });
  check('Connect goes straight to the chat on the test API', true);
  await panel.screenshot({ path: `${SHOTS}/open-chat.png` });
  check('no page errors', errors.length === 0);
} catch (e) {
  check(`run finished (${e.message.split('\n')[0]})`, false);
} finally {
  await ctx.close();
  rmSync(profileDir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
