// A practice trade from the workflow page, end to end (headless): tome asks, Approve is pressed in the right
// column, the fill shows on the graph and in holdings, the position is closed, and the result line draws.
// Needs the dev API (12201) and web app (12200). It works on a fresh copy of test user owner's newest
// strategy, made with psql in the dev database `tome`, so the original is left alone.
import { execFileSync } from 'node:child_process';
import { chromium } from '@playwright/test';
const out = process.argv[2] ?? 'screenshots';
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' ' + extra : ''}`); ok ? pass++ : fail++; };
const H = { 'x-tome-user': 'owner' };
const get = async (p) => (await fetch('http://127.0.0.1:12201' + p, { headers: H })).json();
const until = async (fn, ms = 20000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await new Promise(r => setTimeout(r, 500)); } };
const src = process.argv[3] ?? (await get('/api/strategies')).find(r => r.draft.actions.length === 1 && r.draft.actions[0].kind === 'open')?.id;
if (!/^[0-9a-f-]{36}$/.test(src ?? '')) { console.log('no strategy to copy'); process.exit(1); }
const id = execFileSync('psql', ['-At', 'tome', '-c', `insert into strategies (user_id, draft, mode, status) select user_id, jsonb_set(draft, '{name}', to_jsonb('Check copy: ' || (draft->>'name'))), 'practice', 'draft' from strategies where id = '${src}' returning id`]).toString().trim().split('\n')[0];
console.log('copy', id);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; p.on('pageerror', e => errs.push(String(e)));
await p.goto('http://127.0.0.1:12200/strategies', { waitUntil: 'load' });
await p.waitForTimeout(1200);
const name = p.locator('.open-field input');
if (await name.count()) { await name.fill('owner'); await name.press('Enter'); await p.waitForTimeout(1200); }
await p.goto(`http://127.0.0.1:12200/strategies/${id}`, { waitUntil: 'load' });
await p.locator('.wf-node').first().waitFor({ timeout: 30000 });
await p.getByRole('button', { name: 'Start' }).click();
const asked = await until(async () => ((await get(`/api/strategies/${id}`)).pending ?? []).length > 0, 90000);
check('the running strategy asks to trade', Boolean(asked));
if (asked) {
  await p.locator('.wf-node.action .chip', { hasText: 'Asked' }).waitFor({ timeout: 15000 }).catch(() => {});
  check('the action node says Asked', await p.locator('.wf-node.action .chip', { hasText: 'Asked' }).count() === 1);
  await p.screenshot({ path: `${out}/wft-1-asked.png` });
  await p.locator('.wfp-side').getByRole('button', { name: 'Approve' }).click();
  const filled = await until(async () => ((await get(`/api/strategies/${id}`)).positions ?? []).some(x => !x.closed_at), 20000);
  check('Approve on the workflow page fills in practice', Boolean(filled));
  await p.locator('.wf-node.action .chip', { hasText: 'Practice fill' }).waitFor({ timeout: 15000 }).catch(() => {});
  check('the action node says Practice fill', await p.locator('.wf-node.action .chip', { hasText: 'Practice fill' }).count() === 1);
  await p.waitForTimeout(1500);
  check('holdings lists the open position', await p.locator('.wfp-side .ss-row').count() >= 1);
  await p.screenshot({ path: `${out}/wft-2-filled.png` });
  // close it: stop and close writes the result
  const s0 = (await get(`/api/strategies/${id}`)).strategy.status;
  if (s0 === 'running') {
    const hold = p.getByRole('button', { name: /Hold to stop/ }); const bb = await hold.boundingBox();
    await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.mouse.down(); await p.waitForTimeout(1600); await p.mouse.up();
  } else console.log('  status after fill:', s0);
  const closed = await until(async () => (await get(`/api/strategies/${id}/pnl?mode=practice`)).closed >= 1, 30000);
  const pnl = await get(`/api/strategies/${id}/pnl?mode=practice`);
  check('closing writes a realised result', Boolean(closed), JSON.stringify({ closed: pnl.closed, realisedUsd: pnl.realisedUsd, points: pnl.points.length }));
  await p.locator('.ss-chart svg').waitFor({ timeout: 30000 }).catch(() => {});
  check('the result line is drawn', await p.locator('.ss-chart svg path.pchart-line').count() === 1);
  const pos = (await get(`/api/strategies/${id}`)).positions;
  const sum = pos.filter(x => x.closed_at).reduce((a, x) => a + Number(x.pnl_usd), 0);
  check('the line ends at the sum of the closed positions', Math.abs(sum - pnl.realisedUsd) < 1e-6 && Math.abs((pnl.points.at(-1)?.[1] ?? NaN) - sum) < 1e-6, `${sum}`);
  await p.getByRole('tab', { name: 'Transactions' }).click(); await p.waitForTimeout(600);
  check('transactions list the request and the order', await p.locator('.wfp-side .ss-row').count() >= 2);
  await p.screenshot({ path: `${out}/wft-3-closed.png` });
}
check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
console.log(`\n${pass}/${pass + fail} passed`);
await b.close();
process.exit(fail ? 1 : 0);
