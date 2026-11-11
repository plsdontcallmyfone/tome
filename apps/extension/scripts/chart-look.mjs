// Asks for a price on the web app and screenshots the Markets card with its chart (live model).
import { chromium } from '@playwright/test';
const out = process.argv[2] ?? 'screenshots';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 860 } });
const errs = []; p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); p.on('pageerror', e => errs.push(String(e)));
await p.goto('http://127.0.0.1:12200/', { waitUntil: 'networkidle' });
const name = p.locator('.open-field input');
if (await name.count()) { await name.fill('owner'); await name.press('Enter'); }
await p.locator('textarea').first().fill(process.argv[3] ?? 'What is the BTC price on Hyperliquid right now? One line.');
await p.keyboard.press('Enter');
await p.locator('.pchart svg').first().waitFor({ timeout: 90000 });
await p.waitForTimeout(2500);
const card = p.locator('.card', { has: p.locator('.pchart') }).first();
await card.screenshot({ path: `${out}/chart-card.png` });
const bb = await p.locator('.pchart svg').first().boundingBox();
await p.mouse.move(bb.x + bb.width * 0.4, bb.y + bb.height * 0.5); await p.waitForTimeout(300);
await card.screenshot({ path: `${out}/chart-hover.png` });
await card.getByRole('button', { name: '1M' }).click(); await p.waitForTimeout(2000);
await card.screenshot({ path: `${out}/chart-1m.png` });
await p.screenshot({ path: `${out}/chart-page.png` });
console.log('errors:', errs.length, errs.slice(0, 4));
await b.close();
