// The research cards in the panel, headless, with real data and no model. Needs services/api/evals/cards-serve.ts on
// 12227 and a build pointed at it:  TOME_API=http://127.0.0.1:12227 TOME_DIST=<dist> pnpm build:dev
//   node scripts/cards-look.mjs <dist> <screenshots dir> [width]     (TOME_CHROME: another Chromium)
import { chromium } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [dist, shots, width = '400'] = process.argv.slice(2);
let bad = 0;
const check = (name, ok) => {
  if (!ok) bad++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
};
const profile = mkdtempSync(path.join(os.tmpdir(), 'tome-cards-'));
const ctx = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.TOME_CHROME,
  headless: true,
  viewport: { width: Number(width), height: 860 },
  args: [
    '--headless=new',
    `--disable-extensions-except=${dist}`,
    `--load-extension=${dist}`,
    '--no-first-run',
  ],
});
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const url = `chrome-extension://${new URL(sw.url()).host}/sidepanel.html`;
const errs = [];
// Polymarket's trader cards from the recorded answers the API tests use
const fx = f =>
  JSON.parse(
    readFileSync(new URL(`../../../services/signals/test/fixtures/${f}`, import.meta.url), 'utf8')
  ).data;
const rows = fx('polymarket-leaderboard.json').map((r, i) => ({
  rank: i + 1,
  name: r.user_name?.startsWith('0x') ? null : r.user_name,
  address: r.user_id,
  pnlUsd: +r.pnl,
  volumeUsd: +r.volume,
}));
const trades = fx('polymarket-trades.json').map(t => ({
  side: t.side,
  outcome: t.outcome,
  title: t.title,
  sizeUsd: t.size * t.price,
  price: t.price,
  at: new Date(t.timestamp * 1000).toISOString(),
  url: null,
}));
const CASES = [
  ['fed', 'fed odds'],
  ['prediction', 'prediction markets'],
  ['markets', 'compare markets'],
  ['stock', 'nvda stock'],
  ['mood', 'market mood'],
  ['news', 'bitcoin news'],
  ['hl-traders', 'hyperliquid traders'],
  ['traders', 'recorded top list'],
  ['portfolio', 'my portfolio'],
];
async function run([key, say]) {
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push(`${key}: ${e.message}`));
  if (key === 'traders') {
    await p.route('**/api/chat', r =>
      r.fulfill({
        contentType: 'text/event-stream',
        headers: { 'access-control-allow-origin': '*' },
        body: `event: card\ndata: ${JSON.stringify({ kind: 'traders', data: { venue: 'polymarket', period: 'week', rows } })}\n\n`,
      })
    );
    await p.route('**/api/traders/trades**', r =>
      r.fulfill({ json: { rows: trades }, headers: { 'access-control-allow-origin': '*' } })
    );
  }
  await p.goto(url);
  const connect = p.getByRole('button', { name: 'Connect', exact: true });
  await p.getByRole('button', { name: 'Settings' }).or(connect).first().waitFor();
  if (await connect.isVisible()) await connect.click();
  await p.getByRole('button', { name: 'Settings' }).waitFor();
  await p.fill('textarea', say);
  await p.keyboard.press('Enter');
  const c = p.locator('.card.wx').first();
  const ok = await c.waitFor({ timeout: 30000 }).then(
    () => true,
    () => false
  );
  check(`${key}: the card appears`, ok);
  if (ok) {
    if (['markets', 'stock', 'mood'].includes(key))
      check(
        `${key}: its line is drawn`,
        await c
          .locator('.pchart-line')
          .waitFor({ timeout: 15000 })
          .then(
            () => true,
            () => false
          )
      );
    if (key === 'fed' || key === 'traders') {
      await c.locator('button.wx-row').first().click();
      const inside = key === 'fed' ? c.locator('.series svg') : c.locator('.wx-row').first();
      check(
        `${key}: a row opens its detail`,
        await inside.waitFor({ timeout: 15000 }).then(
          () => true,
          () => false
        )
      );
      await p.waitForTimeout(500);
      await p.screenshot({ path: `${shots}/k-${key}-open.png` });
      if (key === 'fed') {
        await c.locator('.wx-buy .up').click();
        check(
          'fed: Yes only sends a message',
          /^I want to buy Yes on .* in practice\.$/.test(
            await p.locator('.msg-u').last().innerText()
          )
        );
      }
      await c.locator('.wx-back').click();
      await p.waitForTimeout(500);
    }
    await p.waitForTimeout(700);
    check(
      `${key}: nothing overflows`,
      await p.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          [...document.querySelectorAll('.wx')].every(e => e.scrollWidth <= e.clientWidth + 1)
      )
    );
  }
  await p.screenshot({ path: `${shots}/k-${key}.png` });
  await p.close();
}
// the first signs in; the rest share it, three at a time
const run1 = c => run(c).catch(e => check(`${c[0]}: ${e.message.split('\n')[0]}`, false));
await run1(CASES[0]);
for (let i = 1; i < CASES.length; i += 3) await Promise.all(CASES.slice(i, i + 3).map(run1));
check(`no page errors ${errs.join(' | ')}`, errs.length === 0);
await ctx.close();
rmSync(profile, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
