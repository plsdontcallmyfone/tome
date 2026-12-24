// Headless check of the chat after a reload: every stored tool call comes back as its card, and a failed
// turn shows the error card with Retry. Never the owner's browser: Playwright from apps/extension.
//
//   cd services/api && TOME_DATABASE_URL=postgres:///<a tome_test db> TOME_API_PORT=12237 TOME_DEV_AUTH=1 TOME_ENGINE=0 \
//     TOME_IDEAS=0 TOME_COACH=0 TOME_AGENTS=0 TOME_SETTLE=0 TOME_TELEGRAM=0 npx tsx src/server.ts
//   cd apps/web && TOME_PUBLIC_API=http://127.0.0.1:12237 npx next dev --port 12238 --hostname 127.0.0.1
//   cd services/api && TOME_DATABASE_URL=... npx tsx evals/cards-seed.ts   (prints a chat id)
//   WEB=http://127.0.0.1:12238 node apps/web/e2e/chat-cards.mjs <chatId> [outDir] [--error]
// --error also sends one message on a new chat; it only shows the error card when the model call fails
// (for example the model account is out of credits), so it is off by default.
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "../../extension/package.json"));
const { chromium } = require("@playwright/test");

const WEB = process.env.WEB ?? "http://127.0.0.1:12238";
const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const chatId = args[0];
const OUT = args[1] ?? path.join(here, "../screenshots");
const withError = process.argv.includes("--error");
if (!chatId) throw new Error("usage: node chat-cards.mjs <chatId> [outDir] [--error]");
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME || undefined });
const errors = [];
const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2 });
await ctx.addInitScript(() => localStorage.setItem("tome.dev.user", "owner"));
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message.slice(0, 300)}`));

await page.goto(`${WEB}/chat?c=${chatId}`, { waitUntil: "load" });
await page.waitForSelector(".msg-a .card", { timeout: 30_000 });
await page.waitForTimeout(4000);
const cards = page.locator(".msg-body > .card");
const n = await cards.count();
console.log("cards after reload:", n);
for (let i = 0; i < n; i++) {
  const c = cards.nth(i);
  await c.scrollIntoViewIfNeeded();
  await c.screenshot({ path: path.join(OUT, `chat-card-${i}.png`) });
  console.log("card", i, JSON.stringify((await c.innerText()).replace(/\s+/g, " ").slice(0, 160)));
  const bad = await c.evaluate((el) => [...el.querySelectorAll("*")].filter((x) => { const s = getComputedStyle(x); return /mono|courier/i.test(s.fontFamily) || s.textTransform === "uppercase"; }).length);
  if (bad) errors.push(`card ${i}: ${bad} elements are monospace or uppercase`);
}

if (withError) {
  await page.goto(`${WEB}/chat`, { waitUntil: "load" });
  const box = page.locator("textarea[aria-label=Message]");
  await box.waitFor({ timeout: 30_000 });
  await box.fill("What's ETH trading at?");
  await box.press("Enter");
  const live = await page.waitForSelector(".status.live", { timeout: 10_000 }).catch(() => null);
  console.log("live line:", live ? await live.innerText() : "none");
  const err = await page.waitForSelector(".error-card", { timeout: 90_000 }).catch(() => null);
  if (!err) console.log("no error card (the turn did not fail)");
  else {
    await err.scrollIntoViewIfNeeded();
    await err.screenshot({ path: path.join(OUT, "chat-error-card.png") });
    console.log("error card:", JSON.stringify(await err.innerText()));
    await page.click(".error-card button");
    await page.waitForTimeout(500);
    await page.waitForSelector(".error-card", { timeout: 90_000 });
    console.log("user messages after Retry:", await page.locator(".msg-u").count());
    await page.screenshot({ path: path.join(OUT, "chat-error-retry.png") });
  }
}
await browser.close();
if (errors.length) { console.log("ERRORS\n" + errors.join("\n")); process.exit(1); }
console.log("ok");
