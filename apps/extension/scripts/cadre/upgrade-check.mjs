// Upgrade in place: a wallet made with an older build (an earlier rebrand, e.g. danishseal
// cadre-extension main) gets this build's files at the SAME path, as when someone rebuilds or
// swaps the folder Chrome loaded. Same extension id, same storage. Checks that this build's
// background runs (not a cached old one), the old phrase opens as Account 1, and the account
// sheet, Create new account and the Agent pages work.
//
//   OLD_DIST=../cadre-ext-main/dist pnpm cadre:test:upgrade
// Build the old one with: git worktree add ../cadre-ext-main origin/main, pnpm i, pnpm build.
// Headless Playwright Chromium, throwaway profile in .upgrade-profile/; no ports, no network.
import { chromium } from '@playwright/test';
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OLD = path.resolve(ROOT, process.env.OLD_DIST ?? '../cadre-ext-main/dist');
const NEW = path.join(ROOT, 'dist');
const EXT = path.join(ROOT, '.upgrade-ext');
const PROFILE = path.join(ROOT, '.upgrade-profile');
const PASSWORD = 'upgrade-check-pw-1';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` | ${detail}`}`);
};

if (!existsSync(path.join(OLD, 'manifest.json'))) {
  console.error(`no old build at ${OLD} (set OLD_DIST)`);
  process.exit(1);
}

async function launch() {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1273, height: 700 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run'],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  return { ctx, sw, id: new URL(sw.url()).host };
}

rmSync(PROFILE, { recursive: true, force: true });
rmSync(EXT, { recursive: true, force: true });

// 1. the old build makes a phrase wallet (the wallet's own sign-up)
cpSync(OLD, EXT, { recursive: true });
{
  const { ctx, id } = await launch();
  await sleep(1500);
  const p = ctx.pages().find(x => x.url().includes(id)) ?? (await ctx.newPage());
  if (!p.url().includes(id)) await p.goto(`chrome-extension://${id}/index.html#/`);
  await p.getByTestId('sign-up-btn').click();
  await p.waitForURL('**/back-up-secret-key');
  await p.getByTestId('back-up-secret-key-btn').click();
  await p.waitForURL('**/set-password');
  await p.getByTestId('set-or-enter-password-input').fill(PASSWORD);
  await sleep(150);
  await p.getByTestId('set-password-btn').click();
  await p.getByTestId('home-page-container').waitFor({ timeout: 30000 });
  await sleep(1000);
  await ctx.close();
}

// 2. this build at the same path
rmSync(EXT, { recursive: true, force: true });
cpSync(NEW, EXT, { recursive: true });
const want = JSON.parse(readFileSync(path.join(NEW, 'manifest.json'), 'utf8')).background
  .service_worker;
const { ctx, sw, id } = await launch();
try {
  await sleep(2000);
  check(
    "this build's background runs and answers",
    sw.url().endsWith(`/${want}`) &&
      (await sw.evaluate(() => chrome.runtime.onMessage.hasListeners())),
    sw.url()
  );
  const p = await ctx.newPage();
  const ui = type =>
    p.evaluate(t => chrome.runtime.sendMessage({ channel: 'cadre-wallet:ui', type: t }), type);
  await p.goto(`chrome-extension://${id}/index.html#/`);
  await p.getByTestId('password-input').waitFor({ timeout: 15000 });
  await p.getByTestId('password-input').fill(PASSWORD);
  await sleep(150);
  await p.getByTestId('unlock-wallet-btn').click();
  for (let i = 0; i < 40 && p.url().includes('/unlock'); i++) await sleep(1000);
  await sleep(2000);
  const st = (await ui('state'))?.result;
  check(
    'old phrase opens as Account 1 (selected, unlocked)',
    st && !st.locked && st.accounts.length === 1 && st.selected?.name === 'Account 1',
    JSON.stringify(st?.accounts ?? null)
  );

  await p.getByTestId('switch-account-trigger').first().click();
  await p.getByTestId('create-account-btn').waitFor({ timeout: 10000 });
  const btn = await p.getByTestId('create-account-btn').boundingBox();
  const dlg = await p.locator('[role=dialog]').boundingBox();
  check(
    'account sheet lists the account; buttons fit inside it',
    /Account 1/.test(await p.locator('[role=dialog]').innerText()) &&
      !!btn &&
      !!dlg &&
      btn.x + btn.width <= dlg.x + dlg.width + 1
  );
  await p.getByTestId('create-account-btn').click();
  let names = '';
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    names = ((await ui('state'))?.result?.accounts ?? []).map(a => a.name).join(',');
    if (names.includes('Account 2')) break;
  }
  check('Create new account adds Account 2', names === 'Account 1,Account 2', names);

  for (const [route, text] of [
    ['/agent/rewards', 'Mine on this computer'],
    ['/agent/town', 'Town'],
    ['/agent/profile', 'Agent profile'],
    ['/agent/register', 'profile'],
  ]) {
    await p.goto(`chrome-extension://${id}/index.html#${route}`);
    await sleep(2500);
    const body = await p.locator('body').innerText();
    check(`agent page ${route} opens`, p.url().endsWith(route) && body.includes(text), p.url());
  }
} catch (e) {
  check('upgrade-check ran to the end', false, String(e?.message ?? e).split('\n')[0]);
} finally {
  await ctx.close();
  rmSync(EXT, { recursive: true, force: true });
  rmSync(PROFILE, { recursive: true, force: true });
}

const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} upgrade checks passed`);
process.exit(failed ? 1 : 0);
