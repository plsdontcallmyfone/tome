// Opens a strategy's workflow page on the web app and screenshots it (headless).
import { chromium } from '@playwright/test';
const out = process.argv[2] ?? 'screenshots';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); p.on('pageerror', e => errs.push(String(e)));
await p.goto('http://127.0.0.1:12200/strategies', { waitUntil: 'networkidle' });
const name = p.locator('.open-field input');
if (await name.count()) { await name.fill('owner'); await name.press('Enter'); await p.waitForTimeout(1500); }
let id = process.argv[3];
if (!id) {
  const rows = await p.evaluate(async () => { const r = await fetch('http://127.0.0.1:12201/api/strategies', { headers: { 'x-tome-user': 'owner' } }); return r.json(); });
  console.log('strategies:', Array.isArray(rows) ? rows.map(r => `${r.id} ${r.status} s${r.draft.signals.length} t${r.draft.triggers.length} a${r.draft.actions.length} ${r.draft.name}`).join('\n  ') : JSON.stringify(rows).slice(0, 200));
  id = Array.isArray(rows) && rows.length ? [...rows].sort((a, b) => (b.draft.triggers.length + b.draft.signals.length) - (a.draft.triggers.length + a.draft.signals.length))[0].id : null;
}
if (id) {
  await p.goto(`http://127.0.0.1:12200/strategies/${id}`, { waitUntil: 'load' });
  await p.locator('.wf-node').first().waitFor({ timeout: 30000 });
  await p.waitForTimeout(4000);
  console.log('nodes:', await p.locator('.wf-node').count(), 'edges:', await p.locator('.wf-edges path').count());
  await p.screenshot({ path: `${out}/workflow.png` });
  await p.setViewportSize({ width: 390, height: 800 }); await p.waitForTimeout(800);
  await p.screenshot({ path: `${out}/workflow-narrow.png` });
  console.log('overflow at 390:', await p.evaluate(() => document.documentElement.scrollWidth > innerWidth));
}
console.log('errors:', errs.length, errs.slice(0, 4));
await b.close();
