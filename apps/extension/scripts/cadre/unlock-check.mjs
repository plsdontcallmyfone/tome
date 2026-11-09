// Headless Chromium check of the wallet's lock -> unlock flow, repeated: lock from the settings
// menu, type the password, ONE click on Continue, and home must come back. Never a real
// browser profile (throwaway .unlock-profile/). Loads dist/ (run `pnpm build` first).
//
//   node scripts/cadre/unlock-check.mjs [runs=20] [--diag]
//
// --diag records, per run, where the mouse events of the click landed (capture listeners on
// the document) and whether the button moved between the press and the release. Exits 1 when
// any run needed more than one click.
import { ed25519 } from '@noble/curves/ed25519';
import { base58 } from '@scure/base';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchWallet, seedWallet } from './seed-wallet.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIST = path.join(ROOT, 'dist');
const PROFILE = path.join(ROOT, '.unlock-profile');
const PASSWORD = 'cadre-unlock-check-pw-1';
const RUNS = Number(process.argv.find(a => /^\d+$/.test(a)) ?? 20);
const DIAG = process.argv.includes('--diag');
// --sweep visits a few busy pages before each lock (as the UI check's page sweep does)
const SWEEP = process.argv.includes('--sweep');

rmSync(PROFILE, { recursive: true, force: true });
const seed = new Uint8Array(32).map((_, i) => (i * 53 + 7) & 0xff);
const pub = ed25519.getPublicKey(seed);
const ME = base58.encode(pub);
const SECRET = base58.encode(new Uint8Array([...seed, ...pub]));

const mock = spawn(process.execPath, [path.join(ROOT, 'scripts/cadre/mock-rpc.mjs')], {
  env: { ...process.env, MOCK_ACCOUNT: ME },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((res, rej) => {
  let out = '';
  mock.stdout.on('data', d => {
    out += String(d);
    if (out.includes('cadre api mock')) res();
  });
  mock.on('exit', c => rej(new Error(`mock exited with ${c}: ports 10680-10684 in use?`)));
});
const NET = {
  id: 'mock',
  name: 'Mock',
  solanaChain: 'solana:localnet',
  solanaRpc: 'http://127.0.0.1:10681',
  chainRpc: 'http://127.0.0.1:10682',
  programs: {
    bridge: '7LgyoRiKjNXD1AkMQUePb7TzTvRewEXKKLVzXB5vEjc8',
    storefront: 'DxuuzbuTX32Na4yVDpjo7ZBZQWufFGjzGZASMRpPgXkr',
    reserve: '4FkQcoCMJdRpZW7bK3wnaMoLjYdWaJBDB8xTUGskLY6p',
  },
  mint: '',
  rewardScanDepth: 120,
  cadreApi: 'http://127.0.0.1:10680',
};

const { ctx, sw, extensionId: EXT } = await launchWallet({ dist: DIST, profileDir: PROFILE });
let failures = 0;
try {
  await seedWallet(ctx, { extensionId: EXT, sw, secret: SECRET, password: PASSWORD, network: NET });
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 390, height: 600 });
  const POPUP = `chrome-extension://${EXT}/popup.html#`;
  for (let i = 1; i <= RUNS; i++) {
    await page.goto('about:blank');
    await page.goto(`${POPUP}/`);
    await page.getByTestId('home-page-container').waitFor({ timeout: 20000 });
    if (SWEEP) {
      for (const r of [
        '/activity',
        '/jobs',
        '/agent',
        '/agent/ai',
        '/swap/sol/spl',
        '/bridge',
        '/',
      ])
        await page.goto(`${POPUP}${r}`).then(() => page.waitForTimeout(500));
      await page.getByTestId('home-page-container').waitFor({ timeout: 20000 });
    }
    // record the router's history writes from here on (same document until the unlock)
    await page.evaluate(() => {
      const w = window;
      w.__pushes = [];
      if (!w.__pushPatched) {
        const push = history.pushState.bind(history);
        const replace = history.replaceState.bind(history);
        history.pushState = (st, t, u) => {
          w.__pushes?.push(`push ${String(u).split('#')[1] ?? String(u)}`);
          return push(st, t, u);
        };
        history.replaceState = (st, t, u) => {
          w.__pushes?.push(`replace ${String(u).split('#')[1] ?? String(u)}`);
          return replace(st, t, u);
        };
        w.__pushPatched = true;
      }
    });
    await page.getByTestId('settings-menu-trigger').click();
    await page.getByTestId('settings-lock').click();
    await page.getByTestId('password-input').waitFor({ timeout: 10000 });
    await page.getByTestId('password-input').fill(PASSWORD);
    await page.waitForTimeout(300);
    const lockPushes = (await page.evaluate(() => window.__pushes)).join(' + ');
    if (DIAG)
      await page.evaluate(() => {
        const w = window;
        w.__ev = [];
        const btn = () => document.querySelector('[data-testid=unlock-wallet-btn]');
        for (const t of ['pointerdown', 'mousedown', 'focusout', 'mouseup', 'click'])
          document.addEventListener(
            t,
            e => {
              const r = btn()?.getBoundingClientRect();
              w.__ev.push(
                `${t}@${e.target?.dataset?.testid ?? e.target?.tagName}${'clientY' in e ? ` y=${Math.round(e.clientY)}` : ''} btn.y=${r ? Math.round(r.y) : '-'}`
              );
            },
            true
          );
      });
    const before = await page.getByTestId('unlock-wallet-btn').boundingBox();
    await page.getByTestId('unlock-wallet-btn').click();
    const ok = await page
      .getByTestId('home-page-container')
      .waitFor({ timeout: 15000 })
      .then(
        () => true,
        () => false
      );
    if (!ok) failures++;
    let diag = DIAG ? '' : ` (lock: ${lockPushes})`;
    if (DIAG)
      diag = ` lock: ${lockPushes}; btn.y before=${Math.round(before?.y ?? -1)} ${(await page.evaluate(() => window.__ev ?? [])).join(' | ')}`;
    if (!ok) {
      const btn = page.getByTestId('unlock-wallet-btn');
      diag += ` busy=${await btn.getAttribute('aria-busy').catch(() => '?')} value=${
        (
          await page
            .getByTestId('password-input')
            .inputValue()
            .catch(() => '')
        ).length
      } url=${page.url().split('#')[1]}`;
    }
    console.log(`${ok ? 'PASS' : 'FAIL'} run ${i}: one click unlocks${diag}`);
    if (!ok) {
      // recover for the next run
      await page
        .getByTestId('unlock-wallet-btn')
        .click()
        .catch(() => {});
      await page
        .getByTestId('home-page-container')
        .waitFor({ timeout: 20000 })
        .catch(() => {});
    }
  }
} finally {
  await ctx.close().catch(() => {});
  mock.kill();
  rmSync(PROFILE, { recursive: true, force: true });
}
console.log(`${RUNS - failures}/${RUNS} runs unlocked on the first click`);
process.exit(failures ? 1 : 0);
