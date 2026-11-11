// Every chat widget through a real model turn on the web app (headless): asks, waits for the card, takes a
// screenshot of it, and for the ticket and the watch presses their button.   node scripts/widgets-look.mjs <dir> [only]
import { chromium } from '@playwright/test';
const out = process.argv[2] ?? 'screenshots', only = process.argv[3];
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' ' + extra : ''}`); ok ? pass++ : fail++; };
const CASES = [
  ['perp', 'Show me the ETH perp on Hyperliquid. One line.', '.card:has(.tiles):has(.pchart)'],
  ['feargreed', 'Show me the crypto fear and greed index.', '.card:has(.fg-now)'],
  ['news', 'Show me the latest news headlines about bitcoin.', '.card:has(.items)'],
  ['traders', 'Who are the top Polymarket traders this week? Show the leaderboard.', '.card:has(table):has-text("Top traders")'],
  ['posts', 'Show me recent posts from @business on X.', '.card:has-text("Recent posts")'],
  ['ticket', 'Give me a trade ticket to long SOL with $25 at 3x, stop 4%, in practice.', '.card.ticket'],
  ['watch', 'Tell me once when the BTC price is above 1 dollar. Just a watch, no trade.', '.card.watch'],
];
const b = await chromium.launch();
const errs = [];
for (const [key, prompt, sel] of CASES) {
  if (only && only !== key) continue;
  const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
  p.on('pageerror', e => errs.push(`${key}: ${e}`));
  await p.goto('http://127.0.0.1:12200/', { waitUntil: 'load' });
  await p.waitForTimeout(1200);
  const name = p.locator('.open-field input');
  if (await name.count()) { await name.fill('owner'); await name.press('Enter'); await p.waitForTimeout(1000); }
  await p.locator('textarea').first().fill(prompt);
  await p.keyboard.press('Enter');
  const card = p.locator(sel).first();
  const got = await card.waitFor({ timeout: 120000 }).then(() => true).catch(() => false);
  check(`${key}: the card appears`, got);
  if (!got) { await p.screenshot({ path: `${out}/w-${key}-missing.png` }); await p.close(); continue; }
  await p.waitForTimeout(3500);
  if (key === 'perp') { await card.getByRole('button', { name: 'Candles' }).click(); await p.waitForTimeout(2500); check('perp: candles draw', await card.locator('.pchart-up, .pchart-down').count() > 10); }
  if (key === 'traders') { await card.locator('tbody tr').first().click(); await p.waitForTimeout(3500); check('traders: a trader\'s recent trades load', await card.locator('.traders-t .item').count() >= 2); }
  if (key === 'feargreed') check('fear and greed: history line drawn', await card.locator('.series svg path').count() === 1);
  if (key === 'news') check('news: headlines with links', await card.locator('.item a').count() >= 1);
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: `${out}/w-${key}.png` });
  if (key === 'ticket') {
    const btn = card.getByRole('button', { name: /^(Long|Short) / });
    check('ticket: prefilled as asked', /Long SOL 3x/.test(await btn.innerText()), await btn.innerText());
    await btn.click();
    const req = p.getByRole('button', { name: 'Approve' }).first();
    check('ticket: its button only asks (an approval card appears)', await req.waitFor({ timeout: 20000 }).then(() => true).catch(() => false));
    await p.waitForTimeout(800);
    await p.screenshot({ path: `${out}/w-ticket-asked.png` });
    await p.getByRole('button', { name: 'Reject' }).first().click().catch(() => {});
  }
  if (key === 'watch') {
    await card.getByRole('button', { name: 'Watch', exact: true }).click();
    // a condition that already holds can fire on the first check, before "Watching" is ever seen
    check('watch: starts', await card.getByText(/Watching|Told you/).first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false));
    const told = await card.getByText('Told you').waitFor({ timeout: 90000 }).then(() => true).catch(() => false);
    check('watch: tells you once the condition holds', told);
    await card.screenshot({ path: `${out}/w-watch-after.png` });
  }
  await p.close();
}
check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log(`\n${pass}/${pass + fail} passed`);
await b.close();
process.exit(fail ? 1 : 0);
