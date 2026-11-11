// Asks tome, from a strategy's page, to change the workflow and checks a new revision is saved (live model).
import { chromium } from '@playwright/test';
const out = process.argv[2] ?? 'screenshots';
const H = { 'x-tome-user': 'owner' };
const get = async (p) => (await fetch('http://127.0.0.1:12201' + p, { headers: H })).json();
const rows = await get('/api/strategies');
const id = process.argv[3] ?? rows.find(r => r.status === 'draft' || r.status === 'stopped')?.id;
const before = (await get(`/api/strategies/${id}`)).strategy;
const want = before.draft.actions[0].stopPct === 5 ? 6 : 5;
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; p.on('pageerror', e => errs.push(String(e)));
await p.goto('http://127.0.0.1:12200/strategies', { waitUntil: 'load' });
await p.waitForTimeout(1200);
const name = p.locator('.open-field input');
if (await name.count()) { await name.fill('owner'); await name.press('Enter'); await p.waitForTimeout(1200); }
await p.goto(`http://127.0.0.1:12200/strategies/${id}`, { waitUntil: 'load' });
await p.locator('.wf-node').first().waitFor({ timeout: 30000 });
await p.locator('.wfp-ask textarea').fill(`Set the stop to ${want}% and leave everything else as it is.`);
await p.keyboard.press('Enter');
const t = Date.now(); let after = before;
while (Date.now() - t < 120000) { after = (await get(`/api/strategies/${id}`)).strategy; if (after.revision > before.revision) break; await new Promise(r => setTimeout(r, 1500)); }
await p.waitForTimeout(6000);
const ok = after.revision === before.revision + 1 && after.draft.actions[0].stopPct === want;
console.log(`${ok ? 'PASS' : 'FAIL'} tome saved a new revision with the stop at ${want}%: revision ${before.revision} -> ${after.revision}, stop ${after.draft.actions[0].stopPct}`);
const shown = (await p.locator('.wf-node.action').first().innerText()).includes(`-${want}%`);
console.log(`${shown ? 'PASS' : 'FAIL'} the graph shows the new stop`);
await p.screenshot({ path: `${out}/wf-6-chat.png` });
console.log('page errors:', errs.length, errs.slice(0, 2));
await b.close();
process.exit(ok && shown ? 0 : 1);
