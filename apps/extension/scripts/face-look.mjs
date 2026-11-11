// Looks at the web app: sidebar, account menu, the live face, and the first-send handover (face moves up).
import { chromium } from '@playwright/test';
const out = process.argv[2] ?? 'screenshots';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
const errs = []; p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); p.on('pageerror', e => errs.push(String(e)));
await p.goto('http://127.0.0.1:12200/', { waitUntil: 'networkidle' });
const name = p.locator('.open-field input');
if (await name.count()) { await name.fill('owner'); await name.press('Enter'); }
await p.waitForTimeout(3000);
console.log('empty chat: faces', await p.locator('.tome-face').count(), 'on', await p.locator('.tome-face.on').count());
await p.screenshot({ path: `${out}/web-side.png` });
await p.locator('.acct').click(); await p.waitForTimeout(400);
await p.screenshot({ path: `${out}/web-side-menu.png` });
await p.keyboard.press('Escape');
await p.locator('textarea').first().fill('What is the BTC price on Hyperliquid right now? One line.');
await p.keyboard.press('Enter');
await p.waitForTimeout(220);
await p.screenshot({ path: `${out}/web-send-mid.png` });
await p.waitForTimeout(1500);
console.log('after send: faces', await p.locator('.tome-face').count(), 'at the message', await p.locator('.msg-mark .tome-face.on').count());
await p.screenshot({ path: `${out}/web-send-after.png` });
await p.setViewportSize({ width: 390, height: 800 }); await p.waitForTimeout(500);
await p.screenshot({ path: `${out}/web-narrow.png` });
console.log('overflow at 390:', await p.evaluate(() => document.documentElement.scrollWidth > innerWidth));
console.log('errors:', errs.length, errs.slice(0, 5));
await b.close();
