// The trade ticket and the markets card in the extension panel (380 wide), through a real model turn.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchExtension } from './launch.mjs';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS = process.argv[2] ?? path.join(ROOT, 'screenshots');
const profileDir = mkdtempSync(path.join(os.tmpdir(), 'tome-wp-'));
const { ctx, extensionId } = await launchExtension({ dist: path.join(ROOT, 'dist'), profileDir, viewport: { width: 380, height: 900 } });
try {
  const panel = await ctx.newPage();
  const errors = []; panel.on('pageerror', e => errors.push(e.message));
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.getByRole('button', { name: 'Connect', exact: true }).click();
  await panel.getByRole('button', { name: 'Settings' }).waitFor({ timeout: 15000 });
  for (const [key, prompt, sel] of [
    ['ticket', 'Give me a trade ticket to long ETH with $20 at 2x in practice.', '.card.ticket'],
    ['perp', 'Show me the BTC perp on Hyperliquid. One line.', '.card:has(.tiles):has(.pchart)'],
  ]) {
    await panel.getByRole('button', { name: 'New chat' }).click().catch(() => {});
    await panel.fill('textarea', prompt); await panel.keyboard.press('Enter');
    const card = panel.locator(sel).first();
    const ok = await card.waitFor({ timeout: 120000 }).then(() => true).catch(() => false);
    console.log(`${ok ? 'PASS' : 'FAIL'} panel ${key}: the card appears`);
    await panel.waitForTimeout(4000);
    if (ok) await card.scrollIntoViewIfNeeded();
    await panel.screenshot({ path: `${SHOTS}/wp-${key}.png` });
    const over = await panel.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    console.log(`${over ? 'FAIL' : 'PASS'} panel ${key}: no sideways scroll`);
  }
  console.log('errors:', errors.length, errors.slice(0, 3));
} finally { await ctx.close(); rmSync(profileDir, { recursive: true, force: true }); }
