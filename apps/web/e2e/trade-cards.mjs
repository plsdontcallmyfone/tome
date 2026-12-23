// Headless screenshots of the trade request card in every state, and the pending strip in the side bar
// (docs/KEYS.md N5). Never the owner's browser: Playwright from apps/extension, headless Chromium.
//
// The web app on :12200 talks to the API on :12201. This check needs an API that has the trade routes and
// runs on tome_test, so start one on :12233 first and this script sends the page's API calls there:
//   cd services/api && TOME_DATABASE_URL=postgres:///tome_test TOME_API_PORT=12233 TOME_DEV_AUTH=1 TOME_ENGINE=0 \
//     TOME_IDEAS=0 TOME_COACH=0 TOME_AGENTS=0 TOME_SETTLE=0 TOME_TELEGRAM=0 npx tsx src/server.ts
//   cd services/api && TOME_DATABASE_URL=postgres:///tome_test npx tsx evals/trade-seed.ts   (prints a chat id)
//   node apps/web/e2e/trade-cards.mjs <chatId> [outDir]
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "../../extension/package.json"));
const { chromium } = require("@playwright/test");

const WEB = process.env.WEB ?? "http://127.0.0.1:12200";
const API = process.env.API ?? "http://127.0.0.1:12233";
const chatId = process.argv[2];
const OUT = process.argv[3] ?? path.join(here, "../screenshots");
if (!chatId) throw new Error("usage: node trade-cards.mjs <chatId> [outDir]");
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: true });
const errors = [];

async function open(name, { width = 1440, height = 1000, dark = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light", deviceScaleFactor: 2 });
  await ctx.addInitScript(() => localStorage.setItem("tome.dev.user", "owner"));
  const page = await ctx.newPage();
  // the page's API calls go to the test API
  await page.route("http://127.0.0.1:12201/**", (route) => route.continue({ url: route.request().url().replace("http://127.0.0.1:12201", API) }));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`${name}: ${m.text().slice(0, 300)}`); });
  page.on("pageerror", (e) => errors.push(`${name}: pageerror: ${e.message.slice(0, 300)}`));
  return { ctx, page };
}

for (const v of [{ name: "trade-cards", width: 1440 }, { name: "trade-cards-dark", width: 1440, dark: true }, { name: "trade-cards-narrow", width: 390, height: 844 }]) {
  const { ctx, page } = await open(v.name, v);
  await page.goto(`${WEB}/chat?c=${chatId}`, { waitUntil: "load" });
  await page.waitForSelector(".card.trade", { timeout: 20_000 });
  await page.waitForTimeout(2500);
  const cards = page.locator(".card.trade");
  const n = await cards.count();
  for (let i = 0; i < n; i++) {
    const c = cards.nth(i);
    const status = await c.getAttribute("data-status");
    await c.scrollIntoViewIfNeeded();
    await c.screenshot({ path: path.join(OUT, `${v.name}-${i}-${status}.png`) });
    console.log("shot", v.name, i, status, JSON.stringify((await c.innerText()).replace(/\s+/g, " ").slice(0, 400)));
    // nothing on the card may be monospace or upper-cased by CSS
    const bad = await c.evaluate((el) => [...el.querySelectorAll("*")].filter((x) => { const s = getComputedStyle(x); return /mono|courier/i.test(s.fontFamily) || s.textTransform === "uppercase"; }).length);
    if (bad) errors.push(`${v.name}: ${bad} elements are monospace or uppercase`);
  }
  if (v.width > 700) {
    // the strip in the side bar, then the same card from it; approve there and watch it fill
    await page.evaluate(() => { const m = document.querySelector(".main"); if (m) m.scrollTop = 0; });
    await page.waitForSelector(".asks", { timeout: 10_000 });
    await page.locator(".side").screenshot({ path: path.join(OUT, `${v.name}-strip.png`) });
    await page.click(".asks");
    await page.waitForSelector(".asks-panel .card.trade");
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(OUT, `${v.name}-strip-open.png`) });
    if (!v.dark) {
      const first = page.locator(".asks-panel .card.trade").first();
      const approve = first.getByRole("button", { name: "Approve" });
      await approve.click();
      await first.locator("text=/Practice fill|was not placed|price moved/").first().waitFor({ timeout: 15_000 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(OUT, `${v.name}-strip-approved.png`) });
      console.log("approved from the strip:", JSON.stringify((await first.innerText()).replace(/\s+/g, " ").slice(0, 300)));
    }
  }
  await ctx.close();
}
await browser.close();
if (errors.length) { console.log("ERRORS\n" + errors.join("\n")); process.exitCode = 1; } else console.log("no console errors");
