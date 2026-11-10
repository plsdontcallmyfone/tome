// Screenshots of the signed-in panel for a visual pass (headless, throwaway profile). Needs the local API
// on 12201 with dev auth.   pnpm build && node scripts/look.mjs
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchExtension } from './launch.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS = path.join(ROOT, 'screenshots');
const profileDir = mkdtempSync(path.join(os.tmpdir(), 'tome-look-'));
const { ctx, extensionId } = await launchExtension({
  dist: path.join(ROOT, 'dist'),
  profileDir,
  viewport: { width: 380, height: 820 },
});
try {
  const panel = await ctx.newPage();
  const errors = [];
  panel.on('pageerror', e => errors.push(e.message));
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.getByRole('button', { name: 'Connect', exact: true }).click();
  await panel.getByRole('button', { name: 'Settings' }).waitFor({ timeout: 15000 });
  await panel.waitForTimeout(250);
  await panel.screenshot({ path: `${SHOTS}/look-chat-arriving.png` });
  await panel.waitForTimeout(1500);
  await panel.screenshot({ path: `${SHOTS}/look-chat.png` });
  await panel.getByRole('button', { name: 'Chats' }).click();
  await panel.waitForTimeout(700);
  await panel.screenshot({ path: `${SHOTS}/look-drawer.png` });
  await panel.keyboard.press('Escape');
  await panel.getByRole('button', { name: 'Settings' }).click();
  await panel.waitForTimeout(700);
  await panel.screenshot({ path: `${SHOTS}/look-settings.png` });
  await panel.getByRole('button', { name: 'Back to chat' }).click();
  await panel.fill('textarea', 'What is the BTC price on Hyperliquid right now? One line.');
  await panel.keyboard.press('Enter');
  await panel.waitForTimeout(200);
  await panel.screenshot({ path: `${SHOTS}/look-sending.png` });
  await panel.getByRole('button', { name: 'Send' }).waitFor({ timeout: 120000 });
  await panel.waitForTimeout(800);
  await panel.screenshot({ path: `${SHOTS}/look-thread.png` });
  console.log('page errors', errors.length, errors[0] ?? '');
} finally {
  await ctx.close();
  rmSync(profileDir, { recursive: true, force: true });
}
