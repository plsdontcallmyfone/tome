// Branches end to end (live model, headless): tome drafts a two-branch strategy, the graph fans out, and in
// practice only the branch whose trigger holds asks to trade.
import { chromium } from '@playwright/test';
const out = process.argv[2] ?? 'screenshots';
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' ' + extra : ''}`); ok ? pass++ : fail++; };
const H = { 'x-tome-user': 'owner' };
const get = async (p) => (await fetch('http://127.0.0.1:12201' + p, { headers: H })).json();
const until = async (fn, ms = 20000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await new Promise(r => setTimeout(r, 700)); } };
const had = new Set((await get('/api/strategies')).map(r => r.id));
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; p.on('pageerror', e => errs.push(String(e)));
await p.goto('http://127.0.0.1:12200/', { waitUntil: 'load' });
await p.waitForTimeout(1500);
const name = p.locator('.open-field input');
if (await name.count()) { await name.fill('owner'); await name.press('Enter'); await p.waitForTimeout(1200); }
await p.locator('textarea').first().fill('Draft one strategy with two branches on BTC, checked every 15 seconds: if the BTC price is above 1 dollar, go long BTC with $20 margin at 2x; if the BTC price is below 1 dollar, go short BTC with $20 margin at 2x. Stop 5%, target 10% on both. Budget $40. Do not ask me questions, just draft it.');
await p.keyboard.press('Enter');
const made = await until(async () => (await get('/api/strategies')).find(r => !had.has(r.id)), 150000);
check('tome drafted a new strategy', Boolean(made));
if (made) {
  const d = made.draft;
  const whens = d.actions.map(a => (a.when ?? []).join(','));
  check('its two actions wait on different triggers', d.actions.length === 2 && d.triggers.length === 2 && whens[0] && whens[1] && whens[0] !== whens[1], JSON.stringify(whens));
  await p.waitForTimeout(4000);
  await p.goto(`http://127.0.0.1:12200/strategies/${made.id}`, { waitUntil: 'load' });
  await p.locator('.wf-node').first().waitFor({ timeout: 30000 });
  await p.waitForTimeout(3500);
  check('the graph has no shared "and" join (each trigger leads to its own action)', await p.locator('.wf-join').count() === 0);
  check('five or six nodes and an edge into each action', await p.locator('.wf-node').count() >= 5 && await p.locator('.wf-edges path').count() >= 4);
  await p.screenshot({ path: `${out}/wfb-1-draft.png` });
  await p.getByRole('button', { name: 'Start' }).click();
  const asked = await until(async () => ((await get(`/api/strategies/${made.id}`)).pending ?? []).length > 0, 90000);
  check('a branch asks to trade', Boolean(asked));
  await p.waitForTimeout(20000);      // another engine check or two: the other branch must stay quiet
  const acts = (await get(`/api/strategies/${made.id}/activity`)).rows.filter(r => r.kind === 'request');
  check('only the long branch asked, once', acts.length === 1 && acts[0].side === 'long', JSON.stringify(acts.map(a => [a.side, a.status])));
  await p.waitForTimeout(1500);
  check('one action node says Asked', await p.locator('.wf-node.action .chip', { hasText: 'Asked' }).count() === 1);
  await p.screenshot({ path: `${out}/wfb-2-asked.png` });
  const hold = p.getByRole('button', { name: /Hold to stop/ }); const bb = await hold.boundingBox();
  await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.mouse.down(); await p.waitForTimeout(1600); await p.mouse.up();
  await until(async () => (await get(`/api/strategies/${made.id}`)).strategy.status !== 'running', 15000);
}
check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
console.log(`\n${pass}/${pass + fail} passed`);
await b.close();
process.exit(fail ? 1 : 0);
