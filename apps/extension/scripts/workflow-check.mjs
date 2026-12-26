// The workflow page end to end on the web app (headless): graph, edit in place, revisions, a run.
// Needs the dev API on 12201 and the web app on 12200. Uses the newest draft strategy of test user owner
// unless an id is given:  node scripts/workflow-check.mjs <shots dir> [strategy id]
import { chromium } from '@playwright/test';
const out = process.argv[2] ?? 'screenshots';
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' ' + extra : ''}`); ok ? pass++ : fail++; };
const H = { 'x-tome-user': 'owner', 'content-type': 'application/json' };
const API = 'http://127.0.0.1:12201';
const get = async (p) => (await fetch(API + p, { headers: H })).json();
const until = async (fn, ms = 15000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await new Promise(r => setTimeout(r, 400)); } };
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; p.on('pageerror', e => errs.push(String(e)));
await p.goto('http://127.0.0.1:12200/strategies', { waitUntil: 'load' });
const name = p.locator('.open-field input');
await p.waitForTimeout(1200);
if (await name.count()) { await name.fill('owner'); await name.press('Enter'); await p.waitForTimeout(1200); }
let id = process.argv[3];
if (!id) { const rows = await get('/api/strategies'); id = rows.find(r => r.status === 'draft' || r.status === 'stopped')?.id; }
if (!id) { console.log('no draft strategy to test with'); process.exit(1); }
const before = await get(`/api/strategies/${id}`);
const d = before.strategy.draft;
await p.locator(`a[href="/strategies/${id}"]`).first().click();
await p.locator('.wf-node').first().waitFor({ timeout: 30000 });
await p.waitForTimeout(3500);
check('one node per signal, trigger and action', await p.locator('.wf-node').count() === d.signals.length + d.triggers.length + d.actions.length);
check('an edge from each trigger to its signal', await p.locator('.wf-edges path').count() >= d.triggers.length + 1);
await p.screenshot({ path: `${out}/wf-1-draft.png` });

// edit the stop in place
const revs0 = (await get(`/api/strategies/${id}/revisions`)).current;
const stopBtn = p.getByRole('button', { name: 'Change the stop' }).first();
const newStop = (d.actions[0].stopPct ?? 10) === 7 ? 6 : 7;
await stopBtn.click();
await p.getByLabel('the stop').fill(String(newStop));
await p.keyboard.press('Enter');
await until(async () => (await get(`/api/strategies/${id}`)).strategy.revision === revs0 + 1);
await p.waitForTimeout(800);
const after = await get(`/api/strategies/${id}`);
check('editing the stop saves a new revision', after.strategy.revision === revs0 + 1 && after.strategy.draft.actions[0].stopPct === newStop, `rev ${revs0} -> ${after.strategy.revision}`);
check('the node shows the new stop', (await p.locator('.wf-node.action').first().innerText()).includes(`-${newStop}%`));

// revisions: look at the previous one, restore it
await p.getByRole('button', { name: /Revision \d+, current/ }).click();
await p.screenshot({ path: `${out}/wf-2-revisions.png` });
await p.getByRole('menuitem', { name: new RegExp(`Revision ${revs0}\\b`) }).click();
await p.waitForTimeout(600);
check('an older revision is shown read-only', await p.locator('.wfp-old').count() === 1 && await p.getByRole('button', { name: 'Change the stop' }).count() === 0);
await p.getByRole('button', { name: 'Restore as a new revision' }).click();
await until(async () => (await get(`/api/strategies/${id}`)).strategy.revision === revs0 + 2);
await p.waitForTimeout(800);
const restored = await get(`/api/strategies/${id}`);
check('restore makes a new revision with the old draft', restored.strategy.revision === revs0 + 2 && (restored.strategy.draft.actions[0].stopPct ?? null) === (d.actions[0].stopPct ?? null));

// right column
check('the result card says there is no line without closed trades, or draws one', await p.locator('.ss-none, .ss-chart').count() >= 1);
await p.getByRole('tab', { name: 'Transactions' }).click();
await p.waitForTimeout(400);
await p.screenshot({ path: `${out}/wf-3-side.png` });

// run it (alerts only unless a key is on for every venue) and watch the graph go live
await p.getByRole('button', { name: 'Start' }).click();
await p.getByText(/Running/).first().waitFor({ timeout: 15000 }).catch(() => {});
const st = (await get(`/api/strategies/${id}`)).strategy.status;
check('Start runs it', st === 'running', st);
await p.waitForTimeout(45000);     // one engine check (default every 30 s)
const text = await p.locator('.wf-node.trigger').first().innerText();
check('a trigger shows a live state', /Met|Not yet|No reading|Checking/.test(text), text.replace(/\n/g, ' | ').slice(0, 80));
check('editing is off while it runs', await p.getByRole('button', { name: 'Change the stop' }).count() === 0);
await p.screenshot({ path: `${out}/wf-4-running.png` });
// stop it again (hold)
const hold = p.getByRole('button', { name: /Hold to stop/ });
const bb = await hold.boundingBox();
await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.mouse.down(); await p.waitForTimeout(1600); await p.mouse.up();
await p.waitForTimeout(2500);
const st2 = (await get(`/api/strategies/${id}`)).strategy.status;
check('hold to stop stops it', st2 !== 'running', st2);
await p.setViewportSize({ width: 390, height: 800 }); await p.waitForTimeout(800);
check('no sideways scroll at 390 wide', !(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)));
await p.screenshot({ path: `${out}/wf-5-narrow.png` });
check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
console.log(`\n${pass}/${pass + fail} passed`);
await b.close();
process.exit(fail ? 1 : 0);
