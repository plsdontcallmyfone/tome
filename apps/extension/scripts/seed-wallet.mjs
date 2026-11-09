// Headless helpers to load the built extension and seed a throwaway test wallet, shared by
// the UI check here and by the side panel e2e. Headless Chromium with a throwaway profile only;
// never a real browser profile.
//
//   import { launchWallet, seedWallet } from '<tome>/apps/extension/scripts/seed-wallet.mjs';
//   const { ctx, extensionId, sw } = await launchWallet({ dist, profileDir });
//   await seedWallet(ctx, { extensionId, sw, secret, password, network });
//
// Pass `phrase` (a BIP-39 test phrase: accounts get Solana + EVM addresses) or `secret` (a base58
// 64-byte ed25519 secret key, Solana only). Test keys only. `network` is a full Network object
// (src/shared/tome/networks.ts); it becomes the only saved network and the selected one. Pages
// loaded after this see window.ethereum (EIP-6963 "tome") and the Wallet Standard wallet "tome".
import { chromium } from '@playwright/test';

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Launches headless Chromium with the unpacked extension; the id comes from its service worker. */
export async function launchWallet({ dist, profileDir, viewport = { width: 1200, height: 800 } }) {
  const ctx = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    viewport,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--no-first-run'],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extensionId = new URL(sw.url()).host;
  await sleep(800);
  // the install opens the onboarding tab; close it, seedWallet opens its own
  for (const p of ctx.pages()) if (p.url().includes(extensionId)) await p.close();
  return { ctx, sw, extensionId };
}

/**
 * Onboards through the wallet's own pages (import base58 key, set password), then sets the
 * network. Hooks: onWelcome(page) and onImportFilled(page) for screenshots or checks.
 */
export async function seedWallet(
  ctx,
  { extensionId, sw, phrase, secret, password, network, onWelcome, onImportFilled, watch }
) {
  const onb = await ctx.newPage();
  watch?.(onb, 'onboarding');
  await onb.goto(`chrome-extension://${extensionId}/index.html#/get-started`);
  await onb.getByTestId('import-base58-btn').waitFor({ timeout: 15000 });
  await sleep(300);
  await onWelcome?.(onb);
  if (phrase) {
    await onb.getByTestId('sign-in-link').click();
    const words = phrase.trim().split(/\s+/);
    for (let i = 0; i < words.length; i++)
      await onb.getByTestId(`mnemonic-input-${i + 1}`).fill(words[i]);
    await onImportFilled?.(onb);
    await onb.getByTestId('sign-in-btn').click();
  } else {
    await onb.getByTestId('import-base58-btn').click();
    await onb.getByTestId('import-base58-input').fill(secret);
    await onImportFilled?.(onb);
    await onb.getByTestId('import-base58-submit').click();
  }
  await onb.waitForURL('**/set-password', { timeout: 15000 });
  await onb.getByTestId('set-or-enter-password-input').fill(password);
  await sleep(200);
  await onb.getByTestId('set-password-btn').click();
  await onb.getByTestId('home-page-container').waitFor({ timeout: 30000 });
  await onb.close();
  if (network) await setNetwork(sw, network);
}

/** Replaces the saved networks with `network` and selects it (no auto-lock). */
export async function setNetwork(sw, network) {
  await sw.evaluate(async n => {
    await chrome.storage.local.set({
      'tome:networks': [n],
      'tome:settings': { networkId: n.id, autoLockMinutes: 0, autoLockV: 1, theme: 'system' },
    });
  }, network);
}

/**
 * Approves (or rejects) the next approval window the wallet opens. Call it before the page
 * action that triggers the request, then await both.
 */
export async function answerNextApproval(ctx, { approve = true, timeout = 15000 } = {}) {
  const ap = await ctx.waitForEvent('page', { timeout });
  const sel = approve ? '[data-testid=approve]' : '[data-testid=reject]';
  await ap.waitForSelector(sel, { timeout });
  await ap.waitForTimeout(300);
  const headline = await ap.textContent('[data-testid=approval-headline]').catch(() => null);
  const body = await ap.locator('body').innerText();
  await ap.click(sel).catch(() => {});
  return { headline, body };
}

/**
 * Every approval window the wallet opens, in order, so a flow that opens two in a row cannot
 * race the waiter. `next({ approve })` answers the next one (waiting if none is open yet).
 */
export function approvalQueue(ctx) {
  const seen = [];
  const waiters = [];
  // only approval windows (popup.html#/approve/...), not pages the check opens itself
  ctx.on('page', p => {
    p.waitForURL(u => u.href.includes('popup.html'), { timeout: 10000 }).then(
      () => {
        if (waiters.length) waiters.shift()(p);
        else seen.push(p);
      },
      () => {}
    );
  });
  const nextPage = timeout =>
    seen.length
      ? Promise.resolve(seen.shift())
      : new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error('no approval window opened')), timeout);
          waiters.push(p => (clearTimeout(t), resolve(p)));
        });
  return {
    async next({ approve = true, timeout = 15000 } = {}) {
      const ap = await nextPage(timeout);
      const sel = approve ? '[data-testid=approve]' : '[data-testid=reject]';
      await ap.waitForSelector(sel, { timeout });
      await ap.waitForTimeout(300);
      const headline = await ap.textContent('[data-testid=approval-headline]').catch(() => null);
      const body = await ap.locator('body').innerText();
      await ap.click(sel).catch(() => {});
      return { headline, body };
    },
  };
}
