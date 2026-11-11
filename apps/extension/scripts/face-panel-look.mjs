// The live face in the panel: opening screen, then the chat (header mark + greeting), while thinking.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchExtension } from './launch.mjs';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS = process.argv[2] ?? path.join(ROOT, 'screenshots');
const profileDir = mkdtempSync(path.join(os.tmpdir(), 'tome-face-'));
const { ctx, extensionId } = await launchExtension({ dist: path.join(ROOT, 'dist'), profileDir, viewport: { width: 380, height: 820 } });
try {
  const panel = await ctx.newPage();
  const errors = [];
  panel.on('pageerror', e => errors.push(e.message));
  panel.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.waitForTimeout(2500);
  console.log('opening: faces on', await panel.locator('.tome-face.on').count(), 'of', await panel.locator('.tome-face').count());
  await panel.screenshot({ path: `${SHOTS}/face-panel-open.png` });
  await panel.getByRole('button', { name: 'Connect', exact: true }).click();
  await panel.getByRole('button', { name: 'Settings' }).waitFor({ timeout: 15000 });
  await panel.waitForTimeout(2500);
  console.log('chat: faces on', await panel.locator('.tome-face.on').count(), 'of', await panel.locator('.tome-face').count());
  await panel.mouse.move(60, 700); await panel.waitForTimeout(500);
  await panel.screenshot({ path: `${SHOTS}/face-panel-chat.png` });
  await panel.fill('textarea', 'What is the BTC price on Hyperliquid right now? One line.');
  await panel.keyboard.press('Enter');
  await panel.waitForTimeout(220);
  await panel.screenshot({ path: `${SHOTS}/face-panel-mid.png` });
  await panel.waitForTimeout(1200);
  console.log('after send: faces', await panel.locator('.tome-face').count(), 'at the message', await panel.locator('.msg-mark .tome-face.on').count());
  await panel.screenshot({ path: `${SHOTS}/face-panel-thinking.png` });
  const m = await ctx.newPage(); await m.goto(`chrome-extension://${extensionId}/manifest.json`);
  console.log('icons:', JSON.stringify(JSON.parse(await m.locator('body').innerText()).icons));
  console.log('errors:', errors.length, errors.slice(0, 5));
} finally { await ctx.close(); rmSync(profileDir, { recursive: true, force: true }); }
