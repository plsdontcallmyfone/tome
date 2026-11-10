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
 * Onboards through the wallet's own pages in the side panel (import key, set password), then sets the
 * network. Hooks: onWelcome(page) and onImportFilled(page) for screenshots or checks.
 */
export async function seedWallet(
  ctx,
  { extensionId, sw, phrase, secret, password, network, onWelcome, onImportFilled, watch }
) {
  // setup runs where a user does it: in the side panel's Wallet view (tome has no tabs or popups).
  // The hooks get the panel page (for screenshots); the steps run in the wallet frame.
  const panel = await ctx.newPage();
  watch?.(panel, 'onboarding');
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  // signed out, the opening screen covers the tabs and offers its own Wallet link
  await panel
    .getByRole('tab', { name: 'Wallet' })
    .or(panel.getByRole('button', { name: 'Wallet', exact: true }))
    .first()
    .click();
  await panel.locator('iframe[title=Wallet]').waitFor({ timeout: 15000 });
  const frame = () => panel.frames().find(f => f.url().includes('/popup.html'));
  for (let i = 0; i < 50 && !frame(); i++) await sleep(100);
  const onb = frame();
  if (!onb) throw new Error('the wallet did not load in the side panel');
  await onb.goto(`chrome-extension://${extensionId}/popup.html#/get-started`);
  await onb.getByTestId('import-base58-btn').waitFor({ timeout: 15000 });
  await sleep(300);
  await onWelcome?.(panel);
  if (phrase) {
    await onb.getByTestId('sign-in-link').click();
    const words = phrase.trim().split(/\s+/);
    for (let i = 0; i < words.length; i++)
      await onb.getByTestId(`mnemonic-input-${i + 1}`).fill(words[i]);
    await onImportFilled?.(panel);
    await onb.getByTestId('sign-in-btn').click();
  } else {
    await onb.getByTestId('import-base58-btn').click();
    await onb.getByTestId('import-base58-input').fill(secret);
    await onImportFilled?.(panel);
    await onb.getByTestId('import-base58-submit').click();
  }
  await onb.waitForURL('**/set-password', { timeout: 15000 });
  await onb.getByTestId('set-or-enter-password-input').fill(password);
  await sleep(200);
  await onb.getByTestId('set-password-btn').click();
  await onb.getByTestId('home-page-container').waitFor({ timeout: 30000 });
  await panel.close();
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

// tome has no popup windows: approvals appear over the side panel (an iframe titled "Approval").
// These helpers open the panel page when no test opened one, wait for a new approval there and answer it.
const answered = new WeakMap();

async function panelPage(ctx) {
  const [sw] = ctx.serviceWorkers();
  const id = new URL(sw.url()).host;
  let p = ctx.pages().find(x => x.url().startsWith(`chrome-extension://${id}/sidepanel.html`));
  if (!p) {
    p = await ctx.newPage();
    await p.goto(`chrome-extension://${id}/sidepanel.html`);
  }
  return p;
}

async function answerInPanel(ctx, { approve = true, timeout = 15000 } = {}) {
  const done = answered.get(ctx) ?? new Set();
  answered.set(ctx, done);
  const p = await panelPage(ctx);
  const frameEl = p.locator('iframe[title=Approval]');
  const deadline = Date.now() + timeout;
  let src = null;
  for (;;) {
    src = await frameEl.getAttribute('src', { timeout: 300 }).catch(() => null);
    if (src && !done.has(src)) break;
    if (Date.now() > deadline) throw new Error('no approval appeared in the side panel');
    await sleep(150);
  }
  done.add(src);
  const f = p.frameLocator('iframe[title=Approval]');
  const sel = approve ? '[data-testid=approve]' : '[data-testid=reject]';
  await f.locator(sel).waitFor({ timeout });
  await sleep(300);
  const headline = await f
    .locator('[data-testid=approval-headline]')
    .textContent({ timeout: 1000 })
    .catch(() => null);
  const body = await f.locator('body').innerText();
  await f.locator(sel).click();
  return { headline, body };
}

/** Answers the next approval (in the side panel). Call it before the action that asks, then await both. */
export async function answerNextApproval(ctx, opts = {}) {
  return answerInPanel(ctx, opts);
}

/** Approvals in the order they appear, so a flow that asks twice in a row cannot race the waiter. */
export function approvalQueue(ctx) {
  let chain = Promise.resolve();
  return {
    next(opts = {}) {
      const r = chain.then(() => answerInPanel(ctx, opts));
      chain = r.catch(() => {});
      return r;
    },
  };
}
