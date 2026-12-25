// Headless loader for the built extension, shared by the checks. Headless Chromium with a throwaway
// profile only; never a real browser profile.
//
//   import { launchExtension } from './launch.mjs';
//   const { ctx, extensionId, sw } = await launchExtension({ dist, profileDir });
//   const panel = await ctx.newPage();
//   await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
import { chromium } from '@playwright/test';

/** Launches headless Chromium with the unpacked extension; the id comes from its service worker. */
export async function launchExtension({
  dist,
  profileDir,
  viewport = { width: 1200, height: 800 },
  extraArgs = [],
}) {
  // PW_CHROMIUM: a full Chromium binary when the one this Playwright version expects is not installed
  const ctx = await chromium.launchPersistentContext(profileDir, {
    ...(process.env.PW_CHROMIUM
      ? { executablePath: process.env.PW_CHROMIUM }
      : { channel: 'chromium' }),
    headless: true,
    viewport,
    args: [
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      '--no-first-run',
      ...extraArgs,
    ],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extensionId = new URL(sw.url()).host;
  return { ctx, sw, extensionId };
}
