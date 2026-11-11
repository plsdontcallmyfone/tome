// Hovers each part of the greeting's face on the web app and screenshots it; then clicks the nose.
import { chromium } from '@playwright/test';
const out = process.argv[2] ?? 'screenshots';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
const errs = []; p.on('pageerror', e => errs.push(String(e)));
await p.goto('http://127.0.0.1:12200/', { waitUntil: 'load' });
await p.waitForTimeout(1500);
const name = p.locator('.open-field input');
if (await name.count()) { await name.fill('owner'); await name.press('Enter'); }
const hero = p.locator('.hello .tome-face.on'); await hero.waitFor({ timeout: 20000 });
await p.waitForTimeout(1500);
const bb = await hero.boundingBox();
const u = bb.height / (2 * 3.4) / 100, cx = bb.x + bb.width / 2, cy = bb.y + bb.height / 2;
const at = { eyeL: [358, 390], eyeR: [642, 390], nose: [515, 450], smile: [501, 716] };
for (const [k, [x, y]] of Object.entries(at)) {
  // approach in steps, as a hand would; the face moves toward the cursor, so settle and re-aim once
  await p.mouse.move(cx + (x - 500) * u, cy + (y - 532) * u, { steps: 8 });
  await p.waitForTimeout(900);
  await hero.screenshot({ path: `${out}/hover-${k}.png` });
}
await p.mouse.move(cx + 15 * u, cy - 82 * u, { steps: 6 }); await p.waitForTimeout(500);
await p.mouse.down(); await p.mouse.up(); await p.waitForTimeout(350);
await hero.screenshot({ path: `${out}/hover-click.png` });
console.log('errors:', errs.length, errs.slice(0, 3));
await b.close();
